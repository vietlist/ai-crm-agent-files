/**
 * Decision Engine — Coupon Action Executors
 *
 * Handles execution of approved coupon actions:
 *   - DEACTIVATE_COUPON: calls business-backend API to set status=inactive
 *   - PROMOTE_COUPON_SMS: sends promo SMS via business-backend
 *   - EXTEND_COUPON: calls business-backend API to update valid_to
 *   - PROPOSE_NEW_COUPON: calls business-backend API to create a new coupon
 *
 * Important boundary: Naily never modifies coupons without owner approval.
 * These handlers only run AFTER the owner explicitly approves.
 */

import type { ProposedAction } from './types';
import { sendBusinessSMS, type SingleSMSResult } from '@/lib/(atoms)/sms/sms-api-client';
import {
  deactivateCoupon,
  extendCoupon,
  createCoupon,
} from '@/lib/(atoms)/api-clients/coupon-api-client';
import { generateJSON } from '@/lib/(atoms)/ai/bedrock';
import { setRateLimit, incrementDailySMS } from './guardrails';
import { listServices } from '@/lib/(atoms)/api-clients/service-api-client';

// ── DEACTIVATE_COUPON ───────────────────────────────────────

export interface DeactivateCouponResult {
  success: boolean;
  message: string;
}

export async function executeDeactivateCoupon(
  action: ProposedAction,
  businessId: number
): Promise<DeactivateCouponResult> {
  const { couponId, code } = action.metadata as {
    couponId: number;
    code: string;
  };

  if (!couponId) {
    return { success: false, message: 'No couponId found on action metadata.' };
  }

  const result = await deactivateCoupon({ businessId, couponId });

  if (result.success) {
    console.log(`[CouponExecutor] Deactivated coupon ${couponId} (${code}) for business ${businessId}`);
  } else {
    console.error(`[CouponExecutor] Failed to deactivate coupon ${couponId}: ${result.message}`);
  }

  return {
    success: result.success,
    message: result.success
      ? `Coupon "${code}" has been deactivated.`
      : `Failed to deactivate coupon "${code}": ${result.message}`,
  };
}

// ── PROMOTE_COUPON_SMS ──────────────────────────────────────

export async function executeCouponPromoSMS(
  action: ProposedAction,
  businessId: number
): Promise<SingleSMSResult> {
  const recipient = action.recipients?.[0];
  if (!recipient) {
    return { success: false, message: 'No recipient found on action.' };
  }

  if (!recipient.phone) {
    return { success: false, message: 'Recipient has no phone number.' };
  }

  if (!action.draftContent) {
    return { success: false, message: 'No draft SMS content to send.' };
  }

  const result = await sendBusinessSMS(businessId, action.draftContent, recipient.userId);

  if (result.success) {
    await setRateLimit(recipient.userId, 'coupon_promo_sms');
    await setRateLimit(recipient.userId, 'any_sms');
    await incrementDailySMS(businessId);

    console.log(
      `[CouponExecutor] Promo SMS sent to ${recipient.name} (***${recipient.phone.slice(-4)}), SID: ${result.messageSid}`
    );
  } else {
    console.error(
      `[CouponExecutor] Failed to send promo SMS to ${recipient.name}: ${result.message}`
    );
  }

  return result;
}

// ── EXTEND_COUPON ───────────────────────────────────────────

export interface ExtendCouponResult {
  success: boolean;
  message: string;
}

export async function executeExtendCoupon(
  action: ProposedAction,
  businessId: number
): Promise<ExtendCouponResult> {
  const { couponId, code, currentExpiry } = action.metadata as {
    couponId: number;
    code: string;
    currentExpiry: string;
    usagePct: number | null;
  };

  if (!couponId) {
    return { success: false, message: 'No couponId found on action metadata.' };
  }

  const currentDate = new Date(currentExpiry);
  const newDate = new Date(currentDate);
  newDate.setDate(newDate.getDate() + 14);
  const newValidTo = newDate.toISOString().split('T')[0]; // YYYY-MM-DD

  const result = await extendCoupon({ businessId, couponId, newValidTo });

  if (result.success) {
    console.log(`[CouponExecutor] Extended coupon ${couponId} (${code}) to ${result.newValidTo}`);
  } else {
    console.error(`[CouponExecutor] Failed to extend coupon ${couponId}: ${result.message}`);
  }

  return {
    success: result.success,
    message: result.success
      ? `Coupon "${code}" extended to ${result.newValidTo}.`
      : `Failed to extend coupon "${code}": ${result.message}`,
  };
}

// ── PROPOSE_NEW_COUPON (Create) ─────────────────────────────
//
// Hybrid approach:
//   1. Programmatic accumulator — pulls structured fields from the old coupon
//      (discount type, value, usage limit) passed in via metadata.
//   2. AI (Sonnet) — generates only the creative fields: coupon name + description,
//      based on the strategy advisor's natural-language suggestion.
//   3. Assemble — merge AI-generated text + programmatic data into the final
//      API payload, then send.

export interface CreateCouponExecutorResult {
  success: boolean;
  message: string;
  couponId?: number;
  code?: string;
}

interface AICouponCopy {
  name: string;
  description: string;
}

