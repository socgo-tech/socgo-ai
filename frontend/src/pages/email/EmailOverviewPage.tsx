import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Check,
  Globe,
  Mail,
  Pause,
  Play,
  Plus,
  Send,
  Sparkles,
  UserPlus,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import type { EmailSummary } from '@/types';
import { EmailNav } from './EmailNav';

export function EmailOverviewPage() {
  const { showToast } = useToast();
  const [summary, setSummary] = useState<EmailSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [pausing, setPausing] = useState(false);
  const [trackingUrl, setTrackingUrl] = useState('');
  const [savingUrl, setSavingUrl] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const data = await api.emailSummary();
      setSummary(data);
      setTrackingUrl((prev) => (prev === '' ? data.tracking_base_url || '' : prev));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải tổng quan Kênh Email.');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useRealtime(['email_accounts', 'email_campaigns', 'email_inbox'], loadData);

  const handleToggleGlobalPause = async () => {
    if (!summary) return;
    setPausing(true);
    try {
      const next = !summary.global_paused;
      await api.emailGlobalPause(next);
      await loadData();
      showToast(
        next ? 'Đã tạm dừng toàn bộ hoạt động Kênh Email.' : 'Đã kích hoạt lại Kênh Email.'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể cập nhật trạng thái.');
    } finally {
      setPausing(false);
    }
  };

  const handleSaveTrackingUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingUrl(true);
    try {
      await api.emailSetTrackingUrl(trackingUrl);
      await loadData();
      showToast('Đã lưu tên miền Tracking Mở/Click Email.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể lưu URL Tracking.');
    } finally {
      setSavingUrl(false);
    }
  };

  const chartDays = summary?.daily_chart || [];
  const hasChartData = chartDays.some((d) => d.sent > 0 || d.opened > 0 || d.replied > 0);
  const maxDayVal = Math.max(1, ...chartDays.flatMap((d) => [d.sent, d.opened, d.replied]));
  const isLocalTracking =
    !summary?.tracking_base_url || summary.tracking_base_url.includes('localhost');

  return (
    <div className="zo-page m-bleed">
      <header className="zo-head">
        <div>
          <div className="row wrap" style={{ gap: 10 }}>
            <h1>Kênh Email</h1>
            {summary && (
              <span className={`zo-state-pill ${summary.global_paused ? 'paused' : 'live'}`}>
                <i />
                {summary.global_paused ? 'Đang tạm dừng toàn bộ' : 'Tự động · AI Auto-Reply 100%'}
              </span>
            )}
          </div>
          <p className="muted small" style={{ marginTop: 4 }}>
            Gửi chuỗi email đa bước qua Gmail, tracking Mở/Click/Trả lời và tự động trả lời 100% sau khi duyệt.
          </p>
        </div>

        <div className="row wrap" style={{ gap: 10 }}>
          {summary && (
            <button
              type="button"
              className={`btn ${summary.global_paused ? 'primary' : 'ap-reject-btn'}`}
              disabled={pausing}
              onClick={handleToggleGlobalPause}
            >
              {summary.global_paused ? <Play className="icon" /> : <Pause className="icon" />}
              {summary.global_paused ? 'Tiếp tục Kênh Email' : 'Tạm dừng toàn bộ'}
            </button>
          )}
          <Link className="btn primary" to="/email/campaigns/new">
            <Plus className="icon" />
            Tạo chiến dịch Email
          </Link>
        </div>
      </header>

      <EmailNav />

      {/* 5-Cell Architectural Ledger */}
      <section className="rp-ledger em-ledger" aria-label="Chỉ số Kênh Email">
        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Gmail đang bật</div>
          <div className="zo-ledger-val">
            {loading ? '—' : summary?.online_accounts ?? 0}
            <span className="zo-ledger-denom"> / {summary?.total_accounts ?? 0}</span>
          </div>
          <div className="zo-ledger-sub">
            {summary?.running_campaigns ?? 0} chiến dịch chạy · {summary?.pending_campaigns ?? 0} chờ duyệt
          </div>
        </div>

        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Đã gửi hôm nay</div>
          <div className="zo-ledger-val">
            {loading ? '—' : summary?.sent_today ?? 0}
            <span className="zo-ledger-denom"> / {summary?.daily_cap ?? 0}</span>
          </div>
          <div className="zo-quota-row">
            <span className="zo-quota-track">
              <i
                style={{
                  width: `${
                    summary && summary.daily_cap > 0
                      ? Math.min(100, Math.round((summary.sent_today / summary.daily_cap) * 100))
                      : 0
                  }%`,
                }}
              />
            </span>
          </div>
        </div>

        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Tỷ lệ Mở đọc (Open)</div>
          <div className="zo-ledger-val">
            {loading || summary?.open_rate === null || summary?.open_rate === undefined
              ? '—'
              : `${summary.open_rate}%`}
          </div>
          <div className="zo-ledger-sub">
            {summary?.total_opened ?? 0} đã mở / {summary?.total_sent ?? 0} đã gửi
          </div>
        </div>

        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Tỷ lệ Bấm link (Click)</div>
          <div className="zo-ledger-val">
            {loading || summary?.click_rate === null || summary?.click_rate === undefined
              ? '—'
              : `${summary.click_rate}%`}
          </div>
          <div className="zo-ledger-sub">{summary?.total_clicked ?? 0} lượt bấm liên kết</div>
        </div>

        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Tỷ lệ Trả lời (Reply)</div>
          <div className="zo-ledger-val" style={{ color: 'var(--success)' }}>
            {loading || summary?.reply_rate === null || summary?.reply_rate === undefined
              ? '—'
              : `${summary.reply_rate}%`}
          </div>
          <div className="zo-ledger-sub">{summary?.total_replied ?? 0} phản hồi khách hàng</div>
        </div>
      </section>

      {/* Main Split: 7-Day Email Funnel Chart + Quick Controls & Tracking Domain */}
      <div className="zo-main-split">
        <section className="zo-panel em-chart-panel">
          <header className="zo-panel-head em-chart-head">
            <div>
              <h2>Hiệu suất gửi · đọc · trả lời (7 ngày)</h2>
              <p className="tiny muted">Theo dõi trực tiếp phản ứng người nhận theo từng ngày (UTC+7)</p>
            </div>
            <div className="rp-inline-legend">
              <span>
                <i style={{ background: '#93c5fd' }} />
                Đã gửi
              </span>
              <span>
                <i style={{ background: '#0056e0' }} />
                Đã đọc
              </span>
              <span>
                <i style={{ background: '#16a34a' }} />
                Trả lời
              </span>
            </div>
          </header>

          <div className="em-chart-body">
            {!hasChartData && (
              <p className="em-chart-empty tiny muted">Chưa có dữ liệu gửi trong 7 ngày qua</p>
            )}
            <div className="rp-grouped-bars" style={{ gridTemplateColumns: 'repeat(7, minmax(0, 1fr))' }}>
              {chartDays.map((d) => {
                const cols = [
                  { key: 'sent', val: d.sent, color: '#93c5fd', title: 'Đã gửi' },
                  { key: 'open', val: d.opened, color: '#0056e0', title: 'Đã đọc' },
                  { key: 'rep', val: d.replied, color: '#16a34a', title: 'Trả lời' },
                ];
                return (
                  <div key={d.date} className="rp-bar-group">
                    <div className="rp-bar-cols em-bar-cols" style={{ gap: 4 }}>
                      {cols.map((c) => {
                        const pct = c.val > 0 ? Math.max(10, Math.round((c.val / maxDayVal) * 100)) : 0;
                        return (
                          <div key={c.key} className="rp-bar-col" style={{ width: 14 }}>
                            <span className="rp-bar-num" style={{ fontSize: 10 }}>
                              {c.val > 0 ? c.val : ''}
                            </span>
                            <div className="rp-bar-track">
                              <div
                                className="rp-bar-fill"
                                style={{ height: `${pct}%`, background: c.color }}
                                title={`${d.label} · ${c.title}: ${c.val}`}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    <div className="tiny muted">{d.label}</div>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* Public Tracking URL Box */}
        <section className="zo-panel">
          <header className="zo-panel-head">
            <div className="row" style={{ gap: 7 }}>
              <Globe style={{ width: 15, height: 15, color: 'var(--primary-text)' }} />
              <h2>Miền Tracking Mở / Click</h2>
            </div>
            <span className={`badge ${isLocalTracking ? 'yellow' : 'green'}`}>
              {isLocalTracking ? 'Đang chạy Local' : 'Public HTTPS'}
            </span>
          </header>

          <form onSubmit={handleSaveTrackingUrl} className="stack">
            <p className="tiny muted" style={{ lineHeight: 1.55 }}>
              Người nhận bên ngoài cần truy cập được URL này để ghi nhận <b>Đã mở đọc (pixel)</b> và{' '}
              <b>Đã bấm link</b>. Khi chạy local, hãy trỏ qua Cloudflare Tunnel / domain công khai.
            </p>
            <div className="row" style={{ gap: 8 }}>
              <input
                className="field grow"
                placeholder="https://track.socgo.vn (hoặc Cloudflare Tunnel)"
                value={trackingUrl}
                onChange={(e) => setTrackingUrl(e.target.value)}
              />
              <button type="submit" className="btn primary sm" disabled={savingUrl}>
                <Check style={{ width: 14, height: 14 }} />
                Lưu
              </button>
            </div>
          </form>
        </section>
      </div>

      {/* Quick Actions (1 single horizontal row) */}
      <section className="zo-panel">
        <header className="zo-panel-head">
          <h2>Thao tác nhanh</h2>
        </header>
        <div className="em-quick-row">
          <Link to="/email/accounts" className="zo-row-link">
            <Mail style={{ width: 16, height: 16, color: 'var(--primary-text)', flexShrink: 0 }} />
            <div className="grow" style={{ minWidth: 0 }}>
              <strong className="small">Kết nối tài khoản Gmail</strong>
              <div className="tiny muted">Thêm nhiều Gmail gửi song song &amp; đồng bộ IMAP</div>
            </div>
            <span className="tiny muted">→</span>
          </Link>
          <Link to="/email/campaigns/new" className="zo-row-link">
            <Send style={{ width: 16, height: 16, color: '#16a34a', flexShrink: 0 }} />
            <div className="grow" style={{ minWidth: 0 }}>
              <strong className="small">Lên chuỗi chiến dịch nhiều Email</strong>
              <div className="tiny muted">Rẽ nhánh Chưa mở / Đã mở chưa trả lời</div>
            </div>
            <span className="tiny muted">→</span>
          </Link>
          <Link to="/email/contacts" className="zo-row-link">
            <UserPlus style={{ width: 16, height: 16, color: '#d97706', flexShrink: 0 }} />
            <div className="grow" style={{ minWidth: 0 }}>
              <strong className="small">Nhập danh bạ người nhận</strong>
              <div className="tiny muted">Dán danh sách email hoặc tải từ CSV</div>
            </div>
            <span className="tiny muted">→</span>
          </Link>
          <Link to="/email/inbox" className="zo-row-link">
            <Sparkles style={{ width: 16, height: 16, color: '#7c3aed', flexShrink: 0 }} />
            <div className="grow" style={{ minWidth: 0 }}>
              <strong className="small">Theo dõi AI tự động trả lời</strong>
              <div className="tiny muted">Xem luồng phản hồi và kết quả tự động 100%</div>
            </div>
            <span className="tiny muted">→</span>
          </Link>
        </div>
      </section>

      {/* Connected Gmail Fleet */}
      <section className="zo-panel">
        <header className="zo-panel-head">
          <h2>Tài khoản Gmail đang kết nối ({summary?.accounts.length ?? 0})</h2>
          <Link to="/email/accounts" className="zo-text-link">
            Quản lý tài khoản ↗
          </Link>
        </header>
        {!summary || summary.accounts.length === 0 ? (
          <div className="agp-empty">
            Chưa kết nối tài khoản Gmail nào.{' '}
            <Link to="/email/accounts" className="agp-inline-link">
              Thêm tài khoản Gmail ngay →
            </Link>
          </div>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Tài khoản</th>
                  <th>Trạng thái</th>
                  <th>Đã gửi hôm nay</th>
                  <th>Auto-Reply 100%</th>
                  <th>Đồng bộ IMAP</th>
                </tr>
              </thead>
              <tbody>
                {summary.accounts.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <strong className="small">{a.display_name}</strong>
                      <div className="tiny muted">{a.email}</div>
                    </td>
                    <td>
                      <span className={`badge ${a.status === 'active' && a.enabled ? 'green' : 'yellow'}`}>
                        {a.status === 'active' && a.enabled ? 'Sẵn sàng' : 'Tạm dừng'}
                      </span>
                    </td>
                    <td className="small" style={{ fontVariantNumeric: 'tabular-nums' }}>
                      <b>{a.sent_today}</b> / {a.daily_limit}
                    </td>
                    <td>
                      <span className={`badge ${a.auto_reply_enabled ? 'blue' : ''}`}>
                        {a.auto_reply_enabled ? 'Tự động 100%' : 'Tắt'}
                      </span>
                    </td>
                    <td className="tiny muted">
                      {a.last_synced_at ? new Date(a.last_synced_at).toLocaleString('vi-VN') : 'Chưa đồng bộ'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
