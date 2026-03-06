import {
  DISCOVERY_PHASE_DEFS,
  PAIN_TAXONOMY,
  PAIN_TO_PRODUCT,
  ROOT_CAUSES,
  SOLUTION_PICTURES,
  VISIBILITY_HOOKS,
  buildTopicChipIds,
  selectHookQuestion,
} from './static-data';
import { getActiveTopic, getConfirmedPains } from './state-manager';
import { findRelevantKBContent } from './product-kb';
import { countConsecutiveProductInquiries, countTotalProductInquiries } from './state-updater';
import type { ConversationState, ExtractionResult, ResponseContext } from './types';
import type { ProductPillar } from './static-data';

interface DecideInput {
  state: ConversationState;
  userMessage: string;
  changedPainCodes: string[];
  changedTopics: Array<import('./types').DiscoveryTopicId>;
  extraction: ExtractionResult;
  stageTransition?: import('./types').StageTransition | null;
}

export interface DecideResult {
  responseContext: ResponseContext;
  hookInjected: string | null;
}

const TOPIC_QUESTION_INTENTS: Record<string, string> = {
  CLIENT_ENTRY:
    'Explore whether booking pressure is mainly from fragmented channels, after-hours inquiries, or missed intake follow-up.',
  ON_SITE_FLOW:
    'Explore whether floor-flow pain is mainly walk-ins, queue fairness, or technician/chair assignment during rush.',
  POLICIES_AND_NO_SHOWS:
    'Explore whether no-shows and late changes are driven more by unclear policies, weak enforcement, or both.',
  ONLINE_VISIBILITY:
    'Explore whether online visibility pressure is mainly website presentation, reviews/replies, social consistency, or search discoverability.',
  REVENUE_ARCHITECTURE:
    'Explore whether revenue pressure is mostly from slow weekdays, weak add-ons, or underused packages.',
  COMMUNICATION_LOAD:
    'Explore whether communication burden is mainly calls/messages volume, after-hours inquiries going unanswered, or staff time spent on repetitive replies.',
  AUTOMATION_DESIRE:
    'Explore what one process should run itself first to create the fastest 30-day win.',
};

const PAIN_TO_CONCEPT_LABEL: Record<string, string> = {
  P_R01: 'missed calls / lost bookings',
  P_R02: 'no-shows and cancellations',
  P_R03: 'slow weekdays / empty chairs',
  P_R04: 'upsells and add-ons',
  P_R05: 'memberships / prepaid revenue',
  P_R06: 'gift cards',
  P_R07: 'clients forgetting to rebook',
  P_O01: 'owner handling calls and messages personally',
  P_O02: 'staff overwhelmed during peak hours',
  P_O03: 'after-hours inquiries going unanswered',
  P_O04: 'walk-in chaos and unfair turn-taking',
  P_O05: 'booking errors / double bookings',
  P_O06: 'manual reminders',
  P_O07: 'no CRM or client list',
  P_O08: 'language misunderstandings',
  P_M01: 'low Google reviews',
  P_M02: 'no automated review process',
  P_M03: 'inconsistent social media posting',
  P_M04: 'owner creates all content',
  P_M05: 'unclear ad ROI',
  P_M06: 'weak Google visibility',
  P_E01: 'owner burnout',
  P_E02: 'no time',
  P_E03: 'always reacting, never planning',
};

function findTopicForProductInquiry(userMessage: string): string | null {
  const lowerMsg = userMessage.toLowerCase();
  let bestMatch: { topicId: string; matchCount: number } | null = null;
  for (const [topicId, def] of Object.entries(DISCOVERY_PHASE_DEFS)) {
    const matchCount = (def.topicKeywords ?? []).filter((kw: string) => lowerMsg.includes(kw)).length;
    if (matchCount > 0 && (!bestMatch || matchCount > bestMatch.matchCount)) {
      bestMatch = { topicId, matchCount };
    }
  }
  return bestMatch?.topicId ?? null;
}

