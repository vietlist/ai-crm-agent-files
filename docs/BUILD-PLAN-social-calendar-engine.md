# Build Plan: Social Post Generator + Content Calendar Auto-Scheduler

## Overview

**What this does**: Naily autonomously detects when a business needs social media content, picks the best services and promo codes based on multiple constraints, creates a 2-week content calendar via the ads-marketing API, and shows the owner what was picked — they can dismiss but don't need to approve.

**Key difference from other decision engine actions**: This is **auto-approved / autonomous**. The decision engine's normal flow is "propose → wait for owner approval → execute". The social calendar engine skips the approval gate — it fires on detection, executes immediately, and surfaces a notification card so the owner knows what happened and can dismiss or override.

---

## Architecture

### New Files

| File | Purpose |
|------|---------|
| `lib/(molecules)/intelligence/social-calendar-engine.ts` | Core engine — service/coupon selection, API calls, polling |
| `app/api/intelligence/social-calendar/route.ts` | API endpoint to trigger manually (like blog-engine) |

### Files to Modify

| File | What to do |
|------|-----------|
| `lib/(molecules)/intelligence/naily-tasks.ts` | Add `social_calendar` scanner type, detection logic, formatter |
| `lib/(molecules)/intelligence/decision/types.ts` | Add `REQUEST_CONTENT_CALENDAR` action type |
| `lib/(molecules)/intelligence/decision/marketing-advisor.ts` | Wire calendar creation into strategy execution |
| `app/intelligence/page.tsx` | Add scanner button + category config |
| `components/intelligence/TaskCard.tsx` | Add icon mapping |
| `.env` | Add `S2S_JWT_SECRET` and `ADS_MARKETING_S2S_URL` |

---

## External API Reference (ads-marketing, port 2860)

### Base URL

```
ADS_MARKETING_S2S_URL=http://localhost:2860
```

### Authentication — S2S JWT

```typescript
const S2S_JWT_SECRET = process.env.S2S_JWT_SECRET;
// Value: 's2s-Quod-Erat-Demonstrandum-384-bit-secret-key'

const token = jwt.sign(
  { sub: 'smart-salon-backend' },
  S2S_JWT_SECRET,
  { algorithm: 'HS256', expiresIn: '1h' }
);

// Send as:
// Authorization: Bearer <token>
```

### Endpoint 1: Create Content Calendar + Start Generation

```
POST /api/s2s/content-calendar
```

```json
{
  "businessId": 123,
  "platform": "smart_salon",
  "selectedServiceIds": [1, 2, 3],
  "selectedCouponIds": [10, 11],
  "selectedHolidayIds": [5, 6],
  "postingDays": ["monday", "wednesday", "friday"],
  "postsPerDay": 1,
  "slotPostingTimes": ["09:00", "13:00", "17:00"]
}
```

| Field | Type | Required | Default | Rules |
|-------|------|----------|---------|-------|
| `businessId` | number | Yes | — | Must exist in DB |
| `platform` | string | Yes | — | `"smart_salon"` always for us |
| `selectedServiceIds` | number[] | Yes* | `[]` | At least one of services or coupons required |
| `selectedCouponIds` | number[] | Yes* | `[]` | At least one of services or coupons required |
| `selectedHolidayIds` | number[] | No | `[]` | |
| `postingDays` | string[] | No | `["monday","wednesday","friday"]` | Max 3 days |
| `postsPerDay` | number | No | `1` | 1, 2, or 3 |
| `slotPostingTimes` | string[] | No | `["09:00","13:00","17:00"]` | Exactly 3, HH:MM 24h, unique |

**Success (200)**:
```json
{
  "success": true,
  "data": {
    "calendarId": 42,
    "planStartDate": "2026-02-23",
    "planEndDate": "2026-03-08",
    "postsCount": 6,
    "aiGeneration": {
      "started": true,
      "status": "running",
      "estimatedMinutes": 5,
      "error": null
    }
  }
}
```

**Error codes**: 400 (validation), 401 (auth), 409 (generation already running), 500 (server).

### Endpoint 2: List Calendars

```
GET /api/s2s/content-calendar?businessId=123&platform=smart_salon
```

Optional: `weekOf=2026-03-01` to filter by date range.

### Endpoint 3: Check Status

