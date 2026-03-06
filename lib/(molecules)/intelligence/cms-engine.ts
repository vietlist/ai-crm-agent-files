/**
 * CMS Engine — Scan, detect gaps, generate content, assemble payloads, cache.
 *
 * Pipeline per business:
 *   1. SNAPSHOT  — fetch (or use cache) via CMS snapshot API
 *   2. DETECT    — classify each page: PAGE_MISSING | FIELDS_MISSING | NEEDS_UPGRADE | GOOD
 *   3. GENERATE  — Opus plans strategy, Sonnet writes copy (parallel per page)
 *   4. ASSEMBLE  — merge existing + generated, validate constraints
 *   5. CACHE     — persist to disk for instant UI reads
 *
 * No work is done on UI load — the UI reads cache files directly.
 * This engine is triggered by cron or manual API call.
 */

import {
  fetchCmsSnapshot,
  CMS_PAGE_KEYS,
  CMS_PAGE_LABELS,
  type CmsSnapshot,
  type CmsPageKey,
  type CmsPageSnapshot,
  type CmsFieldInfo,
  upsertCmsPage,
  upsertCmsImage,
  type CmsUpsertResult,
  type CmsImageUpsertResult,
} from '@/lib/(atoms)/api-clients/cms-api-client';
import {
  computeContentHash,
  computeTrendHash,
  readSnapshotCache,
  isSnapshotFresh,
  writeSnapshotCache,
  invalidateSnapshotCache,
  readGenerationCache,
  isGenerationValid,
  writeGenerationCache,
  markPagePosted,
  markImagePosted,
  updateState,
  readFullCache,
  type PageGapType,
  type GeneratedPageContent,
  type GeneratedImageField,
  type CmsCacheBundle,
} from './cms-cache';
import { fetchTrends, extractTopKeywords, getBusinessContext } from './blog-engine';
import { generateText } from '@/lib/(atoms)/ai/bedrock';
import { generateCmsImage, classifyFieldRole, isImageGenConfigured, type ImagePromptContext } from '@/lib/(atoms)/ai/bedrock-image';
import { uploadToS3 } from '@/lib/(atoms)/storage/s3';

const LOG = '[CMS-Engine]';

const MIN_TEXT_LENGTH: Partial<Record<string, number>> = {
  about_us_text: 150,
  banner_description: 30,
  page_description: 30,
  banner_text: 5,
  page_title: 3,
  market_copy: 30,
  hiring_html: 30,
  banner_heading: 3,
  banner_body: 15,
};

const MAX_TEXT_LENGTH: Record<string, number> = {
  about_us_text: 5000,
  hiring_html: 50000,
};
const DEFAULT_MAX_LENGTH = 2000;

// ── Quality Scoring ───────────────────────────────────────────
// Each signal scores 0-100. Final score is weighted average.
// Threshold: >= 70 = GOOD, 40-69 = NEEDS_UPGRADE, < 40 = poor (regenerate)

const QUALITY_THRESHOLD_GOOD = 70;
const QUALITY_THRESHOLD_UPGRADE = 40;

interface QualitySignal {
  name: string;
  score: number;   // 0-100
  weight: number;  // relative weight
  detail: string;
}

export interface PageQualityScore {
  overall: number;           // 0-100 weighted
  signals: QualitySignal[];
  keywordsFound: string[];
  keywordsMissing: string[];
  servicesFound: string[];
  servicesMissing: string[];
}

// ── Types ─────────────────────────────────────────────────────

export interface PageGap {
  page: CmsPageKey;
  gapType: PageGapType;
  missingFields: string[];
  thinFields: string[];
  existingFields: Record<string, string>;
  quality: PageQualityScore | null;
  missingImageFields: string[];
  existingImageFields: Record<string, string>;
}

export interface BusinessCmsResult {
  businessId: number;
  businessName: string;
  status: 'complete' | 'unchanged' | 'all_good' | 'error' | 'timeout';
  gaps: PageGap[];
  generated: Partial<Record<CmsPageKey, GeneratedPageContent>>;
  postResults?: CmsUpsertResult[];
  error?: string;
  durationMs: number;
}

// ── Step 1: Get or Fetch Snapshot ─────────────────────────────

interface SnapshotResult {
  snapshot: CmsSnapshot;
  contentHash: string;
  unchanged: boolean;
}

async function getOrFetchSnapshot(businessId: number, force = false): Promise<SnapshotResult> {
  if (!force) {
    const cached = readSnapshotCache(businessId);
    if (cached && isSnapshotFresh(cached)) {
      return {
        snapshot: cached.snapshot,
        contentHash: cached.contentHash,
        unchanged: true,
      };
    }
  }

  updateState(businessId, 'SNAPSHOT_FETCHING');
  const snapshot = await fetchCmsSnapshot(businessId);
  const contentHash = computeContentHash(snapshot);

  const cached = readSnapshotCache(businessId);
  const unchanged = cached?.contentHash === contentHash;

  writeSnapshotCache(businessId, snapshot, contentHash);
  updateState(businessId, 'SNAPSHOT_CACHED', { contentHash });

  return { snapshot, contentHash, unchanged };
}

// ── Step 2: Detect Gaps (Multi-Parameter Quality Scoring) ─────
//
// Signals:
//   1. COMPLETENESS — are all expected fields present and non-empty?
//   2. DEPTH        — is content substantive (not thin/placeholder)?
//   3. SEO          — trending keyword presence from PyTrends cache
//   4. GEO          — city name, location references for local search
//   5. BUSINESS_FIT — does content mention the salon's actual services?
//   6. AEO          — structured for answer engines (questions, specifics)
//
// Final score = weighted average. GOOD >= 70, UPGRADE 40-69, poor < 40.

interface GapDetectionContext {
  keywords: string[];
  city: string;
  businessName: string;
  services: string[];
  category: string;
}

