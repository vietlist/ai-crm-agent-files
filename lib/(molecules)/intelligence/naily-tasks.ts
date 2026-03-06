/**
 * Naily Task Engine — Deterministic Salon Operations Scanner
 *
 * Runs programmatic queries (zero LLM hallucination) for each known
 * task type, then uses LLM only to compose the human-readable card text.
 *
 * Each scanner returns raw data. The formatter turns it into task cards.
 */

import jwt from 'jsonwebtoken';
import { readonlyQuery } from '@/lib/businessDb';
import { scanSocialCalendar, type SocialCalendarStatus } from '@/lib/(molecules)/intelligence/social-calendar-engine';

// ── Types ──────────────────────────────────────────────────

export type TaskUrgency = 'high' | 'medium' | 'low' | 'info';

export interface NailyTask {
  id: string;
  type: string;
  title: string;
  urgency: TaskUrgency;
  details: string;
  suggestedAction: string;
  data?: Record<string, unknown>;
}

export interface TaskScanResult {
  tasks: NailyTask[];
  scannedAt: string;
  businessId: number;
  scanDurationMs: number;
  errors: string[];
  activeScanners?: string[];
  scanDate?: string;
  timezone?: string;
}

// ── Raw data types from scanners ───────────────────────────

interface GapInfo {
  techName: string;
  techId: number;
  gapStart: string;
  gapEnd: string;
  gapMinutes: number;
  date: string;
}

interface TechDaySummary {
  techId: number;
  techName: string;
  date: string;
  bookedMinutes: number;
  totalAvailableMinutes: number;
  utilizationPct: number;
  appointmentCount: number;
  gaps: GapInfo[];
}

interface GapScanResult {
  gaps: GapInfo[];
  techSummaries: TechDaySummary[];
  scannedDays: string[];
}

interface NoShowInfo {
  appointmentId: number;
  scheduledDate: string;
  startTime: string;
  endTime: string;
  customerName: string;
  totalAmount: string;
  minutesLate: number;
}

interface ReviewInfo {
  reviewId: number;
  rating: number;
  title: string;
  content: string;
  createdAt: string;
  technicianName: string | null;
}

interface CouponInfo {
  couponId: number;
  name: string;
  code: string;
  discountType: string;
  discountValue: string;
  usageCount: number;
  usageLimit: number | null;
  validTo: string;
  daysUntilExpiry: number;
}

interface RebookClient {
  userId: number;
  customerName: string;
  lastVisitDate: string;
  daysSinceVisit: number;
  lastService: string;
  lastTechName: string;
}

interface TechUtilization {
  techId: number;
  techName: string;
  bookedMinutes: number;
  totalAvailableMinutes: number;
  utilizationPct: number;
  appointmentCount: number;
}

interface SalonBrief {
  totalAppointmentsToday: number;
  confirmedToday: number;
  completedToday: number;
  cancelledToday: number;
  noShowToday: number;
  checkedInToday: number;
  pendingToday: number;
  techsOnDuty: number;
  totalTechs: number;
  gapCount: number;
  unrepliedReviews: number;
  expiringCoupons: number;
  rebookCandidates: number;
}

interface FirstTimeWelcome {
  appointmentId: number;
  userId: number;
  customerName: string;
  phone: string;
  serviceName: string;
  techName: string;
  appointmentTime: string;
  scheduledDate: string;
}

interface BirthdayClient {
  userId: number;
  customerName: string;
  phone: string;
  birthday: string;
  daysUntilBirthday: number;
  lastVisitDate: string | null;
  totalVisits: number;
}

// ── Story opportunity types ────────────────────────────────

interface StoryOpportunityReview {
  reviewId: number;
  rating: number;
  content: string;
  technicianName: string | null;
  createdAt: string;
}

// ── Walk-in types ──────────────────────────────────────────

interface TechSlot {
  techId: number;
  techName: string;
  freeNow: boolean;
  freeInMinutes: number;
  freeUntil: string;
  freeMinutes: number;
  specialties: number[];
}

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

type WaitScenario = 'start_service' | 'create_booking' | 'assign_tech';

interface WalkInInfo {
  checkinId: number;
  guestName: string;
  guestPhone: string | null;
  userId: number | null;
  checkedInAt: string;
  minutesWaiting: number;
  source: string;
  clientHistory: WalkInClientHistory | null;
  availableTechs: TechSlot[];
  checkinSource: 'walkin' | 'appointment';
  queuePosition: number;
  estimatedWaitMinutes: number;
  appointmentDetails: AppointmentDetails | null;
  waitScenario: WaitScenario;
  serviceIds: number[];
}

// ── EOD Report types ───────────────────────────────────────

export interface EODData {
  completedCount: number;
  cancelledCount: number;
  noShowCount: number;
  walkInCount: number;
  totalRevenue: number;
  netRevenue: number;
  totalCommissions: number;
  totalSupplyCost: number;
  totalDiscounts: number;
  lostRevenue: number;

  techEarnings: Array<{
    techId: number;
    techName: string;
    appointmentCount: number;
    totalAmount: number;
    netRevenue: number;
  }>;

  topServices: Array<{
    serviceId: number;
    count: number;
  }>;

  newReviewCount: number;
  avgNewRating: number;

  couponRedemptionCount: number;
  totalDiscountGiven: number;

  tomorrowBookingCount: number;
  tomorrowBookingsByHour: Record<string, number>;
  tomorrowTechBlocks: Array<{ techId: number; title: string; allDay: boolean }>;
  tomorrowRisks: string[];

  socialActivity?: {
    totalSent: number;
    totalFailed: number;
    totalSkipped: number;
    totalPending: number;
    sentBySource: Record<string, number>;
    repliesToday: number;
    repliesThisWeek: number;
    repliesThisMonth: number;
    starRatingBreakdown?: Record<string, number>;
  } | null;

  todayStr: string;
  dayOfWeek: string;
}

// ── Marketing Opportunity types ────────────────────────────

interface MarketingOpportunity {
  opportunityType: 'trending_service' | 'review_milestone' | 'seasonal' | 'star_performer' | 'slow_period' | 'new_service_launch' | 'low_review_count' | 'blog_needed';
  [key: string]: unknown;
}

// ── Revenue Pattern types ─────────────────────────────────

interface RevenuePattern {
  periodStart: string;
  periodEnd: string;
  weeksAnalyzed: number;
  totalRevenue: number;
  avgWeeklyRevenue: number;
  avgDailyRevenue: number;
  avgTicketSize: number;
  totalAppointments: number;
  trend: 'growing' | 'stable' | 'declining';
  trendPercent: number;
  recentWeeks: Array<{
    weekLabel: string;
    revenue: number;
    appointments: number;
    avgTicket: number;
  }>;
  bestRevenueDay: { day: string; avgRevenue: number };
  worstRevenueDay: { day: string; avgRevenue: number };
  topServicesByRevenue: Array<{
    name: string;
    totalRevenue: number;
    count: number;
    avgPrice: number;
  }>;
  paymentBreakdown: Array<{
    method: string;
    count: number;
    total: number;
    percent: number;
  }>;
  totalDiscounts: number;
  discountPercent: number;
  heavyDiscountDays: number;
  anomalies: Array<{
    type: 'revenue_drop' | 'revenue_spike' | 'heavy_discount' | 'low_ticket';
    description: string;
    date?: string;
    severity: 'info' | 'warning';
  }>;
  insight: string;
}

// ── Staff Performance types ──────────────────────────────

interface TechScorecard {
  techId: number;
  name: string;
  status: string;
  totalAppointments: number;
  completedAppointments: number;
  noShows: number;
  noShowRate: number;
  cancellations: number;
  totalRevenue: number;
  avgRevenuePerAppointment: number;
  commissionRate: number | null;
  estimatedCommission: number;
  totalBookedMinutes: number;
  utilizationPercent: number;
  topServices: Array<{ name: string; count: number; revenue: number }>;
  avgRating: number | null;
  revenueRank: number;
  volumeRank: number;
  utilizationRank: number;
}

interface StaffPerformanceData {
  periodWeeks: number;
  totalTechs: number;
  scorecards: TechScorecard[];
  topPerformer: { name: string; reason: string };
  attentionNeeded: Array<{ name: string; issue: string }>;
  teamInsight: string;
}

// ── Scanner registry (maps task type → scanner function key) ──

export const SCANNER_TYPES = [
  'schedule_gap',
  'no_show_alert',
  'review_reply_needed',
  'coupon_expiring',
  'rebook_opportunity',
  'tech_utilization',
  'morning_brief',
  'eod_report',
  'walkin_detected',
  'marketing_opportunity',
  'pricing_optimizer',
  'demand_prediction',
  'revenue_pattern',
  'staff_performance',
  'social_calendar',
  'first_time_welcome',
  'client_birthday',
  'review_story_opportunity',
] as const;

export type ScannerType = typeof SCANNER_TYPES[number];

export interface ScanOptions {
  scanners?: ScannerType[];
  /** Override the scan date (YYYY-MM-DD). When set, time gates like isEODTime are bypassed. */
  scanDate?: string;
}

// ── Timezone helper ─────────────────────────────────────────

function getBusinessLocalDate(timezone: string, referenceDate?: Date): { todayStr: string; now: Date; dayOfWeek: string; currentHour: number } {
  const ref = referenceDate ?? new Date();
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const todayStr = formatter.format(ref);
  const hourFormatter = new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: 'numeric', hour12: false });
  const currentHour = parseInt(hourFormatter.format(ref), 10);
  const dayFormatter = new Intl.DateTimeFormat('en-US', { timeZone: timezone, weekday: 'long' });
  const dayOfWeek = dayFormatter.format(ref).toLowerCase();
  return { todayStr, now: ref, dayOfWeek, currentHour };
}

// ── Main entry point ───────────────────────────────────────

