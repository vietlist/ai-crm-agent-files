/**
 * Database Query Tools for the Intelligence Pipeline
 *
 * Tools for:
 *   1. Reading the Prisma schema file in chunks (like Cursor reads files)
 *   2. Extracting specific model definitions from the schema
 *   3. Executing read-only database queries
 *
 * The schema reading is the KEY differentiator — Llama scouts read the actual
 * .prisma file section by section to learn exact field names, types, and
 * relations. No hardcoded field lists that go stale.
 */

import { readonlyQuery } from '@/lib/businessDb';
import type { PipelineContext } from './context';
import type { ScoutResult } from './types';
import * as fs from 'fs';
import * as path from 'path';

// ============================================================================
// Schema Reading — Llama reads the .prisma file like Cursor reads code files
// ============================================================================

const SCHEMA_PATH = path.join(process.cwd(), 'prisma', 'business-readonly.prisma');
const CHUNK_SIZE = 500; // lines per chunk, same as Cursor

let _schemaLines: string[] | null = null;
let _modelIndex: Map<string, { start: number; end: number }> | null = null;

/**
 * Load the schema file into memory and build a model index.
 * Cached after first load.
 */
function loadSchema(): string[] {
  if (_schemaLines) return _schemaLines;

  try {
    const content = fs.readFileSync(SCHEMA_PATH, 'utf-8');
    _schemaLines = content.split('\n');
    console.log(`[Intelligence:Tools] Schema loaded: ${_schemaLines.length} lines`);
  } catch (err) {
    console.error('[Intelligence:Tools] Failed to load schema:', err);
    _schemaLines = [];
  }

  return _schemaLines;
}

/**
 * Build an index of where each model starts and ends in the schema.
 * model line → "model appointment {" ... "}"
 */
function getModelIndex(): Map<string, { start: number; end: number }> {
  if (_modelIndex) return _modelIndex;

  const lines = loadSchema();
  _modelIndex = new Map();

  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(/^model\s+(\w+)\s*\{/);
    if (match) {
      const modelName = match[1];
      // Find the closing brace
      let depth = 1;
      let end = i + 1;
      while (end < lines.length && depth > 0) {
        if (lines[end].includes('{')) depth++;
        if (lines[end].includes('}')) depth--;
        if (depth > 0) end++;
      }
      _modelIndex.set(modelName, { start: i, end });
    }
  }

  console.log(`[Intelligence:Tools] Model index built: ${_modelIndex.size} models`);
  return _modelIndex;
}

/**
 * Read a chunk of the schema file by line range.
 * Like Cursor reading "schema.prisma L1-500", "L500-999", etc.
 */
export function readSchemaChunk(startLine: number, endLine: number): string {
  const lines = loadSchema();
  const start = Math.max(0, startLine - 1); // 1-indexed to 0-indexed
  const end = Math.min(lines.length, endLine);
  const chunk = lines.slice(start, end);
  return `[schema.prisma L${startLine}-${endLine}]\n${chunk.join('\n')}`;
}

/**
 * Get total line count of the schema file.
 */
export function getSchemaLineCount(): number {
  return loadSchema().length;
}

/**
 * Get all chunk ranges needed to read the entire schema.
 * Returns ranges like [[1,500], [501,1000], [1001,1500], ...]
 */
export function getSchemaChunkRanges(): [number, number][] {
  const total = getSchemaLineCount();
  const ranges: [number, number][] = [];
  for (let start = 1; start <= total; start += CHUNK_SIZE) {
    ranges.push([start, Math.min(start + CHUNK_SIZE - 1, total)]);
  }
  return ranges;
}

/**
 * Extract a specific model definition from the schema.
 * Returns the exact Prisma model block with all fields, types, and relations.
 */
export function extractModelSchema(modelName: string): string | null {
  const index = getModelIndex();
  const range = index.get(modelName);
  if (!range) return null;

  const lines = loadSchema();
  return lines.slice(range.start, range.end + 1).join('\n');
}

/**
 * Extract multiple model definitions at once.
 */
export function extractModelSchemas(modelNames: string[]): string {
  const results: string[] = [];
  for (const name of modelNames) {
    const schema = extractModelSchema(name);
    if (schema) {
      results.push(schema);
    } else {
      results.push(`// Model "${name}" not found in schema`);
    }
  }
  return results.join('\n\n');
}

