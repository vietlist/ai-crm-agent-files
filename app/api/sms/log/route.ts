/**
 * GET /api/sms/log?direction=inbound&limit=50
 *
 * Fetches recent SMS messages for the Naily outreach number from Twilio.
 * Useful for checking OTP codes, inbound replies, and delivery status.
 *
 * Query params:
 *   direction  — "inbound" | "outbound" | "all" (default: "all")
 *   limit      — 1–200 (default: 50)
 *   phone      — filter by the other party's phone (optional)
 *
 * Auth: same intelligence auth (CRON_SECRET / S2S JWT / Naily Pro token).
 */

import { NextRequest, NextResponse } from 'next/server';
import Twilio from 'twilio';
import { env } from '@/lib/(atoms)/config/env';
import { verifyIntelligenceAuth, unauthorized } from '@/lib/outreach/auth';

const ACCOUNT_SID = env.twilio.accountSid || '';
const AUTH_TOKEN = env.twilio.authToken || '';

function getTwilioClient() {
  const { accountSid, authToken, apiKey, apiSecret } = env.twilio;
  if (!accountSid) throw new Error('TWILIO_ACCOUNT_SID not set');
  if (apiKey && apiSecret) return Twilio(apiKey, apiSecret, { accountSid });
  if (authToken) return Twilio(accountSid, authToken);
  throw new Error('Twilio auth not configured');
}

export async function GET(req: NextRequest) {
  const auth = verifyIntelligenceAuth(req);
  if (!auth.authenticated) return unauthorized();

  const params = req.nextUrl.searchParams;
  const direction = params.get('direction') || 'all';
  const limit = Math.min(Math.max(Number(params.get('limit')) || 50, 1), 200);
  const phoneFilter = params.get('phone') || undefined;

  const outreachPhone = env.nailyOutreach.phone;
  if (!outreachPhone) {
    return NextResponse.json({ error: 'NAILY_OUTREACH_PHONE not configured' }, { status: 500 });
  }

  try {
    const client = getTwilioClient();
    const results: any[] = [];

    if (direction === 'inbound' || direction === 'all') {
      const opts: any = { to: outreachPhone, pageSize: limit };
      if (phoneFilter) opts.from = phoneFilter;
      const inbound = await client.messages.list(opts);
      results.push(...inbound.map((m) => ({
        sid: m.sid,
        direction: 'inbound',
        from: m.from,
        to: m.to,
        body: m.body,
        status: m.status,
        dateSent: m.dateSent?.toISOString() ?? null,
        dateCreated: m.dateCreated?.toISOString() ?? null,
      })));
    }

    if (direction === 'outbound' || direction === 'all') {
      const opts: any = { from: outreachPhone, pageSize: limit };
      if (phoneFilter) opts.to = phoneFilter;
      const outbound = await client.messages.list(opts);
      results.push(...outbound.map((m) => ({
        sid: m.sid,
        direction: 'outbound',
        from: m.from,
        to: m.to,
        body: m.body,
        status: m.status,
        dateSent: m.dateSent?.toISOString() ?? null,
        dateCreated: m.dateCreated?.toISOString() ?? null,
      })));
    }

    results.sort((a, b) => {
      const da = a.dateSent || a.dateCreated || '';
      const db = b.dateSent || b.dateCreated || '';
      return db.localeCompare(da);
    });

    return NextResponse.json({
      phone: outreachPhone,
      direction,
      count: results.length,
      messages: results.slice(0, limit),
    });
  } catch (err: any) {
    console.error('[SMS:Log] Error:', err.message);
    return NextResponse.json({ error: err.message || 'Twilio API error' }, { status: 500 });
  }
}