export async function runNailyTaskScan(
  businessId: number,
  options?: ScanOptions
): Promise<TaskScanResult> {
  const start = Date.now();
  const errors: string[] = [];
  const allTasks: NailyTask[] = [];

  // Fetch business timezone
  const bizRecord = await readonlyQuery('new_business', 'findFirst', {
    where: {},
    select: { timezone: true, operating_hours: true },
  }, businessId) as any;

  const tz = bizRecord?.timezone || 'America/New_York';
  const dateOverride = options?.scanDate;

  const local = dateOverride
    ? { todayStr: dateOverride, now: new Date(), dayOfWeek: new Date(dateOverride + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long' }).toLowerCase(), currentHour: 23 }
    : getBusinessLocalDate(tz);

  const { todayStr, now } = local;

  const tomorrow = new Date(todayStr + 'T12:00:00Z');
  tomorrow.setDate(tomorrow.getDate() + 1);
  const tomorrowStr = tomorrow.toISOString().split('T')[0];

  const skipTimeGates = !!dateOverride;

  const active = new Set<ScannerType>(options?.scanners ?? SCANNER_TYPES);
  const should = (t: ScannerType) => active.has(t);

  console.log(`[NailyTasks] biz=${businessId} tz=${tz} date=${todayStr}${dateOverride ? ' [DATE OVERRIDE]' : ''} scanners=${active.size}: ${[...active].join(', ')}`);

  // Run only the requested scanners in parallel
  const [
    gapResult,
    noShowResult,
    reviewResult,
    couponResult,
    rebookResult,
    techUtilResult,
    briefResult,
    eodResult,
    walkInResult,
    marketingResult,
    pricingResult,
    demandResult,
    revenueResult,
    staffResult,
    welcomeResult,
    birthdayResult,
    storyOpportunityResult,
  ] = await Promise.allSettled([
    (should('schedule_gap') || should('tech_utilization')) ? scanGaps(businessId, todayStr, tomorrowStr) : Promise.resolve({ gaps: [], techSummaries: [], scannedDays: [] } as GapScanResult),
    should('no_show_alert')       ? scanNoShows(businessId, todayStr, now)      : Promise.resolve([]),
    should('review_reply_needed') ? scanUnrepliedReviews(businessId)            : Promise.resolve([]),
    should('coupon_expiring')     ? scanExpiringCoupons(businessId, now)        : Promise.resolve([]),
    should('rebook_opportunity')  ? scanRebookOpportunities(businessId, now)    : Promise.resolve([]),
    Promise.resolve([]),
    should('morning_brief')       ? scanBrief(businessId, todayStr)            : Promise.resolve(null),
    should('eod_report')          ? scanEODReport(businessId, todayStr, skipTimeGates) : Promise.resolve(null),
    should('walkin_detected')     ? scanWalkIns(businessId, todayStr)          : Promise.resolve([]),
    should('marketing_opportunity') ? scanMarketingOpportunities(businessId, todayStr) : Promise.resolve([]),
    should('pricing_optimizer')   ? scanPricingOptimizer(businessId, todayStr) : Promise.resolve([]),
    should('demand_prediction')   ? scanDemandPrediction(businessId, todayStr) : Promise.resolve(null),
    should('revenue_pattern')    ? scanRevenuePattern(businessId, todayStr)  : Promise.resolve(null),
    should('staff_performance')  ? scanStaffPerformance(businessId, todayStr): Promise.resolve(null),
    should('first_time_welcome') ? scanFirstTimeWelcome(businessId, todayStr, tomorrowStr) : Promise.resolve([]),
    should('client_birthday')    ? scanClientBirthdays(businessId, todayStr)  : Promise.resolve([]),
    should('review_story_opportunity') ? scanStoryOpportunities(businessId) : Promise.resolve([]),
  ]);

  // Collect raw data from each scanner
  const gapScanResult: GapScanResult = gapResult.status === 'fulfilled' ? gapResult.value : (errors.push(`Gap scan: ${(gapResult as PromiseRejectedResult).reason}`), { gaps: [], techSummaries: [], scannedDays: [] });
  const gaps = gapScanResult.gaps;
  const noShows = noShowResult.status === 'fulfilled' ? noShowResult.value : (errors.push(`No-show scan: ${(noShowResult as PromiseRejectedResult).reason}`), []);
  const reviews = reviewResult.status === 'fulfilled' ? reviewResult.value : (errors.push(`Review scan: ${(reviewResult as PromiseRejectedResult).reason}`), []);
  const coupons = couponResult.status === 'fulfilled' ? couponResult.value : (errors.push(`Coupon scan: ${(couponResult as PromiseRejectedResult).reason}`), []);
  const rebookClients = rebookResult.status === 'fulfilled' ? rebookResult.value : (errors.push(`Rebook scan: ${(rebookResult as PromiseRejectedResult).reason}`), []);
  // Tech utilization now comes from the unified gap scanner
  const techUtil: TechUtilization[] = gapScanResult.techSummaries
    .filter(s => s.date === todayStr)
    .map(s => ({ techId: s.techId, techName: s.techName, bookedMinutes: s.bookedMinutes, totalAvailableMinutes: s.totalAvailableMinutes, utilizationPct: s.utilizationPct, appointmentCount: s.appointmentCount }));
  const brief = briefResult.status === 'fulfilled' ? briefResult.value : null;
  const eod = eodResult.status === 'fulfilled' ? eodResult.value : (eodResult.status === 'rejected' && errors.push(`EOD scan: ${(eodResult as PromiseRejectedResult).reason}`), null);
  const walkIns = walkInResult.status === 'fulfilled' ? walkInResult.value : (errors.push(`Walk-in scan: ${(walkInResult as PromiseRejectedResult).reason}`), []);
  const marketingOpps = marketingResult.status === 'fulfilled' ? marketingResult.value : (errors.push(`Marketing scan: ${(marketingResult as PromiseRejectedResult).reason}`), []);
  const pricingInsights = pricingResult.status === 'fulfilled' ? pricingResult.value : (errors.push(`Pricing scan: ${(pricingResult as PromiseRejectedResult).reason}`), []);
  const demandPrediction = demandResult.status === 'fulfilled' ? demandResult.value : (demandResult.status === 'rejected' && errors.push(`Demand scan: ${(demandResult as PromiseRejectedResult).reason}`), null);
  const revenuePattern = revenueResult.status === 'fulfilled' ? revenueResult.value : (revenueResult.status === 'rejected' && errors.push(`Revenue scan: ${(revenueResult as PromiseRejectedResult).reason}`), null);
  const staffPerformance = staffResult.status === 'fulfilled' ? staffResult.value : (staffResult.status === 'rejected' && errors.push(`Staff scan: ${(staffResult as PromiseRejectedResult).reason}`), null);
  const welcomes = welcomeResult.status === 'fulfilled' ? welcomeResult.value : (errors.push(`Welcome scan: ${(welcomeResult as PromiseRejectedResult).reason}`), []);
  const birthdays = birthdayResult.status === 'fulfilled' ? birthdayResult.value : (errors.push(`Birthday scan: ${(birthdayResult as PromiseRejectedResult).reason}`), []);
  const storyOpportunities = storyOpportunityResult.status === 'fulfilled' ? storyOpportunityResult.value : (errors.push(`Story opportunity scan: ${(storyOpportunityResult as PromiseRejectedResult).reason}`), []);

  // Social calendar scanner runs AFTER marketing (depends on its results)
  let socialCalendarStatus: SocialCalendarStatus | null = null;
  if (should('social_calendar')) {
    try {
      socialCalendarStatus = await scanSocialCalendar(businessId, todayStr, marketingOpps as any[]);
    } catch (e: any) {
      errors.push(`Social calendar scan: ${e.message}`);
    }
  }

  // Format tasks from raw data
  const formatStart = Date.now();
  const formattedTasks = await formatAllTasks({
    gaps, noShows, reviews, coupons, rebookClients, techUtil, brief, eod, walkIns, marketingOpportunities: marketingOpps, pricingInsights, demandPrediction, revenuePattern, staffPerformance, socialCalendarStatus, welcomes, birthdays, storyOpportunities, techSummaries: gapScanResult.techSummaries, scannedDays: gapScanResult.scannedDays,
  }, todayStr);
  console.log(`[NailyTasks] Formatting took ${Date.now() - formatStart}ms`);

  allTasks.push(...formattedTasks);

  return {
    tasks: allTasks,
    scannedAt: now.toISOString(),
    businessId,
    scanDurationMs: Date.now() - start,
    errors,
    activeScanners: [...active],
    scanDate: todayStr,
    timezone: tz,
  };
}

// ── Scanner 1: Schedule Gaps + Tech Utilization ────────────

function getDayHours(operatingHours: any, dateStr: string): { open: string; close: string } | null {
  const defaultOpen = '09:00';
  const defaultClose = '19:00';
  if (!operatingHours) return { open: defaultOpen, close: defaultClose };
  try {
    const dayOfWeek = new Date(dateStr + 'T12:00:00Z')
      .toLocaleDateString('en-US', { weekday: 'long' }).toLowerCase();
    const dh = operatingHours[dayOfWeek];
    if (dh?.closed) return null;
    return { open: dh?.open || defaultOpen, close: dh?.close || defaultClose };
  } catch {
    return { open: defaultOpen, close: defaultClose };
  }
}

function findNextOpenDay(operatingHours: any, afterDate: string, maxLookahead = 7): string | null {
  const d = new Date(afterDate + 'T12:00:00Z');
  for (let i = 1; i <= maxLookahead; i++) {
    d.setDate(d.getDate() + 1);
    const candidate = d.toISOString().split('T')[0];
    if (getDayHours(operatingHours, candidate) !== null) return candidate;
  }
  return null;
}

async function scanGaps(businessId: number, todayStr: string, _tomorrowStr: string): Promise<GapScanResult> {
  const [techs, business] = await Promise.all([
    readonlyQuery('technician', 'findMany', {
      where: { status: 'active' },
      select: { id: true, full_name: true },
    }, businessId) as Promise<any[]>,
    readonlyQuery('new_business', 'findFirst', {
      where: {},
      select: { operating_hours: true },
    }, businessId) as Promise<any>,
  ]);

  const operatingHours = business?.operating_hours;

  // Build the list of days to scan: today + next open day (skip closed days)
  const daysToScan: string[] = [];
  const todayHours = getDayHours(operatingHours, todayStr);
  if (todayHours) daysToScan.push(todayStr);
  const nextOpen = findNextOpenDay(operatingHours, todayStr);
  if (nextOpen) daysToScan.push(nextOpen);

  if (daysToScan.length === 0) {
    return { gaps: [], techSummaries: [], scannedDays: [] };
  }

  const lastDay = daysToScan[daysToScan.length - 1];
  const appointments = await readonlyQuery('appointment', 'findMany', {
    where: {
      scheduled_date: { gte: `${daysToScan[0]}T00:00:00.000Z`, lt: `${lastDay}T23:59:59.999Z` },
      status: { in: ['confirmed', 'checked_in', 'pending'] },
    },
    select: {
      id: true, scheduled_date: true, start_time: true, end_time: true, status: true,
      services: { select: { technician_id: true, service_start_time: true, service_end_time: true, duration_minutes: true } },
    },
    orderBy: { start_time: 'asc' },
  }, businessId) as any[];

  const gaps: GapInfo[] = [];
  const techSummaries: TechDaySummary[] = [];

  for (const tech of techs) {
    const techSlots: { start: string; end: string; date: string; durationMin: number }[] = [];
    for (const apt of appointments) {
      for (const svc of (apt.services || [])) {
        if (svc.technician_id === tech.id) {
          const start = svc.service_start_time || apt.start_time;
          const end = svc.service_end_time || apt.end_time;
          const dur = svc.duration_minutes || (timeToMinutes(end) - timeToMinutes(start));
          techSlots.push({
            start, end,
            date: apt.scheduled_date instanceof Date
              ? apt.scheduled_date.toISOString().split('T')[0]
              : String(apt.scheduled_date).split('T')[0],
            durationMin: dur > 0 ? dur : 0,
          });
        }
      }
    }

    for (const day of daysToScan) {
      const hours = getDayHours(operatingHours, day);
      if (!hours) continue;
      const { open: openTime, close: closeTime } = hours;
      const totalAvail = timeToMinutes(closeTime) - timeToMinutes(openTime);

      const daySlots = techSlots
        .filter(s => s.date === day)
        .sort((a, b) => a.start.localeCompare(b.start));

      let bookedMinutes = 0;
      const dayGaps: GapInfo[] = [];
      let cursor = openTime;

      for (const slot of daySlots) {
        bookedMinutes += slot.durationMin;
        const gapMinutes = timeToMinutes(slot.start) - timeToMinutes(cursor);
        if (gapMinutes >= 45) {
          dayGaps.push({
            techName: tech.full_name, techId: tech.id,
            gapStart: cursor, gapEnd: slot.start,
            gapMinutes, date: day,
          });
        }
        if (timeToMinutes(slot.end) > timeToMinutes(cursor)) {
          cursor = slot.end;
        }
      }
      const endGap = timeToMinutes(closeTime) - timeToMinutes(cursor);
      if (endGap >= 45) {
        dayGaps.push({
          techName: tech.full_name, techId: tech.id,
          gapStart: cursor, gapEnd: closeTime,
          gapMinutes: endGap, date: day,
        });
      }

      gaps.push(...dayGaps);
      techSummaries.push({
        techId: tech.id,
        techName: tech.full_name,
        date: day,
        bookedMinutes,
        totalAvailableMinutes: totalAvail > 0 ? totalAvail : 480,
        utilizationPct: totalAvail > 0 ? Math.round((bookedMinutes / totalAvail) * 100) : 0,
        appointmentCount: daySlots.length,
        gaps: dayGaps,
      });
    }
  }

  return { gaps, techSummaries, scannedDays: daysToScan };
}

// ── Scanner 2: No-Shows / Late Arrivals ────────────────────

async function scanNoShows(businessId: number, todayStr: string, now: Date): Promise<NoShowInfo[]> {
  const appointments = await readonlyQuery('appointment', 'findMany', {
    where: {
      scheduled_date: { gte: `${todayStr}T00:00:00.000Z`, lt: `${todayStr}T23:59:59.999Z` },
      status: { in: ['confirmed', 'pending'] },
      checked_in_at: null,
    },
    select: {
      id: true, scheduled_date: true, start_time: true, end_time: true,
      total_amount: true, status: true,
      participants: { select: { guest_name: true, user_id: true } },
    },
    orderBy: { start_time: 'asc' },
  }, businessId) as any[];

  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const noShows: NoShowInfo[] = [];

  for (const apt of appointments) {
    const startMinutes = timeToMinutes(apt.start_time);
    if (startMinutes < nowMinutes) {
      const minutesLate = nowMinutes - startMinutes;
      const name = apt.participants?.[0]?.guest_name || `Customer #${apt.participants?.[0]?.user_id || 'unknown'}`;
      noShows.push({
        appointmentId: apt.id,
        scheduledDate: todayStr,
        startTime: apt.start_time,
        endTime: apt.end_time,
        customerName: name,
        totalAmount: apt.total_amount ? `$${apt.total_amount}` : 'N/A',
        minutesLate,
      });
    }
  }

  return noShows;
}

// ── Scanner 3: Unreplied Reviews ───────────────────────────

async function scanUnrepliedReviews(businessId: number): Promise<ReviewInfo[]> {
  const reviews = await readonlyQuery('business_review', 'findMany', {
    where: {},
    select: {
      id: true, rating: true, title: true, content: true,
      created_at: true, technician_id: true,
      replies: { select: { id: true } },
    },
    orderBy: { rating: 'asc' },
  }, businessId) as any[];

  const techs = await readonlyQuery('technician', 'findMany', {
    where: {},
    select: { id: true, full_name: true },
  }, businessId) as any[];

  const techMap = new Map(techs.map((t: any) => [t.id, t.full_name]));

  return reviews
    .filter((r: any) => !r.replies || r.replies.length === 0)
    .map((r: any) => ({
      reviewId: r.id,
      rating: r.rating,
      title: r.title,
      content: r.content,
      createdAt: r.created_at,
      technicianName: r.technician_id ? (techMap.get(r.technician_id) || null) : null,
    }));
}

// ── Scanner 4: Expiring Coupons ────────────────────────────

async function scanExpiringCoupons(businessId: number, now: Date): Promise<CouponInfo[]> {
  const threeDaysLater = new Date(now);
  threeDaysLater.setDate(threeDaysLater.getDate() + 7);

  const coupons = await readonlyQuery('coupon', 'findMany', {
    where: {
      status: 'active',
      valid_to: { lte: threeDaysLater.toISOString() },
    },
    select: {
      id: true, name: true, code: true, discount_type: true,
      discount_value: true, usage_count: true, usage_limit: true,
      valid_to: true, status: true,
    },
    orderBy: { valid_to: 'asc' },
  }, businessId) as any[];

  return coupons.map((c: any) => {
    const validTo = new Date(c.valid_to);
    const diffMs = validTo.getTime() - now.getTime();
    const daysUntilExpiry = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
    return {
      couponId: c.id,
      name: c.name,
      code: c.code,
      discountType: c.discount_type,
      discountValue: String(c.discount_value),
      usageCount: c.usage_count || 0,
      usageLimit: c.usage_limit,
      validTo: validTo.toISOString().split('T')[0],
      daysUntilExpiry,
    };
  });
}

// ── Scanner 5: Rebook Opportunities ────────────────────────

async function scanRebookOpportunities(businessId: number, now: Date): Promise<RebookClient[]> {
  const fourteenDaysAgo = new Date(now);
  fourteenDaysAgo.setDate(fourteenDaysAgo.getDate() - 14);
  const ninetyDaysAgo = new Date(now);
  ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90);

  // Completed appointments from 14-90 days ago (wide net for small salons)
  const oldAppointments = await readonlyQuery('appointment', 'findMany', {
    where: {
      status: 'completed',
      scheduled_date: { gte: ninetyDaysAgo.toISOString(), lte: fourteenDaysAgo.toISOString() },
    },
    select: {
      id: true, customer_id: true, scheduled_date: true,
      participants: { select: { user_id: true, guest_name: true } },
      services: { select: { service_id: true, technician_id: true } },
    },
    orderBy: { scheduled_date: 'desc' },
  }, businessId) as any[];

  if (oldAppointments.length === 0) return [];

  // Get customer IDs
  const customerIds = [...new Set(oldAppointments.map((a: any) => a.customer_id).filter(Boolean))];
  if (customerIds.length === 0) return [];

  // Exclude anyone who already has a recent or upcoming appointment
  const recentAppointments = await readonlyQuery('appointment', 'findMany', {
    where: {
      customer_id: { in: customerIds },
      scheduled_date: { gte: fourteenDaysAgo.toISOString() },
    },
    select: { customer_id: true },
  }, businessId) as any[];

  const recentCustomerIds = new Set(recentAppointments.map((a: any) => a.customer_id));

  // Get tech and service names
  const techs = await readonlyQuery('technician', 'findMany', {
    where: {},
    select: { id: true, full_name: true },
  }, businessId) as any[];
  const techMap = new Map(techs.map((t: any) => [t.id, t.full_name]));

  const services = await readonlyQuery('business_custom_service', 'findMany', {
    where: {},
    select: { id: true, name: true },
  }, businessId) as any[];
  const serviceMap = new Map(services.map((s: any) => [s.id, s.name]));

  const results: RebookClient[] = [];
  const seen = new Set<number>();

  for (const apt of oldAppointments) {
    const custId = apt.customer_id;
    if (!custId || recentCustomerIds.has(custId) || seen.has(custId)) continue;
    seen.add(custId);

    const name = apt.participants?.[0]?.guest_name || `Customer #${custId}`;
    const serviceId = apt.services?.[0]?.service_id;
    const techId = apt.services?.[0]?.technician_id;
    const schedDate = apt.scheduled_date instanceof Date
      ? apt.scheduled_date.toISOString().split('T')[0]
      : String(apt.scheduled_date).split('T')[0];
    const daysSince = Math.floor((now.getTime() - new Date(schedDate).getTime()) / (1000 * 60 * 60 * 24));

    results.push({
      userId: custId,
      customerName: name,
      lastVisitDate: schedDate,
      daysSinceVisit: daysSince,
      lastService: serviceId ? (serviceMap.get(serviceId) || 'Unknown service') : 'Unknown',
      lastTechName: techId ? (techMap.get(techId) || 'Unknown tech') : 'Any tech',
    });
  }

  return results;
}

// ── Scanner 6: Technician Utilization (merged into scanGaps) ──
// Tech utilization is now computed inside scanGaps() using actual operating hours
// instead of a hardcoded 8-hour day. The `tech_utilization` scanner type triggers
// the unified gap scanner and extracts today's per-tech summary from it.

// ── Scanner 7: Morning Brief ───────────────────────────────

async function scanBrief(businessId: number, todayStr: string): Promise<SalonBrief> {
  const statusCounts = await readonlyQuery('appointment', 'groupBy', {
    by: ['status'],
    where: {
      scheduled_date: { gte: `${todayStr}T00:00:00.000Z`, lt: `${todayStr}T23:59:59.999Z` },
    },
    _count: { id: true },
  }, businessId) as any[];

  const countByStatus = (status: string) =>
    statusCounts.find((s: any) => s.status === status)?._count?.id || 0;

  const totalToday = statusCounts.reduce((sum: number, s: any) => sum + (s._count?.id || 0), 0);

  const techCount = await readonlyQuery('technician', 'count', {
    where: { status: 'active' },
  }, businessId) as number;

  const totalTechs = await readonlyQuery('technician', 'count', {
    where: {},
  }, businessId) as number;

  return {
    totalAppointmentsToday: totalToday,
    confirmedToday: countByStatus('confirmed'),
    completedToday: countByStatus('completed'),
    cancelledToday: countByStatus('cancelled'),
    noShowToday: countByStatus('no_show'),
    checkedInToday: countByStatus('checked_in'),
    pendingToday: countByStatus('pending'),
    techsOnDuty: techCount,
    totalTechs,
    gapCount: 0,
    unrepliedReviews: 0,
    expiringCoupons: 0,
    rebookCandidates: 0,
  };
}

// ── Scanner 8: End-of-Day Report ───────────────────────────

function isEODTime(operatingHours: any, todayStr: string, tz?: string): boolean {
  const local = tz ? getBusinessLocalDate(tz) : { currentHour: new Date().getHours(), dayOfWeek: new Date().toLocaleDateString('en-US', { weekday: 'long' }).toLowerCase() };
  const currentHour = local.currentHour;
  const dayOfWeek = local.dayOfWeek;

  if (operatingHours) {
    try {
      const dayHours = operatingHours[dayOfWeek];
      if (dayHours?.closeTime) {
        const [closeH] = dayHours.closeTime.split(':').map(Number);
        return currentHour >= (closeH - 1);
      }
      if (dayHours?.close) {
        const [closeH] = dayHours.close.split(':').map(Number);
        return currentHour >= (closeH - 1);
      }
    } catch { /* fall through to default */ }
  }
  return currentHour >= 17;
}

const S2S_SOCIAL_URL = process.env.ADS_MARKETING_S2S_URL || 'http://localhost:2860';
const S2S_SOCIAL_SECRET = process.env.S2S_JWT_SECRET || '';

async function fetchSocialActivity(businessId: number): Promise<EODData['socialActivity']> {
  if (!S2S_SOCIAL_SECRET) {
    console.warn('[EOD] S2S_JWT_SECRET not set — skipping social activity fetch');
    return null;
  }
  try {
    const token = jwt.sign(
      { sub: 'smart-salon-backend' },
      S2S_SOCIAL_SECRET,
      { algorithm: 'HS256', expiresIn: '1h' },
    );
    const url = `${S2S_SOCIAL_URL}/api/s2s/ai-activity-report?businessId=${businessId}&platform=smart_salon&summary=true`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      console.warn(`[EOD] Social activity API returned ${res.status}`);
      return null;
    }
    const json = await res.json() as any;
    if (!json.success || !json.data) return null;
    const d = json.data;
    return {
      totalSent: d.total_sent ?? 0,
      totalFailed: d.total_failed ?? 0,
      totalSkipped: d.total_skipped ?? 0,
      totalPending: d.total_pending ?? 0,
      sentBySource: d.sent_by_source ?? {},
      repliesToday: d.replies_today ?? 0,
      repliesThisWeek: d.replies_this_week ?? 0,
      repliesThisMonth: d.replies_this_month ?? 0,
      starRatingBreakdown: d.star_rating_breakdown ?? undefined,
    };
  } catch (err: any) {
    console.warn(`[EOD] Failed to fetch social activity: ${err.message}`);
    return null;
  }
}

async function scanEODReport(businessId: number, todayStr: string, skipTimeGate = false): Promise<EODData | null> {
  const business = await readonlyQuery('new_business', 'findFirst', {
    where: {},
    select: { operating_hours: true, timezone: true },
  }, businessId) as any;

  if (!skipTimeGate && !isEODTime(business?.operating_hours, todayStr, business?.timezone)) return null;

  const tomorrowDate = new Date(todayStr);
  tomorrowDate.setDate(tomorrowDate.getDate() + 1);
  const tomorrowStr = tomorrowDate.toISOString().split('T')[0];

  const [
    completedAppts,
    cancelledAppts,
    noShowAppts,
    salesData,
    salesByTech,
    newReviews,
    walkIns,
    couponRedemptions,
    tomorrowAppts,
    tomorrowTechBlocks,
    activeTechs,
    socialActivity,
  ] = await Promise.all([
    readonlyQuery('appointment', 'findMany', {
      where: {
        scheduled_date: { gte: `${todayStr}T00:00:00Z`, lt: `${todayStr}T23:59:59Z` },
        status: 'completed',
      },
      select: { id: true, total_amount: true, customer_id: true },
    }, businessId),

    readonlyQuery('appointment', 'findMany', {
      where: {
        scheduled_date: { gte: `${todayStr}T00:00:00Z`, lt: `${todayStr}T23:59:59Z` },
        status: 'cancelled',
      },
      select: { id: true, total_amount: true },
    }, businessId),

    readonlyQuery('appointment', 'findMany', {
      where: {
        scheduled_date: { gte: `${todayStr}T00:00:00Z`, lt: `${todayStr}T23:59:59Z` },
        status: 'no_show',
      },
      select: { id: true, total_amount: true },
    }, businessId),

    readonlyQuery('sales_material', 'findMany', {
      where: {
        scheduled_date: { gte: `${todayStr}T00:00:00Z`, lt: `${todayStr}T23:59:59Z` },
        payment_status: 'paid',
      },
      select: {
        total_amount: true,
        net_revenue: true,
        commission_amount: true,
        supply_cost_amount: true,
        discount_amount: true,
      },
    }, businessId),

    readonlyQuery('sales_material', 'findMany', {
      where: {
        scheduled_date: { gte: `${todayStr}T00:00:00Z`, lt: `${todayStr}T23:59:59Z` },
        payment_status: 'paid',
      },
      select: {
        technician_id: true,
        staff_member: true,
        total_amount: true,
        net_revenue: true,
      },
    }, businessId),

    readonlyQuery('business_review', 'findMany', {
      where: {
        created_at: { gte: `${todayStr}T00:00:00Z`, lt: `${todayStr}T23:59:59Z` },
      },
      select: { id: true, rating: true, content: true },
    }, businessId),

    readonlyQuery('qr_checkin_log', 'findMany', {
      where: {
        checked_in_at: { gte: `${todayStr}T00:00:00Z`, lt: `${todayStr}T23:59:59Z` },
        checkin_type: 'walkin',
      },
      select: { id: true },
    }, businessId),

    readonlyQuery('coupon_usage', 'findMany', {
      where: {
        usage_date: { gte: `${todayStr}T00:00:00Z`, lt: `${todayStr}T23:59:59Z` },
      },
      select: { discount_amount: true, order_amount: true },
    }, businessId),

    readonlyQuery('appointment', 'findMany', {
      where: {
        scheduled_date: { gte: `${tomorrowStr}T00:00:00Z`, lt: `${tomorrowStr}T23:59:59Z` },
        status: { in: ['confirmed', 'pending'] },
      },
      select: { id: true, start_time: true, end_time: true, total_amount: true, customer_id: true },
    }, businessId),

    readonlyQuery('technician_block_time', 'findMany', {
      where: {
        start_date: { lte: `${tomorrowStr}T23:59:59Z` },
        end_date: { gte: `${tomorrowStr}T00:00:00Z` },
      },
      select: { technician_id: true, title: true, start_time: true, end_time: true, is_all_day: true },
    }, businessId),

    readonlyQuery('technician', 'findMany', {
      where: { status: 'active' },
      select: { id: true, full_name: true },
    }, businessId),

    fetchSocialActivity(businessId),
  ]) as [any[], any[], any[], any[], any[], any[], any[], any[], any[], any[], any[], EODData['socialActivity']];

  const eodData = aggregateEODData({
    completedAppts, cancelledAppts, noShowAppts,
    salesData, salesByTech,
    newReviews, walkIns, couponRedemptions,
    tomorrowAppts, tomorrowTechBlocks, activeTechs,
    todayStr,
  });
  eodData.socialActivity = socialActivity;
  return eodData;
}

