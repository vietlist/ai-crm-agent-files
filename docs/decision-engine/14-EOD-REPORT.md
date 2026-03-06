# Plan 8: End-of-Day Report (`eod_report`)

## Overview

A rich end-of-day summary with revenue breakdown, per-tech earnings, service mix, and tomorrow's outlook. The owner opens Naily after closing and gets "here's how today went, here's what tomorrow looks like, here are 3 things to do."

**Task type**: `eod_report`
**Urgency**: `info`
**LLM usage**: Llama (pattern extraction) + Opus (strategic summary)
**No Sonnet needed** — this is an internal report, not customer-facing content.

---

## Prerequisites (must complete BEFORE building this plan)

### 1. Add `sales_material` to `ALLOWED_MODELS`

**File**: `lib/businessDb.ts`

Add `'sales_material'` to the `ALLOWED_MODELS` Set (around line 122-149).
Add `sales_material: 'business_id'` to the `getBusinessIdField` mapping function.

The `sales_material` model contains:
- `total_amount`, `net_revenue`, `commission_amount`, `supply_cost_amount`
- `payment_status`, `payment_method`, `payment_type`
- `technician_id`, `staff_member`
- `services_summary`, `scheduled_date`, `month_year`
- `is_refunded`, `refund_amount`

All indexed by `business_id` + `scheduled_date`.

### 2. Add `coupon_usage` to `ALLOWED_MODELS` (if not already)

`coupon_usage` contains `usage_date`, `discount_amount`, `order_amount` — needed for coupon redemption summary.

Already in `ALLOWED_MODELS`? Check and add if missing.

---

## Scanner: `scanEODReport()`

**File to modify**: `lib/(molecules)/intelligence/naily-tasks.ts`

### When it triggers

The scanner should detect that it's after 5 PM (or within 1 hour of business closing time from `operating_hours`). If it's before that, don't generate an EOD task.

```typescript
function isEODTime(operatingHours: any): boolean {
  const now = new Date();
  const currentHour = now.getHours();
  // Simple: trigger after 5 PM
  // Better: parse operating_hours JSON to get actual closing time
  // and trigger within 1 hour before close
  return currentHour >= 17;
}
```

### Queries to run (all deterministic, parallel)

