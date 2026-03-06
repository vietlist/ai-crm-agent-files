/**
 * GET /api/cron/social-story
 *
 * Weekly cron endpoint — generates social stories from recent positive reviews.
 * Auth: CRON_SECRET header.
 *
 * Logic per business (where reputationContentMode != "off"):
 *   1. Fetch positive reviews (rating >= 4) from the past 7 days
 *   2. If count >= threshold: pick the best review, run full pipeline
 *   3. draft_only  → story saved as draft (reel built but not auto-posted)
 *   4. auto_generate → story saved as ready
 *
 * Crontab (weekly, e.g. Monday 9 AM):
 *   0 9 * * 1 curl -s -H "Authorization: Bearer $CRON_SECRET" http://localhost:2910/api/cron/social-story
 */

import { NextRequest } from 'next/server';
import { PrismaClient } from '@prisma/client';
import { readonlyQuery } from '@/lib/businessDb';
import { analyzeReview } from '@/lib/(molecules)/intelligence/review-insight-analyzer';
import {
  generateSocialStory,
  updateStoryStatus,
} from '@/lib/(molecules)/intelligence/social-story-generator';
import { assembleReel } from '@/lib/(molecules)/intelligence/reel-assembler';

const CRON_SECRET = process.env.CRON_SECRET || '';
const LOG = '[Cron:SocialStory]';
const prisma = new PrismaClient();

const MIN_REVIEWS_THRESHOLD = 3;
const MAX_STORIES_PER_RUN = 10;

export async function GET(request: NextRequest) {
  const authHeader = request.headers.get('authorization');
  const token = authHeader?.replace('Bearer ', '');

  if (!token || token !== CRON_SECRET) {
    return Response.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  const start = Date.now();

  try {
    const result = await runWeeklyStoryGeneration();
    return Response.json({
      success: true,
      ...result,
      elapsedMs: Date.now() - start,
    });
  } catch (err) {
    console.error(`${LOG} Error:`, err);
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

interface CronStats {
  businessesScanned: number;
  storiesGenerated: number;
  skipped: { belowThreshold: number; modeOff: number; noEligibleReview: number };
  errors: string[];
}

async function runWeeklyStoryGeneration(): Promise<CronStats> {
  const stats: CronStats = {
    businessesScanned: 0,
    storiesGenerated: 0,
    skipped: { belowThreshold: 0, modeOff: 0, noEligibleReview: 0 },
    errors: [],
  };

  const prefs = await prisma.nailyPreference.findMany({
    where: {
      reputationContentMode: { not: 'off' },
    },
  });

  if (prefs.length === 0) {
    console.log(`${LOG} No businesses with reputationContentMode enabled`);
    return stats;
  }

  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

  for (const pref of prefs) {
    if (stats.storiesGenerated >= MAX_STORIES_PER_RUN) break;

    stats.businessesScanned++;
    const { businessId, reputationContentMode } = pref;

    try {
      const recentReviews = await readonlyQuery('business_review', 'findMany', {
        where: {
          rating: { gte: 4 },
          created_at: { gte: sevenDaysAgo.toISOString() },
        },
        select: {
          id: true,
          rating: true,
          content: true,
        },
        orderBy: { rating: 'desc' },
        take: 20,
      }, businessId) as any[];

      if (recentReviews.length < MIN_REVIEWS_THRESHOLD) {
        stats.skipped.belowThreshold++;
        continue;
      }

      const bestReview = recentReviews
        .filter((r: any) => r.content && r.content.length >= 20)
        .sort((a: any, b: any) => {
          if (b.rating !== a.rating) return b.rating - a.rating;
          return (b.content?.length || 0) - (a.content?.length || 0);
        })[0];

      if (!bestReview) {
        stats.skipped.noEligibleReview++;
        continue;
      }

      const existingInsight = await prisma.reviewInsight.findFirst({
        where: {
          businessId,
          reviewId: bestReview.id,
          reviewSource: 'internal',
        },
        include: { stories: true },
      });

      if (existingInsight?.stories?.length) {
        stats.skipped.noEligibleReview++;
        continue;
      }

      // Step 1: Analyze review
      const analyzeResult = await analyzeReview(businessId, bestReview.id, 'internal');
      if (!analyzeResult.success || !analyzeResult.insightId) {
        stats.errors.push(`biz=${businessId}: analyze failed - ${analyzeResult.error}`);
        continue;
      }

      // Step 2: Fetch business info
      let salonName = 'the salon';
      let city = '';
      try {
        const biz = await readonlyQuery('new_business', 'findFirst', {
          where: {},
          select: { name: true, city: true },
        }, businessId) as any;
        salonName = biz?.name || salonName;
        city = biz?.city || '';
      } catch { /* use defaults */ }

      // Step 3: Generate story (voiceover + speech marks)
      const storyResult = await generateSocialStory({
        reviewInsightId: analyzeResult.insightId,
        businessId,
        salonName,
        city,
        generatedBy: 'auto',
      });

      if (!storyResult.success) {
        stats.errors.push(`biz=${businessId}: story gen failed - ${storyResult.error}`);
        continue;
      }

      // Step 4: Assemble reel locally via FFMPEG
      // draft_only → "draft" (reel built but not auto-posted)
      // auto_generate → "ready" (eligible for auto-posting)
      if (storyResult.storyId && !storyResult.alreadyExists) {
        await buildCronReel(storyResult.storyId, businessId, reputationContentMode).catch((err) => {
          stats.errors.push(`biz=${businessId}: reel build failed - ${err.message}`);
        });
      }

      stats.storiesGenerated++;
      console.log(`${LOG} Generated story for biz=${businessId} mode=${reputationContentMode} storyId=${storyResult.storyId}`);
    } catch (err: any) {
      stats.errors.push(`biz=${businessId}: ${err.message}`);
    }
  }

  console.log(`${LOG} Run complete: scanned=${stats.businessesScanned} generated=${stats.storiesGenerated}`);
  return stats;
}

// ── Local reel assembly for cron ────────────────────────────

async function buildCronReel(storyId: string, businessId: number, mode: string): Promise<void> {
  await updateStoryStatus(storyId, 'building');

  try {
    const result = await assembleReel(storyId, businessId);

    if (result.success && result.reelS3Key) {
      const finalStatus = mode === 'auto_generate' ? 'ready' : 'draft';
      await updateStoryStatus(storyId, finalStatus, {
        reelS3Key: result.reelS3Key,
        reelS3Url: result.reelS3Url!,
        reelDurationSec: result.reelDurationSec!,
      });
      console.log(`${LOG} Reel ${finalStatus} storyId=${storyId} mode=${mode}`);
    } else {
      console.error(`${LOG} Reel assembly failed: ${result.error}`);
      await updateStoryStatus(storyId, 'failed');
    }
  } catch (err: any) {
    console.error(`${LOG} Reel assembly error: ${err.message}`);
    await updateStoryStatus(storyId, 'failed');
  }
}