function aggregateEODData(raw: {
  completedAppts: any[];
  cancelledAppts: any[];
  noShowAppts: any[];
  salesData: any[];
  salesByTech: any[];
  newReviews: any[];
  walkIns: any[];
  couponRedemptions: any[];
  tomorrowAppts: any[];
  tomorrowTechBlocks: any[];
  activeTechs: any[];
  todayStr: string;
}): EODData {
  const num = (v: any) => parseFloat(v) || 0;

  const cancelledLost = raw.cancelledAppts.reduce((s: number, a: any) => s + num(a.total_amount), 0);
  const noShowLost = raw.noShowAppts.reduce((s: number, a: any) => s + num(a.total_amount), 0);

  let totalRevenue = 0, netRevenue = 0, totalCommissions = 0, totalSupplyCost = 0, totalDiscounts = 0;
  for (const s of raw.salesData) {
    totalRevenue += num(s.total_amount);
    netRevenue += num(s.net_revenue);
    totalCommissions += num(s.commission_amount);
    totalSupplyCost += num(s.supply_cost_amount);
    totalDiscounts += num(s.discount_amount);
  }

  const techMap = new Map<number, { techName: string; totalAmount: number; netRevenue: number; count: number }>();
  const techNameMap = new Map(raw.activeTechs.map((t: any) => [t.id, t.full_name]));
  for (const s of raw.salesByTech) {
    const tid = s.technician_id;
    if (!tid) continue;
    const existing = techMap.get(tid) || {
      techName: s.staff_member || techNameMap.get(tid) || `Tech #${tid}`,
      totalAmount: 0, netRevenue: 0, count: 0,
    };
    existing.totalAmount += num(s.total_amount);
    existing.netRevenue += num(s.net_revenue);
    existing.count += 1;
    techMap.set(tid, existing);
  }
  const techEarnings = [...techMap.entries()]
    .map(([techId, d]) => ({ techId, techName: d.techName, appointmentCount: d.count, totalAmount: d.totalAmount, netRevenue: d.netRevenue }))
    .sort((a, b) => b.totalAmount - a.totalAmount);

  const ratings = raw.newReviews.map((r: any) => num(r.rating)).filter(r => r > 0);
  const avgNewRating = ratings.length > 0 ? ratings.reduce((s, r) => s + r, 0) / ratings.length : 0;

  const couponTotal = raw.couponRedemptions.reduce((s: number, c: any) => s + num(c.discount_amount), 0);

  const tomorrowBookingsByHour: Record<string, number> = {};
  for (const a of raw.tomorrowAppts) {
    if (a.start_time) {
      const hour = a.start_time.split(':')[0];
      tomorrowBookingsByHour[hour] = (tomorrowBookingsByHour[hour] || 0) + 1;
    }
  }

  const tomorrowTechBlocks = raw.tomorrowTechBlocks.map((b: any) => ({
    techId: b.technician_id,
    title: b.title || 'Block',
    allDay: !!b.is_all_day,
  }));

  const tomorrowRisks: string[] = [];
  const blockedTechIds = new Set(tomorrowTechBlocks.filter((b: any) => b.allDay).map((b: any) => b.techId));
  const availableTechs = raw.activeTechs.filter((t: any) => !blockedTechIds.has(t.id));
  if (availableTechs.length <= 1 && raw.tomorrowAppts.length > 5) {
    tomorrowRisks.push(`Only ${availableTechs.length} tech(s) available for ${raw.tomorrowAppts.length} bookings tomorrow`);
  }
  const hours = Object.entries(tomorrowBookingsByHour);
  for (const [hour, count] of hours) {
    if (count > availableTechs.length * 2) {
      tomorrowRisks.push(`${count} bookings at ${to12h(hour + ':00')} — may exceed capacity`);
    }
  }

  const dayDate = new Date(raw.todayStr + 'T12:00:00Z');
  const dayOfWeek = dayDate.toLocaleDateString('en-US', { weekday: 'long' });

  return {
    completedCount: raw.completedAppts.length,
    cancelledCount: raw.cancelledAppts.length,
    noShowCount: raw.noShowAppts.length,
    walkInCount: raw.walkIns.length,
    totalRevenue: Math.round(totalRevenue * 100) / 100,
    netRevenue: Math.round(netRevenue * 100) / 100,
    totalCommissions: Math.round(totalCommissions * 100) / 100,
    totalSupplyCost: Math.round(totalSupplyCost * 100) / 100,
    totalDiscounts: Math.round(totalDiscounts * 100) / 100,
    lostRevenue: Math.round((cancelledLost + noShowLost) * 100) / 100,
    techEarnings,
    topServices: [],
    newReviewCount: raw.newReviews.length,
    avgNewRating: Math.round(avgNewRating * 10) / 10,
    couponRedemptionCount: raw.couponRedemptions.length,
    totalDiscountGiven: Math.round(couponTotal * 100) / 100,
    tomorrowBookingCount: raw.tomorrowAppts.length,
    tomorrowBookingsByHour,
    tomorrowTechBlocks,
    tomorrowRisks,
    todayStr: raw.todayStr,
    dayOfWeek,
  };
}

// ── Scanner 9: Walk-In Advisor ─────────────────────────────

async function scanWalkIns(businessId: number, todayStr: string): Promise<WalkInInfo[]> {
  const now = new Date();
  const currentTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

  // ── Path 1: QR walk-ins (no appointment) ──────────────────
  const walkIns = await readonlyQuery('qr_checkin_log', 'findMany', {
    where: {
      checked_in_at: { gte: `${todayStr}T00:00:00Z`, lt: `${todayStr}T23:59:59Z` },
      checkin_type: 'walkin',
      appointment_id: null,
    },
    select: {
      id: true,
      user_id: true,
      guest_name: true,
      guest_phone: true,
      checked_in_at: true,
      source: true,
      notes: true,
    },
    orderBy: { checked_in_at: 'asc' },
    take: 20,
  }, businessId) as any[];

  // ── Path 2: Appointment check-ins (checked in, not yet being served) ──
  const apptCheckins = await readonlyQuery('appointment', 'findMany', {
    where: {
      scheduled_date: { gte: `${todayStr}T00:00:00Z`, lt: `${todayStr}T23:59:59Z` },
      status: 'checked_in',
      checked_in_at: { not: null },
      business_id: businessId,
      start_time: { gte: currentTime },
    },
    select: {
      id: true,
      customer_id: true,
      start_time: true,
      checked_in_at: true,
      participants: { select: { guest_name: true, user_id: true, guest_phone: true } },
      services: {
        select: {
          technician_id: true,
          service_id: true,
          service_start_time: true,
          service_end_time: true,
          duration_minutes: true,
          service: { select: { name: true } },
        },
      },
    },
    orderBy: { checked_in_at: 'asc' },
    take: 20,
  }, businessId) as any[];

  if (walkIns.length === 0 && apptCheckins.length === 0) return [];

  // ── Shared data: tech availability + avg service duration ──
  const techs = await readonlyQuery('technician', 'findMany', {
    where: { status: 'active' },
    select: { id: true, full_name: true, service_category_ids: true },
  }, businessId) as any[];

  const techMap = new Map<number, string>(techs.map((t: any) => [t.id, t.full_name]));

  const techAppointments = await readonlyQuery('appointment_service', 'findMany', {
    where: {
      appointment: {
        scheduled_date: { gte: `${todayStr}T00:00:00Z`, lt: `${todayStr}T23:59:59Z` },
        status: { in: ['confirmed', 'pending', 'checked_in'] },
        business_id: businessId,
      },
      service_start_time: { gte: currentTime },
    },
    select: {
      technician_id: true,
      service_start_time: true,
      service_end_time: true,
      service_id: true,
    },
  }, businessId) as any[];

  const blockTimes = await readonlyQuery('technician_block_time', 'findMany', {
    where: {
      start_date: { lte: `${todayStr}T23:59:59Z` },
      end_date: { gte: `${todayStr}T00:00:00Z` },
    },
    select: {
      technician_id: true,
      start_time: true,
      end_time: true,
      is_all_day: true,
    },
  }, businessId) as any[];

  const techAvailability = calculateTechAvailability(techs, techAppointments, blockTimes, currentTime);

  // Avg service duration from last 30 days (for wait estimation)
  const thirtyDaysAgo = new Date(now);
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
  let avgServiceMinutes = 45; // fallback
  try {
    const recentServices = await readonlyQuery('appointment_service', 'findMany', {
      where: {
        appointment: {
          business_id: businessId,
          scheduled_date: { gte: thirtyDaysAgo.toISOString(), lt: `${todayStr}T23:59:59Z` },
          status: { in: ['completed', 'checked_in'] },
        },
        duration_minutes: { not: null },
      },
      select: { duration_minutes: true },
    }, businessId) as any[];
    if (recentServices.length > 0) {
      const totalMin = recentServices.reduce((sum: number, s: any) => sum + (s.duration_minutes || 0), 0);
      avgServiceMinutes = Math.round(totalMin / recentServices.length);
    }
  } catch { /* use fallback */ }

  // ── Build unified queue ────────────────────────────────────
  interface QueueEntry {
    checkinId: number;
    guestName: string;
    guestPhone: string | null;
    userId: number | null;
    checkedInAt: string;
    source: string;
    checkinSource: 'walkin' | 'appointment';
    appointmentDetails: AppointmentDetails | null;
    serviceIds: number[];
  }

  const queue: QueueEntry[] = [];

  for (const wi of walkIns) {
    queue.push({
      checkinId: wi.id,
      guestName: wi.guest_name || 'Walk-in guest',
      guestPhone: wi.guest_phone || null,
      userId: wi.user_id || null,
      checkedInAt: wi.checked_in_at,
      source: wi.source,
      checkinSource: 'walkin',
      appointmentDetails: null,
      serviceIds: [],
    });
  }

  for (const appt of apptCheckins) {
    const participant = appt.participants?.[0];
    const serviceNames = (appt.services || []).map((s: any) => s.service?.name).filter(Boolean);
    const svcIds = (appt.services || []).map((s: any) => s.service_id as number).filter(Boolean);
    const assignedTechId = appt.services?.[0]?.technician_id || null;

    queue.push({
      checkinId: appt.id,
      guestName: participant?.guest_name || `Customer #${appt.customer_id || 'unknown'}`,
      guestPhone: participant?.guest_phone || null,
      userId: appt.customer_id || participant?.user_id || null,
      checkedInAt: appt.checked_in_at,
      source: 'appointment',
      checkinSource: 'appointment',
      appointmentDetails: {
        appointmentId: appt.id,
        scheduledTime: appt.start_time,
        assignedTechId,
        assignedTechName: assignedTechId ? (techMap.get(assignedTechId) || null) : null,
        services: serviceNames,
        serviceIds: svcIds,
      },
      serviceIds: svcIds,
    });
  }

  // Sort by check-in time ascending (first in line first)
  queue.sort((a, b) => new Date(a.checkedInAt).getTime() - new Date(b.checkedInAt).getTime());

  // ── Compute estimated wait for each entry ──────────────────
  const freeTechCount = techAvailability.filter(t => t.freeNow).length;
  const totalTechCount = techAvailability.length;
  const soonestFreeMinutes = totalTechCount > 0
    ? Math.min(...techAvailability.map(t => t.freeInMinutes))
    : 0;

  const enrichedWalkIns: WalkInInfo[] = [];

  for (let i = 0; i < queue.length; i++) {
    const entry = queue[i];
    const queuePosition = i + 1;
    const minutesWaiting = Math.floor((now.getTime() - new Date(entry.checkedInAt).getTime()) / 60000);

    let estimatedWaitMinutes: number;

    if (entry.checkinSource === 'appointment' && entry.appointmentDetails) {
      // Appointment check-in: estimated wait is based on scheduled start time
      const scheduledMinutes = timeToMinutes(entry.appointmentDetails.scheduledTime);
      const nowMinutes = timeToMinutes(currentTime);
      const timeUntilScheduled = scheduledMinutes - nowMinutes;

      if (entry.appointmentDetails.assignedTechId) {
        const assignedSlot = techAvailability.find(t => t.techId === entry.appointmentDetails!.assignedTechId);
        if (assignedSlot) {
          // If their assigned tech is running late, use the later of scheduled time vs tech free time
          estimatedWaitMinutes = Math.max(0, Math.max(timeUntilScheduled, assignedSlot.freeInMinutes));
        } else {
          estimatedWaitMinutes = Math.max(0, timeUntilScheduled);
        }
      } else {
        estimatedWaitMinutes = Math.max(0, timeUntilScheduled);
      }
    } else {
      // Walk-in: estimate based on queue position and tech availability
      if (freeTechCount > 0 && queuePosition <= freeTechCount) {
        estimatedWaitMinutes = 0;
      } else if (totalTechCount > 0) {
        const positionsBeyondFree = Math.max(0, queuePosition - freeTechCount);
        const waves = Math.ceil(positionsBeyondFree / totalTechCount);
        estimatedWaitMinutes = soonestFreeMinutes + (waves * avgServiceMinutes);
      } else {
        estimatedWaitMinutes = avgServiceMinutes;
      }
    }

    // Lookup client history
    let clientHistory: WalkInClientHistory | null = null;
    if (entry.userId) {
      clientHistory = await lookupClientHistory(entry.userId, businessId);
    } else if (entry.guestPhone) {
      const user = await readonlyQuery('user', 'findFirst', {
        where: { phoneNumber: entry.guestPhone },
        select: { id: true },
      }, businessId) as any;
      if (user) {
        clientHistory = await lookupClientHistory(user.id, businessId);
      }
    }

    // Classify scenario
    const ad = entry.appointmentDetails;
    let waitScenario: WaitScenario;
    if (entry.checkinSource === 'appointment' && ad && ad.assignedTechId && ad.services.length > 0) {
      waitScenario = 'start_service';
    } else if (entry.serviceIds.length > 0) {
      waitScenario = 'assign_tech';
    } else {
      waitScenario = 'create_booking';
    }

    enrichedWalkIns.push({
      checkinId: entry.checkinId,
      guestName: entry.guestName,
      guestPhone: entry.guestPhone,
      userId: entry.userId,
      checkedInAt: entry.checkedInAt,
      minutesWaiting,
      source: entry.source,
      clientHistory,
      availableTechs: techAvailability,
      checkinSource: entry.checkinSource,
      queuePosition,
      estimatedWaitMinutes,
      appointmentDetails: entry.appointmentDetails,
      waitScenario,
      serviceIds: entry.serviceIds,
    });
  }

  return enrichedWalkIns;
}

async function lookupClientHistory(userId: number, businessId: number): Promise<WalkInClientHistory | null> {
  const pastAppointments = await readonlyQuery('appointment', 'findMany', {
    where: {
      customer_id: userId,
      status: 'completed',
    },
    select: {
      id: true,
      scheduled_date: true,
      total_amount: true,
    },
    orderBy: { scheduled_date: 'desc' },
    take: 10,
  }, businessId) as any[];

  if (pastAppointments.length === 0) return null;

  const recentAppointmentIds = pastAppointments.map((a: any) => a.id);
  const services = await readonlyQuery('appointment_service', 'findMany', {
    where: {
      appointment_id: { in: recentAppointmentIds },
    },
    select: {
      service_id: true,
      technician_id: true,
    },
  }, businessId) as any[];

  const techFreq: Record<number, number> = {};
  const serviceFreq: Record<number, number> = {};
  for (const s of services) {
    if (s.technician_id) techFreq[s.technician_id] = (techFreq[s.technician_id] || 0) + 1;
    serviceFreq[s.service_id] = (serviceFreq[s.service_id] || 0) + 1;
  }

  const preferredTechId = Object.entries(techFreq).sort((a, b) => b[1] - a[1])[0]?.[0];
  const preferredServiceId = Object.entries(serviceFreq).sort((a, b) => b[1] - a[1])[0]?.[0];

  let preferredTechName: string | null = null;
  if (preferredTechId) {
    const tech = await readonlyQuery('technician', 'findFirst', {
      where: { id: Number(preferredTechId) },
      select: { full_name: true },
    }, businessId) as any;
    preferredTechName = tech?.full_name || null;
  }

  let preferredServiceName: string | null = null;
  if (preferredServiceId) {
    const svc = await readonlyQuery('business_custom_service', 'findFirst', {
      where: { id: Number(preferredServiceId) },
      select: { name: true },
    }, businessId) as any;
    preferredServiceName = svc?.name || null;
  }

  return {
    totalVisits: pastAppointments.length,
    lastVisitDate: pastAppointments[0]?.scheduled_date,
    preferredTechId: preferredTechId ? Number(preferredTechId) : null,
    preferredTechName,
    preferredServiceId: preferredServiceId ? Number(preferredServiceId) : null,
    preferredServiceName,
    isReturning: true,
  };
}

function calculateTechAvailability(
  techs: any[],
  appointments: any[],
  blockTimes: any[],
  currentTime: string
): TechSlot[] {
  const slots: TechSlot[] = [];

  for (const tech of techs) {
    const isBlocked = blockTimes.some((bt: any) =>
      bt.technician_id === tech.id &&
      (bt.is_all_day || (bt.start_time <= currentTime && bt.end_time > currentTime))
    );
    if (isBlocked) continue;

    const techAppts = appointments
      .filter((a: any) => a.technician_id === tech.id)
      .sort((a: any, b: any) => a.service_start_time.localeCompare(b.service_start_time));

    const currentAppt = techAppts.find((a: any) =>
      a.service_start_time <= currentTime && a.service_end_time > currentTime
    );

    if (currentAppt) {
      const nextFreeTime = currentAppt.service_end_time;
      const nextApptAfter = techAppts.find((a: any) => a.service_start_time >= nextFreeTime);
      const freeUntil = nextApptAfter?.service_start_time || '20:00';

      const freeInMinutes = timeToMinutes(nextFreeTime) - timeToMinutes(currentTime);
      const freeMinutes = timeToMinutes(freeUntil) - timeToMinutes(nextFreeTime);

      if (freeMinutes >= 30) {
        slots.push({
          techId: tech.id,
          techName: tech.full_name,
          freeNow: false,
          freeInMinutes,
          freeUntil,
          freeMinutes,
          specialties: tech.service_category_ids || [],
        });
      }
    } else {
      const nextAppt = techAppts[0];
      const freeUntil = nextAppt?.service_start_time || '20:00';
      const freeMinutes = timeToMinutes(freeUntil) - timeToMinutes(currentTime);

      slots.push({
        techId: tech.id,
        techName: tech.full_name,
        freeNow: true,
        freeInMinutes: 0,
        freeUntil,
        freeMinutes,
        specialties: tech.service_category_ids || [],
      });
    }
  }

  return slots.sort((a, b) => {
    if (a.freeNow && !b.freeNow) return -1;
    if (!a.freeNow && b.freeNow) return 1;
    return a.freeInMinutes - b.freeInMinutes;
  });
}

