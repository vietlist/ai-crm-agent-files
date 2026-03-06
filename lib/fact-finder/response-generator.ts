import { generateText } from '@/lib/(atoms)/ai/bedrock';
import {
  buildColdContactPrompt,
  buildFactfinderPrompt,
  buildHookModePrompt,
  buildNurturePrompt,
  buildPainSummaryPrompt,
  buildTrialInvitePrompt,
  buildValueModePrompt,
} from './prompt-bank';
import type { ConversationState, ResponseContext } from './types';

export interface ParsedChip {
  letter: string;
  label: string;
}

export interface GeneratedResponse {
  text: string;
  durationMs: number;
  parsedChips?: ParsedChip[];
}

// Bold or heading labels the LLM uses as section dividers.
const SECTION_LABEL_RE =
  /^(?:#{1,3}\s*|\*{1,2})?\s*(Conversation History|Discovery Context|Objection Classification|Objection Detected|Response|Analysis|Context|Current Stage|Situation|Assessment|Classification Result|Internal Notes?|Reasoning|Approach|Strategy|Structure|KB Context|Visibility Hook|Suggestion Chips|Hard Rules?|Style Rules?|Brevity Cap|Variety Rule)\s*(?:[:—]\s*)?\*{0,2}\s*$/i;

// Context-dump lines the model uses for its reasoning.
const CONTEXT_LABEL_RE =
  /^(?:[-*]\s*)?\*{0,2}\s*(Conversation history|Current pain|Pattern|Classification|Owner mentioned|Active topic|Stage|Previous turn|Known pains|Current stage|Turn count|Language|Pains detected|Topic|User intent|Intent|Detected pains?|Naily|Assistant)\s*:?\s*\*{0,2}/i;

// Prompt instruction labels that should never appear in output.
// NB: Do NOT include bare "CHIPS" here — "CHIPS:" is the output marker parseChipsSection needs.
const INSTRUCTION_LABEL_RE =
  /^(?:\*{0,2})?\s*(?:CRITICAL|BANNED|ASSERT|EDUCATE|REDIRECT|REFRAME|GROUND|STABILIZER|FIRST WIN|CHIP PALETTE|SUGGESTION CHIPS)\s*(?:[:—(]|starters)/i;

function stripLabelPrefix(line: string): string {
  const trimmed = line.trim();

  // Code fence lines (``` or ~~~)
  if (/^[`~]{3}/.test(trimmed)) return '';

  const diagnosticPattern =
    /^(?:[-*]\s*)?(?:identify|pinpoint|assess|diagnose|clarify|map|surface|understand|explore|determine|evaluate|discover|uncover)\b[^:]{0,120}:\s*/i;
  if (diagnosticPattern.test(trimmed)) {
    return line.replace(diagnosticPattern, '').trimStart();
  }

  // "TYPE A (Trust Concern) — ...", "TYPE: B — NON-TRUST OBJECTION ...", "**Type**: TYPE B ..."
  if (/^(?:#{1,3}\s*)?\*{0,2}(?:OBJECTION\s+DETECTED[:\s]*)?TYPE:?\s*\*{0,2}:?\s*(?:TYPE\s*)?[A-Z]\b.*$/i.test(trimmed)) {
    return '';
  }

  if (/^(?:\*{1,2})?OBJECTION\s+DETECTED\b.*$/i.test(trimmed)) {
    return '';
  }

  // "Objection Type: B (Non-Trust)", "Objection Type B —", etc.
  if (/^(?:\*{0,2})\s*Objection\s+Type:?\s*[A-Z]\b.*$/i.test(trimmed)) {
    return '';
  }

  // Section labels: **Conversation History:**, ## RESPONSE, **Analysis**, etc.
  if (SECTION_LABEL_RE.test(trimmed)) return '';

  // Context-dump labels: "Owner mentioned: ...", "Stage: FACTFINDER", etc.
  if (CONTEXT_LABEL_RE.test(trimmed)) return '';

  // Prompt instruction labels: CRITICAL —, BANNED starters, ASSERT —, CHIPS:, etc.
  if (INSTRUCTION_LABEL_RE.test(trimmed)) return '';

  // LLM echoing user messages or internal notes: "Owner: ...", "- Owner is ...", "Owner mentioned ..."
  if (/^(?:[-*]\s*)?(?:\*{0,2})?\s*(?:Owner|User|Customer|Salon owner)\s*(?::|is\s|said\s|mentioned\s|wants?\s|asked\s)/i.test(trimmed)) return '';

  // Numbered instruction steps: "1) ASSERT — ...", "2) EDUCATE — ..."
  if (/^\d\)\s*(ASSERT|EDUCATE|REDIRECT|REFRAME|CONTEXT|GROUND|STABILIZER|FIRST WIN)\b/i.test(trimmed)) return '';

  // Generic bold-only label lines: **Something**: (nothing else meaningful)
  if (/^\*{2}[A-Z][^*]{1,40}\*{2}\s*[:—]?\s*$/.test(trimmed)) return '';

  return line;
}

/**
 * Strip entire code blocks (```...```) and all LLM analysis labels.
 */
function sanitizeRoboticLabels(text: string): string {
  // Pre-pass: strip fenced code blocks entirely (``` ... ```)
  let cleaned = text.replace(/```[\s\S]*?```/g, '');
  // Also handle unclosed code fences (``` with no closing)
  cleaned = cleaned.replace(/```[\s\S]*$/g, '');

  const lines = cleaned.split('\n');
  const filtered = lines
    .map((line) => stripLabelPrefix(line))
    .filter((line, index, arr) => {
      if (line.trim().length > 0) return true;
      const prev = arr[index - 1]?.trim().length ?? 0;
      const next = arr[index + 1]?.trim().length ?? 0;
      return prev > 0 && next > 0;
    });
  return filtered.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function isVerboseRedirect(text: string): boolean {
  const pointerIdx = text.indexOf('👉');
  if (pointerIdx < 0) return false;
  const redirect = text.slice(pointerIdx).split('\n')[0] ?? '';
  if (redirect.length <= 70) return false;
  const hasOptionList =
    /\bhay\b/i.test(redirect) ||
    /\bor\b/i.test(redirect) ||
    (redirect.match(/,/g) || []).length >= 3;
  return hasOptionList;
}

async function rewriteRedirect(text: string, language: string): Promise<string> {
  const pointerIdx = text.indexOf('👉');
  if (pointerIdx < 0) return text;

  const before = text.slice(0, pointerIdx);
  const afterPointer = text.slice(pointerIdx);
  const firstNewline = afterPointer.indexOf('\n');
  const redirectLine = firstNewline >= 0 ? afterPointer.slice(0, firstNewline) : afterPointer;
  const rest = firstNewline >= 0 ? afterPointer.slice(firstNewline) : '';

  const langName = language === 'vi' ? 'Vietnamese' : language === 'en' ? 'English' : language;
  const rewrite = await generateText(redirectLine, {
    model: 'llama',
    temperature: 0.1,
    maxTokens: 80,
    feature: 'fact-finder:response',
    systemPrompt: `You are a rewrite tool. Your ONLY job: condense the 👉 redirect question into ONE short question about ONE topic.
RULES:
- Remove ALL alternatives, options, and lists. Pick the single most relevant topic.
- You MUST write in ${langName}. Every word must be in ${langName}.
- Start with 👉. Maximum 15 words.
- Output ONLY the rewritten 👉 line. Nothing else.`,
  });

  if (rewrite.success && rewrite.text) {
    let cleaned = rewrite.text.trim().split('\n')[0] ?? '';
    if (!cleaned.startsWith('👉')) cleaned = '👉 ' + cleaned;
    if (!cleaned.endsWith('?')) cleaned += '?';
    return before + cleaned + rest;
  }

  return text;
}

async function bridgeRedirect(text: string, userMessage: string, language: string, productKB?: string): Promise<string> {
  const pointerIdx = text.indexOf('👉');
  if (pointerIdx < 0) return text;

  const before = text.slice(0, pointerIdx);
  const afterPointer = text.slice(pointerIdx);
  const firstNewline = afterPointer.indexOf('\n');
  const redirectLine = firstNewline >= 0 ? afterPointer.slice(0, firstNewline) : afterPointer;
  const rest = firstNewline >= 0 ? afterPointer.slice(firstNewline) : '';

  const langName = language === 'vi' ? 'Vietnamese' : language === 'en' ? 'English' : language;
  const kbHint = productKB ? `\nCONTEXT: ${productKB.slice(0, 200)}` : '';
  const rewrite = await generateText(
    `USER ASKED: ${userMessage}${kbHint}\nFOLLOW-UP TO BRIDGE: ${redirectLine}`,
    {
      model: 'llama',
      temperature: 0.1,
      maxTokens: 80,
      feature: 'fact-finder:response',
      systemPrompt: `You prepend a short bridge phrase to a follow-up question. The user asked a product question; the follow-up shifts to a discovery topic. Your job: add a 3-8 word bridge at the START that references the user's topic, then keep the ORIGINAL follow-up question unchanged.

PATTERN: "👉 [bridge phrase], [original follow-up question]"

CRITICAL RULES:
- You MUST write entirely in ${langName}. Every word must be in ${langName}.
- The follow-up question MUST stay the same topic — do NOT replace it with the user's question.
- Output exactly ONE line starting with 👉. No second 👉.
- Maximum 25 words total.
- Use the user's EXACT terminology in the bridge phrase. Do NOT interpret, translate, or paraphrase domain terms. If the user said "chia turn", write "chia turn" — NOT "chia seeds" or any other interpretation.`,
    },
  );

  if (rewrite.success && rewrite.text) {
    let cleaned = rewrite.text.trim().split('\n')[0] ?? '';
    cleaned = cleaned.replace(/👉/g, '').trim();
    cleaned = '👉 ' + cleaned;
    if (!cleaned.endsWith('?')) cleaned += '?';

    const hasHallucination =
      /chia seed/i.test(cleaned) ||
      (cleaned.length > redirectLine.length * 1.8);
    if (hasHallucination) return text;

    return before + cleaned + rest;
  }

  return text;
}

function collapseDoubleQuestions(text: string): string {
  const firstIdx = text.indexOf('👉');
  if (firstIdx < 0) return text;

  const secondIdx = text.indexOf('👉', firstIdx + 1);
  let working = text;
  if (secondIdx > firstIdx) {
    working = text.slice(0, secondIdx).replace(/\s+$/, '');
  }

  const pointerIdx = working.indexOf('👉');
  const before = working.slice(0, pointerIdx);
  const after = working.slice(pointerIdx);

  const sentences = before.split(/(?<=[.?!])\s+/);
  const cleaned = sentences.filter((s) => !s.trim().endsWith('?'));

  const rejoined = cleaned.join(' ').replace(/\s+$/, '');
  return `${rejoined}\n\n${after}`;
}

function cleanChipLabel(raw: string): string {
  return raw
    .replace(/^["']|["']$/g, '')
    .replace(/\[id:[^\]]*\]/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function stripTrailingArtifacts(text: string): string {
  return text.replace(/[\s\-*]+$/, '').trimEnd();
}

function parseChipsSection(raw: string): { text: string; chips: ParsedChip[] } {
  const chipIdx = raw.indexOf('CHIPS:');
  if (chipIdx >= 0) {
    const text = stripTrailingArtifacts(raw.slice(0, chipIdx));
    const chipBlock = raw.slice(chipIdx + 'CHIPS:'.length);
    const chips: ParsedChip[] = [];
    const linePattern = /^([A-Z]):\s*(.+)/;

    for (const line of chipBlock.split('\n')) {
      const m = line.trim().match(linePattern);
      if (m && m[2].toUpperCase() !== 'SKIP') {
        const label = cleanChipLabel(m[2]);
        if (label) chips.push({ letter: m[1], label });
      }
    }
    if (chips.length > 0) return { text, chips };
  }

  // Fallback: chips inline after 👉 question (no CHIPS: header).
  // Matches lines like "A: Something  B: Something else  C: Third option"
  // or separate lines starting with "A: ..."
  const multiLinePattern = /(?:^|\n)\s*A:\s*.+(?:\n\s*B:\s*.+)?(?:\n\s*C:\s*.+)?/;
  const singleLinePattern = /(?:^|\n)\s*A:\s*.+(?:\s+B:\s*.+)?(?:\s+C:\s*.+)?/;
  const inlineMatch = raw.match(multiLinePattern) || raw.match(singleLinePattern);
  if (inlineMatch) {
    const matchStart = raw.indexOf(inlineMatch[0]);
    const textBefore = stripTrailingArtifacts(raw.slice(0, matchStart));
    const chipText = inlineMatch[0];
    const chips: ParsedChip[] = [];
    for (const line of chipText.split('\n')) {
      const lineMatch = line.trim().match(/^([A-Z]):\s*(.+)/);
      if (lineMatch) {
        const label = cleanChipLabel(lineMatch[2]);
        if (label && label.toUpperCase() !== 'SKIP') {
          chips.push({ letter: lineMatch[1], label });
        }
      }
    }
    if (chips.length === 0) {
      const allChips = chipText.matchAll(/([A-Z]):\s*([^A-Z:]+?)(?=\s+[A-Z]:|$)/g);
      for (const m of allChips) {
        const label = cleanChipLabel(m[2]);
        if (label && label.toUpperCase() !== 'SKIP') {
          chips.push({ letter: m[1], label });
        }
      }
    }
    if (chips.length >= 2) {
      const textAfter = raw.slice(matchStart + inlineMatch[0].length).trim();
      const combinedText = textAfter
        ? `${textBefore}\n\n${textAfter}`
        : textBefore;
      return { text: stripTrailingArtifacts(combinedText), chips };
    }
  }

  return { text: stripTrailingArtifacts(raw), chips: [] };
}

const BANNED_PHRASES_PATTERN =
  /\bhonestly\b|\bto be honest\b|\btruthfully\b|\breal talk\b/gi;

const BANNED_OPENERS_PATTERN =
  /^(?:got it|gotcha|okay got it|i hear ya|yeah totally|makes sense honestly|real talk|ah,|ah —|ah so|ah okay|ah yeah|ah –)\s*/i;

const REGION_BANNED_CHANNELS = /\bZalo\b/gi;

const VI_EXCLUSIVE_CHARS = /[\u1E00-\u1EFF\u0102\u0103\u01A0\u01A1\u01AF\u01B0]/;
const VI_DIACRITICS_CHARS = /[\u00C0-\u024F]/g;

function isWrongLanguage(text: string, expectedLang: string): boolean {
  if (expectedLang === 'en') {
    if (VI_EXCLUSIVE_CHARS.test(text)) return true;
    const diacriticMatches = text.match(VI_DIACRITICS_CHARS);
    if (diacriticMatches && diacriticMatches.length >= 3) return true;
  }
  return false;
}

function fixVietnamesePronouns(text: string, language: string): string {
  if (language !== 'vi') return text;
  let fixed = text;
  fixed = fixed.replace(/(?<!bực )\bmình\b/gi, 'anh/chị');
  // "bạn" → "anh/chị" (preserve "bạn bè" = friends)
  fixed = fixed.replace(/\bbạn(?!\s*bè)\b/gi, 'anh/chị');
  fixed = fixed.replace(/\bchúng ta\b/g, 'chúng tôi');
  fixed = fixed.replace(/\bChúng ta\b/g, 'Chúng tôi');
  const placeholder = '\x00CHUNGTOI\x00';
  fixed = fixed.replace(/\bchúng tôi\b/gi, placeholder);
  fixed = fixed.replace(/\bTôi\b/g, 'Chúng tôi');
  fixed = fixed.replace(/\btôi\b/g, 'chúng tôi');
  fixed = fixed.replace(new RegExp(placeholder, 'gi'), 'chúng tôi');
  fixed = fixed.replace(/\bChúng chúng tôi\b/g, 'Chúng tôi');
  fixed = fixed.replace(/\bchúng chúng tôi\b/g, 'chúng tôi');
  fixed = fixed.replace(/(^|[.!?]\s+)chúng tôi/gm, (_m, p) => p + 'Chúng tôi');
  fixed = fixed.replace(/(^|[\n])chúng tôi/g, (_m, p) => p + 'Chúng tôi');
  fixed = fixed.replace(/^(- )chúng tôi/gm, '$1Chúng tôi');
  return fixed;
}

function stripBannedChannels(text: string): string {
  if (!REGION_BANNED_CHANNELS.test(text)) return text;
  REGION_BANNED_CHANNELS.lastIndex = 0;
  return text
    .replace(/,?\s*Zalo\s*,?/gi, ', ')
    .replace(/Zalo,?\s*/gi, '')
    .replace(/,\s*,/g, ',')
    .replace(/,\s*\)/g, ')')
    .replace(/\(\s*,/g, '(')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function containsBannedPhrases(text: string): boolean {
  BANNED_PHRASES_PATTERN.lastIndex = 0;
  if (BANNED_PHRASES_PATTERN.test(text)) return true;
  const firstLine = text.split('\n')[0]?.trim() ?? '';
  BANNED_OPENERS_PATTERN.lastIndex = 0;
  return BANNED_OPENERS_PATTERN.test(firstLine);
}

function stripBannedPhrases(text: string): string {
  let cleaned = text;

  const lines = cleaned.split('\n');
  if (lines.length > 0) {
    lines[0] = lines[0].replace(
      /^(?:Got it|Gotcha|Okay got it|I hear ya|Yeah totally|Makes sense honestly|Real talk|Ah,|Ah —|Ah –|Ah so|Ah okay|Ah yeah)\s*/i,
      '',
    );
    if (lines[0].length > 0) {
      lines[0] = lines[0].charAt(0).toUpperCase() + lines[0].slice(1);
    }
  }
  cleaned = lines.join('\n');

  cleaned = cleaned
    .replace(/(?:^|\.\s+)(?:Honestly|To be honest|Truthfully),?\s*/gm, (match) => {
      const leadDot = match.match(/^(\.\s+)/);
      return leadDot ? leadDot[1] : '';
    })
    .replace(/\s*—?\s*(?:honestly|to be honest|truthfully|real talk),?\s*/gi, ' ')
    .replace(/[^\S\r\n]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return cleaned;
}

function fallbackQuestionForStage(stage: ResponseContext['stage']): string {
  if (stage === 'PAIN_SUMMARY') return '👉 Does this summary match what you are dealing with?';
  if (stage === 'VALUE_MODE') return '👉 Which of these would you like to explore first?';
  if (stage === 'HOOK_MODE') return '👉 If this ran automatically, what would change first for you?';
  if (stage === 'TRIAL_INVITE') return '👉 Would you like to try this flow in your salon?';
  if (stage === 'FACTFINDER' || stage === 'COLD_CONTACT') {
    return '👉 What part of this causes the most pressure in your day right now?';
  }
  return '';
}

const EXIT_TEMPLATES_EN = [
  "Understood — whenever you're free, we can pick up right where we left off.",
  "No worries — everything we covered is saved. Just come back when it works for you.",
  "Got it — we'll be here whenever you're ready to continue.",
  "All good — your conversation is saved and we can resume anytime.",
  "Sounds good — reach out whenever timing works better and we'll pick right back up.",
];

const EXIT_TEMPLATES_VI = [
  'Hiểu rồi — khi nào anh/chị rảnh, chúng tôi có thể tiếp tục từ đúng chỗ này.',
  'Không sao — toàn bộ nội dung trao đổi đã được lưu lại. Khi nào thuận tiện, chúng tôi tiếp tục ngay.',
  'Được rồi — chúng tôi luôn ở đây khi anh/chị sẵn sàng quay lại.',
  'Hoàn toàn hiểu — cuộc trò chuyện đã được lưu, anh/chị có thể quay lại bất cứ lúc nào.',
  'Không vấn đề gì — khi nào rảnh hơn, chúng tôi tiếp tục từ chỗ này.',
];

async function generateExitLine(language: string, _turnCount?: number): Promise<string> {
  const templates = language === 'vi' ? EXIT_TEMPLATES_VI : EXIT_TEMPLATES_EN;
  const base = templates[Math.floor(Math.random() * templates.length)];
  try {
    const langName = language === 'vi' ? 'Vietnamese' : 'English';
    const rewritten = await generateText(base, {
      model: 'llama',
      temperature: 0.7,
      maxTokens: 60,
      feature: 'fact-finder:response',
      systemPrompt:
        `Rewrite this exit message with slightly different wording. Keep the EXACT same meaning and tone: warm, professional, brief. ` +
        `Write entirely in ${langName}. Output ONLY the rewritten single sentence — nothing else. ` +
        `Do NOT add questions, emojis, or extra sentences.`,
    });
    if (rewritten.success && rewritten.text) {
      const cleaned = rewritten.text.trim().replace(/^["']|["']$/g, '');
      if (cleaned.length > 10 && cleaned.length < 200) return cleaned;
    }
  } catch { /* fallback */ }
  return base;
}

export async function generateStageResponse(
  state: ConversationState,
  responseContext: ResponseContext,
  userMessage: string,
): Promise<GeneratedResponse> {
  const startedAt = Date.now();
  let promptPack;

  if (responseContext.stage === 'NURTURE' && responseContext.isExitTurn) {
    const exitLine = await generateExitLine(state.session.language, state.turnLogs.length);
    return { text: exitLine, durationMs: Date.now() - startedAt };
  }

  if (responseContext.stage === 'PAIN_SUMMARY') {
    promptPack = buildPainSummaryPrompt(responseContext, userMessage, state.session.language);
  } else if (responseContext.stage === 'VALUE_MODE') {
    promptPack = buildValueModePrompt(responseContext, userMessage, state.session.language);
  } else if (responseContext.stage === 'HOOK_MODE') {
    promptPack = buildHookModePrompt(responseContext, userMessage, state.session.language);
  } else if (responseContext.stage === 'TRIAL_INVITE') {
    promptPack = buildTrialInvitePrompt(responseContext, userMessage, state.session.language);
  } else if (responseContext.stage === 'NURTURE') {
    promptPack = buildNurturePrompt(responseContext, userMessage, state.session.language);
  } else if (state.session.stage === 'COLD_CONTACT') {
    promptPack = buildColdContactPrompt(state, userMessage);
  } else {
    promptPack = buildFactfinderPrompt(responseContext, userMessage, state.session.language);
  }

  const needsMoreVariety =
    state.session.stage === 'COLD_CONTACT' || responseContext.stage === 'FACTFINDER';
  const temperature = needsMoreVariety ? 0.45 : 0.2;

  let result = await generateText(promptPack.user, {
    model: 'sonnet',
    temperature,
    maxTokens: 700,
    systemPrompt: promptPack.system,
    feature: 'fact-finder:response',
  });

  if (result.success && result.text && containsBannedPhrases(result.text)) {
    const retry = await generateText(promptPack.user, {
      model: 'sonnet',
      temperature: Math.min(temperature + 0.15, 0.7),
      maxTokens: 700,
      systemPrompt: promptPack.system + '\n\nCRITICAL REMINDER: These words are ABSOLUTELY FORBIDDEN — do NOT use them anywhere: "got it", "gotcha", "okay got it", "i hear ya", "yeah totally", "makes sense honestly", "real talk", "honestly", "to be honest", "truthfully". Rephrase completely.',
      feature: 'fact-finder:response',
    });
    if (retry.success && retry.text) {
      result = retry;
    }
  }

  if (result.success && result.text && isWrongLanguage(result.text, state.session.language)) {
    const langLabel = state.session.language === 'en' ? 'English' : state.session.language;
    const retry = await generateText(promptPack.user, {
      model: 'sonnet',
      temperature: Math.min(temperature + 0.1, 0.5),
      maxTokens: 700,
      systemPrompt: promptPack.system + `\n\nCRITICAL: Your previous response was in the WRONG language. The session language is ${langLabel}. You MUST write your ENTIRE response in ${langLabel}. If the user used a foreign term, explain it in ${langLabel} — do NOT switch to another language. Rewrite completely in ${langLabel}.`,
      feature: 'fact-finder:response',
    });
    if (retry.success && retry.text && !isWrongLanguage(retry.text, state.session.language)) {
      result = retry;
    }
  }

  if (!result.success || !result.text) {
    const fallbackQuestion = fallbackQuestionForStage(responseContext.stage) || responseContext.questionToAsk;
    return {
      text: fallbackQuestion,
      durationMs: Date.now() - startedAt,
    };
  }

  let rawText = fixVietnamesePronouns(
    stripBannedChannels(stripBannedPhrases(sanitizeRoboticLabels(result.text.trim()))),
    state.session.language,
  )
    .replace(/^(?:---+|___+|\*\*\*+)\s*\n?/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  let parsedChips: ParsedChip[] | undefined;
  const parsed = parseChipsSection(rawText);
  rawText = parsed.text;
  if (parsed.chips.length > 0) {
    parsedChips = parsed.chips;
  }

  let text = rawText;

  if (state.session.stage === 'COLD_CONTACT') {
    text = text
      .replace(/^[-*]\s+/gm, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1');
  }

  text = collapseDoubleQuestions(text);

  if (isVerboseRedirect(text)) {
    text = await rewriteRedirect(text, state.session.language);
  }

  const hasFollowUpPointer = text.includes('👉');
  const isAcceptanceLock = responseContext.questionToAsk.startsWith('ACCEPTANCE_LOCK');
  const shouldHaveQuestion =
    responseContext.stage !== 'NURTURE' &&
    !isAcceptanceLock &&
    responseContext.questionToAsk.trim().length > 0;

  if (shouldHaveQuestion && !hasFollowUpPointer) {
    text = `${text}\n\n${fallbackQuestionForStage(responseContext.stage)}`;
  }

  // Belt-and-suspenders: strip leftover inline A:/B:/C: option blocks
  // that the chip parser didn't catch (e.g. each on its own line).
  const abcBlockRe = /(?:\n\s*A:\s+.+)(?:\n\s*B:\s+.+)(?:\n\s*C:\s+.+)?/;
  if (abcBlockRe.test(text)) {
    text = text.replace(abcBlockRe, '').replace(/\n{3,}/g, '\n\n').trim();
  }

  return {
    text,
    durationMs: Date.now() - startedAt,
    parsedChips,
  };
}
