# Plan 10: Walk-In Advisor (`walkin_detected`)

## Overview

When a client walks into the salon (detected via `qr_checkin_log` with `checkin_type = 'walkin'`), Naily instantly shows the owner who's available, which tech is the best match, and offers a one-tap "book with..." action.

**Task type**: `walkin_detected`
**Urgency**: `high` (walk-ins need fast response — client is standing in the salon)
**LLM usage**: Llama (client pattern analysis if returning client) + Opus (match recommendation)
**No Sonnet needed** — no customer-facing messages, just internal matching.

---

## Important Context for Agent

### What data exists

The `qr_checkin_log` model tracks check-ins:
```
model qr_checkin_log {
  id             Int          // PK
  business_id    Int
  user_id        Int?         // NULL for anonymous walk-ins
  appointment_id Int?         // NULL for walk-ins, set for appointment check-ins
  checkin_type   String       // 'appointment' | 'walkin'
  checked_in_at  DateTime
  guest_name     String?      // name if they gave it
  guest_phone    String?      // phone if they gave it
  guest_email    String?      // email if they gave it
  source         String       // 'qr', 'manual', 'kiosk'
  notes          String?
  metadata       Json?
}
```

**Key insight**: Walk-ins have `checkin_type = 'walkin'` and `appointment_id = NULL`. If the walk-in guest has a `user_id` or `guest_phone`, we can look up their history. If they're anonymous, we can only suggest based on tech availability.

### What `qr_checkin_log` is already in

`qr_checkin_log` is **already in `ALLOWED_MODELS`** (line 139 of `businessDb.ts`). No prerequisite changes needed.

### What a queue system would need (NOT in scope)

A real live queue would need: `queue_position`, `estimated_wait`, `assigned_tech`, real-time WebSocket updates. None of this exists in the DB. **This plan does NOT build a queue.** It builds a **walk-in advisor** — when someone walks in, Naily suggests the best match instantly.

---

## Scanner: `scanWalkIns()`

**File to modify**: `lib/(molecules)/intelligence/naily-tasks.ts`

### What it detects

Walk-in check-ins from today that **haven't been assigned an appointment yet**. These are people who walked in, checked in via QR/kiosk/manual, but don't have a booking.

```typescript
async function scanWalkIns(businessId: number, todayStr: string): Promise<WalkInInfo[]> {
  // 1. Find today's walk-in check-ins without appointments
  const walkIns = await readonlyQuery('qr_checkin_log', 'findMany', {
    where: {
      checked_in_at: { gte: `${todayStr}T00:00:00Z`, lt: `${todayStr}T23:59:59Z` },
      checkin_type: 'walkin',
      appointment_id: null, // no appointment assigned yet
    },
    select: {
      id: true,
      user_id: true,
      guest_name: true,
      guest_phone: true,
      checked_in_at: true,
      source: true,
      notes: true,
    },
    orderBy: { checked_in_at: 'desc' },
    take: 10,
  }, businessId);

  if (walkIns.length === 0) return [];

  // 2. For each walk-in, find current tech availability
  const now = new Date();
  const currentTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

  // Get all active techs
  const techs = await readonlyQuery('technician', 'findMany', {
    where: { status: 'active' },
    select: { id: true, full_name: true, service_category_ids: true },
  }, businessId);

  // Get today's remaining appointments for each tech
  const techAppointments = await readonlyQuery('appointment_service', 'findMany', {
    where: {
      appointment: {
        scheduled_date: { gte: `${todayStr}T00:00:00Z`, lt: `${todayStr}T23:59:59Z` },
        status: { in: ['confirmed', 'pending', 'checked_in'] },
        business_id: businessId,
      },
      service_start_time: { gte: currentTime },
    },
    select: {
      technician_id: true,
      service_start_time: true,
      service_end_time: true,
      service_id: true,
    },
  }, businessId);

  // Get today's tech block times
  const blockTimes = await readonlyQuery('technician_block_time', 'findMany', {
    where: {
      start_date: { lte: `${todayStr}T23:59:59Z` },
      end_date: { gte: `${todayStr}T00:00:00Z` },
    },
    select: {
      technician_id: true,
      start_time: true,
      end_time: true,
      is_all_day: true,
    },
  }, businessId);

  // 3. Calculate availability per tech
  const techAvailability = calculateTechAvailability(techs, techAppointments, blockTimes, currentTime);

  // 4. For walk-ins with user_id or phone, look up history
  const enrichedWalkIns: WalkInInfo[] = [];
  
  for (const walkIn of walkIns) {
    let clientHistory: WalkInClientHistory | null = null;

    if (walkIn.user_id) {
      clientHistory = await lookupClientHistory(walkIn.user_id, businessId);
    } else if (walkIn.guest_phone) {
      // Try to match by phone
      const user = await readonlyQuery('user', 'findFirst', {
        where: { phoneNumber: walkIn.guest_phone },
        select: { id: true },
      }, businessId);
      if (user) {
        clientHistory = await lookupClientHistory(user.id, businessId);
      }
    }

    const minutesWaiting = Math.floor((now.getTime() - new Date(walkIn.checked_in_at).getTime()) / 60000);

    enrichedWalkIns.push({
      checkinId: walkIn.id,
      guestName: walkIn.guest_name || 'Walk-in guest',
      guestPhone: walkIn.guest_phone || null,
      userId: walkIn.user_id || null,
      checkedInAt: walkIn.checked_in_at,
      minutesWaiting,
      source: walkIn.source,
      clientHistory,
      availableTechs: techAvailability,
    });
  }

  return enrichedWalkIns;
}
```

