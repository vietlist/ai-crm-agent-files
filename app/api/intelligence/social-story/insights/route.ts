/**
 * GET /api/intelligence/social-story/insights?businessId=X&storyEligible=true
 *
 * Lists analyzed review insights for a business.
 * Auth: verifyIntelligenceAuth (S2S, Naily Pro, or dashboard session).
 */

import { NextRequest } from 'next/server';
import { verifyIntelligenceAuth, canAccessBusiness, unauthorized, forbidden } from '@/lib/outreach/auth';
import { getEligibleInsights } from '@/lib/(molecules)/intelligence/review-insight-analyzer';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const LOG = '[API:ReviewInsights]';

export async function GET(request: NextRequest) {
  const auth = verifyIntelligenceAuth(request);
  if (!auth.authenticated) return unauthorized();

  const businessId = Number(request.nextUrl.searchParams.get('businessId'));
  if (!businessId || businessId <= 0) {
    return Response.json(
      { success: false, error: 'A valid businessId query param is required' },
      { status: 400 },
    );
  }
  if (!canAccessBusiness(auth, businessId)) return forbidden();

  const storyEligible = request.nextUrl.searchParams.get('storyEligible') !== 'false';
  const limit = Math.min(Number(request.nextUrl.searchParams.get('limit')) || 50, 200);

  try {
    if (storyEligible) {
      const insights = await getEligibleInsights(businessId, {
        limit,
        excludeWithStory: request.nextUrl.searchParams.get('excludeWithStory') === 'true',
      });
      return Response.json({ success: true, data: insights });
    }

    const insights = await prisma.reviewInsight.findMany({
      where: { businessId },
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: { stories: { select: { id: true, status: true } } },
    });

    return Response.json({ success: true, data: insights });
  } catch (err: any) {
    console.error(`${LOG} GET failed:`, err.message);
    return Response.json(
      { success: false, error: 'Internal error' },
      { status: 500 },
    );
  }
}
