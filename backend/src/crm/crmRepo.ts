import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { config } from '../config.js';
import { repo } from '../db/index.js';
import { emailRepo } from '../email/emailRepo.js';
import { AppError } from '../utils/errors.js';
import { zaloRepo } from '../zalo/zaloRepo.js';
import type {
  CrmActivity,
  CrmCustomer,
  CrmCustomerStatus,
  CrmCustomerType,
  CrmPipelineStage,
  CrmSourceChannel,
} from './types.js';

const DEFAULT_STAGES = [
  { stage_number: 1, name: 'Tiếp cận mới', short_name: 'Mới', color: '#64748b' },
  { stage_number: 2, name: 'Đã liên hệ / Gửi thông tin', short_name: 'Đã liên hệ', color: '#0056e0' },
  { stage_number: 3, name: 'Đang quan tâm / Tư vấn', short_name: 'Tư vấn', color: '#7c3aed' },
  { stage_number: 4, name: 'Thẩm định / Hoàn tất hồ sơ', short_name: 'Hồ sơ', color: '#d97706' },
  { stage_number: 5, name: 'Chốt thành công', short_name: 'Thành công', color: '#16a34a' },
  { stage_number: 6, name: 'Chăm sóc lại / Tạm hoãn', short_name: 'Chăm sóc lại', color: '#dc2626' },
];

class CrmRepository {
  private client: SupabaseClient | null = null;
  private companyId = config.defaultCompanyId;

  private db(): SupabaseClient {
    if (!config.useSupabase) {
      throw new AppError('CRM Khách hàng yêu cầu chế độ Supabase.', 400, 'SUPABASE_REQUIRED');
    }
    if (!this.client) {
      this.client = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
    }
    return this.client;
  }

  private assertOk<T>(res: { data: T | null; error: { message: string } | null }, notFound?: string): T {
    if (res.error) throw new AppError(`Lỗi Supabase CRM: ${res.error.message}`, 500, 'SUPABASE_ERROR');
    if (res.data === null) throw new AppError(notFound || 'Không tìm thấy dữ liệu khách hàng.', 404, 'NOT_FOUND');
    return res.data;
  }

  async listStages(): Promise<CrmPipelineStage[]> {
    const res = await this.db()
      .from('crm_pipeline_stages')
      .select('*')
      .eq('company_id', this.companyId)
      .order('stage_number', { ascending: true });
    let rows = this.assertOk<CrmPipelineStage[]>(res);

    if (rows.length === 0) {
      const ins = await this.db()
        .from('crm_pipeline_stages')
        .insert(
          DEFAULT_STAGES.map((s) => ({
            company_id: this.companyId,
            stage_number: s.stage_number,
            name: s.name,
            short_name: s.short_name,
            color: s.color,
            sort_order: s.stage_number,
          }))
        )
        .select('*');
      rows = this.assertOk<CrmPipelineStage[]>(ins);
    }
    return rows;
  }

  async updateStage(id: string, patch: { name?: string; short_name?: string; color?: string }): Promise<CrmPipelineStage> {
    const res = await this.db()
      .from('crm_pipeline_stages')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .single();
    return this.assertOk<CrmPipelineStage>(res);
  }

  async listCustomers(): Promise<CrmCustomer[]> {
    const [custRes, agents] = await Promise.all([
      this.db()
        .from('crm_customers')
        .select('*')
        .eq('company_id', this.companyId)
        .order('updated_at', { ascending: false }),
      repo.listAgents().catch(() => []),
    ]);
    const customers = this.assertOk<CrmCustomer[]>(custRes);
    const agentMap = new Map(agents.map((a) => [a.id, a.name]));
    const uids = Array.from(new Set(customers.map((c) => (c.zalo_uid || '').trim()).filter(Boolean)));
    const avatarMap = uids.length > 0 ? await this.loadZaloAvatars(uids) : new Map<string, string>();
    return customers.map((c) => ({
      ...c,
      avatar_url: c.zalo_uid ? avatarMap.get(c.zalo_uid.trim()) || null : null,
      assigned_agent_name: c.assigned_agent_id ? agentMap.get(c.assigned_agent_id) || undefined : undefined,
    }));
  }

  private avatarCache: { at: number; map: Map<string, string> } | null = null;

