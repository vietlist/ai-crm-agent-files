import {
  PAIN_TAXONOMY,
  DISCOVERY_PHASE_DEFS,
  DISCOVERY_PHASE_ORDER,
  HOOK_QUESTIONS,
  selectHookQuestion,
} from '@/lib/(molecules)/agents/pain-engine';

export {
  PAIN_TAXONOMY,
  DISCOVERY_PHASE_DEFS,
  DISCOVERY_PHASE_ORDER,
  HOOK_QUESTIONS,
  selectHookQuestion,
};

export type ProductPillar = 'AI Salon Operator' | 'SmartSalon OS' | 'AI Marketing Tool';

export const AI_MARKETING_PILLAR = {
  role: 'demand activation and visibility optimization',
  whenUsed: ['VALUE_MODE', 'HOOK_MODE'],
  neverUsedIn: ['FACTFINDER', 'PAIN_SUMMARY'],
  scope: [
    'Google visibility and reviews',
    'social media autopilot',
    'slow-day demand generation',
    'reactivation campaigns',
    'referral amplification',
  ],
  positioningRule:
    'AI Marketing is positioned as "keeping chairs full without the owner thinking about it", not as ads, content, or growth hacking.',
  hookExamples: [
    'Most salons see slow days fill up once outreach runs automatically.',
    'Owners usually stop worrying about visibility once reviews and posts stay active on their own.',
  ],
} as const;

export const ONLINE_VISIBILITY_OUTCOME = {
  definition:
    'how the salon appears, ranks, and stays active online without manual effort',
  measuredBy: [
    'review velocity',
    'posting consistency',
    'search presence',
    'referral amplification',
  ],
  tiedTo: 'AI_MARKETING_PILLAR',
} as const;

export const VISIBILITY_HOOKS: Record<
  'website' | 'reviews' | 'social_media' | 'blogs_content' | 'search_visibility',
  { insight: string; question: string }
> = {
  website: {
    insight:
      "Most salons don't lose clients because of quality — they lose them because their online presentation does not reflect their real work.",
    question: 'If you rated your online presentation from 1-10, where would it sit today?',
  },
  reviews: {
    insight:
      'Reply consistency is one of the strongest trust signals search platforms look for.',
    question: 'Are replies happening consistently, or only when someone has time?',
  },
  social_media: {
    insight:
      "Many bookings start as DMs — but most salons do not have a system turning those into confirmed appointments.",
    question: 'Do most social messages become bookings, or stay as conversations?',
  },
  blogs_content: {
    insight:
      'Content builds long-term visibility, but most salons see faster traction from reviews and engagement signals.',
    question:
      'Right now, is your website bringing bookings, or mainly giving information?',
  },
  search_visibility: {
    insight:
      'Visibility often drops when online activity looks quiet, even if the salon is busy offline.',
    question:
      'When someone searches near you, do you feel visible or invisible compared to nearby salons?',
  },
};

const GENERIC_ROOT_CAUSE: string[] = [
  'The process is mostly manual, so consistency drops when the team gets busy.',
  'There is no single live view of what is happening, so decisions become reactive.',
  'Without clear rules and automation triggers, small mistakes compound into daily friction.',
];

const GENERIC_SOLUTION_PICTURE =
  'When routine coordination is automated and everyone sees the same live workflow, daily pressure drops and operations become predictable.';

