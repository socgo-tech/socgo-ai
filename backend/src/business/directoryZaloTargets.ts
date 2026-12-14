import { config } from '../config.js';
import { getPool } from '../db/pgClient.js';
import { normalizeViText } from '../utils/orchestration.js';
import { zaloRepo } from '../zalo/zaloRepo.js';
import {
  classifyIndustryGroup,
  detectProvinceFromText,
  normalizeProvinceAndRegion,
  type IndustryGroup,
  type VietnamRegion,
} from './directoryEmailSync.js';

export interface DirectoryZaloTarget {
  phone: string;
  name: string;
  company: string;
  industry_group: IndustryGroup;
  raw_industry: string;
  province: string;
  region: VietnamRegion;
  has_zalo_url: boolean;
}

export interface DirectoryPhoneFacets {
  total_businesses_with_mobile: number;
  by_industry: { name: string; count: number }[];
  by_province: { name: string; region: VietnamRegion; count: number }[];
  by_region: { name: VietnamRegion; count: number }[];
}

export interface DirectoryPhoneQuery {
  industry?: string;
  province?: string;
  region?: string;
  search?: string;
  limit?: number;
  excludeFriends?: boolean;
  excludeRecentDays?: number;
}

/**
 * Tách và chuẩn hóa SĐT di động Việt Nam (10 số, đầu 03/05/07/08/09) dùng cho Zalo.
 * Tự động loại số máy bàn (02x), tổng đài (1800/1900) và số không hợp lệ.
 */
export function extractCleanVnMobilePhones(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const out = new Set<string>();
  for (const m of String(raw).matchAll(/(?<![\d])(?:\+?84|0)(?:[\s.\-()]?\d){9}(?![\d])/g)) {
    let d = m[0].replace(/\D/g, '');
    if (d.startsWith('84') && d.length === 11) d = '0' + d.slice(2);
    if (/^0[35789]\d{8}$/.test(d)) {
      out.add(d);
    }
  }
  return Array.from(out);
}

// SQL regex lọc sơ bộ dòng có ít nhất 1 SĐT di động VN (03/05/07/08/09 hoặc +84[35789])
const VN_MOBILE_SQL_RE = `(^|[^0-9])(0|\\+?84)[35789]([0-9 .\\-()]{8,13})`;

let facetsCache: { at: number; data: DirectoryPhoneFacets } | null = null;
const FACETS_TTL_MS = 60_000;

export async function getDirectoryPhoneFacets(forceRefresh = false): Promise<DirectoryPhoneFacets> {
  if (!forceRefresh && facetsCache && Date.now() - facetsCache.at < FACETS_TTL_MS) {
    return facetsCache.data;
  }

  const pool = getPool();
  const res = await pool.query<{
    industry: string | null;
    category: string | null;
    province: string | null;
    cnt: string;
  }>(
    `SELECT COALESCE(industry, '') AS industry,
            COALESCE(category, '') AS category,
            COALESCE(province, '') AS province,
            COUNT(*)::text AS cnt
       FROM public.business_directory
      WHERE company_id = $1
        AND phone IS NOT NULL
        AND btrim(phone) <> ''
        AND phone ~ $2
      GROUP BY COALESCE(industry, ''), COALESCE(category, ''), COALESCE(province, '')`,
    [config.defaultCompanyId, VN_MOBILE_SQL_RE]
  );

  let total = 0;
  const indMap = new Map<string, number>();
  const provMap = new Map<string, { region: VietnamRegion; count: number }>();
  const regMap = new Map<VietnamRegion, number>();

  for (const r of res.rows) {
    const count = Number(r.cnt) || 0;
    if (count <= 0) continue;
    total += count;
    const indGroup = classifyIndustryGroup(r.industry, r.category, '');
    const { province, region } = normalizeProvinceAndRegion(r.province, '');
    indMap.set(indGroup, (indMap.get(indGroup) || 0) + count);
    const prevP = provMap.get(province);
    provMap.set(province, { region, count: (prevP?.count || 0) + count });
    regMap.set(region, (regMap.get(region) || 0) + count);
  }

  const data: DirectoryPhoneFacets = {
    total_businesses_with_mobile: total,
    by_industry: Array.from(indMap.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count),
    by_province: Array.from(provMap.entries())
      .map(([name, v]) => ({ name, region: v.region, count: v.count }))
      .sort((a, b) => b.count - a.count),
    by_region: Array.from(regMap.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count),
  };

  facetsCache = { at: Date.now(), data };
  return data;
}

