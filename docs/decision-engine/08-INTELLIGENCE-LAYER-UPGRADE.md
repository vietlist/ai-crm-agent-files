# Intelligence Layer Upgrade: From Dashboard to Receptionist

## The Problem

Right now, Naily shows **what happened** and offers a **template action**. A real receptionist does three things better:

1. **Understands WHY** something matters (not just "4 stars" but "they dinged you on wait time")
2. **Proposes a full play** (not just "here's a draft" but "here's a draft, here's why I wrote it this way, and here's the next move")
3. **Brings ideas the owner didn't ask for** (not just "coupon expired" but "holiday is coming, here's a new coupon I designed for you")

## Model Hierarchy

```
DIRECTOR (Opus 4.6) ─── Strategic reasoning
   "Why does this matter? What's the play?"
   
MANAGER (Sonnet 4.5) ─── Quality content creation
   "Write the actual SMS / review reply / coupon proposal"
   
SCOUT (Llama 3.3) ─── Lightweight analysis
   "Sentiment? Key complaint? Language detection?"
   
PROGRAM ─── GOD. All decisions, routing, guardrails, execution.
   "Who to contact, when to act, what buttons to show, what happens on click"
```

**Rule: PROGRAM is GOD.** LLMs provide language and reasoning. Programs make every decision.

## What Changes

The current flow is:

```
Scan → Deterministic rules → Sonnet drafts message → Show card
```

The upgraded flow is:

```
Scan → Llama analyzes context (sentiment, key issues) 
     → Opus reasons about the situation + proposes the play
     → Sonnet drafts the actual content
     → Program assembles the rich card → Show to owner
```

Each scenario gets a new **Context Enrichment** step between scan and action planning.

---

## The Three New Modules

### Module A: `context-enricher.ts` (Llama — lightweight extraction)

Llama reads raw data and extracts structured facts. No opinions, no strategy. Just parsing.

**Jobs:**
- Review sentiment extraction: "Client is unhappy about wait time, happy about nail quality"
- Review language detection: English / Vietnamese / mixed
- Client behavior pattern: "This customer books every 3 weeks, always gel, always with Sophia"
- Service trend detection: "Gel services up 20% this month vs last"
- Coupon performance reasoning: "This coupon underperformed because it was gel-only but 60% of your clients book acrylic"

**Why Llama**: These are extraction tasks, not creative tasks. Llama is fast (~200ms) and cheap. It reads structured data and returns structured JSON.

**Input**: Raw scanner data + relevant DB records
**Output**: Structured JSON with extracted insights

```typescript
interface EnrichedContext {
  sentiment?: {
    overall: 'positive' | 'mixed' | 'negative';
    keyPraise?: string[];    // ["nail quality", "friendly staff"]
    keyComplaint?: string[]; // ["long wait", "parking"]
  };
  clientPattern?: {
    visitFrequency: string;  // "every 3 weeks"
    preferredServices: string[];
    preferredTech: string;
    isDue: boolean;          // true if past their usual cycle
  };
  businessInsight?: string;   // "Tuesdays are your slowest day"
  seasonalContext?: string;   // "Valentine's Day is in 5 days"
  whyThisMatters?: string;    // Llama's 1-line summary of relevance
}
```

### Module B: `strategy-advisor.ts` (Opus — strategic reasoning)

Opus is the brain. It receives the enriched context and decides the **strategy** — not the words, but the approach.

**Jobs:**
- Review: "The client's real issue is wait time, not service quality. The reply should acknowledge scheduling improvements. Mention that you've added buffer time between appointments."
- Gap: "Sophia's top 3 clients are due for rebook this week. Sarah Kim is most likely — she books every 21 days and it's been 23. Lead with her. If she books, that fills 90 min of the gap."
- Coupon: "This coupon failed because it targets gel but your gel clients already book regularly. For the holiday, target NEW clients with a first-visit discount instead. Propose: 'Valentine's Glow — 20% off first visit, Feb 14-21.'"
- No-show: "Sarah has never no-showed in 12 visits. This is unusual. Don't escalate — check in gently. She might be stuck in traffic."

**Why Opus**: This requires genuine reasoning across multiple data points. It needs to connect "client visit frequency" + "tech workload" + "seasonal calendar" + "coupon performance history" into a coherent strategy. Only Opus can do this reliably.

**Input**: Scanner data + enriched context from Llama + business profile
**Output**: Strategy object with reasoning

