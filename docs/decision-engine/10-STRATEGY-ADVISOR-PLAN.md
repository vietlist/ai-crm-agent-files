# Phase 2: Strategy Advisor (`decision/strategy-advisor.ts`)

**Model**: Opus 4.6 (`model: 'opus'`)
**Purpose**: Reason about the situation and propose a strategy. Opus is the brain — it explains WHY something matters and WHAT the play should be.
**Location**: `lib/(molecules)/intelligence/decision/strategy-advisor.ts`

---

## Architecture

```
adviseStrategy(task: NailyTask, enriched: EnrichedContext, businessId: number): Promise<StrategyAdvice>
  └─ dispatches to per-type advisor
     ├─ adviseReviewStrategy(task, enriched, businessId)
     ├─ adviseGapStrategy(task, enriched, businessId)
     ├─ adviseRebookStrategy(task, enriched, businessId)
     ├─ adviseNoShowStrategy(task, enriched, businessId)
     ├─ adviseCouponStrategy(task, enriched, businessId)
     └─ adviseTechUtilStrategy(task, enriched, businessId)
```

Each advisor:
1. Gathers business profile + relevant business context from DB
2. Combines scanner data + enriched context into a briefing
3. Calls Opus with a structured system prompt defining Naily's persona
4. Parses response, validates, returns typed strategy

---

## Types

```typescript
export interface StrategyAdvice {
  reasoning: string;              // 2-3 sentences: WHY this matters to the owner
  approach: string;               // strategy label (e.g., "empathetic_wait_acknowledgment")
  keyPoints: string[];            // bullet points the content should address
  suggestedNextMove?: string;     // proactive idea (e.g., "Propose a Valentine's coupon")
  clientPriority?: ClientRank[];  // for multi-client scenarios: ranked list with reasons
  confidence: 'high' | 'medium' | 'low';
  skipReason?: string;            // if confidence is low, explain why
}

export interface ClientRank {
  clientId: number;
  clientName: string;
  rank: number;
  reason: string;     // "Overdue by 3 days for gel with Sophia"
  likelihood: 'high' | 'medium' | 'low';
}
```

---

## Naily System Prompt (shared across all advisors)

```
You are Naily, the AI receptionist for a nail salon. You think like a veteran
salon manager — you know the business, the clients, the patterns.

Your job is NOT to write messages. Your job is to THINK about the situation
and explain:
1. WHY this matters to the owner (in plain language, 2-3 sentences max)
2. WHAT the approach should be (one clear strategy)
3. KEY POINTS the response/action should address (3-5 bullets max)
4. NEXT MOVE: if there's a proactive opportunity beyond the immediate task

Rules:
- Think like a person who runs a salon, not a corporate AI
- Be specific — reference actual names, numbers, patterns
- Never be generic ("this review is important" = BAD)
- If the data doesn't support a strong strategy, say so honestly
- Never recommend discounts or freebies unprompted — the owner decides that
- When ranking clients, explain WHY each is ranked where they are
- Keep it concise — owners are busy, respect their time

Return ONLY valid JSON matching the requested schema.
```

---

## Per-Type Advisors

### `adviseReviewStrategy(task, enriched, businessId)`

**Additional DB fetch**: Tech's schedule that day (to understand if workload caused issues), business response rate (do they usually reply fast?).

**Opus prompt (user message)**:
```
Here's the situation:

Review: {rating} stars
Content: "{reviewContent}"
Technician: {techName or "not specified"}
Sentiment analysis: {JSON.stringify(enriched.sentiment)}

Business: {businessName}
{techScheduleContext — e.g., "That day, June had 6 appointments back-to-back from 10 AM-5 PM"}

Tell me:
1. What's the REAL issue in this review? (Not just the star rating — what does the client actually care about?)
2. What should the reply strategy be?
3. Key points the reply MUST address
4. Any follow-up action you'd recommend

Return JSON:
{
  "reasoning": "2-3 sentences about WHY this matters",
  "approach": "strategy_label",
  "keyPoints": ["point1", "point2", ...],
  "suggestedNextMove": "optional follow-up idea" or null,
  "confidence": "high|medium|low"
}
```

