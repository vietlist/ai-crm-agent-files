# API Integration Reference — External Services

This document is the single source of truth for how AI-CRM calls business-backend and ads-marketing to execute actions approved by the owner.

---

## Service Map

| Service | Base URL | Port | Auth |
|---------|----------|------|------|
| **business-backend** | `https://salon-admin-api.vietlist.com` | 5000 | JWT Bearer Token + `x-user-id` header |
| **ads-marketing** | `https://socials.vietlist.com` | 2670 | Session cookies (SSO flow) or admin session |

---

## Business-Backend API

### Authentication

```typescript
const BACKEND_BASE_URL = 'https://salon-admin-api.vietlist.com';

const headers = {
  'Authorization': `Bearer ${accessToken}`,  // JWT token
  'x-user-id': String(userId),               // from JWT payload
  'Content-Type': 'application/json',
};
```

Token validation uses `validateBearerToken` middleware. Supports VietList JWT tokens. Token payload includes: `user_id`, `business_ids`, `role` (business/technician/admin).

### Endpoints AI-CRM Needs

#### 1. Create Appointment (Walk-In Booking)

**Used by**: Walk-In Advisor (Plan 16) — when owner clicks "Book with Sophia"

```
POST /api/v1/businesses/:businessId/appointments
```

```json
{
  "business_id": 26,
  "customer_id": 12345,
  "scheduled_date": "2026-02-21",
  "start_time": "14:00:00",
  "end_time": "15:00:00",
  "payment_method": "cash",
  "pay_at_venue": true,
  "notes": "Walk-in booked by Naily",
  "participants": [
    {
      "user_id": 12345,
      "guest_name": "Sarah Kim",
      "guest_phone": "+11234567890",
      "services": [
        {
          "service_id": 1,
          "technician_id": 5,
          "amount": 65.00,
          "service_start_time": "14:00:00",
          "service_end_time": "15:00:00"
        }
      ]
    }
  ]
}
```

**Alternative (no auth needed)**:
```
POST /api/v1/user/appointments/create-cash
```
Same body — designed for cash payments without payment gateway. Could be simpler for walk-in bookings.

#### 2. Update Appointment Status

**Used by**: No-Show Recovery (Plan 4) — when flagging a no-show

```
PUT /api/v1/businesses/:businessId/appointments/:appointmentId
```

```json
{
  "status": "no_show"
}
```

Also:
```
PATCH /api/v1/businesses/:businessId/appointments/:appointmentId/cancel
```

#### 3. Create Review Reply

**Used by**: Review Reply (Plan 2) — when owner approves a drafted reply

```
POST /api/v1/reviews/:reviewId/replies
```

```json
{
  "content": "We really appreciate you sharing this. June works hard to make every set perfect...",
  "user_id": 12345
}
```

**Update/Delete**:
```
PUT /api/v1/user/replies/:replyId
DELETE /api/v1/user/replies/:replyId
```

**For Google Business reviews specifically**:
```
POST /api/v1/google-business/locations/:locationId/reviews/:reviewId/reply
PUT /api/v1/google-business/locations/:locationId/reviews/:reviewId/reply
DELETE /api/v1/google-business/locations/:locationId/reviews/:reviewId/reply
```

#### 4. Create Coupon

**Used by**: Coupon Manager (Plan 5) — when Opus proposes a new coupon and owner approves

```
POST /api/v1/businesses/:businessId/coupons
```

```json
{
  "business_id": 26,
  "name": "Valentine's Glow",
  "code": "VGLOW25",
  "description": "15% off gel services for Valentine's Day",
  "usage_limit": 50,
  "discount_type": "percentage",
  "discount_value": 15.00,
  "status": "active",
  "valid_from": "2026-02-14",
  "valid_to": "2026-02-21",
  "applicable_services": [1, 2, 3]
}
```

#### 5. Update/Deactivate Coupon

**Used by**: Coupon Manager (Plan 5) — deactivate expired coupons, extend coupons

```
PUT /api/v1/businesses/:businessId/coupons/:couponId
```

```json
{
  "business_id": 26,
  "status": "inactive"
}
```

Or to extend:
```json
{
  "business_id": 26,
  "valid_to": "2026-03-01"
}
```

#### 6. Add/Update Customer

**Used by**: No-Show Recovery (Plan 4) — tag client risk score

```
POST /api/v1/businesses/:businessId/customers/add-user
```

```json
{
  "user_id": 12345,
  "customer_type": "registered",
  "notes": "No-show on Feb 21 — first time",
  "tags": ["no_show_risk"]
}
```

---

## Ads-Marketing API

### Authentication Challenge

ads-marketing uses **session cookies**, not API keys. For service-to-service calls from AI-CRM, there are two options:

**Option A (Recommended)**: Use the SSO flow to get a session, then use that session cookie for subsequent API calls:
```
GET /api/auth/sso?token={ssoToken}&platform=ai-crm
```
This returns a `ads_session` cookie that can be used for dashboard endpoints.