export async function executeCreateCoupon(
  action: ProposedAction,
  businessId: number
): Promise<CreateCouponExecutorResult> {
  const meta = (action.metadata as Record<string, any>) || {};

  // ── 1. Programmatic accumulator: structured fields from old coupon ──
  const discountType: 'fixed' | 'percentage' =
    meta.oldDiscountType === 'fixed' ? 'fixed' : 'percentage';
  const discountValue: number = Number(meta.oldDiscountValue) || 15;
  const usageLimit: number = Number(meta.oldUsageLimit) || 50;
  const daysValid = 14;

  const now = new Date();
  const validFrom = now.toISOString().split('T')[0];
  const validToDate = new Date(now);
  validToDate.setDate(validToDate.getDate() + daysValid);
  const validTo = validToDate.toISOString().split('T')[0];

  let code = generateCouponCode();

  // Always fetch from the service list API — the coupon API validates against the same source
  let applicableServices: number[] = [];
  try {
    const svcResult = await listServices(businessId);
    if (svcResult.success && svcResult.services?.length) {
      applicableServices = svcResult.services.map(s => s.serviceId);
      console.log(`[CouponExecutor] Fetched ${applicableServices.length} active service(s) from API: [${applicableServices.join(', ')}]`);
    } else {
      console.warn(`[CouponExecutor] listServices returned no services for biz ${businessId}`);
    }
  } catch (err: any) {
    console.warn(`[CouponExecutor] Could not fetch services via API: ${err.message}`);
  }

  // ── 2. AI generates creative fields (name + description) ───────────
  const strategyHint = action.draftContent || meta.reason || '';
  const oldName = meta.oldName || '';
  const oldCode = meta.oldCode || '';
  const discountLabel = discountType === 'percentage'
    ? `${discountValue}%`
    : `$${discountValue}`;

  const copy = await generateCouponCopy(
    strategyHint,
    oldName,
    oldCode,
    discountLabel,
    validTo,
  );

  // ── 3. Assemble full payload & send ────────────────────────────────
  let result = await createCoupon({
    businessId,
    name: copy.name,
    code,
    discountType,
    discountValue,
    validFrom,
    validTo,
    description: copy.description,
    usageLimit,
    applicableServices: applicableServices.length > 0 ? applicableServices : undefined,
    metadata: { type: 'naily_generated', reason: meta.reason, oldCouponId: meta.oldCouponId },
  });

  if (!result.success && result.errorCode === 'DUPLICATE_CODE') {
    code = generateCouponCode();
    result = await createCoupon({
      businessId,
      name: copy.name,
      code,
      discountType,
      discountValue,
      validFrom,
      validTo,
      description: copy.description,
      usageLimit,
      applicableServices: applicableServices.length > 0 ? applicableServices : undefined,
      metadata: { type: 'naily_generated', reason: meta.reason, oldCouponId: meta.oldCouponId },
    });
  }

  if (result.success) {
    console.log(`[CouponExecutor] Created coupon "${result.code}" (id: ${result.couponId}) for business ${businessId}`);
  } else {
    console.error(`[CouponExecutor] Failed to create coupon: ${result.message}`);
  }

  return {
    success: result.success,
    couponId: result.couponId,
    code: result.code,
    message: result.success
      ? `New coupon "${result.code}" created and active until ${validTo}.`
      : `Failed to create coupon: ${result.message}`,
  };
}

// ── AI: generate coupon name + description via Sonnet ───────

async function generateCouponCopy(
  strategyHint: string,
  oldName: string,
  oldCode: string,
  discountLabel: string,
  validTo: string,
): Promise<AICouponCopy> {
  const fallback: AICouponCopy = {
    name: `New ${discountLabel} Off Special`,
    description: strategyHint || `Replacement coupon — ${discountLabel} off, valid until ${validTo}.`,
  };

  if (!strategyHint) return fallback;

  try {
    const prompt = `You are naming a new salon coupon. The old coupon was "${oldName}" (code: ${oldCode}).

Strategy context: "${strategyHint}"
Discount: ${discountLabel}
Valid until: ${validTo}

Generate a short, catchy coupon name (max 40 chars) and a 1-sentence customer-facing description (max 120 chars). The name should feel fresh — don't just copy the old name.

Return JSON:
{
  "name": "...",
  "description": "..."
}`;

    const result = await generateJSON<AICouponCopy>(prompt, {
      model: 'sonnet',
      maxTokens: 200,
      temperature: 0.6,
      feature: 'intelligence:coupon-executor',
    });

    if (result.success && result.data?.name && result.data?.description) {
      return {
        name: String(result.data.name).slice(0, 60),
        description: String(result.data.description).slice(0, 200),
      };
    }

    console.warn('[CouponExecutor] Sonnet copy generation failed, using fallback:', result.error);
    return fallback;
  } catch (err: any) {
    console.warn('[CouponExecutor] Sonnet copy generation errored, using fallback:', err.message);
    return fallback;
  }
}

// ── Helpers ─────────────────────────────────────────────────

function generateCouponCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const prefix = 'NAILY';
  let suffix = '';
  for (let i = 0; i < 4; i++) {
    suffix += chars[Math.floor(Math.random() * chars.length)];
  }
  return `${prefix}${suffix}`;
}
