/**
 * Llama Scout — Worker Tier
 *
 * The scout is the ground-level worker that goes out and reads data.
 * Like Cursor's composer reading files section by section, the scout:
 *   1. Receives a specific task from the Manager (which model, what operation)
 *   2. Executes the database query using readonlyQuery()
 *   3. Summarizes what it found in plain language
 *   4. Returns the findings to the shared context
 *
 * Model: Llama 3.3 (fast, cheap, good for structured extraction)
 *
 * The scout does NOT make decisions — it just reads and reports.
 * All decision-making is done by Sonnet (Manager) and Opus (Director).
 */

import { generateJSON } from '@/lib/(atoms)/ai/bedrock';
import { executeQuery } from './tools';
import type { PipelineContext } from './context';
import type { ScoutTask, ScoutResult } from './types';

// ============================================================================
// Scout Execution
// ============================================================================

/**
 * Execute a single scout task: run the query and summarize findings.
 *
 * The scout uses Llama to interpret ambiguous query descriptions into
 * concrete Prisma query args when the Manager hasn't fully specified them.
 * For fully specified tasks, it executes directly without an LLM call.
 */
export async function runScout(
  ctx: PipelineContext,
  task: ScoutTask,
): Promise<ScoutResult> {
  console.log(`[Intelligence:Scout] Starting task ${task.id}: ${task.description}`);

  // Log dispatch to shared context
  ctx.logEvent({
    type: 'scout_dispatch',
    taskId: task.id,
    description: task.description,
    model: task.model,
    operation: task.operation,
  });

  ctx.logEvent({
    type: 'thinking',
    model: 'llama',
    content: `Executing query: ${task.model}.${task.operation} — ${task.reason}`,
    phase: 'scout_execute',
  });

  // Execute the query
  const result = await executeQuery(
    ctx,
    task.id,
    task.model,
    task.operation,
    task.args,
  );

  // If query failed, report back immediately
  if (!result.success) {
    ctx.logEvent({
      type: 'scout_complete',
      taskId: task.id,
      finding: `Query failed: ${result.error}`,
    });
    return result;
  }

  // Use Llama to generate a human-readable summary of the data
  const summary = await summarizeFindings(task, result);

  // Update result with the enriched summary
  result.summary = summary;

  // Log completion to shared context
  ctx.logEvent({
    type: 'scout_complete',
    taskId: task.id,
    finding: summary,
  });

  console.log(`[Intelligence:Scout] Task ${task.id} complete: ${summary.slice(0, 100)}`);

  return result;
}

/**
 * Run multiple scout tasks in parallel.
 * Returns all results (including failures).
 */
export async function runScoutsParallel(
  ctx: PipelineContext,
  tasks: ScoutTask[],
): Promise<ScoutResult[]> {
  console.log(`[Intelligence:Scout] Dispatching ${tasks.length} scouts in parallel`);

  const results = await Promise.all(
    tasks.map((task) => runScout(ctx, task)),
  );

  return results;
}

// ============================================================================
// Finding Summarization (Llama)
// ============================================================================

/**
 * Use Llama to summarize raw query results into a human-readable finding.
 * This helps the Manager and Director understand what was returned
 * without having to parse raw JSON arrays.
 */
async function summarizeFindings(
  task: ScoutTask,
  result: ScoutResult,
): Promise<string> {
  // For simple counts, no LLM needed
  if (task.operation === 'count' && typeof result.data === 'number') {
    return `${task.model} count: ${result.data}`;
  }

  // For empty results, no LLM needed
  if (result.rowCount === 0) {
    return `No ${task.model} records found matching the criteria.`;
  }

  // Truncate data for the prompt to stay within context limits
  const dataStr = JSON.stringify(result.data, null, 2);
  const truncatedData = dataStr.length > 3000
    ? dataStr.slice(0, 3000) + '\n... (truncated)'
    : dataStr;

  const prompt = `You are a data analyst. Summarize these database query results in 1-3 concise sentences.

Task: ${task.description}
Reason: ${task.reason}
Model: ${task.model}
Operation: ${task.operation}
Row count: ${result.rowCount}

Data:
${truncatedData}

Write a clear, factual summary of what the data shows. Include key numbers, counts, and notable patterns. No fluff.`;

  const llmResult = await generateJSON<{ summary: string }>(prompt, {
    model: 'llama',
    temperature: 0.2,
    maxTokens: 256,
    systemPrompt: 'Respond with JSON: {"summary": "your summary here"}',
    feature: 'intelligence:scout',
  });

  if (llmResult.success && llmResult.data?.summary) {
    return llmResult.data.summary;
  }

  // Fallback: basic programmatic summary
  if (Array.isArray(result.data)) {
    return `Returned ${result.data.length} ${task.model} record(s).`;
  }
  return `Query ${task.model}.${task.operation} returned data successfully.`;
}
