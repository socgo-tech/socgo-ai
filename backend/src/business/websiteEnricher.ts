import type { WebsiteEnrichResult } from './types.js';

const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:127.0) Gecko/20100101 Firefox/127.0',
];

const JUNK_EMAIL_DOMAINS = [
  'example.com',
  'domain.com',
  'email.com',
  'yourmail.com',
  'addresshere.com',
  'sentry.io',
  'sentry-next.wixpress.com',
  'wixpress.com',
  'w3.org',
  'schema.org',
  'wordpress.org',
  'gravatar.com',
  'googleapis.com',
];

const JUNK_EMAIL_EXT = /\.(png|jpe?g|gif|svg|webp|ico|css|js|woff2?|ttf|eot|pdf|zip)$/i;

function normalizeUrl(raw: string): string {
  const s = (raw || '').trim();
  if (!s || s === '#' || s === '---') return '';
  if (/^https?:\/\//i.test(s)) return s;
  return `https://${s}`;
}

export function cleanVnPhone(raw: string): string {
  const digits = String(raw || '').replace(/[^\d+]/g, '');
  if (!digits) return '';
  let p = digits;
  if (p.startsWith('+84')) p = '0' + p.slice(3);
  else if (p.startsWith('84') && p.length >= 11 && p.length <= 12) p = '0' + p.slice(2);
  if (/^(0[35789]\d{8}|02\d{8,9}|1[89]00\d{4,6})$/.test(p)) return p;
  return '';
}

export function mergeCsvUnique(oldVal: string, newVal: string, limit = 5): string {
  const combined = [...String(oldVal || '').split(/[,;\n]+/), ...String(newVal || '').split(/[,;\n]+/)];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of combined) {
    const clean = item.trim().replace(/^[,.;-]+|[,.;-]+$/g, '');
    if (!clean || clean === '---' || clean === '—') continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
      if (out.length >= limit) break;
    }
  }
  return out.join(', ');
}

async function fetchHtml(url: string, timeoutMs: number): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const ua = USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': ua,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.7,en;q=0.5',
      },
    });
    if (!res.ok) return '';
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (ct && !ct.includes('text/') && !ct.includes('html') && !ct.includes('xml')) return '';
    const text = await res.text();
    // Cap at 600KB so regex extraction stays fast
    return text.length > 600_000 ? text.slice(0, 600_000) : text;
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

