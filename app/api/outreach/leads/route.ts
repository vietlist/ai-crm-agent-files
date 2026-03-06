/**
 * GET /api/outreach/leads — List experience_accepted leads
 *
 * Returns all outreach conversations where the owner accepted the experience,
 * including salon profile, businessId, and contact info.
 *
 * S2S auth required (JWT or CRON_SECRET).
 */

import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/(atoms)/db/prisma';
import { verifyS2SAuth, unauthorized } from '@/lib/outreach/auth';
import type { SalonProfile } from '@/lib/outreach/types';

const LOG = '[API:Outreach:Leads]';
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

interface LeadMeta {
  status?: string;
  language?: string;
  salonProfile?: SalonProfile;
  businessId?: number;
  vietlistUserId?: number;
}

export async function GET(request: NextRequest) {
  if (!verifyS2SAuth(request)) return unauthorized();

  const url = request.nextUrl;
  const cursor = url.searchParams.get('cursor') || undefined;
  const limit = Math.min(
    Math.max(parseInt(url.searchParams.get('limit') || '', 10) || DEFAULT_LIMIT, 1),
    MAX_LIMIT,
  );

  try {
    const users = await db.user.findMany({
      where: {
        lifecycleStage: 'experience_accepted',
        productContext: 'naily-outreach',
      },
      include: {
        conversations: {
          where: { product: 'naily-outreach' },
          orderBy: { updatedAt: 'desc' },
          take: 1,
        },
      },
      orderBy: { updatedAt: 'desc' },
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });

    const hasMore = users.length > limit;
    const page = hasMore ? users.slice(0, limit) : users;

    const leads = page.map((u) => {
      const conv = u.conversations[0];
      const meta = (conv?.metadata ?? {}) as LeadMeta;

      return {
        userId: u.id,
        phone: u.phone,
        name: u.name,
        language: meta.language ?? 'vi',
        salonProfile: meta.salonProfile ?? null,
        businessId: meta.businessId ?? null,
        vietlistUserId: meta.vietlistUserId ?? null,
        conversationId: conv?.id ?? null,
        acceptedAt: conv?.updatedAt?.toISOString() ?? null,
      };
    });

    console.log(`${LOG} Returning ${leads.length} leads (hasMore=${hasMore})`);

    return NextResponse.json({
      success: true,
      data: leads,
      total: leads.length,
      hasMore,
      nextCursor: hasMore ? page[page.length - 1].id : null,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`${LOG} Failed:`, msg);
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 },
    );
  }
}
