/**
 * Decision Engine — Gap Recovery Plan (Plan 1)
 *
 * Split into two phases for SSE streaming:
 *   Phase 1 (fast) — checkGapRecovery: validate gap, find clients, guardrails
 *   Phase 2 (slow) — buildGapPlan: enrich context, advise strategy, draft SMS
 *
 * Execution handler: executeGapSMS() — called when owner approves.
 */

import type { NailyTask } from '../naily-tasks';
import type { ActionPlan, ProposedAction } from './types';
import { readonlyQuery } from '@/lib/businessDb';
import { findAndScoreClients, getTechServices, getAllServiceNames, type ClientCandidate } from './client-finder';
import { canSendSMS, getGapIgnoreCount, setRateLimit, incrementDailySMS } from './guardrails';
import { draftMessage } from './message-drafter';
import { generateFingerprint } from './fingerprint';
import { enrichContext } from './context-enricher';
import { adviseStrategy } from './strategy-advisor';
import { getSeasonalServiceHints } from './seasonal-intel';

const MAX_CLIENTS_PER_GAP = 5;

// ── Types ───────────────────────────────────────────────────

export interface GapPlanResult {
  plan: ActionPlan | null;
  reason?: string;
}

export interface GapCheckResult {
  ok: boolean;
  reason?: string;
  eligible: ClientCandidate[];
  allCandidatesCount: number;
  blocked: { name: string; reason: string }[];
  gapFingerprint: string;
  techServices: { ids: number[]; names: string[] };
  seasonalHints: { popularServices: string[]; reasoning: string };
}

// ── Phase 1: Fast check (DB + Redis only, no LLM) ──────────

export async function checkGapRecovery(
  task: NailyTask,
  businessId: number,
): Promise<GapCheckResult> {
  const { techId, date, gapStart, gapEnd } = task.data as {
    techId: number; date: string; gapStart: string; gapEnd: string;
  };
  const empty = (reason: string): GapCheckResult => ({
    ok: false, reason, eligible: [], allCandidatesCount: 0, blocked: [],
    gapFingerprint: '', techServices: { ids: [], names: [] },
    seasonalHints: { popularServices: [], reasoning: '' },
  });

  console.log(`[GapRecovery] Checking tech ${techId} on ${date} (${gapStart}–${gapEnd})`);

  const gapStillExists = await validateGapExists(businessId, techId, date, gapStart, gapEnd);
  if (!gapStillExists) return empty('This gap has already been filled by a new booking.');

  const gapFingerprint = generateFingerprint('schedule_gap', `${techId}:${date}:${gapStart}`, date);
  const ignoreCount = await getGapIgnoreCount(gapFingerprint);
  if (ignoreCount >= 3) return empty('This gap has been dismissed too many times.');

  const [techServices, allServiceNames] = await Promise.all([
    getTechServices(techId, businessId),
    getAllServiceNames(businessId),
  ]);

  const seasonalHints = allServiceNames.length > 0
    ? await getSeasonalServiceHints(allServiceNames)
    : { popularServices: [] as string[], reasoning: '' };

  const allCandidates = await findAndScoreClients({
    businessId, techId,
    minDaysSinceVisit: 7, maxDaysSinceVisit: 90,
    excludeRecentBookings: true, limit: 15,
    techServiceIds: techServices.ids,
    seasonalServiceNames: seasonalHints.popularServices,
  });

  if (allCandidates.length === 0) {
    return empty('No matching clients found — everyone either visited recently, already has an upcoming booking, or has no phone number on file.');
  }

  const eligible: ClientCandidate[] = [];
  const blocked: { name: string; reason: string }[] = [];
  for (const client of allCandidates) {
    if (eligible.length >= MAX_CLIENTS_PER_GAP) break;
    const result = await canSendSMS(client.userId, businessId);
    if (result.allowed) {
      eligible.push(client);
    } else {
      blocked.push({ name: client.name.split(' ')[0], reason: result.reason || 'unknown' });
      console.log(`[GapRecovery] Guardrail blocked ${client.name}: ${result.reason}`);
    }
  }

  if (eligible.length === 0) {
    const blockedSummary = blocked.map(b => `${b.name}: ${b.reason}`).join('; ');
    return empty(`Found ${allCandidates.length} client(s) but all blocked — ${blockedSummary}`);
  }

  return {
    ok: true,
    eligible,
    allCandidatesCount: allCandidates.length,
    blocked,
    gapFingerprint,
    techServices,
    seasonalHints,
  };
}

// ── Phase 2: Slow plan build (LLM calls — use inside SSE) ──

export type SSEWriter = (event: string, data: Record<string, unknown>) => void;

