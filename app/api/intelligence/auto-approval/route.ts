/**
 * GET /api/intelligence/auto-approval?businessId=68
 *
 * S2S endpoint — returns whether Naily auto-execute (autonomous mode)
 * is enabled for the given business.
 *
 * Auth: JWT with service claim, CRON_SECRET bearer, Naily Pro token,
 *       or dashboard session.
 */

import { NextRequest } from 'next/server';
import { PrismaClient } from '@prisma/client';
import {
  verifyIntelligenceAuth,
  canAccessBusiness,
  unauthorized,
  forbidden,
} from '@/lib/outreach/auth';

const prisma = new PrismaClient();
const LOG = '[AutoApproval]';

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

  try {
    const pref = await prisma.nailyPreference.findUnique({
      where: { businessId },
      select: { autoExecute: true },
    });

    const autoApproval = pref?.autoExecute ?? false;
    console.log(`${LOG} businessId=${businessId} autoApproval=${autoApproval}`);

    return Response.json({
      success: true,
      data: { businessId, autoApproval },
    });
  } catch (err: any) {
    console.error(`${LOG} GET failed:`, err.message);
    return Response.json(
      { success: false, error: 'Internal error' },
      { status: 500 },
    );
  }
}
