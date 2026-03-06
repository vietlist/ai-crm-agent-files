# Phase 1: Context Enricher (`decision/context-enricher.ts`)

**Model**: Llama 3.3 (`model: 'llama'`)
**Purpose**: Extract structured facts from raw data. No opinions, no strategy.
**Location**: `lib/(molecules)/intelligence/decision/context-enricher.ts`

---

## Architecture

```
enrichContext(task: NailyTask, businessId: number): Promise<EnrichedContext>
  └─ dispatches to per-type enricher
     ├─ enrichReview(task, businessId)
     ├─ enrichGap(task, businessId)
     ├─ enrichRebook(task, businessId)
     ├─ enrichNoShow(task, businessId)
     ├─ enrichCoupon(task, businessId)
     └─ enrichTechUtil(task, businessId)
```

Each enricher:
1. Gathers additional DB context (if needed beyond scanner data)
2. Builds a structured prompt for Llama
3. Calls Llama with `maxTokens: 256`, `temperature: 0.1` (near-deterministic)
4. Parses JSON response, validates, returns typed result

---

## Types

```typescript
export interface EnrichedContext {
  taskType: string;

  sentiment?: SentimentAnalysis;
  clientPattern?: ClientPattern;
  businessInsight?: string;
  seasonalContext?: string;
  performanceNote?: string;
  whyItMatters: string;
}

export interface SentimentAnalysis {
  overall: 'positive' | 'mixed' | 'negative';
  score: number;          // 1-10 (not the star rating — actual sentiment)
  keyPraise: string[];    // ["nail quality", "friendly"]
  keyComplaint: string[]; // ["wait time", "parking"]
  emotionalTone: string;  // "frustrated but not angry" / "genuinely happy"
  language: 'en' | 'vi' | 'mixed';
}

export interface ClientPattern {
  visitFrequencyDays: number | null;  // avg days between visits
  daysSinceLastVisit: number;
  isDue: boolean;                     // past their usual cycle
  daysOverdue: number;                // 0 if not overdue
  preferredServices: string[];
  preferredTechId: number | null;
  preferredTechName: string | null;
  loyaltyLevel: 'new' | 'regular' | 'loyal' | 'vip';
  noShowRate: number;                 // 0.0 - 1.0
  totalVisits: number;
}
```

---

## Per-Type Enrichers

### `enrichReview(task, businessId)`

**Additional DB fetch**: full review content (if truncated in scanner), tech schedule that day (to understand workload context).

**Llama prompt**:
```
You are a data extraction assistant. Given a salon review, extract:
1. Overall sentiment (positive/mixed/negative)
2. Sentiment score (1-10, where 10 is ecstatic)
3. Key things the client praised (array of short phrases)
4. Key things the client complained about (array of short phrases)
5. Emotional tone in one phrase (e.g., "frustrated but understanding")
6. Language: en, vi, or mixed

Review text: "{reviewContent}"
Star rating: {rating}/5

Return ONLY valid JSON matching this schema:
{ "overall": "...", "score": N, "keyPraise": [...], "keyComplaint": [...], "emotionalTone": "...", "language": "..." }
```

**Validation**: Parse JSON, ensure required fields, clamp score to 1-10, default arrays to [].

### `enrichGap(task, businessId)` — per candidate

**Additional DB fetch**: Already handled by client-finder. Enricher adds visit pattern analysis.

For each client candidate (from `client-finder.ts` output):

**Llama prompt**:
```
Given this client's appointment history at a nail salon, extract:
1. Average days between visits (null if < 2 visits)
2. Days since last visit
3. Whether they're due/overdue
4. Days overdue (0 if not)
5. Their preferred services (most frequent)
6. Loyalty level: "new" (<3 visits), "regular" (3-8), "loyal" (9-20), "vip" (20+)

Client: {firstName} {lastName}
Total visits: {count}
Last visit: {date} for {service}
Visit dates: [{date1}, {date2}, ...]
Services booked: [{service: "gel mani", count: 5}, ...]

Return ONLY valid JSON matching this schema:
{ "visitFrequencyDays": N, "daysSinceLastVisit": N, "isDue": bool, "daysOverdue": N, "preferredServices": [...], "loyaltyLevel": "..." }
```