export async function buildGapPlan(
  task: NailyTask,
  businessId: number,
  check: GapCheckResult,
  send?: SSEWriter,
): Promise<GapPlanResult> {
  const { techId, date, gapStart, gapEnd } = task.data as {
    techId: number; date: string; gapStart: string; gapEnd: string;
  };

  send?.('status', { step: 'Analyzing business context…' });
  const enriched = await enrichContext(task, businessId);

  enriched.businessInsight = [
    enriched.businessInsight || '',
    `\nClient funnel: ${check.eligible.length} eligible of ${check.allCandidatesCount} candidates.`,
    `Top 3: ${check.eligible.slice(0, 3).map((c) => `${c.name} (score: ${c.score}, last: ${c.lastServiceName || '?'}, ${c.lastVisitDate})`).join('; ')}`,
    check.techServices.names.length > 0 ? `Tech does: ${check.techServices.names.join(', ')}` : '',
    check.seasonalHints.reasoning ? `Seasonal trend: ${check.seasonalHints.reasoning}` : '',
  ].filter(Boolean).join('\n');

  send?.('status', { step: 'Building outreach strategy…' });
  const strategy = await adviseStrategy(task, enriched, businessId);

  let orderedEligible = check.eligible;
  if (strategy.clientPriority && strategy.clientPriority.length > 0) {
    const priorityMap = new Map(strategy.clientPriority.map((cp) => [cp.clientId, cp.rank]));
    orderedEligible = [...check.eligible].sort((a, b) =>
      (priorityMap.get(a.userId) ?? 999) - (priorityMap.get(b.userId) ?? 999)
    );
  }

  const [tech, business] = await Promise.all([
    readonlyQuery('technician', 'findFirst', { where: { id: techId }, select: { full_name: true } }, businessId) as Promise<any>,
    readonlyQuery('new_business', 'findFirst', { where: {}, select: { name: true } }, businessId) as Promise<any>,
  ]);

  const techName = tech?.full_name || 'Your technician';
  const businessName = business?.name || 'our salon';
  const todayStr = new Date().toISOString().split('T')[0];
  const isToday = date === todayStr;

  send?.('status', { step: `Drafting messages for ${orderedEligible.length} client(s)…` });

  const draftResults = await Promise.allSettled(
    orderedEligible.map((client) =>
      draftMessage({
        messageType: 'gap_recovery_sms',
        language: client.language,
        businessName,
        recipientFirstName: client.name.split(' ')[0],
        techName,
        serviceName: client.lastServiceName || 'their regular service',
        slotTime: formatTo12h(gapStart),
        slotDate: isToday ? 'today' : 'tomorrow',
        enrichedContext: enriched,
        strategyBrief: strategy,
      }).then((text) => ({ client, text }))
    )
  );

  const actions: ProposedAction[] = [];
  let actionSeq = 0;
  for (const result of draftResults) {
    if (result.status !== 'fulfilled') {
      console.warn('[GapRecovery] Draft failed for a client:', (result as PromiseRejectedResult).reason);
      continue;
    }
    const { client, text } = result.value;
    actions.push({
      id: `gap_${Date.now()}_${actionSeq++}_${client.userId}`,
      actionType: 'SEND_GAP_VIDEO_SMS',
      status: 'proposed',
      label: `Send video to ${client.name.split(' ')[0]}`,
      draftContent: text,
      recipients: [{ userId: client.userId, name: client.name, phone: client.phone, score: client.score, language: client.language }],
      metadata: { techId, techName, gapStart, gapEnd, date, businessName, taskType: 'schedule_gap' },
    });
  }

  if (actions.length === 0) {
    return { plan: null, reason: 'Found matching clients but failed to draft messages. Please try again.' };
  }

  const endOfDay = new Date(`${date}T23:59:59.000Z`);
  return {
    plan: {
      taskId: task.id,
      taskType: 'schedule_gap',
      fingerprint: check.gapFingerprint,
      actions,
      context: {
        techName, gapStart, gapEnd, date,
        totalCandidatesFound: check.allCandidatesCount,
        summary: strategy.summary,
        reasoning: strategy.reasoning,
        keyPoints: strategy.keyPoints,
        suggestedNextMove: strategy.suggestedNextMove,
        clientRanking: strategy.clientPriority,
        techServices: check.techServices.names,
        seasonalTrend: check.seasonalHints.reasoning || undefined,
        seasonalServices: check.seasonalHints.popularServices.length > 0
          ? check.seasonalHints.popularServices : undefined,
      },
      createdAt: new Date().toISOString(),
      expiresAt: endOfDay.toISOString(),
    },
  };
}

