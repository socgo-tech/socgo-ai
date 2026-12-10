import React, { useId } from 'react';
import { normalizeVi } from '@/lib/utils';

export type AiPersonaKey =
  | 'ceo'
  | 'tech'
  | 'ba'
  | 'uiux'
  | 'frontend'
  | 'backend'
  | 'tester'
  | 'marketing'
  | 'content'
  | 'designer'
  | 'video'
  | 'sales'
  | 'hunter'
  | 'cskh'
  | 'custom';

interface PersonaConfig {
  key: AiPersonaKey;
  bgFrom: string;
  bgTo: string;
  suit: string;
  suitAccent: string;
  skin: string;
  hair: string;
  badgeColor: string;
  shortTag: string;
}

const PERSONAS: Record<AiPersonaKey, PersonaConfig> = {
  ceo: {
    key: 'ceo',
    bgFrom: '#0024a0',
    bgTo: '#0056e0',
    suit: '#0f172a',
    suitAccent: '#f9a10b',
    skin: '#f6d2b8',
    hair: '#1e293b',
    badgeColor: '#f9a10b',
    shortTag: 'CEO',
  },
  tech: {
    key: 'tech',
    bgFrom: '#1d4ed8',
    bgTo: '#3b82f6',
    suit: '#1e293b',
    suitAccent: '#38bdf8',
    skin: '#f4ccb0',
    hair: '#0f172a',
    badgeColor: '#38bdf8',
    shortTag: 'TECH',
  },
  ba: {
    key: 'ba',
    bgFrom: '#3730a3',
    bgTo: '#6366f1',
    suit: '#1e1b4b',
    suitAccent: '#a5b4fc',
    skin: '#f8d8c2',
    hair: '#312e81',
    badgeColor: '#a5b4fc',
    shortTag: 'BA',
  },
  uiux: {
    key: 'uiux',
    bgFrom: '#6d28d9',
    bgTo: '#a855f7',
    suit: '#3b0764',
    suitAccent: '#f0abfc',
    skin: '#fadbc8',
    hair: '#4c1d95',
    badgeColor: '#f0abfc',
    shortTag: 'UX',
  },
  frontend: {
    key: 'frontend',
    bgFrom: '#0369a1',
    bgTo: '#06b6d4',
    suit: '#0c4a6e',
    suitAccent: '#67e8f9',
    skin: '#f5d0b5',
    hair: '#164e63',
    badgeColor: '#67e8f9',
    shortTag: 'FE',
  },
  backend: {
    key: 'backend',
    bgFrom: '#1e293b',
    bgTo: '#475569',
    suit: '#0f172a',
    suitAccent: '#38bdf8',
    skin: '#ecc2a6',
    hair: '#0f172a',
    badgeColor: '#94a3b8',
    shortTag: 'BE',
  },
  tester: {
    key: 'tester',
    bgFrom: '#0f766e',
    bgTo: '#14b8a6',
    suit: '#134e4a',
    suitAccent: '#5eead4',
    skin: '#f6d5be',
    hair: '#115e59',
    badgeColor: '#2dd4bf',
    shortTag: 'QA',
  },
  marketing: {
    key: 'marketing',
    bgFrom: '#c2410c',
    bgTo: '#f9a10b',
    suit: '#7c2d12',
    suitAccent: '#fde047',
    skin: '#f5cfb4',
    hair: '#431407',
    badgeColor: '#facc15',
    shortTag: 'MKT',
  },
  content: {
    key: 'content',
    bgFrom: '#be123c',
    bgTo: '#fb7185',
    suit: '#881337',
    suitAccent: '#fecdd3',
    skin: '#fae0d0',
    hair: '#4c0519',
    badgeColor: '#fda4af',
    shortTag: 'TXT',
  },
  designer: {
    key: 'designer',
    bgFrom: '#a21caf',
    bgTo: '#ec4899',
    suit: '#701a75',
    suitAccent: '#f9a8d4',
    skin: '#f8d8c4',
    hair: '#500724',
    badgeColor: '#f472b6',
    shortTag: 'DES',
  },
  video: {
    key: 'video',
    bgFrom: '#b91c1c',
    bgTo: '#f97316',
    suit: '#450a0a',
    suitAccent: '#fdba74',
    skin: '#f2c8ac',
    hair: '#1c1917',
    badgeColor: '#fb923c',
    shortTag: 'VID',
  },
  sales: {
    key: 'sales',
    bgFrom: '#15803d',
    bgTo: '#22c55e',
    suit: '#14532d',
    suitAccent: '#86efac',
    skin: '#f3cbb0',
    hair: '#052e16',
    badgeColor: '#4ade80',
    shortTag: 'SAL',
  },
  hunter: {
    key: 'hunter',
    bgFrom: '#047857',
    bgTo: '#10b981',
    suit: '#064e3b',
    suitAccent: '#6ee7b7',
    skin: '#efc3a4',
    hair: '#022c22',
    badgeColor: '#34d399',
    shortTag: 'HUN',
  },
  cskh: {
    key: 'cskh',
    bgFrom: '#0d9488',
    bgTo: '#2dd4bf',
    suit: '#115e59',
    suitAccent: '#99f6e4',
    skin: '#fae0ce',
    hair: '#134e4a',
    badgeColor: '#5eead4',
    shortTag: 'CS',
  },
  custom: {
    key: 'custom',
    bgFrom: '#2563eb',
    bgTo: '#60a5fa',
    suit: '#1e3a8a',
    suitAccent: '#bfdbfe',
    skin: '#f5d0b5',
    hair: '#1e293b',
    badgeColor: '#93c5fd',
    shortTag: 'AI',
  },
};

