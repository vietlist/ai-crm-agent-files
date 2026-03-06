/**
 * Admin Lead Import Service
 *
 * Handles CSV parsing, row validation, phone/email normalization,
 * score calculation, de-duplication, and bulk insertion for
 * admin-uploaded leads.
 */

import { db } from '@/lib/(atoms)/db/prisma';
import { calculateProspectScore } from './prospect-score';
import { calculateSalonGraderScore } from './salongrader-score';
import type { SalonGraderData } from '@/lib/(atoms)/api-clients/salon-grader-client';

const LOG = '[AdminImport]';
const MAX_ROWS = 500;
const PRIORITY_BOOST = 10;

// ── Types ────────────────────────────────────────────────────

export interface LeadImportRow {
  salonName: string;
  city: string;
  state: string;
  email?: string | null;
  phone?: string | null;
  googleRating?: number | null;
  googleReviewCount?: number | null;
  hasWebsite?: boolean | null;
  websiteUrl?: string | null;
  priority?: 'high' | 'normal';
}

export interface ImportResult {
  imported: number;
  duplicates: number;
  invalid: number;
  errors: Array<{ row: number; reason: string }>;
}

// ── Phone / Email normalization ──────────────────────────────

function normalizePhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  if (digits.length === 10) return digits;
  return null;
}

function normalizeEmail(email: string | null | undefined): string | null {
  if (!email) return null;
  const trimmed = email.trim().toLowerCase();
  return trimmed.includes('@') ? trimmed : null;
}

// ── CSV Parser ───────────────────────────────────────────────

function splitCSVLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