### `adviseGapStrategy(task, enriched, businessId)`

**Additional DB fetch**: Day-of-week booking trends (is today typically slow?), waitlist entries for this tech.

**Opus prompt (user message)**:
```
Here's the situation:

Technician: {techName}
Gap: {date} from {gapStart} to {gapEnd} ({durationMinutes} min)
Today's day: {dayOfWeek}
Average bookings on {dayOfWeek}s: {avgCount}

Candidate clients (from finder + enrichment):
{candidates.map(c => `- ${c.name}: ${c.pattern.visitFrequencyDays}-day cycle, last visit ${c.pattern.daysSinceLastVisit} days ago, ${c.pattern.isDue ? "OVERDUE by " + c.pattern.daysOverdue + " days" : "not due yet"}, prefers ${c.pattern.preferredServices.join(", ")}, loyalty: ${c.pattern.loyaltyLevel}`).join('\n')}

Waitlist entries: {waitlistCount}

Tell me:
1. Who are the top 3 candidates and WHY? (Consider: overdue status, loyalty, service match, likelihood to respond to same-day text)
2. How many should we text? (Don't spam — give reasoning)
3. What angle should each message take?
4. Any proactive suggestion beyond filling this gap?

Return JSON:
{
  "reasoning": "2-3 sentences about the situation",
  "approach": "strategy_label",
  "keyPoints": ["angle for each candidate"],
  "clientPriority": [{ "clientId": N, "clientName": "...", "rank": 1, "reason": "...", "likelihood": "high|medium|low" }, ...],
  "suggestedNextMove": "..." or null,
  "confidence": "high|medium|low"
}
```

### `adviseRebookStrategy(task, enriched, businessId)`

**Opus prompt (user message)**:
```
Here's the situation:

Client: {clientName}
Last visit: {daysSince} days ago for {serviceName} with {techName}
Visit pattern: {enriched.clientPattern}
Loyalty: {loyaltyLevel}

Tell me:
1. Is this client actually due for a rebook, or would texting them feel pushy?
2. If yes — what's the emotional hook? (Their tech? Their routine? A new service?)
3. Key points for the message

Return JSON:
{
  "reasoning": "...",
  "approach": "..." (e.g., "routine_nudge", "tech_loyalty_hook", "skip_not_due"),
  "keyPoints": [...],
  "confidence": "high|medium|low",
  "skipReason": "..." (only if approach is "skip_*")
}
```

**Cost optimization**: If `enriched.clientPattern.isDue === false` AND `daysOverdue <= 0`, skip Opus entirely. Return programmatic `{ reasoning: "Client is not due yet.", approach: "skip_not_due", keyPoints: [], confidence: "high", skipReason: "Client last visited X days ago, usual cycle is Y days." }`.

### `adviseNoShowStrategy(task, enriched, businessId)`

**Additional DB fetch**: Is there a waitlist client who could fill this slot?

**Opus prompt (user message)**:
```
Here's the situation:

Client: {clientName}
Appointment: {date} at {time} with {techName} for {serviceName}
Minutes late: {minutesLate}
Client history: {totalVisits} visits, {noShows} no-shows ({noShowRate * 100}%)
Assessment: {enriched.assessment — from Llama}

{waitlistContext — "Waitlist has 2 entries: Mike Torres (same service) and Amy Chen (pedicure)"}

Tell me:
1. Is this unusual (out of character) or a pattern (they do this)?
2. What's the right response? (Wait? Text? Escalate? Call?)
3. What timing makes sense? (Now? In 5 min? After 15 min?)
4. If they don't show, who fills the slot?

Return JSON:
{
  "reasoning": "...",
  "approach": "gentle_checkin" | "pattern_warning" | "wait_longer" | "escalate",
  "keyPoints": [...],
  "suggestedNextMove": "backup client info" or null,
  "confidence": "high|medium|low"
}
```

**Cost optimization**: If client has 0 previous no-shows, skip Opus — programmatically return `gentle_checkin` strategy.