const ROOT_CAUSE_OVERRIDES: Partial<Record<string, string[]>> = {
  P_R01: [
    'Calls and texts arrive across channels, but no single intake queue prioritizes them.',
    'During service hours, staff cannot answer every inquiry in time.',
    'After-hours leads wait too long and often book elsewhere.',
  ],
  P_R02: [
    'Reminders are inconsistent, so appointments are easy for clients to forget.',
    'Without deposit or cancellation rules, there is low commitment to showing up.',
    'Late changes create schedule gaps that are hard to refill quickly.',
  ],
  P_R03: [
    'Demand is uneven by day, but offers are not adjusted to fill quiet periods.',
    'Reactivation and follow-up campaigns are inconsistent, so repeat traffic drops.',
    'The team lacks a repeatable plan for slow-day recovery.',
  ],
  P_O01: [
    'Owners become the default communication hub for every booking update.',
    'Manual replies interrupt service flow and reduce focus time.',
    'No role-based routing exists for incoming requests.',
  ],
  P_O02: [
    'Peak demand arrives in bursts without a dynamic load-balancing process.',
    'Technician assignment decisions are made ad-hoc under pressure.',
    'Shift and chair coordination lacks real-time visibility.',
  ],
  P_O04: [
    'Walk-ins enter without a structured queue and clear turn rules.',
    'Front desk decisions depend on memory instead of system logic.',
    'When multiple clients wait together, fairness and speed both suffer.',
  ],
  P_O08: [
    'Communication is delayed when language translation depends on staff availability.',
    'Important booking details are lost in back-and-forth clarification.',
    'Misunderstandings increase reschedules and customer frustration.',
  ],
  P_M01: [
    'Review requests are not triggered consistently after good visits.',
    'Satisfied clients leave without prompts, while unhappy cases are overrepresented.',
    'No closed-loop process tracks response rates and follow-up timing.',
  ],
  P_M03: [
    'Content creation depends on owner time, so posting cadence breaks often.',
    'There is no scheduling system that keeps brand visibility steady.',
    'Campaign ideas are not tied to service demand or calendar timing.',
  ],
  P_M02: [
    'Good visits end without a structured ask, so review momentum stays inconsistent.',
    'Team follow-through on review requests depends on who remembers that day.',
    'Without automation, rating growth is uneven and difficult to improve.',
  ],
  P_M04: [
    'Content production depends on owner bandwidth, so consistency drops during busy weeks.',
    'Marketing work competes directly with service operations for attention.',
    'The brand voice and posting cadence become unpredictable over time.',
  ],
  P_M05: [
    'Ad spending runs without a clear attribution loop to bookings and revenue.',
    'Campaign decisions are made by instinct instead of repeatable performance signals.',
    'Budget gets spread across channels without confidence in what is actually converting.',
  ],
  P_M06: [
    'Online signals are inconsistent, so the salon appears less active than it really is.',
    'Search ranking weakens when review, reply, and profile activity are not sustained.',
    'Potential clients compare options quickly and choose listings that look more current.',
  ],
  P_E01: [
    'Too many tasks depend on owner attention, creating constant context switching.',
    'Interruptions prevent focused planning and strategic work.',
    'Operational pressure accumulates because routine work is not offloaded.',
  ],
};

const SOLUTION_PICTURE_OVERRIDES: Partial<Record<string, string>> = {
  P_R01:
    'When inquiries from calls, texts, and online channels feed one intake flow that responds immediately, fewer leads slip through the cracks.',
  P_R02:
    'When reminders go out automatically and booking rules set clear expectations, no-shows usually drop and schedules stabilize.',
  P_R03:
    'When slow-day offers and reactivation campaigns run on schedule, empty-chair periods become easier to recover.',
  P_O01:
    'When routine client communication is routed through automation first, owners regain focus time for clients and team leadership.',
  P_O02:
    'When workload is distributed using live technician and chair availability, peak-hour pressure becomes much easier to control.',
  P_O04:
    'When clients check in through a structured queue and technician assignment is handled by clear logic, floor chaos drops fast.',
  P_O08:
    'When common booking interactions are translated and standardized automatically, communication friction decreases for both clients and staff.',
  P_M01:
    'When review requests are triggered right after successful visits, rating volume and consistency usually improve.',
  P_M03:
    'When posting and campaign cadences run automatically, visibility stays consistent without daily manual effort.',
  P_M02:
    'When review requests are triggered consistently and tracked, rating growth becomes more predictable.',
  P_M04:
    'When core content workflows run on schedule, owners stop carrying the marketing burden personally.',
  P_M05:
    'When campaign performance is tied to clear booking outcomes, spend decisions become far more confident.',
  P_M06:
    'When search visibility signals stay active week to week, discovery improves without constant manual effort.',
  P_E01:
    'When repetitive tasks run in the background, owners usually feel immediate relief and can focus on higher-value work.',
};