### Helper: look up client history

```typescript
async function lookupClientHistory(userId: number, businessId: number): Promise<WalkInClientHistory | null> {
  const pastAppointments = await readonlyQuery('appointment', 'findMany', {
    where: {
      customer_id: userId,
      status: 'completed',
    },
    select: {
      id: true,
      scheduled_date: true,
      total_amount: true,
    },
    orderBy: { scheduled_date: 'desc' },
    take: 10,
  }, businessId);

  if (pastAppointments.length === 0) return null;

  // Get their most frequent services + techs
  const recentAppointmentIds = pastAppointments.map((a: any) => a.id);
  const services = await readonlyQuery('appointment_service', 'findMany', {
    where: {
      appointment_id: { in: recentAppointmentIds },
    },
    select: {
      service_id: true,
      technician_id: true,
    },
  }, businessId);

  // Count frequency
  const techFreq: Record<number, number> = {};
  const serviceFreq: Record<number, number> = {};
  for (const s of services as any[]) {
    if (s.technician_id) techFreq[s.technician_id] = (techFreq[s.technician_id] || 0) + 1;
    serviceFreq[s.service_id] = (serviceFreq[s.service_id] || 0) + 1;
  }

  const preferredTechId = Object.entries(techFreq).sort((a, b) => b[1] - a[1])[0]?.[0];
  const preferredServiceId = Object.entries(serviceFreq).sort((a, b) => b[1] - a[1])[0]?.[0];

  // Resolve names
  let preferredTechName: string | null = null;
  if (preferredTechId) {
    const tech = await readonlyQuery('technician', 'findFirst', {
      where: { id: Number(preferredTechId) },
      select: { full_name: true },
    }, businessId);
    preferredTechName = tech?.full_name || null;
  }

  let preferredServiceName: string | null = null;
  if (preferredServiceId) {
    const svc = await readonlyQuery('business_custom_service', 'findFirst', {
      where: { id: Number(preferredServiceId) },
      select: { name: true },
    }, businessId);
    preferredServiceName = svc?.name || null;
  }

  return {
    totalVisits: pastAppointments.length,
    lastVisitDate: pastAppointments[0]?.scheduled_date,
    preferredTechId: preferredTechId ? Number(preferredTechId) : null,
    preferredTechName,
    preferredServiceId: preferredServiceId ? Number(preferredServiceId) : null,
    preferredServiceName,
    isReturning: true,
  };
}
```

### Helper: calculate tech availability

