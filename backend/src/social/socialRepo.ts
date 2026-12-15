import crypto from 'node:crypto';
import { getPool, pgDb, type PgClient } from '../db/pgClient.js';
import { config } from '../config.js';
import { AppError } from '../utils/errors.js';
import { decryptSessionData, encryptSessionData } from '../zalo/crypto.js';
import {
  computeExpiryWarnings,
  computeFacebookCapabilities,
  DEFAULT_META_GRAPH_API_VERSION,
  normalizeFacebookPageUrl,
  normalizeGraphApiVersion,
  redactToken,
} from './facebookGraphClient.js';
import type {
  FacebookConnectionStatus,
  PublicSocialAccount,
  SocialAccount,
  SocialAuditLog,
  SocialBrandProfile,
  SocialPlatform,
  SocialPost,
  SocialPublishAttempt,
  SocialTarget,
} from './types.js';

export function sanitizeSocialAccount(acc: SocialAccount): PublicSocialAccount {
  const { encrypted_credentials, ...rest } = acc;
  const hasCreds = Boolean(encrypted_credentials);
  let hasSavedAppSecret = Boolean(
    (process.env.META_APP_SECRET || '').trim() ||
      (process.env.META_APP_ACCESS_TOKEN || '').trim(),
  );
  if (!hasSavedAppSecret && encrypted_credentials) {
    try {
      const raw = decryptSessionData(encrypted_credentials);
      if (raw) {
        const parsed = JSON.parse(raw) as { app_secret?: string };
        if (parsed.app_secret && parsed.app_secret.trim()) {
          hasSavedAppSecret = true;
        }
      }
    } catch {
      // ignore
    }
  }
  const connStatus: FacebookConnectionStatus =
    rest.connection_status ||
    (hasCreds && rest.status === 'active'
      ? 'CONNECTED'
      : hasCreds && rest.status === 'needs_auth'
        ? 'TOKEN_INVALID'
        : 'DISCONNECTED');

  const vFlags = (rest.verification_flags || {}) as {
    is_valid?: boolean | null;
    debug_token_checked?: boolean;
    token_never_expires?: boolean;
    scopes_verified?: boolean;
    profile_id?: string;
    granular_scopes?: Array<{ scope: string; target_ids?: string[] }>;
  };
  const scopesVerified = Boolean(vFlags.scopes_verified ?? vFlags.debug_token_checked);

  const safeAccount: PublicSocialAccount = {
    ...rest,
    connection_status: connStatus,
    graph_api_version: rest.graph_api_version || DEFAULT_META_GRAPH_API_VERSION,
    timezone: rest.timezone || 'Asia/Ho_Chi_Minh',
    auto_publish_enabled: rest.auto_publish_enabled ?? false,
    require_approval: rest.require_approval ?? true,
    granted_scopes: Array.isArray(rest.granted_scopes) ? rest.granted_scopes : [],
    last_error_message: redactToken(rest.last_error_message || ''),
    has_credentials: hasCreds,
    has_app_secret: hasSavedAppSecret,
  };

  if (rest.platform === 'facebook') {
    safeAccount.capabilities = computeFacebookCapabilities(
      safeAccount.granted_scopes,
      connStatus,
      scopesVerified,
      {
        pageId: safeAccount.platform_account_id,
        granularScopes: vFlags.granular_scopes,
      },
    );
    safeAccount.expiry_warnings = computeExpiryWarnings({
      token_expires_at: safeAccount.token_expires_at,
      data_access_expires_at: safeAccount.data_access_expires_at,
      connection_status: connStatus,
      is_valid: vFlags.is_valid ?? null,
    });
  }

  return safeAccount;
}

class SocialRepository {
  private companyId = config.defaultCompanyId;

  private db(): PgClient {
    return pgDb;
  }

  private assertOk<T>(
    res: { data: T | null; error: { message: string } | null },
    notFound?: string,
  ): T {
    if (res.error)
      throw new AppError(`Lỗi PostgreSQL Social: ${res.error.message}`, 500, 'DB_ERROR');
    if (res.data === null)
      throw new AppError(notFound || 'Không tìm thấy dữ liệu Mạng xã hội.', 404, 'NOT_FOUND');
    return res.data;
  }

  async listAccounts(platform?: SocialPlatform): Promise<SocialAccount[]> {
    let q = this.db()
      .from('social_accounts')
      .select('*')
      .eq('company_id', this.companyId)
      .order('created_at', { ascending: false });
    if (platform) q = q.eq('platform', platform);
    const res = await q;
    return this.assertOk<SocialAccount[]>(res);
  }

