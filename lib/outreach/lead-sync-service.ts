/**
 * Lead Sync Service
 * 
 * Syncs salon leads from SalonGrader API to local database.
 * Runs every 20 minutes via cron job.
 * 
 * Flow:
 * 1. Fetch 20-30 salons from SalonGrader API (filtered: state=CA, rating<4.3)
 * 2. De-duplicate against existing leads (check phone)
 * 3. Calculate prospect score + SalonGrader score
 * 4. Skip salons without a real email (no fabricated addresses)
 * 5. Store in Lead table with status='ready_to_email'
 * 6. Track pagination offset in Redis
 */

import { fetchSalonsForOutreach, type SalonGraderData } from '@/lib/(atoms)/api-clients/salon-grader-client';
import { db } from '@/lib/(atoms)/db/prisma';
import { getRedisClient } from '@/lib/(atoms)/cache/redis';
import { calculateProspectScore, type ProspectScoreOptions } from './prospect-score';
import { calculateSalonGraderScore } from './salongrader-score';

const LOG = '[LeadSync]';
const REDIS_OFFSET_KEY = 'lead-sync:offset';
const REDIS_CITY_MEDIANS_KEY = 'lead-sync:city-medians';
const CITY_MEDIANS_TTL = 24 * 60 * 60; // 24h cache
const BATCH_SIZE = 30;

/**
 * Normalize phone to 10-digit US format for consistent dedupe.
 * The business DB stores 10-digit only (no country code).
 *   "+1 (310) 555-1001" → "3105551001"
 *   "13105551001"        → "3105551001"
 *   "(310) 555-1001"     → "3105551001"
 */
function normalizePhone(phone: string | null): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  if (digits.length === 10) return digits;
  return null;
}

function normalizeEmail(email: string | null): string | null {
  if (!email) return null;
  return email.trim().toLowerCase();
}

export interface LeadSyncResult {
  fetched: number;
  duplicates: number;
  noEmail: number;
  inserted: number;
  nextOffset: number;
  errors: string[];
}

/**
 * Main lead sync service
 * Fetches batch of salons and inserts into database
 */