```typescript
interface StrategyAdvice {
  reasoning: string;          // 2-3 sentences explaining the WHY
  approach: string;           // "empathetic_wait_time_acknowledgment"
  keyPointsToAddress: string[]; // ["acknowledge wait", "mention scheduling fix", "invite back"]
  suggestedNextMove?: string;   // "Propose a new coupon targeting first-time clients"
  confidence: 'high' | 'medium' | 'low';
}
```

### Module C: Enhanced `message-drafter.ts` (Sonnet — content creation)

Sonnet already drafts messages. The upgrade: it now receives the **strategy from Opus** and the **context from Llama**, so its output is 10x more specific and useful.

**Before (what Sonnet gets now):**
> "Client left 4-star review. Tone: grateful_personal. Tech: June Brown. Content: 'great service'"

**After (what Sonnet gets with upgrade):**
> "Client left 4-star review. Sentiment: positive about service quality, negative about wait time (mentioned 'took a while'). Strategy from Opus: acknowledge the wait specifically, mention that scheduling has been improved with buffer time between appointments, thank June by name for her great work. The client's actual complaint is operational, not about the tech — make sure the reply separates the two."

Sonnet produces dramatically better content when it has a clear brief.

---

## Upgraded Flow Per Scenario

### Review Reply (upgraded)

```
1. PROGRAM: Scan finds unreplied review #18 (4 stars, "great service but took a while")
2. LLAMA:   Extract sentiment → { positive: ["service quality"], negative: ["wait time"] }
3. PROGRAM: Fetch tech workload that day → June had 6 back-to-back appointments
4. OPUS:    "The real issue is wait time from overbooking. Reply should acknowledge
             the scheduling crunch, mention improvements, and thank June separately
             for service quality. Don't be generic."
5. SONNET:  Writes the reply using Opus's strategy + Llama's sentiment
6. PROGRAM: Assemble card with: original review, sentiment tags, Opus reasoning
             summary, draft reply, [Post Reply] [Edit] [Dismiss]
```

**Card shows:**
```
★★★★☆ review — June Brown
Sentiment: 👍 service quality | 👎 wait time
Why: Client loved the nail work but waited 40 min. June had 6 back-to-back
     that day — likely a scheduling crunch, not a tech issue.

Draft reply:
"We really appreciate you sharing this. June works hard to make every set
 perfect, and we're glad that showed. You're right that the wait was too
 long — we've since added buffer time between appointments to fix that.
 We'd love to have you back for a smoother experience next time."

[Post Reply]  [Edit]  [Dismiss]
```

### Gap Recovery (upgraded)

```
1. PROGRAM: Scan finds Sophia has a 2h gap (2-4 PM today)
2. PROGRAM: Client finder returns 8 candidates
3. LLAMA:   For each candidate, extract visit pattern →
            "Sarah: every 21 days, gel mani, always Sophia. Due 2 days ago."
            "Mike: every 6 weeks, haircut, any tech. Not due yet."
4. OPUS:    "Sarah is the strongest lead — she's overdue by 2 days for her
             regular gel appointment with Sophia. Lead with availability at
             her usual time (2 PM). Mike isn't due yet — skip him, he'll
             feel spammed. Recommend texting top 3 only."
5. SONNET:  Drafts personalized SMS for each approved candidate
6. PROGRAM: Assemble card with Opus reasoning + ranked client list + drafts
```

**Card shows:**
```
📅 Sophia Martinez — 2h gap today (2:00–4:00 PM)
Strategy: Sarah Kim is your strongest fill — she's 2 days past her usual
          3-week gel cycle with Sophia. Two others are good fits. Naily
          recommends texting 3 clients (not all 8 — the rest aren't due yet).

1. Sarah Kim (score: 92) — overdue by 2 days, gel manicure regular
   "Hi Sarah, Sophia has your usual 2 PM spot open today — want me to save it?"
   [Send ✓]  [Skip]

2. Lisa Park (score: 74) — visited 4 weeks ago, acrylic fill
   "Hi Lisa, Sophia has some afternoon openings today if you're up for it!"
   [Send ✓]  [Skip]

3. Amy Chen (score: 68) — visited 3 weeks ago, pedicure
   "Hey Amy, quick heads up — Sophia is free at 3 PM today..."
   [Send ✓]  [Skip]

[Approve Top 3]  [Edit Tone]  [Dismiss]
```

### Coupon (upgraded)