/**
 * List all model names found in the schema.
 */
export function listSchemaModels(): string[] {
  return Array.from(getModelIndex().keys());
}

// ============================================================================
// Queryable Models (subset of schema models that readonlyQuery allows)
// ============================================================================

const QUERYABLE_MODELS = new Set([
  'appointment', 'appointment_participant', 'appointment_service',
  'new_business', 'business_custom_service', 'business_combo_service',
  'technician', 'technician_block_time', 'service_assigned_technician',
  'service_technician_commission', 'business_customer', 'user',
  'vietlist_user', 'vietlist_user_session', 'coupon', 'coupon_usage',
  'qr_checkin_log', 'promotional_campaign', 'business_call_log',
  'business_calling_hour', 'invoice', 'template', 'business_gallery',
  'review', 'business_review', 'business_review_reply',
]);

/**
 * Safe fallback fields for retry — these are core fields that definitely exist
 * in the actual database. Used when a query fails due to schema drift
 * (column in .prisma but not yet in DB).
 */
const SAFE_FIELDS: Record<string, string[]> = {
  new_business: ['name', 'email', 'phone_number', 'address', 'status', 'timezone', 'created_at', 'updated_at'],
  appointment: ['customer_id', 'status', 'scheduled_date', 'start_time', 'end_time', 'payment_status', 'total_amount', 'notes', 'created_at'],
  appointment_service: ['appointment_id', 'service_id', 'technician_id', 'amount', 'duration_minutes', 'status'],
  appointment_participant: ['appointment_id', 'user_id', 'guest_name', 'participant_type', 'reminder_confirmation_status'],
  technician: ['business_id', 'full_name', 'status', 'phone_number', 'email_address', 'created_at'],
  business_custom_service: ['business_id', 'name', 'category', 'advertised_price', 'real_price', 'duration', 'is_active'],
  business_customer: ['business_id', 'user_id', 'customer_type', 'acquisition_source', 'created_at'],
  user: ['email', 'firstName', 'lastName', 'phoneNumber', 'status'],
  vietlist_user: ['email', 'first_name', 'last_name', 'phone_number', 'status'],
  coupon: ['business_id', 'name', 'code', 'discount_type', 'discount_value', 'usage_limit', 'usage_count', 'status', 'valid_from', 'valid_to', 'created_at'],
  review: ['business_id', 'rating', 'title', 'content', 'created_at'],
  business_review: ['business_id', 'user_id', 'rating', 'title', 'content', 'created_at', 'appointment_id', 'technician_id'],
};

/**
 * List models that can be queried via readonlyQuery.
 * Returns model names only — field details come from reading the schema.
 */
export function listQueryableModels(): string[] {
  return Array.from(QUERYABLE_MODELS);
}

/**
 * Check if a model is queryable.
 */
export function isQueryableModel(name: string): boolean {
  return QUERYABLE_MODELS.has(name);
}

// ============================================================================
// Knowledge Base
// ============================================================================

let _knowledgeBase: string | null = null;

/**
 * Load the business database knowledge base document.
 * Contains conventions, relationships, and common query patterns.
 */
export function getKnowledgeBase(): string {
  if (_knowledgeBase) return _knowledgeBase;

  try {
    const kbPath = path.join(process.cwd(), 'docs', 'BUSINESS_DB_KNOWLEDGE_BASE.md');
    _knowledgeBase = fs.readFileSync(kbPath, 'utf-8');
  } catch (err) {
    console.error('[Intelligence:Tools] Failed to load knowledge base:', err);
    _knowledgeBase = 'Knowledge base unavailable.';
  }

  return _knowledgeBase;
}

// ============================================================================
// Query Execution
// ============================================================================

/**
 * Execute a read-only database query with full logging to the pipeline context.
 *
 * This is the ONLY way scouts should access the database.
 * If a query fails (e.g. bad field name), it retries without select/include
 * to at least get the data back with all fields.
 */