// ── Scanner: Marketing Opportunities ──────────────────────

async function detectTrendingService(businessId: number, todayStr: string): Promise<MarketingOpportunity | null> {
  const recentDate = new Date(todayStr);
  const midDate = new Date(todayStr);
  midDate.setDate(midDate.getDate() - 14);
  const oldDate = new Date(todayStr);
  oldDate.setDate(oldDate.getDate() - 28);

  const recentCounts = await readonlyQuery('appointment_service', 'groupBy', {
    by: ['service_id'],
    where: {
      appointment: {
        scheduled_date: { gte: midDate.toISOString(), lt: recentDate.toISOString() },
        status: { in: ['completed', 'confirmed'] },
        business_id: businessId,
      },
    },
    _count: { id: true },
  }, businessId) as any[];

  const priorCounts = await readonlyQuery('appointment_service', 'groupBy', {
    by: ['service_id'],
    where: {
      appointment: {
        scheduled_date: { gte: oldDate.toISOString(), lt: midDate.toISOString() },
        status: { in: ['completed', 'confirmed'] },
        business_id: businessId,
      },
    },
    _count: { id: true },
  }, businessId) as any[];

  const priorMap = new Map<number, number>();
  for (const p of priorCounts) {
    priorMap.set(p.service_id, p._count.id);
  }

  let best: { serviceId: number; recent: number; prior: number; growth: number } | null = null;
  for (const r of recentCounts) {
    const recentCount = r._count.id;
    if (recentCount < 2) continue;
    const priorCount = priorMap.get(r.service_id) || 0;
    const growth = priorCount === 0
      ? 100 // new demand (no prior bookings = treat as 100% growth)
      : Math.round(((recentCount - priorCount) / priorCount) * 100);
    if (growth >= 15 && (!best || growth > best.growth)) {
      best = { serviceId: r.service_id, recent: recentCount, prior: priorCount, growth };
    }
  }

  if (!best) return null;

  const service = await readonlyQuery('business_custom_service', 'findFirst', {
    where: { id: best.serviceId },
    select: { name: true },
  }, businessId) as any;

  return {
    opportunityType: 'trending_service',
    serviceId: best.serviceId,
    serviceName: service?.name || 'Unknown Service',
    recentBookings: best.recent,
    priorBookings: best.prior,
    growthPercent: best.growth,
  };
}

async function detectReviewMilestone(businessId: number): Promise<MarketingOpportunity | null> {
  const totalReviews = await readonlyQuery('business_review', 'count', {
    where: {},
  }, businessId) as number;

  const milestones = [10, 25, 50, 100, 200, 500];
  const hit = milestones.find(m => totalReviews >= m && totalReviews < m + 5);

  const avgResult = await readonlyQuery('business_review', 'aggregate', {
    _avg: { rating: true },
    where: {},
  }, businessId) as any;

  if (hit) {
    return {
      opportunityType: 'review_milestone',
      totalReviews,
      milestone: hit,
      avgRating: avgResult._avg?.rating || 0,
    };
  }

  if (totalReviews < 10) {
    return {
      opportunityType: 'low_review_count',
      totalReviews,
      targetReviews: 10,
      avgRating: avgResult._avg?.rating || 0,
    };
  }

  return null;
}

function detectSeasonalOpportunity(todayStr: string): MarketingOpportunity | null {
  const SEASONS: Array<{ name: string; date: string; daysBeforeToAlert: number; keywords: string[] }> = [
    { name: "Valentine's Day", date: '02-14', daysBeforeToAlert: 7, keywords: ['valentine', 'love', 'couples', 'romantic'] },
    { name: "Mother's Day", date: '05-11', daysBeforeToAlert: 10, keywords: ['mom', 'mother', 'gift', 'pamper'] },
    { name: "Prom Season", date: '05-01', daysBeforeToAlert: 14, keywords: ['prom', 'formal', 'glam'] },
    { name: "Back to School", date: '08-15', daysBeforeToAlert: 7, keywords: ['school', 'fresh start', 'treat yourself'] },
    { name: "Halloween", date: '10-31', daysBeforeToAlert: 10, keywords: ['halloween', 'spooky', 'themed'] },
    { name: "Thanksgiving", date: '11-27', daysBeforeToAlert: 7, keywords: ['thanksgiving', 'holiday', 'gathering'] },
    { name: "Christmas/Holiday", date: '12-25', daysBeforeToAlert: 14, keywords: ['holiday', 'christmas', 'gift', 'festive'] },
    { name: "New Year's Eve", date: '12-31', daysBeforeToAlert: 7, keywords: ['new year', 'NYE', 'celebrate'] },
  ];

  const today = new Date(todayStr);
  const currentYear = today.getFullYear();

  for (const season of SEASONS) {
    const eventDate = new Date(`${currentYear}-${season.date}`);
    const daysUntil = Math.floor((eventDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));

    if (daysUntil > 0 && daysUntil <= season.daysBeforeToAlert) {
      return {
        opportunityType: 'seasonal',
        eventName: season.name,
        daysUntil,
        keywords: season.keywords,
      };
    }
  }
  return null;
}

async function detectStarPerformer(businessId: number, todayStr: string): Promise<MarketingOpportunity | null> {
  const ninetyDaysAgo = new Date(todayStr);
  ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90);

  const techReviews = await readonlyQuery('business_review', 'groupBy', {
    by: ['technician_id'],
    where: {
      created_at: { gte: ninetyDaysAgo.toISOString() },
      technician_id: { not: null },
    },
    _count: { id: true },
    _avg: { rating: true },
  }, businessId) as any[];

  const stars = techReviews
    .filter((t: any) => t._count.id >= 3 && t._avg.rating >= 4.5)
    .sort((a: any, b: any) => b._avg.rating - a._avg.rating);

  if (stars.length === 0) return null;

  const top = stars[0];
  const tech = await readonlyQuery('technician', 'findFirst', {
    where: { id: top.technician_id },
    select: { full_name: true },
  }, businessId) as any;

  return {
    opportunityType: 'star_performer',
    techId: top.technician_id,
    techName: tech?.full_name || 'Unknown',
    avgRating: top._avg.rating,
    reviewCount: top._count.id,
  };
}

async function detectSlowPeriod(businessId: number, todayStr: string): Promise<MarketingOpportunity | null> {
  const nextWeekEnd = new Date(todayStr);
  nextWeekEnd.setDate(nextWeekEnd.getDate() + 7);

  const upcomingCount = await readonlyQuery('appointment', 'count', {
    where: {
      scheduled_date: { gte: `${todayStr}T00:00:00Z`, lt: nextWeekEnd.toISOString() },
      status: { in: ['confirmed', 'pending'] },
    },
  }, businessId) as number;

  const fourWeeksAgo = new Date(todayStr);
  fourWeeksAgo.setDate(fourWeeksAgo.getDate() - 28);
  const recentCount = await readonlyQuery('appointment', 'count', {
    where: {
      scheduled_date: { gte: fourWeeksAgo.toISOString(), lt: `${todayStr}T00:00:00Z` },
      status: { in: ['completed', 'confirmed'] },
    },
  }, businessId) as number;

  const weeklyAvg = recentCount / 4;
  const dropPercent = weeklyAvg > 0 ? ((weeklyAvg - upcomingCount) / weeklyAvg) * 100 : 0;

  if (upcomingCount <= 2) {
    return {
      opportunityType: 'slow_period',
      upcomingBookings: upcomingCount,
      weeklyAverage: Math.round(weeklyAvg),
      dropPercent: Math.round(Math.max(dropPercent, 0)),
      periodDays: 7,
    };
  }

  if (dropPercent < 25) return null;

  return {
    opportunityType: 'slow_period',
    upcomingBookings: upcomingCount,
    weeklyAverage: Math.round(weeklyAvg),
    dropPercent: Math.round(dropPercent),
    periodDays: 7,
  };
}

async function detectNewServiceLaunch(businessId: number, todayStr: string): Promise<MarketingOpportunity | null> {
  const twoWeeksAgo = new Date(todayStr);
  twoWeeksAgo.setDate(twoWeeksAgo.getDate() - 14);

  const newServices = await readonlyQuery('business_custom_service', 'findMany', {
    where: {
      created_at: { gte: twoWeeksAgo.toISOString() },
      is_active: true,
    },
    select: { id: true, name: true, category: true, advertised_price: true },
  }, businessId) as any[];

  if (newServices.length === 0) return null;

  for (const svc of newServices) {
    const bookingCount = await readonlyQuery('appointment_service', 'count', {
      where: { service_id: svc.id },
    }, businessId) as number;

    if (bookingCount < 5) {
      return {
        opportunityType: 'new_service_launch',
        serviceId: svc.id,
        serviceName: svc.name,
        category: svc.category,
        price: svc.advertised_price,
        bookingCount,
      };
    }
  }
  return null;
}

async function detectBlogNeed(businessId: number, todayStr: string): Promise<MarketingOpportunity | null> {
  const today = new Date(todayStr);
  const nextWeek = new Date(todayStr);
  nextWeek.setDate(nextWeek.getDate() + 7);

  const scheduledCount = await readonlyQuery('blogs_table', 'count', {
    where: {
      status: { in: ['published', 'scheduled', 'draft'] },
      scheduled_at: { gte: today.toISOString(), lt: nextWeek.toISOString() },
      deleted_at: null,
    },
  }, businessId) as number;

  if (scheduledCount > 0) {
    console.log(`[blog-need] Business ${businessId}: ${scheduledCount} blog(s) already scheduled/draft/published this week — skipping`);
    return null;
  }

  const latest = await readonlyQuery('blogs_table', 'findFirst', {
    where: { status: { not: 'deleted' }, deleted_at: null },
    orderBy: { created_at: 'desc' },
    select: { created_at: true, published_at: true, title: true, status: true },
  }, businessId) as any;

  const lastBlogDate = latest?.published_at || latest?.created_at;
  if (lastBlogDate) {
    const daysSince = Math.floor((today.getTime() - new Date(lastBlogDate).getTime()) / (1000 * 60 * 60 * 24));
    if (daysSince < 5) {
      console.log(`[blog-need] Business ${businessId}: last blog "${latest?.title}" was ${daysSince} day(s) ago (status: ${latest?.status}) — too recent, skipping`);
      return null;
    }
  }

  const totalBlogs = await readonlyQuery('blogs_table', 'count', {
    where: { status: { not: 'deleted' }, deleted_at: null },
  }, businessId) as number;

  console.log(`[blog-need] Business ${businessId}: blog_needed — ${totalBlogs} total, last was ${lastBlogDate ? Math.floor((today.getTime() - new Date(lastBlogDate).getTime()) / (1000 * 60 * 60 * 24)) + 'd ago' : 'never'}`);

  return {
    opportunityType: 'blog_needed',
    totalBlogs,
    daysSinceLastBlog: lastBlogDate
      ? Math.floor((today.getTime() - new Date(lastBlogDate).getTime()) / (1000 * 60 * 60 * 24))
      : null,
    scheduledCount: 0,
  };
}

// ── Pricing Optimizer Scanner ───────────────────────────────

interface PricingInsight {
  serviceId: number;
  serviceName: string;
  listedPrice: number;
  realPrice: number;
  avgBookedPrice: number;
  bookingCount: number;
  discountRate: number;
  revenuePerHour: number;
  duration: number;
  issue: 'underpriced' | 'overpriced' | 'heavy_discounting' | 'zero_bookings_high_price' | 'strong_performer';
}

async function scanPricingOptimizer(businessId: number, todayStr: string): Promise<PricingInsight[]> {
  const services = await readonlyQuery('business_custom_service', 'findMany', {
    where: { is_active: true },
    select: { id: true, name: true, advertised_price: true, real_price: true, duration: true, category: true },
  }, businessId) as any[];

  if (!services || services.length === 0) return [];

  const insights: PricingInsight[] = [];

  const lookbackDate = new Date(todayStr + 'T00:00:00Z');
  lookbackDate.setDate(lookbackDate.getDate() - 90);
  const lookbackStr = lookbackDate.toISOString().split('T')[0];

  for (const svc of services) {
    const realPrice = Number(svc.real_price) || 0;
    const advertisedPrice = Number(svc.advertised_price) || 0;
    const effectivePrice = realPrice > 0 ? realPrice : advertisedPrice;
    if (effectivePrice <= 0) continue;

    const bookings = await readonlyQuery('appointment_service', 'findMany', {
      where: {
        service_id: svc.id,
        appointment: {
          scheduled_date: { gte: new Date(lookbackStr) },
          status: { in: ['completed', 'confirmed'] },
        },
      },
      select: { amount: true, duration_minutes: true, appointment: { select: { discount_amount: true, total_amount: true } } },
    }, businessId) as any[];

    const bookingCount = bookings.length;
    const duration = svc.duration || 60;

    if (bookingCount === 0) {
      if (effectivePrice >= 80) {
        insights.push({
          serviceId: svc.id, serviceName: svc.name,
          listedPrice: advertisedPrice, realPrice: effectivePrice,
          avgBookedPrice: 0, bookingCount: 0, discountRate: 0,
          revenuePerHour: 0, duration,
          issue: 'zero_bookings_high_price',
        });
      }
      continue;
    }

    const amounts = bookings.map((b: any) => Number(b.amount) || 0);
    const avgBooked = amounts.reduce((a: number, b: number) => a + b, 0) / bookingCount;
    const discountedCount = bookings.filter((b: any) => Number(b.appointment?.discount_amount) > 0).length;
    const discountRate = Math.round((discountedCount / bookingCount) * 100);
    const revenuePerHour = Math.round((avgBooked / (duration / 60)) * 100) / 100;

    const priceDiff = ((effectivePrice - avgBooked) / effectivePrice) * 100;

    const base = {
      serviceId: svc.id, serviceName: svc.name,
      listedPrice: advertisedPrice, realPrice: effectivePrice,
      avgBookedPrice: Math.round(avgBooked * 100) / 100,
      bookingCount, discountRate, revenuePerHour, duration,
    };

    if (bookingCount >= 5 && priceDiff <= 5 && discountRate < 15) {
      insights.push({ ...base, issue: 'strong_performer' });
    } else if (priceDiff > 25) {
      insights.push({ ...base, issue: 'heavy_discounting' });
    } else if (bookingCount >= 5 && priceDiff <= 5) {
      insights.push({ ...base, issue: 'underpriced' });
    } else if (bookingCount <= 2 && effectivePrice >= 60) {
      insights.push({ ...base, issue: 'overpriced' });
    }
  }

  insights.sort((a, b) => {
    const order: Record<string, number> = { heavy_discounting: 0, zero_bookings_high_price: 1, overpriced: 2, underpriced: 3, strong_performer: 4 };
    return (order[a.issue] ?? 5) - (order[b.issue] ?? 5);
  });

  return insights.slice(0, 6);
}

// ── Scanner 13: Revenue Pattern ──────────────────────────────

