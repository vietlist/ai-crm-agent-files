/**
 * Decision Engine — Client Finder + Scorer
 *
 * Finds clients matching criteria and scores them for relevance.
 * Scoring is fully deterministic (no LLM). Used by: Gap Recovery,
 * Warm Rebook, Tech Outreach, Coupon Promotion.
 */

import { readonlyQuery } from '@/lib/businessDb';

// ── Types ──────────────────────────────────────────────────

export interface ClientCandidate {
  userId: number;
  name: string;
  phone: string;
  email?: string;
  language: 'en' | 'vi';
  score: number;
  scoreBreakdown: Record<string, number>;
  lastVisitDate?: string;
  lastServiceName?: string;
  lastTechId?: number;
  visitCount: number;
  noShowCount: number;
  isVip: boolean;
}

export interface FindClientsOptions {
  businessId: number;
  techId?: number;
  serviceId?: number;
  minDaysSinceVisit?: number;
  maxDaysSinceVisit?: number;
  excludeRecentBookings?: boolean;
  limit?: number;
  /** Service IDs this technician can perform — boosts clients who've used them */
  techServiceIds?: number[];
  /** Service names that are seasonally popular — boosts matching clients */
  seasonalServiceNames?: string[];
}

// ── Main entry ─────────────────────────────────────────────

