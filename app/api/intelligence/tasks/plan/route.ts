/**
 * POST /api/intelligence/tasks/plan
 *
 * SSE streaming endpoint for on-demand plan generation.
 * Phase 1 (fast): validate gap, find clients, guardrails → immediate check event.
 * Phase 2 (slow): enrich context, strategy, draft SMS → streamed status/plan events.
 *
 * Body: { task: NailyTask, businessId: number }
 *
 * SSE events:
 *   check   — { ok, eligibleCount, reason? }
 *   status  — { step: "Analyzing…" }
 *   plan    — { actionPlan: ActionPlan }
 *   error   — { message: string }
 *   done    — {}
 */

import { NextRequest } from 'next/server';
import { checkGapRecovery, buildGapPlan, type SSEWriter } from '@/lib/(molecules)/intelligence/decision/gap-recovery';
import { decideActions, type DecisionResult } from '@/lib/(molecules)/intelligence/decision/router';
import {
  generateFingerprint,
  isAlreadyActioned,
  getTTLForTaskType,
} from '@/lib/(molecules)/intelligence/decision/fingerprint';
import { generateText } from '@/lib/(atoms)/ai/bedrock';
import { verifyIntelligenceAuth, canAccessBusiness, unauthorized, forbidden } from '@/lib/outreach/auth';

const STREAMABLE_TYPES = new Set(['schedule_gap']);

async function humanizeReason(raw: string): Promise<string> {
  try {
    const result = await generateText(
      `You are Naily, an AI assistant for nail salon owners. Rewrite this internal system message into a short, friendly 1-sentence explanation for a salon owner. No jargon, no technical details like timezone names or user IDs. Be helpful and suggest when to try again if relevant.\n\nSystem message: "${raw}"\n\nWrite ONLY the rewritten sentence — nothing else.`,
      { model: 'llama' as any, maxTokens: 80, temperature: 0.3 },
    );
    if (result.success && result.text) return result.text.trim();
  } catch { /* fall through */ }
  return raw;
}

export async function POST(request: NextRequest) {
  const auth = verifyIntelligenceAuth(request);
  if (!auth.authenticated) return unauthorized();

  const body = await request.json();
  const { task, businessId } = body as { task: any; businessId: number };

  if (!task || !businessId) {
    return Response.json({ error: 'task and businessId are required' }, { status: 400 });
  }

  if (!canAccessBusiness(auth, businessId)) return forbidden();

  if (!STREAMABLE_TYPES.has(task.type)) {
    const nailyTask = {
      id: task.id, type: task.type, title: task.title,
      urgency: task.urgency, details: task.details,
      suggestedAction: task.suggestedAction, data: task.data,
    };
    const decision: DecisionResult = await decideActions(nailyTask, businessId);
    const reason = decision.reason ? await humanizeReason(decision.reason) : undefined;
    return Response.json({ actionPlan: decision.plan, planReason: reason });
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send: SSEWriter = (event, data) => {
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch { /* stream may be closed */ }
      };

      try {
        // Dedup check (fast)
        const entityId = `${task.data?.techId}:${task.data?.date}:${task.data?.gapStart}`;
        const fp = generateFingerprint(task.type, entityId, task.data?.date || '');
        if (await isAlreadyActioned(fp)) {
          send('check', { ok: false, reason: 'Already processed — refresh to see updated tasks.' });
          send('done', {});
          controller.close();
          return;
        }

        const nailyTask = {
          id: task.id, type: task.type, title: task.title,
          urgency: task.urgency, details: task.details,
          suggestedAction: task.suggestedAction, data: task.data,
        };

        // Phase 1 — fast check
        const check = await checkGapRecovery(nailyTask, businessId);

        if (!check.ok) {
          const friendly = await humanizeReason(check.reason || 'No matching clients found.');
          send('check', { ok: false, reason: friendly });
          send('done', {});
          controller.close();
          return;
        }

        send('check', {
          ok: true,
          eligibleCount: check.eligible.length,
          totalCandidates: check.allCandidatesCount,
          clients: check.eligible.slice(0, 5).map(c => ({
            name: c.name, score: c.score, lastService: c.lastServiceName,
          })),
        });

        // Phase 2 — slow LLM work (streamed)
        const result = await buildGapPlan(nailyTask, businessId, check, send);

        if (result.plan) {
          result.plan.fingerprint = fp;
          result.plan.taskId = task.id;
          result.plan.taskType = task.type;
          if (!result.plan.expiresAt) {
            const expiry = new Date();
            expiry.setSeconds(expiry.getSeconds() + getTTLForTaskType(task.type));
            result.plan.expiresAt = expiry.toISOString();
          }
          send('plan', { actionPlan: result.plan });
        } else {
          const friendly = await humanizeReason(result.reason || 'Plan generation failed.');
          send('check', { ok: false, reason: friendly });
        }

        send('done', {});
      } catch (err: any) {
        console.error('[Tasks:Plan] SSE error:', err);
        send('error', { message: err.message || 'Internal error' });
      }

      try { controller.close(); } catch { /* already closed */ }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    },
  });
}
