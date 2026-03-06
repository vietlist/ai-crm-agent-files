import {
  buildMagicLinkEmail,
  buildFollowUpEmail,
  buildObjectionFollowUpEmail,
  buildIncompleteSetupEmail,
} from '@/lib/outreach/email-templates';

const DUMMY = {
  en: { name: 'Sarah', link: '#', salonName: 'Luxe Nails' },
  vi: { name: 'Chị Lan', link: '#', salonName: 'Luxe Nails' },
};

interface Template {
  id: string;
  label: string;
  description: string;
  build: (lang: string) => { subject: string; html: string };
}

const TEMPLATES: Template[] = [
  {
    id: 'magic-link',
    label: 'Magic Link Access',
    description: 'Sent after experience_accepted — delivers the login link via email.',
    build: (lang) => buildMagicLinkEmail(DUMMY[lang as 'en' | 'vi']?.link ?? '#', lang),
  },
  {
    id: 'follow-up',
    label: 'Following Up',
    description: 'Sent 48h after acceptance if the user hasn\'t logged in.',
    build: (lang) => {
      const d = DUMMY[lang as 'en' | 'vi'] ?? DUMMY.en;
      return buildFollowUpEmail(d.link, d.name, lang);
    },
  },
  {
    id: 'objection-follow-up',
    label: 'Objection Follow-Up',
    description: 'Sent 72h after an objection is detected — soft re-engagement.',
    build: (lang) => {
      const d = DUMMY[lang as 'en' | 'vi'] ?? DUMMY.en;
      return buildObjectionFollowUpEmail(d.link, d.name, lang);
    },
  },
  {
    id: 'incomplete-setup',
    label: 'Incomplete Setup Reminder',
    description: 'Sent 24h after user drops off during factfinder.',
    build: (lang) => {
      const d = DUMMY[lang as 'en' | 'vi'] ?? DUMMY.en;
      return buildIncompleteSetupEmail(d.link, d.name, lang);
    },
  },
];

const LANGUAGES = ['en', 'vi'] as const;

export default function EmailPreviewPage() {
  return <PreviewClient />;
}

function PreviewClient() {
  const previews = TEMPLATES.flatMap((t) =>
    LANGUAGES.map((lang) => {
      const { subject, html } = t.build(lang);
      return { key: `${t.id}-${lang}`, template: t, lang, subject, html };
    }),
  );

  return (
    <div style={{ minHeight: '100vh', background: '#0f0f13', color: '#e5e5ea', fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif' }}>
      {/* Header */}
      <header style={{ padding: '24px 32px', borderBottom: '1px solid #2a2a35', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div>
          <h1 style={{ margin: 0, fontSize: '20px', fontWeight: 600, color: '#ffffff' }}>
            Outreach Email Templates
          </h1>
          <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#8b8b99' }}>
            {TEMPLATES.length} templates × {LANGUAGES.length} languages = {previews.length} previews
          </p>
        </div>
        <div style={{ fontSize: '12px', color: '#6b6b7a', background: '#1a1a24', padding: '6px 12px', borderRadius: '6px' }}>
          Internal tool — no auth required
        </div>
      </header>

      {/* Template grid */}
      <main style={{ padding: '32px', maxWidth: '1400px', margin: '0 auto' }}>
        {TEMPLATES.map((template) => (
          <section key={template.id} style={{ marginBottom: '48px' }}>
            <div style={{ marginBottom: '16px' }}>
              <h2 style={{ margin: '0 0 4px', fontSize: '16px', fontWeight: 600, color: '#ffffff' }}>
                {template.label}
              </h2>
              <p style={{ margin: 0, fontSize: '13px', color: '#8b8b99' }}>
                {template.description}
              </p>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(520px, 1fr))', gap: '24px' }}>
              {LANGUAGES.map((lang) => {
                const { subject, html } = template.build(lang);
                return (
                  <EmailCard
                    key={`${template.id}-${lang}`}
                    lang={lang}
                    subject={subject}
                    html={html}
                  />
                );
              })}
            </div>
          </section>
        ))}
      </main>
    </div>
  );
}

function EmailCard({ lang, subject, html }: { lang: string; subject: string; html: string }) {
  return (
    <div style={{ background: '#1a1a24', borderRadius: '12px', overflow: 'hidden', border: '1px solid #2a2a35' }}>
      {/* Card header */}
      <div style={{ padding: '12px 16px', borderBottom: '1px solid #2a2a35', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span style={{
            display: 'inline-block',
            padding: '2px 8px',
            borderRadius: '4px',
            fontSize: '11px',
            fontWeight: 600,
            textTransform: 'uppercase',
            background: lang === 'vi' ? '#3b2f1a' : '#1a2e3b',
            color: lang === 'vi' ? '#f5a623' : '#5ba3d9',
          }}>
            {lang}
          </span>
          <span style={{ fontSize: '13px', color: '#b0b0bf' }}>
            Subject: <strong style={{ color: '#e5e5ea' }}>{subject}</strong>
          </span>
        </div>
      </div>

      {/* Email iframe */}
      <div style={{ background: '#ffffff' }}>
        <iframe
          srcDoc={html}
          style={{ width: '100%', height: '620px', border: 'none', display: 'block' }}
          title={`${lang} preview`}
          sandbox="allow-same-origin"
        />
      </div>
    </div>
  );
}
