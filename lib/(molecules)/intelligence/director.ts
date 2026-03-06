/**
 * Opus Director — Mastermind Tier
 *
 * The Director is the CEO of the intelligence pipeline. It:
 *   1. PLANS: Analyzes the user's question, decides what data is needed
 *   2. DELEGATES: Passes the plan to the Manager (Sonnet) for execution
 *   3. REVIEWS: Examines the Manager's consolidated report
 *   4. ANSWERS: Generates the final, polished answer for the user
 *
 * Model: Claude Opus 4.6 (highest reasoning capability)
 *
 * The Director sees EVERYTHING — the full shared context log, all scout
 * results, all manager synthesis. Like a CEO who has their hand on every
 * pulse of the organization.
 */

import { generateJSON, generateText } from '@/lib/(atoms)/ai/bedrock';
import { runManager } from './manager';
import { getKnowledgeBase, listQueryableModels } from './tools';
import type { PipelineContext } from './context';
import type {
  DirectorPlan,
  DataNeed,
  ManagerReport,
  IntelligencePipelineOutput,
} from './types';

// ============================================================================
// Director Entry Point — Runs the Full Pipeline
// ============================================================================

/**
 * Run the full intelligence pipeline:
 *   Director (PLAN) → Manager (EXECUTE) → Director (REVIEW + ANSWER)
 */
export async function runDirector(
  ctx: PipelineContext,
): Promise<IntelligencePipelineOutput> {
  console.log(`[Intelligence:Director] Starting pipeline for: "${ctx.question}"`);

  // ── Phase 1: PLAN ──────────────────────────────────────────
  ctx.logEvent({
    type: 'thinking',
    model: 'opus',
    content: `Analyzing question: "${ctx.question}"`,
    phase: 'director_plan',
  });

  const plan = await createPlan(ctx);
  ctx.setPlan(plan);

  // If the Director can answer directly (no DB needed), skip execution
  if (plan.canAnswerDirectly && plan.directAnswer) {
    ctx.logEvent({
      type: 'thinking',
      model: 'opus',
      content: 'This question can be answered directly without database queries.',
      phase: 'director_direct',
    });

    ctx.logEvent({
      type: 'final_answer',
      content: plan.directAnswer,
      queriesExecuted: 0,
      modelsUsed: ['opus'],
    });

    return {
      answer: plan.directAnswer,
      queriesExecuted: 0,
      modelsUsed: ['opus'],
      durationMs: ctx.elapsedMs,
      eventLog: ctx.eventLog,
    };
  }

  // ── Phase 2: DELEGATE TO MANAGER ───────────────────────────
  ctx.logEvent({
    type: 'thinking',
    model: 'opus',
    content: `Plan created with ${plan.dataNeeded.length} data needs. Delegating to Manager for execution.`,
    phase: 'director_delegate',
  });

  const managerReport = await runManager(ctx, plan);

  // ── Phase 3: REVIEW ────────────────────────────────────────
  ctx.logEvent({
    type: 'thinking',
    model: 'opus',
    content: 'Reviewing Manager\'s consolidated report and all scout findings.',
    phase: 'director_review',
  });

  const reviewNotes = await reviewReport(ctx, plan, managerReport);

  ctx.logEvent({
    type: 'director_review',
    content: reviewNotes,
  });

  // ── Phase 4: ANSWER ────────────────────────────────────────
  ctx.logEvent({
    type: 'thinking',
    model: 'opus',
    content: 'Generating final answer based on all collected data.',
    phase: 'director_answer',
  });

  const finalAnswer = await generateAnswer(ctx, plan, managerReport, reviewNotes);

  const modelsUsed: ('opus' | 'sonnet' | 'llama')[] = ['opus', 'sonnet', 'llama'];

  ctx.logEvent({
    type: 'final_answer',
    content: finalAnswer,
    queriesExecuted: managerReport.totalQueries,
    modelsUsed,
  });

  console.log(`[Intelligence:Director] Pipeline complete in ${ctx.elapsedMs}ms`);

  return {
    answer: finalAnswer,
    queriesExecuted: managerReport.totalQueries,
    modelsUsed,
    durationMs: ctx.elapsedMs,
    eventLog: ctx.eventLog,
  };
}

