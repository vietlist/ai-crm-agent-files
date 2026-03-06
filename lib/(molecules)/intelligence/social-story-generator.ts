/**
 * Social Story Generator
 *
 * Generates social-media-ready story content from ReviewInsight data:
 *   1. Sonnet writes the hook, voiceover script, caption, hashtags, and template hints
 *   2. Amazon Polly (Ruth, long-form) synthesizes the voiceover script into MP3
 *   3. Polly speech marks provide per-word timestamps for caption sync
 *   4. Audio + speech marks are uploaded to S3
 *   5. Everything is persisted to the SocialStory table
 *
 * Follows the retry + fallback pattern from smartreview-content.ts.
 */

import {
  PollyClient,
  SynthesizeSpeechCommand,
  type SynthesizeSpeechCommandInput,
} from '@aws-sdk/client-polly';
import { PrismaClient } from '@prisma/client';
import { generateJSON } from '@/lib/(atoms)/ai/bedrock';
import { uploadToS3 } from '@/lib/(atoms)/storage/s3';
import { env } from '@/lib/(atoms)/config/env';

const prisma = new PrismaClient();
const LOG = '[SocialStoryGenerator]';

// ── Types ──────────────────────────────────────────────────

export interface SocialStoryOutput {
  hook: string;
  voiceoverScript: string;
  caption: string;
  hashtags: string[];
  templateCategory: string;
  templateMood: string;
}

export interface StoryGenerateInput {
  reviewInsightId: string;
  businessId: number;
  salonName: string;
  city?: string;
  generatedBy?: 'manual' | 'auto';
}

export interface StoryGenerateResult {
  success: boolean;
  storyId?: string;
  alreadyExists?: boolean;
  error?: string;
}

// ── Polly client (singleton) ───────────────────────────────

let pollyClient: PollyClient | null = null;

function getPollyClient(): PollyClient {
  if (pollyClient) return pollyClient;
  if (!env.aws.accessKeyId || !env.aws.secretAccessKey) {
    throw new Error('AWS credentials not configured for Polly');
  }
  pollyClient = new PollyClient({
    region: env.aws.region || 'us-east-1',
    credentials: {
      accessKeyId: env.aws.accessKeyId,
      secretAccessKey: env.aws.secretAccessKey,
    },
  });
  return pollyClient;
}

// ── System prompt ──────────────────────────────────────────

const STORY_SYSTEM_PROMPT = `ROLE:
You are Naily, a friendly American salon assistant creating engaging social media stories from real client reviews.

VOICE PROFILE:
Write in warm, authentic American English. Sound like a real salon regular sharing a great experience — NOT a business advertisement.

STYLE RULES:
- Warm, relatable, slightly playful tone.
- Short conversational sentences.
- Focus on feelings and transformation, not price or specifics.
- Mention the salon name naturally but never as the hero.
- Avoid corporate language, hype claims, or fake enthusiasm.
- End with a soft, inviting CTA — never a hard sell.
- Voiceover script should be 30-45 seconds when read aloud (~75-110 words).
- Never include last names.
- Never include prices.
- Never imply medical claims.

OUTPUT JSON ONLY:
{
  "hook": "short 5-10 word opening hook for the reel",
  "voiceoverScript": "30-45 second narration script for text-to-speech (75-110 words)",
  "caption": "social media caption with emojis (2-4 sentences)",
  "hashtags": ["array", "of", "relevant", "hashtags"],
  "templateCategory": "nail_art | spa_relaxation | hair_styling | salon_ambiance | luxury_pampering",
  "templateMood": "relaxing | energetic | luxurious | warm | elegant"
}`;

// ── Main generation function ───────────────────────────────

