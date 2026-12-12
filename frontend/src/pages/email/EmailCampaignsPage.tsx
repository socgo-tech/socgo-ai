import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, Pause, Play, Plus, Search, X } from 'lucide-react';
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
import { formatDateVi, formatTimeVi, normalizeVi } from '@/lib/utils';
import type { EmailCampaign, EmailCampaignStatus } from '@/types';
import { EmailNav } from './EmailNav';

const STATUS_META: Record<EmailCampaignStatus, { label: string; cls: string }> = {
  draft: { label: 'Nháp', cls: '' },
  pending_approval: { label: 'Chờ CEO duyệt', cls: 'yellow' },
  running: { label: 'Đang chạy tự động', cls: 'blue' },
  paused: { label: 'Tạm dừng', cls: 'yellow' },
  completed: { label: 'Hoàn thành', cls: 'green' },
  rejected: { label: 'Từ chối', cls: 'red' },
};

export function EmailCampaignsPage() {
  const { showToast } = useToast();
  const [campaigns, setCampaigns] = useState<EmailCampaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'' | EmailCampaignStatus>('');
  const [dateRange, setDateRange] = useState<DateRangeValue>(INITIAL_DATE_RANGE);

  const loadData = useCallback(async () => {
    try {
      const list = await api.emailListCampaigns();
      setCampaigns(list);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải danh sách chiến dịch Email.');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useRealtime(['email_campaigns', 'approvals'], loadData);

  const handleToggleRun = async (c: EmailCampaign) => {
    try {
      if (c.status === 'running') {
        await api.emailPauseCampaign(c.id);
        showToast(`Đã tạm dừng chiến dịch ${c.code}.`);
      } else {
        await api.emailResumeCampaign(c.id);
        showToast(`Đã tiếp tục chạy chiến dịch ${c.code}.`);
      }
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể đổi trạng thái chiến dịch.');
    }
  };

  const hasFilters = Boolean(query.trim() || statusFilter || isDateRangeActive(dateRange));

  const filtered = useMemo(() => {
    const q = normalizeVi(query);
    return campaigns.filter((c) => {
      if (statusFilter && c.status !== statusFilter) return false;
      if (
        q &&
        !normalizeVi(c.title).includes(q) &&
        !normalizeVi(c.code).includes(q) &&
        !(c.steps || []).some((s) => normalizeVi(s.subject).includes(q))
      ) {
        return false;
      }
      if (!matchesDateRange(c.created_at, dateRange)) return false;
      return true;
    });
  }, [campaigns, query, statusFilter, dateRange]);

  return (
    <div className="zo-page m-bleed">
      <header className="zo-head">
        <div>
          <h1>Chiến dịch nhiều Email</h1>
          <p className="muted small" style={{ marginTop: 4 }}>
            Chuỗi email tự động rẽ nhánh theo Mở / Trả lời · Chỉ cần CEO duyệt 1 lần là tự chạy & trả lời 100%.
          </p>
        </div>

        <Link className="btn primary" to="/email/campaigns/new">
          <Plus className="icon" />
          Lên chiến dịch mới
        </Link>
      </header>

      <EmailNav />

      <div className="tasks-toolbar">
        <div className="tasks-search-box">
          <Search className="tasks-search-ico" />
          <input
            type="search"
            placeholder="Tìm mã EM-..., tên chiến dịch, tiêu đề..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button type="button" className="tasks-clear-x" onClick={() => setQuery('')}>
              <X style={{ width: 13, height: 13 }} />
            </button>
          )}
        </div>

        <div className="tasks-filter-selects">
          <select
            className="tasks-select"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as '' | EmailCampaignStatus)}
          >
            <option value="">Tất cả trạng thái</option>
            <option value="pending_approval">Chờ CEO duyệt</option>
            <option value="running">Đang chạy</option>
            <option value="paused">Tạm dừng</option>
            <option value="completed">Hoàn thành</option>
          </select>

          <DateRangeFilter value={dateRange} onChange={setDateRange} label="Lọc ngày tạo chiến dịch" />

          {hasFilters && (
            <button
              type="button"
              className="btn ghost sm"
              onClick={() => {
                setQuery('');
                setStatusFilter('');
                setDateRange(INITIAL_DATE_RANGE);
              }}
            >
              <X style={{ width: 13, height: 13 }} />
              Đặt lại
            </button>
          )}
        </div>
      </div>

      <section className="zo-panel">
        {loading ? (
          <div className="agp-empty">Đang tải chiến dịch Email...</div>
        ) : filtered.length === 0 ? (
          <div className="agp-empty">
            {hasFilters ? 'Không tìm thấy chiến dịch khớp bộ lọc.' : 'Chưa có chiến dịch Email nào.'}
          </div>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Chiến dịch</th>
                  <th>Chuỗi bước</th>
                  <th>Đã gửi / Khách</th>
                  <th>Đã đọc</th>
                  <th>Bấm link</th>
                  <th>Trả lời</th>
                  <th>Trạng thái</th>
                  <th>Ngày tạo</th>
                  <th style={{ width: 110 }} />
                </tr>
              </thead>
              <tbody>
                {filtered.map((c) => {
                  const st = STATUS_META[c.status];
                  const openRate =
                    c.sent_count > 0 ? Math.round((c.open_count / c.sent_count) * 100) : 0;
                  const clickRate =
                    c.sent_count > 0 ? Math.round((c.click_count / c.sent_count) * 100) : 0;
                  const replyRate =
                    c.sent_count > 0 ? Math.round((c.reply_count / c.sent_count) * 100) : 0;
                  return (
                    <tr key={c.id}>
                      <td>
                        <div className="row" style={{ gap: 7 }}>
                          <span className="tasks-code-chip">{c.code}</span>
                          <Link to={`/email/campaigns/${c.id}`} className="strong small">
                            {c.title}
                          </Link>
                        </div>
                        <div className="tiny muted" style={{ marginTop: 2 }}>
                          {c.auto_reply_enabled ? 'AI Auto-Reply 100%' : 'Trả lời thủ công'}
                          {c.stop_on_reply ? ' · Dừng chuỗi khi rep' : ''}
                        </div>
                      </td>
                      <td className="small">{(c.steps || []).length} email</td>
                      <td className="small" style={{ fontVariantNumeric: 'tabular-nums' }}>
                        <b>{c.sent_count}</b> / {c.target_count}
                      </td>
                      <td className="small" style={{ fontVariantNumeric: 'tabular-nums' }}>
                        <b>{c.open_count}</b>{' '}
                        <span className="tiny muted">({c.sent_count > 0 ? `${openRate}%` : '—'})</span>
                      </td>
                      <td className="small" style={{ fontVariantNumeric: 'tabular-nums' }}>
                        <b>{c.click_count}</b>{' '}
                        <span className="tiny muted">({c.sent_count > 0 ? `${clickRate}%` : '—'})</span>
                      </td>
                      <td className="small" style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--success)' }}>
                        <b>{c.reply_count}</b>{' '}
                        <span className="tiny muted">({c.sent_count > 0 ? `${replyRate}%` : '—'})</span>
                      </td>
                      <td>
                        <span className={`badge ${st.cls}`}>{st.label}</span>
                      </td>
                      <td className="tiny muted" style={{ fontVariantNumeric: 'tabular-nums' }}>
                        <div>{formatDateVi(c.created_at)}</div>
                        <div>{formatTimeVi(c.created_at)}</div>
                      </td>
                      <td>
                        <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                          {(c.status === 'running' || c.status === 'paused') && (
                            <button
                              type="button"
                              className="btn ghost sm"
                              title={c.status === 'running' ? 'Tạm dừng' : 'Tiếp tục'}
                              onClick={() => handleToggleRun(c)}
                            >
                              {c.status === 'running' ? (
                                <Pause style={{ width: 13, height: 13 }} />
                              ) : (
                                <Play style={{ width: 13, height: 13 }} />
                              )}
                            </button>
                          )}
                          <Link className="btn ghost sm" to={`/email/campaigns/${c.id}`}>
                            <ArrowUpRight style={{ width: 14, height: 14 }} />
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
    </div>
  );
}
