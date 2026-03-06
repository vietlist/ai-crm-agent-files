/**
 * Prospect Score Calculator
 *
 * Calculates a 0-100 outreach priority score for scraped salons BEFORE email.
 * Higher scores = more pain/opportunity signals = higher priority.
 *
 * From the spec:
 *   googleRating < 4.3         → +20
 *   noBookingLink              → +5  (reduced from +15 — no detection data yet)
 *   noWebsite                  → +15
 *   reviewCount < cityMedian   → +15 (dynamic per-city median)
 *   competitiveCity (≥15 nearby) → +10
 *   businessEmail (not gmail)  → +10
 *   multiLocationSalon         → +10
 *   websiteHasContactForm      → +5
 *
 * Tiers:
 *   80-100 → Tier 1 (daily send)
 *   60-79  → Tier 2 (weekly send)
 *   40-59  → Tier 3 (slow batch)
 *   <40    → Ignore
 *
 * Hard Filters (applied in lead-sync-service, not here):
 *   unsubscribed, emailed within 14 days, already customer, missing email
 */

import type { SalonGraderData } from '@/lib/(atoms)/api-clients/salon-grader-client';

const LOG = '[ProspectScore]';

/** Fallback when no city median is available yet. */
const DEFAULT_CITY_MEDIAN_REVIEW_COUNT = 10;

export type ProspectTier = 'Tier 1' | 'Tier 2' | 'Tier 3' | 'Ignore';

export interface ProspectScoreResult {
  score: number;
  tier: ProspectTier;
  breakdown: {
    lowRating: number;
    noBookingLink: number;
    noWebsite: number;
    lowReviewCount: number;
    competitiveCity: number;
    businessEmail: number;
    multiLocation: number;
    contactForm: number;
  };
}

export interface ProspectScoreOptions {
  /** Per-city median review count. Falls back to DEFAULT_CITY_MEDIAN_REVIEW_COUNT. */
  cityMedianReviewCount?: number;
}

export function calculateProspectScore(
  salon: SalonGraderData,
  options?: ProspectScoreOptions,
): ProspectScoreResult {
  const cityMedian = options?.cityMedianReviewCount ?? DEFAULT_CITY_MEDIAN_REVIEW_COUNT;

  const breakdown = {
    lowRating: 0,
    noBookingLink: 0,
    noWebsite: 0,
    lowReviewCount: 0,
    competitiveCity: 0,
    businessEmail: 0,
    multiLocation: 0,
    contactForm: 0,
  };

  // googleRating < 4.3 → +20
  if (salon.googleRating !== null && salon.googleRating < 4.3) {
    breakdown.lowRating = 20;
  }

  // noBookingLink → +10 (reduced from spec's +15)
  // No booking-link detection data from the API yet.
  // Set to +10 as a calibrated placeholder: enough to differentiate tiers
  // without the full +15 uniform inflation.
  breakdown.noBookingLink = 10;

  // noWebsite → +15
  if (!salon.hasWebsite) {
    breakdown.noWebsite = 15;
  }

  // reviewCount < cityMedian → +15 (dynamic per-city)
  if (salon.googleReviewCount < cityMedian) {
    breakdown.lowReviewCount = 15;
  }

  // competitiveCity (≥15 competitors nearby) → +10
  // Not available from the API; leave 0.
  breakdown.competitiveCity = 0;

  // businessEmail (not gmail/yahoo/hotmail) → +10
  if (salon.email) {
    const domain = salon.email.split('@')[1]?.toLowerCase() ?? '';
    const freeProviders = ['gmail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'aol.com'];
    if (!freeProviders.includes(domain)) {
      breakdown.businessEmail = 10;
    }
  }

  // multiLocationSalon → +10
  // Not available from API yet; leave 0.
  breakdown.multiLocation = 0;

  // websiteHasContactForm → +5
  // Not available from API yet; leave 0.
  breakdown.contactForm = 0;

  const score = Math.min(
    breakdown.lowRating +
    breakdown.noBookingLink +
    breakdown.noWebsite +
    breakdown.lowReviewCount +
    breakdown.competitiveCity +
    breakdown.businessEmail +
    breakdown.multiLocation +
    breakdown.contactForm,
    100,
  );

  const tier = getTier(score);

  console.log(`${LOG} ${salon.salonName}: score=${score}, tier=${tier} (cityMedian=${cityMedian})`);

  return { score, tier, breakdown };
}

/**
 * Tier assignment per spec:
 *   80-100 → Tier 1 (daily send)
 *   60-79  → Tier 2 (weekly send)
 *   40-59  → Tier 3 (slow batch)
 *   <40    → Ignore
 */
export function getTier(score: number): ProspectTier {
  if (score >= 80) return 'Tier 1';
  if (score >= 60) return 'Tier 2';
  if (score >= 40) return 'Tier 3';
  return 'Ignore';
}

/**
 * Only Tier 1 and Tier 2 get emailed (score >= 60)
 */
export function isEligibleForOutreach(score: number): boolean {
  return score >= 60;
}

export function batchCalculateProspectScores(
  salons: SalonGraderData[],
): Array<SalonGraderData & ProspectScoreResult> {
  return salons.map(salon => ({
    ...salon,
    ...calculateProspectScore(salon),
  }));
}

export function filterAndSortEligibleSalons(
  salons: SalonGraderData[],
): Array<SalonGraderData & ProspectScoreResult> {
  return batchCalculateProspectScores(salons)
    .filter(s => isEligibleForOutreach(s.score))
    .sort((a, b) => b.score - a.score);
}