```typescript
interface TechSlot {
  techId: number;
  techName: string;
  freeNow: boolean;          // are they free right now?
  freeInMinutes: number;     // 0 if free now, otherwise minutes until free
  freeUntil: string;         // end time of free window
  freeMinutes: number;       // total free minutes available
  specialties: number[];     // service_category_ids
}

function calculateTechAvailability(
  techs: any[],
  appointments: any[],
  blockTimes: any[],
  currentTime: string
): TechSlot[] {
  // For each tech:
  // 1. Check if they're blocked (all-day or current time in block range)
  // 2. Check current + upcoming appointments
  // 3. Find free windows from now until closing

  const slots: TechSlot[] = [];

  for (const tech of techs) {
    // Check blocks
    const isBlocked = blockTimes.some((bt: any) =>
      bt.technician_id === tech.id &&
      (bt.is_all_day || (bt.start_time <= currentTime && bt.end_time > currentTime))
    );
    if (isBlocked) continue;

    // Find next appointment for this tech
    const techAppts = appointments
      .filter((a: any) => a.technician_id === tech.id)
      .sort((a: any, b: any) => a.service_start_time.localeCompare(b.service_start_time));

    const currentAppt = techAppts.find((a: any) =>
      a.service_start_time <= currentTime && a.service_end_time > currentTime
    );

    if (currentAppt) {
      // Tech is busy — calculate when they're free
      const nextFreeTime = currentAppt.service_end_time;
      const nextApptAfter = techAppts.find((a: any) => a.service_start_time >= nextFreeTime);
      const freeUntil = nextApptAfter?.service_start_time || '20:00';
      
      const freeInMinutes = timeToMinutes(nextFreeTime) - timeToMinutes(currentTime);
      const freeMinutes = timeToMinutes(freeUntil) - timeToMinutes(nextFreeTime);

      if (freeMinutes >= 30) { // only show if at least 30 min free
        slots.push({
          techId: tech.id,
          techName: tech.full_name,
          freeNow: false,
          freeInMinutes,
          freeUntil,
          freeMinutes,
          specialties: tech.service_category_ids || [],
        });
      }
    } else {
      // Tech is free now
      const nextAppt = techAppts[0];
      const freeUntil = nextAppt?.service_start_time || '20:00';
      const freeMinutes = timeToMinutes(freeUntil) - timeToMinutes(currentTime);

      slots.push({
        techId: tech.id,
        techName: tech.full_name,
        freeNow: true,
        freeInMinutes: 0,
        freeUntil,
        freeMinutes,
        specialties: tech.service_category_ids || [],
      });
    }
  }

  // Sort: free now first, then by soonest available
  return slots.sort((a, b) => {
    if (a.freeNow && !b.freeNow) return -1;
    if (!a.freeNow && b.freeNow) return 1;
    return a.freeInMinutes - b.freeInMinutes;
  });
}
```

### Raw data types

```typescript
interface WalkInInfo {
  checkinId: number;
  guestName: string;
  guestPhone: string | null;
  userId: number | null;
  checkedInAt: string;
  minutesWaiting: number;
  source: string;
  clientHistory: WalkInClientHistory | null;
  availableTechs: TechSlot[];
}

interface WalkInClientHistory {
  totalVisits: number;
  lastVisitDate: string;
  preferredTechId: number | null;
  preferredTechName: string | null;
  preferredServiceId: number | null;
  preferredServiceName: string | null;
  isReturning: boolean;
}
```

### Formatting into NailyTask

```typescript
for (const wi of data.walkIns) {
  const historyLine = wi.clientHistory
    ? `Returning client (${wi.clientHistory.totalVisits} visits). Prefers ${wi.clientHistory.preferredServiceName || 'various services'}${wi.clientHistory.preferredTechName ? ` with ${wi.clientHistory.preferredTechName}` : ''}.`
    : 'New walk-in — no previous history.';

  const availLine = wi.availableTechs.length > 0
    ? `${wi.availableTechs.filter(t => t.freeNow).length} tech(s) free now, ${wi.availableTechs.filter(t => !t.freeNow).length} available soon.`
    : 'No technicians currently available.';

  tasks.push({
    id: `task_${taskId++}`,
    type: 'walkin_detected',
    title: `Walk-in: ${wi.guestName} (waiting ${wi.minutesWaiting} min)`,
    urgency: wi.minutesWaiting > 10 ? 'high' : 'medium',
    details: `${historyLine} ${availLine}`,
    suggestedAction: 'Assign technician',
    data: {
      checkinId: wi.checkinId,
      guestName: wi.guestName,
      guestPhone: wi.guestPhone,
      userId: wi.userId,
      minutesWaiting: wi.minutesWaiting,
      clientHistory: wi.clientHistory,
      availableTechs: wi.availableTechs,
    },
  });
}
```

---

