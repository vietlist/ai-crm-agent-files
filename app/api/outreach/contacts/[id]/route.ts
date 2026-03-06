/**
 * GET    /api/outreach/contacts/:id  — Get single contact with message history
 * PUT    /api/outreach/contacts/:id  — Edit contact fields
 * DELETE /api/outreach/contacts/:id  — Remove contact (keeps User, deletes Conversation)
 *
 * :id = conversationId
 * S2S auth required.
 */

import { NextRequest, NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { db } from '@/lib/(atoms)/db/prisma';
import { redisUtils } from '@/lib/(atoms)/cache/redis';
import { verifyS2SAuth, unauthorized } from '@/lib/outreach/auth';
import { outreachRedisKey, type OutreachLanguage, type OutreachStatus } from '@/lib/outreach/types';

const LOG = '[API:Outreach:Contact]';

type RouteContext = { params: Promise<{ id: string }> };

// ── GET — Single contact with history ───────────────────────

export async function GET(request: NextRequest, context: RouteContext) {
  if (!verifyS2SAuth(request)) return unauthorized();

  const { id } = await context.params;

  try {
    const conv = await db.conversation.findUnique({
      where: { id },
      include: {
        user: { select: { id: true, phone: true, name: true, email: true, metadata: true } },
        messages: { orderBy: { createdAt: 'asc' } },
      },
    });

    if (!conv || conv.product !== 'naily-outreach') {
      return NextResponse.json({ error: 'Contact not found' }, { status: 404 });
    }

    const meta = (conv.metadata ?? {}) as Record<string, unknown>;
    const userMeta = (conv.user.metadata ?? {}) as Record<string, unknown>;

    return NextResponse.json({
      userId: conv.user.id,
      conversationId: conv.id,
      phone: conv.user.phone,
      name: conv.user.name,
      email: conv.user.email,
      city: userMeta.city ?? null,
      state: userMeta.state ?? null,
      notes: userMeta.notes ?? null,
      language: meta.language ?? 'vi',
      status: meta.status ?? 'new',
      factfinderStep: meta.factfinderStep ?? 0,
      answers: meta.answers ?? {},
      createdAt: conv.createdAt.toISOString(),
      updatedAt: conv.updatedAt.toISOString(),
      messages: conv.messages.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        createdAt: m.createdAt.toISOString(),
      })),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`${LOG} GET error:`, msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

// ── PUT — Edit contact ──────────────────────────────────────

interface EditBody {
  name?: string;
  language?: OutreachLanguage;
  status?: OutreachStatus;
  notes?: string;
  email?: string;
  city?: string;
  state?: string;
}

export async function PUT(request: NextRequest, context: RouteContext) {
  if (!verifyS2SAuth(request)) return unauthorized();

  const { id } = await context.params;

  let body: EditBody;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  try {
    const conv = await db.conversation.findUnique({
      where: { id },
      include: { user: { select: { id: true, phone: true } } },
    });

    if (!conv || conv.product !== 'naily-outreach') {
      return NextResponse.json({ error: 'Contact not found' }, { status: 404 });
    }

    const existingMeta = (conv.metadata ?? {}) as Record<string, unknown>;

    // Update conversation metadata
    const updatedMeta = { ...existingMeta };
    if (body.language !== undefined) updatedMeta.language = body.language;
    if (body.status !== undefined) updatedMeta.status = body.status;

    await db.conversation.update({
      where: { id },
      data: {
        metadata: updatedMeta as Prisma.InputJsonValue,
        status: body.status === 'completed' ? 'completed' : conv.status,
      },
    });

    // Update user fields
    const userUpdate: Record<string, unknown> = {};
    if (body.name !== undefined) userUpdate.name = body.name;
    if (body.email !== undefined) userUpdate.email = body.email;

    if (body.city !== undefined || body.state !== undefined || body.notes !== undefined) {
      const existingUserMeta = await db.user.findUnique({
        where: { id: conv.user.id },
        select: { metadata: true },
      });
      const userMeta = (existingUserMeta?.metadata ?? {}) as Record<string, unknown>;
      if (body.city !== undefined) userMeta.city = body.city;
      if (body.state !== undefined) userMeta.state = body.state;
      if (body.notes !== undefined) userMeta.notes = body.notes;
      userUpdate.metadata = userMeta;
    }

    if (Object.keys(userUpdate).length > 0) {
      await db.user.update({ where: { id: conv.user.id }, data: userUpdate });
    }

    // Invalidate Redis cache
    if (conv.user.phone) {
      await redisUtils.del(outreachRedisKey(conv.user.phone));
    }

    console.log(`${LOG} Updated contact conv=${id}`);
    return NextResponse.json({ success: true, conversationId: id });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`${LOG} PUT error:`, msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

// ── DELETE — Remove contact ─────────────────────────────────

export async function DELETE(request: NextRequest, context: RouteContext) {
  if (!verifyS2SAuth(request)) return unauthorized();

  const { id } = await context.params;

  try {
    const conv = await db.conversation.findUnique({
      where: { id },
      include: { user: { select: { phone: true } } },
    });

    if (!conv || conv.product !== 'naily-outreach') {
      return NextResponse.json({ error: 'Contact not found' }, { status: 404 });
    }

    // Cascade deletes messages
    await db.conversation.delete({ where: { id } });

    // Invalidate Redis cache
    if (conv.user.phone) {
      await redisUtils.del(outreachRedisKey(conv.user.phone));
    }

    console.log(`${LOG} Deleted contact conv=${id}`);
    return NextResponse.json({ success: true, deleted: id });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`${LOG} DELETE error:`, msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
