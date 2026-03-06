/**
 * Review Insight Analyzer
 *
 * Extracts structured insights from business reviews using Llama 3.3.
 * Persists results to the ReviewInsight table for downstream story generation.
 *
 * Fetches reviews from the business-readonly DB (business_review) and runs
 * low-cost structured extraction to identify: service mentioned, technician,
 * key benefit phrase, emotional tone, hook sentence, and sentiment.
 */

import { PrismaClient } from '@prisma/client';
import { generateJSON } from '@/lib/(atoms)/ai/bedrock';
import { readonlyQuery } from '@/lib/businessDb';

const prisma = new PrismaClient();
const LOG = '[ReviewInsightAnalyzer]';

const LLAMA_OPTS = { model: 'llama' as const, maxTokens: 512, temperature: 0.1, feature: 'intelligence:review-insight' };

const MIN_CONTENT_LENGTH = 20;
const MIN_ELIGIBLE_RATING = 4;

// ── Types ──────────────────────────────────────────────────

interface ExtractedInsight {
  serviceMentioned: string | null;
  technicianName: string | null;
  keyBenefitPhrase: string | null;
  emotionalTone: string | null;
  hookSentence: string | null;
  sentimentScore: number;
  sentimentLabel: 'positive' | 'mixed' | 'negative';
}

export interface AnalyzeResult {
  success: boolean;
  insightId?: string;
  alreadyExists?: boolean;
  error?: string;
}

export interface BulkAnalyzeResult {
  analyzed: number;
  skipped: number;
  errors: number;
  insights: string[];
}

// ── Extraction prompt ──────────────────────────────────────

const EXTRACTION_SYSTEM_PROMPT = `You are a review analysis assistant. Extract structured data from a customer review.

Return ONLY valid JSON with these exact keys:
{
  "serviceMentioned": "the specific service mentioned (e.g. 'gel manicure', 'pedicure', 'facial') or null if none",
  "technicianName": "the technician/stylist name mentioned or null if none",
  "keyBenefitPhrase": "the single most compelling phrase from the review that captures the experience (verbatim or close paraphrase)",
  "emotionalTone": "one word describing the emotional tone: 'delighted' | 'grateful' | 'relaxed' | 'impressed' | 'satisfied' | 'neutral' | 'disappointed'",
  "hookSentence": "a short, engaging 5-10 word hook inspired by this review for social media",
  "sentimentScore": "integer 1-10 where 10 is most positive",
  "sentimentLabel": "'positive' | 'mixed' | 'negative'"
}`;

// ── Single review analysis ─────────────────────────────────

export async function analyzeReview(
  businessId: number,
  reviewId: number,
  reviewSource: 'internal' | 'google',
): Promise<AnalyzeResult> {
  try {
    const existing = await prisma.reviewInsight.findUnique({
      where: {
        businessId_reviewId_reviewSource: {
          businessId,
          reviewId,
          reviewSource,
        },
      },
    });

    if (existing) {
      return { success: true, insightId: existing.id, alreadyExists: true };
    }

    const review = await fetchReview(businessId, reviewId, reviewSource);
    if (!review) {
      return { success: false, error: `Review ${reviewId} (${reviewSource}) not found` };
    }

    const extraction = await extractInsight(review.content, review.rating);

    const isEligible =
      (review.rating ?? 0) >= MIN_ELIGIBLE_RATING &&
      (review.content?.length ?? 0) >= MIN_CONTENT_LENGTH;

    const insight = await prisma.reviewInsight.create({
      data: {
        businessId,
        reviewId,
        reviewSource,
        serviceMentioned: extraction?.serviceMentioned ?? null,
        technicianName: extraction?.technicianName ?? review.technicianName ?? null,
        keyBenefitPhrase: extraction?.keyBenefitPhrase ?? null,
        emotionalTone: extraction?.emotionalTone ?? null,
        hookSentence: extraction?.hookSentence ?? null,
        sentimentScore: extraction?.sentimentScore ?? null,
        sentimentLabel: extraction?.sentimentLabel ?? null,
        rating: review.rating,
        reviewContent: review.content,
        reviewerName: review.reviewerName,
        storyEligible: isEligible,
      },
    });

    console.log(`${LOG} Analyzed review ${reviewId} (${reviewSource}) for biz=${businessId} eligible=${isEligible}`);
    return { success: true, insightId: insight.id };
  } catch (err: any) {
    // P2002 = unique constraint violation — concurrent insert won the race
    if (err.code === 'P2002') {
      const existing = await prisma.reviewInsight.findUnique({
        where: { businessId_reviewId_reviewSource: { businessId, reviewId, reviewSource } },
      });
      if (existing) {
        return { success: true, insightId: existing.id, alreadyExists: true };
      }
    }
    console.error(`${LOG} Error analyzing review ${reviewId}:`, err.message);
    return { success: false, error: err.message };
  }
}

