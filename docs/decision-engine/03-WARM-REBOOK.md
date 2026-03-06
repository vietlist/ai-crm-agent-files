# Plan 3: Rebook Opportunity → RUN_WARM_REBOOK

> **Phase**: 2 (PARALLEL — can run alongside Plans 1, 2, 4-6)
> **File**: `lib/(molecules)/intelligence/decision/warm-rebook.ts`
> **Depends on**: Plan 0 (shared infra) — `client-finder`, `guardrails`, `message-drafter`, `fingerprint`, `types`

---

## Context

The scanner (`naily-tasks.ts → scanRebookOpportunities()`) finds clients whose last completed appointment was 30-60 days ago and who have NOT booked anything since. These are warm leads — they liked the salon enough to come, but haven't returned.

This plan: fetch their contact info, check if their preferred tech has availability, draft a personal rebook SMS, present to owner.

## Scanner Data Available

From `NailyTask.data` when `type === 'rebook_opportunity'`:

```typescript
{
  clientCount: number;
  clients: Array<{
    userId: number;
    customerName: string;
    lastVisitDate: string;
    daysSinceVisit: number;
    lastService: string;
    lastTechName: string;
  }>;
}
```

## Decision Flow: `planWarmRebook(task, businessId)`

### Step 1: Enrich client data with phone numbers

The scanner has client names but not phone numbers. Fetch them:

```typescript
for (const client of task.data.clients) {
  const user = await readonlyQuery('user', 'findFirst', {
    where: { id: client.userId },
    select: { phoneNumber: true, firstName: true, lastName: true, metadata: true },
  }, businessId);
  
  client.phone = user.phoneNumber;
  client.firstName = user.firstName;
  client.language = detectLanguage(user, business);
}
```

### Step 2: Check tech availability (optional enrichment)

For each client's preferred tech, see if there's an open slot today or tomorrow:

```typescript
async function findNextAvailableSlot(techId: number, businessId: number): Promise<string | null> {
  // Query today + tomorrow appointments for this tech
  // Find first gap ≥ service duration
  // Return formatted slot time or null
}
```

This is optional enrichment — if we find a slot, the SMS can say "Sarah has an opening at 2 PM tomorrow." If not, keep the SMS generic: "Sarah would love to see you again."

### Step 3: Apply guardrails

For each client:

```typescript
const guardrail = await canSendSMS(client.userId, businessId);
if (!guardrail.allowed) {
  // remove from list
}

const rateLimited = await isRateLimited(client.userId, 'rebook_sms');
if (rateLimited) {
  // remove — already texted within 72h
}
```

### Step 4: Draft rebook SMS for each client

```typescript
const smsText = await draftMessage({
  messageType: 'rebook_sms',
  language: client.language,
  businessName: business.name,
  recipientFirstName: client.firstName,
  techName: client.lastTechName,
  serviceName: client.lastService,
  daysSinceVisit: client.daysSinceVisit,
  slotTime: availableSlot || undefined,  // include if found
  slotDate: availableSlot ? 'tomorrow' : undefined,
});
```

**SMS tone rules:**
- Warm, personal — "We miss you" energy
- Mention their specific tech by name
- Mention their last service
- If slot available: "Sarah has an opening at 2 PM tomorrow"
- If no slot: "We'd love to have you back — reply to book anytime"
- Never pushy: no "LIMITED TIME" or "BOOK NOW"

### Step 5: Build ActionPlan

```typescript
return {
  taskId: task.id,
  taskType: 'rebook_opportunity',
  fingerprint,
  actions: eligibleClients.map(client => ({
    id: generateActionId(),
    actionType: 'SEND_REBOOK_SMS',
    status: 'proposed',
    label: `Text ${client.firstName}`,
    draftContent: client.draftSms,
    recipients: [{
      userId: client.userId,
      name: client.customerName,
      phone: client.phone,
      score: client.score,
      language: client.language,
    }],
    metadata: {
      lastVisitDate: client.lastVisitDate,
      daysSinceVisit: client.daysSinceVisit,
      lastService: client.lastService,
      lastTechName: client.lastTechName,
    },
  })),
  context: {
    totalRebookCandidates: task.data.clientCount,
    eligibleAfterGuardrails: eligibleClients.length,
  },
  createdAt: new Date().toISOString(),
  expiresAt: /* 3 days from now */,
};
```

### Step 6: Execution (on owner approve)

1. **Send SMS** — `sendSMS(recipient.phone, action.draftContent)`
2. **Set rate limit** — `setRateLimit(userId, 'rebook_sms', 72 * 3600)`
3. **Log** — record Twilio `messageSid`
4. **Future**: If client replies → route to Naily booking flow (Twilio webhook)

## Frontend Card Layout

```
┌──────────────────────────────────────────────────────────────┐
│ 👥 REBOOK OPPORTUNITY                              MEDIUM    │
│ 5 client(s) due for rebook (last visit 35+ days ago)        │
│                                                              │
│ ▼ Expanded:                                                  │
│                                                              │
│ 1. Sarah Kim — 35 days ago (Gel Manicure with Sophia)       │
│    "Hi Sarah, it's been a while! Sophia has a 2 PM..."      │
│    [Send ✓]  [Skip]                                          │
│                                                              │
│ 2. Mike Torres — 42 days ago (Men's Haircut with June)      │
│    "Hey Mike, June was asking about you! We'd love..."       │
│    [Send ✓]  [Skip]                                          │
│                                                              │
│ [Send All]  [Edit Tone]  [Dismiss]                           │
└──────────────────────────────────────────────────────────────┘
```

## Difference from Gap Recovery

| | Gap Recovery | Warm Rebook |
|---|---|---|
| **Trigger** | Empty slot detected NOW | Client hasn't returned in 30-60 days |
| **Urgency** | Time-sensitive (gap is today/tomorrow) | Not urgent — nurture relationship |
| **Client selection** | Matches tech + service + availability | Based on past visit history |
| **SMS tone** | "We had a cancellation, spot just opened" | "We miss you, [tech] would love to see you" |
| **Slot specificity** | Always references exact time | May or may not include a specific time |

## TODO Checklist

- [ ] Create `decision/warm-rebook.ts` with `planWarmRebook()`
- [ ] Implement phone number enrichment (query `user` table by userId)
- [ ] Implement optional tech availability check
- [ ] Add `rebook_sms` prompt template to message drafter
- [ ] Create execution handler for `SEND_REBOOK_SMS` action type
- [ ] Wire guardrails (rate limit key: `rebook_sms`)
- [ ] Update `TaskCard.tsx` to render rebook client list with drafts
- [ ] Test: client with no phone number → gracefully excluded
- [ ] Test: rate-limited client → excluded with reason logged
