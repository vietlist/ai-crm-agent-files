/**
 * Magic Link Sender (SMS + Email)
 *
 * Processes a single ScheduledOutreachSms row of type 'magic_link':
 *   1. Calls business-backend to generate a magic link for the vietlist_user
 *   2. Sends a calm, no-pressure SMS with the link
 *   3. Sends a matching email with the link (if the user has an email on file)
 *   4. Appends the message to the conversation for history continuity
 *
 * Called by the cron at /api/cron/outreach-magic-link.
 */

import { generateMagicLink } from '@/lib/(atoms)/api-clients/magic-link-client';
import { sendSMS } from '@/lib/(atoms)/sms/twilio';
import { sesClient } from '@/lib/(atoms)/email/ses';
import { env } from '@/lib/(atoms)/config/env';
import { db } from '@/lib/(atoms)/db/prisma';
import { buildMagicLinkEmail } from './email-templates';
import type { ScheduledOutreachSms } from '@prisma/client';
import type { OutreachState } from './types';

const LOG = '[Outreach:MagicLink]';

// ── SMS templates ────────────────────────────────────────────

const MAGIC_LINK_SMS: Record<string, (link: string) => string> = {
  vi: (link) =>
    `Khi nào anh/chị sẵn sàng, truy cập Naily tại đây: ${link}\nKhông cần cài đặt gì trừ khi muốn Naily bắt đầu hỗ trợ.`,
  en: (link) =>
    `Whenever you're ready, you can access Naily here: ${link}\nNo setup required unless you want Naily to take action.`,
  es: (link) =>
    `Cuando esté listo, puede acceder a Naily aquí: ${link}\nNo se requiere configuración a menos que quiera que Naily actúe.`,
};

// ── Email sender (best-effort, never blocks SMS flow) ────────

async function sendMagicLinkEmail(
  userId: string,
  magicLink: string,
  language: string,
): Promise<{ sent: boolean; email?: string }> {
  try {
    const user = await db.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });

    if (!user?.email) {
      console.log(`${LOG} No email on file for user ${userId} — skipping email`);
      return { sent: false };
    }

    const fromEmail = env.nailyOutreach.email || 'naily@vietlist.com';
    const { subject, html } = buildMagicLinkEmail(magicLink, language);

    const result = await sesClient.sendEmail({
      to: [user.email],
      subject,
      html,
      from: `Naily <${fromEmail}>`,
    });

    if (result.success) {
      console.log(`${LOG} Magic link email sent to ${user.email.slice(0, 3)}***`);
    } else {
      console.warn(`${LOG} Magic link email failed: ${result.error}`);
    }

    return { sent: result.success, email: user.email };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`${LOG} Magic link email error (non-fatal): ${msg}`);
    return { sent: false };
  }
}

// ── Public API ───────────────────────────────────────────────

export interface MagicLinkSendResult {
  success: boolean;
  message: string;
}

export async function processMagicLinkJob(
  job: ScheduledOutreachSms,
): Promise<MagicLinkSendResult> {
  const phoneTail = job.phone.slice(-4);

  if (!job.vietlistUserId) {
    return { success: false, message: 'No vietlistUserId on job — cannot generate magic link' };
  }

  // 1) Generate magic link via business-backend
  const linkResult = await generateMagicLink(job.vietlistUserId);
  if (!linkResult.success || !linkResult.magicLink) {
    return { success: false, message: `Magic link generation failed: ${linkResult.message}` };
  }

  // 2) Build SMS text
  const meta = (job.metadata ?? {}) as Record<string, unknown>;
  const language = (meta.language as string) || 'en';
  const buildSms = MAGIC_LINK_SMS[language] ?? MAGIC_LINK_SMS.en;
  const smsText = buildSms(linkResult.magicLink);

  // 3) Send via Twilio
  const fromPhone = env.nailyOutreach.phone;
  if (!fromPhone) {
    return { success: false, message: 'NAILY_OUTREACH_PHONE not configured' };
  }

  const sendResult = await sendSMS(job.phone, smsText, fromPhone);
  if (!sendResult.success) {
    return { success: false, message: `SMS send failed: ${sendResult.message}` };
  }

  console.log(`${LOG} Sent magic link SMS to ***${phoneTail} (${smsText.length}ch)`);

  // 4) Send email (best-effort, parallel to conversation persist)
  const emailPromise = sendMagicLinkEmail(job.userId, linkResult.magicLink, language);

  // 5) Append to conversation history for continuity
  try {
    const emailResult = await emailPromise;
    await db.message.create({
      data: {
        conversationId: job.conversationId,
        role: 'assistant',
        content: smsText,
        metadata: {
          type: 'magic_link',
          messageSid: sendResult.messageSid,
          magicLinkToken: linkResult.token,
          emailSent: emailResult.sent,
          emailTo: emailResult.email,
        },
      },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`${LOG} Failed to persist magic link message to conversation:`, msg);
  }

  return { success: true, message: `Magic link sent to ***${phoneTail}` };
}

/**
 * Send a magic link immediately (bypasses the scheduled queue).
 * Used when the owner explicitly asks for access during the reactive phase.
 * Also cancels any pending scheduled magic_link job for this phone.
 */
export async function sendMagicLinkNow(
  state: OutreachState,
): Promise<MagicLinkSendResult> {
  const phoneTail = state.phone.slice(-4);

  if (!state.vietlistUserId) {
    return { success: false, message: 'No vietlistUserId on state — cannot generate magic link' };
  }

  const linkResult = await generateMagicLink(state.vietlistUserId);
  if (!linkResult.success || !linkResult.magicLink) {
    return { success: false, message: `Magic link generation failed: ${linkResult.message}` };
  }

  const buildSms = MAGIC_LINK_SMS[state.language] ?? MAGIC_LINK_SMS.en;
  const smsText = buildSms(linkResult.magicLink);

  const fromPhone = env.nailyOutreach.phone;
  if (!fromPhone) {
    return { success: false, message: 'NAILY_OUTREACH_PHONE not configured' };
  }

  const sendResult = await sendSMS(state.phone, smsText, fromPhone);
  if (!sendResult.success) {
    return { success: false, message: `SMS send failed: ${sendResult.message}` };
  }

  console.log(`${LOG} Immediate magic link sent to ***${phoneTail} (${smsText.length}ch)`);

  // Send email (best-effort, don't block)
  const emailPromise = sendMagicLinkEmail(state.userId, linkResult.magicLink, state.language);

  // Persist to conversation history
  try {
    const emailResult = await emailPromise;
    await db.message.create({
      data: {
        conversationId: state.conversationId,
        role: 'assistant',
        content: smsText,
        metadata: {
          type: 'magic_link',
          trigger: 'owner_request',
          messageSid: sendResult.messageSid,
          magicLinkToken: linkResult.token,
          emailSent: emailResult.sent,
          emailTo: emailResult.email,
        },
      },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`${LOG} Failed to persist immediate magic link message:`, msg);
  }

  // Cancel any pending scheduled job — link already sent
  try {
    await db.scheduledOutreachSms.updateMany({
      where: {
        phone: state.phone,
        jobType: 'magic_link',
        status: 'pending',
      },
      data: { status: 'cancelled' },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`${LOG} Failed to cancel pending scheduled jobs:`, msg);
  }

  return { success: true, message: `Immediate magic link sent to ***${phoneTail}` };
}
