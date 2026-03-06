/**
 * Marketing Action Executors
 *
 * Handles execution of approved marketing actions:
 *   - REQUEST_SOCIAL_POST     → enqueue to ads-marketing autopost queue
 *   - REQUEST_BLOG_POST       → trigger blog engine
 *   - PROPOSE_PROMO_CAMPAIGN  → enqueue as promo post to ads-marketing
 *   - REQUEST_REVIEW_SOLICITATION → find recent happy clients, send review-request SMS
 */

import jwt from 'jsonwebtoken';
import type { ProposedAction } from './types';
import { findAndScoreClients } from './client-finder';
import { canSendSMS, setRateLimit, incrementDailySMS } from './guardrails';
import { readonlyQuery } from '@/lib/businessDb';
import { getGoogleReviewUrl } from './smartreview-state';
import { runBlogEngine } from '../blog-engine';

const ADS_MARKETING_URL = process.env.ADS_MARKETING_S2S_URL || 'http://localhost:2860';
const S2S_JWT_SECRET = process.env.S2S_JWT_SECRET || '';
const LOG = '[MarketingExecutor]';

// ── S2S Auth ───────────────────────────────────────────────

function signS2SToken(): string {
  if (!S2S_JWT_SECRET) throw new Error('S2S_JWT_SECRET not set');
  return jwt.sign(
    { sub: 'smart-salon-backend' },
    S2S_JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '1h' },
  );
}

