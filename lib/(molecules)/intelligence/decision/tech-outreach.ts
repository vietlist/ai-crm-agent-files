/**
 * Decision Engine — Tech Outreach Plan (Plan 6)
 *
 * When a technician is < 30% utilized today, this module:
 *  1. Checks if gap recovery already covers this tech (avoid duplication)
 *  2. Finds clients loyal to this specific technician
 *  3. Applies guardrails (rate limits, quiet hours, daily cap)
 *  4. Drafts personalized SMS via message-drafter
 *  5. Returns an ActionPlan with proposed SEND_TECH_OUTREACH_SMS actions
 *
 * Execution handler: executeTechOutreachSMS() — called when owner approves.
 */

import type { NailyTask } from '../naily-tasks';
import type { ActionPlan, ProposedAction } from './types';
import { readonlyQuery } from '@/lib/businessDb';
import { findAndScoreClients, getTechServices, getAllServiceNames, type ClientCandidate } from './client-finder';
import { canSendSMS, isRateLimited, setRateLimit, incrementDailySMS } from './guardrails';
import { draftMessage } from './message-drafter';
import { generateFingerprint, isAlreadyActioned } from './fingerprint';
import { enrichContext } from './context-enricher';
import { adviseStrategy } from './strategy-advisor';
import { getSeasonalServiceHints } from './seasonal-intel';

const MAX_CLIENTS_PER_TECH = 5;

// ── Main planner ───────────────────────────────────────────

export async function planTechOutreach(
  task: NailyTask,
  businessId: number
): Promise<ActionPlan | null> {
  const { techId } = task.data as { techId: number };
  const todayStr = new Date().toISOString().split('T')[0];

  console.log(`[TechOutreach] Planning outreach for tech ${techId} on ${todayStr}`);

  // Step 1 — Check if gap recovery already covers this tech today
  const gapFingerprint = generateFingerprint(
    'schedule_gap',
    `${techId}:${todayStr}`,
    todayStr
  );
  const gapAlreadyCovered = await isAlreadyActioned(gapFingerprint);

  if (gapAlreadyCovered) {
    console.log(
      `[TechOutreach] Gap recovery already active for tech ${techId} today — skipping`
    );
    return null;
  }

  // Step 1.5 — Build smart client funnel (parallel data gathering)
  const [techServices, allServiceNames, enriched] = await Promise.all([
    getTechServices(techId, businessId),
    getAllServiceNames(businessId),
    enrichContext(task, businessId),
  ]);

  const seasonalHints = allServiceNames.length > 0
    ? await getSeasonalServiceHints(allServiceNames)
    : { popularServices: [], reasoning: '' };

  console.log(`[TechOutreach] Funnel — tech services: ${techServices.names.length}, seasonal: ${seasonalHints.popularServices.join(', ') || 'none'}`);

  // Find clients using the smart funnel
  const loyalClients = await findAndScoreClients({
    businessId,
    techId,
    minDaysSinceVisit: 14,
    maxDaysSinceVisit: 90,
    excludeRecentBookings: true,
    limit: 15,
    techServiceIds: techServices.ids,
    seasonalServiceNames: seasonalHints.popularServices,
  });

  // Inject funnel data into enriched context for strategy advisor
  enriched.businessInsight = [
    enriched.businessInsight || '',
    `\nClient funnel: ${loyalClients.length} candidates found.`,
    loyalClients.length > 0
      ? `Top 3: ${loyalClients.slice(0, 3).map((c) => `${c.name} (score: ${c.score}, last: ${c.lastServiceName || '?'}, ${c.lastVisitDate})`).join('; ')}`
      : '',
    techServices.names.length > 0
      ? `Tech specializes in: ${techServices.names.join(', ')}`
      : '',
    seasonalHints.reasoning
      ? `Seasonal trend: ${seasonalHints.reasoning}`
      : '',
  ].filter(Boolean).join('\n');

  const strategy = await adviseStrategy(task, enriched, businessId);

  if (enriched.whyItMatters?.includes('no immediate action needed') ||
      strategy.approach === 'no_action') {
    console.log(`[TechOutreach] Strategy says no_action: ${strategy.reasoning}`);
    return null;
  }

  if (strategy.approach === 'walkin_promo') {
    const [tech, business] = await Promise.all([
      readonlyQuery('technician', 'findFirst', {
        where: { id: techId },
        select: { full_name: true },
      }, businessId) as Promise<any>,
      readonlyQuery('new_business', 'findFirst', {
        where: {},
        select: { name: true },
      }, businessId) as Promise<any>,
    ]);

    const techName = tech?.full_name || 'Technician';
    const endOfDay = new Date(`${todayStr}T23:59:59.000Z`);

    return {
      taskId: task.id,
      taskType: 'tech_utilization',
      fingerprint: '',
      actions: [{
        id: `techout_${Date.now()}_walkin_${techId}`,
        actionType: 'SUGGEST_WALKIN_PROMO',
        status: 'proposed',
        label: `Walk-in promo for ${techName}`,
        metadata: {
          techId,
          techName,
          suggestion: strategy.suggestedNextMove || strategy.reasoning,
        },
      }],
      context: {
        techName,
        utilizationPct: (task.data as any).utilizationPct || 0,
        summary: strategy.summary,
        reasoning: strategy.reasoning,
        keyPoints: strategy.keyPoints,
        suggestedNextMove: strategy.suggestedNextMove,
        techServices: techServices.names,
        seasonalTrend: seasonalHints.reasoning || undefined,
      },
      createdAt: new Date().toISOString(),
      expiresAt: endOfDay.toISOString(),
    };
  }

  if (loyalClients.length === 0) {
    console.log('[TechOutreach] No loyal clients found for this tech');
    return null;
  }

  // Step 3 — Apply guardrails to each candidate
  const eligible: ClientCandidate[] = [];
  for (const client of loyalClients) {
    if (eligible.length >= MAX_CLIENTS_PER_TECH) break;

    const smsCheck = await canSendSMS(client.userId, businessId);
    if (!smsCheck.allowed) {
      console.log(`[TechOutreach] Guardrail blocked ${client.name}: ${smsCheck.reason}`);
      continue;
    }

    const rateLimited = await isRateLimited(client.userId, 'tech_outreach_sms');
    if (rateLimited) {
      console.log(`[TechOutreach] Rate limited ${client.name} for tech_outreach_sms`);
      continue;
    }

    eligible.push(client);
  }

  if (eligible.length === 0) {
    console.log('[TechOutreach] All candidates blocked by guardrails');
    return null;
  }

  // Step 4 — Get tech name + business name for drafting
  const [tech, business] = await Promise.all([
    readonlyQuery('technician', 'findFirst', {
      where: { id: techId },
      select: { full_name: true },
    }, businessId) as Promise<any>,
    readonlyQuery('new_business', 'findFirst', {
      where: {},
      select: { name: true },
    }, businessId) as Promise<any>,
  ]);

  const techName = tech?.full_name || 'Your technician';
  const businessName = business?.name || 'our salon';

  // Draft personalized SMS for each eligible client with enriched context + strategy (parallel)
  const draftResults = await Promise.allSettled(
    eligible.map((client) =>
      draftMessage({
        messageType: 'tech_outreach_sms',
        language: client.language,
        businessName,
        recipientFirstName: client.name.split(' ')[0],
        techName,
        serviceName: client.lastServiceName || 'their regular service',
        slotDate: 'today',
        enrichedContext: enriched,
        strategyBrief: strategy,
      }).then((text) => ({ client, text }))
    )
  );

  // Step 5 — Build ActionPlan
  const actions: ProposedAction[] = [];
  let actionSeq = 0;

  for (const result of draftResults) {
    if (result.status !== 'fulfilled') {
      console.warn('[TechOutreach] Draft failed for a client:', (result as PromiseRejectedResult).reason);
      continue;
    }

    const { client, text } = result.value;
    actions.push({
      id: `techout_${Date.now()}_${actionSeq++}_${client.userId}`,
      actionType: 'SEND_TECH_OUTREACH_SMS',
      status: 'proposed',
      label: `Text ${client.name.split(' ')[0]}`,
      draftContent: text,
      recipients: [{
        userId: client.userId,
        name: client.name,
        phone: client.phone,
        score: client.score,
        language: client.language,
      }],
      metadata: { techId, techName },
    });
  }

  if (actions.length === 0) {
    console.log('[TechOutreach] All drafts failed — aborting');
    return null;
  }

  const endOfDay = new Date(`${todayStr}T23:59:59.000Z`);

  return {
    taskId: task.id,
    taskType: 'tech_utilization',
    fingerprint: '',
    actions,
    context: {
      techName,
      utilizationPct: (task.data as any).utilizationPct || 0,
      bookedMinutes: (task.data as any).bookedMinutes || 0,
      totalCandidatesFound: loyalClients.length,
      gapRecoveryActive: false,
      summary: strategy.summary,
      reasoning: strategy.reasoning,
      keyPoints: strategy.keyPoints,
      suggestedNextMove: strategy.suggestedNextMove,
      techServices: techServices.names,
      seasonalTrend: seasonalHints.reasoning || undefined,
      seasonalServices: seasonalHints.popularServices.length > 0
        ? seasonalHints.popularServices
        : undefined,
    },
    createdAt: new Date().toISOString(),
    expiresAt: endOfDay.toISOString(),
  };
}

