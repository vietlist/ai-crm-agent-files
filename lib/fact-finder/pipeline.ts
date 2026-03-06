import { decideResponseContext } from './response-decider';
import { extractPainsAndFacts } from './pain-extractor';
import { generateStageResponse } from './response-generator';
import { appendHistory, loadState, saveState } from './state-manager';
import { applyTurnUpdate } from './state-updater';
import { sesClient } from '@/lib/(atoms)/email/ses';
import type { EscalationCategory, EscalationLevel, PipelineInput, PipelineOutput, TurnLog } from './types';

function sendEscalationEmail(
  conversationId: string,
  userMessage: string,
  category: EscalationCategory,
  level: EscalationLevel,
): void {
  if (!category || !level || level < 2) return;

  const levelLabel = level === 2 ? 'LEVEL 2 — Needs Human Review' : 'LEVEL 3 — Stop & Escalate';
  const subject = `[Naily Escalation] ${levelLabel}: ${category} — Conv ${conversationId.slice(0, 8)}`;
  const html = `
    <h2>Escalation Alert — ${levelLabel}</h2>
    <p><strong>Category:</strong> ${category}</p>
    <p><strong>Level:</strong> ${level}</p>
    <p><strong>Conversation ID:</strong> ${conversationId}</p>
    <p><strong>User Message:</strong></p>
    <blockquote style="border-left: 3px solid #e0a800; padding-left: 12px; color: #333;">${userMessage}</blockquote>
    <p style="color: #666; font-size: 12px;">This is an automated escalation from the Naily fact-finder pipeline.</p>
  `;

  sesClient.sendEmail({
    to: ['support@vietlist.com'],
    subject,
    html,
    text: `Escalation: ${levelLabel}\nCategory: ${category}\nConversation: ${conversationId}\nMessage: ${userMessage}`,
  }).catch((err) => {
    console.error('[Pipeline] Failed to send escalation email:', err);
  });
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

// Vietnamese-exclusive characters: ơ, ư, ă and the \u1E00-\u1EFF block (ạ, ả, ắ, ặ, ệ, ọ, ộ, etc.)
const VI_EXCLUSIVE = /[\u1E00-\u1EFF\u0102\u0103\u01A0\u01A1\u01AF\u01B0]/;
// Extended Latin diacritics shared with French/Spanish — need 2+ anywhere (not consecutive)
const VI_DIACRITICS = /[\u00C0-\u024F]/g;

function detectLanguageByRegex(text: string): string | null {
  // 1 Vietnamese-exclusive char is enough
  if (VI_EXCLUSIVE.test(text)) return 'vi';
  // 2+ extended-Latin diacritics anywhere in the text → Vietnamese
  const matches = text.match(VI_DIACRITICS);
  if (matches && matches.length >= 2) return 'vi';
  // CJK / Hangul / Japanese
  if (/[\u4E00-\u9FFF]{2,}/.test(text)) return 'zh';
  if (/[\uAC00-\uD7AF]{2,}/.test(text)) return 'ko';
  if (/[\u3040-\u309F\u30A0-\u30FF]{2,}/.test(text)) return 'ja';
  // Pure ASCII → English
  if (/^[\x00-\x7F\s]+$/.test(text)) return 'en';
  return null;
}

export async function runFactFinderPipeline(input: PipelineInput): Promise<PipelineOutput> {
  const totalStart = Date.now();
  let state = await loadState(input.conversationId);
  state = appendHistory(state, 'user', input.userMessage);

  const extractionResult = await extractPainsAndFacts({
    userMessage: input.userMessage,
    state,
    selectedChips: input.selectedChips,
  });

  // Language detection: LLM first, regex fallback.
  const llmLang = extractionResult.extraction.detectedLanguage;
  const regexLang = detectLanguageByRegex(input.userMessage);
  const detectedLang = llmLang ?? regexLang;

  // Stickiness: once a non-English language is set, only switch BACK to
  // English if the LLM explicitly says "en". Pure-ASCII regex alone can't
  // override — short English terms in a Vietnamese conversation shouldn't
  // flip the session language.
  // Inverse stickiness: when the session is English and the LLM detects a
  // non-English language but the regex says English (pure ASCII message),
  // the user likely just used a foreign term in an English sentence
  // (e.g. "do you have chia turn?"). Don't flip.
  const currentLang = state.session.language;
  const llmSaysNonEnButRegexSaysEn =
    currentLang === 'en' &&
    llmLang &&
    llmLang !== 'en' &&
    regexLang === 'en';
  const shouldSwitch =
    detectedLang &&
    detectedLang !== currentLang &&
    !llmSaysNonEnButRegexSaysEn &&
    !(currentLang !== 'en' && detectedLang === 'en' && !llmLang);

  if (shouldSwitch) {
    state = {
      ...state,
      session: { ...state.session, language: detectedLang },
    };
  }

  const stageBefore = state.session.stage;
  const updated = applyTurnUpdate({
    state,
    extraction: extractionResult.extraction,
    userMessage: input.userMessage,
    selectedChips: input.selectedChips,
  });
  state = updated.state;

  const decision = decideResponseContext({
    state,
    userMessage: input.userMessage,
    changedPainCodes: updated.changedPainCodes,
    changedTopics: updated.changedTopics,
    extraction: extractionResult.extraction,
    stageTransition: updated.stageTransition,
  });

  const generation = await generateStageResponse(state, decision.responseContext, input.userMessage);
  let hookInjected = decision.hookInjected;

  const { escalationCategory: escCat, escalationLevel: escLvl } = decision.responseContext;
  if (escCat && escLvl && escLvl >= 2) {
    sendEscalationEmail(input.conversationId, input.userMessage, escCat, escLvl);
  }

  if (hookInjected) {
    state = {
      ...state,
      session: {
        ...state.session,
        hookCount: state.session.hookCount + 1,
      },
    };
    const painCode = updated.changedPainCodes.find((code) => state.pains[code]?.status === 'confirmed');
    if (painCode) {
      state = {
        ...state,
        pains: {
          ...state.pains,
          [painCode]: {
            ...state.pains[painCode],
            hookPainted: true,
          },
        },
      };
      const topicId = state.pains[painCode].fromTopic;
      if (topicId) {
        state = {
          ...state,
          topics: {
            ...state.topics,
            [topicId]: {
              ...state.topics[topicId],
              hookPainted: true,
            },
          },
        };
      }
    }
  }

  if (decision.responseContext.stage === 'HOOK_MODE' && decision.responseContext.hookQuestionId) {
    const exists = state.session.hookQuestionsAsked.includes(decision.responseContext.hookQuestionId);
    if (!exists) {
      state = {
        ...state,
        session: {
          ...state.session,
          hookQuestionsAsked: [...state.session.hookQuestionsAsked, decision.responseContext.hookQuestionId],
        },
      };
    }
  }

  if (decision.responseContext.stage === 'VALUE_MODE') {
    for (const painCode of Object.keys(state.pains)) {
      if (state.pains[painCode].status === 'confirmed' && !state.pains[painCode].solutionShown) {
        state = {
          ...state,
          pains: {
            ...state.pains,
            [painCode]: {
              ...state.pains[painCode],
              solutionShown: true,
            },
          },
        };
      }
    }
  }

  state = appendHistory(state, 'assistant', generation.text);

  const turnLog: TurnLog = {
    id: makeId('fflog'),
    turn: state.session.turnCount,
    userMessage: input.userMessage,
    selectedChips: input.selectedChips ?? [],
    extraction: extractionResult.extraction,
    changedPainCodes: updated.changedPainCodes,
    changedTopics: updated.changedTopics,
    stageBefore,
    stageAfter: state.session.stage,
    stageTransition: updated.stageTransition,
    hookInjected,
    responseContext: decision.responseContext,
    timings: {
      extractMs: extractionResult.durationMs,
      generateMs: generation.durationMs,
      totalMs: Date.now() - totalStart,
    },
    createdAt: new Date().toISOString(),
  };

  state = {
    ...state,
    turnLogs: [...state.turnLogs, turnLog].slice(-100),
  };

  await saveState(state);

  let chips = decision.responseContext.chipsToShow;

  if (generation.parsedChips && generation.parsedChips.length > 0) {
    const originalChips = decision.responseContext.chipsToShow;
    chips = generation.parsedChips
      .map((pc) => {
        const idx = pc.letter.charCodeAt(0) - 65;
        const orig = originalChips[idx];
        if (!orig) return null;
        return { id: orig.id, label: pc.label, painCodes: orig.painCodes };
      })
      .filter((c): c is NonNullable<typeof c> => c !== null);
    if (chips.length === 0) chips = originalChips;
  }

  const chipMode: 'single' | 'multi' =
    decision.responseContext.stage === 'FACTFINDER' && chips.length > 0
      ? 'multi'
      : chips.length > 0
        ? 'single'
        : 'single';

  return {
    message: generation.text,
    chips,
    chipMode,
    debug: {
      stage: state.session.stage,
      turnCount: state.session.turnCount,
      topics: state.topics,
      pains: state.pains,
      facts: state.facts,
      extraction: extractionResult.extraction,
      responseContext: decision.responseContext,
      stageTransition: updated.stageTransition,
      patternDetection: updated.patternDetection,
      hookInjected,
      timings: {
        extractMs: extractionResult.durationMs,
        generateMs: generation.durationMs,
        totalMs: Date.now() - totalStart,
      },
      turnLogs: state.turnLogs,
    },
  };
}
