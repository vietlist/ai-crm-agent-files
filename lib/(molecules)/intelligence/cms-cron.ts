/**
 * CMS Cron Runner — Batched, locked, memory-safe execution.
 *
 * Features:
 *   - File-based mutex lock (only one cron runs at a time)
 *   - Configurable batch size with inter-batch delay
 *   - Per-business timeout (prevents hangs)
 *   - Thin result objects (full content lives on disk, not in memory)
 *   - Explicit reference cleanup after each batch
 *   - Every stage flagged via cms-cache state tracking
 */

import { acquireLock, releaseLock } from './cms-cache';
import { processSingleBusiness, type CmsEngineOptions, type BusinessCmsResult } from './cms-engine';

const LOG = '[CMS-Cron]';

const BATCH_SIZE = 5;
const BATCH_DELAY_MS = 2_000;
const BUSINESS_TIMEOUT_MS = 90_000; // 90s max per business

// ── Types ─────────────────────────────────────────────────────

interface BusinessStatus {
  businessId: number;
  status: BusinessCmsResult['status'];
  pagesGenerated: number;
  pagesPosted: number;
  error?: string;
  durationMs: number;
}

export interface CmsCronResult {
  success: boolean;
  skipped: boolean;
  reason?: string;
  total: number;
  processed: number;
  batches: number;
  results: BusinessStatus[];
  durationMs: number;
}

// ── Timeout Helper ────────────────────────────────────────────

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout after ${ms}ms: ${label}`)), ms);
    promise
      .then(val => { clearTimeout(timer); resolve(val); })
      .catch(err => { clearTimeout(timer); reject(err); });
  });
}

// ── Extract Thin Status ───────────────────────────────────────

function toThinStatus(result: BusinessCmsResult): BusinessStatus {
  return {
    businessId: result.businessId,
    status: result.status,
    pagesGenerated: Object.values(result.generated).filter(g => g.status === 'generated').length,
    pagesPosted: result.postResults?.filter(r => r.success).length ?? 0,
    error: result.error,
    durationMs: result.durationMs,
  };
}

// ── Sleep ─────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ── Main Cron Runner ──────────────────────────────────────────

export async function runCmsCron(
  businessIds: number[],
  options: CmsEngineOptions = {},
): Promise<CmsCronResult> {
  const startMs = Date.now();

  if (!acquireLock()) {
    return {
      success: false,
      skipped: true,
      reason: 'lock_held',
      total: businessIds.length,
      processed: 0,
      batches: 0,
      results: [],
      durationMs: Date.now() - startMs,
    };
  }

  const allResults: BusinessStatus[] = [];
  let batchCount = 0;

  try {
    for (let i = 0; i < businessIds.length; i += BATCH_SIZE) {
      const batch = businessIds.slice(i, i + BATCH_SIZE);
      batchCount++;

      console.log(`${LOG} Batch ${batchCount}: businesses [${batch.join(', ')}]`);

      const batchResults = await Promise.allSettled(
        batch.map(bizId =>
          withTimeout(
            processSingleBusiness(bizId, options),
            BUSINESS_TIMEOUT_MS,
            `biz ${bizId}`,
          ),
        ),
      );

      for (let j = 0; j < batchResults.length; j++) {
        const r = batchResults[j];
        if (r.status === 'fulfilled') {
          allResults.push(toThinStatus(r.value));
        } else {
          const isTimeout = r.reason?.message?.includes('Timeout');
          allResults.push({
            businessId: batch[j],
            status: isTimeout ? 'timeout' : 'error',
            pagesGenerated: 0,
            pagesPosted: 0,
            error: r.reason?.message ?? 'Unknown error',
            durationMs: isTimeout ? BUSINESS_TIMEOUT_MS : 0,
          });
        }
      }

      // Inter-batch delay (skip after last batch)
      if (i + BATCH_SIZE < businessIds.length) {
        await sleep(BATCH_DELAY_MS);
      }
    }

    const successCount = allResults.filter(r => r.status !== 'error' && r.status !== 'timeout').length;

    console.log(
      `${LOG} Done: ${successCount}/${businessIds.length} succeeded in ${batchCount} batch(es), ` +
      `${Date.now() - startMs}ms total`,
    );

    return {
      success: true,
      skipped: false,
      total: businessIds.length,
      processed: allResults.length,
      batches: batchCount,
      results: allResults,
      durationMs: Date.now() - startMs,
    };

  } catch (e: any) {
    console.error(`${LOG} Fatal cron error:`, e.message);
    return {
      success: false,
      skipped: false,
      reason: e.message,
      total: businessIds.length,
      processed: allResults.length,
      batches: batchCount,
      results: allResults,
      durationMs: Date.now() - startMs,
    };
  } finally {
    releaseLock();
  }
}