```
GET /api/s2s/content-calendar/status?businessId=123&platform=smart_salon
```

Optional: `calendarId=42` or `weekOf=2026-03-01`.

**Key response fields**:

| Field | What it tells you |
|-------|-------------------|
| `hasActiveCalendar` | Does a calendar exist? |
| `calendar.aiGenerationStatus` | `"idle"` / `"running"` / `"completed"` / `"failed"` |
| `calendar.postsGenerated` / `postsFailed` / `postsPending` | Real-time progress |
| `canCreateNew` | **Check this BEFORE calling POST.** `false` = generation in progress |
| `reason` | Human-readable explanation when `canCreateNew` is false |

### Recommended Flow

```
1. GET /status  →  check canCreateNew === true
2. POST /content-calendar  →  get calendarId back
3. Poll GET /status?calendarId=42  every 15-30 seconds
4. When aiGenerationStatus === "completed"  →  done
```

---

## Core Engine: `social-calendar-engine.ts`

### Imports & Constants

```typescript
import jwt from 'jsonwebtoken';
import { readonlyQuery } from '@/lib/businessDb';

const ADS_MARKETING_URL = process.env.ADS_MARKETING_S2S_URL || 'http://localhost:2860';
const S2S_JWT_SECRET = process.env.S2S_JWT_SECRET || '';
const PLATFORM = 'smart_salon';
const LOG = '[SocialCalendar]';
```

### Interface Definitions

```typescript
interface CalendarInput {
  businessId: number;
  selectedServiceIds: number[];
  selectedCouponIds: number[];
  selectedHolidayIds: number[];
  postingDays: string[];
  postsPerDay: number;
  slotPostingTimes: string[];
}

interface CalendarResult {
  success: boolean;
  calendarId?: number;
  postsCount?: number;
  planStartDate?: string;
  planEndDate?: string;
  generationStatus?: string;
  selectedServices: Array<{ id: number; name: string }>;
  selectedCoupons: Array<{ id: number; code: string; name: string }>;
  reasoning: string;
  error?: string;
}

interface ServiceCandidate {
  id: number;
  name: string;
  category: string;
  price: number;
  bookingCount14d: number;
  revenueContribution: number;
  isNew: boolean;
  isTrending: boolean;
}

interface CouponCandidate {
  id: number;
  name: string;
  code: string;
  discountType: string;
  discountValue: number;
  usageCount: number;
  usageLimit: number | null;
  daysUntilExpiry: number;
  isUnderused: boolean;
}
```

### JWT Signing

Follow the same pattern as `blog-engine.ts`:

```typescript
function signS2SToken(): string {
  if (!S2S_JWT_SECRET) throw new Error('S2S_JWT_SECRET not set');
  return jwt.sign(
    { sub: 'smart-salon-backend' },
    S2S_JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '1h' }
  );
}

function s2sHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${signS2SToken()}`,
  };
}
```

---

## Service Selection Logic (The Brain)

This is the critical piece — Naily must pick the **best** services intelligently. Not random. Not just "top 10 by price". The selection should factor in multiple signals.

### Step 1: Gather Candidates

```typescript
async function gatherServiceCandidates(businessId: number, todayStr: string): Promise<ServiceCandidate[]>
```

Query `business_custom_service` where `is_active: true`. For each service, also get:

1. **14-day booking count** — join `appointment_service` + `appointment` (status in completed/confirmed, last 14 days)
2. **Prior 14-day count** — same query but 14-28 days ago (for trend detection)
3. **Total revenue** — sum of `appointment_service.price` for completed appointments in last 30 days
4. **Is new** — `created_at` within last 14 days
5. **Is trending** — 14d bookings > prior 14d bookings by 15%+

```sql
-- Pseudo-query for booking counts per service (last 14 days)
SELECT as2.service_id, COUNT(*) as cnt
FROM appointment_service as2
JOIN appointment a ON a.id = as2.appointment_id
WHERE a.business_id = {businessId}
  AND a.scheduled_date >= {14daysAgo}
  AND a.status IN ('completed','confirmed')
