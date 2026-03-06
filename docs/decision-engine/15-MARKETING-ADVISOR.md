# Plan 9: Marketing Advisor (`marketing_opportunity`)

## Overview

Naily reads business data (appointments, reviews, services, coupons, seasonal calendar) and spots marketing opportunities. It proposes actions that execute through **ads-marketing**'s REST API. Naily is the strategist, ads-marketing is the executor.

**Task type**: `marketing_opportunity`
**Urgency**: `medium` (most are opportunities, not emergencies)
**LLM usage**: Llama (trend extraction) + Opus (strategy proposal) + Sonnet (draft captions/copy)

---

## Important Context for Agent

### Three-Service Architecture

| Service | Role |
|---------|------|
| **AI-CRM** (this repo) | Detects opportunities, proposes marketing actions |
| **ads-marketing** | **Owns all marketing execution**: blog generation, social posting (Meta/TikTok/X/YouTube/GBP), content calendars, SEO, AI campaigns. All already built and running. |
| **business-backend** | Owns business data (appointments, reviews, services, coupons) |

**Naily does NOT build marketing features**. It calls ads-marketing's API to trigger them.

### What Naily CAN read (from business-readonly DB)

- `appointment` + `appointment_service` — booking trends, service popularity
- `business_review` — review volume, rating trends
- `business_custom_service` — service catalog, new services, pricing
- `coupon` + `coupon_usage` — coupon performance, redemption rates
- `technician` — staff specialties, popularity
- `new_business` — business profile, social links
- `qr_checkin_log` — walk-in trends

### What Naily CANNOT read (not in `ALLOWED_MODELS`)

- `blogs_table`, `blog_view`, `blog_like` — blog content + engagement
- Social media posts + engagement metrics
- Content calendar entries
- Campaign performance data

**Decision**: For v1, Naily proposes marketing actions based purely on **business data** it can see. It doesn't need blog/social metrics to spot opportunities like "gel services are trending" or "you just hit 100 reviews." Blog/social data access can be added later for smarter recommendations.

---

## Scanner: `scanMarketingOpportunities()`

**File to modify**: `lib/(molecules)/intelligence/naily-tasks.ts`

### When it triggers

Always runs as part of the scan. Returns 0-3 opportunities per scan (cap to avoid overwhelming the task list with marketing suggestions).

### Opportunity Detection Logic (all programmatic)

Each opportunity type has a deterministic detection function:

#### A. Trending Service

```typescript
async function detectTrendingService(businessId: number, todayStr: string): Promise<MarketingOpportunity | null> {
  // Compare last 14 days vs prior 14 days for each service
  const recentDate = new Date(todayStr);
  const midDate = new Date(todayStr);
  midDate.setDate(midDate.getDate() - 14);
  const oldDate = new Date(todayStr);
  oldDate.setDate(oldDate.getDate() - 28);

  const recentCounts = await readonlyQuery('appointment_service', 'groupBy', {
    by: ['service_id'],
    where: {
      appointment: {
        scheduled_date: { gte: midDate.toISOString(), lt: recentDate.toISOString() },
        status: { in: ['completed', 'confirmed'] },
        business_id: businessId,
      },
    },
    _count: { id: true },
  }, businessId);

  const priorCounts = await readonlyQuery('appointment_service', 'groupBy', {
    by: ['service_id'],
    where: {
      appointment: {
        scheduled_date: { gte: oldDate.toISOString(), lt: midDate.toISOString() },
        status: { in: ['completed', 'confirmed'] },
        business_id: businessId,
      },
    },
    _count: { id: true },
  }, businessId);

  // Find services with 20%+ growth AND at least 5 bookings recently
  // Return the top one
  // If growth > 20% and recentCount >= 5 → opportunity
}
```

**Output**:
```typescript
{
  opportunityType: 'trending_service',
  serviceId: 42,
  serviceName: 'Gel Manicure',
  recentBookings: 18,
  priorBookings: 12,
  growthPercent: 50,
}
```

#### B. Review Milestone

