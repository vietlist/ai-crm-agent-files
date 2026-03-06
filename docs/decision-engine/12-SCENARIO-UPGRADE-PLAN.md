# Phase 4: Scenario Planner Upgrades

**Purpose**: Wire the enricher (Llama) and advisor (Opus) into each existing scenario planner, and propagate the enriched context + strategy into the message drafter (Sonnet).
**Location**: All files in `lib/(molecules)/intelligence/decision/`

---

## Universal Pattern

Every planner gets the same 3 new lines inserted:

```typescript
import { enrichContext } from './context-enricher';
import { adviseStrategy } from './strategy-advisor';

// Inside the plan function, AFTER data gathering, BEFORE drafting:

const enriched = await enrichContext(task, businessId);
const strategy = await adviseStrategy(task, enriched, businessId);

// Pass to drafter:
const messageText = await draftMessage({
  ...existingInput,
  enrichedContext: enriched,
  strategyBrief: strategy,
});
```

Plus: propagate `enriched` and `strategy` into the `ActionPlan.context` so the frontend can display reasoning and sentiment.

---

## File-by-File Changes

### 1. `review-reply.ts`

**Current flow**:
```
fetchReview → determineToneStrategy(rating) → draftMessage(review data) → ActionPlan
```

**Upgraded flow**:
```
fetchReview + techSchedule → enrichContext(sentiment, language) → adviseStrategy(what to address)
  → draftMessage(review data + enriched + strategy) → ActionPlan with reasoning
```

**Specific changes**:
- After `readonlyQuery` for review/business, call `enrichContext(task, businessId)`
- After enrichment, call `adviseStrategy(task, enriched, businessId)`
- `determineToneStrategy()` stays as a fallback — but Opus may override tone
- Pass `enrichedContext` and `strategyBrief` to `draftMessage()`
- Add to `ActionPlan.context`:
  ```typescript
  context: {
    ...existingContext,
    reasoning: strategy.reasoning,
    sentiment: enriched.sentiment,
    keyPoints: strategy.keyPoints,
    suggestedNextMove: strategy.suggestedNextMove,
  }
  ```

### 2. `gap-recovery.ts`

**Current flow**:
```
validateGap → findClients → guardrails → draftMessage(per client) → ActionPlan with SMS actions
```

**Upgraded flow**:
```
validateGap → findClients → enrichContext(per candidate patterns) → adviseStrategy(rank clients, decide count)
  → guardrails → draftMessage(per approved client + enriched + strategy) → ActionPlan with reasoning
```

**Specific changes**:
- After `findAndScoreClients`, call `enrichContext(task, businessId)` — enricher also analyzes candidates
- Call `adviseStrategy(task, enriched, businessId)` — Opus ranks clients, recommends how many to text
- If `strategy.clientPriority` exists, **reorder candidates by Opus's ranking** (not just the client-finder score)
- Only draft messages for clients Opus says to include (respects `strategy.clientPriority`)
- Pass per-client enriched context + strategy key points into each `draftMessage()` call
- Add `reasoning` and `clientPriority` to `ActionPlan.context`

### 3. `warm-rebook.ts`

**Current flow**:
```
fetchClientHistory → guardrails → draftMessage → ActionPlan
```

**Upgraded flow**:
```
fetchClientHistory → enrichContext(client pattern) → adviseStrategy(is client due? what's the hook?)
  → if strategy.approach === "skip_not_due": return null (no action)
  → guardrails → draftMessage(with enriched + strategy) → ActionPlan with reasoning
```

**Specific changes**:
- After client data fetch, enrich and advise
- **Key upgrade**: If Opus says `skip_not_due`, return `null` — no action plan generated. This prevents nagging clients who aren't ready.
- When action proceeds, include Opus's reasoning in the plan context

### 4. `no-show-recovery.ts`

**Current flow**:
```
fetchAppointment → determineNoShowStage → draftMessage → ActionPlan
```

**Upgraded flow**:
```
fetchAppointment + clientHistory → enrichContext(unusual vs pattern) → adviseStrategy(response + timing)
  → if strategy.approach === "wait_longer": set delayed send time
  → draftMessage(with enriched + strategy) → ActionPlan with reasoning + backup client
```

**Specific changes**:
- After appointment fetch, enrich no-show context (is this unusual?)
- Opus decides: wait, text now, or escalate
- If `strategy.suggestedNextMove` mentions a backup client, add a secondary action: "Text waitlist client"
- Add timing info: `sendAt` field on the action (immediate vs delayed)
- Add `reasoning` to context: "Sarah has come 12 times and never been late..."

### 5. `coupon-manager.ts`

**Current flow**:
```
fetchCoupon → classifySituation → draftPromoSMS or suggestDeactivate → ActionPlan
```

