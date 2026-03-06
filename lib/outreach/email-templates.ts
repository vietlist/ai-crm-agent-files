/**
 * Outreach Email Templates
 *
 * Shared HTML builders for all outreach emails. Each template uses the same
 * layout: Naily logo (circular cutout), white card, CTA button, signature.
 *
 * Every builder returns { subject, html } so callers don't have to look up
 * subjects separately.
 */

const LOGO_URL =
  'https://dev-assets-135808928991.s3.us-east-1.amazonaws.com/logos/main-logo.png';

const BRAND_COLOR = '#6366f1';

// ── Signature ────────────────────────────────────────────────

interface SignatureCopy {
  title: string;
  tagline: string;
}

const SIGNATURE_COPY: Record<string, SignatureCopy> = {
  vi: {
    title: 'Chuyên viên Vận hành Salon',
    tagline: 'Đồng hành cùng tiệm mình phát triển bền vững.',
  },
  en: {
    title: 'AI Salon Operator',
    tagline: 'Helping salons operate smarter.',
  },
  es: {
    title: 'Operador de Salón AI',
    tagline: 'Ayudando salones a operar mejor.',
  },
};

function buildSignatureHtml(language: string): string {
  const s = SIGNATURE_COPY[language] ?? SIGNATURE_COPY.en;
  return `
    <table width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #e5e7eb;margin-top:32px;padding-top:20px">
      <tr><td>
        <p style="margin:0;font-size:14px;font-weight:600;color:#1a1a2e;line-height:1.4">Naily</p>
        <p style="margin:2px 0 0;font-size:12px;color:#6b7280;line-height:1.4">${s.title}</p>
        <p style="margin:0;font-size:12px;color:#6b7280;line-height:1.4">Vietlist</p>
        <p style="margin:10px 0 0;font-size:12px;color:#9ca3af;line-height:1.4">
          support@vietlist.com<br>
          <a href="https://www.vietlist.com" style="color:#9ca3af;text-decoration:none">www.vietlist.com</a>
        </p>
        <p style="margin:10px 0 0;font-size:11px;color:#b0b3bf;line-height:1.4;font-style:italic">${s.tagline}</p>
      </td></tr>
    </table>`;
}

// ── Shared layout ────────────────────────────────────────────

export interface LayoutOptions {
  body: string;
  language: string;
  unsubscribeUrl?: string;
}

const PHYSICAL_ADDRESS = 'Vietlist Inc., 1751 Pinnacle Dr, Suite 600, McLean, VA 22102';

const UNSUB_COPY: Record<string, string> = {
  en: 'Unsubscribe',
  vi: 'Hủy đăng ký',
  es: 'Cancelar suscripción',
};

export function buildEmailLayout({ body, language, unsubscribeUrl }: LayoutOptions): string {
  const signature = buildSignatureHtml(language);
  const unsubLabel = UNSUB_COPY[language] ?? UNSUB_COPY.en;
  const unsubLink = unsubscribeUrl
    ? `<a href="${unsubscribeUrl}" style="color:#9ca3af;text-decoration:underline">${unsubLabel}</a>`
    : `<a href="{{unsubscribe_url}}" style="color:#9ca3af;text-decoration:underline">${unsubLabel}</a>`;

  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f7f7f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f7f7f8;padding:40px 20px">
    <tr><td align="center">
      <table width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,0.08)">
        <!-- Logo header -->
        <tr><td style="padding:20px 32px 12px;text-align:center">
          <img src="${LOGO_URL}" alt="Naily" width="40" height="40" style="width:40px;height:40px;border-radius:50%;object-fit:cover;display:block;margin:0 auto" />
        </td></tr>
        <!-- Body -->
        <tr><td style="padding:0 32px 32px">
          ${body}
          ${signature}
        </td></tr>
      </table>
      <!-- CAN-SPAM footer: physical address + unsubscribe -->
      <table width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;padding:16px 0 0">
        <tr><td align="center">
          <p style="margin:0 0 6px;font-size:11px;color:#b0b3bf;line-height:1.4">${PHYSICAL_ADDRESS}</p>
          <p style="margin:0;font-size:11px;color:#9ca3af;line-height:1.4">${unsubLink}</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

// ── CTA button helper ────────────────────────────────────────

export function ctaButton(href: string, label: string): string {
  return `
    <table width="100%" cellpadding="0" cellspacing="0" style="margin:24px 0"><tr><td align="center">
      <a href="${href}" style="display:inline-block;background:${BRAND_COLOR};color:#ffffff;font-size:16px;font-weight:600;text-decoration:none;padding:14px 36px;border-radius:8px">${label}</a>
    </td></tr></table>`;
}

