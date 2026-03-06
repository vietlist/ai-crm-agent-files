/**
 * Decision Engine — Phase 2: Strategy Advisor
 *
 * Uses Opus 4.6 to reason about situations and propose strategies.
 * Opus is the brain — it explains WHY something matters and WHAT the play should be.
 *
 * Each per-type advisor:
 *   1. Gathers business profile + relevant context from DB
 *   2. Combines scanner data + enriched context into a briefing
 *   3. Calls Opus with a structured system prompt defining Naily's persona
 *   4. Parses response, validates, returns typed strategy
 *
 * Cost optimization: ~40-50% of Opus calls are skipped when the answer is obvious.
 */

import { generateJSON } from '@/lib/(atoms)/ai/bedrock';
import { readonlyQuery } from '@/lib/businessDb';
import type { NailyTask } from '../naily-tasks';
import type { EnrichedContext, ClientPattern } from './context-enricher';

// ── Types ──────────────────────────────────────────────────

export interface StrategyAdvice {
  /** Short decisive one-liner for the owner (always visible) */
  summary?: string;
  /** Full reasoning with context (expandable) */
  reasoning: string;
  approach: string;
  keyPoints: string[];
  suggestedNextMove?: string;
  clientPriority?: ClientRank[];
  confidence: 'high' | 'medium' | 'low';
  skipReason?: string;
}

export interface ClientRank {
  clientId: number;
  clientName: string;
  rank: number;
  reason: string;
  likelihood: 'high' | 'medium' | 'low';
}

// ── Constants ──────────────────────────────────────────────

const LOG_PREFIX = '[StrategyAdvisor]';

const OPUS_OPTS = { model: 'opus' as const, maxTokens: 1024, temperature: 0.4, feature: 'intelligence:strategy-advisor' };
const SONNET_OPTS = { model: 'sonnet' as const, maxTokens: 1024, temperature: 0.4, feature: 'intelligence:strategy-advisor' };
const OPUS_TIMEOUT_MS = 15_000;
const MAX_RETRIES = 3;
const RETRY_BASE_MS = 1000;

// ── Owner name cache (per-request, set in adviseStrategy) ──

async function fetchOwnerFirstName(businessId: number): Promise<string> {
  try {
    const business = await readonlyQuery('new_business', 'findFirst', {
      where: {},
      select: { user_id: true },
    }, businessId) as any;

    if (business?.user_id) {
      const owner = await readonlyQuery('vietlist_user', 'findFirst', {
        where: { id: business.user_id },
        select: { first_name: true },
      }, businessId) as any;
      if (owner?.first_name) return owner.first_name;
    }
  } catch (err) {
    console.warn(`${LOG_PREFIX} Could not fetch owner name:`, err);
  }
  return '';
}

function buildNailyPrompt(ownerName: string): string {
  const name = ownerName || 'Boss';
  return `You are Naily — the salon manager at this business. You work for ${name}, the owner. You've been running the front desk for years and you know the regulars, the patterns, and the rhythms of this place inside out.

You're briefing ${name} directly. Talk to them the way a sharp, experienced salon manager would — professional but warm, specific, no fluff.

Your response has TWO layers:
1. "summary" — ONE short sentence. This is the headline ${name} sees first. Be decisive: "Here's what I'd do" not "Here's an analysis." Write it like you're catching ${name} in the hallway between clients.
2. "reasoning" — The full picture. 2-3 sentences explaining WHY, with specifics. This is the expandable detail if ${name} wants to dig in.

Also provide:
3. Key points to hit (3-5 bullets max)
4. If there's a smart next move beyond the obvious, flag it

Rules:
- Talk TO ${name}, not ABOUT "the owner." You're their right hand.
- The summary should sound like a decision, not a report. "I'd text Sarah and Kim — they're overdue and love gel sets" NOT "Analysis suggests two clients may be suitable."
- Be specific — use client names, numbers, patterns from the data
- No filler. "This review is important" = useless. Say WHY.
- If you don't have enough data for a strong call, say so straight
- Never suggest discounts or freebies on your own — that's ${name}'s call
- When ranking clients, explain your reasoning

Return ONLY valid JSON matching the requested schema.`;
}

// ── Main entry point ───────────────────────────────────────

type AdvisorFn = (
  task: NailyTask,
  enriched: EnrichedContext,
  businessId: number,
  systemPrompt: string
) => Promise<StrategyAdvice>;

