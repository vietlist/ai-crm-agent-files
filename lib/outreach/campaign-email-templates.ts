/**
 * Outreach Campaign Email Templates
 *
 * SalonGrader outreach campaign emails. Reuses the designer-approved shared
 * layout (logo, signature, brand color, CTA button) from email-templates.ts
 * so every email looks identical in style to existing Naily emails.
 *
 * Templates:
 * - Cold: First contact — salon growth report pitch
 * - Warm: Follow-up (delegates to existing buildFollowUpEmail)
 * - Retarget: Re-engage salons that clicked but didn't convert
 */

import {
  buildFollowUpEmail,
  buildEmailLayout,
  ctaButton,
} from './email-templates';

export type CampaignTemplateType = 'cold' | 'warm' | 'retarget';

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface CampaignEmailParams {
  salonName: string;
  city: string;
  magicLink: string;
  recipientEmail: string;
  language?: string;
  recipientName?: string | null;
}

export function getCampaignEmailSubject(
  templateType: CampaignTemplateType,
  salonName: string,
): string {
  switch (templateType) {
    case 'cold':
      return `${salonName} - Your Salon Growth Report`;
    case 'warm':
      return `Quick question about ${salonName}`;
    case 'retarget':
      return `${salonName} - Following up on your report`;
    default:
      return `Your Salon Growth Report`;
  }
}

export function generateCampaignEmail(
  templateType: CampaignTemplateType,
  params: CampaignEmailParams,
): { subject: string; html: string } {
  const language = params.language ?? 'en';

  switch (templateType) {
    case 'cold':
      return buildColdCampaignEmail(params, language);
    case 'warm':
      return buildFollowUpEmail(
        params.magicLink,
        params.recipientName ?? null,
        language,
      );
    case 'retarget':
      return buildRetargetCampaignEmail(params, language);
    default:
      return buildColdCampaignEmail(params, language);
  }
}

// ── Cold campaign email ──────────────────────────────────────

interface ColdCopy {
  subject: string;
  heading: string;
  body: string;
  bulletIntro: string;
  bullets: string[];
  cta: string;
  footer: string;
  whyReceiving: string;
}

const COLD_COPY: Record<string, ColdCopy> = {
  en: {
    subject: 'Your Salon Growth Report',
    heading: 'Hi there,',
    body: 'I ran a quick analysis on <strong>{salonName}</strong> in {city} and noticed a few opportunities that could help you attract more clients.',
    bulletIntro: 'I put together a personalized growth report that shows:',
    bullets: [
      'Your current online presence score',
      'How you compare to nearby salons',
      '3 quick wins to boost bookings',
      'A 30-day improvement roadmap',
    ],
    cta: 'View Your Salon Score',
    footer: 'Takes 2 minutes. No cost, no obligation.',
    whyReceiving: 'You\'re receiving this because {salonName} is publicly listed on Google in {city}.',
  },
  vi: {
    subject: 'Báo cáo Tăng trưởng Tiệm',
    heading: 'Chào anh/chị,',
    body: 'Em vừa phân tích nhanh <strong>{salonName}</strong> ở {city} và thấy có vài cơ hội giúp tiệm thu hút thêm khách.',
    bulletIntro: 'Em đã tổng hợp báo cáo tăng trưởng cho tiệm:',
    bullets: [
      'Điểm hiện diện online của tiệm',
      'So sánh với các tiệm gần đó',
      '3 cải thiện nhanh để tăng booking',
      'Lộ trình cải thiện 30 ngày',
    ],
    cta: 'Xem Điểm Tiệm',
    footer: 'Chỉ mất 2 phút. Miễn phí, không ràng buộc.',
    whyReceiving: 'Anh/chị nhận email này vì {salonName} được niêm yết công khai trên Google tại {city}.',
  },
  es: {
    subject: 'Su Reporte de Crecimiento',
    heading: 'Hola,',
    body: 'Hice un análisis rápido de <strong>{salonName}</strong> en {city} y noté algunas oportunidades para atraer más clientes.',
    bulletIntro: 'Preparé un reporte personalizado que muestra:',
    bullets: [
      'Su puntuación de presencia online',
      'Comparación con salones cercanos',
      '3 mejoras rápidas para más reservas',
      'Plan de mejora de 30 días',
    ],
    cta: 'Ver Su Puntuación',
    footer: 'Toma 2 minutos. Sin costo ni compromiso.',
    whyReceiving: 'Recibe este correo porque {salonName} aparece públicamente en Google en {city}.',
  },
};

