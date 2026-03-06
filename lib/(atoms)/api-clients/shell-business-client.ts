/**
 * Shell Business API Client
 *
 * Creates a minimal "shell" business on the business-backend service.
 * Only a phone number is required — everything else is optional.
 * Idempotent: if a business already exists for that phone, returns existing.
 *
 * Auth: S2S JWT with { service: 'seo-service' } claim, same as other API clients.
 */

import jwt from 'jsonwebtoken';

const BUSINESS_BACKEND_URL = process.env.BUSINESS_BACKEND_URL || 'http://localhost:9000';
const JWT_SECRET = process.env.JWT_SECRET || '';
const ENDPOINT = '/api/v0/services/shell-business/create';
const LOG = '[ShellBizAPI]';

// ── Types ──────────────────────────────────────────────────

export interface ShellBusinessInput {
  phoneNumber: string;
  ownerFirstName?: string;
  ownerLastName?: string;
  businessName?: string;
  categoryId?: string;
  categoryName?: string;
  isVietnameseOwned?: boolean;
  source?: string;
}

export interface ShellBusinessResult {
  success: boolean;
  businessId?: number;
  vietlistUserId?: number;
  isExisting?: boolean;
  message: string;
}

// ── JWT ────────────────────────────────────────────────────

function signToken(): string {
  if (!JWT_SECRET) throw new Error('JWT_SECRET not set — cannot call shell-business API');
  return jwt.sign(
    { service: 'seo-service', action: 'shell-business-create' },
    JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '5m' },
  );
}

// ── Create ─────────────────────────────────────────────────

export async function createShellBusiness(
  phone: string,
  opts?: {
    name?: string | null;
    isVietnameseOwned?: boolean;
  },
): Promise<ShellBusinessResult> {
  const stripped = phone.replace(/^\+1/, '').replace(/\D/g, '');

  const body: ShellBusinessInput = {
    phoneNumber: stripped,
    source: 'sales-onboarding-ai',
    categoryId: '5',
    categoryName: 'Nail Salon',
    isVietnameseOwned: opts?.isVietnameseOwned ?? true,
  };

  if (opts?.name) {
    body.businessName = opts.name.trim();
  }

  try {
    const res = await fetch(`${BUSINESS_BACKEND_URL}${ENDPOINT}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${signToken()}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });

    const data = await res.json();

    if (res.ok && data.success) {
      const biz = data.data;
      const isExisting = biz.isExistingBusiness === true;
      console.log(`${LOG} ${isExisting ? 'Reused' : 'Created'} shell business ${biz.businessId} for ***${stripped.slice(-4)}`);
      return {
        success: true,
        businessId: biz.businessId,
        vietlistUserId: biz.userId,
        isExisting,
        message: `Shell business ${isExisting ? 'reused' : 'created'}: ${biz.businessId}`,
      };
    }

    console.warn(`${LOG} Create failed ${res.status}:`, data);
    return {
      success: false,
      message: data.error || `API returned ${res.status}`,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`${LOG} Fetch failed:`, msg);
    return { success: false, message: `Shell business API unreachable: ${msg}` };
  }
}
