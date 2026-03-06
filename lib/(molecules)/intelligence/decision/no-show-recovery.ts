/**
 * Decision Engine — Plan 4: No-Show Recovery
 *
 * When a no-show alert fires, this module:
 *   1. Validates the appointment hasn't been checked in (race condition guard)
 *   2. Fetches customer contact info
 *   3. Determines escalation stage (deterministic, no LLM)
 *   4. Checks payment guard (never auto-act on paid appointments)
 *   5. Drafts stage-appropriate SMS via message-drafter
 *   6. Counts historical no-shows for the customer
 *   7. Returns an ActionPlan with proposed actions
 *
 * Execution handlers:
 *   - executeNoShowCheckinSMS() — sends the check-in/grace SMS
 *   - executeFlagNoShow() — marks appointment as no-show via business-backend API
 *
 * Feedback loop: when a no-show is confirmed, the freed slot is detected
 * by the next scanGaps() run → Gap Recovery takes over to fill it.
 */

import type { NailyTask } from '../naily-tasks';
import type { ActionPlan, ProposedAction } from './types';
import { readonlyQuery } from '@/lib/businessDb';
import { draftMessage } from './message-drafter';
import { setRateLimit, incrementDailySMS } from './guardrails';
import { enrichContext } from './context-enricher';
import { adviseStrategy } from './strategy-advisor';

// ── Types ──────────────────────────────────────────────────

type NoShowStage = 'GENTLE_CHECKIN' | 'GRACE_PERIOD' | 'MARK_NO_SHOW';

// ── Stage determination (deterministic — no LLM) ───────────

export function determineNoShowStage(minutesLate: number): NoShowStage {
  if (minutesLate < 15) return 'GENTLE_CHECKIN';
  if (minutesLate < 30) return 'GRACE_PERIOD';
  return 'MARK_NO_SHOW';
}

// ── Main planner ───────────────────────────────────────────

