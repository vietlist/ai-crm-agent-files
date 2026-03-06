/**
 * Decision Engine — Message Drafter
 *
 * Thin LLM wrapper that takes structured inputs and returns
 * natural-language text. The LLM never decides anything — it
 * just writes human-sounding messages given all the facts.
 *
 * Uses Bedrock Sonnet (cost-efficient for simple formatting).
 */

import { generateText } from '@/lib/(atoms)/ai/bedrock';
import type { EnrichedContext } from './context-enricher';
import type { StrategyAdvice } from './strategy-advisor';

// ── Types ──────────────────────────────────────────────────

export type MessageType =
  | 'gap_recovery_sms'
  | 'gap_recovery_video_sms'
  | 'rebook_sms'
  | 'noshow_gentle_sms'
  | 'noshow_grace_sms'
  | 'noshow_video_sms'
  | 'coupon_promo_sms'
  | 'promo_video_sms'
  | 'tech_outreach_sms'
  | 'welcome_video_sms'
  | 'birthday_video_sms'
  | 'review_reply'
  | 'social_post_caption'
  | 'promo_announcement';

export interface DraftInput {
  messageType: MessageType;
  language: 'en' | 'vi';
  businessName: string;
  recipientFirstName: string;
  techName?: string;
  serviceName?: string;
  slotTime?: string;
  slotDate?: string;
  daysSinceVisit?: number;
  reviewContent?: string;
  reviewRating?: number;
  toneStrategy?: 'empathetic_recovery' | 'acknowledge_improve' | 'grateful_personal';
  couponCode?: string;
  couponDiscount?: string;
  couponExpiry?: string;

  videoUrl?: string;
  birthdayOffer?: string;
  offerText?: string;

  enrichedContext?: EnrichedContext;
  strategyBrief?: StrategyAdvice;

  marketingAngle?: string;
  marketingKeyMessage?: string;
  marketingPlatforms?: string[];
  marketingEventName?: string;
}

// ── Main entry ─────────────────────────────────────────────

export async function draftMessage(input: DraftInput): Promise<string> {
  const systemPrompt = buildSystemPrompt(input);
  const userPrompt = buildUserPrompt(input);

  const result = await generateText(userPrompt, {
    model: 'sonnet',
    systemPrompt,
    temperature: 0.7,
    maxTokens: 512,
    feature: 'intelligence:message-drafter',
  });

  if (!result.success || !result.text) {
    throw new Error(
      `[MessageDrafter] Failed to draft ${input.messageType}: ${result.error || 'empty response'}`
    );
  }

  return result.text.trim();
}

// ── System prompts per message type ────────────────────────

