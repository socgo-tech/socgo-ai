import { config } from '../config.js';
import { getPool } from '../db/pgClient.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { mergeCsvUnique, scrapeWebsiteContacts } from './websiteEnricher.js';
import { autoSyncBusinessRowsToEmail } from './directoryEmailSync.js';

export type BatchEnrichScope = 'all_pending' | 'newest_only';

export interface BatchEnrichStatus {
  running: boolean;
  stopping: boolean;
  province: string;
  scope: BatchEnrichScope;
  concurrency: number;
  timeout_ms: number;
  started_at: string | null;
  finished_at: string | null;
  processed: number;
  found_email: number;
  found_phone: number;
  found_social: number;
  no_data: number;
  errors: number;
  rate_per_min: number;
  eta_minutes: number | null;
  last_item: string;
  overview: {
    total_with_website: number;
    pending: number;
    newest_pending: number;
    last_enriched_at: string | null;
    enriched: number;
    no_data: number;
    error: number;
    with_email: number;
    with_phone: number;
  };
}

interface PendingRow {
  id: string;
  business_name: string;
  website: string;
  phone: string;
  email: string;
  facebook_url: string;
  zalo_url: string;
  instagram_url: string;
  tiktok_url: string;
  youtube_url: string;
}

const state = {
  running: false,
  stopping: false,
  province: '',
  scope: 'all_pending' as BatchEnrichScope,
  since_at: null as string | null,
  concurrency: 16,
  timeout_ms: 10_000,
  started_at: null as string | null,
  finished_at: null as string | null,
  started_ms: 0,
  processed: 0,
  found_email: 0,
  found_phone: 0,
  found_social: 0,
  no_data: 0,
  errors: 0,
  last_item: '',
};

async function fetchLastEnrichedAt(): Promise<string | null> {
  const { rows } = await getPool().query<{ last_at: string | null }>(
    `SELECT MAX(enriched_at) AS last_at
       FROM public.business_directory
      WHERE company_id = $1`,
    [config.defaultCompanyId]
  );
  return rows[0]?.last_at || null;
}

async function fetchOverview(province = '', fixedSinceAt?: string | null): Promise<BatchEnrichStatus['overview']> {
  const lastEnrichedAt = fixedSinceAt !== undefined ? fixedSinceAt : await fetchLastEnrichedAt();
  const params: unknown[] = [config.defaultCompanyId];
  let provClause = '';
  if (province.trim()) {
    params.push(province.trim());
    provClause = `AND province = $${params.length}`;
  }
  let newestExpr = `COUNT(*) FILTER (WHERE COALESCE(TRIM(website), '') <> '' AND COALESCE(enrich_status, 'pending') = 'pending')`;
  if (lastEnrichedAt) {
    params.push(lastEnrichedAt);
    newestExpr = `COUNT(*) FILTER (WHERE COALESCE(TRIM(website), '') <> '' AND COALESCE(enrich_status, 'pending') = 'pending' AND created_at > $${params.length}::timestamptz)`;
  }

  const { rows } = await getPool().query<{
    total_with_website: string;
    pending: string;
    newest_pending: string;
    enriched: string;
    no_data: string;
    error: string;
    with_email: string;
    with_phone: string;
  }>(
    `SELECT
       COUNT(*) FILTER (WHERE COALESCE(TRIM(website), '') <> '') AS total_with_website,
       COUNT(*) FILTER (WHERE COALESCE(TRIM(website), '') <> '' AND COALESCE(enrich_status, 'pending') = 'pending') AS pending,
       ${newestExpr} AS newest_pending,
       COUNT(*) FILTER (WHERE enrich_status = 'enriched') AS enriched,
       COUNT(*) FILTER (WHERE enrich_status = 'no_data') AS no_data,
       COUNT(*) FILTER (WHERE enrich_status = 'error') AS error,
       COUNT(*) FILTER (WHERE COALESCE(TRIM(email), '') <> '') AS with_email,
       COUNT(*) FILTER (WHERE COALESCE(TRIM(phone), '') <> '') AS with_phone
     FROM public.business_directory
     WHERE company_id = $1 ${provClause}`,
    params
  );
  const r = rows[0];
  return {
    total_with_website: Number(r?.total_with_website || 0),
    pending: Number(r?.pending || 0),
    newest_pending: Number(r?.newest_pending || 0),
    last_enriched_at: lastEnrichedAt,
    enriched: Number(r?.enriched || 0),
    no_data: Number(r?.no_data || 0),
    error: Number(r?.error || 0),
    with_email: Number(r?.with_email || 0),
    with_phone: Number(r?.with_phone || 0),
  };
}

