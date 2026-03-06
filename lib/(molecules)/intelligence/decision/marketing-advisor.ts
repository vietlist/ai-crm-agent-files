/**
 * Decision Engine — Plan 7: Marketing Advisor
 *
 * Takes a `marketing_opportunity` task from the scanner and produces
 * an ActionPlan with proposed marketing actions (social posts, blogs, promos).
 *
 * Pipeline:
 *   1. PROGRAM: Parse opportunity data from scanner
 *   2. LLAMA:   Extract insight from the data pattern
 *   3. OPUS:    Propose the marketing play (content type, platform, angle)
 *   4. SONNET:  Draft caption / copy (via message-drafter)
 *   5. PROGRAM: Assemble ActionPlan with reasoning + draft + action buttons
 *
 * Naily is the strategist — ads-marketing (a separate service) is the executor.
 * For v1, "Create Post" logs intent and shows confirmation.
 */

import type { NailyTask } from '../naily-tasks';
import type { ActionPlan, ProposedAction, ActionType } from './types';
import { readonlyQuery } from '@/lib/businessDb';
import { generateJSON, generateText } from '@/lib/(atoms)/ai/bedrock';
import { draftMessage } from './message-drafter';
import { generateFingerprint, getTTLForTaskType } from './fingerprint';

const LOG_PREFIX = '[MarketingAdvisor]';

// ── Types ──────────────────────────────────────────────────

interface LlamaInsight {
  insight: string;
  [key: string]: unknown;
}

interface OpusStrategy {
  contentType: 'social_post' | 'blog_post' | 'promo_campaign' | 'review_solicitation';
  platforms: string[];
  angle: string;
  keyMessage: string;
  bestTiming: string;
  reasoning: string;
  confidence: 'high' | 'medium' | 'low';
}

// ── Main Planner ────────────────────────────────────────────

export async function planMarketingAction(
  task: NailyTask,
  businessId: number
): Promise<ActionPlan | null> {
  const opportunity = task.data || {};
  const opportunityType = opportunity.opportunityType as string;

  if (!opportunityType) {
    console.warn(`${LOG_PREFIX} Task missing opportunityType:`, task.id);
    return null;
  }

  // Step 1: Fetch business profile
  const business = await readonlyQuery('new_business', 'findFirst', {
    where: {},
    select: {
      name: true,
      address: true,
      is_vietnamese_owned: true,
    },
  }, businessId) as any;

  const businessName = business?.name ?? 'Our Salon';
  const language: 'en' | 'vi' = business?.is_vietnamese_owned ? 'vi' : 'en';

  const socialPresence: string[] = ['Facebook', 'Instagram'];

  const todayStr = new Date().toISOString().split('T')[0];
  const dayOfWeek = new Date().toLocaleDateString('en-US', { weekday: 'long' });

  // Step 2: Llama — extract insight from data pattern
  let llamaInsight: LlamaInsight = { insight: '' };
  try {
    llamaInsight = await extractInsight(opportunityType, opportunity);
  } catch (err) {
    console.warn(`${LOG_PREFIX} Llama insight extraction failed:`, err);
  }

  // Step 3: Opus — propose marketing play (blog_needed bypasses LLM entirely)
  let strategy: OpusStrategy;
  if (opportunityType === 'blog_needed') {
    strategy = {
      contentType: 'blog_post',
      platforms: [],
      angle: 'SEO blog using current trending keywords',
      keyMessage: 'Fresh blog content scheduled using trending industry topics.',
      bestTiming: 'this week',
      reasoning: 'No blogs scheduled and content is overdue.',
      confidence: 'high',
    };
  } else {
    try {
      strategy = await proposeStrategy(
        opportunityType, opportunity, llamaInsight,
        businessName, socialPresence, todayStr, dayOfWeek,
        business?.address
      );
    } catch (err) {
      console.warn(`${LOG_PREFIX} Opus strategy failed, using fallback:`, err);
      strategy = buildFallbackStrategy(opportunityType, socialPresence);
    }
  }

  // Step 4: Sonnet — draft caption/copy (only for social posts and promos)
  let draftCaption: string | undefined;
  if (strategy.contentType === 'social_post' || strategy.contentType === 'promo_campaign') {
    try {
      const messageType = strategy.contentType === 'social_post' ? 'social_post_caption' : 'promo_announcement';
      draftCaption = await draftMessage({
        messageType: messageType as any,
        language,
        businessName,
        recipientFirstName: '',
        serviceName: (opportunity.serviceName as string) || undefined,
        techName: (opportunity.techName as string) || undefined,
        marketingAngle: strategy.angle,
        marketingKeyMessage: strategy.keyMessage,
        marketingPlatforms: strategy.platforms,
        marketingEventName: (opportunity.eventName as string) || undefined,
      });
    } catch (err) {
      console.warn(`${LOG_PREFIX} Sonnet caption draft failed:`, err);
    }
  }

  // Step 5: Build ActionPlan
  const fingerprint = generateFingerprint(
    'marketing_opportunity',
    `${opportunityType}:${opportunity.serviceId || opportunity.milestone || opportunity.eventName || 'general'}`,
    todayStr
  );

  const actionType = mapContentTypeToAction(strategy.contentType);
  const actionLabel = buildActionLabel(strategy);

  const action: ProposedAction = {
    id: `action_${Date.now()}_mkt`,
    actionType,
    status: 'proposed',
    label: actionLabel,
    draftContent: draftCaption,
    metadata: {
      platforms: strategy.platforms,
      contentType: strategy.contentType,
      angle: strategy.angle,
      bestTiming: strategy.bestTiming,
      confidence: strategy.confidence,
    },
  };

  const expiresAt = new Date();
  expiresAt.setSeconds(expiresAt.getSeconds() + getTTLForTaskType('marketing_opportunity'));

  return {
    taskId: task.id,
    taskType: 'marketing_opportunity',
    fingerprint,
    actions: [action],
    context: {
      opportunityType,
      reasoning: strategy.reasoning,
      keyMessage: strategy.keyMessage,
      dataSnapshot: opportunity,
      llamaInsight: llamaInsight.insight,
      suggestedNextMove: undefined,
    },
    createdAt: new Date().toISOString(),
    expiresAt: expiresAt.toISOString(),
  };
}

