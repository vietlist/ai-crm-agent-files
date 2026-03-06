/**
 * Outreach State Manager — Two-Layer (Redis + DB)
 *
 * Hot layer:  Redis with 24hr TTL, keyed by phone (E.164).
 * Cold layer: Postgres via Prisma (User + Conversation + Message).
 *
 * Reads hit Redis first; on cache miss we reconstruct from DB.
 * Every write goes to both layers (write-through).
 */

import { redisUtils } from '@/lib/(atoms)/cache/redis';
import { db } from '@/lib/(atoms)/db/prisma';
import type { Prisma } from '@prisma/client';
import {
  OUTREACH_STATE_TTL,
  outreachRedisKey,
  type OutreachMessage,
  type OutreachState,
  type OutreachLanguage,
  type OutreachStatus,
  type SalonProfile,
} from './types';

const LOG = '[Outreach:State]';

// ── Helpers ─────────────────────────────────────────────────

function nowIso(): string {
  return new Date().toISOString();
}

// ── Create fresh state ──────────────────────────────────────

export function createOutreachState(
  phone: string,
  userId: string,
  conversationId: string,
  opts?: { name?: string; language?: OutreachLanguage },
): OutreachState {
  const now = nowIso();
  return {
    phone,
    name: opts?.name ?? null,
    language: opts?.language ?? 'vi',
    status: 'new',
    history: [],
    userId,
    conversationId,
    createdAt: now,
    updatedAt: now,
  };
}

// ── Load: Redis first, DB fallback ──────────────────────────

export async function loadOutreachState(phone: string): Promise<OutreachState | null> {
  const key = outreachRedisKey(phone);

  // 1) Try Redis
  const cached = await redisUtils.get<OutreachState>(key);
  if (cached && cached.phone) {
    return cached;
  }

  // 2) Fallback: reconstruct from DB
  const user = await db.user.findUnique({
    where: { phone },
    include: {
      conversations: {
        where: { product: 'naily-outreach' },
        orderBy: { updatedAt: 'desc' },
        take: 1,
        include: {
          messages: { orderBy: { createdAt: 'asc' } },
        },
      },
    },
  });

  if (!user || user.conversations.length === 0) {
    return null;
  }

  const conv = user.conversations[0];
  const meta = (conv.metadata ?? {}) as Record<string, unknown>;

  const state: OutreachState = {
    phone,
    name: user.name ?? null,
    language: (meta.language as OutreachLanguage) || 'vi',
    status: (meta.status as OutreachStatus) || 'new',
    history: conv.messages.map((m) => ({
      role: m.role as 'user' | 'assistant',
      content: m.content,
      at: m.createdAt.toISOString(),
      messageSid: (m.metadata as Record<string, string> | null)?.messageSid,
    })),
    userId: user.id,
    conversationId: conv.id,
    salonProfile: (meta.salonProfile as SalonProfile) ?? undefined,
    businessId: (meta.businessId as number) ?? undefined,
    vietlistUserId: (meta.vietlistUserId as number) ?? undefined,
    createdAt: conv.createdAt.toISOString(),
    updatedAt: conv.updatedAt.toISOString(),
  };

  // Re-warm Redis
  await redisUtils.set(outreachRedisKey(phone), state, OUTREACH_STATE_TTL);
  console.log(`${LOG} Cache miss for ${phone.slice(-4)}, rebuilt from DB`);

  return state;
}

// ── Save: write-through to Redis + DB ───────────────────────

