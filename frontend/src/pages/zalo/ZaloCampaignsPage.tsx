import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, FileEdit, Plus, Radio, Search, ShieldAlert, X } from 'lucide-react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import {
  DateRangeFilter,
  INITIAL_DATE_RANGE,
  isDateRangeActive,
  matchesDateRange,
  type DateRangeValue,
} from '@/components/DateRangeFilter';
import { formatDateVi, normalizeVi } from '@/lib/utils';
import {
  ZaloNavTabs,
  ZALO_CAMPAIGN_STATUS_META,
  ZALO_TASK_TYPE_LABELS,
} from '@/components/ZaloNavTabs';
import type { ZaloAccount, ZaloCampaign } from '@/types';

export function ZaloCampaignsPage() {
  const { showToast } = useToast();
  const [campaigns, setCampaigns] = useState<ZaloCampaign[]>([]);
  const [accounts, setAccounts] = useState<ZaloAccount[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [accountFilter, setAccountFilter] = useState('');
  const [dateRange, setDateRange] = useState<DateRangeValue>(INITIAL_DATE_RANGE);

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

  const runningCount = campaigns.filter((c) => c.status === 'running').length;
  const pendingCount = campaigns.filter((c) => c.status === 'pending_approval').length;
  const doneCount = campaigns.filter((c) => c.status === 'completed').length;
  const draftCount = campaigns.filter((c) => c.status === 'draft').length;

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

  return (
    <>
      <div className="pagehead">
        <div>
          <div className="eyebrow">KÊNH ZALO</div>
          <h1>Chiến dịch Zalo</h1>
          <p>Từ bản nháp của AI đến phê duyệt mức đỏ và giám sát thực hiện.</p>
        </div>
        <Link className="btn primary" to="/zalo/campaigns/new">
          <Plus className="icon" />
          Tạo chiến dịch
        </Link>
      </div>

      <ZaloNavTabs />

      <div className="grid4">
        <section className="card stat">
          <div className="between">
            <span className="label">Đang chạy</span>
            <span className="tileicon green">
              <Radio className="icon" />
            </span>
          </div>
          <div className="num">{runningCount}</div>
          <div className="delta">Đã được Giám đốc duyệt</div>
        </section>

        <section className="card stat">
          <div className="between">
            <span className="label">Chờ phê duyệt</span>
            <span className="tileicon orange">
              <ShieldAlert className="icon" />
            </span>
          </div>
          <div className="num">{pendingCount}</div>
          <div className="delta">Mức đỏ · chưa gửi ra ngoài</div>
        </section>

        <section className="card stat">
          <div className="between">
            <span className="label">Hoàn thành</span>
            <span className="tileicon">
              <CheckCircle2 className="icon" />
            </span>
          </div>
          <div className="num">{doneCount}</div>
          <div className="delta">Đã xử lý xong mục tiêu</div>
        </section>

        <section className="card stat">
          <div className="between">
            <span className="label">Bản nháp</span>
            <span className="tileicon purple">
              <FileEdit className="icon" />
            </span>
          </div>
          <div className="num">{draftCount}</div>
          <div className="delta">AI đang chuẩn bị</div>
        </section>
      </div>

      <div className="tasks-toolbar">
        <div className="tasks-search-box">
          <Search className="tasks-search-ico" />
          <input
            type="search"
            placeholder="Tìm theo tên hoặc mã chiến dịch ZL-..."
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
            aria-label="Trạng thái chiến dịch"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="">Tất cả trạng thái</option>
            <option value="running">Đang chạy</option>
            <option value="pending_approval">Chờ duyệt</option>
            <option value="paused">Tạm dừng</option>
            <option value="completed">Hoàn thành</option>
            <option value="draft">Bản nháp</option>
          </select>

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

      <section className="card">
        <div className="between" style={{ marginBottom: 14 }}>
          <h2>Danh sách chiến dịch ({filtered.length})</h2>
        </div>

        {filtered.length === 0 ? (
          <div className="empty">Không có chiến dịch Zalo nào phù hợp bộ lọc.</div>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Chiến dịch</th>
                  <th>Loại</th>
                  <th>Trạng thái</th>
                  <th>Tiến độ</th>
                  <th>Phản hồi</th>
                  <th>Cập nhật</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {filtered.map((c) => {
                  const st = ZALO_CAMPAIGN_STATUS_META[c.status] || { label: c.status, badge: '' };
                  const pct = c.target_count > 0 ? Math.round((c.sent_count / c.target_count) * 100) : 0;
                  return (
                    <tr key={c.id}>
                      <td>
                        <Link className="strong blue" to={`/zalo/campaigns/${c.id}`}>
                          {c.title}
                        </Link>
                        <div className="tiny muted">
                          {c.code} · {c.account_ids.length || 'Tự chọn'} tài khoản · {c.start_time}–{c.end_time}
                        </div>
                      </td>
                      <td>{ZALO_TASK_TYPE_LABELS[c.task_type] || c.task_type}</td>
                      <td>
                        <span className={`badge ${st.badge}`}>{st.label}</span>
                      </td>
                      <td style={{ minWidth: 120 }}>
                        <div className="small strong">
                          {c.sent_count}/{c.target_count}
                        </div>
                        <div className="progress">
                          <i style={{ width: `${pct}%` }} />
                        </div>
                      </td>
                      <td>{c.reply_count}</td>
                      <td>{formatDateVi(c.updated_at)}</td>
                      <td>
                        <div className="row" style={{ gap: 6 }}>
                          {c.status === 'pending_approval' && (
                            <Link className="btn primary" to="/approvals">
                              Duyệt
                            </Link>
                          )}
                          <Link className="btn" to={`/zalo/campaigns/${c.id}`}>
                            Xem
                          </Link>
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
    </>
  );
}
