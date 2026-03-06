/**
 * Blog Engine — Automated blog generation using Google Trends + business context.
 *
 * Flow:
 *   1. Fetch trending keywords via PyTrends (Python script)
 *   2. Get business details from DB (name, city, services, category)
 *   3. Use LLM to craft 2 unique blog titles per business using trends + context
 *   4. Call business-backend's generateScheduledBlogs() to create & schedule them
 *
 * This is an isolated process — triggered via API or cron, never on page refresh.
 */

import { execSync } from 'child_process';
import path from 'path';
import jwt from 'jsonwebtoken';
import { readonlyQuery } from '@/lib/businessDb';
import { generateText } from '@/lib/(atoms)/ai/bedrock';

const BUSINESS_BACKEND_URL = 'http://localhost:9000';
const BLOG_API_PATH = '/api/v0/services/blog-generation/scheduled';
const JWT_SECRET = process.env.JWT_SECRET || 'de-Finibus-Bonorum-et-Malorum-256-bit';
const TRENDS_SCRIPT = path.join(process.cwd(), 'scripts/fetch-trends.py');

interface TrendKeyword {
  keyword: string;
  score: number;
}

interface TrendData {
  fetched_at: string;
  categories: Record<string, {
    top_keywords: TrendKeyword[];
  }>;
}

interface BusinessContext {
  id: number;
  name: string;
  city: string;
  category: string;
  subcategory: string;
  services: string[];
  description: string;
}

interface BlogPlan {
  businessId: number;
  businessName: string;
  blogs: Array<{ title: string; publishDate: string; keywords: string }>;
}

interface BlogEngineResult {
  success: boolean;
  trendsUsed: string[];
  plans: BlogPlan[];
  results: any[];
  errors: string[];
}

// ─── 1. Fetch Trends ────────────────────────────────────────────────────────

const TRENDS_CACHE_FILE = path.join(process.cwd(), 'data/trends-cache.json');
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

const FALLBACK_KEYWORDS: TrendKeyword[] = [
  { keyword: 'gel nails', score: 80 },
  { keyword: 'nail art trends 2026', score: 75 },
  { keyword: 'spring nail designs', score: 70 },
  { keyword: 'press on nails', score: 65 },
  { keyword: 'acrylic nails', score: 60 },
  { keyword: 'pedicure ideas', score: 55 },
  { keyword: 'dip powder nails', score: 50 },
  { keyword: 'nail salon near me', score: 45 },
  { keyword: 'lash extensions', score: 40 },
  { keyword: 'eyebrow threading', score: 35 },
  { keyword: 'facial treatment', score: 30 },
  { keyword: 'spa day deals', score: 25 },
  { keyword: 'beauty trends', score: 20 },
  { keyword: 'waxing services', score: 15 },
  { keyword: 'microblading', score: 10 },
];

function fetchTrends(categories: string[] = ['nail_salon', 'beauty']): TrendData {
  const fs = require('fs');

  // Check cache first
  try {
    if (fs.existsSync(TRENDS_CACHE_FILE)) {
      const cached = JSON.parse(fs.readFileSync(TRENDS_CACHE_FILE, 'utf-8'));
      const age = Date.now() - new Date(cached.fetched_at).getTime();
      if (age < CACHE_TTL_MS && extractTopKeywords(cached).length > 0) {
        console.log('[blog-engine] Using cached trends from', cached.fetched_at);
        return cached;
      }
    }
  } catch {}

  // Fetch fresh
  try {
    const cats = categories.join(' ');
    const raw = execSync(`python3 "${TRENDS_SCRIPT}" --categories ${cats} 2>/dev/null`, {
      encoding: 'utf-8',
      timeout: 60_000,
    });
    const data = JSON.parse(raw) as TrendData;
    if (extractTopKeywords(data).length > 0) {
      // Cache it
      try {
        const dir = path.dirname(TRENDS_CACHE_FILE);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(TRENDS_CACHE_FILE, JSON.stringify(data, null, 2));
      } catch {}
      return data;
    }
  } catch (e: any) {
    console.warn('[blog-engine] PyTrends fetch failed:', e.message);
  }

  // Fallback
  console.log('[blog-engine] Using fallback keywords');
  return {
    fetched_at: new Date().toISOString(),
    categories: {
      fallback: { top_keywords: FALLBACK_KEYWORDS },
    },
  };
}