// ── Template 1: Magic Link ───────────────────────────────────

interface MagicLinkCopy {
  subject: string;
  heading: string;
  body: string;
  cta: string;
  footer: string;
}

const MAGIC_LINK_COPY: Record<string, MagicLinkCopy> = {
  vi: {
    subject: 'Vào Naily cho tiệm mình',
    heading: 'Chào anh/chị,',
    body: 'Anh/chị có thể vào Naily tại đây. Không cần cài đặt gì thêm, trừ khi mình muốn Naily hỗ trợ nha.',
    cta: 'Truy cập Naily',
    footer: 'Có gì cần thì trả lời email này là em hỗ trợ liền.',
  },
  en: {
    subject: 'Access Naily for Your Salon',
    heading: 'Hi there,',
    body: 'You can access Naily here. No setup is required unless you\'d like Naily to take action.',
    cta: 'Access Naily',
    footer: 'If you have questions, just reply to this email.',
  },
  es: {
    subject: 'Accede a Naily para tu salón',
    heading: 'Hola,',
    body: 'Puede acceder a Naily aquí. No se requiere configuración a menos que quiera que Naily actúe.',
    cta: 'Acceder a Naily',
    footer: 'Si tiene preguntas, responda a este correo.',
  },
};

export function buildMagicLinkEmail(
  link: string,
  language: string,
): { subject: string; html: string } {
  const c = MAGIC_LINK_COPY[language] ?? MAGIC_LINK_COPY.en;

  const body = `
    <p style="margin:0 0 12px;font-size:16px;color:#1a1a2e;line-height:1.5">${c.heading}</p>
    <p style="margin:0 0 0;font-size:15px;color:#4a4a6a;line-height:1.6">${c.body}</p>
    ${ctaButton(link, c.cta)}
    <p style="margin:0;font-size:13px;color:#9ca3af;line-height:1.5;text-align:center">${c.footer}</p>`;

  return { subject: c.subject, html: buildEmailLayout({ body, language }) };
}

// ── Template 3: Following Up ─────────────────────────────────

interface FollowUpCopy {
  subject: string;
  greeting: string;
  body: string;
  cta: string;
  footer: string;
}

const FOLLOW_UP_COPY: Record<string, FollowUpCopy> = {
  vi: {
    subject: 'Về việc hỗ trợ tiệm mình',
    greeting: 'Chào anh/chị,',
    body: 'Bữa trước Naily có nhắn tin về việc hỗ trợ tiệm tăng khách. Nếu anh/chị muốn xem thử, vào đây nha.',
    cta: 'Xem Naily',
    footer: 'Không ràng buộc gì hết.',
  },
  en: {
    subject: 'About Helping Your Salon Grow',
    greeting: 'Hi there,',
    body: 'Earlier we reached out about helping your salon increase visibility and bookings. If you\'re curious, you can explore Naily here.',
    cta: 'Explore Naily',
    footer: 'No commitment required.',
  },
  es: {
    subject: 'Sobre ayudar a crecer su salón',
    greeting: 'Hola,',
    body: 'Anteriormente nos comunicamos sobre ayudar a su salón a aumentar visibilidad y reservas. Si le interesa, puede explorar Naily aquí.',
    cta: 'Explorar Naily',
    footer: 'Sin compromiso.',
  },
};

export function buildFollowUpEmail(
  link: string,
  name: string | null,
  language: string,
): { subject: string; html: string } {
  const c = FOLLOW_UP_COPY[language] ?? FOLLOW_UP_COPY.en;
  const greeting = name
    ? c.greeting.replace('anh/chị,', `anh/chị ${name},`).replace('there,', `${name},`)
    : c.greeting;

  const body = `
    <p style="margin:0 0 12px;font-size:16px;color:#1a1a2e;line-height:1.5">${greeting}</p>
    <p style="margin:0;font-size:15px;color:#4a4a6a;line-height:1.6">${c.body}</p>
    ${ctaButton(link, c.cta)}
    <p style="margin:0;font-size:13px;color:#9ca3af;line-height:1.5;text-align:center">${c.footer}</p>`;

  return { subject: c.subject, html: buildEmailLayout({ body, language }) };
}

// ── Template 4: Objection Follow-Up ─────────────────────────

interface ObjectionCopy {
  subject: string;
  greeting: string;
  body: string;
  cta: string;
  footer: string;
}

