import { getPool, pgDb, type PgClient } from '../db/pgClient.js';
import { config } from '../config.js';
import { AppError } from '../utils/errors.js';
import type {
  ZaloAccount,
  ZaloCampaign,
  ZaloCampaignLog,
  ZaloChatMessage,
  ZaloConversation,
  ZaloFriend,
  ZaloGroup,
} from './types.js';

export function getTodayVnDate(): string {
  const now = new Date(Date.now() + 7 * 3600 * 1000);
  return now.toISOString().slice(0, 10);
}

class ZaloRepository {
  private companyId: string = config.defaultCompanyId;
  private companyResolved = false;

  private getClient(): PgClient {
    return pgDb;
  }

  async ensureCompanyId(): Promise<string> {
    if (this.companyResolved) return this.companyId;
    const sb = this.getClient();
    const { data } = await sb.from('companies').select('id').limit(1).maybeSingle();
    if (data?.id) {
      this.companyId = data.id;
    }
    this.companyResolved = true;
    return this.companyId;
  }

  // ---- Global Pause Flag ----
  async getGlobalPaused(): Promise<boolean> {
    try {
      const res = await getPool().query<{ zalo_global_paused?: boolean }>(
        `SELECT zalo_global_paused
           FROM public.company_settings
          WHERE company_id = $1
          LIMIT 1`,
        [this.companyId],
      );
      return Boolean(res.rows[0]?.zalo_global_paused);
    } catch (err) {
      throw new AppError(
        `Không xác minh được trạng thái tạm dừng kênh Zalo (PAUSE_STATE_UNVERIFIED): ${err instanceof Error ? err.message : String(err)}`,
        503,
        'PAUSE_STATE_UNVERIFIED',
      );
    }
  }

  async setGlobalPaused(paused: boolean): Promise<boolean> {
    const cid = await this.ensureCompanyId();
    const sb = this.getClient();
    const { error } = await sb
      .from('company_settings')
      .update({ zalo_global_paused: paused, updated_at: new Date().toISOString() })
      .eq('company_id', cid);
    if (error) throw new AppError(error.message, 500, 'DB_ERROR');
    return paused;
  }

  // ---- Accounts ----
  async listAccounts(): Promise<ZaloAccount[]> {
    const cid = await this.ensureCompanyId();
    const sb = this.getClient();
    const { data, error } = await sb
      .from('zalo_accounts')
      .select('*')
      .eq('company_id', cid)
      .order('created_at', { ascending: false });
    if (error) throw new AppError(error.message, 500, 'DB_ERROR');
    const today = getTodayVnDate();
    return ((data || []) as ZaloAccount[]).map((acc) => {
      if (acc.last_sent_date && acc.last_sent_date !== today) {
        return { ...acc, sent_today: 0, friends_sent_today: 0, posts_sent_today: 0 };
      }
      return acc;
    });
  }

  async getAccount(id: string): Promise<ZaloAccount | null> {
    const sb = this.getClient();
    const { data, error } = await sb.from('zalo_accounts').select('*').eq('id', id).maybeSingle();
    if (error) throw new AppError(error.message, 500, 'DB_ERROR');
    return (data as ZaloAccount | null) || null;
  }

  async createAccount(input: Partial<ZaloAccount>): Promise<ZaloAccount> {
    const cid = await this.ensureCompanyId();
    const sb = this.getClient();
    const { data, error } = await sb
      .from('zalo_accounts')
      .insert({
        company_id: cid,
        name: input.name || 'Tài khoản Zalo mới',
        phone: input.phone || '',
        avatar: input.avatar ?? null,
        status: input.status || 'QR_WAITING',
        enabled: input.enabled ?? true,
        is_default: input.is_default ?? false,
        account_group: input.account_group || 'Tuyển dụng',
        health_score: input.health_score ?? 95,
        daily_friend_limit: input.daily_friend_limit ?? 20,
        daily_stranger_limit: input.daily_stranger_limit ?? 30,
        daily_group_post_limit: input.daily_group_post_limit ?? 10,
      })
      .select('*')
      .single();
    if (error) throw new AppError(error.message, 500, 'DB_ERROR');
    return data as ZaloAccount;
  }

  async updateAccount(id: string, patch: Partial<ZaloAccount>): Promise<ZaloAccount> {
    const sb = this.getClient();
    const { data, error } = await sb
      .from('zalo_accounts')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .single();
    if (error) throw new AppError(error.message, 500, 'DB_ERROR');
    return data as ZaloAccount;
  }

