/**
 * Decision Engine — Phase 1: Context Enricher
 *
 * Extracts structured facts from raw scanner data using Llama 3.3.
 * No opinions, no strategy — pure data extraction.
 *
 * Each task type gets a dedicated enricher that:
 *   1. Gathers additional DB context (if needed beyond scanner data)
 *   2. Builds a structured prompt for Llama
 *   3. Calls Llama with maxTokens: 256, temperature: 0.1
 *   4. Parses JSON, validates, returns typed result
 *
 * On any failure, returns a minimal EnrichedContext — never blocks the pipeline.
 */

import { generateJSON } from '@/lib/(atoms)/ai/bedrock';
import { readonlyQuery } from '@/lib/businessDb';
import type { NailyTask } from '../naily-tasks';

// ── Types ──────────────────────────────────────────────────

export interface SentimentAnalysis {
  overall: 'positive' | 'mixed' | 'negative';
  score: number;
  keyPraise: string[];
  keyComplaint: string[];
  emotionalTone: string;
  language: 'en' | 'vi' | 'mixed';
}

export interface ClientPattern {
  visitFrequencyDays: number | null;
  daysSinceLastVisit: number;
  isDue: boolean;
  daysOverdue: number;
  preferredServices: string[];
  preferredTechId: number | null;
  preferredTechName: string | null;
  loyaltyLevel: 'new' | 'regular' | 'loyal' | 'vip';
  noShowRate: number;
  totalVisits: number;
}

export interface EnrichedContext {
  taskType: string;
  sentiment?: SentimentAnalysis;
  clientPattern?: ClientPattern;
  businessInsight?: string;
  seasonalContext?: string;
  performanceNote?: string;
  whyItMatters: string;
}

const LLAMA_BASE = { model: 'llama' as const, maxTokens: 256, temperature: 0.1 };
const llamaOpts = (businessId: number) => ({ ...LLAMA_BASE, feature: 'intelligence:context-enricher', businessId });

const LOG_PREFIX = '[ContextEnricher]';

// ── Main entry point ───────────────────────────────────────

export async function enrichContext(
  task: NailyTask,
  businessId: number
): Promise<EnrichedContext> {
  const start = Date.now();
  try {
    const enricher = ENRICHER_DISPATCH[task.type];
    if (!enricher) {
      return { taskType: task.type, whyItMatters: genericWhyItMatters(task.type) };
    }
    const result = await Promise.race([
      enricher(task, businessId),
      timeout(3000),
    ]) as EnrichedContext;

    console.log(`${LOG_PREFIX} ${task.type} enriched in ${Date.now() - start}ms`);
    return result;
  } catch (err) {
    console.warn(`${LOG_PREFIX} ${task.type} enrichment failed (${Date.now() - start}ms):`, err);
    return {
      taskType: task.type,
      whyItMatters: 'Analysis unavailable — falling back to standard processing.',
    };
  }
}

type EnricherFn = (task: NailyTask, businessId: number) => Promise<EnrichedContext>;

const ENRICHER_DISPATCH: Record<string, EnricherFn> = {
  review_reply_needed: enrichReview,
  schedule_gap: enrichGap,
  rebook_opportunity: enrichRebook,
  no_show_alert: enrichNoShow,
  coupon_expiring: enrichCoupon,
  tech_utilization: enrichTechUtil,
};

function timeout(ms: number): Promise<never> {
  return new Promise((_, reject) =>
    setTimeout(() => reject(new Error(`Enrichment timed out after ${ms}ms`)), ms)
  );
}

function genericWhyItMatters(taskType: string): string {
  const defaults: Record<string, string> = {
    morning_brief: 'Daily overview of salon operations.',
    review_reply_needed: 'Unreplied reviews affect your online reputation.',
    schedule_gap: 'Open gaps represent lost revenue potential.',
    rebook_opportunity: 'Clients who haven\'t returned may need a nudge.',
    no_show_alert: 'No-shows disrupt scheduling and cost revenue.',
    coupon_expiring: 'Expiring promotions need action — extend, promote, or deactivate.',
    tech_utilization: 'Underutilized technicians indicate booking opportunities.',
  };
  return defaults[taskType] || 'Action may be needed.';
}

