/**
 * Salon Report Generator
 *
 * Uses AWS Bedrock (Sonnet) to generate:
 *   1. A 1-paragraph AI summary (max 150 words) of the salon's online presence
 *   2. A 5-bullet 30-day improvement roadmap
 *
 * Results are cached on the Lead row so repeat visits don't re-generate.
 */

import { generateJSON } from '@/lib/(atoms)/ai/bedrock';
import { db } from '@/lib/(atoms)/db/prisma';
import type { SalonGraderScoreResult } from './salongrader-score';

const LOG = '[SalonReport]';

interface ReportInput {
  salonName: string;
  city: string;
  state: string;
  googleRating: number | null;
  googleReviewCount: number | null;
  hasWebsite: boolean;
  websiteUrl: string | null;
  salonGraderScore: number;
  breakdown: SalonGraderScoreResult['breakdown'];
  strengths: string[];
  weaknesses: string[];
}

interface GeneratedReport {
  summary: string;
  roadmap: string[];
}

const SYSTEM_PROMPT = `You are a salon marketing consultant. You write clear, encouraging, and actionable copy for salon owners.
Keep language simple and direct — many recipients are small business owners who are not tech-savvy.
Always be encouraging even when the score is low. Focus on opportunity, not criticism.
Respond with valid JSON only.`;

function buildPrompt(input: ReportInput): string {
  return `Generate a salon growth report for the following business:

Salon: ${input.salonName}
Location: ${input.city}, ${input.state}
Google Rating: ${input.googleRating ?? 'N/A'} (${input.googleReviewCount ?? 0} reviews)
Has Website: ${input.hasWebsite ? 'Yes' : 'No'}${input.websiteUrl ? ` (${input.websiteUrl})` : ''}
Overall Score: ${input.salonGraderScore}/100

Score Breakdown:
- Google Presence: ${input.breakdown.googlePresence}/35
- Reviews & Reputation: ${input.breakdown.reviewsReputation}/25
- Website & SEO: ${input.breakdown.websiteSEO}/20
- Booking & Conversion: ${input.breakdown.bookingConversion}/10
- Competitive Position: ${input.breakdown.competitivePosition}/10

Strengths: ${input.strengths.join(', ') || 'None identified'}
Weaknesses: ${input.weaknesses.join(', ') || 'None identified'}

Return a JSON object with exactly two fields:
{
  "summary": "A single paragraph (max 150 words) summarizing the salon's online presence, highlighting their biggest strength and most impactful improvement opportunity. End with an encouraging statement.",
  "roadmap": ["5 specific, actionable improvement steps the salon can take over the next 30 days. Each step should be 1-2 sentences. Order from quickest win to biggest impact."]
}`;
}

/**
 * Generate or retrieve a cached salon report.
 * Returns the summary + roadmap, generating via AI if not yet cached.
 */
export async function generateSalonReport(
  leadId: number,
  input: ReportInput,
): Promise<{ summary: string; roadmap: string[] }> {
  // Check if already cached on the lead
  const lead = await db.lead.findUnique({
    where: { id: leadId },
    select: { salonGraderSummary: true, salonGraderRoadmap: true },
  });

  if (lead?.salonGraderSummary && lead?.salonGraderRoadmap) {
    console.log(`${LOG} Returning cached report for lead ${leadId}`);
    return {
      summary: lead.salonGraderSummary,
      roadmap: lead.salonGraderRoadmap as string[],
    };
  }

  console.log(`${LOG} Generating AI report for ${input.salonName} (lead ${leadId})...`);

  const result = await generateJSON<GeneratedReport>(buildPrompt(input), {
    model: 'sonnet',
    temperature: 0.4,
    maxTokens: 1024,
    systemPrompt: SYSTEM_PROMPT,
    feature: 'outreach:salon-report',
  });

  const inputTokens = result.usage?.inputTokens ?? 0;
  const outputTokens = result.usage?.outputTokens ?? 0;

  if (!result.success || !result.data) {
    console.error(`${LOG} AI generation failed:`, result.error);
    // Return sensible defaults rather than failing
    const fallbackSummary = `${input.salonName} in ${input.city} scored ${input.salonGraderScore}/100 on our salon growth assessment. ${input.weaknesses[0] ? `The biggest opportunity is: ${input.weaknesses[0]}.` : ''} With a few targeted improvements, this salon could significantly boost its online visibility and attract more clients.`;
    const fallbackRoadmap = [
      'Claim and complete your Google Business Profile with up-to-date hours, photos, and services.',
      'Ask your 5 most loyal clients to leave a Google review this week.',
      'Set up a simple website or landing page with your services and contact info.',
      'Add online booking so clients can schedule 24/7.',
      'Respond to every existing Google review — both positive and negative.',
    ];

    await db.lead.update({
      where: { id: leadId },
      data: {
        salonGraderSummary: fallbackSummary,
        salonGraderRoadmap: fallbackRoadmap,
        aiInputTokens: { increment: inputTokens },
        aiOutputTokens: { increment: outputTokens },
      },
    });

    return { summary: fallbackSummary, roadmap: fallbackRoadmap };
  }

  const { summary, roadmap } = result.data;

  // Cache on lead row + record token usage
  await db.lead.update({
    where: { id: leadId },
    data: {
      salonGraderSummary: summary,
      salonGraderRoadmap: roadmap,
      aiInputTokens: { increment: inputTokens },
      aiOutputTokens: { increment: outputTokens },
    },
  });

  console.log(`${LOG} Report cached for lead ${leadId} (${result.durationMs}ms, tokens: ${inputTokens}in/${outputTokens}out)`);
  return { summary, roadmap };
}
