/**
 * SmartVideo S2S API Client
 *
 * Thin wrapper around the Naily SmartVideo service for generating
 * personalized video clips. Follows the same pattern as sms-api-client.ts.
 *
 * Auth: S2S JWT (HS256, shared S2S_JWT_SECRET).
 * Base URL: ADS_MARKETING_S2S_URL (default http://localhost:2860).
 */

import jwt from 'jsonwebtoken';

const SMART_VIDEO_URL = process.env.ADS_MARKETING_S2S_URL || 'http://localhost:2860';
const S2S_JWT_SECRET = process.env.S2S_JWT_SECRET || '';
const LOG = '[SmartVideo]';

// ── Types ──────────────────────────────────────────────────

export type SmartVideoTrigger =
  | 'schedule_gap_detected'
  | 'appointment_created_first_time'
  | 'appointment_no_show'
  | 'slow_week_promo'
  | 'client_birthday';

export interface SmartVideoClient {
  clientId: number;
  firstName: string;
  phone: string;
  appointmentId?: number;
  clientBirthday?: string;
}

export interface SmartVideoGenerateRequest {
  businessId: number;
  salonName: string;
  trigger: SmartVideoTrigger;
  personalization?: 'personalized' | 'shared';
  clients: SmartVideoClient[];

  // schedule_gap_detected
  techName?: string;
  availableTime?: string;
  availableDate?: string;

  // appointment_created_first_time
  serviceName?: string;
  appointmentTime?: string;
  appointmentId?: number;

  // slow_week_promo
  offerText?: string;
  offerValidDays?: string;
  couponCode?: string;

  // client_birthday
  birthdayOffer?: string;
}

export interface SmartVideoGenerateResponse {
  success: boolean;
  data?: {
    batchId: string;
    trigger: SmartVideoTrigger;
    personalization: 'personalized' | 'shared';
    status: string;
    estimatedSeconds: number;
    clientCount: number;
    completedCount: number;
    failedCount: number;
  };
  error?: string;
}

export type SmartVideoJobStatus =
  | 'queued'
  | 'veo_generating'
  | 'assembling'
  | 'completed'
  | 'partial'
  | 'failed';

export interface SmartVideoClientResult {
  clientId: number;
  firstName: string;
  phone: string;
  status: 'pending' | 'completed' | 'failed';
  videoUrl?: string;
  voiceoverUrl?: string;
  error?: string;
}

export interface SmartVideoStatusResponse {
  success: boolean;
  data?: {
    batchId: string;
    trigger: SmartVideoTrigger;
    personalization: 'personalized' | 'shared';
    status: SmartVideoJobStatus;
    clientCount: number;
    completedCount: number;
    failedCount: number;
    sharedVideoUrl?: string;
    results: SmartVideoClientResult[];
  };
  error?: string;
}

// ── JWT ────────────────────────────────────────────────────

function signS2SToken(): string {
  if (!S2S_JWT_SECRET) throw new Error('S2S_JWT_SECRET not set — cannot call SmartVideo API');
  return jwt.sign(
    { sub: 'smart-salon-backend' },
    S2S_JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '1h' },
  );
}

function authHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${signS2SToken()}`,
  };
}

// ── Generate Video Batch ──────────────────────────────────

export async function requestVideoGeneration(
  payload: SmartVideoGenerateRequest
): Promise<SmartVideoGenerateResponse> {
  const url = `${SMART_VIDEO_URL}/api/s2s/smart-video/generate`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      console.error(`${LOG} Expected JSON but got ${contentType} (status ${res.status}) from ${url}`);
      return { success: false, error: `SmartVideo API returned HTML instead of JSON (${res.status}) — is ADS_MARKETING_S2S_URL correct? Currently: ${SMART_VIDEO_URL}` };
    }

    const data = await res.json();

    if (res.ok && data.success) {
      console.log(`${LOG} Batch created: batchId=${data.data.batchId}, clients=${data.data.clientCount}, est=${data.data.estimatedSeconds}s`);
      return { success: true, data: data.data };
    }

    console.warn(`${LOG} API error ${res.status}:`, data.error);
    return { success: false, error: data.error || `API returned ${res.status}` };
  } catch (err: any) {
    console.error(`${LOG} Fetch failed:`, err.message);
    return { success: false, error: `SmartVideo API unreachable: ${err.message}` };
  }
}

// ── Poll Job Status ────────────────────────────────────────

export async function getVideoStatus(
  batchId: string
): Promise<SmartVideoStatusResponse> {
  const url = `${SMART_VIDEO_URL}/api/s2s/smart-video/status?batchId=${encodeURIComponent(batchId)}`;
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: authHeaders(),
      signal: AbortSignal.timeout(10_000),
    });

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      console.error(`${LOG} Expected JSON but got ${contentType} (status ${res.status}) from ${url}`);
      return { success: false, error: `SmartVideo status API returned non-JSON (${res.status})` };
    }

    const data = await res.json();

    if (res.ok && data.success) {
      return { success: true, data: data.data };
    }

    return { success: false, error: data.error || `API returned ${res.status}` };
  } catch (err: any) {
    return { success: false, error: `Status fetch failed: ${err.message}` };
  }
}
