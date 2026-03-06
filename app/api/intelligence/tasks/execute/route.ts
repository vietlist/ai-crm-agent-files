/**
 * POST /api/intelligence/tasks/execute
 *
 * Executes an approved action from the decision engine.
 * Routes to the correct handler based on actionType.
 *
 * Body: { action: ProposedAction, businessId: number }
 */

import { NextRequest } from 'next/server';
import type { ProposedAction, ActionResult } from '@/lib/(molecules)/intelligence/decision/types';
import { routeExecution } from '@/lib/(molecules)/intelligence/decision/action-dispatcher';
import { trackGapIgnore } from '@/lib/(molecules)/intelligence/decision/guardrails';
import { generateFingerprint, markActioned, getTTLForTaskType } from '@/lib/(molecules)/intelligence/decision/fingerprint';
import { verifyIntelligenceAuth, canAccessBusiness, unauthorized, forbidden } from '@/lib/outreach/auth';

export async function POST(request: NextRequest) {
  try {
    const auth = verifyIntelligenceAuth(request);
    if (!auth.authenticated) return unauthorized();

    const body = await request.json();
    const { action, businessId, operation } = body as {
      action: ProposedAction;
      businessId: number;
      operation: 'approve' | 'reject';
    };

    if (!action || !businessId || !operation) {
      return Response.json(
        { error: 'action, businessId, and operation are required' },
        { status: 400 }
      );
    }

    if (!canAccessBusiness(auth, businessId)) return forbidden();

    if (operation === 'reject') {
      return handleReject(action);
    }

    // Route to the correct execution handler
    const result = await routeExecution(action, businessId);
    return Response.json(result);
  } catch (error) {
    console.error('[Tasks:Execute] Error:', error);
    return Response.json(
      {
        actionId: '',
        success: false,
        message: error instanceof Error ? error.message : 'Internal server error',
        executedAt: new Date().toISOString(),
      } satisfies ActionResult,
      { status: 500 }
    );
  }
}

async function handleReject(action: ProposedAction): Promise<Response> {
  // For gap SMS rejections, track as an ignore so we stop suggesting after 3
  if (action.actionType === 'SEND_GAP_SMS' && action.metadata) {
    const { techId, date, gapStart } = action.metadata as {
      techId: number;
      date: string;
      gapStart: string;
    };
    const fp = generateFingerprint('schedule_gap', `${techId}:${date}:${gapStart}`, date);
    const newCount = await trackGapIgnore(fp);
    console.log(`[Tasks:Execute] Gap ignore tracked (count: ${newCount})`);
  }

  // Mark fingerprint so this task doesn't reappear after dismissal
  if (action.metadata?.fingerprint) {
    const taskType = action.metadata.taskType as string || 'unknown';
    await markActioned(String(action.metadata.fingerprint), getTTLForTaskType(taskType));
  }

  const result: ActionResult = {
    actionId: action.id,
    success: true,
    message: 'Action dismissed.',
    executedAt: new Date().toISOString(),
  };

  return Response.json(result);
}
