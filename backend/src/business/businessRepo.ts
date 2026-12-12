import { getPool, pgDb, type PgClient } from '../db/pgClient.js';
import { config } from '../config.js';
import { AppError } from '../utils/errors.js';
import { crmRepo } from '../crm/crmRepo.js';
import { mergeCsvUnique, scrapeWebsiteContacts } from './websiteEnricher.js';
import type { BusinessEnrichStatus, BusinessRecord } from './types.js';

export interface BusinessListQuery {
  page?: number;
  pageSize?: number;
  search?: string;
  province?: string;
  filter?: string;
}

export interface BusinessStats {
  total: number;
  withWebsite: number;
  withPhone: number;
  withEmail: number;
  imported: number;
}

export interface BusinessListResponse {
  items: BusinessRecord[];
  total: number;
  page: number;
  pageSize: number;
  stats: BusinessStats;
  provinces: [string, number][];
}

export interface BulkUpsertRow {
  source_crawl_id: number;
  place_id?: string;
  business_name: string;
  industry?: string;
  category?: string;
  address?: string;
  province?: string;
  district?: string;
  ward?: string;
  phone?: string;
  email?: string;
  website?: string;
  facebook_url?: string;
  zalo_url?: string;
  instagram_url?: string;
  tiktok_url?: string;
  youtube_url?: string;
  google_maps_url?: string;
  rating?: number;
  total_reviews?: number;
  source?: string;
}

export interface DeduplicatePreview {
  total_records: number;
  by_layer: {
    place_id: number;
    name_province_phone: number;
    name_domain: number;
  };
  estimated_removable: number;
}

export interface DeduplicateResult {
  before_total: number;
  after_total: number;
  removed_total: number;
  by_layer: {
    place_id: number;
    name_province_phone: number;
    name_domain: number;
  };
  duration_ms: number;
}

export interface DeduplicateStatus {
  running: boolean;
  stage: string;
  started_at: string | null;
  finished_at: string | null;
  error: string | null;
  result: DeduplicateResult | null;
}

const SHARED_DOMAINS_SQL = `'facebook.com','fb.com','m.facebook.com','shopee.vn','lazada.vn','tiki.vn','tiktok.com','instagram.com','youtube.com','youtu.be','zalo.me','oa.zalo.me','linktr.ee','sites.google.com','google.com','maps.google.com','wordpress.com','blogspot.com','wixsite.com'`;

class BusinessRepository {
  private companyId = config.defaultCompanyId;
  private metaCache: { at: number; stats: BusinessStats; provinces: [string, number][] } | null = null;
  private dedupStatus: DeduplicateStatus = {
    running: false,
    stage: 'idle',
    started_at: null,
    finished_at: null,
    error: null,
    result: null,
  };

  private db(): PgClient {
    return pgDb;
  }

  invalidateMetaCache() {
    this.metaCache = null;
  }

  private assertOk<T>(res: { data: T | null; error: { message: string } | null }, notFound?: string): T {
    if (res.error) throw new AppError(`Lỗi PostgreSQL Doanh nghiệp: ${res.error.message}`, 500, 'DB_ERROR');
    if (res.data === null) throw new AppError(notFound || 'Không tìm thấy thông tin đối tác.', 404, 'NOT_FOUND');
    return res.data;
  }

  private async getMeta(): Promise<{ stats: BusinessStats; provinces: [string, number][] }> {
    const now = Date.now();
    if (this.metaCache && now - this.metaCache.at < 60_000) {
      return { stats: this.metaCache.stats, provinces: this.metaCache.provinces };
    }
    const pool = getPool();
    const [statsRes, provRes] = await Promise.all([
      pool.query<{
        total: number;
        with_website: number;
        with_phone: number;
        with_email: number;
        imported: number;
      }>(
        `SELECT
           COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE website <> '')::int AS with_website,
           COUNT(*) FILTER (WHERE phone <> '')::int AS with_phone,
           COUNT(*) FILTER (WHERE email <> '')::int AS with_email,
           COUNT(*) FILTER (WHERE is_imported_to_crm = TRUE)::int AS imported
         FROM business_directory
         WHERE company_id = $1`,
        [this.companyId]
      ),
      pool.query<{ province: string; cnt: number }>(
        `SELECT province, COUNT(*)::int AS cnt
         FROM business_directory
         WHERE company_id = $1 AND province <> ''
         GROUP BY province
         ORDER BY cnt DESC
         LIMIT 100`,
        [this.companyId]
      ),
    ]);

    const row = statsRes.rows[0];
    const stats: BusinessStats = {
      total: row?.total ?? 0,
      withWebsite: row?.with_website ?? 0,
      withPhone: row?.with_phone ?? 0,
      withEmail: row?.with_email ?? 0,
      imported: row?.imported ?? 0,
    };
    const provinces: [string, number][] = provRes.rows.map((r) => [r.province, r.cnt]);
    this.metaCache = { at: now, stats, provinces };
    return { stats, provinces };
  }