GROUP BY as2.service_id
```

Use `readonlyQuery('appointment_service', 'groupBy', ...)` — same pattern as `detectTrendingService()` in naily-tasks.ts (line 1294).

### Step 2: Score & Rank Services

Each service gets a composite score (0-100):

```typescript
function scoreService(s: ServiceCandidate, allServices: ServiceCandidate[]): number {
  let score = 0;
  const maxBookings = Math.max(...allServices.map(x => x.bookingCount14d), 1);
  const maxRevenue = Math.max(...allServices.map(x => x.revenueContribution), 1);

  // Popularity (40% weight) — more bookings = higher score
  score += (s.bookingCount14d / maxBookings) * 40;

  // Revenue contribution (30% weight) — higher revenue = higher score
  score += (s.revenueContribution / maxRevenue) * 30;

  // Trending bonus (15%) — if demand is growing, promote it
  if (s.isTrending) score += 15;

  // New service bonus (10%) — new services need visibility
  if (s.isNew) score += 10;

  // Price tier bonus (5%) — premium services worth featuring
  const avgPrice = allServices.reduce((sum, x) => sum + x.price, 0) / allServices.length;
  if (s.price > avgPrice * 1.2) score += 5;

  return Math.round(Math.min(score, 100));
}
```

### Step 3: Select Top Services

Pick top 3-5 services by score. Constraints:

- **Diversity**: Don't pick 5 services from the same category. Cap at 2 per category.
- **Minimum bookings**: Skip services with 0 bookings in 30 days UNLESS they're new (< 14 days old).
- **Active only**: `is_active: true` (already filtered in step 1).

```typescript
function selectBestServices(
  candidates: ServiceCandidate[],
  limit: number = 5
): ServiceCandidate[] {
  const scored = candidates
    .map(s => ({ ...s, score: scoreService(s, candidates) }))
    .sort((a, b) => b.score - a.score);

  const selected: ServiceCandidate[] = [];
  const categoryCounts = new Map<string, number>();

  for (const s of scored) {
    if (selected.length >= limit) break;
    const catCount = categoryCounts.get(s.category) || 0;
    if (catCount >= 2) continue; // diversity cap
    if (s.bookingCount14d === 0 && !s.isNew) continue; // skip dead services unless new
    selected.push(s);
    categoryCounts.set(s.category, catCount + 1);
  }

  return selected;
}
```

---

## Coupon Selection Logic

### Step 1: Gather Active Coupons

```typescript
async function gatherCouponCandidates(businessId: number, todayStr: string): Promise<CouponCandidate[]>
```

Query `coupon` where `status: 'active'` and `valid_to` is in the future. Select: id, name, code, discount_type, discount_value, usage_count, usage_limit, valid_to.

### Step 2: Score & Select Coupons

Pick coupons that make sense for social promotion:

```typescript
function selectBestCoupons(candidates: CouponCandidate[], limit: number = 2): CouponCandidate[] {
  const scored = candidates.map(c => {
    let score = 0;

    // Underused coupons get priority — they need promotion
    if (c.usageLimit && c.usageCount < c.usageLimit * 0.3) score += 40;

    // Expiring soon (< 14 days) — urgency drives engagement
    if (c.daysUntilExpiry <= 14 && c.daysUntilExpiry > 0) score += 30;

    // Higher discount value = more attractive for social posts
    if (c.discountType === 'percentage' && c.discountValue >= 15) score += 20;
    if (c.discountType === 'fixed' && c.discountValue >= 10) score += 20;

    // Not nearly exhausted (still has capacity)
    if (!c.usageLimit || c.usageCount < c.usageLimit * 0.8) score += 10;

    return { ...c, score };
  }).sort((a, b) => b.score - a.score);

  return scored.slice(0, limit);
}
```

**Constraint**: If no active coupons exist, `selectedCouponIds` is `[]` — the API allows this as long as `selectedServiceIds` is non-empty.

---

## Holiday Detection

Map the seasonal events already detected by `detectSeasonalOpportunity()` in naily-tasks.ts to holiday IDs in the ads-marketing system.

```typescript
const HOLIDAY_MAP: Record<string, number> = {
  // These IDs come from the ads-marketing holidays table.
  // Fill in actual IDs once the ads-marketing DB is checked.
  "Valentine's Day": 1,
  "Mother's Day": 2,
  "Prom Season": 3,
  "Back to School": 4,
  "Halloween": 5,
  "Thanksgiving": 6,
  "Christmas/Holiday": 7,
  "New Year's Eve": 8,
};

