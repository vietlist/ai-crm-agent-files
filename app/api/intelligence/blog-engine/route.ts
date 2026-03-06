import { NextRequest, NextResponse } from 'next/server';
import { runBlogEngine } from '@/lib/(molecules)/intelligence/blog-engine';
import { verifyIntelligenceAuth, canAccessBusinesses, unauthorized, forbidden } from '@/lib/outreach/auth';

/**
 * POST /api/intelligence/blog-engine
 *
 * Trigger blog generation for given businesses.
 * NOT invoked on page refresh — manual trigger or cron only.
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

    const result = await runBlogEngine(businessIds);

    return NextResponse.json(result);
  } catch (e: any) {
    console.error('[blog-engine] Error:', e);
    return NextResponse.json(
      { error: e.message || 'Internal error' },
      { status: 500 },
    );
  }
}
