import { generateJSON } from '@/lib/(atoms)/ai/bedrock';
import { findPainCandidates } from './embed-cache';
import { getActiveTopic } from './state-manager';
import type { ConversationState, ExtractionResult } from './types';

interface ExtractorInput {
  userMessage: string;
  state: ConversationState;
  selectedChips?: Array<{ label: string; painCodes: string[] }>;
}

interface ExtractorResult {
  extraction: ExtractionResult;
  candidatePains: Array<{
    painCode: string;
    score: number;
    matchedTexts: string[];
    sourceTypes: string[];
  }>;
  durationMs: number;
}

interface ExtractorLLMOutput {
  painCodes: string[];
  intent: ExtractionResult['intent'];
  facts: Record<string, string>;
  sentiment: ExtractionResult['sentiment'];
  topicRelevance: ExtractionResult['topicRelevance'];
  confidenceByPain?: Record<string, number>;
  escalationCategory?: ExtractionResult['escalationCategory'];
  escalationLevel?: ExtractionResult['escalationLevel'];
  visibilityTopicDetected?: ExtractionResult['visibilityTopicDetected'];
  detectedLanguage?: string;
}

const EXTRACTION_SYSTEM_PROMPT = `You are an extraction engine for salon-owner conversations.
Return JSON ONLY.
Your job:
1) Identify pains from the message.
2) Classify user intent based on CURRENT_STAGE (see intent rules below).
3) Extract explicit facts.
4) Determine if message is on-topic for active discovery topic.

INTENT CLASSIFICATION — stage-aware rules:
intent must be one of: answer, question, objection, exit, confirmation, acceptance, offtopic, product_inquiry, crisis

Use "crisis" when the user expresses mental health distress, self-harm, suicidal thoughts, emotional breakdown, or any message suggesting they need psychological support. Examples: "I want to end it all", "I can't take this anymore", "I'm depressed", "I want to hurt myself", "life isn't worth it". This takes HIGHEST PRIORITY over all other intents.

Use "product_inquiry" when the user asks about a SPECIFIC SmartSalon feature, capability, service, OR pricing/cost.
Examples of product_inquiry:
- "Do you write blogs?" / "Do you do SEO?" / "What about my website?"
- "Tell me more about your website service" / "How do you manage social media?"
- "What features do you have?" / "Can you help with marketing?"
- "How much does it cost?" / "What's the pricing?" / "Giá bao nhiêu?" / "Bao nhiêu tiền?"
- "Is it free?" / "What are your plans?" / "Do you have a free tier?"
These ask about a SPECIFIC capability or about pricing/cost.

NOT product_inquiry — classify these as "question" instead:
- "What is this?" / "What's this about?" / "What's going on here?"
- "Who are you?" / "What are you?" / "What is this chat?"
- "How does this work?" / "What am I doing here?"
These are general curiosity about the conversation, NOT about a specific product feature. Classify as "question".

Use "exit" when the user signals they want to stop, leave, or pause the conversation. This includes:
- Saying they are busy, have no time, need to go, or are occupied ("I'm busy", "tôi bận", "bận lắm", "no time right now", "gotta go", "không có thời gian")
- Asking to talk later or be contacted later ("call me later", "hẹn lại", "liên hệ sau", "let's talk another time")
- Saying goodbye or ending the conversation ("bye", "tạm biệt", "thôi", "dừng lại")
- Any form of disengaging from the conversation due to time, attention, or willingness
CRITICAL: "exit" takes priority over "objection" when the user expresses time pressure or desire to leave. A user saying "I'm busy" is NOT objecting to the product — they are ending the conversation. Do NOT classify time-pressure messages as "objection".

Use "confirmation" when the user is agreeing with what was said, validating a summary, or engaging positively ("sounds good", "that's right", "I agree").
Use "acceptance" when the user explicitly commits to taking the next step — trying the product, starting a trial, signing up, or saying "let's do it" / "I'm in" / "set it up". This is STRONGER than confirmation: the user is not just agreeing, they are deciding to act.
Use "answer" only when the user is providing new factual information in response to a discovery question.

Stage-specific guidance for choosing "confirmation" vs "answer":
- FACTFINDER: User shares pain details or answers a discovery question → "answer".
  User agrees with an observation or confirms a pain → "confirmation".
  User asks about a specific SmartSalon feature or capability → "product_inquiry".
  User says they are busy, have no time, need to go → "exit" (ALWAYS — even mid-discovery).
- PAIN_SUMMARY: User says yes / agrees / confirms the summary is accurate → "confirmation".
  User corrects or adds missing pains → "answer".
- VALUE_MODE: User shows interest, picks a solution to explore, says "that sounds good",
  "tell me more", "I like that", or engages positively with the value map → "confirmation".
  User asks a clarifying product question like "how is this different" → "question".
  User asks about a specific feature like "do you do blogs?" → "product_inquiry".
  User raises doubt or pushback → "objection".
- HOOK_MODE: User responds positively to a hook question, expresses desire for the outcome,
  says "yes", "that would be great", "I'd love that" → "confirmation".
  User answers the hook question with detail → "confirmation" (they are engaged).
  User asks about a specific feature → "product_inquiry".
  User pushes back or says "I'm not sure" → "objection".
- TRIAL_INVITE: User agrees to try → "confirmation". User hesitates → "objection".
  User asks about a specific feature → "product_inquiry".

ESCALATION DETECTION — check if the user's message falls into any of these categories:
escalationCategory must be one of: "LEGAL", "CONTRACT", "BILLING_EXCEPTION", "CUSTOM_FEATURE_REQUEST", or null.
escalationLevel must be one of: 1, 2, 3, or null.

- LEGAL: user mentions lawsuits, legal action, attorney, lawyer, regulations, compliance, data privacy laws, GDPR, liability.
  Level 3 always.
- CONTRACT: user asks about contract terms, cancellation clauses, binding agreements, terms of service disputes, refund policies.
  Level 2 if asking general questions. Level 3 if threatening legal action over a contract.
- BILLING_EXCEPTION: user disputes a charge, reports unauthorized billing, asks for refunds, credits, pricing exceptions.
  Level 1 if asking about pricing. Level 2 if disputing a charge or requesting a refund. Level 3 if threatening chargeback or legal action.
- CUSTOM_FEATURE_REQUEST: user asks for a specific feature that doesn't exist, requests custom development, asks for integrations we don't have.
  Level 1 always (flag internally, continue conversation).

If none of these apply, set both to null.

LANGUAGE DETECTION — detect the language the user is writing in.
Set detectedLanguage to the ISO language name (e.g. "en", "vi", "es", "zh", "ko", "ja", "fr").
If the user writes in Vietnamese, set "vi". If English, set "en". If mixed, use the DOMINANT language.
This must ALWAYS be set.

VISIBILITY TOPIC DETECTION — separate from intent classification.
Set visibilityTopicDetected to one of:
- "website" — website, site, online presentation, "clients can't find us"
- "reviews" — reviews, Google reviews, ratings, comments, reputation
- "social_media" — Instagram, Facebook, social DMs/messages, posting
- "blogs_content" — blogs, content writing, SEO articles
- "search_visibility" — SEO, Google presence, online search discoverability
- null if none apply
This field is INDEPENDENT of intent. A message can be product_inquiry and still have visibilityTopicDetected set.
ALWAYS include the visibilityTopicDetected key in output JSON (never omit it).

PAIN EXTRACTION RULES (CRITICAL):
- Extract pain codes that the user EXPLICITLY described or directly confirmed in THIS message.
- The user must have SAID IT or clearly meant it. "I'm losing bookings" = P_R01 (missed bookings). It does NOT also mean P_M06 (weak Google visibility), P_O04 (walk-in chaos), or P_R03 (slow weekdays) unless the user specifically mentioned those things.
- Do NOT infer adjacent or related pains. If the user says "after-hours calls go to voicemail", that's P_O03 (after-hours gap). It is NOT also P_M01 (low reviews), P_M06 (weak Google visibility), or P_O04 (walk-ins).
- Do NOT add pain codes just because they appear in CANDIDATE_PAINS_FROM_EMBEDDINGS. Embeddings suggest possibilities — you must verify each one against what the user actually said.
- confidenceByPain: set 0.9+ ONLY for pains the user explicitly named. Set 0.5-0.7 for pains that are somewhat implied.

PRODUCT INQUIRY + PAIN EXTRACTION (IMPORTANT):
- When the intent is "product_inquiry", STILL extract pain codes if the user describes an operational problem in the same message.
- Example: "can you handle phone bookings? we get calls and texts and half the intake just disappears" → intent is "product_inquiry" but ALSO extract P_R01 (missed bookings from fragmented intake) and P_O03 (after-hours gap) with confidence 0.6-0.7 because the user described real problems.
- Example: "walk-in queue dài lắm, có cách nào xử lý không?" → intent is "product_inquiry" but ALSO extract P_O04 (walk-in chaos) with confidence 0.7 because they described queue pressure.
- Example: "do you do SEO?" → intent is "product_inquiry", NO pain codes (they asked about a feature but didn't describe any problem).
- The rule: if the message contains BOTH a feature question AND a description of an operational problem, extract the pain from the problem description. Intent stays "product_inquiry".

General rules:
- Keep painCodes precise. Do not hallucinate.
- facts must be concise key-value pairs in plain text.
- sentiment must be one of: neutral, frustrated, curious, positive
- topicRelevance must be one of: on_topic, new_topic, unrelated
- confidenceByPain keys must match painCodes and values must be 0 to 1.
`;

