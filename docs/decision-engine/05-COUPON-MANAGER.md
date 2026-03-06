# Plan 5: Coupon Expiring -> PROMOTE_OR_DEACTIVATE

> **Phase**: 2 (PARALLEL with Plans 1-4, 6)
> **File**: `lib/(molecules)/intelligence/decision/coupon-manager.ts`
> **Depends on**: Plan 0 (shared infra) -- `client-finder`, `guardrails`, `message-drafter`, `fingerprint`, `types`

---

## Context

The scanner (`naily-tasks.ts -> scanExpiringCoupons()`) finds active coupons where `valid_to` is within 7 days of today. It also catches already-expired coupons that are still in `active` status.

This plan: classify the coupon situation, then either suggest deactivation (expired), promotion to clients (underused), or extension (popular and expiring).

## Scanner Data Available

From `NailyTask.data` when `type === 'coupon_expiring'`:

```typescript
{
  couponId: number;
  code: string;
}
```

Additional from `NailyTask`:
- `title`: `Coupon "Gel Coupon" (2IY7SI57) expires in 6 day(s)` or `Coupon "X" has expired`
- `details`: includes discount info, usage count, usage limit, expiry date

## Decision Flow: `planCouponAction(task, businessId)`

### Step 1: Fetch full coupon details

```typescript
const coupon = await readonlyQuery('coupon', 'findFirst', {
  where: { id: task.data.couponId },
  select: {
    id: true, name: true, code: true, status: true,
    discount_type: true, discount_value: true,
    usage_count: true, usage_limit: true,
    valid_from: true, valid_to: true,
  },
}, businessId);

if (!coupon) return null;

const now = new Date();
const validTo = new Date(coupon.valid_to);
const daysUntilExpiry = Math.ceil((validTo.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
const usagePct = coupon.usage_limit ? Math.round((coupon.usage_count / coupon.usage_limit) * 100) : null;
```

### Step 2: Classify situation (DETERMINISTIC -- no LLM)

```typescript
type CouponSituation = 'EXPIRED' | 'UNDERUSED' | 'POPULAR_EXPIRING' | 'NORMAL_EXPIRING';

function classifyCoupon(daysUntilExpiry: number, usagePct: number | null): CouponSituation {
  if (daysUntilExpiry <= 0) return 'EXPIRED';
  if (usagePct !== null && usagePct < 30) return 'UNDERUSED';
  if (usagePct !== null && usagePct >= 70) return 'POPULAR_EXPIRING';
  return 'NORMAL_EXPIRING';
}
```

| Situation | Condition | Action |
|-----------|-----------|--------|
| `EXPIRED` | `valid_to` has passed | Suggest deactivation |
| `UNDERUSED` | < 30% of usage limit used, still active | Find clients to promote it to |
| `POPULAR_EXPIRING` | >= 70% used, expiring in <= 7 days | Suggest extending or renewing |
| `NORMAL_EXPIRING` | 30-70% used, expiring normally | Low-priority info: "heads up, expiring soon" |

### Step 3: Build actions based on situation

#### EXPIRED -> Suggest deactivation

```typescript
actions.push({
  id: generateActionId(),
  actionType: 'DEACTIVATE_COUPON',
  status: 'proposed',
  label: 'Deactivate expired coupon',
  metadata: { couponId: coupon.id, code: coupon.code },
});
```

#### UNDERUSED -> Find promo targets + draft SMS

```typescript
// Find clients who had appointments in last 60 days but haven't used this coupon
const recentClients = await findAndScoreClients({
  businessId,
  minDaysSinceVisit: 0,
  maxDaysSinceVisit: 60,
  excludeRecentBookings: false,
  limit: 10,
});

// Apply guardrails
const eligible = [];
for (const client of recentClients) {
  const canSend = await canSendSMS(client.userId, businessId);
  if (canSend.allowed) eligible.push(client);
}

// Draft promo SMS for each
for (const client of eligible) {
  const smsText = await draftMessage({
    messageType: 'coupon_promo_sms',
    language: client.language,
    businessName: business.name,
    recipientFirstName: client.name.split(' ')[0],
    couponCode: coupon.code,
    couponDiscount: coupon.discount_type === 'percentage' 
      ? `${coupon.discount_value}%` 
      : `$${coupon.discount_value}`,
    couponExpiry: validTo.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
    techName: client.lastTechId ? techNameMap.get(client.lastTechId) : undefined,
  });
  
  actions.push({
    id: generateActionId(),
    actionType: 'PROMOTE_COUPON_SMS',
    status: 'proposed',
    label: `Text ${client.name.split(' ')[0]}`,
    draftContent: smsText,
    recipients: [{ userId: client.userId, name: client.name, phone: client.phone, language: client.language }],
    metadata: { couponId: coupon.id, code: coupon.code },
  });
}
```