```typescript
async function detectReviewMilestone(businessId: number): Promise<MarketingOpportunity | null> {
  const totalReviews = await readonlyQuery('business_review', 'count', {
    where: {},
  }, businessId);

  // Milestones: 25, 50, 100, 200, 500
  const milestones = [25, 50, 100, 200, 500];
  const hit = milestones.find(m => totalReviews >= m && totalReviews < m + 5);
  // +5 buffer so it triggers in the window around the milestone

  if (!hit) return null;
  
  const avgRating = await readonlyQuery('business_review', 'aggregate', {
    _avg: { rating: true },
    where: {},
  }, businessId);

  return {
    opportunityType: 'review_milestone',
    totalReviews,
    milestone: hit,
    avgRating: avgRating._avg?.rating || 0,
  };
}
```

#### C. Seasonal Opportunity

```typescript
function detectSeasonalOpportunity(todayStr: string): MarketingOpportunity | null {
  // Hardcoded seasonal calendar (expandable)
  const SEASONS: Array<{ name: string; date: string; daysBeforeToAlert: number; keywords: string[] }> = [
    { name: "Valentine's Day", date: '02-14', daysBeforeToAlert: 7, keywords: ['valentine', 'love', 'couples', 'romantic'] },
    { name: "Mother's Day", date: '05-11', daysBeforeToAlert: 10, keywords: ['mom', 'mother', 'gift', 'pamper'] },
    { name: "Prom Season", date: '05-01', daysBeforeToAlert: 14, keywords: ['prom', 'formal', 'glam'] },
    { name: "Back to School", date: '08-15', daysBeforeToAlert: 7, keywords: ['school', 'fresh start', 'treat yourself'] },
    { name: "Halloween", date: '10-31', daysBeforeToAlert: 10, keywords: ['halloween', 'spooky', 'themed'] },
    { name: "Thanksgiving", date: '11-27', daysBeforeToAlert: 7, keywords: ['thanksgiving', 'holiday', 'gathering'] },
    { name: "Christmas/Holiday", date: '12-25', daysBeforeToAlert: 14, keywords: ['holiday', 'christmas', 'gift', 'festive'] },
    { name: "New Year's Eve", date: '12-31', daysBeforeToAlert: 7, keywords: ['new year', 'NYE', 'celebrate'] },
  ];

  const today = new Date(todayStr);
  const currentYear = today.getFullYear();

  for (const season of SEASONS) {
    const eventDate = new Date(`${currentYear}-${season.date}`);
    const daysUntil = Math.floor((eventDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
    
    if (daysUntil > 0 && daysUntil <= season.daysBeforeToAlert) {
      return {
        opportunityType: 'seasonal',
        eventName: season.name,
        daysUntil,
        keywords: season.keywords,
      };
    }
  }
  return null;
}
```

#### D. Star Performer Tech

```typescript
async function detectStarPerformer(businessId: number, todayStr: string): Promise<MarketingOpportunity | null> {
  // Find techs with 4.8+ avg rating AND 10+ reviews in last 90 days
  const ninetyDaysAgo = new Date(todayStr);
  ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90);

  const techReviews = await readonlyQuery('business_review', 'groupBy', {
    by: ['technician_id'],
    where: {
      created_at: { gte: ninetyDaysAgo.toISOString() },
      technician_id: { not: null },
    },
    _count: { id: true },
    _avg: { rating: true },
  }, businessId);

  // Find the best tech (highest avg rating with enough reviews)
  const stars = techReviews
    .filter((t: any) => t._count.id >= 10 && t._avg.rating >= 4.8)
    .sort((a: any, b: any) => b._avg.rating - a._avg.rating);

  if (stars.length === 0) return null;

  const top = stars[0];
  const tech = await readonlyQuery('technician', 'findFirst', {
    where: { id: top.technician_id },
    select: { full_name: true },
  }, businessId);

  return {
    opportunityType: 'star_performer',
    techId: top.technician_id,
    techName: tech?.full_name || 'Unknown',
    avgRating: top._avg.rating,
    reviewCount: top._count.id,
  };
}
```

#### E. Slow Period Incoming