function detectGaps(snapshot: CmsSnapshot, ctx: GapDetectionContext): PageGap[] {
  const gaps: PageGap[] = [];

  for (const pageKey of CMS_PAGE_KEYS) {
    const page = snapshot.pages[pageKey];
    const gap = classifyPage(pageKey, page, ctx);
    gaps.push(gap);
  }

  return gaps;
}

function classifyPage(
  pageKey: CmsPageKey,
  page: CmsPageSnapshot,
  ctx: GapDetectionContext,
): PageGap {
  if (!page.exists || !page.fields) {
    return {
      page: pageKey,
      gapType: 'PAGE_MISSING',
      missingFields: getExpectedTextFields(pageKey),
      thinFields: [],
      existingFields: {},
      quality: null,
      missingImageFields: getExpectedImageFields(pageKey),
      existingImageFields: {},
    };
  }

  const missingFields: string[] = [];
  const thinFields: string[] = [];
  const existingFields: Record<string, string> = {};
  const missingImageFields: string[] = [];
  const existingImageFields: Record<string, string> = {};

  for (const [fieldName, fieldInfo] of Object.entries(page.fields)) {
    if (fieldInfo.type === 'text' || fieldInfo.type === 'html') {
      if (!fieldInfo.exists || !fieldInfo.value) {
        missingFields.push(fieldName);
      } else {
        existingFields[fieldName] = fieldInfo.value;
        const minLen = MIN_TEXT_LENGTH[fieldName] ?? 3;
        if (fieldInfo.value.length < minLen) {
          thinFields.push(fieldName);
        }
      }
    } else if (fieldInfo.type === 'image' || fieldInfo.type === 'video') {
      if (!fieldInfo.exists || !fieldInfo.value) {
        missingImageFields.push(fieldName);
      } else {
        existingImageFields[fieldName] = fieldInfo.value;
      }
    }
  }

  if (missingFields.length > 0 && Object.keys(existingFields).length === 0) {
    return { page: pageKey, gapType: 'PAGE_MISSING', missingFields, thinFields, existingFields, quality: null, missingImageFields, existingImageFields };
  }

  const quality = scorePageQuality(pageKey, existingFields, missingFields, ctx);

  let gapType: PageGapType;
  if (missingFields.length > 0) {
    gapType = 'FIELDS_MISSING';
  } else if (quality.overall < QUALITY_THRESHOLD_UPGRADE) {
    gapType = 'NEEDS_UPGRADE';
  } else if (quality.overall < QUALITY_THRESHOLD_GOOD) {
    gapType = 'NEEDS_UPGRADE';
  } else {
    gapType = 'GOOD';
  }

  return { page: pageKey, gapType, missingFields, thinFields, existingFields, quality, missingImageFields, existingImageFields };
}

// ── Signal 1: COMPLETENESS (weight: 20) ───────────────────────
// Are all expected text fields present?

function scoreCompleteness(pageKey: CmsPageKey, existingFields: Record<string, string>, missingFields: string[]): QualitySignal {
  const expected = getExpectedTextFields(pageKey);
  if (expected.length === 0) {
    return { name: 'Completeness', score: 100, weight: 20, detail: 'No required fields' };
  }
  const filled = expected.length - missingFields.length;
  const pct = Math.round((filled / expected.length) * 100);
  return {
    name: 'Completeness',
    score: pct,
    weight: 20,
    detail: `${filled}/${expected.length} fields filled`,
  };
}

// ── Signal 2: DEPTH (weight: 15) ─────────────────────────────
// Is content substantive or thin/placeholder?

function scoreDepth(existingFields: Record<string, string>): QualitySignal {
  if (Object.keys(existingFields).length === 0) {
    return { name: 'Depth', score: 0, weight: 15, detail: 'No content' };
  }

  let totalScore = 0;
  let fieldCount = 0;

  for (const [field, value] of Object.entries(existingFields)) {
    fieldCount++;
    const minLen = MIN_TEXT_LENGTH[field] ?? 10;
    const idealLen = minLen * 4; // 4x minimum = ideal depth

    if (value.length >= idealLen) {
      totalScore += 100;
    } else if (value.length >= minLen) {
      totalScore += 40 + Math.round(60 * (value.length - minLen) / (idealLen - minLen));
    } else {
      totalScore += Math.round(40 * (value.length / minLen));
    }
  }

  const avg = Math.round(totalScore / fieldCount);
  const thinCount = Object.entries(existingFields).filter(([f, v]) => v.length < (MIN_TEXT_LENGTH[f] ?? 10)).length;

  return {
    name: 'Depth',
    score: avg,
    weight: 15,
    detail: thinCount > 0 ? `${thinCount} thin field(s)` : 'All fields substantive',
  };
}

// ── Signal 3: SEO / Keyword Alignment (weight: 25) ────────────
// Do trending keywords from PyTrends appear in the content?

function scoreSEO(existingFields: Record<string, string>, keywords: string[]): QualitySignal & { found: string[]; missing: string[] } {
  if (keywords.length === 0) {
    return { name: 'SEO Keywords', score: 50, weight: 25, detail: 'No trends available', found: [], missing: [] };
  }

  const allContent = Object.values(existingFields).join(' ').toLowerCase();
  const found: string[] = [];
  const missing: string[] = [];

  // Check top 8 keywords (most relevant)
  const topKeywords = keywords.slice(0, 8);
  for (const kw of topKeywords) {
    // Flexible matching: check each word of multi-word keywords too
    const kwLower = kw.toLowerCase();
    const words = kwLower.split(/\s+/).filter(w => w.length > 3);
    const directMatch = allContent.includes(kwLower);
    const partialMatch = words.length > 1 && words.some(w => allContent.includes(w));

    if (directMatch) {
      found.push(kw);
    } else if (partialMatch) {
      found.push(`~${kw}`); // partial match
    } else {
      missing.push(kw);
    }
  }

  // Score: 0 keywords = 0, 1 = 20, 2 = 45, 3 = 65, 4+ = 80-100
  const matchCount = found.length;
  let score: number;
  if (matchCount === 0) score = 0;
  else if (matchCount === 1) score = 20;
  else if (matchCount === 2) score = 45;
  else if (matchCount === 3) score = 65;
  else score = Math.min(100, 65 + (matchCount - 3) * 10);

  return {
    name: 'SEO Keywords',
    score,
    weight: 25,
    detail: `${found.length}/${topKeywords.length} keywords present`,
    found,
    missing,
  };
}

