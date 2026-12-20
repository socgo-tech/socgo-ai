import { getPool } from '../db/pgClient.js';
import { broadcastRealtime } from '../utils/realtime.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { crmRepo } from '../crm/crmRepo.js';
import { zaloRepo } from './zaloRepo.js';
import { buildDirectorSubject } from '../policy/policyEngine.js';
import { config } from '../config.js';
import type { AuthUser } from '../types.js';
import { zaloPersonalService } from './zaloPersonalService.js';

export interface ZaloRadarSession {
  id: string;
  company_id: string;
  account_id: string | null;
  group_ids: string[];
  keywords: string[];
  time_search: string;
  auto_connect: boolean;
  auto_message: boolean;
  auto_reply: boolean;
  script_connect: string;
  script_message: string;
  script_reply: string;
  status: 'running' | 'stopped';
  leads_count: number;
  started_at: string;
  stopped_at: string | null;
  created_at: string;
}

export interface ZaloRadarLead {
  id: string;
  company_id: string;
  session_id: string;
  account_id: string | null;
  group_id: string;
  group_name: string;
  sender_uid: string;
  sender_name: string;
  sender_avatar: string | null;
  message_text: string;
  matched_keywords: string[];
  msg_timestamp: string;
  friend_sent: boolean;
  message_sent: boolean;
  saved_crm: boolean;
  action_note: string;
  created_at: string;
}