// ── Execution handler (on owner approve) ───────────────────

export interface ExecuteTechOutreachResult {
  success: boolean;
  message: string;
  messageSid?: string;
}

export async function executeTechOutreachSMS(
  action: ProposedAction,
  businessId: number
): Promise<ExecuteTechOutreachResult> {
  const recipient = action.recipients?.[0];
  if (!recipient) {
    return { success: false, message: 'No recipient found on action.' };
  }

  if (!recipient.phone) {
    return { success: false, message: 'Recipient has no phone number.' };
  }

  if (!action.draftContent) {
    return { success: false, message: 'No SMS content found on action.' };
  }

  const { sendBusinessSMS } = await import('@/lib/(atoms)/sms/sms-api-client');
  const smsResult = await sendBusinessSMS(businessId, action.draftContent, recipient.userId);

  if (!smsResult.success) {
    return { success: false, message: `SMS failed: ${smsResult.message}` };
  }

  // Set per-type rate limit (72h)
  await setRateLimit(recipient.userId, 'tech_outreach_sms', 72 * 60 * 60);
  // Set generic rate limit checked by canSendSMS
  await setRateLimit(recipient.userId, 'any_sms', 72 * 60 * 60);
  // Increment daily business SMS counter
  await incrementDailySMS(businessId);

  console.log(
    `[TechOutreach] SMS sent to ${recipient.name} (***${recipient.phone.slice(-4)}), SID: ${smsResult.messageSid}`
  );

  return {
    success: true,
    message: `SMS sent to ${recipient.name}.`,
    messageSid: smsResult.messageSid,
  };
}