// ── Enricher 1: Review Sentiment ───────────────────────────

async function enrichReview(
  task: NailyTask,
  businessId: number
): Promise<EnrichedContext> {
  const reviewId = task.data?.reviewId as number | undefined;
  const rating = task.data?.rating as number | undefined;

  if (!reviewId) {
    return { taskType: task.type, whyItMatters: 'Review needs a response.' };
  }

  const review = (await readonlyQuery('business_review', 'findFirst', {
    where: { id: reviewId },
    select: { id: true, rating: true, content: true, title: true },
  }, businessId)) as any;

  if (!review?.content) {
    return { taskType: task.type, whyItMatters: 'Review needs a response.' };
  }

  const prompt = `You are a data extraction assistant. Given a salon review, extract:
1. Overall sentiment (positive/mixed/negative)
2. Sentiment score (1-10, where 10 is ecstatic)
3. Key things the client praised (array of short phrases)
4. Key things the client complained about (array of short phrases)
5. Emotional tone in one phrase (e.g., "frustrated but understanding")
6. Language: en, vi, or mixed

Review text: "${review.content}"
Star rating: ${review.rating ?? rating ?? 'unknown'}/5

Return ONLY valid JSON matching this schema:
{ "overall": "...", "score": N, "keyPraise": [...], "keyComplaint": [...], "emotionalTone": "...", "language": "..." }`;

  const result = await generateJSON<any>(prompt, llamaOpts(businessId));

  if (!result.success || !result.data) {
    return {
      taskType: task.type,
      whyItMatters: buildReviewWhyItMatters(review.rating),
    };
  }

  const d = result.data;
  const sentiment: SentimentAnalysis = {
    overall: validateEnum(d.overall, ['positive', 'mixed', 'negative'], 'mixed'),
    score: clamp(Number(d.score) || 5, 1, 10),
    keyPraise: Array.isArray(d.keyPraise) ? d.keyPraise.map(String) : [],
    keyComplaint: Array.isArray(d.keyComplaint) ? d.keyComplaint.map(String) : [],
    emotionalTone: typeof d.emotionalTone === 'string' ? d.emotionalTone : 'neutral',
    language: validateEnum(d.language, ['en', 'vi', 'mixed'], 'en'),
  };

  const whyItMatters = sentiment.overall === 'negative'
    ? `Negative review (sentiment ${sentiment.score}/10) — quick, empathetic response can recover the relationship.`
    : sentiment.overall === 'mixed'
      ? `Mixed review — acknowledging concerns while thanking praise shows you listen.`
      : `Positive review — a personal thank-you builds loyalty and encourages referrals.`;

  return { taskType: task.type, sentiment, whyItMatters };
}

function buildReviewWhyItMatters(rating: number | null | undefined): string {
  if (!rating) return 'Review needs a response.';
  if (rating <= 2) return 'Low-rated review — responding quickly shows you care about client experience.';
  if (rating === 3) return 'Mid-rated review — acknowledging concerns can convert this client into a promoter.';
  return 'Positive review — thanking the client reinforces loyalty.';
}

// ── Enricher 2: Gap Recovery (per candidate) ───────────────

async function enrichGap(
  task: NailyTask,
  businessId: number
): Promise<EnrichedContext> {
  const techId = task.data?.techId as number | undefined;
  const date = task.data?.date as string | undefined;
  const gapStart = task.data?.gapStart as string | undefined;
  const gapEnd = task.data?.gapEnd as string | undefined;

  if (!techId || !date) {
    return { taskType: task.type, whyItMatters: 'Open gap represents lost revenue.' };
  }

  const gapMinutes = gapStart && gapEnd
    ? timeToMinutes(gapEnd) - timeToMinutes(gapStart)
    : 0;

  const isToday = date === new Date().toISOString().split('T')[0];

  const whyItMatters = isToday
    ? `${gapMinutes} minutes of open time today — filling it recovers immediate revenue.`
    : `${gapMinutes} minutes open tomorrow — proactive outreach tonight can fill the slot.`;

  return {
    taskType: task.type,
    businessInsight: isToday
      ? 'Same-day gap — prioritize clients who live nearby or have flexible schedules.'
      : 'Next-day gap — evening outreach works best for tomorrow\'s openings.',
    whyItMatters,
  };
}

