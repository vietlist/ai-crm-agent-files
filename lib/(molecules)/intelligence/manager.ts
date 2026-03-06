/**
 * Sonnet Manager — Coordinator Tier
 *
 * The Manager is the middle layer: it receives the Director's high-level plan
 * and breaks it into concrete scout tasks. Think of it as the department head
 * who translates executive strategy into actionable work orders.
 *
 * Model: Claude Sonnet 4.5 (fast reasoning, good at structured planning)
 *
 * KEY PATTERN — Schema-First Approach (like Cursor's composer):
 *   1. Before planning any queries, Llama scouts READ the Prisma schema
 *      for the relevant models — getting exact field names, types, relations
 *   2. Sonnet uses those exact field definitions to plan queries
 *   3. This means queries always use correct field names from the source
 *
 * Responsibilities:
 *   1. Dispatch Llama to read schema for models mentioned in the plan
 *   2. Use the real schema to build concrete ScoutTask(s) with Prisma query args
 *   3. Dispatch scouts to execute queries in parallel
 *   4. Review results for gaps — dispatch follow-up scouts if needed (max 2 rounds)
 *   5. Consolidate all findings into a ManagerReport for the Director
 */

import { generateJSON } from '@/lib/(atoms)/ai/bedrock';
import { runScoutsParallel } from './scout';
import {
  extractModelSchemas,
  listQueryableModels,
  getKnowledgeBase,
} from './tools';
import type { PipelineContext } from './context';
import type {
  DirectorPlan,
  ScoutTask,
  ScoutResult,
  ManagerReport,
} from './types';

// ============================================================================
// Manager Entry Point
// ============================================================================

/**
 * Run the Manager phase: read schema, plan queries, execute, consolidate.
 */
export async function runManager(
  ctx: PipelineContext,
  plan: DirectorPlan,
): Promise<ManagerReport> {
  console.log(`[Intelligence:Manager] Starting with ${plan.dataNeeded.length} data needs`);

  // ── Step 1: Read the schema for relevant models (like Cursor reading files) ──
  const modelsToRead = plan.dataNeeded.map(d => d.model);
  // Also grab related models that might be needed for joins
  const relatedModels = inferRelatedModels(modelsToRead);
  const allModelsToRead = [...new Set([...modelsToRead, ...relatedModels])];

  ctx.logEvent({
    type: 'thinking',
    model: 'llama',
    content: `Reading schema definitions for: ${allModelsToRead.join(', ')}`,
    phase: 'schema_read',
  });

  const schemaDefinitions = extractModelSchemas(allModelsToRead);

  ctx.logEvent({
    type: 'thinking',
    model: 'sonnet',
    content: `Schema loaded for ${allModelsToRead.length} model(s). Now translating Director's plan into concrete queries using exact field names from the schema.`,
    phase: 'manager_planning',
  });

  // ── Step 2: Plan queries using the REAL schema ──
  const tasks = await planScoutTasks(ctx, plan, schemaDefinitions);

  if (tasks.length === 0) {
    const report: ManagerReport = {
      scoutResults: [],
      synthesis: 'No queries were needed based on the Director\'s plan.',
      gapsFound: false,
      totalQueries: 0,
      totalDurationMs: 0,
    };
    ctx.setManagerReport(report);
    return report;
  }

  // Log the plan
  ctx.logEvent({
    type: 'plan',
    tasks: tasks.map(t => ({ description: t.description, targetModel: `${t.model}.${t.operation}` })),
  });

  // ── Step 3: Dispatch scouts (round 1) ──
  const round1Results = await runScoutsParallel(ctx, tasks);

  // ── Step 4: Review results and check for gaps ──
  const gapAnalysis = await analyzeGaps(ctx, plan, round1Results, schemaDefinitions);

  let allResults = [...round1Results];

  // ── Step 5: If gaps found, dispatch follow-up scouts (round 2) ──
  if (gapAnalysis.hasGaps && gapAnalysis.followUpTasks.length > 0) {
    ctx.logEvent({
      type: 'thinking',
      model: 'sonnet',
      content: `Gaps identified: ${gapAnalysis.reason}. Dispatching ${gapAnalysis.followUpTasks.length} follow-up scout(s).`,
      phase: 'manager_followup',
    });

    const round2Results = await runScoutsParallel(ctx, gapAnalysis.followUpTasks);
    allResults = [...allResults, ...round2Results];
  }

  // ── Step 6: Consolidate findings ──
  const synthesis = await synthesizeFindings(ctx, plan, allResults);

  const totalDurationMs = allResults.reduce((sum, r) => sum + r.durationMs, 0);
  const report: ManagerReport = {
    scoutResults: allResults,
    synthesis,
    gapsFound: gapAnalysis.hasGaps,
    gaps: gapAnalysis.reason,
    totalQueries: allResults.length,
    totalDurationMs,
  };

  ctx.logEvent({
    type: 'manager_synthesis',
    content: synthesis,
    gapsFound: gapAnalysis.hasGaps,
  });

  ctx.setManagerReport(report);

  console.log(`[Intelligence:Manager] Complete: ${allResults.length} queries, ${totalDurationMs}ms total`);

  return report;
}