async function processSingleRow(row: PendingRow, timeoutMs: number): Promise<void> {
  try {
    const res = await scrapeWebsiteContacts(row.website, timeoutMs);
    const mergedPhone = mergeCsvUnique(row.phone, res.phone, 5);
    const mergedEmail = mergeCsvUnique(row.email, res.email, 5);
    const nextFb = row.facebook_url || res.facebook_url;
    const nextZalo = row.zalo_url || res.zalo_url;
    const nextIg = row.instagram_url || res.instagram_url;
    const nextTk = row.tiktok_url || res.tiktok_url;
    const nextYt = row.youtube_url || res.youtube_url;

    const gainedEmail = !row.email?.trim() && Boolean(mergedEmail);
    const gainedPhone = !row.phone?.trim() && Boolean(mergedPhone);
    const gainedSocial =
      (!row.facebook_url && Boolean(res.facebook_url)) ||
      (!row.zalo_url && Boolean(res.zalo_url)) ||
      (!row.tiktok_url && Boolean(res.tiktok_url)) ||
      (!row.instagram_url && Boolean(res.instagram_url)) ||
      (!row.youtube_url && Boolean(res.youtube_url));

    const nextStatus = res.found_any ? 'enriched' : res.pages_scanned > 0 ? 'no_data' : 'error';

    await getPool().query(
      `UPDATE public.business_directory
          SET phone = $2,
              email = $3,
              facebook_url = $4,
              zalo_url = $5,
              instagram_url = $6,
              tiktok_url = $7,
              youtube_url = $8,
              enrich_status = $9,
              enriched_at = now(),
              updated_at = now()
        WHERE id = $1`,
      [row.id, mergedPhone, mergedEmail, nextFb, nextZalo, nextIg, nextTk, nextYt, nextStatus]
    );

    state.processed += 1;
    if (gainedEmail) {
      state.found_email += 1;
      void getPool()
        .query<{
          business_name: string;
          industry: string | null;
          category: string | null;
          province: string | null;
          address: string | null;
          phone: string | null;
          email: string | null;
        }>(
          `SELECT business_name, industry, category, province, address, phone, email
             FROM public.business_directory WHERE id = $1`,
          [row.id]
        )
        .then((r) => (r.rows[0] ? autoSyncBusinessRowsToEmail([r.rows[0]]) : 0))
        .catch(() => {});
    }
    if (gainedPhone) state.found_phone += 1;
    if (gainedSocial) state.found_social += 1;
    if (nextStatus === 'no_data') state.no_data += 1;
    if (nextStatus === 'error') state.errors += 1;
    state.last_item = row.business_name.slice(0, 60);
  } catch {
    state.processed += 1;
    state.errors += 1;
    await getPool()
      .query(
        `UPDATE public.business_directory
            SET enrich_status = 'error', enriched_at = now(), updated_at = now()
          WHERE id = $1`,
        [row.id]
      )
      .catch(() => {});
  }
}

