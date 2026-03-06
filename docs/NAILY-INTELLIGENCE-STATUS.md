# Naily Intelligence Layer — What's Built & How It Works

Last updated: Feb 23, 2026

---

## How Naily Works (30-Second Version)

Naily scans the salon's data every cycle (cron or manual trigger). Each scanner looks for one specific thing — gaps, reviews, coupons, slow days, etc. When it finds something, it hands it to the Decision Engine, which figures out what to do, drafts the response, and presents it to the owner for approval (or auto-executes for low-risk items). Once approved, Naily calls the appropriate external API — send SMS, create coupon, post content calendar, generate blog.

```
Database → Scanners → Decision Engine → Draft Actions → Owner Approval → API Execution
```

---

## Module 1: Blog Generation Engine

**File**: `lib/(molecules)/intelligence/blog-engine.ts` + `scripts/fetch-trends.py`

### What problem it solves
Salon owners don't have time to write blog posts. Naily automatically writes 2 SEO-optimized blog posts per business per week, using what's actually trending on Google right now + the salon's specific services and location.

### Input → Output
1. **PyTrends script** fetches this week's trending beauty/nail/spa keywords from Google Trends
2. **Business context** pulled from DB — name, city, services offered, category
3. **LLM (Sonnet)** crafts 2 unique blog titles using trending keywords + business context
4. Keyword rotation ensures each business gets slightly different topics
5. **API call** to business-backend (`POST /api/v0/services/blog-generation/scheduled`) with titles + scheduled publish dates
6. Business-backend uses Agility Writer to generate full articles

### Rules applied
- 2 blogs per business per week (Monday + Thursday publish dates)
- Keywords rotated per business (`bizId % totalKeywords` offset) so no two salons get identical content
- Titles capped at 120 characters, must include city name when natural
- Deduplication: checks last 20 blog titles to avoid repeats
- Trends cached for 24 hours to avoid rate-limiting PyTrends
- Fallback keywords if PyTrends is unavailable

### Connects to
- **Naily Scanner**: Isolated process — runs on schedule (cron) or manual trigger via `POST /api/intelligence/blog-engine`
- **External**: business-backend blog generation API (port 9000)

---

## Module 2: Social Content Calendar Engine

**File**: `lib/(molecules)/intelligence/social-calendar-engine.ts`

### What problem it solves
Salon owners don't post on social media consistently. Naily detects when a business has no active content calendar (or their current one expired), picks the best services and promo codes to feature, and creates a 2-week content calendar automatically. The owner sees what was picked and can dismiss if they disagree.

### Input → Output
1. **Check status**: `GET /api/s2s/content-calendar/status` — is there already a calendar running?
2. **If no calendar or expired** → trigger creation
3. **Service selection**: Score all active services by popularity (40%), revenue contribution (30%), trending status (15%), newness (10%), price tier (5%). Pick top 3-5 with diversity cap (max 2 per category)
4. **Coupon selection**: Score active coupons by underuse, expiry urgency, discount attractiveness. Pick top 2.
5. **Holiday detection**: Check if seasonal events are approaching (Valentine's, Mother's Day, etc.)
6. **API call**: `POST /api/s2s/content-calendar` on ads-marketing (port 2860) with selected services, coupons, holidays, posting schedule
7. Ads-marketing generates AI social posts asynchronously

### Rules applied
- Auto-approved (autonomous) — owner doesn't need to approve, but sees notification card and can dismiss
- 7-day cooldown per business to prevent calendar spam
- Only triggers when: no calendar exists, calendar expired, seasonal event approaching, slow period detected, trending service found, or new service launched
- Posting defaults: Monday/Wednesday/Friday, 1 post/day, slots at 09:00/13:00/17:00
- Won't create if `canCreateNew === false` (generation already running)

