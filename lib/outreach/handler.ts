/**
 * Outreach Inbound Handler
 *
 * Processes incoming SMS on the Naily outreach number.
 * State machine:
 *   new → awaiting_consent → factfinder → rolling_summary
 *     → experience_offered → experience_accepted → completed
 *   Any state → paused (opt-out / exit)
 *
 * Delegates conversational intelligence to the shared FactFinder
 * pipeline (lib/fact-finder/pipeline.ts). This handler is a thin
 * SMS adapter: consent gating, SMS formatting, stage interception,
 * and the post-FactFinder experience offer flow.
 */

import { generateText } from '@/lib/(atoms)/ai/bedrock';
import { runFactFinderPipeline } from '@/lib/fact-finder/pipeline';
import type { PipelineOutput, FactStore, PainPointState, TopicState } from '@/lib/fact-finder/types';
import {
  createEmptyState as createFFState,
  saveState as saveFFState,
} from '@/lib/fact-finder/state-manager';
import {
  loadOutreachState,
  saveOutreachState,
  appendOutreachMessage,
  createOutreachLead,
  markExperienceAccepted,
  cancelPendingJobs,
  scheduleObjectionFollowUp,
  upsertIncompleteSetupJob,
} from './state-manager';
import { sendOutreachSMS } from './sender';
import { sendMagicLinkNow } from './magic-link-sender';
import {
  CONSENT_KEYWORDS,
  OPTOUT_KEYWORDS,
  HELP_KEYWORDS,
  EXPERIENCE_ACCEPT_KEYWORDS,
  type OutreachMessage,
  type OutreachState,
  type OutreachLanguage,
  type SalonProfile,
} from './types';

const LOG = '[Outreach:Handler]';

// ── Price inquiry detection ─────────────────────────────────

const PRICE_REGEX = /\b(price|pricing|cost|how much|fee|charge|rate|giá|bao nhiêu|tiền|phí)\b/i;

function isPriceInquiry(text: string): boolean {
  return PRICE_REGEX.test(text);
}

const PRICE_DEFLECT_SMS: Record<OutreachLanguage, string> = {
  vi: 'Giá phụ thuộc vào quy mô tiệm, nên Naily đang hỏi để hiểu rõ hơn và tư vấn chính xác. Tiệm anh/chị hiện có bao nhiêu thợ?',
  en: 'Pricing depends on your salon\'s setup, so I\'m asking a few questions to give you an accurate answer. How many techs does your salon have?',
  es: 'El precio depende de cómo opera su salón, por eso hago unas preguntas para darle una respuesta exacta. ¿Cuántos técnicos tiene?',
};

// ── Locked SMS copy ─────────────────────────────────────────

const CONSENT_MESSAGE: Record<OutreachLanguage, string> = {
  vi: 'Chào anh/chị, Naily đây. Naily giúp chủ tiệm nails giảm sót khách, quản lý giờ cao điểm tốt hơn, và giữ tiệm luôn hiện diện online. Anh/chị cho Naily hỏi nhanh một câu được không ạ?',
  en: "Hi, I'm Naily. I help salon owners recover missed bookings, manage busy hours better, and keep their salon visible online. Can I ask you something quick?",
  es: 'Hola, soy Naily. Ayudo a dueños de salones a recuperar citas perdidas, manejar horas ocupadas y mantener su salón visible online. ¿Puedo hacerte una pregunta rápida?',
};

const PAUSE_MESSAGE: Record<OutreachLanguage, string> = {
  vi: 'Đã hiểu. Khi nào anh/chị cần, chỉ cần nhắn lại, Naily sẽ hỗ trợ tiếp.',
  en: 'Understood. Whenever you are ready, just text back and Naily will continue.',
  es: 'Entendido. Cuando quieras continuar, solo escribe y Naily seguirá.',
};

const RESUME_HINT: Record<OutreachLanguage, string> = {
  vi: 'Nếu muốn tiếp tục, anh/chị nhắn "OK" nhé.',
  en: 'If you would like to continue, text "OK".',
  es: 'Si quieres continuar, escribe "OK".',
};

const CONSENT_NUDGE: Record<OutreachLanguage, string> = {
  vi: 'Anh/chị nhắn "OK" để Naily hỏi vài câu ngắn nhé.',
  en: 'Text "OK" so Naily can ask you a few quick questions.',
  es: 'Escribe "OK" para que Naily te haga unas preguntas rápidas.',
};

const FACTFINDER_OPENER: Record<OutreachLanguage, string> = {
  vi: 'Hiện tại khách thường đặt lịch với tiệm mình bằng cách nào?',
  en: 'How do clients usually book with your salon right now?',
  es: '¿Cómo reservan normalmente los clientes en su salón?',
};

const WHAT_IS_NAILY: Record<OutreachLanguage, string> = {
  vi: 'Naily là trợ lý AI giúp tiệm nails vận hành và marketing tự động. Anh/chị nhắn "OK" để tìm hiểu thêm nhé.',
  en: 'Naily is an AI assistant that helps nail salons with operations and marketing. Text "OK" to learn more.',
  es: 'Naily es un asistente AI que ayuda salones de uñas con operaciones y marketing. Escribe "OK" para saber más.',
};

const ROLLING_SUMMARY_SMS: Record<OutreachLanguage, string> = {
  vi: 'Cảm ơn anh/chị đã chia sẻ. Tất cả có thể được xử lý chuyên nghiệp phía sau để tiệm mình vận hành ổn định và hiệu quả hơn.',
  en: 'Thank you for sharing. This can be handled professionally behind the scenes so your salon runs more consistently and efficiently.',
  es: 'Gracias por compartir. Estas áreas pueden manejarse profesionalmente detrás de escena para que su salón funcione de manera más consistente y eficiente.',
};

const EXPERIENCE_OFFER_SMS: Record<OutreachLanguage, string> = {
  vi: 'Cảm ơn anh/chị đã chia sẻ. Tất cả có thể được xử lý chuyên nghiệp phía sau để tiệm mình vận hành ổn định và hiệu quả hơn. Nếu anh/chị sẵn sàng, em sẽ bắt đầu thiết lập và nhắn lại khi quyền truy cập sẵn sàng cho mình.',
  en: 'Thank you for sharing. This can be handled professionally behind the scenes so your salon runs more consistently and efficiently. If you\'re ready, I\'ll begin setting this up and follow up when access is ready for you.',
  es: 'Gracias por compartir. Estas áreas se pueden manejar profesionalmente detrás de escena para que su salón funcione de manera más consistente y eficiente. Si está listo, comenzaré la configuración y le avisaré cuando esté listo.',
};