export async function findAndScoreClients(
  options: FindClientsOptions
): Promise<ClientCandidate[]> {
  const {
    businessId,
    techId,
    serviceId,
    minDaysSinceVisit = 14,
    maxDaysSinceVisit = 90,
    excludeRecentBookings = true,
    limit = 10,
    techServiceIds = [],
    seasonalServiceNames = [],
  } = options;

  const now = new Date();
  const minDate = new Date(now);
  minDate.setDate(minDate.getDate() - maxDaysSinceVisit);
  const maxDate = new Date(now);
  maxDate.setDate(maxDate.getDate() - minDaysSinceVisit);

  // 1. Find completed appointments in the recency window
  const appointmentWhere: Record<string, any> = {
    status: 'completed',
    scheduled_date: {
      gte: minDate.toISOString(),
      lte: maxDate.toISOString(),
    },
  };

  const appointments = (await readonlyQuery(
    'appointment',
    'findMany',
    {
      where: appointmentWhere,
      select: {
        id: true,
        customer_id: true,
        scheduled_date: true,
        services: {
          select: {
            service_id: true,
            technician_id: true,
          },
        },
        participants: {
          select: {
            user_id: true,
            guest_name: true,
          },
        },
      },
      orderBy: { scheduled_date: 'desc' },
    },
    businessId
  )) as any[];

  if (appointments.length === 0) return [];

  // Dedupe by customer — keep only the most recent appointment per customer
  const customerMap = new Map<
    number,
    {
      customerId: number;
      name: string;
      userId: number;
      lastVisitDate: string;
      serviceIds: Set<number>;
      techIds: Set<number>;
      appointmentCount: number;
    }
  >();

  for (const apt of appointments) {
    const custId = apt.customer_id;
    if (!custId) continue;

    const existing = customerMap.get(custId);
    const schedDate =
      apt.scheduled_date instanceof Date
        ? apt.scheduled_date.toISOString().split('T')[0]
        : String(apt.scheduled_date).split('T')[0];
    const name =
      apt.participants?.[0]?.guest_name || `Customer #${custId}`;
    const userId = apt.participants?.[0]?.user_id || custId;

    if (!existing) {
      customerMap.set(custId, {
        customerId: custId,
        name,
        userId,
        lastVisitDate: schedDate,
        serviceIds: new Set(
          (apt.services || []).map((s: any) => s.service_id).filter(Boolean)
        ),
        techIds: new Set(
          (apt.services || []).map((s: any) => s.technician_id).filter(Boolean)
        ),
        appointmentCount: 1,
      });
    } else {
      existing.appointmentCount++;
      for (const s of apt.services || []) {
        if (s.service_id) existing.serviceIds.add(s.service_id);
        if (s.technician_id) existing.techIds.add(s.technician_id);
      }
    }
  }

  const customerIds = [...customerMap.keys()];
  if (customerIds.length === 0) return [];

  // 2. Get tags from business_customer + phone/name from user table
  const [businessCustomers, users] = await Promise.all([
    readonlyQuery(
      'business_customer',
      'findMany',
      {
        where: { user_id: { in: customerIds } },
        select: {
          user_id: true,
          tags: true,
        },
      },
      businessId
    ) as Promise<any[]>,
    readonlyQuery(
      'user',
      'findMany',
      {
        where: { id: { in: customerIds } },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          phoneNumber: true,
          email: true,
        },
      },
      businessId
    ) as Promise<any[]>,
  ]);

  const bcTagMap = new Map(
    businessCustomers.map((bc: any) => [bc.user_id, bc])
  );

  const userMap = new Map(
    users.map((u: any) => [u.id, u])
  );

  // 3. Count no-shows per customer (all time)
  const allCustomerAppointments = (await readonlyQuery(
    'appointment',
    'findMany',
    {
      where: {
        customer_id: { in: customerIds },
        status: 'no_show',
      },
      select: { customer_id: true },
    },
    businessId
  )) as any[];

  const noShowCounts = new Map<number, number>();
  for (const a of allCustomerAppointments) {
    noShowCounts.set(a.customer_id, (noShowCounts.get(a.customer_id) || 0) + 1);
  }

  // 4. Count total visits per customer (all time)
  const allCompleted = (await readonlyQuery(
    'appointment',
    'findMany',
    {
      where: {
        customer_id: { in: customerIds },
        status: 'completed',
      },
      select: { customer_id: true },
    },
    businessId
  )) as any[];

  const visitCounts = new Map<number, number>();
  for (const a of allCompleted) {
    visitCounts.set(a.customer_id, (visitCounts.get(a.customer_id) || 0) + 1);
  }

  // 5. Exclude clients with upcoming bookings if requested
  let excludedIds = new Set<number>();
  if (excludeRecentBookings) {
    const upcoming = (await readonlyQuery(
      'appointment',
      'findMany',
      {
        where: {
          customer_id: { in: customerIds },
          scheduled_date: { gte: now.toISOString() },
          status: { in: ['confirmed', 'pending', 'checked_in'] },
        },
        select: { customer_id: true },
      },
      businessId
    )) as any[];
    excludedIds = new Set(upcoming.map((a: any) => a.customer_id));
  }

  // 6. Detect language
  const business = (await readonlyQuery(
    'new_business',
    'findFirst',
    {
      where: {},
      select: { is_vietnamese_owned: true },
    },
    businessId
  )) as any;
  const defaultLanguage: 'en' | 'vi' = business?.is_vietnamese_owned
    ? 'vi'
    : 'en';

  // 7. Get service names for display
  const serviceIds = new Set<number>();
  customerMap.forEach((c) => {
    c.serviceIds.forEach((sid) => serviceIds.add(sid));
  });
  const services =
    serviceIds.size > 0
      ? ((await readonlyQuery(
          'business_custom_service',
          'findMany',
          {
            where: { id: { in: [...serviceIds] } },
            select: { id: true, name: true },
          },
          businessId
        )) as any[])
      : [];
  const serviceNameMap = new Map(services.map((s: any) => [s.id, s.name]));

  // Pre-compute seasonal service ID set for scoring
  const seasonalServiceIds = new Set<number>();
  if (seasonalServiceNames.length > 0) {
    const lowerSeasonal = seasonalServiceNames.map((n) => n.toLowerCase());
    for (const [sid, sname] of Array.from(serviceNameMap.entries())) {
      if (lowerSeasonal.some((ss) => sname.toLowerCase().includes(ss) || ss.includes(sname.toLowerCase()))) {
        seasonalServiceIds.add(sid);
      }
    }
  }

  const techServiceIdSet = new Set(techServiceIds);

  // 8. Score and assemble candidates
  const candidates: ClientCandidate[] = [];

  for (const [custId, info] of Array.from(customerMap.entries())) {
    if (excludedIds.has(custId)) continue;

    const bc = bcTagMap.get(custId);
    const usr = userMap.get(custId);
    const phone = usr?.phoneNumber;
    if (!phone) continue;

    const noShows = noShowCounts.get(custId) || 0;
    const totalVisits = visitCounts.get(custId) || 0;
    const isVip = isVipTag(bc?.tags);

    const daysSince = Math.floor(
      (now.getTime() - new Date(info.lastVisitDate).getTime()) /
        (1000 * 60 * 60 * 24)
    );

    const breakdown: Record<string, number> = {};

    // Layer 1 — Recency / overdue scoring (30-60 day sweet spot)
    if (daysSince >= 30 && daysSince <= 60) {
      breakdown.overdueSweet = 20;
    } else if (daysSince >= 14 && daysSince < 30) {
      breakdown.recency = 10;
    } else if (daysSince > 60 && daysSince <= 90) {
      breakdown.recency = 5;
    }

    // Same technician history
    if (techId && info.techIds.has(techId)) {
      breakdown.sameTech = 20;
    }

    // Layer 2 — Service match: client has done services this tech performs
    if (techServiceIdSet.size > 0) {
      const matchCount = Array.from(info.serviceIds).filter((sid) => techServiceIdSet.has(sid)).length;
      if (matchCount > 0) {
        breakdown.serviceMatch = Math.min(matchCount * 15, 30);
      }
    }

    // Explicit single service match (legacy)
    if (serviceId && info.serviceIds.has(serviceId)) {
      breakdown.sameService = 25;
    }

    // Layer 3 — Seasonal boost: client's preferred services are in-season
    if (seasonalServiceIds.size > 0) {
      const seasonalHits = Array.from(info.serviceIds).filter((sid) => seasonalServiceIds.has(sid)).length;
      if (seasonalHits > 0) {
        breakdown.seasonalMatch = Math.min(seasonalHits * 10, 20);
      }
    }

    // VIP
    if (isVip) {
      breakdown.vip = 15;
    }

    // Loyalty (high visit frequency)
    if (totalVisits >= 5) {
      breakdown.loyalty = 10;
    }

    // No-show penalty
    if (noShows >= 2) {
      breakdown.noShowPenalty = -30;
    } else if (noShows === 1) {
      breakdown.noShowPenalty = -15;
    }

    const score = Object.values(breakdown).reduce((sum, v) => sum + v, 0);

    const firstServiceId = Array.from(info.serviceIds)[0];
    const firstTechId = Array.from(info.techIds)[0];

    const fullName = usr
      ? [usr.firstName, usr.lastName].filter(Boolean).join(' ') || info.name
      : info.name;

    candidates.push({
      userId: info.userId,
      name: fullName,
      phone,
      email: usr?.email || undefined,
      language: defaultLanguage,
      score,
      scoreBreakdown: breakdown,
      lastVisitDate: info.lastVisitDate,
      lastServiceName: firstServiceId
        ? serviceNameMap.get(firstServiceId) || undefined
        : undefined,
      lastTechId: firstTechId || undefined,
      visitCount: totalVisits,
      noShowCount: noShows,
      isVip,
    });
  }

  // Sort by score descending, return top N
  candidates.sort((a, b) => b.score - a.score);
  return candidates.slice(0, limit);
}

