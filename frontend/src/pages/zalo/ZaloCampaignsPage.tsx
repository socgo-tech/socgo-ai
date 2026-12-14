import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  CheckCircle2,
  Eye,
  LogIn,
  Megaphone,
  Pause,
  Pencil,
  Play,
  Plus,
  Radar,
  Search,
  Trash2,
  UserPlus,
  Users,
  X,
  XCircle,
  MessageCircle,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { ZaloCampaignDeleteDialog, ZaloCampaignEditDialog } from '@/components/ZaloCampaignDialogs';
import {
  DateRangeFilter,
  INITIAL_DATE_RANGE,
  isDateRangeActive,
  matchesDateRange,
  type DateRangeValue,
} from '@/components/DateRangeFilter';
import { normalizeVi } from '@/lib/utils';
import {
  ZaloNavTabs,
  ZALO_CAMPAIGN_STATUS_META,
  ZALO_TASK_TYPE_LABELS,
} from '@/components/ZaloNavTabs';
import type { ZaloAccount, ZaloCampaign } from '@/types';

const STATUS_ORDER: { key: string; label: string }[] = [
  { key: 'running', label: 'Đang chạy' },
  { key: 'pending_approval', label: 'Chờ duyệt' },
  { key: 'paused', label: 'Tạm dừng' },
  { key: 'completed', label: 'Hoàn thành' },
  { key: 'draft', label: 'Bản nháp' },
  { key: 'rejected', label: 'Từ chối' },
];

const TYPE_META: Record<
  string,
  { label: string; cls: string; Icon: React.ComponentType<{ className?: string }> }
> = {
  friend: { label: 'Kết bạn', cls: 'ztype-friend', Icon: UserPlus },
  message: { label: 'Nhắn tin', cls: 'ztype-message', Icon: MessageCircle },
  group: { label: 'Tương tác nhóm', cls: 'ztype-group', Icon: Users },
  post: { label: 'Đăng nhóm', cls: 'ztype-post', Icon: Megaphone },
  join_group: { label: 'Tham gia nhóm', cls: 'ztype-join', Icon: LogIn },
  radar: { label: 'Rada đi săn', cls: 'ztype-radar', Icon: Radar },
};

