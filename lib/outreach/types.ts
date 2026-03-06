/**
 * Naily Pro Outreach — Types & Constants
 *
 * Lightweight status wrapper for B2B SMS outreach conversations.
 * The real intelligence lives in the shared FactFinder pipeline
 * (lib/fact-finder/pipeline.ts) — this module only tracks the
 * outreach-level status machine and SMS guardrails.
 */

// ── Outreach status state machine ────────────────────────────
//   new → awaiting_consent → factfinder → rolling_summary
//     → experience_offered → experience_accepted → completed
//   Any state → paused (opt-out / exit)

export type OutreachStatus =
  | 'new'
  | 'awaiting_consent'
  | 'factfinder'
  | 'rolling_summary'
  | 'experience_offered'
  | 'experience_accepted'
  | 'completed'
  | 'paused';

export type OutreachLanguage = 'vi' | 'en' | 'es';

// ── Core outreach state ──────────────────────────────────────

export interface OutreachMessage {
  role: 'user' | 'assistant';
  content: string;
  at: string; // ISO timestamp
  messageSid?: string;
}

// ── Salon profile (internal, built from FactFinder output) ──

export interface SalonProfile {
  booking_method: string;
  tech_count: number | null;
  busy_pattern: string | null;
  slow_pattern: string | null;
  retention_issue: boolean;
  visibility_issue: boolean;
  review_handling: string | null;
  primary_pains: string[];
  confidence_level: 'low' | 'medium' | 'high';
  ready_for_experience: boolean;
}

export interface OutreachState {
  phone: string;              // E.164
  name: string | null;
  language: OutreachLanguage;
  status: OutreachStatus;
  history: OutreachMessage[];
  userId: string;             // links to Prisma User.id
  conversationId: string;     // links to Prisma Conversation.id
  salonProfile?: SalonProfile;
  businessId?: number;        // business-backend new_business.id (set on experience_accepted)
  vietlistUserId?: number;    // business-backend vietlist_user.id
  experienceObjectionCount?: number; // consecutive objections at experience_offered stage
  createdAt: string;          // ISO
  updatedAt: string;          // ISO
}

// ── SMS content guardrails ───────────────────────────────────

export const SMS_HARD_CHAR_LIMIT = 320;
export const SMS_TARGET_CHAR_LIMIT = 200;

// Matches emoji unicode ranges (supplementary + dingbats + emoticons + symbols + flags)
export const EMOJI_REGEX =
  /[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F1E0}-\u{1F1FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{FE00}-\u{FE0F}\u{1F900}-\u{1F9FF}\u{200D}\u{20E3}\u{E0020}-\u{E007F}]/gu;

// ── Redis key helpers ────────────────────────────────────────

export const OUTREACH_STATE_PREFIX = 'outreach:state:';
export const OUTREACH_STATE_TTL = 60 * 60 * 24; // 24 hours

export function outreachRedisKey(phone: string): string {
  return `${OUTREACH_STATE_PREFIX}${phone}`;
}

// ── Keyword buckets for inbound classification ───────────────

export const CONSENT_KEYWORDS = new Set([
  'ok', 'okay', 'yes', 'sure', 'start', 'go', 'yep',
  'si', 'vale', 'claro',
  'duoc', 'da', 'dong y', 'muon', 'co', 'roi', 'da duoc', 'u', 'uhm',
]);

// Hard-stop only — conversational "no"/"nope" are answers, not opt-outs.
// The pipeline's LLM intent classification handles exit detection properly.
export const OPTOUT_KEYWORDS = new Set([
  'stop', 'unsubscribe', 'cancel', 'quit',
  'dung', 'thoi', 'huy',
]);

export const HELP_KEYWORDS = new Set([
  'help', 'who are you', 'what is this',
  'ai vay', 'ban la ai', 'la gi',
  'quien eres', 'que es esto', 'ayuda',
]);

export const EXPERIENCE_ACCEPT_KEYWORDS = new Set([
  ...CONSENT_KEYWORDS,
  'sounds good', 'lets do it', "let's do it", 'im in', "i'm in",
  'sign me up', 'set it up', 'go ahead', 'do it',
  'nghe hay', 'bat dau', 'lam di', 'thu di', 'duoc roi',
]);

// Hard safety net — these words must never appear in outbound SMS
export const BANNED_PRODUCT_WORDS_REGEX =
  /\b(free trial|trial period|trial offer|demo|trial)\b/gi;