### Connects to
- **Naily Scanner**: `scanSocialCalendar()` in naily-tasks.ts — runs as part of regular scan
- **Marketing Opportunity Scanner**: uses its detected opportunities as trigger signals
- **External**: ads-marketing S2S API (port 2860)

---

## Module 3: SMS Sending (Bulk API)

**File**: `lib/(atoms)/sms/sms-api-client.ts`

### What problem it solves
Multiple Naily actions need to text existing clients — gap recovery, rebook nudges, no-show check-ins, coupon promotions, tech outreach. Instead of each executor managing its own Twilio connection, all SMS goes through business-backend's centralized bulk SMS API, which owns the per-business Twilio phone numbers.

### Input → Output
1. Executor has a `userId` (from client-finder) and a `text` message (drafted by LLM)
2. **Single send**: `sendBusinessSMS(businessId, text, userId)` → calls `POST /api/v0/services/sms/send` with `{ businessId, text, userIds: [userId] }`
3. API returns `jobId` immediately (202 Accepted)
4. Wrapper polls once after 1.5s → `GET /api/v0/services/sms/jobs/{jobId}/status`
5. Returns `{ success, messageSid }` to the executor
6. **Bulk send** (future): `sendBulkBusinessSMS(businessId, text, userIds[])` for up to 100 recipients

