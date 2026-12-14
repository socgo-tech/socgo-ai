import type { ZaloCampaignDetail, ZaloCampaignLog, ZaloCampaignTarget } from '@/types';

export type RecipientState = 'queued' | 'success' | 'error' | 'pending';

export interface UnifiedCampaignRecipient {
  key: string;
  order: number;
  name: string;
  phone: string;
  uid: string;
  basis: string;
  state: RecipientState;
  hasReplied: boolean;
  expectedAccountName: string;
  log: ZaloCampaignLog | null;
}

function normPhone(v?: string | null): string {
  return String(v || '')
    .replace(/[\s.-]/g, '')
    .replace(/^(\+84|84)/, '0')
    .trim();
}

function normUid(v?: string | null): string {
  return String(v || '')
    .replace(/^(group_|friend_|peer_)/, '')
    .trim();
}

/**
 * Hợp nhất danh sách mục tiêu (targets - trước khi gửi) với nhật ký gửi thực tế (logs - trong/sau khi gửi)
 * thành 1 danh sách thống nhất để theo dõi tổng quát: Tất cả / Chờ gửi / Thành công / Lỗi / Phản hồi.
 */
export function buildUnifiedRecipients(camp: ZaloCampaignDetail | null): UnifiedCampaignRecipient[] {
  if (!camp) return [];
  const targets: ZaloCampaignTarget[] = Array.isArray(camp.targets) ? camp.targets : [];
  const logs: ZaloCampaignLog[] = Array.isArray(camp.logs) ? camp.logs : [];

  const byUid = new Map<string, ZaloCampaignLog>();
  const byPhone = new Map<string, ZaloCampaignLog>();
  const byName = new Map<string, ZaloCampaignLog>();

  // logs thường được trả về mới nhất trước -> ưu tiên bản ghi mới nhất cho mỗi người nhận
  for (const lg of logs) {
    const u = normUid(lg.recipient_zalo_id);
    const p = normPhone(lg.recipient_phone);
    const n = (lg.recipient_name || '').trim().toLowerCase();
    if (u && !byUid.has(u)) byUid.set(u, lg);
    if (p && !byPhone.has(p)) byPhone.set(p, lg);
    if (n && !byName.has(n)) byName.set(n, lg);
  }

  const accPool = camp.by_account || [];
  const accById = new Map(accPool.map((a) => [a.account_id, a.name]));
  const matchedLogIds = new Set<string>();
  const out: UnifiedCampaignRecipient[] = [];

  targets.forEach((t, idx) => {
    const u = normUid(t.uid || t.group_id);
    const p = normPhone(t.phone);
    const n = (t.name || '').trim().toLowerCase();

    const matchedLog =
      (u && byUid.get(u)) ||
      (p && byPhone.get(p)) ||
      (n && byName.get(n)) ||
      null;

    if (matchedLog) {
      matchedLogIds.add(matchedLog.id);
    }

    let state: RecipientState = 'queued';
    if (matchedLog) {
      if (matchedLog.status === 'success') state = 'success';
      else if (matchedLog.status === 'pending') state = 'pending';
      else state = 'error';
    }

    const expectedAccountName =
      matchedLog?.sender_name ||
      (t.account_id ? accById.get(t.account_id) || '' : '') ||
      (accPool.length > 0 ? accPool[idx % accPool.length].name : '');

    out.push({
      key: matchedLog ? `log-${matchedLog.id}` : `tgt-${idx}-${u || p || n || 'x'}`,
      order: idx + 1,
      name: matchedLog?.recipient_name || t.name || t.group_link || t.phone || u || `Đối tượng #${idx + 1}`,
      phone: matchedLog?.recipient_phone || t.phone || '',
      uid: matchedLog?.recipient_zalo_id || u || '',
      basis: t.basis || camp.target_source || '',
      state,
      hasReplied: Boolean(matchedLog?.has_replied),
      expectedAccountName,
      log: matchedLog,
    });
  });

  // Giữ lại các log lịch sử không còn khớp target (nếu chiến dịch từng được sửa danh sách)
  for (const lg of logs) {
    if (matchedLogIds.has(lg.id)) continue;
    const state: RecipientState =
      lg.status === 'success' ? 'success' : lg.status === 'pending' ? 'pending' : 'error';
    out.push({
      key: `extra-${lg.id}`,
      order: out.length + 1,
      name: lg.recipient_name || lg.recipient_phone || lg.recipient_zalo_id || 'Người nhận',
      phone: lg.recipient_phone || '',
      uid: lg.recipient_zalo_id || '',
      basis: camp.target_source || '',
      state,
      hasReplied: Boolean(lg.has_replied),
      expectedAccountName: lg.sender_name || '',
      log: lg,
    });
  }

  return out;
}