  /**
   * Find an existing Facebook Page channel by explicit account_id, platform_account_id,
   * or normalized profile_url so connecting Meta API upgrades the existing channel
   * without creating duplicates.
   */
  async findExistingFacebookPageForUpgrade(params: {
    accountId?: string;
    pageId?: string;
    pageUrl?: string;
  }): Promise<SocialAccount | null> {
    const accounts = await this.listAccounts('facebook');
    if (params.accountId) {
      const byId = accounts.find((a) => a.id === params.accountId);
      if (byId) return byId;
    }
    const cleanPageId = String(params.pageId || '').trim();
    if (cleanPageId) {
      const byPageId = accounts.find((a) => a.platform_account_id === cleanPageId);
      if (byPageId) return byPageId;
    }
    const normUrl = normalizeFacebookPageUrl(params.pageUrl);
    if (normUrl) {
      const byUrl = accounts.find(
        (a) => normalizeFacebookPageUrl(a.profile_url) === normUrl,
      );
      if (byUrl) return byUrl;
    }
    return null;
  }

  async createAccount(data: {
    platform: SocialPlatform;
    account_type: SocialAccount['account_type'];
    name: string;
    handle?: string;
    profile_url?: string;
    platform_account_id?: string;
    avatar?: string | null;
    followers_count?: number;
    connection_mode?: SocialAccount['connection_mode'];
    connection_status?: FacebookConnectionStatus;
    meta_app_id?: string;
    graph_api_version?: string;
    timezone?: string;
    auto_publish_enabled?: boolean;
    require_approval?: boolean;
    granted_scopes?: string[];
    token_type?: string;
    token_expires_at?: string | null;
    data_access_expires_at?: string | null;
    last_verified_at?: string | null;
    verification_flags?: Record<string, unknown>;
    access_token?: string;
    app_secret?: string;
    daily_post_limit?: number;
    notes?: string;
  }): Promise<SocialAccount> {
    const encrypted = data.access_token?.trim()
      ? encryptSessionData(
          JSON.stringify({
            token: data.access_token.trim(),
            ...(data.app_secret?.trim() ? { app_secret: data.app_secret.trim() } : {}),
          }),
        )
      : null;
    const isFb = data.platform === 'facebook';
    const connStatus: FacebookConnectionStatus =
      data.connection_status ||
      (encrypted ? 'CONNECTED' : 'DISCONNECTED');

    const res = await this.db()
      .from('social_accounts')
      .insert({
        company_id: this.companyId,
        platform: data.platform,
        account_type: data.account_type,
        name: data.name.trim(),
        handle: (data.handle || '').trim(),
        profile_url: (data.profile_url || '').trim(),
        platform_account_id: (data.platform_account_id || '').trim(),
        avatar: data.avatar ?? null,
        followers_count: data.followers_count ?? 0,
        connection_mode: data.connection_mode || (encrypted ? 'api_token' : 'manual'),
        encrypted_credentials: encrypted,
        status: encrypted ? 'active' : isFb ? 'disconnected' : 'active',
        connection_status: connStatus,
        meta_app_id: (data.meta_app_id || '').trim(),
        graph_api_version: normalizeGraphApiVersion(data.graph_api_version),
        timezone: (data.timezone || 'Asia/Ho_Chi_Minh').trim(),
        auto_publish_enabled: data.auto_publish_enabled ?? false,
        require_approval: data.require_approval ?? true,
        granted_scopes: data.granted_scopes ?? [],
        token_type: data.token_type ?? '',
        token_expires_at: data.token_expires_at ?? null,
        data_access_expires_at: data.data_access_expires_at ?? null,
        last_verified_at: data.last_verified_at ?? null,
        verification_flags: data.verification_flags ?? {},
        enabled: true,
        daily_post_limit: data.daily_post_limit ?? (isFb ? 3 : 5),
        notes: (data.notes || '').trim(),
      })
      .select('*')
      .single();
    return this.assertOk<SocialAccount>(res);
  }

