/**
 * Decision Engine — Fingerprint / Dedupe System
 *
 * Prevents the same action from being proposed twice by hashing
 * task identity into a fingerprint stored in Redis with a TTL.
 */

import { createHash } from 'crypto';
import { redis } from '@/lib/(atoms)/cache/redis';

const FP_PREFIX = 'naily:fp:';

const TTL_BY_TASK_TYPE: Record<string, number> = {
  schedule_gap:          24 * 60 * 60,      // 24 hours
  review_reply_needed:   7 * 24 * 60 * 60,  // 7 days
  rebook_opportunity:    7 * 24 * 60 * 60,  // 7 days
  no_show_alert:         24 * 60 * 60,      // 24 hours
  coupon_expiring:       7 * 24 * 60 * 60,  // 7 days
  tech_utilization:      24 * 60 * 60,      // 24 hours
  morning_brief:         12 * 60 * 60,      // 12 hours
  eod_report:            12 * 60 * 60,      // 12 hours — one per day
  marketing_opportunity: 3 * 24 * 60 * 60,  // 3 days
  walkin_detected:       2 * 60 * 60,       // 2 hours — walk-in is resolved or left by then
  first_time_welcome:    7 * 24 * 60 * 60,  // 7 days — one welcome per appointment
  client_birthday:       365 * 24 * 60 * 60, // 1 year — one birthday video per year
  smartreview:           30 * 24 * 60 * 60,  // 30 days — one flywheel per booking
};

export function generateFingerprint(
  taskType: string,
  entityId: string | number,
  dateScope: string
): string {
  const raw = `${taskType}:${entityId}:${dateScope}`;
  return createHash('sha256').update(raw).digest('hex');
}

export async function isAlreadyActioned(fingerprint: string): Promise<boolean> {
  const exists = await redis.exists(`${FP_PREFIX}${fingerprint}`);
  return exists === 1;
}

export async function markActioned(
  fingerprint: string,
  ttlSeconds?: number
): Promise<void> {
  const key = `${FP_PREFIX}${fingerprint}`;
  await redis.set(key, '1', 'EX', ttlSeconds ?? 24 * 60 * 60);
}

export async function clearFingerprint(fingerprint: string): Promise<void> {
  await redis.del(`${FP_PREFIX}${fingerprint}`);
}

export function getTTLForTaskType(taskType: string): number {
  return TTL_BY_TASK_TYPE[taskType] ?? 24 * 60 * 60;
}
