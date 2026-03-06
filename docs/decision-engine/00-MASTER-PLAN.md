# Naily Decision Engine — Master Plan

## What This Is

The Decision Engine is the layer between **detection** (scanner finds a situation) and **execution** (Naily takes action). It answers: "We found X — now what Y actions should we propose?"

## Architecture Position

```
Scanner (DONE)          Decision Engine (THIS)      Execution
─────────────           ─────────────────────       ──────────
runNailyTaskScan()  →   decideActions(task)     →   executeOnApprove()
  ↓                       ↓                          ↓
7 programmatic          Rule-based routing          sendSMS()
scanners that           + LLM for drafting          business-backend API
query business DB       + guardrails                ads-marketing API
  ↓                       ↓                          ↓
NailyTask[]             ActionPlan[]                Result + audit log
```

## Three-Service Reality

| Service | Role | Access |
|---------|------|--------|
| **AI-CRM** (this repo) | Orchestrator. Scans, decides, drafts, presents to owner. Sends SMS via Twilio. | **Read-only** to business DB via `lib/businessDb.ts` |
| **business-backend** | Owns all business data. Appointments, customers, techs, reviews, coupons. | REST API with full CRUD |
| **ads-marketing** | Owns marketing. Blog, social, content calendar. | REST API |

**Rule**: AI-CRM never writes to the business DB directly. Any mutation (create review reply, update appointment status, extend coupon) must go through the respective service's REST API.

## What Already Exists

| Component | File | Status |
|-----------|------|--------|
| Scanner engine (7 scanners) | `lib/(molecules)/intelligence/naily-tasks.ts` | DONE |
| Tasks API endpoint | `app/api/intelligence/tasks/route.ts` | DONE |
| Task card UI (grouped + filtered) | `app/intelligence/page.tsx` + `components/intelligence/TaskCard.tsx` | DONE |
| Read-only DB wrapper | `lib/businessDb.ts` | DONE |
| Twilio SMS sender | `lib/(atoms)/sms/twilio.ts` → `sendSMS(to, body)` | DONE |
| SMS API endpoint | `app/api/sms/send/route.ts` | DONE |
| Redis cache | `lib/(atoms)/cache/redis.ts` | DONE |
| Bedrock LLM | `lib/(atoms)/ai/bedrock.ts` → `generateText()`, `generateJSON()` | DONE |

## DB Models Available (read-only via Prisma)

Key models for decision engine (from `prisma/business-readonly.prisma`):

- `appointment` — `id`, `business_id`, `customer_id`, `status`, `scheduled_date`, `start_time`, `end_time`, `payment_status`, `total_amount`, `checked_in_at`
- `appointment_service` — `technician_id`, `service_id`, `duration_minutes`, `service_start_time`, `service_end_time`
- `appointment_participant` — `user_id`, `guest_name`
- `user` — `id`, `firstName`, `lastName`, `phoneNumber`, `email`, `metadata`
- `business_customer` — `business_id`, `user_id`, `customer_type`, `tags`, `notes`
- `technician` — `id`, `business_id`, `full_name`, `status`
- `business_custom_service` — `id`, `business_id`, `name`, `duration`, `price`, `has_deposit`, `deposit_type`, `deposit_value`
- `business_review` — `id`, `business_id`, `user_id`, `rating`, `title`, `content`, `created_at`, `technician_id`
- `business_review_reply` — `id`, `review_id`, `user_id`, `content`
- `coupon` — `id`, `business_id`, `name`, `code`, `discount_type`, `discount_value`, `usage_count`, `usage_limit`, `valid_to`, `status`
- `new_business` — `id`, `name`, `phone_number`, `address`, `operating_hours`, `is_vietnamese_owned`

---

## Dependency Graph & Build Order

### PHASE 1: Shared Infrastructure (SERIAL — must complete before anything else)

