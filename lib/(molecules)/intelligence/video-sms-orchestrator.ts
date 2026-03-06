/**
 * Video SMS Orchestrator
 *
 * State machine that manages the async lifecycle:
 *   approve → request video → poll → draft SMS → send SMS
 *
 * Two entry points:
 *   1. initiateVideoSMS() — called on owner approval (starts the flow)
 *   2. pollAndSendPendingJobs() — called by cron every 60s (advances the flow)
 *
 * AI boundary: ONLY the SMS message text is AI-generated (message-drafter).
 * Everything else is deterministic.
 */

import { Client } from 'pg';
import {
  requestVideoGeneration,
  getVideoStatus,
  type SmartVideoTrigger,
  type SmartVideoGenerateRequest,
  type SmartVideoClient,
  type SmartVideoJobStatus,
} from '@/lib/(atoms)/api-clients/smart-video-client';
import { sendBusinessSMS } from '@/lib/(atoms)/sms/sms-api-client';
import { draftMessage, type MessageType } from './decision/message-drafter';
import { setRateLimit, incrementDailySMS } from './decision/guardrails';
import type { ProposedAction, ActionType } from './decision/types';

const DATABASE_URL = process.env.DATABASE_URL || '';
const LOG = '[VideoSMS]';
const MAX_RETRIES = 3;
const MAX_SMS_LENGTH = 250;

// ── Types ──────────────────────────────────────────────────

export type VideoJobStatus =
  | 'video_requested'
  | 'video_generating'
  | 'video_ready'
  | 'sms_drafting'
  | 'sms_sent'
  | 'partial'
  | 'failed';

interface VideoJobRow {
  id: number;
  business_id: number;
  trigger: string;
  batch_id: string | null;
  status: string;
  personalization: string;
  request_payload: SmartVideoGenerateRequest;
  video_results: any[] | null;
  shared_video_url: string | null;
  sms_results: any[] | null;
  task_id: string | null;
  fingerprint: string | null;
  action_ids: any | null;
  error_message: string | null;
  retry_count: number;
}

export interface InitiateResult {
  success: boolean;
  message: string;
  jobId?: number;
  batchId?: string;
}

// ── Trigger mapping (deterministic) ────────────────────────

const ACTION_TO_TRIGGER: Record<string, SmartVideoTrigger> = {
  SEND_GAP_VIDEO_SMS: 'schedule_gap_detected',
  SEND_WELCOME_VIDEO_SMS: 'appointment_created_first_time',
  SEND_BIRTHDAY_VIDEO_SMS: 'client_birthday',
  SEND_NOSHOW_VIDEO_SMS: 'appointment_no_show',
  SEND_PROMO_VIDEO_SMS: 'slow_week_promo',
};

const TRIGGER_TO_PERSONALIZATION: Record<SmartVideoTrigger, 'personalized' | 'shared'> = {
  schedule_gap_detected: 'personalized',
  appointment_created_first_time: 'personalized',
  appointment_no_show: 'personalized',
  client_birthday: 'personalized',
  slow_week_promo: 'shared',
};

const ACTION_TO_MESSAGE_TYPE: Record<string, MessageType> = {
  SEND_GAP_VIDEO_SMS: 'gap_recovery_video_sms',
  SEND_WELCOME_VIDEO_SMS: 'welcome_video_sms',
  SEND_BIRTHDAY_VIDEO_SMS: 'birthday_video_sms',
  SEND_NOSHOW_VIDEO_SMS: 'noshow_video_sms',
  SEND_PROMO_VIDEO_SMS: 'promo_video_sms',
};

const ACTION_TO_RATE_KEY: Record<string, { key: string; ttl: number }> = {
  SEND_GAP_VIDEO_SMS: { key: 'gap_video_sms', ttl: 72 * 3600 },
  SEND_WELCOME_VIDEO_SMS: { key: 'welcome_video_sms', ttl: 7 * 24 * 3600 },
  SEND_BIRTHDAY_VIDEO_SMS: { key: 'birthday_video_sms', ttl: 365 * 24 * 3600 },
  SEND_NOSHOW_VIDEO_SMS: { key: 'noshow_video_sms', ttl: 24 * 3600 },
  SEND_PROMO_VIDEO_SMS: { key: 'promo_video_sms', ttl: 72 * 3600 },
};

