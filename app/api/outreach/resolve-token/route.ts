/**
 * GET /api/outreach/resolve-token?token=XXX
 *
 * Resolves a campaign magic-link token.
 *
 * Flow:
 *   1. Look up token in Redis → { leadId, externalId }
 *   2. Fetch the Lead row
 *   3. Mark linkClickedAt (first click only)
 *   4. Governance checks:
 *      - DISABLE_GRADER toggle → return disabled message
 *      - global scan cap → return limit-reached message
 *      - scannedWithin7Days → return cached score
 *   5. Redirect to score page (or return JSON for API consumers)
 */

import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/(atoms)/db/prisma';
import { getRedisClient } from '@/lib/(atoms)/cache/redis';
import { resolveTokenToLead } from '@/lib/outreach/campaign-sender';

const LOG = '[ResolveToken]';

const DISABLE_GRADER = (process.env.DISABLE_GRADER ?? 'false') === 'true';
const MAX_SCANS_PER_DAY_GLOBAL = parseInt(process.env.MAX_SCANS_PER_DAY_GLOBAL || '500', 10);
const SCAN_COOLDOWN_DAYS = 7;
const GLOBAL_SCAN_COUNTER_KEY = 'grader:daily-scans';

export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get('token');
  if (!token) {
    return NextResponse.json({ error: 'Missing token' }, { status: 400 });
  }

  try {
    const mapping = await resolveTokenToLead(token);
    if (!mapping) {
      return NextResponse.json(
        { error: 'Invalid or expired link. Please request a new report.' },
        { status: 404 },
      );
    }

    const lead = await db.lead.findUnique({ where: { id: mapping.leadId } });
    if (!lead) {
      return NextResponse.json({ error: 'Lead not found' }, { status: 404 });
    }

    // Record first click
    if (!lead.linkClickedAt) {
      await db.lead.update({
        where: { id: lead.id },
        data: { linkClickedAt: new Date(), status: 'clicked' },
      });
      console.log(`${LOG} First click for lead ${lead.id} (${lead.salonName})`);
    }

    // Governance: grader disabled
    if (DISABLE_GRADER) {
      return NextResponse.json({
        status: 'grader_disabled',
        message: 'Salon grading is temporarily unavailable. Please check back soon.',
        lead: { id: lead.id, salonName: lead.salonName, city: lead.city },
      });
    }

    // Governance: scanned within cooldown — return cached
    if (lead.scanCompletedAt) {
      const daysSinceScan = (Date.now() - lead.scanCompletedAt.getTime()) / (1000 * 60 * 60 * 24);
      if (daysSinceScan < SCAN_COOLDOWN_DAYS) {
        console.log(`${LOG} Returning cached score for lead ${lead.id} (scanned ${daysSinceScan.toFixed(1)}d ago)`);
        return NextResponse.json({
          status: 'cached',
          lead: {
            id: lead.id,
            salonName: lead.salonName,
            city: lead.city,
            state: lead.state,
            salonGraderScore: lead.salonGraderScore,
            salonGraderBreakdown: lead.salonGraderBreakdown,
            salonGraderSummary: lead.salonGraderSummary,
            salonGraderRoadmap: lead.salonGraderRoadmap,
          },
        });
      }
    }

    // Governance: global daily scan cap
    const redis = getRedisClient();
    const todayScans = parseInt((await redis.get(GLOBAL_SCAN_COUNTER_KEY)) || '0', 10);
    if (todayScans >= MAX_SCANS_PER_DAY_GLOBAL) {
      console.warn(`${LOG} Global scan cap reached (${todayScans}/${MAX_SCANS_PER_DAY_GLOBAL})`);
      return NextResponse.json({
        status: 'limit_reached',
        message: 'We\'ve reached our daily scan limit. Please try again tomorrow.',
        lead: { id: lead.id, salonName: lead.salonName, city: lead.city },
      });
    }

    // Token resolved, governance passed — return lead data for score page
    return NextResponse.json({
      status: 'ok',
      lead: {
        id: lead.id,
        externalId: lead.externalId,
        salonName: lead.salonName,
        city: lead.city,
        state: lead.state,
        salonGraderScore: lead.salonGraderScore,
        salonGraderBreakdown: lead.salonGraderBreakdown,
        salonGraderSummary: lead.salonGraderSummary,
        salonGraderRoadmap: lead.salonGraderRoadmap,
        googleRating: lead.googleRating,
        googleReviewCount: lead.googleReviewCount,
        hasWebsite: lead.hasWebsite,
      },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`${LOG} Error:`, msg);
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}
