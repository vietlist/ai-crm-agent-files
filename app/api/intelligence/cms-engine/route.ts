import { NextRequest, NextResponse } from 'next/server';
import {
  processSingleBusiness,
  readCmsPreview,
  postSinglePage,
  postSingleImage,
} from '@/lib/(molecules)/intelligence/cms-engine';
import type { CmsPageKey } from '@/lib/(atoms)/api-clients/cms-api-client';
import { verifyIntelligenceAuth, canAccessBusiness, unauthorized, forbidden } from '@/lib/outreach/auth';

/**
 * GET /api/intelligence/cms-engine?businessId=74
 *
 * Read cached CMS preview for a business (zero computation).
 * Returns snapshot + generated content + pipeline state from disk.
 */
export async function GET(req: NextRequest) {
  const auth = verifyIntelligenceAuth(req);
  if (!auth.authenticated) return unauthorized();

  const businessId = Number(req.nextUrl.searchParams.get('businessId'));
  if (!businessId || businessId <= 0) {
    return NextResponse.json({ error: 'businessId is required' }, { status: 400 });
  }

  if (!canAccessBusiness(auth, businessId)) return forbidden();

  const bundle = readCmsPreview(businessId);
  return NextResponse.json({ success: true, data: bundle });
}

/**
 * POST /api/intelligence/cms-engine
 *
 * Trigger CMS scan + generation for a single business.
 *
 * Body:
 *   { businessId: number, force?: boolean, liveMode?: boolean }
 *
 * Or post a single page:
 *   { businessId: number, action: "post_page", page: CmsPageKey }
 */
export async function POST(req: NextRequest) {
  try {
    const auth = verifyIntelligenceAuth(req);
    if (!auth.authenticated) return unauthorized();

    const body = await req.json();
    const { businessId, action } = body;

    if (!businessId || typeof businessId !== 'number' || businessId <= 0) {
      return NextResponse.json({ error: 'businessId is required' }, { status: 400 });
    }

    if (!canAccessBusiness(auth, businessId)) return forbidden();

    // ── Post single page text action ──
    if (action === 'post_page') {
      const page = body.page as CmsPageKey;
      if (!page) {
        return NextResponse.json({ error: 'page is required for post_page action' }, { status: 400 });
      }
      const result = await postSinglePage(businessId, page);
      return NextResponse.json(result);
    }

    // ── Post single image action ──
    if (action === 'post_image') {
      const page = body.page as CmsPageKey;
      const fieldName = body.fieldName as string;
      if (!page || !fieldName) {
        return NextResponse.json({ error: 'page and fieldName are required for post_image action' }, { status: 400 });
      }
      const result = await postSingleImage(businessId, page, fieldName);
      return NextResponse.json(result);
    }

    // ── Full scan + generate ──
    const result = await processSingleBusiness(businessId, {
      force: body.force ?? false,
      liveMode: body.liveMode ?? false,
    });

    return NextResponse.json({ success: true, data: result });

  } catch (e: any) {
    console.error('[cms-engine-api] Error:', e);
    return NextResponse.json(
      { error: e.message || 'Internal error' },
      { status: 500 },
    );
  }
}