  async listPaginated(query: BusinessListQuery = {}): Promise<BusinessListResponse> {
    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(5000, Math.max(10, Number(query.pageSize) || 20));
    const offset = (page - 1) * pageSize;
    const search = (query.search || '').trim();
    const province = (query.province || '').trim();
    const filter = (query.filter || '').trim();

    const whereParts: string[] = ['company_id = $1'];
    const params: unknown[] = [this.companyId];
    let pIdx = 2;

    if (province) {
      whereParts.push(`province = $${pIdx++}`);
      params.push(province);
    }
    if (filter === 'has_website') whereParts.push(`website <> ''`);
    else if (filter === 'has_phone') whereParts.push(`phone <> ''`);
    else if (filter === 'has_email') whereParts.push(`email <> ''`);
    else if (filter === 'enriched') whereParts.push(`enrich_status = 'enriched'`);
    else if (filter === 'pending') whereParts.push(`enrich_status = 'pending'`);
    else if (filter === 'imported') whereParts.push(`is_imported_to_crm = TRUE`);
    else if (filter === 'not_imported') whereParts.push(`is_imported_to_crm = FALSE`);

    if (search) {
      const like = `%${search}%`;
      whereParts.push(
        `(business_name ILIKE $${pIdx} OR phone ILIKE $${pIdx} OR email ILIKE $${pIdx} OR website ILIKE $${pIdx} OR address ILIKE $${pIdx})`
      );
      params.push(like);
      pIdx++;
    }

    const whereSql = whereParts.join(' AND ');
    const pool = getPool();
    const hasFilter = Boolean(province || filter || search);

    const [meta, itemsRes, countRes] = await Promise.all([
      this.getMeta(),
      pool.query<BusinessRecord>(
        `SELECT *
         FROM business_directory
         WHERE ${whereSql}
         ORDER BY created_at DESC, id DESC
         LIMIT $${pIdx} OFFSET $${pIdx + 1}`,
        [...params, pageSize, offset]
      ),
      hasFilter
        ? pool.query<{ total: number }>(
            `SELECT COUNT(*)::int AS total FROM business_directory WHERE ${whereSql}`,
            params
          )
        : Promise.resolve(null),
    ]);

    const total = hasFilter ? (countRes?.rows[0]?.total ?? 0) : meta.stats.total;
    return {
      items: itemsRes.rows,
      total,
      page,
      pageSize,
      stats: meta.stats,
      provinces: meta.provinces,
    };
  }