**Optimization**: If client has < 3 visits, skip Llama entirely — return programmatic defaults. This saves ~60% of Llama calls for gap recovery.

### `enrichRebook(task, businessId)`

Same pattern as gap candidate enrichment but for the specific client the rebook targets. Focus is on understanding whether the client is actually due (not just "hasn't visited in X days").

### `enrichNoShow(task, businessId)`

**Additional DB fetch**: Client's full appointment history (completed + no-show count).

**Llama prompt**:
```
Given this client's appointment history at a salon, determine:
1. Is this no-show UNUSUAL or part of a PATTERN?
2. Their no-show rate (0.0-1.0)
3. Total completed visits
4. A one-sentence assessment

Client: {name}
Total appointments: {total}
Completed: {completed}
No-shows: {noShows}
Today's status: Did not arrive for {time} appointment

Return ONLY valid JSON:
{ "isUnusual": bool, "noShowRate": 0.X, "totalVisits": N, "assessment": "..." }
```

**Note**: For clients with 0 previous no-shows, skip Llama — programmatically return `{ isUnusual: true, noShowRate: 0, assessment: "First-time miss — likely external reason." }`.

### `enrichCoupon(task, businessId)`

**Additional DB fetch**: Service category booking trends (last 30/60 days), how the coupon was promoted.

**Llama prompt**:
```
Given this coupon performance data for a salon, analyze:
1. Why did the coupon underperform or overperform?
2. What service category does it target?
3. Is there a seasonal opportunity in the next 14 days?
4. A one-sentence performance note

Coupon: {code}
Discount: {discount}
Created: {createdAt}
Expires: {expiresAt}
Times used: {usedCount} out of {maxUses}
Target service: {serviceName or "all"}
Recent booking trends: {last30DaysCount} bookings in last 30 days for this service category
Today's date: {today}

Return ONLY valid JSON:
{ "performanceReason": "...", "serviceCategory": "...", "seasonalOpportunity": "..." or null, "performanceNote": "..." }
```

### `enrichTechUtil(task, businessId)`

**Additional DB fetch**: Tech's specialty services, loyal client pool.

**Llama prompt**:
```
Given this technician's utilization data, extract:
1. Is this a tech-specific problem or a slow-day problem?
2. What are their strongest services?
3. A one-sentence insight

Technician: {name}
Utilization today: {percent}%
Average daily utilization (last 30 days): {avgPercent}%
Today is: {dayOfWeek}
Average utilization on {dayOfWeek}s: {dayAvgPercent}%
Top services: [{service, count}, ...]

Return ONLY valid JSON:
{ "problemType": "tech_specific" | "slow_day" | "normal_variance", "strongestServices": [...], "insight": "..." }
```

---

## Error Handling

- **Llama parse failure**: Return a minimal `EnrichedContext` with `whyItMatters: "Analysis unavailable — falling back to standard processing."`. Never block the pipeline.
- **Llama timeout (> 3s)**: Same fallback. Log warning.
- **Empty data**: Skip enrichment entirely. Return `EnrichedContext` with only `taskType` and a generic `whyItMatters`.

## Performance Target

- Each enrichment call: < 500ms (Llama is fast)
- JSON parse + validation: < 5ms
- Total enrichment phase: < 1s per task (most are < 500ms)

## Dependencies

- `lib/(atoms)/ai/bedrock.ts` (generateText with model: 'llama')
- `lib/businessDb.ts` (readonlyQuery for additional context fetches)
- No dependency on other Decision Engine modules

## Build Order

This is **Phase 1** — builds independently. No other module depends on it yet (until Phase 4 wires it into scenario planners).
