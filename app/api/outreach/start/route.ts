/**
 * POST /api/outreach/start
 *
 * Admin-triggered outreach: sends the first consent SMS from the Naily
 * outreach number. If the contact was pre-created via /contacts POST
 * (status='new'), we reuse it. Otherwise we create a fresh lead.
 *
 * Body: { phone: string, name?: string, language?: 'vi' | 'en' | 'es' }
 * Returns: { userId, conversationId, status }
 *
 * S2S auth required (JWT or CRON_SECRET).
 */

import { NextRequest, NextResponse } from 'next/server';
import {
  createOutreachLead,
  loadOutreachState,
  saveOutreachState,
} from '@/lib/outreach/state-manager';
import { sendOutreachSMS } from '@/lib/outreach/sender';
import { verifyS2SAuth, unauthorized, normalizePhone } from '@/lib/outreach/auth';
import type { OutreachLanguage } from '@/lib/outreach/types';

const LOG = '[API:Outreach:Start]';

const CONSENT_MESSAGE: Record<OutreachLanguage, string> = {
  vi: 'Chào anh/chị, Naily đây. Naily giúp chủ tiệm nails giảm sót khách, quản lý giờ cao điểm tốt hơn, và giữ tiệm luôn hiện diện online. Anh/chị cho Naily hỏi nhanh một câu được không ạ?',
  en: "Hi, I'm Naily. I help salon owners recover missed bookings, manage busy hours better, and keep their salon visible online. Can I ask you something quick?",
  es: 'Hola, soy Naily. Ayudo a dueños de salones a recuperar citas perdidas, manejar horas ocupadas y mantener su salón visible online. ¿Puedo hacerte una pregunta rápida?',
};

export async function POST(request: NextRequest) {
  if (!verifyS2SAuth(request)) return unauthorized();

  let payload: { phone?: string; name?: string; language?: OutreachLanguage };
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  if (!payload.phone) {
    return NextResponse.json({ error: 'phone is required' }, { status: 400 });
  }

  const phone = normalizePhone(payload.phone);
  if (!phone) {
    return NextResponse.json({ error: 'Invalid phone number format' }, { status: 400 });
  }

  const language: OutreachLanguage = payload.language ?? 'vi';

  const existing = await loadOutreachState(phone);

  // Already mid-conversation — reject
  if (existing && existing.status !== 'new' && existing.status !== 'paused' && existing.status !== 'completed') {
    return NextResponse.json(
      {
        error: 'Outreach already active for this phone',
        userId: existing.userId,
        conversationId: existing.conversationId,
        status: existing.status,
      },
      { status: 409 },
    );
  }

  try {
    // Reuse pre-created contact (status='new') or create fresh
    const state = existing && existing.status === 'new'
      ? existing
      : await createOutreachLead(phone, { name: payload.name, language });

    const { state: updated, result } = await sendOutreachSMS(state, CONSENT_MESSAGE[state.language || language]);

    if (!result.success) {
      console.error(`${LOG} SMS send failed for ${phone.slice(-4)}:`, result.message);
      return NextResponse.json(
        {
          error: 'Failed to send initial SMS',
          detail: result.message,
          userId: state.userId,
          conversationId: state.conversationId,
        },
        { status: 502 },
      );
    }

    await saveOutreachState({ ...updated, status: 'awaiting_consent' });

    console.log(`${LOG} Outreach started for ${phone.slice(-4)} → conv=${state.conversationId}`);

    return NextResponse.json({
      userId: state.userId,
      conversationId: state.conversationId,
      status: 'awaiting_consent',
      messageSid: result.messageSid,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`${LOG} Error:`, msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