```
1. PROGRAM: Scan finds "Gel Coupon" expiring in 6 days, used 2/20 times
2. LLAMA:   Analyze service trends → "Gel services are 35% of bookings.
            Coupon was created 30 days ago but only emailed once."
3. PROGRAM: Check calendar → Valentine's Day is Feb 14 (5 days away)
4. OPUS:    "This coupon underperformed because it wasn't promoted. But
             instead of pushing a dying coupon, pivot to Valentine's Day.
             Propose a new 'Valentine's Glow' coupon — 15% off gel services,
             valid Feb 14-21. Target the 12 clients who booked gel in the
             last 60 days. This fills the upcoming Tuesday gap too."
5. SONNET:  Drafts the promo SMS for each target client
6. PROGRAM: Assemble card with Opus reasoning + new coupon proposal + client list
```

**Card shows:**
```
🏷 Coupon "Gel Coupon" (2IY7SI57) — expires in 6 days, only 10% used

Naily's take: This coupon underperformed because it was only shared once.
              But Valentine's Day is in 5 days — better to pivot.

💡 Naily proposes: "Valentine's Glow — 15% off gel services, Feb 14-21"
   Why: Gel is 35% of your bookings. 12 regular gel clients haven't
   booked this month. Tuesdays are your slowest day — this fills gaps.

[Create New Coupon]  [Promote Existing Instead]  [Just Deactivate Old]  [Dismiss]
```

### No-Show (upgraded)

```
1. PROGRAM: Scan finds Sarah Kim 8 min late for 2 PM appointment
2. LLAMA:   Extract client history → "12 visits, 0 no-shows, avg arrival 3 min early"
3. OPUS:    "Sarah has a perfect attendance record — this is unusual, not a pattern.
             Don't escalate. Wait 7 more minutes then send a gentle check-in.
             If she no-shows, Mike Torres from the waitlist is a perfect fill —
             same service, same tech preference."
4. SONNET:  Drafts the gentle check-in SMS
5. PROGRAM: Assemble card with client history context + Opus reasoning + draft
```

**Card shows:**
```
⚠️ Sarah Kim — 2:00 PM, 8 min late (unusual — 0 previous no-shows)

Naily's take: Sarah has come 12 times and never been late. This is likely
              traffic or an emergency, not a pattern. Recommend waiting
              7 more minutes before texting.

If she no-shows: Mike Torres (waitlist) is a match — same service,
                 same tech. Ready to text him immediately.

Draft check-in (sends at 2:15 PM):
"Hi Sarah, just checking — are you on your way? No rush, we're here!"

[Send Now]  [Wait Until 2:15]  [Skip]
```

---

## Implementation Plan

### Phase 1: Context Enricher (`decision/context-enricher.ts`) — Llama

New file. Runs per task type. Returns structured JSON.

| Task Type | What Llama Extracts |
|-----------|-------------------|
| `review_reply_needed` | Sentiment breakdown, key praise/complaints, language, emotional tone |
| `schedule_gap` | Per-candidate: visit frequency, days overdue, likelihood to book |
| `rebook_opportunity` | Visit pattern, service preference strength, tech loyalty score |
| `no_show_alert` | Client reliability history, unusual vs pattern behavior |
| `coupon_expiring` | Service category performance, promo channel effectiveness |
| `tech_utilization` | Tech specialty match, loyal client pool quality |

**Model**: `llama` — fast, cheap, structured extraction only
**Prompt pattern**: "Given this data, extract the following fields as JSON: ..."
**Max tokens**: 256 (these are short structured outputs)

### Phase 2: Strategy Advisor (`decision/strategy-advisor.ts`) — Opus

New file. Takes enriched context + business profile. Returns strategy.

| Task Type | What Opus Reasons About |
|-----------|----------------------|
| `review_reply_needed` | What's the real complaint? What should the reply address? What NOT to say? |
| `schedule_gap` | Which clients are strongest? Why? How many to text? What's the pitch angle? |
| `rebook_opportunity` | Is this client actually due? What's their emotional hook? Mention their tech? |
| `no_show_alert` | Is this unusual or a pattern? Escalate or wait? Who's the backup fill? |
| `coupon_expiring` | Why did it fail/succeed? What to do next? Propose new coupon? Target who? |
| `tech_utilization` | Is this a slow day problem or a tech problem? Outreach or walk-in promo? |

