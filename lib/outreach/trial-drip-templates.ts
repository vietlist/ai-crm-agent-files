/**
 * Trial Drip Email Templates
 *
 * 7-day onboarding email sequence for new trial users.
 * All templates reuse the shared layout from email-templates.ts.
 *
 * Schedule:
 *   Day 0: Welcome — "Your SmartSalon system is ready"
 *   Day 2: "Connect your Google Business"
 *   Day 3: "Enable online booking"
 *   Day 5: "Activate Chia-Turn"
 *   Day 6: "Turn on automated reviews"
 *   Day 7: "Upgrade to keep your progress"
 */

import { buildEmailLayout, ctaButton } from './email-templates';

export type DripDay = 0 | 2 | 3 | 5 | 6 | 7;

export const DRIP_JOB_TYPES: Record<DripDay, string> = {
  0: 'drip_day_0',
  2: 'drip_day_2',
  3: 'drip_day_3',
  5: 'drip_day_5',
  6: 'drip_day_6',
  7: 'drip_day_7',
};

interface DripCopy {
  subject: string;
  heading: string;
  body: string;
  cta: string;
  tip?: string;
}

const DRIP_COPY: Record<DripDay, Record<string, DripCopy>> = {
  0: {
    en: {
      subject: 'Your SmartSalon system is ready!',
      heading: 'Welcome to SmartSalon',
      body: 'Your salon growth system is set up and ready to go. Log in now to explore your dashboard, see your salon score, and start attracting more clients.',
      cta: 'Log In to Your Dashboard',
    },
    vi: {
      subject: 'Hệ thống SmartSalon của bạn đã sẵn sàng!',
      heading: 'Chào mừng đến SmartSalon',
      body: 'Hệ thống tăng trưởng tiệm của bạn đã được thiết lập và sẵn sàng. Đăng nhập ngay để khám phá dashboard, xem điểm tiệm, và bắt đầu thu hút thêm khách.',
      cta: 'Đăng Nhập Dashboard',
    },
    es: {
      subject: '¡Su sistema SmartSalon está listo!',
      heading: 'Bienvenido a SmartSalon',
      body: 'Su sistema de crecimiento está configurado y listo. Inicie sesión para explorar su panel, ver la puntuación de su salón y atraer más clientes.',
      cta: 'Iniciar Sesión',
    },
  },
  2: {
    en: {
      subject: 'Quick win: Connect your Google Business',
      heading: 'Step 1: Google Business Profile',
      body: 'Connecting your Google Business Profile unlocks powerful features — automated review responses, SEO insights, and visibility tracking. It takes about 2 minutes.',
      cta: 'Connect Google Now',
      tip: 'Salons that connect Google see 3x more engagement within 30 days.',
    },
    vi: {
      subject: 'Bước nhanh: Kết nối Google Business',
      heading: 'Bước 1: Google Business Profile',
      body: 'Kết nối Google Business Profile mở khóa các tính năng mạnh — tự động trả lời review, phân tích SEO, và theo dõi độ hiển thị. Chỉ mất khoảng 2 phút.',
      cta: 'Kết Nối Google Ngay',
      tip: 'Tiệm kết nối Google thấy tương tác tăng gấp 3 trong 30 ngày.',
    },
    es: {
      subject: 'Paso rápido: Conecte su Google Business',
      heading: 'Paso 1: Google Business Profile',
      body: 'Conectar su Google Business Profile desbloquea funciones poderosas — respuestas automáticas a reseñas, análisis SEO y seguimiento de visibilidad. Toma unos 2 minutos.',
      cta: 'Conectar Google',
      tip: 'Los salones conectados ven 3x más interacción en 30 días.',
    },
  },
  3: {
    en: {
      subject: 'Enable online booking for your salon',
      heading: 'Step 2: Online Booking',
      body: 'Clients want to book anytime, even at 11 PM. Turn on online booking to capture appointments 24/7 — no phone tag, no missed calls.',
      cta: 'Set Up Booking',
      tip: 'Salons with online booking see 40% fewer no-shows.',
    },
    vi: {
      subject: 'Bật đặt lịch online cho tiệm',
      heading: 'Bước 2: Đặt Lịch Online',
      body: 'Khách muốn đặt lịch bất cứ lúc nào, kể cả 11 giờ đêm. Bật đặt lịch online để nhận lịch hẹn 24/7 — không bỏ lỡ cuộc gọi.',
      cta: 'Thiết Lập Đặt Lịch',
      tip: 'Tiệm có đặt lịch online giảm 40% khách không đến.',
    },
    es: {
      subject: 'Active las reservas online',
      heading: 'Paso 2: Reservas Online',
      body: 'Los clientes quieren reservar a cualquier hora, incluso a las 11 PM. Active las reservas online para captar citas 24/7.',
      cta: 'Configurar Reservas',
      tip: 'Salones con reservas online ven 40% menos inasistencias.',
    },
  },
  5: {
    en: {
      subject: 'Activate Chia-Turn for smarter scheduling',
      heading: 'Step 3: Chia-Turn',
      body: 'Chia-Turn optimizes your appointment flow — reducing gaps, maximizing chair time, and helping you serve more clients per day without burnout.',
      cta: 'Activate Chia-Turn',
      tip: 'Chia-Turn users report 20% more appointments per week.',
    },
    vi: {
      subject: 'Bật Chia-Turn để xếp lịch thông minh hơn',
      heading: 'Bước 3: Chia-Turn',
      body: 'Chia-Turn tối ưu hóa lịch hẹn — giảm khoảng trống, tối đa thời gian ghế, và giúp phục vụ nhiều khách hơn mỗi ngày.',
      cta: 'Bật Chia-Turn',
      tip: 'Người dùng Chia-Turn có thêm 20% lịch hẹn mỗi tuần.',
    },
    es: {
      subject: 'Active Chia-Turn para optimizar horarios',
      heading: 'Paso 3: Chia-Turn',
      body: 'Chia-Turn optimiza el flujo de citas — reduciendo brechas, maximizando el tiempo de silla y atendiendo más clientes sin agotarse.',
      cta: 'Activar Chia-Turn',
      tip: 'Usuarios de Chia-Turn reportan 20% más citas por semana.',
    },
  },
  6: {
    en: {
      subject: 'Turn on automated reviews',
      heading: 'Step 4: SmartReview',
      body: 'Reviews are the #1 factor clients check before visiting a new salon. SmartReview automatically asks happy clients for reviews and responds to new ones with AI.',
      cta: 'Enable SmartReview',
      tip: 'Salons using SmartReview average 12 new reviews per month.',
    },
    vi: {
      subject: 'Bật tự động xin review',
      heading: 'Bước 4: SmartReview',
      body: 'Review là yếu tố #1 khách kiểm tra trước khi đến tiệm mới. SmartReview tự động xin review từ khách hài lòng và trả lời review mới bằng AI.',
      cta: 'Bật SmartReview',
      tip: 'Tiệm dùng SmartReview có trung bình 12 review mới mỗi tháng.',
    },
    es: {
      subject: 'Active las reseñas automáticas',
      heading: 'Paso 4: SmartReview',
      body: 'Las reseñas son el factor #1 que los clientes revisan. SmartReview pide automáticamente reseñas y responde con IA.',
      cta: 'Activar SmartReview',
      tip: 'Salones con SmartReview promedian 12 reseñas nuevas al mes.',
    },
  },
  7: {
    en: {
      subject: 'Your trial ends today — keep your progress',
      heading: 'Don\'t Lose Your Momentum',
      body: 'Your 7-day trial is ending. Everything you\'ve set up — reviews, booking, scheduling — will pause unless you upgrade. Keep the growth going.',
      cta: 'Upgrade Now',
    },
    vi: {
      subject: 'Bản dùng thử kết thúc hôm nay — giữ tiến độ',
      heading: 'Đừng Để Mất Đà',
      body: 'Bản dùng thử 7 ngày sắp kết thúc. Mọi thứ bạn đã thiết lập — review, đặt lịch, xếp lịch — sẽ tạm dừng nếu không nâng cấp. Giữ đà tăng trưởng.',
      cta: 'Nâng Cấp Ngay',
    },
    es: {
      subject: 'Su prueba termina hoy — mantenga su progreso',
      heading: 'No Pierda Su Impulso',
      body: 'Su prueba de 7 días está terminando. Todo lo configurado se pausará a menos que actualice.',
      cta: 'Actualizar Ahora',
    },
  },
};

