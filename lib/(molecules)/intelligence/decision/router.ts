/**
 * Decision Engine — Router
 *
 * Central dispatcher: takes a NailyTask (from scanner) and returns
 * an ActionPlan with proposed actions. This is the X → Y mapping.
 *
 * Each scenario's `plan*` function will be defined in its own file
 * (Plans 1-6). The router just dispatches and handles fingerprinting.
 */

import type { NailyTask } from '../naily-tasks';
import type { ActionPlan, ProposedAction } from './types';
import {
  generateFingerprint,
  isAlreadyActioned,
  getTTLForTaskType,
} from './fingerprint';
import { planWarmRebook as planWarmRebookImpl } from './warm-rebook';
import { planReviewReply } from './review-reply';
import { planGapRecovery } from './gap-recovery';
import { planCouponAction as planCouponActionImpl } from './coupon-manager';
import { planTechOutreach as planTechOutreachImpl } from './tech-outreach';
import { planNoShowRecovery as planNoShowRecoveryImpl } from './no-show-recovery';
import { planEODReport as planEODReportImpl } from './eod-report';
import { planMarketingAction } from './marketing-advisor';
import { planWalkInAssignment } from './walkin-advisor';
import { planWelcome } from './welcome-planner';
import { planBirthday } from './birthday-planner';
import { planPricingOptimizer } from './pricing-optimizer';
import { generateText } from '@/lib/(atoms)/ai/bedrock';

// Hardcoded to ASSIST_ONLY — every action requires owner approval.
// When we add owner preferences later, the router reads the autonomy
// level and decides which actions auto-execute vs present for approval.
const AUTONOMY_LEVEL = 'ASSIST_ONLY' as const;

// ── Scenario plan function type ────────────────────────────

export interface DecisionResult {
  plan: ActionPlan | null;
  reason?: string;
}

type PlanFunction = (
  task: NailyTask,
  businessId: number
) => Promise<ActionPlan | null | DecisionResult>;

// ── Scenario plan stubs (replaced as Plans 1-6 are built) ──

// planGapRecovery — imported from ./gap-recovery
// planReviewReply — imported from ./review-reply

async function planWarmRebook(task: NailyTask, businessId: number): Promise<ActionPlan | null> {
  return planWarmRebookImpl(task, businessId);
}

async function planNoShowRecovery(task: NailyTask, businessId: number): Promise<ActionPlan | null> {
  return planNoShowRecoveryImpl(task, businessId);
}

async function planCouponAction(task: NailyTask, businessId: number): Promise<ActionPlan | null> {
  return planCouponActionImpl(task, businessId);
}

async function planTechOutreach(task: NailyTask, businessId: number): Promise<ActionPlan | null> {
  return planTechOutreachImpl(task, businessId);
}

// ── Info-only planners (acknowledge & dismiss) ─────────────

async function planStaffPerformance(task: NailyTask): Promise<ActionPlan | null> {
  return {
    taskId: task.id,
    taskType: task.type,
    fingerprint: '',
    actions: [{
      id: `action_${Date.now()}_ack`,
      actionType: 'ACKNOWLEDGE',
      status: 'proposed',
      label: 'Got it',
    }],
    context: { details: task.details, data: task.data },
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  };
}

async function planDemandPrediction(task: NailyTask): Promise<ActionPlan | null> {
  return {
    taskId: task.id,
    taskType: task.type,
    fingerprint: '',
    actions: [{
      id: `action_${Date.now()}_ack`,
      actionType: 'ACKNOWLEDGE',
      status: 'proposed',
      label: 'Got it',
    }],
    context: { details: task.details, data: task.data },
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  };
}

async function planRevenuePattern(task: NailyTask): Promise<ActionPlan | null> {
  return {
    taskId: task.id,
    taskType: task.type,
    fingerprint: '',
    actions: [{
      id: `action_${Date.now()}_ack`,
      actionType: 'ACKNOWLEDGE',
      status: 'proposed',
      label: 'Got it',
    }],
    context: { details: task.details, data: task.data },
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  };
}

async function planSocialCalendar(task: NailyTask): Promise<ActionPlan | null> {
  return {
    taskId: task.id,
    taskType: task.type,
    fingerprint: '',
    actions: [{
      id: `action_${Date.now()}_view`,
      actionType: 'ACKNOWLEDGE',
      status: 'proposed',
      label: 'View Calendar',
      metadata: { externalUrl: 'https://socials.vietlist.com' },
    }],
    context: { details: task.details, data: task.data },
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  };
}

// ── Dispatch table ─────────────────────────────────────────

const PLAN_DISPATCH: Record<string, PlanFunction> = {
  schedule_gap: planGapRecovery,
  review_reply_needed: planReviewReply,
  rebook_opportunity: planWarmRebook,
  no_show_alert: planNoShowRecovery,
  coupon_expiring: planCouponAction,
  tech_utilization: planTechOutreach,
  eod_report: planEODReportImpl,
  marketing_opportunity: planMarketingAction,
  walkin_detected: planWalkInAssignment,
  first_time_welcome: planWelcome,
  client_birthday: planBirthday,
  staff_performance: planStaffPerformance,
  social_calendar: planSocialCalendar,
  pricing_optimizer: planPricingOptimizer,
  demand_prediction: planDemandPrediction,
  revenue_pattern: planRevenuePattern,
};

// ── Main entry point ───────────────────────────────────────