  /** Ảnh đại diện Zalo theo zalo_uid (từ hội thoại + danh bạ bạn bè + tài khoản Zalo), cache 30 giây. */
  private async loadZaloAvatars(uids?: string[]): Promise<Map<string, string>> {
    const now = Date.now();
    if (this.avatarCache && now - this.avatarCache.at < 30_000) {
      const missing = (uids || []).filter((u) => !this.avatarCache!.map.has(u));
      if (missing.length === 0) return this.avatarCache.map;
    }
    const map = new Map<string, string>(this.avatarCache && now - this.avatarCache.at < 30_000 ? this.avatarCache.map : undefined);
    try {
      const zaloCid = await zaloRepo.ensureCompanyId();
      const targetUids = uids && uids.length > 0 ? uids.slice(0, 500) : null;
      const friendsQ = this.db()
        .from('zalo_friends')
        .select('zalo_user_id,avatar')
        .eq('company_id', zaloCid)
        .not('avatar', 'is', null);
      const convsQ = this.db()
        .from('zalo_conversations')
        .select('peer_id,peer_avatar')
        .eq('company_id', zaloCid)
        .not('peer_avatar', 'is', null);
      const accsQ = this.db()
        .from('zalo_accounts')
        .select('zalo_uid,avatar')
        .eq('company_id', zaloCid)
        .not('avatar', 'is', null);

      const [friends, convs, accs] = await Promise.all([
        (targetUids ? friendsQ.in('zalo_user_id', targetUids) : friendsQ.limit(1000)),
        (targetUids ? convsQ.in('peer_id', targetUids) : convsQ.limit(1000)),
        (targetUids ? accsQ.in('zalo_uid', targetUids) : accsQ.limit(100)),
      ]);

      for (const a of (accs.data || []) as { zalo_uid: string; avatar: string | null }[]) {
        if (a.zalo_uid && a.avatar) map.set(String(a.zalo_uid).trim(), a.avatar);
      }
      for (const f of (friends.data || []) as { zalo_user_id: string; avatar: string | null }[]) {
        if (f.zalo_user_id && f.avatar) map.set(String(f.zalo_user_id).trim(), f.avatar);
      }
      // Ảnh từ hội thoại ưu tiên hơn (mới hơn)
      for (const c of (convs.data || []) as { peer_id: string; peer_avatar: string | null }[]) {
        if (c.peer_id && c.peer_avatar) map.set(String(c.peer_id).trim(), c.peer_avatar);
      }
    } catch {
      // không có ảnh thì dùng chữ cái đầu
    }
    this.avatarCache = { at: now, map };
    return map;
  }

  async getCustomer(id: string): Promise<CrmCustomer | null> {
    const res = await this.db().from('crm_customers').select('*').eq('id', id).maybeSingle();
    if (res.error) throw new AppError(res.error.message, 500, 'SUPABASE_ERROR');
    const cust = res.data as CrmCustomer | null;
    if (cust?.zalo_uid) {
      const avatars = await this.loadZaloAvatars([cust.zalo_uid.trim()]);
      cust.avatar_url = avatars.get(cust.zalo_uid.trim()) || null;
    }
    return cust;
  }

  async createCustomer(data: {
    full_name: string;
    phone?: string;
    email?: string;
    company_name?: string;
    customer_type?: CrmCustomerType;
    source_channel?: CrmSourceChannel;
    stage_number?: number;
    assigned_agent_id?: string | null;
    zalo_uid?: string;
    social_url?: string;
    estimated_value?: number;
    tags?: string[];
    category?: string;
    notes?: string;
    next_follow_up_at?: string | null;
  }): Promise<CrmCustomer> {
    const existing = await this.listCustomers();
    const maxCodeNum = existing.reduce((max, c) => {
      const m = /^KH-(\d+)$/i.exec(c.code || '');
      return m ? Math.max(max, Number(m[1])) : max;
    }, existing.length);
    const code = `KH-${String(maxCodeNum + 1).padStart(3, '0')}`;
    const stageNum = data.stage_number ?? 1;
    const status: CrmCustomerStatus = stageNum === 5 ? 'won' : stageNum === 6 ? 'lost' : 'active';

    const res = await this.db()
      .from('crm_customers')
      .insert({
        company_id: this.companyId,
        code,
        full_name: data.full_name.trim(),
        phone: (data.phone || '').trim(),
        email: (data.email || '').trim().toLowerCase(),
        company_name: (data.company_name || '').trim(),
        customer_type: data.customer_type || 'lead',
        source_channel: data.source_channel || 'manual',
        stage_number: stageNum,
        assigned_agent_id: data.assigned_agent_id || null,
        zalo_uid: (data.zalo_uid || '').trim(),
        social_url: (data.social_url || '').trim(),
        estimated_value: data.estimated_value ?? 0,
        tags: data.tags || [],
        category: (data.category || '').trim(),
        notes: (data.notes || '').trim(),
        status,
        last_contacted_at: new Date().toISOString(),
        next_follow_up_at: data.next_follow_up_at || null,
      })
      .select('*')
      .single();
    const created = this.assertOk<CrmCustomer>(res);

    await this.addActivity({
      customer_id: created.id,
      activity_type: 'stage_change',
      channel: created.source_channel,
      title: `Khởi tạo hồ sơ khách hàng ${created.code}`,
      content: `Nguồn: ${created.source_channel.toUpperCase()}${created.category ? ` · Danh mục: ${created.category}` : ''} · Bắt đầu tại chặng ${created.stage_number}.`,
      actor: 'Hệ thống CRM',
      to_stage: created.stage_number,
    });

    return created;
  }