```typescript
async function detectSlowPeriod(businessId: number, todayStr: string): Promise<MarketingOpportunity | null> {
  // Compare next 7 days bookings vs the 7-day average from last 4 weeks
  const nextWeekEnd = new Date(todayStr);
  nextWeekEnd.setDate(nextWeekEnd.getDate() + 7);

  const upcomingCount = await readonlyQuery('appointment', 'count', {
    where: {
      scheduled_date: { gte: `${todayStr}T00:00:00Z`, lt: nextWeekEnd.toISOString() },
      status: { in: ['confirmed', 'pending'] },
    },
  }, businessId);

  // Get avg weekly bookings from last 4 weeks
  const fourWeeksAgo = new Date(todayStr);
  fourWeeksAgo.setDate(fourWeeksAgo.getDate() - 28);
  const recentCount = await readonlyQuery('appointment', 'count', {
    where: {
      scheduled_date: { gte: fourWeeksAgo.toISOString(), lt: `${todayStr}T00:00:00Z` },
      status: { in: ['completed', 'confirmed'] },
    },
  }, businessId);

  const weeklyAvg = recentCount / 4;
  const dropPercent = weeklyAvg > 0 ? ((weeklyAvg - upcomingCount) / weeklyAvg) * 100 : 0;

  if (dropPercent < 25) return null; // only flag if 25%+ drop

  return {
    opportunityType: 'slow_period',
    upcomingBookings: upcomingCount,
    weeklyAverage: Math.round(weeklyAvg),
    dropPercent: Math.round(dropPercent),
    periodDays: 7,
  };
}
```

#### F. New Service Launch

```typescript
async function detectNewServiceLaunch(businessId: number, todayStr: string): Promise<MarketingOpportunity | null> {
  const twoWeeksAgo = new Date(todayStr);
  twoWeeksAgo.setDate(twoWeeksAgo.getDate() - 14);

  const newServices = await readonlyQuery('business_custom_service', 'findMany', {
    where: {
      created_at: { gte: twoWeeksAgo.toISOString() },
      is_active: true,
    },
    select: { id: true, name: true, category: true, advertised_price: true },
  }, businessId);

  if (newServices.length === 0) return null;

  // Check if the service has few bookings
  for (const svc of newServices) {
    const bookingCount = await readonlyQuery('appointment_service', 'count', {
      where: { service_id: svc.id },
    }, businessId);

    if (bookingCount < 5) {
      return {
        opportunityType: 'new_service_launch',
        serviceId: svc.id,
        serviceName: svc.name,
        category: svc.category,
        price: svc.advertised_price,
        bookingCount,
      };
    }
  }
  return null;
}
```

### Main scanner function

```typescript
async function scanMarketingOpportunities(businessId: number, todayStr: string): Promise<MarketingOpportunity[]> {
  const results = await Promise.allSettled([
    detectTrendingService(businessId, todayStr),
    detectReviewMilestone(businessId),
    detectSeasonalOpportunity(todayStr),
    detectStarPerformer(businessId, todayStr),
    detectSlowPeriod(businessId, todayStr),
    detectNewServiceLaunch(businessId, todayStr),
  ]);

  const opportunities: MarketingOpportunity[] = [];
  for (const r of results) {
    if (r.status === 'fulfilled' && r.value) {
      opportunities.push(r.value);
    }
  }

  // Cap at 3 per scan to avoid overwhelming the task list
  return opportunities.slice(0, 3);
}
```

---

## Decision Engine: `planMarketingAction()`

**New file**: `lib/(molecules)/intelligence/decision/marketing-advisor.ts`

### Flow

```
1. PROGRAM: Receive MarketingOpportunity from scanner
2. LLAMA:   Analyze the data pattern (why is this opportunity worth acting on?)
3. OPUS:    Propose the marketing play (what to post, where, why, tone)
4. SONNET:  Draft the caption / copy / promo text
5. PROGRAM: Assemble ActionPlan with reasoning + draft content + action buttons
```

### Llama prompt (per opportunity type)

#### trending_service
```
A salon's service bookings data:
Service: {serviceName}
Last 14 days: {recentBookings} bookings
Prior 14 days: {priorBookings} bookings
Growth: {growthPercent}%

Extract:
1. Is this growth from new clients, returning clients, or both?
2. What might be driving it? (season, trend, promotion?)
3. One-sentence insight.

Return JSON: { "clientType": "new|returning|mixed", "possibleDriver": "...", "insight": "..." }
```