// ============================================================================
// Related Model Inference
// ============================================================================

/**
 * Infer related models that might be needed for understanding field names
 * or building join queries.
 */
function inferRelatedModels(models: string[]): string[] {
  const relations: Record<string, string[]> = {
    appointment: ['appointment_service', 'appointment_participant'],
    appointment_service: ['appointment', 'technician', 'business_custom_service'],
    appointment_participant: ['appointment', 'user'],
    new_business: ['technician', 'business_custom_service'],
    business_customer: ['user'],
    technician: ['appointment_service', 'service_assigned_technician'],
    coupon_usage: ['coupon', 'appointment'],
    business_review: ['business_review_reply'],
  };

  const related: string[] = [];
  for (const model of models) {
    const r = relations[model];
    if (r) related.push(...r);
  }
  return related;
}

// ============================================================================
// Query Planning (with real schema)
// ============================================================================

interface PlannedQuery {
  taskDescription: string;
  model: string;
  operation: string;
  args: Record<string, unknown>;
  reason: string;
}

/**
 * Use Sonnet to translate the Director's data needs into concrete Prisma queries.
 * The schema definitions are injected so Sonnet uses EXACT field names.
 */
async function planScoutTasks(
  ctx: PipelineContext,
  plan: DirectorPlan,
  schemaDefinitions: string,
): Promise<ScoutTask[]> {
  const queryableModels = listQueryableModels();
  const today = new Date().toISOString().split('T')[0];

  const prompt = `You are a Prisma query planner. You MUST use the EXACT field names from the schema below. Do NOT guess or invent field names.

## Prisma Schema (source of truth for field names)
${schemaDefinitions}

## Queryable Models
${queryableModels.join(', ')}

## Available Operations
- findMany: Get multiple records (max 200 rows). Args: where, select, orderBy, take, skip
- findFirst: Get one record. Args: where, select, orderBy
- findUnique: Get by unique key. Args: where, select
- count: Count matching records. Args: where (ONLY where — no select)
- aggregate: Calculations. Args: where, _sum, _avg, _min, _max, _count
- groupBy: Group results. Args: by (required, array of field names), where, _sum, _avg, _count, _min, _max, having, orderBy

## CRITICAL Rules
- All queries auto-scope by business_id — do NOT include business_id in where
- Today is ${today}. For date comparisons use ISO strings like "${today}T00:00:00.000Z"
- For "today's" data: scheduled_date >= "${today}T00:00:00.000Z" AND scheduled_date < tomorrow
- Field names MUST match the schema EXACTLY
- The "user" model uses camelCase fields (firstName, lastName, phoneNumber, etc.)
- Other models use snake_case (phone_number, full_name, etc.)

## IMPORTANT: ALWAYS use select
- ALWAYS include a "select" clause with ONLY the fields you actually need
- The schema may have fields that don't exist in the database yet (pending migrations)
- If you omit select, Prisma fetches ALL columns and will CRASH on missing columns
- For count operations, only pass "where" — no select
- For groupBy, use "by" array — no select
- For aggregate, use _sum/_avg/_min/_max — no select
- Only use relation fields that are in the schema (lines starting with the model name and [])
- Do NOT use "include" — use "select" with nested selects for relations if needed

## Director's Plan
Question: "${ctx.question}"
Thought: ${plan.thought}

Data needs:
${plan.dataNeeded.map((d, i) => `${i + 1}. ${d.description} (model: ${d.model}, operation: ${d.operation}) — Reason: ${d.reason}`).join('\n')}

## Output
Produce a JSON array of query objects. Use ONLY field names from the schema above. ALWAYS include select with only needed fields.`;

  const result = await generateJSON<{ queries: PlannedQuery[] }>(prompt, {
    model: 'sonnet',
    temperature: 0.2,
    maxTokens: 2048,
    systemPrompt: 'You are a Prisma query planner. Respond ONLY with valid JSON: {"queries": [...]}. Each query: {taskDescription, model, operation, args, reason}. Use EXACT field names from the provided schema.',
    feature: 'intelligence:manager',
    businessId: ctx.businessId,
  });

  if (!result.success || !result.data?.queries) {
    console.error('[Intelligence:Manager] Failed to plan scout tasks:', result.error);

    // Fallback: create basic tasks without select (gets all fields)
    return plan.dataNeeded.map((need, i) => ({
      id: `scout_${i + 1}`,
      description: need.description,
      model: need.model,
      operation: need.operation,
      args: {},
      reason: need.reason,
    }));
  }

  return result.data.queries.map((q, i) => ({
    id: `scout_${i + 1}`,
    description: q.taskDescription || q.reason,
    model: q.model,
    operation: q.operation,
    args: q.args || {},
    reason: q.reason,
  }));
}