function buildSystemPrompt(input: DraftInput): string {
  const lang =
    input.language === 'vi'
      ? 'Write in natural Vietnamese (not machine-translated).'
      : 'Write in English.';

  const base = [
    'You write messages for a salon. Strict rules:',
    '- Sound like a real person, not a corporate bot',
    '- Never use excessive exclamation marks',
    '- Never say "limited time", "book now", "don\'t miss out", or any marketing spam',
    '- Use the client\'s first name naturally',
    `- ${lang}`,
    '- Return ONLY the message text, nothing else — no quotes, no labels, no explanations',
  ].join('\n');

  const typeRules: Record<MessageType, string> = {
    gap_recovery_sms: [
      base,
      '- SMS: prefer under 160 characters, never exceed 320',
      '- Mention the specific opening time casually',
      '- The tone should feel like a friendly text from someone they know',
    ].join('\n'),

    gap_recovery_video_sms: [
      base,
      '- SMS: STRICT 250 character max (including the video URL that will be appended)',
      '- Your text portion must be under 160 characters — the video URL takes ~90 chars',
      '- Mention the opening time, keep it very short and warm',
      '- End with a natural lead-in to the video like "watch this" or "check this out"',
      '- Do NOT include any URL — it will be appended automatically',
    ].join('\n'),

    rebook_sms: [
      base,
      '- SMS: prefer under 160 characters, never exceed 320',
      '- Reference their last service naturally — show you remember them',
      '- Gentle nudge, not pushy',
    ].join('\n'),

    noshow_gentle_sms: [
      base,
      '- SMS: prefer under 160 characters, never exceed 320',
      '- This is a check-in for someone who missed their appointment',
      '- Be warm and understanding — they might have an emergency',
      '- Offer to reschedule, never guilt-trip',
    ].join('\n'),

    noshow_grace_sms: [
      base,
      '- SMS: prefer under 160 characters, never exceed 320',
      '- Follow-up for a confirmed no-show',
      '- Keep the door open — they\'re welcome back anytime',
      '- Mention their specific technician if available',
    ].join('\n'),

    noshow_video_sms: [
      base,
      '- SMS: STRICT 250 character max (including the video URL that will be appended)',
      '- Your text portion must be under 160 characters — the video URL takes ~90 chars',
      '- Warm, no guilt — just "we missed you, here\'s a message"',
      '- Do NOT include any URL — it will be appended automatically',
    ].join('\n'),

    coupon_promo_sms: [
      base,
      '- SMS: prefer under 160 characters, never exceed 320',
      '- Mention the specific discount and code',
      '- Create casual urgency by noting the expiry date without being pushy',
    ].join('\n'),

    promo_video_sms: [
      base,
      '- SMS: STRICT 250 character max (including the video URL that will be appended)',
      '- Your text portion must be under 160 characters — the video URL takes ~90 chars',
      '- Mention the offer briefly, tease the video',
      '- Do NOT include any URL — it will be appended automatically',
    ].join('\n'),

    welcome_video_sms: [
      base,
      '- SMS: STRICT 250 character max (including the video URL that will be appended)',
      '- Your text portion must be under 160 characters — the video URL takes ~90 chars',
      '- Welcome a first-time client, mention their service and tech',
      '- Warm and excited, not corporate',
      '- Do NOT include any URL — it will be appended automatically',
    ].join('\n'),

    birthday_video_sms: [
      base,
      '- SMS: STRICT 250 character max (including the video URL that will be appended)',
      '- Your text portion must be under 160 characters — the video URL takes ~90 chars',
      '- Wish them happy birthday, mention the birthday treat',
      '- Warm and celebratory',
      '- Do NOT include any URL — it will be appended automatically',
    ].join('\n'),

    tech_outreach_sms: [
      base,
      '- SMS: prefer under 160 characters, never exceed 320',
      '- Highlight the technician\'s availability as a perk',
      '- Reference the client\'s previous service with this tech',
    ].join('\n'),

    review_reply: [
      base,
      '- This is a public review reply, not an SMS — no character limit',
      '- 2-4 sentences max',
      '- Reference specific details from the review content — never generic',
      '- "Thank you for your feedback" alone is NOT acceptable',
      '- For negative reviews: acknowledge the specific issue, show empathy, offer to make it right. Never be defensive.',
      '- For positive reviews: express genuine gratitude, mention specifics they praised',
      '- If a technician name is provided and the review is positive (4-5 stars): thank the technician by name',
      '- If a technician name is provided and the review is negative (1-3 stars): say "We\'ve spoken with our team" — NEVER name the technician in a negative context',
      '- Never offer specific discounts or freebies — the owner decides that',
    ].join('\n'),

    social_post_caption: [
      'You write social media captions for a salon. Strict rules:',
      '- Fun, relatable, scroll-stopping — not corporate or salesy',
      '- Include 1-2 relevant emojis max (not a wall of emojis)',
      '- 1-3 sentences for the caption body',
      '- Add 3-5 hashtags at the end, separated by spaces',
      '- Never use "limited time", "don\'t miss out", or spam phrases',
      '- Match the platform vibe: Instagram = aspirational, TikTok = casual/trendy',
      `- ${lang}`,
      '- Return ONLY the caption text, nothing else',
    ].join('\n'),

    promo_announcement: [
      'You write promotional announcements for a salon. Strict rules:',
      '- Exciting but authentic — like the salon owner posting excitedly',
      '- Mention the specific promotion, service, or event',
      '- Include a clear call to action (book now, visit us, etc.)',
      '- 2-4 sentences max',
      '- No clickbait, no ALL CAPS, no excessive punctuation',
      `- ${lang}`,
      '- Return ONLY the announcement text, nothing else',
    ].join('\n'),
  };

  let result = typeRules[input.messageType] || base;

  if (input.strategyBrief) {
    const sb = input.strategyBrief;
    result += [
      '',
      '',
      'You have been given a strategy brief from a senior salon consultant. Follow it closely:',
      `- The approach is: ${sb.approach}`,
      `- Key points to address: ${sb.keyPoints.join('; ')}`,
      `- The reasoning behind this strategy: ${sb.reasoning}`,
      'Your message MUST address these specific points. Do NOT fall back to generic templates.',
    ].join('\n');
  }

  return result;
}

// ── User prompt construction ───────────────────────────────

