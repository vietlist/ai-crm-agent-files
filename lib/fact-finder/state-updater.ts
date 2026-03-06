import { DISCOVERY_PHASE_DEFS, DISCOVERY_PHASE_ORDER } from './static-data';
import type {
  ConversationState,
  DiscoveryTopicId,
  ExtractionResult,
  FactFinderStage,
  PatternDetectionInfo,
  StageTransition,
} from './types';

interface TurnUpdateInput {
  state: ConversationState;
  extraction: ExtractionResult;
  userMessage: string;
  selectedChips?: Array<{ label: string; painCodes: string[] }>;
}

export interface TurnUpdateResult {
  state: ConversationState;
  changedPainCodes: string[];
  changedTopics: DiscoveryTopicId[];
  stageTransition: StageTransition | null;
  patternDetection: PatternDetectionInfo | null;
}

const SKIP_PATTERNS = /\b(none|nothing|no issue|not an issue|not really|all good)\b/i;

/**
 * Infer pains from a product inquiry by matching topic keywords across
 * ALL discovery topics (not just the active one). Checks the active topic
 * first, then falls back to any undiscovered/active topic whose keywords match.
 * Returns pain codes with implied confidence (detected, not confirmed).
 */
function inferPainsFromProductInquiry(
  userMessage: string,
  _activeTopicId: DiscoveryTopicId,
  state: ConversationState,
): string[] {
  const lowerMsg = userMessage.toLowerCase();

  const confirmedCodes = new Set(
    Object.values(state.pains)
      .filter((p) => p.status === 'confirmed')
      .map((p) => p.code),
  );

  const eligibleTopics = DISCOVERY_PHASE_ORDER.filter((id) => {
    const status = state.topics[id].status;
    return status === 'active' || status === 'undiscovered';
  });

  // Check active topic first, then undiscovered topics
  const sorted = [...eligibleTopics].sort((a, b) => {
    const aActive = state.topics[a].status === 'active' ? 0 : 1;
    const bActive = state.topics[b].status === 'active' ? 0 : 1;
    return aActive - bActive;
  });

  for (const topicId of sorted) {
    const def = DISCOVERY_PHASE_DEFS[topicId as keyof typeof DISCOVERY_PHASE_DEFS];
    if (!def) continue;
    const topicKeywords: string[] = (def as any).topicKeywords ?? [];
    if (!topicKeywords.some((kw: string) => lowerMsg.includes(kw))) continue;

    const inferred = ((def as any).relatedPainCodes ?? [])
      .filter((code: string) => !confirmedCodes.has(code) && state.pains[code])
      .slice(0, 2);

    if (inferred.length > 0) return inferred;
  }

  return [];
}

function isConfirmationOrAcceptance(intent: ExtractionResult['intent']): boolean {
  return intent === 'confirmation' || intent === 'acceptance';
}

function countTurnsInStage(state: ConversationState): number {
  const logs = state.turnLogs;
  let count = 0;
  for (let i = logs.length - 1; i >= 0; i--) {
    if (logs[i].stageAfter === state.session.stage) {
      count++;
    } else {
      break;
    }
  }
  return count;
}

function nextStageAfter(current: FactFinderStage): FactFinderStage {
  if (current === 'PAIN_SUMMARY') return 'VALUE_MODE';
  if (current === 'VALUE_MODE') return 'HOOK_MODE';
  if (current === 'HOOK_MODE') return 'TRIAL_INVITE';
  if (current === 'TRIAL_INVITE') return 'NURTURE';
  return current;
}

function previousStageFor(current: FactFinderStage): FactFinderStage | null {
  if (current === 'VALUE_MODE') return 'PAIN_SUMMARY';
  if (current === 'HOOK_MODE') return 'VALUE_MODE';
  if (current === 'TRIAL_INVITE') return 'VALUE_MODE';
  return null;
}

/**
 * Walk backwards through turnLogs to find the stage the user was in
 * right before the first NURTURE turn in the current NURTURE streak.
 */
