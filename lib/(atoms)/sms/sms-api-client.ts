/**
 * SMS API Client — Thin wrapper around business-backend's bulk SMS API.
 *
 * Replaces direct Twilio calls for business-facing SMS (gap recovery,
 * rebook, no-show, tech outreach, coupon promos). Business-backend
 * owns the Twilio phone numbers per business and resolves userIds
 * to phone numbers internally.
 *
 * OTP and ad-hoc agent SMS still use direct Twilio (twilio.ts).
 */

import jwt from 'jsonwebtoken';

const BUSINESS_BACKEND_URL = process.env.BUSINESS_BACKEND_URL || 'http://localhost:9000';
const JWT_SECRET = process.env.JWT_SECRET || '';
const SMS_API_PATH = '/api/v0/services/sms/send';
const SMS_JOB_PATH = '/api/v0/services/sms/jobs';
const LOG = '[SMS-API]';

// ── Types ──────────────────────────────────────────────────

export interface SendBulkSMSInput {
  businessId: number;
  text: string;
  userIds: number[];
}

export interface SendBulkSMSResult {
  success: boolean;
  jobId?: string;
  message: string;
  total?: number;
  valid?: number;
  errorCode?: string;
}

export interface SMSJobStatus {
  jobId: string;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  businessId: number;
  fromNumber: string;
  total: number;
  valid: number;
  sent: number;
  failed: number;
  skipped: number;
  startedAt: string;
  completedAt: string | null;
  results: Array<{
    userId: number;
    success: boolean;
    messageSid?: string;
    to?: string;
    error?: string;
  }>;
  skippedDetails: Array<{
    userId: number;
    reason: string;
  }>;
}

export interface SMSJobStatusResult {
  success: boolean;
  data?: SMSJobStatus;
  message: string;
  errorCode?: string;
}

export interface SingleSMSResult {
  success: boolean;
  message: string;
  messageSid?: string;
  jobId?: string;
}

// ── JWT ────────────────────────────────────────────────────

function signServiceToken(): string {
  if (!JWT_SECRET) throw new Error('JWT_SECRET not set — cannot call SMS API');
  return jwt.sign(
    { service: 'seo-service', action: 'sms-send' },
    JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '5m' },
  );
}

function authHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${signServiceToken()}`,
  };
}

// ── Send Bulk SMS ──────────────────────────────────────────

export async function sendBulkSMS(input: SendBulkSMSInput): Promise<SendBulkSMSResult> {
  const { businessId, text, userIds } = input;

  if (!userIds.length) {
    return { success: false, message: 'No userIds provided' };
  }
  if (userIds.length > 100) {
    return { success: false, message: 'Too many recipients (max 100)' };
  }
  if (!text.trim()) {
    return { success: false, message: 'Message text is empty' };
  }

  try {
    const res = await fetch(`${BUSINESS_BACKEND_URL}${SMS_API_PATH}`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ businessId, text, userIds }),
      signal: AbortSignal.timeout(10_000),
    });

    const data = await res.json();

    if (res.status === 202 && data.success) {
      console.log(`${LOG} Batch accepted: jobId=${data.jobId}, total=${data.total}, valid=${data.valid}`);
      return {
        success: true,
        jobId: data.jobId,
        message: data.message || 'SMS batch processing started',
        total: data.total,
        valid: data.valid,
      };
    }

    console.warn(`${LOG} API error ${res.status}:`, data);
    return {
      success: false,
      message: data.error || `API returned ${res.status}`,
      errorCode: data.errorCode,
    };
  } catch (err: any) {
    console.error(`${LOG} Fetch failed:`, err.message);
    return {
      success: false,
      message: `SMS API unreachable: ${err.message}`,
    };
  }
}

// ── Poll Job Status ────────────────────────────────────────

export async function getJobStatus(jobId: string): Promise<SMSJobStatusResult> {
  try {
    const res = await fetch(`${BUSINESS_BACKEND_URL}${SMS_JOB_PATH}/${jobId}/status`, {
      method: 'GET',
      headers: authHeaders(),
      signal: AbortSignal.timeout(5_000),
    });

    const data = await res.json();

    if (res.ok && data.success) {
      return {
        success: true,
        data: data.data,
        message: `Job ${data.data.status}`,
      };
    }

    return {
      success: false,
      message: data.error || `API returned ${res.status}`,
      errorCode: data.errorCode,
    };
  } catch (err: any) {
    return {
      success: false,
      message: `Job status fetch failed: ${err.message}`,
    };
  }
}

// ── Convenience: Send to a Single User ─────────────────────
//
// Drop-in replacement for the old sendSMS(phone, body).
// Takes userId (not phone) — business-backend resolves the phone internally.

export async function sendBusinessSMS(
  businessId: number,
  text: string,
  userId: number
): Promise<SingleSMSResult> {
  const result = await sendBulkSMS({ businessId, text, userIds: [userId] });

  if (!result.success) {
    return {
      success: false,
      message: result.message,
    };
  }

  if (result.jobId) {
    await sleep(1500);
    const status = await getJobStatus(result.jobId);
    if (status.success && status.data) {
      const userResult = status.data.results.find(r => r.userId === userId);
      if (userResult?.success) {
        return {
          success: true,
          message: 'Message sent successfully.',
          messageSid: userResult.messageSid,
          jobId: result.jobId,
        };
      }
      if (userResult && !userResult.success) {
        return {
          success: false,
          message: userResult.error || 'SMS delivery failed',
          jobId: result.jobId,
        };
      }
      if (status.data.status === 'processing' || status.data.status === 'pending') {
        return {
          success: true,
          message: 'SMS submitted, delivery in progress.',
          jobId: result.jobId,
        };
      }
    }
  }

  return {
    success: true,
    message: 'SMS batch submitted.',
    jobId: result.jobId,
  };
}

// ── Convenience: Send Same Message to Multiple Users ───────

export async function sendBulkBusinessSMS(
  businessId: number,
  text: string,
  userIds: number[]
): Promise<SendBulkSMSResult> {
  return sendBulkSMS({ businessId, text, userIds });
}

// ── Polling helper (for bulk sends) ────────────────────────

export async function pollJobUntilDone(
  jobId: string,
  maxWaitMs: number = 30_000,
  intervalMs: number = 2_000
): Promise<SMSJobStatus | null> {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    const status = await getJobStatus(jobId);
    if (status.success && status.data) {
      if (status.data.status === 'completed' || status.data.status === 'failed') {
        return status.data;
      }
    }
    await sleep(intervalMs);
  }
  return null;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
