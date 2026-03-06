/**
 * Decision Engine — Coupon Manager (Plan 5)
 *
 * When a coupon is expiring or already expired, this module:
 *  1. Fetches full coupon details
 *  2. Classifies the situation (EXPIRED / UNDERUSED / POPULAR_EXPIRING / NORMAL_EXPIRING)
 *  3. Builds actions:
 *     - EXPIRED -> suggest deactivation
 *     - UNDERUSED -> find clients to promote to + draft SMS
 *     - POPULAR_EXPIRING -> suggest extension
 *     - NORMAL_EXPIRING -> acknowledge (info only)
 *  4. Returns an ActionPlan for owner approval
 *
 * All decisions are deterministic — no LLM involved in classification.
 */

import type { NailyTask } from '../naily-tasks';
import type { ActionPlan, ProposedAction } from './types';
import { readonlyQuery } from '@/lib/businessDb';
import { findAndScoreClients } from './client-finder';
import { canSendSMS } from './guardrails';
import { draftMessage } from './message-drafter';
import { enrichContext } from './context-enricher';
import { adviseStrategy } from './strategy-advisor';

// ── Types ───────────────────────────────────────────────────

type CouponSituation = 'EXPIRED' | 'UNDERUSED' | 'POPULAR_EXPIRING' | 'NORMAL_EXPIRING';

// ── Main planner ────────────────────────────────────────────