function extractTopKeywords(trends: TrendData, limit = 15): string[] {
  const all: TrendKeyword[] = [];
  for (const cat of Object.values(trends.categories)) {
    all.push(...(cat.top_keywords || []));
  }
  all.sort((a, b) => b.score - a.score);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const kw of all) {
    const lower = kw.keyword.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      result.push(kw.keyword);
    }
    if (result.length >= limit) break;
  }
  return result;
}

// ─── 2. Get Business Context ────────────────────────────────────────────────

async function getBusinessContext(businessId: number): Promise<BusinessContext> {
  const biz = await readonlyQuery('new_business', 'findFirst', {
    where: { id: businessId },
    select: {
      id: true, name: true, address: true,
      category_name: true, subcategory_name: true, description: true,
    },
  }, businessId) as any;

  if (!biz) throw new Error(`Business ${businessId} not found`);

  const services = await readonlyQuery('business_custom_service', 'findMany', {
    where: {},
    select: { name: true },
    take: 20,
  }, businessId) as any[];

  const city = parseCityFromAddress(biz.address || '');

  return {
    id: biz.id,
    name: biz.name || `Business ${businessId}`,
    city,
    category: biz.category_name || '',
    subcategory: biz.subcategory_name || '',
    services: (services || []).map((s: any) => s.name).filter(Boolean),
    description: (biz.description || '').substring(0, 200),
  };
}

function parseCityFromAddress(address: string): string {
  if (!address) return 'Houston';
  const parts = address.split(',').map(p => p.trim()).filter(Boolean);
  if (parts.length >= 2) return parts[parts.length - 2];
  return parts[0] || 'Houston';
}

// ─── 3. Generate Blog Titles via LLM ────────────────────────────────────────

async function generateBlogTitles(
  biz: BusinessContext,
  trendingKeywords: string[],
  existingTitles: string[],
  count = 2,
): Promise<Array<{ title: string; keywords: string }>> {
  const serviceList = biz.services.slice(0, 10).join(', ') || 'general beauty services';
  const trendsList = trendingKeywords.slice(0, 10).join(', ');
  const existingList = existingTitles.length > 0
    ? `\nAlready published (DO NOT repeat similar topics):\n${existingTitles.map(t => `- ${t}`).join('\n')}`
    : '';

  const prompt = `You are an SEO content strategist for local beauty/salon businesses.

Business: ${biz.name}
Location: ${biz.city}
Category: ${biz.category} / ${biz.subcategory}
Services offered: ${serviceList}

Trending keywords right now: ${trendsList}
${existingList}

Generate exactly ${count} blog article ideas for this business. Each must:
1. Incorporate at least one trending keyword naturally
2. Be local SEO-friendly (include city name when natural)
3. Be engaging and useful for potential customers
4. Be unique from each other and from any existing titles
5. Max 120 characters for the title

Respond ONLY with valid JSON array:
[
  { "title": "...", "keywords": "keyword1, keyword2, keyword3" },
  { "title": "...", "keywords": "keyword1, keyword2, keyword3" }
]`;

  const result = await generateText(prompt, {
    model: 'sonnet',
    temperature: 0.8,
    maxTokens: 500,
    feature: 'intelligence:blog-engine',
  });

  if (!result.success || !result.text) {
    throw new Error('LLM failed to generate blog titles: ' + (result.error || 'no response'));
  }

  const jsonMatch = result.text.match(/\[[\s\S]*\]/);
  if (!jsonMatch) throw new Error('LLM response had no JSON array');

  const parsed = JSON.parse(jsonMatch[0]) as Array<{ title: string; keywords: string }>;
  return parsed.slice(0, count);
}

// ─── 4. Get Recent Titles (dedup) ───────────────────────────────────────────

async function getRecentBlogTitles(businessId: number): Promise<string[]> {
  const recent = await readonlyQuery('blogs_table', 'findMany', {
    where: { status: { not: 'deleted' } },
    select: { title: true },
    orderBy: { created_at: 'desc' },
    take: 20,
  }, businessId) as any[];

  return (recent || []).map((b: any) => b.title).filter(Boolean);
}

// ─── 5. Call Business-Backend API ────────────────────────────────────────────

function signServiceToken(): string {
  return jwt.sign(
    { service: 'seo-service', action: 'blog-generation' },
    JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '5m' },
  );
}