export async function generateSocialStory(
  input: StoryGenerateInput,
): Promise<StoryGenerateResult> {
  const { reviewInsightId, businessId, salonName, city, generatedBy = 'manual' } = input;

  try {
    // Idempotency: check for existing story
    const existing = await prisma.socialStory.findUnique({
      where: {
        businessId_reviewInsightId: { businessId, reviewInsightId },
      },
    });
    if (existing) {
      return { success: true, storyId: existing.id, alreadyExists: true };
    }

    // Fetch the insight
    const insight = await prisma.reviewInsight.findUnique({
      where: { id: reviewInsightId },
    });
    if (!insight) {
      return { success: false, error: `ReviewInsight ${reviewInsightId} not found` };
    }
    if (insight.businessId !== businessId) {
      return { success: false, error: 'ReviewInsight does not belong to this business' };
    }

    // Generate story content via Sonnet
    const content = await generateStoryContent(insight, salonName, city);
    if (!content) {
      return { success: false, error: 'Failed to generate story content after retries' };
    }

    // Synthesize voiceover + speech marks via Polly
    const voiceoverSsml = wrapInSsml(content.voiceoverScript);
    const [audioBuffer, speechMarks] = await Promise.all([
      synthesizeVoiceover(voiceoverSsml),
      synthesizeSpeechMarks(content.voiceoverScript),
    ]);

    // Upload audio to S3
    const audioS3Key = `social-stories/${businessId}/${reviewInsightId}_voiceover.mp3`;
    const audioUpload = await uploadToS3(audioS3Key, audioBuffer, {
      contentType: 'audio/mpeg',
    });
    if (!audioUpload.success) {
      console.error(`${LOG} Voiceover upload failed: ${audioUpload.error}`);
    }

    // Upload speech marks to S3
    let marksS3Key: string | null = null;
    if (speechMarks) {
      marksS3Key = `social-stories/${businessId}/${reviewInsightId}_marks.json`;
      const marksUpload = await uploadToS3(marksS3Key, speechMarks, {
        contentType: 'application/json',
      });
      if (!marksUpload.success) {
        console.warn(`${LOG} Speech marks upload failed: ${marksUpload.error}`);
        marksS3Key = null;
      }
    }

    // Persist to DB
    const story = await prisma.socialStory.create({
      data: {
        businessId,
        reviewInsightId,
        hook: content.hook,
        voiceoverScript: content.voiceoverScript,
        voiceoverS3Key: audioUpload.success ? audioS3Key : null,
        speechMarksS3Key: marksS3Key,
        caption: content.caption,
        hashtags: content.hashtags,
        templateCategory: content.templateCategory,
        templateMood: content.templateMood,
        status: 'draft',
        generatedBy,
      },
    });

    console.log(`${LOG} Story created id=${story.id} for insight=${reviewInsightId} biz=${businessId}`);
    return { success: true, storyId: story.id };
  } catch (err: any) {
    console.error(`${LOG} Generation failed for insight=${reviewInsightId}:`, err.message);
    return { success: false, error: err.message };
  }
}

// ── Content generation (Sonnet with retry + fallback) ──────

async function generateStoryContent(
  insight: {
    reviewContent: string | null;
    serviceMentioned: string | null;
    technicianName: string | null;
    keyBenefitPhrase: string | null;
    emotionalTone: string | null;
    rating: number | null;
    reviewerName: string | null;
  },
  salonName: string,
  city?: string,
): Promise<SocialStoryOutput | null> {
  const reviewText = insight.reviewContent || 'Great experience!';
  const techLine = insight.technicianName ? `Technician: ${insight.technicianName}` : '';
  const cityLine = city ? `City: ${city}` : '';

  const userPrompt =
    `Salon: ${salonName}\n` +
    `${cityLine}\n` +
    `Service: ${insight.serviceMentioned || 'salon service'}\n` +
    `${techLine}\n` +
    `Rating: ${insight.rating ?? 5}/5\n` +
    `Key phrase: "${insight.keyBenefitPhrase || ''}"\n` +
    `Emotional tone: ${insight.emotionalTone || 'happy'}\n` +
    `Review: "${reviewText.slice(0, 500)}"\n\n` +
    `Generate the 6-key JSON now.`;

  // Attempt 1
  const attempt1 = await generateJSON<SocialStoryOutput>(userPrompt, {
    model: 'sonnet',
    systemPrompt: STORY_SYSTEM_PROMPT,
    temperature: 0.6,
    maxTokens: 1024,
    feature: 'intelligence:social-story',
  });

  if (attempt1.success && attempt1.data && isValidStory(attempt1.data)) {
    console.log(`${LOG} Content generated (attempt 1)`);
    return attempt1.data;
  }

  // Attempt 2 — strict retry
  console.warn(`${LOG} First attempt failed, retrying with strict prompt`);
  const retryPrompt =
    `Return ONLY valid JSON. Ensure all 6 keys exist.\n\n` +
    `Keys: hook, voiceoverScript, caption, hashtags, templateCategory, templateMood\n\n` +
    `Salon: ${salonName}\n` +
    `Service: ${insight.serviceMentioned || 'salon service'}\n` +
    `Review: "${reviewText.slice(0, 300)}"`;

  const attempt2 = await generateJSON<SocialStoryOutput>(retryPrompt, {
    model: 'sonnet',
    temperature: 0.2,
    maxTokens: 1024,
    feature: 'intelligence:social-story',
  });

  if (attempt2.success && attempt2.data && isValidStory(attempt2.data)) {
    console.log(`${LOG} Content generated (retry)`);
    return attempt2.data;
  }

  // Fallback — hardcoded safe template
  console.error(`${LOG} Both attempts failed, using fallback`);
  return buildFallbackContent(insight, salonName);
}