export interface BuildDripEmailOpts {
  unsubscribeUrl?: string;
  trackingToken?: string;
}

export function buildDripEmail(
  day: DripDay,
  magicLink: string,
  language: string = 'en',
  opts: BuildDripEmailOpts = {},
): { subject: string; html: string } {
  const copy = DRIP_COPY[day][language] ?? DRIP_COPY[day].en;

  const tipHtml = copy.tip
    ? `<p style="margin:16px 0 0;padding:12px 16px;background:#f0f4ff;border-radius:8px;font-size:13px;color:#4a4a6a;line-height:1.5">💡 <strong>Tip:</strong> ${copy.tip}</p>`
    : '';

  const body = `
    <p style="margin:0 0 8px;font-size:18px;font-weight:600;color:#1a1a2e">${copy.heading}</p>
    <p style="margin:0 0 20px;font-size:15px;color:#4a4a6a;line-height:1.6">${copy.body}</p>
    ${ctaButton(magicLink, copy.cta)}
    ${tipHtml}`;

  let html = buildEmailLayout({ body, language, unsubscribeUrl: opts.unsubscribeUrl });

  if (opts.trackingToken) {
    const baseUrl = process.env.NEXT_PUBLIC_BASE_URL || 'https://smartsalon.ai';
    html += `<img src="${baseUrl}/api/outreach/track?t=${opts.trackingToken}" width="1" height="1" alt="" style="display:none" />`;
  }

  return {
    subject: copy.subject,
    html,
  };
}
