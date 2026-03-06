/**
 * POST /api/outreach/contacts/import
 *
 * Bulk import outreach contacts via JSON array or CSV file upload.
 *
 * JSON:  Content-Type: application/json
 *        Body: { contacts: [{ phone, name?, language?, email?, city?, state?, notes? }] }
 *
 * CSV:   Content-Type: multipart/form-data
 *        Field: file (CSV with headers: phone,name,language,email,city,state,notes)
 *
 * Max 500 rows per request. Skips duplicates (existing active outreach).
 * S2S auth required.
 */

import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/(atoms)/db/prisma';
import { verifyS2SAuth, unauthorized, normalizePhone } from '@/lib/outreach/auth';
import type { OutreachLanguage, OutreachStatus } from '@/lib/outreach/types';

const LOG = '[API:Outreach:Import]';
const MAX_ROWS = 500;

interface ContactRow {
  phone: string;
  name?: string;
  language?: string;
  email?: string;
  city?: string;
  state?: string;
  notes?: string;
}

interface ImportError {
  row: number;
  phone?: string;
  reason: string;
}

// ── CSV parser (lightweight, no deps) ───────────────────────

function parseCSV(text: string): ContactRow[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return []; // need header + at least 1 data row

  const headerLine = lines[0];
  const headers = headerLine.split(',').map((h) => h.trim().toLowerCase().replace(/^["']|["']$/g, ''));

  const phoneIdx = headers.indexOf('phone');
  if (phoneIdx === -1) return [];

  const nameIdx = headers.indexOf('name');
  const langIdx = headers.indexOf('language');
  const emailIdx = headers.indexOf('email');
  const cityIdx = headers.indexOf('city');
  const stateIdx = headers.indexOf('state');
  const notesIdx = headers.indexOf('notes');

  const rows: ContactRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const fields = splitCSVLine(lines[i]);
    const phone = fields[phoneIdx]?.trim();
    if (!phone) continue;

    rows.push({
      phone,
      name: nameIdx >= 0 ? fields[nameIdx]?.trim() : undefined,
      language: langIdx >= 0 ? fields[langIdx]?.trim() : undefined,
      email: emailIdx >= 0 ? fields[emailIdx]?.trim() : undefined,
      city: cityIdx >= 0 ? fields[cityIdx]?.trim() : undefined,
      state: stateIdx >= 0 ? fields[stateIdx]?.trim() : undefined,
      notes: notesIdx >= 0 ? fields[notesIdx]?.trim() : undefined,
    });
  }

  return rows;
}

/** Split a CSV line respecting quoted fields */
function splitCSVLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++; // skip escaped quote
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

// ── POST handler ────────────────────────────────────────────

export async function POST(request: NextRequest) {
  if (!verifyS2SAuth(request)) return unauthorized();

  let rows: ContactRow[];

  const contentType = request.headers.get('content-type') || '';

  try {
    if (contentType.includes('multipart/form-data')) {
      const formData = await request.formData();
      const file = formData.get('file');
      if (!file || !(file instanceof File)) {
        return NextResponse.json({ error: 'CSV file field "file" is required' }, { status: 400 });
      }
      const text = await file.text();
      rows = parseCSV(text);
      if (rows.length === 0) {
        return NextResponse.json(
          { error: 'CSV is empty or missing "phone" column header' },
          { status: 400 },
        );
      }
    } else {
      const body = await request.json();
      if (!Array.isArray(body.contacts)) {
        return NextResponse.json(
          { error: 'Expected { contacts: [...] } array' },
          { status: 400 },
        );
      }
      rows = body.contacts;
    }
  } catch {
    return NextResponse.json({ error: 'Failed to parse request body' }, { status: 400 });
  }

  if (rows.length > MAX_ROWS) {
    return NextResponse.json(
      { error: `Max ${MAX_ROWS} contacts per import. Got ${rows.length}.` },
      { status: 400 },
    );
  }

  // Validate + normalize phones
  const valid: Array<ContactRow & { normalizedPhone: string }> = [];
  const errors: ImportError[] = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row.phone) {
      errors.push({ row: i + 1, reason: 'Missing phone number' });
      continue;
    }
    const phone = normalizePhone(row.phone);
    if (!phone) {
      errors.push({ row: i + 1, phone: row.phone, reason: 'Invalid phone number format' });
      continue;
    }
    valid.push({ ...row, normalizedPhone: phone });
  }

  // Check for existing outreach conversations
  const phones = valid.map((v) => v.normalizedPhone);
  const existingUsers = await db.user.findMany({
    where: { phone: { in: phones } },
    select: { phone: true },
  });
  const existingConvs = await db.conversation.findMany({
    where: {
      product: 'naily-outreach',
      user: { phone: { in: phones } },
    },
    select: { user: { select: { phone: true } } },
  });
  const activePhones = new Set(existingConvs.map((c) => c.user.phone));

  const toImport: Array<ContactRow & { normalizedPhone: string }> = [];
  let skipped = 0;

  for (const row of valid) {
    if (activePhones.has(row.normalizedPhone)) {
      skipped++;
      continue;
    }
    toImport.push(row);
  }

  // Bulk create within a transaction
  let imported = 0;
  if (toImport.length > 0) {
    try {
      await db.$transaction(async (tx) => {
        for (const row of toImport) {
          const lang = (['vi', 'en', 'es'].includes(row.language || '')
            ? row.language
            : 'vi') as OutreachLanguage;

          const user = await tx.user.upsert({
            where: { phone: row.normalizedPhone },
            update: {
              name: row.name ?? undefined,
              email: row.email ?? undefined,
              lifecycleStage: 'lead',
              productContext: 'naily-outreach',
              metadata: {
                city: row.city,
                state: row.state,
                notes: row.notes,
              },
            },
            create: {
              phone: row.normalizedPhone,
              name: row.name ?? null,
              email: row.email ?? null,
              lifecycleStage: 'lead',
              productContext: 'naily-outreach',
              metadata: {
                city: row.city,
                state: row.state,
                notes: row.notes,
              },
            },
          });

          await tx.conversation.create({
            data: {
              userId: user.id,
              product: 'naily-outreach',
              title: `Outreach: ${row.name ?? row.normalizedPhone}`,
              status: 'active',
              metadata: {
                status: 'new' as OutreachStatus,
                factfinderStep: 0,
                answers: {},
                language: lang,
              },
            },
          });

          imported++;
        }
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`${LOG} Transaction error:`, msg);
      return NextResponse.json(
        { error: `Import failed: ${msg}`, imported: 0, skipped, errors },
        { status: 500 },
      );
    }
  }

  console.log(`${LOG} Import done: imported=${imported} skipped=${skipped} errors=${errors.length}`);

  return NextResponse.json({ imported, skipped, errors });
}