export async function saveOutreachState(state: OutreachState): Promise<void> {
  const now = nowIso();
  const next: OutreachState = { ...state, updatedAt: now };

  // 1) Redis
  await redisUtils.set(outreachRedisKey(state.phone), next, OUTREACH_STATE_TTL);

  // 2) DB — update Conversation metadata (the structured outreach fields)
  const isTerminal = state.status === 'completed' || state.status === 'experience_accepted';
  try {
    await db.conversation.update({
      where: { id: state.conversationId },
      data: {
        status: isTerminal ? 'completed' : 'active',
        metadata: {
          status: state.status,
          language: state.language,
          ...(state.salonProfile ? { salonProfile: state.salonProfile as unknown as Prisma.InputJsonValue } : {}),
          ...(state.businessId ? { businessId: state.businessId } : {}),
          ...(state.vietlistUserId ? { vietlistUserId: state.vietlistUserId } : {}),
        } as unknown as Prisma.InputJsonValue,
      },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`${LOG} DB write failed for conv=${state.conversationId}:`, msg);
  }
}

// ── Append a message to history + persist ───────────────────

export async function appendOutreachMessage(
  state: OutreachState,
  role: 'user' | 'assistant',
  content: string,
  messageSid?: string,
): Promise<OutreachState> {
  const entry: OutreachMessage = {
    role,
    content,
    at: nowIso(),
    messageSid,
  };

  const next: OutreachState = {
    ...state,
    history: [...state.history, entry],
    updatedAt: nowIso(),
  };

  // Persist message row to DB
  try {
    await db.message.create({
      data: {
        conversationId: state.conversationId,
        role,
        content,
        metadata: messageSid ? { messageSid } : undefined,
      },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`${LOG} Failed to persist message:`, msg);
  }

  // Update Redis with new history
  await redisUtils.set(outreachRedisKey(state.phone), next, OUTREACH_STATE_TTL);

  return next;
}

// ── Create lead: User + Conversation in DB, seed Redis ──────

export async function createOutreachLead(
  phone: string,
  opts?: { name?: string; language?: OutreachLanguage; initialStatus?: OutreachStatus },
): Promise<OutreachState> {
  const status = opts?.initialStatus ?? 'awaiting_consent';

  // Upsert User (phone is unique)
  const user = await db.user.upsert({
    where: { phone },
    update: {
      name: opts?.name ?? undefined,
      lifecycleStage: 'lead',
      productContext: 'naily-outreach',
    },
    create: {
      phone,
      name: opts?.name ?? null,
      lifecycleStage: 'lead',
      productContext: 'naily-outreach',
    },
  });

  // Create Conversation
  const conv = await db.conversation.create({
    data: {
      userId: user.id,
      product: 'naily-outreach',
      title: `Outreach: ${opts?.name ?? phone}`,
      status: 'active',
      metadata: {
        status,
        language: opts?.language ?? 'vi',
      },
    },
  });

  const state = createOutreachState(phone, user.id, conv.id, opts);
  state.status = status;

  // Seed Redis
  await redisUtils.set(outreachRedisKey(phone), state, OUTREACH_STATE_TTL);
  console.log(`${LOG} Created lead ${phone.slice(-4)} → user=${user.id} conv=${conv.id}`);

  return state;
}

// ── Job scheduling helpers ──────────────────────────────────

export async function cancelPendingJobs(
  phone: string,
  jobType: string,
): Promise<number> {
  try {
    const result = await db.scheduledOutreachSms.updateMany({
      where: { phone, jobType, status: 'pending' },
      data: { status: 'cancelled' },
    });
    if (result.count > 0) {
      console.log(`${LOG} Cancelled ${result.count} pending ${jobType} job(s) for ***${phone.slice(-4)}`);
    }
    return result.count;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`${LOG} Failed to cancel ${jobType} jobs:`, msg);
    return 0;
  }
}

export async function scheduleObjectionFollowUp(state: OutreachState): Promise<void> {
  await cancelPendingJobs(state.phone, 'objection_follow_up');
  try {
    const sendAfter = new Date(Date.now() + 72 * 3600_000);
    await db.scheduledOutreachSms.create({
      data: {
        phone: state.phone,
        userId: state.userId,
        conversationId: state.conversationId,
        businessId: state.businessId ?? null,
        vietlistUserId: state.vietlistUserId ?? null,
        jobType: 'objection_follow_up',
        status: 'pending',
        sendAfter,
        metadata: { language: state.language, name: state.name } as any,
      },
    });
    console.log(`${LOG} Scheduled objection follow-up email for ***${state.phone.slice(-4)} → in 72h`);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`${LOG} Failed to schedule objection follow-up email:`, msg);
  }
}

