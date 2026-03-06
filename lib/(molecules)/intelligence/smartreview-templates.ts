/**
 * SmartReview Flywheel — SMS Copy Templates (LOCKED)
 *
 * All client-facing messages for the review flywheel.
 * Tone: American English, friendly + slightly playful, client-to-client.
 */

export interface TemplateVars {
  firstName: string;
  salonBrand: string;
  serviceName: string;
  techName?: string;
  nextSlot?: string;  // e.g. "Thursday at 11 AM"
}

/** 60 min after appointment completed */
export function initialOutreach(v: TemplateVars): string {
  return (
    `Hi ${v.firstName} 💛 It's Naily from ${v.salonBrand}.\n` +
    `How did you like your ${v.serviceName} today?\n\n` +
    `If you're happy with it, can we share your first name + service on our social pages?\n` +
    `As a thank-you, I'll add 5% off your next visit automatically.`
  );
}

/** Client replied YES */
export function consentYes(v: TemplateVars): string {
  return (
    `Perfect — thank you! Your 5% thank-you reward is ready.\n` +
    `Want me to help you rebook so you can use it this week?`
  );
}

/** Client replied NO */
export function consentNo(_v: TemplateVars): string {
  return (
    `No worries at all 💛 Thanks for sharing!\n` +
    `If you'd like, I can still help you rebook anytime.`
  );
}

/** Day 2 — rebook offer */
export function day2Rebook(v: TemplateVars): string {
  const slotLine = v.techName && v.nextSlot
    ? `${v.techName} has ${v.nextSlot} available — want me to hold it for you?`
    : `Want me to find a time that works best for you?`;

  return (
    `Hi ${v.firstName} 💛 It's Naily from ${v.salonBrand}.\n` +
    `Want to rebook and redeem your 5% this week?\n` +
    slotLine
  );
}

/** Day 5 — urgency reminder */
export function day5Urgency(_v: TemplateVars): string {
  return (
    `Quick reminder — your 5% thank-you reward expires soon 🌿\n` +
    `Want me to grab a spot for you?`
  );
}

/** Optional 24h no-reply nudge (sent once) */
export function noReplyReminder(v: TemplateVars): string {
  return (
    `Hi ${v.firstName} 💛 Just checking — would you like that 5% thank-you from ${v.salonBrand}?\n` +
    `Reply YES or NO anytime.`
  );
}

/** TELL ME MORE response */
export function tellMeMore(v: TemplateVars): string {
  return (
    `Happy to explain! If you say yes, we'd mention your first name and the ` +
    `service you got (${v.serviceName}) on our social pages — no last name, no price.\n\n` +
    `As a thank-you, you'd get 5% off your next visit at ${v.salonBrand} automatically.\n\n` +
    `Just reply YES or NO 💛`
  );
}

/** Sent after consent-YES when business has a Google Business Profile connected */
export function googleReviewAsk(v: TemplateVars & { reviewUrl: string }): string {
  return (
    `One more thing — if you have a sec, a quick Google review ` +
    `would mean the world to ${v.salonBrand} 🌟\n\n` +
    `${v.reviewUrl}\n\n` +
    `No pressure at all!`
  );
}
