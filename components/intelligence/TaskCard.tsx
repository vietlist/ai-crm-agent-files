'use client';

import {
  AlertCircle,
  AlertTriangle,
  BarChart3,
  Bell,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Edit3,
  ExternalLink,
  Footprints,
  Info,
  Loader2,
  Megaphone,
  MessageSquare,
  Play,
  Plus,
  Power,
  RefreshCw,
  Send,
  Star,
  Tag,
  TrendingDown,
  TrendingUp,
  Trophy,
  UserCheck,
  Users,
  X,
  XCircle,
  Lightbulb,
  DollarSign,
  Share2,
} from 'lucide-react';
import { useState } from 'react';
import { cn } from '@/lib/utils/cn';

// ── Types ──────────────────────────────────────────────────

export type TaskUrgency = 'high' | 'medium' | 'low' | 'info';

export interface SentimentAnalysis {
  overall: 'positive' | 'mixed' | 'negative';
  score: number;
  keyPraise: string[];
  keyComplaint: string[];
  emotionalTone: string;
  language: 'en' | 'vi' | 'mixed';
}

export interface ClientRank {
  clientId: number;
  clientName: string;
  rank: number;
  reason: string;
  likelihood: 'high' | 'medium' | 'low';
}

export interface ActionRecipient {
  userId: number;
  name: string;
  phone: string;
  score?: number;
  language?: 'en' | 'vi';
}

export interface ProposedAction {
  id: string;
  actionType: string;
  status: string;
  label: string;
  draftContent?: string;
  recipients?: ActionRecipient[];
  metadata?: Record<string, unknown>;
}

export interface ActionPlanContext {
  reasoning?: string;
  sentiment?: SentimentAnalysis;
  keyPoints?: string[];
  suggestedNextMove?: string;
  clientRanking?: ClientRank[];
  [key: string]: unknown;
}

export interface ActionPlan {
  taskId: string;
  taskType: string;
  fingerprint: string;
  actions: ProposedAction[];
  context: ActionPlanContext;
  createdAt: string;
  expiresAt: string;
}

export interface NailyTaskData {
  id: string;
  type: string;
  title: string;
  urgency: TaskUrgency;
  details: string;
  suggestedAction: string;
  data?: Record<string, unknown>;
  actionPlan?: ActionPlan | null;
  planReason?: string;
}

// ── Urgency config ─────────────────────────────────────────

const urgencyConfig: Record<TaskUrgency, { bg: string; border: string; badge: string; badgeBg: string; icon: typeof AlertTriangle }> = {
  high: {
    bg: 'bg-red-50/60',
    border: 'border-red-200',
    badge: 'text-red-700',
    badgeBg: 'bg-red-100',
    icon: AlertTriangle,
  },
  medium: {
    bg: 'bg-amber-50/60',
    border: 'border-amber-200',
    badge: 'text-amber-700',
    badgeBg: 'bg-amber-100',
    icon: Bell,
  },
  low: {
    bg: 'bg-blue-50/60',
    border: 'border-blue-200',
    badge: 'text-blue-700',
    badgeBg: 'bg-blue-100',
    icon: Info,
  },
  info: {
    bg: 'bg-purple-50/60',
    border: 'border-purple-200',
    badge: 'text-purple-700',
    badgeBg: 'bg-purple-100',
    icon: Info,
  },
};

const typeIcons: Record<string, typeof AlertTriangle> = {
  morning_brief: Clock,
  no_show_alert: AlertTriangle,
  review_reply_needed: Star,
  coupon_expiring: Tag,
  schedule_gap: Calendar,
  rebook_opportunity: Users,
  tech_utilization: TrendingDown,
  eod_report: BarChart3,
  walkin_detected: Footprints,
  marketing_opportunity: Megaphone,
  pricing_optimizer: DollarSign,
  demand_prediction: TrendingUp,
  workflow_coaching: Lightbulb,
  revenue_pattern: DollarSign,
  staff_performance: Users,
  social_calendar: Share2,
};

// ── Sub-components: Enriched intelligence display ──────────

