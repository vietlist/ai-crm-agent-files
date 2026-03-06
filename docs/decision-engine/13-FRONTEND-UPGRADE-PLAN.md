# Phase 5: Frontend Upgrade — From Cards to Conversations

**Purpose**: Upgrade `TaskCard.tsx` and `page.tsx` to render the enriched intelligence layer: Naily's reasoning, sentiment analysis, proactive proposals, and richer action UIs.
**Location**: `components/intelligence/TaskCard.tsx`, `app/intelligence/page.tsx`

---

## What Changes

### The Card Layout Evolution

**Current card** (basic):
```
┌────────────────────────────────────────┐
│ ⚠️ HIGH — review_reply_needed          │
│ Review #18 needs reply (4★)            │
│                                        │
│ ▼ Details                              │
│   Draft: "Thank you for your review.." │
│   [Post Reply] [Dismiss]               │
└────────────────────────────────────────┘
```

**Upgraded card** (receptionist):
```
┌────────────────────────────────────────┐
│ ★★★★☆ Review — June Brown              │
│                                        │
│ 👍 nail quality  👎 wait time           │
│                                        │
│ 💬 Naily's take:                       │
│ "Client loved June's work but waited   │
│  40 min. June had 6 back-to-backs      │
│  that day — scheduling crunch, not a   │
│  tech issue. Reply should acknowledge  │
│  the wait specifically."               │
│                                        │
│ ── Draft Reply ──────────────────────  │
│ "We really appreciate you sharing      │
│  this. June works hard to make every   │
│  set perfect, and we're glad that      │
│  showed. You're right that the wait    │
│  was too long — we've since added      │
│  buffer time between appointments."    │
│                                        │
│ [Post Reply]  [Edit ✏️]  [Dismiss]      │
│                                        │
│ 💡 Next: Consider adding 15-min buffer │
│    between appointments on busy days   │
└────────────────────────────────────────┘
```

---

## New Sub-Components

### 1. `SentimentTags` component

Renders Llama's sentiment analysis as colored tags.

```tsx
function SentimentTags({ sentiment }: { sentiment: SentimentAnalysis }) {
  return (
    <div className="flex flex-wrap gap-1.5 mb-3">
      {sentiment.keyPraise.map(item => (
        <span key={item} className="inline-flex items-center gap-1 px-2 py-0.5
          bg-green-50 text-green-700 text-xs rounded-full border border-green-200">
          👍 {item}
        </span>
      ))}
      {sentiment.keyComplaint.map(item => (
        <span key={item} className="inline-flex items-center gap-1 px-2 py-0.5
          bg-red-50 text-red-700 text-xs rounded-full border border-red-200">
          👎 {item}
        </span>
      ))}
    </div>
  );
}
```

### 2. `NailyReasoning` component

Renders Opus's strategic reasoning in a conversational style.

```tsx
function NailyReasoning({ reasoning, keyPoints }: { reasoning: string; keyPoints?: string[] }) {
  return (
    <div className="bg-indigo-50 border border-indigo-100 rounded-lg p-3 mb-3">
      <div className="flex items-center gap-1.5 mb-1.5">
        <span className="text-indigo-600 font-medium text-sm">💬 Naily's take</span>
      </div>
      <p className="text-sm text-gray-700 leading-relaxed">{reasoning}</p>
      {keyPoints && keyPoints.length > 0 && (
        <ul className="mt-2 space-y-1">
          {keyPoints.map((point, i) => (
            <li key={i} className="text-xs text-gray-600 flex items-start gap-1.5">
              <span className="text-indigo-400 mt-0.5">•</span>
              {point}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
```

### 3. `ProactiveSuggestion` component

Renders Opus's next-move suggestion as a subtle CTA.

```tsx
function ProactiveSuggestion({ suggestion }: { suggestion: string }) {
  return (
    <div className="mt-3 bg-amber-50 border border-amber-100 rounded-lg px-3 py-2
      flex items-start gap-2">
      <span className="text-amber-500 text-sm mt-0.5">💡</span>
      <div>
        <span className="text-xs font-medium text-amber-700">Naily suggests:</span>
        <p className="text-sm text-gray-700">{suggestion}</p>
      </div>
    </div>
  );
}
```

### 4. `ClientRankingList` component

For multi-client scenarios (gap recovery, tech outreach), renders the ranked list with per-client reasoning.

```tsx
function ClientRankingList({ clients, actions, onApprove, onSkip }: ClientRankingProps) {
  return (
    <div className="space-y-3">
      {clients.map((client, i) => {
        const action = actions[i];
        return (
          <div key={client.clientId}
            className="border border-gray-200 rounded-lg p-3 bg-white">
            <div className="flex items-center justify-between mb-1">
              <div className="flex items-center gap-2">
                <span className="bg-indigo-100 text-indigo-700 text-xs
                  font-bold rounded-full w-5 h-5 flex items-center justify-center">
                  {client.rank}
                </span>
                <span className="font-medium text-sm">{client.clientName}</span>
                <LikelihoodBadge level={client.likelihood} />
              </div>
            </div>
            <p className="text-xs text-gray-500 mb-2">{client.reason}</p>
            {action?.draftContent && (
              <div className="bg-gray-50 rounded p-2 mb-2">
                <p className="text-sm text-gray-700 italic">"{action.draftContent}"</p>
              </div>
            )}
            <div className="flex gap-2">
              <button onClick={() => onApprove(action)}
                className="text-xs px-3 py-1 bg-green-600 text-white rounded hover:bg-green-700">
                Send ✓
              </button>
              <button onClick={() => onSkip(action)}
                className="text-xs px-3 py-1 bg-gray-200 text-gray-600 rounded hover:bg-gray-300">
                Skip
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
```

