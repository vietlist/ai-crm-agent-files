/**
 * POST /api/intelligence/social-story   — Generate a story from a review
 * GET  /api/intelligence/social-story   — List stories for a business
 *
 * Auth: verifyIntelligenceAuth (S2S, Naily Pro, or dashboard session).
 */

import { NextRequest } from 'next/server';
import { verifyIntelligenceAuth, canAccessBusiness, unauthorized, forbidden } from '@/lib/outreach/auth';
import { analyzeReview } from '@/lib/(molecules)/intelligence/review-insight-analyzer';
import {
  generateSocialStory,
  getStories,
  updateStoryStatus,
} from '@/lib/(molecules)/intelligence/social-story-generator';
import { assembleReel } from '@/lib/(molecules)/intelligence/reel-assembler';
import { readonlyQuery } from '@/lib/businessDb';

const LOG = '[API:SocialStory]';

// ── POST — Generate a story ────────────────────────────────

export async function POST(request: NextRequest) {
  const auth = verifyIntelligenceAuth(request);
  if (!auth.authenticated) return unauthorized();

  try {
    const body = await request.json();
    const { businessId, reviewId, reviewSource, reviewInsightId } = body as {
      businessId: number;
      reviewId?: number;
      reviewSource?: 'internal' | 'google';
      reviewInsightId?: string;
    };

    if (!businessId || businessId <= 0) {
      return Response.json(
        { success: false, error: 'A valid businessId is required' },
        { status: 400 },
      );
    }
    if (!canAccessBusiness(auth, businessId)) return forbidden();

    // Resolve reviewInsightId — either provided directly or via reviewId + source
    let insightId = reviewInsightId;

    if (!insightId) {
      if (!reviewId || !reviewSource) {
        return Response.json(
          { success: false, error: 'Provide either reviewInsightId, or reviewId + reviewSource' },
          { status: 400 },
        );
      }

      // Step 1: Analyze the review (idempotent — returns existing if already analyzed)
      const analyzeResult = await analyzeReview(businessId, reviewId, reviewSource);
      if (!analyzeResult.success || !analyzeResult.insightId) {
        return Response.json(
          { success: false, error: analyzeResult.error || 'Failed to analyze review' },
          { status: 500 },
        );
      }
      insightId = analyzeResult.insightId;
    }

    // Step 2: Fetch business info for the generator
    const { salonName, city } = await fetchBusinessInfo(businessId);

    // Step 3: Generate the story (idempotent — returns existing if already generated)
    const storyResult = await generateSocialStory({
      reviewInsightId: insightId,
      businessId,
      salonName,
      city,
    });

    if (!storyResult.success) {
      return Response.json(
        { success: false, error: storyResult.error || 'Failed to generate story' },
        { status: 500 },
      );
    }

    // Step 4: Assemble reel locally via FFMPEG (fire-and-forget)
    if (storyResult.storyId && !storyResult.alreadyExists) {
      buildReelAsync(storyResult.storyId, businessId).catch((err) => {
        console.error(`${LOG} Reel assembly failed:`, err.message);
      });
    }

    return Response.json({
      success: true,
      storyId: storyResult.storyId,
      alreadyExists: storyResult.alreadyExists ?? false,
    });
  } catch (err: any) {
    console.error(`${LOG} POST failed:`, err.message);
    return Response.json(
      { success: false, error: 'Internal error' },
      { status: 500 },
    );
  }
}

// ── GET — List stories ─────────────────────────────────────

export async function GET(request: NextRequest) {
  const auth = verifyIntelligenceAuth(request);
  if (!auth.authenticated) return unauthorized();

  const businessId = Number(request.nextUrl.searchParams.get('businessId'));
  if (!businessId || businessId <= 0) {
    return Response.json(
      { success: false, error: 'A valid businessId query param is required' },
      { status: 400 },
    );
  }
  if (!canAccessBusiness(auth, businessId)) return forbidden();

  const status = request.nextUrl.searchParams.get('status') || undefined;
  const limit = Math.min(Number(request.nextUrl.searchParams.get('limit')) || 20, 100);
  const offset = Number(request.nextUrl.searchParams.get('offset')) || 0;

  try {
    const stories = await getStories(businessId, { status, limit, offset });
    return Response.json({ success: true, data: stories });
  } catch (err: any) {
    console.error(`${LOG} GET failed:`, err.message);
    return Response.json(
      { success: false, error: 'Internal error' },
      { status: 500 },
    );
  }
}

// ── Helpers ────────────────────────────────────────────────

async function fetchBusinessInfo(businessId: number): Promise<{ salonName: string; city: string }> {
  try {
    const biz = await readonlyQuery('new_business', 'findFirst', {
      where: {},
      select: { name: true, city: true },
    }, businessId) as any;
    return {
      salonName: biz?.name || 'the salon',
      city: biz?.city || '',
    };
  } catch {
    return { salonName: 'the salon', city: '' };
  }
}

/**
 * Fire-and-forget local reel assembly via FFMPEG.
 * Sets status to "building" → "ready" / "failed".
 */
async function buildReelAsync(storyId: string, businessId: number): Promise<void> {
  await updateStoryStatus(storyId, 'building');

  try {
    const result = await assembleReel(storyId, businessId);

    if (result.success && result.reelS3Key) {
      await updateStoryStatus(storyId, 'ready', {
        reelS3Key: result.reelS3Key,
        reelS3Url: result.reelS3Url!,
        reelDurationSec: result.reelDurationSec!,
      });
      console.log(`${LOG} Reel ready storyId=${storyId}`);
    } else {
      console.error(`${LOG} Reel assembly failed: ${result.error}`);
      await updateStoryStatus(storyId, 'failed');
    }
  } catch (err: any) {
    console.error(`${LOG} Reel assembly error: ${err.message}`);
    await updateStoryStatus(storyId, 'failed');
  }
}
