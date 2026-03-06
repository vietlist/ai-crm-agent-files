import { NextRequest, NextResponse } from 'next/server';
import { runSocialCalendarEngine } from '@/lib/(molecules)/intelligence/social-calendar-engine';
import { verifyIntelligenceAuth, canAccessBusinesses, unauthorized, forbidden } from '@/lib/outreach/auth';

/**
 * POST /api/intelligence/social-calendar
 *
 * Manually trigger social calendar creation for given businesses.
 * NOT invoked on page refresh - manual trigger or cron only.
 *
 * Body: { businessIds: number[] }
 */
export async function POST(req: NextRequest) {
  try {
    const auth = verifyIntelligenceAuth(req);
    if (!auth.authenticated) return unauthorized();

    const body = await req.json();
    const businessIds: number[] = body.businessIds;

    if (!Array.isArray(businessIds) || businessIds.length === 0) {
      return NextResponse.json(
        { error: 'businessIds array is required' },
        { status: 400 },
      );
    }

    if (!canAccessBusinesses(auth, businessIds)) return forbidden();

    if (businessIds.length > 20) {
      return NextResponse.json(
        { error: 'Max 20 businesses per request' },
        { status: 400 },
      );
    }

    const todayStr = new Date().toISOString().split('T')[0];
    const results = [];

    for (const bizId of businessIds) {
      try {
        const result = await runSocialCalendarEngine(
          bizId,
          todayStr,
          'Manual trigger via API',
        );
        results.push({ businessId: bizId, ...result });
      } catch (e: any) {
        results.push({
          businessId: bizId,
          success: false,
          error: e.message || 'Unknown error',
          selectedServices: [],
          selectedCoupons: [],
          reasoning: 'Manual trigger failed',
        });
      }
    }

    return NextResponse.json({
      triggeredAt: new Date().toISOString(),
      results,
    });
  } catch (e: any) {
    console.error('[social-calendar] Error:', e);
    return NextResponse.json(
      { error: e.message || 'Internal error' },
      { status: 500 },
    );
  }
}
