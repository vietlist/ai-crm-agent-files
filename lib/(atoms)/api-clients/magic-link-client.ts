/**
 * Magic Link API Client
 *
 * Generates a one-time magic login link for a vietlist_user via the
 * business-backend. The link expires in 20 days.
 *
 * Auth: S2S JWT with { service: 'seo-service' } claim, same as other API clients.
 */

import jwt from 'jsonwebtoken';

const BUSINESS_BACKEND_URL = process.env.BUSINESS_BACKEND_URL || 'http://localhost:9000';
const JWT_SECRET = process.env.JWT_SECRET || '';
const ENDPOINT = '/api/v1/vietlist/auth/magic-link/generate';
const LOG = '[MagicLinkAPI]';

export interface MagicLinkResult {
  success: boolean;
  magicLink?: string;
  token?: string;
  expiresAt?: string;
  message: string;
}

function signToken(): string {
  if (!JWT_SECRET) throw new Error('JWT_SECRET not set — cannot call magic-link API');
  return jwt.sign(
    { service: 'seo-service', action: 'generate-magic-link' },
    JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '5m' },
  );
}

export async function generateMagicLink(vietlistUserId: number): Promise<MagicLinkResult> {
  try {
    const res = await fetch(`${BUSINESS_BACKEND_URL}${ENDPOINT}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${signToken()}`,
      },
      body: JSON.stringify({ userId: vietlistUserId }),
      signal: AbortSignal.timeout(15_000),
    });

    const data = await res.json();

    if (res.ok && data.success) {
      console.log(`${LOG} Generated magic link for vietlistUser=${vietlistUserId}`);
      return {
        success: true,
        magicLink: data.data.magicLink,
        token: data.data.token,
        expiresAt: data.data.expiresAt,
        message: 'Magic link generated',
      };
    }

    console.warn(`${LOG} Generate failed ${res.status}:`, data);
    return {
      success: false,
      message: data.message || data.error || `API returned ${res.status}`,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`${LOG} Fetch failed:`, msg);
    return { success: false, message: `Magic link API unreachable: ${msg}` };
  }
}