export async function upsertIncompleteSetupJob(state: OutreachState): Promise<void> {
  await cancelPendingJobs(state.phone, 'incomplete_setup');
  try {
    const sendAfter = new Date(Date.now() + 24 * 3600_000);
    await db.scheduledOutreachSms.create({
      data: {
        phone: state.phone,
        userId: state.userId,
        conversationId: state.conversationId,
        jobType: 'incomplete_setup',
        status: 'pending',
        sendAfter,
        metadata: { language: state.language, name: state.name } as any,
      },
    });
    console.log(`${LOG} Upserted incomplete-setup email for ***${state.phone.slice(-4)} → in 24h`);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`${LOG} Failed to upsert incomplete-setup email:`, msg);
  }
}

// ── Smart magic-link timing ─────────────────────────────────
//
// Uses the owner's phone area code to determine their timezone,
// then applies context-based delay rules:
//   - Weekday daytime (before 8pm local):  +5 hours
//   - Late night (after 8pm local):        next morning 9:30am local
//   - Weekend:                             +4 hours
//   - Owner asks for access:               immediate (handled in handler.ts)

// UTC offsets for standard US timezones (no DST — close enough for scheduling)
const TZ_OFFSETS: Record<string, number> = {
  'America/New_York':    -5,
  'America/Chicago':     -6,
  'America/Denver':      -7,
  'America/Phoenix':     -7,
  'America/Los_Angeles': -8,
  'Pacific/Honolulu':    -10,
  'America/Anchorage':   -9,
};

// Major US area codes → IANA timezone. Covers top nail salon markets.
// Unknown area codes fall back to America/New_York.
const AREA_CODE_TZ: Record<string, string> = {
  // Pacific — California (biggest nail salon market)
  '209': 'America/Los_Angeles', '213': 'America/Los_Angeles', '310': 'America/Los_Angeles',
  '323': 'America/Los_Angeles', '408': 'America/Los_Angeles', '415': 'America/Los_Angeles',
  '424': 'America/Los_Angeles', '442': 'America/Los_Angeles', '510': 'America/Los_Angeles',
  '530': 'America/Los_Angeles', '559': 'America/Los_Angeles', '562': 'America/Los_Angeles',
  '619': 'America/Los_Angeles', '626': 'America/Los_Angeles', '650': 'America/Los_Angeles',
  '657': 'America/Los_Angeles', '661': 'America/Los_Angeles', '669': 'America/Los_Angeles',
  '707': 'America/Los_Angeles', '714': 'America/Los_Angeles', '747': 'America/Los_Angeles',
  '760': 'America/Los_Angeles', '805': 'America/Los_Angeles', '818': 'America/Los_Angeles',
  '831': 'America/Los_Angeles', '858': 'America/Los_Angeles', '909': 'America/Los_Angeles',
  '916': 'America/Los_Angeles', '925': 'America/Los_Angeles', '949': 'America/Los_Angeles',
  '951': 'America/Los_Angeles',
  // Pacific — Oregon, Washington
  '206': 'America/Los_Angeles', '253': 'America/Los_Angeles', '360': 'America/Los_Angeles',
  '425': 'America/Los_Angeles', '503': 'America/Los_Angeles', '509': 'America/Los_Angeles',
  '541': 'America/Los_Angeles', '564': 'America/Los_Angeles', '971': 'America/Los_Angeles',
  // Pacific — Nevada (Las Vegas)
  '702': 'America/Los_Angeles', '725': 'America/Los_Angeles', '775': 'America/Los_Angeles',
  // Central — Texas
  '210': 'America/Chicago', '214': 'America/Chicago', '254': 'America/Chicago',
  '281': 'America/Chicago', '346': 'America/Chicago', '361': 'America/Chicago',
  '409': 'America/Chicago', '469': 'America/Chicago', '512': 'America/Chicago',
  '682': 'America/Chicago', '713': 'America/Chicago', '726': 'America/Chicago',
  '737': 'America/Chicago', '806': 'America/Chicago', '817': 'America/Chicago',
  '830': 'America/Chicago', '832': 'America/Chicago', '903': 'America/Chicago',
  '915': 'America/Chicago', '936': 'America/Chicago', '940': 'America/Chicago',
  '956': 'America/Chicago', '972': 'America/Chicago', '979': 'America/Chicago',
  // Central — Illinois, Louisiana, Tennessee, etc.
  '312': 'America/Chicago', '314': 'America/Chicago', '318': 'America/Chicago',
  '331': 'America/Chicago', '504': 'America/Chicago', '615': 'America/Chicago',
  '630': 'America/Chicago', '708': 'America/Chicago', '773': 'America/Chicago',
  '815': 'America/Chicago', '847': 'America/Chicago', '901': 'America/Chicago',
  // Mountain — Colorado, Arizona
  '303': 'America/Denver', '720': 'America/Denver', '719': 'America/Denver',
  '480': 'America/Phoenix', '520': 'America/Phoenix', '602': 'America/Phoenix',
  '623': 'America/Phoenix', '928': 'America/Phoenix',
  // Eastern — Florida
  '239': 'America/New_York', '305': 'America/New_York', '321': 'America/New_York',
  '352': 'America/New_York', '386': 'America/New_York', '407': 'America/New_York',
  '561': 'America/New_York', '727': 'America/New_York', '754': 'America/New_York',
  '772': 'America/New_York', '786': 'America/New_York', '813': 'America/New_York',
  '850': 'America/New_York', '863': 'America/New_York', '904': 'America/New_York',
  '941': 'America/New_York', '954': 'America/New_York',
  // Eastern — Georgia, Virginia, NY, NJ, etc.
  '404': 'America/New_York', '470': 'America/New_York', '678': 'America/New_York',
  '770': 'America/New_York', '212': 'America/New_York', '347': 'America/New_York',
  '516': 'America/New_York', '631': 'America/New_York', '646': 'America/New_York',
  '718': 'America/New_York', '917': 'America/New_York', '201': 'America/New_York',
  '551': 'America/New_York', '609': 'America/New_York', '732': 'America/New_York',
  '856': 'America/New_York', '908': 'America/New_York', '973': 'America/New_York',
  '571': 'America/New_York', '703': 'America/New_York', '757': 'America/New_York',
  '804': 'America/New_York',
  // Hawaii
  '808': 'Pacific/Honolulu',
};

