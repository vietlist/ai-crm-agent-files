/**
 * SmartReview Flywheel — Redis State Machine
 *
 * Each flywheel instance is a Redis hash keyed by bookingId.
 * The cron scans for due jobs via SCAN + scheduledFor check.
 * A reverse phone index enables inbound reply lookups.
 *
 * TTL: 14 days. After the flywheel completes we write a permanent
 * SmartReviewLog row in Postgres and delete the Redis state.
 */

import { redis } from '@/lib/(atoms)/cache/redis';

const PREFIX = 'smartreview:';
const PHONE_PREFIX = 'smartreview:phone:';
const TTL_SECONDS = 14 * 24 * 60 * 60; // 14 days
const SCAN_BATCH = 100;

const LOG = '[SmartReviewState]';

// ── Phase enum ─────────────────────────────────────────────

export type SmartReviewPhase =
  | 'scheduled'
  | 'outreach_sent'
  | 'awaiting_response'
  | 'consented'
  | 'declined'
  | 'no_response'
  | 'coupon_created'
  | 'content_generated'
  | 'day2_due'
  | 'day2_sent'
  | 'day5_due'
  | 'day5_sent'
  | 'completed'
  | 'aborted';

// ── State shape ────────────────────────────────────────────

export interface SmartReviewState {
  phase: SmartReviewPhase;
  salonId: string;
  clientId: string;
  userId: string;
  clientFirstName: string;
  serviceName: string;
  techName: string;
  bookingTotal: string;
  salonBrand: string;
  scheduledFor: string; // epoch ms
  couponCode: string;
  couponId: string;
  consentId: string;
  twilioSid: string;
  attempts: string;     // "0" | "1"
  createdAt: string;    // epoch ms
  updatedAt: string;    // epoch ms
}

// ── Helpers ────────────────────────────────────────────────

function key(bookingId: number | string): string {
  return `${PREFIX}${bookingId}`;
}

function phoneKey(phone: string): string {
  return `${PHONE_PREFIX}${phone.replace(/\D/g, '')}`;
}

function nowEpoch(): string {
  return String(Date.now());
}

// ── Public API ─────────────────────────────────────────────

export async function createSmartReviewState(
  bookingId: number,
  data: {
    salonId: number;
    clientId: number;
    userId: number;
    clientFirstName: string;
    serviceName: string;
    techName: string;
    bookingTotal: string;
    salonBrand: string;
    scheduledFor: number; // epoch ms
  },
): Promise<void> {
  const k = key(bookingId);
  const now = nowEpoch();

  const fields: Record<string, string> = {
    phase: 'scheduled',
    salonId: String(data.salonId),
    clientId: String(data.clientId),
    userId: String(data.userId),
    clientFirstName: data.clientFirstName,
    serviceName: data.serviceName,
    techName: data.techName || '',
    bookingTotal: data.bookingTotal,
    salonBrand: data.salonBrand,
    scheduledFor: String(data.scheduledFor),
    couponCode: '',
    couponId: '',
    consentId: '',
    twilioSid: '',
    attempts: '0',
    createdAt: now,
    updatedAt: now,
  };

  await redis.hset(k, fields);
  await redis.expire(k, TTL_SECONDS);
  console.log(`${LOG} Created state for booking=${bookingId} scheduledFor=${new Date(data.scheduledFor).toISOString()}`);
}

export async function getSmartReviewState(
  bookingId: number | string,
): Promise<SmartReviewState | null> {
  const data = await redis.hgetall(key(bookingId));
  if (!data || !data.phase) return null;
  return data as unknown as SmartReviewState;
}

export async function updatePhase(
  bookingId: number | string,
  phase: SmartReviewPhase,
  extra?: Record<string, string>,
): Promise<void> {
  const k = key(bookingId);
  const fields: Record<string, string> = {
    phase,
    updatedAt: nowEpoch(),
    ...extra,
  };
  await redis.hset(k, fields);
  await redis.expire(k, TTL_SECONDS);
}

export async function deleteState(bookingId: number | string): Promise<void> {
  await redis.del(key(bookingId));
}

/**
 * Store a reverse lookup: phone number -> bookingId.
 * Set when initial outreach is sent so inbound replies can be matched.
 */
export async function setPhoneIndex(
  phone: string,
  bookingId: number,
): Promise<void> {
  const k = phoneKey(phone);
  await redis.set(k, String(bookingId), 'EX', TTL_SECONDS);
}

/**
 * Look up the active flywheel bookingId for a phone number.
 */
export async function getBookingByPhone(
  phone: string,
): Promise<number | null> {
  const val = await redis.get(phoneKey(phone));
  return val ? Number(val) : null;
}