export async function syncLeadBatch(): Promise<LeadSyncResult> {
  const redis = getRedisClient();

  const result: LeadSyncResult = {
    fetched: 0,
    duplicates: 0,
    noEmail: 0,
    inserted: 0,
    nextOffset: 0,
    errors: [],
  };

  try {
    // Get current offset from Redis
    const offsetStr = await redis.get(REDIS_OFFSET_KEY);
    const offset = offsetStr ? parseInt(offsetStr, 10) : 0;
    const page = Math.floor(offset / BATCH_SIZE) + 1;

    console.log(`${LOG} Starting sync: offset=${offset}, page=${page}`);

    // Fetch salons from SalonGrader API
    const salons = await fetchSalonsForOutreach({
      state: 'CA',
      ratingMax: 4.3,
      limit: BATCH_SIZE,
      page,
    });

    result.fetched = salons.length;

    if (salons.length === 0) {
      console.log(`${LOG} No more salons to fetch. Resetting offset to 0.`);
      await redis.set(REDIS_OFFSET_KEY, '0');
      result.nextOffset = 0;
      return result;
    }

    console.log(`${LOG} Fetched ${salons.length} salons from API`);

    // ── Normalize phones for consistent matching ──
    const salonPhones = new Map<number, string | null>();
    for (const s of salons) {
      salonPhones.set(s.salonId, normalizePhone(s.phone));
    }

    // ── Hard Filter: De-duplicate by phone AND externalId ──
    const normalizedPhones = [...salonPhones.values()]
      .filter((p): p is string => p !== null);

    const externalIds = salons.map(s => s.salonId);

    const existingLeads = await db.lead.findMany({
      where: {
        OR: [
          { phone: { in: normalizedPhones } },
          { externalId: { in: externalIds } },
        ],
      },
      select: { phone: true, externalId: true, status: true, emailSentAt: true, unsubscribedAt: true },
    });

    const existingPhoneSet = new Set<string>();
    const existingExternalIdSet = new Set<number>();
    const emailedRecently = new Set<string>();
    const alreadyCustomer = new Set<string>();
    const unsubscribed = new Set<string>();

    const fourteenDaysAgo = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);

    for (const lead of existingLeads) {
      if (lead.phone) existingPhoneSet.add(lead.phone);
      existingExternalIdSet.add(lead.externalId);

      // Hard Filter: emailed within 14 days
      if (lead.phone && lead.emailSentAt && lead.emailSentAt > fourteenDaysAgo) {
        emailedRecently.add(lead.phone);
      }

      // Hard Filter: already a customer (converted or trial_started)
      if (lead.phone && (lead.status === 'converted' || lead.status === 'trial_started')) {
        alreadyCustomer.add(lead.phone);
      }

      // Hard Filter: unsubscribed
      if (lead.phone && lead.unsubscribedAt) {
        unsubscribed.add(lead.phone);
      }
    }

    const newSalons = salons.filter(s => {
      // Always check externalId first (covers phoneless salons)
      if (existingExternalIdSet.has(s.salonId)) return false;

      const phone = salonPhones.get(s.salonId);
      if (phone) {
        if (existingPhoneSet.has(phone)) return false;
        if (emailedRecently.has(phone)) return false;
        if (alreadyCustomer.has(phone)) return false;
        if (unsubscribed.has(phone)) return false;
      }
      return true;
    });

    result.duplicates = salons.length - newSalons.length;

    console.log(`${LOG} After de-duplication & hard filters: ${newSalons.length} new salons`);

    // Process each new salon
    const leadsToInsert = [];

    // Compute per-city median review count for dynamic scoring.
    // Uses a Redis-cached map that refreshes every 24h, supplemented by
    // the current batch to bootstrap cities we haven't seen yet.
    const cityMedians = await getCityMedianReviewCounts(redis, newSalons);

    for (const salon of newSalons) {
      try {
        // Normalize phone and email
        const phone = normalizePhone(salon.phone);
        let email = normalizeEmail(salon.email);

        // Skip salons without a real email — never fabricate addresses
        if (!email) {
          result.noEmail++;
          console.log(`${LOG} Skipping ${salon.salonName} - no email`);
          continue;
        }

        // Calculate scores with per-city median
        const scoreOpts: ProspectScoreOptions = {
          cityMedianReviewCount: cityMedians.get(salon.city.toLowerCase()),
        };
        const prospectResult = calculateProspectScore(salon, scoreOpts);
        const salonGraderResult = calculateSalonGraderScore(salon);

        // Skip if prospect score is too low (Tier 3)
        if (prospectResult.score < 60) {
          console.log(`${LOG} Skipping ${salon.salonName} - score too low (${prospectResult.score})`);
          continue;
        }

        // Prepare lead data
        leadsToInsert.push({
          externalId: salon.salonId,
          salonName: salon.salonName,
          city: salon.city,
          state: salon.state,
          email,
          phone,
          googleRating: salon.googleRating,
          googleReviewCount: salon.googleReviewCount || 0,
          googlePrimaryCategory: salon.googlePrimaryCategory,
          hasWebsite: salon.hasWebsite,
          websiteUrl: salon.websiteUrl,
          websiteHttpsEnabled: salon.websiteHttpsEnabled,
          operatingHours: salon.operatingHours ? (() => { try { return JSON.parse(salon.operatingHours!); } catch { return null; } })() : null,
          prospectScore: prospectResult.score,
          salonGraderScore: salonGraderResult.overallScore,
          tier: prospectResult.tier,
          status: 'ready_to_email',
          source: 'scraper',
          dataCompleteness: salon.dataCompleteness,
        });
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        console.error(`${LOG} Error processing ${salon.salonName}:`, msg);
        result.errors.push(`${salon.salonName}: ${msg}`);
      }
    }

    // Batch insert
    if (leadsToInsert.length > 0) {
      await db.lead.createMany({
        data: leadsToInsert,
        skipDuplicates: true,
      });

      result.inserted = leadsToInsert.length;
      console.log(`${LOG} Inserted ${leadsToInsert.length} new leads`);
    }

    // Update offset for next batch
    const nextOffset = offset + salons.length;
    await redis.set(REDIS_OFFSET_KEY, String(nextOffset));
    result.nextOffset = nextOffset;

    console.log(`${LOG} Sync complete. Next offset: ${nextOffset}`);

    return result;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error(`${LOG} Sync failed:`, msg);
    result.errors.push(`Sync failure: ${msg}`);
    throw error;
  }
}

