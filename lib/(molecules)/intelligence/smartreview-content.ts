/**
 * SmartReview Flywheel — AI Content Generator
 *
 * Generates social-media-ready JSON from a completed appointment.
 * Uses Bedrock Sonnet with a locked prompt (American playful client-to-client).
 * Includes fix-JSON retry and hardcoded fallback.
 */

import jwt from 'jsonwebtoken';
import { generateJSON } from '@/lib/(atoms)/ai/bedrock';

const ADS_MARKETING_URL = process.env.ADS_MARKETING_S2S_URL || 'http://localhost:2860';
const S2S_JWT_SECRET = process.env.S2S_JWT_SECRET || '';
const LOG = '[SmartReviewContent]';

// ── Types ──────────────────────────────────────────────────

export interface ReviewContentInput {
  clientFirstName: string;
  serviceName: string;
  salonBrand: string;
  emotionTone?: string;
  technicianName?: string;
}

export interface ReviewContent {
  caption: string;
  shortHook: string;
  reelVoiceover: string;
  softCTA: string;
}

export interface ContentResult {
  success: boolean;
  content?: ReviewContent;
  source: 'ai' | 'retry' | 'fallback';
  error?: string;
}

// ── Micro-phrase library (rotate for variety) ──────────────

const MICRO_PHRASES = [
  'honestly needed this today',
  'low-key the best reset',
  'walked out glowing',
  'that hot stone moment hits different',
  'sometimes you just need that hour',
  'my feet were thanking me',
  'left feeling like a whole new person',
  'this was the reset I didn\'t know I needed',
  'self-care level: unlocked',
  'the kind of hour you never want to end',
] as const;

function randomPhrase(): string {
  return MICRO_PHRASES[Math.floor(Math.random() * MICRO_PHRASES.length)];
}

// ── System prompt (LOCKED) ─────────────────────────────────

const SYSTEM_PROMPT = `ROLE:
You are Naily, a friendly American salon assistant helping turn real client experiences into relatable social content.

VOICE PROFILE:
Write in American English using a local, slightly playful client-to-client tone.
Sound like a real salon regular talking to friends — NOT a business advertisement.

STYLE RULES:
- Warm, natural, slightly playful.
- Short conversational sentences.
- Focus on feelings and transformation.
- Mention Naily naturally but never as the hero.
- Avoid corporate language or hype claims.
- End with a soft invitation, never a hard sell.
- Never include last name.
- Never include price.
- Never imply medical claims.

STRUCTURE:
1) Relatable Hook
2) Experience Moment
3) Emotional Result
4) Soft CTA

OUTPUT JSON ONLY:
{ "caption":"", "shortHook":"", "reelVoiceover":"", "softCTA":"" }`;

// ── Content generation ─────────────────────────────────────

export async function generateReviewContent(
  input: ReviewContentInput,
): Promise<ContentResult> {
  const phrase = randomPhrase();
  const techLine = input.technicianName
    ? `Technician: ${input.technicianName}`
    : '';

  const userPrompt =
    `Client first name: ${input.clientFirstName}\n` +
    `Service: ${input.serviceName}\n` +
    `Salon brand: ${input.salonBrand}\n` +
    `Emotion tone: ${input.emotionTone || 'relaxed and happy'}\n` +
    `${techLine}\n` +
    `Micro-phrase inspiration: "${phrase}"\n\n` +
    `Generate the 4-key JSON now.`;

  // Attempt 1
  const attempt1 = await generateJSON<ReviewContent>(userPrompt, {
    model: 'sonnet',
    systemPrompt: SYSTEM_PROMPT,
    temperature: 0.6,
    maxTokens: 512,
    feature: 'intelligence:smartreview',
  });

  if (attempt1.success && attempt1.data && isValidContent(attempt1.data)) {
    console.log(`${LOG} SMARTREVIEW_CONTENT_JSON_OK`);
    return { success: true, content: attempt1.data, source: 'ai' };
  }

  // Attempt 2 — strict retry
  console.warn(`${LOG} SMARTREVIEW_CONTENT_JSON_RETRY — first attempt failed, retrying`);
  const retryPrompt =
    `Return ONLY valid JSON. No extra text. Ensure all 4 keys exist and values are non-empty strings.\n\n` +
    `Keys: caption, shortHook, reelVoiceover, softCTA\n\n` +
    `Client: ${input.clientFirstName}\n` +
    `Service: ${input.serviceName}\n` +
    `Salon: ${input.salonBrand}`;

  const attempt2 = await generateJSON<ReviewContent>(retryPrompt, {
    model: 'sonnet',
    temperature: 0.2,
    maxTokens: 512,
    feature: 'intelligence:smartreview',
  });

  if (attempt2.success && attempt2.data && isValidContent(attempt2.data)) {
    console.log(`${LOG} SMARTREVIEW_CONTENT_JSON_OK (retry)`);
    return { success: true, content: attempt2.data, source: 'retry' };
  }

  // Fallback — hardcoded safe templates
  console.error(`${LOG} SMARTREVIEW_CONTENT_JSON_FALLBACK — both attempts failed`);
  const fallback = buildFallbackContent(input);
  return { success: true, content: fallback, source: 'fallback' };
}

