export type FactFinderStage =
  | 'COLD_CONTACT'
  | 'FACTFINDER'
  | 'PAIN_SUMMARY'
  | 'VALUE_MODE'
  | 'HOOK_MODE'
  | 'TRIAL_INVITE'
  | 'NURTURE';

export type DiscoveryTopicId =
  | 'CLIENT_ENTRY'
  | 'ON_SITE_FLOW'
  | 'POLICIES_AND_NO_SHOWS'
  | 'ONLINE_VISIBILITY'
  | 'REVENUE_ARCHITECTURE'
  | 'COMMUNICATION_LOAD'
  | 'AUTOMATION_DESIRE';

export type TopicStatus = 'undiscovered' | 'active' | 'discovered' | 'skipped';
export type PainStatus = 'undetected' | 'detected' | 'confirmed' | 'rejected';
export type UserIntent =
  | 'answer'
  | 'question'
  | 'objection'
  | 'exit'
  | 'confirmation'
  | 'acceptance'
  | 'offtopic'
  | 'product_inquiry'
  | 'crisis';
export type TopicRelevance = 'on_topic' | 'new_topic' | 'unrelated';
export type Sentiment = 'neutral' | 'frustrated' | 'curious' | 'positive';

export interface SessionState {
  stage: FactFinderStage;
  turnCount: number;
  language: string;
  hasIntroduced: boolean;
  hookCount: number;
  hookQuestionsAsked: string[];
  trialAccepted?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface TopicState {
  id: DiscoveryTopicId;
  status: TopicStatus;
  userSaid: string | null;
  extractedPains: string[];
  turnTouched: number | null;
  hookPainted: boolean;
  turnsActive: number;
}

export interface PainPointState {
  code: string;
  status: PainStatus;
  source: 'chip' | 'freetext' | null;
  fromTopic: DiscoveryTopicId | null;
  hookPainted: boolean;
  solutionShown: boolean;
  confidence: number;
}

export interface FactStore {
  salonName: string | null;
  staffCount: number | null;
  bookingChannels: string | null;
  topServices: string | null;
  automationPriority: string | null;
  depositPolicy: string | null;
  noShowFrequency: string | null;
  languageIssues: string | null;
  additionalFacts: Record<string, string>;
}

export interface ConversationHistoryItem {
  id: string;
  turn: number;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
}

export type EscalationCategory = 'LEGAL' | 'CONTRACT' | 'BILLING_EXCEPTION' | 'CUSTOM_FEATURE_REQUEST' | null;
export type EscalationLevel = 1 | 2 | 3 | null;

export interface ExtractionResult {
  painCodes: string[];
  intent: UserIntent;
  facts: Record<string, string>;
  sentiment: Sentiment;
  topicRelevance: TopicRelevance;
  confidenceByPain?: Record<string, number>;
  escalationCategory?: EscalationCategory;
  escalationLevel?: EscalationLevel;
  visibilityTopicDetected?: 'website' | 'reviews' | 'social_media' | 'blogs_content' | 'search_visibility' | null;
  detectedLanguage?: string | null;
}

export interface StageTransition {
  from: FactFinderStage;
  to: FactFinderStage;
  reason:
    | 'all_topics_covered'
    | 'pain_pattern_obvious'
    | 'summary_confirmed'
    | 'value_engaged'
    | 'hook_engaged'
    | 'objection_detected'
    | 'user_exit'
    | 'resume_discovery'
    | 'revisit_stage'
    | 'trial_accepted'
    | 'early_acceptance'
    | 'product_saturation'
    | 'nurture_reentry';
}

export interface PatternDetectionInfo {
  confirmedPainCount: number;
  coveredTopicCount: number;
  totalTopicCount: number;
  remainingTopicIds: DiscoveryTopicId[];
  preCoveredTopicIds: DiscoveryTopicId[];
  earlyTransitionTriggered: boolean;
  reason: string;
}

export interface ResponseContext {
  stage: FactFinderStage;
  acknowledgeWhat: string;
  hookToInject: string | null;
  rootCauses: string[] | null;
  questionToAsk: string;
  nextTopicId: DiscoveryTopicId | null;
  painSummaryBullets?: string[];
  productMapBullets?: string[];
  hookQuestion?: string;
  hookQuestionId?: string;
  diagnosticReflection?: string;
  topicTransitionNote?: string;
  productInquiryKB?: string;
  visibilityHook?: { insight: string; question: string } | null;
  isObjectionTurn?: boolean;
  isExitTurn?: boolean;
  isOffTopicTurn?: boolean;
  isCrisisTurn?: boolean;
  escalationCategory?: EscalationCategory;
  escalationLevel?: EscalationLevel;
  painSummaryAlreadyShown?: boolean;
  hookTurnNumber?: number;
  productInquiryStreak?: number;
  interestBullets?: string[];
  chipsToShow: Array<{ id: string; label: string; painCodes: string[] }>;
}

export interface TurnLog {
  id: string;
  turn: number;
  userMessage: string;
  selectedChips: Array<{ label: string; painCodes: string[] }>;
  extraction: ExtractionResult;
  changedPainCodes: string[];
  changedTopics: DiscoveryTopicId[];
  stageBefore: FactFinderStage;
  stageAfter: FactFinderStage;
  stageTransition: StageTransition | null;
  hookInjected: string | null;
  responseContext: ResponseContext;
  timings: {
    extractMs: number;
    generateMs: number;
    totalMs: number;
  };
  createdAt: string;
}

export interface ConversationState {
  conversationId: string;
  session: SessionState;
  topics: Record<DiscoveryTopicId, TopicState>;
  pains: Record<string, PainPointState>;
  facts: FactStore;
  history: ConversationHistoryItem[];
  turnLogs: TurnLog[];
}

export interface PipelineInput {
  conversationId: string;
  userMessage: string;
  selectedChips?: Array<{ label: string; painCodes: string[] }>;
  language?: string;
}

export interface PipelineOutput {
  message: string;
  chips: Array<{ id: string; label: string; painCodes: string[] }>;
  chipMode: 'single' | 'multi';
  debug: {
    stage: FactFinderStage;
    turnCount: number;
    topics: Record<DiscoveryTopicId, TopicState>;
    pains: Record<string, PainPointState>;
    facts: FactStore;
    extraction: ExtractionResult;
    responseContext: ResponseContext;
    stageTransition: StageTransition | null;
    patternDetection: PatternDetectionInfo | null;
    hookInjected: string | null;
    timings: {
      extractMs: number;
      generateMs: number;
      totalMs: number;
    };
    turnLogs: TurnLog[];
  };
}
