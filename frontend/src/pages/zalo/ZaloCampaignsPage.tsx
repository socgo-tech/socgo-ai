import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  CheckCircle2,
  Eye,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  X,
  XCircle,
  MessageCircle,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { Dialog, DialogContent } from '@/components/ui/dialog';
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

function formatUpdated(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === new Date().toDateString()) return `Hôm nay ${time}`;
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${time}`;
}

interface EditForm {
  title: string;
  message_content: string;
  variant_content: string;
  start_time: string;
  end_time: string;
  daily_limit: string;
  min_delay_sec: string;
  max_delay_sec: string;
}

function toForm(c: ZaloCampaign): EditForm {
  return {
    title: c.title,
    message_content: c.message_content,
    variant_content: c.variant_content || '',
    start_time: c.start_time,
    end_time: c.end_time,
    daily_limit: String(c.daily_limit),
    min_delay_sec: String(c.min_delay_sec),
    max_delay_sec: String(c.max_delay_sec),
  };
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
  const [form, setForm] = useState<EditForm | null>(null);
  const [saving, setSaving] = useState<'' | 'continue' | 'restart'>('');
  const [deleting, setDeleting] = useState<ZaloCampaign | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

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

  const openEdit = (c: ZaloCampaign) => {
    setEditing(c);
    setForm(toForm(c));
  };

  const closeEdit = () => {
    if (saving) return;
    setEditing(null);
    setForm(null);
  };

  const contentChanged =
    editing && form
      ? form.message_content.trim() !== editing.message_content.trim() ||
        form.variant_content.trim() !== (editing.variant_content || '').trim()
      : false;

  const submitEdit = async (mode: 'continue' | 'restart') => {
    if (!editing || !form) return;
    if (!form.title.trim() || !form.message_content.trim()) {
      showToast('Tên chiến dịch và nội dung không được để trống.');
      return;
    }
    const minD = Number(form.min_delay_sec);
    const maxD = Number(form.max_delay_sec);
    if (!(minD >= 10) || !(maxD >= minD)) {
      showToast('Giãn cách tối thiểu từ 10 giây và tối đa phải lớn hơn hoặc bằng tối thiểu.');
      return;
    }
    setSaving(mode);
    try {
      const res = await api.zaloUpdateCampaign(editing.id, {
        mode,
        title: form.title.trim(),
        message_content: form.message_content.trim(),
        variant_content: form.variant_content.trim(),
        start_time: form.start_time,
        end_time: form.end_time,
        daily_limit: Math.max(1, Math.min(200, Number(form.daily_limit) || 30)),
        min_delay_sec: minD,
        max_delay_sec: maxD,
      });
      const how = mode === 'restart' ? 'chạy lại từ đầu' : 'chạy tiếp';
      showToast(
        res.needs_approval
          ? `Đã lưu ${editing.code}. Nội dung đổi nên chờ duyệt lại, sau đó sẽ ${how}.`
          : `Đã lưu ${editing.code} và ${how}.`
      );
      setEditing(null);
      setForm(null);
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không lưu được chiến dịch.');
    } finally {
      setSaving('');
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setDeleteBusy(true);
    try {
      await api.zaloDeleteCampaign(deleting.id);
      showToast(`Đã xóa chiến dịch ${deleting.code}.`);
      setDeleting(null);
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không xóa được chiến dịch.');
    } finally {
      setDeleteBusy(false);
    }
  };

  const setField = (k: keyof EditForm, v: string) => setForm((f) => (f ? { ...f, [k]: v } : f));

  return (
    <div className="zcl">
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
                  <th>Trạng thái</th>
                  <th>Tiến độ</th>
                  <th>Kết quả</th>
                  <th>Cập nhật</th>
                  <th className="right">Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((c) => {
                  const st = ZALO_CAMPAIGN_STATUS_META[c.status] || { label: c.status, badge: '' };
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
                        <div className="zcl-title">{c.title}</div>
                        <div className="zcl-meta">
                          <span className="zcd-code">{c.code}</span>
                          <span>{ZALO_TASK_TYPE_LABELS[c.task_type] || c.task_type}</span>
                          <span>·</span>
                          <span>{accLabel}</span>
                          <span>·</span>
                          <span>
                            {c.start_time}–{c.end_time}
                          </span>
                        </div>
                      </td>
                      <td>
                        <span className={`badge ${st.badge}`}>{st.label}</span>
                      </td>
                      <td style={{ minWidth: 150 }}>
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

      {/* Sửa chiến dịch */}
      <Dialog open={Boolean(editing)} onOpenChange={(o) => !o && closeEdit()}>
        {editing && form && (
          <DialogContent
            className="zcl-edit-modal"
            title={`Sửa chiến dịch ${editing.code}`}
            description={`Đã xử lý ${editing.sent_count}/${editing.target_count} người. Sau khi lưu, anh chọn chạy tiếp hoặc chạy lại từ đầu.`}
          >
            <div className="zcl-form">
              <label className="zcl-field full">
                <span>Tên chiến dịch</span>
                <input className="field" value={form.title} onChange={(e) => setField('title', e.target.value)} />
              </label>
              <label className="zcl-field full">
                <span>Nội dung gửi</span>
                <textarea
                  className="field"
                  rows={4}
                  value={form.message_content}
                  onChange={(e) => setField('message_content', e.target.value)}
                />
                <small>Có thể dùng {'{ten}'} và {'{xung_ho}'} để tự thay theo từng người.</small>
              </label>
              <label className="zcl-field full">
                <span>Mẫu thay thế (gửi xen kẽ, không bắt buộc)</span>
                <textarea
                  className="field"
                  rows={2}
                  value={form.variant_content}
                  onChange={(e) => setField('variant_content', e.target.value)}
                />
              </label>
              <label className="zcl-field">
                <span>Giờ bắt đầu</span>
                <input className="field" type="time" value={form.start_time} onChange={(e) => setField('start_time', e.target.value)} />
              </label>
              <label className="zcl-field">
                <span>Giờ kết thúc</span>
                <input className="field" type="time" value={form.end_time} onChange={(e) => setField('end_time', e.target.value)} />
              </label>
              <label className="zcl-field">
                <span>Tối đa lượt/tài khoản/ngày</span>
                <input
                  className="field"
                  type="number"
                  min={1}
                  max={200}
                  value={form.daily_limit}
                  onChange={(e) => setField('daily_limit', e.target.value)}
                />
              </label>
              <label className="zcl-field">
                <span>Giãn cách (giây)</span>
                <div className="zcl-range">
                  <input
                    className="field"
                    type="number"
                    min={10}
                    value={form.min_delay_sec}
                    onChange={(e) => setField('min_delay_sec', e.target.value)}
                  />
                  <span>–</span>
                  <input
                    className="field"
                    type="number"
                    min={10}
                    value={form.max_delay_sec}
                    onChange={(e) => setField('max_delay_sec', e.target.value)}
                  />
                </div>
              </label>
            </div>

            {contentChanged && (
              <div className="zcl-note warn">
                Anh đã đổi nội dung gửi, nên chiến dịch sẽ chờ duyệt lại (theo cài đặt Tự duyệt) rồi mới gửi tiếp.
              </div>
            )}

            <div className="zcl-choice">
              <button
                type="button"
                className="zcl-choice-btn"
                disabled={Boolean(saving)}
                onClick={() => submitEdit('continue')}
              >
                <Play />
                <div>
                  <b>{saving === 'continue' ? 'Đang lưu...' : editing.sent_count >= editing.target_count ? 'Chỉ lưu thay đổi' : 'Lưu & chạy tiếp'}</b>
                  <span>
                    {editing.sent_count >= editing.target_count
                      ? 'Đã gửi hết danh sách, giữ nguyên kết quả'
                      : `Giữ tiến độ, gửi tiếp từ người thứ ${editing.sent_count + 1}`}
                  </span>
                </div>
              </button>
              <button
                type="button"
                className="zcl-choice-btn restart"
                disabled={Boolean(saving)}
                onClick={() => submitEdit('restart')}
              >
                <RotateCcw />
                <div>
                  <b>{saving === 'restart' ? 'Đang lưu...' : 'Lưu & chạy lại từ đầu'}</b>
                  <span>Đếm lại từ 0, gửi lại cho cả {editing.target_count} người</span>
                </div>
              </button>
            </div>
            <div className="zcl-modal-foot">
              <button type="button" className="btn ghost" disabled={Boolean(saving)} onClick={closeEdit}>
                Hủy
              </button>
            </div>
          </DialogContent>
        )}
      </Dialog>

      {/* Xóa chiến dịch */}
      <Dialog open={Boolean(deleting)} onOpenChange={(o) => !o && !deleteBusy && setDeleting(null)}>
        {deleting && (
          <DialogContent title="Xóa chiến dịch?" description={`${deleting.code} · ${deleting.title}`}>
            <p className="small" style={{ margin: 0 }}>
              Chiến dịch và nhật ký gửi sẽ bị xóa vĩnh viễn, không khôi phục được. Tin nhắn đã gửi trên Zalo vẫn giữ nguyên.
            </p>
            <div className="zcl-modal-foot">
              <button type="button" className="btn ghost" disabled={deleteBusy} onClick={() => setDeleting(null)}>
                Hủy
              </button>
              <button type="button" className="btn danger" disabled={deleteBusy} onClick={confirmDelete}>
                <Trash2 className="icon" />
                {deleteBusy ? 'Đang xóa...' : 'Xóa chiến dịch'}
              </button>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