export function resolveAiPersona(name?: string | null): PersonaConfig {
  const n = normalizeVi(name || '');
  if (n.includes('ceo')) return PERSONAS.ceo;
  if (n.includes('ui/ux') || n.includes('uiux') || n.includes('ui ux')) return PERSONAS.uiux;
  if (n.includes('frontend') || n.includes('front-end')) return PERSONAS.frontend;
  if (n.includes('backend') || n.includes('back-end')) return PERSONAS.backend;
  if (n.includes('tester') || n.includes('qa') || n.includes('kiem thu')) return PERSONAS.tester;
  if (n.includes('ba') || n.includes('nghiep vu')) return PERSONAS.ba;
  if (n.includes('content') || n.includes('noi dung')) return PERSONAS.content;
  if (n.includes('designer') || n.includes('thiet ke')) return PERSONAS.designer;
  if (n.includes('video')) return PERSONAS.video;
  if (n.includes('marketing')) return PERSONAS.marketing;
  if (n.includes('tim khach') || n.includes('lead') || n.includes('khai thac')) return PERSONAS.hunter;
  if (n.includes('cskh') || n.includes('cham soc')) return PERSONAS.cskh;
  if (n.includes('sales') || n.includes('kinh doanh')) return PERSONAS.sales;
  if (n.includes('tech') || n.includes('cong nghe')) return PERSONAS.tech;
  return PERSONAS.custom;
}