  async bulkUpsert(rows: BulkUpsertRow[]): Promise<{ received: number; inserted: number }> {
    if (!rows.length) return { received: 0, inserted: 0 };
    const pool = getPool();

    const sourceIds: number[] = [];
    const placeIds: string[] = [];
    const names: string[] = [];
    const industries: string[] = [];
    const categories: string[] = [];
    const addresses: string[] = [];
    const provinces: string[] = [];
    const districts: string[] = [];
    const wards: string[] = [];
    const phones: string[] = [];
    const emails: string[] = [];
    const websites: string[] = [];
    const fbs: string[] = [];
    const zalos: string[] = [];
    const igs: string[] = [];
    const tiktoks: string[] = [];
    const yts: string[] = [];
    const maps: string[] = [];
    const ratings: number[] = [];
    const reviews: number[] = [];
    const sources: string[] = [];

    for (const r of rows) {
      if (!r || !r.business_name || !Number.isFinite(Number(r.source_crawl_id))) continue;
      sourceIds.push(Number(r.source_crawl_id));
      placeIds.push(String(r.place_id || ''));
      names.push(String(r.business_name).slice(0, 500));
      industries.push(String(r.industry || '').slice(0, 200));
      categories.push(String(r.category || '').slice(0, 200));
      addresses.push(String(r.address || '').slice(0, 1000));
      provinces.push(String(r.province || '').slice(0, 120));
      districts.push(String(r.district || '').slice(0, 120));
      wards.push(String(r.ward || '').slice(0, 120));
      phones.push(String(r.phone || '').slice(0, 200));
      emails.push(String(r.email || '').slice(0, 300));
      websites.push(String(r.website || '').slice(0, 1000));
      fbs.push(String(r.facebook_url || '').slice(0, 1000));
      zalos.push(String(r.zalo_url || '').slice(0, 500));
      igs.push(String(r.instagram_url || '').slice(0, 500));
      tiktoks.push(String(r.tiktok_url || '').slice(0, 500));
      yts.push(String(r.youtube_url || '').slice(0, 500));
      maps.push(String(r.google_maps_url || '').slice(0, 2000));
      const rat = Number(r.rating);
      ratings.push(Number.isFinite(rat) ? Math.min(5, Math.max(0, rat)) : 0);
      const rev = parseInt(String(r.total_reviews || 0), 10);
      reviews.push(Number.isFinite(rev) && rev >= 0 ? rev : 0);
      sources.push(String(r.source || 'googlemap').slice(0, 80));
    }

    if (sourceIds.length === 0) return { received: rows.length, inserted: 0 };

    const res = await pool.query(
      `INSERT INTO business_directory (
         company_id, source_crawl_id, place_id, business_name, industry, category,
         address, province, district, ward, phone, email, website,
         facebook_url, zalo_url, instagram_url, tiktok_url, youtube_url,
         google_maps_url, rating, total_reviews, source
       )
       SELECT
         $1::uuid, *
       FROM UNNEST(
         $2::bigint[], $3::text[], $4::text[], $5::text[], $6::text[],
         $7::text[], $8::text[], $9::text[], $10::text[], $11::text[], $12::text[], $13::text[],
         $14::text[], $15::text[], $16::text[], $17::text[], $18::text[],
         $19::text[], $20::numeric[], $21::int[], $22::text[]
       )
       ON CONFLICT (source_crawl_id) DO NOTHING`,
      [
        this.companyId,
        sourceIds,
        placeIds,
        names,
        industries,
        categories,
        addresses,
        provinces,
        districts,
        wards,
        phones,
        emails,
        websites,
        fbs,
        zalos,
        igs,
        tiktoks,
        yts,
        maps,
        ratings,
        reviews,
        sources,
      ]
    );

    this.invalidateMetaCache();
    return { received: rows.length, inserted: res.rowCount ?? 0 };
  }

  async getById(id: string): Promise<BusinessRecord> {
    const res = await this.db()
      .from('business_directory')
      .select('*')
      .eq('id', id)
      .eq('company_id', this.companyId)
      .maybeSingle();
    return this.assertOk<BusinessRecord>(res, 'Không tìm thấy đối tác.');
  }

  async create(input: {
    business_name: string;
    industry?: string;
    category?: string;
    address?: string;
    province?: string;
    phone?: string;
    email?: string;
    website?: string;
    facebook_url?: string;
    zalo_url?: string;
    instagram_url?: string;
    tiktok_url?: string;
    google_maps_url?: string;
    source?: string;
  }): Promise<BusinessRecord> {
    if (!input.business_name?.trim()) {
      throw new AppError('Vui lòng nhập tên đối tác.', 400, 'BAD_REQUEST');
    }
    const res = await this.db()
      .from('business_directory')
      .insert({
        company_id: this.companyId,
        business_name: input.business_name.trim(),
        industry: (input.industry || '').trim(),
        category: (input.category || '').trim(),
        address: (input.address || '').trim(),
        province: (input.province || '').trim(),
        phone: (input.phone || '').trim(),
        email: (input.email || '').trim(),
        website: (input.website || '').trim(),
        facebook_url: (input.facebook_url || '').trim(),
        zalo_url: (input.zalo_url || '').trim(),
        instagram_url: (input.instagram_url || '').trim(),
        tiktok_url: (input.tiktok_url || '').trim(),
        google_maps_url: (input.google_maps_url || '').trim(),
        source: (input.source || 'manual').trim(),
      })
      .select('*')
      .single();
    this.invalidateMetaCache();
    return this.assertOk<BusinessRecord>(res);
  }

