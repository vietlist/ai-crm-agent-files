# Plan 7: Morning Brief -> ACKNOWLEDGE

> **Phase**: 2 (PARALLEL -- but this is effectively already done)
> **File**: No new file needed -- handled inline in `decision/router.ts`
> **Depends on**: Plan 0 (shared infra) -- `types`, `fingerprint`

---

## Context

The scanner (`naily-tasks.ts -> scanBrief()`) aggregates today's appointment counts by status, active technician count, and rolls up totals from other scanners (gap count, unreplied reviews, expiring coupons, rebook candidates).

The morning brief is **info-only**. There are no actions to propose. The owner reads it and acknowledges.

## Scanner Data Available

From `NailyTask` when `type === 'morning_brief'`:

```typescript
// Already fully formatted in the task title + details:
title: "Good morning! Here's your salon brief for Friday, Feb 21"
details: "Today: 12 appointments (8 confirmed, 2 completed, 2 pending). 
         4 of 5 technicians on duty. 3 schedule gap(s) found. 
         2 review(s) need a reply. 1 coupon expiring soon."
```

## Decision Flow

In `router.ts`, when `task.type === 'morning_brief'`:

```typescript
case 'morning_brief':
  return {
    taskId: task.id,
    taskType: 'morning_brief',
    fingerprint: generateFingerprint('morning_brief', businessId.toString(), todayStr),
    actions: [{
      id: generateActionId(),
      actionType: 'ACKNOWLEDGE',
      status: 'proposed',
      label: 'Got it',
    }],
    context: {},
    createdAt: new Date().toISOString(),
    expiresAt: /* end of today */,
  };
```

That is it. No LLM. No client finder. No guardrails. No SMS.

## Fingerprint

`morning_brief:{businessId}:{date}` with 12-hour TTL. This ensures:
- One brief per business per day
- If owner refreshes multiple times, they do not get duplicate briefs

## Frontend

The brief card is already rendered correctly by the existing `TaskCard.tsx`. When expanded, it shows the summary text and a single "Got it" button that dismisses it.

## Future Enhancements (not now)

- Auto-generate a richer brief using LLM that summarizes the other tasks
- Email the brief to the owner at 8 AM (requires scheduled jobs / cron)

## TODO Checklist

- [ ] Add morning_brief case to `decision/router.ts` (3 lines of code)
- [ ] Verify fingerprint prevents duplicate briefs on refresh
