/**
 * SalonGrader Score Calculator
 *
 * Score displayed to salon owners (0-100). Follows the spec formula:
 *
 *   overallScore =
 *     googlePresence     (35) +
 *     reviewsReputation  (25) +
 *     websiteSeo         (20) +
 *     conversionSignals  (10) +
 *     competitivePosition(10)
 *
 * Realistic formula: uses only data available from the SalonGrader API
 * (no heavy crawling, no screenshots, no video).
 *
 * AI summary (Bedrock Sonnet) is generated separately after this score runs.
 */

import type { SalonGraderData } from '@/lib/(atoms)/api-clients/salon-grader-client';

const LOG = '[SalonGraderScore]';

export interface SalonGraderScoreResult {
  overallScore: number;
  breakdown: {
    googlePresence: number;
    reviewsReputation: number;
    websiteSEO: number;
    bookingConversion: number;
    competitivePosition: number;
  };
  strengths: string[];
  weaknesses: string[];
}

export function calculateSalonGraderScore(salon: SalonGraderData): SalonGraderScoreResult {
  const breakdown = {
    googlePresence: calculateGooglePresence(salon),
    reviewsReputation: calculateReviewsReputation(salon),
    websiteSEO: calculateWebsiteSEO(salon),
    bookingConversion: calculateBookingConversion(salon),
    competitivePosition: calculateCompetitivePosition(salon),
  };

  const overallScore = Math.min(
    breakdown.googlePresence +
    breakdown.reviewsReputation +
    breakdown.websiteSEO +
    breakdown.bookingConversion +
    breakdown.competitivePosition,
    100,
  );

  const strengths = identifyStrengths(salon, breakdown);
  const weaknesses = identifyWeaknesses(salon, breakdown);

  console.log(`${LOG} ${salon.salonName}: score=${overallScore}/100`);

  return { overallScore, breakdown, strengths, weaknesses };
}

// ── A. Google Presence (max 35) ──────────────────────────────
//
// Spec breakdown:
//   claimedProfile     = 10   (we assume all scraped profiles are claimed)
//   hasDescription     = 5    (not available → award if category set as proxy)
//   hasPhotos >= 5     = 5    (not available → skip)
//   updatedWithin90d   = 5    (not available → skip)
//   primaryCategorySet = 5
//   hasBookingLink     = 5    (not available → skip)
//
// Max achievable with current data: 20/35

function calculateGooglePresence(salon: SalonGraderData): number {
  let score = 0;

  // claimedProfile = 10 (all scraped profiles are claimed on Google)
  score += 10;

  // primaryCategorySet = 5 (description data not available from API)
  if (salon.googlePrimaryCategory) score += 5;

  return Math.min(score, 35);
}

// ── B. Reviews & Reputation (max 25) ─────────────────────────
//
// Spec breakdown:
//   ratingScore:
//     ≥ 4.6 = 10 | 4.3-4.59 = 7 | 4.0-4.29 = 4 | < 4.0 = 2
//   reviewVolume vs cityMedian:
//     above median = 5 | below = 2
//   respondsToReviews = 5  (not available → skip)
//   recentReviews ≤60d = 5 (not available → skip)
//
// Max achievable: 15/25

const CITY_MEDIAN_REVIEWS = 15;

function calculateReviewsReputation(salon: SalonGraderData): number {
  let score = 0;

  // Rating score (0-10)
  if (salon.googleRating !== null) {
    if (salon.googleRating >= 4.6) score += 10;
    else if (salon.googleRating >= 4.3) score += 7;
    else if (salon.googleRating >= 4.0) score += 4;
    else score += 2;
  }

  // Review volume vs city median (0-5)
  if (salon.googleReviewCount >= CITY_MEDIAN_REVIEWS) score += 5;
  else score += 2;

  return Math.min(score, 25);
}

// ── C. Website & SEO Basics (max 20) ─────────────────────────
//
// Spec breakdown:
//   hasWebsite          = 5
//   httpsEnabled        = 5
//   hasMetaTitle        = 5  (not available → skip)
//   mobileResponsive    = 5  (not available → skip)
//
// Max achievable: 10/20