### `adviseCouponStrategy(task, enriched, businessId)`

**Additional DB fetch**: Upcoming holidays/events (can be a simple date lookup), recent coupon creation history.

**Opus prompt (user message)**:
```
Here's the situation:

Coupon: "{code}" — {discount}
Created: {createdAt}, Expires: {expiresAt} ({daysLeft} days left)
Usage: {used}/{maxUses} ({percentUsed}%)
Target service: {serviceCategory or "all services"}
Performance analysis: {enriched.performanceNote}

Business context:
- Today: {today} ({dayOfWeek})
- Upcoming dates: {nearbyHolidays — e.g., "Valentine's Day in 5 days"}
- Recent booking trends: {trendSummary}
- Active coupons: {otherActiveCoupons.length}

Tell me:
1. Why did this coupon underperform (or overperform)?
2. Should the owner: extend it, promote it more, deactivate it, or create a new one?
3. If a new coupon — what would you propose? (Name, discount, target, duration)
4. Who should receive promotion SMS?

Return JSON:
{
  "reasoning": "...",
  "approach": "extend" | "promote_existing" | "deactivate_create_new" | "deactivate_only" | "acknowledge",
  "keyPoints": [...],
  "suggestedNextMove": "new coupon proposal details" or null,
  "confidence": "high|medium|low"
}
```

### `adviseTechUtilStrategy(task, enriched, businessId)`

**Opus prompt (user message)**:
```
Here's the situation:

Technician: {techName}
Utilization today: {percent}%
Average utilization (30-day): {avgPercent}%
Average on {dayOfWeek}s: {dayAvgPercent}%
Problem type: {enriched.problemType — "slow_day" vs "tech_specific" vs "normal_variance"}
Strongest services: {enriched.strongestServices}
Loyal client pool: {loyalClientCount} clients who prefer this tech

Tell me:
1. Is this worth acting on or normal variance?
2. If action needed — outreach to loyal clients? Walk-in promo? Scheduling change?
3. Key points for any message

Return JSON:
{
  "reasoning": "...",
  "approach": "client_outreach" | "walkin_promo" | "schedule_adjustment" | "no_action",
  "keyPoints": [...],
  "suggestedNextMove": "..." or null,
  "confidence": "high|medium|low"
}
```

**Cost optimization**: If `enriched.problemType === 'normal_variance'`, skip Opus. Return programmatic `no_action`.

---

## Cost Optimization Summary

Opus is the most expensive call. Skip it when the answer is obvious:

| Scenario | Skip Condition | Programmatic Default |
|----------|---------------|---------------------|
| Rebook | Client not due (daysOverdue <= 0) | `skip_not_due` |
| No-show | Client has 0 previous no-shows | `gentle_checkin` |
| Tech util | Problem type is `normal_variance` | `no_action` |
| Morning brief | Always | No Opus needed |
| Coupon (expired) | `daysLeft < 0` AND `usedCount < 3` | `deactivate_only` |

Expected savings: ~40-50% of Opus calls skipped.

---

## Error Handling

- **Opus parse failure**: Retry once with "Return ONLY valid JSON, no other text" appended. If still fails, return default strategy with `confidence: 'low'`.
- **Opus timeout (> 15s)**: Fall back to Sonnet for strategy (lower quality but faster). Log warning.
- **Opus rate limit**: Queue and retry with exponential backoff (max 3 retries).

## Performance Target

- Each Opus call: 2-5 seconds (acceptable — this is deep reasoning)
- Tasks run in parallel, so 10 tasks × 3s = ~3s total (not 30s)
- With optimizations (skipping obvious cases): ~60% of tasks skip Opus entirely

## Dependencies

- Phase 1 output (`EnrichedContext` from `context-enricher.ts`)
- `lib/(atoms)/ai/bedrock.ts` (generateText with model: 'opus')
- `lib/businessDb.ts` (readonlyQuery for additional context)

## Build Order

**Phase 2** — depends on Phase 1 types (but Phase 1 can be a stub returning defaults during development). Can begin development in parallel with Phase 1 using mock enriched context.
