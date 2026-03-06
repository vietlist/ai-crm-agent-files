/**
 * Twilio SMS Utility
 * 
 * Singleton Twilio client for sending OTP codes via SMS.
 * Uses Messaging Service SID when available, falls back to phone number.
 * Supports both Account SID / Auth Token and API Key / API Secret auth.
 */

import Twilio from 'twilio';
import { env } from '../config/env';
import { redis } from '../cache/redis';

// ============================================================================
// Types
// ============================================================================

export interface SendOTPResult {
  success: boolean;
  message: string;
  /** Twilio message SID for tracking */
  messageSid?: string;
}

export interface VerifyOTPResult {
  success: boolean;
  message: string;
}

export interface SendSMSResult {
  success: boolean;
  message: string;
  messageSid?: string;
}

// ============================================================================
// Constants
// ============================================================================

const OTP_LENGTH = 6;
const OTP_TTL_SECONDS = 300; // 5 minutes
const OTP_RATE_LIMIT_SECONDS = 60; // 1 OTP per 60 seconds per phone
const MAX_VERIFY_ATTEMPTS = 5; // Max wrong attempts before OTP is invalidated

// Redis key prefixes
const OTP_KEY_PREFIX = 'otp:';
const OTP_RATE_KEY_PREFIX = 'otp:rate:';
const OTP_ATTEMPTS_KEY_PREFIX = 'otp:attempts:';

// ============================================================================
// Singleton Client
// ============================================================================

let twilioClient: Twilio.Twilio | null = null;

/**
 * Get or create Twilio client instance
 * Prefers API Key auth when available, falls back to Account SID / Auth Token
 */
function getTwilioClient(): Twilio.Twilio {
  if (twilioClient) {
    return twilioClient;
  }

  const { accountSid, authToken, apiKey, apiSecret } = env.twilio;

  if (!accountSid) {
    throw new Error('TWILIO_ACCOUNT_SID is required');
  }

  // Prefer API Key authentication (more secure, revocable)
  if (apiKey && apiSecret) {
    twilioClient = Twilio(apiKey, apiSecret, { accountSid });
    console.log('[Twilio] Client initialized with API Key auth');
  } else if (authToken) {
    twilioClient = Twilio(accountSid, authToken);
    console.log('[Twilio] Client initialized with Auth Token');
  } else {
    throw new Error('Either TWILIO_AUTH_TOKEN or TWILIO_API_KEY + TWILIO_API_SECRET required');
  }

  return twilioClient;
}

/**
 * Check if Twilio is properly configured
 */
export function isTwilioConfigured(): boolean {
  const { accountSid, authToken, apiKey, apiSecret, phoneNumber, messagingServiceSid } = env.twilio;
  const hasAuth = !!(authToken || (apiKey && apiSecret));
  const hasSender = !!(phoneNumber || messagingServiceSid);
  return !!accountSid && hasAuth && hasSender;
}

// ============================================================================
// OTP Functions
// ============================================================================

/**
 * Generate a cryptographically random OTP code
 */
function generateOTP(): string {
  const { randomInt } = require('crypto') as typeof import('crypto');
  const max = Math.pow(10, OTP_LENGTH);
  const min = Math.pow(10, OTP_LENGTH - 1);
  return String(randomInt(min, max));
}

/**
 * Send an OTP code to a US phone number
 * 
 * @param phone - Raw 10-digit US phone number (no country code, no formatting)
 * @returns Result with success status and optional message SID
 */
export async function sendOTP(phone: string): Promise<SendOTPResult> {
  // Validate phone is 10 digits
  const digits = phone.replace(/\D/g, '');
  if (digits.length !== 10) {
    return { success: false, message: 'Invalid US phone number. Must be 10 digits.' };
  }

  // Rate limit: 1 OTP per 60 seconds
  const rateKey = `${OTP_RATE_KEY_PREFIX}${digits}`;
  const isRateLimited = await redis.exists(rateKey);
  if (isRateLimited) {
    const ttl = await redis.ttl(rateKey);
    return {
      success: false,
      message: `Please wait ${ttl} seconds before requesting a new code.`,
    };
  }

  // Generate OTP and store in Redis
  const code = generateOTP();
  const otpKey = `${OTP_KEY_PREFIX}${digits}`;
  const attemptsKey = `${OTP_ATTEMPTS_KEY_PREFIX}${digits}`;

  await redis.setex(otpKey, OTP_TTL_SECONDS, code);
  await redis.setex(rateKey, OTP_RATE_LIMIT_SECONDS, '1');
  await redis.del(attemptsKey); // Reset attempts on new OTP

  // Send SMS via Twilio
  try {
    const client = getTwilioClient();
    const { phoneNumber, messagingServiceSid } = env.twilio;

    // Format to E.164 for Twilio
    const toNumber = `+1${digits}`;

    const body = `Your AI-CRM verification code is: ${code}. It expires in 5 minutes.`;

    // Prefer Messaging Service (handles sender selection, compliance)
    let message;
    if (messagingServiceSid) {
      message = await client.messages.create({
        to: toNumber,
        body,
        messagingServiceSid,
      });
    } else if (phoneNumber) {
      message = await client.messages.create({
        to: toNumber,
        body,
        from: phoneNumber,
      });
    } else {
      return { success: false, message: 'No Twilio sender configured.' };
    }

    console.log(`[Twilio] OTP sent to ***${digits.slice(-4)}, SID: ${message.sid}`);

    return {
      success: true,
      message: 'Verification code sent.',
      messageSid: message.sid,
    };
  } catch (error) {
    console.error('[Twilio] Failed to send OTP:', error);

    // Clean up Redis keys on send failure so user can retry
    await redis.del(otpKey, rateKey);

    return {
      success: false,
      message: 'Failed to send verification code. Please try again.',
    };
  }
}