function getPreNurtureStage(state: ConversationState): FactFinderStage | null {
  for (let i = state.turnLogs.length - 1; i >= 0; i--) {
    if (state.turnLogs[i].stageBefore !== 'NURTURE') {
      return state.turnLogs[i].stageBefore;
    }
  }
  return null;
}

/**
 * When re-entering from NURTURE, advance to the next logical stage
 * since the pre-NURTURE stage's content was already delivered.
 * Exception: FACTFINDER returns to itself (discovery is iterative).
 */
function nurtureReentryTarget(preNurtureStage: FactFinderStage): FactFinderStage {
  if (preNurtureStage === 'FACTFINDER') return 'FACTFINDER';
  if (preNurtureStage === 'PAIN_SUMMARY') return 'VALUE_MODE';
  if (preNurtureStage === 'VALUE_MODE') return 'HOOK_MODE';
  if (preNurtureStage === 'HOOK_MODE') return 'TRIAL_INVITE';
  if (preNurtureStage === 'TRIAL_INVITE') return 'TRIAL_INVITE';
  return 'FACTFINDER';
}

export function updatePainStatuses(
  state: ConversationState,
  extraction: ExtractionResult,
  selectedChips: Array<{ label: string; painCodes: string[] }> = [],
  activeTopicId: DiscoveryTopicId | null,
): { state: ConversationState; changedPainCodes: string[] } {
  const next = { ...state, pains: { ...state.pains } };
  const changed = new Set<string>();

  const chipCodes = selectedChips.flatMap((chip) => chip.painCodes);
  for (const painCode of chipCodes) {
    const prev = next.pains[painCode];
    if (!prev) continue;
    const updated = {
      ...prev,
      status: 'confirmed' as const,
      source: 'chip' as const,
      fromTopic: activeTopicId ?? prev.fromTopic,
      confidence: Math.max(prev.confidence, 0.95),
    };
    next.pains[painCode] = updated;
    if (JSON.stringify(prev) !== JSON.stringify(updated)) changed.add(painCode);
  }

  for (const painCode of extraction.painCodes) {
    const prev = next.pains[painCode];
    if (!prev) continue;
    const confidence = extraction.confidenceByPain?.[painCode] ?? 0.5;
    const isConfirmed = confidence >= 0.85 || chipCodes.includes(painCode);
    const updated = {
      ...prev,
      status: isConfirmed ? ('confirmed' as const) : (prev.status === 'undetected' ? 'detected' : prev.status),
      source: isConfirmed ? prev.source ?? 'freetext' : prev.source ?? 'freetext',
      fromTopic: activeTopicId ?? prev.fromTopic,
      confidence: Math.max(prev.confidence, confidence),
    };
    next.pains[painCode] = updated;
    if (JSON.stringify(prev) !== JSON.stringify(updated)) changed.add(painCode);
  }

  return { state: next, changedPainCodes: Array.from(changed) };
}

export function updateFacts(state: ConversationState, extraction: ExtractionResult): ConversationState {
  const nextFacts = { ...state.facts, additionalFacts: { ...state.facts.additionalFacts } };
  for (const [key, value] of Object.entries(extraction.facts)) {
    const normalized = typeof value === 'string' ? value.trim() : '';
    if (!normalized) continue;
    if (key === 'salonName') nextFacts.salonName = normalized;
    else if (key === 'staffCount') nextFacts.staffCount = Number.parseInt(normalized, 10) || nextFacts.staffCount;
    else if (key === 'bookingChannels') nextFacts.bookingChannels = normalized;
    else if (key === 'topServices') nextFacts.topServices = normalized;
    else if (key === 'automationPriority') nextFacts.automationPriority = normalized;
    else if (key === 'depositPolicy') nextFacts.depositPolicy = normalized;
    else if (key === 'noShowFrequency') nextFacts.noShowFrequency = normalized;
    else if (key === 'languageIssues') nextFacts.languageIssues = normalized;
    else nextFacts.additionalFacts[key] = normalized;
  }
  return { ...state, facts: nextFacts };
}