async function scanRevenuePattern(businessId: number, todayStr: string): Promise<RevenuePattern | null> {
  const now = new Date(todayStr + 'T12:00:00Z');
  const weeksBack = 12;
  const lookbackDate = new Date(now);
  lookbackDate.setDate(lookbackDate.getDate() - (weeksBack * 7));

  const appts = await readonlyQuery('appointment', 'findMany', {
    where: {
      scheduled_date: { gte: lookbackDate, lte: now },
      status: { in: ['completed', 'checked_in'] },
    },
    select: {
      id: true,
      scheduled_date: true,
      total_amount: true,
      discount_amount: true,
      payment_method: true,
      status: true,
    },
  }, businessId) as any[];

  if (!appts || appts.length < 5) return null;

  const svcData = await readonlyQuery('appointment_service', 'findMany', {
    where: {
      appointment: {
        business_id: businessId,
        scheduled_date: { gte: lookbackDate, lte: now },
        status: { in: ['completed', 'checked_in'] },
      },
    },
    select: {
      amount: true,
      service: { select: { name: true } },
    },
  }, businessId) as any[];

  const num = (v: any) => parseFloat(v) || 0;

  const totalRevenue = appts.reduce((s: number, a: any) => s + num(a.total_amount), 0);
  const totalAppointments = appts.length;
  const avgTicketSize = Math.round(totalRevenue / totalAppointments);

  const fullDayNames: Record<string, string> = {
    Sun: 'Sunday', Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday',
    Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday',
  };
  const dayAbbrevs = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  const weekBuckets: Record<string, { revenue: number; appointments: number; weekStart: Date }> = {};
  const dayRevenue: Record<string, { total: number; count: number }> = {};
  const paymentCounts: Record<string, { count: number; total: number }> = {};
  let totalDiscounts = 0;
  let heavyDiscountDays = 0;

  const dailyRevenue: Record<string, number> = {};
  const dailyDiscount: Record<string, number> = {};

  for (const a of appts) {
    const d = new Date(a.scheduled_date);
    const dateStr = d.toISOString().split('T')[0];
    const dayOfWeek = dayAbbrevs[d.getUTCDay()];
    const amount = num(a.total_amount);
    const discount = num(a.discount_amount);

    // Week bucket — start on Monday
    const weekStart = new Date(d);
    weekStart.setDate(weekStart.getDate() - ((weekStart.getUTCDay() + 6) % 7));
    const weekKey = weekStart.toISOString().split('T')[0];

    if (!weekBuckets[weekKey]) {
      weekBuckets[weekKey] = { revenue: 0, appointments: 0, weekStart };
    }
    weekBuckets[weekKey].revenue += amount;
    weekBuckets[weekKey].appointments += 1;

    if (!dayRevenue[dayOfWeek]) dayRevenue[dayOfWeek] = { total: 0, count: 0 };
    dayRevenue[dayOfWeek].total += amount;
    dayRevenue[dayOfWeek].count += 1;

    dailyRevenue[dateStr] = (dailyRevenue[dateStr] || 0) + amount;
    dailyDiscount[dateStr] = (dailyDiscount[dateStr] || 0) + discount;

    const method = a.payment_method || 'Other';
    if (!paymentCounts[method]) paymentCounts[method] = { count: 0, total: 0 };
    paymentCounts[method].count += 1;
    paymentCounts[method].total += amount;

    totalDiscounts += discount;
  }

  for (const [date, rev] of Object.entries(dailyRevenue)) {
    const disc = dailyDiscount[date] || 0;
    if (rev > 0 && disc / rev > 0.20) heavyDiscountDays++;
  }

  const weekKeys = Object.keys(weekBuckets).sort();
  const recentWeeks = weekKeys.slice(-4).map(wk => {
    const b = weekBuckets[wk];
    const weekEnd = new Date(b.weekStart);
    weekEnd.setDate(weekEnd.getDate() + 6);
    const startLabel = b.weekStart.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    const endLabel = weekEnd.toLocaleDateString('en-US', { day: 'numeric' });
    return {
      weekLabel: `${startLabel}-${endLabel}`,
      revenue: Math.round(b.revenue),
      appointments: b.appointments,
      avgTicket: b.appointments > 0 ? Math.round(b.revenue / b.appointments) : 0,
    };
  });

  const dayEntries = Object.entries(dayRevenue).map(([day, data]) => ({
    day: fullDayNames[day] || day,
    avgRevenue: Math.round(data.total / weeksBack),
  }));
  dayEntries.sort((a, b) => b.avgRevenue - a.avgRevenue);
  const bestRevenueDay = dayEntries[0] || { day: 'N/A', avgRevenue: 0 };
  const worstRevenueDay = dayEntries.filter(d => d.avgRevenue > 0).pop() || dayEntries[dayEntries.length - 1] || { day: 'N/A', avgRevenue: 0 };

  const serviceTotals: Record<string, { revenue: number; count: number }> = {};
  for (const s of (svcData || [])) {
    const name = s.service?.name || 'Unknown';
    if (!serviceTotals[name]) serviceTotals[name] = { revenue: 0, count: 0 };
    serviceTotals[name].revenue += num(s.amount);
    serviceTotals[name].count += 1;
  }
  const topServicesByRevenue = Object.entries(serviceTotals)
    .map(([name, data]) => ({
      name,
      totalRevenue: Math.round(data.revenue),
      count: data.count,
      avgPrice: data.count > 0 ? Math.round(data.revenue / data.count) : 0,
    }))
    .sort((a, b) => b.totalRevenue - a.totalRevenue)
    .slice(0, 5);

  const paymentBreakdown = Object.entries(paymentCounts)
    .map(([method, data]) => ({
      method,
      count: data.count,
      total: Math.round(data.total),
      percent: Math.round((data.total / totalRevenue) * 100),
    }))
    .sort((a, b) => b.total - a.total);

  // Trend: compare first half avg vs second half avg
  const weeklyTotals = weekKeys.map(wk => weekBuckets[wk].revenue);
  let trend: 'growing' | 'stable' | 'declining' = 'stable';
  let trendPercent = 0;
  if (weeklyTotals.length >= 4) {
    const half = Math.floor(weeklyTotals.length / 2);
    const avgFirst = weeklyTotals.slice(0, half).reduce((a, b) => a + b, 0) / half;
    const avgSecond = weeklyTotals.slice(half).reduce((a, b) => a + b, 0) / (weeklyTotals.length - half);
    if (avgFirst > 0) {
      trendPercent = Math.round(((avgSecond - avgFirst) / avgFirst) * 100);
      if (trendPercent > 15) trend = 'growing';
      else if (trendPercent < -15) trend = 'declining';
    }
  }

  const avgWeeklyRevenue = weeklyTotals.length > 0
    ? Math.round(weeklyTotals.reduce((a, b) => a + b, 0) / weeklyTotals.length)
    : 0;
  const uniqueDays = Object.keys(dailyRevenue).length;
  const avgDailyRevenue = uniqueDays > 0 ? Math.round(totalRevenue / uniqueDays) : 0;

  // Anomalies: flag weeks with >30% deviation from average
  const anomalies: RevenuePattern['anomalies'] = [];
  for (let i = 0; i < weekKeys.length; i++) {
    const wkRev = weeklyTotals[i];
    if (avgWeeklyRevenue > 0) {
      const deviation = ((wkRev - avgWeeklyRevenue) / avgWeeklyRevenue) * 100;
      if (deviation < -30) {
        const ws = new Date(weekBuckets[weekKeys[i]].weekStart);
        const we = new Date(ws);
        we.setDate(we.getDate() + 6);
        anomalies.push({
          type: 'revenue_drop',
          description: `Revenue dropped ${Math.abs(Math.round(deviation))}% vs average during ${ws.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}-${we.toLocaleDateString('en-US', { day: 'numeric' })} — check if staff was short`,
          date: weekKeys[i],
          severity: 'warning',
        });
      } else if (deviation > 50) {
        const ws = new Date(weekBuckets[weekKeys[i]].weekStart);
        const we = new Date(ws);
        we.setDate(we.getDate() + 6);
        anomalies.push({
          type: 'revenue_spike',
          description: `Revenue spiked ${Math.round(deviation)}% above average during ${ws.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}-${we.toLocaleDateString('en-US', { day: 'numeric' })}`,
          date: weekKeys[i],
          severity: 'info',
        });
      }
    }
  }
  if (heavyDiscountDays > 3) {
    anomalies.push({
      type: 'heavy_discount',
      description: `${heavyDiscountDays} days with discounts exceeding 20% of revenue`,
      severity: 'warning',
    });
  }
  if (avgTicketSize < 30 && totalAppointments > 10) {
    anomalies.push({
      type: 'low_ticket',
      description: `Average ticket of $${avgTicketSize} is unusually low — check if services are being underpriced or heavily discounted`,
      severity: 'warning',
    });
  }

  const discountPercent = totalRevenue > 0 ? Math.round((totalDiscounts / totalRevenue) * 100) : 0;

  let insight = '';
  if (trend === 'growing') {
    insight = `Revenue is trending up ${trendPercent}%. ${bestRevenueDay.day}s are your strongest day. ${topServicesByRevenue.length > 0 ? `"${topServicesByRevenue[0].name}" is your top earner.` : ''} Keep the momentum going.`;
  } else if (trend === 'declining') {
    insight = `Revenue has dipped ${Math.abs(trendPercent)}% compared to earlier weeks. Focus on filling ${worstRevenueDay.day} gaps and promoting your top service${topServicesByRevenue.length > 0 ? ` "${topServicesByRevenue[0].name}"` : ''}.`;
  } else {
    insight = `Revenue is holding steady at about $${avgWeeklyRevenue.toLocaleString()}/week. ${bestRevenueDay.day}s generate the most revenue.${discountPercent > 10 ? ` Discounts make up ${discountPercent}% of revenue — consider tightening discount policies.` : ''}`;
  }

  return {
    periodStart: lookbackDate.toISOString().split('T')[0],
    periodEnd: todayStr,
    weeksAnalyzed: weeksBack,
    totalRevenue: Math.round(totalRevenue),
    avgWeeklyRevenue,
    avgDailyRevenue,
    avgTicketSize,
    totalAppointments,
    trend,
    trendPercent,
    recentWeeks,
    bestRevenueDay,
    worstRevenueDay,
    topServicesByRevenue,
    paymentBreakdown,
    totalDiscounts: Math.round(totalDiscounts),
    discountPercent,
    heavyDiscountDays,
    anomalies,
    insight,
  };
}

// ── Scanner 14: Staff Performance ────────────────────────────

