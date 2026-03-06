/**
 * GET /api/cron/outreach-emails
 *
 * Picks up scheduled email jobs (follow_up, objection_follow_up, incomplete_setup)
 * that are due and sends them.
 *
 * Auth: CRON_SECRET bearer token.
 *
 * Same safeguards as the magic-link cron:
 *   - Redis cron lock (5 min TTL)
 *   - Batch 3 jobs concurrently
 *   - Max 10 jobs per tick
 *   - Per-job error isolation
 *
 * Crontab (every 15 minutes):
 *   *\/15 * * * * curl -s -H "Authorization: Bearer $CRON_SECRET" http://localhost:2910/api/cron/outreach-emails
 */

import { NextRequest } from 'next/server';
import { redis } from '@/lib/(atoms)/cache/redis';
import { db } from '@/lib/(atoms)/db/prisma';
import {
  processFollowUpJob,
  processObjectionFollowUpJob,
  processIncompleteSetupJob,
} from '@/lib/outreach/outreach-email-sender';
import { processDripJob } from '@/lib/outreach/trial-drip-service';
import type { ScheduledOutreachSms } from '@prisma/client';
import type { EmailSendResult } from '@/lib/outreach/outreach-email-sender';

const CRON_SECRET = process.env.CRON_SECRET || '';
const LOG = '[Cron:OutreachEmails]';

const LOCK_KEY = 'outreach:cron:emails_lock';
const LOCK_TTL_SEC = 5 * 60;
const BATCH_SIZE = 3;
const MAX_JOBS_PER_TICK = 10;

const JOB_TYPES = [
  'follow_up', 'objection_follow_up', 'incomplete_setup',
  'drip_day_0', 'drip_day_2', 'drip_day_3', 'drip_day_5', 'drip_day_6', 'drip_day_7',
] as const;

const PROCESSORS: Record<string, (job: ScheduledOutreachSms) => Promise<EmailSendResult>> = {
  follow_up: processFollowUpJob,
  objection_follow_up: processObjectionFollowUpJob,
  incomplete_setup: processIncompleteSetupJob,
  drip_day_0: processDripJob,
  drip_day_2: processDripJob,
  drip_day_3: processDripJob,
  drip_day_5: processDripJob,
  drip_day_6: processDripJob,
  drip_day_7: processDripJob,
};

export async function GET(request: NextRequest) {
  const authHeader = request.headers.get('authorization');
  const token = authHeader?.replace('Bearer ', '');
  if (!CRON_SECRET || !token || token !== CRON_SECRET) {
    return Response.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  const acquired = await redis.set(LOCK_KEY, Date.now().toString(), 'EX', LOCK_TTL_SEC, 'NX');
  if (!acquired) {
    return Response.json({ success: true, skipped: true, reason: 'Another run in progress' });
  }

  try {
    const dueJobs = await db.scheduledOutreachSms.findMany({
      where: {
        jobType: { in: [...JOB_TYPES] },
        status: 'pending',
        sendAfter: { lte: new Date() },
      },
      orderBy: { sendAfter: 'asc' },
      take: MAX_JOBS_PER_TICK,
    });

    if (dueJobs.length === 0) {
      console.log(`${LOG} No due email jobs`);
      await redis.del(LOCK_KEY);
      return Response.json({ success: true, processed: 0 });
    }

    console.log(`${LOG} Found ${dueJobs.length} due email jobs`);

    let sent = 0;
    let failed = 0;

    for (let i = 0; i < dueJobs.length; i += BATCH_SIZE) {
      const batch = dueJobs.slice(i, i + BATCH_SIZE);

      const results = await Promise.allSettled(
        batch.map(async (job) => {
          const processor = PROCESSORS[job.jobType];
          if (!processor) {
            console.warn(`${LOG} Unknown job type: ${job.jobType}`);
            await db.scheduledOutreachSms.update({
              where: { id: job.id },
              data: { status: 'failed', errorMessage: `Unknown job type: ${job.jobType}` },
            });
            failed++;
            return;
          }

          try {
            const result = await processor(job);

            if (result.success) {
              await db.scheduledOutreachSms.update({
                where: { id: job.id },
                data: { status: 'sent', sentAt: new Date() },
              });
              sent++;
              console.log(`${LOG} ✓ [${job.jobType}] ${result.message}`);
            } else {
              await db.scheduledOutreachSms.update({
                where: { id: job.id },
                data: { status: 'failed', errorMessage: result.message },
              });
              failed++;
              console.warn(`${LOG} ✗ [${job.jobType}] Job ${job.id}: ${result.message}`);
            }
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            await db.scheduledOutreachSms.update({
              where: { id: job.id },
              data: { status: 'failed', errorMessage: msg },
            }).catch(() => {});
            failed++;
            console.error(`${LOG} ✗ [${job.jobType}] Job ${job.id} threw:`, msg);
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