  async updateAccount(
    id: string,
    patch: Partial<SocialAccount> & {
      access_token?: string;
      app_secret?: string;
      clear_credentials?: boolean;
    },
  ): Promise<SocialAccount> {
    const { access_token, app_secret, clear_credentials, ...rest } = patch;
    const finalPatch: Record<string, unknown> = {
      ...rest,
      updated_at: new Date().toISOString(),
    };
    if (typeof finalPatch.last_error_message === 'string') {
      finalPatch.last_error_message = redactToken(finalPatch.last_error_message);
    }
    if (clear_credentials) {
      finalPatch.encrypted_credentials = null;
      finalPatch.connection_mode = 'manual';
      finalPatch.connection_status = 'DISCONNECTED';
      finalPatch.status = 'disconnected';
      finalPatch.granted_scopes = [];
      finalPatch.token_type = '';
      finalPatch.token_expires_at = null;
      finalPatch.data_access_expires_at = null;
      finalPatch.verification_flags = {};
    } else if ((access_token && access_token.trim()) || (app_secret && app_secret.trim())) {
      let existingToken = '';
      let existingSecret = '';
      try {
        const cur = await this.getAccount(id);
        const raw = decryptSessionData(cur.encrypted_credentials);
        if (raw) {
          const parsed = JSON.parse(raw) as { token?: string; app_secret?: string };
          existingToken = parsed.token || '';
          existingSecret = parsed.app_secret || '';
        }
      } catch {
        // ignore
      }
      const nextToken = access_token?.trim() || existingToken;
      const nextSecret = app_secret?.trim() || existingSecret;
      if (nextToken) {
        finalPatch.encrypted_credentials = encryptSessionData(
          JSON.stringify({
            token: nextToken,
            ...(nextSecret ? { app_secret: nextSecret } : {}),
          }),
        );
        finalPatch.connection_mode = 'api_token';
      }
    }
    const res = await this.db()
      .from('social_accounts')
      .update(finalPatch)
      .eq('id', id)
      .select('*')
      .single();
    return this.assertOk<SocialAccount>(res, 'Không tìm thấy kênh/tài khoản.');
  }

  async deleteAccount(id: string): Promise<void> {
    const res = await this.db().from('social_accounts').delete().eq('id', id);
    if (res.error) throw new AppError(res.error.message, 500, 'DB_ERROR');
  }

  async listTargets(platform?: SocialPlatform): Promise<SocialTarget[]> {
    let q = this.db()
      .from('social_targets')
      .select('*')
      .eq('company_id', this.companyId)
      .order('members_count', { ascending: false })
      .order('created_at', { ascending: false });
    if (platform) q = q.eq('platform', platform);
    const res = await q;
    return this.assertOk<SocialTarget[]>(res);
  }

  async createTarget(data: {
    platform: SocialPlatform;
    account_id?: string | null;
    target_type: SocialTarget['target_type'];
    name: string;
    external_id?: string;
    target_url?: string;
    members_count?: number;
    post_permission?: SocialTarget['post_permission'];
    notes?: string;
  }): Promise<SocialTarget> {
    const res = await this.db()
      .from('social_targets')
      .insert({
        company_id: this.companyId,
        account_id: data.account_id || null,
        platform: data.platform,
        target_type: data.target_type,
        name: data.name.trim(),
        external_id: (data.external_id || '').trim(),
        target_url: (data.target_url || '').trim(),
        members_count: data.members_count ?? 0,
        post_permission: data.post_permission || 'confirm',
        notes: (data.notes || '').trim(),
      })
      .select('*')
      .single();
    return this.assertOk<SocialTarget>(res);
  }

  async updateTarget(id: string, patch: Partial<SocialTarget>): Promise<SocialTarget> {
    const res = await this.db()
      .from('social_targets')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .single();
    return this.assertOk<SocialTarget>(res);
  }

  async deleteTarget(id: string): Promise<void> {
    const res = await this.db().from('social_targets').delete().eq('id', id);
    if (res.error) throw new AppError(res.error.message, 500, 'DB_ERROR');
  }

  async listPosts(platform?: SocialPlatform): Promise<SocialPost[]> {
    let q = this.db()
      .from('social_posts')
      .select('*')
      .eq('company_id', this.companyId)
      .order('created_at', { ascending: false });
    if (platform) q = q.eq('platform', platform);
    const [res, accounts] = await Promise.all([q, this.listAccounts()]);
    const posts = this.assertOk<SocialPost[]>(res);
    const accMap = new Map(accounts.map((a) => [a.id, a.name]));
    return posts.map((p) => ({
      ...p,
      account_name: p.account_id ? accMap.get(p.account_id) || undefined : undefined,
    }));
  }