**SMS tone for coupon promotion:**
- Casual, not salesy
- Mention the specific discount
- Include the code
- Mention expiry naturally: "just a heads up, your code expires Friday"
- If client has a preferred tech: "and [tech] has openings this week"

#### POPULAR_EXPIRING -> Suggest extension

```typescript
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
```

#### NORMAL_EXPIRING -> Info only

```typescript
actions.push({
  id: generateActionId(),
  actionType: 'ACKNOWLEDGE',
  status: 'proposed',
  label: 'Acknowledge',
  metadata: { couponId: coupon.id },
});
```

### Step 4: Build ActionPlan

```typescript
return {
  taskId: task.id,
  taskType: 'coupon_expiring',
  fingerprint,
  actions,
  context: {
    couponName: coupon.name,
    code: coupon.code,
    discount: `${coupon.discount_type === 'percentage' ? coupon.discount_value + '%' : '$' + coupon.discount_value}`,
    usageCount: coupon.usage_count,
    usageLimit: coupon.usage_limit,
    usagePct,
    daysUntilExpiry,
    situation,
  },
  createdAt: new Date().toISOString(),
  expiresAt: validTo.toISOString(),
};
```

### Step 5: Execution

**For `DEACTIVATE_COUPON`:**
- Call business-backend API: `PATCH {BUSINESS_BACKEND_URL}/api/coupons/{id}` with `{ status: 'inactive' }`
- Naily NEVER deactivates without owner approval

**For `PROMOTE_COUPON_SMS`:**
- Send SMS via `sendSMS()`
- Set rate limit
- Log result

**For `EXTEND_COUPON`:**
- Call business-backend API to update `valid_to` (needs owner to pick new date)
- Or show link to coupon management in the business dashboard

**Important boundary**: Naily suggests and drafts. Naily never activates, extends, or modifies coupons without explicit owner approval via the business-backend API.

## Frontend Card Layout

### UNDERUSED coupon
```
+--------------------------------------------------------------+
| COUPON                                             MEDIUM    |
| Coupon "Gel Coupon" (2IY7SI57) expires in 6 days            |
|                                                              |
| v Expanded:                                                  |
| 20% off -- used 2 of 20 times (10%). Underperforming.       |
| Naily found 4 clients to promote this to:                    |
|                                                              |
| 1. Sarah K. -- "Hey Sarah, heads up -- your 20% off..."     |
|    [Send]  [Skip]                                            |
|                                                              |
| 2. Mike T. -- "Mike, just a reminder your code 2IY7..."      |
|    [Send]  [Skip]                                            |
|                                                              |
| [Send All]  [Dismiss]                                        |
+--------------------------------------------------------------+
```

### EXPIRED coupon
```
+--------------------------------------------------------------+
| COUPON                                               LOW     |
| Coupon "Summer Special" (SUMR20) has expired                 |
|                                                              |
| v Expanded:                                                  |
| Expired 2 days ago. Used 15 of 20 times (75%).              |
|                                                              |
| [Deactivate]  [Dismiss]                                      |
+--------------------------------------------------------------+
```

## TODO Checklist

- [ ] Create `decision/coupon-manager.ts` with `planCouponAction()`
- [ ] Implement `classifyCoupon()` rule function
- [ ] Add `coupon_promo_sms` template to message drafter
- [ ] Create execution handler for `DEACTIVATE_COUPON` (business-backend API)
- [ ] Create execution handler for `PROMOTE_COUPON_SMS`
- [ ] Create execution handler for `EXTEND_COUPON` (business-backend API)
- [ ] Confirm business-backend coupon update API exists
- [ ] Update `TaskCard.tsx` to show situation-specific coupon controls
- [ ] Test: expired coupon with zero usage -> deactivate card
- [ ] Test: underused coupon -> client promo list with drafts