function buildColdCampaignEmail(
  params: CampaignEmailParams,
  language: string,
): { subject: string; html: string } {
  const c = COLD_COPY[language] ?? COLD_COPY.en;

  const safeName = escapeHtml(params.salonName);
  const safeCity = escapeHtml(params.city);

  const bodyText = c.body
    .replace('{salonName}', safeName)
    .replace('{city}', safeCity);

  const whyText = c.whyReceiving
    .replace('{salonName}', safeName)
    .replace('{city}', safeCity);

  const bulletItems = c.bullets
    .map(b => `<li style="margin:4px 0;color:#4a4a6a">${b}</li>`)
    .join('');

  const subject = `${params.salonName} - ${c.subject}`;

  const body = `
    <p style="margin:0 0 12px;font-size:16px;color:#1a1a2e;line-height:1.5">${c.heading}</p>
    <p style="margin:0 0 16px;font-size:15px;color:#4a4a6a;line-height:1.6">${bodyText}</p>
    <p style="margin:0 0 8px;font-size:15px;color:#4a4a6a;line-height:1.5">${c.bulletIntro}</p>
    <ul style="margin:0 0 16px;padding-left:20px;font-size:14px;line-height:1.6">${bulletItems}</ul>
    ${ctaButton(params.magicLink, c.cta)}
    <p style="margin:0;font-size:13px;color:#9ca3af;line-height:1.5;text-align:center">${c.footer}</p>
    <p style="margin:12px 0 0;font-size:11px;color:#b0b3bf;line-height:1.4;text-align:center">${whyText}</p>`;

  return { subject, html: buildEmailLayout({ body, language }) };
}

// ── Retarget campaign email ──────────────────────────────────

interface RetargetCopy {
  subject: string;
  heading: string;
  body: string;
  cta: string;
  footer: string;
  whyReceiving: string;
}

const RETARGET_COPY: Record<string, RetargetCopy> = {
  en: {
    subject: 'Following up on your report',
    heading: 'Hi,',
    body: 'You checked out the growth report for <strong>{salonName}</strong> — did anything stand out that you\'d like to improve?',
    cta: 'View Report Again',
    footer: 'Just reply if you\'d like to chat.',
    whyReceiving: 'You\'re receiving this because you previously viewed your salon growth report.',
  },
  vi: {
    subject: 'Về báo cáo tiệm mình',
    heading: 'Chào anh/chị,',
    body: 'Anh/chị đã xem báo cáo tăng trưởng cho <strong>{salonName}</strong> — có điểm nào anh/chị muốn cải thiện không?',
    cta: 'Xem Lại Báo Cáo',
    footer: 'Trả lời email này nếu cần hỗ trợ.',
    whyReceiving: 'Anh/chị nhận email này vì trước đó đã xem báo cáo tăng trưởng tiệm.',
  },
  es: {
    subject: 'Sobre su reporte',
    heading: 'Hola,',
    body: 'Revisó el reporte de crecimiento para <strong>{salonName}</strong> — ¿hubo algo que le gustaría mejorar?',
    cta: 'Ver Reporte',
    footer: 'Responda a este correo si desea conversar.',
    whyReceiving: 'Recibe este correo porque previamente vio su reporte de crecimiento.',
  },
};

function buildRetargetCampaignEmail(
  params: CampaignEmailParams,
  language: string,
): { subject: string; html: string } {
  const c = RETARGET_COPY[language] ?? RETARGET_COPY.en;

  const bodyText = c.body.replace('{salonName}', escapeHtml(params.salonName));
  const subject = `${params.salonName} - ${c.subject}`;

  const body = `
    <p style="margin:0 0 12px;font-size:16px;color:#1a1a2e;line-height:1.5">${c.heading}</p>
    <p style="margin:0 0 16px;font-size:15px;color:#4a4a6a;line-height:1.6">${bodyText}</p>
    ${ctaButton(params.magicLink, c.cta)}
    <p style="margin:0;font-size:13px;color:#9ca3af;line-height:1.5;text-align:center">${c.footer}</p>
    <p style="margin:12px 0 0;font-size:11px;color:#b0b3bf;line-height:1.4;text-align:center">${c.whyReceiving}</p>`;

  return { subject, html: buildEmailLayout({ body, language }) };
}
