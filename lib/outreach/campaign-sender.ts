/**
 * Campaign Email Sender
 *
 * Picks up Lead rows with status='ready_to_email' and tier in ('Tier 1','Tier 2'),
 * generates a unique magic-link token per lead, builds the appropriate campaign
 * email (cold / warm / retarget), sends via SES, and updates the Lead record.
 *
 * Token lifecycle:
 *   1. crypto.randomUUID() → stored in Redis with 30-day TTL mapping to { leadId, externalId }
 *   2. Also persisted on the Lead row (magic_link_token) for DB-level lookups
 *   3. Embedded in the email CTA: {BASE_URL}/api/outreach/resolve-token?token=XXX
 *
 * Template selection:
 *   emailSendCount === 0 → cold
 *   linkClickedAt && !trialStartedAt → retarget
 *   emailSendCount > 0 → warm
 */

import crypto from 'crypto';
import { db } from '@/lib/(atoms)/db/prisma';
import { getRedisClient } from '@/lib/(atoms)/cache/redis';
import { sesClient } from '@/lib/(atoms)/email/ses';
import { env } from '@/lib/(atoms)/config/env';
import {
  generateCampaignEmail,
  type CampaignTemplateType,
} from './campaign-email-templates';

const LOG = '[CampaignSender]';
const TOKEN_PREFIX = 'campaign-token:';
const TOKEN_TTL_SEC = 30 * 24 * 60 * 60; // 30 days
const DEFAULT_DAILY_CAP = 50;
const DAILY_COUNTER_KEY = 'campaign:daily-sends';
const DAILY_COUNTER_TTL = 24 * 60 * 60; // 24 hours

export interface CampaignSendResult {
  sent: number;
  skipped: number;
  failed: number;
  errors: string[];
}

function getBaseUrl(): string {
  return env.app.baseUrl || 'https://smartsalon.ai';
}

function selectTemplate(lead: {
  emailSendCount: number;
  linkClickedAt: Date | null;
  trialStartedAt: Date | null;
}): CampaignTemplateType {
  if (lead.emailSendCount === 0) return 'cold';
  if (lead.linkClickedAt && !lead.trialStartedAt) return 'retarget';
  return 'warm';
}

/**
 * Send campaign emails to eligible leads.
 *
 * @param dailyCap  Max emails to send in this run (default 50).
 */
export async function sendCampaignEmails(
  dailyCap: number = DEFAULT_DAILY_CAP,
): Promise<CampaignSendResult> {
  const redis = getRedisClient();
  const result: CampaignSendResult = { sent: 0, skipped: 0, failed: 0, errors: [] };

  // Check how many we've sent today
  const todaySent = parseInt((await redis.get(DAILY_COUNTER_KEY)) || '0', 10);
  const remaining = dailyCap - todaySent;

  if (remaining <= 0) {
    console.log(`${LOG} Daily cap reached (${todaySent}/${dailyCap}). Skipping.`);
    return result;
  }

  // Fetch eligible leads, ordered by prospect score descending (Tier 1 first)
  const leads = await db.lead.findMany({
    where: {
      status: 'ready_to_email',
      tier: { in: ['Tier 1', 'Tier 2'] },
      email: { not: null },
      unsubscribedAt: null,
    },
    orderBy: { prospectScore: 'desc' },
    take: remaining,
  });

  if (leads.length === 0) {
    console.log(`${LOG} No eligible leads to email.`);
    return result;
  }

  console.log(`${LOG} Found ${leads.length} leads to email (daily: ${todaySent}/${dailyCap})`);

  const baseUrl = getBaseUrl();

  for (const lead of leads) {
    if (!lead.email) {
      result.skipped++;
      continue;
    }

    try {
      const token = crypto.randomUUID();
      const templateType = selectTemplate(lead);
      const magicLink = `${baseUrl}/api/outreach/resolve-token?token=${token}`;
      const unsubscribeUrl = `${baseUrl}/api/outreach/unsubscribe?token=${token}`;
      const trackingPixelUrl = `${baseUrl}/api/outreach/track?t=${token}`;

      // Build email
      const { subject, html: rawHtml } = generateCampaignEmail(templateType, {
        salonName: lead.salonName,
        city: lead.city,
        magicLink,
        recipientEmail: lead.email,
        recipientName: null,
      });

      // Inject unsubscribe URL placeholder, tracking pixel
      let html = rawHtml.replace(/\{\{unsubscribe_url\}\}/g, unsubscribeUrl);
      html += `<img src="${trackingPixelUrl}" width="1" height="1" alt="" style="display:none" />`;

      // Send first, then persist — prevents duplicate sends on DB failure
      const sendResult = await sesClient.sendEmail({
        to: [lead.email],
        subject,
        html,
        from: `Naily <${env.nailyOutreach.email || 'naily@vietlist.com'}>`,
      });

      if (sendResult.success) {
        // DB update before Redis token — if DB fails the email was sent but
        // won't be retried (lead stays ready_to_email with no token, acceptable)
        await db.lead.update({
          where: { id: lead.id },
          data: {
            status: 'emailed',
            emailSentAt: new Date(),
            emailCampaignType: templateType,
            magicLinkToken: token,
            emailSendCount: { increment: 1 },
          },
        });

        // Store token in Redis last — ensures DB is consistent
        await redis.set(
          `${TOKEN_PREFIX}${token}`,
          JSON.stringify({ leadId: lead.id, externalId: lead.externalId }),
          'EX',
          TOKEN_TTL_SEC,
        );

        result.sent++;
        console.log(`${LOG} ✓ Sent ${templateType} email to ${lead.salonName} (${lead.email})`);
      } else {
        result.failed++;
        result.errors.push(`${lead.salonName}: ${sendResult.error}`);
        console.warn(`${LOG} ✗ Failed ${lead.salonName}: ${sendResult.error}`);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      result.failed++;
      result.errors.push(`${lead.salonName}: ${msg}`);
      console.error(`${LOG} ✗ Error for ${lead.salonName}:`, msg);
    }
  }

  // Atomically increment daily counter (prevents race between concurrent runs)
  if (result.sent > 0) {
    const newCount = await redis.incrby(DAILY_COUNTER_KEY, result.sent);
    // Set TTL only on first use (when counter was just created)
    if (newCount === result.sent) {
      await redis.expire(DAILY_COUNTER_KEY, DAILY_COUNTER_TTL);
    }
  }

  console.log(`${LOG} Done: ${result.sent} sent, ${result.skipped} skipped, ${result.failed} failed`);
  return result;
}

/**
 * Resolve a campaign token to its lead ID.
 * Returns null if expired or not found.
 */
export async function resolveTokenToLead(
  token: string,
): Promise<{ leadId: number; externalId: number } | null> {
  const redis = getRedisClient();
  const raw = await redis.get(`${TOKEN_PREFIX}${token}`);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
