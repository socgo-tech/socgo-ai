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

class BusinessRepository {
  private companyId = config.defaultCompanyId;
  private metaCache: { at: number; stats: BusinessStats; provinces: [string, number][] } | null = null;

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
}

export const businessRepo = new BusinessRepository();