// ── Signal 4: GEO / Local SEO (weight: 15) ───────────────────
// City name, location-aware copy for local search ranking

function scoreGEO(existingFields: Record<string, string>, city: string, businessName: string): QualitySignal {
  const allContent = Object.values(existingFields).join(' ').toLowerCase();
  const cityLower = city.toLowerCase();
  const nameLower = businessName.toLowerCase();

  let score = 0;
  const details: string[] = [];

  // City name present?
  if (cityLower && allContent.includes(cityLower)) {
    score += 40;
    details.push('city ✓');
  } else if (cityLower) {
    details.push('city ✗');
  }

  // Business name present?
  if (nameLower && allContent.includes(nameLower)) {
    score += 25;
    details.push('name ✓');
  } else if (nameLower) {
    details.push('name ✗');
  }

  // Local signals: "near me", address-like patterns, neighborhood references
  const localPatterns = ['near me', 'near you', 'in ' + cityLower, 'located in', 'serving', 'local', 'community', 'neighborhood'];
  const localHits = localPatterns.filter(p => allContent.includes(p));
  if (localHits.length > 0) {
    score += Math.min(35, localHits.length * 12);
    details.push(`${localHits.length} local signal(s)`);
  } else {
    details.push('no local signals');
  }

  return {
    name: 'GEO / Local',
    score: Math.min(100, score),
    weight: 15,
    detail: details.join(', '),
  };
}

// ── Signal 5: BUSINESS FIT (weight: 15) ──────────────────────
// Does content mention actual services this salon offers?

function scoreBusinessFit(
  existingFields: Record<string, string>,
  services: string[],
  category: string,
): QualitySignal & { servicesFound: string[]; servicesMissing: string[] } {
  if (services.length === 0) {
    return { name: 'Business Fit', score: 50, weight: 15, detail: 'No services data', servicesFound: [], servicesMissing: [] };
  }

  const allContent = Object.values(existingFields).join(' ').toLowerCase();
  const servicesFound: string[] = [];
  const servicesMissing: string[] = [];

  // Check top 10 services
  const topServices = services.slice(0, 10);
  for (const svc of topServices) {
    const svcLower = svc.toLowerCase();
    // Match full name or significant words (>3 chars)
    const words = svcLower.split(/\s+/).filter(w => w.length > 3);
    if (allContent.includes(svcLower) || words.some(w => allContent.includes(w))) {
      servicesFound.push(svc);
    } else {
      servicesMissing.push(svc);
    }
  }

  // Category mention
  const catLower = category.toLowerCase();
  const catPresent = catLower && allContent.includes(catLower);

  const svcRatio = topServices.length > 0 ? servicesFound.length / topServices.length : 0;
  let score = Math.round(svcRatio * 80); // up to 80 from services
  if (catPresent) score += 20;
  score = Math.min(100, score);

  return {
    name: 'Business Fit',
    score,
    weight: 15,
    detail: `${servicesFound.length}/${topServices.length} services mentioned${catPresent ? ', category ✓' : ''}`,
    servicesFound,
    servicesMissing,
  };
}

// ── Signal 6: AEO / Answer Engine Optimization (weight: 10) ──
// Structured content that answer engines can extract

function scoreAEO(existingFields: Record<string, string>): QualitySignal {
  const allContent = Object.values(existingFields).join(' ');
  const allLower = allContent.toLowerCase();

  let score = 0;
  const details: string[] = [];

  // Specificity: numbers, prices, hours, years of experience
  const hasNumbers = /\d+/.test(allContent);
  if (hasNumbers) { score += 20; details.push('specifics ✓'); }

  // Structured info: mentions of experience, certifications, specialties
  const credibilityPatterns = ['years', 'experience', 'certified', 'licensed', 'trained', 'professional', 'expert', 'specialist'];
  const credHits = credibilityPatterns.filter(p => allLower.includes(p));
  if (credHits.length > 0) {
    score += Math.min(25, credHits.length * 10);
    details.push(`${credHits.length} credibility signal(s)`);
  }

  // Benefit language: words that convey value to the customer
  const benefitPatterns = ['relaxing', 'premium', 'affordable', 'luxury', 'quality', 'satisfaction', 'guarantee', 'custom', 'personalized', 'complimentary'];
  const benefitHits = benefitPatterns.filter(p => allLower.includes(p));
  if (benefitHits.length > 0) {
    score += Math.min(25, benefitHits.length * 8);
    details.push(`${benefitHits.length} benefit word(s)`);
  }

  // Sentence structure: multiple sentences suggest real content
  const sentences = allContent.split(/[.!?]+/).filter(s => s.trim().length > 10);
  if (sentences.length >= 3) {
    score += 30;
    details.push(`${sentences.length} sentences`);
  } else if (sentences.length >= 1) {
    score += 15;
    details.push(`${sentences.length} sentence(s)`);
  }

  return {
    name: 'AEO Quality',
    score: Math.min(100, score),
    weight: 10,
    detail: details.join(', ') || 'no AEO signals',
  };
}

// ── Combined Scorer ───────────────────────────────────────────

function scorePageQuality(
  pageKey: CmsPageKey,
  existingFields: Record<string, string>,
  missingFields: string[],
  ctx: GapDetectionContext,
): PageQualityScore {
  const s1 = scoreCompleteness(pageKey, existingFields, missingFields);
  const s2 = scoreDepth(existingFields);
  const s3 = scoreSEO(existingFields, ctx.keywords);
  const s4 = scoreGEO(existingFields, ctx.city, ctx.businessName);
  const s5 = scoreBusinessFit(existingFields, ctx.services, ctx.category);
  const s6 = scoreAEO(existingFields);

  const signals: QualitySignal[] = [s1, s2, s3, s4, s5, s6];
  const totalWeight = signals.reduce((sum, s) => sum + s.weight, 0);
  const weightedSum = signals.reduce((sum, s) => sum + s.score * s.weight, 0);
  const overall = Math.round(weightedSum / totalWeight);

  return {
    overall,
    signals,
    keywordsFound: s3.found,
    keywordsMissing: s3.missing,
    servicesFound: s5.servicesFound,
    servicesMissing: s5.servicesMissing,
  };
}