export async function decideActions(
  task: NailyTask,
  businessId: number
): Promise<DecisionResult> {
  // 1. Build fingerprint from task data
  const entityId = buildEntityId(task);
  const dateScope = buildDateScope(task);
  const fingerprint = generateFingerprint(task.type, entityId, dateScope);

  // 2. Dedupe check
  if (await isAlreadyActioned(fingerprint)) {
    console.log(`[Router] Skipping ${task.type} (${task.id}) — already actioned`);
    return { plan: null, reason: 'Already processed — refresh to see updated tasks.' };
  }

  // 3. Dispatch to scenario-specific planner
  let plan: ActionPlan | null = null;
  let reason: string | undefined;

  if (task.type === 'morning_brief') {
    plan = await buildMorningBriefPlan(task, fingerprint);
  } else {
    const planFn = PLAN_DISPATCH[task.type];
    if (!planFn) {
      console.warn(`[Router] Unknown task type: ${task.type}`);
      return { plan: null, reason: `Unknown task type: ${task.type}` };
    }
    const result = await planFn(task, businessId);

    if (result && typeof result === 'object' && 'plan' in result) {
      plan = result.plan;
      reason = result.reason;
    } else {
      plan = result as ActionPlan | null;
    }
  }

  if (!plan) return { plan: null, reason };

  // 4. Stamp the plan with router-level metadata
  plan.fingerprint = fingerprint;
  plan.taskId = task.id;
  plan.taskType = task.type;
  if (!plan.createdAt) plan.createdAt = new Date().toISOString();
  if (!plan.expiresAt) {
    const expiry = new Date();
    expiry.setSeconds(expiry.getSeconds() + getTTLForTaskType(task.type));
    plan.expiresAt = expiry.toISOString();
  }

  // NOTE: We do NOT mark the fingerprint here. Fingerprints are marked only
  // when the owner approves or rejects an action (in the execute endpoint).
  // This allows refreshing the page to regenerate plans with fresh data.

  console.log(
    `[Router] Created plan for ${task.type} (${task.id}) with ${plan.actions.length} action(s) [autonomy=${AUTONOMY_LEVEL}]`
  );

  return { plan };
}

// ── Morning brief (Llama-powered natural summary) ──────────

async function buildMorningBriefPlan(
  task: NailyTask,
  fingerprint: string
): Promise<ActionPlan> {
  const data = task.data || {};
  const details = task.details || '';

  // Generate a natural-sounding brief using Llama
  let naturalSummary = details;
  try {
    const prompt = `You are Naily, the AI receptionist for a nail salon. Summarize the day's outlook in 1-2 sentences based on this data. Be conversational and specific — mention the day of week, appointment count, technician capacity, and any VIP clients if present. Keep it short and useful.

Data: ${JSON.stringify(data)}
Details: ${details}

Write ONLY the summary — no labels, no JSON, no formatting.`;

    const result = await generateText(prompt, {
      model: 'llama' as any,
      maxTokens: 128,
      temperature: 0.3,
      feature: 'intelligence:router',
    });

    if (result.success && result.text) {
      naturalSummary = result.text.trim();
    }
  } catch (err) {
    console.warn('[Router] Llama morning brief summary failed, using raw details:', err);
  }

  const action: ProposedAction = {
    id: `action_${Date.now()}_ack`,
    actionType: 'ACKNOWLEDGE',
    status: 'proposed',
    label: 'Acknowledge',
  };

  return {
    taskId: task.id,
    taskType: task.type,
    fingerprint,
    actions: [action],
    context: {
      details: naturalSummary,
      data: data,
    },
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString(),
  };
}

// ── Fingerprint helpers ────────────────────────────────────

function buildEntityId(task: NailyTask): string {
  const d = task.data || {};

  switch (task.type) {
    case 'schedule_gap':
      return `${d.techId}:${d.date}:${d.gapStart}`;
    case 'review_reply_needed':
      return String(d.reviewId || task.id);
    case 'rebook_opportunity':
      return String(d.userId || task.id);
    case 'no_show_alert':
      return String(d.appointmentId || task.id);
    case 'coupon_expiring': {
      const weekNum = getISOWeekNumber(new Date());
      return `${d.couponId}:${weekNum}`;
    }
    case 'tech_utilization':
      return `${d.techId}:${new Date().toISOString().split('T')[0]}`;
    case 'morning_brief':
      return `${task.id}:${new Date().toISOString().split('T')[0]}`;
    case 'eod_report':
      return `eod:${new Date().toISOString().split('T')[0]}`;
    case 'marketing_opportunity':
      return `${d.opportunityType}:${d.serviceId || d.milestone || d.eventName || 'general'}`;
    case 'walkin_detected':
      return `walkin:${d.checkinId}`;
    case 'first_time_welcome':
      return `welcome:${d.appointmentId}`;
    case 'client_birthday': {
      const yr = new Date().getFullYear();
      return `birthday:${d.userId}:${yr}`;
    }
    case 'staff_performance':
      return `staff:${d.techId || 'team'}:${new Date().toISOString().split('T')[0]}`;
    case 'social_calendar':
      return `social:${new Date().toISOString().split('T')[0]}`;
    case 'pricing_optimizer':
      return `pricing:${new Date().toISOString().split('T')[0]}`;
    case 'demand_prediction':
      return `demand:${new Date().toISOString().split('T')[0]}`;
    case 'revenue_pattern':
      return `revenue:${new Date().toISOString().split('T')[0]}`;
    default:
      return task.id;
  }
}

function buildDateScope(task: NailyTask): string {
  const d = task.data || {};
  if (d.date) return String(d.date);
  return new Date().toISOString().split('T')[0];
}

function getISOWeekNumber(date: Date): number {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
}

// ── Re-exports for convenience ─────────────────────────────

export { AUTONOMY_LEVEL };