export async function queryDirectoryPhoneTargets(
  query: DirectoryPhoneQuery = {}
): Promise<{ total_matched: number; targets: DirectoryZaloTarget[] }> {
  const pool = getPool();
  const indFilter = normalizeViText(query.industry || '').trim();
  const provFilter = normalizeViText(query.province || '').trim();
  const regFilter = normalizeViText(query.region || '').trim();
  const searchFilter = normalizeViText(query.search || '').trim();
  // limit === 0 nghĩa là "Lấy tất cả" (tối đa 10.000 SĐT/chiến dịch để chạy dần mỗi ngày cho tới khi xong)
  const MAX_CAMPAIGN_TARGETS = 10_000;
  const takeAll = query.limit === 0;
  const limit = takeAll
    ? MAX_CAMPAIGN_TARGETS
    : query.limit && query.limit > 0
    ? Math.min(MAX_CAMPAIGN_TARGETS, Math.floor(query.limit))
    : 30;

  // Đẩy điều kiện tỉnh / từ khóa xuống SQL khi có để truy vấn nhanh ngay cả với kho >1 triệu đối tác
  const params: unknown[] = [config.defaultCompanyId, VN_MOBILE_SQL_RE];
  const whereExtra: string[] = [];

  const rawProvInput = (query.province || '').trim();
  const detectedProv = rawProvInput ? detectProvinceFromText(rawProvInput) : null;
  const effectiveProvince =
    detectedProv?.province ||
    (rawProvInput && rawProvInput.length <= 40 && !/[.\n]/.test(rawProvInput) ? rawProvInput : '');

  if (effectiveProvince) {
    const shortProv = effectiveProvince.replace(/^TP\.\s*/i, '').trim();
    params.push(`%${shortProv}%`);
    whereExtra.push(`(province ILIKE $${params.length} OR address ILIKE $${params.length})`);
  }

  if (query.search && query.search.trim()) {
    params.push(`%${query.search.trim()}%`);
    whereExtra.push(
      `(business_name ILIKE $${params.length} OR industry ILIKE $${params.length} OR category ILIKE $${params.length} OR phone ILIKE $${params.length})`
    );
  }

  // Lấy dư một lô để lọc chính xác ngành/miền/chống trùng rồi cắt đúng limit
  const fetchLimit = takeAll
    ? 50_000
    : indFilter || regFilter
    ? Math.min(30_000, Math.max(5000, limit * 5))
    : Math.min(20_000, Math.max(500, limit * 3));
  params.push(fetchLimit);

  const sql = `
    SELECT business_name, industry, category, province, address, phone, zalo_url
      FROM public.business_directory
     WHERE company_id = $1
       AND phone IS NOT NULL
       AND btrim(phone) <> ''
       AND phone ~ $2
       ${whereExtra.length > 0 ? `AND ${whereExtra.join(' AND ')}` : ''}
     ORDER BY (CASE WHEN COALESCE(btrim(zalo_url), '') <> '' THEN 0 ELSE 1 END), updated_at DESC
     LIMIT $${params.length}
  `;

  const [dirRes, accounts, friends] = await Promise.all([
    pool.query<{
      business_name: string;
      industry: string | null;
      category: string | null;
      province: string | null;
      address: string | null;
      phone: string | null;
      zalo_url: string | null;
    }>(sql, params),
    zaloRepo.listAccounts().catch(() => []),
    query.excludeFriends ? zaloRepo.listFriends().catch(() => []) : Promise.resolve([]),
  ]);

  const blockedPhones = new Set<string>();
  for (const a of accounts) {
    for (const p of extractCleanVnMobilePhones(a.phone)) blockedPhones.add(p);
  }
  if (query.excludeFriends) {
    for (const f of friends) {
      for (const p of extractCleanVnMobilePhones(f.phone_number)) blockedPhones.add(p);
    }
  }

  const recentDays = Number(query.excludeRecentDays || 0);
  if (recentDays > 0) {
    const recentRes = await pool
      .query<{ recipient_phone: string }>(
        `SELECT DISTINCT recipient_phone
           FROM public.zalo_campaign_logs
          WHERE company_id = $1
            AND recipient_phone IS NOT NULL
            AND btrim(recipient_phone) <> ''
            AND sent_at >= now() - ($2::int * interval '1 day')`,
        [config.defaultCompanyId, recentDays]
      )
      .catch(() => ({ rows: [] as { recipient_phone: string }[] }));
    for (const r of recentRes.rows) {
      for (const p of extractCleanVnMobilePhones(r.recipient_phone)) blockedPhones.add(p);
    }
  }

  const seen = new Set<string>();
  const matched: DirectoryZaloTarget[] = [];
  const normProvTarget = effectiveProvince ? normalizeViText(effectiveProvince) : '';

  for (const r of dirRes.rows) {
    const phones = extractCleanVnMobilePhones(r.phone);
    if (phones.length === 0) continue;

    const industryGroup = classifyIndustryGroup(r.industry, r.category, r.business_name);
    const { province, region } = normalizeProvinceAndRegion(r.province, r.address);
    const rawIndustry = (r.industry || r.category || '').trim();

    if (indFilter) {
      const g = normalizeViText(industryGroup);
      const raw = normalizeViText(rawIndustry);
      if (!g.includes(indFilter) && !indFilter.includes(g) && !raw.includes(indFilter)) continue;
    }
    if (provFilter) {
      const p = normalizeViText(province);
      if (p !== normProvTarget && !p.includes(provFilter) && !provFilter.includes(p)) continue;
    }
    if (regFilter) {
      if (!normalizeViText(region).includes(regFilter)) continue;
    }
    if (searchFilter) {
      const hay = normalizeViText(`${r.business_name} ${rawIndustry} ${industryGroup} ${province} ${phones.join(' ')}`);
      if (!hay.includes(searchFilter)) continue;
    }

    const company = (r.business_name || '').trim();
    const hasZaloUrl = Boolean(r.zalo_url && r.zalo_url.trim());
    // Lấy 1 SĐT di động đại diện sạch nhất cho mỗi đối tác để tránh spam cùng 1 công ty
    const cleanPhone = phones.find((p) => !blockedPhones.has(p) && !seen.has(p));
    if (!cleanPhone) continue;
    seen.add(cleanPhone);

    matched.push({
      phone: cleanPhone,
      name: company || cleanPhone,
      company,
      industry_group: industryGroup,
      raw_industry: rawIndustry,
      province,
      region,
      has_zalo_url: hasZaloUrl,
    });
  }

  return {
    total_matched: matched.length,
    targets: matched.slice(0, limit),
  };
}
