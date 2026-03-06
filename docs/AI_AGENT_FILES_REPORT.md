# AI-CRM Agent Files — Reference for Vieti/Chefy

This document groups the AI agent modules in AI-CRM by area and lists the files to share with the Vieti/Chefy team for review and extension.

---

## Area 1: Fact Finder Test

**Purpose**: Conversational pain-point discovery for salon owners. SMS-based flow that extracts pains, qualifies intent, and guides toward subscription.

| Category | Files |
|----------|-------|
| **Core logic** | `lib/fact-finder/pipeline.ts`, `pain-extractor.ts`, `response-generator.ts`, `response-decider.ts`, `state-manager.ts`, `state-updater.ts`, `types.ts`, `prompt-bank.ts`, `product-kb.ts`, `static-data.ts`, `embed-cache.ts` |
| **API routes** | `app/api/fact-finder-test/route.ts`, `send-otp/route.ts`, `verify-otp/route.ts` |
| **Frontend** | `app/fact-finder-test/page.tsx` |

**Schema**: Uses `Conversation`, `Message`, `User` from main Prisma schema. No dedicated FactFinder table.

---

## Area 2: Naily Tasks (App Hub / Intelligence)

**Purpose**: Business owner AI assistant. Scans salon data, proposes actions (gap recovery, warm rebook, coupon management, etc.), drafts messages, and executes after owner approval.

| Category | Files |
|----------|-------|
| **Scanner engine** | `lib/(molecules)/intelligence/naily-tasks.ts` |
| **Decision engine** | `lib/(molecules)/intelligence/decision/*` (router, context-enricher, strategy-advisor, message-drafter, gap-recovery, review-reply, warm-rebook, no-show-recovery, tech-outreach, coupon-manager, coupon-executor, marketing-advisor, marketing-executor, eod-report, walkin-advisor, guardrails, fingerprint, client-finder, action-dispatcher, auto-execute, smartreview-state, seasonal-intel, pricing-optimizer, pricing-executor, birthday-planner, welcome-planner) |
| **Orchestration** | `lib/(molecules)/intelligence/director.ts`, `manager.ts`, `scout.ts`, `tools.ts`, `types.ts`, `context.ts` |
| **Supporting** | `lib/(molecules)/intelligence/blog-engine.ts`, `social-calendar-engine.ts`, `cms-engine.ts`, `cms-cache.ts` |
| **API routes** | `app/api/intelligence/route.ts`, `tasks/route.ts`, `tasks/plan/route.ts`, `tasks/execute/route.ts`, `tasks/review-reply/route.ts`, `preferences/route.ts`, `auto-approval/route.ts`, `blog-engine/route.ts`, `social-calendar/route.ts`, `cms-engine/route.ts` |
| **Cron** | `app/api/cron/naily-auto/route.ts` |
| **UI** | `components/intelligence/TaskCard.tsx` |

**Schema**: `NailyPreference`, `SmartReviewLog`, `ReviewInsight`, `SocialStory`, `ClientConsent`, `AiUsageLog`.

---

## Area 3: Review Flywheel (SmartReview)

**Purpose**: Post-visit review request flow. Generates personalized review content, tracks consent, and feeds into social story generation.

| Category | Files |
|----------|-------|
| **Core logic** | `lib/(molecules)/intelligence/review-insight-analyzer.ts`, `smartreview-content.ts`, `smartreview-templates.ts`, `decision/smartreview-state.ts`, `decision/review-reply.ts` |
| **API routes** | `app/api/cron/smartreview/route.ts`, `app/api/intelligence/tasks/review-reply/route.ts` |

**Schema**: `SmartReviewLog`, `ClientConsent`, `ReviewInsight`.

---

## Area 4: Social Story & Video (Social Ads)

**Purpose**: Turns review insights into social media content — captions, voiceovers, reels. Powers video-SMS and social ads.

