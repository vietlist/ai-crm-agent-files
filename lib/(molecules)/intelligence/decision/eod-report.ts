/**
 * Decision Engine — EOD Report Plan (Plan 8)
 *
 * When the scanner detects it's end-of-day, this module:
 *  1. Receives EODData from the scanner (all deterministic)
 *  2. Calculates day-of-week average revenue comparison
 *  3. Uses Llama for pattern extraction (revenue vs avg, main driver/drag)
 *  4. Uses Opus for strategic summary + 3 action suggestions
 *  5. Returns an ActionPlan with ACKNOWLEDGE + optional link to gap recovery
 */

import type { NailyTask } from '../naily-tasks';
import type { EODData } from '../naily-tasks';
import type { ActionPlan, ProposedAction } from './types';
import { generateJSON } from '@/lib/(atoms)/ai/bedrock';
import { readonlyQuery } from '@/lib/businessDb';
import { generateFingerprint } from './fingerprint';

const LOG_PREFIX = '[EODReport]';

const LLAMA_OPTS = { model: 'llama' as const, maxTokens: 512, temperature: 0.2, feature: 'intelligence:eod-report' };
const OPUS_OPTS = { model: 'opus' as const, maxTokens: 1024, temperature: 0.4, feature: 'intelligence:eod-report' };

// ── Main planner ───────────────────────────────────────────

export async function planEODReport(
  task: NailyTask,
  businessId: number
): Promise<ActionPlan | null> {
  const eod = task.data as unknown as EODData;
  if (!eod || !eod.todayStr) {
    console.warn(`${LOG_PREFIX} No EOD data in task — aborting`);
    return null;
  }

  console.log(`${LOG_PREFIX} Planning EOD report for ${eod.todayStr} (${eod.dayOfWeek})`);

  // Step 1 — Day-of-week average for revenue comparison
  let avgRevenue = 0;
  try {
    avgRevenue = await getDayOfWeekAvgRevenue(businessId, eod.todayStr);
    console.log(`${LOG_PREFIX} Day-of-week avg revenue: $${avgRevenue}`);
  } catch (err) {
    console.warn(`${LOG_PREFIX} Failed to get day-of-week average:`, err);
  }

  // Step 2 — Llama pattern extraction
  let llamaResult: LlamaPatterns = {
    revenueVsAvg: 'N/A',
    mainPositive: 'No data',
    mainNegative: 'No data',
    techPattern: null,
  };
  try {
    llamaResult = await extractPatterns(eod, avgRevenue);
    console.log(`${LOG_PREFIX} Llama patterns: revenue ${llamaResult.revenueVsAvg}`);
  } catch (err) {
    console.warn(`${LOG_PREFIX} Llama pattern extraction failed:`, err);
  }

  // Step 3 — Opus strategic summary
  let opusResult: OpusSummary = {
    summary: `Today: ${eod.completedCount} completed appointments, $${eod.netRevenue} net revenue. Tomorrow: ${eod.tomorrowBookingCount} bookings.`,
    keyWin: eod.completedCount > 0 ? `${eod.completedCount} appointments completed` : 'Business stayed open',
    watchItem: eod.tomorrowRisks.length > 0 ? eod.tomorrowRisks[0] : 'No major concerns',
    suggestedActions: ['Review tomorrow\'s schedule', 'Check inventory', 'Follow up with no-shows'],
  };
  try {
    opusResult = await generateStrategicSummary(eod, llamaResult, avgRevenue);
    console.log(`${LOG_PREFIX} Opus summary generated`);
  } catch (err) {
    console.warn(`${LOG_PREFIX} Opus strategic summary failed, using fallback:`, err);
  }

  // Step 4 — Build ActionPlan
  const fingerprint = generateFingerprint('eod_report', `eod:${eod.todayStr}`, eod.todayStr);

  const actions: ProposedAction[] = [
    {
      id: `action_${Date.now()}_ack`,
      actionType: 'ACKNOWLEDGE',
      status: 'proposed',
      label: 'Acknowledge',
    },
  ];

  if (eod.tomorrowRisks.length > 0) {
    actions.push({
      id: `action_${Date.now()}_gap`,
      actionType: 'ACKNOWLEDGE',
      status: 'proposed',
      label: 'Run Gap Recovery for Tomorrow',
      metadata: { linkToTask: 'schedule_gap' },
    });
  }

  const plan: ActionPlan = {
    taskId: task.id,
    taskType: 'eod_report',
    fingerprint,
    actions,
    context: {
      completedCount: eod.completedCount,
      cancelledCount: eod.cancelledCount,
      noShowCount: eod.noShowCount,
      walkInCount: eod.walkInCount,
      totalRevenue: eod.totalRevenue,
      netRevenue: eod.netRevenue,
      lostRevenue: eod.lostRevenue,
      totalCommissions: eod.totalCommissions,
      totalSupplyCost: eod.totalSupplyCost,
      totalDiscounts: eod.totalDiscounts,
      techEarnings: eod.techEarnings,
      topServices: eod.topServices,
      newReviewCount: eod.newReviewCount,
      avgNewRating: eod.avgNewRating,
      couponRedemptionCount: eod.couponRedemptionCount,
      totalDiscountGiven: eod.totalDiscountGiven,
      tomorrowBookingCount: eod.tomorrowBookingCount,
      tomorrowBookingsByHour: eod.tomorrowBookingsByHour,
      tomorrowRisks: eod.tomorrowRisks,

      socialActivity: eod.socialActivity ?? null,

      avgDayRevenue: avgRevenue,
      revenueVsAvg: llamaResult.revenueVsAvg,
      mainPositive: llamaResult.mainPositive,
      mainNegative: llamaResult.mainNegative,
      techPattern: llamaResult.techPattern,

      reasoning: opusResult.summary,
      keyWin: opusResult.keyWin,
      watchItem: opusResult.watchItem,
      suggestedActions: opusResult.suggestedActions,
    },
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString(),
  };

  console.log(`${LOG_PREFIX} Plan created with ${actions.length} action(s)`);
  return plan;
}

