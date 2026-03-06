/**
 * Reel Assembler — Full FFMPEG pipeline for social story reels.
 *
 * Pipeline:
 *   1. Load SocialStory from DB
 *   2. Select template video by category/mood
 *   3. Download assets from S3 (template, voiceover, speech marks)
 *   4. FFMPEG: loop template → burn SRT captions → mux voiceover
 *   5. Upload final reel to S3
 *   6. Update SocialStory record
 *   7. Clean up temp dir
 */

import { mkdtemp, writeFile, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { PrismaClient } from '@prisma/client';
import { downloadFromS3, uploadToS3 } from '@/lib/(atoms)/storage/s3';
import {
  resolveFfmpegPath,
  resolveFfprobePath,
  probeDuration,
  loopToTarget,
  burnCaptions,
  muxVoiceover,
} from '@/lib/(atoms)/video/ffmpeg';
import { buildSrt } from './reel-caption-builder';

const prisma = new PrismaClient();
const LOG = '[ReelAssembler]';

// ── Result type ─────────────────────────────────────────────

export interface ReelResult {
  success: boolean;
  reelS3Key?: string;
  reelS3Url?: string;
  reelDurationSec?: number;
  error?: string;
}

// ── Template selection ──────────────────────────────────────

const TEMPLATE_PREFIX = 'social-story-templates/';

const TEMPLATE_MAP: Record<string, string> = {
  'warm': 'salon_warm.mp4',
  'relaxing': 'salon_warm.mp4',
  'luxurious': 'salon_warm.mp4',
  'elegant': 'salon_warm.mp4',
  'energetic': 'salon_energetic.mp4',
};

const DEFAULT_TEMPLATE = 'salon_warm.mp4';

function selectTemplate(category?: string | null, mood?: string | null): string {
  const key = mood?.toLowerCase() || category?.toLowerCase() || '';
  const file = TEMPLATE_MAP[key] || DEFAULT_TEMPLATE;
  return `${TEMPLATE_PREFIX}${file}`;
}

// ── Main assembly function ──────────────────────────────────

export async function assembleReel(
  storyId: string,
  businessId: number,
): Promise<ReelResult> {
  const story = await prisma.socialStory.findUnique({ where: { id: storyId } });
  if (!story) {
    return { success: false, error: `Story ${storyId} not found` };
  }
  if (!story.voiceoverS3Key) {
    return { success: false, error: 'Story has no voiceover S3 key' };
  }

  const ffmpegPath = await resolveFfmpegPath();
  const ffprobePath = resolveFfprobePath(ffmpegPath);
  const workDir = await mkdtemp(join(tmpdir(), 'reel-assemble-'));

  try {
    // ── 1. Download assets from S3 ──

    console.log(`${LOG} Downloading assets for story=${storyId}`);

    const templateS3Key = selectTemplate(story.templateCategory, story.templateMood);
    const [templateBuf, voiceoverBuf, speechMarksBuf] = await Promise.all([
      downloadFromS3(templateS3Key),
      downloadFromS3(story.voiceoverS3Key),
      story.speechMarksS3Key ? downloadFromS3(story.speechMarksS3Key) : Promise.resolve(null),
    ]);

    if (!templateBuf) {
      return { success: false, error: `Template video not found in S3: ${templateS3Key}` };
    }
    if (!voiceoverBuf) {
      return { success: false, error: `Voiceover not found in S3: ${story.voiceoverS3Key}` };
    }

    // ── 2. Write assets to temp dir ──

    const templatePath = join(workDir, 'template.mp4');
    const voiceoverPath = join(workDir, 'voiceover.mp3');
    await writeFile(templatePath, templateBuf);
    await writeFile(voiceoverPath, voiceoverBuf);

    const speechMarksJson = speechMarksBuf ? speechMarksBuf.toString('utf-8') : null;

    // ── 3. Probe voiceover duration ──

    const voDuration = await probeDuration(voiceoverPath, ffprobePath);
    if (voDuration <= 0) {
      return { success: false, error: 'Voiceover has zero duration' };
    }

    const templateDuration = await probeDuration(templatePath, ffprobePath);
    // Target = voiceover length + 1s buffer for fade
    const targetDuration = voDuration + 1.0;

    console.log(`${LOG} vo=${voDuration.toFixed(1)}s template=${templateDuration.toFixed(1)}s target=${targetDuration.toFixed(1)}s`);

    // ── 4. Loop/extend template to target duration ──

    let videoPath = templatePath;
    if (targetDuration > templateDuration + 0.5) {
      const loopedPath = join(workDir, 'looped.mp4');
      await loopToTarget(templatePath, targetDuration, loopedPath, ffmpegPath);
      videoPath = loopedPath;
    }

    // ── 5. Build SRT captions ──

    const srtContent = buildSrt({
      speechMarksJson,
      voiceoverScript: story.voiceoverScript,
      durationSec: voDuration,
    });

    const srtPath = join(workDir, 'captions.srt');
    await writeFile(srtPath, srtContent, 'utf-8');

    // ── 6. Burn captions into video ──

    const captionedPath = join(workDir, 'captioned.mp4');
    await burnCaptions(videoPath, srtPath, captionedPath, ffmpegPath);

    // ── 7. Mux voiceover onto captioned video ──

    const finalPath = join(workDir, 'final.mp4');
    const muxOk = await muxVoiceover(
      captionedPath,
      voiceoverPath,
      finalPath,
      targetDuration,
      ffmpegPath,
    );

    const outputPath = muxOk ? finalPath : captionedPath;

    // ── 8. Probe final duration and upload ──

    const finalDuration = await probeDuration(outputPath, ffprobePath);
    const finalBuffer = await readFile(outputPath);

    const reelS3Key = `social-stories/${businessId}/${storyId}_reel.mp4`;
    const upload = await uploadToS3(reelS3Key, finalBuffer, {
      contentType: 'video/mp4',
      cacheControl: 'public, max-age=31536000',
    });

    if (!upload.success || !upload.url) {
      return { success: false, error: `S3 upload failed: ${upload.error}` };
    }

    console.log(`${LOG} Reel uploaded: ${reelS3Key} (${finalDuration.toFixed(1)}s, ${(finalBuffer.length / 1024).toFixed(0)}KB)`);

    return {
      success: true,
      reelS3Key,
      reelS3Url: upload.url,
      reelDurationSec: finalDuration > 0 ? finalDuration : targetDuration,
    };
  } catch (err: any) {
    console.error(`${LOG} Assembly failed for story=${storyId}:`, err.message);
    return { success: false, error: err.message };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