// ── DB helpers ─────────────────────────────────────────────

function getClient(): Client {
  return new Client({ connectionString: DATABASE_URL });
}

// ── 1. Initiate Video SMS (on owner approve) ──────────────

export async function initiateVideoSMS(
  actions: ProposedAction[],
  businessId: number,
  taskId?: string,
  fingerprint?: string
): Promise<InitiateResult> {
  if (actions.length === 0) {
    return { success: false, message: 'No actions provided' };
  }

  const firstAction = actions[0];
  const actionType = firstAction.actionType as string;
  const trigger = ACTION_TO_TRIGGER[actionType];
  if (!trigger) {
    return { success: false, message: `No trigger mapping for action type: ${actionType}` };
  }

  const personalization = TRIGGER_TO_PERSONALIZATION[trigger];
  const meta = firstAction.metadata || {};

  const clients: SmartVideoClient[] = [];
  for (const action of actions) {
    for (const r of action.recipients || []) {
      clients.push({
        clientId: r.userId,
        firstName: r.name.split(' ')[0],
        phone: r.phone,
      });
    }
  }

  if (clients.length === 0) {
    return { success: false, message: 'No clients found in actions' };
  }

  const salonName = (meta.businessName as string) || 'Our Salon';

  const payload: SmartVideoGenerateRequest = {
    businessId,
    salonName,
    trigger,
    personalization,
    clients,
  };

  // Attach trigger-specific fields deterministically from metadata
  switch (trigger) {
    case 'schedule_gap_detected':
      payload.techName = meta.techName as string;
      payload.availableTime = formatTo12h(meta.gapStart as string);
      payload.availableDate = meta.date as string;
      break;
    case 'appointment_created_first_time':
      payload.serviceName = meta.serviceName as string;
      payload.techName = meta.techName as string;
      payload.appointmentTime = meta.appointmentTime as string;
      break;
    case 'appointment_no_show':
      break;
    case 'slow_week_promo':
      payload.offerText = meta.offerText as string;
      payload.offerValidDays = meta.offerValidDays as string;
      payload.couponCode = meta.couponCode as string;
      break;
    case 'client_birthday':
      payload.birthdayOffer = meta.birthdayOffer as string;
      break;
  }

  // Call SmartVideo API
  const apiResult = await requestVideoGeneration(payload);
  if (!apiResult.success || !apiResult.data) {
    return { success: false, message: `SmartVideo API error: ${apiResult.error}` };
  }

  // Persist to DB
  const db = getClient();
  try {
    await db.connect();
    const res = await db.query(
      `INSERT INTO smart_video_jobs
        (business_id, trigger, batch_id, status, personalization, request_payload, task_id, fingerprint, action_ids, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), NOW())
       RETURNING id`,
      [
        businessId,
        trigger,
        apiResult.data.batchId,
        'video_requested',
        personalization,
        JSON.stringify(payload),
        taskId || null,
        fingerprint || null,
        JSON.stringify(actions.map(a => a.id)),
      ],
    );

    const jobId = res.rows[0].id;
    console.log(`${LOG} Job ${jobId} created — batchId=${apiResult.data.batchId}, trigger=${trigger}, clients=${clients.length}`);

    return {
      success: true,
      message: `Video generation started (${clients.length} client${clients.length > 1 ? 's' : ''}). SMS will send automatically when ready.`,
      jobId,
      batchId: apiResult.data.batchId,
    };
  } finally {
    await db.end();
  }
}

// ── 2. Poll & Send Pending Jobs (cron) ────────────────────

export interface PollResult {
  processed: number;
  sent: number;
  failed: number;
  errors: string[];
}

