/**
 * POST /api/email/inbound
 *
 * Webhook for parsed inbound email (SES Inbound, Mailgun, SendGrid, etc.).
 *
 * Auth: Bearer EMAIL_WEBHOOK_SECRET
 * Payload: { from, to, subject, bodyPlain, bodyHtml?, attachments: [{ url, filename?, contentType? }] }
 */

import { NextRequest } from 'next/server';
import { handleInboundEmail } from '@/lib/menu-import/inbound-handler';

const EMAIL_WEBHOOK_SECRET = process.env.EMAIL_WEBHOOK_SECRET || '';

export async function POST(request: NextRequest) {
  const authHeader = request.headers.get('authorization');
  const token = authHeader?.replace(/^Bearer\s+/i, '');
  if (!EMAIL_WEBHOOK_SECRET || token !== EMAIL_WEBHOOK_SECRET) {
    return Response.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  let body: {
    from?: string;
    to?: string;
    subject?: string;
    bodyPlain?: string;
    bodyHtml?: string;
    attachments?: Array<{ url: string; filename?: string; contentType?: string }>;
  };

  try {
    body = await request.json();
  } catch {
    return Response.json(
      { success: false, error: 'Invalid JSON body' },
      { status: 400 },
    );
  }

  const from = body.from?.trim();
  const to = body.to?.trim() || '';
  const subject = body.subject?.trim() || '';
  const bodyPlain = body.bodyPlain?.trim() || '';
  const bodyHtml = body.bodyHtml?.trim() || null;
  const attachments = Array.isArray(body.attachments) ? body.attachments : [];

  if (!from) {
    return Response.json(
      { success: false, error: 'Missing "from" field' },
      { status: 400 },
    );
  }

  try {
    const result = await handleInboundEmail(
      from,
      to,
      subject,
      bodyPlain,
      bodyHtml,
      attachments,
    );
    return Response.json({
      success: result.ok,
      reason: result.reason,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Email:Inbound] Handler error:', msg);
    return Response.json(
      { success: false, error: 'Internal error' },
      { status: 500 },
    );
  }
}