const PRODUCT_OVERRIDES: Partial<Record<string, ProductPillar>> = {
  P_R01: 'AI Salon Operator',
  P_R02: 'SmartSalon OS',
  P_R03: 'AI Marketing Tool',
  P_R04: 'SmartSalon OS',
  P_R05: 'SmartSalon OS',
  P_R06: 'AI Marketing Tool',
  P_R07: 'SmartSalon OS',
  P_O01: 'AI Salon Operator',
  P_O02: 'SmartSalon OS',
  P_O03: 'AI Salon Operator',
  P_O04: 'SmartSalon OS',
  P_O05: 'SmartSalon OS',
  P_O06: 'AI Salon Operator',
  P_O07: 'SmartSalon OS',
  P_O08: 'AI Salon Operator',
  P_M01: 'AI Marketing Tool',
  P_M02: 'AI Marketing Tool',
  P_M03: 'AI Marketing Tool',
  P_M04: 'AI Marketing Tool',
  P_M05: 'AI Marketing Tool',
  P_M06: 'AI Marketing Tool',
  P_E01: 'AI Salon Operator',
  P_E02: 'SmartSalon OS',
  P_E03: 'SmartSalon OS',
  P_E04: 'AI Salon Operator',
  P_E05: 'SmartSalon OS',
  P_E06: 'SmartSalon OS',
  P_E07: 'SmartSalon OS',
};

function defaultPillarFromCategory(category: string): ProductPillar {
  if (category === 'marketing') return 'AI Marketing Tool';
  if (category === 'operational') return 'SmartSalon OS';
  if (category === 'emotional') return 'AI Salon Operator';
  return 'SmartSalon OS';
}

function buildRecordFromTaxonomy<T>(builder: (code: string) => T): Record<string, T> {
  return Object.fromEntries(Object.keys(PAIN_TAXONOMY).map((code) => [code, builder(code)]));
}

export const ROOT_CAUSES: Record<string, string[]> = buildRecordFromTaxonomy((code) => {
  return ROOT_CAUSE_OVERRIDES[code] ?? GENERIC_ROOT_CAUSE;
});

export const SOLUTION_PICTURES: Record<string, string> = buildRecordFromTaxonomy((code) => {
  return SOLUTION_PICTURE_OVERRIDES[code] ?? GENERIC_SOLUTION_PICTURE;
});

export const PAIN_TO_PRODUCT: Record<string, ProductPillar> = buildRecordFromTaxonomy((code) => {
  const override = PRODUCT_OVERRIDES[code];
  if (override) return override;
  return defaultPillarFromCategory(PAIN_TAXONOMY[code]?.category ?? '');
});

const CHIP_FIRST_PERSON_OVERRIDES: Record<string, string> = {
  'Most bookings come from calls or texts': 'Most of my bookings come from calls or texts',
  'We rely on referrals and Google': 'I rely on referrals and Google',
  'Our booking channels feel disconnected': 'My booking channels feel disconnected',
  'Walk-ins disrupt the schedule': 'Walk-ins disrupt my schedule',
  'Turn-taking gets messy during rush': 'Turn-taking gets messy during rush for my team',
  'Staff and chair timing is hard to coordinate': 'Staff and chair timing is hard for me to coordinate',
  'No-shows happen too often': 'No-shows happen too often for us',
  'Cancellations are hard to control': 'Cancellations are hard for me to control',
  'Reschedules create constant gaps': 'Reschedules create constant gaps in my day',
  'Slow weekdays are a revenue problem': 'Slow weekdays are a revenue problem for my salon',
  'We rarely upsell or bundle services': 'I rarely upsell or bundle services',
  'Memberships or gift cards are underused': 'Memberships or gift cards are underused in my salon',
  'I handle too many calls and messages myself': 'I handle too many calls and messages myself',
  'After-hours inquiries pile up fast': 'After-hours inquiries pile up fast for me',
  'Language differences slow communication down': 'Language differences slow communication down for my team',
  'Fewer interruptions is the top priority': 'Fewer interruptions is my top priority',
  'Reducing no-shows matters most first': 'Reducing no-shows matters most to me first',
  'Smoother daily flow is the first goal': 'A smoother daily flow is my first goal',
};

function toFirstPersonChipLabel(label: string): string {
  const override = CHIP_FIRST_PERSON_OVERRIDES[label];
  if (override) return override;

  return label
    .replace(/^We\b/i, 'I')
    .replace(/^Our\b/i, 'My')
    .replace(/^No-/, 'No-')
    .replace(/\bour\b/gi, 'my')
    .replace(/\bwe\b/gi, 'I');
}

export function buildTopicChipIds(topicId: string): Array<{ id: string; label: string; painCodes: string[] }> {
  const phase = DISCOVERY_PHASE_DEFS[topicId as keyof typeof DISCOVERY_PHASE_DEFS];
  if (!phase) return [];
  return phase.chipOptions.map((option, index) => ({
    id: `${topicId}_chip_${index + 1}`,
    label: toFirstPersonChipLabel(option.label),
    painCodes: option.painCodes,
  }));
}
