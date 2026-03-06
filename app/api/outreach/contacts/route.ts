/**
 * GET  /api/outreach/contacts  — List contacts with cursor pagination
 * POST /api/outreach/contacts  — Add a single contact (no SMS sent)
 *
 * S2S auth required (JWT or CRON_SECRET).
 */

import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/(atoms)/db/prisma';
import { verifyS2SAuth, unauthorized, normalizePhone } from '@/lib/outreach/auth';
import { createOutreachLead, loadOutreachState } from '@/lib/outreach/state-manager';
import type { OutreachLanguage, OutreachStatus } from '@/lib/outreach/types';

const LOG = '[API:Outreach:Contacts]';
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

// ── GET — Paginated list ────────────────────────────────────

export async function GET(request: NextRequest) {
  if (!verifyS2SAuth(request)) return unauthorized();

  const url = request.nextUrl;
  const cursor = url.searchParams.get('cursor') || undefined;
  const status = url.searchParams.get('status') as OutreachStatus | null;
  const language = url.searchParams.get('language') as OutreachLanguage | null;
  const limit = Math.min(
    Math.max(parseInt(url.searchParams.get('limit') || '', 10) || DEFAULT_LIMIT, 1),
    MAX_LIMIT,
  );

  try {
    // Build where clause
    const where: Record<string, unknown> = { product: 'naily-outreach' };

    if (status) {
      where.metadata = { path: ['status'], equals: status };
    }
    if (language) {
      where.metadata = {
        ...(where.metadata as Record<string, unknown> | undefined),
        path: ['language'],
        equals: language,
      };
    }

    // For combined status + language filter, use raw JSON filtering
    const metadataFilters: Record<string, unknown>[] = [];
    if (status) {
      metadataFilters.push({ metadata: { path: ['status'], equals: status } });
    }
    if (language) {
      metadataFilters.push({ metadata: { path: ['language'], equals: language } });
    }

    const finalWhere = metadataFilters.length > 0
      ? { product: 'naily-outreach' as const, AND: metadataFilters }
      : { product: 'naily-outreach' as const };

    const [conversations, total] = await Promise.all([
      db.conversation.findMany({
        where: finalWhere,
        include: { user: { select: { id: true, phone: true, name: true, email: true } } },
        orderBy: { createdAt: 'desc' },
        take: limit + 1, // fetch one extra to determine nextCursor
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      }),
      db.conversation.count({ where: finalWhere }),
    ]);

    const hasMore = conversations.length > limit;
    const items = hasMore ? conversations.slice(0, limit) : conversations;
    const nextCursor = hasMore ? items[items.length - 1].id : null;

    const contacts = items.map((conv) => {
      const meta = (conv.metadata ?? {}) as Record<string, unknown>;
      return {
        userId: conv.user.id,
        conversationId: conv.id,
        phone: conv.user.phone,
        name: conv.user.name,
        email: conv.user.email,
        language: meta.language ?? 'vi',
        status: meta.status ?? 'new',
        factfinderStep: meta.factfinderStep ?? 0,
        answers: meta.answers ?? {},
        createdAt: conv.createdAt.toISOString(),
        updatedAt: conv.updatedAt.toISOString(),
      };
    });

    return NextResponse.json({ contacts, nextCursor, total });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`${LOG} List error:`, msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

// ── POST — Add single contact ───────────────────────────────

interface AddContactBody {
  phone?: string;
  name?: string;
  language?: OutreachLanguage;
  email?: string;
  city?: string;
  state?: string;
  notes?: string;
}

export async function POST(request: NextRequest) {
  if (!verifyS2SAuth(request)) return unauthorized();

  let body: AddContactBody;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  if (!body.phone) {
    return NextResponse.json({ error: 'phone is required' }, { status: 400 });
  }

  const phone = normalizePhone(body.phone);
  if (!phone) {
    return NextResponse.json({ error: 'Invalid phone number format' }, { status: 400 });
  }

  // Duplicate check
  const existing = await loadOutreachState(phone);
  if (existing) {
    return NextResponse.json(
      {
        error: 'Contact already exists',
        userId: existing.userId,
        conversationId: existing.conversationId,
        status: existing.status,
      },
      { status: 409 },
    );
  }

  try {
    const state = await createOutreachLead(phone, {
      name: body.name,
      language: body.language,
      initialStatus: 'new',
    });

    // Store extra fields (email, city, state, notes) in user metadata
    if (body.email || body.city || body.state || body.notes) {
      await db.user.update({
        where: { id: state.userId },
        data: {
          email: body.email || undefined,
          metadata: {
            city: body.city,
            state: body.state,
            notes: body.notes,
          },
        },
      });
    }

    console.log(`${LOG} Contact added: ${phone.slice(-4)} → conv=${state.conversationId}`);

    return NextResponse.json({
      userId: state.userId,
      conversationId: state.conversationId,
      phone,
      name: body.name ?? null,
      status: 'new',
    }, { status: 201 });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`${LOG} Add error:`, msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