// ── Day-of-week average revenue ────────────────────────────

async function getDayOfWeekAvgRevenue(businessId: number, todayStr: string): Promise<number> {
  const sameDayDates = getLast4SameWeekdayDates(todayStr);
  if (sameDayDates.length === 0) return 0;

  const revenues: number[] = [];
  for (const dateStr of sameDayDates) {
    const sales = await readonlyQuery('sales_material', 'findMany', {
      where: {
        scheduled_date: { gte: `${dateStr}T00:00:00Z`, lt: `${dateStr}T23:59:59Z` },
        payment_status: 'paid',
      },
      select: { total_amount: true },
    }, businessId) as any[];

    const dayTotal = sales.reduce((s: number, r: any) => s + (parseFloat(r.total_amount) || 0), 0);
    revenues.push(dayTotal);
  }

  if (revenues.length === 0) return 0;
  return Math.round((revenues.reduce((s, r) => s + r, 0) / revenues.length) * 100) / 100;
}

function getLast4SameWeekdayDates(todayStr: string): string[] {
  const today = new Date(todayStr + 'T12:00:00Z');
  const dates: string[] = [];
  for (let w = 1; w <= 4; w++) {
    const d = new Date(today);
    d.setDate(d.getDate() - w * 7);
    dates.push(d.toISOString().split('T')[0]);
  }
  return dates;
}

// ── Llama: Pattern extraction ──────────────────────────────

interface LlamaPatterns {
  revenueVsAvg: string;
  mainPositive: string;
  mainNegative: string;
  techPattern: string | null;
}