| Category | Files |
|----------|-------|
| **Core logic** | `lib/(molecules)/intelligence/social-story-generator.ts`, `reel-assembler.ts`, `reel-caption-builder.ts`, `video-sms-orchestrator.ts` |
| **API routes** | `app/api/intelligence/social-story/route.ts`, `social-story/insights/route.ts`, `app/api/cron/social-story/route.ts`, `app/api/cron/video-sms/route.ts` |
| **Video/FFmpeg** | `lib/(atoms)/video/ffmpeg.ts` |
| **API clients** | `lib/(atoms)/api-clients/smart-video-client.ts`, `cms-api-client.ts` |

**Schema**: `ReviewInsight`, `SocialStory`.

---

## Area 5: AI Outreach (SMS + Email)

**Purpose**: Lead outreach via SMS and email. AI-powered chat for leads, objection handling, magic-link flows, campaign emails, trial drip, and conversion detection.

| Category | Files |
|----------|-------|
| **Core logic** | `lib/outreach/handler.ts`, `sender.ts`, `state-manager.ts`, `types.ts`, `auth.ts`, `outreach-email-sender.ts`, `email-templates.ts`, `campaign-email-templates.ts`, `campaign-sender.ts`, `magic-link-sender.ts`, `trial-drip-service.ts`, `trial-drip-templates.ts`, `prospect-score.ts`, `salongrader-score.ts`, `conversion-detection.ts`, `salon-report-generator.ts`, `lead-sync-service.ts`, `admin-import-service.ts` |
| **SMS** | `lib/(atoms)/sms/twilio.ts`, `sms-api-client.ts` |
| **API routes** | `app/api/outreach/chat/route.ts`, `contacts/route.ts`, `contacts/[id]/route.ts`, `contacts/import/route.ts`, `leads/route.ts`, `start/route.ts`, `test-sms/route.ts`, `resolve-token/route.ts`, `track/route.ts`, `unsubscribe/route.ts`, `activate-trial/route.ts`, `salon-score/route.ts` |
| **SMS routes** | `app/api/sms/inbound/route.ts`, `send/route.ts`, `log/route.ts` |
| **Email inbound** | `app/api/email/inbound/route.ts` |
| **Cron** | `app/api/cron/outreach-emails/route.ts`, `app/api/cron/outreach-magic-link/route.ts`, `app/api/cron/lead-sync/route.ts` |
| **Frontend** | `app/outreach/email-preview/page.tsx` |

**Schema**: `Lead`, `ScheduledOutreachSms`, `MenuImportReview`.

---

## Shared Infrastructure

| Category | Files |
|----------|-------|
| **AI** | `lib/(atoms)/ai/bedrock.ts`, `bedrock-image.ts` |
| **Config** | `lib/(atoms)/config/env.ts` |
| **API clients** | `lib/(atoms)/api-clients/service-api-client.ts`, `cms-api-client.ts`, `smart-video-client.ts` |
| **DB** | `lib/businessDb.ts` (read-only wrapper) |
| **Prisma** | `prisma/schema.prisma` (relevant models only in export) |

---

## Docs (for context)

| Doc | Purpose |
|-----|---------|
| `docs/NAILY-INTELLIGENCE-STATUS.md` | Full Naily module status |
| `docs/decision-engine/*.md` | Decision engine build plans |
| `docs/BUILD-PLAN-smart-video-sms.md` | Video-SMS flow |
| `docs/BUILD-PLAN-social-calendar-engine.md` | Social calendar |
| `EMAIL_OUTREACH_README.md` | Email outreach flow |

---

## Suggested Review Order

1. **Fact Finder** — Understand pain extraction and state machine
2. **Review Flywheel** — SmartReview → ReviewInsight → SocialStory pipeline
3. **Social Story** — Reel assembly, caption builder, video-SMS
4. **Naily Tasks** — Scanners → Decision Engine → Execution flow
5. **AI Outreach** — SMS handler, email sender, campaign flow, magic-link

---

## Memory / Session

- **Redis**: Rate limits (`naily:sms_limit:*`), fingerprints, dedup
- **Prisma**: Conversations, messages, NailyPreference, SmartReviewLog, ReviewInsight, SocialStory