function getUpcomingHolidayIds(todayStr: string): number[] {
  // Same logic as detectSeasonalOpportunity() — check events within alert window
  // Return matching holiday IDs
}
```

**NOTE**: If the ads-marketing holiday IDs aren't known yet, skip `selectedHolidayIds` (pass `[]`). This is an optional field. Wire it in once IDs are confirmed.

---

## Posting Schedule Defaults

Naily should pick smart defaults based on business patterns:

```typescript
function determinePostingSchedule(businessId: number): {
  postingDays: string[];
  postsPerDay: number;
  slotPostingTimes: string[];
} {
  // v1: Use sensible defaults
  return {
    postingDays: ['monday', 'wednesday', 'friday'],
    postsPerDay: 1,
    slotPostingTimes: ['09:00', '13:00', '17:00'],
  };

  // v2 enhancement: analyze appointment patterns to determine
  // which days have most bookings and schedule posts 1-2 days before
  // those peak days to drive more traffic.
}
```

---

## Trigger Scenarios (When Does This Fire?)

The engine should trigger when **any** of these conditions are true:

### Scenario 1: No Active Calendar Exists

During the regular `marketing_opportunity` scan, if `getAdsContext()` returns `hasCalendar: false` AND `hasSyncStatus: true` (business is synced with ads-marketing), Naily should create one automatically.

**Check**: `GET /status` → `canCreateNew === true` AND `hasActiveCalendar === false`.

### Scenario 2: Current Calendar Completed/Expired

If the most recent calendar's `planEndDate` is in the past and `aiGenerationStatus === 'completed'`, it's time for a new calendar.

### Scenario 3: Seasonal Event Approaching

When `detectSeasonalOpportunity()` fires, if the current calendar doesn't cover the event period, create a new one with holiday-themed content.

### Scenario 4: Slow Period Detected

When `detectSlowPeriod()` fires, if no calendar is running, create one immediately with promotional emphasis (prioritize coupon inclusion).

### Scenario 5: Trending Service Detected

When `detectTrendingService()` fires, ensure the trending service is included in the next calendar cycle. If a calendar exists but doesn't include the trending service, log it as a "next cycle" recommendation.

### Scenario 6: New Service Launch

When `detectNewServiceLaunch()` fires, ensure the new service is in the selected services for the calendar.

---

## Scanner Integration in `naily-tasks.ts`

### New Scanner Type

Add to `SCANNER_TYPES`:
```typescript
'social_calendar'
```

### New Interface

```typescript
interface SocialCalendarStatus {
  hasActiveCalendar: boolean;
  calendarId: number | null;
  calendarStatus: string | null; // 'draft' | 'active' | 'completed'
  aiGenerationStatus: string | null; // 'idle' | 'running' | 'completed' | 'failed'
  postsTotal: number;
  postsGenerated: number;
  planEndDate: string | null;
  canCreateNew: boolean;
  reason: string | null;
  
  // What Naily picked (for the notification card)
  autoCreated: boolean;
  selectedServices: Array<{ id: number; name: string }>;
  selectedCoupons: Array<{ id: number; code: string }>;
  triggerReason: string; // e.g. "No active calendar" or "Slow period detected"
}
```

### Scanner Function

```typescript
async function scanSocialCalendar(
  businessId: number,
  todayStr: string,
  marketingOpps: MarketingOpportunity[]
): Promise<SocialCalendarStatus | null>
```

**Logic**:
1. Call `GET /api/s2s/content-calendar/status?businessId={id}&platform=smart_salon`
2. If `canCreateNew === false` → return current status as info card (no action needed)
3. If `canCreateNew === true` → determine if we SHOULD create:
   - Check: is there a trigger scenario? (no calendar, expired, seasonal, slow period, trending, new service)
   - If yes → call the social calendar engine to select services/coupons and fire the POST
   - If no trigger → skip (don't spam calendars)
4. Return status with what was picked + reasoning

### Formatter

```typescript
// In formatAllTasks, add a section for social_calendar