**Upgraded flow**:
```
fetchCoupon + serviceTrends + holidays → enrichContext(why underperformed, seasonal opportunity)
  → adviseStrategy(extend? promote? pivot to new coupon?)
  → draftMessage or build new coupon proposal → ActionPlan with reasoning + proposal
```

**Specific changes**:
- Enrich with performance analysis and seasonal context
- Opus may propose a **new coupon** — add `PROPOSE_NEW_COUPON` action type:
  ```typescript
  {
    actionType: 'PROPOSE_NEW_COUPON',
    label: 'Create "Valentine\'s Glow" coupon',
    draftContent: JSON.stringify({
      name: "Valentine's Glow",
      discount: "15%",
      target: "gel services",
      validFrom: "2026-02-14",
      validTo: "2026-02-21",
    }),
    metadata: { reason: strategy.reasoning },
  }
  ```
- The `classifySituation()` function stays as a programmatic pre-filter, but Opus may override the recommendation

### 6. `tech-outreach.ts`

**Current flow**:
```
fetchTechData → findLoyalClients → guardrails → draftMessage → ActionPlan
```

**Upgraded flow**:
```
fetchTechData → enrichContext(slow day vs tech problem) → adviseStrategy(outreach vs walkin vs no-action)
  → if "no_action": return null
  → findLoyalClients → guardrails → draftMessage(with enriched + strategy) → ActionPlan
```

**Specific changes**:
- If enrichment says `normal_variance`, skip Opus and return info-only plan
- If Opus says `no_action`, return null
- If Opus says `walkin_promo`, include a different action type (`SUGGEST_WALKIN_PROMO`)
- Pass tech-specific insights into drafter

### 7. `morning-brief.ts`

**No Opus call** — morning brief is an aggregation task, not a decision task.

**Small upgrade**: Llama summarizes the day's outlook in 1-2 sentences:
```
"Today is Tuesday — historically your slowest day. 12 appointments booked.
 Sophia is at 85% capacity, Alex at 40%. Two VIP clients booked (Sarah Kim, Lisa Park)."
```

This replaces the current programmatic summary with a more natural-sounding brief.

---

## New Action Types

| Action Type | Scenario | What It Does |
|-------------|----------|-------------|
| `PROPOSE_NEW_COUPON` | coupon | Shows new coupon proposal for owner to create |
| `SUGGEST_WALKIN_PROMO` | tech_util | Suggests a walk-in promotion for the tech |
| `TEXT_WAITLIST_CLIENT` | no_show | Offers to text a waitlist backup client |

Add these to `types.ts`:
```typescript
export type ActionType =
  | 'SEND_GAP_SMS'
  | 'POST_REVIEW_REPLY'
  | 'SEND_REBOOK_SMS'
  | 'SEND_NOSHOW_SMS'
  | 'SEND_COUPON_SMS'
  | 'SEND_TECH_SMS'
  | 'FLAG_NOSHOW'
  | 'DEACTIVATE_COUPON'
  | 'EXTEND_COUPON'
  | 'PROPOSE_NEW_COUPON'      // NEW
  | 'SUGGEST_WALKIN_PROMO'    // NEW
  | 'TEXT_WAITLIST_CLIENT'    // NEW
  | 'ACKNOWLEDGE';
```

---

## ActionPlan Context Extension

```typescript
interface ActionPlanContext {
  // ... existing fields ...

  reasoning?: string;           // Opus's WHY explanation (shown in "Naily's take")
  sentiment?: SentimentAnalysis; // Llama's sentiment (shown as tags)
  keyPoints?: string[];          // Opus's key points (shown as checklist)
  suggestedNextMove?: string;    // Opus's proactive idea (shown as CTA)
  clientRanking?: ClientRank[];  // Opus's ranked client list (for multi-client cards)
}
```

---

## Build Order

All 6 scenario upgrades (items 1-6 above) are **independent of each other** and can run in **parallel**, once Phase 1 (`context-enricher.ts`) and Phase 2 (`strategy-advisor.ts`) are built.

Morning brief upgrade (item 7) has no dependency on Phase 2 — can also run in parallel.

```
   Phase 1 + 2 (serial: enricher first, then advisor)
         │
         ▼
   ┌─────────────────────────────────────────────────────┐
   │  Phase 3: drafter upgrade                           │
   │  Phase 4a: review-reply.ts upgrade                  │
   │  Phase 4b: gap-recovery.ts upgrade                  │  ALL
   │  Phase 4c: warm-rebook.ts upgrade                   │  PARALLEL
   │  Phase 4d: no-show-recovery.ts upgrade              │
   │  Phase 4e: coupon-manager.ts upgrade                │
   │  Phase 4f: tech-outreach.ts upgrade                 │
   │  Phase 4g: morning-brief.ts upgrade (Llama only)    │
   └─────────────────────────────────────────────────────┘
         │
         ▼
   Phase 5: frontend upgrade
```