function normalizeIntent(value: unknown): ExtractionResult['intent'] {
  const safe = typeof value === 'string' ? value : 'answer';
  const allowed: ExtractionResult['intent'][] = [
    'answer',
    'question',
    'objection',
    'exit',
    'confirmation',
    'acceptance',
    'offtopic',
    'product_inquiry',
    'crisis',
  ];
  return allowed.includes(safe as ExtractionResult['intent'])
    ? (safe as ExtractionResult['intent'])
    : 'answer';
}

function normalizeSentiment(value: unknown): ExtractionResult['sentiment'] {
  const safe = typeof value === 'string' ? value : 'neutral';
  const allowed: ExtractionResult['sentiment'][] = ['neutral', 'frustrated', 'curious', 'positive'];
  return allowed.includes(safe as ExtractionResult['sentiment'])
    ? (safe as ExtractionResult['sentiment'])
    : 'neutral';
}

function normalizeTopicRelevance(value: unknown): ExtractionResult['topicRelevance'] {
  const safe = typeof value === 'string' ? value : 'on_topic';
  const allowed: ExtractionResult['topicRelevance'][] = ['on_topic', 'new_topic', 'unrelated'];
  return allowed.includes(safe as ExtractionResult['topicRelevance'])
    ? (safe as ExtractionResult['topicRelevance'])
    : 'on_topic';
}