### Rules applied
- All sends go through Naily's guardrails FIRST: quiet hours (no SMS before 9 AM / after 8 PM business local time), per-client 72-hour cooldown, daily cap of 20 SMS per business
- Business-backend resolves phone numbers from userIds internally — AI-CRM never needs the phone number to send
- OTP/verification SMS stays on direct Twilio (AI-CRM's own auth flow, not business-facing)
- LLM agents (react/communication) also stay on direct Twilio for ad-hoc phone-based sends

### Connects to
- **5 Decision Engine Executors**: gap-recovery, warm-rebook, no-show-recovery, tech-outreach, coupon-promo
- **External**: business-backend SMS API (port 9000)

---

## Module 4: Coupon Management (Create / Deactivate / Extend)

**File**: `lib/(atoms)/api-clients/coupon-api-client.ts` + `lib/(molecules)/intelligence/decision/coupon-executor.ts`

### What problem it solves
When Naily detects a coupon issue (expired, underused, popular but about to expire), it proposes the right action AND executes it after owner approval — deactivate the dead coupon, extend the popular one, or create a brand new promo.

### Input → Output
1. **Coupon Scanner** finds coupons expiring within 7 days
2. **Coupon Manager** classifies: EXPIRED / UNDERUSED / POPULAR_EXPIRING / NORMAL
3. **Decision**:
   - Expired → propose deactivation → `POST /api/v0/services/coupons/deactivate`
   - Underused (< 30% of limit used) → find clients + draft promo SMS → send via SMS API
   - Popular (> 70% used) and expiring → propose extend → `POST /api/v0/services/coupons/extend` (adds 14 days)
   - Strategy says replace → deactivate old + create new → `POST /api/v0/services/coupons/create`
4. Owner approves → executor fires the API call

### Rules applied
- Naily never modifies coupons without explicit owner approval
- Classification is deterministic (programmatic rules, no LLM)
- Opus strategy advisor can override the programmatic classification (e.g., suggest "deactivate + create new" instead of just "extend")
- Auto-generated coupon codes use prefix `NAILY` + 4 random alphanumeric chars
- 409 duplicate code handling: auto-retry with different code

### Connects to
- **Naily Scanner**: `scanExpiringCoupons()` in naily-tasks.ts
- **Decision Engine**: `coupon-manager.ts` (planner) → `coupon-executor.ts` (executor)
- **External**: business-backend coupon API (port 9000)

---

## Module 5: Revenue Pattern Scanner

**File**: `scanRevenuePattern()` in `naily-tasks.ts`

### What problem it solves
Salon owners have no idea if their revenue is trending up or down, which days make the most money, or which services drive the most revenue. This scanner analyzes 12 weeks of data and surfaces the patterns in plain English.

### Input → Output
1. Query `appointment` + `appointment_service` for last 12 weeks of completed appointments
2. Calculate: total revenue, avg weekly/daily revenue, avg ticket size, total appointments
3. **Trend detection**: Compare last 4 weeks vs prior 8 weeks → growing / stable / declining + percentage
4. **Weekly breakdown**: Last 4 weeks with revenue, appointments, avg ticket per week
5. **Day patterns**: Best and worst revenue days (e.g., "Saturday is your best day at $850 avg")
6. **Top services by revenue**: Ranked list with total revenue, count, avg price
7. **Payment breakdown**: Cash vs card vs other percentages
8. **Anomaly detection**: Flag weeks with > 30% drop from average

### Rules applied
- All numbers human-readable: rounded dollars, no decimals for counts
- `Prisma.Decimal` cast to `Number()` before arithmetic
- Minimum 2 weeks of data required to show trend
- Trend thresholds: > +10% = growing, < -10% = declining, else stable

### Connects to
- **Naily Scanner**: `scanRevenuePattern()` → formatted as task card in frontend
- **Frontend**: Displayed under "Revenue Insights" category with `$` icon

---

## Module 6: Staff Performance Scanner (Technician Scorecards)

**File**: `scanStaffPerformance()` in `naily-tasks.ts`

### What problem it solves
Owners can't see at a glance which technician is performing well vs struggling. This generates individual scorecards: appointments handled, revenue generated, utilization %, no-show rate, average rating, top services.

### Input → Output
1. Query all active technicians for the business
2. For each tech, calculate over last 30 days:
   - Appointment count (completed)
   - Revenue generated (sum of service prices)
   - Utilization % (booked hours / available hours from operating_hours)
   - No-show count and rate
   - Average review rating + review count
   - Top 3 services by booking count
3. Rank technicians by composite score
4. Format as individual scorecard task cards

### Rules applied
- Only active technicians included
- Utilization calculated against business operating hours, not 24h
- Review data from last 90 days (longer window for statistical significance)
- No-show rate flagged if > 15%
- Star performers (4.5+ avg, 3+ reviews) highlighted

### Connects to
- **Naily Scanner**: `scanStaffPerformance()` → formatted as task cards
- **Frontend**: Displayed under "Staff Performance" category with `Users` icon

---

## Module 7: Demand Prediction Scanner

**File**: `scanDemandPrediction()` in `naily-tasks.ts`

### What problem it solves
Owners don't know what next week looks like until it arrives. This predicts next week's booking volume based on historical patterns, including walk-ins, and tells them which days will be busiest/slowest and which services to expect.

### Input → Output
1. Query last 8 weeks of `appointment` data (completed/confirmed) + `qr_checkin_log` (walk-ins)
2. Calculate weekly averages and day-of-week patterns
3. Predict next week total: weighted average favoring recent weeks
4. Break down by: predicted appointments, predicted walk-ins, walk-in share %
5. Identify: busiest day, slowest day, peak hours, dead hours
6. List most requested services with weekly frequency
7. Staffing advice: "Lighter week — reduce staffing on Tue" or "Heavy week — all hands on deck"

### Rules applied
- Walk-ins from `qr_checkin_log` (not `walk_in_queue` — corrected after debugging)
- All counts rounded to whole numbers ("about 6 clients/week", not "5.7")
- Day labels human-readable ("Sat", "Tue"), times in AM/PM format
- Trend comparison: current prediction vs historical average → "down 29% vs earlier weeks"

### Connects to
- **Naily Scanner**: `scanDemandPrediction()` → formatted as forecast card
- **Frontend**: Displayed under "Demand Forecast" category with `📈` icon

---

## Module 8: Pricing Optimizer Scanner

**File**: `scanPricingOptimizer()` in `naily-tasks.ts`

### What problem it solves
Many salon owners set prices once and forget. This compares listed prices vs what clients actually pay (after coupons/discounts), flags services where the gap is large, and identifies zero-booking services that may be overpriced or invisible.

### Input → Output
1. Query all active services (`business_custom_service`)
2. For each service, pull last 90 days of `appointment_service` records with actual prices paid
3. Compare: listed price vs average booked price → discount gap
4. Flag services with:
   - High discount rate (> 50% of bookings discounted)
   - Zero bookings in 90 days (overpriced or invisible)
   - Significant price gap (listed $50, clients paying $35 avg)
5. Suggest: "Lower list price to $40 and stop discounting — clients prefer transparent pricing"

### Rules applied
- Only active services analyzed
- Minimum 1 booking needed for price comparison (zero-booking services get different advice)
- Discount rate = % of bookings where actual price < listed price
- Suggested price = 80% of listed price (rule of thumb for competitive adjustment)
- All prices rounded to whole dollars

### Connects to
- **Naily Scanner**: `scanPricingOptimizer()` → formatted as pricing task card
- **Frontend**: Displayed under "Pricing" category with `$` icon

---

## Module 9: Marketing Opportunity Scanner + Advisor

**File**: `scanMarketingOpportunities()` in `naily-tasks.ts` + `decision/marketing-advisor.ts`

### What problem it solves
Owners miss marketing moments — a service suddenly trending, a review milestone, a holiday approaching, a star technician worth featuring, a slow week, a new service nobody knows about. Naily detects all of these and proposes specific social media / promo actions.

### Input → Output
**Scanner** runs 6 sub-detectors in parallel:

| Detector | What it looks for | Threshold |
|----------|------------------|-----------|
| `detectTrendingService` | Service bookings up 15%+ in 14 days vs prior 14 days | ≥ 15% growth, ≥ 2 recent bookings |
| `detectReviewMilestone` | Total reviews hit 10/25/50/100/200/500 | Within 5 of milestone |
| `detectSeasonalOpportunity` | Holiday approaching within alert window | Valentine's, Mother's Day, Prom, Halloween, Christmas, etc. |
| `detectStarPerformer` | Technician with 4.5+ stars from 3+ reviews in 90 days | Top performer by rating |
| `detectSlowPeriod` | Next 7 days bookings 25%+ below 4-week average, or ≤ 2 bookings | Significant drop |
| `detectNewServiceLaunch` | Service added < 14 days ago with < 5 bookings | Needs visibility |

**Marketing Advisor** (decision engine) then:
1. **Llama**: Extracts insight from the data pattern (e.g., "growth likely from new clients")
2. **Opus**: Proposes strategy — content type (social post / blog / promo / review solicitation), platform, angle, timing
3. **Sonnet**: Drafts the caption / copy
4. **Program**: Assembles action plan with reasoning + draft + action buttons

### Rules applied
- Capped at 3 marketing opportunities per scan (avoid overwhelming owner)
- Also queries `ads.ContentCalendar` for existing calendar status — if no calendar exists, CTA points to setup
- Each opportunity type has specific, actionable advice (not generic "do marketing")

### Connects to
- **Naily Scanner**: `scanMarketingOpportunities()` → formatted as marketing task cards
- **Decision Engine**: `marketing-advisor.ts` for LLM-powered strategy
- **Social Calendar Engine**: slow period / trending service can trigger auto-calendar creation
- **Frontend**: Displayed under "Marketing" category with `📣` icon

---

## Module 10: EOD Report (End-of-Day Summary)

**File**: `scanEODReport()` in `naily-tasks.ts`

### What problem it solves
At the end of each day, the owner wants to know: how much did we make, how many clients did we see, any no-shows or cancellations, and what does tomorrow look like? Naily generates a comprehensive daily summary with an LLM-written "Naily's take" that highlights the key win and concern.

### Input → Output
1. Query today's completed appointments → revenue, count
2. Query today's cancelled appointments + no-shows
3. Query today's walk-ins from `qr_checkin_log`
4. Query today's reviews (count + avg rating)
5. Query today's coupon redemptions
6. Query tomorrow's bookings → count + any risks (no-shows, double bookings)
7. **LLM (Sonnet)**: Writes a 2-3 sentence summary of the day highlighting key win + concern
8. **LLM (Sonnet)**: Writes 3 suggested actions for tomorrow

### Rules applied
- Only generates after business hours (time-gated, unless date override is used for testing)
- Revenue shows gross and net (after cancellations)
- Tomorrow's outlook flags warnings if < 3 bookings confirmed
- Walk-in count included separately to show foot traffic even if no formal appointments
- "Naily's take" is conversational, owner-friendly, no jargon

### Connects to
- **Naily Scanner**: `scanEODReport()` → formatted as rich task card with stats grid
- **Frontend**: Displayed under "EOD Report" category with `📊` icon, includes Naily's take, stats grid, tomorrow outlook, suggested actions

---

## Module 11: Walk-In Detection + Workflow Coaching

**File**: `scanWalkIns()` in `naily-tasks.ts` + `decision/walkin-advisor.ts`

### What problem it solves
Many salons record walk-ins in the system but never mark appointments as completed. This means: no review request sent, no revenue tracked, no client history saved. Naily detects this pattern and coaches the owner to complete the workflow.

### Input → Output
1. Query today's `qr_checkin_log` entries (walk-ins)
2. Query today's completed appointments
3. Compare: if walk-ins > 0 but completed appointments = 0 (or much lower), owner isn't closing the loop
4. Generate coaching card: "2 walk-ins recorded but 0 appointments completed — you're missing out"
5. Explain what happens when they complete: review link sent, revenue tracked, client history saved
6. **Walk-In Advisor** (decision engine): Uses Opus to propose specific actions — suggest technician assignment, estimate wait time, propose walk-in promo

### Rules applied
- Coaching only triggers when walk-ins exist but completion rate is low
- Explains the 3 benefits concretely: review request, revenue tracking, client history
- Walk-in advisor can propose `BOOK_WALKIN_APPOINTMENT` action (executor not yet wired to business-backend)
- Also checks for queue status and wait time estimates

### Connects to
- **Naily Scanner**: `scanWalkIns()` → formatted as workflow tip card
- **Decision Engine**: `walkin-advisor.ts` for LLM-powered walk-in handling
- **Frontend**: Displayed under "Walk-Ins" category with `🚶` icon, and "Workflow Tips" for coaching cards

---

## Module 12: Gap Recovery (Schedule Gap → Client Outreach)

**File**: `decision/gap-recovery.ts`

### What problem it solves
When a technician has an empty slot today or tomorrow, Naily finds the best past client to text with a personalized message to fill that gap — recovering revenue that would otherwise be lost.

### Input → Output
1. **Scanner** detects gaps in technician schedules (gaps ≥ 1 hour between appointments)
2. **Client Finder** scores past clients: visit frequency, recency, spending, no-show history, tech preference
3. **Guardrails**: quiet hours check, 72h per-client cooldown, daily SMS cap
4. **Message Drafter (Sonnet)**: Writes personalized SMS — mentions tech name, service, time slot
5. **Owner approves** → `sendBusinessSMS()` via business-backend bulk SMS API
6. Rate limits set after send (72h cooldown for that client)

### Rules applied
- Re-validates gap still exists before sending (prevents double-booking race condition)
- Stops suggesting after 3 owner dismissals per gap
- Client scoring: higher score = more likely to book (recency + frequency + spending + tech loyalty)
- SMS drafted in client's preferred language (en/vi)

### Connects to
- **Naily Scanner**: `scanGaps()` in naily-tasks.ts
- **Decision Engine**: `gap-recovery.ts` (planner + executor)
- **External**: business-backend SMS API (port 9000)

---

## Module 13: Review Reply Engine

**File**: `decision/review-reply.ts`

### What problem it solves
Unreplied reviews hurt a salon's reputation. Naily drafts personalized review replies using business context, technician names, service details — so the owner just reads and approves instead of writing from scratch.

### Input → Output
1. **Scanner** finds reviews with no reply
2. **Context Enricher (Llama)**: Extracts sentiment, key themes, whether review mentions specific tech/service
3. **Strategy Advisor (Opus)**: Decides tone and approach based on rating + content
4. **Message Drafter (Sonnet)**: Writes the reply incorporating business name, technician mentioned, service context
5. **Owner approves or edits** → posted via business-backend review reply API

### Rules applied
- Sentiment analysis drives tone: 5★ = enthusiastic thank you, 3★ = empathetic + improvement promise, 1★ = apologetic + service recovery offer
- Never defensive or argumentative
- Includes specific details from the review (not generic "thanks for your feedback")
- Business-backend API for posting reply is documented but execution currently returns "copy-paste manually" (API wiring pending)

### Connects to
- **Naily Scanner**: `scanUnrepliedReviews()` in naily-tasks.ts
- **Decision Engine**: `review-reply.ts` (planner)
- **Frontend**: Displayed under "Reviews" category with `⭐` icon

---

## Module 14: Warm Rebook Engine

**File**: `decision/warm-rebook.ts` + `decision/warm-rebook-executor.ts`

### What problem it solves
Clients who visited 30-60 days ago and haven't rebooked are at risk of churning. Naily identifies these lapsed clients, drafts a personalized "we miss you" SMS, and sends it after owner approval.

### Input → Output
1. **Scanner** finds clients with completed appointments 30-60 days ago, no future booking
2. **Client Finder** scores and ranks them
3. **Guardrails**: same cooldown + quiet hours + daily cap checks
4. **Message Drafter (Sonnet)**: Personalized rebook SMS with tech name, last service, time suggestion
5. **Owner approves** → `sendBusinessSMS()` via business-backend

### Rules applied
- Only clients with completed (not cancelled/no-show) past visits
- Excludes clients who already have a future booking
- 72h cooldown after any SMS type
- SMS mentions what they got last time + their technician

### Connects to
- **Naily Scanner**: `scanRebookOpportunities()` in naily-tasks.ts
- **Decision Engine**: `warm-rebook.ts` (planner) + `warm-rebook-executor.ts` (executor)
- **External**: business-backend SMS API (port 9000)

---

## Module 15: No-Show Recovery

**File**: `decision/no-show-recovery.ts`

### What problem it solves
Client is late for their appointment. Naily detects the no-show, sends a gentle check-in SMS, and if confirmed no-show, flags the client's risk profile and reclaims the slot.

### Input → Output
1. **Scanner** finds appointments past start time with no check-in
2. **Decision**: Send check-in SMS ("are you on your way?") → if no response, flag as no-show
3. **Guardrails**: check if client already checked in (prevents false positive)
4. **Executor**: `sendBusinessSMS()` for check-in + `PATCH` to business-backend to flag appointment status + tag client risk

### Rules applied
- Re-validates: if client checked in since scan, abort silently
- If appointment has payment captured or cancellation fee applies → require owner decision (no auto-action)
- No-show flag stored on client profile for future risk scoring
- 24h rate limit for no-show SMS (less aggressive than other types)

### Connects to
- **Naily Scanner**: `scanNoShows()` in naily-tasks.ts
- **Decision Engine**: `no-show-recovery.ts` (planner + executor)
- **External**: business-backend SMS API + appointment status API (port 9000)

---

## Module 16: Tech Outreach (Underbooked Technician → Client Recall)

**File**: `decision/tech-outreach.ts`

### What problem it solves
A technician is sitting idle. Naily finds that tech's loyal clients and texts them with a personalized invite to book — "your stylist has openings today."

### Input → Output
1. **Scanner** detects technicians with low utilization (< 30% booked)
2. **Client Finder** finds clients who previously booked with that specific technician
3. **Message Drafter (Sonnet)**: Drafts SMS mentioning the tech by name
4. **Owner approves** → `sendBusinessSMS()`

### Rules applied
- Only targets clients who have history with the specific underbooked tech
- Same guardrails: quiet hours, 72h cooldown, daily cap
- Personalization: mentions tech name, last service, available time slots

### Connects to
- **Naily Scanner**: `scanTechUtilization()` in naily-tasks.ts
- **Decision Engine**: `tech-outreach.ts` (planner + executor)
- **External**: business-backend SMS API (port 9000)

---

## Module 17: Morning Brief

**File**: `scanBrief()` in `naily-tasks.ts`

### What problem it solves
Owner opens the dashboard in the morning and immediately sees: how many bookings today, any risks, staffing summary, revenue expectation.

### Input → Output
1. Query today's confirmed bookings → count, expected revenue
2. Check for: double bookings, unassigned services, no-show risk clients
3. List technicians working today + their booking counts
4. Generate brief summary card

### Rules applied
- Time-gated: only shows in the morning
- Flags risks prominently (no-show history clients, unassigned bookings)
- Simple format: "12 bookings today ($1,450 expected). 3 risks flagged."

### Connects to
- **Naily Scanner**: `scanBrief()` in naily-tasks.ts
- **Frontend**: Displayed under "Morning Brief" category with `📋` icon

---

## External API Wiring Summary

| External Service | Port | Auth | Endpoints Used | Status |
|-----------------|------|------|---------------|--------|
| **business-backend** | 9000 | JWT (`service: "seo-service"`, `JWT_SECRET`) | Blog generation, Bulk SMS, Coupon create/deactivate/extend, No-show flagging | All wired |
| **ads-marketing** | 2860 | JWT (`sub: "smart-salon-backend"`, `S2S_JWT_SECRET`) | Content calendar create/status/list | Wired |
| **Twilio** | Direct SDK | API Key | OTP verification, agent ad-hoc SMS | Working (AI-CRM's own account) |

---

## LLM Model Usage

| Role | Model | What it does | Where used |
|------|-------|-------------|-----------|
| **Director** | Opus | Strategic decisions — what to do, which approach, reasoning | Strategy Advisor, Marketing Advisor, Walk-In Advisor |
| **Manager** | Sonnet | Content creation — drafts SMS, review replies, blog titles, EOD summaries, social captions | Message Drafter, Blog Engine, EOD Report |
| **Worker** | Llama | Data analysis — sentiment extraction, pattern recognition, insight generation | Context Enricher, Marketing Advisor (insight step) |
| **God** | Program (no LLM) | All business decisions — classification, scoring, thresholds, guardrails, rate limits | Coupon classification, client scoring, gap detection, all scanners |

**Rule**: LLMs never decide what to do, who to contact, or when to act. They only draft language. All business logic is deterministic code.

---

## Guardrails (Safety Layer)

**File**: `decision/guardrails.ts`

| Guard | Rule | Storage |
|-------|------|---------|
| Quiet hours | No SMS before 9 AM or after 8 PM (business timezone) | Computed from `operating_hours.timezone` |
| Per-client cooldown | 72h between any SMS to same client | Redis key: `naily:sms_limit:{userId}:any_sms` |
| Per-type cooldown | 72h between same SMS type to same client | Redis key: `naily:sms_limit:{userId}:{type}` |
| Daily business cap | Max 20 SMS per business per day | Redis key: `naily:daily_sms:{bizId}:{date}` |
| Gap ignore limit | Stop suggesting after 3 owner dismissals per gap | Redis key: `naily:gap_ignore:{fingerprint}` |
| Dedup fingerprint | Don't re-generate same action plan if already actioned | Redis key with TTL per task type |
