/**
 * Social Calendar Engine - Autonomous content calendar creation.
 *
 * Naily detects when a business needs social media content, picks the best
 * services and promo codes via multi-signal scoring, fires the ads-marketing
 * API to create a 2-week calendar, and surfaces a notification card.
 *
 * This is auto-approved: no owner approval gate. The owner can dismiss
 * or override from the notification card.
 */

import jwt from 'jsonwebtoken';
import fs from 'fs';
import path from 'path';
import { readonlyQuery } from '@/lib/businessDb';

const ADS_MARKETING_URL = process.env.ADS_MARKETING_S2S_URL || 'http://localhost:2860';
const S2S_JWT_SECRET = process.env.S2S_JWT_SECRET || '';
const PLATFORM = 'smart_salon';
const LOG = '[SocialCalendar]';
const FETCH_TIMEOUT_MS = 10_000;
const COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const COOLDOWN_FILE = path.join(process.cwd(), 'data/social-calendar-cooldowns.json');

// ── Interfaces ─────────────────────────────────────────────

export interface CalendarInput {
  businessId: number;
  selectedServiceIds: number[];
  selectedCouponIds: number[];
  selectedHolidayIds: number[];
  postingDays: string[];
  postsPerDay: number;
  slotPostingTimes: string[];
}

export interface CalendarResult {
  success: boolean;
  calendarId?: number;
  postsCount?: number;
  planStartDate?: string;
  planEndDate?: string;
  generationStatus?: string;
  selectedServices: Array<{ id: number; name: string }>;
  selectedCoupons: Array<{ id: number; code: string; name: string }>;
  reasoning: string;
  error?: string;
}

export interface ServiceCandidate {
  id: number;
  name: string;
  category: string;
  price: number;
  bookingCount14d: number;
  revenueContribution: number;
  isNew: boolean;
  isTrending: boolean;
}

export interface CouponCandidate {
  id: number;
  name: string;
  code: string;
  discountType: string;
  discountValue: number;
  usageCount: number;
  usageLimit: number | null;
  daysUntilExpiry: number;
  isUnderused: boolean;
}

interface CalendarStatusResponse {
  hasActiveCalendar: boolean;
  calendar?: {
    id: number;
    status: string;
    aiGenerationStatus: string;
    postsGenerated: number;
    postsFailed: number;
    postsPending: number;
    planStartDate: string;
    planEndDate: string;
  };
  canCreateNew: boolean;
  reason?: string;
}

interface CreateCalendarResponse {
  success: boolean;
  data?: {
    calendarId: number;
    planStartDate: string;
    planEndDate: string;
    postsCount: number;
    aiGeneration: {
      started: boolean;
      status: string;
      estimatedMinutes: number;
      error: string | null;
    };
  };
  error?: string;
}

interface PostingSchedule {
  postingDays: string[];
  postsPerDay: number;
  slotPostingTimes: string[];
}

export interface MarketingOpportunity {
  opportunityType: string;
  [key: string]: unknown;
}

// ── JWT / Auth ─────────────────────────────────────────────

function signS2SToken(): string {
  if (!S2S_JWT_SECRET) throw new Error('S2S_JWT_SECRET not set');
  return jwt.sign(
    { sub: 'smart-salon-backend' },
    S2S_JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '1h' },
  );
}

function s2sHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${signS2SToken()}`,
  };
}

// ── API Calls ──────────────────────────────────────────────

export async function checkCalendarStatus(businessId: number): Promise<CalendarStatusResponse> {
  const url = `${ADS_MARKETING_URL}/api/s2s/content-calendar/status?businessId=${businessId}&platform=${PLATFORM}`;
  const res = await fetch(url, {
    headers: s2sHeaders(),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Status check failed (${res.status}): ${text}`);
  }

  const json = await res.json();
  return json.data || json;
}

