/**
 * CMS API Client — ThemeOne CMS Service-to-Service API.
 *
 * Endpoints (relative to CMS_BASE = /api/v0/services/cms):
 *   - GET  /snapshot/:businessId   — full CMS state for a business
 *   - POST /homepage               — upsert homepage text content
 *   - POST /blog-page              — upsert blog page text content
 *   - POST /service-page           — upsert service page text content
 *   - POST /gift-card-page         — upsert gift card page text content
 *   - POST /career-page            — upsert career page text content
 *   - POST /about-us               — upsert about us text content
 *   - POST /gallery                — upsert gallery text content
 *   - POST /images                 — upsert page image URL
 */

import jwt from 'jsonwebtoken';

const BUSINESS_BACKEND_URL = process.env.BUSINESS_BACKEND_URL || 'http://localhost:9000';
const JWT_SECRET = process.env.JWT_SECRET || '';
const CMS_BASE = '/api/v0/services/cms';
const LOG = '[CMS-API]';
const REQUEST_TIMEOUT_MS = 15_000;

// ── Snapshot Types ────────────────────────────────────────────

export interface CmsFieldInfo {
  type: 'text' | 'image' | 'video' | 'html';
  exists: boolean;
  value: string | null;
}

export interface CmsPageSnapshot {
  exists: boolean;
  is_active: boolean | null;
  fields: Record<string, CmsFieldInfo> | null;
}

export interface CmsSnapshot {
  businessId: number;
  businessName: string;
  pages: {
    homepage: CmsPageSnapshot;
    blog_page: CmsPageSnapshot;
    service_page: CmsPageSnapshot;
    gift_card_page: CmsPageSnapshot;
    career_page: CmsPageSnapshot;
    about_us: CmsPageSnapshot;
    gallery: CmsPageSnapshot;
  };
}

export type CmsPageKey = keyof CmsSnapshot['pages'];

export const CMS_PAGE_KEYS: CmsPageKey[] = [
  'homepage', 'blog_page', 'service_page', 'gift_card_page',
  'career_page', 'about_us', 'gallery',
];

export const CMS_PAGE_LABELS: Record<CmsPageKey, string> = {
  homepage: 'Homepage',
  blog_page: 'Blog Page',
  service_page: 'Service Page',
  gift_card_page: 'Gift Card Page',
  career_page: 'Career Page',
  about_us: 'About Us',
  gallery: 'Gallery',
};

export const CMS_PAGE_ENDPOINTS: Record<CmsPageKey, string> = {
  homepage: '/homepage',
  blog_page: '/blog-page',
  service_page: '/service-page',
  gift_card_page: '/gift-card-page',
  career_page: '/career-page',
  about_us: '/about-us',
  gallery: '/gallery',
};

// ── Upsert Result ─────────────────────────────────────────────

export interface CmsUpsertResult {
  success: boolean;
  page: CmsPageKey;
  message: string;
  errorCode?: string;
}

export interface CmsImageUpsertResult {
  success: boolean;
  page: string;
  message: string;
  errorCode?: string;
}

// ── JWT ───────────────────────────────────────────────────────

function signServiceToken(): string {
  if (!JWT_SECRET) throw new Error('JWT_SECRET not set — cannot call CMS API');
  return jwt.sign(
    { service: 'seo-service', action: 'cms-management' },
    JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '5m' },
  );
}

function authHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${signServiceToken()}`,
  };
}

// ── Snapshot ──────────────────────────────────────────────────

export async function fetchCmsSnapshot(businessId: number): Promise<CmsSnapshot> {
  const res = await fetch(`${BUSINESS_BACKEND_URL}${CMS_BASE}/snapshot/${businessId}`, {
    method: 'GET',
    headers: authHeaders(),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  const json = await res.json();

  if (!res.ok || !json.success) {
    const msg = json.error || json.errorCode || `API returned ${res.status}`;
    console.error(`${LOG} Snapshot failed for biz ${businessId}:`, msg);
    throw new Error(`CMS snapshot failed: ${msg}`);
  }

  return json.data as CmsSnapshot;
}

// ── Text Upsert (all 7 pages) ────────────────────────────────

export async function upsertCmsPage(
  page: CmsPageKey,
  businessId: number,
  fields: Record<string, string>,
): Promise<CmsUpsertResult> {
  const endpoint = CMS_PAGE_ENDPOINTS[page];
  if (!endpoint) {
    return { success: false, page, message: `Unknown CMS page: ${page}` };
  }

  try {
    const res = await fetch(`${BUSINESS_BACKEND_URL}${CMS_BASE}${endpoint}`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ businessId, ...fields }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    const data = await res.json();

    if (res.ok && (data.success !== false)) {
      console.log(`${LOG} Upserted ${page} for biz ${businessId}`);
      return { success: true, page, message: `${CMS_PAGE_LABELS[page]} updated.` };
    }

    console.warn(`${LOG} Upsert ${page} failed ${res.status}:`, data);
    return {
      success: false,
      page,
      message: data.error || `API returned ${res.status}`,
      errorCode: data.errorCode,
    };
  } catch (err: any) {
    console.error(`${LOG} Upsert ${page} fetch failed:`, err.message);
    return { success: false, page, message: `CMS API unreachable: ${err.message}` };
  }
}

// ── Image Upsert ──────────────────────────────────────────────

type CmsImagePage =
  | 'homepage' | 'blog-page' | 'service-page'
  | 'career-page' | 'gift-card-banner' | 'gift-card-image';

export async function upsertCmsImage(
  businessId: number,
  page: CmsImagePage,
  imageUrl: string,
  s3Key?: string,
): Promise<CmsImageUpsertResult> {
  try {
    const body: Record<string, unknown> = { businessId, page, imageUrl };
    if (s3Key) body.s3Key = s3Key;

    const res = await fetch(`${BUSINESS_BACKEND_URL}${CMS_BASE}/images`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    const data = await res.json();

    if (res.ok && (data.success !== false)) {
      console.log(`${LOG} Image upserted for biz ${businessId} page ${page}`);
      return { success: true, page, message: `Image updated for ${page}.` };
    }

    console.warn(`${LOG} Image upsert failed ${res.status}:`, data);
    return {
      success: false,
      page,
      message: data.error || `API returned ${res.status}`,
      errorCode: data.errorCode,
    };
  } catch (err: any) {
    console.error(`${LOG} Image upsert fetch failed:`, err.message);
    return { success: false, page, message: `CMS API unreachable: ${err.message}` };
  }
}
