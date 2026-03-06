/**
 * Business Intelligence Pipeline — Shared Types
 *
 * Types for the 3-tier multi-model agent system:
 *   - Director (Opus)  — plans, monitors, generates final answer
 *   - Manager  (Sonnet) — coordinates scouts, consolidates findings
 *   - Scout    (Llama)  — reads schema, executes DB queries
 *
 * All events stream to the frontend via SSE for full transparency.
 */

// ============================================================================
// Model Tiers
// ============================================================================

export type ModelTier = 'opus' | 'sonnet' | 'llama';

// ============================================================================
// SSE Events — streamed to frontend in real-time
// ============================================================================

export type IntelligenceEvent =
  | { type: 'thinking'; model: ModelTier; content: string; phase: string }
  | { type: 'plan'; tasks: PlanTaskSummary[] }
  | { type: 'scout_dispatch'; taskId: string; description: string; model: string; operation: string }
  | { type: 'query_execute'; taskId: string; model: string; operation: string; args: Record<string, unknown> }
  | { type: 'query_result'; taskId: string; summary: string; rowCount: number; durationMs: number }
  | { type: 'scout_complete'; taskId: string; finding: string }
  | { type: 'manager_synthesis'; content: string; gapsFound: boolean }
  | { type: 'director_review'; content: string }
  | { type: 'final_answer'; content: string; queriesExecuted: number; modelsUsed: ModelTier[] }
  | { type: 'error'; message: string; recoverable: boolean };

export interface PlanTaskSummary {
  description: string;
  targetModel: string;
}

// ============================================================================
// Scout Types
// ============================================================================

/** A task dispatched from the Manager to a Llama Scout */
export interface ScoutTask {
  /** Unique task ID */
  id: string;
  /** Natural-language description of what to do */
  description: string;
  /** Prisma model to query */
  model: string;
  /** Prisma operation (findMany, count, aggregate, groupBy, etc.) */
  operation: string;
  /** Query arguments (where, select, include, orderBy, etc.) */
  args: Record<string, unknown>;
  /** Why this query is needed (context for the scout) */
  reason: string;
}

/** What a scout returns after executing its task */
export interface ScoutResult {
  /** The task ID this result is for */
  taskId: string;
  /** Whether the query succeeded */
  success: boolean;
  /** Raw query result data */
  data: unknown;
  /** Human-readable summary of what was found */
  summary: string;
  /** Number of rows/items returned */
  rowCount: number;
  /** Query execution time in ms */
  durationMs: number;
  /** Error message if the query failed */
  error?: string;
}

// ============================================================================
// Manager Types
// ============================================================================

/** Consolidated report from the Manager to the Director */
export interface ManagerReport {
  /** All scout results collected */
  scoutResults: ScoutResult[];
  /** Manager's consolidated summary of all findings */
  synthesis: string;
  /** Whether the Manager found gaps that need more data */
  gapsFound: boolean;
  /** Description of gaps, if any */
  gaps?: string;
  /** Total queries executed across all scouts */
  totalQueries: number;
  /** Total data processing time in ms */
  totalDurationMs: number;
}

// ============================================================================
// Director Types
// ============================================================================

/** The Director's high-level plan */
export interface DirectorPlan {
  /** Director's reasoning about the question */
  thought: string;
  /** What data is needed to answer the question */
  dataNeeded: DataNeed[];
  /** Whether the question can be answered without DB queries */
  canAnswerDirectly: boolean;
  /** Direct answer if no queries needed */
  directAnswer?: string;
}

/** A single piece of data the Director needs */
export interface DataNeed {
  /** Description of what data to get */
  description: string;
  /** Which Prisma model to query */
  model: string;
  /** Suggested operation */
  operation: string;
  /** Why this data is needed */
  reason: string;
}

// ============================================================================
// Shared Context — the running log visible to all models
// ============================================================================

/** Accumulates everything happening in the pipeline for full transparency */
export interface SharedContext {
  /** The original user question */
  question: string;
  /** Business ID for tenant scoping */
  businessId: number;
  /** Conversation history (previous messages) */
  conversationHistory: string[];
  /** Running log of all events (newest last) */
  eventLog: IntelligenceEvent[];
  /** Director's plan (set after planning phase) */
  plan?: DirectorPlan;
  /** Manager's report (set after execution phase) */
  managerReport?: ManagerReport;
  /** Timestamp when the pipeline started */
  startedAt: number;
}

// ============================================================================
// Pipeline Input / Output
// ============================================================================

/** Input to the intelligence pipeline (from API route) */
export interface IntelligencePipelineInput {
  /** User's question */
  message: string;
  /** Business ID to scope all queries */
  businessId: number;
  /** Previous conversation messages for context */
  conversationHistory: string[];
  /** SSE emitter function to stream events to the client */
  emit: (event: IntelligenceEvent) => void;
}

/** Final output from the intelligence pipeline */
export interface IntelligencePipelineOutput {
  /** The final answer to show the user */
  answer: string;
  /** Total queries executed */
  queriesExecuted: number;
  /** All model tiers that participated */
  modelsUsed: ModelTier[];
  /** Total pipeline duration in ms */
  durationMs: number;
  /** The full event log for debugging */
  eventLog: IntelligenceEvent[];
}
