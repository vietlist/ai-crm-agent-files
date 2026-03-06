/**
 * GET  /api/outreach/chat?vietlistUserId=305  — Conversation history
 * GET  /api/outreach/chat?businessId=142      — Same, alternate key
 * POST /api/outreach/chat                     — Send message from App HUB
 *
 * S2S auth required (JWT or CRON_SECRET).
 *
 * GET returns the full message history for the owner's outreach conversation.
 * POST accepts a message from the App HUB, runs the reactive Sonnet pipeline,
 * persists both the user message and Naily's reply, and returns the reply.
 * This gives the App HUB chat the same brain and memory as the SMS channel.
 */

import { NextRequest, NextResponse } from 'next/server';
import { generateText } from '@/lib/(atoms)/ai/bedrock';
import { db } from '@/lib/(atoms)/db/prisma';
import { verifyS2SAuth, unauthorized } from '@/lib/outreach/auth';
import type { OutreachLanguage, SalonProfile } from '@/lib/outreach/types';

const LOG = '[API:Outreach:Chat]';

// ── Shared: resolve conversation by vietlistUserId or businessId ──

interface ConvMeta {
  status?: string;
  language?: string;
  salonProfile?: SalonProfile;
  businessId?: number;
  vietlistUserId?: number;
}

async function resolveConversation(params: URLSearchParams | { vietlistUserId?: number; businessId?: number }) {
  let vietlistUserId: number | undefined;
  let businessId: number | undefined;

  if (params instanceof URLSearchParams) {
    const vuid = params.get('vietlistUserId');
    const bid = params.get('businessId');
    if (vuid) vietlistUserId = parseInt(vuid, 10);
    if (bid) businessId = parseInt(bid, 10);
  } else {
    vietlistUserId = params.vietlistUserId;
    businessId = params.businessId;
  }

  if (!vietlistUserId && !businessId) return null;

  // Find conversation by metadata match
  const conversations = await db.conversation.findMany({
    where: { product: 'naily-outreach' },
    orderBy: { updatedAt: 'desc' },
    take: 50,
  });

  for (const conv of conversations) {
    const meta = (conv.metadata ?? {}) as ConvMeta;
    if (vietlistUserId && meta.vietlistUserId === vietlistUserId) return conv;
    if (businessId && meta.businessId === businessId) return conv;
  }

  return null;
}

// ── GET: Conversation history ─────────────────────────────────

export async function GET(request: NextRequest) {
  if (!verifyS2SAuth(request)) return unauthorized();

  const conv = await resolveConversation(request.nextUrl.searchParams);
  if (!conv) {
    return NextResponse.json(
      { success: false, error: 'Conversation not found for given vietlistUserId or businessId' },
      { status: 404 },
    );
  }

  const meta = (conv.metadata ?? {}) as ConvMeta;

  const messages = await db.message.findMany({
    where: { conversationId: conv.id },
    orderBy: { createdAt: 'asc' },
    select: {
      role: true,
      content: true,
      createdAt: true,
      metadata: true,
    },
  });

  const user = await db.user.findFirst({
    where: { id: conv.userId },
    select: { phone: true, name: true },
  });

  console.log(`${LOG} GET history: conv=${conv.id} messages=${messages.length}`);

  return NextResponse.json({
    success: true,
    data: {
      conversationId: conv.id,
      phone: user?.phone ?? null,
      name: user?.name ?? null,
      language: meta.language ?? 'en',
      status: meta.status ?? 'unknown',
      businessId: meta.businessId ?? null,
      vietlistUserId: meta.vietlistUserId ?? null,
      salonProfile: meta.salonProfile ?? null,
      messages: messages.map((m) => ({
        role: m.role,
        content: m.content,
        at: m.createdAt.toISOString(),
        channel: (() => {
          const md = m.metadata as Record<string, unknown> | null;
          if (md?.type === 'magic_link') return 'system';
          if (md?.channel === 'app_hub') return 'app_hub';
          return 'sms';
        })(),
      })),
    },
  });
}