function formatUpdated(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === new Date().toDateString()) return `Hôm nay ${time}`;
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${time}`;
}

function formatCreated(iso?: string | null, withTime = false): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
  return withTime ? `${date} ${pad(d.getHours())}:${pad(d.getMinutes())}` : date;
}

export function ZaloCampaignsPage() {
  const { showToast } = useToast();
  const navigate = useNavigate();
  const [campaigns, setCampaigns] = useState<ZaloCampaign[]>([]);
  const [accounts, setAccounts] = useState<ZaloAccount[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [accountFilter, setAccountFilter] = useState('');
  const [dateRange, setDateRange] = useState<DateRangeValue>(INITIAL_DATE_RANGE);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Sửa / xóa
  const [editing, setEditing] = useState<ZaloCampaign | null>(null);
  const [deleting, setDeleting] = useState<ZaloCampaign | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [list, accRes] = await Promise.all([
        api.zaloListCampaigns(),
        api.zaloListAccounts().catch(() => ({ data: [], global_paused: false })),
      ]);
      setCampaigns(list);
      setAccounts(accRes.data);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải danh sách chiến dịch Zalo.');
    }
  }, [showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useRealtime(['zalo_campaigns', 'approvals'], loadData);

  const statusCounts = useMemo(() => {
    const m: Record<string, number> = {};
    campaigns.forEach((c) => {
      m[c.status] = (m[c.status] || 0) + 1;
    });
    return m;
  }, [campaigns]);

  const hasFilters = Boolean(
    search.trim() || statusFilter || typeFilter || accountFilter || isDateRangeActive(dateRange)
  );

  const filtered = campaigns.filter((c) => {
    const q = normalizeVi(search);
    if (q && !normalizeVi(c.title).includes(q) && !normalizeVi(c.code).includes(q)) return false;
    if (statusFilter && c.status !== statusFilter) return false;
    if (typeFilter && c.task_type !== typeFilter) return false;
    if (accountFilter && !c.account_ids.includes(accountFilter)) return false;
    if (!matchesDateRange(c.updated_at || c.created_at, dateRange)) return false;
    return true;
  });

  const accName = (id: string) => accounts.find((a) => a.id === id)?.name;

  const togglePause = async (c: ZaloCampaign) => {
    setBusyId(c.id);
    try {
      if (c.status === 'running') {
        await api.zaloPauseCampaign(c.id);
        showToast(`Đã tạm dừng ${c.code}.`);
      } else {
        await api.zaloResumeCampaign(c.id);
        showToast(`Đã cho ${c.code} chạy tiếp.`);
      }
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không đổi được trạng thái chiến dịch.');
    } finally {
      setBusyId(null);
    }
  };

  const openEdit = (c: ZaloCampaign) => setEditing(c);

  return (
    <div className="zcl m-bleed">
      <div className="pagehead">
        <div>
          <div className="eyebrow">KÊNH ZALO</div>
          <h1>Chiến dịch Zalo</h1>
          <p>Tạo, theo dõi, sửa và chạy lại các chiến dịch gửi tin Zalo.</p>
        </div>
        <Link className="btn primary" to="/zalo/campaigns/new">
          <Plus className="icon" />
          Tạo chiến dịch
        </Link>
      </div>

      <ZaloNavTabs />

      {/* Lọc nhanh theo trạng thái */}
      <div className="zcl-pills" role="tablist" aria-label="Lọc theo trạng thái">
        <button
          type="button"
          className={`zcl-pill ${statusFilter === '' ? 'active' : ''}`}
          onClick={() => setStatusFilter('')}
        >
          Tất cả <b>{campaigns.length}</b>
        </button>
        {STATUS_ORDER.filter((s) => (statusCounts[s.key] || 0) > 0 || ['running', 'pending_approval', 'paused', 'completed'].includes(s.key)).map((s) => (
          <button
            key={s.key}
            type="button"
            className={`zcl-pill ${statusFilter === s.key ? 'active' : ''}`}
            onClick={() => setStatusFilter(statusFilter === s.key ? '' : s.key)}
          >
            <span className={`zcl-dot zst-dot-${s.key}`} />
            {s.label} <b>{statusCounts[s.key] || 0}</b>
          </button>
        ))}
      </div>

      <div className="tasks-toolbar">
        <div className="tasks-search-box">
          <Search className="tasks-search-ico" />
          <input
            type="search"
            placeholder="Tìm theo tên hoặc mã ZL-..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search && (
            <button type="button" className="tasks-clear-x" aria-label="Xóa tìm kiếm" onClick={() => setSearch('')}>
              <X style={{ width: 13, height: 13 }} />
            </button>
          )}
        </div>

        <div className="tasks-filter-selects">
          <select
            className="tasks-select"
            aria-label="Loại tác vụ"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
          >
            <option value="">Tất cả loại</option>
            <option value="friend">Kết bạn</option>
            <option value="message">Nhắn tin</option>
            <option value="group">Tương tác nhóm</option>
            <option value="post">Đăng nhóm</option>
            <option value="join_group">Tham gia nhóm</option>
            <option value="radar">Rada đi săn</option>
          </select>

          {accounts.length > 0 && (
            <select
              className="tasks-select"
              aria-label="Lọc theo tài khoản Zalo"
              value={accountFilter}
              onChange={(e) => setAccountFilter(e.target.value)}
            >
              <option value="">Tất cả tài khoản</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          )}

          <DateRangeFilter value={dateRange} onChange={setDateRange} label="Lọc thời gian chiến dịch" />

          {hasFilters && (
            <button
              type="button"
              className="btn ghost sm"
              onClick={() => {
                setSearch('');
                setStatusFilter('');
                setTypeFilter('');
                setAccountFilter('');
                setDateRange(INITIAL_DATE_RANGE);
              }}
            >
              <X style={{ width: 13, height: 13 }} />
              Đặt lại
            </button>
          )}
        </div>
      </div>

      <section className="card zcl-card">
        <div className="zcl-card-head">
          <h2>Danh sách chiến dịch</h2>
          <span className="zcd-muted">{filtered.length} chiến dịch</span>
        </div>

        {filtered.length === 0 ? (
          <div className="zcd-empty">
            {campaigns.length === 0 ? (
              <>
                Chưa có chiến dịch nào.{' '}
                <Link to="/zalo/campaigns/new" className="strong blue">
                  Tạo chiến dịch đầu tiên
                </Link>
              </>
            ) : (
              'Không có chiến dịch nào phù hợp bộ lọc.'
            )}
          </div>
        ) : (
          <div className="tablewrap">
            <table className="zcl-table">
              <thead>
                <tr>
                  <th>Chiến dịch</th>
                  <th>Loại chiến dịch</th>
                  <th>Trạng thái</th>
                  <th>Tiến độ</th>
                  <th>Kết quả</th>
                  <th>Ngày tạo</th>
                  <th>Cập nhật</th>
                  <th className="right">Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((c) => {
                  const st = ZALO_CAMPAIGN_STATUS_META[c.status] || { label: c.status, badge: '' };
                  const tm = TYPE_META[c.task_type] || {
                    label: ZALO_TASK_TYPE_LABELS[c.task_type] || c.task_type,
                    cls: 'ztype-message',
                    Icon: MessageCircle,
                  };
                  const TypeIcon = tm.Icon;
                  const total = c.target_count || 0;
                  const pct = total > 0 ? Math.min(100, Math.round((c.sent_count / total) * 100)) : 0;
                  const okW = total > 0 ? (c.success_count / total) * 100 : 0;
                  const errW = total > 0 ? (c.error_count / total) * 100 : 0;
                  const accLabel =
                    c.account_ids.length === 1
                      ? accName(c.account_ids[0]) || '1 tài khoản'
                      : c.account_ids.length > 1
                        ? `${c.account_ids.length} tài khoản`
                        : 'Tự chọn tài khoản';
                  const canToggle = c.status === 'running' || c.status === 'paused';
                  const busy = busyId === c.id;
                  return (
                    <tr key={c.id} onClick={() => navigate(`/zalo/campaigns/${c.id}`)} className="zcl-row">
                      <td>
                        <div className="zcl-title" title={c.title}>
                          {c.title}
                        </div>
                        <div className="zcl-meta">
                          <span className="zcd-code">{c.code}</span>
                          <span>{accLabel}</span>
                          <span>·</span>
                          <span>
                            {c.start_time}–{c.end_time}
                          </span>
                        </div>
                      </td>
                      <td className="zcl-type-cell">
                        <span className={`zcl-type-badge ${tm.cls}`} title={tm.label}>
                          <TypeIcon className="zcl-type-ico" />
                          <span>{tm.label}</span>
                        </span>
                      </td>
                      <td>
                        <span className={`badge ${st.badge}`}>{st.label}</span>
                      </td>
                      <td className="zcl-prog-cell">
                        <div className="zcl-prog-top">
                          <b>
                            {c.sent_count}/{total}
                          </b>
                          <span>{pct}%</span>
                        </div>
                        <div className="zcl-bar">
                          <i className="ok" style={{ width: `${okW}%` }} />
                          <i className="err" style={{ width: `${errW}%` }} />
                        </div>
                      </td>
                      <td>
                        <div className="zcl-result">
                          <span className="ok" title="Thành công">
                            <CheckCircle2 /> {c.success_count}
                          </span>
                          <span className={c.error_count > 0 ? 'err' : 'zero'} title="Lỗi">
                            <XCircle /> {c.error_count}
                          </span>
                          <span className="reply" title="Khách phản hồi">
                            <MessageCircle /> {c.reply_count}
                          </span>
                        </div>
                      </td>
                      <td className="zcl-created" title={formatCreated(c.created_at, true)}>
                        <span className="zcl-m-label">Tạo </span>
                        {formatCreated(c.created_at)}
                      </td>
                      <td className="zcl-updated">{formatUpdated(c.updated_at)}</td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <div className="zcl-actions">
                          {c.status === 'pending_approval' && (
                            <Link className="btn primary sm" to="/approvals">
                              Duyệt
                            </Link>
                          )}
                          {canToggle && (
                            <button
                              type="button"
                              className={`zcl-icon ${c.status === 'running' ? 'warn' : 'go'}`}
                              title={c.status === 'running' ? 'Tạm dừng' : 'Chạy tiếp'}
                              aria-label={c.status === 'running' ? 'Tạm dừng' : 'Chạy tiếp'}
                              disabled={busy}
                              onClick={() => togglePause(c)}
                            >
                              {c.status === 'running' ? <Pause /> : <Play />}
                            </button>
                          )}
                          <Link className="zcl-icon" to={`/zalo/campaigns/${c.id}`} title="Xem" aria-label="Xem">
                            <Eye />
                          </Link>
                          <button type="button" className="zcl-icon" title="Sửa" aria-label="Sửa" onClick={() => openEdit(c)}>
                            <Pencil />
                          </button>
                          <button
                            type="button"
                            className="zcl-icon danger"
                            title="Xóa"
                            aria-label="Xóa"
                            onClick={() => setDeleting(c)}
                          >
                            <Trash2 />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <ZaloCampaignEditDialog campaign={editing} onClose={() => setEditing(null)} onSaved={loadData} />
      <ZaloCampaignDeleteDialog campaign={deleting} onClose={() => setDeleting(null)} onDeleted={loadData} />
    </div>
  );
}