export async function planCouponAction(
  task: NailyTask,
  businessId: number
): Promise<ActionPlan | null> {
  const { couponId, code } = task.data as { couponId: number; code: string };

  console.log(`[CouponManager] Planning for coupon ${code} (id: ${couponId})`);

  // Step 1 — Fetch full coupon details + service mappings
  const coupon = (await readonlyQuery(
    'coupon',
    'findFirst',
    {
      where: { id: couponId },
      select: {
        id: true,
        name: true,
        code: true,
        status: true,
        discount_type: true,
        discount_value: true,
        usage_count: true,
        usage_limit: true,
        valid_from: true,
        valid_to: true,
        service_mappings: { select: { service_id: true } },
      },
    },
    businessId
  )) as {
    id: number;
    name: string;
    code: string;
    status: string;
    discount_type: string;
    discount_value: number;
    usage_count: number;
    usage_limit: number | null;
    valid_from: string;
    valid_to: string;
    service_mappings: { service_id: number }[];
  } | null;

  if (!coupon) {
    console.log(`[CouponManager] Coupon ${couponId} not found — aborting`);
    return null;
  }

  const oldServiceIds = (coupon.service_mappings || []).map(m => m.service_id);

  const now = new Date();
  const validTo = new Date(coupon.valid_to);
  const daysUntilExpiry = Math.ceil(
    (validTo.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)
  );
  const usagePct =
    coupon.usage_limit
      ? Math.round((coupon.usage_count / coupon.usage_limit) * 100)
      : null;

  // Step 2 — Classify situation (programmatic pre-filter)
  const situation = classifyCoupon(daysUntilExpiry, usagePct);

  console.log(
    `[CouponManager] Coupon "${coupon.name}" (${coupon.code}): situation=${situation}, ` +
    `daysUntilExpiry=${daysUntilExpiry}, usage=${coupon.usage_count}/${coupon.usage_limit ?? '∞'} (${usagePct ?? 'N/A'}%)`
  );

  // Step 2.5 — Enrich context (Llama) + get strategy (Opus)
  const enriched = await enrichContext(task, businessId);
  const strategy = await adviseStrategy(task, enriched, businessId);

  // Opus may override the programmatic classification
  const effectiveApproach = strategy.approach || situation.toLowerCase();

  // Step 3 — Build actions based on situation + strategy
  const actions: ProposedAction[] = [];
  let actionSeq = 0;

  const generateActionId = () => `coupon_${Date.now()}_${actionSeq++}_${couponId}`;

  const discountLabel =
    coupon.discount_type === 'percentage'
      ? `${coupon.discount_value}%`
      : `$${coupon.discount_value}`;

  // Opus approach mapping: deactivate_only, promote_existing, extend, deactivate_create_new, acknowledge
  if (effectiveApproach === 'deactivate_create_new') {
    // Deactivate current + propose new coupon
    actions.push({
      id: generateActionId(),
      actionType: 'DEACTIVATE_COUPON',
      status: 'proposed',
      label: 'Deactivate current coupon',
      metadata: { couponId: coupon.id, code: coupon.code },
    });

    if (strategy.suggestedNextMove) {
      actions.push({
        id: generateActionId(),
        actionType: 'PROPOSE_NEW_COUPON',
        status: 'proposed',
        label: `Create new coupon`,
        draftContent: strategy.suggestedNextMove,
        metadata: {
          reason: strategy.reasoning,
          oldCouponId: coupon.id,
          oldCode: coupon.code,
          oldName: coupon.name,
          oldDiscountType: coupon.discount_type,
          oldDiscountValue: Number(coupon.discount_value),
          oldUsageLimit: coupon.usage_limit ? Number(coupon.usage_limit) : null,
          oldServiceIds: oldServiceIds,
        },
      });
    }
  } else if (situation === 'EXPIRED' || effectiveApproach === 'deactivate_only') {
    actions.push({
      id: generateActionId(),
      actionType: 'DEACTIVATE_COUPON',
      status: 'proposed',
      label: 'Deactivate expired coupon',
      metadata: { couponId: coupon.id, code: coupon.code },
    });

    // Expired but had usage → also propose a fresh replacement
    if (coupon.usage_count > 0) {
      actions.push({
        id: generateActionId(),
        actionType: 'PROPOSE_NEW_COUPON',
        status: 'proposed',
        label: `Create replacement coupon (${discountLabel} off)`,
        draftContent: strategy.suggestedNextMove || `Create a fresh ${discountLabel} coupon to replace the expired "${coupon.code}".`,
        metadata: {
          reason: `"${coupon.code}" had ${coupon.usage_count} use(s) — worth replacing with a fresh code.`,
          oldCouponId: coupon.id,
          oldCode: coupon.code,
          oldName: coupon.name,
          oldDiscountType: coupon.discount_type,
          oldDiscountValue: Number(coupon.discount_value),
          oldUsageLimit: coupon.usage_limit ? Number(coupon.usage_limit) : null,
          oldServiceIds: oldServiceIds,
        },
      });
    }
  } else if (situation === 'UNDERUSED' || effectiveApproach === 'promote_existing') {
    await buildPromoActions(
      actions,
      generateActionId,
      coupon,
      discountLabel,
      validTo,
      businessId,
      enriched,
      strategy
    );

    // If promo found no eligible clients, offer alternatives
    if (actions.length === 0) {
      actions.push({
        id: generateActionId(),
        actionType: 'PROPOSE_NEW_COUPON',
        status: 'proposed',
        label: `Create a better coupon to replace "${coupon.code}"`,
        draftContent: strategy.suggestedNextMove || `Replace underperforming "${coupon.code}" with a more compelling offer.`,
        metadata: {
          reason: `"${coupon.code}" is underused (${coupon.usage_count} uses) and no promo targets found — try a fresh approach.`,
          oldCouponId: coupon.id,
          oldCode: coupon.code,
          oldName: coupon.name,
          oldDiscountType: coupon.discount_type,
          oldDiscountValue: Number(coupon.discount_value),
          oldUsageLimit: coupon.usage_limit ? Number(coupon.usage_limit) : null,
          oldServiceIds: oldServiceIds,
        },
      });
      actions.push({
        id: generateActionId(),
        actionType: 'DEACTIVATE_COUPON',
        status: 'proposed',
        label: `Deactivate "${coupon.code}" instead`,
        metadata: { couponId: coupon.id, code: coupon.code },
      });
    }
  } else if (situation === 'POPULAR_EXPIRING' || effectiveApproach === 'extend') {
    actions.push({
      id: generateActionId(),
      actionType: 'EXTEND_COUPON',
      status: 'proposed',
      label: 'Extend this coupon',
      metadata: {
        couponId: coupon.id,
        code: coupon.code,
        currentExpiry: coupon.valid_to,
        usagePct,
      },
    });
  } else {
    // NORMAL_EXPIRING — offer extend + deactivate options
    actions.push({
      id: generateActionId(),
      actionType: 'EXTEND_COUPON',
      status: 'proposed',
      label: `Extend ${daysUntilExpiry <= 0 ? 'expired' : 'expiring'} coupon by 2 weeks`,
      metadata: {
        couponId: coupon.id,
        code: coupon.code,
        currentExpiry: coupon.valid_to,
        usagePct,
      },
    });
    actions.push({
      id: generateActionId(),
      actionType: 'DEACTIVATE_COUPON',
      status: 'proposed',
      label: 'Deactivate instead',
      metadata: { couponId: coupon.id, code: coupon.code },
    });
  }

  if (actions.length === 0) {
    console.log('[CouponManager] No actions generated — aborting');
    return null;
  }

  // Step 4 — Build ActionPlan
  return {
    taskId: task.id,
    taskType: 'coupon_expiring',
    fingerprint: '',
    actions,
    context: {
      couponName: coupon.name,
      code: coupon.code,
      discount: discountLabel,
      usageCount: coupon.usage_count,
      usageLimit: coupon.usage_limit,
      usagePct,
      daysUntilExpiry,
      situation,
      summary: strategy.summary,
      reasoning: strategy.reasoning,
      keyPoints: strategy.keyPoints,
      suggestedNextMove: strategy.suggestedNextMove,
    },
    createdAt: new Date().toISOString(),
    expiresAt: validTo.toISOString(),
  };
}

