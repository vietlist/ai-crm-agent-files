/**
 * Conversion Detection Service
 *
 * Checks if trial leads have converted to paid customers.
 * Runs as part of the lead sync cron or can be triggered independently.
 *
 * Strategy:
 *   - Queries leads with status='trial_started' that have businessId set
 *   - Checks the business backend for paid plan status
 *   - Updates convertedAt + status='converted' when a paid plan is found
 *   - Marks trial_expired for trials older than 7 days with no conversion
 *   - Cancels pending drip emails on both conversion and expiry
 */

import jwt from 'jsonwebtoken';
import { db } from '@/lib/(atoms)/db/prisma';
import { cancelDripSequence } from '@/lib/outreach/trial-drip-service';

const LOG = '[ConversionDetect]';
const BUSINESS_BACKEND_URL = process.env.BUSINESS_BACKEND_URL || 'http://localhost:9000';
const JWT_SECRET = process.env.JWT_SECRET || '';
const TRIAL_DAYS = 7;

function signToken(): string {
  if (!JWT_SECRET) throw new Error('JWT_SECRET not set');
  return jwt.sign(
    { service: 'seo-service', action: 'conversion-check' },
    JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '5m' },
  );
}

interface BusinessStatus {
  businessId: number;
  hasPaidPlan: boolean;
  paidPlanStartedAt: string | null;
}

async function checkBusinessPaidStatus(businessId: number): Promise<BusinessStatus | null> {
  try {
    const res = await fetch(
      `${BUSINESS_BACKEND_URL}/api/v1/vietlist/business/${businessId}/subscription-status`,
      {
        headers: { Authorization: `Bearer ${signToken()}` },
        signal: AbortSignal.timeout(10_000),
      },
    );

    if (!res.ok) {
      if (res.status === 404) return null;
      console.warn(`${LOG} Business ${businessId}: API returned ${res.status}`);
      return null;
    }

    const data = await res.json();
    return {
      businessId,
      hasPaidPlan: data.hasPaidPlan === true || data.subscriptionActive === true,
      paidPlanStartedAt: data.paidPlanStartedAt || data.subscribedAt || null,
    };
  } catch (err: unknown) {
    console.warn(`${LOG} Failed to check business ${businessId}:`, err);
    return null;
  }
}

export interface ConversionCheckResult {
  checked: number;
  converted: number;
  expired: number;
  errors: number;
}

/**
 * Check all trial leads for conversion or expiry.
 * Processes oldest trials first. No hard cap — processes every trial_started lead.
 */
export async function checkConversions(): Promise<ConversionCheckResult> {
  const result: ConversionCheckResult = { checked: 0, converted: 0, expired: 0, errors: 0 };

  const trialLeads = await db.lead.findMany({
    where: {
      status: 'trial_started',
      businessId: { not: null },
      trialStartedAt: { not: null },
    },
    select: {
      id: true,
      businessId: true,
      trialStartedAt: true,
      salonName: true,
    },
    orderBy: { trialStartedAt: 'asc' },
  });

  if (trialLeads.length === 0) {
    console.log(`${LOG} No trial leads to check.`);
    return result;
  }

  console.log(`${LOG} Checking ${trialLeads.length} trial leads for conversion...`);

  for (const lead of trialLeads) {
    result.checked++;

    try {
      const status = lead.businessId ? await checkBusinessPaidStatus(lead.businessId) : null;

      if (status?.hasPaidPlan) {
        await db.lead.update({
          where: { id: lead.id },
          data: {
            status: 'converted',
            convertedAt: status.paidPlanStartedAt ? new Date(status.paidPlanStartedAt) : new Date(),
          },
        });
        await cancelDripSequence(lead.id);
        result.converted++;
        console.log(`${LOG} Lead ${lead.id} (${lead.salonName}) converted — drips cancelled`);
        continue;
      }

      // Check for trial expiry (> 7 days)
      if (lead.trialStartedAt) {
        const daysSinceTrialStart =
          (Date.now() - lead.trialStartedAt.getTime()) / (1000 * 60 * 60 * 24);
        if (daysSinceTrialStart > TRIAL_DAYS) {
          await db.lead.update({
            where: { id: lead.id },
            data: { status: 'trial_expired' },
          });
          await cancelDripSequence(lead.id);
          result.expired++;
          console.log(`${LOG} Lead ${lead.id} (${lead.salonName}) trial expired (${daysSinceTrialStart.toFixed(1)} days) — drips cancelled`);
        }
      }
    } catch (err: unknown) {
      result.errors++;
      console.error(`${LOG} Error checking lead ${lead.id}:`, err);
    }
  }

  console.log(`${LOG} Done: ${result.converted} converted, ${result.expired} expired, ${result.errors} errors`);
  return result;
}