  async importCustomers(input: {
    category: string;
    customer_type?: CrmCustomerType;
    source_channel?: CrmSourceChannel;
    stage_number?: number;
    default_label?: '' | 'Hot' | 'Warm' | 'Cool';
    duplicate_mode?: 'skip' | 'update';
    assigned_agent_id?: string | null;
    rows: {
      full_name: string;
      phone?: string;
      email?: string;
      company_name?: string;
      customer_type?: CrmCustomerType;
      stage_number?: number;
      estimated_value?: number;
      lead_label?: string;
      tags?: string[];
      notes?: string;
      zalo_uid?: string;
      social_url?: string;
    }[];
  }): Promise<{ added: number; updated: number; skipped: number; total: number; category: string }> {
    const category = input.category.trim();
    if (!category) throw new AppError('Tên danh mục dữ liệu không được để trống.', 400, 'BAD_REQUEST');

    const existing = await this.listCustomers();
    let maxCodeNum = existing.reduce((max, c) => {
      const m = /^KH-(\d+)$/i.exec(c.code || '');
      return m ? Math.max(max, Number(m[1])) : max;
    }, existing.length);

    const normPhone = (p: string) => {
      const digits = (p || '').replace(/\D+/g, '');
      if (digits.startsWith('84') && digits.length >= 10) return `0${digits.slice(2)}`;
      return digits;
    };

    const byPhone = new Map<string, CrmCustomer>();
    const byEmail = new Map<string, CrmCustomer>();
    const byZalo = new Map<string, CrmCustomer>();
    for (const c of existing) {
      const np = normPhone(c.phone);
      if (np) byPhone.set(np, c);
      if (c.email) byEmail.set(c.email.trim().toLowerCase(), c);
      if (c.zalo_uid) byZalo.set(c.zalo_uid.trim(), c);
    }

    const LEAD_SET = new Set(['hot', 'warm', 'cool']);
    const normalizeLeadLabel = (raw?: string): 'Hot' | 'Warm' | 'Cool' | '' => {
      const v = (raw || '').trim().toLowerCase();
      if (v === 'hot' || v === 'nóng') return 'Hot';
      if (v === 'warm' || v === 'ấm') return 'Warm';
      if (v === 'cool' || v === 'mát' || v === 'lạnh') return 'Cool';
      return '';
    };

    const toInsert: Record<string, unknown>[] = [];
    let updated = 0;
    let skipped = 0;
    const nowIso = new Date().toISOString();

    for (const row of input.rows) {
      const fullName = (row.full_name || '').trim();
      if (!fullName) {
        skipped += 1;
        continue;
      }

      const phone = (row.phone || '').trim();
      const email = (row.email || '').trim().toLowerCase();
      const zaloUid = (row.zalo_uid || '').trim();
      const np = normPhone(phone);

      const dup =
        (np ? byPhone.get(np) : undefined) ||
        (email ? byEmail.get(email) : undefined) ||
        (zaloUid ? byZalo.get(zaloUid) : undefined);

      const rowLead = normalizeLeadLabel(row.lead_label) || input.default_label || '';
      const rawExtraTags = (row.tags || []).map((t) => t.trim()).filter(Boolean);
      const mergedTags: string[] = [];
      for (const t of rawExtraTags) {
        if (!LEAD_SET.has(t.toLowerCase()) && !mergedTags.includes(t)) mergedTags.push(t);
      }
      if (rowLead) mergedTags.push(rowLead);

      if (dup) {
        if (input.duplicate_mode === 'update') {
          const nextTags = [...(dup.tags || [])];
          if (rowLead) {
            const withoutLead = nextTags.filter((t) => !LEAD_SET.has(t.toLowerCase()));
            withoutLead.push(rowLead);
            nextTags.splice(0, nextTags.length, ...withoutLead);
          }
          for (const t of rawExtraTags) {
            if (!nextTags.includes(t)) nextTags.push(t);
          }
          await this.updateCustomer(
            dup.id,
            {
              category,
              tags: nextTags,
              ...(row.company_name?.trim() ? { company_name: row.company_name.trim() } : {}),
              ...(row.notes?.trim()
                ? { notes: dup.notes ? `${dup.notes}\n[${category}] ${row.notes.trim()}` : row.notes.trim() }
                : {}),
            },
            'Import dữ liệu CRM'
          );
          updated += 1;
        } else {
          skipped += 1;
        }
        continue;
      }

      maxCodeNum += 1;
      const code = `KH-${String(maxCodeNum).padStart(3, '0')}`;
      const stageNum = row.stage_number ?? input.stage_number ?? 1;
      const status: CrmCustomerStatus = stageNum === 5 ? 'won' : stageNum === 6 ? 'lost' : 'active';

      const payload = {
        company_id: this.companyId,
        code,
        full_name: fullName,
        phone,
        email,
        company_name: (row.company_name || '').trim(),
        customer_type: row.customer_type || input.customer_type || 'lead',
        source_channel: input.source_channel || 'manual',
        stage_number: stageNum,
        assigned_agent_id: input.assigned_agent_id || null,
        zalo_uid: zaloUid,
        social_url: (row.social_url || '').trim(),
        estimated_value: row.estimated_value ?? 0,
        tags: mergedTags,
        category,
        notes: (row.notes || '').trim(),
        status,
        last_contacted_at: nowIso,
        next_follow_up_at: null,
      };
      toInsert.push(payload);

      // Register in-memory maps so duplicates inside the same CSV batch are also skipped cleanly
      const placeholder = { ...payload, id: code } as unknown as CrmCustomer;
      if (np) byPhone.set(np, placeholder);
      if (email) byEmail.set(email, placeholder);
      if (zaloUid) byZalo.set(zaloUid, placeholder);
    }

    let added = 0;
    for (let i = 0; i < toInsert.length; i += 100) {
      const chunk = toInsert.slice(i, i + 100);
      const res = await this.db().from('crm_customers').insert(chunk).select('id, code, source_channel, stage_number');
      const inserted = this.assertOk<{ id: string; code: string; source_channel: string; stage_number: number }[]>(res);
      added += inserted.length;

      if (inserted.length > 0) {
        await this.db()
          .from('crm_activities')
          .insert(
            inserted.map((c) => ({
              company_id: this.companyId,
              customer_id: c.id,
              activity_type: 'note',
              channel: c.source_channel,
              title: `Import vào danh mục "${category}" (${c.code})`,
              content: `Khởi tạo hàng loạt từ Import dữ liệu thuộc danh mục "${category}".`,
              actor: 'Import dữ liệu CRM',
              to_stage: c.stage_number,
            }))
          );
      }
    }

    return {
      added,
      updated,
      skipped,
      total: existing.length + added,
      category,
    };
  }