async function callGenerateScheduledBlogs(plan: BlogPlan): Promise<any> {
  const token = signServiceToken();
  const body = {
    businessId: plan.businessId,
    blogs: plan.blogs.map(b => ({ title: b.title, publishDate: b.publishDate })),
  };

  const res = await fetch(`${BUSINESS_BACKEND_URL}${BLOG_API_PATH}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });

  const data = await res.json();
  if (!res.ok && !data.results) {
    throw new Error(data.error?.message || data.error || `API returned ${res.status}`);
  }
  return data;
}

// ─── 6. Schedule Dates ──────────────────────────────────────────────────────

function getNextPublishDates(count = 2): string[] {
  const dates: string[] = [];
  const now = new Date();
  const dayOfWeek = now.getUTCDay();
  const daysUntilMonday = dayOfWeek === 0 ? 1 : 8 - dayOfWeek;
  const nextMonday = new Date(now);
  nextMonday.setDate(now.getDate() + daysUntilMonday);
  nextMonday.setUTCHours(9, 0, 0, 0);

  dates.push(nextMonday.toISOString());

  if (count >= 2) {
    const thursday = new Date(nextMonday);
    thursday.setDate(nextMonday.getDate() + 3);
    dates.push(thursday.toISOString());
  }

  for (let i = 2; i < count; i++) {
    const d = new Date(nextMonday);
    d.setDate(nextMonday.getDate() + 7 + (i - 2) * 3);
    dates.push(d.toISOString());
  }

  return dates;
}

// ─── Main Entry Point ───────────────────────────────────────────────────────

export async function runBlogEngine(businessIds: number[]): Promise<BlogEngineResult> {
  const errors: string[] = [];
  const plans: BlogPlan[] = [];
  const results: any[] = [];

  // Step 1: Get trends
  let trends: TrendData;
  try {
    trends = fetchTrends(['nail_salon', 'beauty', 'spa']);
  } catch (e: any) {
    return { success: false, trendsUsed: [], plans: [], results: [], errors: [`Trends fetch failed: ${e.message}`] };
  }

  const topKeywords = extractTopKeywords(trends, 15);
  if (topKeywords.length === 0) {
    return { success: false, trendsUsed: [], plans: [], results: [], errors: ['No trending keywords found'] };
  }

  // Step 2-4: For each business, generate titles and schedule
  for (const bizId of businessIds) {
    try {
      const scheduledBlogs = await readonlyQuery('blogs_table', 'count', {
        where: {
          status: { in: ['scheduled', 'draft'] },
          scheduled_at: { gte: new Date().toISOString(), lt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString() },
          deleted_at: null,
        },
      }, bizId) as number;

      if (scheduledBlogs >= 2) {
        console.log(`[blog-engine] Business ${bizId}: Already has ${scheduledBlogs} blog(s) scheduled — skipping`);
        errors.push(`Business ${bizId}: Already has ${scheduledBlogs} blog(s) scheduled — skipping`);
        continue;
      }

      const biz = await getBusinessContext(bizId);
      const existingTitles = await getRecentBlogTitles(bizId);

      // Rotate keywords — each business gets a slightly different slice
      const offset = bizId % topKeywords.length;
      const rotatedKeywords = [
        ...topKeywords.slice(offset),
        ...topKeywords.slice(0, offset),
      ];

      const blogTitles = await generateBlogTitles(biz, rotatedKeywords, existingTitles, 2);
      const publishDates = getNextPublishDates(blogTitles.length);

      const plan: BlogPlan = {
        businessId: bizId,
        businessName: biz.name,
        blogs: blogTitles.map((b, i) => ({
          title: b.title,
          publishDate: publishDates[i],
          keywords: b.keywords,
        })),
      };
      plans.push(plan);

      // Step 5: Call business-backend to actually create the blogs
      const result = await callGenerateScheduledBlogs(plan);
      results.push({ businessId: bizId, ...result });

    } catch (e: any) {
      errors.push(`Business ${bizId}: ${e.message}`);
    }
  }

  return {
    success: errors.length === 0,
    trendsUsed: topKeywords.slice(0, 10),
    plans,
    results,
    errors,
  };
}

// Add blogs_table to allowed models if not there
export { fetchTrends, extractTopKeywords, getBusinessContext, generateBlogTitles };
