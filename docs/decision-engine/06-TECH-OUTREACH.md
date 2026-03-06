# Plan 6: Tech Utilization -> RUN_TARGETED_OUTREACH

> **Phase**: 2 (PARALLEL with Plans 1-5)
> **File**: `lib/(molecules)/intelligence/decision/tech-outreach.ts`
> **Depends on**: Plan 0 (shared infra) -- `client-finder`, `guardrails`, `message-drafter`, `fingerprint`, `types`

---

## Context

The scanner (`naily-tasks.ts -> scanTechUtilization()`) computes each technician's booked minutes vs available time for today. Techs with < 30% utilization are flagged.

This plan: for underutilized techs, find clients who are loyal to that specific tech and propose targeted outreach. This is closely related to Gap Recovery (Plan 1) but the angle is tech-specific rather than slot-specific.

## Scanner Data Available

From `NailyTask.data` when `type === 'tech_utilization'`:

```typescript
{
  techId: number;
}
```

Additional from `NailyTask`:
- `title`: "Sophia Martinez is only 12% booked today -- 7h open"
- `details`: appointment count, booked minutes, available minutes

## Decision Flow: `planTechOutreach(task, businessId)`

### Step 1: Check if Gap Recovery already covers this tech

Before generating outreach, check if there are already gap recovery plans for this tech today. If yes, merge rather than duplicate.

```typescript
// Check if gap recovery fingerprints exist for this tech today
const gapFingerprints = [
  generateFingerprint('schedule_gap', `${techId}:${todayStr}`, todayStr),
];
const gapAlreadyCovered = await isAlreadyActioned(gapFingerprints[0]);
```

If gap recovery is already handling this tech's empty slots, this plan can either:
- **Skip entirely** (gap recovery is the primary mechanism)
- **Add supplementary action** (e.g. suggest a social media post featuring this tech)

### Step 2: Find tech-loyal clients

```typescript
const loyalClients = await findAndScoreClients({
  businessId,
  techId: task.data.techId,     // FILTER: only clients who've booked with this tech
  minDaysSinceVisit: 14,        // not too recent
  maxDaysSinceVisit: 90,
  excludeRecentBookings: true,
  limit: 8,
});
```

The scoring in `findAndScoreClients` already gives a +20 bonus for same-tech history, so these clients will naturally rank high.

### Step 3: Apply guardrails

```typescript
const eligible = [];
for (const client of loyalClients) {
  const canSend = await canSendSMS(client.userId, businessId);
  if (!canSend.allowed) continue;
  
  const rateLimited = await isRateLimited(client.userId, 'tech_outreach_sms');
  if (rateLimited) continue;
  
  eligible.push(client);
}
```

### Step 4: Draft outreach messages

```typescript
for (const client of eligible.slice(0, 5)) {
  const smsText = await draftMessage({
    messageType: 'tech_outreach_sms',
    language: client.language,
    businessName: business.name,
    recipientFirstName: client.name.split(' ')[0],
    techName: techName,
    serviceName: client.lastServiceName,
    slotDate: 'today',
  });
  client.draftSms = smsText;
}
```

**SMS tone for tech outreach:**
- Focus on the relationship: "[Tech] has availability today"
- Never frame as "we're slow" -- frame as "special opening"
- Mention the client's usual service
- Keep casual and personal

### Step 5: Build ActionPlan

```typescript
return {
  taskId: task.id,
  taskType: 'tech_utilization',
  fingerprint,
  actions: eligible.map(client => ({
    id: generateActionId(),
    actionType: 'SEND_TECH_OUTREACH_SMS',
    status: 'proposed',
    label: `Text ${client.name.split(' ')[0]}`,
    draftContent: client.draftSms,
    recipients: [{
      userId: client.userId,
      name: client.name,
      phone: client.phone,
      score: client.score,
      language: client.language,
    }],
    metadata: { techId, techName },
  })),
  context: {
    techName,
    utilizationPct: task.data.utilizationPct || 0,
    bookedMinutes: task.data.bookedMinutes || 0,
    totalCandidatesFound: loyalClients.length,
    gapRecoveryActive: gapAlreadyCovered,
  },
  createdAt: new Date().toISOString(),
  expiresAt: /* end of today */,
};
```

### Step 6: Execution

1. **Send SMS** via `sendSMS()`
2. **Set rate limit** -- `setRateLimit(userId, 'tech_outreach_sms', 72 * 3600)`
3. **Log** result

## Relationship to Other Plans

| Plan | Relationship |
|------|-------------|
| **Gap Recovery** (Plan 1) | Gap Recovery targets specific time slots. Tech Outreach targets the tech's loyal clients regardless of specific slot. If Gap Recovery already covers this tech, Tech Outreach may skip or only add supplementary actions. |
| **Warm Rebook** (Plan 3) | Rebook targets clients based on days-since-visit. Tech Outreach targets based on tech loyalty. A client could appear in both -- guardrails (rate limits) prevent double-texting. |

The `canSendSMS()` guardrail and 72-hour rate limit per client prevent any client from receiving multiple messages from different plans on the same day.

## Frontend Card Layout

```
+--------------------------------------------------------------+
| TECH UTILIZATION                                     LOW     |
| Sophia Martinez is only 12% booked today -- 7h open         |
|                                                              |
| v Expanded:                                                  |
| Sophia has 1 appointment today (58 min). 7h open.            |
| Naily found 5 of Sophia's regular clients available:         |
|                                                              |
| 1. Sarah K. (score: 85, last visit 3 wks ago)               |
|    "Hi Sarah, Sophia has some openings today..."              |
|    [Send]  [Skip]                                            |
|                                                              |
| 2. Lisa M. (score: 72, last visit 5 wks ago)                |
|    "Hey Lisa, quick heads up -- Sophia is free today..."     |
|    [Send]  [Skip]                                            |
|                                                              |
| [Send All]  [Dismiss]                                        |
+--------------------------------------------------------------+
```

## TODO Checklist

- [ ] Create `decision/tech-outreach.ts` with `planTechOutreach()`
- [ ] Implement gap recovery overlap detection (avoid duplicate outreach)
- [ ] Wire to `findAndScoreClients()` with tech-specific filtering
- [ ] Add `tech_outreach_sms` template to message drafter
- [ ] Create execution handler for `SEND_TECH_OUTREACH_SMS`
- [ ] Wire guardrails (rate limit key: `tech_outreach_sms`)
- [ ] Test: tech already covered by gap recovery -> skip or reduce actions
- [ ] Test: client appears in both rebook and tech outreach -> only one SMS sent