async function runBatchLoop(): Promise<void> {
  const chunkSize = Math.max(40, state.concurrency * 4);
  try {
    while (!state.stopping) {
      const params: unknown[] = [config.defaultCompanyId, chunkSize];
      let provClause = '';
      if (state.province.trim()) {
        params.push(state.province.trim());
        provClause = `AND province = $${params.length}`;
      }
      let sinceClause = '';
      if (state.scope === 'newest_only' && state.since_at) {
        params.push(state.since_at);
        sinceClause = `AND created_at > $${params.length}::timestamptz`;
      }

      const { rows } = await getPool().query<PendingRow>(
        `SELECT id, business_name, website, phone, email,
                facebook_url, zalo_url, instagram_url, tiktok_url, youtube_url
           FROM public.business_directory
          WHERE company_id = $1
            AND COALESCE(TRIM(website), '') <> ''
            AND COALESCE(enrich_status, 'pending') = 'pending'
            ${provClause}
            ${sinceClause}
          ORDER BY created_at DESC, (CASE WHEN COALESCE(TRIM(email), '') = '' THEN 0 ELSE 1 END), id DESC
          LIMIT $2`,
        params
      );

      if (rows.length === 0) break;

      // Worker pool with bounded concurrency
      let cursor = 0;
      const workers = Array.from({ length: Math.min(state.concurrency, rows.length) }, async () => {
        while (!state.stopping) {
          const idx = cursor++;
          if (idx >= rows.length) break;
          await processSingleRow(rows[idx], state.timeout_ms);
        }
      });
      await Promise.all(workers);
    }
  } catch (err) {
    logWarn('Batch website enricher gặp lỗi', { err: String(err) });
  } finally {
    state.running = false;
    state.stopping = false;
    state.finished_at = new Date().toISOString();
    logInfo('Batch website enricher đã dừng/hoàn tất', {
      processed: state.processed,
      found_email: state.found_email,
      found_phone: state.found_phone,
      errors: state.errors,
    });
  }
}

export const batchEnricher = {
  async getStatus(provinceOverride?: string): Promise<BatchEnrichStatus> {
    const prov = provinceOverride !== undefined ? provinceOverride : state.province;
    const overview = await fetchOverview(prov, state.running ? state.since_at : undefined);
    const elapsedMin = state.started_ms > 0 ? Math.max(0.05, (Date.now() - state.started_ms) / 60_000) : 0;
    const ratePerMin = state.processed > 0 ? Math.round(state.processed / elapsedMin) : 0;
    const remaining = state.scope === 'newest_only' ? overview.newest_pending : overview.pending;
    const etaMin = state.running && ratePerMin > 0 ? Math.ceil(remaining / ratePerMin) : null;

    return {
      running: state.running,
      stopping: state.stopping,
      province: state.province,
      scope: state.scope,
      concurrency: state.concurrency,
      timeout_ms: state.timeout_ms,
      started_at: state.started_at,
      finished_at: state.finished_at,
      processed: state.processed,
      found_email: state.found_email,
      found_phone: state.found_phone,
      found_social: state.found_social,
      no_data: state.no_data,
      errors: state.errors,
      rate_per_min: ratePerMin,
      eta_minutes: etaMin,
      last_item: state.last_item,
      overview,
    };
  },

  async start(
    opts: { province?: string; concurrency?: number; timeout_ms?: number; scope?: BatchEnrichScope } = {}
  ): Promise<BatchEnrichStatus> {
    if (state.running) {
      return this.getStatus();
    }
    const lastEnrichedAt = await fetchLastEnrichedAt();
    state.running = true;
    state.stopping = false;
    state.province = (opts.province || '').trim();
    state.scope = opts.scope === 'newest_only' ? 'newest_only' : 'all_pending';
    state.since_at = state.scope === 'newest_only' ? lastEnrichedAt : null;
    state.concurrency = Math.max(4, Math.min(25, Number(opts.concurrency) || 16));
    state.timeout_ms = Math.max(4_000, Math.min(15_000, Number(opts.timeout_ms) || 10_000));
    state.started_at = new Date().toISOString();
    state.finished_at = null;
    state.started_ms = Date.now();
    state.processed = 0;
    state.found_email = 0;
    state.found_phone = 0;
    state.found_social = 0;
    state.no_data = 0;
    state.errors = 0;
    state.last_item = '';

    logInfo('Bắt đầu Đợt 1 Quét Website hàng loạt (Danh bạ Đối Tác)', {
      province: state.province || 'ALL',
      concurrency: state.concurrency,
      timeout_ms: state.timeout_ms,
    });
    void runBatchLoop();
    return this.getStatus();
  },

  async stop(): Promise<BatchEnrichStatus> {
    if (state.running) {
      state.stopping = true;
    }
    return this.getStatus();
  },
};
