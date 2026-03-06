/**
 * Decision Engine — Shared Action Dispatcher
 *
 * Routes a ProposedAction to its executor based on actionType.
 * Used by both the manual-approval API route and the auto-execute cron.
 */

import type { ProposedAction, ActionResult } from './types';
import { executeGapSMS } from './gap-recovery';
import { executeRebookSMS } from './warm-rebook-executor';
import { executeTechOutreachSMS } from './tech-outreach';
import { executeNoShowCheckinSMS, executeFlagNoShow } from './no-show-recovery';
import {
  executeDeactivateCoupon,
  executeCouponPromoSMS,
  executeExtendCoupon,
  executeCreateCoupon,
} from './coupon-executor';
import {
  executeSocialPost,
  executeBlogPost,
  executePromoCampaign,
  executeReviewSolicitation,
} from './marketing-executor';
import { executeUpdateServicePrice } from './pricing-executor';
import { initiateVideoSMS } from '@/lib/(molecules)/intelligence/video-sms-orchestrator';
import { assignTechnician } from '@/lib/(atoms)/api-clients/walkin-api-client';

export async function routeExecution(
  action: ProposedAction,
  businessId: number
): Promise<ActionResult> {
  switch (action.actionType) {
    case 'SEND_GAP_SMS': {
      const result = await executeGapSMS(action, businessId);
      return {
        actionId: action.id,
        success: result.success,
        message: result.message,
        externalId: result.messageSid,
        executedAt: new Date().toISOString(),
      };
    }

    case 'SEND_REBOOK_SMS': {
      const result = await executeRebookSMS(action, businessId);
      return {
        actionId: action.id,
        success: result.success,
        message: result.message,
        externalId: result.messageSid,
        executedAt: new Date().toISOString(),
      };
    }

    case 'SEND_NOSHOW_CHECKIN_SMS': {
      const result = await executeNoShowCheckinSMS(action, businessId);
      return {
        actionId: action.id,
        success: result.success,
        message: result.message,
        externalId: result.messageSid,
        executedAt: new Date().toISOString(),
      };
    }

    case 'FLAG_NOSHOW': {
      const result = await executeFlagNoShow(action, businessId);
      return {
        actionId: action.id,
        success: result.success,
        message: result.message,
        executedAt: new Date().toISOString(),
      };
    }

    case 'SEND_TECH_OUTREACH_SMS': {
      const result = await executeTechOutreachSMS(action, businessId);
      return {
        actionId: action.id,
        success: result.success,
        message: result.message,
        externalId: result.messageSid,
        executedAt: new Date().toISOString(),
      };
    }

    case 'DEACTIVATE_COUPON': {
      const result = await executeDeactivateCoupon(action, businessId);
      return {
        actionId: action.id,
        success: result.success,
        message: result.message,
        executedAt: new Date().toISOString(),
      };
    }

    case 'PROMOTE_COUPON_SMS': {
      const result = await executeCouponPromoSMS(action, businessId);
      return {
        actionId: action.id,
        success: result.success,
        message: result.message,
        externalId: result.messageSid,
        executedAt: new Date().toISOString(),
      };
    }

    case 'EXTEND_COUPON': {
      const result = await executeExtendCoupon(action, businessId);
      return {
        actionId: action.id,
        success: result.success,
        message: result.message,
        executedAt: new Date().toISOString(),
      };
    }

    case 'PROPOSE_NEW_COUPON': {
      const result = await executeCreateCoupon(action, businessId);
      return {
        actionId: action.id,
        success: result.success,
        message: result.message,
        externalId: result.couponId ? String(result.couponId) : undefined,
        executedAt: new Date().toISOString(),
      };
    }

    case 'SEND_GAP_VIDEO_SMS':
    case 'SEND_WELCOME_VIDEO_SMS':
    case 'SEND_BIRTHDAY_VIDEO_SMS':
    case 'SEND_NOSHOW_VIDEO_SMS':
    case 'SEND_PROMO_VIDEO_SMS': {
      const taskId = (action.metadata?.taskId as string) || undefined;
      const fingerprint = (action.metadata?.fingerprint as string) || undefined;
      const result = await initiateVideoSMS([action], businessId, taskId, fingerprint);
      return {
        actionId: action.id,
        success: result.success,
        message: result.message,
        externalId: result.batchId,
        executedAt: new Date().toISOString(),
      };
    }

    case 'REQUEST_SOCIAL_POST': {
      const result = await executeSocialPost(action, businessId);
      return {
        actionId: action.id,
        success: result.success,
        message: result.message,
        externalId: result.jobId,
        executedAt: new Date().toISOString(),
      };
    }

    case 'REQUEST_BLOG_POST': {
      const result = await executeBlogPost(action, businessId);
      return {
        actionId: action.id,
        success: result.success,
        message: result.message,
        executedAt: new Date().toISOString(),
      };
    }

    case 'PROPOSE_PROMO_CAMPAIGN': {
      const result = await executePromoCampaign(action, businessId);
      return {
        actionId: action.id,
        success: result.success,
        message: result.message,
        externalId: result.jobId,
        executedAt: new Date().toISOString(),
      };
    }

    case 'REQUEST_REVIEW_SOLICITATION': {
      const result = await executeReviewSolicitation(action, businessId);
      return {
        actionId: action.id,
        success: result.success,
        message: result.message,
        externalId: result.jobId,
        executedAt: new Date().toISOString(),
      };
    }

    case 'UPDATE_SERVICE_PRICE': {
      const result = await executeUpdateServicePrice(action, businessId);
      return {
        actionId: action.id,
        success: result.success,
        message: result.message,
        externalId: result.serviceId ? String(result.serviceId) : undefined,
        executedAt: new Date().toISOString(),
      };
    }

    case 'ASSIGN_WALKIN_TECH': {
      const meta = action.metadata || {};
      const result = await assignTechnician({
        businessId,
        technicianId: meta.technicianId as number,
        customerPhone: meta.customerPhone as string,
        customerName: meta.customerName as string | undefined,
        serviceIds: meta.serviceIds as number[],
        scheduledDate: meta.scheduledDate as string | undefined,
        startTime: meta.startTime as string | undefined,
        isSpecialRequest: meta.isSpecialRequest as boolean | undefined,
        checkinLogId: meta.checkinLogId as number | undefined,
      });
      return {
        actionId: action.id,
        success: result.success,
        message: result.message,
        externalId: result.appointment ? String(result.appointment.id) : undefined,
        executedAt: new Date().toISOString(),
      };
    }

    case 'START_SERVICE':
    case 'CREATE_WALKIN_BOOKING': {
      return {
        actionId: action.id,
        success: true,
        message: `Action "${action.actionType}" acknowledged — handled by frontend.`,
        executedAt: new Date().toISOString(),
      };
    }

    default:
      return {
        actionId: action.id,
        success: false,
        message: `Execution handler for "${action.actionType}" not yet implemented.`,
        executedAt: new Date().toISOString(),
      };
  }
}