const OBJECTION_COPY: Record<string, ObjectionCopy> = {
  vi: {
    subject: 'Khi nào anh/chị sẵn sàng',
    greeting: 'Chào anh/chị,',
    body: 'Em biết tiệm mình bận lắm. Khi nào rảnh mình xem thử Naily nha.',
    cta: 'Xem Naily',
    footer: 'Không áp lực gì đâu ạ.',
  },
  en: {
    subject: 'Whenever You\'re Ready',
    greeting: 'Hi there,',
    body: 'Totally understand things get busy. Whenever you want to see how Naily works for your salon, the door\'s open.',
    cta: 'Explore Naily',
    footer: 'No pressure.',
  },
  es: {
    subject: 'Cuando esté listo',
    greeting: 'Hola,',
    body: 'Entendemos que todo se pone ocupado. Cuando quiera ver cómo Naily funciona para su salón, la puerta está abierta.',
    cta: 'Explorar Naily',
    footer: 'Sin presión.',
  },
};

export function buildObjectionFollowUpEmail(
  link: string,
  name: string | null,
  language: string,
): { subject: string; html: string } {
  const c = OBJECTION_COPY[language] ?? OBJECTION_COPY.en;
  const greeting = name
    ? c.greeting.replace('anh/chị,', `anh/chị ${name},`).replace('there,', `${name},`)
    : c.greeting;

  const body = `
    <p style="margin:0 0 12px;font-size:16px;color:#1a1a2e;line-height:1.5">${greeting}</p>
    <p style="margin:0;font-size:15px;color:#4a4a6a;line-height:1.6">${c.body}</p>
    ${ctaButton(link, c.cta)}
    <p style="margin:0;font-size:13px;color:#9ca3af;line-height:1.5;text-align:center">${c.footer}</p>`;

  return { subject: c.subject, html: buildEmailLayout({ body, language }) };
}

// ── Template 5: Incomplete Setup ─────────────────────────────

interface IncompleteCopy {
  subject: string;
  greeting: string;
  body: string;
  cta: string;
}

const INCOMPLETE_COPY: Record<string, IncompleteCopy> = {
  vi: {
    subject: 'Chỉ còn một bước nhỏ nữa',
    greeting: 'Chào anh/chị,',
    body: 'Anh/chị gần xong rồi đó. Chỉ còn một bước nhỏ nữa là Naily hỗ trợ tiệm mình trọn vẹn hơn.',
    cta: 'Tiếp tục',
  },
  en: {
    subject: 'Just a Quick Step Left',
    greeting: 'Hi there,',
    body: 'You\'re almost set up. There\'s just one small step left before Naily can fully support your salon.',
    cta: 'Continue Setup',
  },
  es: {
    subject: 'Solo falta un paso',
    greeting: 'Hola,',
    body: 'Casi está listo. Solo falta un pequeño paso para que Naily pueda ayudar completamente a su salón.',
    cta: 'Continuar',
  },
};

export function buildIncompleteSetupEmail(
  resumeLink: string,
  name: string | null,
  language: string,
): { subject: string; html: string } {
  const c = INCOMPLETE_COPY[language] ?? INCOMPLETE_COPY.en;
  const greeting = name
    ? c.greeting.replace('anh/chị,', `anh/chị ${name},`).replace('there,', `${name},`)
    : c.greeting;

  const body = `
    <p style="margin:0 0 12px;font-size:16px;color:#1a1a2e;line-height:1.5">${greeting}</p>
    <p style="margin:0;font-size:15px;color:#4a4a6a;line-height:1.6">${c.body}</p>
    ${ctaButton(resumeLink, c.cta)}`;

  return { subject: c.subject, html: buildEmailLayout({ body, language }) };
}

// ── Template 6: Menu Received (Ready to Review) ───────────────

interface MenuReceivedCopy {
  subject: string;
  greeting: string;
  body: string;
  cta: string;
}

const MENU_RECEIVED_COPY: Record<string, MenuReceivedCopy> = {
  vi: {
    subject: 'Em đã nhận menu của tiệm mình',
    greeting: 'Chào anh/chị,',
    body: 'Em đã đọc menu mới và thấy có vài thay đổi. Anh/chị xem lại giúp em trước khi cập nhật lên hệ thống nha.',
    cta: 'Xem & Xác nhận',
  },
  en: {
    subject: 'Menu Received — Ready to Review',
    greeting: 'Hi there,',
    body: "I've reviewed your menu and identified a few updates. Before making changes live, please confirm here.",
    cta: 'Review & Confirm',
  },
  es: {
    subject: 'Menú recibido — listo para revisar',
    greeting: 'Hola,',
    body: 'He revisado su menú e identifiqué algunas actualizaciones. Antes de aplicar los cambios, confirme aquí.',
    cta: 'Revisar y confirmar',
  },
};