async function createContentCalendar(input: CalendarInput): Promise<CreateCalendarResponse> {
  const url = `${ADS_MARKETING_URL}/api/s2s/content-calendar`;
  const res = await fetch(url, {
    method: 'POST',
    headers: s2sHeaders(),
    body: JSON.stringify({
      businessId: input.businessId,
      platform: PLATFORM,
      selectedServiceIds: input.selectedServiceIds,
      selectedCouponIds: input.selectedCouponIds,
      selectedHolidayIds: input.selectedHolidayIds,
      postingDays: input.postingDays,
      postsPerDay: input.postsPerDay,
      slotPostingTimes: input.slotPostingTimes,
    }),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });

  if (res.status === 409) {
    return { success: false, error: 'Generation already running' };
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Calendar creation failed (${res.status}): ${text}`);
  }

  const json = await res.json();
  if (json.data) {
    return { success: json.success !== false, data: json.data };
  }
  return json;
}

// ── Service Selection (The Brain) ──────────────────────────

export async function gatherServiceCandidates(
  businessId: number,
  todayStr: string,
): Promise<ServiceCandidate[]> {
  const today = new Date(todayStr);
  const fourteenDaysAgo = new Date(todayStr);
  fourteenDaysAgo.setDate(fourteenDaysAgo.getDate() - 14);
  const twentyEightDaysAgo = new Date(todayStr);
  twentyEightDaysAgo.setDate(twentyEightDaysAgo.getDate() - 28);

  const services = await readonlyQuery('business_custom_service', 'findMany', {
    where: { is_active: true },
    select: { id: true, name: true, category: true, advertised_price: true, created_at: true },
  }, businessId) as any[];

  if (!services || services.length === 0) return [];

  const [recentCounts, priorCounts, revenueSums] = await Promise.all([
    readonlyQuery('appointment_service', 'groupBy', {
      by: ['service_id'],
      where: {
        appointment: {
          scheduled_date: { gte: fourteenDaysAgo.toISOString(), lt: today.toISOString() },
          status: { in: ['completed', 'confirmed'] },
          business_id: businessId,
        },
      },
      _count: { id: true },
    }, businessId) as Promise<any[]>,

    readonlyQuery('appointment_service', 'groupBy', {
      by: ['service_id'],
      where: {
        appointment: {
          scheduled_date: { gte: twentyEightDaysAgo.toISOString(), lt: fourteenDaysAgo.toISOString() },
          status: { in: ['completed', 'confirmed'] },
          business_id: businessId,
        },
      },
      _count: { id: true },
    }, businessId) as Promise<any[]>,

    readonlyQuery('appointment_service', 'groupBy', {
      by: ['service_id'],
      where: {
        appointment: {
          scheduled_date: { gte: twentyEightDaysAgo.toISOString(), lt: today.toISOString() },
          status: { in: ['completed'] },
          business_id: businessId,
        },
      },
      _sum: { amount: true },
    }, businessId) as Promise<any[]>,
  ]);

  const recentMap = new Map<number, number>();
  for (const r of (recentCounts || [])) recentMap.set(r.service_id, r._count.id);

  const priorMap = new Map<number, number>();
  for (const p of (priorCounts || [])) priorMap.set(p.service_id, p._count.id);

  const revenueMap = new Map<number, number>();
  for (const rv of (revenueSums || [])) revenueMap.set(rv.service_id, Number(rv._sum?.amount) || 0);

  return services.map((svc: any) => {
    const recentBookings = recentMap.get(svc.id) || 0;
    const priorBookings = priorMap.get(svc.id) || 0;
    const createdAt = new Date(svc.created_at);
    const daysSinceCreation = Math.floor((today.getTime() - createdAt.getTime()) / (1000 * 60 * 60 * 24));

    const isTrending = priorBookings > 0
      ? ((recentBookings - priorBookings) / priorBookings) >= 0.15
      : recentBookings >= 3;

    return {
      id: svc.id,
      name: svc.name,
      category: svc.category || 'Uncategorized',
      price: Number(svc.advertised_price) || 0,
      bookingCount14d: recentBookings,
      revenueContribution: revenueMap.get(svc.id) || 0,
      isNew: daysSinceCreation <= 14,
      isTrending,
    };
  });
}

export function scoreService(s: ServiceCandidate, allServices: ServiceCandidate[]): number {
  let score = 0;
  const maxBookings = Math.max(...allServices.map(x => x.bookingCount14d), 1);
  const maxRevenue = Math.max(...allServices.map(x => x.revenueContribution), 1);

  // Popularity (40%) + Revenue (30%) + Trending (15%) + New (10%) + Premium (5%)
  score += (s.bookingCount14d / maxBookings) * 40;
  score += (s.revenueContribution / maxRevenue) * 30;
  if (s.isTrending) score += 15;
  if (s.isNew) score += 10;

  const avgPrice = allServices.reduce((sum, x) => sum + x.price, 0) / allServices.length;
  if (s.price > avgPrice * 1.2) score += 5;

  return Math.round(Math.min(score, 100));
}

export function selectBestServices(
  candidates: ServiceCandidate[],
  limit: number = 5,
): ServiceCandidate[] {
  const scored = candidates
    .map(s => ({ ...s, score: scoreService(s, candidates) }))
    .sort((a, b) => b.score - a.score);

  console.log(`${LOG} Service candidates (${scored.length}):`);
  scored.forEach(s =>
    console.log(`  ${s.name}: score=${s.score} (bookings=${s.bookingCount14d}, revenue=$${s.revenueContribution}, trending=${s.isTrending}, new=${s.isNew})`),
  );

  const selected: ServiceCandidate[] = [];
  const categoryCounts = new Map<string, number>();

  for (const s of scored) {
    if (selected.length >= limit) break;
    const catCount = categoryCounts.get(s.category) || 0;
    if (catCount >= 2) continue;
    if (s.bookingCount14d === 0 && !s.isNew) continue;
    selected.push(s);
    categoryCounts.set(s.category, catCount + 1);
  }

  console.log(`${LOG} Selected services: ${selected.map(s => s.name).join(', ')}`);
  return selected;
}

// ── Coupon Selection ───────────────────────────────────────

export async function gatherCouponCandidates(
  businessId: number,
  todayStr: string,
): Promise<CouponCandidate[]> {
  const coupons = await readonlyQuery('coupon', 'findMany', {
    where: {
      status: 'active',
      valid_to: { gte: new Date(todayStr).toISOString() },
    },
    select: {
      id: true,
      name: true,
      code: true,
      discount_type: true,
      discount_value: true,
      usage_count: true,
      usage_limit: true,
      valid_to: true,
    },
  }, businessId) as any[];

  if (!coupons || coupons.length === 0) return [];

  const today = new Date(todayStr);

  return coupons.map((c: any) => {
    const validTo = new Date(c.valid_to);
    const daysUntilExpiry = Math.ceil((validTo.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
    const usageLimit = c.usage_limit ? Number(c.usage_limit) : null;
    const usageCount = Number(c.usage_count) || 0;
    const isUnderused = usageLimit ? usageCount < usageLimit * 0.3 : false;

    return {
      id: c.id,
      name: c.name || '',
      code: c.code || '',
      discountType: c.discount_type || 'percentage',
      discountValue: Number(c.discount_value) || 0,
      usageCount,
      usageLimit,
      daysUntilExpiry,
      isUnderused,
    };
  });
}

export function selectBestCoupons(
  candidates: CouponCandidate[],
  limit: number = 2,
): CouponCandidate[] {
  const scored = candidates.map(c => {
    let score = 0;

    // Underused (40%) + Expiring soon (30%) + High discount (20%) + Has capacity (10%)
    if (c.usageLimit && c.usageCount < c.usageLimit * 0.3) score += 40;
    if (c.daysUntilExpiry <= 14 && c.daysUntilExpiry > 0) score += 30;
    if (c.discountType === 'percentage' && c.discountValue >= 15) score += 20;
    if (c.discountType === 'fixed' && c.discountValue >= 10) score += 20;
    if (!c.usageLimit || c.usageCount < c.usageLimit * 0.8) score += 10;

    return { ...c, score };
  }).sort((a, b) => b.score - a.score);

  return scored.slice(0, limit);
}

// ── Holiday Detection ──────────────────────────────────────

const HOLIDAY_MAP: Record<string, number> = {
  "Valentine's Day": 1,
  "Mother's Day": 2,
  "Prom Season": 3,
  "Back to School": 4,
  "Halloween": 5,
  "Thanksgiving": 6,
  "Christmas/Holiday": 7,
  "New Year's Eve": 8,
};

const SEASONAL_EVENTS: Array<{ name: string; date: string; daysBeforeToAlert: number }> = [
  { name: "Valentine's Day", date: '02-14', daysBeforeToAlert: 14 },
  { name: "Mother's Day", date: '05-11', daysBeforeToAlert: 14 },
  { name: "Prom Season", date: '05-01', daysBeforeToAlert: 21 },
  { name: "Back to School", date: '08-15', daysBeforeToAlert: 14 },
  { name: "Halloween", date: '10-31', daysBeforeToAlert: 14 },
  { name: "Thanksgiving", date: '11-27', daysBeforeToAlert: 14 },
  { name: "Christmas/Holiday", date: '12-25', daysBeforeToAlert: 21 },
  { name: "New Year's Eve", date: '12-31', daysBeforeToAlert: 14 },
];

export function getUpcomingHolidayIds(todayStr: string): number[] {
  const today = new Date(todayStr);
  const currentYear = today.getFullYear();
  const ids: number[] = [];

  for (const event of SEASONAL_EVENTS) {
    const eventDate = new Date(`${currentYear}-${event.date}`);
    const daysUntil = Math.floor((eventDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));

    if (daysUntil > 0 && daysUntil <= event.daysBeforeToAlert) {
      const holidayId = HOLIDAY_MAP[event.name];
      if (holidayId) ids.push(holidayId);
    }
  }

  return ids;
}

// ── Posting Schedule ───────────────────────────────────────

export function determinePostingSchedule(): PostingSchedule {
  return {
    postingDays: ['monday', 'wednesday', 'friday'],
    postsPerDay: 1,
    slotPostingTimes: ['09:00', '13:00', '17:00'],
  };
}

// ── Cooldown Management ────────────────────────────────────

function ensureDataDir(): void {
  const dir = path.dirname(COOLDOWN_FILE);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function readCooldowns(): Record<string, number> {
  try {
    if (fs.existsSync(COOLDOWN_FILE)) {
      return JSON.parse(fs.readFileSync(COOLDOWN_FILE, 'utf-8'));
    }
  } catch {
    // Corrupted file, reset
  }
  return {};
}

export function isOnCooldown(businessId: number): boolean {
  const cooldowns = readCooldowns();
  const lastCreated = cooldowns[String(businessId)];
  if (!lastCreated) return false;
  return Date.now() - lastCreated < COOLDOWN_MS;
}

export function setCooldown(businessId: number): void {
  ensureDataDir();
  const cooldowns = readCooldowns();
  cooldowns[String(businessId)] = Date.now();
  fs.writeFileSync(COOLDOWN_FILE, JSON.stringify(cooldowns, null, 2));
}

// ── Trigger Detection ──────────────────────────────────────

function determineTriggerReason(
  status: CalendarStatusResponse,
  marketingOpps: MarketingOpportunity[],
  todayStr: string,
): string | null {
  if (!status.hasActiveCalendar) {
    return 'No active content calendar exists';
  }

  if (
    status.calendar &&
    status.calendar.aiGenerationStatus === 'completed' &&
    status.calendar.planEndDate &&
    new Date(status.calendar.planEndDate) < new Date(todayStr)
  ) {
    return 'Previous calendar expired';
  }

  const hasSlowPeriod = marketingOpps.some(o => o.opportunityType === 'slow_period');
  if (hasSlowPeriod) return 'Slow period detected - promotional content needed';

  const hasTrending = marketingOpps.some(o => o.opportunityType === 'trending_service');
  if (hasTrending) return 'Trending service detected - capitalize on growing demand';

  const hasSeasonal = marketingOpps.some(o => o.opportunityType === 'seasonal');
  if (hasSeasonal) {
    const seasonal = marketingOpps.find(o => o.opportunityType === 'seasonal');
    return `Seasonal event approaching: ${seasonal?.eventName || 'upcoming event'}`;
  }

  const hasNewService = marketingOpps.some(o => o.opportunityType === 'new_service_launch');
  if (hasNewService) return 'New service launched - needs social visibility';

  return null;
}

// ── Main Entry Point ───────────────────────────────────────

export async function runSocialCalendarEngine(
  businessId: number,
  todayStr: string,
  triggerReason: string,
  marketingOpps?: MarketingOpportunity[],
): Promise<CalendarResult> {
  console.log(`${LOG} Running for biz=${businessId}, trigger="${triggerReason}"`);

  const [serviceCandidates, couponCandidates] = await Promise.all([
    gatherServiceCandidates(businessId, todayStr),
    gatherCouponCandidates(businessId, todayStr),
  ]);

  const selectedServices = selectBestServices(serviceCandidates);
  const selectedCoupons = selectBestCoupons(couponCandidates);

  if (selectedServices.length === 0 && selectedCoupons.length === 0) {
    console.log(`${LOG} No services or coupons found for biz=${businessId}, skipping.`);
    return {
      success: false,
      selectedServices: [],
      selectedCoupons: [],
      reasoning: 'No active services or coupons available for calendar creation.',
      error: 'No content to feature',
    };
  }

  const holidayIds = getUpcomingHolidayIds(todayStr);
  const schedule = determinePostingSchedule();

  // During slow periods, include more coupons to drive traffic
  const hasSlow = (marketingOpps || []).some(o => o.opportunityType === 'slow_period');
  const couponLimit = hasSlow ? 3 : 2;
  const finalCoupons = selectedCoupons.slice(0, couponLimit);

  const input: CalendarInput = {
    businessId,
    selectedServiceIds: selectedServices.map(s => s.id),
    selectedCouponIds: finalCoupons.map(c => c.id),
    selectedHolidayIds: holidayIds,
    postingDays: schedule.postingDays,
    postsPerDay: schedule.postsPerDay,
    slotPostingTimes: schedule.slotPostingTimes,
  };

  console.log(`${LOG} Creating calendar: services=[${input.selectedServiceIds}], coupons=[${input.selectedCouponIds}], holidays=[${input.selectedHolidayIds}]`);

  const response = await createContentCalendar(input);

  if (!response.success || !response.data) {
    console.error(`${LOG} Calendar creation failed:`, response.error);
    return {
      success: false,
      selectedServices: selectedServices.map(s => ({ id: s.id, name: s.name })),
      selectedCoupons: finalCoupons.map(c => ({ id: c.id, code: c.code, name: c.name })),
      reasoning: triggerReason,
      error: response.error || 'Calendar creation failed',
    };
  }

  setCooldown(businessId);

  console.log(`${LOG} Calendar created: id=${response.data.calendarId}, posts=${response.data.postsCount}`);

  return {
    success: true,
    calendarId: response.data.calendarId,
    postsCount: response.data.postsCount,
    planStartDate: response.data.planStartDate,
    planEndDate: response.data.planEndDate,
    generationStatus: response.data.aiGeneration.status,
    selectedServices: selectedServices.map(s => ({ id: s.id, name: s.name })),
    selectedCoupons: finalCoupons.map(c => ({ id: c.id, code: c.code, name: c.name })),
    reasoning: triggerReason,
  };
}

// ── Scanner Integration Helper ─────────────────────────────

export interface SocialCalendarStatus {
  hasActiveCalendar: boolean;
  calendarId: number | null;
  calendarStatus: string | null;
  aiGenerationStatus: string | null;
  postsTotal: number;
  postsGenerated: number;
  planEndDate: string | null;
  canCreateNew: boolean;
  reason: string | null;
  autoCreated: boolean;
  selectedServices: Array<{ id: number; name: string }>;
  selectedCoupons: Array<{ id: number; code: string }>;
  triggerReason: string;
}

export async function scanSocialCalendar(
  businessId: number,
  todayStr: string,
  marketingOpps: MarketingOpportunity[],
): Promise<SocialCalendarStatus | null> {
  let status: CalendarStatusResponse;
  try {
    status = await checkCalendarStatus(businessId);
  } catch (e: any) {
    console.warn(`${LOG} Cannot reach ads-marketing for biz=${businessId}:`, e.message);
    return null;
  }

  const cal = status.calendar;

  // Helper: build a status card from the existing calendar
  function existingCalendarCard(reason: string): SocialCalendarStatus {
    return {
      hasActiveCalendar: status.hasActiveCalendar,
      calendarId: cal?.id ?? null,
      calendarStatus: cal?.status ?? null,
      aiGenerationStatus: cal?.aiGenerationStatus ?? null,
      postsTotal: cal ? ((cal as any).postsTotal || (cal.postsGenerated + cal.postsFailed + cal.postsPending)) : 0,
      postsGenerated: cal?.postsGenerated ?? 0,
      planEndDate: cal?.planEndDate ?? null,
      canCreateNew: status.canCreateNew,
      reason,
      autoCreated: false,
      selectedServices: [],
      selectedCoupons: [],
      triggerReason: reason,
    };
  }

  // If a calendar exists, always show its status
  if (status.hasActiveCalendar && cal) {
    // If we can't create a new one, just show info
    if (!status.canCreateNew) {
      return existingCalendarCard(status.reason || 'Calendar already active');
    }

    // We CAN create new - check if we should auto-create
    const triggerReason = determineTriggerReason(status, marketingOpps, todayStr);

    if (!triggerReason || isOnCooldown(businessId)) {
      if (!triggerReason) {
        console.log(`${LOG} biz=${businessId}: existing calendar, no trigger for new one.`);
      } else {
        console.log(`${LOG} biz=${businessId}: trigger found but on cooldown.`);
      }
      // Still return the existing calendar status card
      return existingCalendarCard('Calendar active');
    }

    // Trigger found, not on cooldown - auto-create a new calendar
    return attemptAutoCreate(businessId, todayStr, triggerReason, marketingOpps);
  }

  // No calendar exists at all
  if (!status.canCreateNew) {
    return existingCalendarCard(status.reason || 'Cannot create calendar');
  }

  const triggerReason = determineTriggerReason(status, marketingOpps, todayStr);
  if (!triggerReason) {
    console.log(`${LOG} biz=${businessId}: no calendar, no trigger - returning status.`);
    return existingCalendarCard('No calendar yet');
  }

  if (isOnCooldown(businessId)) {
    console.log(`${LOG} biz=${businessId}: no calendar but on cooldown - returning status.`);
    return existingCalendarCard('On cooldown — try again later');
  }

  return attemptAutoCreate(businessId, todayStr, triggerReason, marketingOpps);
}

async function attemptAutoCreate(
  businessId: number,
  todayStr: string,
  triggerReason: string,
  marketingOpps: MarketingOpportunity[],
): Promise<SocialCalendarStatus | null> {
  try {
    const result = await runSocialCalendarEngine(businessId, todayStr, triggerReason, marketingOpps);

    if (!result.success) {
      if (result.error === 'Generation already running') {
        return {
          hasActiveCalendar: true,
          calendarId: null,
          calendarStatus: null,
          aiGenerationStatus: 'running',
          postsTotal: 0,
          postsGenerated: 0,
          planEndDate: null,
          canCreateNew: false,
          reason: 'Generation already in progress',
          autoCreated: false,
          selectedServices: [],
          selectedCoupons: [],
          triggerReason,
        };
      }
      console.error(`${LOG} Engine failed for biz=${businessId}:`, result.error);
      return null;
    }

    return {
      hasActiveCalendar: true,
      calendarId: result.calendarId || null,
      calendarStatus: 'active',
      aiGenerationStatus: result.generationStatus || 'running',
      postsTotal: result.postsCount || 0,
      postsGenerated: 0,
      planEndDate: result.planEndDate || null,
      canCreateNew: false,
      reason: null,
      autoCreated: true,
      selectedServices: result.selectedServices,
      selectedCoupons: result.selectedCoupons.map(c => ({ id: c.id, code: c.code })),
      triggerReason,
    };
  } catch (e: any) {
    console.error(`${LOG} Unexpected error for biz=${businessId}:`, e.message);
    return null;
  }
}
