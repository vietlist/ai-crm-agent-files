# Plan 4: No-Show Alert -> RUN_NO_SHOW_RECOVERY

> **Phase**: 2 (PARALLEL with Plans 1-3, 5-6)
> **File**: `lib/(molecules)/intelligence/decision/no-show-recovery.ts`
> **Depends on**: Plan 0 (shared infra) -- `guardrails`, `message-drafter`, `fingerprint`, `types`

---

## Context

The scanner (`naily-tasks.ts -> scanNoShows()`) finds today's confirmed/pending appointments where `start_time` has passed but `checked_in_at` is null. It calculates `minutesLate`.

This plan: determine escalation stage based on how late they are, draft the appropriate message, present recovery options to the owner. When a client is marked as no-show, the freed slot feeds back into gap recovery on the next scan.

## Scanner Data Available

From `NailyTask.data` when `type === 'no_show_alert'`:

```typescript
{
  appointmentId: number;
}
```

Additional from `NailyTask`:
- `title`: "Sarah Kim's 2:00 PM appointment -- not checked in (25 min late)"
- `details`: includes customer name, time slot, amount, minutes late

## Decision Flow: `planNoShowRecovery(task, businessId)`

### Step 1: Fetch appointment details + customer contact

```typescript
const appointment = await readonlyQuery('appointment', 'findFirst', {
  where: { id: task.data.appointmentId },
  select: {
    id: true, status: true, start_time: true, end_time: true,
    scheduled_date: true, total_amount: true, payment_status: true,
    customer_id: true, checked_in_at: true,
    participants: { select: { user_id: true, guest_name: true } },
    services: { select: { technician_id: true, service_id: true } },
  },
}, businessId);

// Abort if already checked in (race condition)
if (appointment.checked_in_at) return null;

// Get customer phone
const userId = appointment.participants?.[0]?.user_id;
let phone: string | null = null;
let firstName = 'there';
if (userId) {
  const user = await readonlyQuery('user', 'findFirst', {
    where: { id: userId },
    select: { phoneNumber: true, firstName: true, metadata: true },
  }, businessId);
  phone = user?.phoneNumber;
  firstName = user?.firstName || 'there';
}
```

### Step 2: Determine escalation stage (DETERMINISTIC -- no LLM)

```typescript
function determineNoShowStage(minutesLate: number): 'GENTLE_CHECKIN' | 'GRACE_PERIOD' | 'MARK_NO_SHOW' {
  if (minutesLate < 15) return 'GENTLE_CHECKIN';
  if (minutesLate < 30) return 'GRACE_PERIOD';
  return 'MARK_NO_SHOW';
}
```

| Minutes Late | Stage | Behavior |
|-------------|-------|----------|
| 0-14 | `GENTLE_CHECKIN` | Friendly "are you on your way?" text |
| 15-29 | `GRACE_PERIOD` | "We're holding your spot, let us know" text |
| 30+ | `MARK_NO_SHOW` | Flag as no-show, free the slot, notify owner |

### Step 3: Check money guard

```typescript
const hasPayment = appointment.payment_status === 'paid' || 
                   appointment.payment_status === 'deposit_paid';

// If money is involved, NEVER auto-send -- always require owner decision
// This prevents legal/charge disputes
const requiresOwnerDecision = hasPayment;
```

### Step 4: Draft stage-appropriate message

```typescript
if (stage === 'GENTLE_CHECKIN' && phone) {
  const smsText = await draftMessage({
    messageType: 'noshow_gentle_sms',
    language: detectLanguage(user, business),
    businessName: business.name,
    recipientFirstName: firstName,
    slotTime: formatTo12h(appointment.start_time),
  });
}

if (stage === 'GRACE_PERIOD' && phone) {
  const smsText = await draftMessage({
    messageType: 'noshow_grace_sms',
    language: detectLanguage(user, business),
    businessName: business.name,
    recipientFirstName: firstName,
    slotTime: formatTo12h(appointment.start_time),
  });
}
```

**SMS tone rules by stage:**

| Stage | Tone | Example |
|-------|------|---------|
| GENTLE | Casual check-in, zero guilt | "Hi Sarah, just checking -- are you on your way for your 2 PM? We're ready for you!" |
| GRACE | Helpful, offers reschedule | "Hi Sarah, we're holding your 2 PM spot. If plans changed, no worries -- reply and we'll reschedule." |
| NO_SHOW | No SMS to client -- owner notification only | Owner sees: "Sarah Kim marked as no-show. This is their 2nd no-show. Slot freed for gap recovery." |

### Step 5: Count historical no-shows for this customer

```typescript
let noShowCount = 0;
if (appointment.customer_id) {
  noShowCount = await readonlyQuery('appointment', 'count', {
    where: {
      customer_id: appointment.customer_id,
      status: 'no_show',
    },
  }, businessId) as number;
}
```

### Step 6: Build ActionPlan

