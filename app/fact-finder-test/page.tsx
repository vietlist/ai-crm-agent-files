'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Sparkles, Bug, X, ExternalLink } from 'lucide-react';
import { ChatInput } from '@/components/chat/ChatInput';
import { MessageBubble, TypingIndicator } from '@/components/chat/MessageBubble';
import { SuggestionChips } from '@/components/chat/SuggestionChips';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
}

interface PatternDetection {
  confirmedPainCount: number;
  coveredTopicCount: number;
  totalTopicCount: number;
  remainingTopicIds: string[];
  preCoveredTopicIds: string[];
  earlyTransitionTriggered: boolean;
  reason: string;
}

interface DebugPayload {
  stage: string;
  turnCount: number;
  topics: Record<string, {
    id: string;
    status: string;
    userSaid: string | null;
    extractedPains: string[];
    hookPainted: boolean;
  }>;
  pains: Record<string, {
    code: string;
    status: string;
    hookPainted: boolean;
    solutionShown: boolean;
  }>;
  facts: Record<string, unknown>;
  extraction: {
    painCodes: string[];
    intent: string;
    sentiment: string;
    topicRelevance: string;
    facts: Record<string, string>;
  };
  responseContext: {
    stage: string;
    questionToAsk: string;
    nextTopicId: string | null;
    hookToInject: string | null;
    hookQuestion?: string;
  };
  stageTransition: { from: string; to: string; reason: string } | null;
  patternDetection: PatternDetection | null;
  hookInjected: string | null;
  timings: { extractMs: number; generateMs: number; totalMs: number };
  turnLogs: Array<{
    id: string;
    turn: number;
    stageBefore: string;
    stageAfter: string;
    changedPainCodes: string[];
    changedTopics: string[];
    timings: { extractMs: number; generateMs: number; totalMs: number };
    extraction: { painCodes: string[]; intent: string; sentiment: string; topicRelevance: string };
  }>;
}

interface DebugChip {
  id: string;
  label: string;
  painCodes: string[];
}

interface LoginIntent {
  type: 'login_redirect';
  url: string;
  message: string;
}

interface OtpIntent {
  type: 'otp_required';
  phone: string;
  message: string;
}

interface PhoneIntent {
  type: 'phone_required';
  message: string;
}

type AppIntent = LoginIntent | OtpIntent | PhoneIntent;

const STAGE_CLASSES: Record<string, string> = {
  COLD_CONTACT: 'bg-neutral-200 text-neutral-700',
  FACTFINDER: 'bg-blue-100 text-blue-700',
  PAIN_SUMMARY: 'bg-amber-100 text-amber-700',
  VALUE_MODE: 'bg-green-100 text-green-700',
  HOOK_MODE: 'bg-purple-100 text-purple-700',
  TRIAL_INVITE: 'bg-orange-100 text-orange-700',
  NURTURE: 'bg-slate-100 text-slate-700',
};

const TOPIC_STATUS_CLASSES: Record<string, string> = {
  undiscovered: 'bg-neutral-100 text-neutral-500',
  active: 'bg-blue-100 text-blue-700',
  discovered: 'bg-green-100 text-green-700',
  skipped: 'bg-zinc-100 text-zinc-500',
};

const PAIN_STATUS_CLASSES: Record<string, string> = {
  undetected: 'bg-neutral-300',
  detected: 'bg-yellow-400',
  confirmed: 'bg-green-500',
  rejected: 'bg-red-500',
};

