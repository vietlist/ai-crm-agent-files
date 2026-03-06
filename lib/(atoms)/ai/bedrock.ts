/**
 * AWS Bedrock AI Service
 * 
 * Multi-model text generation via AWS Bedrock.
 * 
 * Models:
 *   - 'llama'  (default) — Llama 3.3 via IAM credentials + InvokeModel API
 *   - 'opus'   — Claude Opus 4.6 via bearer token + Converse API
 *   - 'sonnet' — Claude Sonnet 4.5 via bearer token + Converse API
 * 
 * Default is 'llama' — all existing callers are unaffected.
 * Pass `model: 'opus'` or `model: 'sonnet'` to use Claude.
 * 
 * @example
 * ```ts
 * // Default (Llama 3.3)
 * const result = await generateText('Hello');
 * 
 * // Claude Opus 4.6
 * const result = await generateText('Hello', { model: 'opus' });
 * 
 * // Claude Sonnet 4.5
 * const result = await generateText('Hello', { model: 'sonnet' });
 * ```
 */

import {
  BedrockRuntimeClient,
  InvokeModelCommand,
  type InvokeModelCommandInput,
} from '@aws-sdk/client-bedrock-runtime';
import { env } from '../config/env';
import { logAiUsage } from './usage-logger';

// ============================================================================
// Types
// ============================================================================

/** Which Bedrock model to use. Default is 'llama' for backward compatibility. */
export type BedrockModel = 'llama' | 'opus' | 'sonnet';

export interface BedrockGenerateOptions {
  /** Which model to use (default: 'llama'). 'opus' = Claude Opus 4.6, 'sonnet' = Claude Sonnet 4.5 */
  model?: BedrockModel;
  /** Temperature for response randomness (0-1, default: 0.5) */
  temperature?: number;
  /** Maximum tokens to generate (default: 2048) */
  maxTokens?: number;
  /** Top P for nucleus sampling (default: 0.9) */
  topP?: number;
  /** System prompt to set context */
  systemPrompt?: string;
  /** Caller feature label for cost tracking (e.g. 'intelligence:director') */
  feature?: string;
  /** Business ID for per-business cost attribution */
  businessId?: number;
}

export interface BedrockGenerateResult {
  success: boolean;
  /** Generated text response */
  text?: string;
  /** Error message if generation failed */
  error?: string;
  /** Generation duration in milliseconds */
  durationMs?: number;
  /** Stop reason from the model (e.g., 'stop', 'length') */
  stopReason?: string;
  /** Token usage info */
  usage?: {
    inputTokens: number;
    outputTokens: number;
  };
}

interface LlamaResponse {
  generation?: string;
  prompt_token_count?: number;
  generation_token_count?: number;
  stop_reason?: string;
}

// ============================================================================
// Singleton Client
// ============================================================================

let bedrockClient: BedrockRuntimeClient | null = null;

/**
 * Get or create BedrockRuntimeClient instance
 */
function getBedrockClient(): BedrockRuntimeClient {
  if (bedrockClient) {
    return bedrockClient;
  }

  if (!env.aws.accessKeyId || !env.aws.secretAccessKey) {
    throw new Error(
      'AWS credentials are not configured. Please set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY environment variables.'
    );
  }

  bedrockClient = new BedrockRuntimeClient({
    region: env.aws.region || 'us-east-1',
    credentials: {
      accessKeyId: env.aws.accessKeyId,
      secretAccessKey: env.aws.secretAccessKey,
    },
  });

  return bedrockClient;
}

/**
 * Sanitize JSON string to fix control characters in string values
 * LLMs sometimes output literal newlines/tabs inside JSON strings instead of escaped versions
 */
function sanitizeJsonString(jsonText: string): string {
  let result = '';
  let inString = false;
  let escaped = false;
  
  for (let i = 0; i < jsonText.length; i++) {
    const char = jsonText[i];
    
    if (escaped) {
      result += char;
      escaped = false;
      continue;
    }
    
    if (char === '\\') {
      escaped = true;
      result += char;
      continue;
    }
    
    if (char === '"') {
      inString = !inString;
      result += char;
      continue;
    }
    
    if (inString) {
      switch (char) {
        case '\n':
          result += '\\n';
          break;
        case '\r':
          result += '\\r';
          break;
        case '\t':
          result += '\\t';
          break;
        case '\b':
          result += '\\b';
          break;
        case '\f':
          result += '\\f';
          break;
        default:
          const code = char.charCodeAt(0);
          if (code < 32) {
            result += `\\u${code.toString(16).padStart(4, '0')}`;
          } else {
            result += char;
          }
      }
    } else {
      result += char;
    }
  }
  
  return result;
}