function isValidContent(data: unknown): data is ReviewContent {
  if (!data || typeof data !== 'object') return false;
  const d = data as Record<string, unknown>;
  return (
    typeof d.caption === 'string' && d.caption.length > 0 &&
    typeof d.shortHook === 'string' && d.shortHook.length > 0 &&
    typeof d.reelVoiceover === 'string' && d.reelVoiceover.length > 0 &&
    typeof d.softCTA === 'string' && d.softCTA.length > 0
  );
}

function buildFallbackContent(input: ReviewContentInput): ReviewContent {
  const { clientFirstName, serviceName, salonBrand } = input;
  return {
    caption: `${clientFirstName} just treated herself to a ${serviceName} at ${salonBrand}. Sometimes you just need that hour. ✨`,
    shortHook: `That ${serviceName.toLowerCase()} moment hits different`,
    reelVoiceover: `So ${clientFirstName} came in for a ${serviceName}... and honestly? She walked out glowing. Naily helped her book it at ${salonBrand}.`,
    softCTA: `Your turn — book your moment at ${salonBrand}`,
  };
}

// ── Autopost queue push (ads-marketing S2S) ────────────────

function signS2SToken(): string {
  if (!S2S_JWT_SECRET) throw new Error('S2S_JWT_SECRET not set');
  return jwt.sign(
    { sub: 'smart-salon-backend' },
    S2S_JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '1h' },
  );
}

function s2sHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${signS2SToken()}`,
  };
}

export interface AutopostPayload {
  salonId: number;
  platforms: string[];
  consentId: string;
  clientFirstName: string;
  serviceName: string;
  postingDate: string;   // YYYY-MM-DD
  postingTime: string;   // HH:MM (24h)
  timezone: string;      // IANA timezone e.g. "America/New_York"
  contentType: string;   // "review_flywheel"
  content: ReviewContent;
  createdAt: string;
}

export interface AutopostResult {
  success: boolean;
  jobId?: string;
  status?: string;
  error?: string;
}

/**
 * Push generated content to the ads-marketing autopost queue.
 * Ads-marketing builds a video from reelVoiceover (Polly TTS + Veo)
 * and posts it at the scheduled postingDate/postingTime.
 * Fire-and-forget with bounded retries.
 */
export async function enqueueAutopost(
  payload: AutopostPayload,
): Promise<AutopostResult> {
  const url = `${ADS_MARKETING_URL}/api/s2s/autopost/enqueue`;

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: s2sHeaders(),
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10_000),
      });

      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        console.log(`${LOG} SMARTREVIEW_AUTOPOST_ENQUEUED salonId=${payload.salonId} jobId=${data.jobId || 'unknown'}`);
        return {
          success: true,
          jobId: data.jobId,
          status: data.status || 'pending_build',
        };
      }

      const text = await res.text().catch(() => '');
      console.warn(`${LOG} Autopost enqueue failed (${res.status}): ${text}`);

      if (res.status >= 400 && res.status < 500) {
        return { success: false, error: `Client error ${res.status}: ${text}` };
      }
    } catch (err: any) {
      console.warn(`${LOG} Autopost fetch attempt ${attempt + 1} failed: ${err.message}`);
    }

    if (attempt < 2) await sleep(1000 * (attempt + 1));
  }

  return { success: false, error: 'Autopost enqueue failed after 3 attempts' };
}

function sleep(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, ms));
}