async function scanStaffPerformance(businessId: number, todayStr: string): Promise<StaffPerformanceData | null> {
  const now = new Date(todayStr + 'T12:00:00Z');
  const weeksBack = 12;
  const lookbackDate = new Date(now);
  lookbackDate.setDate(lookbackDate.getDate() - (weeksBack * 7));

  const techs = await readonlyQuery('technician', 'findMany', {
    where: { status: 'active' },
    select: {
      id: true,
      full_name: true,
      status: true,
      rating: true,
      default_commission_rate: true,
    },
  }, businessId) as any[];

  if (!techs || techs.length === 0) return null;

  const apptServices = await readonlyQuery('appointment_service', 'findMany', {
    where: {
      appointment: {
        business_id: businessId,
        scheduled_date: { gte: lookbackDate, lte: now },
      },
      technician_id: { not: null },
    },
    select: {
      technician_id: true,
      amount: true,
      duration_minutes: true,
      status: true,
      service: { select: { name: true } },
      appointment: { select: { id: true, status: true, scheduled_date: true } },
    },
  }, businessId) as any[];

  if (!apptServices || apptServices.length === 0) return null;

  const num = (v: any) => parseFloat(v) || 0;

  const techData: Record<number, {
    totalAppointments: number;
    completedAppointments: number;
    noShows: number;
    cancellations: number;
    totalRevenue: number;
    totalBookedMinutes: number;
    serviceMap: Record<string, { count: number; revenue: number }>;
    seenApptIds: Set<number>;
  }> = {};

  for (const svc of apptServices) {
    const tid = svc.technician_id;
    if (!tid) continue;

    if (!techData[tid]) {
      techData[tid] = {
        totalAppointments: 0,
        completedAppointments: 0,
        noShows: 0,
        cancellations: 0,
        totalRevenue: 0,
        totalBookedMinutes: 0,
        serviceMap: {},
        seenApptIds: new Set(),
      };
    }

    const d = techData[tid];
    const apptId = svc.appointment?.id;
    const apptStatus = svc.appointment?.status;

    // Deduplicate appointment-level counts (one appointment can have multiple services)
    if (apptId && !d.seenApptIds.has(apptId)) {
      d.seenApptIds.add(apptId);
      d.totalAppointments += 1;

      if (apptStatus === 'completed' || apptStatus === 'checked_in') {
        d.completedAppointments += 1;
      } else if (apptStatus === 'no_show') {
        d.noShows += 1;
      } else if (apptStatus === 'cancelled') {
        d.cancellations += 1;
      }
    }

    // Revenue and minutes from completed services only
    if (apptStatus === 'completed' || apptStatus === 'checked_in') {
      d.totalRevenue += num(svc.amount);
      d.totalBookedMinutes += num(svc.duration_minutes);

      const svcName = svc.service?.name || 'Unknown';
      if (!d.serviceMap[svcName]) d.serviceMap[svcName] = { count: 0, revenue: 0 };
      d.serviceMap[svcName].count += 1;
      d.serviceMap[svcName].revenue += num(svc.amount);
    }
  }

  // 5 working days × 8 hours/day for the period
  const totalAvailableMinutes = weeksBack * 5 * 8 * 60;

  const scorecards: TechScorecard[] = techs.map((tech: any) => {
    const d = techData[tech.id];
    const hasData = !!d;
    const commissionRate = num(tech.default_commission_rate);

    const topServices = hasData
      ? Object.entries(d.serviceMap)
          .map(([name, data]) => ({ name, count: data.count, revenue: Math.round(data.revenue) }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 3)
      : [];

    return {
      techId: tech.id,
      name: tech.full_name || `Tech #${tech.id}`,
      status: tech.status,
      totalAppointments: hasData ? d.totalAppointments : 0,
      completedAppointments: hasData ? d.completedAppointments : 0,
      noShows: hasData ? d.noShows : 0,
      noShowRate: hasData && d.totalAppointments > 0 ? Math.round((d.noShows / d.totalAppointments) * 100) : 0,
      cancellations: hasData ? d.cancellations : 0,
      totalRevenue: hasData ? Math.round(d.totalRevenue) : 0,
      avgRevenuePerAppointment: hasData && d.completedAppointments > 0 ? Math.round(d.totalRevenue / d.completedAppointments) : 0,
      commissionRate: commissionRate > 0 ? commissionRate : null,
      estimatedCommission: hasData && commissionRate > 0 ? Math.round(d.totalRevenue * (commissionRate / 100)) : 0,
      totalBookedMinutes: hasData ? Math.round(d.totalBookedMinutes) : 0,
      utilizationPercent: hasData ? Math.round((d.totalBookedMinutes / totalAvailableMinutes) * 100) : 0,
      topServices,
      avgRating: num(tech.rating) > 0 ? Math.round(num(tech.rating) * 10) / 10 : null,
      revenueRank: 0,
      volumeRank: 0,
      utilizationRank: 0,
    };
  });

  // Rank
  const byRevenue = [...scorecards].sort((a, b) => b.totalRevenue - a.totalRevenue);
  const byVolume = [...scorecards].sort((a, b) => b.completedAppointments - a.completedAppointments);
  const byUtilization = [...scorecards].sort((a, b) => b.utilizationPercent - a.utilizationPercent);

  for (let i = 0; i < byRevenue.length; i++) byRevenue[i].revenueRank = i + 1;
  for (let i = 0; i < byVolume.length; i++) byVolume[i].volumeRank = i + 1;
  for (let i = 0; i < byUtilization.length; i++) byUtilization[i].utilizationRank = i + 1;

  const top = byRevenue[0];
  const topPerformer = {
    name: top.name,
    reason: `highest revenue ($${top.totalRevenue.toLocaleString()}) with ${top.utilizationPercent}% utilization`,
  };

  const attentionNeeded: Array<{ name: string; issue: string }> = [];
  for (const sc of scorecards) {
    if (sc.noShowRate > 10 && sc.totalAppointments >= 3) {
      attentionNeeded.push({ name: sc.name, issue: `${sc.noShowRate}% no-show rate (${sc.noShows} of ${sc.totalAppointments} appointments)` });
    }
    if (sc.utilizationPercent < 30 && sc.totalAppointments > 0) {
      attentionNeeded.push({ name: sc.name, issue: `Only ${sc.utilizationPercent}% utilization — consider scheduling more clients` });
    }
  }

  const totalTeamRevenue = scorecards.reduce((s, sc) => s + sc.totalRevenue, 0);
  const avgUtilization = scorecards.length > 0
    ? Math.round(scorecards.reduce((s, sc) => s + sc.utilizationPercent, 0) / scorecards.length)
    : 0;

  let teamInsight = '';
  if (attentionNeeded.length === 0) {
    teamInsight = `Your team of ${scorecards.length} techs generated $${totalTeamRevenue.toLocaleString()} over ${weeksBack} weeks with ${avgUtilization}% average utilization. Everyone is performing well.`;
  } else {
    teamInsight = `Your team generated $${totalTeamRevenue.toLocaleString()} over ${weeksBack} weeks. ${top.name} leads in revenue. ${attentionNeeded.length} tech(s) need attention — review their metrics and consider coaching or schedule adjustments.`;
  }

  scorecards.sort((a, b) => b.totalRevenue - a.totalRevenue);

  return {
    periodWeeks: weeksBack,
    totalTechs: scorecards.length,
    scorecards,
    topPerformer,
    attentionNeeded,
    teamInsight,
  };
}

// ── Demand Prediction Scanner ────────────────────────────────

interface DemandPrediction {
  nextWeekStart: string;
  nextWeekEnd: string;
  predictedTotal: number;
  predictedAppointments: number;
  predictedWalkIns: number;
  historicalAvgPerWeek: number;
  trend: 'growing' | 'stable' | 'declining';
  trendPercent: number;
  busiestDay: { day: string; totalClients: number; label: string };
  slowestDay: { day: string; totalClients: number; label: string };
  peakHours: string[];
  deadHours: string[];
  topServices: Array<{ name: string; totalBookings: number; label: string }>;
  walkInShare: number;
  staffingAdvice: string;
}

function humanCount(n: number): string {
  if (n === 0) return 'none';
  if (n === 1) return '1';
  return String(n);
}

function humanDayLabel(total: number): string {
  if (total === 0) return 'no clients';
  if (total === 1) return '1 client';
  return `about ${total} clients`;
}

async function scanDemandPrediction(businessId: number, todayStr: string): Promise<DemandPrediction | null> {
  const now = new Date(todayStr + 'T12:00:00Z');
  const weeksBack = 12;
  const lookbackDate = new Date(now);
  lookbackDate.setDate(lookbackDate.getDate() - (weeksBack * 7));

  let allAppts: any[] = [];
  let allWalkIns: any[] = [];
  try {
    allAppts = (await readonlyQuery('appointment', 'findMany', {
      where: { scheduled_date: { gte: lookbackDate, lte: now } },
      select: { scheduled_date: true, start_time: true, status: true },
    }, businessId) as any[]) || [];
  } catch { /* appointment query failed — proceed with what we have */ }
  try {
    allWalkIns = (await readonlyQuery('qr_checkin_log', 'findMany', {
      where: {
        checked_in_at: { gte: lookbackDate, lte: now },
        checkin_type: 'walkin',
      },
      select: { checked_in_at: true },
    }, businessId) as any[]) || [];
  } catch { /* walk-in query failed — proceed with what we have */ }

  const totalEvents = (allAppts?.length || 0) + (allWalkIns?.length || 0);
  if (totalEvents < 3) return null;

  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const fullDayNames: Record<string, string> = { Sun: 'Sunday', Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday' };
  const dayCounts: Record<string, number> = {};
  const hourCount: Record<string, number> = {};
  const weekBuckets: Record<string, number> = {};
  const weekBucketsAppt: Record<string, number> = {};
  const weekBucketsWalkIn: Record<string, number> = {};

  function getWeekKey(d: Date): string {
    const jan1 = new Date(d.getUTCFullYear(), 0, 1);
    const weekNum = Math.ceil(((d.getTime() - jan1.getTime()) / 86400000 + jan1.getUTCDay() + 1) / 7);
    return `${d.getUTCFullYear()}-W${weekNum}`;
  }

  for (const a of (allAppts || [])) {
    const d = new Date(a.scheduled_date);
    const day = dayNames[d.getUTCDay()];
    const wk = getWeekKey(d);
    dayCounts[day] = (dayCounts[day] || 0) + 1;
    weekBuckets[wk] = (weekBuckets[wk] || 0) + 1;
    weekBucketsAppt[wk] = (weekBucketsAppt[wk] || 0) + 1;
    if (a.start_time) {
      const h = String(a.start_time).split(':')[0].padStart(2, '0');
      hourCount[h] = (hourCount[h] || 0) + 1;
    }
  }

  for (const wi of (allWalkIns || [])) {
    const d = new Date(wi.checked_in_at);
    const day = dayNames[d.getUTCDay()];
    const wk = getWeekKey(d);
    dayCounts[day] = (dayCounts[day] || 0) + 1;
    weekBuckets[wk] = (weekBuckets[wk] || 0) + 1;
    weekBucketsWalkIn[wk] = (weekBucketsWalkIn[wk] || 0) + 1;
    const h = String(d.getUTCHours()).padStart(2, '0');
    hourCount[h] = (hourCount[h] || 0) + 1;
  }

  const weeks = Object.keys(weekBuckets).sort();
  const weeklyTotals = weeks.map(w => weekBuckets[w]);
  const weeklyAppts = weeks.map(w => weekBucketsAppt[w] || 0);
  const weeklyWalkIns = weeks.map(w => weekBucketsWalkIn[w] || 0);

  const avgPerWeek = weeklyTotals.length > 0
    ? Math.round(weeklyTotals.reduce((a, b) => a + b, 0) / weeklyTotals.length)
    : 0;

  const totalWalkIns = (allWalkIns || []).length;
  const walkInShare = totalEvents > 0 ? Math.round((totalWalkIns / totalEvents) * 100) : 0;

  let trend: 'growing' | 'stable' | 'declining' = 'stable';
  let trendPercent = 0;
  if (weeklyTotals.length >= 4) {
    const half = Math.floor(weeklyTotals.length / 2);
    const avgFirst = weeklyTotals.slice(0, half).reduce((a, b) => a + b, 0) / half;
    const avgSecond = weeklyTotals.slice(half).reduce((a, b) => a + b, 0) / (weeklyTotals.length - half);
    if (avgFirst > 0) {
      trendPercent = Math.round(((avgSecond - avgFirst) / avgFirst) * 100);
      if (trendPercent > 15) trend = 'growing';
      else if (trendPercent < -15) trend = 'declining';
    }
  }

  const dayAvgs = dayNames.map(d => {
    const total = dayCounts[d] || 0;
    const perWeek = Math.round(total / weeksBack);
    return { day: d, totalPerWeek: perWeek, raw: total };
  });
  dayAvgs.sort((a, b) => b.raw - a.raw);
  const busiestDay = dayAvgs[0];
  const slowestDay = dayAvgs.filter(d => d.raw > 0).pop() || dayAvgs[dayAvgs.length - 1];

  const hourEntries = Object.entries(hourCount).sort((a, b) => b[1] - a[1]);
  const peakHours = hourEntries.slice(0, 3).map(([h]) => formatHour(h));
  const allHourSlots = Array.from({ length: 10 }, (_, i) => String(i + 9).padStart(2, '0'));
  const deadHours = allHourSlots
    .filter(h => !hourCount[h] || hourCount[h] <= 1)
    .slice(0, 3)
    .map(h => formatHour(h));

  const svcBookings = await readonlyQuery('appointment_service', 'findMany', {
    where: {
      appointment: { business_id: businessId, scheduled_date: { gte: lookbackDate, lte: now } },
    },
    select: { service: { select: { name: true } } },
  }, businessId) as any[];

  const svcCounts: Record<string, number> = {};
  for (const b of (svcBookings || [])) {
    const name = b.service?.name;
    if (name) svcCounts[name] = (svcCounts[name] || 0) + 1;
  }
  const topServices = Object.entries(svcCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([name, cnt]) => {
      const perWeek = Math.round(cnt / weeksBack);
      return { name, totalBookings: cnt, label: perWeek >= 1 ? `~${perWeek}/week` : `${cnt} total in ${weeksBack} weeks` };
    });

  const nextWeekStart = new Date(now);
  const dow = nextWeekStart.getUTCDay();
  nextWeekStart.setDate(nextWeekStart.getDate() + (7 - dow) + 1);
  const nextWeekEnd = new Date(nextWeekStart);
  nextWeekEnd.setDate(nextWeekEnd.getDate() + 6);

  const recentLen = Math.min(3, weeklyTotals.length);
  const recentAvg = recentLen > 0
    ? Math.round(weeklyTotals.slice(-recentLen).reduce((a, b) => a + b, 0) / recentLen)
    : avgPerWeek;
  const recentApptAvg = recentLen > 0
    ? Math.round(weeklyAppts.slice(-recentLen).reduce((a, b) => a + b, 0) / recentLen)
    : 0;
  const recentWalkInAvg = recentLen > 0
    ? Math.round(weeklyWalkIns.slice(-recentLen).reduce((a, b) => a + b, 0) / recentLen)
    : 0;

  const multiplier = trend === 'growing' ? 1.1 : trend === 'declining' ? 0.9 : 1;
  const predictedTotal = Math.round(recentAvg * multiplier);
  const predictedAppointments = Math.round(recentApptAvg * multiplier);
  const predictedWalkIns = Math.round(recentWalkInAvg * multiplier);

  let staffingAdvice = '';
  if (predictedTotal > avgPerWeek * 1.2) {
    staffingAdvice = `Busier-than-average week expected. Have all techs available, especially on ${fullDayNames[busiestDay.day]}s.`;
  } else if (predictedTotal < avgPerWeek * 0.8) {
    staffingAdvice = `Lighter week ahead. You could reduce staffing on ${fullDayNames[slowestDay.day]}s.` + (deadHours.length > 0 ? ` Focus promotions on ${deadHours.join(', ')} to fill dead hours.` : '');
  } else {
    staffingAdvice = `Average week expected. Keep normal staffing.` + (deadHours.length > 0 ? ` Consider promotions for ${deadHours.join(', ')} slots.` : '');
  }

  return {
    nextWeekStart: nextWeekStart.toISOString().split('T')[0],
    nextWeekEnd: nextWeekEnd.toISOString().split('T')[0],
    predictedTotal,
    predictedAppointments,
    predictedWalkIns,
    historicalAvgPerWeek: avgPerWeek,
    trend,
    trendPercent,
    busiestDay: { day: busiestDay.day, totalClients: busiestDay.totalPerWeek, label: humanDayLabel(busiestDay.totalPerWeek) },
    slowestDay: { day: slowestDay.day, totalClients: slowestDay.totalPerWeek, label: humanDayLabel(slowestDay.totalPerWeek) },
    peakHours,
    deadHours,
    topServices,
    walkInShare,
    staffingAdvice,
  };
}

function formatHour(h: string): string {
  const n = parseInt(h, 10);
  if (n === 0 || n === 12) return n === 0 ? '12 AM' : '12 PM';
  return n < 12 ? `${n} AM` : `${n - 12} PM`;
}

interface AdsContext {
  hasSyncStatus: boolean;
  hasCalendar: boolean;
  calendarStatus: string | null;
  socialLinks: { facebook?: string; instagram?: string; tiktok?: string; youtube?: string };
  topServices: Array<{ id: number; name: string; price: number }>;
}

async function getAdsContext(businessId: number): Promise<AdsContext> {
  const biz = await readonlyQuery('new_business', 'findFirst', {
    where: {},
    select: { facebook: true, instagram: true, tiktok: true, youtube: true },
  }, businessId) as any;

  const topServices = await readonlyQuery('business_custom_service', 'findMany', {
    where: { is_active: true },
    select: { id: true, name: true, advertised_price: true },
    take: 10,
    orderBy: { advertised_price: 'desc' },
  }, businessId) as any[];

  let hasSyncStatus = false;
  let hasCalendar = false;
  let calendarStatus: string | null = null;
  try {
    const { businessDb } = await import('@/lib/businessDb');
    const syncRows: any[] = await (businessDb as any).$queryRaw`
      SELECT id FROM ads."BusinessSyncStatus" WHERE external_business_id = ${businessId} LIMIT 1
    `;
    hasSyncStatus = syncRows.length > 0;
    if (hasSyncStatus) {
      const calRows: any[] = await (businessDb as any).$queryRaw`
        SELECT cc.status FROM ads."ContentCalendar" cc
        JOIN ads."BusinessSyncStatus" bss ON cc.sync_status_id = bss.id
        WHERE bss.external_business_id = ${businessId}
        ORDER BY cc.created_at DESC LIMIT 1
      `;
      if (calRows.length > 0) {
        hasCalendar = true;
        calendarStatus = calRows[0].status;
      }
    }
  } catch (e) {
    console.warn('[Marketing] Could not query ads schema:', (e as Error).message);
  }

  return {
    hasSyncStatus,
    hasCalendar,
    calendarStatus,
    socialLinks: { facebook: biz?.facebook, instagram: biz?.instagram, tiktok: biz?.tiktok, youtube: biz?.youtube },
    topServices: (topServices || []).map((s: any) => ({ id: s.id, name: s.name, price: Number(s.advertised_price) || 0 })),
  };
}

async function scanMarketingOpportunities(businessId: number, todayStr: string): Promise<MarketingOpportunity[]> {
  const [detectorResults, adsCtx] = await Promise.all([
    Promise.allSettled([
      detectBlogNeed(businessId, todayStr),
      detectSlowPeriod(businessId, todayStr),
      detectTrendingService(businessId, todayStr),
      detectReviewMilestone(businessId),
      detectSeasonalOpportunity(todayStr),
      detectStarPerformer(businessId, todayStr),
      detectNewServiceLaunch(businessId, todayStr),
    ]),
    getAdsContext(businessId),
  ]);

  const opportunities: MarketingOpportunity[] = [];
  for (const r of detectorResults) {
    if (r.status === 'fulfilled' && r.value) {
      (r.value as any)._adsContext = adsCtx;
      opportunities.push(r.value);
    }
  }

  return opportunities.slice(0, 7);
}

// ── Scanner: First-Time Welcome ─────────────────────────────

async function scanFirstTimeWelcome(businessId: number, todayStr: string, tomorrowStr: string): Promise<FirstTimeWelcome[]> {
  // Find upcoming appointments where the customer has only 1 total appointment (this one)
  const upcoming = (await readonlyQuery('appointment', 'findMany', {
    where: {
      scheduled_date: { gte: `${todayStr}T00:00:00.000Z`, lt: `${tomorrowStr}T23:59:59.999Z` },
      status: { in: ['confirmed', 'pending'] },
    },
    select: {
      id: true,
      customer_id: true,
      scheduled_date: true,
      start_time: true,
      services: {
        select: {
          technician_id: true,
          service: { select: { name: true } },
        },
      },
      participants: {
        select: { user_id: true },
      },
    },
  }, businessId)) as any[];

  if (upcoming.length === 0) return [];

  const results: FirstTimeWelcome[] = [];

  for (const apt of upcoming) {
    const userId = apt.participants?.[0]?.user_id;
    if (!userId) continue;

    // Check total appointment count for this customer
    const totalAppts = (await readonlyQuery('appointment', 'count', {
      where: {
        customer_id: apt.customer_id,
        status: { in: ['confirmed', 'pending', 'checked_in', 'completed'] },
      },
    }, businessId)) as number;

    // Only first-time if this is their only appointment
    if (totalAppts > 1) continue;

    // Get user details
    const user = (await readonlyQuery('user', 'findFirst', {
      where: { id: userId },
      select: { firstName: true, lastName: true, phoneNumber: true },
    }, businessId)) as any;

    if (!user?.phoneNumber) continue;

    // Get tech name
    const techId = apt.services?.[0]?.technician_id;
    let techName = 'your technician';
    if (techId) {
      const tech = (await readonlyQuery('technician', 'findFirst', {
        where: { id: techId },
        select: { full_name: true },
      }, businessId)) as any;
      techName = tech?.full_name || techName;
    }

    const serviceName = apt.services?.[0]?.service?.name || 'their service';

    results.push({
      appointmentId: apt.id,
      userId,
      customerName: [user.firstName, user.lastName].filter(Boolean).join(' ') || 'Guest',
      phone: user.phoneNumber,
      serviceName,
      techName,
      appointmentTime: apt.start_time || '',
      scheduledDate: todayStr,
    });
  }

  return results.slice(0, 5);
}

// ── Scanner: Client Birthdays ─────────────────────────────

async function scanClientBirthdays(businessId: number, todayStr: string): Promise<BirthdayClient[]> {
  const today = new Date(todayStr + 'T12:00:00Z');
  const month = today.getMonth() + 1;
  const day = today.getDate();

  // Also check tomorrow for pre-send
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const tMonth = tomorrow.getMonth() + 1;
  const tDay = tomorrow.getDate();

  // Get business customers — name/phone live on the user relation, not on business_customer
  const customers = (await readonlyQuery('business_customer', 'findMany', {
    where: {},
    select: {
      user_id: true,
    },
  }, businessId)) as any[];

  if (customers.length === 0) return [];

  const results: BirthdayClient[] = [];

  for (const cust of customers) {
    if (!cust.user_id) continue;

    const user = (await readonlyQuery('user', 'findFirst', {
      where: { id: cust.user_id },
      select: { birthDay: true, firstName: true, lastName: true, phoneNumber: true },
    }, businessId)) as any;

    if (!user?.birthDay) continue;

    const bd = new Date(user.birthDay);
    const bdMonth = bd.getMonth() + 1;
    const bdDay = bd.getDate();

    let daysUntil = -1;
    if (bdMonth === month && bdDay === day) daysUntil = 0;
    else if (bdMonth === tMonth && bdDay === tDay) daysUntil = 1;

    if (daysUntil < 0) continue;

    const phone = user.phoneNumber;
    if (!phone) continue;

    // Get visit history
    const visitCount = (await readonlyQuery('appointment', 'count', {
      where: {
        customer_id: cust.user_id,
        status: 'completed',
      },
    }, businessId)) as number;

    const lastApt = (await readonlyQuery('appointment', 'findFirst', {
      where: { customer_id: cust.user_id, status: 'completed' },
      orderBy: { scheduled_date: 'desc' },
      select: { scheduled_date: true },
    }, businessId)) as any;

    results.push({
      userId: cust.user_id,
      customerName: [user.firstName, user.lastName].filter(Boolean).join(' ') || 'Guest',
      phone,
      birthday: user.birthDay.toString().split('T')[0],
      daysUntilBirthday: daysUntil,
      lastVisitDate: lastApt?.scheduled_date?.toString().split('T')[0] || null,
      totalVisits: visitCount,
    });
  }

  return results.slice(0, 5);
}

// ── Scanner: Review Story Opportunities ────────────────────

async function scanStoryOpportunities(businessId: number): Promise<StoryOpportunityReview[]> {
  const { PrismaClient } = await import('@prisma/client');
  const storyPrisma = new PrismaClient();

  let analyzedIds: Set<number>;
  try {
    const existingInsights = await storyPrisma.reviewInsight.findMany({
      where: { businessId },
      select: { reviewId: true },
    });
    analyzedIds = new Set(existingInsights.map((i: any) => i.reviewId));
  } catch {
    analyzedIds = new Set();
  } finally {
    await storyPrisma.$disconnect();
  }

  const reviews = await readonlyQuery('business_review', 'findMany', {
    where: {
      rating: { gte: 4 },
    },
    select: {
      id: true,
      rating: true,
      content: true,
      created_at: true,
      technician_id: true,
    },
    orderBy: { created_at: 'desc' },
    take: 20,
  }, businessId) as any[];

  const candidates = reviews.filter(
    (r: any) => !analyzedIds.has(r.id) && r.content && r.content.length >= 20,
  );

  const techs = await readonlyQuery('technician', 'findMany', {
    where: {},
    select: { id: true, full_name: true },
  }, businessId) as any[];
  const techMap = new Map(techs.map((t: any) => [t.id, t.full_name]));

  return candidates.slice(0, 5).map((r: any) => ({
    reviewId: r.id,
    rating: r.rating,
    content: r.content || '',
    technicianName: r.technician_id ? (techMap.get(r.technician_id) || null) : null,
    createdAt: r.created_at?.toString() || '',
  }));
}

// ── LLM Formatter — turns raw data into task cards ─────────

interface ScanData {
  gaps: GapInfo[];
  noShows: NoShowInfo[];
  reviews: ReviewInfo[];
  coupons: CouponInfo[];
  rebookClients: RebookClient[];
  techUtil: TechUtilization[];
  brief: SalonBrief | null;
  eod: EODData | null;
  marketingOpportunities: MarketingOpportunity[];
  walkIns: WalkInInfo[];
  pricingInsights: PricingInsight[];
  demandPrediction: DemandPrediction | null;
  revenuePattern: RevenuePattern | null;
  staffPerformance: StaffPerformanceData | null;
  socialCalendarStatus: SocialCalendarStatus | null;
  welcomes: FirstTimeWelcome[];
  birthdays: BirthdayClient[];
  storyOpportunities: StoryOpportunityReview[];
  techSummaries: TechDaySummary[];
  scannedDays: string[];
}

async function formatAllTasks(data: ScanData, scanDate?: string): Promise<NailyTask[]> {
  const tasks: NailyTask[] = [];
  let taskId = 1;
  const displayDate = scanDate
    ? new Date(scanDate + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })
    : new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });

  // Morning brief (always present)
  if (data.brief) {
    const b = data.brief;
    b.gapCount = data.gaps.length;
    b.unrepliedReviews = data.reviews.length;
    b.expiringCoupons = data.coupons.length;
    b.rebookCandidates = data.rebookClients.length;

    tasks.push({
      id: `task_${taskId++}`,
      type: 'morning_brief',
      title: `Good morning! Here's your salon brief for ${displayDate}`,
      urgency: 'info',
      details: [
        `Today: ${b.totalAppointmentsToday} appointments (${b.confirmedToday} confirmed, ${b.completedToday} completed, ${b.pendingToday} pending).`,
        `${b.techsOnDuty} of ${b.totalTechs} technicians on duty.`,
        b.noShowToday > 0 ? `${b.noShowToday} no-show(s) today.` : '',
        b.gapCount > 0 ? `${b.gapCount} schedule gap(s) found.` : 'No schedule gaps detected.',
        b.unrepliedReviews > 0 ? `${b.unrepliedReviews} review(s) need a reply.` : '',
        b.expiringCoupons > 0 ? `${b.expiringCoupons} coupon(s) expiring soon.` : '',
        b.rebookCandidates > 0 ? `${b.rebookCandidates} client(s) ready for rebook outreach.` : '',
      ].filter(Boolean).join(' '),
      suggestedAction: 'Acknowledge',
    });
  }

  // No-shows (high urgency)
  for (const ns of data.noShows) {
    tasks.push({
      id: `task_${taskId++}`,
      type: 'no_show_alert',
      title: `${ns.customerName}'s ${to12h(ns.startTime)} appointment — not checked in (${ns.minutesLate} min late)`,
      urgency: 'high',
      details: `${ns.customerName} was booked at ${to12h(ns.startTime)}–${to12h(ns.endTime)} (${ns.totalAmount}). No check-in recorded. This opens a potential gap. Would you like me to send a check-in reminder?`,
      suggestedAction: 'Send reminder',
      data: { appointmentId: ns.appointmentId },
    });
  }

  // Unreplied reviews (high for low ratings, medium for others)
  for (const r of data.reviews) {
    const stars = '★'.repeat(r.rating) + '☆'.repeat(5 - r.rating);
    tasks.push({
      id: `task_${taskId++}`,
      type: 'review_reply_needed',
      title: `${stars} review needs a response${r.technicianName ? ` (${r.technicianName})` : ''}`,
      urgency: r.rating <= 3 ? 'high' : 'medium',
      details: `"${r.title}" — "${r.content.length > 150 ? r.content.slice(0, 150) + '...' : r.content}"${r.technicianName ? ` (Technician: ${r.technicianName})` : ''}. Posted ${formatDateAgo(r.createdAt)}. No reply yet.`,
      suggestedAction: 'Draft reply',
      data: { reviewId: r.reviewId, rating: r.rating },
    });
  }

  // Expiring coupons
  for (const c of data.coupons) {
    const usagePct = c.usageLimit ? Math.round((c.usageCount / c.usageLimit) * 100) : null;
    const expired = c.daysUntilExpiry <= 0;
    tasks.push({
      id: `task_${taskId++}`,
      type: 'coupon_expiring',
      title: expired
        ? `Coupon "${c.name}" (${c.code}) has expired — ${c.usageCount} uses`
        : `Coupon "${c.name}" (${c.code}) expires in ${c.daysUntilExpiry} day(s)`,
      urgency: expired ? 'low' : c.daysUntilExpiry <= 2 ? 'high' : 'medium',
      details: `${c.discountType === 'percentage' ? c.discountValue + '%' : '$' + c.discountValue} off. Used ${c.usageCount}${c.usageLimit ? ` of ${c.usageLimit}` : ''} time(s)${usagePct !== null ? ` (${usagePct}% used)` : ''}. Expires ${c.validTo}.${!expired && usagePct !== null && usagePct < 30 ? ' Underused — consider promoting to clients.' : ''}`,
      suggestedAction: expired ? 'Deactivate' : 'Promote to clients',
      data: { couponId: c.couponId, code: c.code },
    });
  }

  // Schedule gaps — show biggest gap per tech per day, today first then next open day
  const todayDate = scanDate || new Date().toISOString().split('T')[0];
  const scannedDays = [...new Set(data.gaps.map(g => g.date))].sort();
  const gapTasks: NailyTask[] = [];
  for (const day of scannedDays) {
    const isToday = day === todayDate;
    const dayLabel = isToday ? 'today' : formatDayLabel(day, todayDate);
    // Biggest gap per tech for this day
    const dayGaps = data.gaps
      .filter(g => g.date === day)
      .sort((a, b) => b.gapMinutes - a.gapMinutes);
    const seenTechs = new Set<number>();
    for (const g of dayGaps) {
      if (seenTechs.has(g.techId)) continue;
      seenTechs.add(g.techId);
      const techSummary = data.techSummaries.find(s => s.techId === g.techId && s.date === g.date);
      const utilNote = techSummary ? ` (${techSummary.utilizationPct}% booked)` : '';
      gapTasks.push({
        id: `task_${taskId++}`,
        type: 'schedule_gap',
        title: `${g.techName} has a ${formatMinutes(g.gapMinutes)} gap ${dayLabel} (${to12h(g.gapStart)}–${to12h(g.gapEnd)})${utilNote}`,
        urgency: isToday && g.gapMinutes >= 90 ? 'medium' : 'low',
        details: `${g.techName} is available but has no bookings between ${to12h(g.gapStart)}–${to12h(g.gapEnd)} on ${g.date} (${formatMinutes(g.gapMinutes)}).${utilNote ? ` Overall ${techSummary!.utilizationPct}% utilized that day.` : ''} Shall I text matching clients to fill this slot?`,
        suggestedAction: 'Text waitlist clients',
        data: { techId: g.techId, date: g.date, gapStart: g.gapStart, gapEnd: g.gapEnd, utilizationPct: techSummary?.utilizationPct },
      });
    }
  }
  tasks.push(...gapTasks.slice(0, 10));

  // Rebook opportunities
  if (data.rebookClients.length > 0) {
    const topClients = data.rebookClients.slice(0, 5);
    tasks.push({
      id: `task_${taskId++}`,
      type: 'rebook_opportunity',
      title: `${data.rebookClients.length} client(s) due for rebook (last visit ${data.rebookClients[0].daysSinceVisit}+ days ago)`,
      urgency: 'medium',
      details: topClients.map(c =>
        `${c.customerName} — last visit ${c.daysSinceVisit} days ago (${c.lastService} with ${c.lastTechName})`
      ).join('. ') + `. Shall I send personalized rebook texts?`,
      suggestedAction: 'Send rebook texts',
      data: { clientCount: data.rebookClients.length, clients: topClients },
    });
  }

  // Tech utilization alerts — disabled for now (data still computed via schedule_gap)
  const TECH_UTIL_ENABLED = false;
  const allSummaries = data.techSummaries.length > 0 ? data.techSummaries : data.techUtil.map(t => ({ ...t, date: todayDate, gaps: [] as GapInfo[] }));
  const underutilized = allSummaries.filter(t => t.utilizationPct < 30 && t.utilizationPct >= 0);
  if (TECH_UTIL_ENABLED && underutilized.length > 0) {
    // Deduplicate: prefer today over future days for the same tech
    const todayUtilTechIds = new Set(underutilized.filter(t => t.date === todayDate).map(t => t.techId));
    const dedupedUtil = underutilized.filter(t => {
      if (t.date !== todayDate && todayUtilTechIds.has(t.techId)) return false;
      return true;
    });
    for (const t of dedupedUtil.slice(0, 5)) {
      const dayLabel = t.date === todayDate ? 'today' : formatDayLabel(t.date, todayDate);
      tasks.push({
        id: `task_${taskId++}`,
        type: 'tech_utilization',
        title: `${t.techName} is only ${t.utilizationPct}% booked ${dayLabel} — ${formatMinutes(t.totalAvailableMinutes - t.bookedMinutes)} open`,
        urgency: 'low',
        details: `${t.techName} has ${t.appointmentCount} appointment(s) ${dayLabel} (${formatMinutes(t.bookedMinutes)}) out of ${formatMinutes(t.totalAvailableMinutes)} available. Want to run targeted outreach for their skill set?`,
        suggestedAction: 'Run targeted outreach',
        data: { techId: t.techId, date: t.date, utilizationPct: t.utilizationPct },
      });
    }
  }

  // End-of-day report
  if (data.eod) {
    const e = data.eod;
    const dateLabel = displayDate;
    tasks.push({
      id: `task_${taskId++}`,
      type: 'eod_report',
      title: `End-of-Day Report — ${dateLabel}`,
      urgency: 'info',
      details: buildEODDetails(e),
      suggestedAction: 'Acknowledge',
      data: e as any,
    });
  }

  // Marketing opportunities
  for (const opp of data.marketingOpportunities) {
    const mkt = formatMarketingOpportunity(opp);
    tasks.push({
      id: `task_${taskId++}`,
      type: 'marketing_opportunity',
      title: mkt.title,
      urgency: 'medium',
      details: mkt.details,
      suggestedAction: mkt.suggestedAction,
      data: opp as unknown as Record<string, unknown>,
    });
  }

  // Walk-in / appointment check-in detected (high urgency — client is in the salon)
  for (const wi of data.walkIns) {
    const isAppt = wi.checkinSource === 'appointment';
    const ad = wi.appointmentDetails;

    let historyLine: string;
    if (isAppt && ad) {
      const svcList = ad.services.length > 0 ? ad.services.join(', ') : 'service';
      const techPart = ad.assignedTechName ? ` with ${ad.assignedTechName}` : '';
      historyLine = `Checked in for ${ad.scheduledTime} appt. Service: ${svcList}${techPart}.`;
    } else if (wi.clientHistory) {
      historyLine = `Returning client (${wi.clientHistory.totalVisits} visits). Prefers ${wi.clientHistory.preferredServiceName || 'various services'}${wi.clientHistory.preferredTechName ? ` with ${wi.clientHistory.preferredTechName}` : ''}.`;
    } else {
      historyLine = 'New walk-in — no previous history.';
    }

    const availLine = wi.availableTechs.length > 0
      ? `${wi.availableTechs.filter(t => t.freeNow).length} tech(s) free now, ${wi.availableTechs.filter(t => !t.freeNow).length} available soon.`
      : 'No technicians currently available.';

    const queueLine = `#${wi.queuePosition} in queue · Est. wait ~${wi.estimatedWaitMinutes} min`;

    let title: string;
    let suggestedAction: string;
    if (wi.waitScenario === 'start_service' && ad) {
      title = `Appt check-in: ${wi.guestName} — ${ad.scheduledTime}${ad.assignedTechName ? ` w/ ${ad.assignedTechName}` : ''} (ready)`;
      suggestedAction = 'Start service';
    } else if (wi.waitScenario === 'assign_tech') {
      title = isAppt && ad
        ? `Appt check-in: ${wi.guestName} — ${ad.scheduledTime} (needs tech, est. ~${wi.estimatedWaitMinutes} min)`
        : `Walk-in: ${wi.guestName} (needs tech, est. ~${wi.estimatedWaitMinutes} min wait)`;
      suggestedAction = 'Assign technician';
    } else {
      title = `Walk-in: ${wi.guestName} (needs booking, est. ~${wi.estimatedWaitMinutes} min wait)`;
      suggestedAction = 'Create booking';
    }

    tasks.push({
      id: `task_${taskId++}`,
      type: 'walkin_detected',
      title,
      urgency: wi.minutesWaiting > 10 ? 'high' : 'medium',
      details: `${historyLine} ${availLine} ${queueLine}`,
      suggestedAction,
      data: {
        checkinId: wi.checkinId,
        guestName: wi.guestName,
        guestPhone: wi.guestPhone,
        userId: wi.userId,
        minutesWaiting: wi.minutesWaiting,
        clientHistory: wi.clientHistory,
        availableTechs: wi.availableTechs,
        checkinSource: wi.checkinSource,
        queuePosition: wi.queuePosition,
        estimatedWaitMinutes: wi.estimatedWaitMinutes,
        appointmentDetails: wi.appointmentDetails,
        waitScenario: wi.waitScenario,
        serviceIds: wi.serviceIds,
      },
    });
  }

  // Pricing Optimizer
  if (data.pricingInsights.length > 0) {
    const issues = data.pricingInsights;
    const problemCount = issues.filter(i => i.issue !== 'strong_performer').length;
    const strongCount = issues.filter(i => i.issue === 'strong_performer').length;

    const heavyDiscount = issues.filter(i => i.issue === 'heavy_discounting');
    const zeroBk = issues.filter(i => i.issue === 'zero_bookings_high_price');
    const overpriced = issues.filter(i => i.issue === 'overpriced');
    const underpriced = issues.filter(i => i.issue === 'underpriced');
    const strong = issues.filter(i => i.issue === 'strong_performer');

    const lines: string[] = [];

    lines.push(`Naily analyzed your ${issues.length + (issues.length < 6 ? ' most important' : '')} services based on the last 90 days of bookings, pricing, and discount patterns.`);

    if (heavyDiscount.length > 0) {
      lines.push(`\n⚠️ Heavy Discounting (${heavyDiscount.length}):`);
      for (const i of heavyDiscount) {
        lines.push(`• ${i.serviceName} — Real price $${i.realPrice}, avg paid $${i.avgBookedPrice} (${i.discountRate}% discounted). Fix: set real price to $${Math.round(i.avgBookedPrice + 5)} and stop coupon use.`);
      }
    }

    if (zeroBk.length > 0) {
      lines.push(`\n🚫 No Bookings at Current Price (${zeroBk.length}):`);
      for (const i of zeroBk) {
        lines.push(`• ${i.serviceName} — $${i.realPrice} with 0 bookings. Try: intro price at $${Math.round(i.realPrice * 0.8)} or bundle with a popular service.`);
      }
    }

    if (overpriced.length > 0) {
      lines.push(`\n📉 Low Demand (${overpriced.length}):`);
      for (const i of overpriced) {
        lines.push(`• ${i.serviceName} — $${i.realPrice}, only ${i.bookingCount} booking(s). Test $${Math.round(i.realPrice * 0.85)} for 2 weeks.`);
      }
    }

    if (underpriced.length > 0) {
      lines.push(`\n💡 Room to Raise (${underpriced.length}):`);
      for (const i of underpriced) {
        lines.push(`• ${i.serviceName} — $${i.realPrice}, ${i.bookingCount} bookings at full price. Raise to $${Math.round(i.realPrice * 1.1)}–$${Math.round(i.realPrice * 1.15)}.`);
      }
    }

    if (strong.length > 0) {
      lines.push(`\n✅ Performing Well (${strong.length}):`);
      for (const i of strong) {
        lines.push(`• ${i.serviceName} — $${i.realPrice}, ${i.bookingCount} bookings, $${i.revenuePerHour}/hr. Keep and promote.`);
      }
    }

    tasks.push({
      id: `task_${taskId++}`,
      type: 'pricing_optimizer',
      title: problemCount > 0
        ? `${problemCount} service(s) have pricing issues${strongCount > 0 ? ` — ${strongCount} performing well` : ''}`
        : `${strongCount} service(s) are priced perfectly`,
      urgency: problemCount > 0 ? 'medium' : 'info',
      details: lines.join('\n'),
      suggestedAction: problemCount > 0 ? 'Review pricing' : 'Keep it up',
      data: { insights: issues },
    });
  }

  // Demand Prediction
  if (data.demandPrediction) {
    const dp = data.demandPrediction;
    const trendEmoji = dp.trend === 'growing' ? '📈' : dp.trend === 'declining' ? '📉' : '➡️';
    const trendLabel = dp.trend === 'growing'
      ? `up ${dp.trendPercent}% vs earlier weeks`
      : dp.trend === 'declining'
        ? `down ${Math.abs(dp.trendPercent)}% vs earlier weeks`
        : 'holding steady';

    const topSvcFormatted = dp.topServices.length > 0
      ? dp.topServices.map(s => `• ${s.name} (${s.label})`).join('\n')
      : '• Not enough data yet';

    const walkInNote = dp.walkInShare > 0
      ? `\n🚶 Walk-In Traffic\n${dp.walkInShare}% of your total traffic comes from walk-ins (~${dp.predictedWalkIns}/week). Scheduled appointments: ~${dp.predictedAppointments}/week.`
      : '';

    const demandLines: string[] = [
      `Here's what to expect next week (${dp.nextWeekStart} → ${dp.nextWeekEnd}) based on your recent patterns.`,
      `\n${trendEmoji} Overall Trend`,
      `Your total client traffic is ${trendLabel}. You normally get about ${dp.historicalAvgPerWeek} clients/week. Next week: ~${dp.predictedTotal}.`,
      walkInNote,
      `\n📅 Day Patterns`,
      `Busiest: ${dp.busiestDay.day} (${dp.busiestDay.label}/week)`,
      `Slowest: ${dp.slowestDay.day} (${dp.slowestDay.label}/week)`,
      `\n🕐 Time Patterns`,
      `Peak hours: ${dp.peakHours.join(', ') || 'N/A'}`,
      dp.deadHours.length > 0 ? `Dead hours (run promos here): ${dp.deadHours.join(', ')}` : 'No obvious dead hours.',
      `\n⭐ Most Requested Services`,
      topSvcFormatted,
      `\n💡 Staffing Advice`,
      dp.staffingAdvice,
    ];

    tasks.push({
      id: `task_${taskId++}`,
      type: 'demand_prediction',
      title: `Next week forecast: ~${dp.predictedTotal} clients expected (${trendLabel})`,
      urgency: dp.trend === 'declining' ? 'medium' : 'info',
      details: demandLines.filter(Boolean).join('\n'),
      suggestedAction: dp.trend === 'declining' ? 'Run promotions' : 'Review forecast',
      data: {
        nextWeekStart: dp.nextWeekStart,
        nextWeekEnd: dp.nextWeekEnd,
        predictedTotal: dp.predictedTotal,
        predictedAppointments: dp.predictedAppointments,
        predictedWalkIns: dp.predictedWalkIns,
        walkInShare: dp.walkInShare,
        historicalAvg: dp.historicalAvgPerWeek,
        trend: dp.trend,
        trendPercent: dp.trendPercent,
        busiestDay: dp.busiestDay,
        slowestDay: dp.slowestDay,
        peakHours: dp.peakHours,
        deadHours: dp.deadHours,
        topServices: dp.topServices,
      },
    });
  }

  // Revenue Pattern
  if (data.revenuePattern) {
    const rp = data.revenuePattern;
    const trendLabel = rp.trend === 'growing'
      ? `up ${rp.trendPercent}% vs earlier weeks`
      : rp.trend === 'declining'
        ? `down ${Math.abs(rp.trendPercent)}%`
        : 'holding steady';

    const lines: string[] = [
      `Here's your revenue breakdown for the last ${rp.weeksAnalyzed} weeks.`,
      `\n💰 Overall`,
      `Total revenue: $${rp.totalRevenue.toLocaleString()} across ${rp.totalAppointments} appointments.`,
      `Average ticket: $${rp.avgTicketSize} per visit. Average week: $${rp.avgWeeklyRevenue.toLocaleString()}.`,
      `\n📈 Trend`,
      `Revenue is ${trendLabel}.`,
      `\n📅 Best & Worst Days`,
      `Best: ${rp.bestRevenueDay.day} (~$${rp.bestRevenueDay.avgRevenue.toLocaleString()}/day)`,
      `Slowest: ${rp.worstRevenueDay.day} (~$${rp.worstRevenueDay.avgRevenue.toLocaleString()}/day)`,
    ];

    if (rp.topServicesByRevenue.length > 0) {
      lines.push(`\n⭐ Top Revenue Services`);
      for (const svc of rp.topServicesByRevenue.slice(0, 5)) {
        lines.push(`• ${svc.name} — $${svc.totalRevenue.toLocaleString()} (${svc.count} bookings, avg $${svc.avgPrice})`);
      }
    }

    if (rp.paymentBreakdown.length > 0) {
      lines.push(`\n💳 Payment Methods`);
      for (const pm of rp.paymentBreakdown) {
        lines.push(`• ${pm.method}: ${pm.percent}% ($${pm.total.toLocaleString()})`);
      }
    }

    if (rp.anomalies.length > 0) {
      lines.push(`\n⚠️ Anomalies`);
      for (const a of rp.anomalies) {
        lines.push(`• ${a.description}`);
      }
    }

    lines.push(`\n💡 Insight`);
    lines.push(rp.insight);

    tasks.push({
      id: `task_${taskId++}`,
      type: 'revenue_pattern',
      title: rp.trend === 'declining'
        ? `Revenue declining ${Math.abs(rp.trendPercent)}% — action needed`
        : `Revenue Report: $${rp.avgWeeklyRevenue.toLocaleString()}/week (${trendLabel})`,
      urgency: rp.trend === 'declining' ? 'medium' : 'info',
      details: lines.filter(Boolean).join('\n'),
      suggestedAction: rp.trend === 'declining' ? 'Review revenue trends' : 'Acknowledge',
      data: rp as unknown as Record<string, unknown>,
    });
  }

  // Staff Performance
  if (data.staffPerformance) {
    const sp = data.staffPerformance;
    const totalTeamRevenue = sp.scorecards.reduce((s, sc) => s + sc.totalRevenue, 0);

    // Team overview card
    const teamLines: string[] = [
      `Team performance scorecard for the last ${sp.periodWeeks} weeks.`,
      `\n🏆 Top Performer`,
      `${sp.topPerformer.name} — ${sp.topPerformer.reason}.`,
      `\n👥 Team Summary`,
    ];

    for (const sc of sp.scorecards) {
      teamLines.push(`• ${sc.name}: ${sc.completedAppointments} appointments, $${sc.totalRevenue.toLocaleString()} revenue, ${sc.utilizationPercent}% utilization`);
    }

    if (sp.attentionNeeded.length > 0) {
      teamLines.push(`\n⚠️ Needs Attention`);
      for (const a of sp.attentionNeeded) {
        teamLines.push(`• ${a.name}: ${a.issue}`);
      }
    }

    teamLines.push(`\n💡 Team Insight`);
    teamLines.push(sp.teamInsight);

    tasks.push({
      id: `task_${taskId++}`,
      type: 'staff_performance',
      title: `Staff Performance: ${sp.totalTechs} techs, $${totalTeamRevenue.toLocaleString()} total revenue (${sp.periodWeeks} weeks)`,
      urgency: 'info',
      details: teamLines.filter(Boolean).join('\n'),
      suggestedAction: 'Review team metrics',
      data: sp as unknown as Record<string, unknown>,
    });

    // Individual attention cards — one per tech (deduplicated)
    const attentionTechNames = [...new Set(sp.attentionNeeded.map(a => a.name))];
    for (const techName of attentionTechNames) {
      const sc = sp.scorecards.find(s => s.name === techName);
      if (!sc) continue;

      const isHighNoShow = sc.noShowRate > 10 && sc.totalAppointments >= 3;
      const isLowUtil = sc.utilizationPercent < 30 && sc.totalAppointments > 0;
      const urgency: TaskUrgency = (isHighNoShow || isLowUtil) ? 'medium' : 'low';

      const detailLines: string[] = [
        `${sc.name} — ${sc.completedAppointments} completed appointments over ${sp.periodWeeks} weeks.`,
        `Revenue: $${sc.totalRevenue.toLocaleString()} (rank #${sc.revenueRank} of ${sp.totalTechs}).`,
      ];
      if (isHighNoShow) {
        detailLines.push(`No-show rate: ${sc.noShowRate}% (${sc.noShows} of ${sc.totalAppointments}). Industry average is under 5%.`);
      }
      if (isLowUtil) {
        detailLines.push(`Utilization: ${sc.utilizationPercent}%. They have significant open capacity — consider assigning more walk-ins or running targeted promotions.`);
      }
      if (sc.topServices.length > 0) {
        detailLines.push(`Top services: ${sc.topServices.map(s => s.name).join(', ')}.`);
      }

      const titleParts: string[] = [];
      if (isHighNoShow) titleParts.push(`${sc.noShowRate}% no-show rate`);
      if (isLowUtil) titleParts.push(`${sc.utilizationPercent}% utilization`);

      tasks.push({
        id: `task_${taskId++}`,
        type: 'staff_performance',
        title: `${sc.name}: ${titleParts.join(', ')}`,
        urgency,
        details: detailLines.filter(Boolean).join('\n'),
        suggestedAction: 'Review and take action',
        data: { ...sc } as unknown as Record<string, unknown>,
      });
    }
  }

  // Workflow coaching: walk-ins recorded but appointments not being completed
  const walkInCount = data.walkIns.length + (data.eod?.walkInCount ?? 0);
  const completedCount = data.brief?.completedToday ?? data.eod?.completedCount ?? 0;
  if (walkInCount > 0 && completedCount === 0) {
    tasks.push({
      id: `task_${taskId++}`,
      type: 'workflow_coaching',
      title: `${walkInCount} walk-in(s) recorded but 0 appointments completed — you're missing out`,
      urgency: 'high',
      details: [
        `You had ${walkInCount} walk-in(s) but none were marked as completed appointments.`,
        `\nWhen you complete an appointment, three things happen automatically:`,
        `1) Your client receives a review request link — this builds your online reputation.`,
        `2) Revenue is tracked accurately so you can see daily/weekly earnings per technician.`,
        `3) Client history is saved, enabling smart rebook reminders and personalized service.`,
        `\nEven for walk-ins: create the appointment → assign a tech → mark completed. Takes 30 seconds.`,
      ].join('\n'),
      suggestedAction: 'Learn more',
      data: { walkInCount, completedCount },
    });
  }

  // ── Social Calendar status card ──
  if (data.socialCalendarStatus) {
    const cal = data.socialCalendarStatus;

    if (cal.autoCreated) {
      const serviceNames = cal.selectedServices.map(s => s.name).join(', ');
      const couponCodes = cal.selectedCoupons.map(c => c.code).join(', ');
      const progressLine = cal.postsGenerated > 0
        ? `${cal.postsGenerated}/${cal.postsTotal} posts generated so far.`
        : `${cal.postsTotal} posts queued for generation.`;
      const genNote = cal.aiGenerationStatus === 'running'
        ? 'AI is still writing your posts - check back in a few minutes.'
        : '';

      tasks.push({
        id: `task_${taskId++}`,
        type: 'social_calendar',
        urgency: 'medium',
        title: 'Content calendar created for you',
        details: [
          `Naily set up your 2-week content calendar automatically.`,
          ``,
          serviceNames ? `Services featured: ${serviceNames}` : '',
          couponCodes ? `Promos included: ${couponCodes}` : '',
          ``,
          `Why: ${cal.triggerReason}`,
          ``,
          progressLine,
          genNote,
          ``,
          `View your posts at socials.vietlist.com`,
          `Don't like what was picked? Dismiss this and create your own calendar.`,
        ].filter(Boolean).join('\n'),
        suggestedAction: 'Review calendar',
        data: cal as any,
      });
    } else if (cal.hasActiveCalendar && cal.aiGenerationStatus === 'running') {
      tasks.push({
        id: `task_${taskId++}`,
        type: 'social_calendar',
        urgency: 'low',
        title: `Generating your content (${cal.postsGenerated}/${cal.postsTotal})`,
        details: `AI is creating your social posts. ${cal.postsGenerated} of ${cal.postsTotal} done.`,
        suggestedAction: 'Check progress',
        data: cal as any,
      });
    } else if (cal.hasActiveCalendar) {
      const endNote = cal.planEndDate ? `Runs through ${cal.planEndDate}.` : '';
      tasks.push({
        id: `task_${taskId++}`,
        type: 'social_calendar',
        urgency: 'low',
        title: cal.postsGenerated > 0
          ? `Content calendar active (${cal.postsGenerated} posts)`
          : `Content calendar active`,
        details: [
          cal.postsGenerated > 0
            ? `${cal.postsGenerated} posts generated and scheduled.`
            : `Your content calendar is set up.`,
          endNote,
          `Check your calendar at socials.vietlist.com`,
        ].filter(Boolean).join('\n'),
        suggestedAction: 'View calendar',
        data: cal as any,
      });
    } else if (cal.canCreateNew) {
      tasks.push({
        id: `task_${taskId++}`,
        type: 'social_calendar',
        urgency: 'info',
        title: `No content calendar yet — create one?`,
        details: [
          `Naily can build a 2-week social media calendar for your salon.`,
          `It picks your best services, active promos, and trending topics to generate ready-to-post content.`,
          `Visit socials.vietlist.com to get started.`,
        ].join('\n'),
        suggestedAction: 'Create calendar',
        data: cal as any,
      });
    }
  }

  // First-time welcome (medium — video outreach)
  for (const w of data.welcomes) {
    tasks.push({
      id: `task_${taskId++}`,
      type: 'first_time_welcome',
      title: `New client: ${w.customerName} booked ${w.serviceName} with ${w.techName}`,
      urgency: 'medium',
      details: `${w.customerName}'s first appointment at the salon — ${w.serviceName} with ${w.techName} at ${to12h(w.appointmentTime)} on ${w.scheduledDate}. Send a personalized welcome video?`,
      suggestedAction: 'Send welcome video',
      data: {
        appointmentId: w.appointmentId,
        userId: w.userId,
        customerName: w.customerName,
        phone: w.phone,
        serviceName: w.serviceName,
        techName: w.techName,
        appointmentTime: to12h(w.appointmentTime),
        scheduledDate: w.scheduledDate,
      },
    });
  }

  // Review story opportunities (low — content generation)
  for (const r of data.storyOpportunities) {
    const snippet = r.content.length > 80 ? r.content.slice(0, 80) + '...' : r.content;
    tasks.push({
      id: `task_${taskId++}`,
      type: 'review_story_opportunity',
      title: `⭐ New ${r.rating}-star review ready for a social story`,
      urgency: 'low',
      details: `A ${r.rating}-star review${r.technicianName ? ` about ${r.technicianName}` : ''} can be turned into a social media reel: "${snippet}"`,
      suggestedAction: 'Generate Story',
      data: {
        reviewId: r.reviewId,
        reviewSource: 'internal',
        rating: r.rating,
      },
    });
  }

  // Birthday outreach (medium — video outreach)
  for (const b of data.birthdays) {
    const label = b.daysUntilBirthday === 0 ? 'today' : b.daysUntilBirthday === 1 ? 'tomorrow' : `in ${b.daysUntilBirthday} days`;
    tasks.push({
      id: `task_${taskId++}`,
      type: 'client_birthday',
      title: `🎂 ${b.customerName}'s birthday is ${label}`,
      urgency: 'medium',
      details: `${b.customerName} has a birthday ${label} (${b.birthday}).${b.totalVisits > 0 ? ` Loyal client with ${b.totalVisits} visit(s).` : ''} Send a personalized birthday video with a special treat?`,
      suggestedAction: 'Send birthday video',
      data: {
        userId: b.userId,
        customerName: b.customerName,
        phone: b.phone,
        birthday: b.birthday,
      },
    });
  }

  // Sort: high first, then medium, then low, then info
  const urgencyOrder: Record<TaskUrgency, number> = { high: 0, medium: 1, low: 2, info: 3 };
  tasks.sort((a, b) => urgencyOrder[a.urgency] - urgencyOrder[b.urgency]);

  return tasks;
}