function getExpectedTextFields(pageKey: CmsPageKey): string[] {
  const fieldMap: Record<CmsPageKey, string[]> = {
    homepage: [
      'banner_text', 'banner_description', 'service_title', 'service_description',
      'technician_title', 'technician_description', 'combo_title', 'combo_description',
      'testimonial_title', 'testimonial_description', 'blog_title', 'blog_description',
    ],
    blog_page: ['banner_text', 'banner_description', 'page_title', 'page_description'],
    service_page: ['banner_text', 'banner_description', 'page_title', 'page_description'],
    gift_card_page: ['page_title', 'page_description', 'market_copy'],
    career_page: ['page_title', 'page_description'],
    about_us: ['about_us_text'],
    gallery: ['banner_heading', 'banner_body'],
  };
  return fieldMap[pageKey] ?? [];
}

function getExpectedImageFields(pageKey: CmsPageKey): string[] {
  const fieldMap: Record<CmsPageKey, string[]> = {
    homepage: ['banner_image_url'],
    blog_page: ['banner_image_url'],
    service_page: ['banner_image_url'],
    gift_card_page: ['banner_image_url', 'gift_card_page_image_url'],
    career_page: ['banner_image_url'],
    about_us: [],
    gallery: ['video_url'],
  };
  return fieldMap[pageKey] ?? [];
}

// ── Step 3: Generate Content (Parallel) ───────────────────────

interface GenerationContext {
  businessName: string;
  city: string;
  category: string;
  subcategory: string;
  services: string[];
  description: string;
  keywords: string[];
}

async function generateAllPages(
  gaps: PageGap[],
  ctx: GenerationContext,
): Promise<Partial<Record<CmsPageKey, GeneratedPageContent>>> {
  const actionableGaps = gaps.filter(g => g.gapType !== 'GOOD');
  if (actionableGaps.length === 0) return {};

  // Director (Opus): ONE call — plan strategy for all pages that need content
  let strategy = '';
  const pageMissingCount = actionableGaps.filter(g => g.gapType === 'PAGE_MISSING').length;

  if (pageMissingCount > 0) {
    strategy = await planContentStrategy(actionableGaps, ctx);
  }

  // Manager (Sonnet): parallel calls — one per page
  const results = await Promise.allSettled(
    actionableGaps.map(gap => generatePageContent(gap, ctx, strategy)),
  );

  const generated: Partial<Record<CmsPageKey, GeneratedPageContent>> = {};
  for (let i = 0; i < actionableGaps.length; i++) {
    const gap = actionableGaps[i];
    const result = results[i];
    if (result.status === 'fulfilled') {
      generated[gap.page] = result.value;
    } else {
      generated[gap.page] = {
        status: 'error',
        gapType: gap.gapType,
        proposedFields: {},
        reasoning: '',
        keywordsUsed: [],
        error: result.reason?.message ?? 'Generation failed',
      };
    }
  }

  return generated;
}

async function planContentStrategy(
  gaps: PageGap[],
  ctx: GenerationContext,
): Promise<string> {
  const gapSummary = gaps.map(g =>
    `- ${CMS_PAGE_LABELS[g.page]}: ${g.gapType} (missing: ${g.missingFields.join(', ') || 'none'}, thin: ${g.thinFields.join(', ') || 'none'})`,
  ).join('\n');

  const prompt = `You are a senior marketing strategist for local beauty/salon businesses.

Business: ${ctx.businessName}
Location: ${ctx.city}
Category: ${ctx.category} / ${ctx.subcategory}
Services: ${ctx.services.slice(0, 15).join(', ') || 'general beauty services'}
${ctx.description ? `Description: ${ctx.description}` : ''}

Trending keywords: ${ctx.keywords.slice(0, 10).join(', ')}

The following website pages need content:
${gapSummary}

Create a brief content strategy (max 500 words) covering:
1. Brand voice and tone to use across all pages
2. Key selling points to emphasize
3. How to incorporate trending keywords naturally
4. Local SEO angle (city mentions, neighborhood references)
5. Per-page guidance on what to highlight

Be specific to this business. No generic advice.`;

  const result = await generateText(prompt, {
    model: 'opus',
    temperature: 0.6,
    maxTokens: 800,
    feature: 'intelligence:cms-engine',
  });

  if (!result.success || !result.text) {
    console.warn(`${LOG} Director strategy generation failed, proceeding without strategy`);
    return '';
  }

  return result.text;
}