```typescript
async function scanEODReport(businessId: number, todayStr: string): Promise<EODData | null> {
  // Check if it's EOD time first
  const business = await readonlyQuery('new_business', 'findFirst', {
    where: {},
    select: { operating_hours: true },
  }, businessId);
  
  if (!isEODTime(business?.operating_hours)) return null;

  const [
    completedAppts,
    cancelledAppts,
    noShowAppts,
    salesData,
    salesByTech,
    topServices,
    newReviews,
    walkIns,
    couponRedemptions,
    tomorrowAppts,
    tomorrowTechBlocks,
    activeTechs,
  ] = await Promise.all([
    // 1. Completed appointments today
    readonlyQuery('appointment', 'findMany', {
      where: {
        scheduled_date: { gte: `${todayStr}T00:00:00Z`, lt: `${todayStr}T23:59:59Z` },
        status: 'completed',
      },
      select: { id: true, total_amount: true, customer_id: true },
    }, businessId),

    // 2. Cancelled appointments today
    readonlyQuery('appointment', 'findMany', {
      where: {
        scheduled_date: { gte: `${todayStr}T00:00:00Z`, lt: `${todayStr}T23:59:59Z` },
        status: 'cancelled',
      },
      select: { id: true, total_amount: true },
    }, businessId),

    // 3. No-shows today
    readonlyQuery('appointment', 'findMany', {
      where: {
        scheduled_date: { gte: `${todayStr}T00:00:00Z`, lt: `${todayStr}T23:59:59Z` },
        status: 'no_show',
      },
      select: { id: true, total_amount: true },
    }, businessId),

    // 4. Revenue summary from sales_material
    readonlyQuery('sales_material', 'findMany', {
      where: {
        scheduled_date: { gte: `${todayStr}T00:00:00Z`, lt: `${todayStr}T23:59:59Z` },
        payment_status: 'paid',
      },
      select: {
        total_amount: true,
        net_revenue: true,
        commission_amount: true,
        supply_cost_amount: true,
        discount_amount: true,
      },
    }, businessId),

    // 5. Revenue by technician
    readonlyQuery('sales_material', 'findMany', {
      where: {
        scheduled_date: { gte: `${todayStr}T00:00:00Z`, lt: `${todayStr}T23:59:59Z` },
        payment_status: 'paid',
      },
      select: {
        technician_id: true,
        staff_member: true,
        total_amount: true,
        net_revenue: true,
      },
    }, businessId),

    // 6. Top services today (from appointment_service with completed status)
    readonlyQuery('appointment_service', 'groupBy', {
      by: ['service_id'],
      where: {
        status: 'completed',
        appointment: {
          scheduled_date: { gte: `${todayStr}T00:00:00Z`, lt: `${todayStr}T23:59:59Z` },
          business_id: businessId,
        },
      },
      _count: { id: true },
      orderBy: { _count: { id: 'desc' } },
      take: 5,
    }, businessId),

    // 7. New reviews today
    readonlyQuery('business_review', 'findMany', {
      where: {
        created_at: { gte: `${todayStr}T00:00:00Z`, lt: `${todayStr}T23:59:59Z` },
      },
      select: { id: true, rating: true, content: true },
    }, businessId),

    // 8. Walk-ins today
    readonlyQuery('qr_checkin_log', 'findMany', {
      where: {
        checked_in_at: { gte: `${todayStr}T00:00:00Z`, lt: `${todayStr}T23:59:59Z` },
        checkin_type: 'walkin',
      },
      select: { id: true },
    }, businessId),

    // 9. Coupon redemptions today
    readonlyQuery('coupon_usage', 'findMany', {
      where: {
        usage_date: { gte: `${todayStr}T00:00:00Z`, lt: `${todayStr}T23:59:59Z` },
      },
      select: { discount_amount: true, order_amount: true },
    }, businessId),

    // 10. Tomorrow's appointments
    (() => {
      const tomorrow = new Date(todayStr);
      tomorrow.setDate(tomorrow.getDate() + 1);
      const tomorrowStr = tomorrow.toISOString().split('T')[0];
      return readonlyQuery('appointment', 'findMany', {
        where: {
          scheduled_date: { gte: `${tomorrowStr}T00:00:00Z`, lt: `${tomorrowStr}T23:59:59Z` },
          status: { in: ['confirmed', 'pending'] },
        },
        select: { id: true, start_time: true, end_time: true, total_amount: true, customer_id: true },
      }, businessId);
    })(),

    // 11. Tomorrow's tech blocks
    (() => {
      const tomorrow = new Date(todayStr);
      tomorrow.setDate(tomorrow.getDate() + 1);
      const tomorrowStr = tomorrow.toISOString().split('T')[0];
      return readonlyQuery('technician_block_time', 'findMany', {
        where: {
          start_date: { lte: `${tomorrowStr}T23:59:59Z` },
          end_date: { gte: `${tomorrowStr}T00:00:00Z` },
        },
        select: { technician_id: true, title: true, start_time: true, end_time: true, is_all_day: true },
      }, businessId);
    })(),

    // 12. Active technicians
    readonlyQuery('technician', 'findMany', {
      where: { status: 'active' },
      select: { id: true, full_name: true },
    }, businessId),
  ]);

  // Aggregate the raw data into structured EODData
  return aggregateEODData({
    completedAppts, cancelledAppts, noShowAppts,
    salesData, salesByTech, topServices,
    newReviews, walkIns, couponRedemptions,
    tomorrowAppts, tomorrowTechBlocks, activeTechs,
    todayStr,
  });
}
```

### Raw data type

```typescript
interface EODData {
  // Today
  completedCount: number;
  cancelledCount: number;
  noShowCount: number;
  walkInCount: number;
  totalRevenue: number;
  netRevenue: number;
  totalCommissions: number;
  totalSupplyCost: number;
  totalDiscounts: number;
  lostRevenue: number;  // no-shows + cancelled total_amount

  // Per-tech
  techEarnings: Array<{
    techId: number;
    techName: string;
    appointmentCount: number;
    totalAmount: number;
    netRevenue: number;
  }>;

  // Top services
  topServices: Array<{
    serviceId: number;
    count: number;
  }>;

  // Reviews
  newReviewCount: number;
  avgNewRating: number;

  // Coupons
  couponRedemptionCount: number;
  totalDiscountGiven: number;

  // Tomorrow
  tomorrowBookingCount: number;
  tomorrowBookingsByHour: Record<string, number>;
  tomorrowTechBlocks: Array<{ techId: number; title: string; allDay: boolean }>;
  tomorrowRisks: string[];  // programmatically detected risk strings

  // Meta
  todayStr: string;
  dayOfWeek: string;
}
```

### Formatting into NailyTask

The scanner returns `EODData`. The formatter creates a `NailyTask` with `type: 'eod_report'`.

```typescript
// In formatAllTasks():
if (data.eod) {
  tasks.push({
    id: `task_${taskId++}`,
    type: 'eod_report',
    title: `End-of-Day Report — ${data.eod.dayOfWeek}, ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`,
    urgency: 'info',
    details: buildEODDetails(data.eod), // structured summary string
    suggestedAction: 'Acknowledge',
    data: data.eod as any,
  });
}
```