function s2sHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${signS2SToken()}`,
  };
}

// ── Result type ────────────────────────────────────────────

export interface MarketingExecResult {
  success: boolean;
  message: string;
  jobId?: string;
}

// ── REQUEST_SOCIAL_POST ────────────────────────────────────

export async function executeSocialPost(
  action: ProposedAction,
  businessId: number,
): Promise<MarketingExecResult> {
  const { draftContent, metadata } = action;
  const platforms = (metadata?.platforms as string[]) || ['instagram'];

  const business = await readonlyQuery('new_business', 'findFirst', {
    where: {},
    select: { name: true },
  }, businessId) as any;

  const businessName = business?.name || 'Our Salon';
  const now = new Date();
  const postingDate = now.toISOString().split('T')[0];
  const postingTime = '11:00';

  const url = `${ADS_MARKETING_URL}/api/s2s/autopost/enqueue`;

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: s2sHeaders(),
      body: JSON.stringify({
        salonId: businessId,
        platforms,
        contentType: 'marketing_post',
        consentId: 'salon_initiated',
        clientFirstName: '',
        serviceName: '',
        postingDate,
        postingTime,
        timezone: 'America/New_York',
        content: {
          caption: draftContent || (metadata?.keyMessage as string) || 'Check out what\'s new at our salon!',
          shortHook: (metadata?.angle as string) || '',
          reelVoiceover: '',
          softCTA: `Visit ${businessName} today!`,
        },
        createdAt: now.toISOString(),
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      console.log(`${LOG} Social post enqueued for business ${businessId}, jobId=${data.jobId || 'unknown'}`);
      return {
        success: true,
        message: `Social post queued for ${platforms.join(', ')}. It will be posted shortly.`,
        jobId: data.jobId,
      };
    }

    const text = await res.text().catch(() => '');
    console.error(`${LOG} Social post enqueue failed (${res.status}): ${text}`);
    return { success: false, message: `Failed to queue social post: ${text || `HTTP ${res.status}`}` };
  } catch (err: any) {
    console.error(`${LOG} Social post error:`, err);
    return { success: false, message: `Failed to queue social post: ${err.message}` };
  }
}

// ── REQUEST_BLOG_POST ──────────────────────────────────────

export async function executeBlogPost(
  _action: ProposedAction,
  businessId: number,
): Promise<MarketingExecResult> {
  try {
    const result = await runBlogEngine([businessId]);

    if (!result.success) {
      const errMsg = result.errors?.join('; ') || 'Unknown blog engine error';
      return { success: false, message: `Blog generation failed: ${errMsg}` };
    }

    const planCount = result.plans?.length || 0;
    console.log(`${LOG} Blog engine completed for business ${businessId}: ${planCount} plan(s)`);
    return {
      success: true,
      message: `Blog post generation complete — ${planCount} article(s) scheduled.`,
    };
  } catch (err: any) {
    console.error(`${LOG} Blog engine error:`, err);
    return { success: false, message: `Blog generation failed: ${err.message}` };
  }
}

// ── PROPOSE_PROMO_CAMPAIGN ─────────────────────────────────

export async function executePromoCampaign(
  action: ProposedAction,
  businessId: number,
): Promise<MarketingExecResult> {
  const { draftContent, metadata } = action;
  const platforms = (metadata?.platforms as string[]) || ['instagram', 'facebook'];

  const business = await readonlyQuery('new_business', 'findFirst', {
    where: {},
    select: { name: true },
  }, businessId) as any;

  const businessName = business?.name || 'Our Salon';
  const now = new Date();
  const postingDate = now.toISOString().split('T')[0];
  const postingTime = '12:00';

  const url = `${ADS_MARKETING_URL}/api/s2s/autopost/enqueue`;

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: s2sHeaders(),
      body: JSON.stringify({
        salonId: businessId,
        platforms,
        contentType: 'promo_campaign',
        consentId: 'salon_initiated',
        clientFirstName: '',
        serviceName: '',
        postingDate,
        postingTime,
        timezone: 'America/New_York',
        content: {
          caption: draftContent || (metadata?.keyMessage as string) || `Special offer at ${businessName}!`,
          shortHook: (metadata?.angle as string) || 'Limited time deal',
          reelVoiceover: '',
          softCTA: `Book now at ${businessName}!`,
        },
        createdAt: now.toISOString(),
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      console.log(`${LOG} Promo campaign enqueued for business ${businessId}, jobId=${data.jobId || 'unknown'}`);
      return {
        success: true,
        message: `Promo campaign queued for ${platforms.join(', ')}.`,
        jobId: data.jobId,
      };
    }

    const text = await res.text().catch(() => '');
    console.error(`${LOG} Promo campaign enqueue failed (${res.status}): ${text}`);
    return { success: false, message: `Failed to queue promo: ${text || `HTTP ${res.status}`}` };
  } catch (err: any) {
    console.error(`${LOG} Promo campaign error:`, err);
    return { success: false, message: `Failed to queue promo: ${err.message}` };
  }
}

// ── REQUEST_REVIEW_SOLICITATION ────────────────────────────

export async function executeReviewSolicitation(
  action: ProposedAction,
  businessId: number,
): Promise<MarketingExecResult> {
  const MAX_RECIPIENTS = 5;

  const business = await readonlyQuery('new_business', 'findFirst', {
    where: {},
    select: { name: true, is_vietnamese_owned: true },
  }, businessId) as any;

  const businessName = business?.name || 'Our Salon';

  const recentClients = await findAndScoreClients({
    businessId,
    minDaysSinceVisit: 1,
    maxDaysSinceVisit: 14,
    excludeRecentBookings: false,
    limit: MAX_RECIPIENTS * 2,
  });

  if (recentClients.length === 0) {
    return { success: false, message: 'No recent clients found to request reviews from.' };
  }

  const eligible: typeof recentClients = [];
  for (const client of recentClients) {
    if (eligible.length >= MAX_RECIPIENTS) break;
    const guard = await canSendSMS(client.userId, businessId);
    if (guard.allowed) {
      eligible.push(client);
    }
  }

  if (eligible.length === 0) {
    return { success: false, message: 'All recent clients are blocked by guardrails (texted too recently).' };
  }

  const reviewMessage =
    action.draftContent ||
    `Hi! Thanks for visiting ${businessName} recently. We'd love to hear how your experience was — a quick review helps us a lot! 🙏`;

  let finalMessage = reviewMessage;
  try {
    const googleReviewUrl = await getGoogleReviewUrl(businessId);
    if (googleReviewUrl) {
      finalMessage = `${reviewMessage}\n\n${googleReviewUrl}`;
    }
  } catch { /* proceed without link */ }

  const { sendBulkSMS } = await import('@/lib/(atoms)/sms/sms-api-client');
  const userIds = eligible.map(c => c.userId);

  const smsResult = await sendBulkSMS({
    businessId,
    text: finalMessage,
    userIds,
  });

  if (!smsResult.success) {
    return { success: false, message: `SMS send failed: ${smsResult.message}` };
  }

  for (const client of eligible) {
    await setRateLimit(client.userId, 'review_sms', 30 * 24 * 60 * 60); // 30 day cooldown
    await setRateLimit(client.userId, 'any_sms', 72 * 60 * 60);
  }
  await incrementDailySMS(businessId);

  console.log(
    `${LOG} Review solicitation sent to ${eligible.length} client(s) for business ${businessId}, jobId=${smsResult.jobId}`
  );

  return {
    success: true,
    message: `Review request sent to ${eligible.length} recent client(s).`,
    jobId: smsResult.jobId,
  };
}