#### slow_period
```
A salon's upcoming booking data:
Next 7 days: {upcomingBookings} bookings
Weekly average (last 4 weeks): {weeklyAverage}
Drop: {dropPercent}%

Extract:
1. Is this a seasonal dip or unusual?
2. Which days look weakest?
3. One-sentence insight.

Return JSON: { "dipType": "seasonal|unusual", "weakestDays": [...], "insight": "..." }
```

### Opus prompt (strategy)

```
You are Naily, the AI salon receptionist. You've spotted a marketing opportunity.

OPPORTUNITY: {opportunityType}
DATA: {structured data from scanner}
ANALYSIS: {Llama output}
BUSINESS: {businessName}, {address}
SOCIAL PRESENCE: {facebook? instagram? tiktok?} (from new_business)
TODAY: {todayStr} ({dayOfWeek})

Propose a marketing play:
1. What to create (social post? blog? promo campaign? email blast?)
2. Which platform(s) to target
3. What angle/tone to take
4. Key message (1 sentence)
5. Best timing
6. Why this matters to the owner (2 sentences max)

Return JSON:
{
  "contentType": "social_post|blog_post|promo_campaign|review_solicitation",
  "platforms": ["instagram", "tiktok", ...],
  "angle": "...",
  "keyMessage": "...",
  "bestTiming": "tomorrow 11 AM" or "this weekend",
  "reasoning": "Why this matters...",
  "confidence": "high|medium|low"
}
```

### Sonnet prompt (draft content)

Only called if Opus recommends a social post or campaign. Uses existing `draftMessage()` pattern but with new message types.

New message types to add to `message-drafter.ts`:
- `social_post_caption`
- `promo_announcement`

### Action Types

Add to `types.ts`:

```typescript
| 'REQUEST_SOCIAL_POST'      // Call ads-marketing to create social post
| 'REQUEST_BLOG_POST'        // Call ads-marketing to queue blog article
| 'PROPOSE_PROMO_CAMPAIGN'   // Suggest a campaign — owner reviews details
| 'REQUEST_REVIEW_SOLICITATION' // Text happy recent clients asking for reviews
```

### ActionPlan output

```typescript
const plan: ActionPlan = {
  taskId: task.id,
  taskType: 'marketing_opportunity',
  fingerprint,
  actions: [
    {
      id: `action_${Date.now()}_post`,
      actionType: 'REQUEST_SOCIAL_POST',
      status: 'proposed',
      label: 'Create Instagram Post',
      draftContent: sonnetCaption, // "Your nails deserve the Valentine's treatment 💅"
      metadata: {
        platforms: opusStrategy.platforms,
        contentType: opusStrategy.contentType,
        angle: opusStrategy.angle,
        bestTiming: opusStrategy.bestTiming,
      },
    },
  ],
  context: {
    opportunityType: opportunity.opportunityType,
    reasoning: opusStrategy.reasoning,
    keyMessage: opusStrategy.keyMessage,
    dataSnapshot: opportunity, // raw data for the frontend
    suggestedNextMove: null,
  },
  createdAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString(), // 3 days
};
```

---

## Frontend: Marketing Opportunity Card

**File to modify**: `components/intelligence/TaskCard.tsx`

### Card layout

```
┌──────────────────────────────────────────────────────────┐
│ 📣 Marketing — Gel services trending (+50%)              │
│                                                          │
│ 💬 Naily's take:                                        │
│ "Gel bookings are up 50% in the last 2 weeks, mostly     │
│  new clients. Valentine's Day is 5 days away — this is   │
│  the perfect time to showcase your gel work."             │
│                                                          │
│ 💡 Naily proposes: Instagram + TikTok post               │
│    "Before/after gel gallery with Valentine's theme"      │
│    Best timing: Tomorrow 11 AM                           │
│                                                          │
│ Draft caption:                                           │
│ "Your nails deserve the Valentine's treatment 💅          │
│  Our gel manicures are setting the vibe this season.      │
│  Book your glow today ✨"                                 │
│                                                          │
│ [Create Post]  [Edit Caption]  [Dismiss]                 │
└──────────────────────────────────────────────────────────┘
```

### New sub-component: `MarketingCard`