if (data.socialCalendarStatus) {
  const cal = data.socialCalendarStatus;
  
  if (cal.autoCreated) {
    // Show "Naily created your content calendar" notification
    tasks.push({
      id: `social_calendar_created_${Date.now()}`,
      type: 'social_calendar',
      priority: 'medium',
      title: '📱 Content calendar created for you',
      details: [
        `Naily set up your 2-week content calendar automatically.`,
        ``,
        `Services featured: ${cal.selectedServices.map(s => s.name).join(', ')}`,
        cal.selectedCoupons.length > 0
          ? `Promos included: ${cal.selectedCoupons.map(c => c.code).join(', ')}`
          : '',
        ``,
        `Why: ${cal.triggerReason}`,
        ``,
        `${cal.postsGenerated}/${cal.postsTotal} posts generated so far.`,
        cal.aiGenerationStatus === 'running'
          ? 'AI is still writing your posts — check back in a few minutes.'
          : '',
        ``,
        `→ Review your posts at socials.vietlist.com`,
        `→ Don't like what was picked? Dismiss this and create your own calendar.`,
      ].filter(Boolean).join('\n'),
      suggestedAction: 'Review calendar',
      data: cal,
    });
  } else if (cal.hasActiveCalendar && cal.aiGenerationStatus === 'completed') {
    // Existing calendar is live — show status
    tasks.push({
      id: `social_calendar_active_${Date.now()}`,
      type: 'social_calendar',
      priority: 'low',
      title: `📱 Content calendar active (${cal.postsGenerated} posts)`,
      details: [
        `Your content calendar runs through ${cal.planEndDate}.`,
        `${cal.postsGenerated} posts generated and scheduled.`,
        `→ Check your calendar at socials.vietlist.com`,
      ].join('\n'),
      suggestedAction: 'View calendar',
      data: cal,
    });
  } else if (cal.hasActiveCalendar && cal.aiGenerationStatus === 'running') {
    // Generation in progress
    tasks.push({
      id: `social_calendar_generating_${Date.now()}`,
      type: 'social_calendar',
      priority: 'low',
      title: `📱 Generating your content (${cal.postsGenerated}/${cal.postsTotal})`,
      details: `AI is creating your social posts. ${cal.postsGenerated} of ${cal.postsTotal} done.`,
      suggestedAction: 'Check progress',
      data: cal,
    });
  }
}
```

---

## The Auto-Creation Flow (Step by Step)

This is the core sequence. The engine runs inside the scanner, not as a separate process.

```
scanSocialCalendar(businessId, todayStr, marketingOpps)
│
├─ 1. GET /status → canCreateNew?
│     ├─ false → return current status card (info only)
│     └─ true → continue
│
├─ 2. Should we create? (check trigger scenarios)
│     ├─ No trigger → return null (no card)
│     └─ Trigger found → continue
│
├─ 3. Select best services
│     └─ gatherServiceCandidates() → scoreService() → selectBestServices()
│
├─ 4. Select best coupons
│     └─ gatherCouponCandidates() → selectBestCoupons()
│
├─ 5. Detect holidays
│     └─ getUpcomingHolidayIds()
│
├─ 6. Determine posting schedule
│     └─ determinePostingSchedule()
│
├─ 7. POST /content-calendar → get calendarId
│     ├─ 200 → success, store calendarId
│     ├─ 409 → generation already running, return status card
│     └─ 4xx/5xx → log error, return error card
│
├─ 8. Return SocialCalendarStatus with autoCreated: true
│     └─ Formatter shows notification card to owner
│
└─ (Background: ads-marketing generates posts asynchronously.
    Next scan cycle will show progress via GET /status.)
```

---

## Owner Notification Card (UI)

The task card should make it clear what Naily did and why:

### Auto-Created Card (priority: medium)

```
📱 Content calendar created for you

Naily set up your 2-week content calendar automatically.

Services featured: Gel Manicure, Pedicure Deluxe, Dip Powder
Promos included: SPRING15, NEWCLIENT10

Why: Your previous calendar expired and you had no scheduled posts.

4/6 posts generated so far.
AI is still writing your posts — check back in a few minutes.

