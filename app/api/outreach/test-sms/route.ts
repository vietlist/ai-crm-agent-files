/**
 * POST /api/outreach/test-sms
 *
 * Test endpoint that simulates the full outreach SMS flow:
 * 1. Resolves user/conversation (cookie-based, persistent across turns)
 * 2. Initializes FactFinder state at FACTFINDER stage on first turn
 * 3. Runs the real pipeline (extraction, intent, stages, memory)
 * 4. Generates SMS-native response with strict constraints
 *
 * Returns both the raw pipeline message and the SMS version for comparison.
 * NOT for production — no auth required.
 */

import { NextRequest, NextResponse } from 'next/server';
import { generateText } from '@/lib/(atoms)/ai/bedrock';
import { db } from '@/lib/(atoms)/db/prisma';
import { runFactFinderPipeline } from '@/lib/fact-finder/pipeline';
import {
  saveState as saveFFState,
  loadState as loadFFState,
} from '@/lib/fact-finder/state-manager';
import type { PipelineOutput, FactStore, PainPointState, TopicState } from '@/lib/fact-finder/types';
import type { SalonProfile } from '@/lib/outreach/types';

const SESSION_COOKIE = 'naily-sms-test';
const COOKIE_MAX_AGE = 60 * 60 * 24;

interface TestRequest {
  message: string;
  conversationId?: string;
  language?: string;
}

interface ConversationEntry {
  role: 'user' | 'assistant';
  content: string;
}

function generateId(prefix: string): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${ts}${rand}`;
}

async function resolveUser(cookieUid: string | undefined) {
  if (cookieUid) {
    const existing = await db.user.findFirst({ where: { id: cookieUid } });
    if (existing) return existing;
  }
  return db.user.create({
    data: {
      id: generateId('usr'),
      lifecycleStage: 'anonymous',
      productContext: 'naily-outreach',
    },
  });
}

async function resolveConversation(
  conversationId: string | undefined,
  userId: string,
) {
  if (conversationId) {
    const existing = await db.conversation.findFirst({
      where: { id: conversationId, userId },
    });
    if (existing) return existing;
  }
  return db.conversation.create({
    data: {
      id: generateId('conv'),
      userId,
      product: 'naily-outreach',
      title: 'SMS Pipeline Test',
      status: 'active',
    },
  });
}

// ── SMS generation (mirrors handler.ts generateSMSResponse) ──

const FACTFINDER_OPENER: Record<string, string> = {
  vi: 'Hiện tại khách thường đặt lịch với tiệm mình bằng cách nào?',
  en: 'How do clients usually book with your salon right now?',
  es: '¿Cómo reservan normalmente los clientes en su salón?',
};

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

const SMS_LANG_RULES: Record<string, string> = {
  vi: `Write ENTIRELY in Vietnamese (tiếng Việt).