// ── Tech service lookup ────────────────────────────────────

/**
 * Returns the service IDs and names a technician is assigned to.
 * Used to match clients who've had services this tech can perform.
 */
export async function getTechServices(
  techId: number,
  businessId: number
): Promise<{ ids: number[]; names: string[] }> {
  const assignments = (await readonlyQuery(
    'service_assigned_technician',
    'findMany',
    {
      where: { technician_id: techId },
      select: { service_id: true },
    },
    businessId
  )) as any[];

  const serviceIds = assignments.map((a: any) => a.service_id).filter(Boolean);
  if (serviceIds.length === 0) return { ids: [], names: [] };

  const services = (await readonlyQuery(
    'business_custom_service',
    'findMany',
    {
      where: { id: { in: serviceIds }, is_active: true },
      select: { id: true, name: true },
    },
    businessId
  )) as any[];

  return {
    ids: services.map((s: any) => s.id),
    names: services.map((s: any) => s.name),
  };
}

/**
 * Returns all active service names for the business.
 * Used as input for seasonal intelligence.
 */
export async function getAllServiceNames(businessId: number): Promise<string[]> {
  const services = (await readonlyQuery(
    'business_custom_service',
    'findMany',
    {
      where: { is_active: true },
      select: { name: true },
    },
    businessId
  )) as any[];
  return services.map((s: any) => s.name);
}

// ── Helpers ────────────────────────────────────────────────

function isVipTag(tags: any): boolean {
  if (!tags) return false;
  if (typeof tags === 'string') {
    return tags.toLowerCase().includes('vip');
  }
  if (Array.isArray(tags)) {
    return tags.some(
      (t: any) => typeof t === 'string' && t.toLowerCase().includes('vip')
    );
  }
  return false;
}
