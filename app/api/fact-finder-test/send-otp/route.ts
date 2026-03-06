import { NextRequest } from 'next/server';

const BUSINESS_BACKEND_URL = process.env.BUSINESS_BACKEND_URL || 'http://localhost:9000';
const LOG = '[FactFinderOTP]';

interface SendOtpRequest {
  phoneNumber: string;
  conversationId: string;
}

function stripPhone(raw: string): string {
  return raw.replace(/^\+1/, '').replace(/\D/g, '');
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as SendOtpRequest;
    const phone = stripPhone(body.phoneNumber ?? '');
    if (!phone || phone.length < 10) {
      return Response.json({ success: false, error: 'Valid phone number is required' }, { status: 400 });
    }
    if (!body.conversationId) {
      return Response.json({ success: false, error: 'conversationId is required' }, { status: 400 });
    }

    const signupRes = await fetch(`${BUSINESS_BACKEND_URL}/api/v1/vietlist/auth/business/signup/generate-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phoneNumber: phone }),
      signal: AbortSignal.timeout(15_000),
    });

    const signupData = await signupRes.json();

    if (signupRes.ok && signupData.success) {
      console.log(`${LOG} OTP sent (signup) for ***${phone.slice(-4)}`);
      return Response.json({
        success: true,
        phone,
        flow: 'signup',
        message: 'OTP sent to your phone.',
      });
    }

    if (
      signupData.code === 'BUSINESS_SIGNUP_OTP_GENERATION_FAILED' ||
      signupData.message?.includes('already exists')
    ) {
      const loginRes = await fetch(`${BUSINESS_BACKEND_URL}/api/v1/vietlist/auth/business/login/generate-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: phone }),
        signal: AbortSignal.timeout(15_000),
      });

      const loginData = await loginRes.json();

      if (loginRes.ok && loginData.success) {
        console.log(`${LOG} OTP sent (login fallback) for ***${phone.slice(-4)}`);
        return Response.json({
          success: true,
          phone,
          flow: 'login',
          message: 'OTP sent to your phone.',
        });
      }

      console.warn(`${LOG} Login OTP also failed for ***${phone.slice(-4)}:`, loginData);
      return Response.json({
        success: false,
        error: loginData.message || 'Failed to send OTP',
      }, { status: 500 });
    }

    console.warn(`${LOG} OTP send failed for ***${phone.slice(-4)}:`, signupData);
    return Response.json({
      success: false,
      error: signupData.message || 'Failed to send OTP',
    }, { status: 500 });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`${LOG} Error:`, msg);
    return Response.json({ success: false, error: 'Internal server error' }, { status: 500 });
  }
}