function extractContactsFromHtml(
  html: string,
  acc: {
    phones: Set<string>;
    emails: Set<string>;
    facebook: string;
    zalo: string;
    instagram: string;
    tiktok: string;
    youtube: string;
  }
) {
  if (!html) return;

  // 1. tel: links
  for (const m of html.matchAll(/href\s*=\s*["']tel:([^"']+)["']/gi)) {
    const p = cleanVnPhone(m[1]);
    if (p) acc.phones.add(p);
  }

  // 2. mailto: links
  for (const m of html.matchAll(/href\s*=\s*["']mailto:([^"'?]+)/gi)) {
    const email = decodeURIComponent(m[1]).replace(/^email:\s*/i, '').trim().toLowerCase();
    if (isValidEmail(email)) acc.emails.add(email);
  }

  // 3. Social URLs
  if (!acc.facebook) {
    for (const m of html.matchAll(/https?:\/\/(?:www\.|m\.)?(?:facebook\.com|fb\.com)\/[a-zA-Z0-9._\-/?=&]+/gi)) {
      const u = m[0].replace(/["')>.,;]+$/, '');
      if (!/\/(sharer|share\.php|plugins|tr\?|dialog|policy|privacy|help)/i.test(u) && u.length > 22) {
        acc.facebook = u;
        break;
      }
    }
  }
  if (!acc.zalo) {
    for (const m of html.matchAll(/https?:\/\/(?:oa\.)?zalo\.me\/[a-zA-Z0-9._\-]+/gi)) {
      const u = m[0].replace(/["')>.,;]+$/, '');
      if (u.length > 16) {
        acc.zalo = u;
        break;
      }
    }
  }
  if (!acc.instagram) {
    for (const m of html.matchAll(/https?:\/\/(?:www\.)?instagram\.com\/[a-zA-Z0-9._\-]+/gi)) {
      const u = m[0].replace(/["')>.,;]+$/, '');
      if (!/\/(p|reel|explore|accounts)\b/i.test(u)) {
        acc.instagram = u;
        break;
      }
    }
  }
  if (!acc.tiktok) {
    for (const m of html.matchAll(/https?:\/\/(?:www\.)?tiktok\.com\/@[a-zA-Z0-9._\-]+/gi)) {
      acc.tiktok = m[0].replace(/["')>.,;]+$/, '');
      break;
    }
  }
  if (!acc.youtube) {
    for (const m of html.matchAll(/https?:\/\/(?:www\.)?youtube\.com\/(?:@|channel\/|c\/|user\/)[a-zA-Z0-9._\-]+/gi)) {
      acc.youtube = m[0].replace(/["')>.,;]+$/, '');
      break;
    }
  }

  // Strip scripts & styles for cleaner text extraction
  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ');

  // 4. Emails in visible text
  for (const m of stripped.matchAll(/[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,10}/g)) {
    const email = m[0].trim().toLowerCase();
    if (isValidEmail(email)) acc.emails.add(email);
  }

  // 5. Vietnamese phone numbers in visible text
  for (const m of stripped.matchAll(/(?:\+84|84|0)(?:3|5|7|8|9|2\d)(?:[\s.\-]?\d){7,9}\b|\b1[89]00[\s.\-]?\d{4,6}\b/g)) {
    const p = cleanVnPhone(m[0]);
    if (p) acc.phones.add(p);
  }
}

function isValidEmail(email: string): boolean {
  if (!email || email.length > 100 || !email.includes('@')) return false;
  if (JUNK_EMAIL_EXT.test(email)) return false;
  const domain = email.split('@')[1] || '';
  if (!domain || !domain.includes('.')) return false;
  for (const junk of JUNK_EMAIL_DOMAINS) {
    if (domain === junk || domain.endsWith(`.${junk}`)) return false;
  }
  return true;
}

/**
 * Quét chi tiết Website doanh nghiệp (trang chủ + /lien-he + /contact + fallback /gioi-thieu, /about)
 * dựa theo logic class_map_scraper.php::scrape_website_data()
 */
export async function scrapeWebsiteContacts(
  rawWebsite: string,
  totalBudgetMs = 10_000
): Promise<WebsiteEnrichResult> {
  const url = normalizeUrl(rawWebsite);
  if (!url || /google\.com|goo\.gl|maps\.app/i.test(url)) {
    return {
      phone: '',
      email: '',
      facebook_url: '',
      zalo_url: '',
      instagram_url: '',
      tiktok_url: '',
      youtube_url: '',
      pages_scanned: 0,
      found_any: false,
    };
  }

  // Nếu cột website thực chất là link mạng xã hội -> tách sang đúng cột MXH luôn, không tốn 10s tải
  const lowerUrl = url.toLowerCase();
  if (/(facebook\.com|fb\.com|fb\.me)\//i.test(lowerUrl)) {
    return { phone: '', email: '', facebook_url: url, zalo_url: '', instagram_url: '', tiktok_url: '', youtube_url: '', pages_scanned: 0, found_any: true };
  }
  if (/zalo\.me\//i.test(lowerUrl)) {
    return { phone: '', email: '', facebook_url: '', zalo_url: url, instagram_url: '', tiktok_url: '', youtube_url: '', pages_scanned: 0, found_any: true };
  }
  if (/tiktok\.com\//i.test(lowerUrl)) {
    return { phone: '', email: '', facebook_url: '', zalo_url: '', instagram_url: '', tiktok_url: url, youtube_url: '', pages_scanned: 0, found_any: true };
  }
  if (/instagram\.com\//i.test(lowerUrl)) {
    return { phone: '', email: '', facebook_url: '', zalo_url: '', instagram_url: url, tiktok_url: '', youtube_url: '', pages_scanned: 0, found_any: true };
  }
  if (/(youtube\.com|youtu\.be)\//i.test(lowerUrl)) {
    return { phone: '', email: '', facebook_url: '', zalo_url: '', instagram_url: '', tiktok_url: '', youtube_url: url, pages_scanned: 0, found_any: true };
  }

  let origin = '';
  try {
    origin = new URL(url).origin;
  } catch {
    return {
      phone: '',
      email: '',
      facebook_url: '',
      zalo_url: '',
      instagram_url: '',
      tiktok_url: '',
      youtube_url: '',
      pages_scanned: 0,
      found_any: false,
    };
  }

  const acc = {
    phones: new Set<string>(),
    emails: new Set<string>(),
    facebook: '',
    zalo: '',
    instagram: '',
    tiktok: '',
    youtube: '',
  };

  const deadline = Date.now() + Math.max(3_000, Math.min(20_000, totalBudgetMs));

  // Phase 1: Trang chủ + /lien-he + /contact song song (tối đa ~6.5s)
  const p1Timeout = Math.max(2_500, Math.min(6_500, deadline - Date.now()));
  const priorityUrls = Array.from(new Set([url, `${origin}/lien-he`, `${origin}/contact`]));
  const phase1 = await Promise.all(priorityUrls.map((u) => fetchHtml(u, p1Timeout)));
  let pagesScanned = 0;
  for (const html of phase1) {
    if (!html) continue;
    pagesScanned++;
    extractContactsFromHtml(html, acc);
  }

  // Phase 2: Chỉ quét thêm trang phụ nếu vẫn thiếu email/SĐT, trang chủ sống, và còn đủ quỹ thời gian trong 10s
  const remainingMs = deadline - Date.now();
  if (pagesScanned > 0 && (acc.phones.size === 0 || acc.emails.size === 0) && remainingMs >= 2_200) {
    const fallbackUrls = [`${origin}/gioi-thieu`, `${origin}/about`];
    const phase2 = await Promise.all(fallbackUrls.map((u) => fetchHtml(u, remainingMs)));
    for (const html of phase2) {
      if (!html) continue;
      pagesScanned++;
      extractContactsFromHtml(html, acc);
    }
  }

  const phone = Array.from(acc.phones).slice(0, 4).join(', ');
  const email = Array.from(acc.emails).slice(0, 4).join(', ');
  const found_any = Boolean(phone || email || acc.facebook || acc.zalo || acc.instagram || acc.tiktok || acc.youtube);

  return {
    phone,
    email,
    facebook_url: acc.facebook,
    zalo_url: acc.zalo,
    instagram_url: acc.instagram,
    tiktok_url: acc.tiktok,
    youtube_url: acc.youtube,
    pages_scanned: pagesScanned,
    found_any,
  };
}
