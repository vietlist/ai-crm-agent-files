/**
 * Decision Engine — Welcome Planner
 *
 * When a first-time client books an appointment, this module:
 *   1. Validates the appointment still exists and is confirmed
 *   2. Checks guardrails (rate limits, quiet hours)
 *   3. Constructs a SEND_WELCOME_VIDEO_SMS action
 *
 * No client scoring needed — the client is already known.
 * AI only formats the SMS message (in the orchestrator, after video is ready).
 */

import type { NailyTask } from '../naily-tasks';
import type { ActionPlan, ProposedAction } from './types';
import { readonlyQuery } from '@/lib/businessDb';
import { canSendSMS } from './guardrails';
import { generateFingerprint } from './fingerprint';

export async function planWelcome(
  task: NailyTask,
  businessId: number
): Promise<ActionPlan | null> {
  const data = task.data as {
    appointmentId: number;
    userId: number;
    customerName: string;
    phone: string;
    serviceName: string;
    techName: string;
    appointmentTime: string;
    scheduledDate: string;
  };

  if (!data.appointmentId || !data.userId) {
    console.log('[WelcomePlanner] Missing appointmentId or userId, skipping');
    return null;
  }

  console.log(`[WelcomePlanner] Planning welcome for ${data.customerName} (apt ${data.appointmentId})`);

  // Validate appointment still exists
  const apt = (await readonlyQuery('appointment', 'findFirst', {
    where: { id: data.appointmentId },
    select: { id: true, status: true },
  }, businessId)) as any;

  if (!apt || !['confirmed', 'pending'].includes(apt.status)) {
    console.log(`[WelcomePlanner] Appointment ${data.appointmentId} not active — aborting`);
    return null;
  }

  // Guardrails
  const guard = await canSendSMS(data.userId, businessId);
  if (!guard.allowed) {
    console.log(`[WelcomePlanner] Guardrail blocked ${data.customerName}: ${guard.reason}`);
    return null;
  }

  // Get business name
  const business = (await readonlyQuery('new_business', 'findFirst', {
    where: {},
    select: { name: true },
  }, businessId)) as any;

  const businessName = business?.name || 'our salon';
  const fingerprint = generateFingerprint('first_time_welcome', `${data.appointmentId}`, data.scheduledDate);

  const action: ProposedAction = {
    id: `welcome_${Date.now()}_${data.userId}`,
    actionType: 'SEND_WELCOME_VIDEO_SMS',
    status: 'proposed',
    label: `Send welcome video to ${data.customerName.split(' ')[0]}`,
    recipients: [{
      userId: data.userId,
      name: data.customerName,
      phone: data.phone,
    }],
    metadata: {
      appointmentId: data.appointmentId,
      serviceName: data.serviceName,
      techName: data.techName,
      appointmentTime: data.appointmentTime,
      scheduledDate: data.scheduledDate,
      businessName,
      taskType: 'first_time_welcome',
      fingerprint,
    },
  };

  return {
    taskId: task.id,
    taskType: 'first_time_welcome',
    fingerprint,
    actions: [action],
    context: {
      customerName: data.customerName,
      serviceName: data.serviceName,
      techName: data.techName,
      appointmentTime: data.appointmentTime,
      reasoning: `First-time client ${data.customerName} booked ${data.serviceName}. A personalized welcome video creates a strong first impression.`,
    },
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  };
}