// ============================================================================
// Gap Analysis
// ============================================================================

interface GapAnalysis {
  hasGaps: boolean;
  reason: string;
  followUpTasks: ScoutTask[];
}

async function analyzeGaps(
  ctx: PipelineContext,
  plan: DirectorPlan,
  results: ScoutResult[],
  schemaDefinitions: string,
): Promise<GapAnalysis> {
  const failedQueries = results.filter(r => !r.success);
  const emptyQueries = results.filter(r => r.success && r.rowCount === 0);

  // If all succeeded and some returned data, skip gap analysis
  if (failedQueries.length === 0 && emptyQueries.length < results.length) {
    return { hasGaps: false, reason: 'All queries returned data.', followUpTasks: [] };
  }

  const resultsSummary = results.map(r =>
    `- ${r.taskId}: ${r.success ? 'OK' : 'FAILED'} — ${r.summary}`
  ).join('\n');

  const prompt = `You are reviewing query results. Check if there are gaps that need follow-up queries.

Question: "${ctx.question}"
Plan: ${plan.thought}

Results:
${resultsSummary}

Schema (for field names):
${schemaDefinitions}

Are there critical gaps? If so, what follow-up queries with EXACT field names from the schema?
Respond with JSON: {"hasGaps": boolean, "reason": "explanation", "followUpQueries": [{"taskDescription": "...", "model": "...", "operation": "...", "args": {...}, "reason": "..."}]}`;

  const result = await generateJSON<{
    hasGaps: boolean;
    reason: string;
    followUpQueries?: PlannedQuery[];
  }>(prompt, {
    model: 'sonnet',
    temperature: 0.2,
    maxTokens: 1024,
    systemPrompt: 'You are a data gap analyst. Respond with JSON only. Use EXACT field names from the schema.',
    feature: 'intelligence:manager',
    businessId: ctx.businessId,
  });

  if (!result.success || !result.data) {
    return { hasGaps: false, reason: 'Gap analysis skipped.', followUpTasks: [] };
  }

  const followUpTasks: ScoutTask[] = (result.data.followUpQueries || []).map((q, i) => ({
    id: `followup_${i + 1}`,
    description: q.taskDescription || q.reason,
    model: q.model,
    operation: q.operation,
    args: q.args || {},
    reason: q.reason,
  }));

  return {
    hasGaps: result.data.hasGaps,
    reason: result.data.reason,
    followUpTasks,
  };
}

// ============================================================================
// Synthesize Findings
// ============================================================================

async function synthesizeFindings(
  ctx: PipelineContext,
  plan: DirectorPlan,
  results: ScoutResult[],
): Promise<string> {
  const findingsList = results
    .filter(r => r.success)
    .map(r => `- [${r.taskId}] ${r.summary}`)
    .join('\n');

  const failedList = results
    .filter(r => !r.success)
    .map(r => `- [${r.taskId}] FAILED: ${r.error}`)
    .join('\n');

  const dataSnippets = results
    .filter(r => r.success && r.data != null)
    .map(r => {
      const dataStr = JSON.stringify(r.data, null, 2);
      const truncated = dataStr.length > 1500
        ? dataStr.slice(0, 1500) + '\n... (truncated)'
        : dataStr;
      return `--- ${r.taskId} data ---\n${truncated}`;
    })
    .join('\n\n');

  const prompt = `Combine these query findings into a clear, organized summary that answers the original question.

Question: "${ctx.question}"
Plan: ${plan.thought}

Findings:
${findingsList || 'None'}
${failedList ? `\nFailed:\n${failedList}` : ''}

Raw data:
${dataSnippets || 'No data'}

Write a factual summary with specific numbers. This goes to the Director for final answer composition. Just facts, no opinions.`;

  const result = await generateJSON<{ synthesis: string }>(prompt, {
    model: 'sonnet',
    temperature: 0.3,
    maxTokens: 1024,
    systemPrompt: 'Respond with JSON: {"synthesis": "your summary"}',
    feature: 'intelligence:manager',
    businessId: ctx.businessId,
  });

  if (result.success && result.data?.synthesis) {
    return result.data.synthesis;
  }

  return results
    .filter(r => r.success)
    .map(r => r.summary)
    .join(' | ') || 'No data was retrieved.';
}