```typescript
const actions: ProposedAction[] = [];

if (stage === 'GENTLE_CHECKIN' && phone) {
  actions.push({
    id: generateActionId(),
    actionType: 'SEND_NOSHOW_CHECKIN_SMS',
    status: 'proposed',
    label: 'Send check-in text',
    draftContent: gentleSms,
    recipients: [{ userId, name: firstName, phone, language }],
    metadata: { appointmentId, stage: 'GENTLE_CHECKIN' },
  });
}

if (stage === 'GRACE_PERIOD' && phone) {
  actions.push({
    id: generateActionId(),
    actionType: 'SEND_NOSHOW_CHECKIN_SMS',
    status: 'proposed',
    label: 'Send grace period text',
    draftContent: graceSms,
    recipients: [{ userId, name: firstName, phone, language }],
    metadata: { appointmentId, stage: 'GRACE_PERIOD' },
  });
}

if (stage === 'MARK_NO_SHOW') {
  actions.push({
    id: generateActionId(),
    actionType: 'FLAG_NOSHOW',
    status: 'proposed',
    label: 'Mark as no-show',
    metadata: {
      appointmentId,
      customerId: appointment.customer_id,
      noShowCount: noShowCount + 1,
      hasPayment,
      freedSlot: { start: appointment.start_time, end: appointment.end_time },
    },
  });
}

return {
  taskId: task.id,
  taskType: 'no_show_alert',
  fingerprint,
  actions,
  context: {
    customerName: firstName,
    minutesLate,
    stage,
    noShowHistory: noShowCount,
    hasPayment,
    appointmentValue: appointment.total_amount,
  },
  createdAt: new Date().toISOString(),
  expiresAt: /* end of today */,
};
```

### Step 7: Execution

**For `SEND_NOSHOW_CHECKIN_SMS`:**
1. Send SMS via `sendSMS()`
2. Log result

**For `FLAG_NOSHOW`:**
1. Call business-backend API: `PATCH {BUSINESS_BACKEND_URL}/api/appointments/{id}` with `{ status: 'no_show' }`
2. The freed slot will be picked up by the next `scanGaps()` run -- feeds into Gap Recovery
3. If `noShowCount >= 3` -- add `high_no_show_risk` to customer tags (via business-backend API)

**If appointment has payment captured:**
- Card shows warning: "This appointment has a payment of $XX. Require owner decision before any action."
- No auto-send even in future `SEMI_AUTO` mode

## Feedback Loop: No-Show -> Gap Recovery

When a no-show is confirmed, the slot becomes a gap. The next time `runNailyTaskScan()` runs (or on manual refresh), `scanGaps()` will detect the newly freed slot and Gap Recovery (Plan 1) takes over to fill it.

```
No-Show Detected -> Owner marks no-show -> Slot freed -> 
  -> Next scan -> Gap detected -> Gap Recovery proposes clients -> 
  -> Owner approves -> SMS sent -> Slot filled
```

## Frontend Card Layout

### Stage: GENTLE (< 15 min late)
```
+--------------------------------------------------------------+
| ! NO-SHOW ALERT                                    HIGH      |
| Sarah Kim's 2:00 PM appointment -- not checked in (8 min)   |
|                                                              |
| v Expanded:                                                  |
| Sarah was booked 2:00 PM-3:00 PM ($45). No check-in yet.    |
|                                                              |
| Draft check-in text:                                         |
| "Hi Sarah, just checking -- are you on your way for your     |
|  2 PM? We're ready for you!"                                 |
|                                                              |
| [Send Check-in]  [Wait]  [Dismiss]                           |
+--------------------------------------------------------------+
```

### Stage: MARK_NO_SHOW (30+ min late)
```
+--------------------------------------------------------------+
| ! NO-SHOW ALERT                                    HIGH      |
| Sarah Kim's 2:00 PM appointment -- 35 min late              |
|                                                              |
| v Expanded:                                                  |
| Sarah has not checked in. This would be her 2nd no-show.     |
| Appointment value: $45 (unpaid).                             |
|                                                              |
| [Mark No-Show & Free Slot]  [Send Grace Text]  [Wait]       |
+--------------------------------------------------------------+
```

## TODO Checklist

- [ ] Create `decision/no-show-recovery.ts` with `planNoShowRecovery()`
- [ ] Implement `determineNoShowStage()` rule function
- [ ] Add `noshow_gentle_sms` and `noshow_grace_sms` templates to message drafter
- [ ] Implement payment guard check (`payment_status`)
- [ ] Implement no-show history count query
- [ ] Create execution handler for `SEND_NOSHOW_CHECKIN_SMS` action type
- [ ] Create execution handler for `FLAG_NOSHOW` action type (business-backend API)
- [ ] Confirm business-backend appointment status update API exists
- [ ] Update `TaskCard.tsx` to show stage-appropriate controls
- [ ] Test: appointment that gets checked in between scan and approve aborts
- [ ] Test: paid appointment shows payment warning
