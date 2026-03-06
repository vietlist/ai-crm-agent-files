/**
 * Decision Engine — Pricing Optimizer Planner
 *
 * Analyses PricingInsight data from the scanner and builds an ActionPlan
 * with concrete UPDATE_SERVICE_PRICE actions the owner can approve.
 *
 * Each actionable insight (heavy_discounting, overpriced, underpriced,
 * zero_bookings_high_price) gets a proposed price change.
 * Strong performers get an ACKNOWLEDGE action (no change needed).
 */

import type { NailyTask } from '../naily-tasks';
import type { ActionPlan, ProposedAction } from './types';

const LOG = '[PricingPlanner]';

interface PricingInsight {
  serviceId: number;
  serviceName: string;
  listedPrice: number;
  realPrice: number;
  avgBookedPrice: number;
  bookingCount: number;
  discountRate: number;
  revenuePerHour: number;
  duration: number;
  issue: string;
}

function suggestNewPrice(insight: PricingInsight): number | null {
  switch (insight.issue) {
    case 'heavy_discounting':
      return Math.round(insight.avgBookedPrice + 5);
    case 'zero_bookings_high_price':
      return Math.round(insight.realPrice * 0.8);
    case 'overpriced':
      return Math.round(insight.realPrice * 0.85);
    case 'underpriced':
      return Math.round(insight.realPrice * 1.1);
    default:
      return null;
  }
}

function actionLabel(insight: PricingInsight, newPrice: number): string {
  const labels: Record<string, string> = {
    heavy_discounting: `Lower real price to $${newPrice} (was $${insight.realPrice}, avg paid $${insight.avgBookedPrice})`,
    zero_bookings_high_price: `Drop real price to $${newPrice} intro price (was $${insight.realPrice}, 0 bookings)`,
    overpriced: `Reduce real price to $${newPrice} for 2 weeks (was $${insight.realPrice}, ${insight.bookingCount} bookings)`,
    underpriced: `Raise real price to $${newPrice} (was $${insight.realPrice}, ${insight.bookingCount} bookings at full price)`,
  };
  return labels[insight.issue] || `Adjust ${insight.serviceName}`;
}

export async function planPricingOptimizer(
  task: NailyTask,
  businessId: number,
): Promise<ActionPlan | null> {
  const insights: PricingInsight[] = (task.data?.insights as PricingInsight[]) || [];
  if (insights.length === 0) {
    console.log(`${LOG} No pricing insights — skipping`);
    return null;
  }

  const actions: ProposedAction[] = [];
  const ts = Date.now();

  for (const insight of insights) {
    const newPrice = suggestNewPrice(insight);

    if (newPrice !== null && newPrice !== insight.realPrice) {
      actions.push({
        id: `action_${ts}_price_${insight.serviceId}`,
        actionType: 'UPDATE_SERVICE_PRICE',
        status: 'proposed',
        label: actionLabel(insight, newPrice),
        metadata: {
          serviceId: insight.serviceId,
          serviceName: insight.serviceName,
          currentRealPrice: insight.realPrice,
          currentAdvertisedPrice: insight.listedPrice,
          suggestedRealPrice: newPrice,
          issue: insight.issue,
          bookingCount: insight.bookingCount,
          avgBookedPrice: insight.avgBookedPrice,
          discountRate: insight.discountRate,
          businessId,
        },
      });
    } else {
      actions.push({
        id: `action_${ts}_ack_${insight.serviceId}`,
        actionType: 'ACKNOWLEDGE',
        status: 'proposed',
        label: `${insight.serviceName} — $${insight.realPrice}, ${insight.bookingCount} bookings, $${insight.revenuePerHour}/hr. Well priced!`,
      });
    }
  }

  if (actions.length === 0) {
    return null;
  }

  console.log(`${LOG} Built plan with ${actions.length} action(s) for business ${businessId}`);

  return {
    taskId: task.id,
    taskType: task.type,
    fingerprint: '',
    actions,
    context: {
      details: task.details,
      data: task.data,
    },
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  };
}
