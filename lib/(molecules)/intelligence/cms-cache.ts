/**
 * CMS Cache — Two-layer disk-backed cache with state tracking.
 *
 * Layer A: Snapshot Cache  — stores the CMS snapshot + content hash.
 *          Avoids re-fetching the snapshot API within the TTL window.
 *          If the content hash is unchanged, all downstream work is skipped.
 *
 * Layer B: Generation Cache — stores AI-generated content per page.
 *          Keyed by (sourceHash + trendHash). If both match, the generated
 *          content is still valid and won't be regenerated.
 *
 * State Tracking: Every business has a pipeline state persisted to disk
 *                 at every stage transition.
 *
 * All files live under data/cms-cache/ and are gitignored.
 */

import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import type { CmsSnapshot, CmsPageKey } from '@/lib/(atoms)/api-clients/cms-api-client';

const CACHE_DIR = path.join(process.cwd(), 'data', 'cms-cache');
const SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const LOG = '[CMS-Cache]';

// ── Types ─────────────────────────────────────────────────────

export type CmsStage =
  | 'IDLE'
  | 'SNAPSHOT_FETCHING'
  | 'SNAPSHOT_CACHED'
  | 'SNAPSHOT_UNCHANGED'
  | 'GAP_DETECTING'
  | 'GAPS_DETECTED'
  | 'CONTENT_GENERATING'
  | 'CONTENT_GENERATED'
  | 'IMAGES_GENERATING'
  | 'IMAGES_GENERATED'
  | 'ASSEMBLING'
  | 'ASSEMBLED'
  | 'POSTING'
  | 'POSTED'
  | 'COMPLETE'
  | 'ERROR';

export interface StageEntry {
  stage: CmsStage;
  at: string;
  meta?: Record<string, unknown>;
}

export interface CmsState {
  businessId: number;
  stage: CmsStage;
  stageEnteredAt: string;
  history: StageEntry[];
  lastRunAt: string | null;
  lastCompleteAt: string | null;
  error: string | null;
}

export interface CachedSnapshot {
  businessId: number;
  businessName: string;
  fetchedAt: string;
  contentHash: string;
  snapshot: CmsSnapshot;
}

export type PageGapType = 'PAGE_MISSING' | 'FIELDS_MISSING' | 'NEEDS_UPGRADE' | 'GOOD';
export type PageGenStatus = 'generated' | 'posted' | 'skipped' | 'error';

export interface QualitySignalData {
  name: string;
  score: number;
  weight: number;
  detail: string;
}

export interface PageQualityData {
  overall: number;
  signals: QualitySignalData[];
  keywordsFound: string[];
  keywordsMissing: string[];
  servicesFound: string[];
  servicesMissing: string[];
}

export interface GeneratedImageField {
  fieldName: string;
  status: 'generated' | 'posted' | 'error';
  s3Key?: string;
  s3Url?: string;
  prompt?: string;
  negativePrompt?: string;
  error?: string;
  postedAt?: string;
}

export interface GeneratedPageContent {
  status: PageGenStatus;
  gapType: PageGapType;
  proposedFields: Record<string, string>;
  reasoning: string;
  keywordsUsed: string[];
  quality?: PageQualityData;
  images?: GeneratedImageField[];
  postedAt?: string;
  error?: string;
}

export interface CachedGeneration {
  businessId: number;
  generatedAt: string;
  sourceHash: string;
  trendHash: string;
  pages: Partial<Record<CmsPageKey, GeneratedPageContent>>;
}

// ── Directory Bootstrap ───────────────────────────────────────

function ensureCacheDir(): void {
  if (!fs.existsSync(CACHE_DIR)) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
  }
}

function snapshotPath(businessId: number): string {
  return path.join(CACHE_DIR, `${businessId}-snapshot.json`);
}

function generationPath(businessId: number): string {
  return path.join(CACHE_DIR, `${businessId}-generated.json`);
}

function statePath(businessId: number): string {
  return path.join(CACHE_DIR, `${businessId}-state.json`);
}

// ── Content Hash ──────────────────────────────────────────────

export function computeContentHash(snapshot: CmsSnapshot): string {
  const parts: string[] = [];
  for (const pageData of Object.values(snapshot.pages)) {
    if (!pageData.fields) continue;
    for (const field of Object.values(pageData.fields)) {
      if (field.type === 'text' || field.type === 'html') {
        parts.push(field.value ?? '');
      }
    }
  }
  return createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 16);
}

export function computeTrendHash(keywords: string[]): string {
  return createHash('sha256').update(keywords.join('|')).digest('hex').slice(0, 16);
}

// ── Layer A: Snapshot Cache ───────────────────────────────────

export function readSnapshotCache(businessId: number): CachedSnapshot | null {
  try {
    const fp = snapshotPath(businessId);
    if (!fs.existsSync(fp)) return null;
    return JSON.parse(fs.readFileSync(fp, 'utf-8')) as CachedSnapshot;
  } catch {
    return null;
  }
}

export function isSnapshotFresh(cached: CachedSnapshot): boolean {
  const age = Date.now() - new Date(cached.fetchedAt).getTime();
  return age < SNAPSHOT_TTL_MS;
}

export function invalidateSnapshotCache(businessId: number): void {
  const fp = snapshotPath(businessId);
  if (fs.existsSync(fp)) {
    fs.unlinkSync(fp);
    console.log(`${LOG} Invalidated snapshot cache for biz ${businessId}`);
  }
}