export function buildMenuReceivedEmail(
  reviewLink: string,
  name: string | null,
  language: string,
): { subject: string; html: string } {
  const c = MENU_RECEIVED_COPY[language] ?? MENU_RECEIVED_COPY.en;
  const greeting = name
    ? c.greeting.replace('anh/chị,', `anh/chị ${name},`).replace('there,', `${name},`)
    : c.greeting;

  const body = `
    <p style="margin:0 0 12px;font-size:16px;color:#1a1a2e;line-height:1.5">${greeting}</p>
    <p style="margin:0;font-size:15px;color:#4a4a6a;line-height:1.6">${c.body}</p>
    ${ctaButton(reviewLink, c.cta)}`;

  return { subject: c.subject, html: buildEmailLayout({ body, language }) };
}

// ── Template 7: Menu Processing (Direct Apply) ────────────────

interface MenuProcessingCopy {
  subject: string;
  greeting: string;
  body: string;
}

const MENU_PROCESSING_COPY: Record<string, MenuProcessingCopy> = {
  vi: {
    subject: 'Em đang xử lý menu của tiệm mình',
    greeting: 'Chào anh/chị,',
    body: 'Em đã nhận file menu. Em đang xử lý và sẽ mất khoảng 3–5 phút. Xong em sẽ gửi email báo anh/chị nhé.',
  },
  en: {
    subject: 'Processing Your Menu',
    greeting: 'Hi there,',
    body: "I've received your menu files. Processing takes about 3–5 minutes. I'll email you when it's done.",
  },
  es: {
    subject: 'Procesando su menú',
    greeting: 'Hola,',
    body: 'He recibido sus archivos de menú. El procesamiento toma unos 3–5 minutos. Le avisaré por email cuando termine.',
  },
};

export function buildMenuProcessingEmail(
  name: string | null,
  language: string,
): { subject: string; html: string } {
  const c = MENU_PROCESSING_COPY[language] ?? MENU_PROCESSING_COPY.en;
  const greeting = name
    ? c.greeting.replace('anh/chị,', `anh/chị ${name},`).replace('there,', `${name},`)
    : c.greeting;

  const body = `
    <p style="margin:0 0 12px;font-size:16px;color:#1a1a2e;line-height:1.5">${greeting}</p>
    <p style="margin:0;font-size:15px;color:#4a4a6a;line-height:1.6">${c.body}</p>`;

  return { subject: c.subject, html: buildEmailLayout({ body, language }) };
}

// ── Template 8: Menu Completed (Direct Apply) ─────────────────

interface MenuCompletedCopy {
  subject: string;
  greeting: string;
  body: string;
}

const MENU_COMPLETED_COPY: Record<string, MenuCompletedCopy> = {
  vi: {
    subject: 'Menu của tiệm mình đã cập nhật xong',
    greeting: 'Chào anh/chị,',
    body: 'Em đã xử lý xong menu. Kết quả: {stats}. Anh/chị vào app kiểm tra giúp em nha.',
  },
  en: {
    subject: 'Your Menu Is Updated',
    greeting: 'Hi there,',
    body: "I've finished processing your menu. Results: {stats}. Please check your app to confirm.",
  },
  es: {
    subject: 'Su menú está actualizado',
    greeting: 'Hola,',
    body: 'He terminado de procesar su menú. Resultados: {stats}. Revise su app para confirmar.',
  },
};

export function buildMenuCompletedEmail(
  stats: { created: number; matched: number; failed?: number; deactivated?: number },
  name: string | null,
  language: string,
): { subject: string; html: string } {
  const c = MENU_COMPLETED_COPY[language] ?? MENU_COMPLETED_COPY.en;
  const greeting = name
    ? c.greeting.replace('anh/chị,', `anh/chị ${name},`).replace('there,', `${name},`)
    : c.greeting;

  const parts: string[] = [];
  if (stats.created) parts.push(`${stats.created} created`);
  if (stats.matched) parts.push(`${stats.matched} matched`);
  if (stats.failed) parts.push(`${stats.failed} failed`);
  if (stats.deactivated) parts.push(`${stats.deactivated} deactivated`);
  const statsStr = parts.length ? parts.join(', ') : 'no changes';

  const body = `
    <p style="margin:0 0 12px;font-size:16px;color:#1a1a2e;line-height:1.5">${greeting}</p>
    <p style="margin:0;font-size:15px;color:#4a4a6a;line-height:1.6">${c.body.replace('{stats}', statsStr)}</p>`;

  return { subject: c.subject, html: buildEmailLayout({ body, language }) };
}