async function generatePageContent(
  gap: PageGap,
  ctx: GenerationContext,
  strategy: string,
): Promise<GeneratedPageContent> {
  const fieldsToGenerate = [...gap.missingFields, ...gap.thinFields];
  if (fieldsToGenerate.length === 0 && gap.gapType === 'NEEDS_UPGRADE') {
    // AI quality check would go here in Phase 2 — for now, mark as needing keyword alignment
    const allFields = Object.keys(gap.existingFields);
    fieldsToGenerate.push(...allFields);
  }

  const existingContext = Object.keys(gap.existingFields).length > 0
    ? `\nExisting content on this page (keep consistent tone):\n${Object.entries(gap.existingFields).map(([k, v]) => `  ${k}: "${v}"`).join('\n')}`
    : '';

  const fieldConstraints = fieldsToGenerate.map(f => {
    const maxLen = MAX_TEXT_LENGTH[f] ?? DEFAULT_MAX_LENGTH;
    return `  - ${f} (max ${maxLen} chars)`;
  }).join('\n');

  // Build quality-aware improvement instructions
  let qualityInstructions = '';
  if (gap.quality) {
    const weakSignals = gap.quality.signals.filter(s => s.score < 60).sort((a, b) => a.score - b.score);
    if (weakSignals.length > 0) {
      qualityInstructions = `\nQuality issues to fix (scored by our analyzer):`;
      for (const s of weakSignals) {
        qualityInstructions += `\n  - ${s.name}: ${s.score}/100 — ${s.detail}`;
      }
    }
    if (gap.quality.keywordsMissing.length > 0) {
      qualityInstructions += `\n  - Must incorporate these missing keywords: ${gap.quality.keywordsMissing.slice(0, 5).join(', ')}`;
    }
    if (gap.quality.servicesMissing.length > 0) {
      qualityInstructions += `\n  - Must mention these services: ${gap.quality.servicesMissing.slice(0, 5).join(', ')}`;
    }
  }

  const prompt = `You are writing website content for a local salon/beauty business.

Business: ${ctx.businessName}
Location: ${ctx.city}
Category: ${ctx.category}
Services offered: ${ctx.services.slice(0, 15).join(', ') || 'general beauty services'}
${ctx.description ? `About: ${ctx.description}` : ''}

Page: ${CMS_PAGE_LABELS[gap.page]}
Task: ${gap.gapType === 'NEEDS_UPGRADE' ? 'Rewrite and improve existing content — it scored poorly on quality checks' : 'Write new content from scratch'}

Trending keywords to incorporate naturally: ${ctx.keywords.slice(0, 8).join(', ')}
${strategy ? `\nContent strategy from director:\n${strategy.slice(0, 600)}` : ''}
${existingContext}
${qualityInstructions}

Generate content for these fields:
${fieldConstraints}

Requirements:
- SEO: Incorporate at least 3 trending keywords naturally throughout the content
- GEO: Include "${ctx.city}" and business name for local search visibility
- Business Fit: Reference specific services this salon actually offers (not generic beauty talk)
- AEO: Include specific details (years, certifications, counts) that answer engines can extract
- Depth: Descriptions must be substantive (2+ sentences for descriptions, 2-3 paragraphs for about_us)
- Professional, warm tone that reflects this specific business
- Each field must be within its character limit
- Titles: concise (3-8 words), include city when natural
- about_us_text: rich 2-3 paragraph story with history, specialties, team, differentiators
- hiring_html: use basic HTML (h2, p, ul, li)
- Do NOT use placeholder text, lorem ipsum, or generic filler

Respond ONLY with valid JSON object mapping field names to their content:
{
  "field_name": "content value",
  ...
}`;

  const result = await generateText(prompt, {
    model: 'sonnet',
    temperature: 0.7,
    maxTokens: 2000,
    feature: 'intelligence:cms-engine',
  });

  if (!result.success || !result.text) {
    throw new Error(`LLM generation failed for ${gap.page}: ${result.error || 'no response'}`);
  }

  const jsonMatch = result.text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new Error(`No JSON object in LLM response for ${gap.page}`);

  const parsed = JSON.parse(jsonMatch[0]) as Record<string, string>;

  // Enforce char limits
  const proposedFields: Record<string, string> = {};
  const keywordsUsed: string[] = [];
  for (const [field, value] of Object.entries(parsed)) {
    if (typeof value !== 'string') continue;
    const maxLen = MAX_TEXT_LENGTH[field] ?? DEFAULT_MAX_LENGTH;
    proposedFields[field] = value.slice(0, maxLen);
  }

  // Detect which keywords made it in
  const allContent = Object.values(proposedFields).join(' ').toLowerCase();
  for (const kw of ctx.keywords) {
    if (allContent.includes(kw.toLowerCase())) {
      keywordsUsed.push(kw);
    }
  }

  const reasoning = buildReasoning(gap);

  return {
    status: 'generated',
    gapType: gap.gapType,
    proposedFields,
    reasoning,
    keywordsUsed,
    quality: gap.quality ? {
      overall: gap.quality.overall,
      signals: gap.quality.signals.map(s => ({ name: s.name, score: s.score, weight: s.weight, detail: s.detail })),
      keywordsFound: gap.quality.keywordsFound,
      keywordsMissing: gap.quality.keywordsMissing,
      servicesFound: gap.quality.servicesFound,
      servicesMissing: gap.quality.servicesMissing,
    } : undefined,
  };
}

function buildReasoning(gap: PageGap): string {
  const parts: string[] = [];

  if (gap.gapType === 'PAGE_MISSING') {
    parts.push(`No ${CMS_PAGE_LABELS[gap.page]} page exists — generated all fields from scratch.`);
    return parts.join(' ');
  }

  if (gap.missingFields.length > 0) {
    parts.push(`${gap.missingFields.length} field(s) empty: ${gap.missingFields.join(', ')}.`);
  }

  if (gap.quality) {
    parts.push(`Quality score: ${gap.quality.overall}/100.`);

    // Call out the weakest signals
    const weak = gap.quality.signals
      .filter(s => s.score < 50)
      .sort((a, b) => a.score - b.score);

    for (const s of weak.slice(0, 3)) {
      parts.push(`${s.name}: ${s.score}/100 (${s.detail}).`);
    }

    if (gap.quality.keywordsMissing.length > 0) {
      parts.push(`Missing keywords: ${gap.quality.keywordsMissing.slice(0, 4).join(', ')}.`);
    }
    if (gap.quality.servicesMissing.length > 0 && gap.quality.servicesMissing.length <= 5) {
      parts.push(`Services not mentioned: ${gap.quality.servicesMissing.slice(0, 3).join(', ')}.`);
    }
  }

  if (gap.thinFields.length > 0) {
    parts.push(`Thin content in: ${gap.thinFields.join(', ')}.`);
  }

  return parts.join(' ');
}

// ── Step 3b: Generate Images (Parallel) ───────────────────────

interface ImageGenTask {
  pageKey: CmsPageKey;
  fieldName: string;
  ctx: ImagePromptContext;
}