---

## Decision Engine: `planEODReport()`

**New file**: `lib/(molecules)/intelligence/decision/eod-report.ts`

### Flow

```
1. PROGRAM: Receive EODData from scanner
2. PROGRAM: Calculate comparisons (today vs day-of-week average)
3. LLAMA:   Extract patterns: "Revenue was 14% below Tuesday average, main drag was 2 no-shows"
4. OPUS:    Strategic reasoning: why today was good/bad, what to do about tomorrow
5. PROGRAM: Assemble ActionPlan with structured metrics + reasoning + 3 suggested actions
```

### Day-of-week average calculation

To compare today's revenue against the average, query the last 4 weeks of the same day of week:

```typescript
// Get last 4 same-weekday dates
const sameDayDates = getLast4SameWeekdayDates(todayStr);
// Query sales_material for each
// Average them → that's the "typical Tuesday" baseline
```

### Llama prompt (pattern extraction)

```
Given today's salon performance data, extract key patterns:
1. Was revenue above or below the day-of-week average? By what %?
2. What was the main positive driver today?
3. What was the main negative drag today?
4. Any notable pattern in the tech earnings?

Today's data: {JSON.stringify(eodData)}
Day-of-week average revenue: ${avgRevenue}

Return ONLY valid JSON:
{
  "revenueVsAvg": "+12%" or "-14%",
  "mainPositive": "...",
  "mainNegative": "...",
  "techPattern": "..." or null
}
```

### Opus prompt (strategic summary)

```
You are Naily, the AI salon receptionist. You're writing the end-of-day summary for the owner.

TODAY'S PERFORMANCE:
{structured metrics from scanner}

PATTERNS (from analysis):
{Llama's extraction}

TOMORROW'S OUTLOOK:
{tomorrowBookingCount} confirmed bookings
{tomorrowRisks.join('\n')}

Tell me:
1. A 2-3 sentence summary of how today went (conversational, specific, reference actual numbers)
2. One key win to celebrate
3. One thing to watch for tomorrow
4. 3 specific action suggestions for tomorrow (each one sentence)

Return ONLY valid JSON:
{
  "summary": "...",
  "keyWin": "...",
  "watchItem": "...",
  "suggestedActions": ["...", "...", "..."]
}
```

### ActionPlan output

```typescript
const plan: ActionPlan = {
  taskId: task.id,
  taskType: 'eod_report',
  fingerprint,
  actions: [
    {
      id: `action_${Date.now()}_ack`,
      actionType: 'ACKNOWLEDGE',
      status: 'proposed',
      label: 'Acknowledge',
    },
    // If Opus suggests gap recovery for tomorrow:
    {
      id: `action_${Date.now()}_gap`,
      actionType: 'ACKNOWLEDGE', // info-only — links to gap recovery
      status: 'proposed',
      label: 'Run Gap Recovery for Tomorrow',
      metadata: { linkToTask: 'schedule_gap' },
    },
  ],
  context: {
    // Structured metrics (for frontend table rendering)
    completedCount: eod.completedCount,
    cancelledCount: eod.cancelledCount,
    noShowCount: eod.noShowCount,
    walkInCount: eod.walkInCount,
    totalRevenue: eod.totalRevenue,
    netRevenue: eod.netRevenue,
    lostRevenue: eod.lostRevenue,
    techEarnings: eod.techEarnings,
    topServices: eod.topServices,
    newReviewCount: eod.newReviewCount,
    avgNewRating: eod.avgNewRating,
    couponRedemptionCount: eod.couponRedemptionCount,
    totalDiscountGiven: eod.totalDiscountGiven,
    tomorrowBookingCount: eod.tomorrowBookingCount,
    tomorrowRisks: eod.tomorrowRisks,
    
    // Opus reasoning
    reasoning: opusResult.summary,
    keyWin: opusResult.keyWin,
    watchItem: opusResult.watchItem,
    suggestedActions: opusResult.suggestedActions,
  },
  createdAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString(),
};
```

---

## Frontend: EOD Report Card

**File to modify**: `components/intelligence/TaskCard.tsx`

This card is WIDER than normal task cards. It uses a structured table layout.

