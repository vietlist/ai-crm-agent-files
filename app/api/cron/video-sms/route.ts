/**
 * GET /api/cron/video-sms
 *
 * Cron endpoint — called every 60 seconds by system cron.
 * Polls SmartVideo API for pending jobs and sends SMS when videos are ready.
 *
 * Auth: CRON_SECRET header (same as other cron endpoints).
 *
 * Crontab:
 *   * * * * * curl -s -H "Authorization: Bearer $CRON_SECRET" http://localhost:2910/api/cron/video-sms
 */

import { NextRequest } from 'next/server';
import { pollAndSendPendingJobs } from '@/lib/(molecules)/intelligence/video-sms-orchestrator';

const CRON_SECRET = process.env.CRON_SECRET || '';

export async function GET(request: NextRequest) {
  const authHeader = request.headers.get('authorization');
  const token = authHeader?.replace('Bearer ', '');

  if (!token || token !== CRON_SECRET) {
    return Response.json(
      { success: false, error: 'Unauthorized' },
      { status: 401 },
    );
  }

  const start = Date.now();

  try {
    const result = await pollAndSendPendingJobs();

    return Response.json({
      success: true,
      ...result,
      elapsedMs: Date.now() - start,
    });
  } catch (err) {
    console.error('[Cron:VideoSMS] Error:', err);
    return Response.json(
      {
        success: false,
        error: err instanceof Error ? err.message : 'Internal error',
        elapsedMs: Date.now() - start,
      },
      { status: 500 },
    );
  }
}