export function writeSnapshotCache(
  businessId: number,
  snapshot: CmsSnapshot,
  contentHash: string,
): void {
  ensureCacheDir();
  const data: CachedSnapshot = {
    businessId,
    businessName: snapshot.businessName,
    fetchedAt: new Date().toISOString(),
    contentHash,
    snapshot,
  };
  fs.writeFileSync(snapshotPath(businessId), JSON.stringify(data, null, 2));
}

// ── Layer B: Generation Cache ─────────────────────────────────

export function readGenerationCache(businessId: number): CachedGeneration | null {
  try {
    const fp = generationPath(businessId);
    if (!fs.existsSync(fp)) return null;
    return JSON.parse(fs.readFileSync(fp, 'utf-8')) as CachedGeneration;
  } catch {
    return null;
  }
}

export function isGenerationValid(
  cached: CachedGeneration,
  currentSourceHash: string,
  currentTrendHash: string,
): boolean {
  return cached.sourceHash === currentSourceHash && cached.trendHash === currentTrendHash;
}

export function writeGenerationCache(
  businessId: number,
  sourceHash: string,
  trendHash: string,
  pages: Partial<Record<CmsPageKey, GeneratedPageContent>>,
): void {
  ensureCacheDir();
  const data: CachedGeneration = {
    businessId,
    generatedAt: new Date().toISOString(),
    sourceHash,
    trendHash,
    pages,
  };
  fs.writeFileSync(generationPath(businessId), JSON.stringify(data, null, 2));
}

export function markPagePosted(businessId: number, page: CmsPageKey): void {
  const cached = readGenerationCache(businessId);
  if (!cached || !cached.pages[page]) return;
  cached.pages[page]!.status = 'posted';
  cached.pages[page]!.postedAt = new Date().toISOString();
  fs.writeFileSync(generationPath(businessId), JSON.stringify(cached, null, 2));
}

export function markImagePosted(businessId: number, page: CmsPageKey, fieldName: string): void {
  const cached = readGenerationCache(businessId);
  if (!cached || !cached.pages[page]?.images) return;
  const img = cached.pages[page]!.images!.find(i => i.fieldName === fieldName);
  if (img) {
    img.status = 'posted';
    img.postedAt = new Date().toISOString();
  }
  fs.writeFileSync(generationPath(businessId), JSON.stringify(cached, null, 2));
}

// ── State Tracking ────────────────────────────────────────────

export function readState(businessId: number): CmsState {
  try {
    const fp = statePath(businessId);
    if (fs.existsSync(fp)) {
      return JSON.parse(fs.readFileSync(fp, 'utf-8')) as CmsState;
    }
  } catch {}
  return {
    businessId,
    stage: 'IDLE',
    stageEnteredAt: new Date().toISOString(),
    history: [],
    lastRunAt: null,
    lastCompleteAt: null,
    error: null,
  };
}

export function updateState(
  businessId: number,
  stage: CmsStage,
  meta?: Record<string, unknown>,
): void {
  ensureCacheDir();
  const state = readState(businessId);
  const now = new Date().toISOString();

  state.stage = stage;
  state.stageEnteredAt = now;
  state.history.push({ stage, at: now, meta });

  if (stage === 'SNAPSHOT_FETCHING' && !state.lastRunAt) {
    state.lastRunAt = now;
  }
  if (stage === 'COMPLETE') {
    state.lastCompleteAt = now;
    state.error = null;
  }
  if (stage === 'ERROR') {
    state.error = (meta?.error as string) ?? 'Unknown error';
  }

  // Cap history to last 50 entries to prevent unbounded growth
  if (state.history.length > 50) {
    state.history = state.history.slice(-50);
  }

  fs.writeFileSync(statePath(businessId), JSON.stringify(state, null, 2));
}

// ── Combined Read (for UI) ────────────────────────────────────

export interface CmsCacheBundle {
  state: CmsState;
  snapshot: CachedSnapshot | null;
  generation: CachedGeneration | null;
}

export function readFullCache(businessId: number): CmsCacheBundle {
  return {
    state: readState(businessId),
    snapshot: readSnapshotCache(businessId),
    generation: readGenerationCache(businessId),
  };
}

// ── Lock File (for cron) ──────────────────────────────────────

const LOCK_FILE = path.join(CACHE_DIR, 'cms-engine.lock');
const LOCK_MAX_AGE_MS = 30 * 60 * 1000; // 30 min stale lock protection

export function acquireLock(): boolean {
  ensureCacheDir();

  if (fs.existsSync(LOCK_FILE)) {
    try {
      const lock = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf-8'));
      const age = Date.now() - new Date(lock.acquiredAt).getTime();
      if (age < LOCK_MAX_AGE_MS) {
        console.log(`${LOG} Lock held by pid ${lock.pid} for ${Math.round(age / 1000)}s — skipping`);
        return false;
      }
      console.warn(`${LOG} Stale lock (${Math.round(age / 1000)}s) — force releasing`);
    } catch {}
  }

  fs.writeFileSync(LOCK_FILE, JSON.stringify({
    pid: process.pid,
    acquiredAt: new Date().toISOString(),
  }));
  return true;
}

export function releaseLock(): void {
  try {
    if (fs.existsSync(LOCK_FILE)) fs.unlinkSync(LOCK_FILE);
  } catch {}
}