// ── Bulk analysis for a business ───────────────────────────

export async function analyzeNewReviews(
  businessId: number,
  limit: number = 50,
): Promise<BulkAnalyzeResult> {
  const result: BulkAnalyzeResult = { analyzed: 0, skipped: 0, errors: 0, insights: [] };

  try {
    const existingInsights = await prisma.reviewInsight.findMany({
      where: { businessId },
      select: { reviewId: true, reviewSource: true },
    });

    const existingSet = new Set(
      existingInsights.map((i) => `${i.reviewSource}:${i.reviewId}`),
    );

    const reviews = await readonlyQuery('business_review', 'findMany', {
      where: { rating: { gte: MIN_ELIGIBLE_RATING } },
      select: {
        id: true,
        rating: true,
        content: true,
        title: true,
        created_at: true,
      },
      orderBy: { created_at: 'desc' },
      take: limit,
    }, businessId) as any[];

    for (const review of reviews) {
      const key = `internal:${review.id}`;
      if (existingSet.has(key)) {
        result.skipped++;
        continue;
      }

      const analyzeResult = await analyzeReview(businessId, review.id, 'internal');
      if (analyzeResult.success) {
        result.analyzed++;
        if (analyzeResult.insightId) result.insights.push(analyzeResult.insightId);
      } else {
        result.errors++;
      }
    }

    console.log(`${LOG} Bulk analysis for biz=${businessId}: analyzed=${result.analyzed} skipped=${result.skipped} errors=${result.errors}`);
  } catch (err: any) {
    console.error(`${LOG} Bulk analysis failed for biz=${businessId}:`, err.message);
  }

  return result;
}

// ── Fetch eligible insights ────────────────────────────────

export async function getEligibleInsights(
  businessId: number,
  opts?: { limit?: number; excludeWithStory?: boolean },
) {
  const { limit = 50, excludeWithStory = false } = opts ?? {};

  const where: any = {
    businessId,
    storyEligible: true,
  };

  if (excludeWithStory) {
    where.stories = { none: {} };
  }

  return prisma.reviewInsight.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: limit,
    include: { stories: { select: { id: true, status: true } } },
  });
}

// ── Internal helpers ───────────────────────────────────────

interface RawReview {
  content: string;
  rating: number | null;
  reviewerName: string | null;
  technicianName: string | null;
}

async function fetchReview(
  businessId: number,
  reviewId: number,
  source: 'internal' | 'google',
): Promise<RawReview | null> {
  if (source === 'internal') {
    const review = await readonlyQuery('business_review', 'findFirst', {
      where: { id: reviewId },
      select: {
        content: true,
        rating: true,
        title: true,
        technician_id: true,
      },
    }, businessId) as any;

    if (!review) return null;

    let techName: string | null = null;
    if (review.technician_id) {
      try {
        const tech = await readonlyQuery('technician', 'findFirst', {
          where: { id: review.technician_id },
          select: { full_name: true },
        }, businessId) as any;
        techName = tech?.full_name ?? null;
      } catch { /* best effort */ }
    }

    return {
      content: [review.title, review.content].filter(Boolean).join('. '),
      rating: review.rating,
      reviewerName: null,
      technicianName: techName,
    };
  }

  // Google reviews are not yet in the allowed model list — skip for now
  return null;
}

async function extractInsight(
  content: string,
  rating: number | null,
): Promise<ExtractedInsight | null> {
  if (!content || content.length < 10) return null;

  const prompt = `Review (rating: ${rating ?? 'unknown'}/5):\n"${content.slice(0, 1000)}"\n\nExtract the structured data now.`;

  try {
    const result = await generateJSON<ExtractedInsight>(prompt, {
      ...LLAMA_OPTS,
      systemPrompt: EXTRACTION_SYSTEM_PROMPT,
    });

    if (!result.success || !result.data) {
      console.warn(`${LOG} Extraction failed: ${result.error}`);
      return null;
    }

    const d = result.data;
    return {
      serviceMentioned: typeof d.serviceMentioned === 'string' ? d.serviceMentioned : null,
      technicianName: typeof d.technicianName === 'string' ? d.technicianName : null,
      keyBenefitPhrase: typeof d.keyBenefitPhrase === 'string' ? d.keyBenefitPhrase : null,
      emotionalTone: typeof d.emotionalTone === 'string' ? d.emotionalTone : null,
      hookSentence: typeof d.hookSentence === 'string' ? d.hookSentence : null,
      sentimentScore: clamp(Number(d.sentimentScore) || 5, 1, 10),
      sentimentLabel: validateLabel(d.sentimentLabel),
    };
  } catch (err: any) {
    console.warn(`${LOG} Extraction error: ${err.message}`);
    return null;
  }
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function validateLabel(label: unknown): 'positive' | 'mixed' | 'negative' {
  if (label === 'positive' || label === 'mixed' || label === 'negative') return label;
  return 'positive';
}