function buildFactfinderQuestion(state: ConversationState): { question: string; nextTopicId: ResponseContext['nextTopicId'] } {
  const activeTopic = getActiveTopic(state);
  if (activeTopic) {
    const def = DISCOVERY_PHASE_DEFS[activeTopic.id];
    const baseIntent = TOPIC_QUESTION_INTENTS[activeTopic.id]
      ?? def?.diagnosticOpener
      ?? 'What would you say is the biggest operational pressure right now?';

    const confirmedCodes = new Set(getConfirmedPains(state));
    const topicPainCodes = def?.relatedPainCodes ?? [];

    const alreadyConfirmedInTopic = topicPainCodes.filter((code) => confirmedCodes.has(code));
    const notYetConfirmedInTopic = topicPainCodes.filter((code) => !confirmedCodes.has(code));

    if (alreadyConfirmedInTopic.length === 0) {
      return { question: baseIntent, nextTopicId: activeTopic.id };
    }

    const skipLabels = alreadyConfirmedInTopic
      .map((code) => PAIN_TO_CONCEPT_LABEL[code] ?? PAIN_TAXONOMY[code]?.label ?? code)
      .join(', ');

    const focusLabels = notYetConfirmedInTopic.length > 0
      ? notYetConfirmedInTopic
          .map((code) => PAIN_TO_CONCEPT_LABEL[code] ?? PAIN_TAXONOMY[code]?.label ?? code)
          .join(', ')
      : null;

    let question = baseIntent;
    question += `\nALREADY CONFIRMED (do NOT ask about these — the owner already told you): ${skipLabels}.`;
    if (focusLabels) {
      question += `\nFOCUS ON what's NEW in this topic: ${focusLabels}.`;
    } else {
      question += `\nAll main areas for this topic are already confirmed. Ask one brief confirming question to close this topic naturally, e.g. "That covers the [topic] side pretty well — anything else there, or should we move on?"`;
    }
    question += `\nDo NOT re-ask about areas the owner has already answered even if they were in a different topic.`;

    return { question, nextTopicId: activeTopic.id };
  }
  return {
    question: 'Explore the biggest pressure in their day-to-day operation and ask one concrete follow-up.',
    nextTopicId: null,
  };
}

function buildPainSummaryBullets(state: ConversationState): string[] {
  const confirmedPains = getConfirmedPains(state);

  const topicBuckets = new Map<string, { labels: string[]; userSaid: string | null }>();
  const unlinked: string[] = [];

  for (const code of confirmedPains) {
    const pain = PAIN_TAXONOMY[code];
    if (!pain) continue;
    const linkedTopic = Object.values(state.topics).find((t) => t.extractedPains.includes(code));
    if (linkedTopic) {
      const bucket = topicBuckets.get(linkedTopic.id) ?? { labels: [], userSaid: linkedTopic.userSaid };
      bucket.labels.push(pain.label);
      topicBuckets.set(linkedTopic.id, bucket);
    } else {
      unlinked.push(`${pain.label}${pain.impact ? ` (${pain.impact})` : ''}`);
    }
  }

  const bullets: string[] = [];
  for (const [, bucket] of topicBuckets) {
    const painList = bucket.labels.join(', ');
    if (bucket.userSaid) {
      bullets.push(`${painList} — in your words: "${bucket.userSaid}"`);
    } else {
      bullets.push(painList);
    }
  }

  bullets.push(...unlinked);
  return bullets;
}

function buildValueBullets(state: ConversationState): string[] {
  const confirmedPains = getConfirmedPains(state);
  return confirmedPains.map((code) => {
    const pain = PAIN_TAXONOMY[code];
    const pillar = PAIN_TO_PRODUCT[code] ?? 'SmartSalon OS';
    const impact = pain.impact ? ` Impact: ${pain.impact}.` : '';
    return `${pain.label} -> ${pillar}.${impact}`;
  });
}