→ Review your posts at socials.vietlist.com
→ Don't like what was picked? Dismiss this and create your own calendar.
```

### Action Buttons

| Button | Action | Behavior |
|--------|--------|----------|
| **Review Calendar** | Opens `socials.vietlist.com` | Primary CTA |
| **Dismiss** | Marks task as dismissed | Card disappears, calendar stays (owner can manage in ads-marketing) |

### In `TaskCard.tsx`

Add to `typeIcons`:
```typescript
social_calendar: Share2  // from lucide-react (or Calendar icon)
```

### In `page.tsx`

Add to `ALL_SCANNERS`:
```typescript
{ key: 'social_calendar', label: 'Social Calendar', icon: '📱' }
```

Add to `CATEGORY_CONFIG`:
```typescript
social_calendar: { label: 'Social Calendar', color: 'bg-pink-50 text-pink-700' }
```

---

## Deduplication / Cooldown

Prevent Naily from creating a new calendar every scan cycle:

1. **Calendar exists check**: If `GET /status` returns `hasActiveCalendar: true` AND `canCreateNew: false`, stop.
2. **Cooldown**: After auto-creating a calendar, don't create another for at least **7 days** (half the 2-week cycle). Store the last auto-creation timestamp:
   - Option A: In-memory cache (resets on restart — acceptable for v1)
   - Option B: Store in DB or a simple JSON file in `data/` (persistent)

```typescript
const COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const COOLDOWN_FILE = path.join(process.cwd(), 'data/social-calendar-cooldowns.json');

function isOnCooldown(businessId: number): boolean {
  // Read cooldown file, check if businessId's last creation was < 7 days ago
}

function setCooldown(businessId: number): void {
  // Write businessId + timestamp to cooldown file
}
```

---

## Error Handling

### API Unreachable

If the ads-marketing service is down (connection refused, timeout), the scanner should:
- Log the error
- Return `null` (no task card — don't show broken state to owner)
- Next scan cycle will retry

### 409 Conflict (Generation Running)

Expected scenario. Return a "generation in progress" info card. Don't retry.

### 401 Unauthorized

Log error + warn in console. Likely means `S2S_JWT_SECRET` is wrong. Don't retry until env is fixed.

### Partial Failure in Service/Coupon Selection

If service/coupon queries fail but we have at least 1 service, proceed with what we have. Log degraded state.

---

## Environment Variables

Add to `.env`:

```bash
# Ads-Marketing S2S API
ADS_MARKETING_S2S_URL=http://localhost:2860
S2S_JWT_SECRET=s2s-Quod-Erat-Demonstrandum-384-bit-secret-key
```

---

## Full Function Signatures

### `social-calendar-engine.ts`

```typescript
// JWT
function signS2SToken(): string
function s2sHeaders(): Record<string, string>

// API Calls
async function checkCalendarStatus(businessId: number): Promise<CalendarStatusResponse>
async function createContentCalendar(input: CalendarInput): Promise<CreateCalendarResponse>
async function listCalendars(businessId: number, weekOf?: string): Promise<ListCalendarsResponse>

// Service Selection
async function gatherServiceCandidates(businessId: number, todayStr: string): Promise<ServiceCandidate[]>
function scoreService(s: ServiceCandidate, all: ServiceCandidate[]): number
function selectBestServices(candidates: ServiceCandidate[], limit?: number): ServiceCandidate[]

// Coupon Selection
async function gatherCouponCandidates(businessId: number, todayStr: string): Promise<CouponCandidate[]>
function selectBestCoupons(candidates: CouponCandidate[], limit?: number): CouponCandidate[]

// Holiday Detection
function getUpcomingHolidayIds(todayStr: string): number[]

// Posting Schedule
function determinePostingSchedule(): PostingSchedule

// Cooldown
function isOnCooldown(businessId: number): boolean
function setCooldown(businessId: number): void

// Main Entry Point (called from scanner)
export async function runSocialCalendarEngine(
  businessId: number,
  todayStr: string,
  triggerReason: string,
  marketingOpps?: MarketingOpportunity[]
): Promise<CalendarResult>
```

### Integration in `naily-tasks.ts`

```typescript
// New scanner
async function scanSocialCalendar(
  businessId: number,
  todayStr: string,
  marketingOpps: MarketingOpportunity[]
): Promise<SocialCalendarStatus | null>
```

**IMPORTANT**: The `scanSocialCalendar` scanner has a dependency on the `marketing_opportunity` scanner results (it needs to know if slow period, trending service, etc. was detected). So it must run AFTER the marketing scanner completes. Wire it in `runNailyTaskScan` like this:

```typescript
// In runNailyTaskScan, AFTER collecting marketingOpps:
const marketingOpps = marketingResult.status === 'fulfilled' ? marketingResult.value : [];