  async updateCustomer(id: string, patch: Partial<CrmCustomer>, actor = 'Giám đốc'): Promise<CrmCustomer> {
    const current = await this.getCustomer(id);
    if (!current) throw new AppError('Không tìm thấy khách hàng.', 404, 'NOT_FOUND');

    const nextPatch: Record<string, unknown> = {
      ...patch,
      updated_at: new Date().toISOString(),
    };

    // Sync status automatically if stage moves to Won (5) or Lost/Care (6)
    if (patch.stage_number !== undefined && patch.status === undefined) {
      if (patch.stage_number === 5) nextPatch.status = 'won';
      else if (patch.stage_number === 6) nextPatch.status = 'lost';
      else nextPatch.status = 'active';
    }

    const res = await this.db()
      .from('crm_customers')
      .update(nextPatch)
      .eq('id', id)
      .select('*')
      .single();
    const updated = this.assertOk<CrmCustomer>(res);

    if (patch.stage_number !== undefined && patch.stage_number !== current.stage_number) {
      const stages = await this.listStages();
      const fromName = stages.find((s) => s.stage_number === current.stage_number)?.name || `Chặng ${current.stage_number}`;
      const toName = stages.find((s) => s.stage_number === patch.stage_number)?.name || `Chặng ${patch.stage_number}`;
      await this.addActivity({
        customer_id: id,
        activity_type: 'stage_change',
        channel: updated.source_channel,
        title: `Chuyển chặng hành trình: ${fromName} → ${toName}`,
        content: `Cập nhật giai đoạn từ ${fromName} sang ${toName}.`,
        actor,
        from_stage: current.stage_number,
        to_stage: patch.stage_number,
      });
    }

    return updated;
  }

