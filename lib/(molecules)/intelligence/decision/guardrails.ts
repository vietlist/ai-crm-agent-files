/**
 * Decision Engine — Guardrail Checker
 *
 * Enforces all safety rules before any client-facing action.
 * Every scenario that sends SMS must pass through here first.
 */

import { redis } from '@/lib/(atoms)/cache/redis';
import { readonlyQuery } from '@/lib/businessDb';

// ── Types ──────────────────────────────────────────────────

export interface GuardrailResult {
  allowed: boolean;
  reason?: string;
}

// ── Redis key patterns ─────────────────────────────────────

const SMS_LIMIT_KEY = (userId: number, actionType: string) =>
  `naily:sms_limit:${userId}:${actionType}`;

const GAP_IGNORE_KEY = (gapFingerprint: string) =>
  `naily:gap_ignore:${gapFingerprint}`;

const DAILY_SMS_KEY = (businessId: number, date: string) =>
  `naily:daily_sms:${businessId}:${date}`;

// ── Constants ──────────────────────────────────────────────

const SMS_RATE_LIMIT_TTL = 72 * 60 * 60;  // 72 hours
const GAP_IGNORE_TTL = 24 * 60 * 60;      // 24 hours
const DAILY_SMS_CAP = 20;
const QUIET_HOUR_START = 20; // 8 PM
const QUIET_HOUR_END = 9;   // 9 AM
const MAX_GAP_IGNORES = 3;

// ── Public API ─────────────────────────────────────────────

/**
 * Run all guardrail checks for sending an SMS to a client.
 * Returns { allowed: true } or { allowed: false, reason: "..." }.
 */
// TODO: TEMP — set to true to bypass all guardrails for testing. Remove after testing.
const BYPASS_GUARDRAILS = true;

export async function canSendSMS(
  userId: number,
  businessId: number
): Promise<GuardrailResult> {
  if (BYPASS_GUARDRAILS) {
    console.warn('[Guardrails] ⚠️  BYPASSED — BYPASS_GUARDRAILS=true');
    return { allowed: true };
  }

  // 1. Quiet hours check
  const timezone = await getBusinessTimezone(businessId);
  if (isQuietHours(timezone)) {
    return { allowed: false, reason: `Quiet hours in ${timezone} — no SMS before ${QUIET_HOUR_END}AM or after ${QUIET_HOUR_START - 12}PM` };
  }

  // 2. Per-client rate limit (any SMS type)
  const rateLimited = await isRateLimited(userId, 'any_sms');
  if (rateLimited) {
    return { allowed: false, reason: `Client ${userId} already received an SMS within the last 72 hours` };
  }

  // 3. Global daily cap
  const today = new Date().toISOString().split('T')[0];
  const dailyCount = await getDailySMSCount(businessId, today);
  if (dailyCount >= DAILY_SMS_CAP) {
    return { allowed: false, reason: `Daily SMS cap reached (${DAILY_SMS_CAP}) for business ${businessId}` };
  }

  return { allowed: true };
}

/**
 * Check if current time falls within quiet hours for the business timezone.
 * No SMS before 9 AM or after 8 PM local time.
 */
export function isQuietHours(businessTimezone: string): boolean {
  try {
    const now = new Date();
    const localTimeStr = now.toLocaleString('en-US', {
      timeZone: businessTimezone,
      hour12: false,
      hour: '2-digit',
    });
    const hour = parseInt(localTimeStr, 10);
    return hour >= QUIET_HOUR_START || hour < QUIET_HOUR_END;
  } catch {
    // If timezone is invalid, assume safe to send (fail open for this check only)
    return false;
  }
}

/**
 * Check if a client is rate-limited for a specific action type.
 */
export async function isRateLimited(
  userId: number,
  actionType: string
): Promise<boolean> {
  const exists = await redis.exists(SMS_LIMIT_KEY(userId, actionType));
  return exists === 1;
}

/**
 * Set a rate limit after sending an SMS to a client.
 */
export async function setRateLimit(
  userId: number,
  actionType: string,
  ttlSeconds: number = SMS_RATE_LIMIT_TTL
): Promise<void> {
  await redis.set(
    SMS_LIMIT_KEY(userId, actionType),
    '1',
    'EX',
    ttlSeconds
  );
}

/**
 * Increment the ignore counter for a gap fingerprint.
 * Returns the new count after incrementing.
 */
export async function trackGapIgnore(
  gapFingerprint: string
): Promise<number> {
  const key = GAP_IGNORE_KEY(gapFingerprint);
  const count = await redis.incr(key);
  if (count === 1) {
    await redis.expire(key, GAP_IGNORE_TTL);
  }
  return count;
}

/**
 * Get the current ignore count for a gap fingerprint.
 */
export async function getGapIgnoreCount(
  gapFingerprint: string
): Promise<number> {
  const val = await redis.get(GAP_IGNORE_KEY(gapFingerprint));
  return val ? parseInt(val, 10) : 0;
}

/**
 * Check if a gap has been ignored too many times (>= 3).
 */
export async function isGapExhausted(
  gapFingerprint: string
): Promise<boolean> {
  const count = await getGapIgnoreCount(gapFingerprint);
  return count >= MAX_GAP_IGNORES;
}

/**
 * Increment and check the daily SMS count for a business.
 * Call this AFTER sending an SMS successfully.
 */
export async function incrementDailySMS(
  businessId: number
): Promise<number> {
  const today = new Date().toISOString().split('T')[0];
  const key = DAILY_SMS_KEY(businessId, today);
  const count = await redis.incr(key);
  if (count === 1) {
    await redis.expire(key, 24 * 60 * 60);
  }
  return count;
}

// ── Internal helpers ───────────────────────────────────────

async function getDailySMSCount(
  businessId: number,
  date: string
): Promise<number> {
  const val = await redis.get(DAILY_SMS_KEY(businessId, date));
  return val ? parseInt(val, 10) : 0;
}

async function getBusinessTimezone(businessId: number): Promise<string> {
  try {
    const business = (await readonlyQuery(
      'new_business',
      'findFirst',
      {
        where: {},
        select: { operating_hours: true },
      },
      businessId
    )) as any;

    if (business?.operating_hours) {
      const oh = business.operating_hours;
      // operating_hours JSON may contain a timezone field
      if (typeof oh === 'object' && oh.timezone) {
        return oh.timezone;
      }
    }
  } catch {
    // fall through to default
  }

  return 'America/New_York';
}