// ── Enricher 3: Warm Rebook ────────────────────────────────

async function enrichRebook(
  task: NailyTask,
  businessId: number
): Promise<EnrichedContext> {
  const clients = task.data?.clients as any[] | undefined;
  const clientCount = task.data?.clientCount as number | undefined;

  if (!clients || clients.length === 0) {
    return {
      taskType: task.type,
      whyItMatters: 'Clients who haven\'t returned may need a nudge.',
    };
  }

  const topClient = clients[0];
  const pattern = await buildClientPattern(topClient, businessId);

  const whyItMatters = pattern
    ? buildRebookWhyItMatters(pattern, topClient.customerName, clientCount || clients.length)
    : `${clientCount || clients.length} client(s) haven't returned in 30+ days — a personal message can re-engage them.`;

  return { taskType: task.type, clientPattern: pattern ?? undefined, whyItMatters };
}

async function buildClientPattern(
  client: any,
  businessId: number
): Promise<ClientPattern | null> {
  const userId = client.userId as number;
  if (!userId) return null;

  const completedAppts = (await readonlyQuery('appointment', 'findMany', {
    where: { customer_id: userId, status: 'completed' },
    select: {
      scheduled_date: true,
      services: { select: { service_id: true, technician_id: true } },
    },
    orderBy: { scheduled_date: 'desc' },
  }, businessId)) as any[];

  const noShowAppts = (await readonlyQuery('appointment', 'findMany', {
    where: { customer_id: userId, status: 'no_show' },
    select: { id: true },
  }, businessId)) as any[];

  const totalVisits = completedAppts.length;
  const noShowCount = noShowAppts.length;
  const totalAppts = totalVisits + noShowCount;

  // < 3 visits: skip Llama, return programmatic defaults
  if (totalVisits < 3) {
    const daysSince = client.daysSinceVisit ?? 30;
    return {
      visitFrequencyDays: null,
      daysSinceLastVisit: daysSince,
      isDue: daysSince > 28,
      daysOverdue: Math.max(0, daysSince - 28),
      preferredServices: client.lastService ? [client.lastService] : [],
      preferredTechId: null,
      preferredTechName: client.lastTechName || null,
      loyaltyLevel: 'new',
      noShowRate: totalAppts > 0 ? noShowCount / totalAppts : 0,
      totalVisits,
    };
  }

  // Build visit history for Llama
  const visitDates = completedAppts
    .map((a: any) => {
      const d = a.scheduled_date;
      return d instanceof Date ? d.toISOString().split('T')[0] : String(d).split('T')[0];
    })
    .slice(0, 20);

  const serviceCounts: Record<string, number> = {};
  for (const apt of completedAppts) {
    for (const svc of apt.services || []) {
      const sid = svc.service_id;
      if (sid) serviceCounts[sid] = (serviceCounts[sid] || 0) + 1;
    }
  }

  // Resolve service names
  const serviceIds = Object.keys(serviceCounts).map(Number).filter(Boolean);
  let serviceNameMap = new Map<number, string>();
  if (serviceIds.length > 0) {
    const services = (await readonlyQuery('business_custom_service', 'findMany', {
      where: { id: { in: serviceIds } },
      select: { id: true, name: true },
    }, businessId)) as any[];
    serviceNameMap = new Map(services.map((s: any) => [s.id, s.name]));
  }

  const serviceList = Object.entries(serviceCounts)
    .sort(([, a], [, b]) => b - a)
    .map(([sid, count]) => ({ service: serviceNameMap.get(Number(sid)) || `Service #${sid}`, count }));

  const lastVisitDate = visitDates[0] || 'unknown';
  const lastService = serviceList[0]?.service || 'unknown';

  const prompt = `Given this client's appointment history at a nail salon, extract:
1. Average days between visits (null if < 2 visits)
2. Days since last visit
3. Whether they're due/overdue
4. Days overdue (0 if not)
5. Their preferred services (most frequent)
6. Loyalty level: "new" (<3 visits), "regular" (3-8), "loyal" (9-20), "vip" (20+)

Client: ${client.customerName || 'Unknown'}
Total visits: ${totalVisits}
Last visit: ${lastVisitDate} for ${lastService}
Visit dates: [${visitDates.join(', ')}]
Services booked: [${serviceList.map(s => `{"service":"${s.service}","count":${s.count}}`).join(', ')}]

Return ONLY valid JSON matching this schema:
{ "visitFrequencyDays": N, "daysSinceLastVisit": N, "isDue": bool, "daysOverdue": N, "preferredServices": [...], "loyaltyLevel": "..." }`;

  const result = await generateJSON<any>(prompt, llamaOpts(businessId));

  if (!result.success || !result.data) {
    const daysSince = client.daysSinceVisit ?? 30;
    return {
      visitFrequencyDays: null,
      daysSinceLastVisit: daysSince,
      isDue: daysSince > 28,
      daysOverdue: Math.max(0, daysSince - 28),
      preferredServices: serviceList.slice(0, 3).map(s => s.service),
      preferredTechId: null,
      preferredTechName: client.lastTechName || null,
      loyaltyLevel: deriveLoyaltyLevel(totalVisits),
      noShowRate: totalAppts > 0 ? noShowCount / totalAppts : 0,
      totalVisits,
    };
  }

  const d = result.data;
  return {
    visitFrequencyDays: typeof d.visitFrequencyDays === 'number' ? d.visitFrequencyDays : null,
    daysSinceLastVisit: typeof d.daysSinceLastVisit === 'number' ? d.daysSinceLastVisit : (client.daysSinceVisit ?? 30),
    isDue: !!d.isDue,
    daysOverdue: Math.max(0, Number(d.daysOverdue) || 0),
    preferredServices: Array.isArray(d.preferredServices) ? d.preferredServices.map(String) : [],
    preferredTechId: null,
    preferredTechName: client.lastTechName || null,
    loyaltyLevel: validateEnum(d.loyaltyLevel, ['new', 'regular', 'loyal', 'vip'], deriveLoyaltyLevel(totalVisits)),
    noShowRate: totalAppts > 0 ? noShowCount / totalAppts : 0,
    totalVisits,
  };
}