  async deleteCustomer(id: string): Promise<void> {
    const res = await this.db().from('crm_customers').delete().eq('id', id);
    if (res.error) throw new AppError(res.error.message, 500, 'SUPABASE_ERROR');
  }

  async listActivities(customerId: string): Promise<CrmActivity[]> {
    const res = await this.db()
      .from('crm_activities')
      .select('*')
      .eq('customer_id', customerId)
      .order('created_at', { ascending: false });
    return this.assertOk<CrmActivity[]>(res);
  }

  async addActivity(data: {
    customer_id: string;
    activity_type: CrmActivity['activity_type'];
    channel?: string;
    title: string;
    content?: string;
    actor?: string;
    from_stage?: number | null;
    to_stage?: number | null;
  }): Promise<CrmActivity> {
    const res = await this.db()
      .from('crm_activities')
      .insert({
        company_id: this.companyId,
        customer_id: data.customer_id,
        activity_type: data.activity_type,
        channel: data.channel || '',
        title: data.title.trim(),
        content: (data.content || '').trim(),
        actor: data.actor || 'Giám đốc',
        from_stage: data.from_stage ?? null,
        to_stage: data.to_stage ?? null,
      })
      .select('*')
      .single();

    await this.db()
      .from('crm_customers')
      .update({
        last_contacted_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', data.customer_id);

    return this.assertOk<CrmActivity>(res);
  }

  async syncFromZaloAndEmail(): Promise<{ added: number; total: number }> {
    const [existing, zaloConvs, emailContacts] = await Promise.all([
      this.listCustomers(),
      zaloRepo.listConversations().catch(() => []),
      emailRepo.listContacts().catch(() => []),
    ]);

    const byZaloUid = new Set(existing.map((c) => c.zalo_uid).filter(Boolean));
    const byPhone = new Set(existing.map((c) => c.phone).filter(Boolean));
    const byEmail = new Set(existing.map((c) => c.email.toLowerCase()).filter(Boolean));

    let added = 0;

    // 1. Direct Zalo Conversations
    for (const conv of zaloConvs) {
      if (conv.conversation_type !== 'DIRECT') continue;
      if (byZaloUid.has(conv.peer_id)) continue;
      if (conv.peer_phone && byPhone.has(conv.peer_phone)) continue;

      const stage = conv.pipeline_stage && conv.pipeline_stage >= 1 && conv.pipeline_stage <= 6 ? conv.pipeline_stage : 2;
      await this.createCustomer({
        full_name: conv.peer_name || 'Khách hàng Zalo',
        phone: conv.peer_phone || '',
        customer_type: 'lead',
        source_channel: 'zalo',
        stage_number: stage,
        zalo_uid: conv.peer_id,
        tags: conv.lead_label ? [conv.lead_label] : ['Zalo Inbox'],
        notes: conv.last_message ? `Tin nhắn gần nhất: ${conv.last_message.slice(0, 120)}` : '',
      });
      byZaloUid.add(conv.peer_id);
      if (conv.peer_phone) byPhone.add(conv.peer_phone);
      added += 1;
    }

    // 2. Email Contacts
    for (const ec of emailContacts) {
      const cleanEmail = ec.email.trim().toLowerCase();
      if (!cleanEmail || byEmail.has(cleanEmail)) continue;
      if (ec.phone && byPhone.has(ec.phone)) continue;

      await this.createCustomer({
        full_name: ec.full_name || cleanEmail.split('@')[0],
        email: cleanEmail,
        phone: ec.phone || '',
        company_name: ec.company_name || '',
        customer_type: 'lead',
        source_channel: 'email',
        stage_number: 1,
        tags: ec.tags || ['Email Lead'],
      });
      byEmail.add(cleanEmail);
      added += 1;
    }

    const total = (await this.listCustomers()).length;
    return total ? { added, total } : { added, total: 0 };
  }

  async listByIds(ids: string[]): Promise<CrmCustomer[]> {
    const out: CrmCustomer[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const res = await this.db()
        .from('crm_customers')
        .select('*')
        .eq('company_id', this.companyId)
        .in('id', ids.slice(i, i + 100));
      out.push(...this.assertOk<CrmCustomer[]>(res));
    }
    return out;
  }

  async deleteMany(ids: string[]): Promise<number> {
    let removed = 0;
    for (let i = 0; i < ids.length; i += 100) {
      const res = await this.db()
        .from('crm_customers')
        .delete()
        .eq('company_id', this.companyId)
        .in('id', ids.slice(i, i + 100))
        .select('id');
      removed += this.assertOk<{ id: string }[]>(res).length;
    }
    return removed;
  }

  static normPhone(p: string | null | undefined): string {
    const digits = (p || '').replace(/\D+/g, '');
    if (digits.startsWith('84') && digits.length >= 10) return `0${digits.slice(2)}`;
    return digits;
  }

  /** Nhóm khách trùng nhau theo SĐT / email / Zalo UID (nối chuỗi: A trùng B, B trùng C => 1 nhóm). */
  async findDuplicateGroups(): Promise<
    { reasons: ('phone' | 'email' | 'zalo')[]; customers: CrmCustomer[] }[]
  > {
    const all = await this.listCustomers();
    const parent = new Map<string, string>();
    const find = (x: string): string => {
      let r = x;
      while (parent.get(r) !== r) r = parent.get(r)!;
      let c = x;
      while (parent.get(c) !== r) {
        const n = parent.get(c)!;
        parent.set(c, r);
        c = n;
      }
      return r;
    };
    for (const c of all) parent.set(c.id, c.id);
    const seen = new Map<string, { id: string; kind: 'phone' | 'email' | 'zalo' }>();
    const kindsByRoot = new Map<string, Set<'phone' | 'email' | 'zalo'>>();
    const links: { a: string; b: string; kind: 'phone' | 'email' | 'zalo' }[] = [];
    for (const c of all) {
      const keys: { k: string; kind: 'phone' | 'email' | 'zalo' }[] = [];
      const np = CrmRepository.normPhone(c.phone);
      if (np.length >= 9) keys.push({ k: `p:${np}`, kind: 'phone' });
      const em = (c.email || '').trim().toLowerCase();
      if (em) keys.push({ k: `e:${em}`, kind: 'email' });
      const zu = (c.zalo_uid || '').trim();
      if (zu) keys.push({ k: `z:${zu}`, kind: 'zalo' });
      for (const { k, kind } of keys) {
        const prev = seen.get(k);
        if (prev) links.push({ a: prev.id, b: c.id, kind });
        else seen.set(k, { id: c.id, kind });
      }
    }
    for (const l of links) {
      const ra = find(l.a);
      const rb = find(l.b);
      if (ra !== rb) parent.set(rb, ra);
    }
    for (const l of links) {
      const r = find(l.a);
      if (!kindsByRoot.has(r)) kindsByRoot.set(r, new Set());
      kindsByRoot.get(r)!.add(l.kind);
    }
    const groups = new Map<string, CrmCustomer[]>();
    for (const c of all) {
      const r = find(c.id);
      if (!groups.has(r)) groups.set(r, []);
      groups.get(r)!.push(c);
    }
    return Array.from(groups.entries())
      .filter(([, list]) => list.length > 1)
      .map(([root, list]) => ({
        reasons: Array.from(kindsByRoot.get(root) || []),
        customers: list.sort((a, b) => (a.created_at || '').localeCompare(b.created_at || '')),
      }))
      .sort((a, b) => b.customers.length - a.customers.length)
      .slice(0, 200);
  }

  /** Gộp các hồ sơ trùng vào hồ sơ chính: điền ô trống, gộp nhãn/ghi chú, chuyển lịch sử, rồi xóa hồ sơ trùng. */
  async mergeCustomers(primaryId: string, duplicateIds: string[], actor = 'Giám đốc'): Promise<CrmCustomer> {
    const dupIds = Array.from(new Set(duplicateIds.filter((d) => d !== primaryId)));
    if (dupIds.length === 0) throw new AppError('Cần chọn ít nhất 1 hồ sơ trùng để gộp.', 400, 'BAD_REQUEST');
    const rows = await this.listByIds([primaryId, ...dupIds]);
    const primary = rows.find((r) => r.id === primaryId);
    const dups = dupIds.map((id) => rows.find((r) => r.id === id)).filter((r): r is CrmCustomer => Boolean(r));
    if (!primary) throw new AppError('Không tìm thấy hồ sơ chính.', 404, 'NOT_FOUND');
    if (dups.length !== dupIds.length) throw new AppError('Có hồ sơ trùng không còn tồn tại.', 404, 'NOT_FOUND');

    const LEAD = ['hot', 'warm', 'cool'];
    const patch: Record<string, unknown> = {};
    for (const f of ['phone', 'email', 'company_name', 'zalo_uid', 'social_url', 'category'] as const) {
      if (!(primary[f] || '').trim()) {
        const v = dups.map((d) => (d[f] || '').trim()).find(Boolean);
        if (v) patch[f] = f === 'email' ? v.toLowerCase() : v;
      }
    }
    if (!primary.assigned_agent_id) {
      const a = dups.find((d) => d.assigned_agent_id)?.assigned_agent_id;
      if (a) patch.assigned_agent_id = a;
    }
    const tags = [...(primary.tags || [])];
    for (const d of dups) {
      for (const t of d.tags || []) {
        if (LEAD.includes(t.toLowerCase())) {
          if (!tags.some((x) => LEAD.includes(x.toLowerCase()))) tags.push(t);
        } else if (!tags.includes(t)) tags.push(t);
      }
    }
    patch.tags = tags;
    const noteParts = [primary.notes || ''];
    for (const d of dups) {
      if ((d.notes || '').trim() && !noteParts.join('\n').includes(d.notes.trim())) {
        noteParts.push(`[Gộp từ ${d.code}] ${d.notes.trim()}`);
      }
    }
    patch.notes = noteParts.filter((x) => x.trim()).join('\n');
    patch.estimated_value = Math.max(Number(primary.estimated_value || 0), ...dups.map((d) => Number(d.estimated_value || 0)));
    const stage = Math.max(primary.stage_number, ...dups.map((d) => d.stage_number).filter((n) => n < 6));
    if (primary.stage_number < 5 && stage > primary.stage_number && stage <= 5) patch.stage_number = stage;
    const lastContacts = [primary.last_contacted_at, ...dups.map((d) => d.last_contacted_at)].filter(Boolean) as string[];
    if (lastContacts.length) patch.last_contacted_at = lastContacts.sort().slice(-1)[0];
    const follow = [primary.next_follow_up_at, ...dups.map((d) => d.next_follow_up_at)].filter(Boolean) as string[];
    if (follow.length) patch.next_follow_up_at = follow.sort()[0];

    const merged = await this.updateCustomer(primaryId, patch as Partial<CrmCustomer>, actor);

    for (let i = 0; i < dupIds.length; i += 100) {
      const mv = await this.db()
        .from('crm_activities')
        .update({ customer_id: primaryId })
        .in('customer_id', dupIds.slice(i, i + 100));
      if (mv.error) throw new AppError(`Lỗi chuyển lịch sử khi gộp: ${mv.error.message}`, 500, 'SUPABASE_ERROR');
    }
    await this.deleteMany(dupIds);
    await this.addActivity({
      customer_id: primaryId,
      activity_type: 'note',
      channel: merged.source_channel,
      title: `Gộp ${dups.length} hồ sơ trùng vào ${merged.code}`,
      content: `Đã gộp: ${dups.map((d) => `${d.code} (${d.full_name})`).join(', ')}.`,
      actor,
    });
    return merged;
  }

  async findByZaloPeer(peerId: string, phone?: string | null): Promise<CrmCustomer | null> {
    if (peerId) {
      const byUid = await this.db()
        .from('crm_customers')
        .select('*')
        .eq('company_id', this.companyId)
        .eq('zalo_uid', peerId)
        .limit(1)
        .maybeSingle();
      if (byUid.data) return byUid.data as CrmCustomer;
    }
    const cleanPhone = (phone || '').trim();
    if (cleanPhone) {
      const byPhone = await this.db()
        .from('crm_customers')
        .select('*')
        .eq('company_id', this.companyId)
        .eq('phone', cleanPhone)
        .limit(1)
        .maybeSingle();
      if (byPhone.data) return byPhone.data as CrmCustomer;
    }
    return null;
  }

  async syncFromZaloConversation(
    conv: {
      peer_id: string;
      peer_name: string;
      peer_phone?: string | null;
      lead_label?: string;
      pipeline_stage?: number;
      last_message?: string;
      conversation_type?: string;
    },
    opts?: { ensureExists?: boolean; leadLabel?: string; stageNumber?: number }
  ): Promise<CrmCustomer | null> {
    const existing = await this.findByZaloPeer(conv.peer_id, conv.peer_phone);
    const LEAD_TAG_POOL = new Set(['Hot', 'Warm', 'Cool', 'Quan tâm', 'Đã hẹn', 'Không phù hợp']);

    const effectiveLabel =
      opts?.leadLabel !== undefined ? opts.leadLabel.trim() : (conv.lead_label || '').trim();

    const mergeLeadTag = (currentTags: string[]) => {
      const kept = (currentTags || []).filter((t) => !LEAD_TAG_POOL.has(t));
      return effectiveLabel ? [...kept, effectiveLabel] : kept;
    };

    if (!existing) {
      if (!opts?.ensureExists) return null;
      const stage =
        opts?.stageNumber && opts.stageNumber >= 1 && opts.stageNumber <= 6
          ? opts.stageNumber
          : conv.pipeline_stage && conv.pipeline_stage >= 1 && conv.pipeline_stage <= 6
          ? conv.pipeline_stage
          : 1;
      const tags = mergeLeadTag(['Zalo Inbox']);
      return this.createCustomer({
        full_name: conv.peer_name || 'Khách hàng Zalo',
        phone: conv.peer_phone || '',
        customer_type: 'lead',
        source_channel: 'zalo',
        stage_number: stage,
        zalo_uid: conv.peer_id,
        tags,
        notes: conv.last_message ? `Tin nhắn Zalo: ${conv.last_message.slice(0, 120)}` : '',
      });
    }

    const patch: Partial<CrmCustomer> = {};
    if (opts?.leadLabel !== undefined) {
      patch.tags = mergeLeadTag(existing.tags || []);
    }
    if (opts?.stageNumber !== undefined && opts.stageNumber >= 1 && opts.stageNumber <= 6) {
      patch.stage_number = opts.stageNumber;
    }
    if (!existing.zalo_uid && conv.peer_id) {
      patch.zalo_uid = conv.peer_id;
    }

    if (Object.keys(patch).length === 0) {
      return existing;
    }
    return this.updateCustomer(existing.id, patch, 'Giám đốc (Zalo)');
  }

  async getSummary() {
    const [stages, customers] = await Promise.all([this.listStages(), this.listCustomers()]);
    const total = customers.length;
    const won = customers.filter((c) => c.stage_number === 5 || c.status === 'won').length;
    const lost = customers.filter((c) => c.stage_number === 6 || c.status === 'lost').length;
    const active = total - won - lost;
    const totalValue = customers.reduce((s, c) => s + (c.estimated_value || 0), 0);
    const wonValue = customers
      .filter((c) => c.stage_number === 5 || c.status === 'won')
      .reduce((s, c) => s + (c.estimated_value || 0), 0);

    const byStage = stages.map((st) => {
      const items = customers.filter((c) => c.stage_number === st.stage_number);
      return {
        ...st,
        count: items.length,
        pct: total > 0 ? Math.round((items.length / total) * 100) : 0,
        value_sum: items.reduce((s, c) => s + (c.estimated_value || 0), 0),
      };
    });

    const channels: CrmSourceChannel[] = ['zalo', 'email', 'facebook', 'tiktok', 'youtube', 'manual'];
    const byChannel = channels.map((ch) => ({
      channel: ch,
      count: customers.filter((c) => c.source_channel === ch).length,
    }));

    const catMap = new Map<
      string,
      { category: string; count: number; hot_count: number; warm_count: number; cool_count: number; won_count: number }
    >();
    for (const c of customers) {
      const cat = (c.category || '').trim();
      if (!cat) continue;
      const entry = catMap.get(cat) || {
        category: cat,
        count: 0,
        hot_count: 0,
        warm_count: 0,
        cool_count: 0,
        won_count: 0,
      };
      entry.count += 1;
      const tags = c.tags || [];
      if (tags.includes('Hot')) entry.hot_count += 1;
      if (tags.includes('Warm')) entry.warm_count += 1;
      if (tags.includes('Cool')) entry.cool_count += 1;
      if (c.stage_number === 5 || c.status === 'won') entry.won_count += 1;
      catMap.set(cat, entry);
    }
    const byCategory = Array.from(catMap.values()).sort((a, b) => b.count - a.count);

    return {
      total,
      active,
      won,
      lost,
      conversion_rate: total > 0 ? Math.round((won / total) * 100) : null,
      total_value: totalValue,
      won_value: wonValue,
      by_stage: byStage,
      by_channel: byChannel,
      by_category: byCategory,
      stages,
    };
  }
}

export const crmRepo = new CrmRepository();