const INTEREST_TOPIC_MAP: Record<string, { label: string; pillar: ProductPillar }> = {
  blog: { label: 'Blogs & content for search visibility', pillar: 'AI Marketing Tool' },
  seo: { label: 'SEO & search engine presence', pillar: 'AI Marketing Tool' },
  review: { label: 'Review management & reputation', pillar: 'AI Marketing Tool' },
  social: { label: 'Social media posting & engagement', pillar: 'AI Marketing Tool' },
  facebook: { label: 'Social media posting & engagement', pillar: 'AI Marketing Tool' },
  instagram: { label: 'Social media posting & engagement', pillar: 'AI Marketing Tool' },
  marketing: { label: 'Automated marketing & visibility', pillar: 'AI Marketing Tool' },
  booking: { label: 'Multi-channel booking & scheduling', pillar: 'AI Salon Operator' },
  schedule: { label: 'Multi-channel booking & scheduling', pillar: 'AI Salon Operator' },
  'walk-in': { label: 'Walk-in management & queue', pillar: 'AI Salon Operator' },
  rotation: { label: 'Technician rotation (Chia Turn)', pillar: 'AI Salon Operator' },
  turn: { label: 'Technician rotation (Chia Turn)', pillar: 'AI Salon Operator' },
  staff: { label: 'Staff management & performance', pillar: 'AI Salon Operator' },
  crm: { label: 'Client tracking & follow-up', pillar: 'SmartSalon OS' },
  reminder: { label: 'Automated reminders & no-show prevention', pillar: 'SmartSalon OS' },
  website: { label: 'Online presence & website optimization', pillar: 'AI Marketing Tool' },
  price: { label: 'Pricing & subscription details', pillar: 'SmartSalon OS' },
};

function buildInterestBullets(state: ConversationState): string[] {
  const piMessages = state.turnLogs
    .filter((log) => log.extraction.intent === 'product_inquiry')
    .map((log) => log.userMessage?.toLowerCase() ?? '');

  const seen = new Set<string>();
  const bullets: string[] = [];

  for (const msg of piMessages) {
    for (const [keyword, info] of Object.entries(INTEREST_TOPIC_MAP)) {
      if (msg.includes(keyword) && !seen.has(info.label)) {
        seen.add(info.label);
        bullets.push(`${info.label} -> ${info.pillar}`);
      }
    }
  }

  if (bullets.length === 0) {
    bullets.push('Full salon operating system (scheduling, staff, marketing, visibility) -> SmartSalon OS');
  }

  return bullets;
}

function buildPainSummaryChips(): ResponseContext['chipsToShow'] {
  return [
    { id: 'ps_confirm', label: 'Yes, that covers everything', painCodes: [] },
    { id: 'ps_add', label: "I'd add a few things", painCodes: [] },
    { id: 'ps_adjust', label: 'Close, but needs a tweak', painCodes: [] },
  ];
}

function buildValueModeChips(_state: ConversationState): ResponseContext['chipsToShow'] {
  return [
    { id: 'vm_yes', label: 'Yes, this addresses what I am dealing with', painCodes: [] },
    { id: 'vm_most', label: 'Most of it — a couple things feel off', painCodes: [] },
    { id: 'vm_all', label: 'All of this sounds relevant', painCodes: [] },
  ];
}

function buildHookModeChips(): ResponseContext['chipsToShow'] {
  return [
    { id: 'hk_yes', label: 'Yes, that would make a big difference', painCodes: [] },
    { id: 'hk_curious', label: "I'm curious how that would work", painCodes: [] },
    { id: 'hk_unsure', label: 'Not sure if that applies to us', painCodes: [] },
  ];
}

function buildTrialInviteChips(): ResponseContext['chipsToShow'] {
  return [
    { id: 'ti_yes', label: "Yes, let's set it up", painCodes: [] },
    { id: 'ti_more', label: 'Tell me more first', painCodes: [] },
    { id: 'ti_later', label: 'I need to think about it', painCodes: [] },
  ];
}

