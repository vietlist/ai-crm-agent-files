/**
 * GET /api/cron/outreach-magic-link
 *
 * Picks up scheduled magic-link SMS jobs that are due, generates magic links
 * via business-backend, and sends them to salon owners.
 *
 * Auth: CRON_SECRET bearer token.
 *
 * Safeguards:
 *   - Redis cron lock (5 min TTL) — prevents overlapping runs
 *   - Batch 3 jobs concurrently
 *   - Max 10 jobs per tick
 *   - Per-job error isolation
 *
 * Crontab (every 15 minutes):
 *   *\/15 * * * * curl -s -H "Authorization: Bearer $CRON_SECRET" http://localhost:2910/api/cron/outreach-magic-link
 */

import { NextRequest } from 'next/server';
import { redis } from '@/lib/(atoms)/cache/redis';
import { db } from '@/lib/(atoms)/db/prisma';
import { processMagicLinkJob } from '@/lib/outreach/magic-link-sender';

const CRON_SECRET = process.env.CRON_SECRET || '';
const LOG = '[Cron:MagicLink]';

const LOCK_KEY = 'outreach:cron:magic_link_lock';
const LOCK_TTL_SEC = 5 * 60;
const BATCH_SIZE = 3;
const MAX_JOBS_PER_TICK = 10;

export async function GET(request: NextRequest) {
  const authHeader = request.headers.get('authorization');
  const token = authHeader?.replace('Bearer ', '');
  if (!token || token !== CRON_SECRET) {
    return Response.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  const acquired = await redis.set(LOCK_KEY, Date.now().toString(), 'EX', LOCK_TTL_SEC, 'NX');
  if (!acquired) {
    return Response.json({ success: true, skipped: true, reason: 'Another run in progress' });
  }

  try {
    const dueJobs = await db.scheduledOutreachSms.findMany({
      where: {
        jobType: 'magic_link',
        status: 'pending',
        sendAfter: { lte: new Date() },
      },
      orderBy: { sendAfter: 'asc' },
      take: MAX_JOBS_PER_TICK,
    });

    if (dueJobs.length === 0) {
      console.log(`${LOG} No due magic-link jobs`);
      await redis.del(LOCK_KEY);
      return Response.json({ success: true, processed: 0 });
    }

    console.log(`${LOG} Found ${dueJobs.length} due magic-link jobs`);

    let sent = 0;
    let failed = 0;

    for (let i = 0; i < dueJobs.length; i += BATCH_SIZE) {
      const batch = dueJobs.slice(i, i + BATCH_SIZE);

      const results = await Promise.allSettled(
        batch.map(async (job) => {
          try {
            const result = await processMagicLinkJob(job);

            if (result.success) {
              await db.scheduledOutreachSms.update({
                where: { id: job.id },
                data: { status: 'sent', sentAt: new Date() },
              });
              sent++;
              console.log(`${LOG} ✓ ${result.message}`);
            } else {
              await db.scheduledOutreachSms.update({
                where: { id: job.id },
                data: { status: 'failed', errorMessage: result.message },
              });
              failed++;
              console.warn(`${LOG} ✗ Job ${job.id}: ${result.message}`);
            }
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            await db.scheduledOutreachSms.update({
              where: { id: job.id },
              data: { status: 'failed', errorMessage: msg },
            }).catch(() => {});
            failed++;
            console.error(`${LOG} ✗ Job ${job.id} threw:`, msg);
          }
        }),
      );

      for (const r of results) {
        if (r.status === 'rejected') {
          console.error(`${LOG} Unhandled batch rejection:`, r.reason);
        }
      }

      if (i + BATCH_SIZE < dueJobs.length) {
        await new Promise((r) => setTimeout(r, 1000));
      }
    }

    console.log(`${LOG} Done: ${sent} sent, ${failed} failed`);
    return Response.json({ success: true, processed: sent + failed, sent, failed });
  } finally {
    await redis.del(LOCK_KEY);
  }
}