## Decision Engine: `planWalkInAssignment()`

**New file**: `lib/(molecules)/intelligence/decision/walkin-advisor.ts`

### Flow

```
1. PROGRAM: Receive WalkInInfo from scanner
2. PROGRAM: Match client preference to available techs (if returning client)
3. LLAMA:   Only if returning client — analyze their pattern for better matching
4. OPUS:    Recommend best tech match with reasoning (only for complex cases)
5. PROGRAM: Build ActionPlan with ranked tech options + one-tap booking
```

### When to use LLM vs pure program

| Scenario | LLM? | Why |
|----------|------|-----|
| Anonymous walk-in, 1 tech free | No | Just show "Book with [tech]" — no reasoning needed |
| Anonymous walk-in, multiple techs free | No | Sort by free minutes, show ranked list |
| Returning client, preferred tech free | No | Obvious match — "Book with [preferred tech]" |
| Returning client, preferred tech busy | Opus | Need reasoning: "Sophia is busy until 2:30, but Alex does the same service. Or wait 12 min for Sophia." |
| Returning client, multiple matches | Opus | Need reasoning to rank: service match vs tech preference vs wait time |

### Llama prompt (returning client pattern — only if `clientHistory` exists)

```
Given this client's salon history, extract:
1. How loyal are they to a specific tech? (always same vs rotates)
2. Do they always get the same service or try different things?
3. Average spend per visit
4. One-sentence profile

Client: {guestName}
Visits: {totalVisits}
Last visit: {lastVisitDate}
Preferred tech: {preferredTechName} ({preferredTechVisits} of {totalVisits} visits)
Preferred service: {preferredServiceName} ({preferredServiceCount} of {totalVisits} visits)

Return JSON:
{ "techLoyalty": "strong|moderate|rotates", "serviceConsistency": "always_same|mostly_same|varies", "avgSpend": N or null, "profile": "..." }
```

### Opus prompt (complex matching — only when needed)

```
You are Naily, the AI salon receptionist. A walk-in client needs to be matched to an available technician.

WALK-IN CLIENT:
Name: {guestName}
Waiting: {minutesWaiting} minutes
{clientHistory ? "Returning client: " + llama.profile : "New client — no history"}
{clientHistory?.preferredTechName ? "Preferred tech: " + preferredTechName : "No tech preference"}
{clientHistory?.preferredServiceName ? "Usual service: " + preferredServiceName : "Service not yet known"}

AVAILABLE TECHNICIANS (right now):
{availableTechs.map(t => `- ${t.techName}: ${t.freeNow ? 'free NOW' : `free in ${t.freeInMinutes} min`}, available until ${t.freeUntil} (${t.freeMinutes} min window)`).join('\n')}

CONSTRAINTS:
- Client has been waiting {minutesWaiting} minutes already
- Walk-ins should be served within 15 minutes if possible

Recommend:
1. Best tech match and WHY
2. Backup option if client doesn't want to wait
3. Should the client wait for their preferred tech or go with someone available now?

Return JSON:
{
  "recommendedTechId": N,
  "recommendedTechName": "...",
  "reasoning": "2-3 sentences explaining the match",
  "backupTechId": N or null,
  "backupTechName": "..." or null,
  "shouldWait": true/false,
  "waitReason": "..." or null,
  "confidence": "high|medium|low"
}
```

### Action Types

Add to `types.ts`:

```typescript
| 'BOOK_WALKIN_APPOINTMENT'  // Create appointment for walk-in via business-backend API
```

### ActionPlan output