/**
 * Format prompt for Llama 3.3 model
 */
function formatLlamaPrompt(userPrompt: string, systemPrompt?: string): string {
  const parts: string[] = ['<|begin_of_text|>'];
  
  if (systemPrompt) {
    parts.push('<|start_header_id|>system<|end_header_id|>');
    parts.push('');
    parts.push(systemPrompt);
    parts.push('<|eot_id|>');
  }
  
  parts.push('<|start_header_id|>user<|end_header_id|>');
  parts.push('');
  parts.push(userPrompt);
  parts.push('<|eot_id|>');
  
  parts.push('<|start_header_id|>assistant<|end_header_id|>');
  parts.push('');
  
  return parts.join('\n');
}

// ============================================================================
// Claude (Opus / Sonnet) — Converse API with Bearer Token
// ============================================================================

/**
 * Generate text using Claude (Opus 4.6 / Sonnet 4.5) via Bedrock Converse API.
 * Uses bearer token auth (short-term tokens from env).
 */
async function generateClaudeText(
  prompt: string,
  options: BedrockGenerateOptions & { model: 'opus' | 'sonnet' },
): Promise<BedrockGenerateResult> {
  const { temperature = 0.5, maxTokens = 2048, systemPrompt, model, feature, businessId } = options;
  // Claude does NOT allow temperature + topP together — only send temperature

  const token = model === 'opus' ? env.aws.opusBedrockToken : env.aws.sonnetBedrockToken;
  const modelArn = model === 'opus' ? env.aws.opusModelArn : env.aws.sonnetModelArn;

  if (!token) {
    return {
      success: false,
      error: `${model} Bedrock bearer token not configured. Set ${model === 'opus' ? 'OPUS' : 'SONNET'}_BEDROCK_API_SHORT_TERM_TOKEN env var.`,
    };
  }
  if (!modelArn) {
    return { success: false, error: `${model} Bedrock model ARN not configured.` };
  }

  const region = env.aws.region || 'us-east-1';
  const url = `https://bedrock-runtime.${region}.amazonaws.com/model/${encodeURIComponent(modelArn)}/converse`;

  const messages = [{ role: 'user' as const, content: [{ text: prompt }] }];
  const body: Record<string, unknown> = {
    messages,
    inferenceConfig: { maxTokens, temperature },
  };
  if (systemPrompt) {
    body.system = [{ text: systemPrompt }];
  }

  const startTime = Date.now();

  try {
    console.log(`[Bedrock:${model}] Generating text...`, {
      promptLength: prompt.length,
      temperature,
      maxTokens,
      hasSystemPrompt: !!systemPrompt,
    });

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    });

    const durationMs = Date.now() - startTime;
    const responseText = await response.text();

    if (!response.ok) {
      console.error(`[Bedrock:${model}] API error ${response.status}:`, responseText.slice(0, 300));
      return {
        success: false,
        error: `Bedrock ${model} API error (${response.status}): ${responseText.slice(0, 200)}`,
        durationMs,
      };
    }

    const parsed = JSON.parse(responseText);
    const text = parsed.output?.message?.content?.[0]?.text;

    if (!text) {
      console.warn(`[Bedrock:${model}] No text in response`);
      return { success: false, error: 'No text generated - API returned empty response', durationMs };
    }

    // Map Converse stop reasons to match Llama format used downstream
    // end_turn → stop, max_tokens → length (generateJSON checks for 'length')
    const stopReasonMap: Record<string, string> = { end_turn: 'stop', max_tokens: 'length' };
    const stopReason = stopReasonMap[parsed.stopReason] ?? parsed.stopReason;

    console.log(`[Bedrock:${model}] Text generation successful`, {
      outputLength: text.length,
      durationMs,
      stopReason: parsed.stopReason,
    });

    const usage = {
      inputTokens: parsed.usage?.inputTokens || 0,
      outputTokens: parsed.usage?.outputTokens || 0,
    };

    logAiUsage({
      model,
      feature: feature || 'unknown',
      businessId,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      durationMs,
    });

    return {
      success: true,
      text: text.trim(),
      durationMs,
      stopReason,
      usage,
    };
  } catch (error) {
    const durationMs = Date.now() - startTime;
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error(`[Bedrock:${model}] Text generation failed:`, { error: errorMessage, durationMs });
    return { success: false, error: errorMessage, durationMs };
  }
}

