import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/(atoms)/db/prisma';
import { runFactFinderPipeline } from '@/lib/fact-finder/pipeline';
import type { Product } from '@/lib/types/chat';
import type { Prisma } from '@prisma/client';

const SESSION_COOKIE = 'naily-uid';
const COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

interface FactFinderTestRequest {
  message: string;
  conversationId?: string;
  language?: string;
  product?: Product;
  selectedChips?: Array<{ label: string; painCodes: string[] }>;
  confirmedPainCodes?: string[];
}

function generateId(prefix: string): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${ts}${rand}`;
}

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

async function resolveUser(cookieUid: string | undefined, product: Product) {
  if (cookieUid) {
    const existing = await db.user.findFirst({ where: { id: cookieUid } });
    if (existing) return existing;
  }

  return db.user.create({
    data: {
      id: generateId('usr'),
      lifecycleStage: 'anonymous',
      productContext: product,
    },
  });
}

async function resolveConversation(
  conversationId: string | undefined,
  userId: string,
  product: Product,
) {
  if (conversationId) {
    const existing = await db.conversation.findFirst({
      where: { id: conversationId, userId },
    });
    if (existing) return existing;
  }

  return db.conversation.create({
    data: {
      id: generateId('conv'),
      userId,
      product,
      title: 'Fact Finder Test',
      status: 'active',
    },
  });
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as FactFinderTestRequest;
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (!message) {
      return Response.json({ error: 'Message is required' }, { status: 400 });
    }

    const validProducts: Product[] = ['smart-salon', 'prof', 'chefy', 'nova'];
    const product = validProducts.includes(body.product ?? 'smart-salon')
      ? (body.product as Product)
      : 'smart-salon';

    const cookieUid = request.cookies.get(SESSION_COOKIE)?.value;
    const user = await resolveUser(cookieUid, product);
    const conversation = await resolveConversation(body.conversationId, user.id, product);

    const selectedChips = body.selectedChips?.length
      ? body.selectedChips
      : (body.confirmedPainCodes ?? []).length
        ? [{ label: 'selected pains', painCodes: body.confirmedPainCodes ?? [] }]
        : [];

    const userMessage = await db.message.create({
      data: {
        id: generateId('msg'),
        conversationId: conversation.id,
        role: 'user',
        content: message,
        tokenCount: estimateTokens(message),
        metadata: {
          source: 'fact-finder-test',
          selectedChips,
        },
      },
    });

    const pipelineResult = await runFactFinderPipeline({
      conversationId: conversation.id,
      userMessage: message,
      selectedChips,
      language: body.language,
    });

    const assistantMessage = await db.message.create({
      data: {
        id: generateId('msg'),
        conversationId: conversation.id,
        role: 'assistant',
        content: pipelineResult.message,
        tokenCount: estimateTokens(pipelineResult.message),
        metadata: {
          source: 'fact-finder-test',
          debug: JSON.parse(JSON.stringify(pipelineResult.debug)) as Prisma.InputJsonValue,
          linkedUserMessageId: userMessage.id,
        },
      },
    });

    await db.conversation.update({
      where: { id: conversation.id },
      data: {
        updatedAt: new Date(),
      },
    });

    const trialAccepted =
      pipelineResult.debug.stageTransition?.reason === 'trial_accepted' ||
      (pipelineResult.debug.stage === 'TRIAL_INVITE' &&
        pipelineResult.debug.stageTransition?.to === 'TRIAL_INVITE');

    const isAcceptanceLock =
      pipelineResult.debug.responseContext?.questionToAsk === 'ACCEPTANCE_LOCK_FIRST' ||
      pipelineResult.debug.responseContext?.questionToAsk === 'ACCEPTANCE_LOCK_FOLLOWUP';

    const phoneMatch = isAcceptanceLock || pipelineResult.debug.stage === 'TRIAL_INVITE'
      ? message.match(/(?:\+?1[-.\s]?)?\(?(\d{3})\)?[-.\s]?(\d{3})[-.\s]?(\d{4})/)
      : null;
    const extractedPhone = phoneMatch ? `${phoneMatch[1]}${phoneMatch[2]}${phoneMatch[3]}` : null;

    let intent: Record<string, unknown> | undefined;

    if (extractedPhone) {
      intent = {
        type: 'otp_required',
        phone: extractedPhone,
        message: 'We sent a verification code to your phone. Enter it below to activate your trial.',
      };
    } else if (trialAccepted || isAcceptanceLock) {
      intent = {
        type: 'phone_required',
        message: 'Enter your phone number to get started.',
      };
    }

    const res = NextResponse.json({
      conversationId: conversation.id,
      messageId: assistantMessage.id,
      content: pipelineResult.message,
      chips: pipelineResult.chips,
      suggestionMode: pipelineResult.chipMode,
      debug: pipelineResult.debug,
      ...(intent && { intent }),
    });

    res.cookies.set(SESSION_COOKIE, user.id, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: COOKIE_MAX_AGE,
      secure: process.env.NODE_ENV === 'production',
    });

    return res;
  } catch (error) {
    console.error('[FactFinderTestAPI] Error:', error);
    return Response.json(
      { error: 'Internal server error' },
      { status: 500 },
    );
  }
}
