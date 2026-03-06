# Build Order v2 — Full Naily Intelligence Layer

## Everything That Exists (DONE)

| # | Component | File(s) | Status |
|---|-----------|---------|--------|
| 0A | Action types | `decision/types.ts` | DONE |
| 0B | Fingerprint/dedupe | `decision/fingerprint.ts` | DONE |
| 0C | Client finder + scorer | `decision/client-finder.ts` | DONE |
| 0D | Guardrail checker | `decision/guardrails.ts` | DONE |
| 0E | Message drafter (Sonnet) | `decision/message-drafter.ts` | DONE |
| 0F | Decision router | `decision/router.ts` | DONE |
| 1 | Gap Recovery scanner + planner | `naily-tasks.ts` + `decision/gap-recovery.ts` | DONE |
| 2 | Review Reply scanner + planner | `naily-tasks.ts` + `decision/review-reply.ts` | DONE |
| 3 | Warm Rebook scanner + planner | `naily-tasks.ts` + `decision/warm-rebook.ts` | DONE |
| 4 | No-Show Recovery scanner + planner | `naily-tasks.ts` + `decision/no-show-recovery.ts` | DONE |
| 5 | Coupon Manager scanner + planner | `naily-tasks.ts` + `decision/coupon-manager.ts` | DONE |
| 6 | Tech Outreach scanner + planner | `naily-tasks.ts` + `decision/tech-outreach.ts` | DONE |
| 7 | Morning Brief scanner + planner | `naily-tasks.ts` + `decision/router.ts` (inline) | DONE |
| - | Tasks API endpoint | `app/api/intelligence/tasks/route.ts` | DONE |
| - | Execute API endpoint | `app/api/intelligence/tasks/execute/route.ts` | DONE |
| - | Frontend (cards + categories + filters) | `page.tsx` + `TaskCard.tsx` | DONE |

---

## What Needs Building — Two Tracks

### Track A: Intelligence Layer Upgrade (make existing 7 scanners smarter)
Plans: `08-INTELLIGENCE-LAYER-UPGRADE.md`, `09-CONTEXT-ENRICHER-PLAN.md`, `10-STRATEGY-ADVISOR-PLAN.md`, `11-DRAFTER-UPGRADE-PLAN.md`, `12-SCENARIO-UPGRADE-PLAN.md`, `13-FRONTEND-UPGRADE-PLAN.md`

### Track B: New Features (3 new scanners + planners)
Plans: `14-EOD-REPORT.md`, `15-MARKETING-ADVISOR.md`, `16-WALKIN-ADVISOR.md`

---

## Full Dependency Graph

```
                    ┌───────────────────────────────┐
                    │  PREREQUISITE (Serial, tiny)   │
                    │                                │
                    │  P0: Add sales_material to     │
                    │      ALLOWED_MODELS in         │
                    │      businessDb.ts              │
                    │      (needed by EOD Report)     │
                    └──────────────┬────────────────┘
                                   │
        ┌──────────────────────────┼────────────────────────────┐
        │                          │                             │
        ▼                          ▼                             ▼
┌───────────────┐    ┌───────────────────────┐    ┌──────────────────────┐
│ TRACK A       │    │ TRACK B-1             │    │ TRACK B-2 + B-3      │
│ Intelligence  │    │ EOD Report            │    │ Marketing + Walk-In  │
│ Upgrade       │    │ Plan 14               │    │ Plans 15, 16         │
│               │    │                       │    │                      │
│ Serial first: │    │ 1. Scanner            │    │ PARALLEL:            │
│ A1: Enricher  │    │ 2. Planner            │    │                      │
│ A2: Advisor   │    │ 3. Router wiring      │    │ B-2: Marketing       │
│               │    │ 4. Frontend card      │    │   1. Scanner (6 det) │
│ Then parallel:│    │                       │    │   2. Planner         │
│ A3: Drafter+  │    │ No dependency on      │    │   3. New msg types   │
│ A4a: Review   │    │ Track A (enricher     │    │   4. Router wiring   │
│ A4b: Gap      │    │ and advisor are       │    │   5. Frontend card   │
│ A4c: Rebook   │    │ optional upgrades,    │    │                      │
│ A4d: NoShow   │    │ not required for      │    │ B-3: Walk-In         │
│ A4e: Coupon   │    │ basic EOD report)     │    │   1. Scanner         │
│ A4f: TechUtil │    │                       │    │   2. Client lookup   │
│ A4g: Brief    │    │                       │    │   3. Tech availability│
│               │    │                       │    │   4. Planner          │
│ Then serial:  │    │                       │    │   5. Router wiring    │
│ A5: Frontend  │    │                       │    │   6. Frontend card    │
└───────────────┘    └───────────────────────┘    └──────────────────────┘
```

---

## SERIAL vs PARALLEL — Clear Rules

### What MUST be serial (order matters)

```
1. P0: Add sales_material to ALLOWED_MODELS
       ↓ (must finish before EOD scanner can query it)

2. Track A internal ordering:
   A1: context-enricher.ts (Llama)     ← must exist first
       ↓
   A2: strategy-advisor.ts (Opus)      ← depends on enricher types
       ↓
   A3-A4: drafter upgrade + all 7 scenario upgrades  ← depend on A1+A2
       ↓
   A5: frontend upgrade  ← depends on scenario planners producing new context fields
```

### What CAN run in parallel