function getTimezoneForPhone(phone: string): string {
  // phone is E.164: +1XXXXXXXXXX → area code is digits 2-4
  const digits = phone.replace(/\D/g, '');
  const areaCode = digits.startsWith('1') ? digits.slice(1, 4) : digits.slice(0, 3);
  return AREA_CODE_TZ[areaCode] ?? 'America/New_York';
}

function nowInOwnerTz(phone: string): { local: Date; tzName: string } {
  const tzName = getTimezoneForPhone(phone);
  const offset = TZ_OFFSETS[tzName] ?? -5;
  const now = new Date();
  const utcMs = now.getTime() + now.getTimezoneOffset() * 60_000;
  return { local: new Date(utcMs + offset * 3600_000), tzName };
}

function computeMagicLinkSendTime(phone: string): Date {
  const { local, tzName } = nowInOwnerTz(phone);
  const hour = local.getHours();
  const day = local.getDay(); // 0=Sun, 6=Sat

  const isWeekend = day === 0 || day === 6;
  const isLateNight = hour >= 20 || hour < 6;

  if (isLateNight) {
    // Next morning 9:30am local
    const next = new Date(local);
    if (hour >= 20) {
      next.setDate(next.getDate() + 1);
    }
    next.setHours(9, 30, 0, 0);
    const deltaMs = next.getTime() - local.getTime();
    console.log(`${LOG} Late night in ${tzName} (${hour}:00) → morning delivery in ${Math.round(deltaMs / 3600_000)}h`);
    return new Date(Date.now() + deltaMs);
  }

  if (isWeekend) {
    console.log(`${LOG} Weekend in ${tzName} (${hour}:00) → +4h delivery`);
    return new Date(Date.now() + 4 * 3600_000);
  }

  // Weekday daytime
  console.log(`${LOG} Weekday daytime in ${tzName} (${hour}:00) → +5h delivery`);
  return new Date(Date.now() + 5 * 3600_000);
}