async function generateAllImages(
  gaps: PageGap[],
  generated: Partial<Record<CmsPageKey, GeneratedPageContent>>,
  genCtx: GenerationContext,
): Promise<void> {
  if (!isImageGenConfigured()) {
    console.warn(`${LOG} Image generation not configured — skipping`);
    return;
  }

  const tasks: ImageGenTask[] = [];

  for (const gap of gaps) {
    const missingImages = gap.missingImageFields;
    if (missingImages.length === 0) continue;

    // Skip video fields — we only generate static images
    const imageOnlyFields = missingImages.filter(f => !f.includes('video'));
    if (imageOnlyFields.length === 0) continue;

    const pageContent = generated[gap.page];
    const textContent = pageContent
      ? Object.values(pageContent.proposedFields).join(' ').slice(0, 500)
      : Object.values(gap.existingFields).join(' ').slice(0, 500);

    for (const fieldName of imageOnlyFields) {
      tasks.push({
        pageKey: gap.page,
        fieldName,
        ctx: {
          businessName: genCtx.businessName,
          city: genCtx.city,
          category: genCtx.category,
          services: genCtx.services,
          pageKey: gap.page,
          pageLabel: CMS_PAGE_LABELS[gap.page],
          fieldName,
          fieldRole: classifyFieldRole(fieldName),
          pageTextContent: textContent,
        },
      });
    }
  }

  if (tasks.length === 0) return;

  console.log(`${LOG} Generating ${tasks.length} image(s) in parallel...`);

  const results = await Promise.allSettled(
    tasks.map(async (task) => {
      const result = await generateCmsImage(task.ctx);

      if (!result.success || !result.imageBytes) {
        return { ...task, result: null as null, error: result.error ?? 'No image bytes' };
      }

      const s3Key = `cms-images/${genCtx.businessName.replace(/[^a-z0-9]/gi, '-').toLowerCase()}/${task.pageKey}/${task.fieldName}-${Date.now()}.png`;

      const upload = await uploadToS3(s3Key, result.imageBytes, {
        contentType: 'image/png',
        cacheControl: 'public, max-age=31536000',
        metadata: { page: task.pageKey, field: task.fieldName, prompt: (result.prompt ?? '').slice(0, 200) },
      });

      if (!upload.success) {
        return { ...task, result: null as null, error: `S3 upload failed: ${upload.error}` };
      }

      return {
        ...task,
        result: {
          s3Key: upload.key!,
          s3Url: upload.url!,
          prompt: result.prompt,
          negativePrompt: result.negativePrompt,
        },
        error: null as string | null,
      };
    }),
  );

  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    const outcome = results[i];

    const pageGen = generated[task.pageKey];
    if (!pageGen) continue;

    if (!pageGen.images) pageGen.images = [];

    if (outcome.status === 'rejected') {
      pageGen.images.push({
        fieldName: task.fieldName,
        status: 'error',
        error: outcome.reason?.message ?? 'Image generation failed',
      });
      continue;
    }

    const val = outcome.value;
    if (val.error || !val.result) {
      pageGen.images.push({
        fieldName: task.fieldName,
        status: 'error',
        error: val.error ?? 'Unknown error',
      });
    } else {
      pageGen.images.push({
        fieldName: task.fieldName,
        status: 'generated',
        s3Key: val.result.s3Key,
        s3Url: val.result.s3Url,
        prompt: val.result.prompt,
        negativePrompt: val.result.negativePrompt,
      });
    }
  }

  const imgGenerated = tasks.length;
  const imgSuccess = results.filter(r => r.status === 'fulfilled' && r.value.result).length;
  console.log(`${LOG} Image generation complete: ${imgSuccess}/${imgGenerated} succeeded`);
}

// Also generate images for GOOD pages that still have missing images
async function generateImagesForGoodPages(
  gaps: PageGap[],
  generated: Partial<Record<CmsPageKey, GeneratedPageContent>>,
  genCtx: GenerationContext,
): Promise<void> {
  const goodPagesWithMissingImages = gaps.filter(
    g => g.gapType === 'GOOD' && g.missingImageFields.filter(f => !f.includes('video')).length > 0,
  );

  if (goodPagesWithMissingImages.length === 0) return;

  for (const gap of goodPagesWithMissingImages) {
    if (!generated[gap.page]) {
      generated[gap.page] = {
        status: 'generated',
        gapType: 'GOOD',
        proposedFields: {},
        reasoning: 'Text content is good. Generating missing images only.',
        keywordsUsed: [],
        images: [],
      };
    }
  }

  await generateAllImages(goodPagesWithMissingImages, generated, genCtx);
}

// ── Step 4: Assemble Payloads ─────────────────────────────────

export interface AssembledPayload {
  page: CmsPageKey;
  body: Record<string, unknown>;
  fieldCount: number;
}

function assemblePayloads(
  businessId: number,
  snapshot: CmsSnapshot,
  generated: Partial<Record<CmsPageKey, GeneratedPageContent>>,
): AssembledPayload[] {
  const payloads: AssembledPayload[] = [];

  for (const [pageKey, genContent] of Object.entries(generated) as [CmsPageKey, GeneratedPageContent][]) {
    if (genContent.status !== 'generated') continue;
    if (Object.keys(genContent.proposedFields).length === 0) continue;

    const pageSnapshot = snapshot.pages[pageKey];
    const merged: Record<string, string> = {};

    // Carry over existing good text content
    if (pageSnapshot?.fields) {
      for (const [field, info] of Object.entries(pageSnapshot.fields)) {
        if ((info.type === 'text' || info.type === 'html') && info.exists && info.value) {
          merged[field] = info.value;
        }
      }
    }

    // Overlay generated content
    for (const [field, value] of Object.entries(genContent.proposedFields)) {
      merged[field] = value;
    }

    // Validate required fields per page
    const required = getRequiredFields(pageKey);
    const missingRequired = required.filter(f => !merged[f]);
    if (missingRequired.length > 0) {
      console.warn(`${LOG} Page ${pageKey} missing required fields: ${missingRequired.join(', ')} — skipping`);
      genContent.status = 'error';
      genContent.error = `Missing required fields: ${missingRequired.join(', ')}`;
      continue;
    }

    payloads.push({
      page: pageKey,
      body: { businessId, ...merged },
      fieldCount: Object.keys(merged).length,
    });
  }

  return payloads;
}