export async function planNoShowRecovery(
  task: NailyTask,
  businessId: number
): Promise<ActionPlan | null> {
  const { appointmentId } = task.data as { appointmentId: number };
  if (!appointmentId) {
    console.log('[NoShowRecovery] Missing appointmentId in task data, skipping');
    return null;
  }

  // Step 1 — Fetch appointment details
  const appointment = (await readonlyQuery('appointment', 'findFirst', {
    where: { id: appointmentId },
    select: {
      id: true,
      status: true,
      start_time: true,
      end_time: true,
      scheduled_date: true,
      total_amount: true,
      payment_status: true,
      customer_id: true,
      checked_in_at: true,
      participants: { select: { user_id: true, guest_name: true } },
      services: { select: { technician_id: true, service_id: true } },
    },
  }, businessId)) as any;

  if (!appointment) {
    console.log(`[NoShowRecovery] Appointment ${appointmentId} not found`);
    return null;
  }

  // Abort if already checked in (race condition between scan and plan)
  if (appointment.checked_in_at) {
    console.log(`[NoShowRecovery] Appointment ${appointmentId} already checked in — aborting`);
    return null;
  }

  // Get customer contact info
  const userId = appointment.participants?.[0]?.user_id;
  let phone: string | null = null;
  let firstName = 'there';
  let language: 'en' | 'vi' = 'en';

  if (userId) {
    const user = (await readonlyQuery('user', 'findFirst', {
      where: { id: userId },
      select: { phoneNumber: true, firstName: true, metadata: true },
    }, businessId)) as any;

    phone = user?.phoneNumber || null;
    firstName = user?.firstName || 'there';
    language = detectLanguage(user?.metadata);
  }

  // If no phone from user table, try business_customer
  if (!phone && appointment.customer_id) {
    const bc = (await readonlyQuery('business_customer', 'findFirst', {
      where: { customer_id: appointment.customer_id },
      select: { phone: true, full_name: true },
    }, businessId)) as any;

    phone = bc?.phone || null;
    if (!firstName || firstName === 'there') {
      firstName = extractFirstName(bc?.full_name) || firstName;
    }
  }

  // Business info for language detection fallback and message drafting
  const business = (await readonlyQuery('new_business', 'findFirst', {
    where: {},
    select: { name: true, is_vietnamese_owned: true },
  }, businessId)) as any;

  const businessName = business?.name || 'our salon';
  if (business?.is_vietnamese_owned && language === 'en') {
    language = 'vi';
  }

  // Step 2 — Enrich context (Llama) + get strategy (Opus)
  const enriched = await enrichContext(task, businessId);
  const strategy = await adviseStrategy(task, enriched, businessId);

  // Step 3 — Determine escalation stage
  const minutesLate = calculateMinutesLate(appointment.start_time);
  const stage = determineNoShowStage(minutesLate);
  console.log(`[NoShowRecovery] Appointment ${appointmentId}: ${minutesLate} min late → stage ${stage} (Opus approach: ${strategy.approach})`);

  // Step 4 — Payment guard
  const hasPayment =
    appointment.payment_status === 'paid' ||
    appointment.payment_status === 'deposit_paid';

  // Step 5 — Determine send timing based on Opus strategy
  const sendAt = strategy.approach === 'wait_longer'
    ? new Date(Date.now() + 15 * 60 * 1000).toISOString()
    : undefined;

  // Step 6 — Draft stage-appropriate message with enriched context + strategy
  let gentleSms: string | undefined;
  let graceSms: string | undefined;

  const slotTime = formatTo12h(appointment.start_time);

  if (stage === 'GENTLE_CHECKIN' && phone) {
    try {
      gentleSms = await draftMessage({
        messageType: 'noshow_gentle_sms',
        language,
        businessName,
        recipientFirstName: firstName,
        slotTime,
        slotDate: 'today',
        enrichedContext: enriched,
        strategyBrief: strategy,
      });
    } catch (err) {
      console.error('[NoShowRecovery] Failed to draft gentle SMS:', err);
      gentleSms = buildFallbackSms('gentle', firstName, slotTime, businessName, language);
    }
  }

  if (stage === 'GRACE_PERIOD' && phone) {
    try {
      graceSms = await draftMessage({
        messageType: 'noshow_grace_sms',
        language,
        businessName,
        recipientFirstName: firstName,
        slotTime,
        slotDate: 'today',
        enrichedContext: enriched,
        strategyBrief: strategy,
      });
    } catch (err) {
      console.error('[NoShowRecovery] Failed to draft grace SMS:', err);
      graceSms = buildFallbackSms('grace', firstName, slotTime, businessName, language);
    }
  }

  // Step 7 — Count historical no-shows for this customer
  let noShowCount = 0;
  if (appointment.customer_id) {
    noShowCount = (await readonlyQuery('appointment', 'count', {
      where: {
        customer_id: appointment.customer_id,
        status: 'no_show',
      },
    }, businessId)) as number;
  }

  // Step 8 — Build ActionPlan
  const actions: ProposedAction[] = [];

  if (stage === 'GENTLE_CHECKIN' && phone && gentleSms) {
    actions.push({
      id: `noshow_${Date.now()}_gentle_${appointmentId}`,
      actionType: 'SEND_NOSHOW_VIDEO_SMS',
      status: 'proposed',
      label: sendAt ? 'Send check-in video (delayed)' : 'Send check-in video',
      draftContent: gentleSms,
      recipients: [{
        userId: userId || 0,
        name: firstName,
        phone,
        language,
      }],
      metadata: { appointmentId, stage: 'GENTLE_CHECKIN', sendAt, businessName, taskType: 'no_show_alert' },
    });
  }

  if (stage === 'GRACE_PERIOD' && phone && graceSms) {
    actions.push({
      id: `noshow_${Date.now()}_grace_${appointmentId}`,
      actionType: 'SEND_NOSHOW_VIDEO_SMS',
      status: 'proposed',
      label: sendAt ? 'Send grace period video (delayed)' : 'Send grace period video',
      draftContent: graceSms,
      recipients: [{
        userId: userId || 0,
        name: firstName,
        phone,
        language,
      }],
      metadata: { appointmentId, stage: 'GRACE_PERIOD', sendAt, businessName, taskType: 'no_show_alert' },
    });
  }

  if (stage === 'MARK_NO_SHOW') {
    actions.push({
      id: `noshow_${Date.now()}_flag_${appointmentId}`,
      actionType: 'FLAG_NOSHOW',
      status: 'proposed',
      label: 'Mark as no-show',
      metadata: {
        appointmentId,
        customerId: appointment.customer_id,
        noShowCount: noShowCount + 1,
        hasPayment,
        freedSlot: {
          start: appointment.start_time,
          end: appointment.end_time,
        },
      },
    });
  }

  // If Opus suggests a backup waitlist client, add a secondary action
  if (strategy.suggestedNextMove && strategy.suggestedNextMove.toLowerCase().includes('waitlist')) {
    actions.push({
      id: `noshow_${Date.now()}_waitlist_${appointmentId}`,
      actionType: 'TEXT_WAITLIST_CLIENT',
      status: 'proposed',
      label: 'Text waitlist backup',
      metadata: {
        appointmentId,
        suggestion: strategy.suggestedNextMove,
        freedSlot: {
          start: appointment.start_time,
          end: appointment.end_time,
        },
      },
    });
  }

  if (actions.length === 0) {
    console.log('[NoShowRecovery] No actions to propose (no phone or draft failed)');
    return null;
  }

  const endOfDay = new Date();
  endOfDay.setHours(23, 59, 59, 999);

  return {
    taskId: task.id,
    taskType: 'no_show_alert',
    fingerprint: '',
    actions,
    context: {
      customerName: firstName,
      minutesLate,
      stage,
      noShowHistory: noShowCount,
      hasPayment,
      appointmentValue: appointment.total_amount,
      summary: strategy.summary,
      reasoning: strategy.reasoning,
      sentiment: enriched.sentiment,
      keyPoints: strategy.keyPoints,
      suggestedNextMove: strategy.suggestedNextMove,
    },
    createdAt: new Date().toISOString(),
    expiresAt: endOfDay.toISOString(),
  };
}

