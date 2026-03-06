/**
 * Decision Engine — Plan 3: Warm Rebook
 *
 * Takes a rebook_opportunity task from the scanner and returns an ActionPlan
 * with one SEND_REBOOK_SMS action per eligible client.
 *
 * Flow:
 *   1. Enrich scanner data with phone numbers + language
 *   2. (Optional) Check preferred tech availability for tomorrow
 *   3. Apply guardrails (quiet hours, rate limits, daily cap)
 *   4. Draft personalised rebook SMS per client via LLM
 *   5. Assemble ActionPlan for owner approval
 */

import type { NailyTask } from '../naily-tasks';
import type { ActionPlan, ActionRecipient, ProposedAction } from './types';
import { readonlyQuery } from '@/lib/businessDb';
import { canSendSMS, isRateLimited } from './guardrails';
import { draftMessage } from './message-drafter';
import { enrichContext } from './context-enricher';
import { adviseStrategy } from './strategy-advisor';

// ── Scanner data shape ──────────────────────────────────────

interface RebookClientData {
  userId: number;
  customerName: string;
  lastVisitDate: string;
  daysSinceVisit: number;
  lastService: string;
  lastTechName: string;
}

interface EnrichedClient extends RebookClientData {
  phone: string;
  firstName: string;
  language: 'en' | 'vi';
  score: number;
  availableSlot: string | null;
  draftSms?: string;
  excludeReason?: string;
}

// ── Main entry ──────────────────────────────────────────────

export async function planWarmRebook(
  task: NailyTask,
  businessId: number
): Promise<ActionPlan | null> {
  const data = task.data as { clientCount: number; clients: RebookClientData[] } | undefined;
  if (!data?.clients?.length) {
    console.log('[WarmRebook] No clients in task data, skipping');
    return null;
  }

  // Fetch business info once for language detection + name
  const business = (await readonlyQuery(
    'new_business',
    'findFirst',
    { where: {}, select: { name: true, is_vietnamese_owned: true } },
    businessId
  )) as { name: string; is_vietnamese_owned?: boolean } | null;

  const businessName = business?.name || 'Our salon';
  const defaultLanguage: 'en' | 'vi' = business?.is_vietnamese_owned ? 'vi' : 'en';

  // Step 1a: Enrich context (Llama) + get strategy (Opus)
  const enrichedCtx = await enrichContext(task, businessId);
  const strategy = await adviseStrategy(task, enrichedCtx, businessId);

  // If Opus says skip — client is not due, prevent nagging
  if (strategy.approach === 'skip_not_due') {
    console.log(`[WarmRebook] Opus says skip_not_due: ${strategy.skipReason || strategy.reasoning}`);
    return null;
  }

  // Step 1 + 2: Enrich with phone, language, and optional slot availability
  const enriched = await enrichClients(data.clients, businessId, defaultLanguage);

  // Step 3: Apply guardrails — filter ineligible clients
  const eligible: EnrichedClient[] = [];
  const excluded: { name: string; reason: string }[] = [];

  for (const client of enriched) {
    if (client.excludeReason) {
      excluded.push({ name: client.customerName, reason: client.excludeReason });
      continue;
    }

    const guardrail = await canSendSMS(client.userId, businessId);
    if (!guardrail.allowed) {
      excluded.push({ name: client.customerName, reason: guardrail.reason || 'guardrail' });
      continue;
    }

    const rateLimited = await isRateLimited(client.userId, 'rebook_sms');
    if (rateLimited) {
      excluded.push({ name: client.customerName, reason: 'Rate limited — already texted within 72h' });
      continue;
    }

    eligible.push(client);
  }

  if (eligible.length === 0) {
    console.log(`[WarmRebook] All ${enriched.length} client(s) excluded after guardrails`);
    return null;
  }

  // Step 4: Draft rebook SMS for each eligible client with enriched context + strategy (parallel)
  await Promise.all(
    eligible.map(async (client) => {
      try {
        client.draftSms = await draftMessage({
          messageType: 'rebook_sms',
          language: client.language,
          businessName,
          recipientFirstName: client.firstName,
          techName: client.lastTechName,
          serviceName: client.lastService,
          daysSinceVisit: client.daysSinceVisit,
          slotTime: client.availableSlot || undefined,
          slotDate: client.availableSlot ? 'tomorrow' : undefined,
          enrichedContext: enrichedCtx,
          strategyBrief: strategy,
        });
      } catch (err) {
        console.error(`[WarmRebook] Failed to draft SMS for ${client.customerName}:`, err);
        client.draftSms = buildFallbackSms(client, businessName);
      }
    })
  );

  // Step 5: Build ActionPlan
  const actions: ProposedAction[] = eligible.map((client) => {
    const recipient: ActionRecipient = {
      userId: client.userId,
      name: client.customerName,
      phone: client.phone,
      score: client.score,
      language: client.language,
    };

    return {
      id: `action_${Date.now()}_rebook_${client.userId}`,
      actionType: 'SEND_REBOOK_SMS' as const,
      status: 'proposed' as const,
      label: `Text ${client.firstName}`,
      draftContent: client.draftSms,
      recipients: [recipient],
      metadata: {
        lastVisitDate: client.lastVisitDate,
        daysSinceVisit: client.daysSinceVisit,
        lastService: client.lastService,
        lastTechName: client.lastTechName,
        availableSlot: client.availableSlot,
      },
    };
  });

  const expiry = new Date();
  expiry.setDate(expiry.getDate() + 3);

  const plan: ActionPlan = {
    taskId: task.id,
    taskType: 'rebook_opportunity',
    fingerprint: '',
    actions,
    context: {
      totalRebookCandidates: data.clientCount,
      eligibleAfterGuardrails: eligible.length,
      excluded: excluded.length > 0 ? excluded : undefined,
      summary: strategy.summary,
      reasoning: strategy.reasoning,
      sentiment: enrichedCtx.sentiment,
      keyPoints: strategy.keyPoints,
      suggestedNextMove: strategy.suggestedNextMove,
    },
    createdAt: new Date().toISOString(),
    expiresAt: expiry.toISOString(),
  };

  console.log(
    `[WarmRebook] Plan created: ${eligible.length} eligible of ${enriched.length} enriched (${excluded.length} excluded)`
  );

  return plan;
}