export function AiAvatar({
  name,
  size = 36,
  status,
  className = '',
  rounded = 'circle',
}: {
  name?: string | null;
  size?: number;
  status?: 'active' | 'paused';
  className?: string;
  rounded?: 'circle' | 'squircle';
}) {
  const uid = useId().replace(/:/g, '');
  const p = resolveAiPersona(name);
  const gradId = `aiav-${p.key}-${uid}`;
  const radius = rounded === 'circle' ? '50%' : `${Math.max(8, Math.round(size * 0.28))}px`;

  return (
    <span
      className={`ai-avatar-wrap ${className}`}
      style={{
        width: size,
        height: size,
        borderRadius: radius,
      }}
      title={name || 'Nhân sự AI'}
    >
      <svg
        viewBox="0 0 64 64"
        width={size}
        height={size}
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        style={{ display: 'block', borderRadius: radius }}
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor={p.bgFrom} />
            <stop offset="100%" stopColor={p.bgTo} />
          </linearGradient>
        </defs>

        {/* Backdrop */}
        <rect width="64" height="64" fill={`url(#${gradId})`} />
        {/* Subtle studio light rim */}
        <circle cx="52" cy="12" r="22" fill="#ffffff" fillOpacity="0.1" />
        <circle cx="12" cy="56" r="16" fill="#000000" fillOpacity="0.08" />

        {/* Shoulders / Outfit */}
        <path
          d="M10 64 C11 50 20 45 32 45 C44 45 53 50 54 64 Z"
          fill={p.suit}
        />
        {/* Crisp Shirt V-neck / Collar */}
        <path d="M26 45 L32 54 L38 45 Z" fill="#ffffff" fillOpacity="0.92" />
        {/* Tie / Scarf / Role Collar Accent */}
        {p.key === 'ceo' || p.key === 'sales' ? (
          <path d="M30.5 49 L32 61 L33.5 49 L32 46.5 Z" fill={p.suitAccent} />
        ) : p.key === 'content' || p.key === 'uiux' ? (
          <path d="M23 47 Q32 53 41 47" stroke={p.suitAccent} strokeWidth="3.2" strokeLinecap="round" />
        ) : (
          <path d="M28 53 H36" stroke={p.suitAccent} strokeWidth="2.4" strokeLinecap="round" />
        )}

        {/* Neck */}
        <rect x="28" y="38" width="8" height="9" rx="3" fill={p.skin} />

        {/* Back hair for female/creative personas */}
        {(p.key === 'content' || p.key === 'cskh' || p.key === 'uiux' || p.key === 'designer') && (
          <path
            d="M17 28 C17 16 23 11 32 11 C41 11 47 16 47 28 L46 41 C43 43 40 42 40 38 L24 38 C24 42 21 43 18 41 Z"
            fill={p.hair}
          />
        )}

        {/* Ears */}
        <circle cx="20.5" cy="29.5" r="3" fill={p.skin} />
        <circle cx="43.5" cy="29.5" r="3" fill={p.skin} />

        {/* Face */}
        <rect x="21" y="16" width="22" height="25" rx="11" fill={p.skin} />

        {/* Top Hair / Headgear (Unique per role!) */}
        {p.key === 'designer' ? (
          <>
            {/* Artistic beret */}
            <path d="M18 22 C19 12 31 9 43 13 C47 15 47 21 43 22 Z" fill="#f472b6" />
            <circle cx="33" cy="10.5" r="2" fill="#f472b6" />
          </>
        ) : p.key === 'video' ? (
          <>
            {/* Director cap + studio headphones */}
            <path d="M20 21 C20 13 26 11 32 11 C38 11 44 13 44 21 Z" fill="#1c1917" />
            <path d="M20 20 H47" stroke="#fb923c" strokeWidth="2.5" strokeLinecap="round" />
            <rect x="17" y="25" width="4" height="9" rx="2" fill="#fb923c" />
            <rect x="43" y="25" width="4" height="9" rx="2" fill="#fb923c" />
          </>
        ) : p.key === 'hunter' ? (
          <>
            {/* Scout visor cap */}
            <path d="M20 21 C20 13 25 11 32 11 C39 11 44 13 44 21 Z" fill="#064e3b" />
            <path d="M19 20.5 Q32 18 46 21" stroke="#34d399" strokeWidth="2.6" strokeLinecap="round" />
          </>
        ) : p.key === 'ceo' ? (
          <>
            {/* Executive swept hair + subtle gold crown/star accent */}
            <path d="M20 25 C20 14 26 11 33 11 C40 11 44 15 44 24 C41 19 36 18 29 19 C25 19.5 22 22 20 25 Z" fill={p.hair} />
            <path d="M32 6 L33.4 9 L36.6 9.3 L34.2 11.4 L35 14.5 L32 12.8 L29 14.5 L29.8 11.4 L27.4 9.3 L30.6 9 Z" fill="#f9a10b" />
          </>
        ) : p.key === 'marketing' ? (
          /* Energetic quiff */
          <path d="M20 25 C19 14 27 9 36 11 C42 12 45 16 44 24 C40 18 33 18 26 19.5 C23 20.2 21 22.5 20 25 Z" fill={p.hair} />
        ) : p.key === 'uiux' || p.key === 'content' || p.key === 'cskh' ? (
          /* Soft parted wave bangs */
          <path d="M20 25 C20 15 26 12 32 12 C39 12 44 16 44 25 C40 20 36 18 31 19 C26 20 23 22 20 25 Z" fill={p.hair} />
        ) : (
          /* Clean modern tech cut */
          <path d="M20.5 24 C20.5 14.5 25.5 11.5 32 11.5 C38.5 11.5 43.5 14.5 43.5 24 C41 19.5 37 18.5 32 18.5 C27 18.5 23 19.5 20.5 24 Z" fill={p.hair} />
        )}

        {/* Eyes */}
        <circle cx="27.5" cy="28.5" r="1.7" fill="#0f172a" />
        <circle cx="36.5" cy="28.5" r="1.7" fill="#0f172a" />

        {/* Role Eyewear & Accessories */}
        {(p.key === 'tech' || p.key === 'frontend') && (
          /* Sleek rectangular tech glasses */
          <g stroke={p.key === 'frontend' ? '#0284c7' : '#0f172a'} strokeWidth="1.6" fill="#ffffff" fillOpacity="0.22">
            <rect x="23" y="25.5" width="8.5" height="5.8" rx="1.8" />
            <rect x="32.5" y="25.5" width="8.5" height="5.8" rx="1.8" />
            <line x1="31.5" y1="28.3" x2="32.5" y2="28.3" />
          </g>
        )}

        {(p.key === 'ba' || p.key === 'tester' || p.key === 'content') && (
          /* Round analytical/editorial glasses */
          <g stroke="#1e293b" strokeWidth="1.5" fill="#ffffff" fillOpacity="0.2">
            <circle cx="27.5" cy="28.5" r="4" />
            <circle cx="36.5" cy="28.5" r="4" />
            <line x1="31.5" y1="28.5" x2="32.5" y2="28.5" />
          </g>
        )}

        {p.key === 'cskh' && (
          /* CSKH curved headset & microphone boom */
          <g>
            <path d="M19 28 C19 15 45 15 45 28" stroke="#0f172a" strokeWidth="2.2" fill="none" />
            <rect x="17.5" y="26" width="3.5" height="7" rx="1.6" fill="#0f172a" />
            <rect x="43" y="26" width="3.5" height="7" rx="1.6" fill="#0f172a" />
            <path d="M44 32 Q42 36.5 35.5 36.5" stroke="#0f172a" strokeWidth="1.5" fill="none" strokeLinecap="round" />
            <circle cx="35" cy="36.5" r="1.4" fill="#2dd4bf" />
          </g>
        )}

        {p.key === 'backend' && (
          /* Subtle dark ear-piece */
          <rect x="18" y="26.5" width="3" height="6" rx="1.5" fill="#38bdf8" />
        )}

        {/* Friendly confident smile */}
        <path
          d={p.key === 'ceo' || p.key === 'sales' || p.key === 'cskh' ? 'M28.5 34.5 Q32 37.8 35.5 34.5' : 'M29 35 Q32 37.2 35 35'}
          stroke="#7c2d12"
          strokeWidth="1.7"
          strokeLinecap="round"
          fill="none"
        />

        {/* Crisp Role Mini-Glyph Pill (bottom-right, visible clearly on larger avatars) */}
        <circle cx="52" cy="52" r="10.5" fill="#0f172a" fillOpacity="0.86" />
        <circle cx="52" cy="52" r="9.3" stroke={p.badgeColor} strokeWidth="1.4" fill="none" />
        {p.key === 'ceo' && (
          <path d="M52 46.5 L53.5 49.8 L57 50.2 L54.4 52.5 L55.1 56 L52 54.2 L48.9 56 L49.6 52.5 L47 50.2 L50.5 49.8 Z" fill={p.badgeColor} />
        )}
        {p.key === 'tech' && (
          <path d="M48 49 L51 52 L48 55 M52.5 55 H56" stroke={p.badgeColor} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        )}
        {p.key === 'ba' && (
          <path d="M48 55 V51 M52 55 V48 M56 55 V52.5" stroke={p.badgeColor} strokeWidth="2" strokeLinecap="round" />
        )}
        {p.key === 'uiux' && (
          <path d="M48 55 Q52 47 56 55 M49 49 H55" stroke={p.badgeColor} strokeWidth="1.7" strokeLinecap="round" fill="none" />
        )}
        {p.key === 'frontend' && (
          <path d="M49.5 49 L47 52 L49.5 55 M54.5 49 L57 52 L54.5 55" stroke={p.badgeColor} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        )}
        {p.key === 'backend' && (
          <g stroke={p.badgeColor} strokeWidth="1.6" fill="none">
            <ellipse cx="52" cy="49" rx="4.2" ry="1.8" />
            <path d="M47.8 49 V55 C47.8 56 49.7 56.8 52 56.8 C54.3 56.8 56.2 56 56.2 55 V49" />
          </g>
        )}
        {p.key === 'tester' && (
          <path d="M48.5 52 L51 54.6 L56 49.4" stroke={p.badgeColor} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        )}
        {p.key === 'marketing' && (
          <path d="M48 53 L55 48.5 V55.5 L48 53 Z" fill={p.badgeColor} />
        )}
        {p.key === 'content' && (
          <path d="M48.5 55.5 L55.5 48.5 M53 48.5 H55.5 V51" stroke={p.badgeColor} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        )}
        {p.key === 'designer' && (
          <g fill={p.badgeColor}>
            <circle cx="50" cy="50" r="1.5" />
            <circle cx="54.2" cy="50" r="1.5" />
            <circle cx="50" cy="54.2" r="1.5" />
            <circle cx="54.2" cy="54.2" r="1.5" />
          </g>
        )}
        {p.key === 'video' && (
          <path d="M50 48.5 L56 52 L50 55.5 Z" fill={p.badgeColor} />
        )}
        {p.key === 'sales' && (
          <path d="M47.8 55 L50.8 52 L52.8 53.5 L56.2 49" stroke={p.badgeColor} strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
        )}
        {p.key === 'hunter' && (
          <g stroke={p.badgeColor} strokeWidth="1.7" fill="none">
            <circle cx="52" cy="52" r="3.6" />
            <circle cx="52" cy="52" r="1" fill={p.badgeColor} />
          </g>
        )}
        {p.key === 'cskh' && (
          <path d="M48.5 50.5 C48.5 49 50 48.2 51.2 49.3 L52 50 L52.8 49.3 C54 48.2 55.5 49 55.5 50.5 C55.5 52.5 52 55.3 52 55.3 C52 55.3 48.5 52.5 48.5 50.5 Z" fill={p.badgeColor} />
        )}
        {p.key === 'custom' && (
          <circle cx="52" cy="52" r="2.6" fill={p.badgeColor} />
        )}
      </svg>

      {status && (
        <span
          className={`ai-avatar-status ${status}`}
          title={status === 'active' ? 'Đang hoạt động' : 'Tạm dừng'}
        />
      )}
    </span>
  );
}
