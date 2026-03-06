interface KBSection {
  keywords: string[];
  content: string;
}

const KB_SECTIONS: KBSection[] = [
  {
    keywords: ['what is smartsalon', 'what does smartsalon', 'smartsalon do', 'who are you', 'what do you do', 'tell me about smartsalon', 'explain smartsalon', 'what is naily'],
    content:
      'SmartSalon OS is an AI Salon Operating System — not just booking software. ' +
      'It helps salon owners run daily operations, staff, pricing, and marketing automatically ' +
      'so they don\'t have to manage everything manually. ' +
      'Unlike traditional salon software that only handles appointments, SmartSalon supports how salons actually work — ' +
      'walk-ins, technician rotation (Chia Turn), staff fairness, automated marketing, blogs for Google and AI search, ' +
      'and reputation management. Naily acts as an AI receptionist, marketing manager, and operations assistant in one.',
  },
  {
    keywords: ['schedule', 'booking', 'appointment', 'walk-in', 'check-in', 'queue', 'wait', 'chair', 'station', 'chia turn', 'rotation', 'turn', 'lịch hẹn', 'đặt lịch', 'xếp hàng'],
    content:
      'SmartSalon handles daily operations including: appointment scheduling, walk-in management, ' +
      'Chia Turn (technician rotation for fair distribution), technician queue, station/chair management, ' +
      'client self check-in, and wait time visibility.',
  },
  {
    keywords: ['staff', 'technician', 'tip', 'commission', 'earnings', 'performance', 'recruiting', 'hiring', 'employee', 'thợ', 'nhân viên', 'lương', 'hoa hồng', 'phân chia', 'chia lượt'],
    content:
      'SmartSalon handles staff and earnings including: technician profiles & skills, tip tracking, ' +
      'commission calculation, daily earnings visibility, performance insights, and technician recruiting support.',
  },
  {
    keywords: ['crm', 'reminder', 'follow-up', 'follow up', 'language', 'multi-language', 'preference', 'client experience'],
    content:
      'SmartSalon handles client experience including: CRM (visit history, preferences), ' +
      'automated reminders & follow-ups, multi-language support (EN / VI / ES), and preferred technician tracking.',
  },
  {
    keywords: ['social media', 'posting', 'instagram', 'facebook', 'social', 'promotion', 'campaign', 'marketing autopilot'],
    content:
      'SmartSalon\'s Marketing Autopilot includes: social media post creation, automatic scheduling & publishing, ' +
      'promotions for slow days, and Google Business Profile posts. ' +
      'It keeps your salon visible and active online without you thinking about it.',
  },
  {
    keywords: ['blog', 'seo', 'aeo', 'geo', 'article', 'authority', 'search engine', 'google search', 'ai search', 'write blog', 'write content'],
    content:
      'Yes — SmartSalon\'s Blog & Authority Engine handles: weekly blogs, monthly authority articles, ' +
      'local city/neighborhood blogs, and content optimized for Google and AI search engines (SEO/AEO/GEO). ' +
      'This builds online authority and helps clients find the salon in search without the owner writing anything.',
  },
  {
    keywords: ['review', 'reputation', 'google review', 'rating', 'trust', 'ranking'],
    content:
      'SmartSalon\'s Reputation Engine includes: automatic review requests after visits, AI review replies, ' +
      'and turning reviews into social + blog content — which improves trust and Google ranking.',
  },
  {
    keywords: ['website', 'web', 'online presence', 'site', 'visibility'],
    content:
      'SmartSalon helps salons look professional online through three integrated engines: ' +
      'Blog & Authority Engine (weekly blogs, authority articles, local content optimized for search), ' +
      'Reputation Engine (automatic review requests, AI review replies), ' +
      'and Marketing Autopilot (social media posting, promotions). ' +
      'All of these work together to build online presence without manual effort.',
  },
  {
    keywords: ['different', 'unique', 'compare', 'competitor', 'other', 'why you', 'special', 'better'],
    content:
      'SmartSalon OS combines salon operations, staff rotation, marketing, blogs, reviews, and AI assistance ' +
      'into one system designed for real walk-in salons. Unlike traditional salon software that only handles appointments, ' +
      'SmartSalon supports how salons actually work — walk-ins, technician rotation, staff fairness, ' +
      'automated marketing, blogs for Google and AI search, and reputation management.',
  },
  {
    keywords: ['price', 'pricing', 'cost', 'plan', 'subscription', 'how much', 'fee', 'giá', 'bao nhiêu', 'tiền', 'phí', 'gói'],
    content:
      'SmartSalon offers a 30-day free trial so owners can experience it with their real clients before committing. ' +
      'Pricing is personalized during onboarding based on the salon\'s specific needs and size. ' +
      'IMPORTANT: Do NOT state any specific dollar amount or monthly price — the exact pricing is determined during onboarding.',
  },
  {
    keywords: ['trial', 'free trial', 'try it', 'test it', 'demo', 'catch', 'risk', 'commitment', 'cancel'],
    content:
      'SmartSalon offers a 30-day free trial — no commitment, cancel anytime. ' +
      'We set everything up with you: configure the system, train your team, and go live in days. ' +
      'The trial exists so owners can see it working with their real clients and real schedule before making any decision. ' +
      'There is no catch — if it does not fit, you walk away. We would rather earn trust than lock anyone in.',
  },
  {
    keywords: ['support', 'help', 'weekend', 'downtime', 'break', 'peak', 'outage', 'issue', 'problem'],
    content:
      'SmartSalon includes hands-on support through onboarding and beyond. ' +
      'The system is built for reliability during peak salon hours. ' +
      'If something needs attention, our team is reachable — we do not disappear on weekends or busy days.',
  },
];

export function findRelevantKBContent(userMessage: string): string | null {
  const lowerMsg = userMessage.toLowerCase();

  const matched = KB_SECTIONS.filter((section) =>
    section.keywords.some((kw) => lowerMsg.includes(kw)),
  );

  if (matched.length === 0) {
    const generalKeywords = ['your service', 'your feature', 'what you offer', 'what you provide', 'what you include', 'what can you do', 'how does your'];
    const isGeneralProductQ = generalKeywords.some((kw) => lowerMsg.includes(kw));
    if (isGeneralProductQ) {
      return KB_SECTIONS[0].content;
    }
    return null;
  }

  return matched.map((s) => s.content).join('\n\n');
}
