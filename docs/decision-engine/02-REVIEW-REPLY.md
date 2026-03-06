# Plan 2: Review Reply Needed → DRAFT_REVIEW_REPLY

> **Phase**: 2 (PARALLEL — can run alongside Plans 1, 3-6)
> **File**: `lib/(molecules)/intelligence/decision/review-reply.ts`
> **Depends on**: Plan 0 (shared infra) — `message-drafter`, `fingerprint`, `types`

---

## Context

The scanner (`naily-tasks.ts → scanUnrepliedReviews()`) finds `business_review` records that have zero `business_review_reply` entries. It returns them sorted by rating (worst first).

This plan defines: determine the tone strategy based on rating, draft a reply using LLM, present to owner for editing/approval, then post via business-backend API.

## Scanner Data Available

From `NailyTask.data` when `type === 'review_reply_needed'`:

```typescript
{
  reviewId: number;
  rating: number;     // 1-5
}
```

Additional from `NailyTask`:
- `title`: "★★★★☆ review needs a response (June Brown)"
- `details`: includes review title, content snippet, technician name, date posted

## Decision Flow: `planReviewReply(task, businessId)`

### Step 1: Fetch full review + business context

```typescript
const review = await readonlyQuery('business_review', 'findFirst', {
  where: { id: task.data.reviewId },
  select: {
    id: true, rating: true, title: true, content: true,
    created_at: true, technician_id: true, user_id: true,
  },
}, businessId);

const business = await readonlyQuery('new_business', 'findFirst', {
  where: {},
  select: { name: true, address: true, is_vietnamese_owned: true },
}, businessId);

// Get tech name if review mentions a technician
let techName: string | null = null;
if (review.technician_id) {
  const tech = await readonlyQuery('technician', 'findFirst', {
    where: { id: review.technician_id },
    select: { full_name: true },
  }, businessId);
  techName = tech?.full_name;
}
```

### Step 2: Determine tone strategy (DETERMINISTIC — no LLM)

```typescript
function determineToneStrategy(rating: number): 'empathetic_recovery' | 'acknowledge_improve' | 'grateful_personal' {
  if (rating <= 2) return 'empathetic_recovery';
  if (rating === 3) return 'acknowledge_improve';
  return 'grateful_personal';  // 4-5 stars
}
```

**Tone rules:**

| Rating | Strategy | Behavior |
|--------|----------|----------|
| 1-2 ★ | `empathetic_recovery` | Apologize sincerely. Acknowledge the specific complaint. Offer to make it right. Invite them back. Never be defensive. |
| 3 ★ | `acknowledge_improve` | Thank them. Acknowledge the mixed experience. Mention what you're doing to improve. Invite back. |
| 4-5 ★ | `grateful_personal` | Warm thank you. Reference something specific from their review. Mention tech by name if applicable. Invite back. |

### Step 3: Draft reply using LLM

```typescript
const replyText = await draftMessage({
  messageType: 'review_reply',
  language: business.is_vietnamese_owned ? 'vi' : 'en',  // or detect from review content
  businessName: business.name,
  recipientFirstName: '',  // not used for replies
  reviewContent: review.content,
  reviewRating: review.rating,
  toneStrategy,
  techName,
});
```

**LLM prompt constraints for review replies:**
- 2-4 sentences max
- Never generic ("Thank you for your feedback" alone is not acceptable)
- Must reference a specific detail from the review content
- If tech is named in a good review → thank the tech by name
- If tech is named in a bad review → "We've spoken with our team" (never throw tech under the bus)
- Never offer specific discounts or freebies (owner decides that)
- Language: match the review language, or use business default

### Step 4: Build ActionPlan

```typescript
return {
  taskId: task.id,
  taskType: 'review_reply_needed',
  fingerprint,
  actions: [
    {
      id: generateActionId(),
      actionType: 'POST_REVIEW_REPLY',
      status: 'proposed',
      label: 'Post reply',
      draftContent: replyText,
      metadata: { reviewId: review.id, rating: review.rating, toneStrategy },
    },
  ],
  context: {
    reviewTitle: review.title,
    reviewContent: review.content,
    reviewRating: review.rating,
    techName,
    businessName: business.name,
  },
  createdAt: new Date().toISOString(),
  expiresAt: /* 7 days from now — reviews don't expire fast */,
};
```

### Step 5: Execution (on owner approve)

When owner taps "Post reply":

1. **POST to business-backend API** to create a `business_review_reply`:
   - Endpoint: `POST {BUSINESS_BACKEND_URL}/api/reviews/{reviewId}/reply` (need to confirm exact endpoint)
   - Body: `{ content: action.draftContent, user_id: ownerUserId }`
2. If owner edits the text before approving → use the edited version
3. **Log** — record success/failure
4. **Mark fingerprint** — so this review doesn't show up again

**Important**: AI-CRM cannot write to `business_review_reply` directly (read-only DB). The reply MUST go through business-backend's REST API. If the API endpoint doesn't exist yet, this is a dependency on the business-backend team.

## Frontend Card Layout

```
┌──────────────────────────────────────────────────────────────┐
│ ⭐ REVIEW REPLY NEEDED                              HIGH     │
│ ★★☆☆☆ review needs a response (June Brown)                  │
│                                                              │
│ ▼ Expanded:                                                  │
│                                                              │
│ Original review:                                             │
│ "Had to wait 45 minutes past my appointment time.            │
│  The actual service was fine but the wait was unacceptable." │
│                                                              │
│ Naily's draft reply:                                         │
│ ┌──────────────────────────────────────────────────────────┐ │
│ │ "Hi June, I'm sorry about the long wait — that's not    │ │
│ │  the experience we want for you. We've adjusted our      │ │
│ │  scheduling to prevent overbooking. We'd love the        │ │
│ │  chance to make it up to you on your next visit."        │ │
│ └──────────────────────────────────────────────────────────┘ │
│                                                              │
│ [Post Reply]  [Edit]  [Dismiss]                              │
└──────────────────────────────────────────────────────────────┘
```

The **Edit** button lets the owner modify the draft in a text area before posting.

## External Dependency

**business-backend must expose**: A REST endpoint to create a review reply. If it doesn't exist:
- Option A: Ask business-backend team to add `POST /api/reviews/:id/reply`
- Option B: For MVP, just display the draft for the owner to manually copy-paste into their review management tool

## TODO Checklist

- [ ] Create `decision/review-reply.ts` with `planReviewReply()`
- [ ] Implement `determineToneStrategy()` rule function
- [ ] Add `review_reply` prompt template to message drafter
- [ ] Create execution handler for `POST_REVIEW_REPLY` action type
- [ ] Confirm business-backend review reply API endpoint exists (or flag as blocker)
- [ ] Update `TaskCard.tsx` to show review content + editable draft reply
- [ ] Test: draft quality for 1-star, 3-star, and 5-star reviews
- [ ] Test: Vietnamese review gets Vietnamese reply