**Option B**: Use admin session for admin-level endpoints:
```
POST /api/admin/auth/login
```
Returns `ads_admin_session` cookie.

**Note**: For v1, marketing actions can be informational only (Naily proposes, owner acts manually in ads-marketing dashboard). API integration can be added in v2 once an API key auth mechanism or service account is implemented in ads-marketing.

### Endpoints AI-CRM Would Call

#### 1. Create/Schedule Social Post

**Used by**: Marketing Advisor (Plan 15) — when owner approves a social post

```
POST /api/dashboard/updates
```

```json
{
  "businessId": 26,
  "content": "Your nails deserve the Valentine's treatment 💅",
  "platforms": ["instagram", "tiktok"],
  "scheduledAt": "2026-02-22T11:00:00Z",
  "mediaUrls": []
}
```

**Admin alternative**:
```
POST /api/admin/social-posting/manual-posts
```

#### 2. Generate Blog Post

**Used by**: Marketing Advisor (Plan 15) — when owner requests a blog

```
POST /api/admin/blog/generate
```

```json
{
  "keywords": "valentine nail art ideas gel manicure",
  "customTitle": "10 Valentine's Day Nail Art Ideas You'll Love",
  "targetAudience": "women 25-45",
  "language": "en"
}
```

#### 3. Post Google Business Review Reply

**Used by**: Review Reply (Plan 2) — for Google Business reviews specifically

```
POST /api/google-business/reviews
```

This endpoint processes new reviews and auto-replies with AI. For manual replies that Naily drafted:
```
POST /api/google-business/locations/:locationId/reviews/:reviewId/reply (on business-backend)
```

#### 4. Create AI Campaign

**Used by**: Marketing Advisor (Plan 15) — when owner approves a campaign proposal

```
POST /api/admin/social-posting/ai-campaigns
```

```json
{
  "name": "Valentine's Gel Promo",
  "businessId": 26,
  "goal": "Increase gel service bookings for Valentine's week",
  "platforms": ["instagram", "tiktok"],
  "duration": 7,
  "startDate": "2026-02-14"
}
```

Then generate content:
```
POST /api/admin/social-posting/ai-campaigns/:campaignId/generate
```

#### 5. Create Content Calendar Entry

**Used by**: Marketing Advisor (Plan 15) — scheduling future content

```
POST /api/dashboard/content-calendar
```

---

## Implementation: `lib/(atoms)/api-clients/`

Create two thin API client modules:

### `business-backend-client.ts`

```typescript
const BASE_URL = process.env.BUSINESS_BACKEND_URL || 'https://salon-admin-api.vietlist.com';

interface BBClientConfig {
  accessToken: string;
  userId: number;
}

export function createBusinessBackendClient(config: BBClientConfig) {
  const headers = {
    'Authorization': `Bearer ${config.accessToken}`,
    'x-user-id': String(config.userId),
    'Content-Type': 'application/json',
  };

  return {
    async createAppointment(businessId: number, body: any) {
      const res = await fetch(`${BASE_URL}/api/v1/businesses/${businessId}/appointments`, {
        method: 'POST', headers, body: JSON.stringify(body),
      });
      return res.json();
    },

    async updateAppointment(businessId: number, appointmentId: number, body: any) {
      const res = await fetch(`${BASE_URL}/api/v1/businesses/${businessId}/appointments/${appointmentId}`, {
        method: 'PUT', headers, body: JSON.stringify(body),
      });
      return res.json();
    },

    async createReviewReply(reviewId: number, content: string, userId: number) {
      const res = await fetch(`${BASE_URL}/api/v1/reviews/${reviewId}/replies`, {
        method: 'POST', headers, body: JSON.stringify({ content, user_id: userId }),
      });
      return res.json();
    },

    async createCoupon(businessId: number, body: any) {
      const res = await fetch(`${BASE_URL}/api/v1/businesses/${businessId}/coupons`, {
        method: 'POST', headers, body: JSON.stringify({ business_id: businessId, ...body }),
      });
      return res.json();
    },

    async updateCoupon(businessId: number, couponId: number, body: any) {
      const res = await fetch(`${BASE_URL}/api/v1/businesses/${businessId}/coupons/${couponId}`, {
        method: 'PUT', headers, body: JSON.stringify({ business_id: businessId, ...body }),
      });
      return res.json();
    },

    async addCustomerTag(businessId: number, userId: number, tags: string[], notes?: string) {
      const res = await fetch(`${BASE_URL}/api/v1/businesses/${businessId}/customers/add-user`, {
        method: 'POST', headers, body: JSON.stringify({ user_id: userId, tags, notes }),
      });
      return res.json();
    },
  };
}
```

### `ads-marketing-client.ts`

