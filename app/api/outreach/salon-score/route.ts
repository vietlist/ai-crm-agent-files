/**
 * GET /api/outreach/salon-score?leadId=XXX&token=YYY
 *
 * Returns the SalonGrader score, breakdown, AI summary, and roadmap for a lead.
 *
 * If the AI summary/roadmap hasn't been generated yet, generates it on-demand
 * via Bedrock Sonnet and caches on the Lead row.
 *
 * Increments the global daily scan counter and marks scanCompletedAt.
 *
 * Auth: Requires a valid campaign token (same one from resolve-token). This
 * prevents enumeration attacks on leadId.
 */

import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/(atoms)/db/prisma';
import { getRedisClient } from '@/lib/(atoms)/cache/redis';
import {
  calculateSalonGraderScore,
  getCompetitorPercentile,
  getScoreTier,
  identifyStrengths,
  identifyWeaknesses,
} from '@/lib/outreach/salongrader-score';
import { generateSalonReport } from '@/lib/outreach/salon-report-generator';
import { resolveTokenToLead } from '@/lib/outreach/campaign-sender';
import type { SalonGraderData } from '@/lib/(atoms)/api-clients/salon-grader-client';

const LOG = '[SalonScoreAPI]';
const GLOBAL_SCAN_COUNTER_KEY = 'grader:daily-scans';
const SCAN_COUNTER_TTL = 24 * 60 * 60;

export async function GET(request: NextRequest) {
  const leadIdStr = request.nextUrl.searchParams.get('leadId');
  const token = request.nextUrl.searchParams.get('token');

  if (!leadIdStr) {
    return NextResponse.json({ error: 'Missing leadId' }, { status: 400 });
  }
  if (!token) {
    return NextResponse.json({ error: 'Missing token' }, { status: 400 });
  }

  const leadId = parseInt(leadIdStr, 10);
  if (isNaN(leadId)) {
    return NextResponse.json({ error: 'Invalid leadId' }, { status: 400 });
  }

  // Validate token maps to the requested lead
  const mapping = await resolveTokenToLead(token);
  if (!mapping || mapping.leadId !== leadId) {
    return NextResponse.json({ error: 'Invalid or expired token' }, { status: 403 });
  }

  try {
    const lead = await db.lead.findUnique({ where: { id: leadId } });
    if (!lead) {
      return NextResponse.json({ error: 'Lead not found' }, { status: 404 });
    }

    let breakdown = lead.salonGraderBreakdown as Record<string, number> | null;
    let overallScore = lead.salonGraderScore ?? 0;
    let strengths: string[] = [];
    let weaknesses: string[] = [];

    if (!breakdown) {
      const salonData = {
        salonId: lead.externalId,
        salonName: lead.salonName,
        city: lead.city,
        state: lead.state,
        phone: lead.phone,
        email: lead.email,
        googleRating: lead.googleRating,
        googleReviewCount: lead.googleReviewCount ?? 0,
        googlePrimaryCategory: lead.googlePrimaryCategory,
        hasWebsite: lead.hasWebsite,
        websiteUrl: lead.websiteUrl,
        websiteHttpsEnabled: lead.websiteHttpsEnabled ?? false,
        operatingHours: lead.operatingHours ? JSON.stringify(lead.operatingHours) : null,
        dataCompleteness: lead.dataCompleteness ?? 0,
        reviewCount: lead.googleReviewCount ?? 0,
        averageRating: lead.googleRating,
        positiveReviewsPercent: null,
        lastUpdated: lead.updatedAt.toISOString(),
      } satisfies SalonGraderData;

      const scoreResult = calculateSalonGraderScore(salonData);
      breakdown = scoreResult.breakdown;
      overallScore = scoreResult.overallScore;
      strengths = scoreResult.strengths;
      weaknesses = scoreResult.weaknesses;

      await db.lead.update({
        where: { id: lead.id },
        data: {
          salonGraderScore: overallScore,
          salonGraderBreakdown: breakdown,
        },
      });
    } else {
      // Re-derive strengths/weaknesses from cached breakdown
      const salonProxy = {
        googleRating: lead.googleRating,
        googleReviewCount: lead.googleReviewCount ?? 0,
        googlePrimaryCategory: lead.googlePrimaryCategory,
        hasWebsite: lead.hasWebsite,
        websiteUrl: lead.websiteUrl,
        phone: lead.phone,
        email: lead.email,
      };
      strengths = identifyStrengths(salonProxy, breakdown as any);
      weaknesses = identifyWeaknesses(salonProxy, breakdown as any);
    }

    const report = await generateSalonReport(leadId, {
      salonName: lead.salonName,
      city: lead.city,
      state: lead.state,
      googleRating: lead.googleRating,
      googleReviewCount: lead.googleReviewCount,
      hasWebsite: lead.hasWebsite,
      websiteUrl: lead.websiteUrl,
      salonGraderScore: overallScore,
      breakdown: breakdown as any,
      strengths,
      weaknesses,
    });

    if (!lead.scanCompletedAt) {
      await db.lead.update({
        where: { id: lead.id },
        data: { scanCompletedAt: new Date(), status: 'scanned' },
      });

      const redis = getRedisClient();
      const count = await redis.incr(GLOBAL_SCAN_COUNTER_KEY);
      if (count === 1) {
        await redis.expire(GLOBAL_SCAN_COUNTER_KEY, SCAN_COUNTER_TTL);
      }
      console.log(`${LOG} Scan completed for lead ${leadId}. Global scans today: ${count}`);
    }

    return NextResponse.json({
      salonName: lead.salonName,
      city: lead.city,
      state: lead.state,
      overallScore,
      scoreTier: getScoreTier(overallScore),
      competitorPercentile: getCompetitorPercentile(lead.googleReviewCount ?? 0),
      breakdown,
      summary: report.summary,
      roadmap: report.roadmap,
      strengths,
      weaknesses,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`${LOG} Error:`, msg);
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}
