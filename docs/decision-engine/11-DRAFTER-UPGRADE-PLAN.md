# Phase 3: Message Drafter Upgrade

**Model**: Sonnet 4.5 (`model: 'sonnet'`) — unchanged
**Purpose**: Upgrade existing drafter to consume Llama's enriched context + Opus's strategy brief, producing dramatically more specific and useful content.
**Location**: `lib/(molecules)/intelligence/decision/message-drafter.ts` (modify existing)

---

## What Changes

### Extended `DraftInput`

Add two new optional fields:

```typescript
export interface DraftInput {
  // ... all existing fields stay the same ...

  enrichedContext?: EnrichedContext;  // from context-enricher.ts (Llama output)
  strategyBrief?: StrategyAdvice;    // from strategy-advisor.ts (Opus output)
}
```

Both are optional — backward compatible. When present, they inject richer context into Sonnet's prompts.

### Upgraded `buildSystemPrompt()`

The system prompt gains a new section when strategy is available:

```
CURRENT SYSTEM PROMPT:
"You write messages for a salon. Strict rules: [existing rules]"

ADDED WHEN strategyBrief IS PROVIDED:
"You have been given a strategy brief from a senior salon consultant. Follow it closely:
- The approach is: {strategyBrief.approach}
- Key points to address: {strategyBrief.keyPoints.join('; ')}
- The reasoning behind this strategy: {strategyBrief.reasoning}
Your message MUST address these specific points. Do NOT fall back to generic templates."
```

### Upgraded `buildUserPrompt()`

Each message type's user prompt adds sentiment and strategy context when available.

**Example: `review_reply` (current)**:
```
A client left a 4-star review for "Pretty Nails":
"great service but took a while"
Technician: June Brown
Tone strategy: grateful_personal. Write a public reply from the business.
```

**Example: `review_reply` (upgraded)**:
```
A client left a 4-star review for "Pretty Nails":
"great service but took a while"
Technician: June Brown

Sentiment analysis:
- Overall: mixed (score: 7/10)
- Praised: nail quality, June's friendliness
- Complained: wait time
- Emotional tone: "satisfied with service but frustrated by the wait"

Strategy from consultant:
- Approach: empathetic_wait_acknowledgment
- Key points: (1) Thank June by name for service quality, (2) Acknowledge the wait
  was too long specifically, (3) Mention concrete scheduling improvement (added buffer
  time between appointments), (4) Invite them back with confidence the experience
  will be smoother
- Do NOT: be generic ("thank you for your feedback"), name the tech in a negative
  way, offer discounts

Write a public reply from the business that follows this strategy precisely.
```

---

## Per-Type Prompt Upgrades

### `gap_recovery_sms`

**Added context**:
```
Client profile:
- Visit cycle: every {visitFrequencyDays} days (currently {daysOverdue} days overdue)
- Preferred service: {preferredServices}
- Loyalty: {loyaltyLevel}
- Preferred tech: {preferredTechName}

Strategy:
- {strategyBrief.reasoning}
- Angle: {keyPoints for this specific client}
```

### `rebook_sms`

**Added context**:
```
Client pattern: visits every {visitFrequencyDays} days. Currently {daysOverdue} overdue.
Loyalty level: {loyaltyLevel}

Strategy: {approach}
- {keyPoints}
{if approach === "skip_not_due": "DO NOT write a message — client is not ready."}
```

### `noshow_gentle_sms` / `noshow_grace_sms`

**Added context**:
```
Client reliability: {totalVisits} visits, {noShowRate}% no-show rate
Assessment: {enriched assessment — "First-time miss, likely external reason"}

Strategy: {approach}
- {keyPoints}
{if approach === "wait_longer": "This message will be sent later — make it clear we held the spot."}
```

### `coupon_promo_sms`

**Added context**:
```
Coupon performance: {used}/{maxUses} used ({percentUsed}%)
Why it underperformed: {enriched.performanceNote}

Strategy: {approach}
{if approach === "deactivate_create_new": "Don't promote this coupon — instead tease the new one: {suggestedNextMove}"}
{if approach === "promote_existing": "Push this coupon — it's underexposed, not unwanted."}
```

### `tech_outreach_sms`

**Added context**:
```
Tech insight: {enriched.insight}
Problem type: {enriched.problemType}
Client is a {loyaltyLevel} client of this tech.

Strategy: {approach}
- {keyPoints}
```

---

## Implementation Steps

1. **Add types**: Import `EnrichedContext` and `StrategyAdvice` into `message-drafter.ts`
2. **Extend `DraftInput`**: Add optional `enrichedContext` and `strategyBrief` fields
3. **Update `buildSystemPrompt()`**: Append strategy section when `strategyBrief` is present
4. **Update `buildUserPrompt()`**: Add sentiment/pattern/strategy context per message type
5. **No changes to `draftMessage()` function signature** — it still takes `DraftInput` and returns `string`
6. **No model change** — Sonnet stays as the content creator

## Backward Compatibility

All new fields are optional. Existing callers that don't provide `enrichedContext` or `strategyBrief` get the exact same behavior as today. Zero breaking changes.

## Dependencies

- Phase 1 types (`EnrichedContext`)
- Phase 2 types (`StrategyAdvice`)
- Both only as type imports — the actual enrichment/strategy calls happen in the scenario planners (Phase 4), not in the drafter itself.

## Build Order

**Phase 3** — can be built in parallel with Phase 4 scenario upgrades once the types from Phase 1 and Phase 2 are defined. The drafter upgrade is purely about accepting richer inputs and building better prompts — it doesn't call Llama or Opus directly.
