import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { config } from '../config.js';
import { AppError } from '../utils/errors.js';
import { decryptSessionData, encryptSessionData } from '../zalo/crypto.js';
import type {
  EmailAccount,
  EmailCampaign,
  EmailCampaignEnrollment,
  EmailCampaignLog,
  EmailCampaignStep,
  EmailContact,
  EmailCredentials,
  EmailMessage,
  EmailThread,
  PublicEmailAccount,
} from './types.js';

export function getTodayVnDate(): string {
  const vnNow = new Date(Date.now() + 7 * 3600 * 1000);
  return vnNow.toISOString().slice(0, 10);
}

export function normalizeEmailSubject(subject: string): string {
  return (subject || '')
    .replace(/^(re|fwd|fw):\s*/gi, '')
    .replace(/^(re|fwd|fw):\s*/gi, '')
    .trim() || '(Không tiêu đề)';
}

export function sanitizeEmailAccount(acc: EmailAccount): PublicEmailAccount {
  const { encrypted_credentials, ...rest } = acc;
  return {
    ...rest,
    has_credentials: Boolean(encrypted_credentials),
  };
}

class EmailRepository {
  private client: SupabaseClient | null = null;
  private companyId = config.defaultCompanyId;

  private db(): SupabaseClient {
    if (!config.useSupabase) {
      throw new AppError(
        'Kênh Email yêu cầu kết nối Supabase thật (chế độ Supabase).',
        400,
        'SUPABASE_REQUIRED'
      );
    }
    if (!this.client) {
      this.client = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
    }
    return this.client;
  }

  private assertOk<T>(res: { data: T | null; error: { message: string } | null }, notFound?: string): T {
    if (res.error) throw new AppError(`Lỗi Supabase Email: ${res.error.message}`, 500, 'SUPABASE_ERROR');
    if (res.data === null) throw new AppError(notFound || 'Không tìm thấy dữ liệu Email.', 404, 'NOT_FOUND');
    return res.data;
  }

  // ---- Global Flags & Tracking URL ----
  async getEmailSettings(): Promise<{ email_global_paused: boolean; email_tracking_base_url: string }> {
    const res = await this.db()
      .from('company_settings')
      .select('email_global_paused, email_tracking_base_url')
      .eq('company_id', this.companyId)
      .maybeSingle();
    if (res.error) return { email_global_paused: false, email_tracking_base_url: '' };
    return {
      email_global_paused: Boolean((res.data as { email_global_paused?: boolean } | null)?.email_global_paused),
      email_tracking_base_url:
        ((res.data as { email_tracking_base_url?: string } | null)?.email_tracking_base_url || '').trim(),
    };
  }

  async setEmailSettings(patch: {
    email_global_paused?: boolean;
    email_tracking_base_url?: string;
  }): Promise<void> {
    const res = await this.db()
      .from('company_settings')
      .update(patch)
      .eq('company_id', this.companyId);
    if (res.error) throw new AppError(res.error.message, 500, 'SUPABASE_ERROR');
  }

  // ---- Accounts ----
  async listAccounts(): Promise<EmailAccount[]> {
    const res = await this.db()
      .from('email_accounts')
      .select('*')
      .eq('company_id', this.companyId)
      .order('is_default', { ascending: false })
      .order('created_at', { ascending: true });
    const rows = this.assertOk<EmailAccount[]>(res);
    const today = getTodayVnDate();
    for (const r of rows) {
      if (r.last_sent_date && r.last_sent_date !== today && r.sent_today > 0) {
        r.sent_today = 0;
        r.last_sent_date = today;
        void this.db()
          .from('email_accounts')
          .update({ sent_today: 0, last_sent_date: today })
          .eq('id', r.id);
      }
    }
    return rows;
  }

  async getAccount(id: string): Promise<EmailAccount | null> {
    const res = await this.db().from('email_accounts').select('*').eq('id', id).maybeSingle();
    if (res.error) throw new AppError(res.error.message, 500, 'SUPABASE_ERROR');
    return res.data as EmailAccount | null;
  }

