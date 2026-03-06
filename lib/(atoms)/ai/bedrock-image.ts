/**
 * CMS Image Generation Service
 *
 * Two-stage pipeline:
 *   1. Sonnet generates a detailed image prompt from business/page context
 *   2. Google Imagen 4 (Vertex AI) renders the image from that prompt
 *
 * The result is raw PNG bytes ready for S3 upload.
 *
 * Uses the same Imagen 4 infrastructure as ads-marketing.
 */

import { GoogleAuth } from 'google-auth-library';
import https from 'https';
import { env } from '../config/env';
import { generateText } from './bedrock';

const LOG = '[CMS-Imagen]';
const MODEL_ID = 'imagen-4.0-generate-001';

// ── Types ─────────────────────────────────────────────────────

export interface ImagePromptContext {
  businessName: string;
  city: string;
  category: string;
  services: string[];
  pageKey: string;
  pageLabel: string;
  fieldName: string;
  fieldRole: 'banner' | 'page_image' | 'gallery' | 'generic';
  pageTextContent?: string;
}

export interface ImageGenerationOptions {
  aspectRatio?: '1:1' | '9:16' | '16:9' | '3:4' | '4:3';
  sampleCount?: number;
}

export interface ImageGenerationResult {
  success: boolean;
  imageBytes?: Buffer;
  prompt?: string;
  negativePrompt?: string;
  error?: string;
  durationMs?: number;
}

// ── Vertex AI Imagen Types ────────────────────────────────────

interface VertexAIPrediction {
  bytesBase64Encoded: string;
  mimeType?: string;
}

interface VertexAIResponse {
  predictions?: VertexAIPrediction[];
  error?: { code: number; message: string; status: string };
}

// ── Singleton Auth Client ─────────────────────────────────────

let authClient: GoogleAuth | null = null;

function getAuthClient(): GoogleAuth {
  if (authClient) return authClient;
  authClient = new GoogleAuth({
    scopes: ['https://www.googleapis.com/auth/cloud-platform'],
  });
  return authClient;
}

async function getAccessToken(): Promise<string> {
  const auth = getAuthClient();
  const client = await auth.getClient();
  const token = await client.getAccessToken();
  if (!token.token) throw new Error('Failed to obtain Google Cloud access token');
  return token.token;
}

// ── Vertex AI HTTPS Request ───────────────────────────────────

function makeVertexRequest(
  endpoint: string,
  accessToken: string,
  body: string,
): Promise<VertexAIResponse> {
  return new Promise((resolve, reject) => {
    const url = new URL(endpoint);
    const options: https.RequestOptions = {
      hostname: url.hostname,
      path: url.pathname,
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
      },
    };

    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data) as VertexAIResponse;
          if (res.statusCode === 200) {
            resolve(parsed);
          } else {
            reject(new Error(`Vertex AI error (HTTP ${res.statusCode}): ${parsed.error?.message || data}`));
          }
        } catch {
          reject(new Error(`Failed to parse Vertex AI response: ${data.slice(0, 300)}`));
        }
      });
    });

    req.on('error', (error) => reject(new Error(`Vertex AI request failed: ${error.message}`)));
    req.write(body);
    req.end();
  });
}

// ── Stage 1: Prompt Generation (Sonnet) ───────────────────────

const FIELD_ROLE_GUIDANCE: Record<string, string> = {
  banner:
    'A wide, cinematic banner image suitable for the top of a web page. Aspect ratio 16:9. Should feel inviting and professional.',
  page_image:
    'A medium-sized featured image for a web page section. Clean composition, warm lighting.',
  gallery:
    'A portfolio-style image showcasing the salon environment or work quality. Natural lighting, clean aesthetic.',
  generic:
    'A professional image suitable for a local business website. Clean, modern, warm.',
};

function classifyFieldRole(fieldName: string): 'banner' | 'page_image' | 'gallery' | 'generic' {
  if (fieldName.includes('banner')) return 'banner';
  if (fieldName.includes('gallery') || fieldName.includes('video')) return 'gallery';
  if (fieldName.includes('page') || fieldName.includes('card')) return 'page_image';
  return 'generic';
}

export { classifyFieldRole };

const ASPECT_RATIO_BY_ROLE: Record<string, '1:1' | '16:9' | '4:3'> = {
  banner: '16:9',
  page_image: '4:3',
  gallery: '1:1',
  generic: '1:1',
};

