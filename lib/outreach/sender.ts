/**
 * Outreach SMS Sender
 *
 * Wraps the raw Twilio sendSMS with outreach-specific guardrails:
 *  - Forces `from` = NAILY_OUTREACH_PHONE
 *  - Strips emojis before sending
 *  - Enforces 240-char hard cap
 *  - Logs every outbound message to DB via state-manager
 */

import { sendSMS, type SendSMSResult } from '@/lib/(atoms)/sms/twilio';
import { env } from '@/lib/(atoms)/config/env';
import { EMOJI_REGEX, SMS_HARD_CHAR_LIMIT, BANNED_PRODUCT_WORDS_REGEX, type OutreachState } from './types';
import { appendOutreachMessage } from './state-manager';

const LOG = '[Outreach:Send]';

function stripEmojis(text: string): string {
  return text.replace(EMOJI_REGEX, '').replace(/\s{2,}/g, ' ').trim();
}

function stripMarkdown(text: string): string {
  return text
    .replace(/\*\*(.*?)\*\*/g, '$1')        // **bold** → bold
    .replace(/\*(.*?)\*/g, '$1')             // *italic* → italic
    .replace(/^#{1,6}\s+/gm, '')             // # headers → plain
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1') // [link](url) → link text
    .replace(/^[-*]\s+/gm, '- ')             // normalize bullet chars
    .replace(/`([^`]+)`/g, '$1')             // `code` → code
    .trim();
}

function truncate(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return text.slice(0, limit - 1) + '\u2026'; // ellipsis
}

/**
 * Send an outreach SMS and persist the message to state + DB.
 *
 * Returns the updated OutreachState with the new message appended,
 * plus the Twilio send result.
 */
export async function sendOutreachSMS(
  state: OutreachState,
  rawText: string,
): Promise<{ state: OutreachState; result: SendSMSResult }> {
  const fromPhone = env.nailyOutreach.phone;
  if (!fromPhone) {
    console.error(`${LOG} NAILY_OUTREACH_PHONE not configured`);
    return {
      state,
      result: { success: false, message: 'NAILY_OUTREACH_PHONE not configured.' },
    };
  }

  let text = stripEmojis(rawText);
  text = stripMarkdown(text);
  text = text.replace(BANNED_PRODUCT_WORDS_REGEX, '').replace(/\s{2,}/g, ' ').trim();
  text = truncate(text, SMS_HARD_CHAR_LIMIT);

  const result = await sendSMS(state.phone, text, fromPhone);

  if (result.success) {
    console.log(`${LOG} → ***${state.phone.slice(-4)} (${text.length}ch): "${text.slice(0, 150)}"`);
  } else {
    console.error(`${LOG} FAIL ***${state.phone.slice(-4)}: ${result.message}`);
  }

  // Persist regardless of success — we want the record
  const next = await appendOutreachMessage(state, 'assistant', text, result.messageSid);

  return { state: next, result };
}