async function extractPatterns(eod: EODData, avgRevenue: number): Promise<LlamaPatterns> {
  const prompt = `Given today's salon performance data, extract key patterns:
1. Was revenue above or below the day-of-week average? By what %?
2. What was the main positive driver today?
3. What was the main negative drag today?
4. Any notable pattern in the tech earnings?

Today's data:
- Completed: ${eod.completedCount}, Cancelled: ${eod.cancelledCount}, No-shows: ${eod.noShowCount}, Walk-ins: ${eod.walkInCount}
- Total revenue: $${eod.totalRevenue}, Net revenue: $${eod.netRevenue}
- Lost revenue (cancels+no-shows): $${eod.lostRevenue}
- Commissions: $${eod.totalCommissions}, Supply costs: $${eod.totalSupplyCost}
- Tech earnings: ${JSON.stringify(eod.techEarnings.slice(0, 5))}
- Reviews: ${eod.newReviewCount} (avg ${eod.avgNewRating}★)
- Coupons: ${eod.couponRedemptionCount} redeemed ($${eod.totalDiscountGiven})
Day-of-week average revenue: $${avgRevenue}

Return ONLY valid JSON:
{
  "revenueVsAvg": "+12%" or "-14%" or "N/A",
  "mainPositive": "...",
  "mainNegative": "...",
  "techPattern": "..." or null
}`;

  const result = await generateJSON<LlamaPatterns>(prompt, LLAMA_OPTS);
  if (!result.success || !result.data) {
    throw new Error(`Llama extraction failed: ${result.error || 'no data'}`);
  }
  return result.data;
}

// ── Opus: Strategic summary ────────────────────────────────

interface OpusSummary {
  summary: string;
  keyWin: string;
  watchItem: string;
  suggestedActions: string[];
}

async function generateStrategicSummary(
  eod: EODData,
  patterns: LlamaPatterns,
  avgRevenue: number,
): Promise<OpusSummary> {
  const prompt = `You are Naily, the AI salon receptionist. You're writing the end-of-day summary for the owner.

TODAY'S PERFORMANCE:
- ${eod.completedCount} completed appointments ($${eod.totalRevenue} gross, $${eod.netRevenue} net)
- ${eod.cancelledCount} cancelled, ${eod.noShowCount} no-shows ($${eod.lostRevenue} lost)
- ${eod.walkInCount} walk-ins
- ${eod.newReviewCount} new reviews (avg ${eod.avgNewRating}★)
- ${eod.couponRedemptionCount} coupons redeemed ($${eod.totalDiscountGiven} in discounts)
- Day-of-week average: $${avgRevenue}

TOP EARNERS:
${eod.techEarnings.slice(0, 3).map((t, i) => `${i + 1}. ${t.techName} — $${t.totalAmount} (${t.appointmentCount} appts)`).join('\n')}

PATTERNS (from analysis):
- Revenue vs avg: ${patterns.revenueVsAvg}
- Main positive: ${patterns.mainPositive}
- Main negative: ${patterns.mainNegative}
${patterns.techPattern ? `- Tech pattern: ${patterns.techPattern}` : ''}

TOMORROW'S OUTLOOK:
${eod.tomorrowBookingCount} confirmed bookings
${eod.tomorrowRisks.length > 0 ? eod.tomorrowRisks.join('\n') : 'No major risks detected'}
${eod.socialActivity && eod.socialActivity.repliesToday > 0 ? `
SOCIAL MEDIA AI ACTIVITY:
- AI replied to ${eod.socialActivity.repliesToday} social interactions today (${eod.socialActivity.repliesThisWeek} this week, ${eod.socialActivity.repliesThisMonth} this month)
- Breakdown: ${Object.entries(eod.socialActivity.sentBySource).filter(([, v]) => v > 0).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`).join(', ') || 'N/A'}
${eod.socialActivity.totalFailed > 0 ? `- ${eod.socialActivity.totalFailed} failed reply attempt(s)` : ''}` : ''}

Tell me:
1. A 2-3 sentence summary of how today went (conversational, specific, reference actual numbers)
2. One key win to celebrate
3. One thing to watch for tomorrow
4. 3 specific action suggestions for tomorrow (each one sentence)

Return ONLY valid JSON:
{
  "summary": "...",
  "keyWin": "...",
  "watchItem": "...",
  "suggestedActions": ["...", "...", "..."]
}`;

  const result = await generateJSON<OpusSummary>(prompt, OPUS_OPTS);
  if (!result.success || !result.data) {
    throw new Error(`Opus summary failed: ${result.error || 'no data'}`);
  }
  return result.data;
}
