/**
 * POST /api/sms/send — Send SMS via Twilio
 *
 * Allows direct SMS sending for use cases outside the Naily chat:
 *   - Appointment reminders
 *   - Promotional messages
 *   - Follow-up messages
 *   - Custom notifications
 *
 * Body:
 *   { to: string, body: string, product?: string }
 *
 * Requires authentication via naily-uid HttpOnly cookie.
 */

import { NextRequest } from 'next/server';
import { sendSMS, isTwilioConfigured } from '@/lib/(atoms)/sms/twilio';
import { db } from '@/lib/(atoms)/db/prisma';

// ============================================================================
// Constants
// ============================================================================

const SESSION_COOKIE = 'naily-uid';

// ============================================================================
// Types
// ============================================================================

interface SendSMSRequest {
  /** Recipient phone number (10-digit US or E.164) */
  to: string;
  /** Message text (max 1600 chars) */
  body: string;
  /** Optional: originating product for logging */
  product?: string;
  /** Optional: route through business-backend SMS API when both are provided */
  userId?: number;
  businessId?: number;
}

// ============================================================================
// POST /api/sms/send
// ============================================================================

export async function POST(request: NextRequest) {
  try {
    // ── Check Twilio configuration ─────────────────────────
    if (!isTwilioConfigured()) {
      return Response.json(
        { error: 'SMS service is not configured.' },
        { status: 503 },
      );
    }

    // ── Parse request ──────────────────────────────────────
    const body = (await request.json()) as SendSMSRequest;
    const { to, body: messageBody, product, userId, businessId } = body;

    // ── Validate ───────────────────────────────────────────
    if (!to || typeof to !== 'string') {
      return Response.json(
        { error: 'Phone number ("to") is required.' },
        { status: 400 },
      );
    }

    if (!messageBody || typeof messageBody !== 'string' || messageBody.trim().length === 0) {
      return Response.json(
        { error: 'Message body ("body") is required.' },
        { status: 400 },
      );
    }

    if (messageBody.length > 1600) {
      return Response.json(
        { error: 'Message body exceeds 1600 character limit.' },
        { status: 400 },
      );
    }

    // ── Authenticate (via HttpOnly session cookie) ──────────
    const cookieUid = request.cookies.get(SESSION_COOKIE)?.value;
    if (cookieUid) {
      const user = await db.user.findFirst({
        where: { id: cookieUid },
      });
      if (!user) {
        return Response.json(
          { error: 'Invalid session.' },
          { status: 401 },
        );
      }
    }

    // ── Send SMS (prefer business-backend API when userId + businessId provided) ──
    if (userId && businessId) {
      const { sendBusinessSMS } = await import('@/lib/(atoms)/sms/sms-api-client');
      const apiResult = await sendBusinessSMS(businessId, messageBody.trim(), userId);

      if (!apiResult.success) {
        return Response.json(
          { error: apiResult.message },
          { status: 422 },
        );
      }

      console.log(
        `[SMS API] Message sent via business-backend | userId: ${userId} | businessId: ${businessId} | product: ${product ?? 'unknown'} | jobId: ${apiResult.jobId}`,
      );

      return Response.json({
        success: true,
        message: apiResult.message,
        messageSid: apiResult.messageSid,
        jobId: apiResult.jobId,
      });
    }

    // ── Fallback: direct Twilio (for phone-only sends) ────
    const result = await sendSMS(to, messageBody.trim());

    if (!result.success) {
      return Response.json(
        { error: result.message },
        { status: 422 },
      );
    }

    // ── Log for auditing ───────────────────────────────────
    console.log(
      `[SMS API] Message sent | to: ***${to.slice(-4)} | product: ${product ?? 'unknown'} | sid: ${result.messageSid}`,
    );

    return Response.json({
      success: true,
      message: result.message,
      messageSid: result.messageSid,
    });
  } catch (error) {
    console.error('[SMS API] Error:', error);
    return Response.json(
      { error: 'Internal server error' },
      { status: 500 },
    );
  }
}
