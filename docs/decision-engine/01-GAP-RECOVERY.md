# Plan 1: Schedule Gap → RUN_GAP_RECOVERY

> **Phase**: 2 (PARALLEL — can run alongside Plans 2-6)
> **File**: `lib/(molecules)/intelligence/decision/gap-recovery.ts`
> **Depends on**: Plan 0 (shared infra) — `client-finder`, `guardrails`, `message-drafter`, `fingerprint`, `types`

---

## Context

The scanner (`naily-tasks.ts → scanGaps()`) already detects schedule gaps ≥ 45 minutes by comparing each technician's booked appointment slots against business operating hours for today and tomorrow.

This plan defines what happens AFTER a gap is detected: find the right clients, draft personalized SMS, present to owner, and send on approval.

## Scanner Data Available

From `NailyTask.data` when `type === 'schedule_gap'`:

```typescript
{
  techId: number;      // technician with the gap
  date: string;        // "2026-02-21"
  gapStart: string;    // "14:00"
  gapEnd: string;      // "16:00"
}
```

Additional from `NailyTask`:
- `title`: "Sophia Martinez has a 2h gap today (2:00 PM–4:00 PM)"
- `urgency`: 'medium' or 'low'

## Decision Flow: `planGapRecovery(task, businessId)`

### Step 1: Validate gap still exists (race condition guard)

Before doing any work, re-query appointments for this tech on this date to confirm the gap hasn't been filled since the last scan.

```typescript
// Re-query appointments for this tech on this date
const currentAppointments = await readonlyQuery('appointment', 'findMany', {
  where: {
    scheduled_date: { gte: `${date}T00:00:00Z`, lt: `${date}T23:59:59Z` },
    status: { in: ['confirmed', 'checked_in', 'pending'] },
  },
  select: {
    start_time: true, end_time: true,
    services: { select: { technician_id: true, service_start_time: true, service_end_time: true } }
  },
}, businessId);

// Recalculate: does the gap still exist?
// If gap < 30 min now → abort, return null
```

### Step 2: Find matching clients

Call `findAndScoreClients()` from shared infra:

```typescript
const candidates = await findAndScoreClients({
  businessId,
  techId: task.data.techId,
  minDaysSinceVisit: 7,       // not someone who was just here
  maxDaysSinceVisit: 90,      // not ancient
  excludeRecentBookings: true, // skip clients with upcoming appointments
  limit: 10,
});
```

### Step 3: Apply guardrails

For each candidate, check:

```typescript
for (const client of candidates) {
  const result = await canSendSMS(client.userId, businessId);
  if (!result.allowed) {
    // remove from list, log reason
  }
}
```

Also check gap-level ignore count:
```typescript
const ignoreCount = await getGapIgnoreCount(gapFingerprint);
if (ignoreCount >= 3) {
  // abort — too many ignores for this gap
  return null;
}
```

Keep top 5 clients after filtering.

### Step 4: Draft personalized SMS for each client

For each surviving client, call the message drafter:

```typescript
const smsText = await draftMessage({
  messageType: 'gap_recovery_sms',
  language: client.language,
  businessName: business.name,
  recipientFirstName: client.name.split(' ')[0],
  techName: techName,
  serviceName: client.lastServiceName,
  slotTime: formatTo12h(gapStart),
  slotDate: isToday ? 'today' : 'tomorrow',
});
```

### Step 5: Build ActionPlan

```typescript
return {
  taskId: task.id,
  taskType: 'schedule_gap',
  fingerprint,
  actions: clients.map(client => ({
    id: generateActionId(),
    actionType: 'SEND_GAP_SMS',
    status: 'proposed',
    label: `Text ${client.name.split(' ')[0]}`,
    draftContent: client.draftSms,
    recipients: [{ userId: client.userId, name: client.name, phone: client.phone, score: client.score, language: client.language }],
    metadata: { techId, gapStart, gapEnd, date },
  })),
  context: { techName, gapStart, gapEnd, date, totalCandidatesFound: allCandidates.length },
  createdAt: new Date().toISOString(),
  expiresAt: /* end of gap day */,
};
```

### Step 6: Execution (on owner approve)

When owner taps "Approve" on a `SEND_GAP_SMS` action:

1. **Re-validate gap** — query again, abort if filled
2. **Send SMS** — call `sendSMS(recipient.phone, action.draftContent)` from `lib/(atoms)/sms/twilio.ts`
3. **Set rate limit** — `setRateLimit(userId, 'gap_sms', 72 * 3600)` (72 hours)
4. **Log** — record action result with Twilio `messageSid`
5. **Listen for ignores** — if no reply within 2 hours (future: Twilio webhook), increment `trackGapIgnore(gapFingerprint)`

## Frontend Card Layout

When this ActionPlan renders in the task card:

```
┌──────────────────────────────────────────────────────────────┐
│ 📅 SCHEDULE GAP                                    MEDIUM    │
│ Sophia Martinez has a 2h gap today (2:00 PM–4:00 PM)        │
│                                                              │
│ ▼ Expanded:                                                  │
│ Naily found 5 clients who match this slot:                   │
│                                                              │
│ 1. Sarah K. (score: 85) — "Hi Sarah, Sophia has a 2:00..."  │
│    [Send ✓]  [Skip]                                          │
│                                                              │
│ 2. Mike T. (score: 72) — "Hey Mike, quick heads up..."       │
│    [Send ✓]  [Skip]                                          │
│                                                              │
│ 3. Lisa M. (score: 68) — "Hi Lisa, we had a cancellation..."│
│    [Send ✓]  [Skip]                                          │
│                                                              │
│ [Approve All]  [Edit Tone]  [Dismiss]                        │
└──────────────────────────────────────────────────────────────┘
```

## Safety Rules

- Max 1 gap SMS per client per 72 hours
- Max 5 clients per gap
- No SMS before 9am or after 8pm
- Stop suggesting after 3 ignored messages for the same gap
- Always re-check gap existence before sending
- SMS must be under 320 characters

## TODO Checklist

- [ ] Create `decision/gap-recovery.ts` with `planGapRecovery()`
- [ ] Implement gap re-validation logic (re-query before plan + before execute)
- [ ] Wire to `findAndScoreClients()` with tech-specific filtering
- [ ] Wire to `draftMessage()` with `gap_recovery_sms` type
- [ ] Add gap-level ignore tracking in guardrails
- [ ] Create execution handler for `SEND_GAP_SMS` action type
- [ ] Update `TaskCard.tsx` to render client list with individual send/skip
- [ ] Test: gap that gets filled between scan and approve → aborts gracefully