// ── Step 1: Enrich clients with phone + language ────────────

async function enrichClients(
  clients: RebookClientData[],
  businessId: number,
  defaultLanguage: 'en' | 'vi'
): Promise<EnrichedClient[]> {
  const enriched: EnrichedClient[] = [];

  for (const client of clients) {
    // Fetch phone from business_customer table (same pattern as client-finder)
    const bc = (await readonlyQuery(
      'business_customer',
      'findFirst',
      {
        where: { customer_id: client.userId },
        select: { phone: true, full_name: true, tags: true },
      },
      businessId
    )) as { phone?: string; full_name?: string; tags?: any } | null;

    if (!bc?.phone) {
      enriched.push({
        ...client,
        phone: '',
        firstName: extractFirstName(client.customerName),
        language: defaultLanguage,
        score: 0,
        availableSlot: null,
        excludeReason: 'No phone number on file',
      });
      continue;
    }

    // Detect language from user metadata if available
    const user = (await readonlyQuery(
      'user',
      'findFirst',
      {
        where: { id: client.userId },
        select: { metadata: true, firstName: true },
      },
      businessId
    )) as { metadata?: any; firstName?: string } | null;

    const language = detectLanguage(user?.metadata, defaultLanguage);
    const firstName = user?.firstName || extractFirstName(bc.full_name || client.customerName);

    // Simple scoring: more days = more urgent, VIP bonus
    const isVip = isVipTag(bc.tags);
    let score = Math.min(client.daysSinceVisit, 60);
    if (isVip) score += 15;

    enriched.push({
      ...client,
      phone: bc.phone,
      firstName,
      language,
      score,
      availableSlot: null,
    });
  }

  // Step 2: Optional tech availability check (best-effort, non-blocking)
  await enrichWithTechAvailability(enriched, businessId);

  return enriched;
}

// ── Step 2: Optional tech availability check ────────────────

