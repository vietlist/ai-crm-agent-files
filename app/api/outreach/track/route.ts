/**
 * GET /api/outreach/track?t=XXX
 *
 * Email open tracking pixel.
 * Returns a 1x1 transparent GIF and records emailOpenedAt on the Lead.
 *
 * Embedded in campaign emails as:
 *   <img src="/api/outreach/track?t=TOKEN" width="1" height="1" />
 */

import { NextRequest } from 'next/server';
import { db } from '@/lib/(atoms)/db/prisma';
import { resolveTokenToLead } from '@/lib/outreach/campaign-sender';

const LOG = '[TrackPixel]';

// 1x1 transparent GIF (43 bytes)
const TRANSPARENT_GIF = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  'base64',
);

export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get('t');

  // Always return the pixel immediately — tracking is best-effort
  const pixelResponse = new Response(TRANSPARENT_GIF, {
    status: 200,
    headers: {
      'Content-Type': 'image/gif',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0',
    },
  });

  if (!token) return pixelResponse;

  // Fire-and-forget: update emailOpenedAt in background
  (async () => {
    try {
      // Try Redis token first
      const mapping = await resolveTokenToLead(token);
      let leadId: number | null = mapping?.leadId ?? null;

      // Fallback to DB lookup
      if (!leadId) {
        const lead = await db.lead.findFirst({
          where: { magicLinkToken: token },
          select: { id: true },
        });
        leadId = lead?.id ?? null;
      }

      if (!leadId) return;

      // Only set on first open
      await db.lead.updateMany({
        where: { id: leadId, emailOpenedAt: null },
        data: { emailOpenedAt: new Date() },
      });

      console.log(`${LOG} Email opened: lead ${leadId}`);
    } catch (err: unknown) {
      console.warn(`${LOG} Tracking error (non-critical):`, err);
    }
  })();

  return pixelResponse;
}