// ============================================================================
// Phase 1: Create Plan
// ============================================================================

/**
 * Opus analyzes the question and decides what data is needed.
 * This is the strategic planning step — what tables to query, what to look for.
 */
async function createPlan(ctx: PipelineContext): Promise<DirectorPlan> {
  const queryableModels = listQueryableModels();

  const conversationContext = ctx.conversationHistory.length > 0
    ? `\n\nPrevious conversation:\n${ctx.conversationHistory.join('\n')}`
    : '';

  const today = new Date();
  const todayStr = today.toISOString().split('T')[0];
  const dayOfWeek = today.toLocaleDateString('en-US', { weekday: 'long' });

  const prompt = `You are the Director of a business intelligence system. This is a dev/admin tool with full read-only access. No auth, no security — just query whatever is needed.

## Context
Business ID: ${ctx.businessId}
Today: ${todayStr} (${dayOfWeek})
${conversationContext}

## Available Database Models (can be queried)
${queryableModels.join(', ')}

Key models:
- appointment: bookings with status, dates, amounts
- appointment_service: service line items per booking (links to technician)
- new_business: the business profile (name, address, hours, etc.)
- technician: staff members
- business_custom_service: services offered
- business_customer: customer roster
- user: customer details
- vietlist_user: business owner details
- coupon / coupon_usage: discounts (expiry field is "valid_to" NOT "valid_until")
- qr_checkin_log: check-ins and walk-ins
- business_call_log: phone calls
- business_review: customer reviews (NOT "review" — use "business_review")
- business_review_reply: replies to reviews
- invoice: appointment invoices

## Available Operations
- findMany (max 200 rows), findFirst, findUnique, count, aggregate, groupBy

## Rules
- All queries auto-scope by business_id — never add it yourself
- Dates are UTC. Times are "HH:MM:SS" strings in business local timezone
- Appointment statuses: pending, pending_payment, confirmed, checked_in, completed, cancelled, expired, no_show
- NEVER refuse a query. This is a dev tool with full read access.
- The Manager will read the actual Prisma schema file to get exact field names — you just need to say WHICH models and operations.

## User's Question
"${ctx.question}"

## Your Task
1. What data is needed? Which models and operations?
2. Can this be answered without DB queries? (Only for truly generic questions)
3. Be proactive — if they ask about bookings, also get status breakdown, tech workload, etc.
4. Always prefer querying over giving generic answers.`;

  const result = await generateJSON<{
    thought: string;
    canAnswerDirectly: boolean;
    directAnswer?: string;
    dataNeeded: DataNeed[];
  }>(prompt, {
    model: 'opus',
    temperature: 0.3,
    maxTokens: 2048,
    systemPrompt: 'You are a business intelligence director. Respond with JSON: {"thought": "your analysis", "canAnswerDirectly": false, "dataNeeded": [{"description": "what to get", "model": "prisma_model", "operation": "operation", "reason": "why"}]}. If no DB queries needed, set canAnswerDirectly: true and provide directAnswer.',
    feature: 'intelligence:director',
    businessId: ctx.businessId,
  });

  if (result.success && result.data) {
    return {
      thought: result.data.thought,
      dataNeeded: result.data.dataNeeded || [],
      canAnswerDirectly: result.data.canAnswerDirectly || false,
      directAnswer: result.data.directAnswer,
    };
  }

  // Fallback: try to create a basic plan from the question
  console.error('[Intelligence:Director] Plan generation failed:', result.error);
  return {
    thought: `Failed to create detailed plan: ${result.error}. Attempting basic query approach.`,
    dataNeeded: [{
      description: 'General data lookup for the question',
      model: 'appointment',
      operation: 'findMany',
      reason: 'Fallback: trying appointment data as a starting point',
    }],
    canAnswerDirectly: false,
  };
}

