/**
 * Trial Drip Service
 *
 * Schedules and processes the 7-day onboarding email sequence
 * after a lead starts a trial.
 *
 * Uses the existing ScheduledOutreachSms job queue with new
 * jobType values: drip_day_0 through drip_day_7.
 */

import { db } from '@/lib/(atoms)/db/prisma';
import { sesClient } from '@/lib/(atoms)/email/ses';
import { generateMagicLink } from '@/lib/(atoms)/api-clients/magic-link-client';
import { env } from '@/lib/(atoms)/config/env';
import { buildDripEmail, DRIP_JOB_TYPES, type DripDay, type BuildDripEmailOpts } from './trial-drip-templates';
import type { ScheduledOutreachSms } from '@prisma/client';

const LOG = '[TrialDrip]';

interface DripScheduleInput {
  leadId: number;
  email: string | null;
  salonName: string;
  vietlistUserId: number;
  businessId: number;
}

const DRIP_SCHEDULE: Array<{ day: DripDay; hoursFromNow: number }> = [
  { day: 0, hoursFromNow: 0 },       // Immediately
  { day: 2, hoursFromNow: 48 },      // Day 2
  { day: 3, hoursFromNow: 72 },      // Day 3
  { day: 5, hoursFromNow: 120 },     // Day 5
  { day: 6, hoursFromNow: 144 },     // Day 6
  { day: 7, hoursFromNow: 168 },     // Day 7
];

/**
 * Schedule all 6 drip emails for a newly-activated trial.
 * Uses the existing ScheduledOutreachSms table.
 */
export async function scheduleDripSequence(input: DripScheduleInput): Promise<void> {
  if (!input.email) {
    console.warn(`${LOG} No email for lead ${input.leadId}, skipping drip.`);
    return;
  }

  console.log(`${LOG} Scheduling drip sequence for lead ${input.leadId} (${input.salonName})`);

  const now = Date.now();
  const jobs = DRIP_SCHEDULE.map(({ day, hoursFromNow }) => ({
    phone: '',
    userId: String(input.vietlistUserId),
    conversationId: `drip-lead-${input.leadId}`,
    businessId: input.businessId,
    vietlistUserId: input.vietlistUserId,
    jobType: DRIP_JOB_TYPES[day],
    status: 'pending',
    sendAfter: new Date(now + hoursFromNow * 60 * 60 * 1000),
    metadata: {
      leadId: input.leadId,
      email: input.email,
      salonName: input.salonName,
      dripDay: day,
    },
  }));

  await db.scheduledOutreachSms.createMany({ data: jobs });
  console.log(`${LOG} Scheduled ${jobs.length} drip emails for lead ${input.leadId}`);
}

/**
 * Cancel pending drip emails for a lead (e.g., on unsubscribe or conversion).
 */
export async function cancelDripSequence(leadId: number): Promise<number> {
  const result = await db.scheduledOutreachSms.updateMany({
    where: {
      jobType: { startsWith: 'drip_day_' },
      status: 'pending',
      metadata: { path: ['leadId'], equals: leadId },
    },
    data: { status: 'cancelled' },
  });

  if (result.count > 0) {
    console.log(`${LOG} Cancelled ${result.count} pending drip emails for lead ${leadId}`);
  }
  return result.count;
}

export interface DripSendResult {
  success: boolean;
  message: string;
}

/**
 * Process a single drip email job.
 * Called by the outreach-emails cron.
 */
export async function processDripJob(job: ScheduledOutreachSms): Promise<DripSendResult> {
  const meta = job.metadata as { leadId?: number; email?: string; salonName?: string; dripDay?: number } | null;
  if (!meta?.email || !meta?.leadId || meta?.dripDay === undefined) {
    return { success: false, message: 'Missing metadata (email, leadId, or dripDay)' };
  }

  // Check if lead has unsubscribed; also fetch magicLinkToken for unsubscribe/tracking
  const lead = await db.lead.findUnique({
    where: { id: meta.leadId },
    select: { unsubscribedAt: true, status: true, magicLinkToken: true },
  });
  if (lead?.unsubscribedAt) {
    return { success: false, message: 'Lead has unsubscribed' };
  }

  const baseUrl = env.app.baseUrl || 'https://smartsalon.ai';

  // Generate magic link for the CTA
  let magicLink = baseUrl;
  if (job.vietlistUserId) {
    try {
      const ml = await generateMagicLink(job.vietlistUserId);
      if (ml.magicLink) magicLink = ml.magicLink;
    } catch (err: unknown) {
      console.warn(`${LOG} Magic link generation failed, using fallback URL:`, err);
    }
  }

  const dripDay = meta.dripDay as DripDay;
  const dripOpts: BuildDripEmailOpts = {};
  if (lead?.magicLinkToken) {
    dripOpts.unsubscribeUrl = `${baseUrl}/api/outreach/unsubscribe?token=${lead.magicLinkToken}`;
    dripOpts.trackingToken = lead.magicLinkToken;
  }
  const { subject, html } = buildDripEmail(dripDay, magicLink, 'en', dripOpts);

  const result = await sesClient.sendEmail({
    to: [meta.email],
    subject,
    html,
    from: `Naily <${env.nailyOutreach.email || 'naily@vietlist.com'}>`,
  });

  if (result.success) {
    return { success: true, message: `Drip Day ${dripDay} sent to ${meta.email}` };
  }

  return { success: false, message: `SES failed: ${result.error}` };
}