  async createPost(data: {
    platform: SocialPlatform;
    account_id?: string | null;
    target_ids?: string[];
    content_type: SocialPost['content_type'];
    title: string;
    caption: string;
    hashtags?: string[];
    media_urls?: string[];
    privacy?: SocialPost['privacy'];
    scheduled_at?: string | null;
    status: SocialPost['status'];
    approval_id?: string | null;
    source_task_id?: string | null;
    created_by?: string;
    idempotency_key?: string | null;
  }): Promise<SocialPost> {
    const existing = await this.listPosts();
    const code = `MXH-${String(existing.length + 1).padStart(3, '0')}`;
    const res = await this.db()
      .from('social_posts')
      .insert({
        company_id: this.companyId,
        code,
        platform: data.platform,
        account_id: data.account_id || null,
        target_ids: data.target_ids || [],
        content_type: data.content_type,
        title: data.title.trim(),
        caption: data.caption,
        hashtags: data.hashtags || [],
        media_urls: data.media_urls || [],
        privacy: data.privacy || 'public',
        scheduled_at: data.scheduled_at || null,
        status: data.status,
        approval_id: data.approval_id || null,
        source_task_id: data.source_task_id || null,
        idempotency_key: data.idempotency_key || null,
        content_version: 1,
        created_by: data.created_by || 'director',
      })
      .select('*')
      .single();
    return this.assertOk<SocialPost>(res);
  }

  async upsertSyncedFacebookPost(params: {
    accountId: string;
    externalId: string;
    message: string;
    createdTime: string;
    permalinkUrl: string;
    mediaUrls: string[];
    likesCount: number;
    commentsCount: number;
    sharesCount: number;
  }): Promise<{ action: 'inserted' | 'updated'; post: SocialPost }> {
    const existingRes = await this.db()
      .from('social_posts')
      .select('*')
      .eq('company_id', this.companyId)
      .eq('account_id', params.accountId)
      .eq('external_id', params.externalId)
      .maybeSingle();

    if (existingRes.data) {
      const existing = existingRes.data as SocialPost;
      const updated = await this.updatePost(existing.id, {
        published_url: params.permalinkUrl || existing.published_url,
        permalink_url: params.permalinkUrl || existing.permalink_url,
        likes_count: params.likesCount,
        comments_count: params.commentsCount,
        shares_count: params.sharesCount,
        visibility_verified: true,
      });
      return { action: 'updated', post: updated };
    }

    const titleLine =
      (params.message || '').split('\n').find((l) => l.trim())?.slice(0, 80) ||
      `Bài Facebook ${params.externalId.slice(-8)}`;
    const allPosts = await this.listPosts();
    const code = `FB-${String(allPosts.length + 1).padStart(3, '0')}`;
    const res = await this.db()
      .from('social_posts')
      .insert({
        company_id: this.companyId,
        code,
        platform: 'facebook',
        account_id: params.accountId,
        target_ids: [],
        content_type: 'post',
        title: titleLine,
        caption: params.message || '',
        hashtags: [],
        media_urls: params.mediaUrls,
        privacy: 'public',
        scheduled_at: null,
        published_at: params.createdTime,
        published_url: params.permalinkUrl,
        permalink_url: params.permalinkUrl,
        visibility_verified: true,
        external_id: params.externalId,
        is_synced_from_facebook: true,
        status: 'published',
        likes_count: params.likesCount,
        comments_count: params.commentsCount,
        shares_count: params.sharesCount,
        created_by: 'facebook_sync',
      })
      .select('*')
      .single();
    return { action: 'inserted', post: this.assertOk<SocialPost>(res) };
  }

  /**
   * Atomic PostgreSQL job lock to guarantee at most one worker publishes a post.
   * Only acquires lock when status is in allowedStatuses AND no active lock (<10 min) exists.
   */
  async acquirePublishLock(
    postId: string,
    allowedStatuses: SocialPost['status'][] = ['scheduled', 'approved'],
  ): Promise<{ acquired: boolean; lockToken: string | null; post: SocialPost | null }> {
    const lockToken = crypto.randomUUID();
    const pool = getPool();
    const sql = `
      UPDATE public.social_posts
         SET status = 'publishing',
             publish_lock_token = $1,
             publish_locked_at = now(),
             attempt_count = COALESCE(attempt_count, 0) + 1,
             error_msg = '',
             updated_at = now()
       WHERE id = $2
         AND company_id = $3
         AND status = ANY($4::text[])
         AND (publish_lock_token IS NULL OR publish_locked_at < now() - interval '10 minutes')
      RETURNING *
    `;
    const result = await pool.query<SocialPost>(sql, [
      lockToken,
      postId,
      this.companyId,
      allowedStatuses,
    ]);
    if (result.rows.length === 0) {
      return { acquired: false, lockToken: null, post: null };
    }
    return { acquired: true, lockToken, post: result.rows[0] };
  }