```
Plan 0: Shared Infrastructure
├── 0A. Action types & interfaces (TypeScript types)
├── 0B. Fingerprint / dedupe system (Redis)
├── 0C. Client finder + scorer (reusable query module)
├── 0D. Guardrail checker (rate limits, quiet hours, consent)
├── 0E. Message drafter (LLM wrapper with structured templates)
└── 0F. Decision router (maps task type → action plan)
```

**Why serial**: Every scenario depends on these shared modules. Building scenarios without them means duplicate code and integration hell.

### PHASE 2: Scenarios (PARALLEL — all independent after Phase 1)

Once shared infra is done, these 6 scenarios can be built **in parallel** by separate agents. They share the infra but don't depend on each other.

```
┌─────────────────────────────────────────────────────────────────┐
│                    PHASE 2 — ALL PARALLEL                       │
│                                                                 │
│  Plan 1: GAP_RECOVERY        Plan 2: REVIEW_REPLY              │
│  (client-finder + scorer     (LLM draft + business-backend     │
│   + guardrails + SMS)         API for posting reply)            │
│                                                                 │
│  Plan 3: WARM_REBOOK         Plan 4: NO_SHOW_RECOVERY          │
│  (client-finder + scorer     (stage rules + guardrails         │
│   + guardrails + SMS)         + SMS + feeds back to gaps)       │
│                                                                 │
│  Plan 5: COUPON_MGMT         Plan 6: TECH_OUTREACH             │
│  (classify + client-finder   (merges with gap recovery         │
│   + SMS or API call)          + client-finder + SMS)            │
│                                                                 │
│  Plan 7: MORNING_BRIEF — already done (info-only, no actions)  │
└─────────────────────────────────────────────────────────────────┘
```

### PHASE 3: Frontend Integration (SERIAL — after Phase 2)

Update `TaskCard.tsx` and `page.tsx` to:
- Show action plans inside expanded cards (draft SMS previews, client lists)
- Wire approve/dismiss buttons to the action executor API
- Show execution results (sent/failed/aborted)

### PHASE 4: Idempotency + Gap Re-check (can run PARALLEL with Phase 3)

- Fingerprint checking at scan time (skip already-actioned items)
- Gap validity re-check before SMS execution

---

## Parallel vs Serial Summary

```
SERIAL:  Plan 0 (shared infra)
           ↓
PARALLEL:  Plan 1 | Plan 2 | Plan 3 | Plan 4 | Plan 5 | Plan 6
           ↓
SERIAL:  Phase 3 (frontend wiring)
PARALLEL:  Phase 4 (idempotency — can overlap with Phase 3)
```

## File Structure (target)

```
lib/(molecules)/intelligence/
├── naily-tasks.ts              ← EXISTS: scanners
├── decision/
│   ├── types.ts                ← Plan 0A: all action types
│   ├── fingerprint.ts          ← Plan 0B: dedupe via Redis
│   ├── client-finder.ts        ← Plan 0C: find + score clients
│   ├── guardrails.ts           ← Plan 0D: rate limits, quiet hours
│   ├── message-drafter.ts      ← Plan 0E: LLM message composer
│   ├── router.ts               ← Plan 0F: task → action plan mapping
│   ├── gap-recovery.ts         ← Plan 1
│   ├── review-reply.ts         ← Plan 2
│   ├── warm-rebook.ts          ← Plan 3
│   ├── no-show-recovery.ts     ← Plan 4
│   ├── coupon-manager.ts       ← Plan 5
│   └── tech-outreach.ts        ← Plan 6
app/api/intelligence/
├── tasks/route.ts              ← EXISTS: scan endpoint
└── actions/route.ts            ← NEW: execute approved actions
```

## LLM Boundary (critical rule)

The LLM is used ONLY for:
1. Drafting SMS message text (given structured inputs)
2. Drafting review reply text (given structured inputs)
3. Drafting social post copy (given structured inputs)

The LLM NEVER:
- Decides which action to take
- Picks which clients to contact
- Generates database queries
- Determines urgency levels
- Skips guardrails

All business logic is deterministic TypeScript code.