function getRequiredFields(pageKey: CmsPageKey): string[] {
  const required: Record<CmsPageKey, string[]> = {
    homepage: [],
    blog_page: ['banner_text', 'banner_description', 'page_title', 'page_description'],
    service_page: ['banner_text', 'banner_description', 'page_title', 'page_description'],
    gift_card_page: [],
    career_page: ['page_title', 'page_description'],
    about_us: ['about_us_text'],
    gallery: ['banner_heading', 'banner_body'],
  };
  return required[pageKey] ?? [];
}

// ── Step 5: Post to CMS API ───────────────────────────────────

async function postPayloads(
  businessId: number,
  payloads: AssembledPayload[],
): Promise<CmsUpsertResult[]> {
  const results = await Promise.allSettled(
    payloads.map(p => upsertCmsPage(p.page, businessId, p.body as Record<string, string>)),
  );

  return results.map((r, i) => {
    if (r.status === 'fulfilled') return r.value;
    return {
      success: false,
      page: payloads[i].page,
      message: r.reason?.message ?? 'Post failed',
    };
  });
}

// ── Image Posting ─────────────────────────────────────────────

const PAGE_IMAGE_FIELD_TO_CMS_PAGE: Record<string, string> = {
  'homepage:banner_image_url': 'homepage',
  'blog_page:banner_image_url': 'blog-page',
  'service_page:banner_image_url': 'service-page',
  'career_page:banner_image_url': 'career-page',
  'gift_card_page:banner_image_url': 'gift-card-banner',
  'gift_card_page:gift_card_page_image_url': 'gift-card-image',
};

async function postAllImages(
  businessId: number,
  generated: Partial<Record<CmsPageKey, GeneratedPageContent>>,
): Promise<CmsImageUpsertResult[]> {
  const tasks: { pageKey: CmsPageKey; img: GeneratedImageField }[] = [];

  for (const [pageKey, gen] of Object.entries(generated) as [CmsPageKey, GeneratedPageContent][]) {
    if (!gen.images) continue;
    for (const img of gen.images) {
      if (img.status === 'generated' && img.s3Url) {
        tasks.push({ pageKey, img });
      }
    }
  }

  if (tasks.length === 0) return [];

  const results = await Promise.allSettled(
    tasks.map(async ({ pageKey, img }) => {
      const cmsPage = PAGE_IMAGE_FIELD_TO_CMS_PAGE[`${pageKey}:${img.fieldName}`];
      if (!cmsPage) {
        return { success: false, page: pageKey, message: `No CMS image mapping for ${pageKey}:${img.fieldName}` } as CmsImageUpsertResult;
      }
      const result = await upsertCmsImage(
        businessId,
        cmsPage as any,
        img.s3Url!,
        img.s3Key,
      );
      if (result.success) {
        markImagePosted(businessId, pageKey, img.fieldName);
      }
      return result;
    }),
  );

  return results.map((r, i) => {
    if (r.status === 'fulfilled') return r.value;
    return { success: false, page: tasks[i].pageKey, message: r.reason?.message ?? 'Image post failed' };
  });
}

// ── Main Entry Point ──────────────────────────────────────────

export interface CmsEngineOptions {
  force?: boolean;     // bypass snapshot cache TTL
  liveMode?: boolean;  // true = actually POST to CMS API, false = preview only
}

