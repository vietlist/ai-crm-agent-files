/**
 * GET /api/cron/naily-auto
 *
 * Autonomous Naily cron — scans, plans, and executes actions for all
 * businesses that have auto-execute enabled. No manual approval needed.
 *
 * Auth: CRON_SECRET bearer token.
 *
 * Safeguards:
 *   - Redis cron lock (5 min TTL) — prevents overlapping runs
 *   - Batch 3 businesses concurrently (LLM + API heavy)
 *   - Per-business timeout: 120s
 *   - Per-tick cap: 10 businesses max
 *   - Inter-batch delay: 2s
 *   - Fingerprint dedup via existing decision engine
 *   - Error isolation: Promise.allSettled + per-task try/catch
 *
 * Crontab (every 5 minutes):
 *   *\/5 * * * * curl -s -H "Authorization: Bearer $CRON_SECRET" http://localhost:2910/api/cron/naily-auto
 */

import { NextRequest } from 'next/server';
import { redis } from '@/lib/(atoms)/cache/redis';
import {
  getAutoExecuteBusinessIds,
  processBusiness,
  type BusinessResult,
} from '@/lib/(molecules)/intelligence/decision/auto-execute';

const CRON_SECRET = process.env.CRON_SECRET || '';
const LOG = '[Cron:NailyAuto]';

const LOCK_KEY = 'naily:cron:auto_lock';
const LOCK_TTL_SEC = 5 * 60;       // 5 minutes — stale protection
const BATCH_SIZE = 3;
const BATCH_DELAY_MS = 2_000;
const MAX_BUSINESSES_PER_TICK = 10;
const BUSINESS_TIMEOUT_MS = 120_000; // 2 minutes per business

export async function GET(request: NextRequest) {
  // Auth
  const authHeader = request.headers.get('authorization');
  const token = authHeader?.replace('Bearer ', '');
  if (!token || token !== CRON_SECRET) {
    return Response.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  // Acquire Redis lock (NX = only if not exists)
  const acquired = await redis.set(LOCK_KEY, Date.now().toString(), 'EX', LOCK_TTL_SEC, 'NX');
  if (!acquired) {
    console.log(`${LOG} Skipped — another run is active`);
    return Response.json(
      { success: false, reason: 'Lock held — another cron run is active' },
      { status: 409 },
    );
  }

  const cronStart = Date.now();
  const summary: {
    businessesProcessed: number;
    totalTasks: number;
    totalExecuted: number;
    totalFailed: number;
    totalSkipped: number;
    errors: string[];
    results: BusinessResult[];
    durationMs: number;
  } = {
    businessesProcessed: 0,
    totalTasks: 0,
    totalExecuted: 0,
    totalFailed: 0,
    totalSkipped: 0,
    errors: [],
    results: [],
    durationMs: 0,
  };

  try {
    const allBizIds = await getAutoExecuteBusinessIds();

    if (allBizIds.length === 0) {
      console.log(`${LOG} No businesses with auto-execute enabled`);
      return Response.json({ success: true, message: 'No auto-execute businesses', ...summary });
    }

    // Cap per tick
    const bizIds = allBizIds.slice(0, MAX_BUSINESSES_PER_TICK);
    if (allBizIds.length > MAX_BUSINESSES_PER_TICK) {
      console.log(
        `${LOG} ${allBizIds.length} businesses enabled, capped to ${MAX_BUSINESSES_PER_TICK} this tick`,
      );
    }

    console.log(`${LOG} Processing ${bizIds.length} business(es): [${bizIds.join(', ')}]`);

    // Process in batches
    for (let i = 0; i < bizIds.length; i += BATCH_SIZE) {
      const batch = bizIds.slice(i, i + BATCH_SIZE);

      const batchResults = await Promise.allSettled(
        batch.map((bizId) =>
          withTimeout(processBusiness(bizId), BUSINESS_TIMEOUT_MS, bizId),
        ),
      );

      for (let j = 0; j < batchResults.length; j++) {
        const settled = batchResults[j];
        if (settled.status === 'fulfilled') {
          const r = settled.value;
          summary.results.push(r);
          summary.businessesProcessed++;
          summary.totalTasks += r.tasksScanned;
          summary.totalExecuted += r.actionsExecuted;
          summary.totalFailed += r.actionsFailed;
          summary.totalSkipped += r.actionsSkipped;
          if (r.errors.length > 0) {
            summary.errors.push(...r.errors.map((e) => `biz ${r.businessId}: ${e}`));
          }
        } else {
          const bizId = batch[j];
          const msg = `biz ${bizId}: ${settled.reason?.message || 'Unknown error'}`;
          console.error(`${LOG} ${msg}`);
          summary.errors.push(msg);
          summary.totalFailed++;
        }
      }

      // Breathing room between batches
      if (i + BATCH_SIZE < bizIds.length) {
        await sleep(BATCH_DELAY_MS);
      }
    }

    summary.durationMs = Date.now() - cronStart;

    console.log(
      `${LOG} Done in ${summary.durationMs}ms — ` +
      `${summary.businessesProcessed} biz, ${summary.totalTasks} tasks, ` +
      `${summary.totalExecuted} executed, ${summary.totalFailed} failed, ` +
      `${summary.totalSkipped} skipped`,
    );

    return Response.json({ success: true, ...summary });
  } catch (err: any) {
    console.error(`${LOG} Fatal error:`, err);
    summary.errors.push(`Fatal: ${err.message}`);
    summary.durationMs = Date.now() - cronStart;
    return Response.json(
      { success: false, error: err.message, ...summary },
      { status: 500 },
    );
  } finally {
    await redis.del(LOCK_KEY);
  }
}

// ── Helpers ─────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withTimeout(
  promise: Promise<BusinessResult>,
  timeoutMs: number,
  businessId: number,
): Promise<BusinessResult> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );
  });

  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer!);
  }
}