function SentimentTags({ sentiment }: { sentiment: SentimentAnalysis }) {
  if (sentiment.keyPraise.length === 0 && sentiment.keyComplaint.length === 0) return null;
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

function NailyReasoning({ summary, reasoning, keyPoints }: { summary?: string; reasoning: string; keyPoints?: string[] }) {
  const [showDetail, setShowDetail] = useState(false);
  const displaySummary = summary || reasoning.split(/[.!?]\s/)[0] + '.';
  const hasDetail = reasoning && reasoning !== displaySummary;

  return (
    <div className="bg-indigo-50 border border-indigo-100 rounded-lg p-3 mb-3">
      <div className="flex items-center gap-1.5 mb-1.5">
        <span className="text-indigo-600 font-medium text-sm">💬 Naily&apos;s take</span>
      </div>
      <p className="text-sm text-gray-800 leading-relaxed font-medium">{displaySummary}</p>

      {hasDetail && (
        <>
          <button
            onClick={() => setShowDetail(!showDetail)}
            className="mt-1.5 text-[11px] font-medium text-indigo-500 hover:text-indigo-700 transition-colors cursor-pointer"
          >
            {showDetail ? 'Hide reasoning' : 'Show reasoning'}
          </button>

          {showDetail && (
            <div className="mt-2 pt-2 border-t border-indigo-100">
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
          )}
        </>
      )}

      {!hasDetail && keyPoints && keyPoints.length > 0 && (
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

function LikelihoodBadge({ level }: { level: 'high' | 'medium' | 'low' }) {
  const styles = {
    high: 'bg-emerald-100 text-emerald-700',
    medium: 'bg-amber-100 text-amber-700',
    low: 'bg-neutral-100 text-neutral-500',
  };
  return (
    <span className={cn('text-[10px] font-bold px-1.5 py-0.5 rounded-full', styles[level])}>
      {level}
    </span>
  );
}

// ── Editable Draft ─────────────────────────────────────────

interface EditableDraftProps {
  draftContent: string;
  onApprove: (text: string) => void;
  onDismiss: () => void;
  approveLabel?: string;
  state: 'pending' | 'sending' | 'sent' | 'failed';
  onRetry?: () => void;
}

function EditableDraft({ draftContent, onApprove, onDismiss, approveLabel = 'Send', state, onRetry }: EditableDraftProps) {
  const [editing, setEditing] = useState(false);
  const [editedText, setEditedText] = useState(draftContent);

  if (state === 'sent') {
    return (
      <div className="flex items-center gap-1 text-emerald-600 py-1">
        <Check className="w-3.5 h-3.5" />
        <span className="text-[11px] font-semibold">Sent</span>
      </div>
    );
  }

  if (state === 'sending') {
    return (
      <div className="flex items-center gap-1.5 text-blue-600 py-1">
        <Loader2 className="w-3.5 h-3.5 animate-spin" />
        <span className="text-[11px] font-medium">Sending...</span>
      </div>
    );
  }

  if (state === 'failed') {
    return (
      <div className="flex items-center gap-1.5 py-1">
        <span className="text-[11px] font-medium text-red-500">Failed</span>
        {onRetry && (
          <button onClick={onRetry} className="text-[11px] text-blue-500 hover:underline cursor-pointer">
            Retry
          </button>
        )}
      </div>
    );
  }

  if (editing) {
    return (
      <div className="mt-1">
        <textarea
          value={editedText}
          onChange={e => setEditedText(e.target.value)}
          className="w-full border border-neutral-300 rounded-lg p-2.5 text-sm text-neutral-700 leading-relaxed focus:outline-none focus:border-indigo-400 focus:ring-1 focus:ring-indigo-200 resize-none"
          rows={4}
        />
        <div className="flex gap-2 mt-2">
          <button
            onClick={() => { setEditing(false); onApprove(editedText); }}
            className="flex items-center gap-1 px-3 py-1.5 text-[11px] font-semibold rounded-md bg-emerald-500 text-white hover:bg-emerald-600 transition-colors shadow-sm cursor-pointer"
          >
            <Send className="w-3 h-3" />
            Save & {approveLabel}
          </button>
          <button
            onClick={() => { setEditing(false); setEditedText(draftContent); }}
            className="flex items-center gap-1 px-3 py-1.5 text-[11px] font-medium rounded-md text-neutral-500 hover:bg-neutral-100 transition-colors cursor-pointer"
          >
            <X className="w-3 h-3" />
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="bg-gray-50 rounded-lg p-2.5 mb-2">
        <p className="text-sm text-gray-700 italic leading-relaxed">&ldquo;{draftContent}&rdquo;</p>
      </div>
      <div className="flex items-center gap-2">
        <button
          onClick={() => onApprove(draftContent)}
          className="flex items-center gap-1 px-3 py-1.5 text-[11px] font-semibold rounded-md bg-emerald-500 text-white hover:bg-emerald-600 transition-colors shadow-sm cursor-pointer"
        >
          <Send className="w-3 h-3" />
          {approveLabel}
        </button>
        <button
          onClick={() => setEditing(true)}
          className="flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded-md text-neutral-500 hover:bg-neutral-100 transition-colors cursor-pointer"
        >
          <Edit3 className="w-3 h-3" />
          Edit
        </button>
        <button
          onClick={onDismiss}
          className="px-2.5 py-1.5 text-[11px] font-medium rounded-md text-neutral-400 hover:text-neutral-600 transition-colors cursor-pointer"
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}

// ── CouponProposal component ──────────────────────────────

interface CouponProposalProps {
  proposal: ProposedAction;
  onCreateNew: () => void;
  onPromoteExisting: () => void;
  onDismiss: () => void;
  state: 'pending' | 'sending' | 'sent' | 'failed';
}

function CouponProposal({ proposal, onCreateNew, onPromoteExisting, onDismiss, state }: CouponProposalProps) {
  let details: Record<string, string> = {};
  try {
    details = JSON.parse(proposal.draftContent || '{}');
  } catch { /* ignore parse errors */ }

  if (state === 'sent') {
    return (
      <div className="flex items-center gap-1 text-emerald-600 py-1">
        <Check className="w-3.5 h-3.5" />
        <span className="text-[11px] font-semibold">Action taken</span>
      </div>
    );
  }

  if (state === 'sending') {
    return (
      <div className="flex items-center gap-1.5 text-purple-600 py-1">
        <Loader2 className="w-3.5 h-3.5 animate-spin" />
        <span className="text-[11px] font-medium">Processing...</span>
      </div>
    );
  }

  return (
    <div className="bg-purple-50 border border-purple-200 rounded-lg p-4">
      {details.name && (
        <h4 className="font-semibold text-purple-800 text-sm mb-2">
          💡 Naily proposes: &ldquo;{details.name}&rdquo;
        </h4>
      )}
      {(details.discount || details.target || details.validFrom || details.validTo) && (
        <div className="grid grid-cols-2 gap-2 text-xs text-gray-600 mb-3">
          {details.discount && <div>Discount: <b>{details.discount}</b></div>}
          {details.target && <div>Target: <b>{details.target}</b></div>}
          {details.validFrom && <div>From: <b>{details.validFrom}</b></div>}
          {details.validTo && <div>To: <b>{details.validTo}</b></div>}
        </div>
      )}
      <div className="flex gap-2">
        <button onClick={onCreateNew}
          className="text-xs px-3 py-1.5 bg-purple-600 text-white rounded hover:bg-purple-700 transition-colors cursor-pointer">
          Create New Coupon
        </button>
        <button onClick={onPromoteExisting}
          className="text-xs px-3 py-1.5 bg-gray-200 text-gray-600 rounded hover:bg-gray-300 transition-colors cursor-pointer">
          Promote Existing Instead
        </button>
        <button onClick={onDismiss}
          className="text-xs px-3 py-1.5 text-gray-400 hover:text-gray-600 transition-colors cursor-pointer">
          Dismiss
        </button>
      </div>
    </div>
  );
}

// ── Props ──────────────────────────────────────────────────

const DEFERRED_TASK_TYPES = new Set(['schedule_gap', 'tech_utilization', 'marketing_opportunity']);

interface TaskCardProps {
  task: NailyTaskData;
  businessId?: number;
  onApprove?: (task: NailyTaskData) => void;
  onReject?: (task: NailyTaskData) => void;
  onActionApprove?: (task: NailyTaskData, action: ProposedAction) => Promise<string>;
  onActionReject?: (task: NailyTaskData, action: ProposedAction) => Promise<void>;
  onGeneratePlan?: (task: NailyTaskData, onStatus?: (msg: string) => void) => Promise<NailyTaskData>;
}

// ── Main Component ─────────────────────────────────────────

export function TaskCard({ task: initialTask, businessId, onApprove, onReject, onActionApprove, onActionReject, onGeneratePlan }: TaskCardProps) {
  const [task, setTask] = useState(initialTask);
  const [expanded, setExpanded] = useState(false);
  const [status, setStatus] = useState<'pending' | 'approved' | 'rejected'>('pending');
  const [generating, setGenerating] = useState(false);
  const [streamStatus, setStreamStatus] = useState('');

  const config = urgencyConfig[task.urgency];
  const TypeIcon = typeIcons[task.type] || MessageSquare;
  const plan = task.actionPlan;
  const context = plan?.context as ActionPlanContext | undefined;

  const hasActionPlan = plan && plan.actions.length > 0;
  const hasSMSActions = hasActionPlan && plan!.actions.some(a => a.actionType === 'SEND_GAP_SMS' || a.actionType === 'SEND_GAP_VIDEO_SMS');
  const hasRebookActions = hasActionPlan && plan!.actions.some(a => a.actionType === 'SEND_REBOOK_SMS');
  const hasNoShowActions = hasActionPlan && plan!.actions.some(
    a => a.actionType === 'SEND_NOSHOW_CHECKIN_SMS' || a.actionType === 'FLAG_NOSHOW'
  );
  const hasCouponActions = hasActionPlan && plan!.actions.some(
    a => a.actionType === 'PROMOTE_COUPON_SMS' || a.actionType === 'DEACTIVATE_COUPON' || a.actionType === 'EXTEND_COUPON'
  );
  const hasReviewReply = hasActionPlan && plan!.actions.some(a => a.actionType === 'POST_REVIEW_REPLY');
  const hasCouponProposal = hasActionPlan && plan!.actions.some(a => a.actionType === 'PROPOSE_NEW_COUPON');
  const hasTechOutreach = hasActionPlan && plan!.actions.some(a => a.actionType === 'SEND_TECH_OUTREACH_SMS');
  const hasWalkInActions = hasActionPlan && plan!.actions.some(a => a.actionType === 'BOOK_WALKIN_APPOINTMENT');
  const hasMarketingActions = hasActionPlan && plan!.actions.some(
    a => a.actionType === 'REQUEST_SOCIAL_POST' || a.actionType === 'REQUEST_BLOG_POST'
      || a.actionType === 'PROPOSE_PROMO_CAMPAIGN' || a.actionType === 'REQUEST_REVIEW_SOLICITATION'
  );
  const hasPricingActions = hasActionPlan && plan!.actions.some(a => a.actionType === 'UPDATE_SERVICE_PRICE');
  const isWalkIn = task.type === 'walkin_detected';
  const isEODReport = task.type === 'eod_report';
  const isMarketing = task.type === 'marketing_opportunity';
  const isStaffPerformance = task.type === 'staff_performance';
  const isSocialCalendar = task.type === 'social_calendar';
  const isDemandPrediction = task.type === 'demand_prediction';
  const isRevenuePattern = task.type === 'revenue_pattern';

  const isDeferred = DEFERRED_TASK_TYPES.has(task.type) && !hasActionPlan;
  const hasPlanFailure = isDeferred && !!task.planReason;

  const handleGenerate = async () => {
    if (!onGeneratePlan || generating) return;
    setGenerating(true);
    setStreamStatus('');
    try {
      const updated = await onGeneratePlan(task, (msg) => setStreamStatus(msg));
      setTask(updated);
      setExpanded(true);
    } catch (err) {
      console.error('Plan generation failed:', err);
    } finally {
      setGenerating(false);
      setStreamStatus('');
    }
  };

  const handleApprove = () => {
    setStatus('approved');
    onApprove?.(task);
  };

  const handleReject = () => {
    setStatus('rejected');
    onReject?.(task);
  };

  if (status !== 'pending') {
    return (
      <div className={cn(
        'rounded-xl border px-4 py-3 flex items-center gap-3 transition-all',
        status === 'approved' ? 'bg-emerald-50/50 border-emerald-200' : 'bg-neutral-50 border-neutral-200',
      )}>
        {status === 'approved' ? (
          <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0" />
        ) : (
          <XCircle className="w-5 h-5 text-neutral-400 shrink-0" />
        )}
        <div className="flex-1 min-w-0">
          <p className={cn('text-sm truncate', status === 'approved' ? 'text-emerald-700' : 'text-neutral-500 line-through')}>
            {task.title}
          </p>
        </div>
        <span className={cn(
          'text-xs font-medium px-2 py-0.5 rounded-full',
          status === 'approved' ? 'bg-emerald-100 text-emerald-700' : 'bg-neutral-100 text-neutral-500',
        )}>
          {status === 'approved' ? 'Approved' : 'Dismissed'}
        </span>
      </div>
    );
  }

  return (
    <div className={cn('rounded-xl border transition-all', config.bg, config.border)}>
      {/* Header */}
      <button
        onClick={() => setExpanded(!expanded)}
        className="w-full flex items-start gap-3 px-4 py-3 text-left cursor-pointer"
      >
        <div className={cn('shrink-0 mt-0.5 w-8 h-8 rounded-lg flex items-center justify-center', config.badgeBg)}>
          <TypeIcon className={cn('w-4 h-4', config.badge)} />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-0.5">
            <span className={cn('text-[10px] uppercase font-bold tracking-wider px-1.5 py-0.5 rounded', config.badgeBg, config.badge)}>
              {task.urgency}
            </span>
            <span className="text-[10px] text-neutral-400 uppercase tracking-wider">
              {task.type.replace(/_/g, ' ')}
            </span>
          </div>
          <p className="text-sm font-semibold text-neutral-800 leading-snug">
            {task.title}
          </p>
        </div>
        {expanded ? (
          <ChevronUp className="w-4 h-4 text-neutral-400 shrink-0 mt-1" />
        ) : (
          <ChevronDown className="w-4 h-4 text-neutral-400 shrink-0 mt-1" />
        )}
      </button>

      {/* Expanded details */}
      {expanded && (
        <div className="px-4 pb-4 pt-0">
          <div className="ml-11">
            {/* Sentiment tags (reviews) */}
            {context?.sentiment && <SentimentTags sentiment={context.sentiment} />}

            {/* Naily's reasoning (from Opus) */}
            {context?.reasoning && (
              <NailyReasoning
                summary={context.summary as string | undefined}
                reasoning={context.reasoning}
                keyPoints={context.keyPoints}
              />
            )}

            {/* Fall back to raw details if no reasoning available (skip for types with custom card bodies) */}
            {!context?.reasoning && !isStaffPerformance && !isSocialCalendar && !isDemandPrediction && !isRevenuePattern && (
              <div className="text-sm text-neutral-600 leading-relaxed mb-3 space-y-2">
                {task.details.split('\n').filter(Boolean).map((line, i) => (
                  <p key={i}>{line}</p>
                ))}
              </div>
            )}

            {/* Action area — type-specific */}
            {(isWalkIn || hasWalkInActions) ? (
              <WalkInActions
                task={task}
                actions={plan?.actions || []}
                context={context || {}}
                onActionApprove={onActionApprove}
                onActionReject={onActionReject}
                onDismissAll={handleReject}
              />
            ) : isEODReport ? (
              <EODReportCard
                task={task}
                context={context || {}}
                onAcknowledge={handleApprove}
              />
            ) : isStaffPerformance ? (
              <StaffPerformanceCard
                task={task}
                onAcknowledge={handleApprove}
              />
            ) : isSocialCalendar ? (
              <SocialCalendarCard
                task={task}
                businessId={businessId}
                onAcknowledge={handleApprove}
              />
            ) : isDemandPrediction ? (
              <DemandForecastCard
                task={task}
                onAcknowledge={handleApprove}
              />
            ) : isRevenuePattern ? (
              <RevenuePatternCard
                task={task}
                onAcknowledge={handleApprove}
              />
            ) : hasReviewReply ? (
              <ReviewReplyActions
                task={task}
                actions={plan!.actions}
                context={context || {}}
                onActionApprove={onActionApprove}
                onActionReject={onActionReject}
                onDismissAll={handleReject}
              />
            ) : hasCouponProposal ? (
              <CouponProposalActions
                task={task}
                actions={plan!.actions}
                context={context || {}}
                onActionApprove={onActionApprove}
                onActionReject={onActionReject}
                onDismissAll={handleReject}
              />
            ) : hasCouponActions ? (
              <CouponActions
                task={task}
                actions={plan!.actions}
                context={context || {}}
                onActionApprove={onActionApprove}
                onActionReject={onActionReject}
                onDismissAll={handleReject}
              />
            ) : hasNoShowActions ? (
              <NoShowActions
                task={task}
                actions={plan!.actions}
                context={context || {}}
                onActionApprove={onActionApprove}
                onActionReject={onActionReject}
                onDismissAll={handleReject}
              />
            ) : hasRebookActions ? (
              <RebookActions
                task={task}
                actions={plan!.actions}
                context={context || {}}
                onActionApprove={onActionApprove}
                onActionReject={onActionReject}
                onDismissAll={handleReject}
              />
            ) : hasTechOutreach ? (
              <TechOutreachActions
                task={task}
                actions={plan!.actions}
                context={context || {}}
                onActionApprove={onActionApprove}
                onActionReject={onActionReject}
                onDismissAll={handleReject}
              />
            ) : hasMarketingActions ? (
              <MarketingActions
                task={task}
                actions={plan!.actions}
                context={context || {}}
                onActionApprove={onActionApprove}
                onActionReject={onActionReject}
                onDismissAll={handleReject}
              />
            ) : hasPricingActions ? (
              <PricingActions
                task={task}
                actions={plan!.actions}
                context={context || {}}
                onActionApprove={onActionApprove}
                onActionReject={onActionReject}
                onDismissAll={handleReject}
              />
            ) : hasSMSActions ? (
              <GapRecoveryActions
                task={task}
                actions={plan!.actions}
                context={context || {}}
                onActionApprove={onActionApprove}
                onActionReject={onActionReject}
                onDismissAll={handleReject}
              />
            ) : isDeferred ? (
              <div className="space-y-2">
                {hasPlanFailure && !generating && (
                  <div className="flex items-start gap-2 p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs">
                    <Info className="w-3.5 h-3.5 mt-0.5 shrink-0 text-amber-500" />
                    <span>{task.planReason}</span>
                  </div>
                )}
                {generating && streamStatus && (
                  <div className="flex items-center gap-2 text-xs text-purple-600">
                    <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                    <span>{streamStatus}</span>
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <button
                    onClick={handleGenerate}
                    disabled={generating}
                    className={cn(
                      'flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-lg transition-colors shadow-sm cursor-pointer',
                      generating
                        ? 'bg-purple-400 text-white cursor-wait'
                        : 'bg-purple-600 text-white hover:bg-purple-700',
                    )}
                  >
                    {generating ? (
                      <>
                        <Loader2 className="w-3 h-3 animate-spin" />
                        {streamStatus ? 'Working…' : 'Finding clients…'}
                      </>
                    ) : hasPlanFailure ? (
                      <>
                        <RefreshCw className="w-3 h-3" />
                        Retry
                      </>
                    ) : (
                      <>
                        <Users className="w-3 h-3" />
                        Find matching clients
                      </>
                    )}
                  </button>
                  {!generating && (
                    <button
                      onClick={handleReject}
                      className="px-4 py-1.5 text-xs font-semibold rounded-lg border border-neutral-300 text-neutral-600 hover:bg-neutral-100 transition-colors cursor-pointer"
                    >
                      Dismiss
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <button
                  onClick={handleApprove}
                  className="px-4 py-1.5 text-xs font-semibold rounded-lg bg-emerald-500 text-white hover:bg-emerald-600 transition-colors shadow-sm cursor-pointer"
                >
                  {task.suggestedAction}
                </button>
                <button
                  onClick={handleReject}
                  className="px-4 py-1.5 text-xs font-semibold rounded-lg border border-neutral-300 text-neutral-600 hover:bg-neutral-100 transition-colors cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            )}

            {/* Proactive suggestion (from Opus) */}
            {context?.suggestedNextMove && (
              <ProactiveSuggestion suggestion={context.suggestedNextMove} />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Review Reply Actions ───────────────────────────────────

interface ReviewReplyActionsProps {
  task: NailyTaskData;
  actions: ProposedAction[];
  context: ActionPlanContext;
  onActionApprove?: (task: NailyTaskData, action: ProposedAction) => Promise<string>;
  onActionReject?: (task: NailyTaskData, action: ProposedAction) => Promise<void>;
  onDismissAll: () => void;
}

function ReviewReplyActions({
  task,
  actions,
  onActionApprove,
  onDismissAll,
}: ReviewReplyActionsProps) {
  const replyAction = actions.find(a => a.actionType === 'POST_REVIEW_REPLY');
  const [state, setState] = useState<'pending' | 'sending' | 'sent' | 'failed'>('pending');

  if (!replyAction) return null;

  const handleApprove = async (text: string) => {
    setState('sending');
    try {
      const actionToSend = { ...replyAction, draftContent: text };
      await onActionApprove?.(task, actionToSend);
      setState('sent');
    } catch {
      setState('failed');
    }
  };

  return (
    <div>
      <p className="text-[11px] uppercase font-bold tracking-wider text-neutral-400 mb-2">
        Draft Reply
      </p>
      <EditableDraft
        draftContent={replyAction.draftContent || ''}
        onApprove={handleApprove}
        onDismiss={onDismissAll}
        approveLabel="Post Reply"
        state={state}
        onRetry={() => setState('pending')}
      />
    </div>
  );
}

// ── Coupon Proposal Actions ────────────────────────────────

interface CouponProposalActionsProps {
  task: NailyTaskData;
  actions: ProposedAction[];
  context: ActionPlanContext;
  onActionApprove?: (task: NailyTaskData, action: ProposedAction) => Promise<string>;
  onActionReject?: (task: NailyTaskData, action: ProposedAction) => Promise<void>;
  onDismissAll: () => void;
}

function CouponProposalActions({
  task,
  actions,
  onActionApprove,
  onActionReject,
  onDismissAll,
}: CouponProposalActionsProps) {
  const proposalAction = actions.find(a => a.actionType === 'PROPOSE_NEW_COUPON');
  const [state, setState] = useState<'pending' | 'sending' | 'sent' | 'failed'>('pending');

  if (!proposalAction) return null;

  const handleCreate = async () => {
    setState('sending');
    try {
      await onActionApprove?.(task, proposalAction);
      setState('sent');
    } catch {
      setState('failed');
    }
  };

  const handlePromoteExisting = async () => {
    setState('sending');
    try {
      await onActionReject?.(task, proposalAction);
      setState('sent');
    } catch {
      setState('failed');
    }
  };

  return (
    <CouponProposal
      proposal={proposalAction}
      onCreateNew={handleCreate}
      onPromoteExisting={handlePromoteExisting}
      onDismiss={onDismissAll}
      state={state}
    />
  );
}

// ── Tech Outreach Actions ──────────────────────────────────

interface TechOutreachActionsProps {
  task: NailyTaskData;
  actions: ProposedAction[];
  context: ActionPlanContext;
  onActionApprove?: (task: NailyTaskData, action: ProposedAction) => Promise<string>;
  onActionReject?: (task: NailyTaskData, action: ProposedAction) => Promise<void>;
  onDismissAll: () => void;
}

function TechOutreachActions({
  task,
  actions,
  context,
  onActionApprove,
  onActionReject,
  onDismissAll,
}: TechOutreachActionsProps) {
  const smsActions = actions.filter(a => a.actionType === 'SEND_TECH_OUTREACH_SMS');
  const [actionStates, setActionStates] = useState<Record<string, 'pending' | 'sending' | 'sent' | 'skipped' | 'failed'>>(
    () => Object.fromEntries(actions.map((a) => [a.id, 'pending']))
  );
  const [sendAllLoading, setSendAllLoading] = useState(false);

  const clientRanking = context.clientRanking;
  const pendingActions = smsActions.filter((a) => actionStates[a.id] === 'pending');
  const allDone = smsActions.every(a => actionStates[a.id] !== 'pending');

  const handleSend = async (action: ProposedAction) => {
    setActionStates((prev) => ({ ...prev, [action.id]: 'sending' }));
    try {
      await onActionApprove?.(task, action);
      setActionStates((prev) => ({ ...prev, [action.id]: 'sent' }));
    } catch {
      setActionStates((prev) => ({ ...prev, [action.id]: 'failed' }));
    }
  };

  const handleSkip = async (action: ProposedAction) => {
    setActionStates((prev) => ({ ...prev, [action.id]: 'skipped' }));
    try {
      await onActionReject?.(task, action);
    } catch { /* skip is non-critical */ }
  };

  const handleSendAll = async () => {
    setSendAllLoading(true);
    for (const action of pendingActions) {
      setActionStates((prev) => ({ ...prev, [action.id]: 'sending' }));
      try {
        await onActionApprove?.(task, action);
        setActionStates((prev) => ({ ...prev, [action.id]: 'sent' }));
      } catch {
        setActionStates((prev) => ({ ...prev, [action.id]: 'failed' }));
      }
    }
    setSendAllLoading(false);
  };

  if (clientRanking && clientRanking.length > 0) {
    return (
      <div>
        <p className="text-xs text-neutral-500 mb-2.5">
          Naily ranked {clientRanking.length} client{clientRanking.length !== 1 ? 's' : ''} for targeted outreach:
        </p>
        <ClientRankingList
          clients={clientRanking}
          actions={smsActions}
          actionStates={actionStates}
          onSend={handleSend}
          onSkip={handleSkip}
        />
        <ActionBar
          pendingCount={pendingActions.length}
          allDone={allDone}
          loading={sendAllLoading}
          onSendAll={handleSendAll}
          onDismiss={onDismissAll}
          doneLabel="All outreach messages processed."
        />
      </div>
    );
  }

  return (
    <SMSActionList
      task={task}
      actions={smsActions}
      actionStates={actionStates}
      onSend={handleSend}
      onSkip={handleSkip}
      onSendAll={handleSendAll}
      onDismissAll={onDismissAll}
      sendAllLoading={sendAllLoading}
      pendingActions={pendingActions}
      allDone={allDone}
    />
  );
}

// ── ClientRankingList ──────────────────────────────────────

interface ClientRankingListProps {
  clients: ClientRank[];
  actions: ProposedAction[];
  actionStates: Record<string, string>;
  onSend: (action: ProposedAction) => void;
  onSkip: (action: ProposedAction) => void;
}

function ClientRankingList({ clients, actions, actionStates, onSend, onSkip }: ClientRankingListProps) {
  return (
    <div className="space-y-2">
      {clients.map((client, i) => {
        const action = actions[i];
        if (!action) return null;
        const state = actionStates[action.id] || 'pending';

        return (
          <div key={client.clientId}
            className={cn(
              'border rounded-lg p-3 bg-white transition-all',
              state === 'sent' && 'bg-emerald-50/60 border-emerald-200',
              state === 'skipped' && 'bg-neutral-50 border-neutral-200 opacity-60',
              state === 'failed' && 'bg-red-50/60 border-red-200',
              state === 'pending' && 'border-gray-200',
              state === 'sending' && 'bg-blue-50/40 border-blue-200',
            )}>
            <div className="flex items-center justify-between mb-1">
              <div className="flex items-center gap-2">
                <span className="bg-indigo-100 text-indigo-700 text-xs
                  font-bold rounded-full w-5 h-5 flex items-center justify-center">
                  {client.rank}
                </span>
                <span className="font-medium text-sm">{client.clientName}</span>
                <LikelihoodBadge level={client.likelihood} />
              </div>
              <div className="shrink-0 flex items-center gap-1.5">
                {state === 'pending' && (
                  <>
                    <button onClick={() => onSend(action)}
                      className="flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded-md bg-emerald-500 text-white hover:bg-emerald-600 transition-colors shadow-sm cursor-pointer">
                      <Send className="w-3 h-3" /> Send
                    </button>
                    <button onClick={() => onSkip(action)}
                      className="px-2 py-1 text-[11px] font-medium rounded-md text-neutral-500 hover:bg-neutral-100 transition-colors cursor-pointer">
                      Skip
                    </button>
                  </>
                )}
                {state === 'sending' && (
                  <div className="flex items-center gap-1.5 text-blue-600">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span className="text-[11px] font-medium">Sending...</span>
                  </div>
                )}
                {state === 'sent' && (
                  <div className="flex items-center gap-1 text-emerald-600">
                    <Check className="w-3.5 h-3.5" />
                    <span className="text-[11px] font-semibold">Sent</span>
                  </div>
                )}
                {state === 'skipped' && (
                  <span className="text-[11px] font-medium text-neutral-400">Skipped</span>
                )}
                {state === 'failed' && (
                  <span className="text-[11px] font-medium text-red-500">Failed</span>
                )}
              </div>
            </div>
            <p className="text-xs text-gray-500 mb-2">{client.reason}</p>
            {action.draftContent && (
              <div className="bg-gray-50 rounded p-2">
                <p className="text-sm text-gray-700 italic">&ldquo;{action.draftContent}&rdquo;</p>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ── Shared ActionBar ───────────────────────────────────────

interface ActionBarProps {
  pendingCount: number;
  allDone: boolean;
  loading: boolean;
  onSendAll: () => void;
  onDismiss: () => void;
  doneLabel: string;
}

function ActionBar({ pendingCount, allDone, loading, onSendAll, onDismiss, doneLabel }: ActionBarProps) {
  if (allDone) {
    return (
      <div className="mt-3 pt-3 border-t border-neutral-200/60">
        <p className="text-xs text-neutral-500 flex items-center gap-1.5">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
          {doneLabel}
        </p>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2 mt-3 pt-3 border-t border-neutral-200/60">
      {pendingCount > 1 && (
        <button
          onClick={onSendAll}
          disabled={loading}
          className={cn(
            'flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-lg transition-colors shadow-sm cursor-pointer',
            loading
              ? 'bg-neutral-200 text-neutral-500 cursor-not-allowed'
              : 'bg-emerald-500 text-white hover:bg-emerald-600',
          )}
        >
          {loading ? (
            <><Loader2 className="w-3.5 h-3.5 animate-spin" /> Sending...</>
          ) : (
            <><Send className="w-3.5 h-3.5" /> Send All ({pendingCount})</>
          )}
        </button>
      )}
      <button
        onClick={onDismiss}
        className="px-4 py-1.5 text-xs font-semibold rounded-lg border border-neutral-300 text-neutral-600 hover:bg-neutral-100 transition-colors cursor-pointer"
      >
        Dismiss
      </button>
    </div>
  );
}

// ── Reusable SMS Action List ───────────────────────────────

interface SMSActionListProps {
  task: NailyTaskData;
  actions: ProposedAction[];
  actionStates: Record<string, string>;
  onSend: (action: ProposedAction) => void;
  onSkip: (action: ProposedAction) => void;
  onSendAll: () => void;
  onDismissAll: () => void;
  sendAllLoading: boolean;
  pendingActions: ProposedAction[];
  allDone: boolean;
}

function SMSActionList({
  actions,
  actionStates,
  onSend,
  onSkip,
  onSendAll,
  onDismissAll,
  sendAllLoading,
  pendingActions,
  allDone,
}: SMSActionListProps) {
  return (
    <div>
      <div className="space-y-2">
        {actions.map((action, idx) => {
          const recipient = action.recipients?.[0];
          const state = actionStates[action.id] || 'pending';
          const score = recipient?.score;

          return (
            <div
              key={action.id}
              className={cn(
                'rounded-lg border px-3 py-2.5 transition-all',
                state === 'sent' && 'bg-emerald-50/60 border-emerald-200',
                state === 'skipped' && 'bg-neutral-50 border-neutral-200 opacity-60',
                state === 'failed' && 'bg-red-50/60 border-red-200',
                state === 'pending' && 'bg-white border-neutral-200',
                state === 'sending' && 'bg-blue-50/40 border-blue-200',
              )}
            >
              <div className="flex items-start gap-2.5">
                <span className="text-[11px] font-bold text-neutral-400 mt-0.5 w-4 text-right shrink-0">
                  {idx + 1}.
                </span>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-sm font-semibold text-neutral-800">
                      {recipient?.name || 'Unknown'}
                    </span>
                    {score != null && (
                      <span className={cn(
                        'text-[10px] font-bold px-1.5 py-0.5 rounded-full',
                        score >= 30 ? 'bg-emerald-100 text-emerald-700' : 'bg-neutral-100 text-neutral-500',
                      )}>
                        score: {score}
                      </span>
                    )}
                    {recipient?.language === 'vi' && (
                      <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-700">
                        VI
                      </span>
                    )}
                  </div>
                  {action.draftContent && (
                    <p className="text-xs text-neutral-500 leading-relaxed mb-1.5 italic">
                      &ldquo;{action.draftContent}&rdquo;
                    </p>
                  )}
                </div>
                <div className="shrink-0 flex items-center gap-1.5 mt-0.5">
                  {state === 'pending' && (
                    <>
                      <button
                        onClick={() => onSend(action)}
                        className="flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded-md bg-emerald-500 text-white hover:bg-emerald-600 transition-colors shadow-sm cursor-pointer"
                      >
                        <Send className="w-3 h-3" /> Send
                      </button>
                      <button
                        onClick={() => onSkip(action)}
                        className="px-2 py-1 text-[11px] font-medium rounded-md text-neutral-500 hover:bg-neutral-100 transition-colors cursor-pointer"
                      >
                        Skip
                      </button>
                    </>
                  )}
                  {state === 'sending' && (
                    <div className="flex items-center gap-1.5 text-blue-600">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span className="text-[11px] font-medium">Sending...</span>
                    </div>
                  )}
                  {state === 'sent' && (
                    <div className="flex items-center gap-1 text-emerald-600">
                      <Check className="w-3.5 h-3.5" />
                      <span className="text-[11px] font-semibold">Sent</span>
                    </div>
                  )}
                  {state === 'skipped' && (
                    <span className="text-[11px] font-medium text-neutral-400">Skipped</span>
                  )}
                  {state === 'failed' && (
                    <span className="text-[11px] font-medium text-red-500">Failed</span>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      <ActionBar
        pendingCount={pendingActions.length}
        allDone={allDone}
        loading={sendAllLoading}
        onSendAll={onSendAll}
        onDismiss={onDismissAll}
        doneLabel="All messages processed."
      />
    </div>
  );
}

// ── Gap Recovery Actions sub-component ─────────────────────

interface GapRecoveryActionsProps {
  task: NailyTaskData;
  actions: ProposedAction[];
  context: ActionPlanContext;
  onActionApprove?: (task: NailyTaskData, action: ProposedAction) => Promise<string>;
  onActionReject?: (task: NailyTaskData, action: ProposedAction) => Promise<void>;
  onDismissAll: () => void;
}

function GapRecoveryActions({
  task,
  actions,
  context,
  onActionApprove,
  onActionReject,
  onDismissAll,
}: GapRecoveryActionsProps) {
  const [actionStates, setActionStates] = useState<Record<string, 'pending' | 'sending' | 'sent' | 'skipped' | 'failed'>>(
    () => Object.fromEntries(actions.map((a) => [a.id, 'pending']))
  );
  const [approveAllLoading, setApproveAllLoading] = useState(false);

  const candidateCount = (context.totalCandidatesFound as number) || actions.length;
  const clientRanking = context.clientRanking;
  const pendingActions = actions.filter((a) => actionStates[a.id] === 'pending');
  const allDone = pendingActions.length === 0;

  const techServices = context.techServices as string[] | undefined;
  const seasonalTrend = context.seasonalTrend as string | undefined;

  const handleSend = async (action: ProposedAction) => {
    setActionStates((prev) => ({ ...prev, [action.id]: 'sending' }));
    try {
      await onActionApprove?.(task, action);
      setActionStates((prev) => ({ ...prev, [action.id]: 'sent' }));
    } catch {
      setActionStates((prev) => ({ ...prev, [action.id]: 'failed' }));
    }
  };

  const handleSkip = async (action: ProposedAction) => {
    setActionStates((prev) => ({ ...prev, [action.id]: 'skipped' }));
    try {
      await onActionReject?.(task, action);
    } catch { /* skip is non-critical */ }
  };

  const handleApproveAll = async () => {
    setApproveAllLoading(true);
    for (const action of pendingActions) {
      setActionStates((prev) => ({ ...prev, [action.id]: 'sending' }));
      try {
        await onActionApprove?.(task, action);
        setActionStates((prev) => ({ ...prev, [action.id]: 'sent' }));
      } catch {
        setActionStates((prev) => ({ ...prev, [action.id]: 'failed' }));
      }
    }
    setApproveAllLoading(false);
  };

  const funnelSummary = (
    <div className="mb-3">
      <p className="text-xs text-neutral-500 mb-1.5">
        Naily found {candidateCount} client{candidateCount !== 1 ? 's' : ''} who match this slot
        {actions.length < candidateCount ? ` (top ${actions.length} shown)` : ''}:
      </p>
      {(techServices || seasonalTrend) && (
        <div className="flex flex-wrap gap-1.5 mb-2">
          {techServices && techServices.length > 0 && (
            <span className="inline-flex items-center text-[10px] font-medium px-2 py-0.5 rounded-full bg-blue-50 text-blue-600 border border-blue-100">
              Matched by: {techServices.slice(0, 3).join(', ')}{techServices.length > 3 ? ` +${techServices.length - 3}` : ''}
            </span>
          )}
          {seasonalTrend && (
            <span className="inline-flex items-center text-[10px] font-medium px-2 py-0.5 rounded-full bg-amber-50 text-amber-600 border border-amber-100">
              Seasonal: {seasonalTrend}
            </span>
          )}
        </div>
      )}
    </div>
  );

  if (clientRanking && clientRanking.length > 0) {
    return (
      <div>
        {funnelSummary}
        <ClientRankingList
          clients={clientRanking}
          actions={actions}
          actionStates={actionStates}
          onSend={handleSend}
          onSkip={handleSkip}
        />
        <ActionBar
          pendingCount={pendingActions.length}
          allDone={allDone}
          loading={approveAllLoading}
          onSendAll={handleApproveAll}
          onDismiss={onDismissAll}
          doneLabel="All actions processed."
        />
      </div>
    );
  }

  return (
    <div>
      {funnelSummary}

      <div className="space-y-2">
        {actions.map((action, idx) => {
          const recipient = action.recipients?.[0];
          const state = actionStates[action.id];
          const score = recipient?.score;

          return (
            <div
              key={action.id}
              className={cn(
                'rounded-lg border px-3 py-2.5 transition-all',
                state === 'sent' && 'bg-emerald-50/60 border-emerald-200',
                state === 'skipped' && 'bg-neutral-50 border-neutral-200 opacity-60',
                state === 'failed' && 'bg-red-50/60 border-red-200',
                state === 'pending' && 'bg-white border-neutral-200',
                state === 'sending' && 'bg-blue-50/40 border-blue-200',
              )}
            >
              <div className="flex items-start gap-2.5">
                <span className="text-[11px] font-bold text-neutral-400 mt-0.5 w-4 text-right shrink-0">
                  {idx + 1}.
                </span>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-sm font-semibold text-neutral-800">
                      {recipient?.name || 'Unknown'}
                    </span>
                    {score != null && (
                      <span className={cn(
                        'text-[10px] font-bold px-1.5 py-0.5 rounded-full',
                        score >= 30 ? 'bg-emerald-100 text-emerald-700' : 'bg-neutral-100 text-neutral-500',
                      )}>
                        score: {score}
                      </span>
                    )}
                    {recipient?.language === 'vi' && (
                      <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-700">
                        VI
                      </span>
                    )}
                  </div>
                  {action.draftContent && (
                    <p className="text-xs text-neutral-500 leading-relaxed mb-1.5 italic">
                      &ldquo;{action.draftContent}&rdquo;
                    </p>
                  )}
                </div>

                <div className="shrink-0 flex items-center gap-1.5 mt-0.5">
                  {state === 'pending' && (
                    <>
                      <button
                        onClick={() => handleSend(action)}
                        className="flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded-md bg-emerald-500 text-white hover:bg-emerald-600 transition-colors shadow-sm cursor-pointer"
                      >
                        <Send className="w-3 h-3" /> Send
                      </button>
                      <button
                        onClick={() => handleSkip(action)}
                        className="px-2 py-1 text-[11px] font-medium rounded-md text-neutral-500 hover:bg-neutral-100 transition-colors cursor-pointer"
                      >
                        Skip
                      </button>
                    </>
                  )}
                  {state === 'sending' && (
                    <div className="flex items-center gap-1.5 text-blue-600">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span className="text-[11px] font-medium">Sending...</span>
                    </div>
                  )}
                  {state === 'sent' && (
                    <div className="flex items-center gap-1 text-emerald-600">
                      <Check className="w-3.5 h-3.5" />
                      <span className="text-[11px] font-semibold">Sent</span>
                    </div>
                  )}
                  {state === 'skipped' && (
                    <span className="text-[11px] font-medium text-neutral-400">Skipped</span>
                  )}
                  {state === 'failed' && (
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] font-medium text-red-500">Failed</span>
                      <button
                        onClick={() => setActionStates((prev) => ({ ...prev, [action.id]: 'pending' }))}
                        className="text-[11px] text-blue-500 hover:underline cursor-pointer"
                      >
                        Retry
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <ActionBar
        pendingCount={pendingActions.length}
        allDone={allDone}
        loading={approveAllLoading}
        onSendAll={handleApproveAll}
        onDismiss={onDismissAll}
        doneLabel="All actions processed."
      />
    </div>
  );
}

// ── Rebook Actions sub-component ────────────────────────────

interface RebookActionsProps {
  task: NailyTaskData;
  actions: ProposedAction[];
  context: ActionPlanContext;
  onActionApprove?: (task: NailyTaskData, action: ProposedAction) => Promise<string>;
  onActionReject?: (task: NailyTaskData, action: ProposedAction) => Promise<void>;
  onDismissAll: () => void;
}

function RebookActions({
  task,
  actions,
  context,
  onActionApprove,
  onActionReject,
  onDismissAll,
}: RebookActionsProps) {
  const [actionStates, setActionStates] = useState<Record<string, 'pending' | 'sending' | 'sent' | 'skipped' | 'failed'>>(
    () => Object.fromEntries(actions.map((a) => [a.id, 'pending']))
  );
  const [sendAllLoading, setSendAllLoading] = useState(false);

  const totalCandidates = (context.totalRebookCandidates as number) || actions.length;
  const eligible = (context.eligibleAfterGuardrails as number) || actions.length;
  const clientRanking = context.clientRanking;
  const pendingActions = actions.filter((a) => actionStates[a.id] === 'pending');
  const allDone = pendingActions.length === 0;

  const handleSend = async (action: ProposedAction) => {
    setActionStates((prev) => ({ ...prev, [action.id]: 'sending' }));
    try {
      await onActionApprove?.(task, action);
      setActionStates((prev) => ({ ...prev, [action.id]: 'sent' }));
    } catch {
      setActionStates((prev) => ({ ...prev, [action.id]: 'failed' }));
    }
  };

  const handleSkip = async (action: ProposedAction) => {
    setActionStates((prev) => ({ ...prev, [action.id]: 'skipped' }));
    try {
      await onActionReject?.(task, action);
    } catch { /* skip is non-critical */ }
  };

  const handleSendAll = async () => {
    setSendAllLoading(true);
    for (const action of pendingActions) {
      setActionStates((prev) => ({ ...prev, [action.id]: 'sending' }));
      try {
        await onActionApprove?.(task, action);
        setActionStates((prev) => ({ ...prev, [action.id]: 'sent' }));
      } catch {
        setActionStates((prev) => ({ ...prev, [action.id]: 'failed' }));
      }
    }
    setSendAllLoading(false);
  };

  if (clientRanking && clientRanking.length > 0) {
    return (
      <div>
        <p className="text-xs text-neutral-500 mb-2.5">
          {eligible} of {totalCandidates} client{totalCandidates !== 1 ? 's' : ''} eligible after safety checks:
        </p>
        <ClientRankingList
          clients={clientRanking}
          actions={actions}
          actionStates={actionStates}
          onSend={handleSend}
          onSkip={handleSkip}
        />
        <ActionBar
          pendingCount={pendingActions.length}
          allDone={allDone}
          loading={sendAllLoading}
          onSendAll={handleSendAll}
          onDismiss={onDismissAll}
          doneLabel="All rebook messages processed."
        />
      </div>
    );
  }

  return (
    <div>
      <p className="text-xs text-neutral-500 mb-2.5">
        {eligible} of {totalCandidates} client{totalCandidates !== 1 ? 's' : ''} eligible after safety checks:
      </p>

      <div className="space-y-2">
        {actions.map((action, idx) => {
          const recipient = action.recipients?.[0];
          const meta = action.metadata || {};
          const state = actionStates[action.id];
          const daysSince = meta.daysSinceVisit as number | undefined;
          const lastService = meta.lastService as string | undefined;
          const lastTechName = meta.lastTechName as string | undefined;
          const availableSlot = meta.availableSlot as string | undefined;

          return (
            <div
              key={action.id}
              className={cn(
                'rounded-lg border px-3 py-2.5 transition-all',
                state === 'sent' && 'bg-emerald-50/60 border-emerald-200',
                state === 'skipped' && 'bg-neutral-50 border-neutral-200 opacity-60',
                state === 'failed' && 'bg-red-50/60 border-red-200',
                state === 'pending' && 'bg-white border-neutral-200',
                state === 'sending' && 'bg-amber-50/40 border-amber-200',
              )}
            >
              <div className="flex items-start gap-2.5">
                <span className="text-[11px] font-bold text-neutral-400 mt-0.5 w-4 text-right shrink-0">
                  {idx + 1}.
                </span>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-0.5">
                    <span className="text-sm font-semibold text-neutral-800">
                      {recipient?.name || 'Unknown'}
                    </span>
                    {daysSince != null && (
                      <span className="text-[11px] text-neutral-400">
                        — {daysSince} days ago
                      </span>
                    )}
                    {recipient?.language === 'vi' && (
                      <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-700">
                        VI
                      </span>
                    )}
                  </div>

                  {(lastService || lastTechName) && (
                    <p className="text-[11px] text-neutral-500 mb-1">
                      {lastService}{lastTechName ? ` with ${lastTechName}` : ''}
                      {availableSlot && (
                        <span className="text-emerald-600 font-medium ml-1">
                          · Opening at {availableSlot} tomorrow
                        </span>
                      )}
                    </p>
                  )}

                  {action.draftContent && (
                    <p className="text-xs text-neutral-500 leading-relaxed mb-1.5 italic">
                      &ldquo;{action.draftContent}&rdquo;
                    </p>
                  )}
                </div>

                <div className="shrink-0 flex items-center gap-1.5 mt-0.5">
                  {state === 'pending' && (
                    <>
                      <button
                        onClick={() => handleSend(action)}
                        className="flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded-md bg-emerald-500 text-white hover:bg-emerald-600 transition-colors shadow-sm cursor-pointer"
                      >
                        <Send className="w-3 h-3" /> Send
                      </button>
                      <button
                        onClick={() => handleSkip(action)}
                        className="px-2 py-1 text-[11px] font-medium rounded-md text-neutral-500 hover:bg-neutral-100 transition-colors cursor-pointer"
                      >
                        Skip
                      </button>
                    </>
                  )}
                  {state === 'sending' && (
                    <div className="flex items-center gap-1.5 text-amber-600">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span className="text-[11px] font-medium">Sending...</span>
                    </div>
                  )}
                  {state === 'sent' && (
                    <div className="flex items-center gap-1 text-emerald-600">
                      <Check className="w-3.5 h-3.5" />
                      <span className="text-[11px] font-semibold">Sent</span>
                    </div>
                  )}
                  {state === 'skipped' && (
                    <span className="text-[11px] font-medium text-neutral-400">Skipped</span>
                  )}
                  {state === 'failed' && (
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] font-medium text-red-500">Failed</span>
                      <button
                        onClick={() => setActionStates((prev) => ({ ...prev, [action.id]: 'pending' }))}
                        className="text-[11px] text-blue-500 hover:underline cursor-pointer"
                      >
                        Retry
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <ActionBar
        pendingCount={pendingActions.length}
        allDone={allDone}
        loading={sendAllLoading}
        onSendAll={handleSendAll}
        onDismiss={onDismissAll}
        doneLabel="All rebook messages processed."
      />
    </div>
  );
}

// ── No-Show Actions sub-component ───────────────────────────

interface NoShowActionsProps {
  task: NailyTaskData;
  actions: ProposedAction[];
  context: ActionPlanContext;
  onActionApprove?: (task: NailyTaskData, action: ProposedAction) => Promise<string>;
  onActionReject?: (task: NailyTaskData, action: ProposedAction) => Promise<void>;
  onDismissAll: () => void;
}

function NoShowActions({
  task,
  actions,
  context,
  onActionApprove,
  onDismissAll,
}: NoShowActionsProps) {
  const [actionStates, setActionStates] = useState<Record<string, 'pending' | 'sending' | 'sent' | 'skipped' | 'failed'>>(
    () => Object.fromEntries(actions.map((a) => [a.id, 'pending']))
  );

  const stage = context.stage as string;
  const minutesLate = context.minutesLate as number;
  const noShowHistory = (context.noShowHistory as number) || 0;
  const hasPayment = context.hasPayment as boolean;
  const appointmentValue = context.appointmentValue as number | null;
  const customerName = context.customerName as string;

  const smsAction = actions.find(a => a.actionType === 'SEND_NOSHOW_CHECKIN_SMS');
  const flagAction = actions.find(a => a.actionType === 'FLAG_NOSHOW');

  const allDone = actions.every(a => actionStates[a.id] !== 'pending');

  const handleAction = async (action: ProposedAction) => {
    setActionStates((prev) => ({ ...prev, [action.id]: 'sending' }));
    try {
      await onActionApprove?.(task, action);
      setActionStates((prev) => ({ ...prev, [action.id]: 'sent' }));
    } catch {
      setActionStates((prev) => ({ ...prev, [action.id]: 'failed' }));
    }
  };

  const handleWait = () => {
    onDismissAll();
  };

  return (
    <div>
      {/* Context summary */}
      <div className="text-xs text-neutral-500 space-y-1 mb-3">
        <p>
          {customerName} is <span className="font-semibold text-neutral-700">{minutesLate} min late</span>.
          {noShowHistory > 0 && (
            <span className="text-amber-600 font-medium ml-1">
              This would be their {ordinalLabel(noShowHistory + 1)} no-show.
            </span>
          )}
        </p>
        {appointmentValue != null && appointmentValue > 0 && (
          <p>
            Appointment value: <span className="font-medium text-neutral-700">${appointmentValue}</span>
            {hasPayment ? (
              <span className="text-red-600 font-semibold ml-1">(payment captured)</span>
            ) : (
              <span className="text-neutral-400 ml-1">(unpaid)</span>
            )}
          </p>
        )}
      </div>

      {/* Payment warning */}
      {hasPayment && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 mb-3 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <p className="text-xs text-amber-800 leading-relaxed">
            This appointment has a payment of ${appointmentValue}. All actions require your decision — nothing will be sent automatically.
          </p>
        </div>
      )}

      {/* SMS action */}
      {smsAction && (
        <div className={cn(
          'rounded-lg border px-3 py-2.5 mb-2 transition-all',
          actionStates[smsAction.id] === 'sent' && 'bg-emerald-50/60 border-emerald-200',
          actionStates[smsAction.id] === 'failed' && 'bg-red-50/60 border-red-200',
          actionStates[smsAction.id] === 'pending' && 'bg-white border-neutral-200',
          actionStates[smsAction.id] === 'sending' && 'bg-blue-50/40 border-blue-200',
          actionStates[smsAction.id] === 'skipped' && 'bg-neutral-50 border-neutral-200 opacity-60',
        )}>
          <p className="text-[11px] uppercase font-bold tracking-wider text-neutral-400 mb-1.5">
            {stage === 'GENTLE_CHECKIN' ? 'Check-in text' : 'Grace period text'}
          </p>
          {smsAction.draftContent && (
            <p className="text-xs text-neutral-600 leading-relaxed mb-2 italic">
              &ldquo;{smsAction.draftContent}&rdquo;
            </p>
          )}
          <div className="flex items-center gap-1.5">
            {actionStates[smsAction.id] === 'pending' && (
              <button
                onClick={() => handleAction(smsAction)}
                className="flex items-center gap-1 px-3 py-1.5 text-[11px] font-semibold rounded-md bg-emerald-500 text-white hover:bg-emerald-600 transition-colors shadow-sm cursor-pointer"
              >
                <Send className="w-3 h-3" />
                {smsAction.label}
              </button>
            )}
            {actionStates[smsAction.id] === 'sending' && (
              <div className="flex items-center gap-1.5 text-blue-600">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span className="text-[11px] font-medium">Sending...</span>
              </div>
            )}
            {actionStates[smsAction.id] === 'sent' && (
              <div className="flex items-center gap-1 text-emerald-600">
                <Check className="w-3.5 h-3.5" />
                <span className="text-[11px] font-semibold">Sent</span>
              </div>
            )}
            {actionStates[smsAction.id] === 'failed' && (
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-medium text-red-500">Failed</span>
                <button
                  onClick={() => setActionStates((prev) => ({ ...prev, [smsAction.id]: 'pending' }))}
                  className="text-[11px] text-blue-500 hover:underline cursor-pointer"
                >
                  Retry
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Flag no-show action */}
      {flagAction && (
        <div className={cn(
          'rounded-lg border px-3 py-2.5 mb-2 transition-all',
          actionStates[flagAction.id] === 'sent' && 'bg-emerald-50/60 border-emerald-200',
          actionStates[flagAction.id] === 'failed' && 'bg-red-50/60 border-red-200',
          actionStates[flagAction.id] === 'pending' && 'bg-white border-neutral-200',
          actionStates[flagAction.id] === 'sending' && 'bg-red-50/40 border-red-200',
          actionStates[flagAction.id] === 'skipped' && 'bg-neutral-50 border-neutral-200 opacity-60',
        )}>
          <p className="text-[11px] uppercase font-bold tracking-wider text-neutral-400 mb-1.5">
            Mark as no-show
          </p>
          <p className="text-xs text-neutral-500 mb-2">
            This will free the slot for gap recovery.
            {(flagAction.metadata?.noShowCount as number) >= 3 && (
              <span className="text-amber-600 font-medium ml-1">
                Customer will be tagged as high no-show risk.
              </span>
            )}
          </p>
          <div className="flex items-center gap-1.5">
            {actionStates[flagAction.id] === 'pending' && (
              <button
                onClick={() => handleAction(flagAction)}
                className="flex items-center gap-1 px-3 py-1.5 text-[11px] font-semibold rounded-md bg-red-500 text-white hover:bg-red-600 transition-colors shadow-sm cursor-pointer"
              >
                <XCircle className="w-3 h-3" />
                Mark No-Show &amp; Free Slot
              </button>
            )}
            {actionStates[flagAction.id] === 'sending' && (
              <div className="flex items-center gap-1.5 text-red-600">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span className="text-[11px] font-medium">Processing...</span>
              </div>
            )}
            {actionStates[flagAction.id] === 'sent' && (
              <div className="flex items-center gap-1 text-emerald-600">
                <Check className="w-3.5 h-3.5" />
                <span className="text-[11px] font-semibold">Marked as no-show</span>
              </div>
            )}
            {actionStates[flagAction.id] === 'failed' && (
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-medium text-red-500">Failed</span>
                <button
                  onClick={() => setActionStates((prev) => ({ ...prev, [flagAction.id]: 'pending' }))}
                  className="text-[11px] text-blue-500 hover:underline cursor-pointer"
                >
                  Retry
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Bottom bar */}
      {!allDone && (
        <div className="flex items-center gap-2 mt-3 pt-3 border-t border-neutral-200/60">
          <button
            onClick={handleWait}
            className="px-4 py-1.5 text-xs font-semibold rounded-lg border border-neutral-300 text-neutral-600 hover:bg-neutral-100 transition-colors cursor-pointer"
          >
            Wait
          </button>
          <button
            onClick={onDismissAll}
            className="px-4 py-1.5 text-xs font-semibold rounded-lg text-neutral-400 hover:text-neutral-600 transition-colors cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {allDone && (
        <div className="mt-3 pt-3 border-t border-neutral-200/60">
          <p className="text-xs text-neutral-500 flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
            No-show actions processed.
          </p>
        </div>
      )}
    </div>
  );
}

// ── Pricing Actions sub-component ───────────────────────────

interface PricingActionsProps {
  task: NailyTaskData;
  actions: ProposedAction[];
  context: ActionPlanContext;
  onActionApprove?: (task: NailyTaskData, action: ProposedAction) => Promise<string>;
  onActionReject?: (task: NailyTaskData, action: ProposedAction) => Promise<void>;
  onDismissAll: () => void;
}

function PricingActions({
  task,
  actions,
  onActionApprove,
  onActionReject,
  onDismissAll,
}: PricingActionsProps) {
  const [actionStates, setActionStates] = useState<Record<string, 'pending' | 'sending' | 'sent' | 'skipped' | 'failed'>>(
    () => Object.fromEntries(actions.map((a) => [a.id, 'pending']))
  );
  const [applyAllLoading, setApplyAllLoading] = useState(false);

  const priceActions = actions.filter(a => a.actionType === 'UPDATE_SERVICE_PRICE');
  const ackActions = actions.filter(a => a.actionType === 'ACKNOWLEDGE');
  const pendingPriceActions = priceActions.filter(a => actionStates[a.id] === 'pending');
  const allDone = actions.every(a => actionStates[a.id] !== 'pending');

  const handleApply = async (action: ProposedAction) => {
    setActionStates((prev) => ({ ...prev, [action.id]: 'sending' }));
    try {
      await onActionApprove?.(task, action);
      setActionStates((prev) => ({ ...prev, [action.id]: 'sent' }));
    } catch {
      setActionStates((prev) => ({ ...prev, [action.id]: 'failed' }));
    }
  };

  const handleSkip = async (action: ProposedAction) => {
    setActionStates((prev) => ({ ...prev, [action.id]: 'skipped' }));
    try {
      await onActionReject?.(task, action);
    } catch { /* skip is non-critical */ }
  };

  const handleApplyAll = async () => {
    setApplyAllLoading(true);
    for (const action of pendingPriceActions) {
      setActionStates((prev) => ({ ...prev, [action.id]: 'sending' }));
      try {
        await onActionApprove?.(task, action);
        setActionStates((prev) => ({ ...prev, [action.id]: 'sent' }));
      } catch {
        setActionStates((prev) => ({ ...prev, [action.id]: 'failed' }));
      }
    }
    setApplyAllLoading(false);
  };

  const issueIcon: Record<string, string> = {
    heavy_discounting: '⚠️',
    zero_bookings_high_price: '🚫',
    overpriced: '📉',
    underpriced: '💡',
  };

  const issueLabel: Record<string, string> = {
    heavy_discounting: 'Heavy Discounting',
    zero_bookings_high_price: 'No Bookings',
    overpriced: 'Low Demand',
    underpriced: 'Room to Raise',
  };

  return (
    <div>
      {priceActions.length > 0 && (
        <>
          <p className="text-xs text-neutral-500 mb-2">
            Naily found {priceActions.length} service{priceActions.length !== 1 ? 's' : ''} with pricing adjustments:
          </p>
          <div className="space-y-2">
            {priceActions.map((action) => {
              const meta = (action.metadata || {}) as Record<string, any>;
              const state = actionStates[action.id];
              const issue = meta.issue as string;

              return (
                <div
                  key={action.id}
                  className={cn(
                    'rounded-lg border px-3 py-2.5 transition-all',
                    state === 'sent' && 'bg-emerald-50/60 border-emerald-200',
                    state === 'skipped' && 'bg-neutral-50 border-neutral-200 opacity-60',
                    state === 'failed' && 'bg-red-50/60 border-red-200',
                    state === 'pending' && 'bg-white border-neutral-200',
                    state === 'sending' && 'bg-blue-50/40 border-blue-200',
                  )}
                >
                  <div className="flex items-start gap-2.5">
                    <span className="text-base mt-0.5 shrink-0">{issueIcon[issue] || '💰'}</span>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="text-sm font-semibold text-neutral-800">
                          {meta.serviceName}
                        </span>
                        <span className={cn(
                          'text-[10px] font-bold px-1.5 py-0.5 rounded-full',
                          issue === 'underpriced' ? 'bg-blue-100 text-blue-700' : 'bg-amber-100 text-amber-700',
                        )}>
                          {issueLabel[issue] || issue}
                        </span>
                      </div>
                      <div className="flex items-center gap-3 text-xs text-neutral-600 mb-1.5">
                        <span>Current: <span className="font-semibold">${meta.currentRealPrice}</span></span>
                        <span className="text-neutral-300">→</span>
                        <span className={cn(
                          'font-semibold',
                          issue === 'underpriced' ? 'text-blue-600' : 'text-emerald-600',
                        )}>
                          ${meta.suggestedRealPrice}
                        </span>
                        {meta.bookingCount > 0 && (
                          <span className="text-neutral-400">({meta.bookingCount} bookings, avg paid ${meta.avgBookedPrice})</span>
                        )}
                      </div>

                      {state === 'pending' && (
                        <div className="flex items-center gap-2 mt-1.5">
                          <button
                            onClick={() => handleApply(action)}
                            className="flex items-center gap-1 px-3 py-1 text-[11px] font-semibold rounded-md bg-emerald-500 text-white hover:bg-emerald-600 transition-colors shadow-sm cursor-pointer"
                          >
                            <DollarSign className="w-3 h-3" />
                            Update to ${meta.suggestedRealPrice}
                          </button>
                          <button
                            onClick={() => handleSkip(action)}
                            className="px-2.5 py-1 text-[11px] font-medium rounded-md border border-neutral-200 text-neutral-500 hover:bg-neutral-50 transition-colors cursor-pointer"
                          >
                            Skip
                          </button>
                        </div>
                      )}
                      {state === 'sending' && (
                        <div className="flex items-center gap-1.5 text-xs text-blue-600 mt-1.5">
                          <Loader2 className="w-3 h-3 animate-spin" />
                          Updating price...
                        </div>
                      )}
                      {state === 'sent' && (
                        <div className="flex items-center gap-1.5 text-xs text-emerald-600 mt-1.5">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Price updated to ${meta.suggestedRealPrice}
                        </div>
                      )}
                      {state === 'failed' && (
                        <div className="flex items-center gap-2 mt-1.5">
                          <span className="text-xs text-red-600 flex items-center gap-1">
                            <AlertCircle className="w-3.5 h-3.5" /> Update failed
                          </span>
                          <button
                            onClick={() => handleApply(action)}
                            className="text-[11px] font-medium text-red-600 hover:text-red-700 underline cursor-pointer"
                          >
                            Retry
                          </button>
                        </div>
                      )}
                      {state === 'skipped' && (
                        <span className="text-xs text-neutral-400 mt-1.5 block">Skipped</span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      {ackActions.length > 0 && (
        <div className="mt-2">
          <p className="text-xs text-neutral-400 mb-1">Well priced:</p>
          {ackActions.map(a => (
            <div key={a.id} className="flex items-center gap-1.5 text-xs text-emerald-600 py-0.5">
              <Trophy className="w-3 h-3" /> {a.label}
            </div>
          ))}
        </div>
      )}

      {/* Batch actions */}
      <div className="flex items-center gap-2 mt-3 pt-3 border-t border-neutral-100">
        {pendingPriceActions.length > 1 && (
          <button
            onClick={handleApplyAll}
            disabled={applyAllLoading}
            className={cn(
              'flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold rounded-lg shadow-sm cursor-pointer transition-colors',
              applyAllLoading
                ? 'bg-emerald-400 text-white cursor-wait'
                : 'bg-emerald-500 text-white hover:bg-emerald-600',
            )}
          >
            {applyAllLoading ? (
              <><Loader2 className="w-3 h-3 animate-spin" /> Applying...</>
            ) : (
              <><DollarSign className="w-3 h-3" /> Apply All ({pendingPriceActions.length})</>
            )}
          </button>
        )}
        {!allDone && (
          <button
            onClick={onDismissAll}
            className="px-3 py-1.5 text-[11px] font-medium rounded-lg border border-neutral-200 text-neutral-500 hover:bg-neutral-50 transition-colors cursor-pointer"
          >
            Dismiss
          </button>
        )}
      </div>
    </div>
  );
}

// ── Coupon Actions sub-component ────────────────────────────

interface CouponActionsProps {
  task: NailyTaskData;
  actions: ProposedAction[];
  context: ActionPlanContext;
  onActionApprove?: (task: NailyTaskData, action: ProposedAction) => Promise<string>;
  onActionReject?: (task: NailyTaskData, action: ProposedAction) => Promise<void>;
  onDismissAll: () => void;
}

function CouponActions({
  task,
  actions,
  context,
  onActionApprove,
  onActionReject,
  onDismissAll,
}: CouponActionsProps) {
  const [actionStates, setActionStates] = useState<Record<string, 'pending' | 'sending' | 'sent' | 'skipped' | 'failed'>>(
    () => Object.fromEntries(actions.map((a) => [a.id, 'pending']))
  );
  const [sendAllLoading, setSendAllLoading] = useState(false);

  const situation = context.situation as string;
  const discount = context.discount as string;
  const usageCount = context.usageCount as number;
  const usageLimit = context.usageLimit as number | null;
  const usagePct = context.usagePct as number | null;
  const daysUntilExpiry = context.daysUntilExpiry as number;

  const promoActions = actions.filter(a => a.actionType === 'PROMOTE_COUPON_SMS');
  const deactivateAction = actions.find(a => a.actionType === 'DEACTIVATE_COUPON');
  const extendAction = actions.find(a => a.actionType === 'EXTEND_COUPON');
  const ackAction = actions.find(a => a.actionType === 'ACKNOWLEDGE');

  const pendingPromos = promoActions.filter(a => actionStates[a.id] === 'pending');
  const allDone = actions.every(a => actionStates[a.id] !== 'pending');

  const handleAction = async (action: ProposedAction) => {
    setActionStates((prev) => ({ ...prev, [action.id]: 'sending' }));
    try {
      await onActionApprove?.(task, action);
      setActionStates((prev) => ({ ...prev, [action.id]: 'sent' }));
    } catch {
      setActionStates((prev) => ({ ...prev, [action.id]: 'failed' }));
    }
  };

  const handleSkip = async (action: ProposedAction) => {
    setActionStates((prev) => ({ ...prev, [action.id]: 'skipped' }));
    try {
      await onActionReject?.(task, action);
    } catch { /* skip is non-critical */ }
  };

  const handleSendAll = async () => {
    setSendAllLoading(true);
    for (const action of pendingPromos) {
      setActionStates((prev) => ({ ...prev, [action.id]: 'sending' }));
      try {
        await onActionApprove?.(task, action);
        setActionStates((prev) => ({ ...prev, [action.id]: 'sent' }));
      } catch {
        setActionStates((prev) => ({ ...prev, [action.id]: 'failed' }));
      }
    }
    setSendAllLoading(false);
  };

  return (
    <div>
      {/* Usage summary */}
      <p className="text-xs text-neutral-500 mb-2.5">
        {discount} off &mdash; used {usageCount}{usageLimit ? ` of ${usageLimit}` : ''} time{usageCount !== 1 ? 's' : ''}
        {usagePct !== null && ` (${usagePct}%)`}.
        {situation === 'EXPIRED' && ' Already expired.'}
        {situation === 'UNDERUSED' && ' Underperforming.'}
        {situation === 'POPULAR_EXPIRING' && ` Popular coupon — expiring in ${daysUntilExpiry} day${daysUntilExpiry !== 1 ? 's' : ''}.`}
        {situation === 'NORMAL_EXPIRING' && ` Expiring in ${daysUntilExpiry} day${daysUntilExpiry !== 1 ? 's' : ''}.`}
      </p>

      {/* Promo list */}
      {promoActions.length > 0 && (
        <>
          <p className="text-xs text-neutral-500 mb-2">
            Naily found {promoActions.length} client{promoActions.length !== 1 ? 's' : ''} to promote this to:
          </p>

          <div className="space-y-2">
            {promoActions.map((action, idx) => {
              const recipient = action.recipients?.[0];
              const state = actionStates[action.id];

              return (
                <div
                  key={action.id}
                  className={cn(
                    'rounded-lg border px-3 py-2.5 transition-all',
                    state === 'sent' && 'bg-emerald-50/60 border-emerald-200',
                    state === 'skipped' && 'bg-neutral-50 border-neutral-200 opacity-60',
                    state === 'failed' && 'bg-red-50/60 border-red-200',
                    state === 'pending' && 'bg-white border-neutral-200',
                    state === 'sending' && 'bg-blue-50/40 border-blue-200',
                  )}
                >
                  <div className="flex items-start gap-2.5">
                    <span className="text-[11px] font-bold text-neutral-400 mt-0.5 w-4 text-right shrink-0">
                      {idx + 1}.
                    </span>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="text-sm font-semibold text-neutral-800">
                          {recipient?.name || 'Unknown'}
                        </span>
                        {recipient?.score != null && (
                          <span className={cn(
                            'text-[10px] font-bold px-1.5 py-0.5 rounded-full',
                            recipient.score >= 30 ? 'bg-emerald-100 text-emerald-700' : 'bg-neutral-100 text-neutral-500',
                          )}>
                            score: {recipient.score}
                          </span>
                        )}
                        {recipient?.language === 'vi' && (
                          <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-700">
                            VI
                          </span>
                        )}
                      </div>

                      {action.draftContent && (
                        <p className="text-xs text-neutral-500 leading-relaxed mb-1.5 italic">
                          &ldquo;{action.draftContent}&rdquo;
                        </p>
                      )}
                    </div>

                    <div className="shrink-0 flex items-center gap-1.5 mt-0.5">
                      {state === 'pending' && (
                        <>
                          <button
                            onClick={() => handleAction(action)}
                            className="flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded-md bg-emerald-500 text-white hover:bg-emerald-600 transition-colors shadow-sm cursor-pointer"
                          >
                            <Send className="w-3 h-3" /> Send
                          </button>
                          <button
                            onClick={() => handleSkip(action)}
                            className="px-2 py-1 text-[11px] font-medium rounded-md text-neutral-500 hover:bg-neutral-100 transition-colors cursor-pointer"
                          >
                            Skip
                          </button>
                        </>
                      )}
                      {state === 'sending' && (
                        <div className="flex items-center gap-1.5 text-blue-600">
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span className="text-[11px] font-medium">Sending...</span>
                        </div>
                      )}
                      {state === 'sent' && (
                        <div className="flex items-center gap-1 text-emerald-600">
                          <Check className="w-3.5 h-3.5" />
                          <span className="text-[11px] font-semibold">Sent</span>
                        </div>
                      )}
                      {state === 'skipped' && (
                        <span className="text-[11px] font-medium text-neutral-400">Skipped</span>
                      )}
                      {state === 'failed' && (
                        <div className="flex items-center gap-1.5">
                          <span className="text-[11px] font-medium text-red-500">Failed</span>
                          <button
                            onClick={() => setActionStates((prev) => ({ ...prev, [action.id]: 'pending' }))}
                            className="text-[11px] text-blue-500 hover:underline cursor-pointer"
                          >
                            Retry
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* Deactivate button */}
      {deactivateAction && (
        <div className={cn(
          'rounded-lg border px-3 py-2.5 mb-2 transition-all',
          actionStates[deactivateAction.id] === 'sent' && 'bg-emerald-50/60 border-emerald-200',
          actionStates[deactivateAction.id] === 'failed' && 'bg-red-50/60 border-red-200',
          actionStates[deactivateAction.id] === 'pending' && 'bg-white border-neutral-200',
          actionStates[deactivateAction.id] === 'sending' && 'bg-red-50/40 border-red-200',
        )}>
          <div className="flex items-center gap-1.5">
            {actionStates[deactivateAction.id] === 'pending' && (
              <button
                onClick={() => handleAction(deactivateAction)}
                className="flex items-center gap-1 px-3 py-1.5 text-[11px] font-semibold rounded-md bg-red-500 text-white hover:bg-red-600 transition-colors shadow-sm cursor-pointer"
              >
                <Power className="w-3 h-3" /> Deactivate
              </button>
            )}
            {actionStates[deactivateAction.id] === 'sending' && (
              <div className="flex items-center gap-1.5 text-red-600">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span className="text-[11px] font-medium">Processing...</span>
              </div>
            )}
            {actionStates[deactivateAction.id] === 'sent' && (
              <div className="flex items-center gap-1 text-emerald-600">
                <Check className="w-3.5 h-3.5" />
                <span className="text-[11px] font-semibold">Deactivated</span>
              </div>
            )}
            {actionStates[deactivateAction.id] === 'failed' && (
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-medium text-red-500">Failed</span>
                <button
                  onClick={() => setActionStates((prev) => ({ ...prev, [deactivateAction.id]: 'pending' }))}
                  className="text-[11px] text-blue-500 hover:underline cursor-pointer"
                >
                  Retry
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Extend button */}
      {extendAction && (
        <div className={cn(
          'rounded-lg border px-3 py-2.5 mb-2 transition-all',
          actionStates[extendAction.id] === 'sent' && 'bg-emerald-50/60 border-emerald-200',
          actionStates[extendAction.id] === 'failed' && 'bg-red-50/60 border-red-200',
          actionStates[extendAction.id] === 'pending' && 'bg-white border-neutral-200',
          actionStates[extendAction.id] === 'sending' && 'bg-blue-50/40 border-blue-200',
        )}>
          <div className="flex items-center gap-1.5">
            {actionStates[extendAction.id] === 'pending' && (
              <button
                onClick={() => handleAction(extendAction)}
                className="flex items-center gap-1 px-3 py-1.5 text-[11px] font-semibold rounded-md bg-blue-500 text-white hover:bg-blue-600 transition-colors shadow-sm cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" /> Extend Coupon
              </button>
            )}
            {actionStates[extendAction.id] === 'sending' && (
              <div className="flex items-center gap-1.5 text-blue-600">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span className="text-[11px] font-medium">Processing...</span>
              </div>
            )}
            {actionStates[extendAction.id] === 'sent' && (
              <div className="flex items-center gap-1 text-emerald-600">
                <Check className="w-3.5 h-3.5" />
                <span className="text-[11px] font-semibold">Extension requested</span>
              </div>
            )}
            {actionStates[extendAction.id] === 'failed' && (
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-medium text-red-500">Failed</span>
                <button
                  onClick={() => setActionStates((prev) => ({ ...prev, [extendAction.id]: 'pending' }))}
                  className="text-[11px] text-blue-500 hover:underline cursor-pointer"
                >
                  Retry
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Bottom action bar */}
      {!allDone && (
        <div className="flex items-center gap-2 mt-3 pt-3 border-t border-neutral-200/60">
          {pendingPromos.length > 1 && (
            <button
              onClick={handleSendAll}
              disabled={sendAllLoading}
              className={cn(
                'flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-lg transition-colors shadow-sm cursor-pointer',
                sendAllLoading
                  ? 'bg-neutral-200 text-neutral-500 cursor-not-allowed'
                  : 'bg-emerald-500 text-white hover:bg-emerald-600',
              )}
            >
              {sendAllLoading ? (
                <><Loader2 className="w-3.5 h-3.5 animate-spin" /> Sending...</>
              ) : (
                <><Send className="w-3.5 h-3.5" /> Send All ({pendingPromos.length})</>
              )}
            </button>
          )}
          {ackAction && actionStates[ackAction.id] === 'pending' && (
            <button
              onClick={() => handleAction(ackAction)}
              className="px-4 py-1.5 text-xs font-semibold rounded-lg bg-neutral-100 text-neutral-600 hover:bg-neutral-200 transition-colors cursor-pointer"
            >
              Acknowledge
            </button>
          )}
          <button
            onClick={onDismissAll}
            className="px-4 py-1.5 text-xs font-semibold rounded-lg border border-neutral-300 text-neutral-600 hover:bg-neutral-100 transition-colors cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {allDone && (
        <div className="mt-3 pt-3 border-t border-neutral-200/60">
          <p className="text-xs text-neutral-500 flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
            Coupon actions processed.
          </p>
        </div>
      )}
    </div>
  );
}

// ── EOD Report Card sub-component ───────────────────────────

interface EODReportCardProps {
  task: NailyTaskData;
  context: ActionPlanContext;
  onAcknowledge: () => void;
}

function EODReportCard({ task, context, onAcknowledge }: EODReportCardProps) {
  const c = context;
  const eodData = task.data || {};

  const completedCount = (c.completedCount as number) || (eodData.completedCount as number) || 0;
  const cancelledCount = (c.cancelledCount as number) || (eodData.cancelledCount as number) || 0;
  const noShowCount = (c.noShowCount as number) || (eodData.noShowCount as number) || 0;
  const walkInCount = (c.walkInCount as number) || (eodData.walkInCount as number) || 0;
  const totalRevenue = (c.totalRevenue as number) || (eodData.totalRevenue as number) || 0;
  const netRevenue = (c.netRevenue as number) || (eodData.netRevenue as number) || 0;
  const lostRevenue = (c.lostRevenue as number) || (eodData.lostRevenue as number) || 0;
  const newReviewCount = (c.newReviewCount as number) || (eodData.newReviewCount as number) || 0;
  const avgNewRating = (c.avgNewRating as number) || (eodData.avgNewRating as number) || 0;
  const couponRedemptionCount = (c.couponRedemptionCount as number) || (eodData.couponRedemptionCount as number) || 0;
  const totalDiscountGiven = (c.totalDiscountGiven as number) || (eodData.totalDiscountGiven as number) || 0;
  const tomorrowBookingCount = (c.tomorrowBookingCount as number) || (eodData.tomorrowBookingCount as number) || 0;
  const tomorrowRisks = (c.tomorrowRisks as string[]) || (eodData.tomorrowRisks as string[]) || [];
  const techEarnings = (c.techEarnings as Array<{ techName: string; totalAmount: number; appointmentCount: number }>) ||
    (eodData.techEarnings as Array<{ techName: string; totalAmount: number; appointmentCount: number }>) || [];
  const topServices = (c.topServices as Array<{ serviceId: number; count: number }>) ||
    (eodData.topServices as Array<{ serviceId: number; count: number }>) || [];

  const avgDayRevenue = (c.avgDayRevenue as number) || 0;
  const revenueVsAvg = (c.revenueVsAvg as string) || '';
  const reasoning = c.reasoning as string | undefined;
  const keyWin = c.keyWin as string | undefined;
  const watchItem = c.watchItem as string | undefined;
  const suggestedActions = (c.suggestedActions as string[]) || [];

  const socialActivity = (c.socialActivity as {
    totalSent: number;
    totalFailed: number;
    totalSkipped: number;
    totalPending: number;
    sentBySource: Record<string, number>;
    repliesToday: number;
    repliesThisWeek: number;
    repliesThisMonth: number;
    starRatingBreakdown?: Record<string, number>;
  }) || (eodData.socialActivity as any) || null;

  const isAboveAvg = revenueVsAvg.startsWith('+');
  const hasComparison = avgDayRevenue > 0 && revenueVsAvg && revenueVsAvg !== 'N/A';

  return (
    <div className="space-y-4">
      {/* Metrics grid */}
      <div className="grid grid-cols-2 gap-2">
        <MetricCell label="Completed" value={`${completedCount}`} subValue={`$${totalRevenue.toLocaleString()}`} color="emerald" />
        <MetricCell label="Cancelled" value={`${cancelledCount}`} subValue={lostRevenue > 0 ? `$${lostRevenue.toLocaleString()} lost` : undefined} color={cancelledCount > 0 ? 'red' : 'neutral'} />
        <MetricCell label="No-shows" value={`${noShowCount}`} color={noShowCount > 0 ? 'amber' : 'neutral'} />
        <MetricCell label="Walk-ins" value={`${walkInCount}`} subValue={walkInCount > 0 ? 'extra traffic' : undefined} color="blue" />
        <MetricCell label="Reviews" value={`${newReviewCount}`} subValue={newReviewCount > 0 ? `avg ${avgNewRating}★` : undefined} color="amber" />
        <MetricCell label="Coupons" value={`${couponRedemptionCount}`} subValue={couponRedemptionCount > 0 ? `$${totalDiscountGiven} off` : undefined} color="purple" />
      </div>

      {/* Revenue comparison bar */}
      {hasComparison && (
        <div className={cn(
          'rounded-lg px-3 py-2 border flex items-center justify-between',
          isAboveAvg ? 'bg-emerald-50 border-emerald-200' : 'bg-red-50 border-red-200',
        )}>
          <div className="flex items-center gap-2">
            {isAboveAvg ? (
              <TrendingUp className="w-4 h-4 text-emerald-600" />
            ) : (
              <TrendingDown className="w-4 h-4 text-red-600" />
            )}
            <span className="text-sm font-semibold text-neutral-800">
              NET REVENUE: ${netRevenue.toLocaleString()}
            </span>
          </div>
          <span className={cn(
            'text-xs font-bold px-2 py-0.5 rounded-full',
            isAboveAvg ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700',
          )}>
            {revenueVsAvg} vs avg ${avgDayRevenue.toLocaleString()}
          </span>
        </div>
      )}

      {/* Top earners + Top services */}
      {(techEarnings.length > 0 || topServices.length > 0) && (
        <div className="grid grid-cols-2 gap-3">
          {techEarnings.length > 0 && (
            <div>
              <p className="text-[10px] uppercase font-bold tracking-wider text-neutral-400 mb-1.5 flex items-center gap-1">
                <Trophy className="w-3 h-3" /> Top Earners
              </p>
              <div className="space-y-1">
                {techEarnings.slice(0, 3).map((t, i) => (
                  <div key={i} className="flex items-center justify-between text-xs">
                    <span className="text-neutral-700 font-medium truncate">
                      {i + 1}. {t.techName}
                    </span>
                    <span className="text-neutral-500 shrink-0 ml-2">
                      ${t.totalAmount.toLocaleString()} ({t.appointmentCount})
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {topServices.length > 0 && (
            <div>
              <p className="text-[10px] uppercase font-bold tracking-wider text-neutral-400 mb-1.5">
                Top Services
              </p>
              <div className="space-y-1">
                {topServices.slice(0, 3).map((s, i) => (
                  <div key={i} className="flex items-center justify-between text-xs">
                    <span className="text-neutral-700 font-medium">
                      {i + 1}. Service #{s.serviceId}
                    </span>
                    <span className="text-neutral-500">{s.count}x</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Social AI Activity */}
      {socialActivity && socialActivity.repliesToday > 0 && (
        <div className="bg-cyan-50 border border-cyan-100 rounded-lg p-3">
          <p className="text-[10px] uppercase font-bold tracking-wider text-cyan-600 mb-2 flex items-center gap-1">
            <Share2 className="w-3 h-3" /> AI Social Activity
          </p>
          <div className="flex items-baseline gap-1.5 mb-2">
            <span className="text-lg font-bold text-cyan-700">{socialActivity.repliesToday}</span>
            <span className="text-xs text-cyan-600">replies today</span>
            <span className="text-[10px] text-neutral-400 ml-auto">
              {socialActivity.repliesThisWeek} this week &middot; {socialActivity.repliesThisMonth} this month
            </span>
          </div>
          <div className="grid grid-cols-2 gap-x-4 gap-y-1">
            {(socialActivity.sentBySource.google_review ?? 0) > 0 && (
              <div className="flex items-center justify-between text-xs">
                <span className="text-neutral-600">Google Reviews</span>
                <span className="font-medium text-cyan-700">{socialActivity.sentBySource.google_review}</span>
              </div>
            )}
            {(socialActivity.sentBySource.meta_review ?? 0) > 0 && (
              <div className="flex items-center justify-between text-xs">
                <span className="text-neutral-600">FB Reviews</span>
                <span className="font-medium text-cyan-700">{socialActivity.sentBySource.meta_review}</span>
              </div>
            )}
            {(socialActivity.sentBySource.meta_comment ?? 0) > 0 && (
              <div className="flex items-center justify-between text-xs">
                <span className="text-neutral-600">FB Comments</span>
                <span className="font-medium text-cyan-700">{socialActivity.sentBySource.meta_comment}</span>
              </div>
            )}
            {(socialActivity.sentBySource.meta_ig_comment ?? 0) > 0 && (
              <div className="flex items-center justify-between text-xs">
                <span className="text-neutral-600">IG Comments</span>
                <span className="font-medium text-cyan-700">{socialActivity.sentBySource.meta_ig_comment}</span>
              </div>
            )}
          </div>
          {socialActivity.starRatingBreakdown && Object.keys(socialActivity.starRatingBreakdown).length > 0 && (
            <div className="mt-2 pt-2 border-t border-cyan-100">
              <p className="text-[10px] text-neutral-400 mb-1">Replied reviews by rating</p>
              <div className="flex items-center gap-2">
                {['5_star', '4_star', '3_star', '2_star', '1_star'].map(key => {
                  const count = (socialActivity.starRatingBreakdown as Record<string, number>)[key] ?? 0;
                  if (count === 0) return null;
                  const stars = key.charAt(0);
                  return (
                    <span key={key} className="text-[11px] text-neutral-600">
                      {stars}★ <span className="font-medium">{count}</span>
                    </span>
                  );
                })}
              </div>
            </div>
          )}
          {socialActivity.totalFailed > 0 && (
            <p className="mt-1.5 text-[11px] text-red-500">
              {socialActivity.totalFailed} failed attempt(s)
            </p>
          )}
        </div>
      )}

      {/* Naily's take */}
      {reasoning && (
        <div className="bg-indigo-50 border border-indigo-100 rounded-lg p-3">
          <div className="flex items-center gap-1.5 mb-1.5">
            <span className="text-indigo-600 font-medium text-sm">💬 Naily&apos;s take</span>
          </div>
          <p className="text-sm text-gray-800 leading-relaxed">{reasoning}</p>
          {keyWin && (
            <div className="mt-2 flex items-start gap-1.5">
              <span className="text-emerald-500 text-sm mt-0.5">🏆</span>
              <p className="text-xs text-emerald-700"><span className="font-semibold">Key win:</span> {keyWin}</p>
            </div>
          )}
        </div>
      )}

      {/* Tomorrow's outlook */}
      <div className="bg-blue-50 border border-blue-100 rounded-lg p-3">
        <p className="text-[10px] uppercase font-bold tracking-wider text-blue-500 mb-1.5">
          Tomorrow&apos;s Outlook
        </p>
        <p className="text-sm text-neutral-800 font-medium">
          {tomorrowBookingCount} booking{tomorrowBookingCount !== 1 ? 's' : ''} confirmed
        </p>
        {watchItem && (
          <div className="mt-1.5 flex items-start gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0 mt-0.5" />
            <p className="text-xs text-amber-700">{watchItem}</p>
          </div>
        )}
        {tomorrowRisks.length > 0 && tomorrowRisks.map((risk, i) => (
          <div key={i} className="mt-1 flex items-start gap-1.5">
            <AlertTriangle className="w-3 h-3 text-amber-400 shrink-0 mt-0.5" />
            <p className="text-xs text-amber-600">{risk}</p>
          </div>
        ))}
      </div>

      {/* Suggested actions */}
      {suggestedActions.length > 0 && (
        <div>
          <p className="text-[10px] uppercase font-bold tracking-wider text-neutral-400 mb-1.5">
            Suggested Actions
          </p>
          <div className="space-y-1.5">
            {suggestedActions.map((action, i) => (
              <div key={i} className="flex items-start gap-2 text-xs text-neutral-700">
                <span className="text-indigo-400 font-bold shrink-0">{i + 1}.</span>
                <span>{action}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Acknowledge button */}
      <div className="flex items-center gap-2 pt-2 border-t border-neutral-200/60">
        <button
          onClick={onAcknowledge}
          className="px-4 py-1.5 text-xs font-semibold rounded-lg bg-emerald-500 text-white hover:bg-emerald-600 transition-colors shadow-sm cursor-pointer"
        >
          Acknowledge
        </button>
      </div>
    </div>
  );
}

// ── Demand Forecast Card ────────────────────────────────────

interface DemandForecastCardProps {
  task: NailyTaskData;
  onAcknowledge: () => void;
}

function DemandForecastCard({ task, onAcknowledge }: DemandForecastCardProps) {
  const d = task.data || {};
  const trend = d.trend as string;
  const predictedTotal = d.predictedTotal as number;
  const historicalAvg = d.historicalAvg as number;
  const trendPercent = d.trendPercent as number;
  const walkInShare = d.walkInShare as number;
  const peakHours = (d.peakHours as string[]) || [];
  const deadHours = (d.deadHours as string[]) || [];
  const busiestDay = d.busiestDay as { day: string; label: string } | undefined;
  const slowestDay = d.slowestDay as { day: string; label: string } | undefined;
  const topServices = (d.topServices as { name: string; label: string }[]) || [];
  const nextWeekStart = d.nextWeekStart as string;
  const nextWeekEnd = d.nextWeekEnd as string;

  const trendColor = trend === 'growing' ? 'emerald' : trend === 'declining' ? 'red' : 'blue';
  const trendIcon = trend === 'growing' ? '📈' : trend === 'declining' ? '📉' : '➡️';

  return (
    <div className="space-y-3">
      {/* Period label */}
      <p className="text-xs text-neutral-400">
        Forecast for {nextWeekStart} → {nextWeekEnd}
      </p>

      {/* Key metrics row */}
      <div className="grid grid-cols-3 gap-2">
        <MetricCell
          label="Predicted"
          value={`~${predictedTotal}`}
          subValue="clients"
          color={trendColor}
        />
        <MetricCell
          label="Avg/Week"
          value={`~${historicalAvg}`}
          subValue="historical"
          color="neutral"
        />
        <MetricCell
          label="Trend"
          value={`${trendIcon} ${Math.abs(trendPercent)}%`}
          subValue={trend === 'growing' ? 'up' : trend === 'declining' ? 'down' : 'steady'}
          color={trendColor}
        />
      </div>

      {/* Walk-in share */}
      {walkInShare > 0 && (
        <div className="rounded-lg bg-orange-50 border border-orange-100 px-3 py-2">
          <p className="text-xs font-medium text-orange-700">
            🚶 {walkInShare}% of traffic is walk-ins
          </p>
        </div>
      )}

      {/* Day + Time patterns */}
      <div className="grid grid-cols-2 gap-2 text-xs">
        {busiestDay && (
          <div className="rounded-lg bg-emerald-50 border border-emerald-100 px-3 py-2">
            <p className="text-[10px] uppercase font-bold tracking-wider text-neutral-400 mb-0.5">Busiest</p>
            <p className="font-semibold text-emerald-700">{busiestDay.day}</p>
            <p className="text-neutral-500">{busiestDay.label}/week</p>
          </div>
        )}
        {slowestDay && (
          <div className="rounded-lg bg-amber-50 border border-amber-100 px-3 py-2">
            <p className="text-[10px] uppercase font-bold tracking-wider text-neutral-400 mb-0.5">Slowest</p>
            <p className="font-semibold text-amber-700">{slowestDay.day}</p>
            <p className="text-neutral-500">{slowestDay.label}/week</p>
          </div>
        )}
      </div>

      {/* Peak / dead hours */}
      <div className="flex flex-wrap gap-1.5">
        {peakHours.map(h => (
          <span key={h} className="inline-flex items-center px-2 py-0.5 text-[11px] rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-medium">
            🔥 {h}
          </span>
        ))}
        {deadHours.map(h => (
          <span key={h} className="inline-flex items-center px-2 py-0.5 text-[11px] rounded-full bg-neutral-100 text-neutral-500 border border-neutral-200 font-medium">
            💤 {h}
          </span>
        ))}
      </div>

      {/* Top services */}
      {topServices.length > 0 && (
        <div>
          <p className="text-[10px] uppercase font-bold tracking-wider text-neutral-400 mb-1">Top Services</p>
          <div className="space-y-0.5">
            {topServices.slice(0, 4).map((svc, i) => (
              <div key={i} className="flex items-center gap-2 text-xs text-neutral-600">
                <span className="text-amber-500">⭐</span>
                <span className="font-medium">{svc.name}</span>
                <span className="text-neutral-400">({svc.label})</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="flex items-center gap-2 pt-2 border-t border-neutral-200/60">
        <button
          onClick={onAcknowledge}
          className="px-4 py-1.5 text-xs font-semibold rounded-lg bg-emerald-500 text-white hover:bg-emerald-600 transition-colors shadow-sm cursor-pointer"
        >
          Got it
        </button>
      </div>
    </div>
  );
}

// ── Revenue Pattern Card ────────────────────────────────────

interface RevenuePatternCardProps {
  task: NailyTaskData;
  onAcknowledge: () => void;
}

function RevenuePatternCard({ task, onAcknowledge }: RevenuePatternCardProps) {
  const d = task.data || {};
  const trend = d.trend as string;
  const trendPercent = d.trendPercent as number;
  const totalRevenue = d.totalRevenue as number;
  const totalAppointments = d.totalAppointments as number;
  const avgTicketSize = d.avgTicketSize as number;
  const avgWeeklyRevenue = d.avgWeeklyRevenue as number;
  const weeksAnalyzed = d.weeksAnalyzed as number;
  const bestDay = d.bestRevenueDay as { day: string; avgRevenue: number } | undefined;
  const worstDay = d.worstRevenueDay as { day: string; avgRevenue: number } | undefined;
  const topServices = (d.topServicesByRevenue as { name: string; totalRevenue: number; count: number; avgPrice: number }[]) || [];
  const paymentBreakdown = (d.paymentBreakdown as { method: string; percent: number; total: number }[]) || [];
  const anomalies = (d.anomalies as { description: string }[]) || [];
  const insight = d.insight as string;

  const trendColor = trend === 'growing' ? 'emerald' : trend === 'declining' ? 'red' : 'blue';
  const trendIcon = trend === 'growing' ? '📈' : trend === 'declining' ? '📉' : '➡️';

  return (
    <div className="space-y-3">
      <p className="text-xs text-neutral-400">
        Revenue analysis — last {weeksAnalyzed} weeks
      </p>

      {/* Key metrics row */}
      <div className="grid grid-cols-3 gap-2">
        <MetricCell
          label="Total"
          value={`$${(totalRevenue || 0).toLocaleString()}`}
          subValue={`${totalAppointments} appts`}
          color="emerald"
        />
        <MetricCell
          label="Avg/Week"
          value={`$${(avgWeeklyRevenue || 0).toLocaleString()}`}
          color="blue"
        />
        <MetricCell
          label="Avg Ticket"
          value={`$${avgTicketSize || 0}`}
          subValue={`${trendIcon} ${Math.abs(trendPercent)}%`}
          color={trendColor}
        />
      </div>

      {/* Best / worst day */}
      <div className="grid grid-cols-2 gap-2 text-xs">
        {bestDay && (
          <div className="rounded-lg bg-emerald-50 border border-emerald-100 px-3 py-2">
            <p className="text-[10px] uppercase font-bold tracking-wider text-neutral-400 mb-0.5">Best Day</p>
            <p className="font-semibold text-emerald-700">{bestDay.day}</p>
            <p className="text-neutral-500">~${bestDay.avgRevenue.toLocaleString()}/day</p>
          </div>
        )}
        {worstDay && (
          <div className="rounded-lg bg-amber-50 border border-amber-100 px-3 py-2">
            <p className="text-[10px] uppercase font-bold tracking-wider text-neutral-400 mb-0.5">Slowest Day</p>
            <p className="font-semibold text-amber-700">{worstDay.day}</p>
            <p className="text-neutral-500">~${worstDay.avgRevenue.toLocaleString()}/day</p>
          </div>
        )}
      </div>

      {/* Top services by revenue */}
      {topServices.length > 0 && (
        <div>
          <p className="text-[10px] uppercase font-bold tracking-wider text-neutral-400 mb-1">Top Revenue Services</p>
          <div className="space-y-1">
            {topServices.slice(0, 5).map((svc, i) => (
              <div key={i} className="flex items-center justify-between text-xs rounded-lg bg-neutral-50 border border-neutral-100 px-3 py-1.5">
                <div className="flex items-center gap-2">
                  <span className="text-amber-500 font-bold">{i + 1}.</span>
                  <span className="font-medium text-neutral-700">{svc.name}</span>
                </div>
                <div className="flex items-center gap-3 text-neutral-500">
                  <span>${svc.totalRevenue.toLocaleString()}</span>
                  <span className="text-neutral-300">·</span>
                  <span>{svc.count} bookings</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Payment breakdown */}
      {paymentBreakdown.length > 0 && (
        <div>
          <p className="text-[10px] uppercase font-bold tracking-wider text-neutral-400 mb-1">Payment Methods</p>
          <div className="flex gap-2">
            {paymentBreakdown.map(pm => (
              <div key={pm.method} className="flex-1 rounded-lg bg-blue-50 border border-blue-100 px-2.5 py-1.5 text-center">
                <p className="text-xs font-semibold text-blue-700">{pm.percent}%</p>
                <p className="text-[10px] text-neutral-500">{pm.method}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Anomalies */}
      {anomalies.length > 0 && (
        <div className="rounded-lg bg-amber-50 border border-amber-100 px-3 py-2 space-y-1">
          <p className="text-xs font-medium text-amber-700">⚠️ Anomalies</p>
          {anomalies.map((a, i) => (
            <p key={i} className="text-xs text-amber-600">• {a.description}</p>
          ))}
        </div>
      )}

      {/* Insight */}
      {insight && (
        <div className="rounded-lg bg-indigo-50 border border-indigo-100 px-3 py-2">
          <p className="text-xs text-indigo-700">💡 {insight}</p>
        </div>
      )}

      <div className="flex items-center gap-2 pt-2 border-t border-neutral-200/60">
        <button
          onClick={onAcknowledge}
          className="px-4 py-1.5 text-xs font-semibold rounded-lg bg-emerald-500 text-white hover:bg-emerald-600 transition-colors shadow-sm cursor-pointer"
        >
          Got it
        </button>
      </div>
    </div>
  );
}

// ── Metric Cell ─────────────────────────────────────────────

function MetricCell({ label, value, subValue, color }: {
  label: string;
  value: string;
  subValue?: string;
  color: 'emerald' | 'red' | 'amber' | 'blue' | 'purple' | 'neutral';
}) {
  const colorStyles: Record<string, string> = {
    emerald: 'bg-emerald-50 border-emerald-100',
    red: 'bg-red-50 border-red-100',
    amber: 'bg-amber-50 border-amber-100',
    blue: 'bg-blue-50 border-blue-100',
    purple: 'bg-purple-50 border-purple-100',
    neutral: 'bg-neutral-50 border-neutral-100',
  };
  const valueStyles: Record<string, string> = {
    emerald: 'text-emerald-700',
    red: 'text-red-700',
    amber: 'text-amber-700',
    blue: 'text-blue-700',
    purple: 'text-purple-700',
    neutral: 'text-neutral-600',
  };
  return (
    <div className={cn('rounded-lg border px-3 py-2', colorStyles[color])}>
      <p className="text-[10px] uppercase font-bold tracking-wider text-neutral-400">{label}</p>
      <p className={cn('text-lg font-bold leading-tight', valueStyles[color])}>{value}</p>
      {subValue && <p className="text-[11px] text-neutral-500">{subValue}</p>}
    </div>
  );
}

// ── Staff Performance Card ──────────────────────────────────

interface StaffPerformanceCardProps {
  task: NailyTaskData;
  onAcknowledge: () => void;
}

function StaffPerformanceCard({ task, onAcknowledge }: StaffPerformanceCardProps) {
  const d = task.data || {};
  const isTeamCard = !d.completedAppointments;

  return (
    <div className="space-y-3">
      <div className="text-sm text-neutral-600 leading-relaxed space-y-2">
        {task.details.split('\n').filter(Boolean).map((line, i) => {
          if (line.startsWith('⚠️') || line.startsWith('🏆') || line.startsWith('💡')) {
            return (
              <p key={i} className="font-medium text-neutral-800 mt-2">{line}</p>
            );
          }
          if (line.startsWith('•')) {
            return <p key={i} className="pl-2 text-xs text-neutral-600">{line}</p>;
          }
          return <p key={i}>{line}</p>;
        })}
      </div>

      {!isTeamCard && (
        <div className="grid grid-cols-3 gap-2">
          {d.totalRevenue != null && (
            <MetricCell label="Revenue" value={`$${Number(d.totalRevenue).toLocaleString()}`} color="emerald" />
          )}
          {d.utilizationPercent != null && (
            <MetricCell
              label="Utilization"
              value={`${d.utilizationPercent}%`}
              color={Number(d.utilizationPercent) < 30 ? 'amber' : 'emerald'}
            />
          )}
          {d.noShowRate != null && (
            <MetricCell
              label="No-show"
              value={`${d.noShowRate}%`}
              color={Number(d.noShowRate) > 10 ? 'red' : 'neutral'}
            />
          )}
        </div>
      )}

      <div className="flex items-center gap-2 pt-2 border-t border-neutral-200/60">
        <button
          onClick={onAcknowledge}
          className="px-4 py-1.5 text-xs font-semibold rounded-lg bg-emerald-500 text-white hover:bg-emerald-600 transition-colors shadow-sm cursor-pointer"
        >
          Got it
        </button>
      </div>
    </div>
  );
}

// ── Social Calendar Card ────────────────────────────────────

interface SocialCalendarCardProps {
  task: NailyTaskData;
  businessId?: number;
  onAcknowledge: () => void;
}

function SocialCalendarCard({ task, businessId, onAcknowledge }: SocialCalendarCardProps) {
  const d = task.data || {};
  const hasActiveCalendar = !!d.hasActiveCalendar;
  const isRunning = d.aiGenerationStatus === 'running';
  const postsGenerated = Number(d.postsGenerated) || 0;
  const postsTotal = Number(d.postsTotal) || 0;

  const [creating, setCreating] = useState(false);
  const [createResult, setCreateResult] = useState<{ success: boolean; message: string } | null>(null);

  const handleCreate = async () => {
    if (!businessId || creating) return;
    setCreating(true);
    setCreateResult(null);
    try {
      const res = await fetch('/api/intelligence/social-calendar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ businessIds: [businessId] }),
      });
      const json = await res.json();
      const result = json.results?.[0];
      if (result?.success !== false) {
        setCreateResult({ success: true, message: 'Calendar created! AI is generating your posts — check back in a few minutes.' });
      } else {
        setCreateResult({ success: false, message: result?.error || 'Failed to create calendar.' });
      }
    } catch (err: any) {
      setCreateResult({ success: false, message: err.message || 'Network error' });
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="text-sm text-neutral-600 leading-relaxed space-y-1.5">
        {task.details.split('\n').filter(Boolean).map((line, i) => (
          <p key={i}>{line}</p>
        ))}
      </div>

      {isRunning && postsTotal > 0 && (
        <div className="rounded-lg bg-blue-50 border border-blue-100 p-2.5">
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-xs font-medium text-blue-700">Generating posts…</span>
            <span className="text-xs text-blue-500">{postsGenerated}/{postsTotal}</span>
          </div>
          <div className="h-1.5 bg-blue-100 rounded-full overflow-hidden">
            <div
              className="h-full bg-blue-500 rounded-full transition-all"
              style={{ width: `${postsTotal > 0 ? (postsGenerated / postsTotal) * 100 : 0}%` }}
            />
          </div>
        </div>
      )}

      {createResult && (
        <div className={cn(
          'flex items-start gap-2 p-2.5 rounded-lg text-xs border',
          createResult.success
            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
            : 'bg-red-50 border-red-200 text-red-800',
        )}>
          {createResult.success ? <CheckCircle2 className="w-3.5 h-3.5 mt-0.5 shrink-0" /> : <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />}
          <span>{createResult.message}</span>
        </div>
      )}

      <div className="flex items-center gap-2 pt-2 border-t border-neutral-200/60">
        {hasActiveCalendar ? (
          <a
            href="https://socials.vietlist.com"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 transition-colors shadow-sm"
          >
            <ExternalLink className="w-3 h-3" />
            View Calendar
          </a>
        ) : (
          <button
            onClick={handleCreate}
            disabled={creating || createResult?.success === true}
            className={cn(
              'flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-lg transition-colors shadow-sm cursor-pointer',
              creating
                ? 'bg-indigo-400 text-white cursor-wait'
                : createResult?.success
                  ? 'bg-emerald-500 text-white'
                  : 'bg-indigo-600 text-white hover:bg-indigo-700',
            )}
          >
            {creating ? (
              <><Loader2 className="w-3 h-3 animate-spin" /> Creating…</>
            ) : createResult?.success ? (
              <><Check className="w-3 h-3" /> Created</>
            ) : (
              <><Calendar className="w-3 h-3" /> Create Calendar</>
            )}
          </button>
        )}
        <button
          onClick={onAcknowledge}
          className="px-4 py-1.5 text-xs font-semibold rounded-lg border border-neutral-300 text-neutral-600 hover:bg-neutral-100 transition-colors cursor-pointer"
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}

// ── Walk-In Actions sub-component ───────────────────────────

interface WalkInActionsProps {
  task: NailyTaskData;
  actions: ProposedAction[];
  context: ActionPlanContext;
  onActionApprove?: (task: NailyTaskData, action: ProposedAction) => Promise<string>;
  onActionReject?: (task: NailyTaskData, action: ProposedAction) => Promise<void>;
  onDismissAll: () => void;
}

function WalkInActions({
  task,
  actions,
  context,
  onActionApprove,
  onDismissAll,
}: WalkInActionsProps) {
  const [actionStates, setActionStates] = useState<Record<string, 'pending' | 'sending' | 'sent' | 'failed'>>(
    () => Object.fromEntries(actions.map(a => [a.id, 'pending']))
  );

  const isReturning = context.isReturning as boolean;
  const guestName = context.guestName as string;
  const minutesWaiting = context.minutesWaiting as number;
  const totalVisits = context.totalVisits as number | undefined;
  const preferredTechName = context.preferredTechName as string | null | undefined;
  const preferredServiceName = context.preferredServiceName as string | null | undefined;
  const checkinSource = (context.checkinSource as 'walkin' | 'appointment') || 'walkin';
  const queuePosition = (context.queuePosition as number) || 0;
  const estimatedWaitMinutes = (context.estimatedWaitMinutes as number) ?? 0;
  const appointmentDetails = context.appointmentDetails as { appointmentId: number; scheduledTime: string; assignedTechId: number | null; assignedTechName: string | null; services: string[] } | null | undefined;
  const waitScenario = (context.waitScenario as string) || (task.data as any)?.waitScenario || 'create_booking';
  const nailyTake = context.nailyTake as string | undefined;
  const reasoning = (nailyTake || context.reasoning) as string | undefined;

  const allDone = actions.length > 0 && actions.every(a => actionStates[a.id] !== 'pending');

  const handleAction = async (action: ProposedAction) => {
    setActionStates(prev => ({ ...prev, [action.id]: 'sending' }));
    try {
      await onActionApprove?.(task, action);
      setActionStates(prev => ({ ...prev, [action.id]: 'sent' }));
    } catch {
      setActionStates(prev => ({ ...prev, [action.id]: 'failed' }));
    }
  };

  return (
    <div>
      {/* Check-in type + estimated wait badges */}
      <div className="flex flex-wrap items-center gap-2 mb-2">
        {checkinSource === 'appointment' ? (
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-blue-100 text-blue-700 border border-blue-200">
            <Calendar className="w-3 h-3" />
            Has Appointment{appointmentDetails?.scheduledTime ? ` · ${appointmentDetails.scheduledTime}` : ''}
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-orange-100 text-orange-700 border border-orange-200">
            Walk-in
          </span>
        )}
        {waitScenario !== 'start_service' && (
          <span className={cn(
            'inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full border',
            estimatedWaitMinutes <= 0
              ? 'bg-emerald-100 text-emerald-700 border-emerald-200'
              : estimatedWaitMinutes <= 10
                ? 'bg-amber-100 text-amber-700 border-amber-200'
                : 'bg-red-100 text-red-700 border-red-200',
          )}>
            <Clock className="w-3 h-3" />
            Est. ~{estimatedWaitMinutes} min
          </span>
        )}
        {waitScenario === 'start_service' && (
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 border border-emerald-200">
            <Check className="w-3 h-3" />
            Ready
          </span>
        )}
        {queuePosition > 0 && (
          <span className="text-[11px] text-neutral-500 font-medium">
            #{queuePosition} in line
          </span>
        )}
      </div>

      {/* Appointment details for check-ins */}
      {checkinSource === 'appointment' && appointmentDetails && (
        <div className="rounded-lg border border-blue-200 bg-blue-50/50 px-3 py-2 mb-3">
          <p className="text-xs text-blue-800 leading-relaxed">
            {appointmentDetails.services.length > 0 && (
              <span className="font-semibold">{appointmentDetails.services.join(', ')}</span>
            )}
            {appointmentDetails.assignedTechName && (
              <span> with <span className="font-semibold">{appointmentDetails.assignedTechName}</span></span>
            )}
            {appointmentDetails.scheduledTime && (
              <span> at <span className="font-semibold">{appointmentDetails.scheduledTime}</span></span>
            )}
          </p>
        </div>
      )}

      {/* Client info */}
      {isReturning && totalVisits && (
        <div className="flex items-center gap-2 mb-2">
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700 border border-indigo-200">
            <UserCheck className="w-3 h-3" />
            Returning client ({totalVisits} visits)
          </span>
          {preferredServiceName && (
            <span className="text-[11px] text-neutral-500">
              Usual: {preferredServiceName}{preferredTechName ? ` with ${preferredTechName}` : ''}
            </span>
          )}
        </div>
      )}

      {!isReturning && checkinSource === 'walkin' && (
        <p className="text-xs text-neutral-500 mb-2">New client — no previous visits</p>
      )}

      {/* Wait time warning */}
      {minutesWaiting > 10 && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 mb-3 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
          <p className="text-xs text-red-700 leading-relaxed">
            {guestName} has been waiting <span className="font-bold">{minutesWaiting} minutes</span>. Walk-ins should be served within 15 minutes.
          </p>
        </div>
      )}

      {/* Naily reasoning */}
      {reasoning && (
        <NailyReasoning reasoning={reasoning} />
      )}

      {/* ── Scenario 1: Start Service ── */}
      {waitScenario === 'start_service' && actions.length > 0 && (
        <div className="mb-3">
          {actions.map(action => {
            const state = actionStates[action.id] || 'pending';
            return (
              <div key={action.id}>
                {state === 'pending' && (
                  <button
                    onClick={() => handleAction(action)}
                    className="flex items-center gap-2 px-4 py-2.5 text-sm font-semibold rounded-lg bg-emerald-500 text-white hover:bg-emerald-600 transition-colors shadow-sm cursor-pointer w-full justify-center"
                  >
                    <Play className="w-4 h-4" />
                    {action.label}
                  </button>
                )}
                {state === 'sending' && (
                  <div className="flex items-center gap-1.5 text-blue-600 justify-center py-2">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span className="text-xs font-medium">Starting...</span>
                  </div>
                )}
                {state === 'sent' && (
                  <div className="flex items-center gap-1.5 text-emerald-600 justify-center py-2">
                    <CheckCircle2 className="w-4 h-4" />
                    <span className="text-xs font-semibold">Service started</span>
                  </div>
                )}
                {state === 'failed' && (
                  <div className="flex items-center gap-1.5 justify-center py-2">
                    <span className="text-xs font-medium text-red-500">Failed</span>
                    <button onClick={() => setActionStates(prev => ({ ...prev, [action.id]: 'pending' }))} className="text-xs text-blue-500 hover:underline cursor-pointer">Retry</button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* ── Scenario 2: Create Booking ── */}
      {waitScenario === 'create_booking' && actions.length > 0 && (
        <div className="mb-3">
          {actions.map(action => {
            const state = actionStates[action.id] || 'pending';
            return (
              <div key={action.id}>
                {state === 'pending' && (
                  <button
                    onClick={() => handleAction(action)}
                    className="flex items-center gap-2 px-4 py-2.5 text-sm font-semibold rounded-lg bg-amber-500 text-white hover:bg-amber-600 transition-colors shadow-sm cursor-pointer w-full justify-center"
                  >
                    <Plus className="w-4 h-4" />
                    {action.label}
                  </button>
                )}
                {state === 'sending' && (
                  <div className="flex items-center gap-1.5 text-blue-600 justify-center py-2">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span className="text-xs font-medium">Opening...</span>
                  </div>
                )}
                {state === 'sent' && (
                  <div className="flex items-center gap-1.5 text-emerald-600 justify-center py-2">
                    <CheckCircle2 className="w-4 h-4" />
                    <span className="text-xs font-semibold">Booking created</span>
                  </div>
                )}
                {state === 'failed' && (
                  <div className="flex items-center gap-1.5 justify-center py-2">
                    <span className="text-xs font-medium text-red-500">Failed</span>
                    <button onClick={() => setActionStates(prev => ({ ...prev, [action.id]: 'pending' }))} className="text-xs text-blue-500 hover:underline cursor-pointer">Retry</button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* ── Scenario 3: Assign Tech ── */}
      {waitScenario === 'assign_tech' && actions.length > 0 && (
        <div className="mb-3">
          <p className="text-[11px] uppercase font-bold tracking-wider text-neutral-400 mb-2">
            Recommended techs
          </p>
          <div className="space-y-2">
            {actions.map((action, idx) => {
              const meta = action.metadata || {};
              const techName = (meta.technicianName as string) || (meta.techName as string) || 'Tech';
              const state = actionStates[action.id] || 'pending';
              const isPrimary = idx === 0;

              return (
                <div
                  key={action.id}
                  className={cn(
                    'rounded-lg border px-3 py-2.5 transition-all',
                    state === 'sent' && 'bg-emerald-50/60 border-emerald-200',
                    state === 'failed' && 'bg-red-50/60 border-red-200',
                    state === 'pending' && isPrimary && 'bg-white border-indigo-200',
                    state === 'pending' && !isPrimary && 'bg-white border-neutral-200',
                    state === 'sending' && 'bg-blue-50/40 border-blue-200',
                  )}
                >
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-sm font-semibold text-neutral-800">{techName}</span>
                    {isPrimary && (
                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-indigo-100 text-indigo-700">
                        recommended
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5">
                    {state === 'pending' && (
                      <button
                        onClick={() => handleAction(action)}
                        className={cn(
                          'flex items-center gap-1 px-3 py-1.5 text-[11px] font-semibold rounded-md transition-colors shadow-sm cursor-pointer',
                          isPrimary
                            ? 'bg-indigo-500 text-white hover:bg-indigo-600'
                            : 'bg-neutral-100 text-neutral-700 hover:bg-neutral-200',
                        )}
                      >
                        <Calendar className="w-3 h-3" />
                        {action.label}
                      </button>
                    )}
                    {state === 'sending' && (
                      <div className="flex items-center gap-1.5 text-blue-600">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span className="text-[11px] font-medium">Booking...</span>
                      </div>
                    )}
                    {state === 'sent' && (
                      <div className="flex items-center gap-1 text-emerald-600">
                        <Check className="w-3.5 h-3.5" />
                        <span className="text-[11px] font-semibold">Booked</span>
                      </div>
                    )}
                    {state === 'failed' && (
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] font-medium text-red-500">Failed</span>
                        <button
                          onClick={() => setActionStates(prev => ({ ...prev, [action.id]: 'pending' }))}
                          className="text-[11px] text-blue-500 hover:underline cursor-pointer"
                        >
                          Retry
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* No actions available */}
      {actions.length === 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 mb-3">
          <p className="text-xs text-amber-700">No technicians currently available. All techs are booked or on break.</p>
        </div>
      )}

      {/* Bottom bar */}
      {!allDone && (
        <div className="flex items-center gap-2 mt-2 pt-2 border-t border-neutral-200/60">
          <button
            onClick={onDismissAll}
            className="px-4 py-1.5 text-xs font-semibold rounded-lg border border-neutral-300 text-neutral-600 hover:bg-neutral-100 transition-colors cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {allDone && (
        <div className="mt-2 pt-2 border-t border-neutral-200/60">
          <p className="text-xs text-neutral-500 flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
            {waitScenario === 'start_service' ? 'Service started.' : 'Walk-in assigned.'}
          </p>
        </div>
      )}
    </div>
  );
}

// ── Marketing Actions sub-component ─────────────────────────

interface MarketingActionsProps {
  task: NailyTaskData;
  actions: ProposedAction[];
  context: ActionPlanContext;
  onActionApprove?: (task: NailyTaskData, action: ProposedAction) => Promise<string>;
  onActionReject?: (task: NailyTaskData, action: ProposedAction) => Promise<void>;
  onDismissAll: () => void;
}

function MarketingActions({
  task,
  actions,
  context,
  onActionApprove,
  onDismissAll,
}: MarketingActionsProps) {
  const [state, setState] = useState<'pending' | 'sending' | 'sent' | 'failed'>('pending');
  const [resultMessage, setResultMessage] = useState<string>('');
  const mainAction = actions[0];
  if (!mainAction) return null;

  const platforms = (mainAction.metadata?.platforms as string[]) || [];
  const bestTiming = mainAction.metadata?.bestTiming as string | undefined;
  const keyMessage = context.keyMessage as string | undefined;

  const handleApprove = async (text: string) => {
    setState('sending');
    try {
      const actionToSend = { ...mainAction, draftContent: text };
      const msg = await onActionApprove?.(task, actionToSend);
      setResultMessage(msg || 'Action completed.');
      setState('sent');
    } catch {
      setState('failed');
    }
  };

  if (state === 'sent') {
    return (
      <div className="flex items-center gap-1 text-emerald-600 py-1">
        <Check className="w-3.5 h-3.5" />
        <span className="text-[11px] font-semibold">{resultMessage}</span>
      </div>
    );
  }

  return (
    <div>
      {/* Platform badges + timing */}
      <div className="flex items-center gap-2 mb-3 flex-wrap">
        <span className="text-[11px] font-semibold text-neutral-500">Platforms:</span>
        {platforms.map(p => (
          <span
            key={p}
            className="inline-flex items-center gap-1 px-2 py-0.5 bg-indigo-50 text-indigo-600 text-[10px] font-bold uppercase tracking-wider rounded-full border border-indigo-100"
          >
            {p}
          </span>
        ))}
        {bestTiming && (
          <span className="text-[11px] text-neutral-400 ml-auto flex items-center gap-1">
            <Clock className="w-3 h-3" />
            Best timing: {bestTiming}
          </span>
        )}
      </div>

      {/* Key message from Opus */}
      {keyMessage && (
        <div className="bg-amber-50 border border-amber-100 rounded-lg px-3 py-2 mb-3 flex items-start gap-2">
          <span className="text-amber-500 text-sm mt-0.5">&#x1F4A1;</span>
          <div>
            <span className="text-xs font-medium text-amber-700">Naily proposes: {mainAction.label}</span>
            <p className="text-sm text-gray-700">{keyMessage}</p>
          </div>
        </div>
      )}

      {/* Draft content / action button */}
      {mainAction.draftContent ? (
        <>
          <p className="text-[11px] uppercase font-bold tracking-wider text-neutral-400 mb-2">
            {mainAction.actionType === 'REQUEST_REVIEW_SOLICITATION' ? 'Draft message' : 'Draft caption'}
          </p>
          <EditableDraft
            draftContent={mainAction.draftContent}
            onApprove={handleApprove}
            onDismiss={onDismissAll}
            approveLabel={
              mainAction.actionType === 'REQUEST_REVIEW_SOLICITATION' ? 'Send Review Requests'
                : mainAction.actionType === 'REQUEST_BLOG_POST' ? 'Generate Blog'
                : mainAction.actionType === 'PROPOSE_PROMO_CAMPAIGN' ? 'Launch Promo'
                : 'Create Post'
            }
            state={state}
            onRetry={() => setState('pending')}
          />
        </>
      ) : (
        <div className="flex items-center gap-2">
          <button
            onClick={() => handleApprove('')}
            disabled={state === 'sending'}
            className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-lg bg-indigo-500 text-white hover:bg-indigo-600 transition-colors shadow-sm cursor-pointer disabled:opacity-50"
          >
            {state === 'sending' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Megaphone className="w-3.5 h-3.5" />
            )}
            {state === 'sending' ? 'Processing...' : mainAction.label}
          </button>
          <button
            onClick={onDismissAll}
            disabled={state === 'sending'}
            className="px-4 py-1.5 text-xs font-semibold rounded-lg border border-neutral-300 text-neutral-600 hover:bg-neutral-100 transition-colors cursor-pointer disabled:opacity-50"
          >
            Dismiss
          </button>
        </div>
      )}

      {state === 'failed' && (
        <div className="flex items-center gap-1 text-red-500 mt-2">
          <AlertCircle className="w-3.5 h-3.5" />
          <span className="text-[11px] font-medium">Failed — please try again.</span>
          <button onClick={() => setState('pending')} className="text-[11px] font-semibold text-indigo-500 hover:underline ml-1 cursor-pointer">Retry</button>
        </div>
      )}
    </div>
  );
}

// ── Helpers ─────────────────────────────────────────────────

function ordinalLabel(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}