export async function pollAndSendPendingJobs(): Promise<PollResult> {
  const result: PollResult = { processed: 0, sent: 0, failed: 0, errors: [] };

  const db = getClient();
  try {
    await db.connect();

    // Fetch jobs that need polling or SMS sending
    const { rows: jobs } = await db.query<VideoJobRow>(
      `SELECT * FROM smart_video_jobs
       WHERE status IN ('video_requested', 'video_generating', 'video_ready')
       ORDER BY created_at ASC
       LIMIT 10`,
    );

    if (jobs.length === 0) return result;

    console.log(`${LOG} Cron: ${jobs.length} active job(s)`);

    for (const job of jobs) {
      try {
        await processJob(db, job, result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'unknown error';
        console.error(`${LOG} Job ${job.id} error:`, msg);
        result.errors.push(`Job ${job.id}: ${msg}`);
        result.failed++;

        await db.query(
          `UPDATE smart_video_jobs SET error_message = $1, retry_count = retry_count + 1, updated_at = NOW() WHERE id = $2`,
          [msg, job.id],
        );

        if ((job.retry_count || 0) + 1 >= MAX_RETRIES) {
          await db.query(
            `UPDATE smart_video_jobs SET status = 'failed', updated_at = NOW() WHERE id = $1`,
            [job.id],
          );
        }
      }
      result.processed++;
    }
  } finally {
    await db.end();
  }

  return result;
}

// ── Process a single job through the state machine ─────────

async function processJob(db: Client, job: VideoJobRow, result: PollResult): Promise<void> {
  const batchId = job.batch_id;
  if (!batchId) {
    await db.query(`UPDATE smart_video_jobs SET status = 'failed', error_message = 'No batchId', updated_at = NOW() WHERE id = $1`, [job.id]);
    return;
  }

  if (job.status === 'video_requested' || job.status === 'video_generating') {
    // Poll SmartVideo API for status
    const statusRes = await getVideoStatus(batchId);
    if (!statusRes.success || !statusRes.data) {
      console.log(`${LOG} Job ${job.id}: poll failed — ${statusRes.error}`);
      await db.query(
        `UPDATE smart_video_jobs SET last_polled_at = NOW(), updated_at = NOW() WHERE id = $1`,
        [job.id],
      );
      return;
    }

    const apiStatus = statusRes.data.status;
    console.log(`${LOG} Job ${job.id}: API status=${apiStatus}, completed=${statusRes.data.completedCount}/${statusRes.data.clientCount}`);

    // Map API status to our status
    await db.query(
      `UPDATE smart_video_jobs SET last_polled_at = NOW(), updated_at = NOW() WHERE id = $1`,
      [job.id],
    );

    if (apiStatus === 'queued' || apiStatus === 'veo_generating' || apiStatus === 'assembling') {
      // Still in progress — update our status to track
      const newStatus = apiStatus === 'queued' ? 'video_requested' : 'video_generating';
      await db.query(`UPDATE smart_video_jobs SET status = $1 WHERE id = $2`, [newStatus, job.id]);
      return;
    }

    if (apiStatus === 'failed') {
      await db.query(
        `UPDATE smart_video_jobs SET status = 'failed', error_message = 'Video generation failed', video_results = $1, updated_at = NOW() WHERE id = $2`,
        [JSON.stringify(statusRes.data.results), job.id],
      );
      return;
    }

    if (apiStatus === 'completed' || apiStatus === 'partial') {
      // Videos are ready — store results and advance to video_ready
      await db.query(
        `UPDATE smart_video_jobs SET
          status = 'video_ready',
          video_results = $1,
          shared_video_url = $2,
          updated_at = NOW()
         WHERE id = $3`,
        [
          JSON.stringify(statusRes.data.results),
          statusRes.data.sharedVideoUrl || null,
          job.id,
        ],
      );

      // Re-read job with updated data for SMS sending
      const { rows } = await db.query<VideoJobRow>('SELECT * FROM smart_video_jobs WHERE id = $1', [job.id]);
      if (rows.length > 0) {
        await sendSMSForJob(db, rows[0], result);
      }
      return;
    }
  }

  if (job.status === 'video_ready') {
    await sendSMSForJob(db, job, result);
  }
}

// ── Draft & send SMS for a video-ready job ─────────────────

async function sendSMSForJob(db: Client, job: VideoJobRow, result: PollResult): Promise<void> {
  await db.query(`UPDATE smart_video_jobs SET status = 'sms_drafting', updated_at = NOW() WHERE id = $1`, [job.id]);

  const videoResults: any[] = job.video_results || [];
  const payload = job.request_payload;
  const actionType = triggerToActionType(job.trigger);
  const messageType = ACTION_TO_MESSAGE_TYPE[actionType];
  const rateConfig = ACTION_TO_RATE_KEY[actionType];

  const smsResults: any[] = [];
  let sentCount = 0;
  let failCount = 0;

  for (const clientResult of videoResults) {
    if (clientResult.status !== 'completed' || !clientResult.videoUrl) {
      smsResults.push({ clientId: clientResult.clientId, sent: false, reason: clientResult.error || 'video not ready' });
      failCount++;
      continue;
    }

    const videoUrl = clientResult.videoUrl;
    const sharedUrl = job.shared_video_url;
    const finalVideoUrl = sharedUrl || videoUrl;

    try {
      // Draft the SMS text (AI only here)
      const smsBody = await draftMessage({
        messageType,
        language: 'en',
        businessName: payload.salonName,
        recipientFirstName: clientResult.firstName,
        techName: payload.techName,
        serviceName: payload.serviceName,
        slotTime: payload.availableTime || payload.appointmentTime,
        slotDate: payload.availableDate,
        birthdayOffer: payload.birthdayOffer,
        offerText: payload.offerText,
        couponCode: payload.couponCode,
        videoUrl: finalVideoUrl,
      });

      // Construct final SMS: text + video URL, cap at 250
      const fullSms = buildFinalSMS(smsBody, finalVideoUrl);

      // Send via business-backend
      const smsResult = await sendBusinessSMS(job.business_id, fullSms, clientResult.clientId);

      if (smsResult.success) {
        sentCount++;
        smsResults.push({
          clientId: clientResult.clientId,
          sent: true,
          messageSid: smsResult.messageSid,
          smsContent: fullSms,
        });

        // Rate limits
        if (rateConfig) {
          await setRateLimit(clientResult.clientId, rateConfig.key, rateConfig.ttl);
        }
        await incrementDailySMS(job.business_id);

        console.log(`${LOG} SMS sent to client ${clientResult.clientId} (${clientResult.firstName})`);
      } else {
        failCount++;
        smsResults.push({ clientId: clientResult.clientId, sent: false, reason: smsResult.message });
      }
    } catch (err) {
      failCount++;
      const msg = err instanceof Error ? err.message : 'unknown';
      smsResults.push({ clientId: clientResult.clientId, sent: false, reason: msg });
    }
  }

  const finalStatus = failCount === 0 ? 'sms_sent' : sentCount > 0 ? 'partial' : 'failed';

  await db.query(
    `UPDATE smart_video_jobs SET
      status = $1,
      sms_results = $2,
      completed_at = NOW(),
      updated_at = NOW()
     WHERE id = $3`,
    [finalStatus, JSON.stringify(smsResults), job.id],
  );

  result.sent += sentCount;
  if (failCount > 0) result.failed += failCount;

  console.log(`${LOG} Job ${job.id}: ${finalStatus} — sent=${sentCount}, failed=${failCount}`);
}

// ── Helpers ────────────────────────────────────────────────

function buildFinalSMS(draftText: string, videoUrl: string): string {
  const urlSuffix = `\n${videoUrl}`;
  const maxTextLen = MAX_SMS_LENGTH - urlSuffix.length;

  let text = draftText.trim();
  if (text.length > maxTextLen) {
    text = text.substring(0, maxTextLen - 1) + '…';
  }

  return `${text}${urlSuffix}`;
}

function triggerToActionType(trigger: string): string {
  for (const [action, t] of Object.entries(ACTION_TO_TRIGGER)) {
    if (t === trigger) return action;
  }
  return 'SEND_GAP_VIDEO_SMS';
}

function formatTo12h(time24?: string): string {
  if (!time24) return '';
  const [hStr, mStr] = time24.split(':');
  let h = parseInt(hStr, 10);
  const suffix = h >= 12 ? 'PM' : 'AM';
  if (h === 0) h = 12;
  else if (h > 12) h -= 12;
  return `${h}:${mStr} ${suffix}`;
}