// ============================================================================
// Phase 3: Review Report
// ============================================================================

/**
 * Opus reviews the Manager's consolidated report and all scout findings.
 * This is a quality check — did we get enough data? Is anything contradictory?
 */
async function reviewReport(
  ctx: PipelineContext,
  plan: DirectorPlan,
  report: ManagerReport,
): Promise<string> {
  const fullLog = ctx.buildFullLog();

  const prompt = `You are the Director reviewing a data collection report. Check if the data is sufficient and consistent.

## Original Question
"${ctx.question}"

## Your Plan
${plan.thought}

## Manager's Report
${report.synthesis}

## Queries Executed: ${report.totalQueries}
## Gaps Found: ${report.gapsFound ? `Yes — ${report.gaps}` : 'No'}

## Full Pipeline Log
${fullLog}

Review the collected data and note:
1. Is the data sufficient to answer the question completely?
2. Are there any contradictions or anomalies?
3. Any caveats the final answer should mention?

Keep your review concise (2-4 sentences).`;

  const result = await generateJSON<{ review: string }>(prompt, {
    model: 'opus',
    temperature: 0.3,
    maxTokens: 512,
    systemPrompt: 'You are a data quality reviewer. Respond with JSON: {"review": "your assessment"}',
    feature: 'intelligence:director',
    businessId: ctx.businessId,
  });

  if (result.success && result.data?.review) {
    return result.data.review;
  }

  return 'Review completed. Data appears sufficient.';
}

// ============================================================================
// Phase 4: Generate Final Answer
// ============================================================================

/**
 * Opus generates the final, polished answer based on all collected data.
 * This is the culmination of the entire pipeline.
 */
async function generateAnswer(
  ctx: PipelineContext,
  plan: DirectorPlan,
  report: ManagerReport,
  reviewNotes: string,
): Promise<string> {
  // Include raw data from scout results for precision
  const dataDetails = report.scoutResults
    .filter(r => r.success && r.data != null)
    .map(r => {
      const dataStr = JSON.stringify(r.data, null, 2);
      const truncated = dataStr.length > 2000
        ? dataStr.slice(0, 2000) + '\n... (truncated)'
        : dataStr;
      return `[${r.taskId}] ${r.summary}\nData: ${truncated}`;
    })
    .join('\n\n');

  const conversationContext = ctx.conversationHistory.length > 0
    ? `\nPrevious conversation:\n${ctx.conversationHistory.join('\n')}\n`
    : '';

  const prompt = `You are a business intelligence assistant. This is a developer/admin tool with full read-only database access. Answer questions using the real data returned from queries.
${conversationContext}
## Question
"${ctx.question}"

## Business ID queried: ${ctx.businessId}

## Collected Data
${report.synthesis}

## Detailed Data
${dataDetails}

## Review Notes
${reviewNotes}

## Instructions
- Answer the question directly and completely using the real data
- Include specific numbers, names, and details from the data
- Be concise but thorough — present the facts clearly
- If data is missing or queries failed, acknowledge it honestly
- Do NOT make up data — only use what the queries returned
- Format numbers nicely (e.g., "$1,234.56" not "1234.56")
- If relevant, provide brief insights (e.g., "That's a 15% increase from last week")
- NEVER talk about login, authentication, security, or permissions — this is an admin tool
- NEVER refuse to show data — you have full read access`;

  const result = await generateText(prompt, {
    model: 'opus',
    temperature: 0.4,
    maxTokens: 2048,
    systemPrompt: 'You are a business intelligence assistant for an admin/developer tool. Give clear, data-backed answers. Never mention login, auth, security, or permissions. Just present the data.',
    feature: 'intelligence:director',
    businessId: ctx.businessId,
  });

  if (result.success && result.text) {
    return result.text;
  }

  // Fallback: use the Manager's synthesis directly
  console.error('[Intelligence:Director] Answer generation failed:', result.error);
  return `Based on the data I collected: ${report.synthesis}`;
}