// ============================================================================
// Public API
// ============================================================================

/**
 * Generate text using AWS Bedrock.
 * 
 * Default model is Llama 3.3 (unchanged behavior for all existing callers).
 * Pass `model: 'opus'` or `model: 'sonnet'` to use Claude.
 */
export async function generateText(
  prompt: string,
  options: BedrockGenerateOptions = {}
): Promise<BedrockGenerateResult> {
  // ── Route to Claude if requested (default: llama) ──
  if (options.model === 'opus' || options.model === 'sonnet') {
    return generateClaudeText(prompt, { ...options, model: options.model });
  }

  // ── Llama 3.3 path (default — unchanged) ──
  const {
    temperature = 0.5,
    maxTokens = 2048,
    topP = 0.9,
    systemPrompt,
    feature,
    businessId,
  } = options;

  const inferenceProfileArn = env.aws.inferenceProfileArn;

  if (!inferenceProfileArn) {
    return {
      success: false,
      error: 'AWS Bedrock inference profile ARN is not configured. Set AWS_BEDROCK_INFERENCE_PROFILE_ARN environment variable.',
    };
  }

  const client = getBedrockClient();
  const formattedPrompt = formatLlamaPrompt(prompt, systemPrompt);

  const requestBody = JSON.stringify({
    prompt: formattedPrompt,
    max_gen_len: maxTokens,
    temperature,
    top_p: topP,
  });

  const startTime = Date.now();

  try {
    console.log('[Bedrock] Generating text...', {
      promptLength: prompt.length,
      temperature,
      maxTokens,
      hasSystemPrompt: !!systemPrompt,
    });

    const input: InvokeModelCommandInput = {
      modelId: inferenceProfileArn,
      contentType: 'application/json',
      accept: 'application/json',
      body: requestBody,
    };

    const command = new InvokeModelCommand(input);
    const response = await client.send(command);

    const durationMs = Date.now() - startTime;

    const responseBody = new TextDecoder().decode(response.body);
    const parsed: LlamaResponse = JSON.parse(responseBody);

    if (!parsed.generation) {
      console.warn('[Bedrock] No generation returned from API');
      return {
        success: false,
        error: 'No text generated - API returned empty response',
        durationMs,
      };
    }

    console.log('[Bedrock] Text generation successful', {
      outputLength: parsed.generation.length,
      durationMs,
      stopReason: parsed.stop_reason,
    });

    const usage = {
      inputTokens: parsed.prompt_token_count || 0,
      outputTokens: parsed.generation_token_count || 0,
    };

    logAiUsage({
      model: 'llama',
      feature: feature || 'unknown',
      businessId,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      durationMs,
    });

    return {
      success: true,
      text: parsed.generation.trim(),
      durationMs,
      stopReason: parsed.stop_reason,
      usage,
    };
  } catch (error) {
    const durationMs = Date.now() - startTime;
    const errorMessage = error instanceof Error ? error.message : String(error);

    console.error('[Bedrock] Text generation failed:', {
      error: errorMessage,
      durationMs,
    });

    return {
      success: false,
      error: errorMessage,
      durationMs,
    };
  }
}

/**
 * Generate structured JSON output using Bedrock
 * Wraps generateText with JSON parsing and validation
 * 
 * @param prompt - User prompt requesting JSON output
 * @param options - Generation options
 * @returns Promise<{ success: boolean; data?: T; error?: string }>
 */