function stageIntentHint(stage: string): string {
  switch (stage) {
    case 'COLD_CONTACT':
      return 'First message from the owner — classify as "answer" unless they say goodbye ("exit"). If they ask about a SPECIFIC SmartSalon feature (blogs, SEO, social media, etc.) → "product_inquiry". General curiosity like "what is this?" or "who are you?" → "question".';
    case 'FACTFINDER':
      return 'Discovery phase. "answer" = sharing pain details. "confirmation" = agreeing with an observation or confirming a pain. "question" = asking something back. "product_inquiry" = asking about specific SmartSalon features, capabilities, or services (e.g. "do you write blogs?", "what about SEO?", "how does social media work?", "tell me about your website service"). IMPORTANT: any question about what SmartSalon DOES or OFFERS is "product_inquiry", not "question".';
    case 'PAIN_SUMMARY':
      return 'We showed a pain summary. "confirmation" = yes / agrees / says it is accurate. "answer" = corrects or adds missing pains. "objection" = pushes back. "product_inquiry" = asks about a specific feature.';
    case 'VALUE_MODE':
      return 'We showed pain-to-solution mapping. "confirmation" = ONLY explicit forward agreement like "sounds good, what\'s next?", "I\'m sold", "yes, let\'s continue", "that makes sense, go on." Exploratory engagement like "tell me more", "how does that work?", "interesting", "I like that" is NOT confirmation — classify those as "confirmation" only if the user has already been in this stage for multiple exchanges, otherwise treat first-turn engagement as "confirmation" but expect the system to let them explore. "question" = asks to revisit pain summary or earlier content ("what were my issues?", "go back to my pains"). "answer" = provides new pain info or wants to add more discovery. "product_inquiry" = asks about a specific SmartSalon feature. "objection" = raises doubt or pushback about solutions.';
    case 'HOOK_MODE':
      return 'We asked a hook "imagine if…" question. "confirmation" = ONLY explicit forward agreement like "yes absolutely", "let\'s do it", "that would be amazing, what\'s next?". Exploratory responses like "how would that work?", "tell me more", "that sounds interesting" are still "confirmation" but the system will let them explore before advancing. "question" = asks to revisit earlier content like value/solutions ("what is the value again?", "show me my issues", "what solutions do you have?"). "answer" = provides new pain info or wants more discovery. "product_inquiry" = asks about a specific feature. "objection" = pushes back or says "not sure".';
    case 'TRIAL_INVITE':
      return 'We offered a trial. "acceptance" = the user explicitly agrees to start, try, or sign up. Examples: "yes let\'s do it", "sign me up", "I\'ll try it", "set it up", "let\'s go", "I\'m in", provides salon info to get started. "confirmation" = the user is positive or engaged but NOT committing yet. Examples: "that sounds great", "I love that", "my weekends back would be amazing", emotional venting about how much they need this. If the user only expresses desire for an outcome WITHOUT agreeing to start, that is "confirmation" NOT "acceptance". "question" = asks to revisit value/solutions/pains. "product_inquiry" = asks about a specific SmartSalon feature. "objection" = hesitates, needs more convincing, says "I\'m not sure yet", "maybe later". "exit" = wants to stop.';
    case 'NURTURE':
      return 'Paused conversation. "acceptance" = explicitly wants to start a trial or sign up (e.g. "let me try it", "sign me up", "start the trial", "cho dùng thử đi"). "confirmation" = wants to continue talking or explore more, but is NOT committing to a trial. "exit" = goodbye, not interested, wants to stop completely (e.g. "I\'m done", "not interested anymore", "stop"). "product_inquiry" = asks about SmartSalon features. "objection" = expresses displeasure or pushback.';
    default:
      return '';
  }
}

