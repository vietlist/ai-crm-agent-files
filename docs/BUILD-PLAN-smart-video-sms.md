# Build Plan: SmartVideo SMS — Video-First Outreach via Naily SmartVideo S2S API

## Overview

**What this does**: Integrate the Naily SmartVideo S2S API into the intelligence pipeline so that every outreach SMS (gap recovery, welcome, birthday, no-show, promo) includes a personalized video link. Videos are generated asynchronously; SMS fires only after the video is ready.

**Why**: A personalized video makes the outreach feel human and premium. Clients see a branded clip with their name spoken in the voiceover. The video URL is embedded in a 250-character SMS.

**What changes**: The execution flow becomes async. Instead of `approve → send SMS`, it becomes `approve → request video → poll until ready → draft SMS with video URL → send`.

---

## External API Reference

### Base URL

```
SMART_VIDEO_URL=http://localhost:2860   # (reuses ADS_MARKETING_S2S_URL)
```

### Authentication — S2S JWT

```typescript
const token = jwt.sign(
  { sub: 'smart-salon-backend' },
  process.env.S2S_JWT_SECRET,
  { algorithm: 'HS256', expiresIn: '1h' }
);
// Header: Authorization: Bearer <token>
```

### Endpoints

| Method | Path | Purpose |
|--------|------|---------|
| POST | `/api/s2s/smart-video/generate` | Create batch video job |
| GET | `/api/s2s/smart-video/status?batchId=xxx` | Poll job status |

### Triggers

| Scanner | SmartVideo Trigger | Personalization | Required Fields |
|---------|-------------------|-----------------|-----------------|
| `schedule_gap` | `schedule_gap_detected` | personalized | `techName`, `availableTime`, `availableDate` |
| `first_time_welcome` (new) | `appointment_created_first_time` | personalized | `serviceName`, `techName`, `appointmentTime` |
| `client_birthday` (new) | `client_birthday` | personalized | `birthdayOffer` |
| `no_show_alert` | `appointment_no_show` | personalized | (none beyond common) |
| `coupon_expiring` / `marketing_opportunity` | `slow_week_promo` | shared | `offerText` |

### Status Lifecycle

```
queued → veo_generating → assembling → completed / partial / failed
```

### Limits

- Max 15 clients per batch
- Max 3 batches per business per hour
- Cron processes every 60s

---

## Architecture

### Current Flow (sync)
```
Scanner → Planner → Owner Approves → executeGapSMS() → sendBusinessSMS() → done
```

### New Flow (async, video-first)
```
Scanner → Planner → Owner Approves
  → initiateVideoSMS()
    → POST /api/s2s/smart-video/generate
    → persist smart_video_job (status: video_requested)
    → return to UI ("Video generating...")

[Cron every 60s: GET /api/cron/video-sms]
  → pollAndSendPendingJobs()
    → GET /api/s2s/smart-video/status?batchId=xxx
    → when completed: get videoUrl per client
    → AI drafts 250-char SMS with video URL
    → sendBusinessSMS() per client
    → update smart_video_job (status: sms_sent)
```

### AI Boundary

| Component | AI? | Details |
|-----------|-----|---------|
| Payload construction | No | Deterministic mapping from task data |
| Trigger selection | No | Hardcoded scanner → trigger map |
| Personalization mode | No | Hardcoded per trigger |
| Video generation | No | External API call |
| Polling | No | Cron + status check |
| SMS message text | **Yes** | message-drafter with 250-char limit |
| State management | No | PostgreSQL + deterministic state machine |

---

## Database: `smart_video_jobs` Table

Created in the portal schema via Node script (no prisma migrate).

```sql
CREATE TABLE IF NOT EXISTS portal.smart_video_jobs (
  id                SERIAL PRIMARY KEY,
  business_id       INT NOT NULL,
  trigger           VARCHAR(50) NOT NULL,
  batch_id          VARCHAR(100),
  status            VARCHAR(30) NOT NULL DEFAULT 'pending_approval',
  personalization   VARCHAR(20) DEFAULT 'personalized',
  request_payload   JSONB NOT NULL,
  video_results     JSONB,
  shared_video_url  VARCHAR(500),
  sms_results       JSONB,
  task_id           VARCHAR(100),
  fingerprint       VARCHAR(100),
  action_ids        JSONB,
  error_message     TEXT,
  retry_count       INT DEFAULT 0,
  last_polled_at    TIMESTAMPTZ,
  created_at        TIMESTAMPTZ DEFAULT NOW(),
  updated_at        TIMESTAMPTZ DEFAULT NOW(),
  completed_at      TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_svj_status ON portal.smart_video_jobs(status);
CREATE INDEX IF NOT EXISTS idx_svj_business ON portal.smart_video_jobs(business_id);
CREATE INDEX IF NOT EXISTS idx_svj_batch ON portal.smart_video_jobs(batch_id);
```

### State Machine

```
pending_approval → video_requested → video_generating → video_ready → sms_drafting → sms_sent
                        │                  │                                           │
                        └→ failed          └→ failed                                   └→ partial
```

---

## Files Changed / Created

### New Files

| File | Purpose |
|------|---------|
| `scripts/migrate-smart-video-jobs.ts` | DB migration script (dry-run + push) |
| `lib/(atoms)/api-clients/smart-video-client.ts` | SmartVideo S2S API client |
| `lib/(molecules)/intelligence/video-sms-orchestrator.ts` | State machine orchestrator |
| `lib/(molecules)/intelligence/decision/welcome-planner.ts` | First-time welcome planner |
| `lib/(molecules)/intelligence/decision/birthday-planner.ts` | Birthday planner |
| `app/api/cron/video-sms/route.ts` | Cron endpoint for polling |

### Modified Files

| File | Change |
|------|--------|
| `lib/(molecules)/intelligence/decision/types.ts` | New video action types |
| `lib/(molecules)/intelligence/decision/router.ts` | Route new scanner types |
| `lib/(molecules)/intelligence/decision/message-drafter.ts` | Video SMS message types (250 char) |
| `lib/(molecules)/intelligence/naily-tasks.ts` | Add `first_time_welcome` + `client_birthday` scanners |
| `app/api/intelligence/tasks/execute/route.ts` | Route video action types to orchestrator |

---

## Implementation Order

1. DB migration script (dry-run, then push)
2. SmartVideo S2S API client
3. Video SMS orchestrator (state machine)
4. New scanners (first_time_welcome, client_birthday)
5. New planners (welcome, birthday)
6. Update types, router, message-drafter
7. Update execute route
8. Cron endpoint