// ── Marketing Opportunity Formatter ─────────────────────────

function formatMarketingOpportunity(opp: MarketingOpportunity): { title: string; details: string; suggestedAction: string } {
  const ctx = (opp as any)._adsContext as AdsContext | undefined;
  const services = ctx?.topServices || [];
  const topSvcNames = services.slice(0, 3).map(s => s.name).join(', ');

  const calendarCTA = buildCalendarCTA(ctx);

  switch (opp.opportunityType) {
    case 'trending_service': {
      const name = opp.serviceName as string;
      const growth = opp.growthPercent as number;
      const recent = opp.recentBookings as number;
      const prior = opp.priorBookings as number;
      return {
        title: `${name} is trending (+${growth}% in 2 weeks)`,
        details: [
          `"${name}" bookings went from ${prior} → ${recent} in 14 days (+${growth}%).`,
          `\nHere's what I'd do:`,
          `1. Feature "${name}" in this week's content — before/after photos, client testimonials, or a quick video.`,
          `2. Create a limited-time offer: "Book ${name} this week, get 10% off" to ride the momentum.`,
          `3. Pin it as your top service in your booking page.`,
          calendarCTA,
        ].filter(Boolean).join('\n'),
        suggestedAction: 'Set up content calendar',
      };
    }
    case 'review_milestone': {
      const total = opp.totalReviews as number;
      const milestone = opp.milestone as number;
      const avg = (opp.avgRating as number).toFixed(1);
      return {
        title: `You just hit ${milestone} reviews! (${avg}★ avg)`,
        details: [
          `${total} reviews with a ${avg}★ average — that's social proof gold.`,
          `\nHere's how to capitalize:`,
          `1. Post a "Thank you for ${milestone} reviews!" celebration on Instagram/Facebook with a before-after collage.`,
          `2. Offer a "review anniversary" 10% discount this week to keep the momentum.`,
          `3. Screenshot your best reviews and add them to your Stories.`,
          calendarCTA,
        ].filter(Boolean).join('\n'),
        suggestedAction: 'Celebrate milestone',
      };
    }
    case 'seasonal': {
      const event = opp.eventName as string;
      const days = opp.daysUntil as number;
      const keywords = (opp.keywords as string[]).join(', ');
      return {
        title: `${event} is ${days} days away — start promoting now`,
        details: [
          `${event} is in ${days} days. Salons that promote early capture 2-3x more bookings.`,
          `\nHere's your game plan:`,
          `1. Create a ${event}-themed service package${topSvcNames ? ` (combine "${topSvcNames}")` : ''} with a catchy name.`,
          `2. Post 3 pieces of content this week: a teaser, a service spotlight, and a booking reminder.`,
          `3. Use themes: ${keywords}.`,
          `4. Send an SMS blast to your client list with a special ${event} offer.`,
          calendarCTA,
        ].filter(Boolean).join('\n'),
        suggestedAction: 'Plan seasonal campaign',
      };
    }
    case 'star_performer': {
      const techName = opp.techName as string;
      const avg = (opp.avgRating as number).toFixed(1);
      const count = opp.reviewCount as number;
      return {
        title: `Feature ${techName} — ${avg}★ from ${count} reviews`,
        details: [
          `${techName} has a ${avg}★ average across ${count} review(s). Clients love them.`,
          `\nHere's how to leverage this:`,
          `1. Create a "Meet ${techName}" spotlight post — a short video or photo at their station.`,
          `2. Add "${techName}'s Pick" as a featured service on your booking page.`,
          `3. Share client testimonials that mention ${techName} by name.`,
          `\nFeaturing your best staff builds trust and attracts new clients who want a proven technician.`,
          calendarCTA,
        ].filter(Boolean).join('\n'),
        suggestedAction: 'Feature on social media',
      };
    }
    case 'slow_period': {
      const upcoming = opp.upcomingBookings as number;
      const avg = opp.weeklyAverage as number;
      const drop = opp.dropPercent as number;
      const isEmpty = upcoming <= 2;
      return {
        title: isEmpty
          ? `Only ${upcoming} booking(s) ahead — your schedule needs attention`
          : `Next week is ${drop}% below average — time to act`,
        details: [
          isEmpty
            ? `You have just ${upcoming} booking(s) for the next 7 days. Empty chairs = lost revenue.`
            : `${upcoming} bookings vs your ${avg}/week average — that's a ${drop}% drop.`,
          `\nHere's what to do right now:`,
          `1. Post a "Last-minute openings" story on Instagram/Facebook — urgency drives bookings.`,
          `2. Text your top 20 clients: "We have same-week availability — want to grab a spot?"`,
          `3. Create a flash coupon: "Book within 48 hours, save 15%"${topSvcNames ? ` on ${topSvcNames}` : ''}.`,
          `4. Update your Google Business Profile with a special offer post.`,
          calendarCTA,
        ].filter(Boolean).join('\n'),
        suggestedAction: isEmpty ? 'Send outreach' : 'Run flash promo',
      };
    }
    case 'low_review_count': {
      const total = opp.totalReviews as number;
      const target = opp.targetReviews as number;
      const avg = opp.avgRating ? (opp.avgRating as number).toFixed(1) : 'N/A';
      return {
        title: `Only ${total} review(s) — you need ${target}+ to build trust`,
        details: [
          `${total} review(s) (avg ${avg}★). Most clients check reviews before booking — under ${target} looks like a new or unproven business.`,
          `\nHere's how to fix this fast:`,
          `1. After every completed appointment, send the client a review link (this happens automatically when you mark appointments as completed).`,
          `2. Put a "Leave us a review" QR code at your reception desk.`,
          `3. Text your happiest regulars personally: "We'd love a review from you — it really helps us grow."`,
          `4. Respond to every review you get — it shows you care and encourages others.`,
          `\nGoal: Get to ${target} reviews in the next 30 days.`,
        ].join('\n'),
        suggestedAction: 'Start review campaign',
      };
    }
    case 'new_service_launch': {
      const name = opp.serviceName as string;
      const bookings = opp.bookingCount as number;
      return {
        title: `"${name}" needs visibility — only ${bookings} booking(s)`,
        details: [
          `"${name}" was added recently but only has ${bookings} booking(s). New services need a push.`,
          `\nHere's the launch plan:`,
          `1. Post a dedicated intro: what the service is, who it's for, before/after if possible.`,
          `2. Offer an introductory price or "first 10 clients" deal to build initial demand.`,
          `3. Have your technicians mention it to every client this week: "Have you tried our new ${name}?"`,
          `4. Add it to your featured services on your booking page.`,
          calendarCTA,
        ].filter(Boolean).join('\n'),
        suggestedAction: 'Promote service',
      };
    }
    case 'blog_needed': {
      const total = opp.totalBlogs as number;
      const daysSince = opp.daysSinceLastBlog as number | null;
      const timeDesc = daysSince !== null ? `${daysSince} day(s) since your last blog post` : 'No blog posts yet';
      return {
        title: `Your blog needs fresh content — ${timeDesc}`,
        details: [
          `${timeDesc}. ${total} total blog(s) on file.`,
          `No blog posts are scheduled for the next 7 days.`,
          `\nBlogs drive SEO traffic — I'll generate 2 trend-based articles using what's hot in your industry right now.`,
        ].join('\n'),
        suggestedAction: 'Generate blog posts',
      };
    }
    default:
      return {
        title: 'Marketing opportunity detected',
        details: 'Naily found a marketing opportunity for your business.',
        suggestedAction: 'Review opportunity',
      };
  }
}

