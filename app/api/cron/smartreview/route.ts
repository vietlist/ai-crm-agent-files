/**
 * GET /api/cron/smartreview
 *
 * Cron endpoint — called every 60 seconds by system cron.
 * Two jobs per tick:
 *   A) Scan recently completed appointments → create flywheel states
 *   B) Execute due phase transitions (send SMS, create coupons, etc.)
 *
 * Auth: CRON_SECRET header.
 *
 * Crontab:
 *   * * * * * curl -s -H "Authorization: Bearer $CRON_SECRET" http://localhost:2910/api/cron/smartreview
 */

import { NextRequest } from 'next/server';
import { PrismaClient } from '@prisma/client';
import { businessDb, readonlyQuery } from '@/lib/businessDb';
import {
  createSmartReviewState,
  scanDueJobs,
  updatePhase,
  deleteState,
  setPhoneIndex,
  getGoogleReviewUrl,
  getSatisfactionSignal,
  getBusinessGoogleRating,
  type SmartReviewState,
} from '@/lib/(molecules)/intelligence/decision/smartreview-state';
import {
  generateFingerprint,
  isAlreadyActioned,
  markActioned,
  getTTLForTaskType,
} from '@/lib/(molecules)/intelligence/decision/fingerprint';
import {
  canSendSMS,
  setRateLimit,
  incrementDailySMS,
} from '@/lib/(molecules)/intelligence/decision/guardrails';
import { sendBusinessSMS } from '@/lib/(atoms)/sms/sms-api-client';
import { createCoupon } from '@/lib/(atoms)/api-clients/coupon-api-client';
import {
  generateReviewContent,
  enqueueAutopost,
} from '@/lib/(molecules)/intelligence/smartreview-content';
import * as tpl from '@/lib/(molecules)/intelligence/smartreview-templates';

const CRON_SECRET = process.env.CRON_SECRET || '';
const LOG = '[Cron:SmartReview]';

const DELAY_MS = 2 * 60 * 60 * 1000;         // 2 hours — gives client time to submit internal feedback
const NO_REPLY_WINDOW_MS = 24 * 60 * 60 * 1000;
const DAY2_MS = 2 * 24 * 60 * 60 * 1000;
const DAY3_MS = 3 * 24 * 60 * 60 * 1000;

const MIN_BOOKING_VALUE = 50;
const MAX_NEW_PER_TICK = 50;
const MAX_EXEC_PER_TICK = 20;
const BIZ_BATCH_SIZE = 10;

// ── Main DB prisma (for writing SmartReviewLog / ClientConsent) ──

const prisma = new PrismaClient();

// ── Route handler ──────────────────────────────────────────