function buildObjectionChips(): ResponseContext['chipsToShow'] {
  return [
    { id: 'obj_continue', label: "Okay, let's keep going", painCodes: [] },
    { id: 'obj_more', label: 'Tell me more about how it works', painCodes: [] },
    { id: 'obj_pause', label: 'I need to think about it', painCodes: [] },
  ];
}

function buildNurtureChips(): ResponseContext['chipsToShow'] {
  return [
    { id: 'nu_continue', label: "Let's pick up where we left off", painCodes: [] },
    { id: 'nu_later', label: 'Maybe another time', painCodes: [] },
  ];
}

function buildVisibilityIntentChips(
  topic: NonNullable<ExtractionResult['visibilityTopicDetected']>,
): ResponseContext['chipsToShow'] {
  if (topic === 'blogs_content') {
    return [
      { id: 'vis_blog_info', label: 'Mostly information — bookings come from Instagram or walk-ins', painCodes: [] },
      { id: 'vis_blog_after_hours', label: 'Website gets traffic but inquiries come after hours', painCodes: [] },
      { id: 'vis_blog_followup', label: 'I get leads but lose them in follow-up', painCodes: [] },
    ];
  }
  if (topic === 'website') {
    return [
      { id: 'vis_site_info', label: 'Website mostly gives info, not bookings', painCodes: [] },
      { id: 'vis_site_found', label: 'Clients still struggle to find us online', painCodes: [] },
      { id: 'vis_site_both', label: 'Both — discoverability and conversion are weak', painCodes: [] },
    ];
  }
  if (topic === 'reviews') {
    return [
      { id: 'vis_rev_low', label: 'Reviews are low and inconsistent', painCodes: [] },
      { id: 'vis_rev_reply', label: 'Replies happen only when someone has time', painCodes: [] },
      { id: 'vis_rev_both', label: 'Both review volume and replies need work', painCodes: [] },
    ];
  }
  if (topic === 'social_media') {
    return [
      { id: 'vis_soc_dm', label: 'DMs come in but do not turn into bookings', painCodes: [] },
      { id: 'vis_soc_post', label: 'Posting is inconsistent week to week', painCodes: [] },
      { id: 'vis_soc_both', label: 'Both posting and DM follow-up are weak', painCodes: [] },
    ];
  }
  return [
    { id: 'vis_search_seen', label: 'We feel invisible in local search', painCodes: [] },
    { id: 'vis_search_click', label: 'People find us but do not book', painCodes: [] },
    { id: 'vis_search_both', label: 'Both visibility and conversion need improvement', painCodes: [] },
  ];
}

function rankChipsByOverlap(
  chips: Array<{ id: string; label: string; painCodes: string[] }>,
  confirmedCodes: Set<string>,
): Array<{ id: string; label: string; painCodes: string[] }> {
  return [...chips].sort((a, b) => {
    const overlapA = a.painCodes.filter((c) => confirmedCodes.has(c)).length;
    const overlapB = b.painCodes.filter((c) => confirmedCodes.has(c)).length;
    return overlapB - overlapA;
  });
}