const ADVISOR_DISPATCH: Record<string, AdvisorFn> = {
  review_reply_needed: adviseReviewStrategy,
  schedule_gap: adviseGapStrategy,
  rebook_opportunity: adviseRebookStrategy,
  no_show_alert: adviseNoShowStrategy,
  coupon_expiring: adviseCouponStrategy,
  tech_utilization: adviseTechUtilStrategy,
};

export async function adviseStrategy(
  task: NailyTask,
  enriched: EnrichedContext,
  businessId: number
): Promise<StrategyAdvice> {
  const start = Date.now();

  if (task.type === 'morning_brief') {
    return {
      reasoning: 'Daily overview — no strategic decision needed.',
      approach: 'acknowledge',
      keyPoints: [],
      confidence: 'high',
    };
  }

  const advisor = ADVISOR_DISPATCH[task.type];
  if (!advisor) {
    console.warn(`${LOG_PREFIX} No advisor for task type: ${task.type}`);
    return {
      reasoning: 'Unknown task type — no strategy available.',
      approach: 'unknown',
      keyPoints: [],
      confidence: 'low',
    };
  }

  try {
    const ownerName = await fetchOwnerFirstName(businessId);
    const systemPrompt = buildNailyPrompt(ownerName);

    const result = await advisor(task, enriched, businessId, systemPrompt);
    console.log(`${LOG_PREFIX} ${task.type} advised in ${Date.now() - start}ms (approach: ${result.approach}, confidence: ${result.confidence}, owner: ${ownerName || '?'})`);
    return result;
  } catch (err) {
    console.error(`${LOG_PREFIX} ${task.type} strategy failed (${Date.now() - start}ms):`, err);
    return {
      reasoning: 'Strategy analysis failed — using default approach.',
      approach: 'fallback',
      keyPoints: [],
      confidence: 'low',
    };
  }
}

// ── Advisor 1: Review Strategy ─────────────────────────────

async function adviseReviewStrategy(
  task: NailyTask,
  enriched: EnrichedContext,
  businessId: number,
  systemPrompt: string
): Promise<StrategyAdvice> {
  const reviewId = task.data?.reviewId as number | undefined;
  const rating = task.data?.rating as number | undefined;

  const [review, business] = await Promise.all([
    reviewId
      ? readonlyQuery('business_review', 'findFirst', {
          where: { id: reviewId },
          select: { id: true, rating: true, content: true, technician_id: true },
        }, businessId) as Promise<any>
      : Promise.resolve(null),
    readonlyQuery('new_business', 'findFirst', {
      where: {},
      select: { name: true },
    }, businessId) as Promise<any>,
  ]);

  let techScheduleContext = '';
  if (review?.technician_id) {
    const tech = await readonlyQuery('technician', 'findFirst', {
      where: { id: review.technician_id },
      select: { full_name: true },
    }, businessId) as any;

    const techName = tech?.full_name || 'Unknown';

    // Check tech's schedule that day to understand workload
    const todayStr = new Date().toISOString().split('T')[0];
    const techAppts = await readonlyQuery('appointment_service', 'findMany', {
      where: {
        technician_id: review.technician_id,
        appointment: {
          business_id: businessId,
          scheduled_date: { gte: `${todayStr}T00:00:00Z`, lt: `${todayStr}T23:59:59Z` },
          status: { in: ['confirmed', 'checked_in', 'completed'] },
        },
      },
      select: { service_start_time: true, service_end_time: true },
    }, businessId) as any[];

    if (techAppts.length > 0) {
      techScheduleContext = `That day, ${techName} had ${techAppts.length} appointment(s) scheduled.`;
    }
  }

  const reviewContent = review?.content || task.details || '';
  const reviewRating = review?.rating || rating || 3;

  const userPrompt = `Here's the situation:

Review: ${reviewRating} stars
Content: "${reviewContent}"
Technician: ${review?.technician_id ? 'specified' : 'not specified'}
Sentiment analysis: ${JSON.stringify(enriched.sentiment || {})}

Business: ${business?.name || 'Unknown Salon'}
${techScheduleContext}

What's the real story in this review? Not just the stars — what does this client actually care about? What should we do about it, and what should the reply hit on?

Return JSON:
{
  "summary": "One decisive sentence — the headline",
  "reasoning": "2-3 sentences — the full picture with specifics",
  "approach": "strategy_label",
  "keyPoints": ["point1", "point2"],
  "suggestedNextMove": "optional follow-up idea" or null,
  "confidence": "high|medium|low"
}`;

  return callOpusWithFallback<StrategyAdvice>(userPrompt, validateBasicStrategy, systemPrompt);
}