function describeDelay(sendAfter: Date): string {
  const diffMs = sendAfter.getTime() - Date.now();
  const hours = Math.round(diffMs / 3600_000 * 10) / 10;
  return `in ~${hours}h (at ${sendAfter.toISOString()})`;
}

// ── Experience accepted: shell business + autopilot job + lifecycle ──

import { createShellBusiness } from '@/lib/(atoms)/api-clients/shell-business-client';

export async function markExperienceAccepted(state: OutreachState): Promise<OutreachState> {
  let updated = { ...state };

  // 1) Update lifecycle stage
  try {
    await db.user.update({
      where: { id: state.userId },
      data: { lifecycleStage: 'experience_accepted' },
    });
    console.log(`${LOG} Marked user ${state.userId} as experience_accepted`);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`${LOG} Failed to update lifecycle for user=${state.userId}:`, msg);
  }

  // 2) Create shell business on business-backend
  try {
    const result = await createShellBusiness(state.phone, { name: state.name });
    if (result.success && result.businessId) {
      updated.businessId = result.businessId;
      updated.vietlistUserId = result.vietlistUserId;
      console.log(`${LOG} Shell business created: bizId=${result.businessId} vietlistUser=${result.vietlistUserId}`);

      // 3) Upsert NailyPreference (autopilot job: ready, not running)
      try {
        await db.nailyPreference.upsert({
          where: { businessId: result.businessId },
          update: { autoExecute: false },
          create: { businessId: result.businessId, autoExecute: false },
        });
        console.log(`${LOG} NailyPreference set: bizId=${result.businessId} autoExecute=false`);
      } catch (prefErr: unknown) {
        const msg = prefErr instanceof Error ? prefErr.message : String(prefErr);
        console.error(`${LOG} Failed to upsert NailyPreference for bizId=${result.businessId}:`, msg);
      }

      // 4) Schedule magic link SMS with context-based timing
      try {
        const sendAfter = computeMagicLinkSendTime(state.phone);
        const delayDesc = describeDelay(sendAfter);
        await db.scheduledOutreachSms.create({
          data: {
            phone: state.phone,
            userId: state.userId,
            conversationId: state.conversationId,
            businessId: result.businessId,
            vietlistUserId: result.vietlistUserId,
            jobType: 'magic_link',
            status: 'pending',
            sendAfter,
            metadata: { language: state.language } as any,
          },
        });
        console.log(`${LOG} Scheduled magic link SMS for ***${state.phone.slice(-4)} → ${delayDesc}`);
      } catch (schedErr: unknown) {
        const msg = schedErr instanceof Error ? schedErr.message : String(schedErr);
        console.error(`${LOG} Failed to schedule magic link SMS:`, msg);
      }

      // 5) Schedule follow-up email (48h after acceptance, cancelled if login detected)
      try {
        const followUpAfter = new Date(Date.now() + 48 * 3600_000);
        await db.scheduledOutreachSms.create({
          data: {
            phone: state.phone,
            userId: state.userId,
            conversationId: state.conversationId,
            businessId: result.businessId,
            vietlistUserId: result.vietlistUserId,
            jobType: 'follow_up',
            status: 'pending',
            sendAfter: followUpAfter,
            metadata: { language: state.language, name: state.name } as any,
          },
        });
        console.log(`${LOG} Scheduled follow-up email for ***${state.phone.slice(-4)} → in 48h`);
      } catch (schedErr: unknown) {
        const msg = schedErr instanceof Error ? schedErr.message : String(schedErr);
        console.error(`${LOG} Failed to schedule follow-up email:`, msg);
      }
    } else {
      console.warn(`${LOG} Shell business creation failed: ${result.message}`);
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`${LOG} Shell business call failed:`, msg);
  }

  // 5) Persist businessId on state (Redis + DB metadata happens in saveOutreachState)
  await saveOutreachState(updated);
  return updated;
}
