/**
 * Outreach Email Sender
 *
 * Processes 3 scheduled email job types:
 *   - follow_up:             SMS engaged but no login after 48h
 *   - objection_follow_up:   Objection detected, 72h delay
 *   - incomplete_setup:      Entered factfinder, dropped off 24h
 *
 * Each processor looks up user info, builds the HTML via shared templates,
 * sends via SES, and persists a conversation message for history.
 *
 * Called by the cron at /api/cron/outreach-emails.
 */

import { generateMagicLink } from '@/lib/(atoms)/api-clients/magic-link-client';
import { sesClient } from '@/lib/(atoms)/email/ses';
import { env } from '@/lib/(atoms)/config/env';
import { db } from '@/lib/(atoms)/db/prisma';
import {
  buildFollowUpEmail,
  buildObjectionFollowUpEmail,
  buildIncompleteSetupEmail,
} from './email-templates';
import type { ScheduledOutreachSms } from '@prisma/client';

const LOG = '[Outreach:Email]';
const NAILY_APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://app.vietlist.com';

export interface EmailSendResult {
  success: boolean;
  message: string;
}

async function getUserEmail(userId: string): Promise<string | null> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { email: true },
  });
  return user?.email ?? null;
}

function getLanguageFromMeta(job: ScheduledOutreachSms): string {
  const meta = (job.metadata ?? {}) as Record<string, unknown>;
  return (meta.language as string) || 'en';
}

function getNameFromMeta(job: ScheduledOutreachSms): string | null {
  const meta = (job.metadata ?? {}) as Record<string, unknown>;
  return (meta.name as string) || null;
}

async function sendAndPersist(
  job: ScheduledOutreachSms,
  email: string,
  subject: string,
  html: string,
  emailType: string,
): Promise<EmailSendResult> {
  const fromEmail = env.nailyOutreach.email || 'naily@vietlist.com';

  const result = await sesClient.sendEmail({
    to: [email],
    subject,
    html,
    from: `Naily <${fromEmail}>`,
  });

  if (!result.success) {
    console.warn(`${LOG} ${emailType} email failed for ${email.slice(0, 3)}***: ${result.error}`);
    return { success: false, message: `Email send failed: ${result.error}` };
  }

  console.log(`${LOG} ${emailType} email sent to ${email.slice(0, 3)}***`);

  try {
    await db.message.create({
      data: {
        conversationId: job.conversationId,
        role: 'assistant',
        content: `[${emailType} email sent to ${email}]`,
        metadata: {
          type: emailType,
          emailTo: email,
          messageId: result.messageId,
        },
      },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`${LOG} Failed to persist ${emailType} message:`, msg);
  }

  return { success: true, message: `${emailType} email sent to ${email.slice(0, 3)}***` };
}

// ── Follow-Up (#3): SMS engaged, no login after 48h ─────────

export async function processFollowUpJob(
  job: ScheduledOutreachSms,
): Promise<EmailSendResult> {
  const email = await getUserEmail(job.userId);
  if (!email) {
    return { success: false, message: 'No email on file — skipping follow-up' };
  }

  if (!job.vietlistUserId) {
    return { success: false, message: 'No vietlistUserId — cannot generate magic link for follow-up' };
  }

  const linkResult = await generateMagicLink(job.vietlistUserId);
  if (!linkResult.success || !linkResult.magicLink) {
    return { success: false, message: `Magic link generation failed: ${linkResult.message}` };
  }

  const language = getLanguageFromMeta(job);
  const name = getNameFromMeta(job);
  const { subject, html } = buildFollowUpEmail(linkResult.magicLink, name, language);

  return sendAndPersist(job, email, subject, html, 'follow_up');
}

// ── Objection Follow-Up (#4): Objection + 72h delay ─────────

export async function processObjectionFollowUpJob(
  job: ScheduledOutreachSms,
): Promise<EmailSendResult> {
  const email = await getUserEmail(job.userId);
  if (!email) {
    return { success: false, message: 'No email on file — skipping objection follow-up' };
  }

  let link = NAILY_APP_URL;

  if (job.vietlistUserId) {
    const linkResult = await generateMagicLink(job.vietlistUserId);
    if (linkResult.success && linkResult.magicLink) {
      link = linkResult.magicLink;
    }
  }

  const language = getLanguageFromMeta(job);
  const name = getNameFromMeta(job);
  const { subject, html } = buildObjectionFollowUpEmail(link, name, language);

  return sendAndPersist(job, email, subject, html, 'objection_follow_up');
}

// ── Incomplete Setup (#5): Entered factfinder, dropped off 24h ──

export async function processIncompleteSetupJob(
  job: ScheduledOutreachSms,
): Promise<EmailSendResult> {
  const email = await getUserEmail(job.userId);
  if (!email) {
    return { success: false, message: 'No email on file — skipping incomplete setup' };
  }

  const language = getLanguageFromMeta(job);
  const name = getNameFromMeta(job);
  const { subject, html } = buildIncompleteSetupEmail(NAILY_APP_URL, name, language);

  return sendAndPersist(job, email, subject, html, 'incomplete_setup');
}