function isValidStory(data: unknown): data is SocialStoryOutput {
  if (!data || typeof data !== 'object') return false;
  const d = data as Record<string, unknown>;
  return (
    typeof d.hook === 'string' && d.hook.length > 0 &&
    typeof d.voiceoverScript === 'string' && d.voiceoverScript.length > 0 &&
    typeof d.caption === 'string' && d.caption.length > 0 &&
    Array.isArray(d.hashtags) &&
    typeof d.templateCategory === 'string' &&
    typeof d.templateMood === 'string'
  );
}

function buildFallbackContent(
  insight: { serviceMentioned: string | null; reviewerName: string | null; emotionalTone: string | null },
  salonName: string,
): SocialStoryOutput {
  const service = insight.serviceMentioned || 'salon service';
  return {
    hook: `That ${service.toLowerCase()} moment hits different`,
    voiceoverScript: `Sometimes you just need that perfect ${service.toLowerCase()}. One client walked into ${salonName} feeling tired, and walked out feeling like a whole new person. That's what a great salon experience is all about. Your moment is waiting.`,
    caption: `When the ${service.toLowerCase()} is just right. ✨ Nothing beats that fresh-from-the-salon feeling.`,
    hashtags: ['#SalonLife', '#SelfCare', '#NailyApproved', `#${salonName.replace(/[^a-zA-Z0-9]/g, '')}`],
    templateCategory: 'salon_ambiance',
    templateMood: 'warm',
  };
}

// ── SSML helpers ───────────────────────────────────────────

function escapeForSsml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wrapInSsml(text: string): string {
  return `<speak>${escapeForSsml(text)}</speak>`;
}

// ── Polly TTS helpers ──────────────────────────────────────

async function synthesizeVoiceover(ssml: string): Promise<Buffer> {
  const client = getPollyClient();

  const params: SynthesizeSpeechCommandInput = {
    Engine: 'long-form',
    VoiceId: 'Ruth',
    OutputFormat: 'mp3',
    LanguageCode: 'en-US',
    TextType: 'ssml',
    Text: ssml,
  };

  const command = new SynthesizeSpeechCommand(params);
  const response = await client.send(command);

  if (!response.AudioStream) {
    throw new Error('Polly returned empty AudioStream');
  }

  const chunks: Uint8Array[] = [];
  for await (const chunk of response.AudioStream as any) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * Generate speech marks (word/sentence timestamps) for caption sync.
 * Uses 'neural' engine because 'long-form' does not support speech marks.
 * Accepts plain text (not SSML) to avoid engine compatibility issues.
 */
async function synthesizeSpeechMarks(plainText: string): Promise<string | null> {
  try {
    const client = getPollyClient();

    const params: SynthesizeSpeechCommandInput = {
      Engine: 'neural',
      VoiceId: 'Ruth',
      OutputFormat: 'json',
      LanguageCode: 'en-US',
      TextType: 'text',
      Text: plainText,
      SpeechMarkTypes: ['word', 'sentence'],
    };

    const command = new SynthesizeSpeechCommand(params);
    const response = await client.send(command);

    if (!response.AudioStream) return null;

    const chunks: Uint8Array[] = [];
    for await (const chunk of response.AudioStream as any) {
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf-8');
  } catch (err: any) {
    console.warn(`${LOG} Speech marks synthesis failed: ${err.message}`);
    return null;
  }
}

// ── Query helpers ──────────────────────────────────────────

export async function getStories(
  businessId: number,
  opts?: { status?: string; limit?: number; offset?: number },
) {
  const { status, limit = 20, offset = 0 } = opts ?? {};
  const where: any = { businessId };
  if (status) where.status = status;

  return prisma.socialStory.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: limit,
    skip: offset,
    include: {
      reviewInsight: {
        select: {
          id: true,
          reviewContent: true,
          rating: true,
          reviewerName: true,
          serviceMentioned: true,
          emotionalTone: true,
        },
      },
    },
  });
}

export async function updateStoryStatus(
  storyId: string,
  status: string,
  reelData?: { reelS3Key: string; reelS3Url: string; reelDurationSec: number },
) {
  return prisma.socialStory.update({
    where: { id: storyId },
    data: {
      status,
      ...(reelData && {
        reelS3Key: reelData.reelS3Key,
        reelS3Url: reelData.reelS3Url,
        reelDurationSec: reelData.reelDurationSec,
      }),
    },
  });
}
