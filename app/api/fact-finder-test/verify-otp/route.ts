import { NextRequest } from 'next/server';
import { createShellBusiness } from '@/lib/(atoms)/api-clients/shell-business-client';
import { generateMagicLink } from '@/lib/(atoms)/api-clients/magic-link-client';
import { sendSMS } from '@/lib/(atoms)/sms/twilio';
import { db } from '@/lib/(atoms)/db/prisma';

const BUSINESS_BACKEND_URL = process.env.BUSINESS_BACKEND_URL || 'http://localhost:9000';
const LOG = '[FactFinderVerifyOTP]';

interface VerifyOtpRequest {
  phoneNumber: string;
  otp: string;
  flow: 'signup' | 'login';
  conversationId: string;
  ownerName?: string;
}

function stripPhone(raw: string): string {
  return raw.replace(/^\+1/, '').replace(/\D/g, '');
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as VerifyOtpRequest;
    const phone = stripPhone(body.phoneNumber ?? '');
    const otp = (body.otp ?? '').trim();
    const flow = body.flow || 'signup';

    if (!phone || phone.length < 10) {
      return Response.json({ success: false, error: 'Valid phone number is required' }, { status: 400 });
    }
    if (!otp || otp.length < 4) {
      return Response.json({ success: false, error: 'OTP code is required' }, { status: 400 });
    }
    if (!body.conversationId) {
      return Response.json({ success: false, error: 'conversationId is required' }, { status: 400 });
    }

    // 1) Verify OTP via business-backend
    const verifyEndpoint = flow === 'login'
      ? '/api/v1/vietlist/auth/business/login/validate-otp'
      : '/api/v1/vietlist/auth/business/signup/verify-otp';

    const verifyRes = await fetch(`${BUSINESS_BACKEND_URL}${verifyEndpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phoneNumber: phone, otp }),
      signal: AbortSignal.timeout(15_000),
    });

    const verifyData = await verifyRes.json();

    if (!verifyRes.ok || !verifyData.success) {
      console.warn(`${LOG} OTP verification failed for ***${phone.slice(-4)}:`, verifyData);
      return Response.json({
        success: false,
        error: verifyData.message || 'Invalid OTP code. Please try again.',
      }, { status: 400 });
    }

    console.log(`${LOG} OTP verified for ***${phone.slice(-4)} (flow: ${flow})`);

    // For signup flow: complete step1 to create the account
    let vietlistUserId: number | undefined;

    if (flow === 'signup' && verifyData.data?.signupToken) {
      const completeRes = await fetch(
        `${BUSINESS_BACKEND_URL}/api/v1/vietlist/auth/business/signup/complete-step1`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            signupToken: verifyData.data.signupToken,
            firstName: body.ownerName?.split(/\s+/)[0] || 'Owner',
            lastName: body.ownerName?.split(/\s+/).slice(1).join(' ') || '',
          }),
          signal: AbortSignal.timeout(15_000),
        },
      );
      const completeData = await completeRes.json();
      if (completeRes.ok && completeData.success) {
        vietlistUserId = completeData.data?.user?.id;
        console.log(`${LOG} Signup completed for ***${phone.slice(-4)}, userId=${vietlistUserId}`);
      }
    } else if (flow === 'login') {
      vietlistUserId = verifyData.data?.user?.id;
    }

    // 2) Create shell business (idempotent — reuses if exists)
    const shellResult = await createShellBusiness(`+1${phone}`, { name: body.ownerName });
    let businessId: number | undefined;

    if (shellResult.success) {
      businessId = shellResult.businessId;
      vietlistUserId = vietlistUserId || shellResult.vietlistUserId;
      console.log(`${LOG} Shell business: bizId=${businessId} userId=${vietlistUserId}`);
    } else {
      console.warn(`${LOG} Shell business failed: ${shellResult.message}`);
    }

    // 3) Generate magic link
    let magicLink: string | undefined;

    if (vietlistUserId) {
      const linkResult = await generateMagicLink(vietlistUserId);
      if (linkResult.success && linkResult.magicLink) {
        magicLink = linkResult.magicLink;
        console.log(`${LOG} Magic link generated for userId=${vietlistUserId}`);

        // 4) Send magic link via SMS
        try {
          const fromPhone = process.env.NAILY_OUTREACH_PHONE || process.env.TWILIO_PHONE_NUMBER;
          if (fromPhone) {
            const smsText = `Your Naily dashboard is ready. Log in here: ${magicLink}`;
            await sendSMS(`+1${phone}`, smsText, fromPhone);
            console.log(`${LOG} Magic link SMS sent to ***${phone.slice(-4)}`);
          }
        } catch (smsErr: unknown) {
          const smsMsg = smsErr instanceof Error ? smsErr.message : String(smsErr);
          console.warn(`${LOG} Magic link SMS failed (non-fatal): ${smsMsg}`);
        }

        // 5) Persist magic link message to conversation
        try {
          await db.message.create({
            data: {
              conversationId: body.conversationId,
              role: 'assistant',
              content: `Magic link generated and sent via SMS.`,
              metadata: {
                type: 'magic_link',
                trigger: 'otp_verified',
                magicLink,
                businessId,
                vietlistUserId,
              },
            },
          });
        } catch {
          // non-fatal
        }
      } else {
        console.warn(`${LOG} Magic link generation failed: ${linkResult.message}`);
      }
    }

    // 6) Update user lifecycle if we have a conversation
    try {
      const conversation = await db.conversation.findFirst({
        where: { id: body.conversationId },
        select: { userId: true },
      });
      if (conversation?.userId) {
        await db.user.update({
          where: { id: conversation.userId },
          data: {
            lifecycleStage: 'experience_accepted',
            phone: `+1${phone}`,
          },
        });
      }
    } catch {
      // non-fatal
    }

    return Response.json({
      success: true,
      verified: true,
      businessId,
      vietlistUserId,
      magicLink,
      intent: magicLink
        ? {
            type: 'login_redirect',
            url: magicLink,
            message: 'Your salon dashboard is ready. Click below to log in.',
          }
        : {
            type: 'login_redirect',
            url: 'https://salon.vietlist.com',
            message: 'Your trial is set up. Log in to get started.',
          },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`${LOG} Error:`, msg);
    return Response.json({ success: false, error: 'Internal server error' }, { status: 500 });
  }
}