const MIN_PAINS_TO_CLOSE_TOPIC = 2;
const MAX_TURNS_PER_TOPIC = 3;

export function updateTopicStatus(
  state: ConversationState,
  extraction: ExtractionResult,
  userMessage: string,
  allTurnPainCodes: string[] = [],
): { state: ConversationState; changedTopics: DiscoveryTopicId[] } {
  const activeTopicId = DISCOVERY_PHASE_ORDER.find((topicId) => state.topics[topicId].status === 'active') ?? null;
  if (!activeTopicId) return { state, changedTopics: [] };

  const activeTopic = state.topics[activeTopicId];
  const mergedPains = Array.from(new Set([
    ...activeTopic.extractedPains,
    ...extraction.painCodes,
    ...allTurnPainCodes,
  ]));

  const shouldSkip = SKIP_PATTERNS.test(userMessage);
  const onTopic = extraction.topicRelevance !== 'unrelated';
  const isAnswerLike =
    extraction.intent === 'answer' ||
    isConfirmationOrAcceptance(extraction.intent) ||
    (extraction.intent === 'product_inquiry' && onTopic);
  const hasEnoughDepth = mergedPains.length >= MIN_PAINS_TO_CLOSE_TOPIC;
  const hasMultipleTurns = !!activeTopic.userSaid && mergedPains.length >= 1;

  const nextTurnsActive = (activeTopic.turnsActive ?? 0) + (onTopic ? 1 : 0);
  const reachedTurnCap = nextTurnsActive >= MAX_TURNS_PER_TOPIC;

  const canCloseTopic = shouldSkip
    || reachedTurnCap
    || (isAnswerLike && onTopic && (hasEnoughDepth || hasMultipleTurns));

  if (!canCloseTopic) {
    const updatedTopic = {
      ...activeTopic,
      extractedPains: mergedPains,
      turnsActive: nextTurnsActive,
      userSaid: activeTopic.userSaid
        ? `${activeTopic.userSaid}\n${userMessage.trim()}`
        : userMessage.trim(),
      turnTouched: state.session.turnCount + 1,
    };
    const nextState = {
      ...state,
      topics: { ...state.topics, [activeTopicId]: updatedTopic },
    };
    return { state: nextState, changedTopics: [] };
  }

  const nextStatus = shouldSkip ? 'skipped' : 'discovered';
  const updatedTopic = {
    ...activeTopic,
    status: nextStatus,
    turnsActive: nextTurnsActive,
    userSaid: activeTopic.userSaid
      ? `${activeTopic.userSaid}\n${userMessage.trim()}`
      : userMessage.trim(),
    extractedPains: mergedPains,
    turnTouched: state.session.turnCount + 1,
  };

  const nextState = {
    ...state,
    topics: {
      ...state.topics,
      [activeTopicId]: updatedTopic,
    },
  };
  return { state: nextState, changedTopics: [activeTopicId] };
}

export function advanceTopic(state: ConversationState): ConversationState {
  const activeTopicId = DISCOVERY_PHASE_ORDER.find((topicId) => state.topics[topicId].status === 'active');
  let topics = { ...state.topics };

  if (activeTopicId && topics[activeTopicId].status === 'active') {
    topics = {
      ...topics,
      [activeTopicId]: {
        ...topics[activeTopicId],
        status: 'discovered',
      },
    };
  }

  const nextUndiscovered = DISCOVERY_PHASE_ORDER.find((topicId) => topics[topicId].status === 'undiscovered');
  if (nextUndiscovered) {
    topics = {
      ...topics,
      [nextUndiscovered]: {
        ...topics[nextUndiscovered],
        status: 'active',
      },
    };
  }

  return {
    ...state,
    topics,
  };
}