function buildUserPrompt(input: DraftInput): string {
  const enriched = input.enrichedContext;
  const strategy = input.strategyBrief;
  const pattern = enriched?.clientPattern;

  switch (input.messageType) {
    case 'gap_recovery_sms': {
      let prompt = `The salon "${input.businessName}" has an opening at ${input.slotTime} ${input.slotDate} with ${input.techName}. The client "${input.recipientFirstName}" last had ${input.serviceName} here.`;

      if (pattern) {
        prompt += `\n\nClient profile:\n- Visit cycle: every ${pattern.visitFrequencyDays ?? '?'} days (currently ${pattern.daysOverdue} days overdue)\n- Preferred service: ${pattern.preferredServices.join(', ') || 'unknown'}\n- Loyalty: ${pattern.loyaltyLevel}\n- Preferred tech: ${pattern.preferredTechName || 'none on file'}`;
      }

      if (strategy) {
        prompt += `\n\nStrategy:\n- ${strategy.reasoning}\n- Angle: ${strategy.keyPoints.join('; ')}`;
      }

      prompt += '\n\nWrite a single SMS mentioning this opening.';
      return prompt;
    }

    case 'gap_recovery_video_sms': {
      let prompt = `The salon "${input.businessName}" has an opening at ${input.slotTime} ${input.slotDate} with ${input.techName}. Write a SHORT SMS (under 160 chars) for "${input.recipientFirstName}" that mentions this opening and teases a personal video message. A video URL will be appended after your text.`;
      if (strategy) {
        prompt += `\n\nStrategy: ${strategy.reasoning}`;
      }
      return prompt;
    }

    case 'rebook_sms': {
      let prompt = `"${input.recipientFirstName}" last visited "${input.businessName}" ${input.daysSinceVisit} days ago for ${input.serviceName}${input.techName ? ` with ${input.techName}` : ''}.`;

      if (pattern) {
        prompt += `\n\nClient pattern: visits every ${pattern.visitFrequencyDays ?? '?'} days. Currently ${pattern.daysOverdue} overdue.\nLoyalty level: ${pattern.loyaltyLevel}`;
      }

      if (strategy) {
        prompt += `\n\nStrategy: ${strategy.approach}\n- ${strategy.keyPoints.join('\n- ')}`;
        if (strategy.approach === 'skip_not_due') {
          prompt += '\nDO NOT write a message — client is not ready.';
        }
      }

      prompt += '\n\nWrite a single SMS gently suggesting they come back.';
      return prompt;
    }

    case 'noshow_gentle_sms':
    case 'noshow_grace_sms': {
      const isGentle = input.messageType === 'noshow_gentle_sms';
      let prompt = isGentle
        ? `"${input.recipientFirstName}" had an appointment at "${input.businessName}" at ${input.slotTime} ${input.slotDate}${input.techName ? ` with ${input.techName}` : ''} but hasn't arrived.`
        : `"${input.recipientFirstName}" missed their appointment at "${input.businessName}"${input.techName ? ` with ${input.techName}` : ''}.`;

      if (pattern) {
        prompt += `\n\nClient reliability: ${pattern.totalVisits} visits, ${Math.round(pattern.noShowRate * 100)}% no-show rate`;
      }
      if (enriched?.businessInsight) {
        prompt += `\nAssessment: ${enriched.businessInsight}`;
      }

      if (strategy) {
        prompt += `\n\nStrategy: ${strategy.approach}\n- ${strategy.keyPoints.join('\n- ')}`;
        if (strategy.approach === 'wait_longer') {
          prompt += '\nThis message will be sent later — make it clear we held the spot.';
        }
      }

      prompt += isGentle
        ? '\n\nWrite a single warm check-in SMS.'
        : '\n\nWrite a single follow-up SMS keeping the door open for rescheduling.';
      return prompt;
    }

    case 'noshow_video_sms': {
      let prompt = `"${input.recipientFirstName}" missed their appointment at "${input.businessName}". Write a SHORT SMS (under 160 chars) that's warm and understanding — no guilt. Tease a personal video message from the salon. A video URL will be appended after your text.`;
      if (strategy) {
        prompt += `\n\nStrategy: ${strategy.approach}\n- ${strategy.keyPoints.join('\n- ')}`;
      }
      return prompt;
    }

    case 'coupon_promo_sms': {
      let prompt = `"${input.recipientFirstName}" is a client at "${input.businessName}". There's a coupon: ${input.couponDiscount} off with code "${input.couponCode}", expiring ${input.couponExpiry}.`;

      if (enriched?.performanceNote) {
        prompt += `\n\nCoupon performance: ${enriched.performanceNote}`;
      }

      if (strategy) {
        prompt += `\n\nStrategy: ${strategy.approach}`;
        if (strategy.approach === 'deactivate_create_new') {
          prompt += `\nDon't promote this coupon — instead tease the new one: ${strategy.suggestedNextMove || 'details TBD'}`;
        }
        if (strategy.approach === 'promote_existing') {
          prompt += '\nPush this coupon — it\'s underexposed, not unwanted.';
        }
      }

      prompt += '\n\nWrite a single SMS letting them know about it.';
      return prompt;
    }

    case 'tech_outreach_sms': {
      let prompt = `"${input.recipientFirstName}" previously had ${input.serviceName} with ${input.techName} at "${input.businessName}". ${input.techName} has availability ${input.slotDate}.`;

      if (enriched?.businessInsight) {
        prompt += `\n\nTech insight: ${enriched.businessInsight}`;
      }
      if (pattern) {
        prompt += `\nClient is a ${pattern.loyaltyLevel} client of this tech.`;
      }

      if (strategy) {
        prompt += `\n\nStrategy: ${strategy.approach}\n- ${strategy.keyPoints.join('\n- ')}`;
      }

      prompt += '\n\nWrite a single SMS about this opening.';
      return prompt;
    }

    case 'promo_video_sms': {
      let prompt = `"${input.recipientFirstName}" is a client at "${input.businessName}". There's a special offer: ${input.offerText || input.couponDiscount || 'a limited promotion'}${input.couponCode ? ` (code: ${input.couponCode})` : ''}. Write a SHORT SMS (under 160 chars) mentioning the deal and teasing a video with details. A video URL will be appended after your text.`;
      return prompt;
    }

    case 'welcome_video_sms': {
      let prompt = `"${input.recipientFirstName}" just booked their first appointment at "${input.businessName}" — ${input.serviceName} with ${input.techName} at ${input.slotTime}. Write a SHORT SMS (under 160 chars) welcoming them and teasing a personal video from the team. A video URL will be appended after your text.`;
      return prompt;
    }

    case 'birthday_video_sms': {
      let prompt = `It's "${input.recipientFirstName}"'s birthday! They're a client at "${input.businessName}". The salon is offering ${input.birthdayOffer || 'a special birthday treat'}. Write a SHORT SMS (under 160 chars) wishing them happy birthday and teasing a personal video. A video URL will be appended after your text.`;
      return prompt;
    }

    case 'review_reply': {
      const stars = input.reviewRating ?? 0;
      const tone = input.toneStrategy || (stars <= 3 ? 'empathetic_recovery' : 'grateful_personal');
      const techLine = input.techName
        ? `\nThe service was performed by technician: ${input.techName}.`
        : '';

      let prompt = `A client left a ${stars}-star review for "${input.businessName}":\n"${input.reviewContent}"${techLine}`;

      if (enriched?.sentiment) {
        const s = enriched.sentiment;
        prompt += `\n\nSentiment analysis:\n- Overall: ${s.overall} (score: ${s.score}/10)`;
        if (s.keyPraise.length > 0) {
          prompt += `\n- Praised: ${s.keyPraise.join(', ')}`;
        }
        if (s.keyComplaint.length > 0) {
          prompt += `\n- Complained: ${s.keyComplaint.join(', ')}`;
        }
        prompt += `\n- Emotional tone: "${s.emotionalTone}"`;
      }

      if (strategy) {
        prompt += `\n\nStrategy from consultant:\n- Approach: ${strategy.approach}\n- Key points: ${strategy.keyPoints.map((kp, i) => `(${i + 1}) ${kp}`).join(', ')}`;
        if (strategy.keyPoints.length > 0) {
          prompt += '\n- Do NOT: be generic ("thank you for your feedback")';
        }
      } else {
        prompt += `\n\nTone strategy: ${tone}.`;
      }

      prompt += '\n\nWrite a public reply from the business that follows this strategy precisely.';
      return prompt;
    }

    case 'social_post_caption': {
      const platforms = input.marketingPlatforms?.join(' & ') || 'social media';
      let prompt = `Write a ${platforms} caption for "${input.businessName}".`;
      if (input.marketingAngle) prompt += `\nAngle: ${input.marketingAngle}`;
      if (input.marketingKeyMessage) prompt += `\nKey message: ${input.marketingKeyMessage}`;
      if (input.serviceName) prompt += `\nFeatured service: ${input.serviceName}`;
      if (input.techName) prompt += `\nFeatured tech: ${input.techName}`;
      if (input.marketingEventName) prompt += `\nEvent: ${input.marketingEventName}`;
      prompt += '\n\nWrite a single caption.';
      return prompt;
    }

    case 'promo_announcement': {
      let prompt = `Write a promo announcement for "${input.businessName}".`;
      if (input.marketingAngle) prompt += `\nAngle: ${input.marketingAngle}`;
      if (input.marketingKeyMessage) prompt += `\nKey message: ${input.marketingKeyMessage}`;
      if (input.serviceName) prompt += `\nService: ${input.serviceName}`;
      if (input.couponCode) prompt += `\nPromo code: ${input.couponCode}`;
      if (input.couponDiscount) prompt += `\nDiscount: ${input.couponDiscount}`;
      prompt += '\n\nWrite a single announcement.';
      return prompt;
    }

    default:
      return `Write a message for "${input.recipientFirstName}" from "${input.businessName}".`;
  }
}
