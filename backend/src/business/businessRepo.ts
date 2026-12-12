import { pgDb, type PgClient } from '../db/pgClient.js';
import { config } from '../config.js';
import { AppError } from '../utils/errors.js';
import { crmRepo } from '../crm/crmRepo.js';
import { mergeCsvUnique, scrapeWebsiteContacts } from './websiteEnricher.js';
import type { BusinessEnrichStatus, BusinessRecord } from './types.js';

class BusinessRepository {
  private companyId = config.defaultCompanyId;

  private db(): PgClient {
    return pgDb;
  }

  private assertOk<T>(res: { data: T | null; error: { message: string } | null }, notFound?: string): T {
    if (res.error) throw new AppError(`Lỗi PostgreSQL Doanh nghiệp: ${res.error.message}`, 500, 'DB_ERROR');
    if (res.data === null) throw new AppError(notFound || 'Không tìm thấy thông tin doanh nghiệp.', 404, 'NOT_FOUND');
    return res.data;
  }

  async list(): Promise<BusinessRecord[]> {
    const res = await this.db()
      .from('business_directory')
      .select('*')
      .eq('company_id', this.companyId)
      .order('created_at', { ascending: false })
      .limit(1000);
    return this.assertOk<BusinessRecord[]>(res);
  }

  async getById(id: string): Promise<BusinessRecord> {
    const res = await this.db()
      .from('business_directory')
      .select('*')
      .eq('id', id)
      .eq('company_id', this.companyId)
      .maybeSingle();
    return this.assertOk<BusinessRecord>(res, 'Không tìm thấy doanh nghiệp.');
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
      throw new AppError('Vui lòng nhập tên doanh nghiệp.', 400, 'BAD_REQUEST');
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
    return this.assertOk<BusinessRecord>(res, 'Không tìm thấy doanh nghiệp cần cập nhật.');
  }

  async delete(id: string): Promise<void> {
    const res = await this.db()
      .from('business_directory')
      .delete()
      .eq('id', id)
      .eq('company_id', this.companyId);
    if (res.error) throw new AppError(res.error.message, 500, 'DB_ERROR');
  }

  async bulkDelete(ids: string[]): Promise<number> {
    if (!ids.length) return 0;
    const res = await this.db()
      .from('business_directory')
      .delete()
      .in('id', ids)
      .eq('company_id', this.companyId);
    if (res.error) throw new AppError(res.error.message, 500, 'DB_ERROR');
    return ids.length;
  }

  async enrichOne(id: string): Promise<{ record: BusinessRecord; found_any: boolean; pages_scanned: number }> {
    const existing = await this.getById(id);
    if (!existing.website?.trim()) {
      const updated = await this.update(id, {
        enrich_status: 'no_data',
        enriched_at: new Date().toISOString(),
        enrich_note: 'Doanh nghiệp chưa có đường dẫn Website để quét.',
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
            ? `Đã quét ${scraped.pages_scanned} trang và trích xuất thông tin liên hệ.`
            : `Đã quét ${scraped.pages_scanned} trang nhưng chưa tìm thấy thêm SĐT/Email/MXH.`;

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
        enrich_note: err instanceof Error ? err.message : 'Lỗi khi quét website.',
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
      category: biz.industry || biz.province || 'Doanh nghiệp',
      tags: ['Doanh nghiệp', biz.province].filter(Boolean),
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
