import { redisUtils } from '@/lib/(atoms)/cache/redis';
import { DISCOVERY_PHASE_ORDER, PAIN_TAXONOMY } from './static-data';
import type {
  ConversationHistoryItem,
  ConversationState,
  DiscoveryTopicId,
  FactFinderStage,
  PainPointState,
  TopicState,
} from './types';

const STATE_TTL_SECONDS = 60 * 60 * 24;

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function buildStateKey(conversationId: string): string {
  return `ff:state:${conversationId}`;
}

function createTopic(topicId: DiscoveryTopicId): TopicState {
  return {
    id: topicId,
    status: 'undiscovered',
    userSaid: null,
    extractedPains: [],
    turnTouched: null,
    hookPainted: false,
    turnsActive: 0,
  };
}

function createPain(code: string): PainPointState {
  return {
    code,
    status: 'undetected',
    source: null,
    fromTopic: null,
    hookPainted: false,
    solutionShown: false,
    confidence: 0,
  };
}

export function createEmptyState(conversationId: string, language = 'en'): ConversationState {
  const topics = Object.fromEntries(
    DISCOVERY_PHASE_ORDER.map((id) => [id, createTopic(id)]),
  ) as Record<DiscoveryTopicId, TopicState>;

  const pains = Object.fromEntries(
    Object.keys(PAIN_TAXONOMY).map((code) => [code, createPain(code)]),
  ) as Record<string, PainPointState>;

  return {
    conversationId,
    session: {
      stage: 'COLD_CONTACT',
      turnCount: 0,
      language,
      hasIntroduced: false,
      hookCount: 0,
      hookQuestionsAsked: [],
      createdAt: nowIso(),
      updatedAt: nowIso(),
    },
    topics,
    pains,
    facts: {
      salonName: null,
      staffCount: null,
      bookingChannels: null,
      topServices: null,
      automationPriority: null,
      depositPolicy: null,
      noShowFrequency: null,
      languageIssues: null,
      additionalFacts: {},
    },
    history: [],
    turnLogs: [],
  };
}

function sanitizeState(raw: ConversationState | null, conversationId: string): ConversationState {
  if (!raw) return createEmptyState(conversationId);

  const state = { ...raw };
  if (!state.topics) state.topics = createEmptyState(conversationId).topics;
  if (!state.pains) state.pains = createEmptyState(conversationId).pains;
  if (!state.facts) state.facts = createEmptyState(conversationId).facts;
  if (!Array.isArray(state.history)) state.history = [];
  if (!Array.isArray(state.turnLogs)) state.turnLogs = [];
  if (!state.session) state.session = createEmptyState(conversationId).session;
  if (!state.session.stage) state.session.stage = 'COLD_CONTACT';
  if (typeof state.session.turnCount !== 'number') state.session.turnCount = 0;
  if (!state.session.language) state.session.language = 'en';
  if (typeof state.session.hasIntroduced !== 'boolean') state.session.hasIntroduced = false;
  if (typeof state.session.hookCount !== 'number') state.session.hookCount = 0;
  if (!Array.isArray(state.session.hookQuestionsAsked)) state.session.hookQuestionsAsked = [];
  if (!state.session.createdAt) state.session.createdAt = nowIso();
  state.session.updatedAt = nowIso();

  for (const topicId of DISCOVERY_PHASE_ORDER) {
    if (state.topics[topicId] && typeof state.topics[topicId].turnsActive !== 'number') {
      state.topics[topicId] = { ...state.topics[topicId], turnsActive: 0 };
    }
  }

  return state;
}

export async function loadState(conversationId: string): Promise<ConversationState> {
  const stored = await redisUtils.get<ConversationState>(buildStateKey(conversationId));
  return sanitizeState(stored, conversationId);
}

export async function saveState(state: ConversationState): Promise<void> {
  const nextState: ConversationState = {
    ...state,
    session: {
      ...state.session,
      updatedAt: nowIso(),
    },
  };
  await redisUtils.set(buildStateKey(state.conversationId), nextState, STATE_TTL_SECONDS);
}

export function getActiveTopic(state: ConversationState): TopicState | null {
  for (const topicId of DISCOVERY_PHASE_ORDER) {
    const topic = state.topics[topicId];
    if (topic?.status === 'active') return topic;
  }
  return null;
}

export function getNextUndiscoveredTopic(state: ConversationState): TopicState | null {
  for (const topicId of DISCOVERY_PHASE_ORDER) {
    const topic = state.topics[topicId];
    if (topic?.status === 'undiscovered') return topic;
  }
  return null;
}

export function countDiscoveredTopics(state: ConversationState): number {
  return DISCOVERY_PHASE_ORDER.reduce((total, topicId) => {
    const status = state.topics[topicId]?.status;
    if (status === 'discovered' || status === 'skipped') return total + 1;
    return total;
  }, 0);
}

export function getConfirmedPains(state: ConversationState): string[] {
  return Object.values(state.pains)
    .filter((pain) => pain.status === 'confirmed')
    .map((pain) => pain.code);
}

export function appendHistory(
  state: ConversationState,
  role: 'user' | 'assistant',
  content: string,
): ConversationState {
  const entry: ConversationHistoryItem = {
    id: makeId('ffh'),
    turn: state.session.turnCount + (role === 'user' ? 1 : 0),
    role,
    content,
    timestamp: nowIso(),
  };

  const history = [...state.history, entry].slice(-200);
  return {
    ...state,
    history,
  };
}

export function updateStage(state: ConversationState, stage: FactFinderStage): ConversationState {
  if (state.session.stage === stage) return state;
  return {
    ...state,
    session: {
      ...state.session,
      stage,
    },
  };
}
