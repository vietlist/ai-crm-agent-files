/**
 * Decision Engine — Auto-Execute Pipeline
 *
 * Backend-only autonomous pipeline: scan → plan → execute.
 * Used by the naily-auto cron. Reuses existing scanners, router, and executors.
 */

import { PrismaClient } from '@prisma/client';
import { runNailyTaskScan, type NailyTask } from '../naily-tasks';
import { decideActions } from './router';
import { routeExecution } from './action-dispatcher';
import { markActioned, getTTLForTaskType } from './fingerprint';
import type { ActionResult } from './types';

const prisma = new PrismaClient();
const LOG = '[AutoExec]';

// ACKNOWLEDGE actions are info-only — no side effects to execute
const SKIP_ACTION_TYPES = new Set(['ACKNOWLEDGE']);

export interface BusinessResult {
  businessId: number;
  tasksScanned: number;
  plansGenerated: number;
  actionsExecuted: number;
  actionsSkipped: number;
  actionsFailed: number;
  errors: string[];
  durationMs: number;
}

export async function getAutoExecuteBusinessIds(): Promise<number[]> {
  const rows = await prisma.nailyPreference.findMany({
    where: { autoExecute: true },
    select: { businessId: true },
  });
  return rows.map((r) => r.businessId);
}

export async function isAutoExecuteEnabled(businessId: number): Promise<boolean> {
  const pref = await prisma.nailyPreference.findUnique({
    where: { businessId },
    select: { autoExecute: true },
  });
  return pref?.autoExecute ?? false;
}

/**
 * Full scan → plan → execute pipeline for a single business.
 * Tasks are processed sequentially to avoid conflicts (e.g. two coupons).
 */
export async function processBusiness(businessId: number): Promise<BusinessResult> {
  const start = Date.now();
  const result: BusinessResult = {
    businessId,
    tasksScanned: 0,
    plansGenerated: 0,
    actionsExecuted: 0,
    actionsSkipped: 0,
    actionsFailed: 0,
    errors: [],
    durationMs: 0,
  };

  try {
    // 1. Scan all categories
    const scan = await runNailyTaskScan(businessId);
    result.tasksScanned = scan.tasks.length;

    if (scan.errors.length > 0) {
      result.errors.push(...scan.errors);
    }

    if (scan.tasks.length === 0) {
      result.durationMs = Date.now() - start;
      return result;
    }

    console.log(`${LOG} Biz ${businessId}: ${scan.tasks.length} task(s) found`);

    // 2. Plan + execute each task sequentially
    for (const task of scan.tasks) {
      try {
        await processTask(task, businessId, result);
      } catch (err: any) {
        const msg = `Task ${task.type}(${task.id}) failed: ${err.message}`;
        console.error(`${LOG} Biz ${businessId}: ${msg}`);
        result.errors.push(msg);
      }
    }
  } catch (err: any) {
    const msg = `Scan failed: ${err.message}`;
    console.error(`${LOG} Biz ${businessId}: ${msg}`);
    result.errors.push(msg);
  }

  result.durationMs = Date.now() - start;
  return result;
}

async function processTask(
  task: NailyTask,
  businessId: number,
  result: BusinessResult,
): Promise<void> {
  const decision = await decideActions(task, businessId);

  if (!decision.plan) {
    // Already actioned (fingerprint hit) or no actions needed
    return;
  }

  result.plansGenerated++;
  const plan = decision.plan;

  for (const action of plan.actions) {
    if (SKIP_ACTION_TYPES.has(action.actionType)) {
      result.actionsSkipped++;
      continue;
    }

    let execResult: ActionResult;
    try {
      execResult = await routeExecution(action, businessId);
    } catch (err: any) {
      result.actionsFailed++;
      result.errors.push(`${action.actionType}(${action.id}): ${err.message}`);
      continue;
    }

    if (execResult.success) {
      result.actionsExecuted++;
      console.log(
        `${LOG} Biz ${businessId}: ${action.actionType} executed — ${execResult.message}`,
      );
    } else {
      result.actionsFailed++;
      result.errors.push(`${action.actionType}(${action.id}): ${execResult.message}`);
    }
  }

  // Mark fingerprint so the next cron tick skips this task
  if (plan.fingerprint) {
    await markActioned(plan.fingerprint, getTTLForTaskType(plan.taskType));
  }
}
