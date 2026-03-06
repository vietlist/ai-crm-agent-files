# Email Outreach Lead Sync - Implementation Complete ✓

## Overview

Complete email outreach infrastructure for syncing salon leads from SalonGrader API, calculating prospect scores, and preparing leads for email campaigns.

## What Was Built

### 1. Database Schema ✓
- **Lead Model** (`prisma/schema.prisma`)
  - Full salon data with contact info
  - Prospect scoring (0-100) with tier assignment
  - SalonGrader scoring for display
  - Outreach tracking (email sent, clicked, trial started, converted)
  - Migration script: `scripts/migrate-create-leads-table.ts`

### 2. SalonGrader API Client ✓
- **File:** `lib/(atoms)/api-clients/salon-grader-client.ts`
- JWT authentication with bearer token
- Paginated queries (page/limit)
- Comprehensive filtering (state, rating, email, website)
- Error handling with timeout (30s)
- Type-safe responses

### 3. Scoring Engines ✓

#### Prospect Score Calculator
- **File:** `lib/outreach/prospect-score.ts`
- Calculates 0-100 priority score
- Factors: rating, website, review count, contact info
- Tier assignment: Tier 1 (80-100), Tier 2 (60-79), Tier 3 (<60)
- Only Tier 1 & 2 get emailed

#### SalonGrader Score Calculator
- **File:** `lib/outreach/salongrader-score.ts`
- Calculates 0-100 quality score for display
- 5 categories: Google Presence, Reviews, Website, Booking, Competitive
- Identifies strengths (top 2) and weaknesses (top 3)
- Uses available data only (no heavy crawling)

### 4. Lead Sync Service ✓
- **File:** `lib/outreach/lead-sync-service.ts`
- Fetches 30 salons per batch from SalonGrader API
- Filters: `state=CA`, `rating<4.3`
- De-duplicates by phone number
- Generates fallback email if missing
- Calculates both scores
- Stores in Lead table with `status='ready_to_email'`
- Tracks pagination offset in Redis

### 5. Cron Endpoint ✓
- **File:** `app/api/cron/lead-sync/route.ts`
- Protected by CRON_SECRET header
- Triggers lead sync batch
- Returns detailed metrics
- Error handling with logging

### 6. Email Templates ✓
- **File:** `lib/outreach/email-templates.ts`
- Three template types: cold, warm, retarget
- Professional HTML emails
- Magic link integration for score page
- Responsive design

## Setup Instructions

### 1. Configure Environment Variables

Already added to `.env`:
```bash
SALON_GRADER_API_URL=http://10.0.0.190:9019
SALON_GRADER_API_TOKEN=<your_jwt_token>
```

### 2. Run Database Migration

```bash
npx ts-node scripts/migrate-create-leads-table.ts
```

This creates the `leads` table with all fields and indexes.

### 3. Test the Cron Endpoint

```bash
curl -X GET http://localhost:2910/api/cron/lead-sync \
  -H "x-cron-secret: YOUR_CRON_SECRET"
```

### 4. Schedule the Cron Job

Set up to run every 20 minutes:

**Option A: Vercel Cron**
Add to `vercel.json`:
```json
{
  "crons": [
    {
      "path": "/api/cron/lead-sync",
      "schedule": "*/20 * * * *"
    }
  ]
}
```

**Option B: External Cron Service**
Use EasyCron, AWS EventBridge, or similar:
- URL: `https://your-domain.com/api/cron/lead-sync`
- Method: GET
- Headers: `x-cron-secret: YOUR_CRON_SECRET`
- Schedule: Every 20 minutes

## Data Flow

```
1. Cron triggers every 20 mins
   ↓
2. Fetch 30 salons from SalonGrader API
   (state=CA, rating<4.3)
   ↓
3. De-duplicate by phone
   ↓
4. Calculate prospect score (0-100)
   ↓
5. Calculate SalonGrader score (0-100)
   ↓
6. Generate fallback email if needed
   ↓
7. Store in Lead table
   status = 'ready_to_email'
   ↓
8. Update pagination offset in Redis
```

## Database Schema

