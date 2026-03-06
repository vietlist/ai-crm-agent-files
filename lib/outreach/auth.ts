/**
 * Shared Auth Verifier for Intelligence & Outreach APIs
 *
 * Supports three authentication methods:
 *
 *   1. CRON_SECRET bearer token passthrough (S2S, full access)
 *   2. JWT with { service: 'seo-service' } claim (S2S, full access)
 *   3. Naily Pro access token with { token_type: 'access', business_ids: [...] }
 *      (user-scoped, restricted to the token's business_ids)
 *
 * S2S callers (methods 1 & 2) are trusted to access any business.
 * Naily Pro tokens are verified with NAILY_JWT_SECRET and scoped to business_ids.
 */

import { NextRequest, NextResponse } from 'next/server';
import jwt from 'jsonwebtoken';

const JWT_SECRET = process.env.JWT_SECRET || '';
const CRON_SECRET = process.env.CRON_SECRET || '';
const NAILY_JWT_SECRET = process.env.NAILY_JWT_SECRET || '';

// ---------------------------------------------------------------------------
// Auth result types
// ---------------------------------------------------------------------------

export interface AuthResult {
  authenticated: boolean;
  authType?: 'cron' | 's2s' | 'naily_pro' | 'dashboard';
  /** Naily Pro only — business IDs the token holder can access */
  businessIds?: number[];
  /** Naily Pro or dashboard — user identifier */
  userId?: number | string;
  role?: string;
  planType?: string;
}

// ---------------------------------------------------------------------------
// Legacy S2S-only verifier (used by outreach routes)
// ---------------------------------------------------------------------------

export function verifyS2SAuth(request: NextRequest): boolean {
  const authHeader = request.headers.get('authorization');
  if (!authHeader) return false;

  const token = authHeader.replace('Bearer ', '');

  if (CRON_SECRET && token === CRON_SECRET) return true;

  if (!JWT_SECRET) return false;
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as Record<string, unknown>;
    return decoded.service === 'seo-service';
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Rich verifier (supports S2S + Naily Pro tokens)
// ---------------------------------------------------------------------------

export function verifyIntelligenceAuth(request: NextRequest): AuthResult {
  const authHeader = request.headers.get('authorization');

  // 0. Same-origin dashboard session (naily-uid cookie, no Bearer token)
  if (!authHeader) {
    const uid = request.cookies.get('naily-uid')?.value;
    if (uid) {
      return { authenticated: true, authType: 'dashboard', userId: uid };
    }
    return { authenticated: false };
  }

  const token = authHeader.replace('Bearer ', '');

  // 1. CRON_SECRET passthrough
  if (CRON_SECRET && token === CRON_SECRET) {
    return { authenticated: true, authType: 'cron' };
  }

  // 2. S2S JWT (service: 'seo-service')
  if (JWT_SECRET) {
    try {
      const decoded = jwt.verify(token, JWT_SECRET) as Record<string, unknown>;
      if (decoded.service === 'seo-service') {
        return { authenticated: true, authType: 's2s' };
      }
    } catch { /* not an S2S token — fall through */ }
  }

  // 3. Naily Pro access token
  const nailySecret = NAILY_JWT_SECRET || JWT_SECRET;
  if (nailySecret) {
    try {
      const decoded = jwt.verify(token, nailySecret) as Record<string, unknown>;
      if (decoded.token_type === 'access' && Array.isArray(decoded.business_ids)) {
        return {
          authenticated: true,
          authType: 'naily_pro',
          businessIds: decoded.business_ids as number[],
          userId: decoded.user_id as number | undefined,
          role: decoded.role as string | undefined,
          planType: decoded.active_plan_type as string | undefined,
        };
      }
    } catch { /* invalid token */ }
  }

  return { authenticated: false };
}

// ---------------------------------------------------------------------------
// Authorization helpers
// ---------------------------------------------------------------------------

/** Check whether the auth result grants access to a specific business. */
export function canAccessBusiness(auth: AuthResult, businessId: number): boolean {
  if (!auth.authenticated) return false;
  if (auth.authType === 'cron' || auth.authType === 's2s' || auth.authType === 'dashboard') return true;
  if (auth.authType === 'naily_pro') {
    return auth.businessIds?.includes(businessId) ?? false;
  }
  return false;
}

/** Check whether the auth result grants access to ALL listed businesses. */
export function canAccessBusinesses(auth: AuthResult, businessIds: number[]): boolean {
  if (!auth.authenticated) return false;
  if (auth.authType === 'cron' || auth.authType === 's2s' || auth.authType === 'dashboard') return true;
  if (auth.authType === 'naily_pro') {
    const allowed = new Set(auth.businessIds ?? []);
    return businessIds.every((id) => allowed.has(id));
  }
  return false;
}

// ---------------------------------------------------------------------------
// Response helpers
// ---------------------------------------------------------------------------

export function unauthorized(): NextResponse {
  return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
}

export function forbidden(detail?: string): NextResponse {
  return NextResponse.json(
    { success: false, error: detail || 'Forbidden — you do not have access to this business' },
    { status: 403 },
  );
}

// ---------------------------------------------------------------------------
// Utility
// ---------------------------------------------------------------------------

/** Normalize a raw phone string to E.164. Returns null if invalid. */
export function normalizePhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  if (raw.startsWith('+') && digits.length >= 10) return `+${digits}`;
  return null;
}