function buildCalendarCTA(ctx?: AdsContext): string {
  if (!ctx) return '';
  if (!ctx.hasSyncStatus) {
    return '';
  }
  if (ctx.hasCalendar) {
    return '→ Naily is managing your content calendar automatically. Check the Social Calendar scanner for details.';
  }
  return '→ Naily will auto-create your content calendar when the Social Calendar scanner runs.';
}

// ── Helpers ────────────────────────────────────────────────

function formatDayLabel(dateStr: string, todayStr: string): string {
  const target = new Date(dateStr + 'T12:00:00Z');
  const today = new Date(todayStr + 'T12:00:00Z');
  const diffDays = Math.round((target.getTime() - today.getTime()) / 86400000);
  if (diffDays === 0) return 'today';
  if (diffDays === 1) return 'tomorrow';
  const dayName = target.toLocaleDateString('en-US', { weekday: 'long' });
  return `on ${dayName}`;
}

function timeToMinutes(time: string): number {
  if (!time) return 0;
  const parts = time.split(':');
  return parseInt(parts[0], 10) * 60 + parseInt(parts[1], 10);
}

function formatMinutes(mins: number): string {
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function to12h(time24: string): string {
  if (!time24) return time24;
  const [hStr, mStr] = time24.split(':');
  let h = parseInt(hStr, 10);
  const suffix = h >= 12 ? 'PM' : 'AM';
  if (h === 0) h = 12;
  else if (h > 12) h -= 12;
  return `${h}:${mStr} ${suffix}`;
}

function buildEODDetails(e: EODData): string {
  const parts: string[] = [
    `Completed: ${e.completedCount} ($${e.totalRevenue.toLocaleString()}).`,
    e.cancelledCount > 0 ? `Cancelled: ${e.cancelledCount}.` : '',
    e.noShowCount > 0 ? `No-shows: ${e.noShowCount}.` : '',
    e.walkInCount > 0 ? `Walk-ins: ${e.walkInCount}.` : '',
    `Net revenue: $${e.netRevenue.toLocaleString()}.`,
    e.lostRevenue > 0 ? `Lost revenue: $${e.lostRevenue.toLocaleString()}.` : '',
    e.newReviewCount > 0 ? `${e.newReviewCount} new review(s) (avg ${e.avgNewRating}★).` : '',
    e.couponRedemptionCount > 0 ? `${e.couponRedemptionCount} coupon(s) redeemed ($${e.totalDiscountGiven}).` : '',
  ];

  if (e.socialActivity && e.socialActivity.repliesToday > 0) {
    const src = e.socialActivity.sentBySource;
    const srcParts: string[] = [];
    if (src.google_review) srcParts.push(`${src.google_review} Google review(s)`);
    if (src.meta_review) srcParts.push(`${src.meta_review} FB review(s)`);
    if (src.meta_comment) srcParts.push(`${src.meta_comment} FB comment(s)`);
    if (src.meta_ig_comment) srcParts.push(`${src.meta_ig_comment} IG comment(s)`);
    const breakdown = srcParts.length > 0 ? ` (${srcParts.join(', ')})` : '';
    parts.push(`AI replied to ${e.socialActivity.repliesToday} social interaction(s) today${breakdown}.`);
  }

  parts.push(
    `Tomorrow: ${e.tomorrowBookingCount} booking(s).`,
    ...e.tomorrowRisks,
  );
  return parts.filter(Boolean).join(' ');
}

function formatDateAgo(dateStr: string): string {
  const d = new Date(dateStr);
  const now = new Date();
  const diffDays = Math.floor((now.getTime() - d.getTime()) / (1000 * 60 * 60 * 24));
  if (diffDays === 0) return 'today';
  if (diffDays === 1) return 'yesterday';
  if (diffDays < 7) return `${diffDays} days ago`;
  if (diffDays < 30) return `${Math.floor(diffDays / 7)} week(s) ago`;
  return `${Math.floor(diffDays / 30)} month(s) ago`;
}