// ── Advisor 2: Gap Strategy ────────────────────────────────

async function adviseGapStrategy(
  task: NailyTask,
  enriched: EnrichedContext,
  businessId: number,
  systemPrompt: string
): Promise<StrategyAdvice> {
  const { techId, date, gapStart, gapEnd } = task.data as {
    techId: number;
    date: string;
    gapStart: string;
    gapEnd: string;
  };

  const gapMinutes = timeToMinutes(gapEnd) - timeToMinutes(gapStart);
  const dayOfWeek = new Date(date + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long' });

  // Additional DB fetch: day-of-week booking trends
  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

  const [tech, recentAppts] = await Promise.all([
    readonlyQuery('technician', 'findFirst', {
      where: { id: techId },
      select: { full_name: true },
    }, businessId) as Promise<any>,
    readonlyQuery('appointment', 'findMany', {
      where: {
        status: { in: ['completed', 'confirmed', 'checked_in'] },
        scheduled_date: { gte: thirtyDaysAgo.toISOString() },
      },
      select: { scheduled_date: true },
    }, businessId) as Promise<any[]>,
  ]);

  const techName = tech?.full_name || 'Unknown';

  // Compute average bookings for this day of week
  const dayBookings = new Map<string, number>();
  for (const apt of recentAppts) {
    const d = apt.scheduled_date instanceof Date
      ? apt.scheduled_date
      : new Date(apt.scheduled_date);
    const dow = d.toLocaleDateString('en-US', { weekday: 'long' });
    if (dow === dayOfWeek) {
      const key = d.toISOString().split('T')[0];
      dayBookings.set(key, (dayBookings.get(key) || 0) + 1);
    }
  }
  const dayCount = dayBookings.size || 1;
  const avgCount = Math.round(
    Array.from(dayBookings.values()).reduce((a, b) => a + b, 0) / dayCount
  );

  // Build candidate info from enriched context (if available from the gap enricher)
  const candidateInfo = enriched.businessInsight || 'No candidate data available yet.';

  const userPrompt = `Here's the situation:

Technician: ${techName}
Gap: ${date} from ${gapStart} to ${gapEnd} (${gapMinutes} min)
Today's day: ${dayOfWeek}
Average bookings on ${dayOfWeek}s: ${avgCount}

Client funnel data (already filtered by recency, service match, seasonal demand):
${candidateInfo}

I've already pulled candidates through a funnel — overdue clients who match this tech's services and what's popular this season. Now tell me:
1. Which 2-3 are the strongest picks and WHY specifically (not generic reasons — what about THIS client makes them the best call right now)?
2. For the rest, a quick note on each
3. What angle should the text take for each?

Return JSON:
{
  "summary": "One decisive sentence — e.g. 'I'd text Sarah and Kim first, they're overdue and love gel sets'",
  "reasoning": "2-3 sentences — the full picture on this gap and why these clients",
  "approach": "strategy_label",
  "keyPoints": ["specific angle/note for each top candidate by name"],
  "suggestedNextMove": "..." or null,
  "confidence": "high|medium|low"
}`;

  return callOpusWithFallback<StrategyAdvice>(userPrompt, validateBasicStrategy, systemPrompt);
}

// ── Advisor 3: Rebook Strategy ─────────────────────────────

async function adviseRebookStrategy(
  task: NailyTask,
  enriched: EnrichedContext,
  businessId: number,
  systemPrompt: string
): Promise<StrategyAdvice> {
  const clients = task.data?.clients as any[] | undefined;
  const topClient = clients?.[0];
  const pattern = enriched.clientPattern;

  // Cost optimization: skip Opus if client not due
  if (pattern && !pattern.isDue && pattern.daysOverdue <= 0) {
    return {
      reasoning: `Client is not due yet — last visited ${pattern.daysSinceLastVisit} days ago, usual cycle is ${pattern.visitFrequencyDays ?? 'unknown'} days.`,
      approach: 'skip_not_due',
      keyPoints: [],
      confidence: 'high',
      skipReason: `Client last visited ${pattern.daysSinceLastVisit} days ago, usual cycle is ${pattern.visitFrequencyDays ?? 'unknown'} days.`,
    };
  }

  const clientName = topClient?.customerName || 'Client';
  const daysSince = topClient?.daysSinceVisit ?? pattern?.daysSinceLastVisit ?? 30;
  const lastService = topClient?.lastService || 'unknown service';
  const lastTech = topClient?.lastTechName || 'their usual tech';
  const loyaltyLevel = pattern?.loyaltyLevel || 'regular';

  const userPrompt = `Here's the situation:

Client: ${clientName}
Last visit: ${daysSince} days ago for ${lastService} with ${lastTech}
Visit pattern: ${pattern ? `Every ~${pattern.visitFrequencyDays ?? '?'} days, ${pattern.daysOverdue > 0 ? `OVERDUE by ${pattern.daysOverdue} days` : 'on schedule'}` : 'Unknown pattern'}
Loyalty: ${loyaltyLevel} (${pattern?.totalVisits ?? '?'} visits total)

Is this client actually due, or would reaching out feel pushy? If it's time, what's the hook — their tech, their routine, something new?

Return JSON:
{
  "summary": "One decisive sentence",
  "reasoning": "...",
  "approach": "routine_nudge" or "tech_loyalty_hook" or "skip_not_due",
  "keyPoints": [...],
  "confidence": "high|medium|low",
  "skipReason": "..." (only if approach starts with "skip_")
}`;

  return callOpusWithFallback<StrategyAdvice>(userPrompt, validateBasicStrategy, systemPrompt);
}

// ── Advisor 4: No-Show Strategy ────────────────────────────

async function adviseNoShowStrategy(
  task: NailyTask,
  enriched: EnrichedContext,
  businessId: number,
  systemPrompt: string
): Promise<StrategyAdvice> {
  const appointmentId = task.data?.appointmentId as number | undefined;
  const pattern = enriched.clientPattern;

  // Cost optimization: first-time no-show → skip Opus
  if (pattern && pattern.noShowRate === 0 && pattern.totalVisits > 0) {
    return {
      reasoning: `This is their first no-show out of ${pattern.totalVisits} visits — likely an honest miss. A gentle check-in is the right call.`,
      approach: 'gentle_checkin',
      keyPoints: [
        'Start friendly, not accusatory',
        'Ask if everything is okay',
        'Offer to reschedule when convenient',
      ],
      confidence: 'high',
    };
  }

  // Fetch appointment details for Opus
  let appointmentContext = '';
  let clientName = 'Client';
  let waitlistContext = '';

  if (appointmentId) {
    const apt = await readonlyQuery('appointment', 'findFirst', {
      where: { id: appointmentId },
      select: {
        start_time: true,
        total_amount: true,
        scheduled_date: true,
        participants: { select: { guest_name: true } },
        services: {
          select: {
            technician_id: true,
            appointment: { select: { id: true } },
          },
        },
      },
    }, businessId) as any;

    if (apt) {
      clientName = apt.participants?.[0]?.guest_name || 'Client';
      const techId = apt.services?.[0]?.technician_id;
      let techName = 'their tech';

      if (techId) {
        const tech = await readonlyQuery('technician', 'findFirst', {
          where: { id: techId },
          select: { full_name: true },
        }, businessId) as any;
        techName = tech?.full_name || 'their tech';
      }

      const schedDate = apt.scheduled_date instanceof Date
        ? apt.scheduled_date.toISOString().split('T')[0]
        : String(apt.scheduled_date || '').split('T')[0];

      appointmentContext = `Appointment: ${schedDate} at ${apt.start_time || '?'} with ${techName}`;
    }
  }

  const minutesLate = typeof task.data?.minutesLate === 'number'
    ? task.data.minutesLate
    : undefined;

  const totalVisits = pattern?.totalVisits ?? 0;
  const noShowRate = pattern?.noShowRate ?? 0;
  const noShowCount = Math.round(noShowRate * (totalVisits + Math.round(noShowRate * totalVisits / (1 - noShowRate || 1))));

  const userPrompt = `Here's the situation:

Client: ${clientName}
${appointmentContext}
${minutesLate ? `Minutes late: ${minutesLate}` : ''}
Client history: ${totalVisits} visits, ${noShowCount} no-shows (${Math.round(noShowRate * 100)}%)
Assessment: ${enriched.businessInsight || 'No assessment available'}

${waitlistContext}

Is this out of character or a pattern? What's the right move — wait, text, call? And if they're a no-show, who can fill the slot?

Return JSON:
{
  "summary": "One decisive sentence",
  "reasoning": "...",
  "approach": "gentle_checkin" | "pattern_warning" | "wait_longer" | "escalate",
  "keyPoints": [...],
  "suggestedNextMove": "backup client info" or null,
  "confidence": "high|medium|low"
}`;

  return callOpusWithFallback<StrategyAdvice>(userPrompt, validateBasicStrategy, systemPrompt);
}

// ── Advisor 5: Coupon Strategy ─────────────────────────────

async function adviseCouponStrategy(
  task: NailyTask,
  enriched: EnrichedContext,
  businessId: number,
  systemPrompt: string
): Promise<StrategyAdvice> {
  const couponId = task.data?.couponId as number | undefined;
  const code = task.data?.code as string | undefined;

  // Cost optimization: expired + barely used → skip Opus
  if (couponId) {
    const coupon = await readonlyQuery('coupon', 'findFirst', {
      where: { id: couponId },
      select: {
        id: true, name: true, code: true,
        discount_type: true, discount_value: true,
        usage_count: true, usage_limit: true,
        valid_from: true, valid_to: true, status: true,
      },
    }, businessId) as any;

    if (coupon) {
      const now = new Date();
      const validTo = coupon.valid_to ? new Date(coupon.valid_to) : null;
      const daysLeft = validTo
        ? Math.ceil((validTo.getTime() - now.getTime()) / (1000 * 60 * 60 * 24))
        : 0;
      const usedCount = coupon.usage_count || 0;

      // Skip Opus for expired coupons — deterministic decision
      if (daysLeft < 0 && usedCount === 0) {
        return {
          reasoning: `Coupon "${coupon.code}" expired with zero uses — the offer never gained traction. Deactivate and clean up.`,
          approach: 'deactivate_only',
          keyPoints: [
            'Zero redemptions suggests the offer wasn\'t compelling or wasn\'t promoted',
            'Deactivate to keep the coupon list clean',
          ],
          confidence: 'high',
          skipReason: `Expired with 0 uses — dead coupon.`,
        };
      }

      if (daysLeft < 0 && usedCount > 0 && usedCount < 5) {
        const discountStr = coupon.discount_type === 'percentage'
          ? `${coupon.discount_value}%`
          : `$${coupon.discount_value}`;
        return {
          reasoning: `Coupon "${coupon.code}" expired with ${usedCount} uses — it had some traction. Deactivate the old one and create a fresh replacement with similar terms to keep the momentum.`,
          approach: 'deactivate_create_new',
          keyPoints: [
            `${usedCount} redemption(s) shows customers responded to the ${discountStr} offer`,
            'A fresh coupon with a new code keeps it feeling current',
            'Consider promoting the new one via SMS to past users',
          ],
          confidence: 'high',
          suggestedNextMove: `Create a replacement ${discountStr} coupon valid for 14 days. Similar discount, fresh code.`,
          skipReason: `Expired with ${usedCount} uses — replace it.`,
        };
      }

      // Full Opus analysis
      const discountStr = coupon.discount_type === 'percentage'
        ? `${coupon.discount_value}%`
        : `$${coupon.discount_value}`;

      const usagePct = coupon.usage_limit
        ? Math.round((usedCount / coupon.usage_limit) * 100)
        : null;

      // Fetch nearby holiday context (simple date-based lookup)
      const todayStr = now.toISOString().split('T')[0];
      const dayOfWeek = now.toLocaleDateString('en-US', { weekday: 'long' });
      const nearbyHolidays = getNearbyHolidays(now);

      // Fetch recent booking trends
      const thirtyDaysAgo = new Date(now);
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
      const recentBookings = await readonlyQuery('appointment', 'count', {
        where: {
          status: { in: ['completed', 'confirmed', 'checked_in'] },
          scheduled_date: { gte: thirtyDaysAgo.toISOString() },
        },
      }, businessId) as number;

      // Count other active coupons
      const activeCoupons = await readonlyQuery('coupon', 'findMany', {
        where: { status: 'active' },
        select: { id: true },
      }, businessId) as any[];

      const userPrompt = `Here's the situation:

Coupon: "${coupon.code}" — ${discountStr}
Created: ${coupon.valid_from || 'unknown'}, Expires: ${coupon.valid_to || 'unknown'} (${daysLeft} days left)
Usage: ${usedCount}/${coupon.usage_limit || 'unlimited'} (${usagePct !== null ? usagePct + '%' : 'N/A'})
Target service: ${coupon.name || 'all services'}
Performance analysis: ${enriched.performanceNote || 'No analysis available'}

Business context:
- Today: ${todayStr} (${dayOfWeek})
- Upcoming dates: ${nearbyHolidays || 'None notable in next 14 days'}
- Recent booking trends: ${recentBookings} bookings in last 30 days
- Active coupons: ${activeCoupons.length}

Why did this coupon underperform (or overperform)? Should we extend it, push it harder, kill it and start fresh, or just let it go? If a new one makes sense, what would you propose?

Return JSON:
{
  "summary": "One decisive sentence",
  "reasoning": "...",
  "approach": "extend" | "promote_existing" | "deactivate_create_new" | "deactivate_only" | "acknowledge",
  "keyPoints": [...],
  "suggestedNextMove": "new coupon proposal details" or null,
  "confidence": "high|medium|low"
}`;

      return callOpusWithFallback<StrategyAdvice>(userPrompt, validateBasicStrategy, systemPrompt);
    }
  }

  // Fallback: no coupon found
  return {
    reasoning: 'Coupon data not found — unable to analyze.',
    approach: 'acknowledge',
    keyPoints: [],
    confidence: 'low',
  };
}

// ── Advisor 6: Tech Utilization Strategy ───────────────────

async function adviseTechUtilStrategy(
  task: NailyTask,
  enriched: EnrichedContext,
  businessId: number,
  systemPrompt: string
): Promise<StrategyAdvice> {
  const techId = task.data?.techId as number | undefined;

  // Cost optimization: normal variance → skip Opus
  if (enriched.businessInsight?.includes('within normal range') ||
      enriched.whyItMatters?.includes('no immediate action needed')) {
    return {
      reasoning: enriched.whyItMatters || 'Utilization is within normal range.',
      approach: 'no_action',
      keyPoints: [],
      confidence: 'high',
    };
  }

  if (!techId) {
    return {
      reasoning: 'No technician data available.',
      approach: 'no_action',
      keyPoints: [],
      confidence: 'low',
    };
  }

  const tech = await readonlyQuery('technician', 'findFirst', {
    where: { id: techId },
    select: { full_name: true },
  }, businessId) as any;

  const techName = tech?.full_name || 'Unknown';
  const dayOfWeek = new Date().toLocaleDateString('en-US', { weekday: 'long' });

  // Fetch 30-day average
  const now = new Date();
  const todayStr = now.toISOString().split('T')[0];
  const thirtyDaysAgo = new Date(now);
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

  const techServices = await readonlyQuery('appointment_service', 'findMany', {
    where: {
      technician_id: techId,
      appointment: {
        business_id: businessId,
        scheduled_date: { gte: thirtyDaysAgo.toISOString(), lt: `${todayStr}T00:00:00Z` },
        status: { in: ['completed', 'confirmed', 'checked_in'] },
      },
    },
    select: {
      duration_minutes: true,
      service_start_time: true,
      service_end_time: true,
      appointment: { select: { scheduled_date: true } },
    },
  }, businessId) as any[];

  // Compute 30-day average utilization
  const dayMinutes = new Map<string, number>();
  for (const svc of techServices) {
    const schedDate = svc.appointment?.scheduled_date;
    const dayKey = schedDate instanceof Date
      ? schedDate.toISOString().split('T')[0]
      : String(schedDate || '').split('T')[0];
    if (!dayKey) continue;

    let mins = svc.duration_minutes || 0;
    if (!mins && svc.service_start_time && svc.service_end_time) {
      mins = timeToMinutes(svc.service_end_time) - timeToMinutes(svc.service_start_time);
    }
    dayMinutes.set(dayKey, (dayMinutes.get(dayKey) || 0) + mins);
  }

  const workingDays = dayMinutes.size || 1;
  const totalMins = Array.from(dayMinutes.values()).reduce((a, b) => a + b, 0);
  const avgDailyMinutes = Math.round(totalMins / workingDays);
  const avgPercent = Math.round((avgDailyMinutes / 480) * 100);

  // Compute same-day-of-week average
  const sameDayMinutes: number[] = [];
  Array.from(dayMinutes.entries()).forEach(([dayStr, mins]) => {
    const d = new Date(dayStr + 'T12:00:00Z');
    if (d.toLocaleDateString('en-US', { weekday: 'long' }) === dayOfWeek) {
      sameDayMinutes.push(mins);
    }
  });
  const dayAvgPercent = sameDayMinutes.length > 0
    ? Math.round((sameDayMinutes.reduce((a, b) => a + b, 0) / sameDayMinutes.length / 480) * 100)
    : avgPercent;

  // Count loyal clients for this tech
  const loyalClients = await readonlyQuery('appointment_service', 'findMany', {
    where: {
      technician_id: techId,
      appointment: { business_id: businessId, status: 'completed' },
    },
    select: { appointment: { select: { customer_id: true } } },
    take: 200,
  }, businessId) as any[];

  const uniqueClients = new Set(
    loyalClients
      .map((s: any) => s.appointment?.customer_id)
      .filter(Boolean)
  );

  const todayUtil = typeof task.data?.utilizationPct === 'number'
    ? task.data.utilizationPct
    : undefined;

  const userPrompt = `Here's the situation:

Technician: ${techName}
Utilization today: ${todayUtil ?? 'unknown'}%
Average utilization (30-day): ${avgPercent}%
Average on ${dayOfWeek}s: ${dayAvgPercent}%
Loyal client pool: ${uniqueClients.size} clients who prefer this tech

Client funnel + context:
${enriched.businessInsight || 'No candidate data available.'}

Is this worth acting on or just normal day-to-day variance? If we should move:
1. Who are the 2-3 best clients to reach out to, and WHY them specifically?
2. What services should we pitch based on what's popular right now?
3. Or is a walk-in promo / schedule tweak the smarter play?

Return JSON:
{
  "summary": "One decisive sentence",
  "reasoning": "...",
  "approach": "client_outreach" | "walkin_promo" | "schedule_adjustment" | "no_action",
  "keyPoints": ["specific actions/client notes"],
  "suggestedNextMove": "..." or null,
  "confidence": "high|medium|low"
}`;

  return callOpusWithFallback<StrategyAdvice>(userPrompt, validateBasicStrategy, systemPrompt);
}

// ── Opus call with timeout fallback + retry ────────────────

async function callOpusWithFallback<T extends StrategyAdvice>(
  userPrompt: string,
  validate: (raw: any) => T,
  systemPrompt: string
): Promise<T> {
  try {
    const result = await Promise.race([
      callWithRetry(userPrompt, OPUS_OPTS, systemPrompt),
      opusTimeout(),
    ]);

    if (result === 'TIMEOUT') {
      console.warn(`${LOG_PREFIX} Opus timed out after ${OPUS_TIMEOUT_MS}ms — falling back to Sonnet`);
      return callSonnetFallback<T>(userPrompt, validate, systemPrompt);
    }

    if (result.success && result.data) {
      return validate(result.data);
    }

    // Opus failed (API error, parse failure, etc.) — fall back to Sonnet
    console.warn(`${LOG_PREFIX} Opus failed (${result.error || 'unknown'}) — falling back to Sonnet`);
    return callSonnetFallback<T>(userPrompt, validate, systemPrompt);
  } catch (err) {
    console.error(`${LOG_PREFIX} Opus call failed:`, err);
    return callSonnetFallback<T>(userPrompt, validate, systemPrompt);
  }
}

async function callWithRetry(
  userPrompt: string,
  opts: typeof OPUS_OPTS,
  systemPrompt: string
): Promise<{ success: boolean; data?: any; error?: string }> {
  let lastError: string | undefined;

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    const result = await generateJSON<any>(userPrompt, {
      ...opts,
      systemPrompt,
    });

    if (result.success) return result;

    lastError = result.error;

    if (lastError?.includes('rate') || lastError?.includes('throttl')) {
      const backoff = RETRY_BASE_MS * Math.pow(2, attempt);
      console.warn(`${LOG_PREFIX} Rate limited — waiting ${backoff}ms (attempt ${attempt + 1}/${MAX_RETRIES})`);
      await sleep(backoff);
      continue;
    }

    break;
  }

  return { success: false, error: lastError || 'Max retries exceeded' };
}

