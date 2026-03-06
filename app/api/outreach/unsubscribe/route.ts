/**
 * GET /api/outreach/unsubscribe?token=XXX
 *
 * Unsubscribes a lead from all future outreach emails.
 *
 * Flow:
 *   1. Resolve token → leadId
 *   2. Also try direct DB lookup by magic_link_token
 *   3. Set unsubscribedAt = now()
 *   4. Cancel any pending drip emails
 *   5. Return a simple HTML confirmation page
 */

import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/(atoms)/db/prisma';
import { resolveTokenToLead } from '@/lib/outreach/campaign-sender';
import { cancelDripSequence } from '@/lib/outreach/trial-drip-service';

const LOG = '[Unsubscribe]';

export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get('token');
  if (!token) {
    return new NextResponse(renderPage('Missing token', false), {
      status: 400,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }

  try {
    // Try Redis first, then DB fallback
    let leadId: number | null = null;

    const mapping = await resolveTokenToLead(token);
    if (mapping) {
      leadId = mapping.leadId;
    } else {
      const lead = await db.lead.findFirst({
        where: { magicLinkToken: token },
        select: { id: true },
      });
      if (lead) leadId = lead.id;
    }

    if (!leadId) {
      return new NextResponse(renderPage('This link is invalid or has expired.', false), {
        status: 404,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }

    // Unsubscribe
    await db.lead.update({
      where: { id: leadId },
      data: { unsubscribedAt: new Date() },
    });

    // Cancel pending drips
    await cancelDripSequence(leadId).catch(() => {});

    console.log(`${LOG} Lead ${leadId} unsubscribed`);

    return new NextResponse(
      renderPage('You have been successfully unsubscribed. You will no longer receive emails from us.', true),
      { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
    );
  } catch (err: unknown) {
    console.error(`${LOG} Error:`, err);
    return new NextResponse(renderPage('Something went wrong. Please try again later.', false), {
      status: 500,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }
}

function renderPage(message: string, success: boolean): string {
  const icon = success ? '✓' : '✗';
  const color = success ? '#10b981' : '#ef4444';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${success ? 'Unsubscribed' : 'Error'}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #f8fafc; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; }
    .card { background: white; border-radius: 16px; padding: 48px; max-width: 420px; text-align: center; box-shadow: 0 4px 24px rgba(0,0,0,0.08); }
    .icon { font-size: 48px; width: 80px; height: 80px; border-radius: 50%; background: ${color}15; color: ${color}; display: flex; align-items: center; justify-content: center; margin: 0 auto 24px; }
    h1 { font-size: 20px; color: #1a1a2e; margin: 0 0 12px; }
    p { font-size: 15px; color: #6b7280; line-height: 1.6; margin: 0; }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">${icon}</div>
    <h1>${success ? 'Unsubscribed' : 'Oops'}</h1>
    <p>${message}</p>
  </div>
</body>
</html>`;
}