export async function executeQuery(
  ctx: PipelineContext,
  taskId: string,
  model: string,
  operation: string,
  args: Record<string, unknown>,
): Promise<ScoutResult> {
  const startTime = Date.now();

  // Log the query to shared context
  ctx.logEvent({
    type: 'query_execute',
    taskId,
    model,
    operation,
    args,
  });

  try {
    const result = await readonlyQuery(model, operation, args as any, ctx.businessId);
    return buildSuccessResult(ctx, taskId, model, operation, result, startTime);
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);

    // Retry-worthy errors: bad field name OR column doesn't exist in DB (schema drift)
    const isFieldError = errorMessage.includes('Unknown field') || errorMessage.includes('Unknown arg');
    const isColumnMissing = errorMessage.includes('does not exist in the current database');

    if (isFieldError || isColumnMissing) {
      console.warn(`[Intelligence:Tools] Query ${taskId} schema error, retrying with minimal select:`, errorMessage.slice(0, 200));

      ctx.logEvent({
        type: 'thinking',
        model: 'llama',
        content: `Query failed: ${errorMessage.slice(0, 150)}. Retrying with minimal safe fields.`,
        phase: 'scout_retry',
      });

      try {
        // Build minimal safe args: keep where/orderBy/take/skip/by/aggregations
        // For findMany/findFirst/findUnique: add a minimal select with only id
        // This avoids fetching columns that don't exist in the actual DB
        const retryArgs: Record<string, unknown> = {};
        for (const key of ['where', 'orderBy', 'take', 'skip', 'by', '_count', '_sum', '_avg', '_min', '_max', 'having']) {
          if (args[key] !== undefined) retryArgs[key] = args[key];
        }

        // For non-aggregate operations, use select: {id: true} as minimum
        // This is safe because every model has an `id` field
        if (['findMany', 'findFirst', 'findUnique'].includes(operation)) {
          // If original had select, try to filter out problematic fields
          // Otherwise just select id to prove the query works
          retryArgs.select = { id: true };

          // Try to also get common safe fields based on the model
          const safeFields = SAFE_FIELDS[model];
          if (safeFields) {
            const selectObj: Record<string, boolean> = { id: true };
            for (const f of safeFields) selectObj[f] = true;
            retryArgs.select = selectObj;
          }
        }

        const result = await readonlyQuery(model, operation, retryArgs as any, ctx.businessId);
        return buildSuccessResult(ctx, taskId, model, operation, result, startTime);
      } catch (retryErr) {
        const retryError = retryErr instanceof Error ? retryErr.message : String(retryErr);
        return buildErrorResult(ctx, taskId, retryError, startTime);
      }
    }

    return buildErrorResult(ctx, taskId, errorMessage, startTime);
  }
}

function buildSuccessResult(
  ctx: PipelineContext,
  taskId: string,
  model: string,
  operation: string,
  result: unknown,
  startTime: number,
): ScoutResult {
  const durationMs = Date.now() - startTime;

  let rowCount = 0;
  let summary = '';

  if (typeof result === 'number') {
    rowCount = 1;
    summary = `Count result: ${result}`;
  } else if (Array.isArray(result)) {
    rowCount = result.length;
    summary = `Returned ${result.length} row(s)`;
  } else if (result && typeof result === 'object') {
    rowCount = 1;
    summary = `Returned 1 result`;
  } else {
    summary = `Returned: ${JSON.stringify(result).slice(0, 100)}`;
  }

  ctx.logEvent({
    type: 'query_result',
    taskId,
    summary,
    rowCount,
    durationMs,
  });

  console.log(`[Intelligence:Tools] Query ${taskId} succeeded: ${model}.${operation} → ${rowCount} rows in ${durationMs}ms`);

  return { taskId, success: true, data: result, summary, rowCount, durationMs };
}

function buildErrorResult(
  ctx: PipelineContext,
  taskId: string,
  errorMessage: string,
  startTime: number,
): ScoutResult {
  const durationMs = Date.now() - startTime;

  console.error(`[Intelligence:Tools] Query ${taskId} failed:`, errorMessage);

  ctx.logEvent({
    type: 'query_result',
    taskId,
    summary: `ERROR: ${errorMessage}`,
    rowCount: 0,
    durationMs,
  });

  return {
    taskId,
    success: false,
    data: null,
    summary: `Query failed: ${errorMessage}`,
    rowCount: 0,
    durationMs,
    error: errorMessage,
  };
}
