import { pgDb, type PgClient } from '../db/pgClient.js';
import { config } from '../config.js';
import { AppError } from '../utils/errors.js';
import { encryptSessionData } from '../zalo/crypto.js';
import type { PublicSocialAccount, SocialAccount, SocialPlatform, SocialPost, SocialTarget } from './types.js';

export function sanitizeSocialAccount(acc: SocialAccount): PublicSocialAccount {
  const { encrypted_credentials, ...rest } = acc;
  return {
    ...rest,
    has_credentials: Boolean(encrypted_credentials),
  };
}

class SocialRepository {
  private companyId = config.defaultCompanyId;

  private db(): PgClient {
    return pgDb;
  }

  private assertOk<T>(res: { data: T | null; error: { message: string } | null }, notFound?: string): T {
    if (res.error) throw new AppError(`Lỗi PostgreSQL Social: ${res.error.message}`, 500, 'DB_ERROR');
    if (res.data === null) throw new AppError(notFound || 'Không tìm thấy dữ liệu Mạng xã hội.', 404, 'NOT_FOUND');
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

  async createAccount(data: {
    platform: SocialPlatform;
    account_type: SocialAccount['account_type'];
    name: string;
    handle?: string;
    profile_url?: string;
    platform_account_id?: string;
    followers_count?: number;
    connection_mode?: SocialAccount['connection_mode'];
    access_token?: string;
    daily_post_limit?: number;
    notes?: string;
  }): Promise<SocialAccount> {
    const encrypted = data.access_token?.trim()
      ? encryptSessionData(JSON.stringify({ token: data.access_token.trim() }))
      : null;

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
        followers_count: data.followers_count ?? 0,
        connection_mode: data.connection_mode || (encrypted ? 'api_token' : 'browser_ready'),
        encrypted_credentials: encrypted,
        status: 'active',
        enabled: true,
        daily_post_limit: data.daily_post_limit ?? 5,
        notes: (data.notes || '').trim(),
      })
      .select('*')
      .single();
    return this.assertOk<SocialAccount>(res);
  }

  async updateAccount(
    id: string,
    patch: Partial<SocialAccount> & { access_token?: string }
  ): Promise<SocialAccount> {
    const { access_token, ...rest } = patch;
    const finalPatch: Record<string, unknown> = {
      ...rest,
      updated_at: new Date().toISOString(),
    };
    if (access_token && access_token.trim()) {
      finalPatch.encrypted_credentials = encryptSessionData(
        JSON.stringify({ token: access_token.trim() })
      );
      finalPatch.connection_mode = 'api_token';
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
    if (res.error) throw new AppError(res.error.message, 500, 'SUPABASE_ERROR');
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
    if (res.error) throw new AppError(res.error.message, 500, 'SUPABASE_ERROR');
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
        created_by: 'director',
      })
      .select('*')
      .single();
    return this.assertOk<SocialPost>(res);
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
    const res = await this.db().from('social_posts').select('*').eq('id', id).eq('company_id', this.companyId).single();
    return this.assertOk<SocialPost>(res, 'Không tìm thấy bài đăng.');
  }

  async getAccount(id: string): Promise<SocialAccount> {
    const res = await this.db().from('social_accounts').select('*').eq('id', id).eq('company_id', this.companyId).single();
    return this.assertOk<SocialAccount>(res, 'Không tìm thấy tài khoản.');
  }

  async updatePost(id: string, patch: Partial<SocialPost>): Promise<SocialPost> {
    const res = await this.db()
      .from('social_posts')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .single();
    return this.assertOk<SocialPost>(res, 'Không tìm thấy bài đăng.');
  }

  async deletePost(id: string): Promise<void> {
    const res = await this.db().from('social_posts').delete().eq('id', id);
    if (res.error) throw new AppError(res.error.message, 500, 'SUPABASE_ERROR');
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
        0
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