  async update(
    id: string,
    patch: Partial<{
      business_name: string;
      industry: string;
      category: string;
      address: string;
      province: string;
      phone: string;
      email: string;
      website: string;
      facebook_url: string;
      zalo_url: string;
      instagram_url: string;
      tiktok_url: string;
      youtube_url: string;
      google_maps_url: string;
      enrich_status: BusinessEnrichStatus;
      enriched_at: string | null;
      enrich_note: string;
      is_imported_to_crm: boolean;
      imported_crm_id: string | null;
    }>
  ): Promise<BusinessRecord> {
    const res = await this.db()
      .from('business_directory')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('company_id', this.companyId)
      .select('*')
      .single();
    this.invalidateMetaCache();
    return this.assertOk<BusinessRecord>(res, 'Không tìm thấy đối tác cần cập nhật.');
  }

  async delete(id: string): Promise<void> {
    const res = await this.db()
      .from('business_directory')
      .delete()
      .eq('id', id)
      .eq('company_id', this.companyId);
    if (res.error) throw new AppError(res.error.message, 500, 'DB_ERROR');
    this.invalidateMetaCache();
  }

  async bulkDelete(ids: string[]): Promise<number> {
    if (!ids.length) return 0;
    const res = await this.db()
      .from('business_directory')
      .delete()
      .in('id', ids)
      .eq('company_id', this.companyId);
    if (res.error) throw new AppError(res.error.message, 500, 'DB_ERROR');
    this.invalidateMetaCache();
    return ids.length;
  }

  async enrichOne(id: string): Promise<{ record: BusinessRecord; found_any: boolean; pages_scanned: number }> {
    const existing = await this.getById(id);
    if (!existing.website?.trim()) {
      const updated = await this.update(id, {
        enrich_status: 'no_data',
        enriched_at: new Date().toISOString(),
        enrich_note: 'Đối tác chưa có đường dẫn Website để cập nhật.',
      });
      return { record: updated, found_any: false, pages_scanned: 0 };
    }

    try {
      const scraped = await scrapeWebsiteContacts(existing.website);
      const nextPhone = mergeCsvUnique(existing.phone, scraped.phone, 5);
      const nextEmail = mergeCsvUnique(existing.email, scraped.email, 5);
      const nextFb = existing.facebook_url || scraped.facebook_url;
      const nextZalo = existing.zalo_url || scraped.zalo_url;
      const nextIg = existing.instagram_url || scraped.instagram_url;
      const nextTiktok = existing.tiktok_url || scraped.tiktok_url;
      const nextYt = existing.youtube_url || scraped.youtube_url;

      const status: BusinessEnrichStatus =
        scraped.pages_scanned === 0 ? 'error' : scraped.found_any ? 'enriched' : 'no_data';

      const note =
        scraped.pages_scanned === 0
          ? 'Không truy cập được website (timeout hoặc bị chặn).'
          : scraped.found_any
            ? `Đã kiểm tra ${scraped.pages_scanned} trang và cập nhật thông tin liên hệ.`
            : `Đã kiểm tra ${scraped.pages_scanned} trang nhưng chưa tìm thấy thêm SĐT/Email/MXH.`;

      const updated = await this.update(id, {
        phone: nextPhone,
        email: nextEmail,
        facebook_url: nextFb,
        zalo_url: nextZalo,
        instagram_url: nextIg,
        tiktok_url: nextTiktok,
        youtube_url: nextYt,
        enrich_status: status,
        enriched_at: new Date().toISOString(),
        enrich_note: note,
      });

      return { record: updated, found_any: scraped.found_any, pages_scanned: scraped.pages_scanned };
    } catch (err) {
      const updated = await this.update(id, {
        enrich_status: 'error',
        enriched_at: new Date().toISOString(),
        enrich_note: err instanceof Error ? err.message : 'Lỗi khi kiểm tra website.',
      });
      return { record: updated, found_any: false, pages_scanned: 0 };
    }
  }