async function generateImagePrompt(ctx: ImagePromptContext): Promise<{ prompt: string; negativePrompt: string }> {
  const roleGuidance = FIELD_ROLE_GUIDANCE[ctx.fieldRole] || FIELD_ROLE_GUIDANCE.generic;
  const textSnippet = ctx.pageTextContent ? ctx.pageTextContent.slice(0, 500) : '';

  const llmPrompt = `You are an expert creative director generating image prompts for a local business website.

Business: ${ctx.businessName}
Location: ${ctx.city}
Category: ${ctx.category}
Services: ${ctx.services.slice(0, 10).join(', ') || 'general beauty services'}
Page: ${ctx.pageLabel}
Image field: ${ctx.fieldName}
Image role: ${roleGuidance}
${textSnippet ? `\nPage text content (align visually):\n"${textSnippet}"` : ''}

Generate TWO things:
1. A detailed, photorealistic image generation prompt (80-150 words) describing the ideal image. Include:
   - Subject and composition
   - Lighting and color palette
   - Mood/atmosphere
   - Specific visual elements relevant to this business type
   - Professional, clean aesthetic suitable for a business website
   - DO NOT include any text or words in the image description
   - DO NOT mention logos, signage with text, or watermarks

2. A negative prompt listing things to avoid (30-50 words)

Respond in EXACTLY this JSON format:
{
  "prompt": "your detailed prompt here",
  "negativePrompt": "things to avoid here"
}`;

  const result = await generateText(llmPrompt, {
    model: 'sonnet',
    temperature: 0.7,
    maxTokens: 500,
  });

  if (!result.success || !result.text) {
    console.warn(`${LOG} Prompt generation failed, using fallback`);
    return buildFallbackPrompt(ctx);
  }

  try {
    const jsonMatch = result.text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error('No JSON in response');
    const parsed = JSON.parse(jsonMatch[0]) as { prompt: string; negativePrompt: string };
    if (!parsed.prompt) throw new Error('Empty prompt');
    return { prompt: parsed.prompt, negativePrompt: parsed.negativePrompt || '' };
  } catch {
    console.warn(`${LOG} Failed to parse prompt JSON, using fallback`);
    return buildFallbackPrompt(ctx);
  }
}

function buildFallbackPrompt(ctx: ImagePromptContext): { prompt: string; negativePrompt: string } {
  const serviceList = ctx.services.slice(0, 4).join(', ');
  const isBanner = ctx.fieldRole === 'banner';

  const prompt = isBanner
    ? `Professional ${ctx.category} salon interior, wide cinematic banner photo. Modern clean design, warm ambient lighting, ${serviceList} station visible. Luxury spa atmosphere in ${ctx.city}. Photorealistic, high resolution, shallow depth of field, warm color palette.`
    : `Beautiful ${ctx.category} salon showcasing ${serviceList}. Professional photography, clean composition, warm inviting atmosphere. Modern interior design, natural lighting. Located in ${ctx.city}. High quality photorealistic image.`;

  const negativePrompt = 'text, words, letters, watermark, logo, signage, blurry, low quality, distorted, cartoon, anime, illustration, sketch, painting, abstract, dark, gloomy, cluttered, messy';

  return { prompt, negativePrompt };
}

// ── Stage 2: Image Generation (Imagen 4) ──────────────────────

async function callImagen(
  prompt: string,
  negativePrompt: string,
  opts: ImageGenerationOptions = {},
): Promise<Buffer> {
  const projectId = env.googleCloud.projectId;
  const location = env.googleCloud.location;

  if (!projectId) {
    throw new Error('GOOGLE_CLOUD_PROJECT not configured — cannot generate images');
  }

  const endpoint = `https://${location}-aiplatform.googleapis.com/v1/projects/${projectId}/locations/${location}/publishers/google/models/${MODEL_ID}:predict`;

  const parameters: Record<string, unknown> = {
    sampleCount: opts.sampleCount ?? 1,
    aspectRatio: opts.aspectRatio ?? '1:1',
    personGeneration: 'allow_adult',
  };

  if (negativePrompt) {
    parameters.negativePrompt = negativePrompt;
  }

  const body = JSON.stringify({
    instances: [{ prompt }],
    parameters,
  });

  const accessToken = await getAccessToken();
  const response = await makeVertexRequest(endpoint, accessToken, body);

  if (!response.predictions || response.predictions.length === 0) {
    throw new Error('Imagen returned no predictions');
  }

  const base64 = response.predictions[0].bytesBase64Encoded;
  if (!base64) {
    throw new Error('Imagen prediction had empty bytesBase64Encoded');
  }

  return Buffer.from(base64, 'base64');
}

// ── Public API ────────────────────────────────────────────────

/**
 * Full pipeline: Sonnet generates prompt → Imagen 4 generates image.
 * Returns raw PNG bytes for S3 upload.
 */
export async function generateCmsImage(
  ctx: ImagePromptContext,
  opts?: ImageGenerationOptions,
): Promise<ImageGenerationResult> {
  const startMs = Date.now();

  try {
    console.log(`${LOG} Generating image for ${ctx.pageKey}/${ctx.fieldName}...`);

    const { prompt, negativePrompt } = await generateImagePrompt(ctx);
    console.log(`${LOG} Prompt ready (${prompt.length} chars), calling Imagen 4...`);

    const aspectRatio = opts?.aspectRatio ?? ASPECT_RATIO_BY_ROLE[ctx.fieldRole] ?? '1:1';
    const imageBytes = await callImagen(prompt, negativePrompt, {
      aspectRatio,
      sampleCount: opts?.sampleCount ?? 1,
    });

    const durationMs = Date.now() - startMs;
    console.log(`${LOG} Image generated for ${ctx.fieldName} (${imageBytes.length} bytes, ${durationMs}ms)`);

    return { success: true, imageBytes, prompt, negativePrompt, durationMs };
  } catch (e: any) {
    const durationMs = Date.now() - startMs;
    console.error(`${LOG} Image generation failed for ${ctx.fieldName}:`, e.message);
    return { success: false, error: e.message, durationMs };
  }
}

/**
 * Check if Imagen image generation is available.
 */
export function isImageGenConfigured(): boolean {
  return !!env.googleCloud.projectId;
}
