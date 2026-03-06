/**
 * POST /api/sms/inbound
 *
 * Twilio inbound webhook — receives SMS replies on any Twilio number.
 *
 * Routes by the `To` phone number:
 *   - NAILY_OUTREACH_PHONE → Naily Pro outreach handler
 *   - Everything else       → existing SmartReview handler
 *
 * Configure in Twilio console:
 *   Phone Number → "A MESSAGE COMES IN" → Webhook → POST https://{domain}/api/sms/inbound
 */

import { NextRequest } from 'next/server';
import { PrismaClient } from '@prisma/client';
import { env } from '@/lib/(atoms)/config/env';
import { redis } from '@/lib/(atoms)/cache/redis';
import {
  getBookingByPhone,
  getSmartReviewState,
  updatePhase,
} from '@/lib/(molecules)/intelligence/decision/smartreview-state';
import { sendBusinessSMS } from '@/lib/(atoms)/sms/sms-api-client';
import { incrementDailySMS } from '@/lib/(molecules)/intelligence/decision/guardrails';
import * as tpl from '@/lib/(molecules)/intelligence/smartreview-templates';
import { handleOutreachInbound } from '@/lib/outreach/handler';

const LOG = '[SMS:Inbound]';
const prisma = new PrismaClient();

function isNailyOutreachNumber(toNumber: string): boolean {
  const outreachPhone = env.nailyOutreach.phone;
  if (!outreachPhone) return false;
  const normalize = (p: string) => p.replace(/\D/g, '');
  return normalize(toNumber) === normalize(outreachPhone);
}

export async function POST(request: NextRequest) {
  let body: Record<string, string>;
  try {
    const formData = await request.formData();
    body = Object.fromEntries(formData.entries()) as Record<string, string>;
  } catch {
    try {
      body = await request.json();
    } catch {
      return twimlEmpty();
    }
  }

  const from = body.From || body.from || '';
  const to = body.To || body.to || '';
  const rawBody = body.Body || body.body || '';
  const messageSid = body.MessageSid || body.messageSid || '';

  if (!from || !rawBody) {
    return twimlEmpty();
  }

  console.log(`${LOG} Inbound from=${from} to=${to} body="${rawBody.slice(0, 100)}" sid=${messageSid}`);

  // Twilio retries webhooks if we don't respond within ~15s.
  // Deduplicate by SID so the same message is never processed twice.
  if (messageSid) {
    const dedupKey = `sms:dedup:${messageSid}`;
    const isNew = await redis.set(dedupKey, '1', 'EX', 300, 'NX');
    if (!isNew) {
      console.log(`${LOG} Duplicate SID ${messageSid} — skipping`);
      return twimlEmpty();
    }
  }

  try {
    if (isNailyOutreachNumber(to)) {
      await handleOutreachInbound(from, rawBody.trim(), messageSid);
    } else {
      await handleSmartReviewInbound(from, rawBody.trim(), messageSid);
    }
  } catch (err: any) {
    console.error(`${LOG} Handler error:`, err.message);
  }

  return twimlEmpty();
}

// ── SmartReview handler (original logic) ────────────────────

async function handleSmartReviewInbound(
  phone: string,
  rawText: string,
  messageSid: string,
): Promise<void> {
  const bookingId = await getBookingByPhone(phone);
  if (!bookingId) {
    console.log(`${LOG} No active flywheel for phone=${phone}`);
    return;
  }

  const state = await getSmartReviewState(bookingId);
  if (!state) {
    console.log(`${LOG} State missing for booking=${bookingId}`);
    return;
  }

  if (state.phase !== 'outreach_sent' && state.phase !== 'awaiting_response') {
    console.log(`${LOG} Ignoring reply for booking=${bookingId} — phase=${state.phase}`);
    return;
  }

  const intent = classifyReply(rawText);
  const salonId = Number(state.salonId);
  const userId = Number(state.userId);
  const vars: tpl.TemplateVars = {
    firstName: state.clientFirstName || 'there',
    salonBrand: state.salonBrand || 'the salon',
    serviceName: state.serviceName || 'your service',
    techName: state.techName || undefined,
  };

  switch (intent) {
    case 'yes': {
      // Save consent
      const consentId = await saveConsent(salonId, Number(state.clientId), true, messageSid);

      // Transition to consented — cron picks up the rest
      await updatePhase(bookingId, 'consented', {
        scheduledFor: String(Date.now()),
        consentId,
      });

      console.log(`${LOG} SMARTREVIEW_CONSENT_SAVED booking=${bookingId} granted=true`);
      break;
    }

    case 'no': {
      await saveConsent(salonId, Number(state.clientId), false, messageSid);

      // Send decline reply
      const declineText = tpl.consentNo(vars);
      await sendBusinessSMS(salonId, declineText, userId);
      await incrementDailySMS(salonId);

      await updatePhase(bookingId, 'declined', {
        scheduledFor: String(Date.now()),
      });

      console.log(`${LOG} SMARTREVIEW_CONSENT_SAVED booking=${bookingId} granted=false`);
      break;
    }

    case 'tell_me_more': {
      const infoText = tpl.tellMeMore(vars);
      await sendBusinessSMS(salonId, infoText, userId);
      await incrementDailySMS(salonId);
      console.log(`${LOG} TELL_ME_MORE sent for booking=${bookingId}`);
      break;
    }

    default:
      console.log(`${LOG} Unrecognized reply for booking=${bookingId}: "${rawText.slice(0, 50)}"`);
  }
}

// ── Reply classification ───────────────────────────────────

type ReplyIntent = 'yes' | 'no' | 'tell_me_more' | 'unknown';

function classifyReply(text: string): ReplyIntent {
  const normalized = text.toUpperCase().trim();

  if (/^(YES|Y|YEP|YEAH|YA|SURE|OK|OKAY|ABSOLUTELY|OF COURSE|GO AHEAD)$/i.test(normalized)) {
    return 'yes';
  }
  if (/^(NO|N|NAH|NOPE|NO THANKS|NO THANK YOU|PASS)$/i.test(normalized)) {
    return 'no';
  }
  if (/TELL ME MORE|MORE INFO|WHAT DO YOU MEAN|EXPLAIN|HOW|DETAILS/i.test(normalized)) {
    return 'tell_me_more';
  }

  return 'unknown';
}

// ── Consent persistence ────────────────────────────────────

async function saveConsent(
  salonId: number,
  clientId: number,
  granted: boolean,
  messageSid: string,
): Promise<string> {
  const record = await prisma.clientConsent.upsert({
    where: {
      salonId_clientId_consentType: {
        salonId,
        clientId,
        consentType: 'marketing_name_service',
      },
    },
    update: {
      granted,
      sourceMessageSid: messageSid,
    },
    create: {
      salonId,
      clientId,
      consentType: 'marketing_name_service',
      granted,
      channel: 'sms',
      sourceMessageSid: messageSid,
    },
  });

  return record.id;
}

// ── TwiML response ─────────────────────────────────────────

function twimlEmpty(): Response {
  return new Response(
    '<?xml version="1.0" encoding="UTF-8"?><Response></Response>',
    {
      status: 200,
      headers: { 'Content-Type': 'text/xml' },
    },
  );
}