**Model**: `opus` — this is genuine reasoning across multiple data points
**Prompt pattern**: System prompt sets the Naily receptionist persona. User prompt provides all context + asks for strategy.
**Max tokens**: 512 (2-3 paragraphs of reasoning)

### Phase 3: Upgrade Message Drafter — Sonnet (enhanced prompts)

Existing file, upgraded. Sonnet now receives:
- Enriched context from Llama
- Strategy brief from Opus
- All existing structured data

The `DraftInput` type gets new fields:

```typescript
interface DraftInput {
  // ... existing fields ...
  enrichedContext?: EnrichedContext;    // from Llama
  strategyBrief?: StrategyAdvice;       // from Opus
}
```

Sonnet's prompts are updated to use these. Instead of "Write a reply for a 4-star review", it gets "Write a reply following this strategy: [Opus's reasoning]. Key points to address: [list]. Sentiment analysis: [Llama's output]."

**Model**: `sonnet` (unchanged — already correct for content creation)

### Phase 4: Upgrade Each Scenario Planner

Each `plan*()` function gets the new steps inserted:

```typescript
// Current:
const replyText = await draftMessage({ ... });

// Upgraded:
const enriched = await enrichContext(task, businessId);          // Llama
const strategy = await adviseStrategy(task, enriched, businessId); // Opus
const replyText = await draftMessage({ ..., enrichedContext: enriched, strategyBrief: strategy }); // Sonnet
```

### Phase 5: Upgrade ActionPlan + Frontend

The `ActionPlan.context` now includes:
- `reasoning: string` — Opus's explanation (shown on the card)
- `sentiment: object` — Llama's analysis (shown as tags)
- `suggestedNextMove: string` — Opus's proactive suggestion

The `TaskCard.tsx` renders these:
- Sentiment tags (thumbs up/down with labels)
- "Naily's take" section (Opus reasoning in plain language)
- Proactive proposals (new coupon, waitlist fill, etc.)

---

## Parallel vs Serial

```
SERIAL:   Phase 1 (context-enricher.ts) + Phase 2 (strategy-advisor.ts)
          Must exist before scenarios can use them.

PARALLEL: Phase 3 (drafter upgrade) + Phase 4 (all 6 scenario upgrades)
          Once phases 1-2 exist, all scenarios can be upgraded independently.

SERIAL:   Phase 5 (frontend) — after scenario upgrades land.
```

Within each task's planning, the call chain is serial:
```
Llama (enrichment, ~200ms) → Opus (strategy, ~2-3s) → Sonnet (draft, ~1-2s)
```

Total per task: ~3-5 seconds. But tasks run in parallel with each other, so the full scan+decide cycle stays under 10 seconds.

---

## Cost & Performance

| Model | Usage | Cost per call | Calls per scan |
|-------|-------|--------------|----------------|
| Llama | Context extraction | ~$0.001 | 1 per task (~25) |
| Opus | Strategic reasoning | ~$0.05 | 1 per task (~25) |
| Sonnet | Content drafting | ~$0.01 | 1 per task with actions (~10) |

Estimated cost per full scan: ~$1.50 (dominated by Opus)

To optimize: only call Opus for tasks that have actionable outcomes (skip for morning brief, expired coupons with obvious deactivate, etc.). This cuts Opus calls from 25 to ~8-10, bringing cost to ~$0.50-0.75 per scan.

---

## TODO Checklist

- [ ] Create `decision/context-enricher.ts` — Llama extraction per task type
- [ ] Create `decision/strategy-advisor.ts` — Opus reasoning per task type
- [ ] Extend `DraftInput` with enriched context + strategy fields
- [ ] Upgrade `message-drafter.ts` to use enriched prompts
- [ ] Upgrade `review-reply.ts` to use enricher + advisor
- [ ] Upgrade `gap-recovery.ts` to use enricher + advisor
- [ ] Upgrade `warm-rebook.ts` to use enricher + advisor
- [ ] Upgrade `no-show-recovery.ts` to use enricher + advisor
- [ ] Upgrade `coupon-manager.ts` to use enricher + advisor
- [ ] Upgrade `tech-outreach.ts` to use enricher + advisor
- [ ] Extend `ActionPlan.context` with reasoning + sentiment fields
- [ ] Upgrade `TaskCard.tsx` to render reasoning, sentiment tags, proactive proposals
- [ ] Add Opus cost optimization: skip reasoning for trivial tasks
- [ ] Test: full scan with enrichment pipeline, verify quality vs cost
