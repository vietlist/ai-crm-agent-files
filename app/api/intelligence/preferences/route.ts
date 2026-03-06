/**
 * GET  /api/intelligence/preferences?businessId=68
 * PUT  /api/intelligence/preferences   { businessId: 68, autoExecute: true }
 *
 * S2S preference API for Naily auto-execute settings.
 * Auth: JWT with service claim OR CRON_SECRET bearer token.
 */

import { NextRequest } from 'next/server';
import { PrismaClient } from '@prisma/client';
import { verifyIntelligenceAuth, canAccessBusiness, unauthorized, forbidden } from '@/lib/outreach/auth';

const prisma = new PrismaClient();
const LOG = '[Preferences]';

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
    });

    return Response.json({
      success: true,
      data: {
        businessId,
        autoExecute: pref?.autoExecute ?? false,
        reputationContentMode: pref?.reputationContentMode ?? 'off',
        updatedAt: pref?.updatedAt?.toISOString() ?? null,
      },
    });
  } catch (err: any) {
    console.error(`${LOG} GET failed:`, err.message);
    return Response.json(
      { success: false, error: 'Internal error' },
      { status: 500 },
    );
  }
}

const VALID_REPUTATION_MODES = ['off', 'draft_only', 'auto_generate'] as const;

export async function PUT(request: NextRequest) {
  const auth = verifyIntelligenceAuth(request);
  if (!auth.authenticated) return unauthorized();

  try {
    const body = await request.json();
    const { businessId, autoExecute, reputationContentMode } = body as {
      businessId: number;
      autoExecute?: boolean;
      reputationContentMode?: string;
    };

    if (!businessId || businessId <= 0) {
      return Response.json(
        { success: false, error: 'A valid businessId is required' },
        { status: 400 },
      );
    }

    if (!canAccessBusiness(auth, businessId)) return forbidden();

    if (typeof autoExecute !== 'boolean' && reputationContentMode === undefined) {
      return Response.json(
        { success: false, error: 'At least one field (autoExecute, reputationContentMode) must be provided' },
        { status: 400 },
      );
    }

    if (reputationContentMode !== undefined && !VALID_REPUTATION_MODES.includes(reputationContentMode as any)) {
      return Response.json(
        { success: false, error: `reputationContentMode must be one of: ${VALID_REPUTATION_MODES.join(', ')}` },
        { status: 400 },
      );
    }

    const pref = await prisma.nailyPreference.upsert({
      where: { businessId },
      update: {
        ...(typeof autoExecute === 'boolean' && { autoExecute }),
        ...(reputationContentMode !== undefined && { reputationContentMode }),
      },
      create: {
        businessId,
        ...(typeof autoExecute === 'boolean' && { autoExecute }),
        ...(reputationContentMode !== undefined && { reputationContentMode }),
      },
    });

    console.log(`${LOG} Business ${businessId} updated autoExecute=${pref.autoExecute} reputationContentMode=${pref.reputationContentMode}`);

    return Response.json({
      success: true,
      data: {
        businessId: pref.businessId,
        autoExecute: pref.autoExecute,
        reputationContentMode: pref.reputationContentMode,
        updatedAt: pref.updatedAt.toISOString(),
      },
    });
  } catch (err: any) {
    console.error(`${LOG} PUT failed:`, err.message);
    return Response.json(
      { success: false, error: 'Internal error' },
      { status: 500 },
    );
  }
}