// ── Execution: SEND_NOSHOW_CHECKIN_SMS ─────────────────────

export interface ExecuteNoShowSMSResult {
  success: boolean;
  message: string;
  messageSid?: string;
}

export async function executeNoShowCheckinSMS(
  action: ProposedAction,
  businessId: number
): Promise<ExecuteNoShowSMSResult> {
  const appointmentId = action.metadata?.appointmentId as number;

  // Re-validate: check if the client has since checked in
  if (appointmentId) {
    const apt = (await readonlyQuery('appointment', 'findFirst', {
      where: { id: appointmentId },
      select: { checked_in_at: true },
    }, businessId)) as any;

    if (apt?.checked_in_at) {
      return {
        success: false,
        message: 'Client has already checked in — SMS not sent.',
      };
    }
  }

  const recipient = action.recipients?.[0];
  if (!recipient) {
    return { success: false, message: 'No recipient found on action.' };
  }
  if (!recipient.phone) {
    return { success: false, message: 'Recipient has no phone number.' };
  }
  if (!action.draftContent) {
    return { success: false, message: 'No SMS content found on action.' };
  }

  const { sendBusinessSMS } = await import('@/lib/(atoms)/sms/sms-api-client');
  const smsResult = await sendBusinessSMS(businessId, action.draftContent, recipient.userId);

  if (!smsResult.success) {
    return { success: false, message: `SMS failed: ${smsResult.message}` };
  }

  await setRateLimit(recipient.userId, 'noshow_sms', 24 * 60 * 60);
  await setRateLimit(recipient.userId, 'any_sms', 72 * 60 * 60);
  await incrementDailySMS(businessId);

  console.log(
    `[NoShowRecovery] Check-in SMS sent to ${recipient.name} (***${recipient.phone.slice(-4)}), SID: ${smsResult.messageSid}`
  );

  return {
    success: true,
    message: `Check-in SMS sent to ${recipient.name}.`,
    messageSid: smsResult.messageSid,
  };
}

// ── Execution: FLAG_NOSHOW ─────────────────────────────────

export interface ExecuteFlagNoShowResult {
  success: boolean;
  message: string;
}

