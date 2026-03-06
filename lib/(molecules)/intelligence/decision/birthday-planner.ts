/**
 * Decision Engine — Birthday Planner
 *
 * When a client birthday is detected, this module:
 *   1. Validates the client exists and has a phone number
 *   2. Determines the birthday offer (from business settings or default)
 *   3. Checks guardrails (rate limits — 1 birthday SMS per year)
 *   4. Constructs a SEND_BIRTHDAY_VIDEO_SMS action
 *
 * AI only formats the SMS message (in the orchestrator, after video is ready).
 */

import type { NailyTask } from '../naily-tasks';
import type { ActionPlan, ProposedAction } from './types';
import { readonlyQuery } from '@/lib/businessDb';
import { canSendSMS } from './guardrails';
import { generateFingerprint } from './fingerprint';

const DEFAULT_BIRTHDAY_OFFER = 'a complimentary paraffin treatment';

export async function planBirthday(
  task: NailyTask,
  businessId: number
): Promise<ActionPlan | null> {
  const data = task.data as {
    userId: number;
    customerName: string;
    phone: string;
    birthday: string;
  };

  if (!data.userId || !data.phone) {
    console.log('[BirthdayPlanner] Missing userId or phone, skipping');
    return null;
  }

  console.log(`[BirthdayPlanner] Planning birthday video for ${data.customerName} (${data.birthday})`);

  // Guardrails — birthday_video_sms has a 365-day TTL
  const guard = await canSendSMS(data.userId, businessId);
  if (!guard.allowed) {
    console.log(`[BirthdayPlanner] Guardrail blocked ${data.customerName}: ${guard.reason}`);
    return null;
  }

  // Get business name
  const business = (await readonlyQuery('new_business', 'findFirst', {
    where: {},
    select: { name: true },
  }, businessId)) as any;

  const businessName = business?.name || 'our salon';

  // Determine birthday offer — could come from business settings in future;
  // for now use a default
  const birthdayOffer = DEFAULT_BIRTHDAY_OFFER;

  const year = new Date().getFullYear();
  const fingerprint = generateFingerprint('client_birthday', `${data.userId}:${year}`, data.birthday);

  const action: ProposedAction = {
    id: `birthday_${Date.now()}_${data.userId}`,
    actionType: 'SEND_BIRTHDAY_VIDEO_SMS',
    status: 'proposed',
    label: `Send birthday video to ${data.customerName.split(' ')[0]}`,
    recipients: [{
      userId: data.userId,
      name: data.customerName,
      phone: data.phone,
    }],
    metadata: {
      birthday: data.birthday,
      birthdayOffer,
      businessName,
      taskType: 'client_birthday',
      fingerprint,
    },
  };

  return {
    taskId: task.id,
    taskType: 'client_birthday',
    fingerprint,
    actions: [action],
    context: {
      customerName: data.customerName,
      birthday: data.birthday,
      birthdayOffer,
      reasoning: `${data.customerName}'s birthday is coming up. A personalized birthday video with a special offer creates loyalty and drives rebookings.`,
    },
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(),
  };
}
