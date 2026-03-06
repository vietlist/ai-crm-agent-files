/**
 * Low-level FFMPEG wrapper for social story reel assembly.
 *
 * Uses child_process.execFile directly (no npm ffmpeg packages).
 * Adapted from ads-marketing/lexi-video-assembler.ts, simplified for the
 * single-template social story use case.
 */

import { promisify } from 'util';
import { execFile } from 'child_process';
import { access } from 'fs/promises';
import { dirname, join } from 'path';

const execFileAsync = promisify(execFile);

const LOG = '[FFMPEG]';

// ── Path resolution ─────────────────────────────────────────

export async function resolveFfmpegPath(): Promise<string> {
  const candidates = [
    process.env.FFMPEG_PATH,
    '/usr/local/bin/ffmpeg',
    '/opt/ffmpeg/ffmpeg',
    '/usr/bin/ffmpeg',
  ].filter(Boolean) as string[];

  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch { /* try next */ }
  }
  return 'ffmpeg';
}

export function resolveFfprobePath(ffmpegPath: string): string {
  if (ffmpegPath === 'ffmpeg') return 'ffprobe';
  return join(dirname(ffmpegPath), 'ffprobe');
}

// ── Core exec ───────────────────────────────────────────────

export async function runFfmpeg(args: string[], ffmpegPath: string): Promise<void> {
  await execFileAsync(ffmpegPath, args, {
    maxBuffer: 20 * 1024 * 1024,
    timeout: 180_000,
  });
}

// ── Probe duration ──────────────────────────────────────────

export async function probeDuration(filePath: string, ffprobePath: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync(ffprobePath, [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'csv=p=0',
      filePath,
    ], { timeout: 15_000 });
    const parsed = parseFloat(stdout.trim());
    return Number.isFinite(parsed) ? parsed : 0;
  } catch {
    return 0;
  }
}

// ── Loop short clip to target duration ──────────────────────

export async function loopToTarget(
  clipPath: string,
  targetSec: number,
  outputPath: string,
  ffmpegPath: string,
  crossfadeSec: number = 0.3,
): Promise<void> {
  const loopCount = Math.ceil(targetSec / 4) + 1;
  console.log(`${LOG} loopToTarget: ${targetSec.toFixed(1)}s (loops=${loopCount})`);

  await runFfmpeg([
    '-y',
    '-stream_loop', String(loopCount),
    '-i', clipPath,
    '-vf',
    `scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2,setsar=1,` +
    `fps=30,format=yuv420p,` +
    `trim=duration=${targetSec.toFixed(3)},setpts=PTS-STARTPTS,` +
    `fade=t=in:st=0:d=${crossfadeSec.toFixed(3)}`,
    '-c:v', 'libx264', '-preset', 'fast', '-crf', '23',
    '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
    '-an', outputPath,
  ], ffmpegPath);
}

// ── Extend video via stream_loop + trim (fast, no re-encode) ─

export async function extendToMatch(
  videoPath: string,
  targetSec: number,
  outputPath: string,
  ffmpegPath: string,
): Promise<void> {
  console.log(`${LOG} extendToMatch: ${targetSec.toFixed(1)}s`);
  await runFfmpeg([
    '-y',
    '-stream_loop', '-1',
    '-i', videoPath,
    '-t', targetSec.toFixed(3),
    '-c', 'copy',
    '-movflags', '+faststart',
    outputPath,
  ], ffmpegPath);
}

// ── Burn SRT captions into video ────────────────────────────

export async function burnCaptions(
  videoPath: string,
  srtPath: string,
  outputPath: string,
  ffmpegPath: string,
  forceStyle?: string,
): Promise<void> {
  const style = forceStyle ||
    'FontName=Noto Sans,Bold=1,FontSize=22,PrimaryColour=&H00FFFFFF,' +
    'OutlineColour=&H00000000,BorderStyle=1,Outline=2,Shadow=1,' +
    'Alignment=8,MarginL=40,MarginR=40,MarginV=30';

  const filter = `subtitles=${srtPath}:force_style='${style}'`;
  console.log(`${LOG} burnCaptions`);

  await runFfmpeg([
    '-y',
    '-i', videoPath,
    '-vf', filter,
    '-c:v', 'libx264', '-crf', '23', '-preset', 'fast',
    '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
    '-an',
    outputPath,
  ], ffmpegPath);
}

// ── Mux voiceover onto video ────────────────────────────────

export async function muxVoiceover(
  videoPath: string,
  voiceoverPath: string,
  outputPath: string,
  targetSec: number,
  ffmpegPath: string,
): Promise<boolean> {
  const ffprobePath = resolveFfprobePath(ffmpegPath);
  const voDuration = await probeDuration(voiceoverPath, ffprobePath);
  if (voDuration <= 0) return false;

  const tempo = voDuration / targetSec;
  const clamped = Math.max(0.5, Math.min(1.1, tempo));
  const needsTempo = Math.abs(clamped - 1.0) > 0.02;
  const tempoFilter = needsTempo ? `atempo=${clamped.toFixed(4)}` : 'anull';

  console.log(`${LOG} muxVoiceover: vo=${voDuration.toFixed(1)}s target=${targetSec.toFixed(1)}s tempo=${clamped.toFixed(3)}`);

  await runFfmpeg([
    '-y',
    '-i', videoPath,
    '-i', voiceoverPath,
    '-filter:a', tempoFilter,
    '-c:v', 'copy',
    '-c:a', 'aac', '-b:a', '128k',
    '-t', targetSec.toFixed(3),
    '-movflags', '+faststart',
    outputPath,
  ], ffmpegPath);
  return true;
}
