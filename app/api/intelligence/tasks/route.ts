/**
 * GET /api/intelligence/tasks?businessId=68
 * GET /api/intelligence/tasks?businessId=68&scanners=eod_report,marketing_opportunity
 *
 * Runs the Naily deterministic task scanner. Pass `scanners` to run a subset.
 * Lightweight planners run inline. Heavy planners (gap, tech) are deferred.
 *
 * POST /api/intelligence/tasks
 *
 * Generates an ActionPlan for a single task on demand.
 * Body: { task: NailyTaskData, businessId: number }
 */

import { NextRequest } from 'next/server';
import { runNailyTaskScan, SCANNER_TYPES, type ScannerType } from '@/lib/(molecules)/intelligence/naily-tasks';
import { decideActions } from '@/lib/(molecules)/intelligence/decision/router';
import type { ActionPlan } from '@/lib/(molecules)/intelligence/decision/types';
import { verifyIntelligenceAuth, canAccessBusiness, unauthorized, forbidden } from '@/lib/outreach/auth';

export interface EnrichedTask {
  id: string;
  type: string;
  title: string;
  urgency: string;
  details: string;
  suggestedAction: string;
  data?: Record<string, unknown>;
  actionPlan?: ActionPlan | null;
  planReason?: string;
}

const DEFER_AT_SCAN = new Set(['schedule_gap', 'tech_utilization', 'marketing_opportunity']);

export async function GET(request: NextRequest) {
  try {
    const auth = verifyIntelligenceAuth(request);
    if (!auth.authenticated) return unauthorized();

    const businessId = Number(request.nextUrl.searchParams.get('businessId'));
    const scannersParam = request.nextUrl.searchParams.get('scanners');
    const dateParam = request.nextUrl.searchParams.get('date');

    if (!businessId || businessId <= 0) {
      return Response.json({ error: 'A valid businessId query param is required' }, { status: 400 });
    }

    if (!canAccessBusiness(auth, businessId)) return forbidden();

    let scanDate: string | undefined;
    if (dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
      scanDate = dateParam;
    }

    const validScannerSet = new Set<string>(SCANNER_TYPES);
    let scanners: ScannerType[] | undefined;
    if (scannersParam) {
      scanners = scannersParam
        .split(',')
        .map(s => s.trim())
        .filter(s => validScannerSet.has(s)) as ScannerType[];
      if (scanners.length === 0) {
        return Response.json(
          { error: `No valid scanners. Available: ${SCANNER_TYPES.join(', ')}` },
          { status: 400 }
        );
      }
    }

    const opts: { scanners?: ScannerType[]; scanDate?: string } = {};
    if (scanners) opts.scanners = scanners;
    if (scanDate) opts.scanDate = scanDate;

    const scanResult = await runNailyTaskScan(businessId, Object.keys(opts).length > 0 ? opts : undefined);

    const inlineTasks = scanResult.tasks.filter((t) => !DEFER_AT_SCAN.has(t.type));
    const deferredTasks = scanResult.tasks.filter((t) => DEFER_AT_SCAN.has(t.type));

    const planResults = await Promise.allSettled(
      inlineTasks.map((task) => decideActions(task, businessId))
    );

    const enrichedInline: EnrichedTask[] = inlineTasks.map((task, i) => {
      const planResult = planResults[i];

      if (planResult.status === 'rejected') {
        console.warn(
          `[Tasks API] Decision engine failed for ${task.type} (${task.id}):`,
          planResult.reason
        );
        return { ...task, actionPlan: null };
      }

      const decision = planResult.value;
      return { ...task, actionPlan: decision.plan, planReason: decision.reason };
    });

    const enrichedDeferred: EnrichedTask[] = deferredTasks.map((task) => ({
      ...task,
      actionPlan: null,
    }));

    return Response.json(
      {
        tasks: [...enrichedInline, ...enrichedDeferred],
        scannedAt: scanResult.scannedAt,
        businessId: scanResult.businessId,
        scanDurationMs: scanResult.scanDurationMs,
        errors: scanResult.errors,
        activeScanners: scanResult.activeScanners,
        scanDate: scanResult.scanDate,
        timezone: scanResult.timezone,
      },
      { headers: { 'Cache-Control': 'no-cache' } }
    );
  } catch (error) {
    console.error('[Intelligence:Tasks] Error:', error);
    return Response.json(
      { error: error instanceof Error ? error.message : 'Internal server error' },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = verifyIntelligenceAuth(request);
    if (!auth.authenticated) return unauthorized();

    const body = await request.json();
    const { task, businessId } = body as {
      task: EnrichedTask;
      businessId: number;
    };

    if (!task || !businessId) {
      return Response.json(
        { error: 'task and businessId are required' },
        { status: 400 }
      );
    }

    if (!canAccessBusiness(auth, businessId)) return forbidden();

    console.log(`[Tasks API] On-demand plan generation for ${task.type} (${task.id})`);

    const nailyTask = {
      id: task.id,
      type: task.type,
      title: task.title,
      urgency: task.urgency as any,
      details: task.details,
      suggestedAction: task.suggestedAction,
      data: task.data,
    };

    const decision = await decideActions(nailyTask, businessId);

    return Response.json(
      { actionPlan: decision.plan, planReason: decision.reason },
      { headers: { 'Cache-Control': 'no-cache' } }
    );
  } catch (error) {
    console.error('[Intelligence:Tasks:Generate] Error:', error);
    return Response.json(
      { error: error instanceof Error ? error.message : 'Internal server error' },
      { status: 500 },
    );
  }
}