  async importToCrm(id: string): Promise<{ record: BusinessRecord; crm_customer_id: string }> {
    const biz = await this.getById(id);
    if (biz.is_imported_to_crm && biz.imported_crm_id) {
      return { record: biz, crm_customer_id: biz.imported_crm_id };
    }
    const primaryPhone = (biz.phone || '').split(',')[0]?.trim() || '';
    const primaryEmail = (biz.email || '').split(',')[0]?.trim() || '';
    const notesParts = [
      biz.address ? `Địa chỉ: ${biz.address}` : '',
      biz.website ? `Website: ${biz.website}` : '',
      biz.zalo_url ? `Zalo: ${biz.zalo_url}` : '',
      biz.facebook_url ? `Facebook: ${biz.facebook_url}` : '',
      biz.instagram_url ? `Instagram: ${biz.instagram_url}` : '',
      biz.tiktok_url ? `TikTok: ${biz.tiktok_url}` : '',
      biz.google_maps_url ? `Google Maps: ${biz.google_maps_url}` : '',
    ].filter(Boolean);

    const customer = await crmRepo.createCustomer({
      full_name: biz.business_name,
      company_name: biz.business_name,
      phone: primaryPhone,
      email: primaryEmail,
      customer_type: 'enterprise',
      source_channel: 'manual',
      stage_number: 1,
      social_url: biz.facebook_url || biz.zalo_url || biz.website || '',
      category: biz.industry || biz.province || 'Đối tác',
      tags: ['Đối tác', biz.province].filter(Boolean),
      notes: notesParts.join('\n'),
    });

    const updated = await this.update(id, {
      is_imported_to_crm: true,
      imported_crm_id: customer.id,
    });
    return { record: updated, crm_customer_id: customer.id };
  }