async function callSonnetFallback<T extends StrategyAdvice>(
  userPrompt: string,
  validate: (raw: any) => T,
  systemPrompt: string
): Promise<T> {
  console.log(`${LOG_PREFIX} Using Sonnet fallback`);
  const result = await generateJSON<any>(userPrompt, {
    ...SONNET_OPTS,
    systemPrompt,
  });

  if (result.success && result.data) {
    return validate(result.data);
  }

  return validate({});
}

function opusTimeout(): Promise<'TIMEOUT'> {
  return new Promise((resolve) =>
    setTimeout(() => resolve('TIMEOUT'), OPUS_TIMEOUT_MS)
  );
}

// ── Validation helpers ─────────────────────────────────────

function validateBasicStrategy(raw: any): StrategyAdvice {
  return {
    summary: typeof raw.summary === 'string' && raw.summary
      ? raw.summary
      : undefined,
    reasoning: typeof raw.reasoning === 'string' && raw.reasoning
      ? raw.reasoning
      : 'Analysis unavailable.',
    approach: typeof raw.approach === 'string' && raw.approach
      ? raw.approach
      : 'fallback',
    keyPoints: Array.isArray(raw.keyPoints)
      ? raw.keyPoints.filter((p: unknown) => typeof p === 'string')
      : [],
    suggestedNextMove: typeof raw.suggestedNextMove === 'string'
      ? raw.suggestedNextMove
      : undefined,
    clientPriority: Array.isArray(raw.clientPriority)
      ? raw.clientPriority.map(validateClientRank).filter(Boolean) as ClientRank[]
      : undefined,
    confidence: validateEnum(raw.confidence, ['high', 'medium', 'low'], 'low'),
    skipReason: typeof raw.skipReason === 'string' ? raw.skipReason : undefined,
  };
}