```typescript
const BASE_URL = process.env.ADS_MARKETING_URL || 'https://socials.vietlist.com';

// NOTE: ads-marketing uses session cookies, not API keys.
// For v1, marketing actions are informational only.
// For v2, implement SSO flow to get session cookie:
//   GET /api/auth/sso?token={ssoToken}&platform=ai-crm

export function createAdsMarketingClient(sessionCookie?: string) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(sessionCookie ? { 'Cookie': `ads_session=${sessionCookie}` } : {}),
  };

  return {
    async createSocialPost(body: {
      businessId: number;
      content: string;
      platforms: string[];
      scheduledAt?: string;
    }) {
      const res = await fetch(`${BASE_URL}/api/dashboard/updates`, {
        method: 'POST', headers, body: JSON.stringify(body),
      });
      return res.json();
    },

    async generateBlog(body: {
      keywords: string;
      customTitle?: string;
      targetAudience?: string;
      language?: string;
    }) {
      const res = await fetch(`${BASE_URL}/api/admin/blog/generate`, {
        method: 'POST', headers, body: JSON.stringify(body),
      });
      return res.json();
    },

    async createAiCampaign(body: {
      name: string;
      businessId: number;
      goal: string;
      platforms: string[];
      duration: number;
      startDate: string;
    }) {
      const res = await fetch(`${BASE_URL}/api/admin/social-posting/ai-campaigns`, {
        method: 'POST', headers, body: JSON.stringify(body),
      });
      return res.json();
    },
  };
}
```

---

## Existing Patterns in AI-CRM

AI-CRM already has infrastructure for calling business-backend:

1. **API Agent** (`lib/(molecules)/agents/api-agent.ts`): A full LLM-driven API agent that calls business-backend. Has `BACKEND_BASE_URL = 'https://salon-admin-api.vietlist.com'` hardcoded. Uses `call_api` tool pattern with JWT auth.

2. **Token Utils** (`lib/(molecules)/agents/token-utils.ts`): JWT token management — decode, expiry check, refresh. Uses `BACKEND_BASE_URL` for refresh endpoint.

3. **Coupon Executor** (`lib/(molecules)/intelligence/decision/coupon-executor.ts`): Already has business-backend calls **commented out** with `process.env.BUSINESS_BACKEND_URL`. Deactivate + extend coupon calls are ready to uncomment.

4. **Review Reply Route** (`app/api/intelligence/tasks/review-reply/route.ts`): Has business-backend review reply POST **commented out**. Ready to uncomment.

**Pattern**: All execution handlers follow the same approach — the business-backend call is written but commented out, with a console.log fallback. To activate execution, just:
1. Set the `BUSINESS_BACKEND_URL` env var
2. Set auth credentials (JWT token or service account)
3. Uncomment the fetch calls

## Environment Variables Needed in AI-CRM

Add to `.env`:

```bash
# Business Backend API
BUSINESS_BACKEND_URL=https://salon-admin-api.vietlist.com
BUSINESS_BACKEND_ACCESS_TOKEN=<JWT token for service account>
BUSINESS_BACKEND_USER_ID=<service account user ID>

# Ads Marketing API (v2 — when SSO integration is built)
ADS_MARKETING_URL=https://socials.vietlist.com
# ADS_MARKETING_SSO_TOKEN=<SSO token for AI-CRM service account>
```

**Note**: The `BUSINESS_BACKEND_ACCESS_TOKEN` needs to be a valid JWT that has access to the target business. This may require creating a "Naily service account" user in business-backend with appropriate permissions. The existing `api-agent.ts` already authenticates via JWT Bearer tokens — the same pattern should be used for decision engine executors.

---

## Which Plans Use Which Endpoints

| Plan | business-backend Endpoint | ads-marketing Endpoint |
|------|--------------------------|----------------------|
| **2. Review Reply** | `POST /reviews/:id/replies` | `POST /google-business/reviews` (for GBP) |
| **4. No-Show Recovery** | `PUT /appointments/:id` (flag no-show) | — |
| **5. Coupon Manager** | `POST /coupons` (create new), `PUT /coupons/:id` (deactivate/extend) | — |
| **15. Marketing** | — | `POST /dashboard/updates`, `POST /admin/blog/generate`, `POST /admin/social-posting/ai-campaigns` |
| **16. Walk-In** | `POST /appointments` (book walk-in) | — |
| **1. Gap Recovery** | — (SMS via Twilio directly) | — |
| **3. Warm Rebook** | — (SMS via Twilio directly) | — |
| **6. Tech Outreach** | — (SMS via Twilio directly) | — |

---

## SMS: Already Handled in AI-CRM

AI-CRM has its own Twilio integration:
- **Sender**: `lib/(atoms)/sms/twilio.ts` → `sendSMS(to, body)`
- **API endpoint**: `app/api/sms/send/route.ts`
- No need to call business-backend for SMS. AI-CRM sends directly via Twilio.