function buildRebookWhyItMatters(
  pattern: ClientPattern,
  clientName: string,
  totalCandidates: number
): string {
  if (pattern.loyaltyLevel === 'vip' || pattern.loyaltyLevel === 'loyal') {
    return `${clientName} is a ${pattern.loyaltyLevel} client (${pattern.totalVisits} visits) and ${pattern.daysOverdue} days overdue — high priority to re-engage.`;
  }
  if (pattern.isDue) {
    return `${totalCandidates} client(s) overdue for a visit — ${clientName} is ${pattern.daysOverdue} days past their usual cycle.`;
  }
  return `${totalCandidates} client(s) haven't returned in 30+ days — a personal message can re-engage them.`;
}

// ── Enricher 4: No-Show Recovery ───────────────────────────

async function enrichNoShow(
  task: NailyTask,
  businessId: number
): Promise<EnrichedContext> {
  const appointmentId = task.data?.appointmentId as number | undefined;
  if (!appointmentId) {
    return { taskType: task.type, whyItMatters: 'No-show disrupts scheduling and costs revenue.' };
  }

  const appointment = (await readonlyQuery('appointment', 'findFirst', {
    where: { id: appointmentId },
    select: {
      customer_id: true,
      start_time: true,
      total_amount: true,
      participants: { select: { guest_name: true } },
    },
  }, businessId)) as any;

  if (!appointment?.customer_id) {
    return { taskType: task.type, whyItMatters: 'No-show disrupts scheduling and costs revenue.' };
  }

  const customerId = appointment.customer_id;
  const clientName = appointment.participants?.[0]?.guest_name || 'Client';

  const [completedAppts, noShowAppts] = await Promise.all([
    readonlyQuery('appointment', 'findMany', {
      where: { customer_id: customerId, status: 'completed' },
      select: { id: true },
    }, businessId) as Promise<any[]>,
    readonlyQuery('appointment', 'findMany', {
      where: { customer_id: customerId, status: 'no_show' },
      select: { id: true },
    }, businessId) as Promise<any[]>,
  ]);

  const completedCount = completedAppts.length;
  const noShowCount = noShowAppts.length;
  const totalAppts = completedCount + noShowCount;

  // Zero previous no-shows: skip Llama — programmatic shortcut
  if (noShowCount <= 1) {
    const clientPattern: ClientPattern = {
      visitFrequencyDays: null,
      daysSinceLastVisit: 0,
      isDue: false,
      daysOverdue: 0,
      preferredServices: [],
      preferredTechId: null,
      preferredTechName: null,
      loyaltyLevel: deriveLoyaltyLevel(completedCount),
      noShowRate: totalAppts > 0 ? noShowCount / totalAppts : 0,
      totalVisits: completedCount,
    };

    return {
      taskType: task.type,
      clientPattern,
      businessInsight: 'First-time miss — likely external reason.',
      whyItMatters: `${clientName} has ${completedCount} completed visit(s) and this is their first no-show — likely an honest miss. A friendly check-in is the right move.`,
    };
  }

  // Multiple no-shows: ask Llama
  const prompt = `Given this client's appointment history at a salon, determine:
1. Is this no-show UNUSUAL or part of a PATTERN?
2. Their no-show rate (0.0-1.0)
3. Total completed visits
4. A one-sentence assessment

Client: ${clientName}
Total appointments: ${totalAppts}
Completed: ${completedCount}
No-shows: ${noShowCount}
Today's status: Did not arrive for ${appointment.start_time || 'scheduled'} appointment

Return ONLY valid JSON:
{ "isUnusual": bool, "noShowRate": 0.X, "totalVisits": N, "assessment": "..." }`;

  const result = await generateJSON<any>(prompt, llamaOpts(businessId));

  const noShowRate = totalAppts > 0 ? noShowCount / totalAppts : 0;
  const clientPattern: ClientPattern = {
    visitFrequencyDays: null,
    daysSinceLastVisit: 0,
    isDue: false,
    daysOverdue: 0,
    preferredServices: [],
    preferredTechId: null,
    preferredTechName: null,
    loyaltyLevel: deriveLoyaltyLevel(completedCount),
    noShowRate,
    totalVisits: completedCount,
  };

  if (!result.success || !result.data) {
    return {
      taskType: task.type,
      clientPattern,
      whyItMatters: `${clientName} has ${noShowCount} no-show(s) out of ${totalAppts} appointments (${Math.round(noShowRate * 100)}% rate).`,
    };
  }

  const d = result.data;
  const assessment = typeof d.assessment === 'string' ? d.assessment : '';
  const isUnusual = !!d.isUnusual;

  return {
    taskType: task.type,
    clientPattern,
    businessInsight: assessment,
    whyItMatters: isUnusual
      ? `This no-show is unusual for ${clientName} — a courtesy check-in may recover the booking.`
      : `${clientName} has a pattern of no-shows (${Math.round(noShowRate * 100)}% rate) — consider a confirmation policy.`,
  };
}

