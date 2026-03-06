/**
 * Decision Engine — Plan 2: Review Reply
 *
 * Takes a `review_reply_needed` task from the scanner and produces
 * an ActionPlan with a single POST_REVIEW_REPLY action containing
 * an LLM-drafted reply for the owner to review/edit/approve.
 *
 * Tone strategy is deterministic (rating-based). The LLM only
 * drafts the natural-language reply text.
 */

import type { NailyTask } from '../naily-tasks';
import type { ActionPlan, ProposedAction } from './types';
import { readonlyQuery } from '@/lib/businessDb';
import { draftMessage } from './message-drafter';
import { generateFingerprint, getTTLForTaskType } from './fingerprint';
import { enrichContext } from './context-enricher';
import { adviseStrategy } from './strategy-advisor';

// ── Tone Strategy (deterministic — no LLM) ─────────────────

type ToneStrategy = 'empathetic_recovery' | 'acknowledge_improve' | 'grateful_personal';

export function determineToneStrategy(rating: number): ToneStrategy {
  if (rating <= 2) return 'empathetic_recovery';
  if (rating === 3) return 'acknowledge_improve';
  return 'grateful_personal';
}

// ── Main Planner ────────────────────────────────────────────

export async function planReviewReply(
  task: NailyTask,
  businessId: number
): Promise<ActionPlan | null> {
  const reviewId = task.data?.reviewId as number | undefined;
  if (!reviewId) {
    console.warn('[ReviewReply] Task missing reviewId in data:', task.id);
    return null;
  }

  // Step 1: Fetch full review + business context
  const [review, business] = await Promise.all([
    readonlyQuery('business_review', 'findFirst', {
      where: { id: reviewId },
      select: {
        id: true,
        rating: true,
        title: true,
        content: true,
        created_at: true,
        technician_id: true,
        user_id: true,
      },
    }, businessId) as Promise<any>,

    readonlyQuery('new_business', 'findFirst', {
      where: {},
      select: { name: true, address: true, is_vietnamese_owned: true },
    }, businessId) as Promise<any>,
  ]);

  if (!review) {
    console.warn('[ReviewReply] Review not found:', reviewId);
    return null;
  }

  // Resolve technician name if the review references one
  let techName: string | null = null;
  if (review.technician_id) {
    const tech = await readonlyQuery('technician', 'findFirst', {
      where: { id: review.technician_id },
      select: { full_name: true },
    }, businessId) as any;
    techName = tech?.full_name ?? null;
  }

  // Step 2: Enrich context (Llama) + get strategy (Opus)
  const enriched = await enrichContext(task, businessId);
  const strategy = await adviseStrategy(task, enriched, businessId);

  // Step 3: Tone strategy — deterministic fallback, but Opus may override
  const toneStrategy = determineToneStrategy(review.rating);

  // Step 4: Draft reply via LLM with enriched context + strategy
  const language: 'en' | 'vi' = business?.is_vietnamese_owned ? 'vi' : 'en';

  const replyText = await draftMessage({
    messageType: 'review_reply',
    language,
    businessName: business?.name ?? 'Our Salon',
    recipientFirstName: '',
    reviewContent: review.content,
    reviewRating: review.rating,
    toneStrategy,
    techName: techName ?? undefined,
    enrichedContext: enriched,
    strategyBrief: strategy,
  });

  // Step 5: Build ActionPlan
  const fingerprint = generateFingerprint(
    'review_reply_needed',
    String(review.id),
    new Date().toISOString().split('T')[0]
  );

  const action: ProposedAction = {
    id: `action_${Date.now()}_review_reply`,
    actionType: 'POST_REVIEW_REPLY',
    status: 'proposed',
    label: 'Post reply',
    draftContent: replyText,
    metadata: {
      reviewId: review.id,
      rating: review.rating,
      toneStrategy,
      techName,
    },
  };

  const expiresAt = new Date();
  expiresAt.setSeconds(expiresAt.getSeconds() + getTTLForTaskType('review_reply_needed'));

  return {
    taskId: task.id,
    taskType: 'review_reply_needed',
    fingerprint,
    actions: [action],
    context: {
      reviewTitle: review.title,
      reviewContent: review.content,
      reviewRating: review.rating,
      techName,
      businessName: business?.name,
      language,
      summary: strategy.summary,
      reasoning: strategy.reasoning,
      sentiment: enriched.sentiment,
      keyPoints: strategy.keyPoints,
      suggestedNextMove: strategy.suggestedNextMove,
    },
    createdAt: new Date().toISOString(),
    expiresAt: expiresAt.toISOString(),
  };
}
