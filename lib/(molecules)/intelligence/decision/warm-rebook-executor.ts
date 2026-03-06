/**
 * Decision Engine — Warm Rebook Executor
 *
 * Handles the actual sending of a rebook SMS after owner approval.
 * Called by the execute API route when actionType === 'SEND_REBOOK_SMS'.
 *
 * Steps:
 *   1. Send SMS via Twilio
 *   2. Set per-client rate limit (72h) so we don't text them again
 *   3. Increment daily SMS counter for the business
 */

import type { ProposedAction } from './types';
import { sendBusinessSMS, type SingleSMSResult } from '@/lib/(atoms)/sms/sms-api-client';
import { setRateLimit, incrementDailySMS } from './guardrails';

export async function executeRebookSMS(
  action: ProposedAction,
  businessId: number
): Promise<SingleSMSResult> {
  const recipient = action.recipients?.[0];
  if (!recipient) {
    return { success: false, message: 'No recipient found on action.' };
  }

  if (!recipient.phone) {
    return { success: false, message: 'Recipient has no phone number.' };
  }

  if (!action.draftContent) {
    return { success: false, message: 'No draft SMS content to send.' };
  }

  const result = await sendBusinessSMS(businessId, action.draftContent, recipient.userId);

  if (result.success) {
    // Set rate limit so this client won't be texted again for 72h
    await setRateLimit(recipient.userId, 'rebook_sms');
    // Also set the generic 'any_sms' rate limit checked by canSendSMS
    await setRateLimit(recipient.userId, 'any_sms');
    // Increment daily business SMS counter
    await incrementDailySMS(businessId);

    console.log(
      `[RebookExecutor] SMS sent to ${recipient.name} (***${recipient.phone.slice(-4)}), SID: ${result.messageSid}`
    );
  } else {
    console.error(
      `[RebookExecutor] Failed to send SMS to ${recipient.name}: ${result.message}`
    );
  }

  return result;
}