const MIN_TOPICS_FOR_EARLY_EXIT = 2;
const MIN_PAINS_FOR_EARLY_EXIT = 3;
const MIN_OVERLAP_PER_TOPIC = 2;
const MAX_FACTFINDER_TURNS = 8;
const PI_SOFT_THRESHOLD = 3;
const PI_HARD_THRESHOLD = 5;

/**
 * Counts product inquiries across the whole conversation (not just consecutive).
 * PIs with inferred pains still count — the user is asking about features,
 * regardless of whether we inferred underlying pains.
 */
export function countTotalProductInquiries(state: ConversationState): number {
  return state.turnLogs.filter((log) => log.extraction.intent === 'product_inquiry').length;
}

/**
 * Counts consecutive product inquiries from the end of turnLogs (for prompt soft nudge).
 * Includes PIs with inferred pains — only non-PI intents break the streak.
 */
export function countConsecutiveProductInquiries(state: ConversationState): number {
  let count = 0;
  for (let i = state.turnLogs.length - 1; i >= 0; i--) {
    if (state.turnLogs[i].extraction.intent === 'product_inquiry') {
      count++;
    } else {
      break;
    }
  }
  return count;
}

export function detectPainPattern(state: ConversationState): PatternDetectionInfo {
  const confirmedCodes = new Set(
    Object.values(state.pains)
      .filter((p) => p.status === 'confirmed')
      .map((p) => p.code),
  );

  const coveredTopicIds = DISCOVERY_PHASE_ORDER.filter((topicId) => {
    const s = state.topics[topicId].status;
    return s === 'discovered' || s === 'skipped';
  });

  const remainingTopicIds = DISCOVERY_PHASE_ORDER.filter(
    (topicId) => state.topics[topicId].status === 'undiscovered',
  );

  const preCoveredTopicIds = remainingTopicIds.filter((topicId) => {
    const related = DISCOVERY_PHASE_DEFS[topicId as keyof typeof DISCOVERY_PHASE_DEFS]?.relatedPainCodes ?? [];
    const overlapCount = related.filter((code) => confirmedCodes.has(code)).length;
    return overlapCount >= MIN_OVERLAP_PER_TOPIC;
  });

  const hasEnoughTopics = coveredTopicIds.length >= MIN_TOPICS_FOR_EARLY_EXIT;
  const hasEnoughPains = confirmedCodes.size >= MIN_PAINS_FOR_EARLY_EXIT;
  const mostRemainingPreCovered =
    remainingTopicIds.length === 0 ||
    preCoveredTopicIds.length >= Math.ceil(remainingTopicIds.length * 0.5);

  const patternTriggered = hasEnoughTopics && hasEnoughPains && mostRemainingPreCovered;

  const factfinderTurns = state.turnLogs.filter(
    (log) => log.stageAfter === 'FACTFINDER',
  ).length;
  const turnEscape = factfinderTurns >= MAX_FACTFINDER_TURNS && confirmedCodes.size >= 2;

  const triggered = patternTriggered || turnEscape;

  let reason = '';
  if (turnEscape && !patternTriggered)
    reason = `Turn escape: ${factfinderTurns} turns in FACTFINDER with ${confirmedCodes.size} confirmed pains`;
  else if (!hasEnoughTopics)
    reason = `Only ${coveredTopicIds.length}/${MIN_TOPICS_FOR_EARLY_EXIT} topics covered`;
  else if (!hasEnoughPains)
    reason = `Only ${confirmedCodes.size}/${MIN_PAINS_FOR_EARLY_EXIT} confirmed pains`;
  else if (!mostRemainingPreCovered)
    reason = `${remainingTopicIds.length - preCoveredTopicIds.length} remaining topic(s) need more confirmed overlaps`;
  else
    reason = 'Enough topics and pains covered — pattern obvious';

  return {
    confirmedPainCount: confirmedCodes.size,
    coveredTopicCount: coveredTopicIds.length,
    totalTopicCount: DISCOVERY_PHASE_ORDER.length,
    remainingTopicIds,
    preCoveredTopicIds,
    earlyTransitionTriggered: triggered,
    reason,
  };
}