export async function deletePhoneIndex(phone: string): Promise<void> {
  await redis.del(phoneKey(phone));
}

/**
 * Fetch the Google "Write a Review" URL for a business.
 * Uses a cross-schema raw query: ads.BusinessSyncStatus → ads.GoogleBusinessAccount
 * → public.google_business_locations (location_metadata->>'newReviewUri').
 * Returns null when no Google Business Profile is connected or no review URI stored.
 */
export async function getGoogleReviewUrl(businessId: number): Promise<string | null> {
  try {
    const { businessDb } = await import('@/lib/businessDb');
    const rows: any[] = await (businessDb as any).$queryRaw`
      SELECT gbl.location_metadata->>'newReviewUri' AS review_url
      FROM ads."BusinessSyncStatus" bss
      JOIN ads."GoogleBusinessAccount" gba ON gba.sync_status_id = bss.id AND gba.is_active = true
      JOIN google_business_connections gbc ON gbc.business_id = bss.external_business_id AND gbc.is_active = true
      JOIN google_business_accounts gba2 ON gba2.connection_id = gbc.id
      JOIN google_business_locations gbl ON gbl.account_id = gba2.id
      WHERE bss.external_business_id = ${businessId} AND bss.platform = 'smart_salon'
        AND gbl.location_metadata->>'newReviewUri' IS NOT NULL
      LIMIT 1
    `;
    return rows[0]?.review_url || null;
  } catch (e) {
    console.warn(`${LOG} Could not fetch Google review URL for business=${businessId}:`, (e as Error).message);
    return null;
  }
}

/**
 * Scan all active flywheel states and return those whose scheduledFor <= now.
 * Uses SCAN to avoid blocking Redis.
 */
export async function scanDueJobs(
  maxResults: number = 50,
): Promise<Array<{ bookingId: string; state: SmartReviewState }>> {
  const now = Date.now();
  const due: Array<{ bookingId: string; state: SmartReviewState }> = [];

  let cursor = '0';
  do {
    const [nextCursor, keys] = await redis.scan(cursor, 'MATCH', `${PREFIX}[0-9]*`, 'COUNT', SCAN_BATCH);
    cursor = nextCursor;

    for (const k of keys) {
      if (due.length >= maxResults) break;

      const data = await redis.hgetall(k);
      if (!data?.phase || !data?.scheduledFor) continue;

      const scheduledFor = Number(data.scheduledFor);
      if (scheduledFor > 0 && scheduledFor <= now) {
        const bookingId = k.slice(PREFIX.length);
        due.push({ bookingId, state: data as unknown as SmartReviewState });
      }
    }

    if (due.length >= maxResults) break;
  } while (cursor !== '0');

  return due;
}

// ── Satisfaction signal (written by business-maintain-service on feedback submit) ──

export interface SatisfactionSignal {
  rating: number;
  satisfaction: 'positive' | 'negative';
  appointmentId: number;
  businessId: number;
  submittedAt: number;
}

/**
 * Read the satisfaction signal emitted by business-maintain-service
 * when a client submits internal feedback after an appointment.
 * Returns null if the client hasn't submitted feedback yet.
 */
export async function getSatisfactionSignal(
  bookingId: number,
): Promise<SatisfactionSignal | null> {
  const k = `smartreview:satisfaction:${bookingId}`;
  const val = await redis.get(k);
  if (!val) return null;
  try {
    return JSON.parse(val) as SatisfactionSignal;
  } catch {
    return null;
  }
}

/**
 * Fetch the latest Google average rating for a business from
 * the google_business_review_analytics table. Used to suppress
 * Google review asks for businesses with low public ratings.
 */
export async function getBusinessGoogleRating(
  businessId: number,
): Promise<number | null> {
  try {
    const { businessDb } = await import('@/lib/businessDb');
    const rows: any[] = await (businessDb as any).$queryRaw`
      SELECT gbra.average_rating
      FROM google_business_review_analytics gbra
      JOIN google_business_locations gbl ON gbl.id = gbra.location_id
      JOIN google_business_accounts gba ON gba.id = gbl.account_id
      JOIN google_business_connections gbc ON gbc.id = gba.connection_id
      WHERE gbc.business_id = ${businessId} AND gbc.is_active = true
      ORDER BY gbra.period_date DESC
      LIMIT 1
    `;
    return rows[0]?.average_rating ? parseFloat(rows[0].average_rating) : null;
  } catch (e) {
    console.warn(
      `${LOG} Could not fetch Google rating for business=${businessId}:`,
      (e as Error).message,
    );
    return null;
  }
}
