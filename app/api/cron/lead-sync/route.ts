/**
 * Lead Sync Cron Endpoint
 * 
 * Triggers lead sync from SalonGrader API.
 * Runs every 20 minutes.
 * 
 * Authentication: Requires CRON_SECRET header
 * 
 * Usage:
 * curl -X GET http://localhost:2910/api/cron/lead-sync \
 *   -H "x-cron-secret: YOUR_CRON_SECRET"
 */

import { NextRequest, NextResponse } from 'next/server';
import { syncLeadBatch, getSyncStatus } from '@/lib/outreach/lead-sync-service';
import { checkConversions } from '@/lib/outreach/conversion-detection';
import { env } from '@/lib/(atoms)/config/env';

const LOG = '[Cron:LeadSync]';

export async function GET(req: NextRequest) {
  const startTime = Date.now();

  try {
    // Verify cron secret
    const cronSecret = req.headers.get('x-cron-secret');
    const expectedSecret = process.env.CRON_SECRET;

    if (!expectedSecret) {
      console.error(`${LOG} CRON_SECRET not configured`);
      return NextResponse.json(
        { error: 'Cron secret not configured' },
        { status: 500 }
      );
    }

    if (cronSecret !== expectedSecret) {
      console.warn(`${LOG} Invalid cron secret attempt`);
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      );
    }

    console.log(`${LOG} Starting lead sync...`);

    // Run sync
    const result = await syncLeadBatch();

    // Run conversion detection alongside sync (best-effort)
    let conversionResult = null;
    try {
      conversionResult = await checkConversions();
    } catch (err: unknown) {
      console.warn(`${LOG} Conversion check failed (non-blocking):`, err);
    }

    // Get current status
    const status = await getSyncStatus();

    const duration = Date.now() - startTime;

    console.log(`${LOG} Sync completed in ${duration}ms`);
    console.log(`${LOG} Result:`, {
      fetched: result.fetched,
      duplicates: result.duplicates,
      noEmail: result.noEmail,
      inserted: result.inserted,
      errors: result.errors.length,
    });

    return NextResponse.json({
      success: true,
      result: {
        fetched: result.fetched,
        duplicates: result.duplicates,
        noEmail: result.noEmail,
        inserted: result.inserted,
        nextOffset: result.nextOffset,
        errors: result.errors,
      },
      conversions: conversionResult,
      status: {
        currentOffset: status.currentOffset,
        currentPage: status.currentPage,
        totalLeads: status.totalLeads,
        readyToEmail: status.readyToEmail,
      },
      duration: `${duration}ms`,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    const duration = Date.now() - startTime;
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';

    console.error(`${LOG} Sync failed after ${duration}ms:`, errorMessage);

    return NextResponse.json(
      {
        success: false,
        error: errorMessage,
        duration: `${duration}ms`,
        timestamp: new Date().toISOString(),
      },
      { status: 500 }
    );
  }
}