```
┌──────────────────────────────────────────────────────────────────┐
│  ALL THREE TRACKS ARE INDEPENDENT OF EACH OTHER                  │
│                                                                  │
│  Track A (intelligence upgrade) ← makes existing stuff SMARTER   │
│  Track B-1 (EOD report)         ← NEW feature, independent       │
│  Track B-2 (marketing)          ← NEW feature, independent       │
│  Track B-3 (walk-in)            ← NEW feature, independent       │
│                                                                  │
│  You can assign 4 different agents to work on all 4 in parallel. │
│  They share files (naily-tasks.ts, router.ts, types.ts,          │
│  fingerprint.ts, TaskCard.tsx, page.tsx) but touch DIFFERENT      │
│  SECTIONS of those files, so merge conflicts are minimal.         │
└──────────────────────────────────────────────────────────────────┘
```

```
Within Track B, all 3 features are also parallel:

  B-1: EOD Report    ──┐
  B-2: Marketing     ──┼── ALL PARALLEL (no shared dependencies)
  B-3: Walk-In       ──┘
```

```
Within Track A, Phase 3+4 scenario upgrades are parallel:

  A4a: review-reply upgrade   ──┐
  A4b: gap-recovery upgrade   ──┤
  A4c: warm-rebook upgrade    ──┤
  A4d: no-show upgrade        ──┼── ALL PARALLEL (share A1+A2 but independent)
  A4e: coupon upgrade         ──┤
  A4f: tech-outreach upgrade  ──┤
  A4g: morning-brief upgrade  ──┘
```

---

## Recommended Build Sequence (for one agent doing it all)

If you're building everything sequentially with one agent, here's the optimal order:

### Sprint 1: Quick wins — New features (Track B)

**Why first**: These add entirely new capabilities. The intelligence upgrade (Track A) makes existing stuff better but doesn't add new features.

```
Step 1: P0 — Add sales_material to ALLOWED_MODELS                     [5 min]
Step 2: B-1 — EOD Report (scanner + planner + router + frontend)       [2-3 hrs]
Step 3: B-3 — Walk-In Advisor (scanner + planner + router + frontend)  [2-3 hrs]
Step 4: B-2 — Marketing Advisor (scanner + planner + router + frontend)[3-4 hrs]
```

**After Sprint 1**: `npm run build` + test all 10 task types working.

### Sprint 2: Intelligence upgrade (Track A)

**Why second**: Makes all 10 scanners dramatically smarter.

```
Step 5: A1 — context-enricher.ts (Llama extraction)                    [2-3 hrs]
Step 6: A2 — strategy-advisor.ts (Opus reasoning)                      [2-3 hrs]
Step 7: A3 — message-drafter.ts upgrade (enhanced prompts)             [1-2 hrs]
Step 8: A4 — All 7 scenario planners upgraded (can be parallelized)    [4-6 hrs]
Step 9: A5 — Frontend upgrade (reasoning, sentiment tags, proposals)   [2-3 hrs]
```

**After Sprint 2**: `npm run build` + test enriched task cards with Opus reasoning.

---

## Shared File Modifications Summary

These files get touched by MULTIPLE plans. If running agents in parallel, each agent should modify ONLY its designated section:

### `lib/(molecules)/intelligence/naily-tasks.ts`
- **B-1**: Add `scanEODReport()` + `EODData` type + wire into `runNailyTaskScan()` + format
- **B-2**: Add `scanMarketingOpportunities()` + 6 detection functions + `MarketingOpportunity` type + wire + format
- **B-3**: Add `scanWalkIns()` + `WalkInInfo`/`TechSlot` types + helpers + wire + format

### `lib/(molecules)/intelligence/decision/router.ts`
- **B-1**: Add `eod_report` to `PLAN_DISPATCH` + `buildEntityId()` + import
- **B-2**: Add `marketing_opportunity` to `PLAN_DISPATCH` + `buildEntityId()` + import
- **B-3**: Add `walkin_detected` to `PLAN_DISPATCH` + `buildEntityId()` + import

### `lib/(molecules)/intelligence/decision/types.ts`
- **B-2**: Add `REQUEST_SOCIAL_POST`, `REQUEST_BLOG_POST`, `PROPOSE_PROMO_CAMPAIGN`, `REQUEST_REVIEW_SOLICITATION`
- **B-3**: Add `BOOK_WALKIN_APPOINTMENT`

### `lib/(molecules)/intelligence/decision/fingerprint.ts`
- **B-1**: Add `eod_report` TTL
- **B-2**: Add `marketing_opportunity` TTL
- **B-3**: Add `walkin_detected` TTL

### `components/intelligence/TaskCard.tsx`
- **B-1**: Add `EODReportCard` sub-component + icon for `eod_report`
- **B-2**: Add `MarketingCard` sub-component + icon for `marketing_opportunity`
- **B-3**: Add `WalkInCard` sub-component + icon for `walkin_detected`

### `app/intelligence/page.tsx`
- **B-1**: Add `eod_report` to category config
- **B-2**: Add `marketing_opportunity` to category config
- **B-3**: Add `walkin_detected` to category config

---

## Model Usage Summary

| Module | Llama (scout) | Opus (director) | Sonnet (manager) | Program (GOD) |
|--------|:---:|:---:|:---:|:---:|
| **EOD Report** | Pattern extraction | Strategic summary | — | All metrics, aggregation, risks |
| **Marketing** | Trend analysis | Strategy proposal | Caption drafting | Opportunity detection (6 detectors) |
| **Walk-In** | Client pattern (if returning) | Tech match reasoning (complex only) | — | Availability calc, history lookup, matching |
| **Enricher (Track A)** | All extraction | — | — | — |
| **Advisor (Track A)** | — | All strategy | — | Skip conditions |
| **Drafter (Track A)** | — | — | All content | — |

**Program decides everything. LLMs provide language and reasoning only.**