async function enrichWithTechAvailability(
  clients: EnrichedClient[],
  businessId: number
): Promise<void> {
  try {
    const techs = (await readonlyQuery(
      'technician',
      'findMany',
      { where: { status: 'active' }, select: { id: true, full_name: true } },
      businessId
    )) as { id: number; full_name: string }[];

    const techNameToId = new Map(techs.map((t) => [t.full_name, t.id]));

    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowStr = tomorrow.toISOString().split('T')[0];

    const tomorrowAppointments = (await readonlyQuery(
      'appointment',
      'findMany',
      {
        where: {
          scheduled_date: {
            gte: `${tomorrowStr}T00:00:00.000Z`,
            lt: `${tomorrowStr}T23:59:59.999Z`,
          },
          status: { in: ['confirmed', 'checked_in', 'pending'] },
        },
        select: {
          start_time: true,
          end_time: true,
          services: { select: { technician_id: true } },
        },
        orderBy: { start_time: 'asc' },
      },
      businessId
    )) as any[];

    for (const client of clients) {
      if (client.excludeReason) continue;

      const techId = techNameToId.get(client.lastTechName);
      if (!techId) continue;

      const techSlots = tomorrowAppointments
        .filter((apt: any) =>
          apt.services?.some((s: any) => s.technician_id === techId)
        )
        .map((apt: any) => ({
          start: apt.start_time as string,
          end: apt.end_time as string,
        }))
        .sort((a, b) => a.start.localeCompare(b.start));

      // Find first gap >= 60 min between 10:00 and 17:00
      const slot = findFirstGap(techSlots, '10:00', '17:00', 60);
      if (slot) {
        client.availableSlot = slot;
      }
    }
  } catch (err) {
    console.warn('[WarmRebook] Tech availability check failed (non-critical):', err);
  }
}

function findFirstGap(
  slots: { start: string; end: string }[],
  dayStart: string,
  dayEnd: string,
  minMinutes: number
): string | null {
  let cursor = dayStart;

  for (const slot of slots) {
    const gapMinutes = timeToMinutes(slot.start) - timeToMinutes(cursor);
    if (gapMinutes >= minMinutes) {
      return formatTimeSlot(cursor);
    }
    if (timeToMinutes(slot.end) > timeToMinutes(cursor)) {
      cursor = slot.end;
    }
  }

  const endGap = timeToMinutes(dayEnd) - timeToMinutes(cursor);
  if (endGap >= minMinutes) {
    return formatTimeSlot(cursor);
  }

  return null;
}

// ── Fallback SMS (no LLM) ───────────────────────────────────

function buildFallbackSms(client: EnrichedClient, businessName: string): string {
  if (client.language === 'vi') {
    return `Chào ${client.firstName}, ${client.lastTechName} tại ${businessName} rất nhớ bạn! Hẹn gặp lại bạn sớm nhé.`;
  }
  return `Hi ${client.firstName}, ${client.lastTechName} at ${businessName} would love to see you again! Reply to book anytime.`;
}

// ── Helpers ─────────────────────────────────────────────────

function extractFirstName(fullName: string): string {
  if (!fullName) return 'there';
  return fullName.split(/\s+/)[0];
}

function detectLanguage(
  metadata: any,
  defaultLang: 'en' | 'vi'
): 'en' | 'vi' {
  if (!metadata) return defaultLang;
  const lang = metadata.preferredLanguage || metadata.language;
  if (lang === 'vi' || lang === 'vietnamese') return 'vi';
  if (lang === 'en' || lang === 'english') return 'en';
  return defaultLang;
}

function isVipTag(tags: any): boolean {
  if (!tags) return false;
  if (typeof tags === 'string') return tags.toLowerCase().includes('vip');
  if (Array.isArray(tags)) {
    return tags.some((t: any) => typeof t === 'string' && t.toLowerCase().includes('vip'));
  }
  return false;
}

function timeToMinutes(time: string): number {
  if (!time) return 0;
  const parts = time.split(':');
  return parseInt(parts[0], 10) * 60 + parseInt(parts[1], 10);
}

function formatTimeSlot(time24: string): string {
  const [hStr, mStr] = time24.split(':');
  let h = parseInt(hStr, 10);
  const suffix = h >= 12 ? 'PM' : 'AM';
  if (h === 0) h = 12;
  else if (h > 12) h -= 12;
  return `${h}:${mStr} ${suffix}`;
}