```typescript
const plan: ActionPlan = {
  taskId: task.id,
  taskType: 'walkin_detected',
  fingerprint,
  actions: [
    // Primary recommendation
    {
      id: `action_${Date.now()}_book_primary`,
      actionType: 'BOOK_WALKIN_APPOINTMENT',
      status: 'proposed',
      label: `Book with ${recommendedTechName}${strategy?.shouldWait ? ` (in ${freeInMinutes} min)` : ' now'}`,
      metadata: {
        techId: recommendedTechId,
        techName: recommendedTechName,
        checkinId: walkIn.checkinId,
        userId: walkIn.userId,
        guestName: walkIn.guestName,
        guestPhone: walkIn.guestPhone,
        freeNow: techSlot.freeNow,
        freeInMinutes: techSlot.freeInMinutes,
      },
    },
    // Backup option (if different from primary)
    ...(backupTechId && backupTechId !== recommendedTechId ? [{
      id: `action_${Date.now()}_book_backup`,
      actionType: 'BOOK_WALKIN_APPOINTMENT' as const,
      status: 'proposed' as const,
      label: `Book with ${backupTechName} instead`,
      metadata: {
        techId: backupTechId,
        techName: backupTechName,
        checkinId: walkIn.checkinId,
        userId: walkIn.userId,
        guestName: walkIn.guestName,
        guestPhone: walkIn.guestPhone,
        freeNow: backupSlot?.freeNow,
        freeInMinutes: backupSlot?.freeInMinutes,
      },
    }] : []),
  ],
  context: {
    // Walk-in details
    guestName: walkIn.guestName,
    minutesWaiting: walkIn.minutesWaiting,
    isReturning: !!walkIn.clientHistory,
    
    // Client history (if returning)
    ...(walkIn.clientHistory ? {
      totalVisits: walkIn.clientHistory.totalVisits,
      preferredTechName: walkIn.clientHistory.preferredTechName,
      preferredServiceName: walkIn.clientHistory.preferredServiceName,
    } : {}),

    // Tech availability
    availableTechs: walkIn.availableTechs,
    
    // Opus reasoning (if used)
    reasoning: strategy?.reasoning || `${recommendedTechName} is the best available match.`,
    
    suggestedNextMove: null,
  },
  createdAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(), // 2 hours
};
```

---

## Frontend: Walk-In Card

**File to modify**: `components/intelligence/TaskCard.tsx`

### Card layout — returning client

```
┌──────────────────────────────────────────────────────────┐
│ 🚶 Walk-in: Sarah Kim (waiting 3 min)                   │
│                                                          │
│ ← Returning client (8 visits)                            │
│    Usual: Gel Manicure with Sophia                       │
│                                                          │
│ 💬 Naily's take:                                        │
│ "Sarah's a regular with Sophia. Sophia is finishing up   │
│  in 12 min — worth the short wait for the preferred      │
│  match. Alex is free now if Sarah can't wait."           │
│                                                          │
│ Available techs:                                         │
│ ┌──────────────────────────────────────────────────────┐ │
│ │ ⭐ Sophia Martinez — free in 12 min (until 4:30 PM)  │ │
│ │   "Sarah's preferred tech (8/8 visits)"              │ │
│ │   [Book with Sophia at 2:12 PM]                      │ │
│ ├──────────────────────────────────────────────────────┤ │
│ │    Alex Johnson — free NOW (until 3:00 PM)           │ │
│ │   "Available immediately, does gel + acrylic"        │ │
│ │   [Book with Alex Now]                               │ │
│ └──────────────────────────────────────────────────────┘ │
│                                                          │
│ [Skip — client will wait]  [Dismiss]                     │
└──────────────────────────────────────────────────────────┘
```

### Card layout — new walk-in (no history)

```
┌──────────────────────────────────────────────────────────┐
│ 🚶 Walk-in: Guest (waiting 1 min)                        │
│                                                          │
│ New client — no previous visits                          │
│                                                          │
│ Available techs:                                         │
│ ┌──────────────────────────────────────────────────────┐ │
│ │ Alex Johnson — free NOW (until 3:00 PM, 90 min)      │ │
│ │   [Book with Alex]                                   │ │
│ ├──────────────────────────────────────────────────────┤ │
│ │ Sophia Martinez — free in 12 min (until 4:30 PM)     │ │
│ │   [Book with Sophia]                                 │ │
│ └──────────────────────────────────────────────────────┘ │
│                                                          │
│ [Dismiss]                                                │
└──────────────────────────────────────────────────────────┘
```

### New sub-component: `WalkInCard`

Renders:
- Wait time badge (turns red after 10 min)
- Returning client badge + history summary (if applicable)
- Naily reasoning (Opus — only for complex matches)
- Tech availability list with free/busy status
- One-tap "Book with..." buttons per tech
- "Skip — client will wait" button

---

## Execution (deferred — needs business-backend API)

