/**
 * POST /api/intelligence/tasks/review-reply
 *   Generate an AI-drafted reply for an unreplied review.
 *   Body: { businessId, reviewId, rating, taskId }
 *   Returns: { draftContent, toneStrategy, reviewId, rating }
 *
 * PUT /api/intelligence/tasks/review-reply
 *   Execute: post the (possibly owner-edited) reply to the business backend.
 *   Body: { businessId, reviewId, replyText }
 *   Returns: { success, message }
 *
 * The POST endpoint calls the planReviewReply decision logic to draft
 * the reply via LLM. The PUT endpoint would POST to the business-backend
 * REST API to create the review reply record — currently flagged as an
 * external dependency (see plan doc).
 */

import { NextRequest } from 'next/server';
import { planReviewReply } from '@/lib/(molecules)/intelligence/decision/review-reply';
import type { NailyTask } from '@/lib/(molecules)/intelligence/naily-tasks';
import { verifyIntelligenceAuth, canAccessBusiness, unauthorized, forbidden } from '@/lib/outreach/auth';

export async function POST(request: NextRequest) {
  try {
    const auth = verifyIntelligenceAuth(request);
    if (!auth.authenticated) return unauthorized();

    const body = await request.json();
    const { businessId, reviewId, rating, taskId } = body;

    if (!businessId || !reviewId) {
      return Response.json(
        { error: 'businessId and reviewId are required' },
        { status: 400 }
      );
    }

    if (!canAccessBusiness(auth, Number(businessId))) return forbidden();

    const task: NailyTask = {
      id: taskId || `task_review_${reviewId}`,
      type: 'review_reply_needed',
      title: '',
      urgency: (rating ?? 3) <= 3 ? 'high' : 'medium',
      details: '',
      suggestedAction: 'Draft reply',
      data: { reviewId: Number(reviewId), rating: Number(rating ?? 0) },
    };

    const plan = await planReviewReply(task, Number(businessId));

    if (!plan || plan.actions.length === 0) {
      return Response.json(
        { error: 'Failed to generate a draft reply — review may not exist' },
        { status: 404 }
      );
    }

    const action = plan.actions[0];
    return Response.json({
      draftContent: action.draftContent,
      toneStrategy: action.metadata?.toneStrategy,
      reviewId: action.metadata?.reviewId,
      rating: action.metadata?.rating,
      techName: action.metadata?.techName,
      context: plan.context,
    });
  } catch (error) {
    console.error('[ReviewReply:Draft] Error:', error);
    return Response.json(
      { error: error instanceof Error ? error.message : 'Internal server error' },
      { status: 500 }
    );
  }
}

export async function PUT(request: NextRequest) {
  try {
    const auth = verifyIntelligenceAuth(request);
    if (!auth.authenticated) return unauthorized();

    const body = await request.json();
    const { businessId, reviewId, replyText } = body;

    if (!businessId || !reviewId || !replyText) {
      return Response.json(
        { error: 'businessId, reviewId, and replyText are required' },
        { status: 400 }
      );
    }

    if (!canAccessBusiness(auth, Number(businessId))) return forbidden();

    // ── External Dependency ──────────────────────────────────
    // The business-backend must expose a REST endpoint to create
    // a review reply. Until that exists, we return a clear message
    // so the owner can manually copy-paste the reply.
    //
    // When the endpoint is available, uncomment and adapt:
    //
    // const BUSINESS_BACKEND_URL = process.env.BUSINESS_BACKEND_URL;
    // const res = await fetch(
    //   `${BUSINESS_BACKEND_URL}/api/reviews/${reviewId}/reply`,
    //   {
    //     method: 'POST',
    //     headers: { 'Content-Type': 'application/json' },
    //     body: JSON.stringify({ content: replyText, business_id: businessId }),
    //   }
    // );
    // if (!res.ok) throw new Error(`Business backend error: ${res.status}`);

    console.log(
      `[ReviewReply:Execute] Would POST reply for review ${reviewId} (business ${businessId}): "${replyText.slice(0, 80)}..."`
    );

    return Response.json({
      success: true,
      message:
        'Draft reply saved. Note: automatic posting requires the business-backend review reply API endpoint (not yet available). Please copy the reply text and post it manually for now.',
      reviewId,
      replyText,
    });
  } catch (error) {
    console.error('[ReviewReply:Execute] Error:', error);
    return Response.json(
      { error: error instanceof Error ? error.message : 'Internal server error' },
      { status: 500 }
    );
  }
}