  async previewDeduplicate(): Promise<DeduplicatePreview> {
    const pool = getPool();
    const [totalRes, l1Res, l2Res, l3Res] = await Promise.all([
      pool.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM business_directory WHERE company_id = $1`,
        [this.companyId]
      ),
      pool.query<{ dups: number }>(
        `SELECT COALESCE(SUM(cnt - 1), 0)::int AS dups
         FROM (
           SELECT place_id, COUNT(*) AS cnt
           FROM business_directory
           WHERE company_id = $1 AND place_id <> ''
           GROUP BY place_id
           HAVING COUNT(*) > 1
         ) t`,
        [this.companyId]
      ),
      pool.query<{ dups: number }>(
        `SELECT COALESCE(SUM(cnt - 1), 0)::int AS dups
         FROM (
           SELECT
             lower(trim(business_name)) AS nm,
             lower(trim(province)) AS pv,
             regexp_replace(split_part(phone, ',', 1), '[^0-9]', '', 'g') AS ph,
             COUNT(*) AS cnt
           FROM business_directory
           WHERE company_id = $1
             AND business_name <> ''
             AND length(regexp_replace(split_part(phone, ',', 1), '[^0-9]', '', 'g')) >= 8
           GROUP BY 1, 2, 3
           HAVING COUNT(*) > 1
         ) t`,
        [this.companyId]
      ),
      pool.query<{ dups: number }>(
        `SELECT COALESCE(SUM(cnt - 1), 0)::int AS dups
         FROM (
           SELECT
             lower(trim(business_name)) AS nm,
             lower(regexp_replace(regexp_replace(trim(website), '^https?://(www\\.)?', '', 'i'), '[/?#].*$', '')) AS dom,
             COUNT(*) AS cnt
           FROM business_directory
           WHERE company_id = $1
             AND business_name <> ''
             AND website <> ''
             AND lower(regexp_replace(regexp_replace(trim(website), '^https?://(www\\.)?', '', 'i'), '[/?#].*$', '')) NOT IN (${SHARED_DOMAINS_SQL})
             AND position('.' IN lower(regexp_replace(regexp_replace(trim(website), '^https?://(www\\.)?', '', 'i'), '[/?#].*$', ''))) > 1
           GROUP BY 1, 2
           HAVING COUNT(*) > 1
         ) t`,
        [this.companyId]
      ),
    ]);

    const place_id = l1Res.rows[0]?.dups ?? 0;
    const name_province_phone = l2Res.rows[0]?.dups ?? 0;
    const name_domain = l3Res.rows[0]?.dups ?? 0;

    return {
      total_records: totalRes.rows[0]?.cnt ?? 0,
      by_layer: { place_id, name_province_phone, name_domain },
      // Layers can overlap slightly; actual total removed is computed sequentially on run
      estimated_removable: Math.max(place_id, name_province_phone, name_domain) + Math.min(place_id, name_province_phone) > 0
        ? Math.min(totalRes.rows[0]?.cnt ?? 0, place_id + name_province_phone + name_domain)
        : 0,
    };
  }

  private async runDeduplicateLayer(keyExpr: string, whereCond: string): Promise<number> {
    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL statement_timeout = '300s'`);
      const res = await client.query(
        `WITH ranked AS (
           SELECT
             id,
             ${keyExpr} AS grp_key,
             ROW_NUMBER() OVER (
               PARTITION BY ${keyExpr}
               ORDER BY
                 is_imported_to_crm DESC,
                 (enrich_status = 'enriched') DESC,
                 (email <> '') DESC,
                 (website <> '') DESC,
                 (phone <> '') DESC,
                 (facebook_url <> '') DESC,
                 source_crawl_id ASC NULLS LAST,
                 created_at ASC
             ) AS rn
           FROM business_directory
           WHERE company_id = $1 AND ${whereCond}
         ),
         dups AS (
           SELECT grp_key FROM ranked WHERE rn > 1 GROUP BY grp_key
         ),
         keepers AS (
           SELECT r.id AS keep_id, r.grp_key
           FROM ranked r
           JOIN dups d ON d.grp_key = r.grp_key
           WHERE r.rn = 1
         ),
         agg AS (
           SELECT
             k.keep_id,
             MAX(NULLIF(b.phone, '')) FILTER (WHERE r.rn > 1) AS extra_phone,
             MAX(NULLIF(b.email, '')) FILTER (WHERE r.rn > 1) AS extra_email,
             MAX(NULLIF(b.website, '')) FILTER (WHERE r.rn > 1) AS extra_website,
             MAX(NULLIF(b.facebook_url, '')) FILTER (WHERE r.rn > 1) AS extra_fb,
             MAX(NULLIF(b.zalo_url, '')) FILTER (WHERE r.rn > 1) AS extra_zalo,
             MAX(NULLIF(b.instagram_url, '')) FILTER (WHERE r.rn > 1) AS extra_ig,
             MAX(NULLIF(b.tiktok_url, '')) FILTER (WHERE r.rn > 1) AS extra_tt,
             MAX(NULLIF(b.youtube_url, '')) FILTER (WHERE r.rn > 1) AS extra_yt,
             MAX(NULLIF(b.address, '')) FILTER (WHERE r.rn > 1) AS extra_addr,
             MAX(NULLIF(b.province, '')) FILTER (WHERE r.rn > 1) AS extra_prov,
             MAX(NULLIF(b.google_maps_url, '')) FILTER (WHERE r.rn > 1) AS extra_map,
             BOOL_OR(b.is_imported_to_crm) AS any_crm
           FROM ranked r
           JOIN keepers k ON k.grp_key = r.grp_key
           JOIN business_directory b ON b.id = r.id
           GROUP BY k.keep_id
         ),
         merged AS (
           UPDATE business_directory t
           SET
             phone = CASE WHEN t.phone = '' THEN COALESCE(a.extra_phone, '') ELSE t.phone END,
             email = CASE WHEN t.email = '' THEN COALESCE(a.extra_email, '') ELSE t.email END,
             website = CASE WHEN t.website = '' THEN COALESCE(a.extra_website, '') ELSE t.website END,
             facebook_url = CASE WHEN t.facebook_url = '' THEN COALESCE(a.extra_fb, '') ELSE t.facebook_url END,
             zalo_url = CASE WHEN t.zalo_url = '' THEN COALESCE(a.extra_zalo, '') ELSE t.zalo_url END,
             instagram_url = CASE WHEN t.instagram_url = '' THEN COALESCE(a.extra_ig, '') ELSE t.instagram_url END,
             tiktok_url = CASE WHEN t.tiktok_url = '' THEN COALESCE(a.extra_tt, '') ELSE t.tiktok_url END,
             youtube_url = CASE WHEN t.youtube_url = '' THEN COALESCE(a.extra_yt, '') ELSE t.youtube_url END,
             address = CASE WHEN t.address = '' THEN COALESCE(a.extra_addr, '') ELSE t.address END,
             province = CASE WHEN t.province = '' THEN COALESCE(a.extra_prov, '') ELSE t.province END,
             google_maps_url = CASE WHEN t.google_maps_url = '' THEN COALESCE(a.extra_map, '') ELSE t.google_maps_url END,
             is_imported_to_crm = t.is_imported_to_crm OR COALESCE(a.any_crm, FALSE),
             updated_at = NOW()
           FROM agg a
           WHERE t.id = a.keep_id
           RETURNING t.id
         )
         DELETE FROM business_directory
         WHERE id IN (SELECT id FROM ranked WHERE rn > 1)`,
        [this.companyId]
      );
      await client.query('COMMIT');
      return res.rowCount ?? 0;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  getDeduplicateStatus(): DeduplicateStatus {
    return { ...this.dedupStatus };
  }

  startDeduplicateAsync(): DeduplicateStatus {
    if (this.dedupStatus.running) {
      return this.getDeduplicateStatus();
    }
    this.dedupStatus = {
      running: true,
      stage: 'Đang chuẩn bị tối ưu index PostgreSQL...',
      started_at: new Date().toISOString(),
      finished_at: null,
      error: null,
      result: null,
    };
    void this.runDeduplicate()
      .then((res) => {
        this.dedupStatus = {
          running: false,
          stage: 'Hoàn tất',
          started_at: this.dedupStatus.started_at,
          finished_at: new Date().toISOString(),
          error: null,
          result: res,
        };
      })
      .catch((err) => {
        this.dedupStatus = {
          running: false,
          stage: 'Lỗi',
          started_at: this.dedupStatus.started_at,
          finished_at: new Date().toISOString(),
          error: err instanceof Error ? err.message : String(err),
          result: null,
        };
      });
    return this.getDeduplicateStatus();
  }

  async runDeduplicate(): Promise<DeduplicateResult> {
    const t0 = Date.now();
    const pool = getPool();
    const beforeRes = await pool.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM business_directory WHERE company_id = $1`,
      [this.companyId]
    );
    const before_total = beforeRes.rows[0]?.cnt ?? 0;

    // Temporarily drop heavy GIN trigram indexes so 1M+ DELETE runs in seconds instead of minutes
    this.dedupStatus.stage = 'Tạm gỡ index tìm kiếm để tăng tốc gộp 10x...';
    await pool.query(`
      DROP INDEX IF EXISTS idx_biz_dir_name_trgm;
      DROP INDEX IF EXISTS idx_biz_dir_phone_trgm;
      DROP INDEX IF EXISTS idx_biz_dir_addr_trgm;
    `);

    let place_id = 0;
    let name_province_phone = 0;
    let name_domain = 0;

    try {
      // Layer 1: exact place_id
      this.dedupStatus.stage = 'Lớp 1/3: Đang gộp trùng địa điểm Google Maps (place_id)...';
      place_id = await this.runDeduplicateLayer(`place_id`, `place_id <> ''`);

      // Layer 2: normalized (business_name + province + primary phone >= 8 digits)
      this.dedupStatus.stage = 'Lớp 2/3: Đang gộp trùng Tên + Tỉnh/Thành + SĐT...';
      name_province_phone = await this.runDeduplicateLayer(
        `lower(trim(business_name)) || '|' || lower(trim(province)) || '|' || regexp_replace(split_part(phone, ',', 1), '[^0-9]', '', 'g')`,
        `business_name <> '' AND length(regexp_replace(split_part(phone, ',', 1), '[^0-9]', '', 'g')) >= 8`
      );

      // Layer 3: normalized (business_name + clean non-shared website domain)
      this.dedupStatus.stage = 'Lớp 3/3: Đang gộp trùng Tên + Tên miền Website...';
      const domainExpr = `lower(regexp_replace(regexp_replace(trim(website), '^https?://(www\\.)?', '', 'i'), '[/?#].*$', ''))`;
      name_domain = await this.runDeduplicateLayer(
        `lower(trim(business_name)) || '|' || ${domainExpr}`,
        `business_name <> '' AND website <> '' AND ${domainExpr} NOT IN (${SHARED_DOMAINS_SQL}) AND position('.' IN ${domainExpr}) > 1`
      );
    } finally {
      // Always rebuild GIN trigram indexes on the cleaned table
      this.dedupStatus.stage = 'Đang tạo lại index tìm kiếm trên dữ liệu sạch...';
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_biz_dir_name_trgm ON business_directory USING GIN (business_name gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS idx_biz_dir_phone_trgm ON business_directory USING GIN (phone gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS idx_biz_dir_addr_trgm ON business_directory USING GIN (address gin_trgm_ops);
      `);
    }

    const afterRes = await pool.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM business_directory WHERE company_id = $1`,
      [this.companyId]
    );
    const after_total = afterRes.rows[0]?.cnt ?? 0;
    this.invalidateMetaCache();

    return {
      before_total,
      after_total,
      removed_total: Math.max(0, before_total - after_total),
      by_layer: { place_id, name_province_phone, name_domain },
      duration_ms: Date.now() - t0,
    };
  }
}

export const businessRepo = new BusinessRepository();
