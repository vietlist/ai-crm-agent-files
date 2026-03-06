/**
 * POST /api/intelligence — Business Intelligence Pipeline (SSE)
 *
 * Streaming endpoint that runs the 3-tier multi-model intelligence pipeline:
 *   Opus Director → Sonnet Manager → Llama Scouts
 *
 * Returns Server-Sent Events (SSE) so the frontend can display
 * every step of the agent pipeline in real-time (like Cursor's composer).
 *
 * Request body:
 *   { message: string, businessId: number, conversationHistory?: string[] }
 *
 * SSE events:
 *   data: { type: 'thinking', model: 'opus'|'sonnet'|'llama', content: '...', phase: '...' }
 *   data: { type: 'plan', tasks: [...] }
 *   data: { type: 'scout_dispatch', taskId: '...', ... }
 *   data: { type: 'query_execute', taskId: '...', ... }
 *   data: { type: 'query_result', taskId: '...', ... }
 *   data: { type: 'scout_complete', taskId: '...', finding: '...' }
 *   data: { type: 'manager_synthesis', content: '...', gapsFound: false }
 *   data: { type: 'director_review', content: '...' }
 *   data: { type: 'final_answer', content: '...', queriesExecuted: 5, modelsUsed: [...] }
 *   data: { type: 'error', message: '...', recoverable: true }
 */

import { NextRequest } from 'next/server';
import { createSharedContext } from '@/lib/(molecules)/intelligence/context';
import { runDirector } from '@/lib/(molecules)/intelligence/director';
import type { IntelligenceEvent } from '@/lib/(molecules)/intelligence/types';
import { verifyIntelligenceAuth, canAccessBusiness, unauthorized, forbidden } from '@/lib/outreach/auth';

// ============================================================================
// POST /api/intelligence
// ============================================================================

export async function POST(request: NextRequest) {
  try {
    const auth = verifyIntelligenceAuth(request);
    if (!auth.authenticated) return unauthorized();

    const body = await request.json();
    const { message, businessId, conversationHistory } = body as {
      message?: string;
      businessId?: number;
      conversationHistory?: string[];
    };

    // Validate inputs
    if (!message || typeof message !== 'string' || message.trim().length === 0) {
      return Response.json({ error: 'Message is required' }, { status: 400 });
    }
    if (!businessId || typeof businessId !== 'number' || businessId <= 0) {
      return Response.json({ error: 'A valid businessId is required' }, { status: 400 });
    }

    if (!canAccessBusiness(auth, businessId)) return forbidden();

    // Create the SSE stream
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        // Emit function: serializes an event and pushes it to the SSE stream
        const emit = (event: IntelligenceEvent) => {
          try {
            const data = `data: ${JSON.stringify(event)}\n\n`;
            controller.enqueue(encoder.encode(data));
          } catch {
            // Stream may have been closed by the client
          }
        };

        // Create shared context with the emitter
        const ctx = createSharedContext(
          message.trim(),
          businessId,
          conversationHistory || [],
          emit,
        );

        // Run the full pipeline
        runDirector(ctx)
          .then(() => {
            // Send the done signal and close the stream
            try {
              controller.enqueue(encoder.encode('data: [DONE]\n\n'));
              controller.close();
            } catch {
              // Stream already closed
            }
          })
          .catch((error) => {
            console.error('[Intelligence:API] Pipeline error:', error);
            const errorMsg = error instanceof Error ? error.message : String(error);
            try {
              emit({ type: 'error', message: errorMsg, recoverable: false });
              controller.enqueue(encoder.encode('data: [DONE]\n\n'));
              controller.close();
            } catch {
              // Stream already closed
            }
          });
      },
    });

    // Return the SSE response
    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    });
  } catch (error) {
    console.error('[Intelligence:API] Request error:', error);
    return Response.json(
      { error: 'Internal server error' },
      { status: 500 },
    );
  }
}