function normalizeViText(input: string): string {
  return String(input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

function findMatchedKeywords(text: string, keywords: string[]): string[] {
  const normMsg = normalizeViText(text);
  if (!normMsg) return [];
  const matched: string[] = [];
  for (const kw of keywords) {
    const clean = kw.trim();
    if (!clean) continue;
    const normKw = normalizeViText(clean);
    if (normKw && normMsg.includes(normKw)) {
      matched.push(clean);
    }
  }
  return matched;
}

function formatRadarScript(template: string, name: string): string {
  const cleanName = (name || 'bạn').trim();
  return String(template || '')
    .replace(/\[name\]|\{ten\}/gi, cleanName)
    .trim();
}

/** Tính mốc thời gian bắt đầu quét (epoch ms) theo time_search */
function resolveSinceMs(timeSearch: string): number {
  const now = Date.now();
  const v = String(timeSearch || '0').trim().toLowerCase();
  if (v === 'realtime') return now;
  if (v.startsWith('custom:')) {
    const mins = Math.max(5, Math.min(1440, Number(v.slice(7)) || 60));
    return now - mins * 60_000;
  }
  const mMin = /^(\d+)m$/.exec(v);
  if (mMin) return now - Number(mMin[1]) * 60_000;
  const mHr = /^(\d+)h$/.exec(v);
  if (mHr) return now - Number(mHr[1]) * 3600_000;
  const days = Number(v);
  if (!Number.isNaN(days) && days >= 0) {
    // 0 = từ đầu ngày hôm nay (giờ VN UTC+7), 1..7 = lùi N ngày
    const vnOffset = 7 * 3600_000;
    const vnNow = new Date(now + vnOffset);
    vnNow.setUTCHours(0, 0, 0, 0);
    return vnNow.getTime() - vnOffset - days * 86_400_000;
  }
  return now - 24 * 3600_000;
}

function extractMessageText(raw: unknown): string {
  if (!raw) return '';
  if (typeof raw === 'string') return raw.trim();
  if (typeof raw === 'object') {
    const o = raw as Record<string, unknown>;
    if (typeof o.title === 'string' && o.title.trim()) return o.title.trim();
    if (typeof o.description === 'string' && o.description.trim()) return o.description.trim();
    if (typeof o.href === 'string' && o.href.trim()) return o.href.trim();
  }
  return '';
}

class ZaloRadarService {
  async getSummary(sessionId?: string | null) {
    const cid = await zaloRepo.ensureCompanyId();
    const pool = getPool();

    const [statsRes, sessionsRes] = await Promise.all([
      pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM public.zalo_radar_sessions WHERE company_id = $1) AS total_sessions,
           (SELECT COUNT(*)::int FROM public.zalo_radar_leads WHERE company_id = $1) AS total_leads,
           (SELECT COUNT(*)::int FROM public.zalo_radar_sessions WHERE company_id = $1 AND status = 'running') AS running_count`,
        [cid]
      ),
      pool.query(
        `SELECT * FROM public.zalo_radar_sessions
          WHERE company_id = $1
          ORDER BY created_at DESC
          LIMIT 15`,
        [cid]
      ),
    ]);

    const sessions = (sessionsRes.rows || []) as ZaloRadarSession[];
    const activeSession =
      (sessionId ? sessions.find((s) => s.id === sessionId) : null) ||
      sessions.find((s) => s.status === 'running') ||
      sessions[0] ||
      null;

    let leads: ZaloRadarLead[] = [];
    if (activeSession) {
      const leadsRes = await pool.query(
        `SELECT * FROM public.zalo_radar_leads
          WHERE company_id = $1 AND session_id = $2
          ORDER BY msg_timestamp DESC, created_at DESC
          LIMIT 200`,
        [cid, activeSession.id]
      );
      leads = (leadsRes.rows || []) as ZaloRadarLead[];
    }

    const row = statsRes.rows[0] || { total_sessions: 0, total_leads: 0, running_count: 0 };
    return {
      total_sessions: Number(row.total_sessions) || 0,
      total_leads: Number(row.total_leads) || 0,
      running_count: Number(row.running_count) || 0,
      active_session: activeSession,
      sessions,
      leads,
    };
  }

  async startSession(input: {
    account_id: string;
    group_ids: string[];
    keywords: string[];
    time_search: string;
    auto_connect: boolean;
    auto_message: boolean;
    auto_reply: boolean;
    script_connect: string;
    script_message: string;
    script_reply: string;
  }) {
    const cid = await zaloRepo.ensureCompanyId();
    const pool = getPool();

    const cleanGroups = Array.from(new Set(input.group_ids.map((g) => String(g).trim()).filter(Boolean)));
    const cleanKeywords = Array.from(new Set(input.keywords.map((k) => String(k).trim()).filter(Boolean)));
    if (cleanGroups.length === 0) throw new Error('Vui lòng chọn ít nhất 1 nhóm Zalo để quét.');
    if (cleanKeywords.length === 0) throw new Error('Vui lòng nhập ít nhất 1 từ khóa mục tiêu.');

    // Dừng các phiên cũ của cùng tài khoản
    await pool.query(
      `UPDATE public.zalo_radar_sessions
          SET status = 'stopped', stopped_at = now(), updated_at = now()
        WHERE company_id = $1 AND account_id = $2 AND status = 'running'`,
      [cid, input.account_id]
    );

    const ins = await pool.query(
      `INSERT INTO public.zalo_radar_sessions (
         company_id, account_id, group_ids, keywords, time_search,
         auto_connect, auto_message, auto_reply,
         script_connect, script_message, script_reply, status
       ) VALUES ($1,$2,$3::jsonb,$4::jsonb,$5,$6,$7,$8,$9,$10,$11,'running')
       RETURNING *`,
      [
        cid,
        input.account_id,
        JSON.stringify(cleanGroups),
        JSON.stringify(cleanKeywords),
        input.time_search || '0',
        Boolean(input.auto_connect),
        Boolean(input.auto_message),
        Boolean(input.auto_reply),
        input.script_connect || '',
        input.script_message || '',
        input.script_reply || '',
      ]
    );

    const session = ins.rows[0] as ZaloRadarSession;
    let scannedCount = 0;

    // Nếu chọn quét lịch sử (không phải chỉ realtime), quét ngay tin nhắn gần đây của các nhóm
    if (session.time_search !== 'realtime') {
      scannedCount = await this.scanHistoryForSession(session).catch((err) => {
        logWarn('[ZaloRadar] Quét lịch sử gặp lỗi', { error: err instanceof Error ? err.message : String(err) });
        return 0;
      });
    }

    broadcastRealtime('zalo_accounts', 'UPDATE', input.account_id);
    logInfo(`[ZaloRadar] Bắt đầu phiên đi săn ${session.id}`, {
      groups: cleanGroups.length,
      keywords: cleanKeywords.length,
      time_search: session.time_search,
      found_initial: scannedCount,
    });

    const summary = await this.getSummary(session.id);
    return { session: summary.active_session || session, leads: summary.leads, scanned_initial: scannedCount };
  }

  async stopSession(sessionId: string) {
    const cid = await zaloRepo.ensureCompanyId();
    const pool = getPool();
    const res = await pool.query(
      `UPDATE public.zalo_radar_sessions
          SET status = 'stopped', stopped_at = now(), updated_at = now()
        WHERE company_id = $1 AND id = $2
        RETURNING *`,
      [cid, sessionId]
    );
    return (res.rows[0] as ZaloRadarSession) || null;
  }

  async clearSessionLeads(sessionId: string) {
    const cid = await zaloRepo.ensureCompanyId();
    const pool = getPool();
    await pool.query(`DELETE FROM public.zalo_radar_leads WHERE company_id = $1 AND session_id = $2`, [cid, sessionId]);
    await pool.query(
      `UPDATE public.zalo_radar_sessions SET leads_count = 0, updated_at = now() WHERE company_id = $1 AND id = $2`,
      [cid, sessionId]
    );
  }

  /** Quét lịch sử tin nhắn nhóm bằng zca-js getCloudMessage (giới hạn an toàn tối đa 25 nhóm/phiên) */
  private async scanHistoryForSession(session: ZaloRadarSession): Promise<number> {
    if (!session.account_id) return 0;
    let api = zaloPersonalService.getSession(session.account_id);
    if (!api) {
      await zaloPersonalService.restoreSession(session.account_id);
      api = zaloPersonalService.getSession(session.account_id);
    }
    if (!api || typeof api.getCloudMessage !== 'function') return 0;

    const sinceMs = resolveSinceMs(session.time_search);
    const groups = await zaloRepo.listGroups(session.account_id).catch(() => []);
    const groupNameById = new Map(groups.map((g) => [String(g.group_id), g.group_name]));

    let foundTotal = 0;
    const groupIds = (session.group_ids || []).slice(0, 25);

    for (const gid of groupIds) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const res: any = await Promise.race([
          api.getCloudMessage(String(gid), undefined, { isOld: false }),
          new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 10_000)),
        ]);
        const msgs = Array.isArray(res?.groupMsgs) ? res.groupMsgs : [];
        for (const m of msgs) {
          if (m?.isSelf) continue;
          const d = m?.data || m;
          const ts = Number(d?.ts || m?.ts || Date.now());
          const tsMs = ts < 1e12 ? ts * 1000 : ts;
          if (tsMs < sinceMs) continue;

          const uid = String(d?.uidFrom || '').trim();
          if (!uid || uid === '0') continue;

          const text = extractMessageText(d?.content);
          if (!text) continue;

          const matched = findMatchedKeywords(text, session.keywords);
          if (matched.length === 0) continue;

          const senderName = String(d?.dName || d?.fromD || '').trim() || `Thành viên ${uid.slice(-4)}`;
          const added = await this.recordMatchedLead(session, {
            group_id: String(gid),
            group_name: groupNameById.get(String(gid)) || `Nhóm ${gid}`,
            sender_uid: uid,
            sender_name: senderName,
            sender_avatar: d?.avatar ? String(d.avatar) : null,
            message_text: text.slice(0, 1000),
            matched_keywords: matched,
            msg_timestamp: new Date(tsMs).toISOString(),
          });
          if (added) foundTotal += 1;
        }
      } catch {
        // Bỏ qua nhóm lỗi không cản trở các nhóm khác
      }
      await new Promise((r) => setTimeout(r, 180));
    }

    return foundTotal;
  }

  /** Hook gọi trực tiếp từ zaloPersonalService khi có tin nhắn nhóm mới đổ về (Realtime Radar) */
  async handleIncomingGroupMessage(params: {
    accountId: string;
    groupId: string;
    groupName: string;
    senderUid: string;
    senderName: string;
    senderAvatar: string | null;
    contentText: string;
    timestampIso?: string;
  }): Promise<void> {
    if (!params.contentText.trim() || !params.senderUid || params.senderUid === '0') return;
    const pool = getPool();
    const res = await pool.query(
      `SELECT * FROM public.zalo_radar_sessions
        WHERE account_id = $1 AND status = 'running'`,
      [params.accountId]
    );
    const sessions = (res.rows || []) as ZaloRadarSession[];
    if (sessions.length === 0) return;

    for (const session of sessions) {
      const targetGroups = Array.isArray(session.group_ids) ? session.group_ids : [];
      if (targetGroups.length > 0 && !targetGroups.includes(String(params.groupId))) continue;

      const matched = findMatchedKeywords(params.contentText, session.keywords || []);
      if (matched.length === 0) continue;

      await this.recordMatchedLead(session, {
        group_id: String(params.groupId),
        group_name: params.groupName || `Nhóm ${params.groupId}`,
        sender_uid: params.senderUid,
        sender_name: params.senderName || `Thành viên ${params.senderUid.slice(-4)}`,
        sender_avatar: params.senderAvatar,
        message_text: params.contentText.slice(0, 1000),
        matched_keywords: matched,
        msg_timestamp: params.timestampIso || new Date().toISOString(),
      });
    }
  }

  private async recordMatchedLead(
    session: ZaloRadarSession,
    lead: {
      group_id: string;
      group_name: string;
      sender_uid: string;
      sender_name: string;
      sender_avatar: string | null;
      message_text: string;
      matched_keywords: string[];
      msg_timestamp: string;
    }
  ): Promise<ZaloRadarLead | null> {
    const pool = getPool();
    // Chống trùng cùng người + cùng nội dung trong cùng 1 phiên
    const dup = await pool.query(
      `SELECT id FROM public.zalo_radar_leads
        WHERE session_id = $1 AND group_id = $2 AND sender_uid = $3 AND message_text = $4
        LIMIT 1`,
      [session.id, lead.group_id, lead.sender_uid, lead.message_text]
    );
    if (dup.rows.length > 0) return null;

    const ins = await pool.query(
      `INSERT INTO public.zalo_radar_leads (
         company_id, session_id, account_id, group_id, group_name,
         sender_uid, sender_name, sender_avatar, message_text, matched_keywords, msg_timestamp
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11)
       RETURNING *`,
      [
        session.company_id,
        session.id,
        session.account_id,
        lead.group_id,
        lead.group_name,
        lead.sender_uid,
        lead.sender_name,
        lead.sender_avatar,
        lead.message_text,
        JSON.stringify(lead.matched_keywords),
        lead.msg_timestamp,
      ]
    );
    const created = ins.rows[0] as ZaloRadarLead;

    await pool.query(
      `UPDATE public.zalo_radar_sessions
          SET leads_count = leads_count + 1, updated_at = now()
        WHERE id = $1`,
      [session.id]
    );

    // Thực thi hành động tự động nếu phiên có bật (chỉ chạy trong chế độ realtime để tránh spam lịch sử)
    if (session.time_search === 'realtime' && session.account_id) {
      if (session.auto_connect && session.script_connect.trim()) {
        void this.sendFriendToLead(created.id, formatRadarScript(session.script_connect, created.sender_name)).catch(
          () => undefined
        );
      }
      if (session.auto_message && session.script_message.trim()) {
        void this.sendMessageToLead(created.id, formatRadarScript(session.script_message, created.sender_name)).catch(
          () => undefined
        );
      }
    }

    broadcastRealtime('zalo_accounts', 'UPDATE', session.account_id || session.id);
    return created;
  }

  async sendFriendToLead(leadId: string, message: string, requester?: AuthUser) {
    const cid = await zaloRepo.ensureCompanyId();
    const pool = getPool();
    const res = await pool.query(
      `SELECT * FROM public.zalo_radar_leads WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [cid, leadId]
    );
    const lead = res.rows[0] as ZaloRadarLead | undefined;
    if (!lead) throw new Error('Không tìm thấy mục tiêu Rada.');
    if (!lead.account_id) throw new Error('Thiếu tài khoản Zalo thực thi.');

    const text = formatRadarScript(
      message || 'Chào [name], mình kết bạn để trao đổi công việc nhé!',
      lead.sender_name
    );
    await zaloPersonalService.sendFriendRequest(lead.account_id, {
      userId: lead.sender_uid,
      displayName: lead.sender_name,
      message: text,
      policyContext: {
        entryPoint: 'manual_api',
        subject: buildDirectorSubject(requester, config.defaultCompanyId) ?? undefined,
      },
    });

    const upd = await pool.query(
      `UPDATE public.zalo_radar_leads
          SET friend_sent = true, action_note = 'Đã gửi lời mời kết bạn'
        WHERE id = $1
        RETURNING *`,
      [lead.id]
    );
    return upd.rows[0] as ZaloRadarLead;
  }

  async sendMessageToLead(leadId: string, message: string, requester?: AuthUser) {
    const cid = await zaloRepo.ensureCompanyId();
    const pool = getPool();
    const res = await pool.query(
      `SELECT * FROM public.zalo_radar_leads WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [cid, leadId]
    );
    const lead = res.rows[0] as ZaloRadarLead | undefined;
    if (!lead) throw new Error('Không tìm thấy mục tiêu Rada.');
    if (!lead.account_id) throw new Error('Thiếu tài khoản Zalo thực thi.');

    const text = formatRadarScript(message, lead.sender_name);
    if (!text) throw new Error('Nội dung tin nhắn không được để trống.');

    await zaloPersonalService.sendMessage(lead.account_id, lead.sender_uid, {
      content: text,
      isGroup: false,
      policyContext: {
        entryPoint: 'manual_api',
        subject: buildDirectorSubject(requester, config.defaultCompanyId) ?? undefined,
      },
    });

    const upd = await pool.query(
      `UPDATE public.zalo_radar_leads
          SET message_sent = true, action_note = 'Đã gửi tin nhắn Zalo'
        WHERE id = $1
        RETURNING *`,
      [lead.id]
    );
    return upd.rows[0] as ZaloRadarLead;
  }

  async saveLeadToCrm(leadId: string) {
    const cid = await zaloRepo.ensureCompanyId();
    const pool = getPool();
    const res = await pool.query(
      `SELECT * FROM public.zalo_radar_leads WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [cid, leadId]
    );
    const lead = res.rows[0] as ZaloRadarLead | undefined;
    if (!lead) throw new Error('Không tìm thấy mục tiêu Rada.');

    const customer = await crmRepo.createCustomer({
      full_name: lead.sender_name || 'Khách hàng Zalo',
      customer_type: 'lead',
      source_channel: 'zalo',
      zalo_uid: lead.sender_uid,
      notes: `[Rada đi săn · ${lead.group_name}] Từ khóa: ${(lead.matched_keywords || []).join(', ')}\nTin nhắn: ${lead.message_text}`,
    });

    const upd = await pool.query(
      `UPDATE public.zalo_radar_leads
          SET saved_crm = true, action_note = 'Đã lưu vào Khách hàng CRM'
        WHERE id = $1
        RETURNING *`,
      [lead.id]
    );
    broadcastRealtime('crm_customers', 'INSERT', customer.id);
    return { lead: upd.rows[0] as ZaloRadarLead, customer };
  }
}

export const zaloRadarService = new ZaloRadarService();