Use "anh/chị" for the owner. Use "chúng tôi" for SmartSalon. No "bạn", no "mình", no "nhé", no "nha".
Professional consultant tone. No casual language.`,
  en: `Write in English. Professional, warm, brief. Use contractions naturally.`,
  es: `Write entirely in Spanish. Professional, warm, brief.`,
};

async function generateObjectionSMSTest(
  pipeline: PipelineOutput,
  userMessage: string,
  language: string,
  conversationHistory: ConversationEntry[],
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

async function generateExperienceObjectionSMSTest(
  userMessage: string,
  language: string,
  conversationHistory: ConversationEntry[],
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

async function generateSMSFromPipeline(
  pipeline: PipelineOutput,
  userMessage: string,
  language: string,
  conversationHistory: ConversationEntry[],
): Promise<string> {
  const ctx = pipeline.debug.responseContext;
  const extraction = pipeline.debug.extraction;
  const stage = pipeline.debug.stage;

  // First FactFinder turn: use the locked neutral opener (bypasses LLM entirely)
  const isFirstTurn = conversationHistory.filter(m => m.role === 'assistant').length === 0;
  if (isFirstTurn) {
    return FACTFINDER_OPENER[language] ?? FACTFINDER_OPENER.en;
  }

  const langRules = SMS_LANG_RULES[language] ?? SMS_LANG_RULES.en;

  // Objection turn: generate objection-aware SMS instead of fact-collection question
  if (ctx.isObjectionTurn) {
    return generateObjectionSMSTest(pipeline, userMessage, language, conversationHistory);
  }

  // Price inquiry: locked deflection that explains why we're asking questions
  const PRICE_RE = /\b(price|pricing|cost|how much|fee|charge|rate|giá|bao nhiêu|tiền|phí)\b/i;
  if (extraction.intent === 'product_inquiry' && PRICE_RE.test(userMessage)) {
    const PRICE_DEFLECT: Record<string, string> = {
      vi: 'Giá phụ thuộc vào quy mô tiệm, nên Naily đang hỏi để hiểu rõ hơn và tư vấn chính xác. Tiệm anh/chị hiện có bao nhiêu thợ?',
      en: 'Pricing depends on your salon\'s setup, so I\'m asking a few questions to give you an accurate answer. How many techs does your salon have?',
      es: 'El precio depende de cómo opera su salón, por eso hago unas preguntas para darle una respuesta exacta. ¿Cuántos técnicos tiene?',
    };
    return PRICE_DEFLECT[language] ?? PRICE_DEFLECT.en;
  }

  // Pipeline-aware topic context
  const topics = pipeline.debug.topics;
  const activeTopicId = ctx.nextTopicId;
  const topicRelevance = extraction.topicRelevance;

  let questionDirective = ctx.questionToAsk;

  if (topicRelevance === 'new_topic') {
    questionDirective = `IMPORTANT: The user just introduced a new topic. Follow THEIR thread first — ask a follow-up about what they said. Do NOT change the subject.\n\nPipeline suggestion (use as fallback only): ${ctx.questionToAsk}`;
  }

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

  contextLines.push(`REFERENCE (pipeline response, DO NOT copy verbatim — adapt for SMS): ${pipeline.message.slice(0, 300)}`);

  if (extraction.painCodes.length > 0) {
    contextLines.push(`PAINS DETECTED: ${extraction.painCodes.join(', ')}`);
  }
  if (ctx.productInquiryKB) {
    contextLines.push(`PRODUCT KB: ${ctx.productInquiryKB.slice(0, 200)}`);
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
- Max 2 sentences: [optional 1 short neutral sentence] + [1 concrete question]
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

// ── Salon profile builder (mirrors handler.ts) ──────────────

const PAIN_LABELS: Record<string, string> = {
  P_R01: 'missed bookings', P_R02: 'retention / no-shows',
  P_R03: 'empty slots / slow days', P_R04: 'low rebooking',
  P_O01: 'communication overload', P_O02: 'floor chaos / rush management',
  P_O03: 'owner bottleneck', P_O04: 'walk-in management', P_O05: 'uneven demand',
  P_V01: 'low online visibility', P_V02: 'review management', P_V03: 'social media consistency',
};

function buildTestSalonProfile(
  facts: FactStore,
  pains: Record<string, PainPointState>,
): SalonProfile {
  const confirmed = Object.values(pains).filter((p: PainPointState) => p.status === 'confirmed');
  const codeArr = confirmed.map((p: PainPointState) => p.code);
  const codes = new Set(codeArr);
  return {
    booking_method: facts.bookingChannels ?? 'unknown',
    tech_count: facts.staffCount ?? null,
    busy_pattern: facts.additionalFacts?.['busy_pattern'] ?? (codes.has('P_O05') ? 'weekends' : null),
    slow_pattern: facts.additionalFacts?.['slow_pattern'] ?? (codes.has('P_R03') ? 'weekdays' : null),
    retention_issue: codes.has('P_R02') || codes.has('P_R04'),
    visibility_issue: codeArr.some(c => c.startsWith('P_V')),
    review_handling: facts.additionalFacts?.['review_handling'] ?? (codes.has('P_V02') ? 'inconsistent' : null),
    primary_pains: confirmed.slice(0, 5).map((p: PainPointState) => PAIN_LABELS[p.code] ?? p.code),
    confidence_level: confirmed.length >= 3 ? 'high' : confirmed.length >= 2 ? 'medium' : 'low',
    ready_for_experience: confirmed.length >= 2,
  };
}

// ── FactFinder exit detection (mirrors handler.ts) ──────────

const POST_FF_STAGES = new Set(['PAIN_SUMMARY', 'VALUE_MODE', 'HOOK_MODE', 'TRIAL_INVITE']);

function isFactFinderExit(pipeline: PipelineOutput): boolean {
  const t = pipeline.debug.stageTransition;
  if (t && t.from === 'FACTFINDER' && POST_FF_STAGES.has(t.to)) return true;
  if (POST_FF_STAGES.has(pipeline.debug.stage)) return true;
  return false;
}

// ── Locked SMS copy for post-FactFinder phases ──────────────

const ROLLING_SUMMARY_SMS: Record<string, string> = {
  vi: 'Cảm ơn anh/chị đã chia sẻ. Tất cả có thể được xử lý chuyên nghiệp phía sau để tiệm mình vận hành ổn định và hiệu quả hơn.',
  en: 'Thank you for sharing. This can be handled professionally behind the scenes so your salon runs more consistently and efficiently.',
};

const EXPERIENCE_OFFER_SMS: Record<string, string> = {
  vi: 'Cảm ơn anh/chị đã chia sẻ. Tất cả có thể được xử lý chuyên nghiệp phía sau để tiệm mình vận hành ổn định và hiệu quả hơn. Nếu anh/chị sẵn sàng, em sẽ bắt đầu thiết lập và nhắn lại khi quyền truy cập sẵn sàng cho mình.',
  en: "Thank you for sharing. This can be handled professionally behind the scenes so your salon runs more consistently and efficiently. If you're ready, I'll begin setting this up and follow up when access is ready for you.",
};

async function generateTestValueSummaryAndOffer(
  profile: SalonProfile,
  recentHistory: ConversationEntry[],
  language: string,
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
        offer: EXPERIENCE_OFFER_SMS[language] ?? EXPERIENCE_OFFER_SMS.en,
      };
    }
  }

  return {
    summary: ROLLING_SUMMARY_SMS[language] ?? ROLLING_SUMMARY_SMS.en,
    offer: EXPERIENCE_OFFER_SMS[language] ?? EXPERIENCE_OFFER_SMS.en,
  };
}

const EXPERIENCE_ACCEPTED_SMS_FALLBACK: Record<string, string> = {
  vi: 'Dạ rõ. Em sẽ bắt đầu thiết lập và nhắn lại khi quyền truy cập sẵn sàng cho anh/chị ạ.',
  en: "Understood. I'll begin setting this up and follow up when access is ready for you.",
};

async function generateTestAcceptanceMessage(
  language: string,
  salonProfile: SalonProfile | null,
): Promise<string> {
  const pains = salonProfile?.primary_pains ?? [];
  const langRules = SMS_LANG_RULES[language] ?? SMS_LANG_RULES.en;

  const contextLines = [
    pains.length > 0 ? `SALON PAINS: ${pains.join(', ')}` : '',
  ].filter(Boolean).join('\n');

  const result = await generateText(contextLines || 'No specific pains identified.', {
    model: 'sonnet',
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
  return EXPERIENCE_ACCEPTED_SMS_FALLBACK[language] ?? EXPERIENCE_ACCEPTED_SMS_FALLBACK.en;
}

// ── LLM intent classification for experience offer replies ──

type ExperienceIntent = 'acceptance' | 'objection' | 'question' | 'exit';

async function classifyExperienceOfferIntent(
  userMessage: string,
  conversationHistory: ConversationEntry[],
): Promise<ExperienceIntent> {
  const historyTurns = conversationHistory.slice(-6);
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

async function generateExperienceOfferAnswer(
  userMessage: string,
  language: string,
): Promise<string> {
  const langRules = SMS_LANG_RULES[language] ?? SMS_LANG_RULES.en;
  const result = await generateText(
    `User asked: "${userMessage}"`,
    {
      model: 'sonnet',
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

async function generatePostAcceptanceReply(
  userMessage: string,
  language: string,
): Promise<string> {
  const langRules = SMS_LANG_RULES[language] ?? SMS_LANG_RULES.en;
  const result = await generateText(
    `The salon owner texted: "${userMessage}"`,
    {
      model: 'sonnet',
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

  if (result.success && result.text) {
    return result.text.trim().slice(0, 160);
  }
  return language === 'vi'
    ? 'Naily đã ghi nhận. Mình sẽ liên hệ lại khi mọi thứ sẵn sàng nhé.'
    : 'Got it. I\'ll reach out when things are ready.';
}

// ── Route handler ────────────────────────────────────────────

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as TestRequest;
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (!message) {
      return Response.json({ error: 'Message is required' }, { status: 400 });
    }

    const language = body.language ?? 'en';

    const cookieUid = request.cookies.get(SESSION_COOKIE)?.value;
    const user = await resolveUser(cookieUid);
    const conversation = await resolveConversation(body.conversationId, user.id);

    // Read conversation-level metadata to track outreach status
    const convMeta = ((await db.conversation.findUnique({
      where: { id: conversation.id },
      select: { metadata: true },
    }))?.metadata ?? {}) as Record<string, unknown>;
    const outreachStatus = (convMeta.testStatus as string) ?? 'factfinder';

    // Initialize FactFinder state at FACTFINDER stage on first turn
    const existingFF = await loadFFState(conversation.id);
    if (existingFF.session.turnCount === 0 && existingFF.session.stage === 'COLD_CONTACT') {
      existingFF.session.stage = 'FACTFINDER';
      existingFF.session.hasIntroduced = true;
      existingFF.session.language = language;
      await saveFFState(existingFF);
    }

    // Load conversation history (actual SMS messages from prior turns)
    const priorMessages = await db.message.findMany({
      where: { conversationId: conversation.id },
      orderBy: { createdAt: 'asc' },
    });
    const history: ConversationEntry[] = priorMessages.map((m) => ({
      role: m.role as 'user' | 'assistant',
      content: m.content,
    }));

    // Persist the user's message
    await db.message.create({
      data: { conversationId: conversation.id, role: 'user', content: message },
    });
    history.push({ role: 'user', content: message });

    // ── Handle post-acceptance reactive replies ──
    if (outreachStatus === 'experience_accepted') {
      const smsText = await generatePostAcceptanceReply(message, language);

      await db.message.create({
        data: { conversationId: conversation.id, role: 'assistant', content: smsText },
      });

      const res = NextResponse.json({
        conversationId: conversation.id,
        raw: { message: smsText, chars: smsText.length },
        sms: { message: smsText, chars: smsText.length },
        debug: {
          stage: 'EXPERIENCE_ACCEPTED',
          intent: 'reactive',
          pains: [],
          turnCount: history.filter(h => h.role === 'user').length,
          questionToAsk: '',
        },
      });
      res.cookies.set(SESSION_COOKIE, user.id, {
        httpOnly: true, sameSite: 'lax', path: '/', maxAge: COOKIE_MAX_AGE,
        secure: process.env.NODE_ENV === 'production',
      });
      return res;
    }

    // ── Handle post-FactFinder states ──
    if (outreachStatus === 'experience_offered') {
      const intent = await classifyExperienceOfferIntent(message, history);
      const salonProfile = (convMeta.salonProfile as SalonProfile | undefined) ?? null;

      let smsText: string;
      let newStatus: string;

      switch (intent) {
        case 'acceptance':
          smsText = await generateTestAcceptanceMessage(language, salonProfile);
          newStatus = 'experience_accepted';
          break;

        case 'exit': {
          const exitMsg: Record<string, string> = {
            vi: 'Dạ em hiểu. Khi nào cần, anh/chị nhắn lại nhé.',
            en: 'Got it. If you ever want help later, just text me.',
            es: 'Entendido. Si alguna vez quiere ayuda, solo escríbame.',
          };
          smsText = exitMsg[language] ?? exitMsg.en;
          newStatus = 'paused';
          break;
        }

        case 'objection': {
          const objCount = ((convMeta.experienceObjectionCount as number) ?? 0) + 1;
          if (objCount >= 3) {
            smsText = language === 'vi'
              ? 'Không sao. Khi nào anh/chị muốn tìm hiểu, cứ nhắn lại nhé.'
              : 'No problem at all. If you change your mind, just text back.';
            newStatus = 'paused';
          } else {
            smsText = await generateExperienceObjectionSMSTest(message, language, history);
            newStatus = 'experience_offered';
          }
          convMeta.experienceObjectionCount = objCount;
          break;
        }

        default: {
          smsText = await generateExperienceOfferAnswer(message, language);
          newStatus = 'experience_offered';
          break;
        }
      }

      await db.message.create({
        data: { conversationId: conversation.id, role: 'assistant', content: smsText },
      });
      await db.conversation.update({
        where: { id: conversation.id },
        data: { metadata: { ...convMeta, testStatus: newStatus } },
      });

      const stageLabel = newStatus === 'experience_accepted' ? 'EXPERIENCE_ACCEPTED'
        : newStatus === 'paused' ? `PAUSED (${intent})` : 'EXPERIENCE_OFFERED';
      const res = NextResponse.json({
        conversationId: conversation.id,
        raw: { message: smsText, chars: smsText.length },
        sms: { message: smsText, chars: smsText.length },
        debug: {
          stage: stageLabel,
          intent,
          pains: [],
          turnCount: history.filter(h => h.role === 'user').length,
          questionToAsk: '',
        },
      });
      res.cookies.set(SESSION_COOKIE, user.id, {
        httpOnly: true, sameSite: 'lax', path: '/', maxAge: COOKIE_MAX_AGE,
        secure: process.env.NODE_ENV === 'production',
      });
      return res;
    }

    // ── Run FactFinder pipeline ──
    const pipelineResult = await runFactFinderPipeline({
      conversationId: conversation.id,
      userMessage: message,
      language,
    });

    // ── Check for FactFinder exit → Rolling Summary + Experience Offer ──
    if (isFactFinderExit(pipelineResult)) {
      const profile = buildTestSalonProfile(pipelineResult.debug.facts, pipelineResult.debug.pains);
      const recentTurns = history.slice(-6);
      const { summary: summaryText, offer: offerText } = await generateTestValueSummaryAndOffer(profile, recentTurns, language);
      const combined = `${summaryText}\n\n${offerText}`;

      await db.message.create({
        data: { conversationId: conversation.id, role: 'assistant', content: summaryText },
      });
      await db.message.create({
        data: { conversationId: conversation.id, role: 'assistant', content: offerText },
      });
      await db.conversation.update({
        where: { id: conversation.id },
        data: { metadata: { ...convMeta, testStatus: 'experience_offered', salonProfile: profile as any } },
      });

      const allPains = Object.values(pipelineResult.debug.pains)
        .filter((p: PainPointState) => p.status === 'confirmed')
        .map((p: PainPointState) => p.code);

      const res = NextResponse.json({
        conversationId: conversation.id,
        raw: { message: pipelineResult.message, chars: pipelineResult.message.length },
        sms: { message: combined, chars: combined.length },
        debug: {
          stage: 'ROLLING_SUMMARY → EXPERIENCE_OFFERED',
          intent: pipelineResult.debug.extraction.intent,
          pains: allPains,
          turnCount: pipelineResult.debug.turnCount,
          questionToAsk: '(experience offer sent)',
          salonProfile: profile,
        },
      });
      res.cookies.set(SESSION_COOKIE, user.id, {
        httpOnly: true, sameSite: 'lax', path: '/', maxAge: COOKIE_MAX_AGE,
        secure: process.env.NODE_ENV === 'production',
      });
      return res;
    }

    // ── Normal FactFinder flow ──
    const smsText = await generateSMSFromPipeline(pipelineResult, message, language, history);

    await db.message.create({
      data: { conversationId: conversation.id, role: 'assistant', content: smsText },
    });

    const res = NextResponse.json({
      conversationId: conversation.id,
      raw: {
        message: pipelineResult.message,
        chars: pipelineResult.message.length,
      },
      sms: {
        message: smsText,
        chars: smsText.length,
      },
      debug: {
        stage: pipelineResult.debug.stage,
        intent: pipelineResult.debug.extraction.intent,
        pains: pipelineResult.debug.extraction.painCodes,
        turnCount: pipelineResult.debug.turnCount,
        questionToAsk: pipelineResult.debug.responseContext.questionToAsk,
      },
    });

    res.cookies.set(SESSION_COOKIE, user.id, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: COOKIE_MAX_AGE,
      secure: process.env.NODE_ENV === 'production',
    });

    return res;
  } catch (error) {
    console.error('[TestSMS] Error:', error);
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}
