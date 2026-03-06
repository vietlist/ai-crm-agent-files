/**
 * Shared Context Manager for the Intelligence Pipeline
 *
 * Maintains a running log of everything happening in the pipeline.
 * Every model reads from and writes to this context.
 * Implements the "bigger models watch everything" pattern:
 *   - Scouts log their queries and findings
 *   - Manager sees all scout logs + adds its own synthesis
 *   - Director sees the ENTIRE log from start to finish
 *
 * Also handles SSE event streaming to the frontend.
 */

import type {
  SharedContext,
  IntelligenceEvent,
  DirectorPlan,
  ManagerReport,
} from './types';

// ============================================================================
// Context Factory
// ============================================================================

/**
 * Create a new SharedContext for a pipeline run.
 */
export function createSharedContext(
  question: string,
  businessId: number,
  conversationHistory: string[],
  emit: (event: IntelligenceEvent) => void,
): PipelineContext {
  const ctx: SharedContext = {
    question,
    businessId,
    conversationHistory,
    eventLog: [],
    startedAt: Date.now(),
  };

  return new PipelineContext(ctx, emit);
}

// ============================================================================
// Pipeline Context — wrapper with methods for logging and streaming
// ============================================================================

export class PipelineContext {
  private ctx: SharedContext;
  private emit: (event: IntelligenceEvent) => void;

  constructor(ctx: SharedContext, emit: (event: IntelligenceEvent) => void) {
    this.ctx = ctx;
    this.emit = emit;
  }

  // ── Read Access ──────────────────────────────────────────

  get question(): string {
    return this.ctx.question;
  }

  get businessId(): number {
    return this.ctx.businessId;
  }

  get conversationHistory(): string[] {
    return this.ctx.conversationHistory;
  }

  get plan(): DirectorPlan | undefined {
    return this.ctx.plan;
  }

  get managerReport(): ManagerReport | undefined {
    return this.ctx.managerReport;
  }

  get eventLog(): IntelligenceEvent[] {
    return this.ctx.eventLog;
  }

  get startedAt(): number {
    return this.ctx.startedAt;
  }

  get elapsedMs(): number {
    return Date.now() - this.ctx.startedAt;
  }

  // ── Write + Stream ───────────────────────────────────────

  /**
   * Log an event to the shared context AND stream it to the frontend.
   * This is the single point through which all events flow.
   */
  logEvent(event: IntelligenceEvent): void {
    this.ctx.eventLog.push(event);
    try {
      this.emit(event);
    } catch (err) {
      console.error('[Intelligence:Context] SSE emit failed:', err);
    }
  }

  /** Store the Director's plan in shared context */
  setPlan(plan: DirectorPlan): void {
    this.ctx.plan = plan;
  }

  /** Store the Manager's report in shared context */
  setManagerReport(report: ManagerReport): void {
    this.ctx.managerReport = report;
  }

  // ── Convenience Loggers ──────────────────────────────────

  /** Log a thinking step from any model tier */
  logThinking(model: 'opus' | 'sonnet' | 'llama', content: string, phase: string): void {
    this.logEvent({ type: 'thinking', model, content, phase });
  }

  /** Log an error event */
  logError(message: string, recoverable: boolean = true): void {
    this.logEvent({ type: 'error', message, recoverable });
  }

  // ── Full Log Serialization ───────────────────────────────

  /**
   * Build a text summary of everything that has happened so far.
   * Used to give higher-tier models full visibility into the pipeline.
   */
  buildFullLog(): string {
    const lines: string[] = [
      `[Intelligence Pipeline Log]`,
      `Question: "${this.ctx.question}"`,
      `Business ID: ${this.ctx.businessId}`,
      `Elapsed: ${this.elapsedMs}ms`,
      `Events: ${this.ctx.eventLog.length}`,
      `---`,
    ];

    for (const event of this.ctx.eventLog) {
      switch (event.type) {
        case 'thinking':
          lines.push(`[${event.model.toUpperCase()} thinking] (${event.phase}): ${event.content}`);
          break;
        case 'plan':
          lines.push(`[PLAN] ${event.tasks.length} tasks: ${event.tasks.map(t => t.description).join('; ')}`);
          break;
        case 'scout_dispatch':
          lines.push(`[SCOUT dispatch] ${event.taskId}: ${event.description} → ${event.model}.${event.operation}`);
          break;
        case 'query_execute':
          lines.push(`[QUERY] ${event.taskId}: ${event.model}.${event.operation}(${JSON.stringify(event.args).slice(0, 200)})`);
          break;
        case 'query_result':
          lines.push(`[RESULT] ${event.taskId}: ${event.summary} (${event.rowCount} rows, ${event.durationMs}ms)`);
          break;
        case 'scout_complete':
          lines.push(`[SCOUT done] ${event.taskId}: ${event.finding}`);
          break;
        case 'manager_synthesis':
          lines.push(`[MANAGER synthesis]: ${event.content}${event.gapsFound ? ' [GAPS FOUND]' : ''}`);
          break;
        case 'director_review':
          lines.push(`[DIRECTOR review]: ${event.content}`);
          break;
        case 'error':
          lines.push(`[ERROR${event.recoverable ? '' : ' FATAL'}]: ${event.message}`);
          break;
        case 'final_answer':
          lines.push(`[FINAL] ${event.queriesExecuted} queries, models: ${event.modelsUsed.join(',')}`);
          break;
      }
    }

    return lines.join('\n');
  }
}