```sql
leads table:
- id (serial, PK)
- external_id (unique) -- SalonGrader API ID
- salon_name, city, state
- email, phone
- google_rating, google_review_count, google_primary_category
- has_website, website_url, website_https_enabled
- operating_hours (jsonb)
- prospect_score, salon_grader_score, tier
- status (ready_to_email, emailed, clicked, scanned, trial_started, converted)
- email_sent_at, email_opened_at, link_clicked_at, etc.
- source (scraper/csv/manual)
- campaign_id
- created_at, updated_at

Indexes:
- (status, prospect_score) -- Campaign queries
- (phone) -- De-duplication
- (email) -- Tracking
- (state, google_rating) -- Filtering
- (external_id) -- Lookups
```

## API Client Usage

```typescript
import { fetchSalonsForOutreach } from '@/lib/(atoms)/api-clients/salon-grader-client';

// Fetch salons for outreach
const salons = await fetchSalonsForOutreach({
  state: 'CA',
  ratingMax: 4.3,
  limit: 30,
  page: 1,
});

console.log(`Fetched ${salons.length} salons`);
```

## Scoring Usage

```typescript
import { calculateProspectScore } from '@/lib/outreach/prospect-score';
import { calculateSalonGraderScore } from '@/lib/outreach/salongrader-score';

const prospectResult = calculateProspectScore(salon);
// { score: 85, tier: 'Tier 1', breakdown: {...} }

const graderResult = calculateSalonGraderScore(salon);
// { overallScore: 72, breakdown: {...}, strengths: [...], weaknesses: [...] }
```

## Monitoring

### Check Sync Status
```bash
curl http://localhost:2910/api/cron/lead-sync \
  -H "x-cron-secret: YOUR_CRON_SECRET"
```

Returns:
```json
{
  "success": true,
  "result": {
    "fetched": 30,
    "duplicates": 5,
    "noEmail": 2,
    "inserted": 23,
    "nextOffset": 30
  },
  "status": {
    "currentOffset": 30,
    "currentPage": 1,
    "totalLeads": 150,
    "readyToEmail": 120
  }
}
```

### Query Leads in Database
```sql
-- Count leads by status
SELECT status, COUNT(*) FROM portal.leads GROUP BY status;

-- Get top prospect scores
SELECT salon_name, prospect_score, tier 
FROM portal.leads 
WHERE status = 'ready_to_email' 
ORDER BY prospect_score DESC 
LIMIT 10;

-- Get leads ready for email
SELECT * FROM portal.leads 
WHERE status = 'ready_to_email' 
AND prospect_score >= 60 
ORDER BY prospect_score DESC;
```

## Next Steps

### Immediate
1. **Update JWT Token**: Replace placeholder token in `.env` with real token from business-backend team
2. **Run Migration**: Execute `npx ts-node scripts/migrate-create-leads-table.ts`
3. **Test Sync**: Manually trigger cron endpoint to verify data flow
4. **Schedule Cron**: Set up recurring job (every 20 mins)

### Future Enhancements
1. **Campaign Engine**: Build email sender that processes `ready_to_email` leads
2. **Magic Link Handler**: Create `/salon-score?token=XXX` endpoint
3. **Email Tracking**: Track opens, clicks, conversions
4. **Admin Dashboard**: View leads, campaigns, metrics
5. **Trial Provisioning**: Auto-create SmartSalon accounts on conversion

## Files Created

```
prisma/schema.prisma                          # Lead model added
scripts/migrate-create-leads-table.ts          # Migration script
lib/(atoms)/api-clients/salon-grader-client.ts # API client
lib/outreach/prospect-score.ts                 # Prospect scoring
lib/outreach/salongrader-score.ts             # SalonGrader scoring
lib/outreach/lead-sync-service.ts             # Sync service
lib/outreach/email-templates.ts               # Email templates
app/api/cron/lead-sync/route.ts               # Cron endpoint
```

## Environment Variables Added

```bash
SALON_GRADER_API_URL=http://10.0.0.190:9019
SALON_GRADER_API_TOKEN=<jwt_token>
```

Also updated `lib/(atoms)/config/env.ts` to parse these variables.

---

**Status**: ✅ All 8 todos completed successfully!

Ready for testing and deployment.