// ── Step 2: Llama — Extract Insight ─────────────────────────

async function extractInsight(
  opportunityType: string,
  data: Record<string, unknown>
): Promise<LlamaInsight> {
  let prompt: string;

  switch (opportunityType) {
    case 'trending_service':
      prompt = `A salon's service bookings data:
Service: ${data.serviceName}
Last 14 days: ${data.recentBookings} bookings
Prior 14 days: ${data.priorBookings} bookings
Growth: ${data.growthPercent}%

Extract:
1. Is this growth from new clients, returning clients, or both?
2. What might be driving it? (season, trend, promotion?)
3. One-sentence insight.

Return JSON: { "clientType": "new|returning|mixed", "possibleDriver": "...", "insight": "..." }`;
      break;

    case 'slow_period':
      prompt = `A salon's upcoming booking data:
Next 7 days: ${data.upcomingBookings} bookings
Weekly average (last 4 weeks): ${data.weeklyAverage}
Drop: ${data.dropPercent}%

Extract:
1. Is this a seasonal dip or unusual?
2. Which days look weakest?
3. One-sentence insight.

Return JSON: { "dipType": "seasonal|unusual", "weakestDays": [], "insight": "..." }`;
      break;

    case 'review_milestone':
      prompt = `A salon just hit ${data.milestone} reviews with a ${(data.avgRating as number)?.toFixed(1)}-star average (${data.totalReviews} total).

Extract:
1. Is this a strong milestone for social proof?
2. One-sentence insight about leveraging it.

Return JSON: { "socialProofStrength": "strong|moderate|weak", "insight": "..." }`;
      break;

    case 'seasonal':
      prompt = `${data.eventName} is ${data.daysUntil} days away. Related keywords: ${(data.keywords as string[])?.join(', ')}.

Extract:
1. What nail/beauty services tie into this event?
2. One-sentence insight about timing for marketing.

Return JSON: { "relevantServices": ["..."], "insight": "..." }`;
      break;

    case 'star_performer':
      prompt = `A salon tech named ${data.techName} has a ${(data.avgRating as number)?.toFixed(1)}-star average from ${data.reviewCount} reviews in 90 days.

Extract:
1. Is this truly exceptional performance?
2. One-sentence insight about featuring them.

Return JSON: { "performanceLevel": "exceptional|strong|good", "insight": "..." }`;
      break;

    case 'new_service_launch':
      prompt = `A salon added a new service "${data.serviceName}" (${data.category}) at $${data.price}. It has only ${data.bookingCount} booking(s) so far.

Extract:
1. Is the low adoption expected for a new service?
2. One-sentence insight about promoting it.

Return JSON: { "adoptionStatus": "expected|concerning", "insight": "..." }`;
      break;

    case 'blog_needed':
      return { insight: `Business has ${data.totalBlogs} blog(s). ${data.daysSinceLastBlog !== null ? `Last blog was ${data.daysSinceLastBlog} days ago.` : 'No blogs yet.'} No upcoming scheduled content.` };

    default:
      return { insight: 'Marketing opportunity detected.' };
  }

  const result = await generateJSON<LlamaInsight>(prompt, {
    model: 'llama' as any,
    maxTokens: 256,
    temperature: 0.1,
    feature: 'intelligence:marketing-advisor',
  });

  if (result.success && result.data) {
    return result.data;
  }
  return { insight: 'Analysis unavailable.' };
}

// ── Step 3: Opus — Propose Strategy ─────────────────────────