// ── Legacy single-call wrapper (used by router for inline tasks) ──

export async function planGapRecovery(
  task: NailyTask,
  businessId: number,
): Promise<GapPlanResult> {
  const check = await checkGapRecovery(task, businessId);
  if (!check.ok) return { plan: null, reason: check.reason };
  return buildGapPlan(task, businessId, check);
}

// ── Execution handler (on owner approve) ───────────────────

export interface ExecuteGapSMSResult {
  success: boolean;
  message: string;
  messageSid?: string;
}

export async function executeGapSMS(
  action: ProposedAction,
  businessId: number
): Promise<ExecuteGapSMSResult> {
  const { techId, date, gapStart, gapEnd } = action.metadata as {
    techId: number;
    date: string;
    gapStart: string;
    gapEnd: string;
  };

  // 1. Re-validate gap before sending
  const gapExists = await validateGapExists(businessId, techId, date, gapStart, gapEnd);
  if (!gapExists) {
    return {
      success: false,
      message: 'Gap has been filled since this was proposed — SMS not sent.',
    };
  }

  const recipient = action.recipients?.[0];
  if (!recipient) {
    return { success: false, message: 'No recipient found on action.' };
  }
  if (!action.draftContent) {
    return { success: false, message: 'No SMS content found on action.' };
  }

  // 2. Send SMS via business-backend API
  const { sendBusinessSMS } = await import('@/lib/(atoms)/sms/sms-api-client');
  const smsResult = await sendBusinessSMS(businessId, action.draftContent, recipient.userId);

  if (!smsResult.success) {
    return { success: false, message: `SMS failed: ${smsResult.message}` };
  }

  // 3. Set per-client rate limit (72h) and increment daily counter
  await setRateLimit(recipient.userId, 'gap_sms', 72 * 60 * 60);
  await setRateLimit(recipient.userId, 'any_sms', 72 * 60 * 60);
  await incrementDailySMS(businessId);

  console.log(
    `[GapRecovery] SMS sent to ${recipient.name} (${recipient.phone}), SID: ${smsResult.messageSid}`
  );

  return {
    success: true,
    message: `SMS sent to ${recipient.name}.`,
    messageSid: smsResult.messageSid,
  };
}

// ── Gap validation ─────────────────────────────────────────

async function validateGapExists(
  businessId: number,
  techId: number,
  date: string,
  gapStart: string,
  gapEnd: string
): Promise<boolean> {
  const appointments = (await readonlyQuery(
    'appointment',
    'findMany',
    {
      where: {
        scheduled_date: { gte: `${date}T00:00:00Z`, lt: `${date}T23:59:59Z` },
        status: { in: ['confirmed', 'checked_in', 'pending'] },
      },
      select: {
        start_time: true,
        end_time: true,
        services: {
          select: {
            technician_id: true,
            service_start_time: true,
            service_end_time: true,
          },
        },
      },
    },
    businessId
  )) as any[];

  const techSlots: { start: string; end: string }[] = [];
  for (const apt of appointments) {
    for (const svc of apt.services || []) {
      if (svc.technician_id === techId) {
        techSlots.push({
          start: svc.service_start_time || apt.start_time,
          end: svc.service_end_time || apt.end_time,
        });
      }
    }
  }

  const gapStartMin = timeToMinutes(gapStart);
  const gapEndMin = timeToMinutes(gapEnd);
  let occupiedMinutes = 0;

  for (const slot of techSlots) {
    const slotStart = timeToMinutes(slot.start);
    const slotEnd = timeToMinutes(slot.end);
    const overlapStart = Math.max(gapStartMin, slotStart);
    const overlapEnd = Math.min(gapEndMin, slotEnd);
    if (overlapEnd > overlapStart) {
      occupiedMinutes += overlapEnd - overlapStart;
    }
  }

  // Gap still valid if at least 30 min remain unfilled
  const remainingGap = (gapEndMin - gapStartMin) - occupiedMinutes;
  return remainingGap >= 30;
}

// ── Helpers ────────────────────────────────────────────────

function timeToMinutes(time: string): number {
  if (!time) return 0;
  const parts = time.split(':');
  return parseInt(parts[0], 10) * 60 + parseInt(parts[1], 10);
}

function formatTo12h(time24: string): string {
  if (!time24) return time24;
  const [hStr, mStr] = time24.split(':');
  let h = parseInt(hStr, 10);
  const suffix = h >= 12 ? 'PM' : 'AM';
  if (h === 0) h = 12;
  else if (h > 12) h -= 12;
  return `${h}:${mStr} ${suffix}`;
}