export async function extractPainsAndFacts(input: ExtractorInput): Promise<ExtractorResult> {
  const startedAt = Date.now();
  const activeTopic = getActiveTopic(input.state);
  const candidates = await findPainCandidates(input.userMessage, 0.6);
  const chipPainCodes = (input.selectedChips ?? []).flatMap((chip) => chip.painCodes);
  const candidatePainCodes = Array.from(
    new Set([
      ...chipPainCodes,
      ...candidates.map((candidate) => candidate.painCode),
    ]),
  );

  const hint = stageIntentHint(input.state.session.stage);

  const prompt = `ACTIVE_TOPIC_ID: ${activeTopic?.id ?? 'none'}
ACTIVE_TOPIC_STATUS: ${activeTopic?.status ?? 'none'}
ACTIVE_TOPIC_USER_SAID: ${activeTopic?.userSaid ?? ''}
CURRENT_STAGE: ${input.state.session.stage}
STAGE_INTENT_GUIDE: ${hint}
USER_MESSAGE:
${input.userMessage}

SELECTED_CHIPS:
${JSON.stringify(input.selectedChips ?? [])}

CANDIDATE_PAINS_FROM_EMBEDDINGS:
${JSON.stringify(candidates, null, 2)}

KNOWN_CONFIRMED_PAINS:
${JSON.stringify(
    Object.values(input.state.pains)
      .filter((pain) => pain.status === 'confirmed')
      .map((pain) => pain.code),
  )}

Return JSON with this shape:
{
  "painCodes": string[],
  "intent": "answer" | "question" | "objection" | "exit" | "confirmation" | "acceptance" | "offtopic" | "product_inquiry" | "crisis",
  "facts": Record<string, string>,
  "sentiment": "neutral" | "frustrated" | "curious" | "positive",
  "topicRelevance": "on_topic" | "new_topic" | "unrelated",
  "confidenceByPain": Record<string, number>,
  "escalationCategory": "LEGAL" | "CONTRACT" | "BILLING_EXCEPTION" | "CUSTOM_FEATURE_REQUEST" | null,
  "escalationLevel": 1 | 2 | 3 | null,
  "visibilityTopicDetected": "website" | "reviews" | "social_media" | "blogs_content" | "search_visibility" | null,
  "detectedLanguage": string
}`;

  const llmResult = await generateJSON<ExtractorLLMOutput>(prompt, {
    model: 'sonnet',
    temperature: 0.1,
    maxTokens: 1200,
    systemPrompt: EXTRACTION_SYSTEM_PROMPT,
    feature: 'fact-finder:pain-extractor',
  });

  const fallbackExtraction: ExtractionResult = {
    painCodes: candidatePainCodes,
    intent: 'answer',
    facts: {},
    sentiment: 'neutral',
    topicRelevance: 'on_topic',
    confidenceByPain: Object.fromEntries(candidatePainCodes.map((code) => [code, 0.6])),
  };

  if (!llmResult.success || !llmResult.data) {
    return {
      extraction: fallbackExtraction,
      candidatePains: candidates,
      durationMs: Date.now() - startedAt,
    };
  }

  const parsed = llmResult.data;
  const painCodes = Array.from(
    new Set([
      ...candidatePainCodes.filter((code) => (parsed.painCodes ?? []).includes(code)),
      ...((parsed.painCodes ?? []).filter((code) => typeof code === 'string') as string[]),
    ]),
  );

  const validCategories = ['LEGAL', 'CONTRACT', 'BILLING_EXCEPTION', 'CUSTOM_FEATURE_REQUEST'];
  const escalationCategory = validCategories.includes(parsed.escalationCategory as string)
    ? (parsed.escalationCategory as ExtractionResult['escalationCategory'])
    : null;
  const escalationLevel = [1, 2, 3].includes(parsed.escalationLevel as number)
    ? (parsed.escalationLevel as ExtractionResult['escalationLevel'])
    : null;
  const validVisibilityTopics = ['website', 'reviews', 'social_media', 'blogs_content', 'search_visibility'];
  const visibilityTopicDetected = validVisibilityTopics.includes(parsed.visibilityTopicDetected as string)
    ? (parsed.visibilityTopicDetected as ExtractionResult['visibilityTopicDetected'])
    : null;

  const extraction: ExtractionResult = {
    painCodes,
    intent: normalizeIntent(parsed.intent),
    facts: parsed.facts && typeof parsed.facts === 'object' ? parsed.facts : {},
    sentiment: normalizeSentiment(parsed.sentiment),
    topicRelevance: normalizeTopicRelevance(parsed.topicRelevance),
    confidenceByPain: parsed.confidenceByPain && typeof parsed.confidenceByPain === 'object'
      ? parsed.confidenceByPain
      : Object.fromEntries(painCodes.map((code) => [code, 0.6])),
    escalationCategory,
    escalationLevel,
    visibilityTopicDetected,
    detectedLanguage: typeof parsed.detectedLanguage === 'string' ? parsed.detectedLanguage : null,
  };

  return {
    extraction,
    candidatePains: candidates,
    durationMs: Date.now() - startedAt,
  };
}