function calculateWebsiteSEO(salon: SalonGraderData): number {
  let score = 0;

  if (salon.hasWebsite) score += 5;

  // HTTPS: use dedicated field first, then infer from URL
  if (salon.websiteHttpsEnabled === true) {
    score += 5;
  } else if (salon.websiteUrl?.startsWith('https')) {
    score += 5;
  }

  return Math.min(score, 20);
}

// ── D. Booking & Conversion Signals (max 10) ─────────────────
//
// Spec breakdown:
//   onlineBookingDetected = 5  (not available → skip)
//   clearPhoneOrSMSCTA    = 5
//
// Max achievable: 5/10

function calculateBookingConversion(salon: SalonGraderData): number {
  let score = 0;

  // clearPhoneOrSMSCTA = 5 (has phone means customers can call/text)
  if (salon.phone) score += 5;

  return Math.min(score, 10);
}

// ── E. Competitive Position (max 10) ─────────────────────────
//
// Spec breakdown:
//   rankPercentileWithinRadius (3 miles):
//     top 25% = 10 | top 50% = 7 | top 75% = 4 | bottom = 2
//
// Proxy: review count as local prominence indicator.

function calculateCompetitivePosition(salon: SalonGraderData): number {
  if (salon.googleReviewCount >= 50) return 10;   // top 25%
  if (salon.googleReviewCount >= 30) return 7;    // top 50%
  if (salon.googleReviewCount >= 15) return 4;    // top 75%
  return 2;                                        // bottom
}

export interface SalonDataForStrengths {
  googleRating: number | null;
  googleReviewCount: number;
  googlePrimaryCategory?: string | null;
  hasWebsite: boolean;
  websiteUrl?: string | null;
  phone?: string | null;
  email?: string | null;
}

// ── Strengths (top 2) ────────────────────────────────────────

export function identifyStrengths(
  salon: SalonDataForStrengths,
  breakdown: SalonGraderScoreResult['breakdown'],
): string[] {
  const strengths: string[] = [];

  if (salon.googleRating && salon.googleRating >= 4.6) {
    strengths.push('Excellent customer ratings');
  } else if (salon.googleRating && salon.googleRating >= 4.3) {
    strengths.push('Good customer ratings');
  }

  if (salon.googleReviewCount >= 30) {
    strengths.push('High review volume shows popularity');
  }

  if (breakdown.googlePresence >= 15) {
    strengths.push('Strong Google Business Profile presence');
  }

  if (breakdown.websiteSEO >= 10) {
    strengths.push('Professional website with HTTPS');
  }

  if (salon.phone && salon.email) {
    strengths.push('Multiple contact channels available');
  }

  return strengths.slice(0, 2);
}

// ── Weaknesses (top 3) ──────────────────────────────────────

export function identifyWeaknesses(
  salon: SalonDataForStrengths,
  breakdown: SalonGraderScoreResult['breakdown'],
): string[] {
  const weaknesses: string[] = [];

  if (!salon.hasWebsite) {
    weaknesses.push('No website — missing key online presence');
  }

  if (salon.googleRating !== null && salon.googleRating < 4.3) {
    weaknesses.push('Google rating below 4.3 — hurts visibility');
  }

  if (salon.googleReviewCount < 10) {
    weaknesses.push('Low review count — limited social proof');
  }

  if (salon.websiteUrl && !salon.websiteUrl.startsWith('https')) {
    weaknesses.push('Website lacks HTTPS — security concern for customers');
  }

  if (!salon.phone) {
    weaknesses.push('No phone listed — customers cannot call directly');
  }

  if (breakdown.bookingConversion < 5) {
    weaknesses.push('No clear booking or contact CTA detected');
  }

  return weaknesses.slice(0, 3);
}

export function getScoreTier(score: number): string {
  if (score >= 80) return 'Excellent';
  if (score >= 60) return 'Good';
  if (score >= 40) return 'Fair';
  return 'Needs Improvement';
}

export function getCompetitorPercentile(reviewCount: number): string {
  if (reviewCount >= 50) return 'Top 10%';
  if (reviewCount >= 30) return 'Top 25%';
  if (reviewCount >= 15) return 'Top 50%';
  if (reviewCount >= 5) return 'Top 75%';
  return 'Bottom 25%';
}