const EXPERIENCE_ACCEPTED_SMS: Record<OutreachLanguage, string> = {
  vi: 'Dạ rõ. Em sẽ bắt đầu thiết lập và nhắn lại khi quyền truy cập sẵn sàng cho anh/chị ạ.',
  en: "Understood. I'll begin setting this up and follow up when access is ready for you.",
  es: 'Entendido. Comenzaré a configurar esto y le avisaré cuando el acceso esté listo.',
};

const EXPERIENCE_OBJECTION_SMS: Record<OutreachLanguage, string> = {
  vi: 'Không sao. Khi nào anh/chị muốn tìm hiểu, cứ nhắn lại nhé.',
  en: 'No problem at all. If you change your mind, just text back.',
  es: 'Sin problema. Si cambia de opinión, solo escriba.',
};

// ── Text normalization for keyword matching ─────────────────

const SHORT_MESSAGE_LIMIT = 30;

function normalize(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\w\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchesExact(text: string, keywords: Set<string>): boolean {
  if (text.length > SHORT_MESSAGE_LIMIT) return false;
  const norm = normalize(text);
  return keywords.has(norm);
}

function matchesLenient(text: string, keywords: Set<string>): boolean {
  if (text.length > SHORT_MESSAGE_LIMIT) return false;
  const norm = normalize(text);
  if (keywords.has(norm)) return true;
  for (const kw of keywords) {
    if (norm.startsWith(kw + ' ') || norm.startsWith(kw)) return true;
  }
  return false;
}

// ── Pipeline topic labels (human-readable, for system prompt context) ──

const TOPIC_LABELS: Record<string, string> = {
  CLIENT_ENTRY: 'booking channels and client intake',
  ON_SITE_FLOW: 'walk-ins, queueing, and floor operations',
  POLICIES_AND_NO_SHOWS: 'no-shows, deposits, and cancellation policies',
  ONLINE_VISIBILITY: 'online presence, reviews, social media, and search visibility',
  REVENUE_ARCHITECTURE: 'service mix, slow days, and revenue structure',
  COMMUNICATION_LOAD: 'calls, messages, and owner communication burden',
  AUTOMATION_DESIRE: 'automation priorities and first-win goals',
};

// ── Objection-aware SMS generation ──────────────────────────

async function generateObjectionSMS(
  pipeline: PipelineOutput,
  userMessage: string,
  language: string,
  conversationHistory: OutreachMessage[],
): Promise<string> {
  const langRules = SMS_LANG_RULES[language] ?? SMS_LANG_RULES.en;

  const recentTurns = conversationHistory.slice(-8);
  const historyBlock = recentTurns.length > 0
    ? recentTurns.map(m => `${m.role === 'user' ? 'USER' : 'NAILY'}: ${m.content}`).join('\n')
    : '';

  const extraction = pipeline.debug.extraction;
  const painsContext = extraction.painCodes.length > 0
    ? `PAINS FROM EARLIER: ${extraction.painCodes.join(', ')}`
    : '';

  const contextLines = [
    `USER SAID: "${userMessage}"`,
    painsContext,
    historyBlock ? `\nCONVERSATION SO FAR:\n${historyBlock}` : '',
    `\nREFERENCE (pipeline objection response — adapt for SMS, do NOT copy verbatim): ${pipeline.message.slice(0, 400)}`,
  ].filter(Boolean).join('\n');

  const systemPrompt = `You are Naily, texting a salon owner via SMS. The owner just pushed back or raised a concern. Your job: respond warmly, deflect softly, and gently steer back to the conversation.

TONE: Warm, casual-professional, friendly. Like a helpful friend, NOT a consultant or salesperson. Never defensive. Never explain or justify yourself. Just acknowledge and move on.

OBJECTION HANDLING — match the situation:

1) SCAM / TRUST ("is this real?", "spam", "who is this?", "lừa đảo"):
   - Briefly say Naily helps nail salons with marketing/operations. 1 short sentence.
   - Then ask 1 simple discovery question to continue.
   - NEVER say "we are a real company" or "we are legitimate" or defend yourself. Just state what you do simply and move on.
   - Example (VI): "Naily hỗ trợ marketing cho tiệm nails thôi. Tiệm anh/chị đang nhận khách qua kênh nào?"
   - Example (EN): "Naily just helps nail salons with marketing. How do clients usually find your salon?"

2) ALREADY HAVE A SYSTEM / DON'T NEED IT:
   - Say Naily just helps on top, no need to change anything. Then continue asking.
   - Example (VI): "Không cần đổi gì hết. Naily chỉ hỗ trợ thêm marketing cho tiệm thôi."

3) BUSY / NO TIME:
   - Acknowledge briefly, say it's just a few quick questions.
   - Example (VI): "Hiểu rồi. Naily hỏi vài câu nhanh thôi, chưa tới 1 phút."
   - Example (EN): "Totally get it. Just a couple quick questions, takes less than a minute."

4) NOT INTERESTED / GENERAL PUSHBACK:
   - Say no problem warmly. Mention they can text back anytime. Keep the door open.
   - Example (VI): "Không sao. Khi nào cần Naily xem thử tiệm thì nhắn lại nha."
   - Example (EN): "No worries at all. If you ever want Naily to take a look at your salon, just text back."

5) ASKING PRICE TOO EARLY:
   - Deflect gently — Naily starts with an experience period to see if it's a fit first.
   - Example (VI): "Naily thường bắt đầu bằng giai đoạn vận hành trước để xem có phù hợp không."

For situations 1, 2, 3: After the soft deflection, continue with 1 discovery question about their salon.
For situations 4: Just leave the door open warmly. Do NOT push further.
For situation 5: Deflect and optionally continue with a question.

FORMAT:
- MAX 160 characters. 1-2 short sentences.
- Match the owner's language exactly.
- No "trial", "free trial", "demo", "test".
- No corporate language, no "we are legitimate", no defending or explaining Naily.

${langRules}

Output ONLY the SMS text. No quotes, no labels.`;

  const result = await generateText(contextLines, {
    model: 'sonnet',
    feature: 'outreach:sms-handler',
    temperature: 0.4,
    maxTokens: 80,
    systemPrompt,
  });

  if (result.success && result.text) {
    return stripBannedOpeners(result.text.trim());
  }

  return pipeline.message
    .replace(/👉\s*/g, '')
    .replace(/CHIPS:[\s\S]*$/, '')
    .replace(/\*\*([^*]*)\*\*/g, '$1')
    .slice(0, 160);
}

// ── SMS-native response generation ──────────────────────────

const SMS_LANG_RULES: Record<string, string> = {
  vi: `Write ENTIRELY in Vietnamese (tiếng Việt).
Use "anh/chị" for the owner. Use "chúng tôi" for SmartSalon. No "bạn", no "mình", no "nhé", no "nha".
Professional consultant tone. No casual language.`,
  en: `Write in English. Professional, warm, brief. Use contractions naturally.`,
  es: `Write entirely in Spanish. Professional, warm, brief.`,
};

/**
 * Generate an SMS-native response from the pipeline's structured context.
 * The pipeline runs for intelligence (extraction, intent, stage transitions);
 * this function generates the actual SMS text with strict length/style rules.
 *
 * Receives conversation history so the SMS generator can avoid repeating
 * questions and properly reference what the user said.
 */
async function generateSMSResponse(
  pipeline: PipelineOutput,
  userMessage: string,
  language: string,
  conversationHistory: OutreachMessage[],
): Promise<string> {
  const ctx = pipeline.debug.responseContext;
  const extraction = pipeline.debug.extraction;
  const stage = pipeline.debug.stage;

  if (ctx.isExitTurn) return '';

  // First FactFinder turn: use the locked neutral opener (bypasses LLM entirely)
  const isFirstTurn = conversationHistory.filter(m => m.role === 'assistant').length === 0;
  if (isFirstTurn) {
    return FACTFINDER_OPENER[language as OutreachLanguage] ?? FACTFINDER_OPENER.en;
  }

  const langRules = SMS_LANG_RULES[language] ?? SMS_LANG_RULES.en;

  // Objection turn: generate an objection-aware SMS instead of a fact-collection question.
  // The pipeline already classified the intent and generated a reference response — we
  // adapt it for SMS constraints using the same TYPE A/B/C framework from prompt-bank.
  if (ctx.isObjectionTurn) {
    return generateObjectionSMS(pipeline, userMessage, language, conversationHistory);
  }

  // Price inquiry: locked deflection that explains why we're asking questions
  if (extraction.intent === 'product_inquiry' && isPriceInquiry(userMessage)) {
    return PRICE_DEFLECT_SMS[language as OutreachLanguage] ?? PRICE_DEFLECT_SMS.en;
  }

  // Pipeline-aware topic context: use the pipeline's own stateful topic tracking
  // instead of regex keyword matching. The pipeline already knows which topics are
  // discovered/skipped/active and provides the right questionToAsk directive.
  const topics = pipeline.debug.topics;
  const activeTopicId = ctx.nextTopicId;
  const topicRelevance = extraction.topicRelevance;

  let questionDirective = ctx.questionToAsk;

  // If the user introduced a new thread, add a directive to follow it
  if (topicRelevance === 'new_topic') {
    questionDirective = `IMPORTANT: The user just introduced a new topic. Follow THEIR thread first — ask a follow-up about what they said. Do NOT change the subject.\n\nPipeline suggestion (use as fallback only): ${ctx.questionToAsk}`;
  }

  // Build covered/active topic context for the system prompt
  const coveredTopicNames = Object.values(topics)
    .filter((t: TopicState) => t.status === 'discovered' || t.status === 'skipped')
    .map((t: TopicState) => TOPIC_LABELS[t.id] ?? t.id);
  const activeTopicLabel = activeTopicId ? (TOPIC_LABELS[activeTopicId] ?? activeTopicId) : null;

  const contextLines: string[] = [
    `STAGE: ${stage}`,
    `USER SAID: "${userMessage}"`,
    `INTENT: ${extraction.intent}`,
    `QUESTION TO EXPLORE NEXT: ${questionDirective}`,
  ];

  // Recent conversation history — the SMS generator MUST see prior turns
  // to avoid repeating questions and to properly acknowledge user input.
  const recentTurns = conversationHistory.slice(-10);
  if (recentTurns.length > 0) {
    contextLines.push('');
    contextLines.push('CONVERSATION SO FAR (oldest→newest):');
    for (const msg of recentTurns) {
      const role = msg.role === 'user' ? 'USER' : 'NAILY';
      contextLines.push(`  ${role}: ${msg.content}`);
    }
    contextLines.push('');
  }

  // The pipeline's raw response was generated with full conversation memory —
  // use it as a reference for topic/intent, but rewrite for SMS constraints.
  contextLines.push(`REFERENCE (pipeline response, DO NOT copy verbatim — adapt for SMS): ${pipeline.message.slice(0, 300)}`);

  if (extraction.painCodes.length > 0) {
    contextLines.push(`PAINS DETECTED: ${extraction.painCodes.join(', ')}`);
  }
  if (ctx.productInquiryKB) {
    contextLines.push(`PRODUCT KB (for answering their question): ${ctx.productInquiryKB.slice(0, 200)}`);
  }
  if (ctx.hookToInject) {
    contextLines.push(`HOOK TO WEAVE IN: ${ctx.hookToInject}`);
  }
  if (ctx.rootCauses && ctx.rootCauses.length > 0) {
    contextLines.push(`ROOT CAUSE INSIGHT: ${ctx.rootCauses[0]}`);
  }
  if (ctx.visibilityHook) {
    contextLines.push(`VISIBILITY INSIGHT: ${ctx.visibilityHook.insight}`);
  }
  if (ctx.topicTransitionNote) {
    contextLines.push(`TOPIC SHIFT: ${ctx.topicTransitionNote}`);
  }
  if (ctx.painSummaryBullets && ctx.painSummaryBullets.length > 0) {
    contextLines.push(`PAIN SUMMARY: ${ctx.painSummaryBullets.join('; ')}`);
  }
  if (ctx.interestBullets && ctx.interestBullets.length > 0) {
    contextLines.push(`INTERESTS: ${ctx.interestBullets.join('; ')}`);
  }

  const topicConstraint = activeTopicLabel
    ? `\nCURRENT TOPIC AREA: "${activeTopicLabel}".`
    : '';
  const coveredConstraint = coveredTopicNames.length > 0
    ? `\nALREADY COVERED (do NOT revisit these): ${coveredTopicNames.join(', ')}.`
    : '';

  const systemPrompt = `ABSOLUTE BANS (check BEFORE outputting):
- NEVER start with or include: "Got it", "Gotcha", "I see", "Makes sense", "Great", "Interesting", "Nice", "Thanks for sharing", "Understood", "I hear you"
- NEVER start any sentence with "So"
- NEVER echo or repeat the user's words back to them (e.g. "Nails and lashes." or "5 techs."). Just ask the next question directly.
- NEVER use these words: "trial", "free trial", "demo", "test"
- If your draft starts with any banned phrase or echo, DELETE IT and start differently.

You are Naily, texting a salon owner via SMS. Your MAIN job: collect factual information through questions.
EXCEPTION: When a HOOK TO WEAVE IN or ROOT CAUSE INSIGHT is provided above, weave ONE short value sentence (max 15 words) before your question. This sentence must be SOLUTION-FOCUSED and POSITIVE — describe what improves, not what's broken.
- GOOD: "When reminders run automatically, schedules stabilize fast."
- BAD: "15 no-shows a week is real revenue loss." (pain framing — BANNED)
- BANNED in value sentences: "loss", "losing", "costing", "missing out", "falling behind", "struggling", any negative framing of their situation
${topicConstraint}${coveredConstraint}

CONVERSATION AWARENESS (HIGHEST PRIORITY — OVERRIDES QUESTION TO EXPLORE):
- Read the CONVERSATION SO FAR before writing anything.
- If NAILY already asked about a topic, do NOT ask about it again. Move to a NEW topic.
- If the user answered something different from what was asked, acknowledge what they actually said and follow THEIR thread.
- The REFERENCE response is a HINT, not a mandate. Ignore it if it repeats a covered topic.

FORMAT RULES:
- MAX 160 characters. Count every character.
- Max 2 sentences: [1 short insight OR neutral bridge] + [1 concrete question]
- ONE question mark only
- Questions about OBSERVABLE FACTS only: "how", "how many", "what method", "how often"
- PRODUCT INQUIRY: If user asks "do you help with X?", reply ONLY "Yes." or "Có." + ONE assessment question. No feature explanation.

BANNED QUESTION PATTERNS (never generate these):
- "do you feel pressure" / "do you feel" anything — feelings are not facts
- "what's the hardest part" / "what hurts most" / "what's challenging" — diagnostic framing
- "how many [people] do you think" / "how much do you think you lose" — speculative, user cannot know
- "does that cause" / "does that lead to" — leading cause-and-effect framing
- "most salons" / "a lot of owners" — social proof / comparison framing
- Instead: ask WHAT IS HAPPENING, not what they FEEL, THINK, or LOSE. Ask about frequency, method, timing, count.
- No filler commentary, no storytelling, no statistics.

${langRules}

Output ONLY the SMS text. No quotes, no labels.`;

  const result = await generateText(
    contextLines.join('\n'),
    {
      model: 'sonnet',
      feature: 'outreach:sms-handler',
      temperature: 0.3,
      maxTokens: 60,
      systemPrompt,
    },
  );

  if (result.success && result.text) {
    return stripBannedOpeners(result.text.trim());
  }

  return pipeline.message
    .replace(/👉\s*/g, '')
    .replace(/CHIPS:[\s\S]*$/, '')
    .replace(/\*\*([^*]*)\*\*/g, '$1')
    .slice(0, 160);
}

const BANNED_OPENER_PATTERNS = [
  /^got it[.!,—–\- ]+/i,
  /^gotcha[.!,—–\- ]+/i,
  /^i see[.!,—–\- ]+/i,
  /^makes sense[.!,—–\- ]+/i,
  /^great[.!,—–\- ]+/i,
  /^interesting[.!,—–\- ]+/i,
  /^nice[.!,—–\- ]+/i,
  /^thanks for sharing[.!,—–\- ]+/i,
  /^thanks[.!,—–\- ]+/i,
  /^understood[.!,—–\- ]+/i,
  /^i hear you[.!,—–\- ]+/i,
  /^so[, ]+/i,
];

function stripEchoPrefix(text: string): string {
  const match = text.match(/^([^?]{1,30})\.\s+(.+\?[\s\S]*)$/);
  if (!match) return text;
  const prefix = match[1].trim().toLowerCase();
  // Preserve intentional prefixes like "Yes" / "Có" (product inquiry acknowledgment)
  if (/^(yes|có|sí)$/i.test(prefix)) return text;
  return match[2];
}

function stripBannedOpeners(text: string): string {
  let cleaned = text;
  for (const pattern of BANNED_OPENER_PATTERNS) {
    cleaned = cleaned.replace(pattern, '');
  }
  cleaned = stripEchoPrefix(cleaned);
  if (cleaned.length === 0) return text;
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

// ── Build internal salon profile from pipeline output ────────

const PAIN_LABELS: Record<string, string> = {
  P_R01: 'missed bookings',
  P_R02: 'retention / no-shows',
  P_R03: 'empty slots / slow days',
  P_R04: 'low rebooking',
  P_O01: 'communication overload',
  P_O02: 'floor chaos / rush management',
  P_O03: 'owner bottleneck',
  P_O04: 'walk-in management',
  P_O05: 'uneven demand',
  P_V01: 'low online visibility',
  P_V02: 'review management',
  P_V03: 'social media consistency',
};

function buildSalonProfile(
  facts: FactStore,
  pains: Record<string, PainPointState>,
): SalonProfile {
  const confirmed = Object.values(pains).filter(p => p.status === 'confirmed');
  const codeArr = confirmed.map(p => p.code);
  const confirmedCodes = new Set(codeArr);

  const primaryPains = confirmed
    .slice(0, 5)
    .map(p => PAIN_LABELS[p.code] ?? p.code);

  return {
    booking_method: facts.bookingChannels ?? 'unknown',
    tech_count: facts.staffCount ?? null,
    busy_pattern: facts.additionalFacts?.['busy_pattern'] ?? (confirmedCodes.has('P_O05') ? 'weekends' : null),
    slow_pattern: facts.additionalFacts?.['slow_pattern'] ?? (confirmedCodes.has('P_R03') ? 'weekdays' : null),
    retention_issue: confirmedCodes.has('P_R02') || confirmedCodes.has('P_R04'),
    visibility_issue: codeArr.some(c => c.startsWith('P_V')),
    review_handling: facts.additionalFacts?.['review_handling'] ?? (confirmedCodes.has('P_V02') ? 'inconsistent' : null),
    primary_pains: primaryPains,
    confidence_level: confirmed.length >= 3 ? 'high' : confirmed.length >= 2 ? 'medium' : 'low',
    ready_for_experience: confirmed.length >= 2,
  };
}

// ── Classify user intent for experience offer responses ──────

type ExperienceIntent = 'acceptance' | 'objection' | 'question' | 'exit';

async function classifyExperienceIntent(
  userMessage: string,
  language: string,
  recentHistory: OutreachMessage[],
): Promise<ExperienceIntent> {
  const historyTurns = recentHistory.slice(-6);
  const historyBlock = historyTurns.length > 0
    ? historyTurns.map(m => `${m.role === 'user' ? 'USER' : 'NAILY'}: ${m.content}`).join('\n')
    : '';

  const contextBlock = [
    historyBlock ? `RECENT CONVERSATION:\n${historyBlock}\n` : '',
    `LATEST USER MESSAGE: "${userMessage}"`,
  ].filter(Boolean).join('\n');

  const result = await generateText(
    contextBlock,
    {
      model: 'sonnet',
      feature: 'outreach:sms-handler',
      temperature: 0,
      maxTokens: 10,
      systemPrompt: `You classify salon owner SMS replies into exactly one category.
The owner was offered to have Naily help manage their salon operations (or Vietnamese equivalent).

You MUST read the recent conversation context to understand the intent correctly.

Rules:
- "acceptance" = genuinely agrees to start the experience (yes, ok, sure, sounds good, let's do it, được, đồng ý) — BUT ONLY when the user is responding to the original offer or a direct question about starting
- "objection" = actively declines, not interested, maybe later, pushes back against the offer
- "question" = asks about how it works, pricing, what happens next, any clarification
- "exit" = user is done/disengaging: saying bye, acknowledging a soft close, or winding down the conversation. KEY: if Naily's last message was an objection response or soft close (e.g. "No problem...", "No worries...") and the user replies with "ok"/"okay"/"bye"/"thanks"/"got it", that is EXIT not acceptance — they are acknowledging the goodbye, not accepting the offer.

Output ONLY one word: acceptance, objection, question, or exit`,
    },
  );

  if (result.success && result.text) {
    const cleaned = result.text.trim().toLowerCase();
    if (cleaned === 'acceptance' || cleaned === 'objection' || cleaned === 'question' || cleaned === 'exit') {
      return cleaned;
    }
  }
  return 'question';
}

// ── Generate brief answer for questions during experience offer ──

async function generateExperienceAnswer(
  userMessage: string,
  language: string,
): Promise<string> {
  const langRules = SMS_LANG_RULES[language] ?? SMS_LANG_RULES.en;
  const result = await generateText(
    `User asked: "${userMessage}"`,
    {
      model: 'sonnet',
      feature: 'outreach:sms-handler',
      temperature: 0.3,
      maxTokens: 60,
      systemPrompt: `You are Naily, answering a salon owner's question about how Naily helps their salon.

RULES:
- MAX 160 characters total
- 1-2 sentences only
- Answer the specific question briefly and factually
- End with a gentle nudge: "Want to get started?" or equivalent
- NEVER use the words: trial, free trial, demo, test
- NEVER list features or explain technology

${langRules}

Output ONLY the SMS text.`,
    },
  );

  if (result.success && result.text) {
    return result.text.trim().slice(0, 160);
  }
  return language === 'vi'
    ? 'Naily sẽ hỗ trợ vận hành tiệm tự động. Anh/chị muốn bắt đầu không?'
    : 'Naily handles salon operations automatically. Want to get started?';
}

// ── Generate objection response for experience offer stage ──

async function generateExperienceObjectionSMS(
  userMessage: string,
  language: string,
  conversationHistory: OutreachMessage[],
): Promise<string> {
  const langRules = SMS_LANG_RULES[language] ?? SMS_LANG_RULES.en;

  const recentTurns = conversationHistory.slice(-6);
  const historyBlock = recentTurns.length > 0
    ? recentTurns.map(m => `${m.role === 'user' ? 'USER' : 'NAILY'}: ${m.content}`).join('\n')
    : '';

  const contextLines = [
    `USER SAID: "${userMessage}"`,
    historyBlock ? `\nCONVERSATION SO FAR:\n${historyBlock}` : '',
  ].filter(Boolean).join('\n');

  const result = await generateText(contextLines, {
    model: 'sonnet',
    feature: 'outreach:sms-handler',
    temperature: 0.4,
    maxTokens: 80,
    systemPrompt: `You are Naily, texting a salon owner via SMS. The owner was offered to have Naily help manage their salon operations and just pushed back. Your job: keep the door open warmly.

TONE: Warm, friendly, zero pressure. Like a helpful friend, NOT a salesperson. Never defensive.

MATCH THE SITUATION:

1) SCAM / TRUST CONCERN:
   - Briefly restate what Naily does (helps salons with operations). Do NOT say "we are real" or defend legitimacy.
   - Gently ask if they want to start small (e.g. just reminders or follow-ups).
   - Example: "Naily chỉ hỗ trợ vận hành tiệm thôi. Muốn thử riêng phần nhắc khách trước không?"

2) NOT INTERESTED / HESITATION / MAYBE LATER:
   - Say no problem warmly. Mention they can text back anytime.
   - Example (VI): "Không sao. Khi nào muốn thử, nhắn lại nha."
   - Example (EN): "No worries at all. Just text back whenever you're ready."

3) ASKING PRICE / WANT MORE INFO:
   - Deflect — start with the experience first to see if it's a fit.
   - Example: "Naily bắt đầu bằng giai đoạn vận hành trước, không tốn gì. Muốn thử không?"

4) DON'T LIKE AI / WANT REAL PERSON:
   - Don't defend. Acknowledge simply. Offer to start with just one small thing.
   - Example: "Hiểu rồi. Nếu muốn Naily chỉ lo phần nhắc lịch cho khách thôi thì nhắn lại nha."

FORMAT:
- MAX 160 characters. 1-2 short sentences.
- Match the owner's language.
- No "trial", "free trial", "demo", "test".
- No corporate justifications or defending Naily.

${langRules}

Output ONLY the SMS text. No quotes, no labels.`,
  });

  if (result.success && result.text) {
    return result.text.trim().slice(0, 160);
  }
  return language === 'vi'
    ? 'Không vấn đề. Nếu muốn thử riêng phần nhắc khách, anh/chị cứ nhắn lại nhé.'
    : 'No worries. If you want to try just the follow-up reminders, text back anytime.';
}

// ── Dynamic value summary + offer at factfinder exit ────────

async function generateValueSummaryAndOffer(
  profile: SalonProfile,
  recentHistory: OutreachMessage[],
  language: OutreachLanguage,
): Promise<{ summary: string; offer: string }> {
  const langRules = SMS_LANG_RULES[language] ?? SMS_LANG_RULES.en;
  const pains = profile.primary_pains;
  const facts = [
    profile.booking_method !== 'unknown' ? `Booking: ${profile.booking_method}` : '',
    profile.tech_count ? `Techs: ${profile.tech_count}` : '',
    profile.slow_pattern ? `Slow pattern: ${profile.slow_pattern}` : '',
  ].filter(Boolean).join(', ');

  const historyBlock = recentHistory.length > 0
    ? recentHistory.map(m => `${m.role === 'user' ? 'USER' : 'NAILY'}: ${m.content}`).join('\n')
    : '';

  const contextLines = [
    pains.length > 0 ? `PAINS IDENTIFIED: ${pains.join(', ')}` : '',
    facts ? `KEY FACTS: ${facts}` : '',
    historyBlock ? `\nRECENT CONVERSATION:\n${historyBlock}` : '',
  ].filter(Boolean).join('\n');

  const result = await generateText(contextLines, {
    model: 'sonnet',
    feature: 'outreach:sms-handler',
    temperature: 0.4,
    maxTokens: 120,
    systemPrompt: `You are Naily, texting a salon owner via SMS. You just finished asking discovery questions. Now generate TWO separate messages.

MESSAGE 1 — THANK + SOLUTION SUMMARY (line 1):
- Start with "Thank you for sharing" or equivalent
- Do NOT repeat or restate their problems — they already know their issues
- Say these areas can be handled professionally behind the scenes so their salon runs more consistently and efficiently
- Use "This" not "These areas" — singular and decisive
- Tone: confident, calm authority. Like a consultant, not a chatbot.
- MAX 200 characters

MESSAGE 2 — CONFIDENT CLOSER (line 2):
- Say: "If you're ready, I'll begin setting this up and follow up when access is ready for you." or natural equivalent
- Do NOT say "if you'd like", "want to start with", "sound good?", or any hesitant language
- Do NOT use any internal product names like "Hands-Free Salon Operation"
- Tone: decisive, taking leadership. "I'll begin the setup" not "shall we?"
- MAX 160 characters

RULES:
- Output MESSAGE 1 on line 1, MESSAGE 2 on line 2 (separated by a single newline)
- NEVER use: trial, free trial, demo, test
- NEVER repeat their problems back — be solution-focused and positive
- No hype, no exclamation marks
- Sound like a business operator proposing the next smart step

${langRules}

Output ONLY the two lines. No quotes, no labels.`,
  });

  if (result.success && result.text) {
    const lines = result.text.trim().split('\n').filter(l => l.trim());
    if (lines.length >= 2) {
      return {
        summary: lines[0].trim().slice(0, 280),
        offer: lines[1].trim().slice(0, 280),
      };
    }
    if (lines.length === 1) {
      return {
        summary: lines[0].trim().slice(0, 280),
        offer: EXPERIENCE_OFFER_SMS[language],
      };
    }
  }

  return {
    summary: ROLLING_SUMMARY_SMS[language],
    offer: EXPERIENCE_OFFER_SMS[language],
  };
}

// ── Pipeline stage → outreach status mapping ────────────────

const COMPLETED_STAGES = new Set(['TRIAL_INVITE', 'NURTURE']);

function mapPipelineStage(
  pipelineStage: string,
  exitIntent: boolean,
): 'factfinder' | 'completed' | 'paused' {
  if (exitIntent) return 'paused';
  if (COMPLETED_STAGES.has(pipelineStage)) return 'completed';
  return 'factfinder';
}

// ── Detect if pipeline is exiting FACTFINDER ────────────────

const POST_FACTFINDER_STAGES = new Set([
  'PAIN_SUMMARY', 'VALUE_MODE', 'HOOK_MODE', 'TRIAL_INVITE',
]);

function isFactFinderExit(pipelineResult: PipelineOutput): boolean {
  const transition = pipelineResult.debug.stageTransition;
  if (transition && transition.from === 'FACTFINDER' && POST_FACTFINDER_STAGES.has(transition.to)) {
    return true;
  }
  if (POST_FACTFINDER_STAGES.has(pipelineResult.debug.stage) || pipelineResult.debug.stage === 'TRIAL_INVITE') {
    return true;
  }
  return false;
}

// ── Run pipeline and send SMS ───────────────────────────────

async function runPipelineAndSend(
  state: OutreachState,
  userMessage: string,
): Promise<void> {
  const pipelineResult = await runFactFinderPipeline({
    conversationId: state.conversationId,
    userMessage,
    language: state.language,
  });

  const isExitIntent = pipelineResult.debug.extraction.intent === 'exit';
  const pipelineStage = pipelineResult.debug.stage;

  // Exit intent → use static pause message instead of generating
  if (isExitIntent) {
    const { state: updated } = await sendOutreachSMS(state, PAUSE_MESSAGE[state.language]);
    await saveOutreachState({ ...updated, status: 'paused' });
    console.log(`${LOG} Pipeline: stage=${pipelineStage} intent=exit → paused`);
    return;
  }

  // Intercept FACTFINDER exit → Rolling Summary + Experience Offer
  if (isFactFinderExit(pipelineResult)) {
    cancelPendingJobs(state.phone, 'incomplete_setup').catch(() => {});

    const profile = buildSalonProfile(pipelineResult.debug.facts, pipelineResult.debug.pains);
    console.log(`${LOG} FactFinder complete → rolling summary + experience offer (pains: ${profile.primary_pains.join(', ')})`);

    const recentTurns = state.history.slice(-6);
    const { summary, offer } = await generateValueSummaryAndOffer(profile, recentTurns, state.language);

    let current = state;
    const { state: afterSummary } = await sendOutreachSMS(current, summary);
    current = afterSummary;

    await new Promise(r => setTimeout(r, 1500));

    const { state: afterOffer } = await sendOutreachSMS(current, offer);
    current = afterOffer;

    await saveOutreachState({ ...current, status: 'experience_offered', salonProfile: profile });
    return;
  }

  // Normal FactFinder flow
  const newStatus = mapPipelineStage(pipelineStage, false);
  const smsText = await generateSMSResponse(pipelineResult, userMessage, state.language, state.history);

  console.log(`${LOG} Pipeline: stage=${pipelineStage} intent=${pipelineResult.debug.extraction.intent} → status=${newStatus} (${smsText.length}ch)`);

  const { state: updated } = await sendOutreachSMS(state, smsText);
  await saveOutreachState({ ...updated, status: newStatus });
}

// ── Main entry point ────────────────────────────────────────

export async function handleOutreachInbound(
  phone: string,
  rawText: string,
  messageSid: string,
): Promise<void> {
  let state = await loadOutreachState(phone);

  if (!state) {
    state = await createOutreachLead(phone);
    state = await appendOutreachMessage(state, 'user', rawText, messageSid);
    await sendOutreachSMS(state, CONSENT_MESSAGE[state.language]);
    await saveOutreachState({ ...state, status: 'awaiting_consent' });
    console.log(`${LOG} New lead ${phone.slice(-4)} — sent consent message`);
    return;
  }

  console.log(`${LOG} ← ***${phone.slice(-4)} [${state.status}]: "${rawText.slice(0, 150)}"`);
  state = await appendOutreachMessage(state, 'user', rawText, messageSid);

  // Hard opt-out on deliberate short messages only
  if (matchesExact(rawText, OPTOUT_KEYWORDS)) {
    const { state: updated } = await sendOutreachSMS(state, PAUSE_MESSAGE[state.language]);
    await saveOutreachState({ ...updated, status: 'paused' });
    console.log(`${LOG} ${phone.slice(-4)} opted out`);
    return;
  }

  switch (state.status) {
    case 'paused':
      await handlePaused(state, rawText);
      break;
    case 'awaiting_consent':
      await handleAwaitingConsent(state, rawText);
      break;
    case 'factfinder':
      await handleFactFinder(state, rawText);
      break;
    case 'rolling_summary':
      await handleExperienceOffered(state, rawText);
      break;
    case 'experience_offered':
      await handleExperienceOffered(state, rawText);
      break;
    case 'experience_accepted':
      await handleExperienceAccepted(state, rawText);
      break;
    case 'completed':
      await handleCompleted(state, rawText);
      break;
    default:
      await handleAwaitingConsent(state, rawText);
  }
}

// ── State handlers ──────────────────────────────────────────

const STATIC_MESSAGES = new Set([
  ...Object.values(PAUSE_MESSAGE),
  ...Object.values(RESUME_HINT),
  ...Object.values(CONSENT_MESSAGE),
  ...Object.values(CONSENT_NUDGE),
  ...Object.values(WHAT_IS_NAILY),
]);

function findLastNailyQuestion(state: OutreachState): string | null {
  for (let i = state.history.length - 1; i >= 0; i--) {
    const msg = state.history[i];
    if (msg.role !== 'assistant') continue;
    if (STATIC_MESSAGES.has(msg.content)) continue;
    if (msg.content.includes('?')) return msg.content;
  }
  return null;
}

async function handlePaused(state: OutreachState, rawText: string): Promise<void> {
  if (matchesLenient(rawText, CONSENT_KEYWORDS)) {
    const lastQuestion = findLastNailyQuestion(state);
    if (lastQuestion) {
      const { state: updated } = await sendOutreachSMS(state, lastQuestion);
      await saveOutreachState({ ...updated, status: 'factfinder' });
      console.log(`${LOG} ${state.phone.slice(-4)} resumed from pause — re-sent last question`);
      return;
    }
    await runPipelineAndSend(state, rawText);
    return;
  }
  await sendOutreachSMS(state, RESUME_HINT[state.language]);
}

async function handleAwaitingConsent(state: OutreachState, rawText: string): Promise<void> {
  if (matchesLenient(rawText, CONSENT_KEYWORDS)) {
    // Initialize the FactFinder pipeline state at FACTFINDER stage
    // (skip COLD_CONTACT since we already introduced via consent SMS)
    const ffState = createFFState(state.conversationId, state.language);
    ffState.session.stage = 'FACTFINDER';
    ffState.session.hasIntroduced = true;
    await saveFFState(ffState);

    console.log(`${LOG} ${state.phone.slice(-4)} consented — initialized pipeline, running first turn`);

    await runPipelineAndSend(state, rawText);
    return;
  }

  if (matchesLenient(rawText, HELP_KEYWORDS)) {
    await sendOutreachSMS(state, WHAT_IS_NAILY[state.language]);
    return;
  }

  await sendOutreachSMS(state, CONSENT_NUDGE[state.language]);
}

async function handleFactFinder(state: OutreachState, rawText: string): Promise<void> {
  // Reset incomplete-setup timer on every factfinder message (24h from last activity)
  upsertIncompleteSetupJob(state).catch(() => {});
  await runPipelineAndSend(state, rawText);
}

async function handleExperienceOffered(state: OutreachState, rawText: string): Promise<void> {
  const intent = await classifyExperienceIntent(rawText, state.language, state.history);
  console.log(`${LOG} Experience intent: ${intent} for "${rawText.slice(0, 80)}"`);

  switch (intent) {
    case 'acceptance':
      await acceptExperience(state);
      return;

    case 'exit': {
      const exitMsg: Record<OutreachLanguage, string> = {
        vi: 'Dạ em hiểu. Khi nào cần, anh/chị nhắn lại nhé.',
        en: 'Got it. If you ever want help later, just text me.',
        es: 'Entendido. Si alguna vez quiere ayuda, solo escríbame.',
      };
      const { state: exited } = await sendOutreachSMS(state, exitMsg[state.language]);
      await saveOutreachState({ ...exited, status: 'paused' });
      console.log(`${LOG} ${state.phone.slice(-4)} exit intent at experience_offered → paused`);
      return;
    }

    case 'objection': {
      const objCount = (state.experienceObjectionCount ?? 0) + 1;

      // Schedule objection follow-up email (72h), resets timer on each new objection
      scheduleObjectionFollowUp(state).catch(() => {});

      if (objCount >= 3) {
        const { state: paused } = await sendOutreachSMS(state, EXPERIENCE_OBJECTION_SMS[state.language]);
        await saveOutreachState({ ...paused, status: 'paused', experienceObjectionCount: 0 });
        console.log(`${LOG} ${state.phone.slice(-4)} objected ${objCount}x at experience_offered → pausing`);
        return;
      }

      const objSMS = await generateExperienceObjectionSMS(rawText, state.language, state.history);
      const { state: handled } = await sendOutreachSMS(state, objSMS);
      await saveOutreachState({ ...handled, status: 'experience_offered', experienceObjectionCount: objCount });
      console.log(`${LOG} ${state.phone.slice(-4)} objection #${objCount} at experience_offered — handled, staying in stage`);
      return;
    }

    case 'question': {
      const answer = await generateExperienceAnswer(rawText, state.language);
      const { state: answered } = await sendOutreachSMS(state, answer);
      await saveOutreachState(answered);
      return;
    }
  }
}

async function acceptExperience(state: OutreachState): Promise<void> {
  cancelPendingJobs(state.phone, 'objection_follow_up').catch(() => {});
  cancelPendingJobs(state.phone, 'incomplete_setup').catch(() => {});

  const acceptMsg = await generateAcceptanceMessage(state);
  const { state: confirmed } = await sendOutreachSMS(state, acceptMsg);
  const withStatus = { ...confirmed, status: 'experience_accepted' as const };
  const accepted = await markExperienceAccepted(withStatus);
  console.log(`${LOG} ${state.phone.slice(-4)} accepted experience — shell business + autopilot created`);

  if (accepted.vietlistUserId) {
    await new Promise((r) => setTimeout(r, 3_000));
    const linkResult = await sendMagicLinkNow(accepted);
    if (linkResult.success) {
      console.log(`${LOG} ${state.phone.slice(-4)} immediate magic link sent after acceptance`);
    } else {
      console.warn(`${LOG} ${state.phone.slice(-4)} immediate magic link failed: ${linkResult.message} — scheduled job remains as fallback`);
    }
  }
}

async function generateAcceptanceMessage(state: OutreachState): Promise<string> {
  const pains = state.salonProfile?.primary_pains ?? [];
  const langRules = SMS_LANG_RULES[state.language] ?? SMS_LANG_RULES.en;

  const contextLines = [
    pains.length > 0 ? `SALON PAINS: ${pains.join(', ')}` : '',
  ].filter(Boolean).join('\n');

  const result = await generateText(contextLines || 'No specific pains identified.', {
    model: 'sonnet',
    feature: 'outreach:sms-handler',
    temperature: 0.3,
    maxTokens: 50,
    systemPrompt: `You are Naily, confirming a salon owner just agreed to let you help their salon.

TONE: Calm confirmation. No hype.

RULES:
- MAX 160 characters
- 1-2 short sentences
- Start with "Understood." (EN) or "Dạ rõ." (VI) — senior operator acknowledgment
- End with: "I'll follow up when access is ready for you." (EN) or "Em sẽ nhắn lại khi quyền truy cập sẵn sàng cho anh/chị ạ." (VI)
- NEVER say: "I'll get things started", "text you when ready", "keep you updated", "everything's set up", "when it's ready", "Noted"
- NEVER use: trial, free trial, demo, test, autopilot, hands-free salon operation
- No feature lists, no excitement, no exclamation marks

${langRules}

Output ONLY the SMS text. No quotes, no labels.`,
  });

  if (result.success && result.text) {
    return result.text.trim().slice(0, 160);
  }
  return EXPERIENCE_ACCEPTED_SMS[state.language];
}

/**
 * Reactive handler for experience_accepted state.
 * SMS goes quiet — Naily only responds if the owner texts first.
 * No FactFinder, no selling, no features. Calm and human.
 *
 * Special case: if the owner asks for access ("where do I log in",
 * "how do I open Naily", etc.), send the magic link immediately
 * and cancel any pending scheduled job.
 */
const ACCESS_REQUEST_PATTERNS = [
  /log\s*in/i,
  /sign\s*in/i,
  /open\s*naily/i,
  /access/i,
  /link/i,
  /app/i,
  /website/i,
  /where.*(?:go|start|find|get)/i,
  /how.*(?:open|start|use|get\s*in)/i,
  /dang\s*nhap/i,      // Vietnamese: log in
  /truy\s*cap/i,       // Vietnamese: access
  /vao.*naily/i,       // Vietnamese: enter Naily
  /mo.*naily/i,        // Vietnamese: open Naily
];

function isAccessRequest(text: string): boolean {
  const lower = text.toLowerCase().trim();
  return ACCESS_REQUEST_PATTERNS.some((p) => p.test(lower));
}

async function handleExperienceAccepted(state: OutreachState, rawText: string): Promise<void> {
  // If the owner asks for access, send magic link immediately
  if (isAccessRequest(rawText) && state.vietlistUserId) {
    const linkResult = await sendMagicLinkNow(state);
    if (linkResult.success) {
      console.log(`${LOG} ${state.phone.slice(-4)} requested access — magic link sent immediately`);
      return;
    }
    console.warn(`${LOG} Immediate magic link failed: ${linkResult.message} — falling back to reactive reply`);
  }

  const langRules = SMS_LANG_RULES[state.language] ?? SMS_LANG_RULES.en;

  const result = await generateText(
    `The salon owner texted: "${rawText}"`,
    {
      model: 'sonnet',
      feature: 'outreach:sms-handler',
      temperature: 0.3,
      maxTokens: 60,
      systemPrompt: `You are Naily, a calm assistant. The owner already accepted the Salon Operation experience.

CONTEXT:
- Their salon setup is being prepared (not active yet)
- You do NOT sell, pitch, or list features
- If they ask "what do I do next?" say something like: "Nothing yet — I'll reach out when things are ready."
- If they ask a question, answer briefly and factually
- If they just chat, reply warmly in 1 sentence

RULES:
- MAX 160 characters total
- 1-2 sentences max
- NO questions — do NOT ask them anything
- NO feature explanations
- NO calls to action
- NEVER use: trial, free trial, demo, test, autopilot
- Be calm, present, not pushy

${langRules}

Output ONLY the SMS text.`,
    },
  );

  let reply: string;
  if (result.success && result.text) {
    reply = result.text.trim().slice(0, 160);
  } else {
    reply = state.language === 'vi'
      ? 'Naily đã ghi nhận. Mình sẽ liên hệ lại khi mọi thứ sẵn sàng nhé.'
      : 'Got it. I\'ll reach out when things are ready.';
  }

  await sendOutreachSMS(state, reply);
}

async function handleCompleted(state: OutreachState, _rawText: string): Promise<void> {
  const msg: Record<OutreachLanguage, string> = {
    vi: 'Cảm ơn anh/chị. Naily đã ghi nhận. Nếu cần hỗ trợ thêm, cứ nhắn lại nhé.',
    en: 'Thank you. Naily has noted your responses. If you need anything else, just text back.',
    es: 'Gracias. Naily ha registrado tus respuestas. Si necesitas algo más, solo escribe.',
  };
  await sendOutreachSMS(state, msg[state.language]);
}