Renders:
- Opportunity type badge (trending, seasonal, slow period, etc.)
- Growth/change stats with trend indicator
- Naily reasoning (Opus)
- Platform badges (Instagram, TikTok, etc.)
- Draft content with edit capability
- Action buttons: Create Post / Edit / Dismiss

---

## Execution (deferred — needs ads-marketing API)

When the owner clicks "Create Post":
1. AI-CRM calls ads-marketing REST API with:
   - `platform`: "instagram"
   - `caption`: the draft (or edited) text
   - `scheduledAt`: the proposed time
   - `businessId`
2. ads-marketing handles: image generation, scheduling, posting

For now (v1), the "Create Post" button logs the intent and shows a confirmation message: "Post details copied — create it in your marketing dashboard." This gives value immediately while the API integration is built.

---

## Router + Fingerprint Updates

### Router (`decision/router.ts`)

Add to `PLAN_DISPATCH`:
```typescript
marketing_opportunity: planMarketingAction,
```

Add to `buildEntityId()`:
```typescript
case 'marketing_opportunity':
  return `${d.opportunityType}:${d.serviceId || d.milestone || d.eventName || 'general'}`;
```

### Fingerprint TTL (`decision/fingerprint.ts`)

Add:
```typescript
marketing_opportunity: 3 * 24 * 60 * 60,  // 3 days — don't repeat the same suggestion
```

---

## Files to Create/Modify

| File | Action | What |
|------|--------|------|
| `lib/(molecules)/intelligence/naily-tasks.ts` | MODIFY | Add `scanMarketingOpportunities()`, 6 detection functions, `MarketingOpportunity` type, wire into `runNailyTaskScan()`, add format logic |
| `lib/(molecules)/intelligence/decision/marketing-advisor.ts` | CREATE | `planMarketingAction()` with Llama + Opus + Sonnet |
| `lib/(molecules)/intelligence/decision/message-drafter.ts` | MODIFY | Add `social_post_caption` and `promo_announcement` message types |
| `lib/(molecules)/intelligence/decision/router.ts` | MODIFY | Add `marketing_opportunity` to dispatch + `buildEntityId()` |
| `lib/(molecules)/intelligence/decision/fingerprint.ts` | MODIFY | Add `marketing_opportunity` TTL |
| `lib/(molecules)/intelligence/decision/types.ts` | MODIFY | Add `REQUEST_SOCIAL_POST`, `REQUEST_BLOG_POST`, `PROPOSE_PROMO_CAMPAIGN`, `REQUEST_REVIEW_SOLICITATION` action types |
| `components/intelligence/TaskCard.tsx` | MODIFY | Add `MarketingCard` sub-component + icon mapping |
| `app/intelligence/page.tsx` | MODIFY | Add `marketing_opportunity` to category definitions |

---

## Agent Checklist

1. [ ] Add `MarketingOpportunity` type to `naily-tasks.ts`
2. [ ] Implement `detectTrendingService()` 
3. [ ] Implement `detectReviewMilestone()`
4. [ ] Implement `detectSeasonalOpportunity()` with holiday calendar
5. [ ] Implement `detectStarPerformer()`
6. [ ] Implement `detectSlowPeriod()`
7. [ ] Implement `detectNewServiceLaunch()`
8. [ ] Implement `scanMarketingOpportunities()` orchestrator (cap at 3)
9. [ ] Wire `scanMarketingOpportunities` into `runNailyTaskScan()`
10. [ ] Add marketing opportunity formatting to `formatAllTasks()`
11. [ ] Create `decision/marketing-advisor.ts` with `planMarketingAction()`
12. [ ] Add Llama extraction per opportunity type in `planMarketingAction`
13. [ ] Add Opus strategy proposal in `planMarketingAction`
14. [ ] Add Sonnet caption drafting for social posts
15. [ ] Add new message types to `message-drafter.ts`
16. [ ] Add new action types to `types.ts`
17. [ ] Update `decision/router.ts` — add `marketing_opportunity` to dispatch + entity ID
18. [ ] Update `decision/fingerprint.ts` — add `marketing_opportunity` TTL
19. [ ] Add `MarketingCard` sub-component in `TaskCard.tsx`
20. [ ] Add `marketing_opportunity` icon + category in `page.tsx`
21. [ ] `npm run build` — verify no type errors
22. [ ] Test: verify marketing opportunities appear in task list