  async releasePublishLock(
    postId: string,
    lockToken: string,
    patch: Partial<SocialPost>,
  ): Promise<SocialPost | null> {
    const pool = getPool();
    const fields: string[] = [
      'publish_lock_token = NULL',
      'publish_locked_at = NULL',
      'updated_at = now()',
    ];
    const values: unknown[] = [postId, this.companyId, lockToken];
    let idx = 4;

    const allowedKeys: Array<keyof SocialPost> = [
      'status',
      'published_at',
      'published_url',
      'permalink_url',
      'visibility_verified',
      'external_id',
      'error_msg',
      'last_error_code',
      'last_error_subcode',
      'last_fbtrace_id',
    ];
    for (const key of allowedKeys) {
      if (patch[key] !== undefined) {
        const val =
          key === 'error_msg' && typeof patch[key] === 'string'
            ? redactToken(patch[key] as string)
            : patch[key];
        fields.push(`${String(key)} = $${idx}`);
        values.push(val);
        idx += 1;
      }
    }

    const sql = `
      UPDATE public.social_posts
         SET ${fields.join(', ')}
       WHERE id = $1
         AND company_id = $2
         AND publish_lock_token = $3
      RETURNING *
    `;
    const result = await pool.query<SocialPost>(sql, values);
    return result.rows[0] || null;
  }

  async recordPublishAttempt(data: {
    post_id: string;
    account_id?: string | null;
    attempt_no: number;
    status: SocialPublishAttempt['status'];
    request_summary?: Record<string, unknown>;
    response_post_id?: string;
    permalink_url?: string;
    error_code?: string;
    error_subcode?: string;
    error_message?: string;
    fbtrace_id?: string;
    duration_ms?: number;
  }): Promise<SocialPublishAttempt> {
    const res = await this.db()
      .from('social_publish_attempts')
      .insert({
        company_id: this.companyId,
        post_id: data.post_id,
        account_id: data.account_id || null,
        attempt_no: data.attempt_no,
        status: data.status,
        request_summary: data.request_summary || {},
        response_post_id: data.response_post_id || '',
        permalink_url: data.permalink_url || '',
        error_code: data.error_code || '',
        error_subcode: data.error_subcode || '',
        error_message: redactToken(data.error_message || ''),
        fbtrace_id: data.fbtrace_id || '',
        duration_ms: data.duration_ms ?? 0,
      })
      .select('*')
      .single();
    return this.assertOk<SocialPublishAttempt>(res);
  }

  async listPublishAttempts(postId: string): Promise<SocialPublishAttempt[]> {
    const res = await this.db()
      .from('social_publish_attempts')
      .select('*')
      .eq('company_id', this.companyId)
      .eq('post_id', postId)
      .order('created_at', { ascending: false });
    return this.assertOk<SocialPublishAttempt[]>(res);
  }

