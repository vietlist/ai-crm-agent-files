/**
 * Decision Engine — Shared Type Definitions
 *
 * Every type the decision engine uses across all scenario plans.
 * No business logic here — types only.
 */

export type ActionType =
  | 'SEND_GAP_SMS'
  | 'SEND_GAP_VIDEO_SMS'
  | 'DRAFT_REVIEW_REPLY'
  | 'POST_REVIEW_REPLY'
  | 'SEND_REBOOK_SMS'
  | 'SEND_NOSHOW_CHECKIN_SMS'
  | 'SEND_NOSHOW_VIDEO_SMS'
  | 'FLAG_NOSHOW'
  | 'PROMOTE_COUPON_SMS'
  | 'SEND_PROMO_VIDEO_SMS'
  | 'DEACTIVATE_COUPON'
  | 'EXTEND_COUPON'
  | 'PROPOSE_NEW_COUPON'
  | 'SUGGEST_WALKIN_PROMO'
  | 'TEXT_WAITLIST_CLIENT'
  | 'SEND_TECH_OUTREACH_SMS'
  | 'SEND_WELCOME_VIDEO_SMS'
  | 'SEND_BIRTHDAY_VIDEO_SMS'
  | 'REQUEST_SOCIAL_POST'
  | 'REQUEST_BLOG_POST'
  | 'PROPOSE_PROMO_CAMPAIGN'
  | 'REQUEST_REVIEW_SOLICITATION'
  | 'BOOK_WALKIN_APPOINTMENT'
  | 'START_SERVICE'
  | 'CREATE_WALKIN_BOOKING'
  | 'ASSIGN_WALKIN_TECH'
  | 'REQUEST_CONTENT_CALENDAR'
  | 'DISMISS_CALENDAR'
  | 'UPDATE_SERVICE_PRICE'
  | 'ACKNOWLEDGE';

export type ActionStatus =
  | 'proposed'
  | 'approved'
  | 'rejected'
  | 'executed'
  | 'failed'
  | 'expired';

export interface ActionRecipient {
  userId: number;
  name: string;
  phone: string;
  score?: number;
  language?: 'en' | 'vi';
}

export interface ProposedAction {
  id: string;
  actionType: ActionType;
  status: ActionStatus;
  label: string;
  draftContent?: string;
  recipients?: ActionRecipient[];
  metadata?: Record<string, unknown>;
}

export interface ActionPlan {
  taskId: string;
  taskType: string;
  fingerprint: string;
  actions: ProposedAction[];
  context: ActionPlanContext;
  createdAt: string;
  expiresAt: string;
}

export interface ClientRank {
  clientId: number;
  clientName: string;
  rank: number;
  reason: string;
  likelihood: 'high' | 'medium' | 'low';
}

export interface ActionPlanContext {
  reasoning?: string;
  sentiment?: import('./context-enricher').SentimentAnalysis;
  keyPoints?: string[];
  suggestedNextMove?: string;
  clientRanking?: ClientRank[];
  [key: string]: unknown;
}

export interface ActionResult {
  actionId: string;
  success: boolean;
  message: string;
  externalId?: string;
  executedAt: string;
}