export function autoDiscoverPreCoveredTopics(state: ConversationState): ConversationState {
  const confirmedCodes = new Set(
    Object.values(state.pains)
      .filter((p) => p.status === 'confirmed')
      .map((p) => p.code),
  );

  let topics = { ...state.topics };
  for (const topicId of DISCOVERY_PHASE_ORDER) {
    const topic = topics[topicId];
    if (topic.status !== 'undiscovered' && topic.status !== 'active') continue;

    const related = DISCOVERY_PHASE_DEFS[topicId as keyof typeof DISCOVERY_PHASE_DEFS]?.relatedPainCodes ?? [];
    const matchedPains = related.filter((code) => confirmedCodes.has(code));
    if (matchedPains.length > 0) {
      topics = {
        ...topics,
        [topicId]: {
          ...topic,
          status: 'discovered',
          extractedPains: Array.from(new Set([...topic.extractedPains, ...matchedPains])),
          turnTouched: state.session.turnCount,
        },
      };
    }
  }
  return { ...state, topics };
}

function reactivateTopicForResume(state: ConversationState): ConversationState {
  const hasActive = DISCOVERY_PHASE_ORDER.some((id) => state.topics[id].status === 'active');
  if (hasActive) return state;

  const undiscovered = DISCOVERY_PHASE_ORDER.find((id) => state.topics[id].status === 'undiscovered');
  if (undiscovered) {
    return {
      ...state,
      topics: {
        ...state.topics,
        [undiscovered]: { ...state.topics[undiscovered], status: 'active' },
      },
    };
  }

  const leastExplored = [...DISCOVERY_PHASE_ORDER]
    .filter((id) => state.topics[id].status === 'discovered')
    .sort((a, b) => state.topics[a].extractedPains.length - state.topics[b].extractedPains.length)[0];

  if (leastExplored) {
    return {
      ...state,
      topics: {
        ...state.topics,
        [leastExplored]: { ...state.topics[leastExplored], status: 'active' },
      },
    };
  }

  return state;
}