// ── POST: Send message from App HUB ──────────────────────────

const LANG_RULES: Record<string, string> = {
  vi: 'Write ENTIRELY in Vietnamese (tiếng Việt). Use natural salon-industry Vietnamese, not formal/textbook.',
  en: 'Write in natural, conversational English.',
  es: 'Write in natural, conversational Spanish.',
};

export async function POST(request: NextRequest) {
  if (!verifyS2SAuth(request)) return unauthorized();

  let body: { vietlistUserId?: number; businessId?: number; message?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, error: 'Invalid JSON body' }, { status: 400 });
  }

  if (!body.message || !body.message.trim()) {
    return NextResponse.json({ success: false, error: 'message is required' }, { status: 400 });
  }

  if (!body.vietlistUserId && !body.businessId) {
    return NextResponse.json(
      { success: false, error: 'vietlistUserId or businessId is required' },
      { status: 400 },
    );
  }

  const conv = await resolveConversation(body);
  if (!conv) {
    return NextResponse.json(
      { success: false, error: 'Conversation not found' },
      { status: 404 },
    );
  }

  const meta = (conv.metadata ?? {}) as ConvMeta;
  const language = (meta.language as OutreachLanguage) || 'en';
  const message = body.message.trim();

  // Load recent history for context
  const recentMessages = await db.message.findMany({
    where: { conversationId: conv.id },
    orderBy: { createdAt: 'desc' },
    take: 10,
    select: { role: true, content: true },
  });
  const historyContext = recentMessages
    .reverse()
    .map((m) => `${m.role === 'user' ? 'Owner' : 'Naily'}: ${m.content}`)
    .join('\n');

  // Persist user message
  await db.message.create({
    data: {
      conversationId: conv.id,
      role: 'user',
      content: message,
      metadata: { channel: 'app_hub' },
    },
  });

  // Generate Naily's reply
  const langRules = LANG_RULES[language] ?? LANG_RULES.en;

  const result = await generateText(
    `Recent conversation:\n${historyContext}\n\nOwner (via App): "${message}"`,
    {
      model: 'sonnet',
      temperature: 0.3,
      maxTokens: 200,
      systemPrompt: `You are Naily, a calm salon operations assistant. The owner accepted the Naily experience and is now chatting from the App HUB.

CONTEXT:
- Their salon setup is being prepared
- You do NOT sell, pitch, or list features unless they specifically ask
- Answer questions briefly, factually, warmly
- If they ask what's next, explain one small thing they can do (like connecting Google Business)
- If they just chat, reply warmly in 1-2 sentences

RULES:
- Keep responses under 300 characters (this is chat, not email)
- Be calm, present, not pushy
- NO feature dumps or onboarding checklists
- NEVER use: trial, free trial, demo, test
- You can ask ONE clarifying question if needed, but prefer statements

${langRules}

Output ONLY Naily's reply.`,
    },
  );

  let reply: string;
  if (result.success && result.text) {
    reply = result.text.trim();
  } else {
    reply = language === 'vi'
      ? 'Naily đã ghi nhận. Mình sẽ hỗ trợ anh/chị sớm nhé.'
      : 'Got it. I\'ll follow up with you shortly.';
  }

  // Persist Naily's reply
  await db.message.create({
    data: {
      conversationId: conv.id,
      role: 'assistant',
      content: reply,
      metadata: { channel: 'app_hub' },
    },
  });

  // Update conversation timestamp
  await db.conversation.update({
    where: { id: conv.id },
    data: { updatedAt: new Date() },
  });

  console.log(`${LOG} POST chat: conv=${conv.id} reply=${reply.length}ch`);

  return NextResponse.json({
    success: true,
    data: {
      conversationId: conv.id,
      reply,
      replyAt: new Date().toISOString(),
    },
  });
}