  async incrementAccountDailyUsage(
    accountId: string,
    kind: 'friend' | 'message' | 'group' | 'post' | 'join_group'
  ): Promise<void> {
    const acc = await this.getAccount(accountId);
    if (!acc) return;
    const today = getTodayVnDate();
    const sameDay = acc.last_sent_date === today;
    const sent_today = (sameDay ? acc.sent_today : 0) + 1;
    const friends_sent_today = (sameDay ? acc.friends_sent_today : 0) + (kind === 'friend' ? 1 : 0);
    const posts_sent_today =
      (sameDay ? acc.posts_sent_today : 0) + (kind === 'post' || kind === 'group' ? 1 : 0);
    await this.updateAccount(accountId, {
      sent_today,
      friends_sent_today,
      posts_sent_today,
      last_sent_date: today,
    });
  }

  async deleteAccount(id: string): Promise<void> {
    const sb = this.getClient();
    const { error } = await sb.from('zalo_accounts').delete().eq('id', id);
    if (error) throw new AppError(error.message, 500, 'DB_ERROR');
  }

  // ---- Friends & Groups ----
  async upsertFriends(
    accountId: string,
    items: {
      zalo_user_id: string;
      display_name?: string | null;
      zalo_name?: string | null;
      avatar?: string | null;
      phone_number?: string | null;
      gender?: number;
      raw_data?: unknown;
    }[]
  ): Promise<number> {
    const cid = await this.ensureCompanyId();
    const sb = this.getClient();
    if (items.length > 0) {
      const chunkSize = 100;
      for (let i = 0; i < items.length; i += chunkSize) {
        const chunk = items.slice(i, i + chunkSize).map((it) => ({
          company_id: cid,
          account_id: accountId,
          zalo_user_id: it.zalo_user_id,
          display_name: it.display_name || it.zalo_name || 'Bạn bè Zalo',
          zalo_name: it.zalo_name || it.display_name || null,
          avatar: it.avatar || null,
          phone_number: it.phone_number || null,
          gender: typeof it.gender === 'number' ? it.gender : 2,
          contact_basis: 'Bạn bè Zalo',
          raw_data: it.raw_data ?? null,
          updated_at: new Date().toISOString(),
        }));
        await sb.from('zalo_friends').upsert(chunk, { onConflict: 'account_id,zalo_user_id' });
      }
    }
    const { count } = await sb
      .from('zalo_friends')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId);
    const total = count ?? items.length;
    await this.updateAccount(accountId, { friends_count: total });
    return total;
  }

  async listFriends(accountId?: string): Promise<ZaloFriend[]> {
    const cid = await this.ensureCompanyId();
    const sb = this.getClient();
    const all: ZaloFriend[] = [];
    const pageSize = 1000;
    for (let offset = 0; offset < 5000; offset += pageSize) {
      let q = sb
        .from('zalo_friends')
        .select('*')
        .eq('company_id', cid)
        .order('updated_at', { ascending: false })
        .range(offset, offset + pageSize - 1);
      if (accountId) q = q.eq('account_id', accountId);
      const { data, error } = await q;
      if (error) throw new AppError(error.message, 500, 'DB_ERROR');
      const rows = (data || []) as ZaloFriend[];
      all.push(...rows);
      if (rows.length < pageSize) break;
    }
    return all;
  }

  async upsertGroups(
    accountId: string,
    items: {
      group_id: string;
      group_name: string;
      avatar?: string | null;
      total_members?: number;
      creator_id?: string | null;
    }[]
  ): Promise<number> {
    const cid = await this.ensureCompanyId();
    const sb = this.getClient();
    if (items.length > 0) {
      const chunkSize = 100;
      for (let i = 0; i < items.length; i += chunkSize) {
        const chunk = items.slice(i, i + chunkSize).map((g) => ({
          company_id: cid,
          account_id: accountId,
          group_id: g.group_id,
          group_name: g.group_name,
          avatar: g.avatar || null,
          total_members: g.total_members || 0,
          creator_id: g.creator_id || null,
          is_joined: true,
          updated_at: new Date().toISOString(),
        }));
        await sb.from('zalo_groups').upsert(chunk, { onConflict: 'account_id,group_id' });
      }
    }
    const { count } = await sb
      .from('zalo_groups')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId);
    const total = count ?? items.length;
    await this.updateAccount(accountId, { groups_count: total });
    return total;
  }

  async listGroups(accountId?: string): Promise<ZaloGroup[]> {
    const cid = await this.ensureCompanyId();
    const sb = this.getClient();
    const all: ZaloGroup[] = [];
    const pageSize = 1000;
    for (let offset = 0; offset < 5000; offset += pageSize) {
      let q = sb
        .from('zalo_groups')
        .select('*')
        .eq('company_id', cid)
        .order('total_members', { ascending: false })
        .range(offset, offset + pageSize - 1);
      if (accountId) q = q.eq('account_id', accountId);
      const { data, error } = await q;
      if (error) throw new AppError(error.message, 500, 'DB_ERROR');
      const rows = (data || []) as ZaloGroup[];
      all.push(...rows);
      if (rows.length < pageSize) break;
    }
    return all;
  }

  async bulkUpdateGroupPermission(ids: string[], post_permission: ZaloGroup['post_permission']): Promise<number> {
    if (!ids.length) return 0;
    const sb = this.getClient();
    const { error } = await sb
      .from('zalo_groups')
      .update({ post_permission, updated_at: new Date().toISOString() })
      .in('id', ids);
    if (error) throw new AppError(error.message, 500, 'DB_ERROR');
    return ids.length;
  }

  async updateGroup(id: string, patch: Partial<ZaloGroup>): Promise<ZaloGroup> {
    const sb = this.getClient();
    const { data, error } = await sb
      .from('zalo_groups')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .single();
    if (error) throw new AppError(error.message, 500, 'DB_ERROR');
    return data as ZaloGroup;
  }

  // ---- Conversations & Messages ----
  async upsertConversation(input: {
    account_id: string;
    peer_id: string;
    peer_name?: string;
    peer_avatar?: string | null;
    peer_phone?: string | null;
    conversation_type?: 'DIRECT' | 'GROUP' | 'SELF';
    last_message?: string;
    last_message_at?: string;
    increment_unread?: boolean;
    campaign_id?: string | null;
    ai_suggested_reply?: string;
    contact_basis?: string;
  }): Promise<ZaloConversation> {
    const cid = await this.ensureCompanyId();
    const sb = this.getClient();
    const { data: existing } = await sb
      .from('zalo_conversations')
      .select('*')
      .eq('account_id', input.account_id)
      .eq('peer_id', input.peer_id)
      .maybeSingle();

    if (existing) {
      const cur = existing as ZaloConversation;
      const patch: Record<string, unknown> = {
        updated_at: new Date().toISOString(),
      };
      if (input.peer_name && input.peer_name !== 'Khách hàng Zalo') patch.peer_name = input.peer_name;
      if (input.peer_avatar) patch.peer_avatar = input.peer_avatar;
      if (input.peer_phone) patch.peer_phone = input.peer_phone;
      if (input.last_message !== undefined) patch.last_message = input.last_message;
      if (input.last_message_at) patch.last_message_at = input.last_message_at;
      if (input.increment_unread) patch.unread_count = (cur.unread_count || 0) + 1;
      if (input.campaign_id && !cur.campaign_id) patch.campaign_id = input.campaign_id;
      if (input.ai_suggested_reply) {
        patch.ai_suggested_reply = input.ai_suggested_reply;
        if (!cur.ai_reply_status || cur.ai_reply_status === 'sent') {
          patch.ai_reply_status = 'suggested';
        }
      }
      const { data, error } = await sb
        .from('zalo_conversations')
        .update(patch)
        .eq('id', cur.id)
        .select('*')
        .single();
      if (error) throw new AppError(error.message, 500, 'DB_ERROR');
      return data as ZaloConversation;
    }

    const { data, error } = await sb
      .from('zalo_conversations')
      .insert({
        company_id: cid,
        account_id: input.account_id,
        campaign_id: input.campaign_id ?? null,
        peer_id: input.peer_id,
        peer_name: input.peer_name || 'Khách hàng Zalo',
        peer_avatar: input.peer_avatar ?? null,
        peer_phone: input.peer_phone ?? null,
        conversation_type: input.conversation_type || 'DIRECT',
        last_message: input.last_message || '',
        last_message_at: input.last_message_at || new Date().toISOString(),
        unread_count: input.increment_unread ? 1 : 0,
        ai_suggested_reply: input.ai_suggested_reply || '',
        ai_reply_status: input.ai_suggested_reply ? 'suggested' : '',
        contact_basis: input.contact_basis || 'Tương tác Zalo',
      })
      .select('*')
      .single();
    if (error) throw new AppError(error.message, 500, 'DB_ERROR');
    return data as ZaloConversation;
  }

  async listConversations(filter?: {
    accountId?: string;
    campaignId?: string;
    leadLabel?: string;
    q?: string;
  }): Promise<ZaloConversation[]> {
    const cid = await this.ensureCompanyId();
    const sb = this.getClient();
    let q = sb
      .from('zalo_conversations')
      .select('*')
      .eq('company_id', cid)
      .order('is_pinned', { ascending: false })
      .order('last_message_at', { ascending: false })
      .limit(200);
    if (filter?.accountId) q = q.eq('account_id', filter.accountId);
    if (filter?.campaignId) q = q.eq('campaign_id', filter.campaignId);
    if (filter?.leadLabel) q = q.eq('lead_label', filter.leadLabel);
    const { data, error } = await q;
    if (error) throw new AppError(error.message, 500, 'DB_ERROR');
    let list = (data || []) as ZaloConversation[];
    if (filter?.q) {
      const needle = filter.q.toLowerCase();
      list = list.filter(
        (c) =>
          c.peer_name.toLowerCase().includes(needle) ||
          (c.last_message || '').toLowerCase().includes(needle) ||
          (c.peer_phone || '').includes(needle)
      );
    }
    return list;
  }

  async getConversation(id: string): Promise<ZaloConversation | null> {
    const sb = this.getClient();
    const { data, error } = await sb.from('zalo_conversations').select('*').eq('id', id).maybeSingle();
    if (error) throw new AppError(error.message, 500, 'DB_ERROR');
    return (data as ZaloConversation | null) || null;
  }

  async findConversationByApprovalId(approvalId: string): Promise<ZaloConversation | null> {
    const sb = this.getClient();
    const { data } = await sb
      .from('zalo_conversations')
      .select('*')
      .eq('ai_reply_approval_id', approvalId)
      .maybeSingle();
    return (data as ZaloConversation | null) || null;
  }

  async updateConversation(id: string, patch: Partial<ZaloConversation>): Promise<ZaloConversation> {
    const sb = this.getClient();
    const { data, error } = await sb
      .from('zalo_conversations')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .single();
    if (error) throw new AppError(error.message, 500, 'DB_ERROR');
    return data as ZaloConversation;
  }

  async addChatMessage(input: {
    conversation_id: string;
    msg_id?: string | null;
    cli_msg_id?: string | null;
    sender_id?: string | null;
    sender_type?: string;
    sender_name?: string | null;
    sender_avatar?: string | null;
    is_self: boolean;
    message_type?: string;
    content: string;
    attachment_url?: string | null;
    attachment_name?: string | null;
  }): Promise<ZaloChatMessage | null> {
    const cid = await this.ensureCompanyId();
    const sb = this.getClient();
    const payload = {
      company_id: cid,
      conversation_id: input.conversation_id,
      msg_id: input.msg_id || null,
      cli_msg_id: input.cli_msg_id || null,
      sender_id: input.sender_id || null,
      sender_type: input.sender_type || (input.is_self ? 'user' : 'customer'),
      sender_name: input.sender_name || null,
      sender_avatar: input.sender_avatar || null,
      is_self: input.is_self,
      message_type: input.message_type || 'text',
      content: input.content,
      attachment_url: input.attachment_url || null,
      attachment_name: input.attachment_name || null,
    };
    const { data, error } = await sb.from('zalo_chat_messages').insert(payload).select('*').maybeSingle();
    if (error) {
      // Duplicate msg_id is harmless
      if (error.code === '23505') return null;
      throw new AppError(error.message, 500, 'DB_ERROR');
    }
    return (data as ZaloChatMessage | null) || null;
  }

  async listChatMessages(conversationId: string): Promise<ZaloChatMessage[]> {
    const sb = this.getClient();
    const { data, error } = await sb
      .from('zalo_chat_messages')
      .select(
        'id,company_id,conversation_id,msg_id,cli_msg_id,sender_id,sender_type,sender_name,sender_avatar,is_self,message_type,content,attachment_name,attachment_url,attachment_size,quote,reactions,is_recalled,created_at'
      )
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: true })
      .limit(200);
    if (error) throw new AppError(error.message, 500, 'DB_ERROR');
    return (data || []) as ZaloChatMessage[];
  }

  async listChatMessagesPage(
    conversationId: string,
    opts?: { limit?: number; before?: string }
  ): Promise<{ messages: ZaloChatMessage[]; hasMore: boolean }> {
    const sb = this.getClient();
    const limit = Math.min(100, Math.max(10, opts?.limit ?? 50));
    let q = sb
      .from('zalo_chat_messages')
      .select(
        'id,company_id,conversation_id,msg_id,cli_msg_id,sender_id,sender_type,sender_name,sender_avatar,is_self,message_type,content,attachment_name,attachment_url,attachment_size,quote,reactions,is_recalled,created_at'
      )
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: false })
      .limit(limit + 1);
    if (opts?.before) {
      q = q.lt('created_at', opts.before);
    }
    const { data, error } = await q;
    if (error) throw new AppError(error.message, 500, 'DB_ERROR');
    const rows = (data || []) as ZaloChatMessage[];
    const hasMore = rows.length > limit;
    const messages = rows.slice(0, limit).reverse();
    return { messages, hasMore };
  }

  async updateChatMessageSenderAvatar(
    conversationId: string,
    senderId: string,
    avatar: string
  ): Promise<void> {
    if (!avatar || !senderId) return;
    const sb = this.getClient();
    await sb
      .from('zalo_chat_messages')
      .update({ sender_avatar: avatar })
      .eq('conversation_id', conversationId)
      .eq('sender_id', senderId)
      .is('sender_avatar', null);
  }

  // ---- Campaigns & Logs ----
  async nextCampaignCode(): Promise<string> {
    const cid = await this.ensureCompanyId();
    const sb = this.getClient();
    const { data } = await sb.from('zalo_campaigns').select('code').eq('company_id', cid);
    let maxNum = 0;
    for (const row of data || []) {
      const m = /^ZL-(\d+)$/i.exec(String(row.code || ''));
      if (m) maxNum = Math.max(maxNum, Number(m[1]));
    }
    return `ZL-${String(maxNum + 1).padStart(3, '0')}`;
  }

  async listCampaigns(filter?: { status?: string; task_type?: string }): Promise<ZaloCampaign[]> {
    const cid = await this.ensureCompanyId();
    const sb = this.getClient();
    let q = sb
      .from('zalo_campaigns')
      .select('*')
      .eq('company_id', cid)
      .order('created_at', { ascending: false });
    if (filter?.status) q = q.eq('status', filter.status);
    if (filter?.task_type) q = q.eq('task_type', filter.task_type);
    const { data, error } = await q;
    if (error) throw new AppError(error.message, 500, 'DB_ERROR');
    return (data || []) as ZaloCampaign[];
  }

  async getCampaign(id: string): Promise<ZaloCampaign | null> {
    const sb = this.getClient();
    const { data, error } = await sb.from('zalo_campaigns').select('*').eq('id', id).maybeSingle();
    if (error) throw new AppError(error.message, 500, 'DB_ERROR');
    return (data as ZaloCampaign | null) || null;
  }

  async findCampaignByApprovalId(approvalId: string): Promise<ZaloCampaign | null> {
    const sb = this.getClient();
    const { data } = await sb
      .from('zalo_campaigns')
      .select('*')
      .eq('approval_id', approvalId)
      .maybeSingle();
    return (data as ZaloCampaign | null) || null;
  }

  async createCampaign(input: Partial<ZaloCampaign> & { title: string }): Promise<ZaloCampaign> {
    const cid = await this.ensureCompanyId();
    const code = input.code || (await this.nextCampaignCode());
    const sb = this.getClient();
    const targets = Array.isArray(input.targets) ? input.targets : [];
    const { data, error } = await sb
      .from('zalo_campaigns')
      .insert({
        company_id: cid,
        code,
        title: input.title,
        task_type: input.task_type || 'message',
        status: input.status || 'pending_approval',
        approval_id: input.approval_id ?? null,
        source_task_id: input.source_task_id ?? null,
        content_task_id: input.content_task_id ?? null,
        account_ids: input.account_ids || [],
        target_source: input.target_source || '',
        targets,
        message_content: input.message_content || '',
        variant_content: input.variant_content || '',
        attachments: input.attachments || [],
        start_time: input.start_time || '07:00',
        end_time: input.end_time || '21:00',
        daily_limit: input.daily_limit ?? 30,
        min_delay_sec: input.min_delay_sec ?? 25,
        max_delay_sec: input.max_delay_sec ?? 60,
        distribution_mode: input.distribution_mode || 'rotate',
        target_count: input.target_count ?? targets.length,
        created_by: input.created_by || 'director',
      })
      .select('*')
      .single();
    if (error) throw new AppError(error.message, 500, 'DB_ERROR');
    return data as ZaloCampaign;
  }

  async updateCampaign(id: string, patch: Partial<ZaloCampaign>): Promise<ZaloCampaign> {
    const sb = this.getClient();
    const { data, error } = await sb
      .from('zalo_campaigns')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .single();
    if (error) throw new AppError(error.message, 500, 'DB_ERROR');
    return data as ZaloCampaign;
  }

  /**
   * Giữ chỗ lượt gửi thứ `expectedSent` một cách nguyên tử (tăng sent_count trước khi gửi).
   * Trả về false nếu lượt này đã được xử lý (tránh gửi trùng khi chạy song song / khởi động lại).
   */
  async claimCampaignSlot(id: string, expectedSent: number): Promise<boolean> {
    const res = await getPool().query(
      `UPDATE public.zalo_campaigns
         SET sent_count = sent_count + 1, updated_at = now()
       WHERE id = $1 AND sent_count = $2 AND status = 'running'
       RETURNING id`,
      [id, expectedSent]
    );
    return (res.rowCount ?? 0) > 0;
  }

  /** Cộng dồn kết quả 1 lượt gửi (không ghi đè sent_count đã giữ chỗ). */
  async recordCampaignSendResult(
    id: string,
    opts: { ok: boolean | null; today: string; totalTargets: number }
  ): Promise<ZaloCampaign | null> {
    const okInc = opts.ok === true ? 1 : 0;
    const errInc = opts.ok === false ? 1 : 0;
    const res = await getPool().query(
      `UPDATE public.zalo_campaigns
         SET success_count = success_count + $2,
             error_count = error_count + $3,
             sent_today = CASE WHEN last_run_date = $4::date THEN sent_today + 1 ELSE 1 END,
             last_run_date = $4::date,
             last_run_at = now(),
             status = CASE WHEN sent_count >= $5 AND status = 'running' THEN 'completed' ELSE status END,
             updated_at = now()
       WHERE id = $1
       RETURNING *`,
      [id, okInc, errInc, opts.today, opts.totalTargets]
    );
    return (res.rows[0] as ZaloCampaign | undefined) || null;
  }

  /** Đã từng gửi thành công cho người này trong chiến dịch chưa? */
  async hasSuccessfulCampaignLog(campaignId: string, uid?: string | null, phone?: string | null): Promise<boolean> {
    if (!uid && !phone) return false;
    const res = await getPool().query(
      `SELECT 1 FROM public.zalo_campaign_logs
        WHERE campaign_id = $1
          AND status = 'success'
          AND sent_at >= COALESCE((SELECT run_started_at FROM public.zalo_campaigns WHERE id = $1), '-infinity'::timestamptz)
          AND (($2::text IS NOT NULL AND recipient_zalo_id = $2) OR ($3::text IS NOT NULL AND recipient_phone = $3))
        LIMIT 1`,
      [campaignId, uid || null, phone || null]
    );
    return (res.rowCount ?? 0) > 0;
  }

  /** Tìm ảnh đại diện Zalo theo danh sách UID (bạn bè đã đồng bộ, rồi hội thoại). */
  async findFriendProfileByUid(
    uid: string
  ): Promise<{ displayName: string; gender: number; avatar: string | null } | null> {
    const clean = String(uid || '').replace(/^(group_|friend_|peer_)/, '').trim();
    if (!clean) return null;
    const cid = await this.ensureCompanyId();
    const res = await getPool().query<{
      display_name: string | null;
      zalo_name: string | null;
      gender: number | null;
      avatar: string | null;
    }>(
      `SELECT display_name, zalo_name, gender, avatar
         FROM public.zalo_friends
        WHERE company_id = $1 AND zalo_user_id = $2
        ORDER BY updated_at DESC
        LIMIT 1`,
      [cid, clean]
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      displayName: (row.display_name || row.zalo_name || '').trim(),
      gender: typeof row.gender === 'number' ? row.gender : 2,
      avatar: row.avatar || null,
    };
  }

  async findAvatarsByUids(uids: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const clean = Array.from(new Set(uids.filter(Boolean)));
    if (clean.length === 0) return out;
    const cid = await this.ensureCompanyId();
    const friends = await getPool().query<{ uid: string; avatar: string }>(
      `SELECT zalo_user_id AS uid, avatar FROM public.zalo_friends
        WHERE company_id = $1 AND zalo_user_id = ANY($2::text[]) AND avatar IS NOT NULL AND avatar <> ''`,
      [cid, clean]
    );
    friends.rows.forEach((r) => {
      if (!out.has(r.uid)) out.set(r.uid, r.avatar);
    });
    const missing = clean.filter((u) => !out.has(u));
    if (missing.length > 0) {
      const convs = await getPool().query<{ uid: string; avatar: string }>(
        `SELECT peer_id AS uid, peer_avatar AS avatar FROM public.zalo_conversations
          WHERE company_id = $1 AND peer_id = ANY($2::text[]) AND peer_avatar IS NOT NULL AND peer_avatar <> ''`,
        [cid, missing]
      );
      convs.rows.forEach((r) => {
        if (!out.has(r.uid)) out.set(r.uid, r.avatar);
      });
    }
    return out;
  }

  /**
   * Tìm hội thoại trong Hộp thư ứng với từng lượt gửi (theo tài khoản + UID người nhận)
   * và tin trả lời đầu tiên của khách sau thời điểm gửi.
   */
  async findCampaignLogConversations(
    logs: { id: string; account_id: string | null; recipient_zalo_id: string | null; sent_at: string; has_replied: boolean }[]
  ): Promise<Map<string, { conversation_id: string; reply_text: string | null; reply_at: string | null }>> {
    const out = new Map<string, { conversation_id: string; reply_text: string | null; reply_at: string | null }>();
    const norm = (u: string | null) => String(u || '').replace(/^(group_|friend_|peer_)/, '').trim();
    const usable = logs.filter((l) => l.account_id && norm(l.recipient_zalo_id));
    if (usable.length === 0) return out;
    const cid = await this.ensureCompanyId();
    const convs = await getPool().query<{ id: string; account_id: string; peer_id: string }>(
      `SELECT id, account_id, peer_id FROM public.zalo_conversations
        WHERE company_id = $1 AND account_id = ANY($2::uuid[]) AND peer_id = ANY($3::text[])`,
      [cid, Array.from(new Set(usable.map((l) => l.account_id as string))), Array.from(new Set(usable.map((l) => norm(l.recipient_zalo_id))))]
    );
    const convMap = new Map(convs.rows.map((c) => [`${c.account_id}|${c.peer_id}`, c.id]));
    const replied: { logId: string; convId: string; sentAt: string }[] = [];
    for (const l of usable) {
      const convId = convMap.get(`${l.account_id}|${norm(l.recipient_zalo_id)}`);
      if (!convId) continue;
      out.set(l.id, { conversation_id: convId, reply_text: null, reply_at: null });
      if (l.has_replied) replied.push({ logId: l.id, convId, sentAt: l.sent_at });
    }
    if (replied.length > 0) {
      const res = await getPool().query<{ log_id: string; content: string; message_type: string; created_at: string }>(
        `SELECT r.log_id, m.content, m.message_type, m.created_at
           FROM unnest($1::text[], $2::uuid[], $3::timestamptz[]) AS r(log_id, conv_id, sent_at)
           CROSS JOIN LATERAL (
             SELECT content, message_type, created_at FROM public.zalo_chat_messages
              WHERE conversation_id = r.conv_id AND is_self = false AND created_at >= r.sent_at
              ORDER BY created_at ASC LIMIT 1
           ) m`,
        [replied.map((r) => r.logId), replied.map((r) => r.convId), replied.map((r) => r.sentAt)]
      );
      for (const row of res.rows) {
        const cur = out.get(row.log_id);
        if (!cur) continue;
        cur.reply_text = row.content || (row.message_type !== 'text' ? `[${row.message_type}]` : '');
        cur.reply_at = new Date(row.created_at).toISOString();
      }
    }
    return out;
  }

  async deleteCampaign(id: string): Promise<void> {
    const sb = this.getClient();
    const { error } = await sb.from('zalo_campaigns').delete().eq('id', id);
    if (error) throw new AppError(error.message, 500, 'DB_ERROR');
  }

  async addCampaignLog(input: Omit<ZaloCampaignLog, 'id' | 'company_id' | 'sent_at'>): Promise<ZaloCampaignLog> {
    const cid = await this.ensureCompanyId();
    const sb = this.getClient();
    const { data, error } = await sb
      .from('zalo_campaign_logs')
      .insert({
        company_id: cid,
        ...input,
      })
      .select('*')
      .single();
    if (error) throw new AppError(error.message, 500, 'DB_ERROR');
    return data as ZaloCampaignLog;
  }

  async listCampaignLogs(campaignId?: string, limit = 200): Promise<ZaloCampaignLog[]> {
    const cid = await this.ensureCompanyId();
    const sb = this.getClient();
    let q = sb
      .from('zalo_campaign_logs')
      .select('*')
      .eq('company_id', cid)
      .order('sent_at', { ascending: false })
      .limit(limit);
    if (campaignId) q = q.eq('campaign_id', campaignId);
    const { data, error } = await q;
    if (error) throw new AppError(error.message, 500, 'DB_ERROR');
    return (data || []) as ZaloCampaignLog[];
  }

  async markCampaignReplyByPeer(peerId: string): Promise<string | null> {
    const cid = await this.ensureCompanyId();
    const sb = this.getClient();
    const { data: logs } = await sb
      .from('zalo_campaign_logs')
      .select('*')
      .eq('company_id', cid)
      .eq('recipient_zalo_id', peerId)
      .eq('has_replied', false)
      .order('sent_at', { ascending: false })
      .limit(1);
    const log = logs?.[0] as ZaloCampaignLog | undefined;
    if (!log) return null;

    await sb
      .from('zalo_campaign_logs')
      .update({ has_replied: true, replied_at: new Date().toISOString() })
      .eq('id', log.id);

    const camp = await this.getCampaign(log.campaign_id);
    if (camp) {
      await this.updateCampaign(camp.id, { reply_count: (camp.reply_count || 0) + 1 });
      return camp.id;
    }
    return null;
  }

  // ---- Overview & Report Metrics ----
  async getZaloSummary() {
    const [accounts, campaigns, recentLogs, globalPaused] = await Promise.all([
      this.listAccounts(),
      this.listCampaigns(),
      this.listCampaignLogs(undefined, 500),
      this.getGlobalPaused(),
    ]);

    const onlineAccounts = accounts.filter((a) => a.status === 'active');
    const offlineAccounts = accounts.filter((a) => a.status === 'disconnected' || a.status === 'EXPIRED' || a.status === 'QR_WAITING');
    const restrictedAccounts = accounts.filter((a) => a.status === 'restricted');

    const onlineDailyCap = onlineAccounts.reduce(
      (sum, a) => sum + (a.enabled ? a.daily_stranger_limit : 0),
      0
    );
    const sentTodayTotal = accounts.reduce((sum, a) => sum + (a.sent_today || 0), 0);

    const runningCampaigns = campaigns.filter((c) => c.status === 'running').length;
    const pendingCampaigns = campaigns.filter((c) => c.status === 'pending_approval').length;
    const completedCampaigns = campaigns.filter((c) => c.status === 'completed').length;
    const draftCampaigns = campaigns.filter((c) => c.status === 'draft').length;

    const totalSent = campaigns.reduce((s, c) => s + (c.sent_count || 0), 0);
    const totalSuccess = campaigns.reduce((s, c) => s + (c.success_count || 0), 0);
    const totalError = campaigns.reduce((s, c) => s + (c.error_count || 0), 0);
    const totalReplies = campaigns.reduce((s, c) => s + (c.reply_count || 0), 0);
    const replyRate = totalSent > 0 ? Math.round((totalReplies / totalSent) * 100) : null;

    // 7-day chart in UTC+7
    const todayMs = Date.now() + 7 * 3600 * 1000;
    const dailyChart: { date: string; label: string; count: number }[] = [];
    const countsByDate = new Map<string, number>();
    for (const lg of recentLogs) {
      const vnDate = new Date(new Date(lg.sent_at).getTime() + 7 * 3600 * 1000)
        .toISOString()
        .slice(0, 10);
      countsByDate.set(vnDate, (countsByDate.get(vnDate) || 0) + 1);
    }
    for (let i = 6; i >= 0; i--) {
      const d = new Date(todayMs - i * 86400 * 1000);
      const iso = d.toISOString().slice(0, 10);
      const parts = iso.split('-');
      dailyChart.push({
        date: iso,
        label: `${Number(parts[2])}/${Number(parts[1])}`,
        count: countsByDate.get(iso) || 0,
      });
    }

    return {
      global_paused: globalPaused,
      online_accounts: onlineAccounts.length,
      offline_accounts: offlineAccounts.length,
      restricted_accounts: restrictedAccounts.length,
      total_accounts: accounts.length,
      online_daily_cap: onlineDailyCap,
      sent_today: sentTodayTotal,
      running_campaigns: runningCampaigns,
      pending_campaigns: pendingCampaigns,
      completed_campaigns: completedCampaigns,
      draft_campaigns: draftCampaigns,
      total_campaigns: campaigns.length,
      sent_total: totalSent,
      success_total: totalSuccess,
      error_total: totalError,
      reply_total: totalReplies,
      reply_rate: replyRate,
      daily_chart: dailyChart,
      restricted_list: restrictedAccounts.map((a) => ({
        id: a.id,
        name: a.name,
        reason: a.restricted_reason,
      })),
    };
  }
}

export const zaloRepo = new ZaloRepository();