export function checkStageTransition(
  state: ConversationState,
  extraction: ExtractionResult,
): StageTransition | null {
  const currentStage = state.session.stage;

  const coveredTopics = DISCOVERY_PHASE_ORDER.filter((topicId) => {
    const status = state.topics[topicId].status;
    return status === 'discovered' || status === 'skipped';
  }).length;

  if (currentStage === 'COLD_CONTACT') {
    return {
      from: 'COLD_CONTACT',
      to: 'FACTFINDER',
      reason: 'value_engaged',
    };
  }

  if (extraction.intent === 'exit') {
    return {
      from: currentStage,
      to: 'NURTURE',
      reason: 'user_exit',
    };
  }

  if (currentStage === 'FACTFINDER' && extraction.intent === 'product_inquiry') {
    const totalPI = countTotalProductInquiries(state) + 1;
    if (totalPI >= PI_HARD_THRESHOLD) {
      const confirmedCount = Object.values(state.pains).filter(
        (p) => p.status === 'confirmed',
      ).length;
      return {
        from: 'FACTFINDER',
        to: confirmedCount >= 1 ? 'PAIN_SUMMARY' : 'VALUE_MODE',
        reason: 'product_saturation',
      };
    }
  }

  if (extraction.intent === 'product_inquiry') {
    return null;
  }

  const lastTurnIntent = state.turnLogs.length > 0
    ? state.turnLogs[state.turnLogs.length - 1].extraction.intent
    : null;

  if (lastTurnIntent === 'objection' && extraction.intent === 'confirmation' && currentStage !== 'NURTURE') {
    return null;
  }
  // acceptance intent passes through even after objection — the LLM has
  // already determined this is an explicit commitment, not soft agreement.

  if (currentStage === 'FACTFINDER' && coveredTopics >= DISCOVERY_PHASE_ORDER.length) {
    return {
      from: 'FACTFINDER',
      to: 'PAIN_SUMMARY',
      reason: 'all_topics_covered',
    };
  }

  if (currentStage === 'FACTFINDER') {
    const pattern = detectPainPattern(state);
    if (pattern.earlyTransitionTriggered) {
      return {
        from: 'FACTFINDER',
        to: 'PAIN_SUMMARY',
        reason: 'pain_pattern_obvious',
      };
    }
  }

  if (currentStage === 'FACTFINDER' && extraction.intent === 'acceptance') {
    return {
      from: 'FACTFINDER',
      to: 'TRIAL_INVITE',
      reason: 'trial_accepted',
    };
  }

  const isPostDiscoveryDeep =
    currentStage === 'VALUE_MODE' ||
    currentStage === 'HOOK_MODE' ||
    currentStage === 'TRIAL_INVITE';

  if (isPostDiscoveryDeep && extraction.intent === 'answer' && lastTurnIntent !== 'product_inquiry') {
    return {
      from: currentStage,
      to: 'FACTFINDER',
      reason: 'resume_discovery',
    };
  }

  // PAIN_SUMMARY: only regress to FACTFINDER if the user reveals genuinely
  // new pains — not just because they elaborated on what we already captured.
  if (currentStage === 'PAIN_SUMMARY' && extraction.painCodes.length > 0) {
    const hasNewPain = extraction.painCodes.some(
      (code) => state.pains[code]?.status === 'undetected' || state.pains[code]?.status === 'detected',
    );
    if (hasNewPain) {
      return {
        from: currentStage,
        to: 'FACTFINDER',
        reason: 'resume_discovery',
      };
    }
  }

  const isPostDiscoveryAny =
    currentStage === 'PAIN_SUMMARY' ||
    currentStage === 'VALUE_MODE' ||
    currentStage === 'HOOK_MODE' ||
    currentStage === 'TRIAL_INVITE';

  if (isPostDiscoveryAny && extraction.intent === 'question') {
    const prev = previousStageFor(currentStage);
    if (prev) {
      return {
        from: currentStage,
        to: prev,
        reason: 'revisit_stage',
      };
    }
  }

  const turnsInStage = countTurnsInStage(state);

  // Hard acceptance interrupt: if the user explicitly accepts (trial/start/try)
  // from any post-discovery stage, jump directly to TRIAL_INVITE with trial_accepted.
  // This prevents the funnel from forcing more questions when the user already said yes.
  if (
    (currentStage === 'VALUE_MODE' || currentStage === 'HOOK_MODE') &&
    extraction.intent === 'acceptance'
  ) {
    return {
      from: currentStage,
      to: 'TRIAL_INVITE',
      reason: 'trial_accepted',
    };
  }

  if (currentStage === 'PAIN_SUMMARY' && extraction.intent === 'acceptance') {
    return {
      from: 'PAIN_SUMMARY',
      to: 'TRIAL_INVITE',
      reason: 'trial_accepted',
    };
  }

  if (currentStage === 'PAIN_SUMMARY' && extraction.intent === 'confirmation') {
    return {
      from: 'PAIN_SUMMARY',
      to: 'VALUE_MODE',
      reason: 'summary_confirmed',
    };
  }

  if (currentStage === 'VALUE_MODE' && extraction.intent === 'confirmation' && turnsInStage >= 1) {
    return {
      from: 'VALUE_MODE',
      to: 'HOOK_MODE',
      reason: 'value_engaged',
    };
  }

  if (currentStage === 'HOOK_MODE' && extraction.intent === 'confirmation' && turnsInStage >= 3) {
    return {
      from: 'HOOK_MODE',
      to: 'TRIAL_INVITE',
      reason: 'hook_engaged',
    };
  }

  if (currentStage === 'TRIAL_INVITE' && extraction.intent === 'acceptance') {
    return {
      from: 'TRIAL_INVITE',
      to: 'TRIAL_INVITE',
      reason: 'trial_accepted',
    };
  }

  if (currentStage === 'NURTURE' && extraction.intent === 'acceptance') {
    return {
      from: 'NURTURE',
      to: 'TRIAL_INVITE',
      reason: 'trial_accepted',
    };
  }

  if (
    currentStage === 'NURTURE' &&
    (extraction.intent === 'confirmation' || extraction.intent === 'answer' || extraction.intent === 'question')
  ) {
    const preNurture = getPreNurtureStage(state);
    const target = nurtureReentryTarget(preNurture ?? 'FACTFINDER');
    return {
      from: 'NURTURE',
      to: target,
      reason: 'nurture_reentry',
    };
  }

  if (extraction.intent === 'objection') {
    return {
      from: currentStage,
      to: currentStage,
      reason: 'objection_detected',
    };
  }

  if (turnsInStage >= 5) {
    const next = nextStageAfter(currentStage);
    if (next !== currentStage) {
      return {
        from: currentStage,
        to: next,
        reason: 'value_engaged',
      };
    }
  }

  return null;
}

