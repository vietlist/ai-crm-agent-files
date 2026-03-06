/**
 * Decision Engine — Walk-In Advisor (S2S API Integration)
 *
 * Handles three check-in scenarios:
 *  1. start_service  — appointment has tech + services, ready to go
 *  2. create_booking — pure walk-in, no services known yet
 *  3. assign_tech    — services known but no tech; calls business backend
 *                      POST /recommend-technician to get Chia Turn / workload-balanced recommendation
 *
 * No LLM calls — the business backend handles all tech matching logic.
 */

import type { NailyTask } from '../naily-tasks';
import type { ActionPlan, ProposedAction } from './types';
import { generateFingerprint } from './fingerprint';
import { recommendTechnician } from '@/lib/(atoms)/api-clients/walkin-api-client';

// ── Types ───────────────────────────────────────────────────

interface WalkInClientHistory {
  totalVisits: number;
  lastVisitDate: string;
  preferredTechId: number | null;
  preferredTechName: string | null;
  preferredServiceId: number | null;
  preferredServiceName: string | null;
  isReturning: boolean;
}

interface AppointmentDetails {
  appointmentId: number;
  scheduledTime: string;
  assignedTechId: number | null;
  assignedTechName: string | null;
  services: string[];
  serviceIds: number[];
}

interface TaskData {
  checkinId: number;
  guestName: string;
  guestPhone: string | null;
  userId: number | null;
  minutesWaiting: number;
  clientHistory: WalkInClientHistory | null;
  availableTechs: any[];
  checkinSource: 'walkin' | 'appointment';
  queuePosition: number;
  estimatedWaitMinutes: number;
  appointmentDetails: AppointmentDetails | null;
  waitScenario: 'start_service' | 'create_booking' | 'assign_tech';
  serviceIds: number[];
}

// ── Main planner ────────────────────────────────────────────