/**
 * Verify an OTP code for a phone number
 * 
 * @param phone - Raw 10-digit US phone number
 * @param code - 6-digit OTP code entered by user
 * @returns Result with success status
 */
export async function verifyOTP(phone: string, code: string): Promise<VerifyOTPResult> {
  const digits = phone.replace(/\D/g, '');
  if (digits.length !== 10) {
    return { success: false, message: 'Invalid phone number.' };
  }

  if (!code || code.length !== OTP_LENGTH) {
    return { success: false, message: 'Invalid verification code.' };
  }

  const otpKey = `${OTP_KEY_PREFIX}${digits}`;
  const attemptsKey = `${OTP_ATTEMPTS_KEY_PREFIX}${digits}`;

  // Check attempt count
  const attempts = await redis.incr(attemptsKey);
  if (attempts === 1) {
    // Set TTL on first attempt (same as OTP TTL)
    await redis.expire(attemptsKey, OTP_TTL_SECONDS);
  }

  if (attempts > MAX_VERIFY_ATTEMPTS) {
    // Too many attempts — invalidate the OTP
    await redis.del(otpKey, attemptsKey);
    return {
      success: false,
      message: 'Too many incorrect attempts. Please request a new code.',
    };
  }

  // Retrieve stored OTP
  const storedCode = await redis.get(otpKey);

  if (!storedCode) {
    return {
      success: false,
      message: 'Verification code expired. Please request a new one.',
    };
  }

  // Constant-time comparison to prevent timing attacks
  const { timingSafeEqual } = require('crypto') as typeof import('crypto');
  const isValid = timingSafeEqual(
    Buffer.from(code.padEnd(OTP_LENGTH, '0')),
    Buffer.from(String(storedCode).padEnd(OTP_LENGTH, '0'))
  );

  if (!isValid) {
    const remaining = MAX_VERIFY_ATTEMPTS - attempts;
    return {
      success: false,
      message: `Incorrect code. ${remaining} attempt${remaining !== 1 ? 's' : ''} remaining.`,
    };
  }

  // OTP verified — clean up
  await redis.del(otpKey, attemptsKey, `${OTP_RATE_KEY_PREFIX}${digits}`);

  return { success: true, message: 'Phone verified successfully.' };
}

// ============================================================================
// General SMS — Send any message via Twilio
// ============================================================================

/**
 * Send a custom SMS message to a phone number.
 * Used by Naily to send appointment reminders, promotions, follow-ups, etc.
 *
 * @param to           - Phone number (10-digit US, or E.164 format)
 * @param body         - The message text to send (max 1600 chars for SMS)
 * @param fromOverride - Optional E.164 phone to send from instead of the default
 */
export async function sendSMS(to: string, body: string, fromOverride?: string): Promise<SendSMSResult> {
  // Normalize phone to E.164
  const digits = to.replace(/\D/g, '');
  let e164: string;

  if (digits.length === 10) {
    e164 = `+1${digits}`;
  } else if (digits.length === 11 && digits.startsWith('1')) {
    e164 = `+${digits}`;
  } else if (to.startsWith('+')) {
    e164 = to;
  } else {
    return { success: false, message: 'Invalid phone number format.' };
  }

  // Validate body
  if (!body || body.trim().length === 0) {
    return { success: false, message: 'Message body cannot be empty.' };
  }

  if (body.length > 1600) {
    return { success: false, message: 'Message exceeds 1600 character limit.' };
  }

  try {
    const client = getTwilioClient();
    const { phoneNumber, messagingServiceSid } = env.twilio;

    let message;
    if (fromOverride) {
      message = await client.messages.create({
        to: e164,
        body: body.trim(),
        from: fromOverride,
      });
    } else if (messagingServiceSid) {
      message = await client.messages.create({
        to: e164,
        body: body.trim(),
        messagingServiceSid,
      });
    } else if (phoneNumber) {
      message = await client.messages.create({
        to: e164,
        body: body.trim(),
        from: phoneNumber,
      });
    } else {
      return { success: false, message: 'No Twilio sender configured.' };
    }

    console.log(`[Twilio] SMS sent to ***${digits.slice(-4)}, SID: ${message.sid}`);

    return {
      success: true,
      message: 'Message sent successfully.',
      messageSid: message.sid,
    };
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    console.error('[Twilio] SMS send failed:', errMsg);
    return {
      success: false,
      message: `Failed to send message: ${errMsg}`,
    };
  }
}