```
┌──────────────────────────────────────────────────────────┐
│ 📊 End-of-Day Report — Tuesday, Feb 21                  │
│                                                          │
│ TODAY'S NUMBERS                                          │
│ ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━  │
│ Completed: 14 ($2,340)  │ Cancelled: 2 ($85 lost)       │
│ No-shows:  1 ($65 lost) │ Walk-ins:  3 ($195)           │
│ Reviews:   2 (avg 4.5★) │ Coupons:   4 ($120 off)      │
│                                                          │
│ NET REVENUE: $2,340 (vs Tue avg $2,580 → -9%)           │
│                                                          │
│ TOP EARNERS                  TOP SERVICES                │
│ 1. Sophia — $890 (6 appts)  1. Gel Manicure (8)         │
│ 2. Alex   — $720 (5 appts)  2. Pedicure (4)             │
│ 3. June   — $530 (4 appts)  3. Acrylic Fill (3)         │
│                                                          │
│ 💬 Naily's take:                                        │
│ "Slightly below your Tuesday average..."                 │
│                                                          │
│ TOMORROW'S OUTLOOK                                       │
│ 18 bookings | 3 techs on duty                            │
│ ⚠️ 2:00-4:00 PM — only Alex (3 bookings)                │
│                                                          │
│ SUGGESTED ACTIONS                                        │
│ 1. Fill tomorrow's 2-4 PM gap     → [Run Gap Recovery]  │
│ 2. Reply to 2 new reviews         → [Go to Reviews]     │
│ 3. Text 5 rebook candidates       → [Go to Rebooks]     │
│                                                          │
│ [Acknowledge]                                            │
└──────────────────────────────────────────────────────────┘
```

### New sub-component: `EODReportCard`

Renders the structured `eod_report` context with:
- Metrics grid (2-column layout)
- Revenue comparison bar (green if above avg, red if below)
- Tech earnings ranked list
- Top services ranked list
- Naily reasoning section (Opus output)
- Tomorrow's risks highlighted
- Suggested actions as clickable links to other task categories

---

## Router + Fingerprint Updates

### Router (`decision/router.ts`)

Add to `PLAN_DISPATCH`:
```typescript
eod_report: planEODReport,
```

Add to `buildEntityId()`:
```typescript
case 'eod_report':
  return `eod:${new Date().toISOString().split('T')[0]}`;
```

### Fingerprint TTL (`decision/fingerprint.ts`)

Add:
```typescript
eod_report: 12 * 60 * 60,  // 12 hours — one per day
```

---

## Files to Create/Modify

| File | Action | What |
|------|--------|------|
| `lib/businessDb.ts` | MODIFY | Add `sales_material` to `ALLOWED_MODELS` + `getBusinessIdField` |
| `lib/(molecules)/intelligence/naily-tasks.ts` | MODIFY | Add `scanEODReport()`, `EODData` type, wire into `runNailyTaskScan()`, add format logic |
| `lib/(molecules)/intelligence/decision/eod-report.ts` | CREATE | `planEODReport()` with Llama extraction + Opus reasoning |
| `lib/(molecules)/intelligence/decision/router.ts` | MODIFY | Add `eod_report` to dispatch table + `buildEntityId()` |
| `lib/(molecules)/intelligence/decision/fingerprint.ts` | MODIFY | Add `eod_report` TTL |
| `lib/(molecules)/intelligence/decision/types.ts` | MODIFY | No new action types needed (uses `ACKNOWLEDGE`) |
| `components/intelligence/TaskCard.tsx` | MODIFY | Add `EODReportCard` sub-component + icon mapping |
| `app/intelligence/page.tsx` | MODIFY | Add `eod_report` to category definitions |

---

## Agent Checklist

1. [ ] Add `sales_material` to `ALLOWED_MODELS` in `lib/businessDb.ts`
2. [ ] Add `sales_material: 'business_id'` to `getBusinessIdField` in `lib/businessDb.ts`
3. [ ] Add `EODData` interface to `naily-tasks.ts`
4. [ ] Implement `scanEODReport()` with all 12 parallel queries
5. [ ] Implement `aggregateEODData()` helper
6. [ ] Implement `isEODTime()` time check
7. [ ] Wire `scanEODReport` into `runNailyTaskScan()` alongside existing 7 scanners
8. [ ] Add `eod_report` formatting to `formatAllTasks()`
9. [ ] Create `decision/eod-report.ts` with `planEODReport()` function
10. [ ] Add Llama pattern extraction call in `planEODReport`
11. [ ] Add Opus strategic summary call in `planEODReport`
12. [ ] Add day-of-week average calculation logic
13. [ ] Update `decision/router.ts` — add `eod_report` to dispatch + entity ID
14. [ ] Update `decision/fingerprint.ts` — add `eod_report` TTL
15. [ ] Add `EODReportCard` sub-component in `TaskCard.tsx`
16. [ ] Add `eod_report` icon + category in `page.tsx`
17. [ ] `npm run build` — verify no type errors
18. [ ] Test: trigger scan after 5 PM, verify EOD card renders with metrics
