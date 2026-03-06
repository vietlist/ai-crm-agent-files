/**
 * Decision Engine — Pricing Executor
 *
 * Executes approved UPDATE_SERVICE_PRICE actions by calling the
 * business-backend service API to update the realPrice.
 *
 * Only runs AFTER the owner explicitly approves.
 */

import type { ProposedAction } from './types';
import { updateService } from '@/lib/(atoms)/api-clients/service-api-client';

export interface PriceUpdateResult {
  success: boolean;
  message: string;
  serviceId?: number;
}

export async function executeUpdateServicePrice(
  action: ProposedAction,
  businessId: number,
): Promise<PriceUpdateResult> {
  const meta = (action.metadata || {}) as Record<string, any>;
  const serviceId = meta.serviceId as number;
  const suggestedRealPrice = meta.suggestedRealPrice as number;
  const serviceName = meta.serviceName as string || `Service #${serviceId}`;

  if (!serviceId || !suggestedRealPrice) {
    return {
      success: false,
      message: 'Missing serviceId or suggestedRealPrice in action metadata.',
    };
  }

  const result = await updateService({
    businessId,
    serviceId,
    realPrice: suggestedRealPrice,
  });

  if (result.success) {
    console.log(
      `[PricingExecutor] Updated "${serviceName}" (id: ${serviceId}) ` +
      `real price → $${suggestedRealPrice} for business ${businessId}`
    );
  } else {
    console.error(
      `[PricingExecutor] Failed to update "${serviceName}": ${result.message}`
    );
  }

  return {
    success: result.success,
    serviceId,
    message: result.success
      ? `"${serviceName}" real price updated to $${suggestedRealPrice}.`
      : `Failed to update "${serviceName}": ${result.message}`,
  };
}
