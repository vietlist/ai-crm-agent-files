/**
 * POST /api/outreach/activate-trial
 *
 * Provisions a 7-day SmartSalon trial for a lead who clicked through the
 * SalonGrader score page.
 *
 * Flow:
 *   1. Acquire Redis lock (prevent double-activation)
 *   2. Look up the Lead, validate phone exists
 *   3. Call createShellBusiness() -> get businessId + vietlistUserId
 *   4. Generate magic link for first login
 *   5. Schedule the 7-day drip email sequence
 *   6. Update lead status to trial_started
 *
 * Auth: Public (called from the score page CTA). Idempotent — returns existing
 * trial data if already provisioned.
 */

import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/(atoms)/db/prisma';
import { getRedisClient } from '@/lib/(atoms)/cache/redis';
import { createShellBusiness } from '@/lib/(atoms)/api-clients/shell-business-client';
import { generateMagicLink } from '@/lib/(atoms)/api-clients/magic-link-client';
import { scheduleDripSequence } from '@/lib/outreach/trial-drip-service';

const LOG = '[ActivateTrial]';
const LOCK_PREFIX = 'activate-trial:lock:';
const LOCK_TTL_SEC = 30;

export async function POST(request: NextRequest) {
  let body: { leadId: number };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const { leadId } = body;
  if (!leadId || typeof leadId !== 'number') {
    return NextResponse.json({ error: 'leadId is required (number)' }, { status: 400 });
  }

  const redis = getRedisClient();
  const lockKey = `${LOCK_PREFIX}${leadId}`;
  const acquired = await redis.set(lockKey, Date.now().toString(), 'EX', LOCK_TTL_SEC, 'NX');
  if (!acquired) {
    return NextResponse.json({ error: 'Trial activation already in progress' }, { status: 409 });
  }

  try {
    const lead = await db.lead.findUnique({ where: { id: leadId } });
    if (!lead) {
      return NextResponse.json({ error: 'Lead not found' }, { status: 404 });
    }

    // Idempotent: if trial already started, return existing data
    if (lead.trialStartedAt && lead.businessId && lead.vietlistUserId) {
      console.log(`${LOG} Trial already active for lead ${leadId}`);
      let magicLink: string | undefined;
      try {
        const ml = await generateMagicLink(lead.vietlistUserId);
        magicLink = ml.magicLink;
      } catch { /* best effort */ }

      return NextResponse.json({
        status: 'already_active',
        businessId: lead.businessId,
        vietlistUserId: lead.vietlistUserId,
        magicLink: magicLink ?? null,
        trialStartedAt: lead.trialStartedAt,
      });
    }

    if (!lead.phone) {
      return NextResponse.json(
        { error: 'Lead has no phone number — cannot provision trial' },
        { status: 422 },
      );
    }

    const bizResult = await createShellBusiness(lead.phone, { name: lead.salonName });

    if (!bizResult.success || !bizResult.businessId || !bizResult.vietlistUserId) {
      console.error(`${LOG} Shell business creation failed for lead ${leadId}:`, bizResult.message);
      return NextResponse.json(
        { error: `Trial provisioning failed: ${bizResult.message}` },
        { status: 502 },
      );
    }

    console.log(`${LOG} Shell business created: businessId=${bizResult.businessId}, userId=${bizResult.vietlistUserId}`);

    let magicLink: string | undefined;
    try {
      const ml = await generateMagicLink(bizResult.vietlistUserId);
      magicLink = ml.magicLink;
    } catch (err: unknown) {
      console.warn(`${LOG} Magic link generation failed (non-blocking):`, err);
    }

    const now = new Date();
    await db.lead.update({
      where: { id: leadId },
      data: {
        status: 'trial_started',
        trialStartedAt: now,
        businessId: bizResult.businessId,
        vietlistUserId: bizResult.vietlistUserId,
      },
    });

    scheduleDripSequence({
      leadId: lead.id,
      email: lead.email,
      salonName: lead.salonName,
      vietlistUserId: bizResult.vietlistUserId,
      businessId: bizResult.businessId,
    }).catch((err) => {
      console.error(`${LOG} Drip scheduling failed (non-blocking):`, err);
    });

    console.log(`${LOG} Trial activated for lead ${leadId}`);

    return NextResponse.json({
      status: 'activated',
      businessId: bizResult.businessId,
      vietlistUserId: bizResult.vietlistUserId,
      magicLink: magicLink ?? null,
      trialStartedAt: now.toISOString(),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`${LOG} Error:`, msg);
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  } finally {
    await redis.del(lockKey);
  }
}