// ── Enricher 5: Coupon Performance ─────────────────────────

async function enrichCoupon(
  task: NailyTask,
  businessId: number
): Promise<EnrichedContext> {
  const couponId = task.data?.couponId as number | undefined;
  const code = task.data?.code as string | undefined;

  if (!couponId) {
    return { taskType: task.type, whyItMatters: 'Expiring coupon needs action.' };
  }

  const coupon = (await readonlyQuery('coupon', 'findFirst', {
    where: { id: couponId },
    select: {
      id: true,
      name: true,
      code: true,
      discount_type: true,
      discount_value: true,
      usage_count: true,
      usage_limit: true,
      valid_from: true,
      valid_to: true,
    },
  }, businessId)) as any;

  if (!coupon) {
    return { taskType: task.type, whyItMatters: 'Expiring coupon needs action.' };
  }

  const now = new Date();
  const todayStr = now.toISOString().split('T')[0];

  // Fetch recent booking trends for context
  const thirtyDaysAgo = new Date(now);
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

  const recentBookings = (await readonlyQuery('appointment', 'count', {
    where: {
      status: { in: ['completed', 'confirmed', 'checked_in'] },
      scheduled_date: { gte: thirtyDaysAgo.toISOString() },
    },
  }, businessId)) as number;

  const discountStr = coupon.discount_type === 'percentage'
    ? `${coupon.discount_value}%`
    : `$${coupon.discount_value}`;

  const prompt = `Given this coupon performance data for a salon, analyze:
1. Why did the coupon underperform or overperform?
2. What service category does it target?
3. Is there a seasonal opportunity in the next 14 days?
4. A one-sentence performance note

Coupon: ${coupon.code || code}
Discount: ${discountStr}
Created: ${coupon.valid_from || 'unknown'}
Expires: ${coupon.valid_to || 'unknown'}
Times used: ${coupon.usage_count || 0} out of ${coupon.usage_limit || 'unlimited'}
Target service: all
Recent booking trends: ${recentBookings} bookings in last 30 days
Today's date: ${todayStr}

Return ONLY valid JSON:
{ "performanceReason": "...", "serviceCategory": "...", "seasonalOpportunity": "..." or null, "performanceNote": "..." }`;

  const result = await generateJSON<any>(prompt, llamaOpts(businessId));

  if (!result.success || !result.data) {
    const usagePct = coupon.usage_limit
      ? Math.round(((coupon.usage_count || 0) / coupon.usage_limit) * 100)
      : null;
    return {
      taskType: task.type,
      performanceNote: usagePct !== null ? `${usagePct}% of usage limit reached.` : undefined,
      whyItMatters: `Coupon "${coupon.code}" is expiring — decide whether to promote, extend, or deactivate.`,
    };
  }

  const d = result.data;
  return {
    taskType: task.type,
    businessInsight: typeof d.performanceReason === 'string' ? d.performanceReason : undefined,
    seasonalContext: typeof d.seasonalOpportunity === 'string' ? d.seasonalOpportunity : undefined,
    performanceNote: typeof d.performanceNote === 'string' ? d.performanceNote : undefined,
    whyItMatters: typeof d.performanceReason === 'string'
      ? `${d.performanceReason} — act before expiry to maximize value.`
      : `Coupon "${coupon.code}" is expiring — decide whether to promote, extend, or deactivate.`,
  };
}