export function decideResponseContext(input: DecideInput): DecideResult {
  const stage = input.state.session.stage;
  const activeTopic = getActiveTopic(input.state);
  let chips = activeTopic ? buildTopicChipIds(activeTopic.id) : [];

  const coveredCount = Object.values(input.state.topics).filter(
    (t) => t.status === 'discovered' || t.status === 'skipped',
  ).length;

  const confirmedCodesSet = new Set(getConfirmedPains(input.state));

  if (chips.length > 0) {
    chips = chips.filter((chip) => {
      if (chip.painCodes.length === 0) return true;
      return !chip.painCodes.every((code) => confirmedCodesSet.has(code));
    });
  }

  if (coveredCount >= 2 && chips.length > 0) {
    chips = rankChipsByOverlap(chips, confirmedCodesSet);
  }

  let hookToInject: string | null = null;
  let rootCauses: string[] | null = null;
  const newlyConfirmed = input.changedPainCodes.find(
    (code) => input.state.pains[code]?.status === 'confirmed',
  );
  if (newlyConfirmed) {
    rootCauses = ROOT_CAUSES[newlyConfirmed] ?? null;
    if (input.state.session.hookCount < 6) {
      hookToInject = SOLUTION_PICTURES[newlyConfirmed] ?? null;
    }
  }

  const isObjectionTurn = input.extraction.intent === 'objection';
  const isOffTopicTurn = input.extraction.intent === 'offtopic';
  const isCrisisTurn = input.extraction.intent === 'crisis';
  const escalationCategory = input.extraction.escalationCategory ?? null;
  const escalationLevel = input.extraction.escalationLevel ?? null;

  let productInquiryKB: string | undefined;
  if (input.extraction.intent === 'product_inquiry') {
    const kbContent = findRelevantKBContent(input.userMessage);
    productInquiryKB = kbContent ??
      'SmartSalon OS is an AI Salon Operating System that helps salon owners run daily operations, ' +
      'staff, pricing, and marketing automatically. It includes scheduling, walk-in management, ' +
      'technician rotation, marketing autopilot, blog & SEO engine, reputation management, and more.';
  }

  let visibilityHook: ResponseContext['visibilityHook'] = null;
  const visibilityTopic = input.extraction.visibilityTopicDetected ?? null;
  if (!isObjectionTurn && !isOffTopicTurn && !isCrisisTurn && visibilityTopic) {
    const visibilityProductInquiry = input.extraction.intent === 'product_inquiry';
    const visibilityHookUsedRecently = input.state.turnLogs
      .slice(-2)
      .some((log) => !!log.responseContext?.visibilityHook);

    // Counter behavior:
    // - Explicit product inquiry can always trigger visibility follow-up.
    // - System-initiated visibility follow-up can re-fire but not back-to-back.
    if (visibilityProductInquiry || !visibilityHookUsedRecently) {
      visibilityHook = VISIBILITY_HOOKS[visibilityTopic] ?? null;
    }
  }
  const visibilityIntentChips =
    visibilityHook && visibilityTopic
      ? buildVisibilityIntentChips(visibilityTopic)
      : null;

  const topicJustAdvanced = input.changedTopics.length > 0 && activeTopic &&
    !input.changedTopics.includes(activeTopic.id);

  if (stage === 'PAIN_SUMMARY') {
    const summaryAlreadyShown = input.state.turnLogs.some(
      (log) => log.stageAfter === 'PAIN_SUMMARY',
    );
    const responseContext: ResponseContext = {
      stage,
      acknowledgeWhat: input.userMessage,
      hookToInject: null,
      rootCauses: null,
      questionToAsk: 'Confirm whether the pain summary is accurate and complete.',
      nextTopicId: null,
      painSummaryBullets: buildPainSummaryBullets(input.state),
      productInquiryKB,
      visibilityHook,
      isObjectionTurn,
      isOffTopicTurn,
      isCrisisTurn,
      escalationCategory,
      escalationLevel,
      painSummaryAlreadyShown: summaryAlreadyShown,
      chipsToShow: isObjectionTurn
        ? buildObjectionChips()
        : (visibilityIntentChips ?? buildPainSummaryChips()),
    };
    return { responseContext, hookInjected: null };
  }

  if (stage === 'VALUE_MODE') {
    const painBullets = buildValueBullets(input.state);
    const interests = painBullets.length === 0 ? buildInterestBullets(input.state) : undefined;
    const responseContext: ResponseContext = {
      stage,
      acknowledgeWhat: input.userMessage,
      hookToInject: null,
      rootCauses: null,
      questionToAsk: interests
        ? 'Ask whether this covers the areas they were exploring — does this feel like what they were looking for?'
        : 'Ask whether this addresses what they are dealing with — does this feel like it covers the problems they shared?',
      nextTopicId: null,
      productMapBullets: painBullets,
      interestBullets: interests,
      productInquiryKB,
      visibilityHook,
      isObjectionTurn,
      isOffTopicTurn,
      isCrisisTurn,
      escalationCategory,
      escalationLevel,
      chipsToShow: isObjectionTurn
        ? buildObjectionChips()
        : (visibilityIntentChips ?? buildValueModeChips(input.state)),
    };
    return { responseContext, hookInjected: null };
  }

  if (stage === 'HOOK_MODE') {
    const confirmedPains = getConfirmedPains(input.state);
    const hook = selectHookQuestion(confirmedPains, input.state.session.hookQuestionsAsked);
    const hookTurn = input.state.session.hookQuestionsAsked.length + 1;
    const responseContext: ResponseContext = {
      stage,
      acknowledgeWhat: input.userMessage,
      hookToInject: null,
      rootCauses: null,
      questionToAsk: hook?.template
        ? `Ask a natural hook question aligned to: ${hook.template}`
        : 'Ask what would change first if routine workload ran itself.',
      nextTopicId: null,
      hookQuestion: hook?.template,
      hookQuestionId: hook?.id,
      hookTurnNumber: hookTurn,
      productInquiryKB,
      visibilityHook,
      isObjectionTurn,
      isOffTopicTurn,
      isCrisisTurn,
      escalationCategory,
      escalationLevel,
      chipsToShow: isObjectionTurn
        ? buildObjectionChips()
        : (visibilityIntentChips ?? buildHookModeChips()),
    };
    return { responseContext, hookInjected: null };
  }

  if (stage === 'TRIAL_INVITE') {
    const trialAccepted = !!input.state.session.trialAccepted;
    const previousTurnAlreadyAccepted = input.state.turnLogs.some(
      (log) => log.stageTransition?.reason === 'trial_accepted',
    );
    const isFirstAcceptanceTurn = trialAccepted && !previousTurnAlreadyAccepted;

    let questionToAsk: string;
    if (isFirstAcceptanceTurn) {
      questionToAsk = 'ACCEPTANCE_LOCK_FIRST';
    } else if (trialAccepted) {
      questionToAsk = 'ACCEPTANCE_LOCK_FOLLOWUP';
    } else {
      questionToAsk = 'Invite them to get this running in their salon — 30-day free trial, no commitment, cancel anytime. Frame it as a quick setup so they can see it work with their actual clients.';
    }

    const responseContext: ResponseContext = {
      stage,
      acknowledgeWhat: input.userMessage,
      hookToInject: null,
      rootCauses: null,
      questionToAsk,
      nextTopicId: null,
      productInquiryKB: trialAccepted ? undefined : productInquiryKB,
      visibilityHook: trialAccepted ? null : visibilityHook,
      isObjectionTurn: trialAccepted ? false : isObjectionTurn,
      isOffTopicTurn: trialAccepted ? false : isOffTopicTurn,
      isCrisisTurn: trialAccepted ? false : isCrisisTurn,
      escalationCategory,
      escalationLevel,
      chipsToShow: trialAccepted
        ? []
        : isObjectionTurn
          ? buildObjectionChips()
          : (visibilityIntentChips ?? buildTrialInviteChips()),
    };
    return { responseContext, hookInjected: null };
  }

  if (stage === 'NURTURE') {
    const isReEngaging =
      input.extraction.intent === 'confirmation' ||
      input.extraction.intent === 'answer' ||
      input.extraction.intent === 'question' ||
      input.extraction.intent === 'product_inquiry';
    const isExitTurn = input.extraction.intent === 'exit';

    const questionToAsk = isReEngaging ? 'RE_ENGAGING' : 'SOFT_CLOSE';

    const responseContext: ResponseContext = {
      stage,
      acknowledgeWhat: input.userMessage,
      hookToInject: null,
      rootCauses: null,
      questionToAsk,
      nextTopicId: null,
      productInquiryKB,
      visibilityHook,
      isObjectionTurn,
      isExitTurn,
      chipsToShow: buildNurtureChips(),
    };
    return { responseContext, hookInjected: null };
  }

  const factfinderQuestion = buildFactfinderQuestion(input.state);

  const activeTopicIsVisibility = factfinderQuestion.nextTopicId === 'ONLINE_VISIBILITY';
  const visibilityOverridesQuestion = !!visibilityHook && (
    input.extraction.intent === 'product_inquiry' ||
    input.extraction.topicRelevance === 'new_topic' ||
    (!activeTopicIsVisibility && !!input.extraction.visibilityTopicDetected)
  );

  let factfinderQuestionIntent = visibilityOverridesQuestion
    ? visibilityHook!.question
    : factfinderQuestion.question;

  if (
    input.extraction.intent === 'product_inquiry' &&
    !visibilityOverridesQuestion
  ) {
    const matchedTopicId = findTopicForProductInquiry(input.userMessage);
    if (matchedTopicId && matchedTopicId !== activeTopic?.id) {
      const topicQuestion = TOPIC_QUESTION_INTENTS[matchedTopicId]
        ?? DISCOVERY_PHASE_DEFS[matchedTopicId as keyof typeof DISCOVERY_PHASE_DEFS]?.diagnosticOpener;
      if (topicQuestion) {
        factfinderQuestionIntent = topicQuestion;
      }
      chips = buildTopicChipIds(matchedTopicId);
    }
  }

  let diagnosticReflection: string | undefined;
  if (factfinderQuestion.nextTopicId === 'COMMUNICATION_LOAD') {
    diagnosticReflection =
      'REFLECTIVE AUTHORITY LINE (weave naturally before the question): ' +
      'Slow down here. Isolate the communication burden — calls, messages, after-hours inquiries. ' +
      'Do NOT bring up language barriers or multilingual issues unless the owner has specifically mentioned them.';
  }

  let topicTransitionNote: string | undefined;
  const closedThisTurn = input.changedTopics.filter(
    (id) => input.state.topics[id]?.status === 'discovered',
  );
  if (closedThisTurn.length > 0 && activeTopic?.status === 'active') {
    const closedTopicName = closedThisTurn
      .map((id) => DISCOVERY_PHASE_DEFS[id]?.topic)
      .filter(Boolean)
      .join(', ');
    const newTopicName = DISCOVERY_PHASE_DEFS[activeTopic.id]?.topic ?? activeTopic.id;
    topicTransitionNote =
      `TOPIC GATE CLOSED: The previous topic ("${closedTopicName}") is now done. ` +
      `Acknowledge their answer briefly in your opening statement, then your 👉 question ` +
      `MUST shift to the NEW topic: "${newTopicName}". ` +
      `Do NOT ask anything more about the closed topic.`;
  }

  let piStreak = 0;
  if (input.extraction.intent === 'product_inquiry') {
    const consecutive = countConsecutiveProductInquiries(input.state) + 1;
    const total = countTotalProductInquiries(input.state) + 1;
    piStreak = Math.max(consecutive, total);
  }

  const responseContext: ResponseContext = {
    stage: stage === 'COLD_CONTACT' ? 'FACTFINDER' : stage,
    acknowledgeWhat: input.userMessage,
    hookToInject: isObjectionTurn ? null : hookToInject,
    rootCauses: isObjectionTurn ? null : rootCauses,
    questionToAsk: factfinderQuestionIntent,
    nextTopicId: factfinderQuestion.nextTopicId,
    diagnosticReflection,
    topicTransitionNote,
    productInquiryKB,
    visibilityHook,
    isObjectionTurn,
    isOffTopicTurn,
    isCrisisTurn,
    escalationCategory,
    escalationLevel,
    productInquiryStreak: piStreak > 0 ? piStreak : undefined,
    chipsToShow: isObjectionTurn ? buildObjectionChips() : (visibilityIntentChips ?? chips),
  };
  return { responseContext, hookInjected: isObjectionTurn ? null : hookToInject };
}