/**
 * If the newly activated topic has at least half of its relatedPainCodes
 * already confirmed from earlier topics, auto-discover it and activate the
 * next undiscovered one. Prevents asking redundant questions about concepts
 * that are substantially covered.
 * Runs up to 3 iterations to skip consecutive pre-covered topics.
 */
function autoSkipPreCoveredActiveTopic(state: ConversationState): ConversationState {
  const confirmedCodes = new Set(
    Object.values(state.pains)
      .filter((p) => p.status === 'confirmed')
      .map((p) => p.code),
  );

  for (let i = 0; i < 3; i++) {
    const activeId = DISCOVERY_PHASE_ORDER.find((id) => state.topics[id].status === 'active');
    if (!activeId) break;

    const def = DISCOVERY_PHASE_DEFS[activeId as keyof typeof DISCOVERY_PHASE_DEFS];
    const related = def?.relatedPainCodes ?? [];
    if (related.length === 0) break;

    const matchedCount = related.filter((code) => confirmedCodes.has(code)).length;
    const coverageThreshold = Math.ceil(related.length / 2);
    const isSubstantiallyCovered = matchedCount >= coverageThreshold;
    if (!isSubstantiallyCovered) break;

    state = {
      ...state,
      topics: {
        ...state.topics,
        [activeId]: {
          ...state.topics[activeId],
          status: 'discovered',
          extractedPains: Array.from(new Set([
            ...state.topics[activeId].extractedPains,
            ...related.filter((code) => confirmedCodes.has(code)),
          ])),
          turnTouched: state.session.turnCount,
        },
      },
    };

    const nextUndiscovered = DISCOVERY_PHASE_ORDER.find((id) => state.topics[id].status === 'undiscovered');
    if (nextUndiscovered) {
      state = {
        ...state,
        topics: {
          ...state.topics,
          [nextUndiscovered]: {
            ...state.topics[nextUndiscovered],
            status: 'active',
          },
        },
      };
    }
  }

  return state;
}