export async function executeFlagNoShow(
  action: ProposedAction,
  _businessId: number
): Promise<ExecuteFlagNoShowResult> {
  const meta = action.metadata as {
    appointmentId: number;
    customerId?: number;
    noShowCount: number;
    hasPayment: boolean;
  };

  if (!meta?.appointmentId) {
    return { success: false, message: 'No appointmentId in action metadata.' };
  }

  const BUSINESS_BACKEND_URL = process.env.BUSINESS_BACKEND_URL;
  if (!BUSINESS_BACKEND_URL) {
    console.warn('[NoShowRecovery] BUSINESS_BACKEND_URL not set — cannot update appointment status');
    return {
      success: false,
      message: 'Business backend URL not configured. Cannot mark as no-show.',
    };
  }

  try {
    // 1. Update appointment status to 'no_show'
    const statusRes = await fetch(
      `${BUSINESS_BACKEND_URL}/api/appointments/${meta.appointmentId}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'no_show' }),
      }
    );

    if (!statusRes.ok) {
      const errText = await statusRes.text().catch(() => 'Unknown error');
      return {
        success: false,
        message: `Failed to mark appointment as no-show: ${statusRes.status} — ${errText}`,
      };
    }

    // 2. If repeated offender (3+ no-shows), tag the customer
    if (meta.noShowCount >= 3 && meta.customerId) {
      try {
        await fetch(
          `${BUSINESS_BACKEND_URL}/api/customers/${meta.customerId}/tags`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tag: 'high_no_show_risk' }),
          }
        );
        console.log(
          `[NoShowRecovery] Tagged customer ${meta.customerId} as high_no_show_risk (${meta.noShowCount} no-shows)`
        );
      } catch (tagErr) {
        console.warn('[NoShowRecovery] Failed to tag customer (non-critical):', tagErr);
      }
    }

    const slotInfo = action.metadata?.freedSlot as { start: string; end: string } | undefined;
    const slotMsg = slotInfo
      ? ` Slot ${formatTo12h(slotInfo.start)}–${formatTo12h(slotInfo.end)} freed for gap recovery.`
      : '';

    console.log(
      `[NoShowRecovery] Appointment ${meta.appointmentId} marked as no-show.${slotMsg}`
    );

    return {
      success: true,
      message: `Marked as no-show (${ordinal(meta.noShowCount)} for this client).${slotMsg}`,
    };
  } catch (err) {
    console.error('[NoShowRecovery] executeFlagNoShow error:', err);
    return {
      success: false,
      message: `Error flagging no-show: ${err instanceof Error ? err.message : 'unknown error'}`,
    };
  }
}

// ── Helpers ────────────────────────────────────────────────

function calculateMinutesLate(startTime: string): number {
  if (!startTime) return 0;
  const now = new Date();
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const [hStr, mStr] = startTime.split(':');
  const startMinutes = parseInt(hStr, 10) * 60 + parseInt(mStr, 10);
  return Math.max(0, nowMinutes - startMinutes);
}

function formatTo12h(time24: string): string {
  if (!time24) return time24;
  const [hStr, mStr] = time24.split(':');
  let h = parseInt(hStr, 10);
  const suffix = h >= 12 ? 'PM' : 'AM';
  if (h === 0) h = 12;
  else if (h > 12) h -= 12;
  return `${h}:${mStr} ${suffix}`;
}

function extractFirstName(fullName?: string): string {
  if (!fullName) return '';
  return fullName.split(/\s+/)[0];
}

function detectLanguage(metadata: any): 'en' | 'vi' {
  if (!metadata) return 'en';
  const lang = metadata.preferredLanguage || metadata.language;
  if (lang === 'vi' || lang === 'vietnamese') return 'vi';
  return 'en';
}

function buildFallbackSms(
  stage: 'gentle' | 'grace',
  name: string,
  slotTime: string,
  businessName: string,
  language: 'en' | 'vi'
): string {
  if (language === 'vi') {
    return stage === 'gentle'
      ? `Chào ${name}, bạn đang trên đường đến ${businessName} lúc ${slotTime} phải không? Chúng tôi đang chờ bạn!`
      : `Chào ${name}, chúng tôi vẫn giữ chỗ cho bạn tại ${businessName}. Nếu có thay đổi, hãy nhắn lại nhé!`;
  }
  return stage === 'gentle'
    ? `Hi ${name}, just checking — are you on your way for your ${slotTime} at ${businessName}? We're ready for you!`
    : `Hi ${name}, we're holding your ${slotTime} spot at ${businessName}. If plans changed, no worries — reply and we'll reschedule.`;
}

function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}