// Then run social calendar (dependent on marketing results)
let socialCalendarStatus: SocialCalendarStatus | null = null;
if (should('social_calendar')) {
  try {
    socialCalendarStatus = await scanSocialCalendar(businessId, todayStr, marketingOpps);
  } catch (e: any) {
    errors.push(`Social calendar scan: ${e.message}`);
  }
}
```

---

## Decision Types Update

In `lib/(molecules)/intelligence/decision/types.ts`, add:

```typescript
export type ActionType =
  | ... // existing types
  | 'REQUEST_CONTENT_CALENDAR'
  | 'DISMISS_CALENDAR';
```

---

## Data Sources (Prisma Models Used)

| Model | Purpose | Already in ALLOWED_MODELS? |
|-------|---------|---------------------------|
| `business_custom_service` | Service list + prices | Yes |
| `appointment_service` | Booking counts per service | Yes |
| `appointment` | Appointment data for trend analysis | Yes |
| `coupon` | Active coupons | Yes |
| `new_business` | Business profile + social links | Yes |

No new models need to be added to `businessDb.ts` ALLOWED_MODELS.

---

## Testing

### Manual Trigger

```bash
curl -X POST http://localhost:3000/api/intelligence/social-calendar \
  -H 'Content-Type: application/json' \
  -d '{"businessIds": [68]}'
```

### Test Scenarios

1. **No calendar exists** → should auto-create
2. **Calendar exists, generation running** → should show progress card
3. **Calendar exists, completed** → should show active status card
4. **Calendar expired** → should auto-create new one
5. **Slow period detected** → should include coupons prominently
6. **Trending service** → should include trending service in selected services
7. **No services found** → should not create (API requires at least 1 service or coupon)
8. **Ads-marketing down** → should return null gracefully

### Verify Service Selection

Log the scored candidates so you can verify the ranking:

```typescript
console.log(`${LOG} Service candidates for biz ${businessId}:`);
scored.forEach(s => console.log(`  ${s.name}: score=${s.score} (bookings=${s.bookingCount14d}, revenue=$${s.revenueContribution}, trending=${s.isTrending}, new=${s.isNew})`));
console.log(`${LOG} Selected: ${selected.map(s => s.name).join(', ')}`);
```

---

## Gotchas / Watch Out For

1. **`Prisma.Decimal`**: Service prices from `business_custom_service.advertised_price` are Decimal objects. Cast with `Number(price)` before arithmetic.

2. **`readonlyQuery` tenant isolation**: All queries go through `readonlyQuery(model, method, args, businessId)`. The 4th arg is the businessId for tenant filtering. Don't forget it.

3. **Scanner dependency order**: `social_calendar` depends on `marketing_opportunity` results. Don't run them in parallel — run social calendar after marketing results are available.

4. **API timeouts**: The `POST /content-calendar` call triggers async AI generation. The POST itself should return quickly (< 5s). Set a fetch timeout of 10s. Don't wait for generation to complete — that happens async.

5. **Cooldown persistence**: v1 can use a JSON file in `data/`. Make sure the directory exists (`data/` is already used by trends cache).

6. **Empty service list**: If the business has no active services at all, skip calendar creation. The API will reject `selectedServiceIds: []` with `selectedCouponIds: []`.

7. **Don't poll in the scanner**: The scanner runs during page load. Don't add polling loops. Just check status once, act if needed, return. Next scan cycle will pick up progress.

8. **Holiday IDs**: The `selectedHolidayIds` map needs to be populated with actual IDs from the ads-marketing database. For v1, pass `[]` and add holiday mapping once confirmed.

---

## Summary of Changes

| # | Change | Effort |
|---|--------|--------|
| 1 | Create `social-calendar-engine.ts` with service/coupon selection + API calls | Large |
| 2 | Add `scanSocialCalendar` to `naily-tasks.ts` + formatter | Medium |
| 3 | Create `app/api/intelligence/social-calendar/route.ts` | Small |
| 4 | Add `REQUEST_CONTENT_CALENDAR` to `decision/types.ts` | Trivial |
| 5 | Add `social_calendar` to `page.tsx` scanner list + `TaskCard.tsx` icons | Small |
| 6 | Add env vars to `.env` | Trivial |
| 7 | Cooldown logic + data persistence | Small |

Total estimated effort: **1-2 days for a focused implementation**.