async function proposeStrategy(
  opportunityType: string,
  data: Record<string, unknown>,
  llamaInsight: LlamaInsight,
  businessName: string,
  socialPresence: string[],
  todayStr: string,
  dayOfWeek: string,
  address?: string
): Promise<OpusStrategy> {
  const prompt = `You are Naily, the AI salon receptionist. You've spotted a marketing opportunity.

OPPORTUNITY: ${opportunityType}
DATA: ${JSON.stringify(data)}
ANALYSIS: ${JSON.stringify(llamaInsight)}
BUSINESS: ${businessName}${address ? `, ${address}` : ''}
SOCIAL PRESENCE: ${socialPresence.join(', ')}
TODAY: ${todayStr} (${dayOfWeek})

Propose a marketing play:
1. What to create (social post? blog? promo campaign? review solicitation?)
2. Which platform(s) to target
3. What angle/tone to take
4. Key message (1 sentence)
5. Best timing
6. Why this matters to the owner (2 sentences max)

Return JSON:
{
  "contentType": "social_post|blog_post|promo_campaign|review_solicitation",
  "platforms": ["instagram", "tiktok"],
  "angle": "...",
  "keyMessage": "...",
  "bestTiming": "tomorrow 11 AM",
  "reasoning": "Why this matters...",
  "confidence": "high|medium|low"
}`;

  const result = await generateJSON<OpusStrategy>(prompt, {
    model: 'opus' as any,
    maxTokens: 512,
    temperature: 0.4,
    feature: 'intelligence:marketing-advisor',
  });

  if (result.success && result.data) {
    const s = result.data;
    return {
      contentType: s.contentType || 'social_post',
      platforms: Array.isArray(s.platforms) ? s.platforms : ['instagram'],
      angle: s.angle || '',
      keyMessage: s.keyMessage || '',
      bestTiming: s.bestTiming || 'this week',
      reasoning: s.reasoning || '',
      confidence: s.confidence || 'medium',
    };
  }

  throw new Error('Opus returned no valid strategy');
}

// ── Fallback Strategy ───────────────────────────────────────

function buildFallbackStrategy(
  opportunityType: string,
  socialPresence: string[]
): OpusStrategy {
  const platform = socialPresence[0]?.toLowerCase() || 'instagram';

  const fallbacks: Record<string, Partial<OpusStrategy>> = {
    trending_service: {
      contentType: 'social_post',
      angle: 'Showcase trending service with before/after photos',
      keyMessage: 'Our most popular service right now — bookings are up!',
    },
    review_milestone: {
      contentType: 'social_post',
      angle: 'Celebrate the milestone and thank loyal clients',
      keyMessage: 'Thank you for helping us reach this milestone!',
    },
    seasonal: {
      contentType: 'social_post',
      angle: 'Seasonal themed promotion',
      keyMessage: 'Get ready for the season with a fresh look!',
    },
    star_performer: {
      contentType: 'social_post',
      angle: 'Feature the star technician and their work',
      keyMessage: 'Meet our top-rated technician!',
    },
    slow_period: {
      contentType: 'promo_campaign',
      angle: 'Flash deal to fill empty slots',
      keyMessage: 'Limited openings this week — treat yourself!',
    },
    new_service_launch: {
      contentType: 'social_post',
      angle: 'Introduce the new service with excitement',
      keyMessage: 'Something new just landed at our salon!',
    },
    blog_needed: {
      contentType: 'blog_post',
      angle: 'SEO blog using current trending keywords',
      keyMessage: 'Fresh blog content to drive organic traffic.',
    },
  };

  const fb = fallbacks[opportunityType] || {};

  return {
    contentType: fb.contentType || 'social_post',
    platforms: [platform],
    angle: fb.angle || 'General marketing opportunity',
    keyMessage: fb.keyMessage || 'Check out what\'s happening at our salon!',
    bestTiming: 'this week',
    reasoning: 'Naily detected an opportunity worth acting on.',
    confidence: 'low',
  };
}

// ── Helpers ─────────────────────────────────────────────────

function mapContentTypeToAction(contentType: string): ActionType {
  switch (contentType) {
    case 'social_post': return 'REQUEST_SOCIAL_POST';
    case 'blog_post': return 'REQUEST_BLOG_POST';
    case 'promo_campaign': return 'PROPOSE_PROMO_CAMPAIGN';
    case 'review_solicitation': return 'REQUEST_REVIEW_SOLICITATION';
    default: return 'REQUEST_SOCIAL_POST';
  }
}

function buildActionLabel(strategy: OpusStrategy): string {
  const platformLabel = strategy.platforms
    .map(p => p.charAt(0).toUpperCase() + p.slice(1))
    .join(' + ');

  switch (strategy.contentType) {
    case 'social_post': return `Create ${platformLabel} Post`;
    case 'blog_post': return 'Create Blog Post';
    case 'promo_campaign': return 'Launch Promo Campaign';
    case 'review_solicitation': return 'Request Reviews';
    default: return `Create ${platformLabel} Post`;
  }
}