export function parseLeadCSV(text: string): LeadImportRow[] {
  const lines = text.split(/\r?\n/).filter(l => l.trim().length > 0);
  if (lines.length < 2) return [];

  const headers = splitCSVLine(lines[0]).map(h => h.toLowerCase().replace(/^["']|["']$/g, ''));

  const idx = {
    salonName: headers.indexOf('salonname'),
    city: headers.indexOf('city'),
    state: headers.indexOf('state'),
    email: headers.indexOf('email'),
    phone: headers.indexOf('phone'),
    googleRating: headers.indexOf('googlerating'),
    googleReviewCount: headers.indexOf('googlereviewcount'),
    hasWebsite: headers.indexOf('haswebsite'),
    websiteUrl: headers.indexOf('websiteurl'),
    priority: headers.indexOf('priority'),
  };

  if (idx.salonName === -1 || idx.city === -1 || idx.state === -1) return [];

  const rows: LeadImportRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const fields = splitCSVLine(lines[i]);
    const salonName = fields[idx.salonName];
    const city = fields[idx.city];
    const state = fields[idx.state];
    if (!salonName || !city || !state) continue;

    const ratingStr = idx.googleRating >= 0 ? fields[idx.googleRating] : undefined;
    const reviewStr = idx.googleReviewCount >= 0 ? fields[idx.googleReviewCount] : undefined;
    const websiteStr = idx.hasWebsite >= 0 ? fields[idx.hasWebsite]?.toLowerCase() : undefined;
    const priorityStr = idx.priority >= 0 ? fields[idx.priority]?.toLowerCase() : undefined;

    rows.push({
      salonName,
      city,
      state,
      email: idx.email >= 0 ? fields[idx.email] || null : null,
      phone: idx.phone >= 0 ? fields[idx.phone] || null : null,
      googleRating: ratingStr ? parseFloat(ratingStr) || null : null,
      googleReviewCount: reviewStr ? parseInt(reviewStr, 10) || null : null,
      hasWebsite: websiteStr === 'true' || websiteStr === '1' ? true : websiteStr === 'false' || websiteStr === '0' ? false : null,
      websiteUrl: idx.websiteUrl >= 0 ? fields[idx.websiteUrl] || null : null,
      priority: priorityStr === 'high' ? 'high' : 'normal',
    });
  }

  return rows;
}

// ── Row Validation ───────────────────────────────────────────

interface ValidatedRow extends LeadImportRow {
  normalizedPhone: string | null;
  normalizedEmail: string | null;
}

function validateRow(row: LeadImportRow, index: number): { valid?: ValidatedRow; error?: { row: number; reason: string } } {
  if (!row.salonName?.trim()) {
    return { error: { row: index + 1, reason: 'Missing salonName' } };
  }
  if (!row.city?.trim()) {
    return { error: { row: index + 1, reason: 'Missing city' } };
  }
  if (!row.state?.trim()) {
    return { error: { row: index + 1, reason: 'Missing state' } };
  }

  const normalizedPhone = normalizePhone(row.phone);
  const normalizedEmail = normalizeEmail(row.email);

  if (!normalizedEmail && !normalizedPhone) {
    return { error: { row: index + 1, reason: 'Must have at least email or phone' } };
  }

  return {
    valid: {
      ...row,
      normalizedPhone,
      normalizedEmail,
    },
  };
}

// ── Scoring ──────────────────────────────────────────────────

function scoreRow(row: ValidatedRow): { prospectScore: number; salonGraderScore: number; tier: string } {
  const salonData: SalonGraderData = {
    salonId: 0,
    salonName: row.salonName,
    city: row.city,
    state: row.state,
    email: row.normalizedEmail,
    phone: row.normalizedPhone,
    googleRating: row.googleRating ?? null,
    googleReviewCount: row.googleReviewCount ?? 0,
    googlePrimaryCategory: null,
    hasWebsite: row.hasWebsite ?? false,
    websiteUrl: row.websiteUrl ?? null,
    websiteHttpsEnabled: row.websiteUrl?.startsWith('https') ?? false,
    reviewCount: row.googleReviewCount ?? 0,
    averageRating: row.googleRating ?? null,
    positiveReviewsPercent: null,
    operatingHours: null,
    dataCompleteness: 0,
    lastUpdated: new Date().toISOString(),
  };

  const prospectResult = calculateProspectScore(salonData);
  const salonGraderResult = calculateSalonGraderScore(salonData);

  let finalScore = prospectResult.score;
  if (row.priority === 'high') {
    finalScore = Math.min(finalScore + PRIORITY_BOOST, 100);
  }

  let tier: string;
  if (finalScore >= 80) tier = 'Tier 1';
  else if (finalScore >= 60) tier = 'Tier 2';
  else if (finalScore >= 40) tier = 'Tier 3';
  else tier = 'Ignore';

  return { prospectScore: finalScore, salonGraderScore: salonGraderResult.overallScore, tier };
}

// ── Main Import Logic ────────────────────────────────────────

export async function processLeadImport(rows: LeadImportRow[]): Promise<ImportResult> {
  const result: ImportResult = { imported: 0, duplicates: 0, invalid: 0, errors: [] };

  if (rows.length > MAX_ROWS) {
    result.errors.push({ row: 0, reason: `Max ${MAX_ROWS} rows per import. Got ${rows.length}.` });
    return result;
  }

  const validated: ValidatedRow[] = [];
  for (let i = 0; i < rows.length; i++) {
    const check = validateRow(rows[i], i);
    if (check.error) {
      result.invalid++;
      result.errors.push(check.error);
    } else if (check.valid) {
      validated.push(check.valid);
    }
  }

  if (validated.length === 0) return result;

  // De-duplicate against existing leads
  const phones = validated.map(r => r.normalizedPhone).filter((p): p is string => p !== null);
  const emails = validated.map(r => r.normalizedEmail).filter((e): e is string => e !== null);

  const existingLeads = await db.lead.findMany({
    where: {
      OR: [
        ...(phones.length > 0 ? [{ phone: { in: phones } }] : []),
        ...(emails.length > 0 ? [{ email: { in: emails } }] : []),
      ],
    },
    select: { phone: true, email: true },
  });

  const existingPhones = new Set(existingLeads.map(l => l.phone).filter(Boolean));
  const existingEmails = new Set(existingLeads.map(l => l.email?.toLowerCase()).filter(Boolean));

  const toInsert: Array<ValidatedRow & { prospectScore: number; salonGraderScore: number; tier: string }> = [];

  for (const row of validated) {
    if (row.normalizedPhone && existingPhones.has(row.normalizedPhone)) {
      result.duplicates++;
      continue;
    }
    if (row.normalizedEmail && existingEmails.has(row.normalizedEmail)) {
      result.duplicates++;
      continue;
    }

    const scores = scoreRow(row);
    toInsert.push({ ...row, ...scores });
  }

  if (toInsert.length === 0) return result;

  // Find max externalId to generate new ones for imported leads
  const maxId = await db.lead.aggregate({ _max: { externalId: true } });
  let nextExternalId = (maxId._max.externalId ?? 900000) + 1;

  const data = toInsert.map(row => ({
    externalId: nextExternalId++,
    salonName: row.salonName.trim(),
    city: row.city.trim(),
    state: row.state.trim().toUpperCase(),
    email: row.normalizedEmail,
    phone: row.normalizedPhone,
    googleRating: row.googleRating ?? null,
    googleReviewCount: row.googleReviewCount ?? 0,
    hasWebsite: row.hasWebsite ?? false,
    websiteUrl: row.websiteUrl ?? null,
    prospectScore: row.prospectScore,
    salonGraderScore: row.salonGraderScore,
    tier: row.tier,
    status: 'ready_to_email',
    source: 'csv',
  }));

  await db.lead.createMany({ data, skipDuplicates: true });
  result.imported = data.length;

  console.log(`${LOG} Imported ${result.imported} leads (${result.duplicates} dupes, ${result.invalid} invalid)`);
  return result;
}