When owner clicks "Book with Sophia at 2:12 PM":
1. AI-CRM calls business-backend REST API to create appointment:
   - `customer_id`: walk-in's `user_id` (or create guest)
   - `technician_id`: selected tech
   - `scheduled_date`: today
   - `start_time`: the proposed time
   - `status`: 'checked_in' (they're already in the salon)
2. Business-backend creates the appointment and links it to the `qr_checkin_log` entry

For v1, the "Book with..." button shows a confirmation: "Naily recommends booking with Sophia at 2:12 PM — create this booking in your dashboard." This gives value immediately (the recommendation + reasoning) while the API integration is built.

---

## Scan Frequency Consideration

Walk-ins need faster response than the default scan cycle. Two approaches:

**Option A (simple)**: Walk-in scanner runs with every scan. If the owner has auto-refresh or re-fetches tasks, new walk-ins appear. The `minutesWaiting` field shows urgency.

**Option B (reactive)**: Add a WebSocket/SSE push when a new `qr_checkin_log` entry is created. This requires a webhook from business-backend → AI-CRM.

**Recommendation**: Start with **Option A**. The scanner already runs on each API call to `/api/intelligence/tasks`. If the frontend polls every 60 seconds (or has a "Refresh" button), walk-ins appear within a minute. Option B is a future enhancement.

---

## Router + Fingerprint Updates

### Router (`decision/router.ts`)

Add to `PLAN_DISPATCH`:
```typescript
walkin_detected: planWalkInAssignment,
```

Add to `buildEntityId()`:
```typescript
case 'walkin_detected':
  return `walkin:${d.checkinId}`;
```

### Fingerprint TTL (`decision/fingerprint.ts`)

Add:
```typescript
walkin_detected: 2 * 60 * 60,  // 2 hours — walk-in is resolved or left by then
```

---

## Files to Create/Modify

| File | Action | What |
|------|--------|------|
| `lib/(molecules)/intelligence/naily-tasks.ts` | MODIFY | Add `scanWalkIns()`, `WalkInInfo`, `WalkInClientHistory`, `TechSlot` types, `lookupClientHistory()`, `calculateTechAvailability()`, wire into `runNailyTaskScan()`, add format logic |
| `lib/(molecules)/intelligence/decision/walkin-advisor.ts` | CREATE | `planWalkInAssignment()` with programmatic matching + Llama/Opus for complex cases |
| `lib/(molecules)/intelligence/decision/router.ts` | MODIFY | Add `walkin_detected` to dispatch + `buildEntityId()` |
| `lib/(molecules)/intelligence/decision/fingerprint.ts` | MODIFY | Add `walkin_detected` TTL |
| `lib/(molecules)/intelligence/decision/types.ts` | MODIFY | Add `BOOK_WALKIN_APPOINTMENT` action type |
| `components/intelligence/TaskCard.tsx` | MODIFY | Add `WalkInCard` sub-component + icon mapping |
| `app/intelligence/page.tsx` | MODIFY | Add `walkin_detected` to category definitions |

---

## Agent Checklist

1. [ ] Add `WalkInInfo`, `WalkInClientHistory`, `TechSlot` types to `naily-tasks.ts`
2. [ ] Implement `calculateTechAvailability()` — slot calculation from appointments + blocks
3. [ ] Implement `lookupClientHistory()` — query past appointments, find preferred tech/service
4. [ ] Implement `scanWalkIns()` — detect unassigned walk-ins + enrich with history + availability
5. [ ] Wire `scanWalkIns` into `runNailyTaskScan()` alongside existing scanners
6. [ ] Add `walkin_detected` formatting to `formatAllTasks()`
7. [ ] Create `decision/walkin-advisor.ts` with `planWalkInAssignment()`
8. [ ] Implement programmatic tech matching (preferred tech check, free-now sort)
9. [ ] Add Llama client pattern extraction (only for returning clients)
10. [ ] Add Opus recommendation (only for complex multi-tech matches)
11. [ ] Add `BOOK_WALKIN_APPOINTMENT` to action types in `types.ts`
12. [ ] Update `decision/router.ts` — add `walkin_detected` to dispatch + entity ID
13. [ ] Update `decision/fingerprint.ts` — add `walkin_detected` TTL
14. [ ] Add `WalkInCard` sub-component in `TaskCard.tsx`
15. [ ] Add `walkin_detected` icon + category in `page.tsx`
16. [ ] `npm run build` — verify no type errors
17. [ ] Test: create mock walk-in check-in, verify card appears with tech availability