export async function GET(request: NextRequest) {
  const authHeader = request.headers.get('authorization');
  const token = authHeader?.replace('Bearer ', '');

  if (!token || token !== CRON_SECRET) {
    return Response.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  const start = Date.now();

  try {
    const [scanResult, execResult] = await Promise.all([
      jobA_scanCompleted(),
      jobB_executeDue(),
    ]);

    return Response.json({
      success: true,
      scan: scanResult,
      exec: execResult,
      elapsedMs: Date.now() - start,
    });
  } catch (err) {
    console.error(`${LOG} Error:`, err);
    return Response.json(
      {
        success: false,
        error: err instanceof Error ? err.message : 'Internal error',
        elapsedMs: Date.now() - start,
      },
      { status: 500 },
    );
  }
}

// ═══════════════════════════════════════════════════════════
// Job A — Scan new completed appointments
// ═══════════════════════════════════════════════════════════

interface ScanStats {
  businessesScanned: number;
  appointmentsFound: number;
  flywheelsCreated: number;
  skipped: { dedup: number; ineligible: number; guardrail: number };
}

async function jobA_scanCompleted(): Promise<ScanStats> {
  const stats: ScanStats = {
    businessesScanned: 0,
    appointmentsFound: 0,
    flywheelsCreated: 0,
    skipped: { dedup: 0, ineligible: 0, guardrail: 0 },
  };

  let businesses: Array<{ id: number; name: string }>;
  try {
    businesses = await (businessDb as any).new_business.findMany({
      where: { status: 'active' },
      select: { id: true, name: true },
      take: 200,
    });
  } catch (err: any) {
    console.error(`${LOG} Failed to fetch businesses:`, err.message);
    return stats;
  }

  const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
  const todayStr = new Date().toISOString().split('T')[0];

  for (let i = 0; i < businesses.length; i += BIZ_BATCH_SIZE) {
    const batch = businesses.slice(i, i + BIZ_BATCH_SIZE);

    for (const biz of batch) {
      if (stats.flywheelsCreated >= MAX_NEW_PER_TICK) break;

      try {
        const appts = await readonlyQuery('appointment', 'findMany', {
          where: {
            status: 'completed',
            updated_at: { gte: twoHoursAgo },
            total_amount: { gte: MIN_BOOKING_VALUE },
          },
          include: {
            services: {
              include: {
                service: { select: { name: true } },
                technician: { select: { id: true, full_name: true } },
              },
            },
            participants: {
              select: { user_id: true },
              take: 1,
            },
          },
          take: 50,
        }, biz.id);

        stats.businessesScanned++;
        stats.appointmentsFound += appts.length;

        for (const appt of appts) {
          if (stats.flywheelsCreated >= MAX_NEW_PER_TICK) break;

          const fp = generateFingerprint('smartreview', appt.id, todayStr);
          if (await isAlreadyActioned(fp)) {
            stats.skipped.dedup++;
            continue;
          }

          const userId = appt.participants?.[0]?.user_id;
          if (!userId) {
            stats.skipped.ineligible++;
            continue;
          }

          const guard = await canSendSMS(userId, biz.id);
          if (!guard.allowed) {
            stats.skipped.guardrail++;
            continue;
          }

          const primaryService = appt.services?.[0];
          const serviceName = primaryService?.service?.name || 'your service';
          const techName = primaryService?.technician?.full_name || '';

          let clientFirstName = '';
          try {
            const user = await readonlyQuery('user', 'findFirst', {
              where: { id: userId },
              select: { firstName: true },
            }, biz.id) as any;
            clientFirstName = user?.firstName || '';
          } catch { /* best effort */ }

          await markActioned(fp, getTTLForTaskType('smartreview'));

          await createSmartReviewState(appt.id, {
            salonId: biz.id,
            clientId: userId,
            userId,
            clientFirstName,
            serviceName,
            techName,
            bookingTotal: String(appt.total_amount ?? '0'),
            salonBrand: biz.name,
            scheduledFor: Date.now() + DELAY_MS,
          });

          stats.flywheelsCreated++;
          console.log(`${LOG} SMARTREVIEW_TRIGGER_RECEIVED booking=${appt.id} biz=${biz.id}`);
        }
      } catch (err: any) {
        console.error(`${LOG} Scan error for biz=${biz.id}:`, err.message);
      }
    }

    if (stats.flywheelsCreated >= MAX_NEW_PER_TICK) break;
  }

  if (stats.flywheelsCreated > 0) {
    console.log(`${LOG} Job A: created ${stats.flywheelsCreated} flywheels from ${stats.appointmentsFound} appointments`);
  }

  return stats;
}

// ═══════════════════════════════════════════════════════════
// Job B — Execute due phase transitions
// ═══════════════════════════════════════════════════════════

interface ExecStats {
  processed: number;
  byPhase: Record<string, number>;
  errors: number;
}

async function jobB_executeDue(): Promise<ExecStats> {
  const stats: ExecStats = { processed: 0, byPhase: {}, errors: 0 };

  const dueJobs = await scanDueJobs(MAX_EXEC_PER_TICK);

  for (const { bookingId, state } of dueJobs) {
    try {
      await executePhase(Number(bookingId), state);
      stats.processed++;
      stats.byPhase[state.phase] = (stats.byPhase[state.phase] || 0) + 1;
    } catch (err: any) {
      stats.errors++;
      console.error(`${LOG} Phase exec error booking=${bookingId} phase=${state.phase}:`, err.message);
    }
  }

  if (stats.processed > 0) {
    console.log(`${LOG} Job B: executed ${stats.processed} phases`, stats.byPhase);
  }

  return stats;
}

// ── Phase dispatch ─────────────────────────────────────────

async function executePhase(bookingId: number, state: SmartReviewState): Promise<void> {
  const salonId = Number(state.salonId);
  const userId = Number(state.userId);
  const vars: tpl.TemplateVars = {
    firstName: state.clientFirstName || 'there',
    salonBrand: state.salonBrand || 'the salon',
    serviceName: state.serviceName || 'your service',
    techName: state.techName || undefined,
  };

  switch (state.phase) {
    case 'scheduled':
      return handleScheduled(bookingId, state, salonId, userId, vars);
    case 'outreach_sent':
      return handleOutreachSent(bookingId, state, salonId, userId, vars);
    case 'awaiting_response':
      return handleAwaitingResponse(bookingId, state, salonId);
    case 'consented':
      return handleConsented(bookingId, state, salonId, userId, vars);
    case 'declined':
      return handleDeclined(bookingId, state, salonId);
    case 'day2_due':
      return handleDay2(bookingId, state, salonId, userId, vars);
    case 'day5_due':
      return handleDay5(bookingId, state, salonId, userId, vars);
    default:
      console.warn(`${LOG} Unknown phase "${state.phase}" for booking=${bookingId}`);
  }
}

// ── Phase handlers ─────────────────────────────────────────

async function handleScheduled(
  bookingId: number,
  state: SmartReviewState,
  salonId: number,
  userId: number,
  vars: tpl.TemplateVars,
): Promise<void> {
  // Suppress flywheel entirely if internal feedback was negative
  const signal = await getSatisfactionSignal(bookingId);
  if (signal?.satisfaction === 'negative') {
    console.log(`${LOG} SMARTREVIEW_SUPPRESSED_LOW_RATING booking=${bookingId} rating=${signal.rating}`);
    await writeSmartReviewLog(bookingId, state, 'suppressed_low_rating');
    await deleteState(bookingId);
    return;
  }

  const guard = await canSendSMS(userId, salonId);
  if (!guard.allowed) {
    await updatePhase(bookingId, 'scheduled', {
      scheduledFor: String(Date.now() + 60 * 60 * 1000),
    });
    console.log(`${LOG} Rescheduled booking=${bookingId}: ${guard.reason}`);
    return;
  }

  const text = tpl.initialOutreach(vars);
  const smsResult = await sendBusinessSMS(salonId, text, userId);

  if (!smsResult.success) {
    console.error(`${LOG} SMS failed for booking=${bookingId}: ${smsResult.message}`);
    await updatePhase(bookingId, 'scheduled', {
      scheduledFor: String(Date.now() + 60 * 60 * 1000),
    });
    return;
  }

  await setRateLimit(userId, 'smartreview');
  await incrementDailySMS(salonId);

  // Set phone reverse index for inbound reply matching
  try {
    const user = await readonlyQuery('user', 'findFirst', {
      where: { id: userId },
      select: { phoneNumber: true },
    }, salonId) as any;
    if (user?.phoneNumber) {
      await setPhoneIndex(user.phoneNumber, bookingId);
    }
  } catch { /* best effort */ }

  await updatePhase(bookingId, 'outreach_sent', {
    scheduledFor: String(Date.now() + NO_REPLY_WINDOW_MS),
    twilioSid: smsResult.messageSid || '',
  });

  console.log(`${LOG} SMARTREVIEW_SMS_SENT booking=${bookingId}`);
}

async function handleOutreachSent(
  bookingId: number,
  state: SmartReviewState,
  salonId: number,
  userId: number,
  vars: tpl.TemplateVars,
): Promise<void> {
  // 24h passed with no reply — send one reminder
  const guard = await canSendSMS(userId, salonId);
  if (!guard.allowed) {
    await updatePhase(bookingId, 'awaiting_response', {
      scheduledFor: String(Date.now() + NO_REPLY_WINDOW_MS),
      attempts: '1',
    });
    return;
  }

  const text = tpl.noReplyReminder(vars);
  const smsResult = await sendBusinessSMS(salonId, text, userId);

  if (smsResult.success) {
    await incrementDailySMS(salonId);
  }

  await updatePhase(bookingId, 'awaiting_response', {
    scheduledFor: String(Date.now() + NO_REPLY_WINDOW_MS),
    attempts: '1',
  });

  console.log(`${LOG} SMARTREVIEW_REMINDER_SENT booking=${bookingId}`);
}

async function handleAwaitingResponse(
  bookingId: number,
  state: SmartReviewState,
  salonId: number,
): Promise<void> {
  // Still no reply after reminder — give up
  await writeSmartReviewLog(bookingId, state, 'no_response');
  await deleteState(bookingId);
  console.log(`${LOG} SMARTREVIEW_NO_RESPONSE booking=${bookingId}`);
}

async function handleConsented(
  bookingId: number,
  state: SmartReviewState,
  salonId: number,
  userId: number,
  vars: tpl.TemplateVars,
): Promise<void> {
  // 1) Create coupon
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  const code = `NAILY${randomAlpha(4)}`;

  const couponResult = await createCoupon({
    businessId: salonId,
    name: `SmartReview Thank-You — ${state.clientFirstName || 'Client'}`,
    code,
    discountType: 'percentage',
    discountValue: 5,
    validFrom: now.toISOString().split('T')[0],
    validTo: expiresAt.toISOString().split('T')[0],
    description: 'Automatic 5% thank-you reward from SmartReview flywheel.',
    usageLimit: 1,
    metadata: { origin: 'smartreview', bookingId },
  });

  let couponCode = code;
  let couponId = '';
  if (couponResult.success) {
    couponCode = couponResult.code || code;
    couponId = String(couponResult.couponId || '');
    console.log(`${LOG} SMARTREVIEW_COUPON_CREATED booking=${bookingId} code=${couponCode}`);
  } else {
    console.error(`${LOG} Coupon creation failed for booking=${bookingId}: ${couponResult.message}`);
  }

  // 2) Send "consent yes" reply
  const consentReply = tpl.consentYes(vars);
  await sendBusinessSMS(salonId, consentReply, userId);
  await incrementDailySMS(salonId);

  // 2b) Send Google Review link — gated on internal satisfaction + business health
  try {
    const signal = await getSatisfactionSignal(bookingId);
    let shouldSendGoogleLink = signal?.satisfaction === 'positive';

    if (shouldSendGoogleLink) {
      const googleRating = await getBusinessGoogleRating(salonId);
      if (googleRating !== null) {
        if (googleRating < 3.5) {
          shouldSendGoogleLink = false;
          console.log(`${LOG} GOOGLE_LINK_BLOCKED_LOW_BIZ_RATING booking=${bookingId} googleAvg=${googleRating}`);
        } else if (googleRating < 4.0 && (signal?.rating ?? 0) < 5) {
          shouldSendGoogleLink = false;
          console.log(`${LOG} GOOGLE_LINK_BLOCKED_MID_BIZ_RATING booking=${bookingId} googleAvg=${googleRating} internalRating=${signal?.rating}`);
        }
      }
    }

    if (shouldSendGoogleLink) {
      const reviewUrl = await getGoogleReviewUrl(salonId);
      if (reviewUrl) {
        const reviewSms = tpl.googleReviewAsk({ ...vars, reviewUrl });
        await sendBusinessSMS(salonId, reviewSms, userId);
        await incrementDailySMS(salonId);
        console.log(`${LOG} SMARTREVIEW_GOOGLE_REVIEW_LINK_SENT booking=${bookingId}`);
      }
    } else {
      console.log(`${LOG} SMARTREVIEW_GOOGLE_LINK_SKIPPED booking=${bookingId} satisfaction=${signal?.satisfaction || 'unknown'}`);
    }
  } catch (err: any) {
    console.warn(`${LOG} Google review link send failed for booking=${bookingId}:`, err.message);
  }

  // 3) Generate content
  let contentGenerated = false;
  let contentJson: any = null;
  try {
    const contentResult = await generateReviewContent({
      clientFirstName: state.clientFirstName || 'Client',
      serviceName: state.serviceName || 'their service',
      salonBrand: state.salonBrand || 'the salon',
      technicianName: state.techName || undefined,
    });

    if (contentResult.success && contentResult.content) {
      contentGenerated = true;
      contentJson = contentResult.content;
      console.log(`${LOG} SMARTREVIEW_CONTENT_JSON_OK booking=${bookingId} source=${contentResult.source}`);

      // 4) Enqueue autopost — post next day at 11 AM salon local time
      const { postingDate, postingTime, timezone } = await computePostingSchedule(salonId);
      await enqueueAutopost({
        salonId,
        platforms: ['facebook', 'instagram'],
        consentId: state.consentId || '',
        clientFirstName: state.clientFirstName || '',
        serviceName: state.serviceName || '',
        postingDate,
        postingTime,
        timezone,
        contentType: 'review_flywheel',
        content: contentResult.content,
        createdAt: new Date().toISOString(),
      });
    }
  } catch (err: any) {
    console.error(`${LOG} Content generation failed for booking=${bookingId}:`, err.message);
  }

  // 5) Schedule Day 2
  await updatePhase(bookingId, 'day2_due', {
    scheduledFor: String(Date.now() + DAY2_MS),
    couponCode,
    couponId,
  });

  // Write partial log data for tracking
  try {
    await prisma.smartReviewLog.upsert({
      where: { bookingId },
      update: {
        couponCode,
        consentGranted: true,
        contentGenerated,
        contentJson: contentJson ?? undefined,
      },
      create: {
        bookingId,
        salonId,
        clientId: Number(state.clientId),
        clientFirstName: state.clientFirstName || null,
        serviceName: state.serviceName || null,
        techName: state.techName || null,
        bookingTotal: state.bookingTotal ? parseFloat(state.bookingTotal) : null,
        finalStatus: 'in_progress',
        couponCode,
        consentGranted: true,
        contentGenerated,
        contentJson: contentJson ?? undefined,
      },
    });
  } catch (err: any) {
    console.error(`${LOG} DB log write failed:`, err.message);
  }

  console.log(`${LOG} SMARTREVIEW_CONSENTED booking=${bookingId} coupon=${couponCode} content=${contentGenerated}`);
}

async function handleDeclined(
  bookingId: number,
  state: SmartReviewState,
  salonId: number,
): Promise<void> {
  await writeSmartReviewLog(bookingId, state, 'declined');
  await deleteState(bookingId);
  console.log(`${LOG} SMARTREVIEW_ABORTED_NO_CONSENT booking=${bookingId}`);
}

async function handleDay2(
  bookingId: number,
  state: SmartReviewState,
  salonId: number,
  userId: number,
  vars: tpl.TemplateVars,
): Promise<void> {
  const guard = await canSendSMS(userId, salonId);
  if (!guard.allowed) {
    await updatePhase(bookingId, 'day5_due', {
      scheduledFor: String(Date.now() + DAY3_MS),
    });
    return;
  }

  const text = tpl.day2Rebook(vars);
  const smsResult = await sendBusinessSMS(salonId, text, userId);
  if (smsResult.success) {
    await incrementDailySMS(salonId);
  }

  await updatePhase(bookingId, 'day5_due', {
    scheduledFor: String(Date.now() + DAY3_MS),
  });

  console.log(`${LOG} SMARTREVIEW_FOLLOWUP_DAY2_SCHEDULED booking=${bookingId}`);
}

async function handleDay5(
  bookingId: number,
  state: SmartReviewState,
  salonId: number,
  userId: number,
  vars: tpl.TemplateVars,
): Promise<void> {
  // Check if coupon was already redeemed
  if (state.couponId) {
    try {
      const coupon = await readonlyQuery('coupon', 'findFirst', {
        where: { id: Number(state.couponId) },
        select: { status: true },
      }, salonId) as any;
      if (coupon?.status === 'redeemed') {
        console.log(`${LOG} Coupon already redeemed, skipping Day 5 for booking=${bookingId}`);
        await writeSmartReviewLog(bookingId, state, 'completed');
        await deleteState(bookingId);
        return;
      }
    } catch { /* send anyway if lookup fails */ }
  }

  const guard = await canSendSMS(userId, salonId);
  if (guard.allowed) {
    const text = tpl.day5Urgency(vars);
    const smsResult = await sendBusinessSMS(salonId, text, userId);
    if (smsResult.success) {
      await incrementDailySMS(salonId);
    }
    console.log(`${LOG} SMARTREVIEW_FOLLOWUP_DAY5_SCHEDULED booking=${bookingId}`);
  }

  await writeSmartReviewLog(bookingId, state, 'completed');
  await deleteState(bookingId);
}

// ── Helpers ────────────────────────────────────────────────

async function writeSmartReviewLog(
  bookingId: number,
  state: SmartReviewState,
  finalStatus: string,
): Promise<void> {
  try {
    await prisma.smartReviewLog.upsert({
      where: { bookingId },
      update: {
        finalStatus,
        completedAt: new Date(),
      },
      create: {
        bookingId,
        salonId: Number(state.salonId),
        clientId: Number(state.clientId),
        clientFirstName: state.clientFirstName || null,
        serviceName: state.serviceName || null,
        techName: state.techName || null,
        bookingTotal: state.bookingTotal ? parseFloat(state.bookingTotal) : null,
        finalStatus,
        consentGranted: state.consentId ? true : false,
        completedAt: new Date(),
      },
    });
  } catch (err: any) {
    console.error(`${LOG} Failed to write SmartReviewLog booking=${bookingId}:`, err.message);
  }
}

function randomAlpha(len: number): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let result = '';
  for (let i = 0; i < len; i++) {
    result += chars[Math.floor(Math.random() * chars.length)];
  }
  return result;
}

/**
 * Fetch salon timezone and compute a posting date/time.
 * Default: next day at 11:00 AM salon local time (good social engagement window).
 */
async function computePostingSchedule(
  salonId: number,
): Promise<{ postingDate: string; postingTime: string; timezone: string }> {
  let timezone = 'America/New_York';
  try {
    const biz = await readonlyQuery('new_business', 'findFirst', {
      where: {},
      select: { timezone: true },
    }, salonId) as any;
    if (biz?.timezone) timezone = biz.timezone;
  } catch { /* fall back to default */ }

  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const postingDate = tomorrow.toLocaleDateString('en-CA', { timeZone: timezone });

  return { postingDate, postingTime: '11:00', timezone };
}