  async writeAuditLog(data: {
    actor_id?: string;
    actor_name?: string;
    actor_role?: string;
    action: string;
    resource_type: string;
    resource_id?: string;
    summary: string;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    try {
      const safeMetadata = JSON.parse(
        redactToken(JSON.stringify(data.metadata || {})),
      ) as Record<string, unknown>;
      await this.db().from('social_audit_logs').insert({
        company_id: this.companyId,
        actor_id: data.actor_id || '',
        actor_name: data.actor_name || 'System',
        actor_role: data.actor_role || 'system',
        action: data.action,
        resource_type: data.resource_type,
        resource_id: data.resource_id || '',
        summary: redactToken(data.summary),
        metadata: safeMetadata,
      });
    } catch {
      // Audit logging should never crash main flow
    }
  }

  async listAuditLogs(limit = 50): Promise<SocialAuditLog[]> {
    const res = await this.db()
      .from('social_audit_logs')
      .select('*')
      .eq('company_id', this.companyId)
      .order('created_at', { ascending: false })
      .limit(Math.min(Math.max(limit, 1), 200));
    return this.assertOk<SocialAuditLog[]>(res);
  }

  async getBrandProfile(): Promise<SocialBrandProfile> {
    const res = await this.db()
      .from('social_brand_profiles')
      .select('*')
      .eq('company_id', this.companyId)
      .maybeSingle();
    if (res.data) return res.data as SocialBrandProfile;
    const inserted = await this.db()
      .from('social_brand_profiles')
      .insert({ company_id: this.companyId })
      .select('*')
      .single();
    return this.assertOk<SocialBrandProfile>(inserted);
  }

  async updateBrandProfile(
    patch: Partial<Omit<SocialBrandProfile, 'id' | 'company_id' | 'updated_at'>>,
  ): Promise<SocialBrandProfile> {
    await this.getBrandProfile();
    const res = await this.db()
      .from('social_brand_profiles')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('company_id', this.companyId)
      .select('*')
      .single();
    return this.assertOk<SocialBrandProfile>(res);
  }

  async findPostByApprovalId(approvalId: string): Promise<SocialPost[]> {
    const res = await this.db()
      .from('social_posts')
      .select('*')
      .eq('approval_id', approvalId);
    if (res.error || !res.data) return [];
    return res.data as SocialPost[];
  }

  async getPost(id: string): Promise<SocialPost> {
    const res = await this.db()
      .from('social_posts')
      .select('*')
      .eq('id', id)
      .eq('company_id', this.companyId)
      .single();
    return this.assertOk<SocialPost>(res, 'Không tìm thấy bài đăng.');
  }

  async getAccount(id: string): Promise<SocialAccount> {
    const res = await this.db()
      .from('social_accounts')
      .select('*')
      .eq('id', id)
      .eq('company_id', this.companyId)
      .single();
    return this.assertOk<SocialAccount>(res, 'Không tìm thấy tài khoản.');
  }

  async updatePost(id: string, patch: Partial<SocialPost>): Promise<SocialPost> {
    const safePatch: Record<string, unknown> = {
      ...patch,
      updated_at: new Date().toISOString(),
    };
    if (typeof safePatch.error_msg === 'string') {
      safePatch.error_msg = redactToken(safePatch.error_msg);
    }
    const res = await this.db()
      .from('social_posts')
      .update(safePatch)
      .eq('id', id)
      .select('*')
      .single();
    return this.assertOk<SocialPost>(res, 'Không tìm thấy bài đăng.');
  }

  async deletePost(id: string): Promise<void> {
    const res = await this.db().from('social_posts').delete().eq('id', id);
    if (res.error) throw new AppError(res.error.message, 500, 'DB_ERROR');
  }

  async getSummary() {
    const [accounts, targets, posts] = await Promise.all([
      this.listAccounts(),
      this.listTargets(),
      this.listPosts(),
    ]);

    const platforms: SocialPlatform[] = ['facebook', 'tiktok', 'youtube'];
    const byPlatform = platforms.map((pl) => {
      const pAcc = accounts.filter((a) => a.platform === pl);
      const pPosts = posts.filter((p) => p.platform === pl);
      const pTargets = targets.filter((t) => t.platform === pl);
      return {
        platform: pl,
        accounts_count: pAcc.length,
        active_accounts: pAcc.filter((a) => a.status === 'active' && a.enabled).length,
        targets_count: pTargets.length,
        followers_total: pAcc.reduce((s, a) => s + (a.followers_count || 0), 0),
        total_posts: pPosts.length,
        scheduled_posts: pPosts.filter((p) => p.status === 'scheduled').length,
        published_posts: pPosts.filter((p) => p.status === 'published').length,
        views_total: pPosts.reduce((s, p) => s + (p.views_count || 0), 0),
        likes_total: pPosts.reduce((s, p) => s + (p.likes_count || 0), 0),
      };
    });

    return {
      total_accounts: accounts.length,
      active_accounts: accounts.filter((a) => a.status === 'active' && a.enabled).length,
      total_targets: targets.length,
      total_posts: posts.length,
      scheduled_posts: posts.filter((p) => p.status === 'scheduled').length,
      pending_posts: posts.filter((p) => p.status === 'pending_approval').length,
      published_posts: posts.filter((p) => p.status === 'published').length,
      total_views: posts.reduce((s, p) => s + (p.views_count || 0), 0),
      total_engagement: posts.reduce(
        (s, p) => s + (p.likes_count || 0) + (p.comments_count || 0) + (p.shares_count || 0),
        0,
      ),
      by_platform: byPlatform,
      accounts: accounts.map(sanitizeSocialAccount),
      upcoming_posts: posts
        .filter((p) => p.status === 'scheduled' || p.status === 'pending_approval')
        .slice(0, 8),
    };
  }
}

export const socialRepo = new SocialRepository();