// ── Enricher 6: Tech Utilization ───────────────────────────

async function enrichTechUtil(
  task: NailyTask,
  businessId: number
): Promise<EnrichedContext> {
  const techId = task.data?.techId as number | undefined;
  if (!techId) {
    return { taskType: task.type, whyItMatters: 'Underutilized technician — booking opportunities available.' };
  }

  const tech = (await readonlyQuery('technician', 'findFirst', {
    where: { id: techId },
    select: { id: true, full_name: true },
  }, businessId)) as any;

  if (!tech) {
    return { taskType: task.type, whyItMatters: 'Underutilized technician — booking opportunities available.' };
  }

  const now = new Date();
  const todayStr = now.toISOString().split('T')[0];
  const dayOfWeek = now.toLocaleDateString('en-US', { weekday: 'long' });

  // Today's utilization from task data
  const todayUtil = typeof task.data?.utilizationPct === 'number'
    ? task.data.utilizationPct
    : undefined;

  // Last 30 days average for this tech
  const thirtyDaysAgo = new Date(now);
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

  const techServices = (await readonlyQuery('appointment_service', 'findMany', {
    where: {
      technician_id: techId,
      appointment: {
        business_id: businessId,
        scheduled_date: { gte: thirtyDaysAgo.toISOString(), lt: `${todayStr}T00:00:00.000Z` },
        status: { in: ['completed', 'confirmed', 'checked_in'] },
      },
    },
    select: {
      duration_minutes: true,
      service_start_time: true,
      service_end_time: true,
      appointment: { select: { scheduled_date: true } },
    },
  }, businessId)) as any[];

  // Group by day to compute averages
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
  const avgPct = Math.round((avgDailyMinutes / 480) * 100); // 8h = 480 min

  // Top services for this tech
  const topServices = (await readonlyQuery('appointment_service', 'findMany', {
    where: {
      technician_id: techId,
      appointment: { business_id: businessId, status: 'completed' },
    },
    select: { service_id: true },
    take: 100,
  }, businessId)) as any[];

  const svcCounts: Record<number, number> = {};
  for (const s of topServices) {
    if (s.service_id) svcCounts[s.service_id] = (svcCounts[s.service_id] || 0) + 1;
  }

  const topSvcIds = Object.entries(svcCounts)
    .sort(([, a], [, b]) => b - a)
    .slice(0, 5)
    .map(([id]) => Number(id));

  let topSvcNames: string[] = [];
  if (topSvcIds.length > 0) {
    const svcs = (await readonlyQuery('business_custom_service', 'findMany', {
      where: { id: { in: topSvcIds } },
      select: { id: true, name: true },
    }, businessId)) as any[];
    const nameMap = new Map(svcs.map((s: any) => [s.id, s.name]));
    topSvcNames = topSvcIds.map(id => nameMap.get(id) || `Service #${id}`);
  }

  const serviceStr = topSvcNames.length > 0
    ? topSvcNames.map((name, i) => `{"service":"${name}","count":${svcCounts[topSvcIds[i]] || 0}}`).join(', ')
    : 'none';

  const prompt = `Given this technician's utilization data, extract:
1. Is this a tech-specific problem or a slow-day problem?
2. What are their strongest services?
3. A one-sentence insight

Technician: ${tech.full_name}
Utilization today: ${todayUtil ?? 'unknown'}%
Average daily utilization (last 30 days): ${avgPct}%
Today is: ${dayOfWeek}
Top services: [${serviceStr}]

Return ONLY valid JSON:
{ "problemType": "tech_specific" | "slow_day" | "normal_variance", "strongestServices": [...], "insight": "..." }`;

  const result = await generateJSON<any>(prompt, llamaOpts(businessId));

  if (!result.success || !result.data) {
    return {
      taskType: task.type,
      whyItMatters: `${tech.full_name} is underbooked — their top skills (${topSvcNames.slice(0, 3).join(', ') || 'various services'}) could attract more clients.`,
    };
  }

  const d = result.data;
  const problemType = validateEnum(d.problemType, ['tech_specific', 'slow_day', 'normal_variance'], 'tech_specific');
  const strongestServices = Array.isArray(d.strongestServices) ? d.strongestServices.map(String) : topSvcNames;
  const insight = typeof d.insight === 'string' ? d.insight : '';

  const whyItMatters = problemType === 'slow_day'
    ? `${dayOfWeek} tends to be slow — salon-wide promotion could help all techs, not just ${tech.full_name}.`
    : problemType === 'normal_variance'
      ? `${tech.full_name}'s utilization is within normal range — no immediate action needed.`
      : `${tech.full_name} is specifically underbooked — targeted outreach for their specialties (${strongestServices.slice(0, 3).join(', ')}) can help.`;

  return {
    taskType: task.type,
    businessInsight: insight || undefined,
    whyItMatters,
  };
}

// ── Shared helpers ─────────────────────────────────────────

function validateEnum<T extends string>(value: unknown, allowed: T[], fallback: T): T {
  if (typeof value === 'string' && (allowed as string[]).includes(value)) return value as T;
  return fallback;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function deriveLoyaltyLevel(totalVisits: number): 'new' | 'regular' | 'loyal' | 'vip' {
  if (totalVisits < 3) return 'new';
  if (totalVisits <= 8) return 'regular';
  if (totalVisits <= 20) return 'loyal';
  return 'vip';
}

function timeToMinutes(time: string): number {
  if (!time) return 0;
  const parts = time.split(':');
  return parseInt(parts[0], 10) * 60 + parseInt(parts[1], 10);
}
