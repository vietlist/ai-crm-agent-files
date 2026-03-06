/**
 * Reel Caption Builder — SRT from Polly Speech Marks
 *
 * Two strategies:
 *   1. Primary: Parse Polly speech marks (JSONL with word timestamps) into
 *      tightly-synced 3-word SRT cues.
 *   2. Fallback: Split voiceover script text into evenly-spaced 3-word chunks.
 *
 * Caption style matches ads-marketing/lexi-caption-builder.ts:
 *   Noto Sans Bold, white with black outline, top-aligned.
 */

const WORDS_PER_CUE = 3;

// ── Polly speech mark types ─────────────────────────────────

interface PollySpeechMark {
  time: number;   // milliseconds
  type: string;   // "word" | "sentence" | "ssml" | "viseme"
  start: number;  // character offset start
  end: number;    // character offset end
  value: string;  // the word/text
}

// ── SRT timestamp formatter ─────────────────────────────────

function toTimestamp(seconds: number): string {
  const whole = Math.max(0, seconds);
  const hrs = Math.floor(whole / 3600).toString().padStart(2, '0');
  const mins = Math.floor((whole / 60) % 60).toString().padStart(2, '0');
  const secs = Math.floor(whole % 60).toString().padStart(2, '0');
  const ms = Math.floor((whole - Math.floor(whole)) * 1000).toString().padStart(3, '0');
  return `${hrs}:${mins}:${secs},${ms}`;
}

// ── Primary: SRT from Polly speech marks ────────────────────

export function buildSrtFromSpeechMarks(speechMarksJson: string, totalDurationSec?: number): string | null {
  try {
    const marks = parseSpeechMarks(speechMarksJson);
    const wordMarks = marks.filter(m => m.type === 'word' && m.value.trim());
    if (wordMarks.length === 0) return null;

    const entries: string[] = [];
    let cueIndex = 1;

    for (let i = 0; i < wordMarks.length; i += WORDS_PER_CUE) {
      const group = wordMarks.slice(i, i + WORDS_PER_CUE);
      const startSec = group[0].time / 1000;

      // End time: start of next group, or estimated from duration
      let endSec: number;
      if (i + WORDS_PER_CUE < wordMarks.length) {
        endSec = wordMarks[i + WORDS_PER_CUE].time / 1000;
      } else if (totalDurationSec) {
        endSec = totalDurationSec;
      } else {
        // Estimate: last word time + 0.8s per word in group
        endSec = (group[group.length - 1].time / 1000) + group.length * 0.3;
      }

      const text = group.map(m => m.value).join(' ').toUpperCase();
      entries.push(`${cueIndex}\n${toTimestamp(startSec)} --> ${toTimestamp(endSec)}\n${text}\n`);
      cueIndex++;
    }

    return entries.join('\n');
  } catch {
    return null;
  }
}

function parseSpeechMarks(raw: string): PollySpeechMark[] {
  // Polly outputs JSONL (one JSON object per line)
  return raw
    .trim()
    .split('\n')
    .filter(line => line.trim())
    .map(line => JSON.parse(line) as PollySpeechMark);
}

// ── Fallback: SRT from text + estimated duration ────────────

export function buildSrtFromText(text: string, durationSec: number): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return `1\n${toTimestamp(0)} --> ${toTimestamp(Math.max(1, durationSec))}\n...\n`;
  }

  const entries: string[] = [];
  let cueIndex = 1;
  const totalCues = Math.ceil(words.length / WORDS_PER_CUE);
  const cueDuration = durationSec / totalCues;

  for (let i = 0; i < words.length; i += WORDS_PER_CUE) {
    const group = words.slice(i, i + WORDS_PER_CUE);
    const cueNum = Math.floor(i / WORDS_PER_CUE);
    const startSec = cueNum * cueDuration;
    const endSec = (cueNum + 1) * cueDuration;

    const line = group.join(' ').toUpperCase();
    entries.push(`${cueIndex}\n${toTimestamp(startSec)} --> ${toTimestamp(endSec)}\n${line}\n`);
    cueIndex++;
  }

  return entries.join('\n');
}

// ── Public entry point ──────────────────────────────────────

/**
 * Build SRT content from speech marks (preferred) or text fallback.
 */
export function buildSrt(opts: {
  speechMarksJson?: string | null;
  voiceoverScript: string;
  durationSec: number;
}): string {
  if (opts.speechMarksJson) {
    const srt = buildSrtFromSpeechMarks(opts.speechMarksJson, opts.durationSec);
    if (srt) return srt;
  }
  return buildSrtFromText(opts.voiceoverScript, opts.durationSec);
}