export function applyTurnUpdate(input: TurnUpdateInput): TurnUpdateResult {
  const startedWithActive = DISCOVERY_PHASE_ORDER.find(
    (topicId) => input.state.topics[topicId].status === 'active',
  ) ?? null;

  let state = { ...input.state };

  if (state.session.stage === 'COLD_CONTACT' && !startedWithActive) {
    const firstTopic = DISCOVERY_PHASE_ORDER[0];
    state = {
      ...state,
      topics: {
        ...state.topics,
        [firstTopic]: {
          ...state.topics[firstTopic],
          status: 'active',
        },
      },
    };
  }

  // Infer implied pains from product inquiries by matching topic keywords
  // across ALL undiscovered/active topics (not just the active one).
  // Works in FACTFINDER and VALUE_MODE — users asking about features
  // reveal what problems they're trying to solve.
  let extraction = input.extraction;
  const inferStages: FactFinderStage[] = ['FACTFINDER', 'VALUE_MODE'];
  if (
    extraction.intent === 'product_inquiry' &&
    inferStages.includes(state.session.stage)
  ) {
    const activeForInference = DISCOVERY_PHASE_ORDER.find(
      (id) => state.topics[id].status === 'active',
    ) ?? DISCOVERY_PHASE_ORDER[0];
    const impliedPains = inferPainsFromProductInquiry(input.userMessage, activeForInference, state);
    if (impliedPains.length > 0) {
      extraction = {
        ...extraction,
        painCodes: Array.from(new Set([...extraction.painCodes, ...impliedPains])),
        confidenceByPain: {
          ...extraction.confidenceByPain,
          ...Object.fromEntries(impliedPains.map((code) => [code, 0.55])),
        },
      };
    }
  }

  const painUpdate = updatePainStatuses(state, extraction, input.selectedChips, startedWithActive);
  state = painUpdate.state;
  state = updateFacts(state, extraction);

  const chipPainCodes = (input.selectedChips ?? []).flatMap((chip) => chip.painCodes);
  const allTurnPainCodes = Array.from(new Set([...chipPainCodes, ...extraction.painCodes]));
  const topicUpdate = updateTopicStatus(state, extraction, input.userMessage, allTurnPainCodes);
  state = topicUpdate.state;

  if (!DISCOVERY_PHASE_ORDER.some((topicId) => state.topics[topicId].status === 'active')) {
    const nextTopic = DISCOVERY_PHASE_ORDER.find((topicId) => state.topics[topicId].status === 'undiscovered');
    if (nextTopic) {
      state = {
        ...state,
        topics: {
          ...state.topics,
          [nextTopic]: {
            ...state.topics[nextTopic],
            status: 'active',
          },
        },
      };
    }
  }

  const visibilityDetected = extraction.visibilityTopicDetected;
  if (
    visibilityDetected &&
    state.session.stage === 'FACTFINDER' &&
    state.topics['ONLINE_VISIBILITY']?.status !== 'active' &&
    state.topics['ONLINE_VISIBILITY']?.status !== 'discovered' &&
    state.topics['ONLINE_VISIBILITY']?.status !== 'skipped'
  ) {
    const currentActive = DISCOVERY_PHASE_ORDER.find((id) => state.topics[id].status === 'active');
    const topics = { ...state.topics };
    if (currentActive && currentActive !== 'ONLINE_VISIBILITY') {
      topics[currentActive] = { ...topics[currentActive], status: 'undiscovered' };
    }
    topics['ONLINE_VISIBILITY'] = { ...topics['ONLINE_VISIBILITY'], status: 'active' };
    state = { ...state, topics };
  }

  state = autoSkipPreCoveredActiveTopic(state);

  let patternDetection: PatternDetectionInfo | null = null;
  if (state.session.stage === 'FACTFINDER') {
    patternDetection = detectPainPattern(state);
  }

  const transition = checkStageTransition(state, extraction);

  if (transition) {
    if (transition.reason === 'trial_accepted') {
      state = {
        ...state,
        session: {
          ...state.session,
          trialAccepted: true,
        },
      };
    }

    if (transition.to !== state.session.stage) {
      if (transition.reason === 'pain_pattern_obvious' || transition.reason === 'all_topics_covered') {
        state = autoDiscoverPreCoveredTopics(state);
      }

      if (transition.reason === 'resume_discovery' ||
          (transition.reason === 'nurture_reentry' && transition.to === 'FACTFINDER')) {
        state = reactivateTopicForResume(state);
      }

      state = {
        ...state,
        session: {
          ...state.session,
          stage: transition.to,
        },
      };
    }
  }

  state = {
    ...state,
    session: {
      ...state.session,
      turnCount: state.session.turnCount + 1,
    },
  };

  return {
    state,
    changedPainCodes: painUpdate.changedPainCodes,
    changedTopics: topicUpdate.changedTopics,
    stageTransition: transition,
    patternDetection,
  };
}