/**
 * Compute per-city median review counts.
 *
 * Strategy:
 *   1. Try to load a cached city→median map from Redis (24h TTL).
 *   2. Supplement with review counts from the current batch.
 *   3. If the cache is empty (cold start), compute from the leads table.
 *   4. Cache the result for 24h.
 *
 * Returns Map<lowercaseCityName, medianReviewCount>.
 */
async function getCityMedianReviewCounts(
  redis: ReturnType<typeof getRedisClient>,
  batchSalons: SalonGraderData[],
): Promise<Map<string, number>> {
  // Try cached
  const cached = await redis.get(REDIS_CITY_MEDIANS_KEY);
  if (cached) {
    try {
      const parsed = JSON.parse(cached) as Record<string, number>;
      return new Map(Object.entries(parsed));
    } catch { /* rebuild */ }
  }

  console.log(`${LOG} Computing city median review counts from DB...`);

  // Query existing leads grouped by city
  const cityReviews = new Map<string, number[]>();

  // Seed from current batch
  for (const s of batchSalons) {
    const city = s.city.toLowerCase();
    if (!cityReviews.has(city)) cityReviews.set(city, []);
    cityReviews.get(city)!.push(s.googleReviewCount);
  }

  // Supplement from the leads table (grab a sample per city)
  const dbLeads = await db.lead.findMany({
    where: { state: 'CA' },
    select: { city: true, googleReviewCount: true },
    take: 5000,
  });

  for (const lead of dbLeads) {
    const city = lead.city.toLowerCase();
    if (!cityReviews.has(city)) cityReviews.set(city, []);
    cityReviews.get(city)!.push(lead.googleReviewCount ?? 0);
  }

  const medians = new Map<string, number>();
  for (const [city, counts] of cityReviews) {
    counts.sort((a, b) => a - b);
    const mid = Math.floor(counts.length / 2);
    const median = counts.length % 2 === 0
      ? Math.round((counts[mid - 1] + counts[mid]) / 2)
      : counts[mid];
    medians.set(city, Math.max(median, 10)); // floor at 10 — the subset we pull (rating<4.3) skews low
  }

  // Cache for 24h
  const obj: Record<string, number> = {};
  for (const [city, m] of medians) obj[city] = m;
  await redis.set(REDIS_CITY_MEDIANS_KEY, JSON.stringify(obj), 'EX', CITY_MEDIANS_TTL);

  console.log(`${LOG} Cached medians for ${medians.size} cities`);
  return medians;
}

/**
 * Reset sync offset (for manual reset or after full sync)
 */
export async function resetSyncOffset(): Promise<void> {
  const redis = getRedisClient();
  await redis.set(REDIS_OFFSET_KEY, '0');
  console.log(`${LOG} Offset reset to 0`);
}

/**
 * Get current sync status
 */
export async function getSyncStatus(): Promise<{
  currentOffset: number;
  currentPage: number;
  totalLeads: number;
  readyToEmail: number;
}> {
  const redis = getRedisClient();
  const offsetStr = await redis.get(REDIS_OFFSET_KEY);
  const currentOffset = offsetStr ? parseInt(offsetStr, 10) : 0;
  const currentPage = Math.floor(currentOffset / BATCH_SIZE) + 1;

  const totalLeads = await db.lead.count();
  const readyToEmail = await db.lead.count({
    where: { status: 'ready_to_email' },
  });

  return {
    currentOffset,
    currentPage,
    totalLeads,
    readyToEmail,
  };
}