export async function planWalkInAssignment(
  task: NailyTask,
  businessId: number
): Promise<ActionPlan | null> {
  const data = task.data as unknown as TaskData;
  const {
    checkinId, guestName, minutesWaiting, checkinSource,
    queuePosition, estimatedWaitMinutes, appointmentDetails,
    waitScenario, serviceIds,
  } = data;

  const fingerprint = generateFingerprint('walkin_detected', `walkin:${checkinId}`, new Date().toISOString().split('T')[0]);
  const now = new Date();

  console.log(`[WalkInAdvisor] ${guestName} — scenario: ${waitScenario}, source: ${checkinSource}, #${queuePosition} in queue`);

  // ── Scenario 1: Start Service ──────────────────────────────
  if (waitScenario === 'start_service' && appointmentDetails) {
    return {
      taskId: task.id,
      taskType: 'walkin_detected',
      fingerprint,
      actions: [{
        id: `action_${Date.now()}_start`,
        actionType: 'START_SERVICE',
        status: 'proposed',
        label: `Start service with ${appointmentDetails.assignedTechName || 'assigned tech'}`,
        metadata: {
          appointmentId: appointmentDetails.appointmentId,
          technicianId: appointmentDetails.assignedTechId,
          technicianName: appointmentDetails.assignedTechName,
          guestName,
          checkinId,
        },
      }],
      context: {
        guestName,
        minutesWaiting,
        checkinSource,
        queuePosition,
        estimatedWaitMinutes: 0,
        appointmentDetails,
        waitScenario,
        reasoning: `${guestName}'s ${appointmentDetails.scheduledTime} appointment with ${appointmentDetails.assignedTechName} is ready to start. Services: ${appointmentDetails.services.join(', ')}.`,
      },
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + 2 * 60 * 60 * 1000).toISOString(),
    };
  }

  // ── Scenario 2: Create Booking ─────────────────────────────
  if (waitScenario === 'create_booking') {
    return {
      taskId: task.id,
      taskType: 'walkin_detected',
      fingerprint,
      actions: [{
        id: `action_${Date.now()}_create`,
        actionType: 'CREATE_WALKIN_BOOKING',
        status: 'proposed',
        label: 'Create booking',
        metadata: {
          guestName,
          guestPhone: data.guestPhone,
          userId: data.userId,
          checkinId,
          businessId,
        },
      }],
      context: {
        guestName,
        minutesWaiting,
        checkinSource,
        queuePosition,
        estimatedWaitMinutes,
        appointmentDetails: null,
        waitScenario,
        reasoning: `${guestName} walked in without an appointment. Select services to find the best available technician.`,
      },
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + 2 * 60 * 60 * 1000).toISOString(),
    };
  }

  // ── Scenario 3: Assign Tech (call S2S API) ─────────────────
  const currentTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:00`;
  const todayStr = now.toISOString().split('T')[0];

  const result = await recommendTechnician({
    businessId,
    serviceIds,
    customerPhone: data.guestPhone || undefined,
    scheduledDate: todayStr,
    startTime: currentTime,
  });

  if (!result.success || !result.recommendation?.technicianId) {
    console.warn(`[WalkInAdvisor] Recommend API failed for ${guestName}:`, result.message);
    return {
      taskId: task.id,
      taskType: 'walkin_detected',
      fingerprint,
      actions: [{
        id: `action_${Date.now()}_create_fallback`,
        actionType: 'CREATE_WALKIN_BOOKING',
        status: 'proposed',
        label: 'Create booking manually',
        metadata: { guestName, guestPhone: data.guestPhone, checkinId, businessId },
      }],
      context: {
        guestName, minutesWaiting, checkinSource, queuePosition, estimatedWaitMinutes,
        waitScenario,
        reasoning: `Could not get a tech recommendation: ${result.message}. Please assign manually.`,
      },
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + 2 * 60 * 60 * 1000).toISOString(),
    };
  }

  const rec = result.recommendation;
  const apiEstWait = rec.estimatedWaitMinutes ?? estimatedWaitMinutes;
  const apiQueuePos = rec.queuePosition ?? queuePosition;

  // Primary action
  const actions: ProposedAction[] = [{
    id: `action_${Date.now()}_assign_primary`,
    actionType: 'ASSIGN_WALKIN_TECH',
    status: 'proposed',
    label: `Book with ${rec.technicianName}${apiEstWait === 0 ? ' now' : ` (~${apiEstWait} min)`}`,
    metadata: {
      technicianId: rec.technicianId,
      technicianName: rec.technicianName,
      customerPhone: data.guestPhone,
      customerName: guestName,
      serviceIds,
      scheduledDate: todayStr,
      startTime: currentTime,
      checkinLogId: checkinSource === 'walkin' ? checkinId : undefined,
      businessId,
    },
  }];

  // Alternative actions
  for (const alt of (result.alternatives || []).slice(0, 3)) {
    actions.push({
      id: `action_${Date.now()}_assign_alt_${alt.technicianId}`,
      actionType: 'ASSIGN_WALKIN_TECH',
      status: 'proposed',
      label: `Book with ${alt.technicianName} instead`,
      metadata: {
        technicianId: alt.technicianId,
        technicianName: alt.technicianName,
        customerPhone: data.guestPhone,
        customerName: guestName,
        serviceIds,
        scheduledDate: todayStr,
        startTime: currentTime,
        checkinLogId: checkinSource === 'walkin' ? checkinId : undefined,
        businessId,
      },
    });
  }

  const plan: ActionPlan = {
    taskId: task.id,
    taskType: 'walkin_detected',
    fingerprint,
    actions,
    context: {
      guestName,
      minutesWaiting,
      checkinSource,
      queuePosition: apiQueuePos,
      estimatedWaitMinutes: apiEstWait,
      appointmentDetails,
      waitScenario,
      chiaTurnEnabled: result.chiaTurnEnabled,
      totalServiceDuration: result.totalServiceDuration,
      estimatedEndTime: result.estimatedEndTime,
      nailyTake: rec.nailyTake,
      recommendReason: rec.reason,
      reasoning: rec.nailyTake,

      ...(result.customer ? {
        isReturning: result.customer.isReturning,
        totalVisits: result.customer.visitCount,
        preferredTechName: result.customer.preferredTechnician?.name || null,
      } : {
        isReturning: false,
      }),

      availableTechs: (result.allEligible || []).map(t => ({
        techId: t.technicianId,
        techName: t.name,
        freeNow: t.isFree,
        assignmentCount: t.assignmentCount,
        availableMinutes: t.availableMinutes,
      })),
    },
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 2 * 60 * 60 * 1000).toISOString(),
  };

  console.log(`[WalkInAdvisor] Recommending ${rec.technicianName} for ${guestName} (${rec.reason}, chiaTurn=${result.chiaTurnEnabled})`);
  return plan;
}