### 5. `CouponProposal` component

For coupon scenarios where Opus proposes a new coupon.

```tsx
function CouponProposal({ proposal, onCreateNew, onPromoteExisting, onDismiss }: CouponProposalProps) {
  const details = JSON.parse(proposal.draftContent || '{}');
  return (
    <div className="bg-purple-50 border border-purple-200 rounded-lg p-4">
      <h4 className="font-semibold text-purple-800 text-sm mb-2">
        💡 Naily proposes: "{details.name}"
      </h4>
      <div className="grid grid-cols-2 gap-2 text-xs text-gray-600 mb-3">
        <div>Discount: <b>{details.discount}</b></div>
        <div>Target: <b>{details.target}</b></div>
        <div>From: <b>{details.validFrom}</b></div>
        <div>To: <b>{details.validTo}</b></div>
      </div>
      <div className="flex gap-2">
        <button onClick={onCreateNew}
          className="text-xs px-3 py-1.5 bg-purple-600 text-white rounded hover:bg-purple-700">
          Create New Coupon
        </button>
        <button onClick={onPromoteExisting}
          className="text-xs px-3 py-1.5 bg-gray-200 text-gray-600 rounded hover:bg-gray-300">
          Promote Existing Instead
        </button>
        <button onClick={onDismiss}
          className="text-xs px-3 py-1.5 text-gray-400 hover:text-gray-600">
          Dismiss
        </button>
      </div>
    </div>
  );
}
```

---

## Upgraded TaskCard Structure

```tsx
function TaskCard({ task }: { task: EnrichedTask }) {
  const plan = task.actionPlan;
  const context = plan?.context;

  return (
    <div className="card">
      {/* Header: type-specific icon + title */}
      <TaskHeader task={task} />

      {/* Sentiment tags (if review) */}
      {context?.sentiment && <SentimentTags sentiment={context.sentiment} />}

      {/* Naily's reasoning (from Opus) */}
      {context?.reasoning && (
        <NailyReasoning
          reasoning={context.reasoning}
          keyPoints={context.keyPoints}
        />
      )}

      {/* Action area — type-specific */}
      {plan?.actions && plan.actions.length > 0 && (
        <ActionArea task={task} plan={plan} />
      )}

      {/* Proactive suggestion (from Opus) */}
      {context?.suggestedNextMove && (
        <ProactiveSuggestion suggestion={context.suggestedNextMove} />
      )}
    </div>
  );
}
```

The `ActionArea` dispatches to the appropriate sub-component:
- `POST_REVIEW_REPLY` → editable text area with Post/Edit/Dismiss
- `SEND_*_SMS` with `clientRanking` → `ClientRankingList`
- `SEND_*_SMS` without ranking → single SMS preview with Send/Skip
- `PROPOSE_NEW_COUPON` → `CouponProposal`
- `DEACTIVATE_COUPON` / `EXTEND_COUPON` → simple confirm buttons
- `ACKNOWLEDGE` → no action buttons, just info

---

## Edit Mode

For review replies and SMS drafts, add an **Edit** button:

```tsx
const [editing, setEditing] = useState(false);
const [editedText, setEditedText] = useState(action.draftContent);

{editing ? (
  <div>
    <textarea value={editedText} onChange={e => setEditedText(e.target.value)}
      className="w-full border rounded p-2 text-sm" rows={4} />
    <div className="flex gap-2 mt-2">
      <button onClick={() => handleApprove(editedText)}>Save & Send</button>
      <button onClick={() => setEditing(false)}>Cancel</button>
    </div>
  </div>
) : (
  <div>
    <p className="italic text-sm">"{action.draftContent}"</p>
    <button onClick={() => setEditing(true)}>Edit ✏️</button>
  </div>
)}
```

This lets the owner tweak Sonnet's draft before approving — the "edit a bit & approve" flow.

---

## Page-Level Changes (`page.tsx`)

Minimal changes:
- Pass new `context` fields through to `TaskCard`
- Add a loading skeleton for the slightly longer load time (Llama + Opus adds ~3-5s)
- Add a "Naily is thinking..." indicator during the enrichment phase

---

## Dependencies

- All Phase 4 scenario upgrades (to populate `reasoning`, `sentiment`, `keyPoints`, etc. in `ActionPlan.context`)
- New types from Phase 1 (`SentimentAnalysis`) and Phase 2 (`StrategyAdvice`, `ClientRank`)

## Build Order

**Phase 5** — final phase. Must wait for at least some scenario upgrades to have data to render. Can be built incrementally: start with `NailyReasoning` + `SentimentTags` (just rendering new context fields), then add `ClientRankingList` and `CouponProposal` as those scenarios are upgraded.

## Design Principles

- Cards should feel like reading a message from a smart assistant, not looking at a dashboard
- Reasoning should be conversational ("Sarah has come 12 times...") not robotic ("Client attendance: 12")
- Actions should be one tap away — the owner's job is to review and approve, not to figure out what to do
- Edit should be easy but not required — the default should be good enough most of the time