// ── Classification (deterministic, no LLM) ──────────────────

export function classifyCoupon(
  daysUntilExpiry: number,
  usagePct: number | null
): CouponSituation {
  if (daysUntilExpiry <= 0) return 'EXPIRED';
  if (usagePct !== null && usagePct < 30) return 'UNDERUSED';
  if (usagePct !== null && usagePct >= 70) return 'POPULAR_EXPIRING';
  return 'NORMAL_EXPIRING';
}

// ── UNDERUSED: find promo targets + draft SMS ───────────────

async function buildPromoActions(
  actions: ProposedAction[],
  generateActionId: () => string,
  coupon: {
    id: number;
    code: string;
    discount_type: string;
    discount_value: number;
    valid_to: string;
  },
  discountLabel: string,
  validTo: Date,
  businessId: number,
  enriched?: import('./context-enricher').EnrichedContext,
  strategy?: import('./strategy-advisor').StrategyAdvice
): Promise<void> {
  const recentClients = await findAndScoreClients({
    businessId,
    minDaysSinceVisit: 0,
    maxDaysSinceVisit: 60,
    excludeRecentBookings: false,
    limit: 10,
  });

  if (recentClients.length === 0) {
    console.log('[CouponManager] No recent clients found for promotion');
    return;
  }

  // Apply guardrails
  const eligible: typeof recentClients = [];
  for (const client of recentClients) {
    const result = await canSendSMS(client.userId, businessId);
    if (result.allowed) {
      eligible.push(client);
    } else {
      console.log(`[CouponManager] Guardrail blocked ${client.name}: ${result.reason}`);
    }
  }

  if (eligible.length === 0) {
    console.log('[CouponManager] All candidates blocked by guardrails');
    return;
  }

  // Get business name and tech name map for SMS drafts
  const [business, technicians] = await Promise.all([
    readonlyQuery('new_business', 'findFirst', {
      where: {},
      select: { name: true },
    }, businessId) as Promise<{ name: string } | null>,
    readonlyQuery('technician', 'findMany', {
      where: { status: 'active' },
      select: { id: true, full_name: true },
    }, businessId) as Promise<{ id: number; full_name: string }[]>,
  ]);

  const businessName = business?.name || 'our salon';
  const techNameMap = new Map(technicians.map((t) => [t.id, t.full_name]));
  const expiryLabel = validTo.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });

  // Draft personalized SMS for each eligible client with enriched context + strategy (parallel)
  const draftResults = await Promise.allSettled(
    eligible.map((client) =>
      draftMessage({
        messageType: 'coupon_promo_sms',
        language: client.language,
        businessName,
        recipientFirstName: client.name.split(' ')[0],
        couponCode: coupon.code,
        couponDiscount: discountLabel,
        couponExpiry: expiryLabel,
        techName: client.lastTechId ? techNameMap.get(client.lastTechId) : undefined,
        enrichedContext: enriched,
        strategyBrief: strategy,
      }).then((text) => ({ client, text }))
    )
  );

  for (const result of draftResults) {
    if (result.status !== 'fulfilled') {
      console.warn(
        '[CouponManager] Draft failed for a client:',
        (result as PromiseRejectedResult).reason
      );
      continue;
    }

    const { client, text } = result.value;
    actions.push({
      id: generateActionId(),
      actionType: 'SEND_PROMO_VIDEO_SMS',
      status: 'proposed',
      label: `Send promo video to ${client.name.split(' ')[0]}`,
      draftContent: text,
      recipients: [
        {
          userId: client.userId,
          name: client.name,
          phone: client.phone,
          score: client.score,
          language: client.language,
        },
      ],
      metadata: {
        couponId: coupon.id,
        code: coupon.code,
        offerText: `${coupon.discount_type === 'percentage' ? coupon.discount_value + '% off' : '$' + coupon.discount_value + ' off'} with code ${coupon.code}`,
        couponCode: coupon.code,
        businessName,
        taskType: 'coupon_expiring',
      },
    });
  }
}