function DebugPanelContent({
  debug,
  topicRows,
  painRows,
}: {
  debug: DebugPayload | null;
  topicRows: Array<{ id: string; status: string; userSaid: string | null; extractedPains: string[]; hookPainted: boolean }>;
  painRows: Array<{ code: string; status: string; hookPainted: boolean; solutionShown: boolean }>;
}) {
  return (
    <div className="space-y-5 text-sm">
      <section>
        <div className="font-semibold mb-2">Stage</div>
        <span className={`px-2 py-1 rounded-full text-xs font-medium ${STAGE_CLASSES[debug?.stage ?? ''] ?? 'bg-neutral-100 text-neutral-600'}`}>
          {debug?.stage ?? 'N/A'}
        </span>
        <div className="text-xs text-neutral-500 mt-2">Turn: {debug?.turnCount ?? 0}</div>
      </section>

      {debug?.patternDetection && (
        <section>
          <div className="font-semibold mb-2 flex items-center gap-2">
            Pattern Detection
            {debug.patternDetection.earlyTransitionTriggered && (
              <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-red-100 text-red-700 animate-pulse">
                TRIGGERED
              </span>
            )}
          </div>
          <div className="border rounded-lg p-3 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-neutral-500">Confirmed pains</span>
              <span className="font-mono font-medium">{debug.patternDetection.confirmedPainCount}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-neutral-500">Topics covered</span>
              <span className="font-mono font-medium">
                {debug.patternDetection.coveredTopicCount}/{debug.patternDetection.totalTopicCount}
              </span>
            </div>
            {debug.patternDetection.remainingTopicIds.length > 0 && (
              <div>
                <span className="text-neutral-500">Remaining: </span>
                <span className="font-mono">{debug.patternDetection.remainingTopicIds.join(', ')}</span>
              </div>
            )}
            {debug.patternDetection.preCoveredTopicIds.length > 0 && (
              <div>
                <span className="text-neutral-500">Pre-covered: </span>
                <span className="font-mono text-green-600">{debug.patternDetection.preCoveredTopicIds.join(', ')}</span>
              </div>
            )}
            <div className={`mt-1 px-2 py-1 rounded text-[11px] ${debug.patternDetection.earlyTransitionTriggered ? 'bg-green-50 text-green-700 border border-green-200' : 'bg-neutral-50 text-neutral-600 border border-neutral-200'}`}>
              {debug.patternDetection.reason}
            </div>
          </div>
        </section>
      )}

      {debug?.stageTransition && (
        <section>
          <div className="font-semibold mb-2">Stage Transition</div>
          <div className="border rounded-lg p-3 text-xs space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className={`px-2 py-0.5 rounded-full font-medium ${STAGE_CLASSES[debug.stageTransition.from] ?? 'bg-neutral-100'}`}>
                {debug.stageTransition.from}
              </span>
              <span className="text-neutral-400">-{'>'}</span>
              <span className={`px-2 py-0.5 rounded-full font-medium ${STAGE_CLASSES[debug.stageTransition.to] ?? 'bg-neutral-100'}`}>
                {debug.stageTransition.to}
              </span>
            </div>
            <div className="text-neutral-500 break-words">Reason: <span className="font-mono">{debug.stageTransition.reason}</span></div>
          </div>
        </section>
      )}

      <section>
        <div className="font-semibold mb-2">Topic Tracker</div>
        <div className="space-y-2">
          {topicRows.map((topic) => (
            <div key={topic.id} className="border rounded-lg p-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium truncate">{topic.id}</span>
                <span className={`px-2 py-0.5 rounded text-xs shrink-0 ${TOPIC_STATUS_CLASSES[topic.status] ?? 'bg-neutral-100 text-neutral-500'}`}>
                  {topic.status}
                </span>
              </div>
              <div className="text-xs text-neutral-500 mt-1">Pains: {topic.extractedPains.join(', ') || 'None'}</div>
              <div className="text-xs text-neutral-500 mt-1">Hook painted: {topic.hookPainted ? 'Yes' : 'No'}</div>
              {topic.userSaid && <div className="text-xs mt-1 line-clamp-2">{topic.userSaid}</div>}
            </div>
          ))}
        </div>
      </section>

      <section>
        <div className="font-semibold mb-2">Pain Map</div>
        <div className="grid grid-cols-1 gap-1.5 max-h-56 overflow-y-auto pr-1">
          {painRows.map((pain) => (
            <div key={pain.code} className="border rounded-md px-2 py-1.5 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${PAIN_STATUS_CLASSES[pain.status] ?? 'bg-neutral-300'}`} />
                <span className="text-xs font-mono">{pain.code}</span>
              </div>
              <div className="text-[11px] text-neutral-500 shrink-0">
                H:{pain.hookPainted ? 'Y' : 'N'} S:{pain.solutionShown ? 'Y' : 'N'}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section>
        <div className="font-semibold mb-2">Extraction</div>
        <div className="text-xs text-neutral-600 space-y-1">
          <div>Intent: {debug?.extraction?.intent ?? 'N/A'}</div>
          <div>Sentiment: {debug?.extraction?.sentiment ?? 'N/A'}</div>
          <div>Relevance: {debug?.extraction?.topicRelevance ?? 'N/A'}</div>
          <div>Pains: {debug?.extraction?.painCodes?.join(', ') || 'None'}</div>
        </div>
      </section>

      <section>
        <div className="font-semibold mb-2">Facts Collected</div>
        <pre className="text-[11px] bg-neutral-50 border rounded p-2 overflow-x-auto whitespace-pre-wrap break-words">
          {JSON.stringify(debug?.facts ?? {}, null, 2)}
        </pre>
      </section>

      <section>
        <div className="font-semibold mb-2">Timings</div>
        <div className="text-xs text-neutral-600 space-y-1">
          <div>Extract: {debug?.timings?.extractMs ?? 0}ms</div>
          <div>Generate: {debug?.timings?.generateMs ?? 0}ms</div>
          <div>Total: {debug?.timings?.totalMs ?? 0}ms</div>
        </div>
      </section>

      <section>
        <div className="font-semibold mb-2">Turn Log</div>
        <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
          {(debug?.turnLogs ?? []).slice().reverse().map((log) => (
            <details key={log.id} className="border rounded-md p-2">
              <summary className="cursor-pointer text-xs font-medium">
                Turn {log.turn}: {log.stageBefore} {'->'} {log.stageAfter}
              </summary>
              <div className="text-xs text-neutral-600 mt-2 space-y-1">
                <div>Changed pains: {log.changedPainCodes.join(', ') || 'None'}</div>
                <div>Changed topics: {log.changedTopics.join(', ') || 'None'}</div>
                <div>Intent: {log.extraction.intent}</div>
                <div>Pains extracted: {log.extraction.painCodes.join(', ') || 'None'}</div>
                <div>Timings: {log.timings.totalMs}ms total</div>
              </div>
            </details>
          ))}
        </div>
      </section>
    </div>
  );
}

export default function FactFinderTestPage() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isTyping, setIsTyping] = useState(false);
  const [conversationId, setConversationId] = useState<string | undefined>();
  const [debug, setDebug] = useState<DebugPayload | null>(null);
  const [chips, setChips] = useState<DebugChip[]>([]);
  const [suggestionMode, setSuggestionMode] = useState<'single' | 'multi' | 'none' | 'assistive'>('single');
  const [debugOpen, setDebugOpen] = useState(false);
  const [appIntent, setAppIntent] = useState<AppIntent | null>(null);
  const [phoneInput, setPhoneInput] = useState('');
  const [otpInput, setOtpInput] = useState('');
  const [otpPhone, setOtpPhone] = useState('');
  const [otpFlow, setOtpFlow] = useState<'signup' | 'login'>('signup');
  const [otpLoading, setOtpLoading] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const suggestionLabels = useMemo(() => chips.map((chip) => chip.label), [chips]);
  const suggestionPainCodes = useMemo(() => chips.map((chip) => chip.painCodes[0] ?? ''), [chips]);
  const chipMap = useMemo(() => {
    const map = new Map<string, DebugChip>();
    chips.forEach((chip) => map.set(chip.label, chip));
    return map;
  }, [chips]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isTyping]);

  const callApi = useCallback(async (
    userText: string,
    selectedChips: Array<{ label: string; painCodes: string[] }> = [],
  ) => {
    const response = await fetch('/api/fact-finder-test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: userText,
        conversationId,
        selectedChips,
      }),
    });
    if (!response.ok) {
      throw new Error(`API error: ${response.status}`);
    }
    return response.json();
  }, [conversationId]);

  const handleSendOtp = useCallback(async (phone: string) => {
    if (!phone || !conversationId) return;
    setOtpLoading(true);
    try {
      const res = await fetch('/api/fact-finder-test/send-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: phone, conversationId }),
      });
      const data = await res.json();
      if (data.success) {
        setOtpPhone(data.phone);
        setOtpFlow(data.flow || 'signup');
        setAppIntent({ type: 'otp_required', phone: data.phone, message: data.message });
        const sysMsg: ChatMessage = {
          id: `sys_${Date.now()}`,
          role: 'assistant',
          content: `Verification code sent to ***-***-${data.phone.slice(-4)}. Enter it below.`,
          timestamp: new Date().toISOString(),
        };
        setMessages((prev) => [...prev, sysMsg]);
      } else {
        const errMsg: ChatMessage = {
          id: `err_${Date.now()}`,
          role: 'assistant',
          content: data.error || 'Failed to send verification code. Please try again.',
          timestamp: new Date().toISOString(),
        };
        setMessages((prev) => [...prev, errMsg]);
      }
    } catch {
      const errMsg: ChatMessage = {
        id: `err_${Date.now()}`,
        role: 'assistant',
        content: 'Something went wrong sending the code. Please try again.',
        timestamp: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, errMsg]);
    } finally {
      setOtpLoading(false);
    }
  }, [conversationId]);

  const handleVerifyOtp = useCallback(async () => {
    if (!otpInput || !otpPhone || !conversationId) return;
    setOtpLoading(true);
    try {
      const res = await fetch('/api/fact-finder-test/verify-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phoneNumber: otpPhone,
          otp: otpInput,
          flow: otpFlow,
          conversationId,
        }),
      });
      const data = await res.json();
      if (data.success && data.intent) {
        setAppIntent(data.intent);
        const sysMsg: ChatMessage = {
          id: `sys_${Date.now()}`,
          role: 'assistant',
          content: data.intent.message || 'Phone verified! Your dashboard is ready.',
          timestamp: new Date().toISOString(),
        };
        setMessages((prev) => [...prev, sysMsg]);
      } else {
        const errMsg: ChatMessage = {
          id: `err_${Date.now()}`,
          role: 'assistant',
          content: data.error || 'Invalid code. Please try again.',
          timestamp: new Date().toISOString(),
        };
        setMessages((prev) => [...prev, errMsg]);
      }
    } catch {
      const errMsg: ChatMessage = {
        id: `err_${Date.now()}`,
        role: 'assistant',
        content: 'Something went wrong verifying the code. Please try again.',
        timestamp: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, errMsg]);
    } finally {
      setOtpLoading(false);
      setOtpInput('');
    }
  }, [otpInput, otpPhone, otpFlow, conversationId]);

  const handleSend = useCallback(async (content: string) => {
    const userMsg: ChatMessage = {
      id: `msg_${Date.now()}`,
      role: 'user',
      content,
      timestamp: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, userMsg]);
    setIsTyping(true);
    setChips([]);

    try {
      const data = await callApi(content, []);
      if (data.conversationId && !conversationId) setConversationId(data.conversationId);

      const assistantMsg: ChatMessage = {
        id: data.messageId ?? `msg_${Date.now()}`,
        role: 'assistant',
        content: data.content,
        timestamp: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, assistantMsg]);
      setDebug(data.debug ?? null);
      setChips(Array.isArray(data.chips) ? data.chips : []);
      setSuggestionMode(data.suggestionMode ?? 'single');
      if (data.intent) {
        if (data.intent.type === 'otp_required' && data.intent.phone) {
          handleSendOtp(data.intent.phone);
        } else {
          setAppIntent(data.intent);
        }
      }
    } catch (error) {
      console.error('[FactFinderTest] send error', error);
      setMessages((prev) => [
        ...prev,
        {
          id: `err_${Date.now()}`,
          role: 'assistant',
          content: 'I ran into an error. Please try again.',
          timestamp: new Date().toISOString(),
        },
      ]);
    } finally {
      setIsTyping(false);
    }
  }, [callApi, conversationId, handleSendOtp]);

  const handleSingleChipSelect = useCallback(async (label: string) => {
    const selected = chipMap.get(label);
    const selectedChips = selected ? [{ label: selected.label, painCodes: selected.painCodes }] : [];
    const userMsg: ChatMessage = {
      id: `msg_${Date.now()}`,
      role: 'user',
      content: label,
      timestamp: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, userMsg]);
    setIsTyping(true);
    setChips([]);

    try {
      const data = await callApi(label, selectedChips);
      const assistantMsg: ChatMessage = {
        id: data.messageId ?? `msg_${Date.now()}`,
        role: 'assistant',
        content: data.content,
        timestamp: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, assistantMsg]);
      setDebug(data.debug ?? null);
      setChips(Array.isArray(data.chips) ? data.chips : []);
      setSuggestionMode(data.suggestionMode ?? 'single');
      if (data.intent) {
        if (data.intent.type === 'otp_required' && data.intent.phone) {
          handleSendOtp(data.intent.phone);
        } else {
          setAppIntent(data.intent);
        }
      }
    } catch (error) {
      console.error('[FactFinderTest] single chip error', error);
    } finally {
      setIsTyping(false);
    }
  }, [callApi, chipMap, handleSendOtp]);

  const handleMultiChipSubmit = useCallback(async (selected: { labels: string[]; painCodes: string[] }) => {
    const selectedChips = selected.labels
      .map((label) => chipMap.get(label))
      .filter(Boolean)
      .map((chip) => ({ label: chip!.label, painCodes: chip!.painCodes }));
    const text = selected.labels.join(', ');
    const userMsg: ChatMessage = {
      id: `msg_${Date.now()}`,
      role: 'user',
      content: text,
      timestamp: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, userMsg]);
    setIsTyping(true);
    setChips([]);

    try {
      const data = await callApi(text, selectedChips);
      const assistantMsg: ChatMessage = {
        id: data.messageId ?? `msg_${Date.now()}`,
        role: 'assistant',
        content: data.content,
        timestamp: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, assistantMsg]);
      setDebug(data.debug ?? null);
      setChips(Array.isArray(data.chips) ? data.chips : []);
      setSuggestionMode(data.suggestionMode ?? 'single');
      if (data.intent) {
        if (data.intent.type === 'otp_required' && data.intent.phone) {
          handleSendOtp(data.intent.phone);
        } else {
          setAppIntent(data.intent);
        }
      }
    } catch (error) {
      console.error('[FactFinderTest] multi chip error', error);
    } finally {
      setIsTyping(false);
    }
  }, [callApi, chipMap, handleSendOtp]);

  const topicRows = useMemo(() => Object.values(debug?.topics ?? {}), [debug?.topics]);
  const painRows = useMemo(() => Object.values(debug?.pains ?? {}), [debug?.pains]);

  return (
    <div className="h-[100dvh] flex flex-col lg:flex-row lg:p-4 lg:gap-4">
      {/* Chat panel — full screen on mobile */}
      <div className="flex-1 min-h-0 lg:flex-[3] bg-white lg:border lg:border-neutral-200 lg:rounded-2xl overflow-hidden flex flex-col">
        <div className="px-3 sm:px-4 py-2.5 sm:py-3 border-b border-neutral-200 flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-[#FF8C42] to-[#FF6B1A] flex items-center justify-center shrink-0">
            <Sparkles className="w-4 h-4 text-white" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold truncate">Fact Finder Test</div>
            <div className="text-[11px] sm:text-xs text-neutral-500 truncate">Deterministic state + debug visibility</div>
          </div>
          {/* Mobile-only stage badge in header */}
          {debug?.stage && (
            <span className={`lg:hidden px-2 py-0.5 rounded-full text-[10px] font-medium shrink-0 ${STAGE_CLASSES[debug.stage] ?? 'bg-neutral-100 text-neutral-600'}`}>
              {debug.stage}
            </span>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-3 sm:p-4 space-y-3 sm:space-y-4">
          {messages.length === 0 && (
            <div className="text-sm text-neutral-500 px-1">
              Start a conversation to inspect real-time stage, topic, pain, and extraction state.
            </div>
          )}
          {messages.map((msg) => (
            <MessageBubble key={msg.id} message={msg} />
          ))}
          {isTyping && <TypingIndicator />}

          {!isTyping && suggestionLabels.length > 0 && suggestionMode !== 'none' && (
            <SuggestionChips
              suggestions={suggestionLabels}
              painCodes={suggestionMode === 'multi' ? suggestionPainCodes : undefined}
              mode={suggestionMode === 'multi' ? 'multi' : 'single'}
              onSelect={handleSingleChipSelect}
              onSubmitMulti={handleMultiChipSubmit}
              disabled={isTyping}
            />
          )}

          {appIntent?.type === 'phone_required' && (
            <div className="mx-1 rounded-xl border border-blue-200 bg-gradient-to-r from-blue-50 to-indigo-50 p-4 shadow-sm">
              <p className="text-sm font-medium text-blue-800 mb-3">{appIntent.message}</p>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (phoneInput.trim()) handleSendOtp(phoneInput.trim());
                }}
                className="flex gap-2"
              >
                <input
                  type="tel"
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  placeholder="(555) 123-4567"
                  className="flex-1 rounded-lg border border-blue-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  disabled={otpLoading}
                />
                <button
                  type="submit"
                  disabled={otpLoading || !phoneInput.trim()}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-blue-700 active:bg-blue-800 transition-colors disabled:opacity-50"
                >
                  {otpLoading ? 'Sending...' : 'Send Code'}
                </button>
              </form>
            </div>
          )}

          {appIntent?.type === 'otp_required' && (
            <div className="mx-1 rounded-xl border border-amber-200 bg-gradient-to-r from-amber-50 to-yellow-50 p-4 shadow-sm">
              <p className="text-sm font-medium text-amber-800 mb-3">
                Enter the 6-digit code sent to ***-***-{otpPhone.slice(-4)}
              </p>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleVerifyOtp();
                }}
                className="flex gap-2"
              >
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={otpInput}
                  onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, ''))}
                  placeholder="123456"
                  className="w-32 rounded-lg border border-amber-300 px-3 py-2 text-sm text-center font-mono tracking-widest focus:outline-none focus:ring-2 focus:ring-amber-500"
                  disabled={otpLoading}
                  autoFocus
                />
                <button
                  type="submit"
                  disabled={otpLoading || otpInput.length < 4}
                  className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-amber-700 active:bg-amber-800 transition-colors disabled:opacity-50"
                >
                  {otpLoading ? 'Verifying...' : 'Verify'}
                </button>
              </form>
            </div>
          )}

          {appIntent?.type === 'login_redirect' && (
            <div className="mx-1 rounded-xl border border-green-200 bg-gradient-to-r from-green-50 to-emerald-50 p-4 shadow-sm">
              <p className="text-sm font-medium text-green-800 mb-3">
                {(appIntent as LoginIntent).message}
              </p>
              <a
                href={(appIntent as LoginIntent).url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 rounded-lg bg-green-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-green-700 active:bg-green-800 transition-colors"
              >
                Log in to Salon Dashboard
                <ExternalLink className="w-4 h-4" />
              </a>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        <ChatInput onSend={handleSend} disabled={isTyping} />
      </div>

      {/* Mobile floating debug toggle */}
      <button
        onClick={() => setDebugOpen(true)}
        className="lg:hidden fixed bottom-[env(safe-area-inset-bottom,0px)] right-3 mb-[140px] z-40 w-12 h-12 rounded-full bg-neutral-800 text-white shadow-lg flex items-center justify-center active:scale-95 transition-transform"
        aria-label="Open debug panel"
      >
        <Bug className="w-5 h-5" />
        {debug?.stage && (
          <span className="absolute -top-1 -right-1 w-3 h-3 rounded-full bg-green-500 border-2 border-white" />
        )}
      </button>

      {/* Mobile debug drawer (bottom sheet) */}
      {debugOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex flex-col">
          <div
            className="flex-shrink-0 bg-black/40 backdrop-blur-sm animate-in fade-in duration-200"
            style={{ height: '8vh' }}
            onClick={() => setDebugOpen(false)}
          />
          <div className="flex-1 min-h-0 bg-white rounded-t-2xl shadow-2xl flex flex-col animate-in slide-in-from-bottom duration-300">
            <div className="flex items-center justify-between px-4 py-3 border-b border-neutral-200 shrink-0">
              <div className="flex items-center gap-2">
                <Bug className="w-4 h-4 text-neutral-500" />
                <span className="text-sm font-semibold">Debug Panel</span>
                {debug?.stage && (
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-medium ${STAGE_CLASSES[debug.stage] ?? 'bg-neutral-100 text-neutral-600'}`}>
                    {debug.stage}
                  </span>
                )}
              </div>
              <button
                onClick={() => setDebugOpen(false)}
                className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-neutral-100 active:bg-neutral-200 transition-colors"
                aria-label="Close debug panel"
              >
                <X className="w-5 h-5 text-neutral-500" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 overscroll-contain">
              <DebugPanelContent debug={debug} topicRows={topicRows} painRows={painRows} />
            </div>
          </div>
        </div>
      )}

      {/* Desktop debug sidebar */}
      <div className="hidden lg:flex lg:flex-[2] bg-white border border-neutral-200 rounded-2xl overflow-hidden flex-col">
        <div className="px-4 py-3 border-b border-neutral-200">
          <div className="text-sm font-semibold">Debug Panel</div>
          <div className="text-xs text-neutral-500">Full state map per turn</div>
        </div>
        <div className="flex-1 overflow-y-auto p-4">
          <DebugPanelContent debug={debug} topicRows={topicRows} painRows={painRows} />
        </div>
      </div>
    </div>
  );
}