export async function generateJSON<T = unknown>(
  prompt: string,
  options: BedrockGenerateOptions = {}
): Promise<{ success: boolean; data?: T; error?: string; durationMs?: number; usage?: { inputTokens: number; outputTokens: number } }> {
  const jsonSystemPrompt = options.systemPrompt
    ? `${options.systemPrompt}\n\nIMPORTANT: You must respond with valid JSON only. No markdown, no explanations, just the JSON object.`
    : 'You are a helpful assistant that responds only with valid JSON. No markdown code blocks, no explanations, just the raw JSON object.';

  const result = await generateText(prompt, {
    ...options,
    systemPrompt: jsonSystemPrompt,
    temperature: options.temperature ?? 0.3,
  });

  if (!result.success || !result.text) {
    return {
      success: false,
      error: result.error || 'No text generated',
      durationMs: result.durationMs,
      usage: result.usage,
    };
  }

  if (result.stopReason === 'length') {
    console.warn('[Bedrock] JSON response was truncated (stopReason: length). Increase maxTokens.');
    return {
      success: false,
      error: `AI response was truncated (hit maxTokens limit). Try increasing maxTokens (current: ${options.maxTokens || 2048}).`,
      durationMs: result.durationMs,
      usage: result.usage,
    };
  }

  try {
    let jsonText = result.text.trim();
    
    // Strip markdown code fences
    if (jsonText.startsWith('```json')) {
      jsonText = jsonText.slice(7);
    } else if (jsonText.startsWith('```')) {
      jsonText = jsonText.slice(3);
    }
    if (jsonText.endsWith('```')) {
      jsonText = jsonText.slice(0, -3);
    }
    jsonText = jsonText.trim();

    // If the response has extra text before or after the JSON, extract just the JSON.
    // Handle both objects ({...}) and arrays ([...]) — memory extraction returns arrays.
    const firstBrace = jsonText.indexOf('{');
    const firstBracket = jsonText.indexOf('[');
    const lastBrace = jsonText.lastIndexOf('}');
    const lastBracket = jsonText.lastIndexOf(']');

    // Determine if the outermost structure is an array or an object
    const isArray = firstBracket !== -1 && (firstBrace === -1 || firstBracket < firstBrace);

    if (isArray && lastBracket > firstBracket) {
      jsonText = jsonText.slice(firstBracket, lastBracket + 1);
    } else if (firstBrace !== -1 && lastBrace > firstBrace) {
      jsonText = jsonText.slice(firstBrace, lastBrace + 1);
    }

    jsonText = sanitizeJsonString(jsonText);

    // Attempt 1: Strict JSON.parse
    try {
      const data = JSON.parse(jsonText) as T;
      return { success: true, data, durationMs: result.durationMs, usage: result.usage };
    } catch {
      // Attempt 2: Fix unquoted keys (common Llama 3.3 pattern)
      // e.g. {suggestions: ["a","b"]} → {"suggestions": ["a","b"]}
      const fixedJson = jsonText.replace(
        /([{,]\s*)([a-zA-Z_]\w*)\s*:/g,
        '$1"$2":',
      );
      try {
        const data = JSON.parse(fixedJson) as T;
        return { success: true, data, durationMs: result.durationMs, usage: result.usage };
      } catch {
        // Attempt 3: Fix single quotes → double quotes (another LLM pattern)
        // e.g. {'suggestions': ['a','b']} → {"suggestions": ["a","b"]}
        const singleQuoteFix = fixedJson
          .replace(/'/g, '"');
        try {
          const data = JSON.parse(singleQuoteFix) as T;
          return { success: true, data, durationMs: result.durationMs, usage: result.usage };
        } catch (finalError) {
          throw finalError; // Let outer catch handle it
        }
      }
    }
  } catch (parseError) {
    console.error('[Bedrock] Failed to parse JSON response:', {
      error: parseError instanceof Error ? parseError.message : String(parseError),
      responsePreview: result.text.slice(0, 200),
    });

    return {
      success: false,
      error: `Failed to parse JSON response: ${parseError instanceof Error ? parseError.message : String(parseError)}`,
      durationMs: result.durationMs,
      usage: result.usage,
    };
  }
}

/**
 * Check if Bedrock service is configured
 */
export function isBedrockConfigured(): boolean {
  return !!(
    env.aws.accessKeyId &&
    env.aws.secretAccessKey &&
    env.aws.inferenceProfileArn
  );
}

/**
 * Get Bedrock configuration info (for debugging)
 */
export function getBedrockConfig(): {
  region: string | undefined;
  inferenceProfileArn: string | undefined;
  isConfigured: boolean;
} {
  return {
    region: env.aws.region,
    inferenceProfileArn: env.aws.inferenceProfileArn,
    isConfigured: isBedrockConfigured(),
  };
}