function validateClientRank(raw: any): ClientRank | null {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.clientId !== 'number' || typeof raw.clientName !== 'string') return null;

  return {
    clientId: raw.clientId,
    clientName: raw.clientName,
    rank: typeof raw.rank === 'number' ? raw.rank : 0,
    reason: typeof raw.reason === 'string' ? raw.reason : '',
    likelihood: validateEnum(raw.likelihood, ['high', 'medium', 'low'], 'medium'),
  };
}

function validateEnum<T extends string>(value: unknown, allowed: T[], fallback: T): T {
  if (typeof value === 'string' && (allowed as string[]).includes(value)) return value as T;
  return fallback;
}

// ── Shared helpers ─────────────────────────────────────────

function timeToMinutes(time: string): number {
  if (!time) return 0;
  const parts = time.split(':');
  return parseInt(parts[0], 10) * 60 + parseInt(parts[1], 10);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Simple date-based holiday lookup for coupon context.
 * Returns nearby holidays within the next 14 days.
 */
function getNearbyHolidays(now: Date): string {
  const year = now.getFullYear();

  const holidays: Array<{ date: Date; name: string }> = [
    { date: new Date(year, 0, 1), name: "New Year's Day" },
    { date: new Date(year, 1, 14), name: "Valentine's Day" },
    { date: new Date(year, 2, 17), name: "St. Patrick's Day" },
    { date: new Date(year, 3, 20), name: 'Easter (approx)' },
    { date: new Date(year, 4, 12), name: "Mother's Day (approx)" },
    { date: new Date(year, 5, 15), name: "Father's Day (approx)" },
    { date: new Date(year, 6, 4), name: 'Independence Day' },
    { date: new Date(year, 8, 1), name: 'Labor Day (approx)' },
    { date: new Date(year, 9, 31), name: 'Halloween' },
    { date: new Date(year, 10, 28), name: 'Thanksgiving (approx)' },
    { date: new Date(year, 11, 25), name: 'Christmas' },
    { date: new Date(year, 11, 31), name: "New Year's Eve" },
    // Lunar New Year / Tet — approximate
    { date: new Date(year, 0, 29), name: 'Lunar New Year (approx)' },
  ];

  const fourteenDays = 14 * 24 * 60 * 60 * 1000;
  const upcoming = holidays
    .filter((h) => {
      const diff = h.date.getTime() - now.getTime();
      return diff >= 0 && diff <= fourteenDays;
    })
    .map((h) => {
      const daysAway = Math.ceil((h.date.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
      return `${h.name} in ${daysAway} day(s)`;
    });

  return upcoming.length > 0 ? upcoming.join(', ') : 'None notable in next 14 days';
}