export async function processSingleBusiness(
  businessId: number,
  options: CmsEngineOptions = {},
): Promise<BusinessCmsResult> {
  const startMs = Date.now();
  const { force = false, liveMode = false } = options;

  try {
    // ── Stage 1: Snapshot ──
    updateState(businessId, 'SNAPSHOT_FETCHING');
    const { snapshot, contentHash, unchanged } = await getOrFetchSnapshot(businessId, force);

    if (unchanged && !force) {
      // Check if generation cache is still valid
      const trends = fetchTrends();
      const keywords = extractTopKeywords(trends, 15);
      const trendHash = computeTrendHash(keywords);
      const cachedGen = readGenerationCache(businessId);

      if (cachedGen && isGenerationValid(cachedGen, contentHash, trendHash)) {
        updateState(businessId, 'SNAPSHOT_UNCHANGED');
        updateState(businessId, 'COMPLETE');
        return {
          businessId,
          businessName: snapshot.businessName,
          status: 'unchanged',
          gaps: [],
          generated: cachedGen.pages,
          durationMs: Date.now() - startMs,
        };
      }
    }

    // ── Gather context (needed for quality scoring AND generation) ──
    const trends = fetchTrends();
    const keywords = extractTopKeywords(trends, 15);
    const trendHash = computeTrendHash(keywords);
    const bizContext = await getBusinessContext(businessId);

    const genCtx: GenerationContext = {
      businessName: bizContext.name,
      city: bizContext.city,
      category: bizContext.category,
      subcategory: bizContext.subcategory,
      services: bizContext.services,
      description: bizContext.description,
      keywords,
    };

    // ── Stage 2: Gap Detection (multi-parameter quality scoring) ──
    updateState(businessId, 'GAP_DETECTING');
    const gapCtx: GapDetectionContext = {
      keywords,
      city: bizContext.city,
      businessName: bizContext.name,
      services: bizContext.services,
      category: bizContext.category,
    };
    const gaps = detectGaps(snapshot, gapCtx);
    const actionableGaps = gaps.filter(g => g.gapType !== 'GOOD');
    updateState(businessId, 'GAPS_DETECTED', {
      total: gaps.length,
      actionable: actionableGaps.length,
      avgQuality: Math.round(
        gaps.filter(g => g.quality).reduce((s, g) => s + g.quality!.overall, 0) /
        Math.max(1, gaps.filter(g => g.quality).length),
      ),
    });

    if (actionableGaps.length === 0) {
      updateState(businessId, 'COMPLETE');
      return {
        businessId,
        businessName: snapshot.businessName,
        status: 'all_good',
        gaps,
        generated: {},
        durationMs: Date.now() - startMs,
      };
    }

    // ── Stage 3: Generate Text Content (parallel) ──
    updateState(businessId, 'CONTENT_GENERATING');
    const generated = await generateAllPages(actionableGaps, genCtx);
    const genCount = Object.values(generated).filter(g => g.status === 'generated').length;
    const errCount = Object.values(generated).filter(g => g.status === 'error').length;
    updateState(businessId, 'CONTENT_GENERATED', { generated: genCount, errors: errCount });

    // ── Stage 3b: Generate Images (parallel) ──
    updateState(businessId, 'IMAGES_GENERATING');
    await generateAllImages(actionableGaps, generated, genCtx);
    await generateImagesForGoodPages(gaps, generated, genCtx);
    const totalImages = Object.values(generated).reduce(
      (sum, g) => sum + (g.images?.length ?? 0), 0,
    );
    const successImages = Object.values(generated).reduce(
      (sum, g) => sum + (g.images?.filter(i => i.status === 'generated').length ?? 0), 0,
    );
    updateState(businessId, 'IMAGES_GENERATED', { total: totalImages, success: successImages });

    // ── Stage 4: Assemble ──
    updateState(businessId, 'ASSEMBLING');
    const payloads = assemblePayloads(businessId, snapshot, generated);
    updateState(businessId, 'ASSEMBLED', { payloads: payloads.length });

    // ── Write cache ──
    writeGenerationCache(businessId, contentHash, trendHash, generated);

    // ── Stage 5: Post (if live mode) ──
    let postResults: CmsUpsertResult[] | undefined;
    if (liveMode && payloads.length > 0) {
      updateState(businessId, 'POSTING');
      postResults = await postPayloads(businessId, payloads);

      for (const pr of postResults) {
        if (pr.success) {
          markPagePosted(businessId, pr.page);
        }
      }

      // Post generated images too
      const imagePostResults = await postAllImages(businessId, generated);
      const textPosted = postResults.filter(r => r.success).length;
      updateState(businessId, 'POSTED', {
        textPosted,
        textFailed: postResults.filter(r => !r.success).length,
        imagesPosted: imagePostResults.filter(r => r.success).length,
        imagesFailed: imagePostResults.filter(r => !r.success).length,
      });

      if (textPosted > 0 || imagePostResults.some(r => r.success)) {
        invalidateSnapshotCache(businessId);
      }
    }

    updateState(businessId, 'COMPLETE');

    return {
      businessId,
      businessName: snapshot.businessName,
      status: 'complete',
      gaps,
      generated,
      postResults,
      durationMs: Date.now() - startMs,
    };

  } catch (e: any) {
    updateState(businessId, 'ERROR', { error: e.message });
    return {
      businessId,
      businessName: '',
      status: 'error',
      gaps: [],
      generated: {},
      error: e.message,
      durationMs: Date.now() - startMs,
    };
  }
}

// ── Preview Read (for UI — no computation) ────────────────────

export function readCmsPreview(businessId: number): CmsCacheBundle {
  return readFullCache(businessId);
}

// ── Post Single Page (manual approve from UI) ─────────────────

export async function postSingleImage(
  businessId: number,
  page: CmsPageKey,
  fieldName: string,
): Promise<CmsImageUpsertResult> {
  const cached = readGenerationCache(businessId);
  if (!cached || !cached.pages[page]?.images) {
    return { success: false, page, message: 'No generated images found for this page' };
  }

  const img = cached.pages[page]!.images!.find(i => i.fieldName === fieldName);
  if (!img) {
    return { success: false, page, message: `No image found for field ${fieldName}` };
  }
  if (img.status === 'posted') {
    return { success: false, page, message: 'Already posted' };
  }
  if (img.status !== 'generated' || !img.s3Url) {
    return { success: false, page, message: `Image status is "${img.status}", not ready to post` };
  }

  const cmsPage = PAGE_IMAGE_FIELD_TO_CMS_PAGE[`${page}:${fieldName}`];
  if (!cmsPage) {
    return { success: false, page, message: `No CMS image mapping for ${page}:${fieldName}` };
  }

  const result = await upsertCmsImage(businessId, cmsPage as any, img.s3Url, img.s3Key);
  if (result.success) {
    markImagePosted(businessId, page, fieldName);
    invalidateSnapshotCache(businessId);
  }
  return result;
}

export async function postSinglePage(
  businessId: number,
  page: CmsPageKey,
): Promise<CmsUpsertResult> {
  const cached = readGenerationCache(businessId);
  if (!cached || !cached.pages[page]) {
    return { success: false, page, message: 'No generated content found for this page' };
  }

  const genContent = cached.pages[page]!;
  if (genContent.status === 'posted') {
    return { success: false, page, message: 'Already posted' };
  }
  if (genContent.status !== 'generated') {
    return { success: false, page, message: `Page status is "${genContent.status}", not "generated"` };
  }

  // Build merged payload from snapshot + generated
  const snapshotCache = readSnapshotCache(businessId);
  const merged: Record<string, string> = {};

  if (snapshotCache?.snapshot.pages[page]?.fields) {
    for (const [field, info] of Object.entries(snapshotCache.snapshot.pages[page].fields!)) {
      if ((info.type === 'text' || info.type === 'html') && info.exists && info.value) {
        merged[field] = info.value;
      }
    }
  }

  for (const [field, value] of Object.entries(genContent.proposedFields)) {
    merged[field] = value;
  }

  const result = await upsertCmsPage(page, businessId, merged);
  if (result.success) {
    markPagePosted(businessId, page);
    invalidateSnapshotCache(businessId);
  }
  return result;
}