  getDecryptedCredentials(acc: EmailAccount): EmailCredentials | null {
    const raw = decryptSessionData(acc.encrypted_credentials);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as EmailCredentials;
    } catch {
      return null;
    }
  }

  async upsertAccount(data: {
    email: string;
    display_name: string;
    provider?: 'gmail' | 'smtp';
    smtp_host?: string;
    smtp_port?: number;
    smtp_secure?: boolean;
    imap_host?: string;
    imap_port?: number;
    imap_secure?: boolean;
    app_password?: string;
    daily_limit?: number;
    signature_html?: string;
    auto_reply_enabled?: boolean;
    is_default?: boolean;
    status?: EmailAccount['status'];
    last_error?: string;
  }): Promise<EmailAccount> {
    const normalizedEmail = data.email.trim().toLowerCase();
    const existingRes = await this.db()
      .from('email_accounts')
      .select('*')
      .eq('company_id', this.companyId)
      .eq('email', normalizedEmail)
      .maybeSingle();

    const encrypted =
      data.app_password && data.app_password.trim()
        ? encryptSessionData(
            JSON.stringify({ email: normalizedEmail, password: data.app_password.trim() })
          )
        : undefined;

    if (data.is_default) {
      await this.db()
        .from('email_accounts')
        .update({ is_default: false })
        .eq('company_id', this.companyId);
    }

    if (existingRes.data) {
      const patch: Record<string, unknown> = {
        display_name: data.display_name,
        updated_at: new Date().toISOString(),
      };
      if (data.provider !== undefined) patch.provider = data.provider;
      if (data.smtp_host !== undefined) patch.smtp_host = data.smtp_host;
      if (data.smtp_port !== undefined) patch.smtp_port = data.smtp_port;
      if (data.smtp_secure !== undefined) patch.smtp_secure = data.smtp_secure;
      if (data.imap_host !== undefined) patch.imap_host = data.imap_host;
      if (data.imap_port !== undefined) patch.imap_port = data.imap_port;
      if (data.imap_secure !== undefined) patch.imap_secure = data.imap_secure;
      if (encrypted !== undefined) patch.encrypted_credentials = encrypted;
      if (data.daily_limit !== undefined) patch.daily_limit = data.daily_limit;
      if (data.signature_html !== undefined) patch.signature_html = data.signature_html;
      if (data.auto_reply_enabled !== undefined) patch.auto_reply_enabled = data.auto_reply_enabled;
      if (data.is_default !== undefined) patch.is_default = data.is_default;
      if (data.status !== undefined) patch.status = data.status;
      if (data.last_error !== undefined) patch.last_error = data.last_error;
      const upd = await this.db()
        .from('email_accounts')
        .update(patch)
        .eq('id', (existingRes.data as EmailAccount).id)
        .select('*')
        .single();
      return this.assertOk<EmailAccount>(upd);
    }

    const existingList = await this.listAccounts();
    const res = await this.db()
      .from('email_accounts')
      .insert({
        company_id: this.companyId,
        email: normalizedEmail,
        display_name: data.display_name,
        provider: data.provider || 'gmail',
        smtp_host: data.smtp_host || 'smtp.gmail.com',
        smtp_port: data.smtp_port || 465,
        smtp_secure: data.smtp_secure ?? true,
        imap_host: data.imap_host || 'imap.gmail.com',
        imap_port: data.imap_port || 993,
        imap_secure: data.imap_secure ?? true,
        encrypted_credentials: encrypted || null,
        status: data.status || 'active',
        enabled: true,
        is_default: data.is_default ?? existingList.length === 0,
        daily_limit: data.daily_limit ?? 80,
        signature_html: data.signature_html || '',
        auto_reply_enabled: data.auto_reply_enabled ?? false,
        last_error: data.last_error || '',
      })
      .select('*')
      .single();
    return this.assertOk<EmailAccount>(res);
  }

  async updateAccount(id: string, patch: Partial<EmailAccount>): Promise<EmailAccount> {
    if (patch.is_default) {
      await this.db()
        .from('email_accounts')
        .update({ is_default: false })
        .eq('company_id', this.companyId);
    }
    const res = await this.db()
      .from('email_accounts')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .single();
    return this.assertOk<EmailAccount>(res, 'Không tìm thấy tài khoản Email.');
  }

  async deleteAccount(id: string): Promise<void> {
    const res = await this.db().from('email_accounts').delete().eq('id', id);
    if (res.error) throw new AppError(res.error.message, 500, 'SUPABASE_ERROR');
  }

  async incrementAccountSent(id: string): Promise<void> {
    const acc = await this.getAccount(id);
    if (!acc) return;
    const today = getTodayVnDate();
    const base = acc.last_sent_date === today ? acc.sent_today : 0;
    await this.updateAccount(id, { sent_today: base + 1, last_sent_date: today });
  }

  // ---- Contacts ----
  async listContacts(): Promise<EmailContact[]> {
    const all: EmailContact[] = [];
    const pageSize = 1000;
    let from = 0;
    while (true) {
      const res = await this.db()
        .from('email_contacts')
        .select('*')
        .eq('company_id', this.companyId)
        .order('created_at', { ascending: false })
        .range(from, from + pageSize - 1);
      const batch = this.assertOk<EmailContact[]>(res);
      all.push(...batch);
      if (batch.length < pageSize) break;
      from += pageSize;
    }
    return all;
  }

  async upsertContacts(
    items: {
      email: string;
      full_name?: string;
      company_name?: string;
      phone?: string;
      tags?: string[];
      custom_vars?: Record<string, string>;
      source?: string;
    }[]
  ): Promise<EmailContact[]> {
    const clean = items
      .map((i) => ({
        company_id: this.companyId,
        email: i.email.trim().toLowerCase(),
        full_name: (i.full_name || '').trim(),
        company_name: (i.company_name || '').trim(),
        phone: (i.phone || '').trim(),
        tags: i.tags || [],
        custom_vars: i.custom_vars || {},
        source: i.source || 'manual',
      }))
      .filter((i) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(i.email));

    if (clean.length === 0) return [];
    const dedup = Array.from(new Map(clean.map((c) => [c.email, c])).values());
    const res = await this.db()
      .from('email_contacts')
      .upsert(dedup, { onConflict: 'company_id,email' })
      .select('*');
    return this.assertOk<EmailContact[]>(res);
  }

  async updateContact(id: string, patch: Partial<EmailContact>): Promise<EmailContact> {
    const res = await this.db()
      .from('email_contacts')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .single();
    return this.assertOk<EmailContact>(res, 'Không tìm thấy liên hệ Email.');
  }

  async markContactUnsubscribedByEmail(email: string): Promise<void> {
    const clean = email.trim().toLowerCase();
    await this.db()
      .from('email_contacts')
      .update({
        is_unsubscribed: true,
        unsubscribed_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('company_id', this.companyId)
      .eq('email', clean);

    await this.db()
      .from('email_campaign_enrollments')
      .update({ status: 'unsubscribed', updated_at: new Date().toISOString() })
      .eq('company_id', this.companyId)
      .eq('contact_email', clean)
      .eq('status', 'active');
  }

  async deleteContact(id: string): Promise<void> {
    const res = await this.db().from('email_contacts').delete().eq('id', id);
    if (res.error) throw new AppError(res.error.message, 500, 'SUPABASE_ERROR');
  }

  // ---- Campaigns, Steps & Enrollments ----
  async listCampaigns(): Promise<EmailCampaign[]> {
    const [campRes, stepsRes] = await Promise.all([
      this.db()
        .from('email_campaigns')
        .select('*')
        .eq('company_id', this.companyId)
        .order('created_at', { ascending: false }),
      this.db()
        .from('email_campaign_steps')
        .select('*')
        .eq('company_id', this.companyId)
        .order('step_order', { ascending: true }),
    ]);
    const camps = this.assertOk<EmailCampaign[]>(campRes);
    const steps = this.assertOk<EmailCampaignStep[]>(stepsRes);
    const stepMap = new Map<string, EmailCampaignStep[]>();
    for (const s of steps) {
      const list = stepMap.get(s.campaign_id) || [];
      list.push(s);
      stepMap.set(s.campaign_id, list);
    }
    return camps.map((c) => ({ ...c, steps: stepMap.get(c.id) || [] }));
  }

  async getCampaign(id: string): Promise<EmailCampaign | null> {
    const [campRes, stepsRes] = await Promise.all([
      this.db().from('email_campaigns').select('*').eq('id', id).maybeSingle(),
      this.db()
        .from('email_campaign_steps')
        .select('*')
        .eq('campaign_id', id)
        .order('step_order', { ascending: true }),
    ]);
    if (campRes.error) throw new AppError(campRes.error.message, 500, 'SUPABASE_ERROR');
    if (!campRes.data) return null;
    const camp = campRes.data as EmailCampaign;
    return { ...camp, steps: (stepsRes.data as EmailCampaignStep[]) || [] };
  }

  async findCampaignByApprovalId(approvalId: string): Promise<EmailCampaign | null> {
    const res = await this.db()
      .from('email_campaigns')
      .select('*')
      .eq('approval_id', approvalId)
      .maybeSingle();
    if (res.error) return null;
    return res.data as EmailCampaign | null;
  }

  async createCampaign(input: {
    title: string;
    status: EmailCampaign['status'];
    approval_id?: string | null;
    account_ids: string[];
    targets: EmailCampaign['targets'];
    stop_on_reply: boolean;
    track_opens: boolean;
    track_clicks: boolean;
    auto_reply_enabled: boolean;
    auto_reply_instructions?: string;
    start_time?: string;
    end_time?: string;
    daily_limit?: number;
    min_delay_sec?: number;
    max_delay_sec?: number;
    steps: {
      step_order: number;
      delay_days: number;
      delay_hours: number;
      condition: EmailCampaignStep['condition'];
      subject: string;
      variant_subject?: string;
      body_html: string;
    }[];
  }): Promise<EmailCampaign> {
    const existing = await this.listCampaigns();
    const code = `EM-${String(existing.length + 1).padStart(3, '0')}`;

    const campRes = await this.db()
      .from('email_campaigns')
      .insert({
        company_id: this.companyId,
        code,
        title: input.title,
        status: input.status,
        approval_id: input.approval_id ?? null,
        account_ids: input.account_ids,
        targets: input.targets,
        stop_on_reply: input.stop_on_reply,
        track_opens: input.track_opens,
        track_clicks: input.track_clicks,
        auto_reply_enabled: input.auto_reply_enabled,
        auto_reply_instructions: input.auto_reply_instructions || '',
        start_time: input.start_time || '07:00',
        end_time: input.end_time || '21:00',
        daily_limit: input.daily_limit ?? 80,
        min_delay_sec: input.min_delay_sec ?? 30,
        max_delay_sec: input.max_delay_sec ?? 75,
        target_count: input.targets.length,
        created_by: 'director',
      })
      .select('*')
      .single();

    const camp = this.assertOk<EmailCampaign>(campRes);

    // Insert steps
    const stepRows = input.steps.map((s, idx) => ({
      company_id: this.companyId,
      campaign_id: camp.id,
      step_order: s.step_order || idx + 1,
      delay_days: s.delay_days ?? 0,
      delay_hours: s.delay_hours ?? 0,
      condition: s.condition || 'if_not_replied',
      subject: s.subject,
      variant_subject: s.variant_subject || '',
      body_html: s.body_html,
    }));
    const stepsIns = await this.db().from('email_campaign_steps').insert(stepRows).select('*');
    const savedSteps = this.assertOk<EmailCampaignStep[]>(stepsIns);

    // Create enrollments for all targets
    const nowIso = new Date().toISOString();
    const enrollRows = input.targets
      .map((t) => ({
        company_id: this.companyId,
        campaign_id: camp.id,
        contact_email: t.email.trim().toLowerCase(),
        contact_name: (t.name || '').trim(),
        custom_vars: {
          ...(t.custom_vars || {}),
          ...(t.company ? { company: t.company } : {}),
          ...(t.phone ? { phone: t.phone } : {}),
        },
        current_step: 0,
        status: 'active',
        next_send_at: nowIso,
      }))
      .filter((r) => Boolean(r.contact_email));

    if (enrollRows.length > 0) {
      await this.db()
        .from('email_campaign_enrollments')
        .upsert(enrollRows, { onConflict: 'campaign_id,contact_email' });
    }

    return { ...camp, steps: savedSteps };
  }

  async updateCampaign(id: string, patch: Partial<EmailCampaign>): Promise<EmailCampaign> {
    const { steps: _s, ...cleanPatch } = patch as EmailCampaign;
    const res = await this.db()
      .from('email_campaigns')
      .update({ ...cleanPatch, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .single();
    return this.assertOk<EmailCampaign>(res, 'Không tìm thấy chiến dịch Email.');
  }

  async listEnrollments(campaignId: string): Promise<EmailCampaignEnrollment[]> {
    const res = await this.db()
      .from('email_campaign_enrollments')
      .select('*')
      .eq('campaign_id', campaignId)
      .order('created_at', { ascending: true });
    return this.assertOk<EmailCampaignEnrollment[]>(res);
  }

  async updateEnrollment(id: string, patch: Partial<EmailCampaignEnrollment>): Promise<void> {
    await this.db()
      .from('email_campaign_enrollments')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', id);
  }

  // ---- Logs & Tracking ----
  async listCampaignLogs(campaignId?: string, limit = 300): Promise<EmailCampaignLog[]> {
    let q = this.db()
      .from('email_campaign_logs')
      .select('*')
      .eq('company_id', this.companyId)
      .order('sent_at', { ascending: false })
      .limit(limit);
    if (campaignId) q = q.eq('campaign_id', campaignId);
    const res = await this.db().from('email_campaign_logs').select('*').limit(0);
    void res;
    const finalRes = await q;
    return this.assertOk<EmailCampaignLog[]>(finalRes);
  }

  async createCampaignLog(
    data: Omit<
      EmailCampaignLog,
      'id' | 'company_id' | 'sent_at' | 'opened_at' | 'last_opened_at' | 'open_count' | 'clicked_at' | 'click_count' | 'replied_at'
    > & { company_id?: string }
  ): Promise<EmailCampaignLog> {
    const res = await this.db()
      .from('email_campaign_logs')
      .insert({
        ...data,
        company_id: data.company_id || this.companyId,
      })
      .select('*')
      .single();
    return this.assertOk<EmailCampaignLog>(res);
  }

  async recordEmailOpen(trackingToken: string): Promise<EmailCampaignLog | null> {
    const res = await this.db()
      .from('email_campaign_logs')
      .select('*')
      .eq('tracking_token', trackingToken)
      .maybeSingle();
    const log = res.data as EmailCampaignLog | null;
    if (!log) return null;

    const nowIso = new Date().toISOString();
    const isFirstOpen = !log.opened_at;
    const nextStatus =
      log.status === 'replied' || log.status === 'clicked' ? log.status : 'opened';

    await this.db()
      .from('email_campaign_logs')
      .update({
        opened_at: log.opened_at || nowIso,
        last_opened_at: nowIso,
        open_count: (log.open_count || 0) + 1,
        status: nextStatus,
      })
      .eq('id', log.id);

    // Update email_messages open counter
    await this.db()
      .from('email_messages')
      .update({
        opened_at: log.opened_at || nowIso,
        open_count: (log.open_count || 0) + 1,
      })
      .eq('tracking_token', trackingToken);

    // Update thread open badge
    const thrRes = await this.db()
      .from('email_threads')
      .select('id, open_count')
      .eq('company_id', log.company_id)
      .eq('contact_email', log.recipient_email)
      .order('last_message_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (thrRes.data) {
      const thr = thrRes.data as { id: string; open_count: number };
      await this.db()
        .from('email_threads')
        .update({ has_opened: true, open_count: (thr.open_count || 0) + 1 })
        .eq('id', thr.id);
    }

    if (log.campaign_id) {
      await this.db()
        .from('email_campaign_enrollments')
        .update({ has_opened: true, updated_at: nowIso })
        .eq('campaign_id', log.campaign_id)
        .eq('contact_email', log.recipient_email);

      if (isFirstOpen) {
        const camp = await this.getCampaign(log.campaign_id);
        if (camp) {
          await this.updateCampaign(camp.id, { open_count: (camp.open_count || 0) + 1 });
        }
      }
    }

    return log;
  }

  async recordEmailClick(trackingToken: string): Promise<EmailCampaignLog | null> {
    const res = await this.db()
      .from('email_campaign_logs')
      .select('*')
      .eq('tracking_token', trackingToken)
      .maybeSingle();
    const log = res.data as EmailCampaignLog | null;
    if (!log) return null;

    const nowIso = new Date().toISOString();
    const isFirstClick = !log.clicked_at;
    const nextStatus = log.status === 'replied' ? 'replied' : 'clicked';

    await this.db()
      .from('email_campaign_logs')
      .update({
        clicked_at: log.clicked_at || nowIso,
        opened_at: log.opened_at || nowIso,
        last_opened_at: nowIso,
        click_count: (log.click_count || 0) + 1,
        open_count: Math.max(1, log.open_count || 0),
        status: nextStatus,
      })
      .eq('id', log.id);

    await this.db()
      .from('email_messages')
      .update({ clicked_at: log.clicked_at || nowIso, opened_at: log.opened_at || nowIso })
      .eq('tracking_token', trackingToken);

    const thrRes = await this.db()
      .from('email_threads')
      .select('id')
      .eq('company_id', log.company_id)
      .eq('contact_email', log.recipient_email)
      .order('last_message_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (thrRes.data) {
      await this.db()
        .from('email_threads')
        .update({ has_clicked: true, has_opened: true })
        .eq('id', (thrRes.data as { id: string }).id);
    }

    if (log.campaign_id) {
      await this.db()
        .from('email_campaign_enrollments')
        .update({ has_clicked: true, has_opened: true, updated_at: nowIso })
        .eq('campaign_id', log.campaign_id)
        .eq('contact_email', log.recipient_email);

      if (isFirstClick) {
        const camp = await this.getCampaign(log.campaign_id);
        if (camp) {
          await this.updateCampaign(camp.id, { click_count: (camp.click_count || 0) + 1 });
        }
      }
    }

    return log;
  }

  async findMatchingLogForReply(params: {
    inReplyTo?: string | null;
    references?: string[];
    fromEmail: string;
    accountId: string;
  }): Promise<EmailCampaignLog | null> {
    const candidates = [params.inReplyTo, ...(params.references || [])]
      .filter((x): x is string => Boolean(x && x.trim()))
      .map((x) => x.trim());

    if (candidates.length > 0) {
      const res = await this.db()
        .from('email_campaign_logs')
        .select('*')
        .in('message_id', candidates)
        .limit(1)
        .maybeSingle();
      if (res.data) return res.data as EmailCampaignLog;
    }

    // Fallback: latest outbound log to this contact from this account
    const fallback = await this.db()
      .from('email_campaign_logs')
      .select('*')
      .eq('account_id', params.accountId)
      .eq('recipient_email', params.fromEmail.trim().toLowerCase())
      .order('sent_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    return (fallback.data as EmailCampaignLog | null) || null;
  }

  async markLogAndCampaignReplied(log: EmailCampaignLog): Promise<void> {
    const nowIso = new Date().toISOString();
    const isFirstReply = !log.replied_at;

    await this.db()
      .from('email_campaign_logs')
      .update({
        replied_at: log.replied_at || nowIso,
        status: 'replied',
      })
      .eq('id', log.id);

    if (log.campaign_id) {
      const camp = await this.getCampaign(log.campaign_id);
      if (camp) {
        await this.db()
          .from('email_campaign_enrollments')
          .update({
            has_replied: true,
            status: camp.stop_on_reply ? 'replied' : 'active',
            updated_at: nowIso,
          })
          .eq('campaign_id', camp.id)
          .eq('contact_email', log.recipient_email);

        if (isFirstReply) {
          await this.updateCampaign(camp.id, { reply_count: (camp.reply_count || 0) + 1 });
        }
      }
    }
  }

  // ---- Inbox Threads & Messages ----
  async listThreads(filter?: { accountId?: string; campaignId?: string }): Promise<EmailThread[]> {
    let q = this.db()
      .from('email_threads')
      .select('*')
      .eq('company_id', this.companyId)
      .order('last_message_at', { ascending: false })
      .limit(200);
    if (filter?.accountId) q = q.eq('account_id', filter.accountId);
    if (filter?.campaignId) q = q.eq('campaign_id', filter.campaignId);
    const res = await q;
    const threads = this.assertOk<EmailThread[]>(res);

    const [accounts, campaigns] = await Promise.all([this.listAccounts(), this.listCampaigns()]);
    const accMap = new Map(accounts.map((a) => [a.id, a]));
    const campMap = new Map(campaigns.map((c) => [c.id, c]));

    return threads.map((t) => {
      const acc = accMap.get(t.account_id);
      return {
        ...t,
        account_email: acc?.email || '',
        account_name: acc?.display_name || '',
        campaign_title: t.campaign_id ? campMap.get(t.campaign_id)?.title || null : null,
      };
    });
  }

  async getThread(id: string): Promise<EmailThread | null> {
    const res = await this.db().from('email_threads').select('*').eq('id', id).maybeSingle();
    if (res.error) throw new AppError(res.error.message, 500, 'SUPABASE_ERROR');
    return res.data as EmailThread | null;
  }

  async upsertThread(data: {
    account_id: string;
    campaign_id?: string | null;
    contact_email: string;
    contact_name?: string;
    subject: string;
    last_message_id?: string | null;
    last_snippet?: string;
    last_message_at?: string;
    unread_delta?: number;
    has_replied?: boolean;
  }): Promise<EmailThread> {
    const contactEmail = data.contact_email.trim().toLowerCase();
    const normSubject = normalizeEmailSubject(data.subject);

    const existingRes = await this.db()
      .from('email_threads')
      .select('*')
      .eq('account_id', data.account_id)
      .eq('contact_email', contactEmail)
      .eq('subject', normSubject)
      .maybeSingle();

    const nowIso = data.last_message_at || new Date().toISOString();

    if (existingRes.data) {
      const cur = existingRes.data as EmailThread;
      const patch: Record<string, unknown> = {
        last_snippet: data.last_snippet ?? cur.last_snippet,
        last_message_at: nowIso,
        updated_at: new Date().toISOString(),
      };
      if (data.last_message_id) patch.last_message_id = data.last_message_id;
      if (data.contact_name && !cur.contact_name) patch.contact_name = data.contact_name;
      if (data.campaign_id && !cur.campaign_id) patch.campaign_id = data.campaign_id;
      if (data.has_replied !== undefined) patch.has_replied = data.has_replied;
      if (data.unread_delta) patch.unread_count = (cur.unread_count || 0) + data.unread_delta;

      const upd = await this.db()
        .from('email_threads')
        .update(patch)
        .eq('id', cur.id)
        .select('*')
        .single();
      return this.assertOk<EmailThread>(upd);
    }

    const ins = await this.db()
      .from('email_threads')
      .insert({
        company_id: this.companyId,
        account_id: data.account_id,
        campaign_id: data.campaign_id || null,
        contact_email: contactEmail,
        contact_name: data.contact_name || '',
        subject: normSubject,
        last_message_id: data.last_message_id || null,
        last_snippet: data.last_snippet || '',
        last_message_at: nowIso,
        unread_count: Math.max(0, data.unread_delta || 0),
        has_replied: Boolean(data.has_replied),
      })
      .select('*')
      .single();
    return this.assertOk<EmailThread>(ins);
  }

  async updateThread(id: string, patch: Partial<EmailThread>): Promise<EmailThread> {
    const res = await this.db()
      .from('email_threads')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .single();
    return this.assertOk<EmailThread>(res);
  }

  async listThreadMessages(threadId: string): Promise<EmailMessage[]> {
    const res = await this.db()
      .from('email_messages')
      .select('*')
      .eq('thread_id', threadId)
      .order('created_at', { ascending: true });
    return this.assertOk<EmailMessage[]>(res);
  }

  async addThreadMessage(data: {
    thread_id: string;
    direction: EmailMessage['direction'];
    sender_email: string;
    sender_name: string;
    recipient_email: string;
    subject: string;
    body_html: string;
    body_text: string;
    message_id?: string | null;
    in_reply_to?: string | null;
    tracking_token?: string | null;
    created_at?: string;
  }): Promise<EmailMessage | null> {
    if (data.message_id) {
      const existing = await this.db()
        .from('email_messages')
        .select('id')
        .eq('thread_id', data.thread_id)
        .eq('message_id', data.message_id)
        .maybeSingle();
      if (existing.data) return null;
    }

    const res = await this.db()
      .from('email_messages')
      .insert({
        company_id: this.companyId,
        thread_id: data.thread_id,
        direction: data.direction,
        sender_email: data.sender_email,
        sender_name: data.sender_name,
        recipient_email: data.recipient_email,
        subject: data.subject,
        body_html: data.body_html,
        body_text: data.body_text,
        message_id: data.message_id || null,
        in_reply_to: data.in_reply_to || null,
        tracking_token: data.tracking_token || null,
        created_at: data.created_at || new Date().toISOString(),
      })
      .select('*')
      .single();
    if (res.error) return null;
    return res.data as EmailMessage;
  }

  // ---- Summary Analytics ----
  async getSummary() {
    const [settings, accounts, campaigns, logs, contacts] = await Promise.all([
      this.getEmailSettings(),
      this.listAccounts(),
      this.listCampaigns(),
      this.listCampaignLogs(undefined, 1000),
      this.listContacts(),
    ]);

    const activeAccounts = accounts.filter((a) => a.status === 'active' && a.enabled);
    const dailyCap = activeAccounts.reduce((s, a) => s + (a.daily_limit || 0), 0);
    const sentToday = accounts.reduce((s, a) => s + (a.sent_today || 0), 0);

    const sentLogs = logs.filter((l) => l.status !== 'failed');
    const totalSent = sentLogs.length;
    const totalOpened = sentLogs.filter((l) => Boolean(l.opened_at) || l.open_count > 0).length;
    const totalClicked = sentLogs.filter((l) => Boolean(l.clicked_at) || l.click_count > 0).length;
    const totalReplied = sentLogs.filter((l) => Boolean(l.replied_at) || l.status === 'replied').length;

    const openRate = totalSent > 0 ? Math.round((totalOpened / totalSent) * 100) : null;
    const clickRate = totalSent > 0 ? Math.round((totalClicked / totalSent) * 100) : null;
    const replyRate = totalSent > 0 ? Math.round((totalReplied / totalSent) * 100) : null;

    // 7-day chart
    const days: { date: string; label: string; sent: number; opened: number; replied: number }[] = [];
    const nowVn = new Date(Date.now() + 7 * 3600 * 1000);
    for (let i = 6; i >= 0; i--) {
      const d = new Date(nowVn);
      d.setUTCDate(nowVn.getUTCDate() - i);
      const iso = d.toISOString().slice(0, 10);
      days.push({
        date: iso,
        label: `${d.getUTCDate()}/${d.getUTCMonth() + 1}`,
        sent: 0,
        opened: 0,
        replied: 0,
      });
    }
    const dayMap = new Map(days.map((d) => [d.date, d]));
    for (const l of sentLogs) {
      const sentDay = new Date(new Date(l.sent_at).getTime() + 7 * 3600 * 1000).toISOString().slice(0, 10);
      if (dayMap.has(sentDay)) dayMap.get(sentDay)!.sent += 1;
      if (l.opened_at) {
        const openDay = new Date(new Date(l.opened_at).getTime() + 7 * 3600 * 1000).toISOString().slice(0, 10);
        if (dayMap.has(openDay)) dayMap.get(openDay)!.opened += 1;
      }
      if (l.replied_at) {
        const repDay = new Date(new Date(l.replied_at).getTime() + 7 * 3600 * 1000).toISOString().slice(0, 10);
        if (dayMap.has(repDay)) dayMap.get(repDay)!.replied += 1;
      }
    }

    return {
      global_paused: settings.email_global_paused,
      tracking_base_url: settings.email_tracking_base_url,
      online_accounts: activeAccounts.length,
      total_accounts: accounts.length,
      daily_cap: dailyCap,
      sent_today: sentToday,
      total_contacts: contacts.length,
      running_campaigns: campaigns.filter((c) => c.status === 'running').length,
      pending_campaigns: campaigns.filter((c) => c.status === 'pending_approval').length,
      completed_campaigns: campaigns.filter((c) => c.status === 'completed').length,
      total_campaigns: campaigns.length,
      total_sent: totalSent,
      total_opened: totalOpened,
      total_clicked: totalClicked,
      total_replied: totalReplied,
      open_rate: openRate,
      click_rate: clickRate,
      reply_rate: replyRate,
      daily_chart: days,
      accounts: accounts.map(sanitizeEmailAccount),
      recent_campaigns: campaigns.slice(0, 6),
    };
  }
}

export const emailRepo = new EmailRepository();
