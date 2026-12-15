import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowUpRight,
  Heart,
  Inbox,
  MessageCircle,
  Pause,
  Play,
  Plus,
  Radio,
  Send,
  ShieldAlert,
  UserPlus,
  Users,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { formatDateVi, getInitials } from '@/lib/utils';
import {
  ZaloNavTabs,
  ZALO_CAMPAIGN_STATUS_META,
  ZALO_TASK_TYPE_LABELS,
} from '@/components/ZaloNavTabs';
import type { ZaloAccount, ZaloSummary } from '@/types';

function AccountAvatar({ acc }: { acc: ZaloAccount }) {
  const [failed, setFailed] = useState(false);
  if (acc.avatar && !failed) {
    return (
      <span className="zo-acc-avt">
        <img
          src={acc.avatar}
          alt={acc.name}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      </span>
    );
  }
  return <span className="zo-acc-avt fallback">{getInitials(acc.name)}</span>;
}

const QUICK_LAUNCH = [
  {
    key: 'friend',
    title: 'Kết bạn',
    desc: 'Gửi lời mời theo danh sách',
    to: '/zalo/campaigns/new?task=friend',
    icon: UserPlus,
  },
  {
    key: 'message',
    title: 'Nhắn tin',
    desc: 'Chăm sóc & tiếp cận cá nhân',
    to: '/zalo/campaigns/new?task=message',
    icon: MessageCircle,
  },
  {
    key: 'group',
    title: 'Tương tác nhóm',
    desc: 'Duy trì hiện diện tự nhiên',
    to: '/zalo/campaigns/new?task=group',
    icon: Heart,
  },
  {
    key: 'post',
    title: 'Đăng nhóm',
    desc: 'Phân phối bài vào nhóm đã duyệt',
    to: '/zalo/campaigns/new?task=post',
    icon: Send,
  },
  {
    key: 'join_group',
    title: 'Tham gia nhóm',
    desc: 'Tự động vào nhóm theo link / Excel',
    to: '/zalo/campaigns/new?task=join_group',
    icon: Users,
  },
  {
    key: 'radar',
    title: 'Rada đi săn',
    desc: 'Quét từ khóa nhóm & bắt khách tiềm năng',
    to: '/zalo/campaigns/new?task=radar',
    icon: Radio,
  },
] as const;

export function ZaloOverviewPage() {
  const { showToast } = useToast();
  const [data, setData] = useState<ZaloSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [togglingPause, setTogglingPause] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const res = await api.zaloOverview();
      setData(res);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải tổng quan Kênh Zalo.');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useRealtime(['zalo_accounts', 'zalo_campaigns', 'zalo_inbox', 'approvals'], loadData);

  const handleToggleGlobalPause = async () => {
    if (!data) return;
    setTogglingPause(true);
    try {
      const next = !data.global_paused;
      await api.zaloGlobalPause(next);
      await loadData();
      showToast(
        next
          ? 'Đã tạm dừng toàn bộ hoạt động gửi tin Kênh Zalo.'
          : 'Đã mở lại bộ điều phối Kênh Zalo.'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể thay đổi trạng thái tạm dừng.');
    } finally {
      setTogglingPause(false);
    }
  };

  const chart = data?.daily_chart || [];
  const total7d = chart.reduce((s, c) => s + (c.count || 0), 0);
  const maxChart = Math.max(10, ...chart.map((c) => c.count));
  const yTicks = [maxChart, Math.round(maxChart * 0.5), 0];
  const capPct =
    data && data.online_daily_cap > 0
      ? Math.min(100, Math.round((data.sent_today / data.online_daily_cap) * 100))
      : 0;
  const campaigns = data?.recent_campaigns || [];
  const accounts = data?.accounts || [];

  return (
    <div className="zo-page m-bleed">
      {/* Architectural Header */}
      <header className="zo-head zo-head-compact">
        <div className="zo-head-left">
          <div className="row" style={{ gap: 8, alignItems: 'center' }}>
            <h1>Kênh Zalo</h1>
            <span className={`zo-state-pill ${data?.global_paused ? 'paused' : 'live'}`}>
              <i />
              <span className="pd-label-pc">{data?.global_paused ? 'Đang tạm dừng' : 'Đang hoạt động'}</span>
              <span className="pd-label-mb">{data?.global_paused ? 'Dừng' : 'Chạy'}</span>
            </span>
          </div>
          <p className="muted small" style={{ marginTop: 4 }}>
            Điều phối tài khoản, lưu lượng gửi an toàn và chiến dịch theo khung giờ 07:00–21:00.
          </p>
        </div>

        <div className="row zo-head-actions" style={{ gap: 6 }}>
          <button
            type="button"
            className={`btn zo-head-icon-act ${data?.global_paused ? 'primary' : 'zo-pause-btn'}`}
            disabled={togglingPause || !data}
            title={data?.global_paused ? 'Tiếp tục gửi' : 'Tạm dừng toàn bộ'}
            aria-label={data?.global_paused ? 'Tiếp tục gửi' : 'Tạm dừng toàn bộ'}
            onClick={handleToggleGlobalPause}
          >
            {data?.global_paused ? <Play className="icon" /> : <Pause className="icon" />}
            <span className="pd-label-pc">{data?.global_paused ? 'Tiếp tục gửi' : 'Tạm dừng toàn bộ'}</span>
          </button>
          <Link className="btn primary zo-head-cta" to="/zalo/campaigns/new">
            <Plus className="icon" />
            <span className="pd-label-pc">Tạo chiến dịch</span>
            <span className="pd-label-mb">Tạo mới</span>
          </Link>
        </div>
      </header>

      <ZaloNavTabs />

      {/* Critical Alerts ONLY when genuinely active */}
      {data?.global_paused && (
        <div className="zo-banner danger">
          <AlertTriangle style={{ width: 16, height: 16, flex: 'none' }} />
          <span>
            <strong>Hệ thống gửi đang tạm dừng.</strong> Toàn bộ chiến dịch đã được giữ lại cho tới khi anh bấm Tiếp tục gửi.
          </span>
        </div>
      )}

      {data && data.restricted_list && data.restricted_list.length > 0 && (
        <div className="zo-banner warn">
          <ShieldAlert style={{ width: 16, height: 16, flex: 'none' }} />
          <span>
            <strong>{data.restricted_list.map((r) => r.name).join(', ')}</strong> đang bị hạn chế và tự động loại khỏi danh sách gửi.{' '}
            <Link to="/zalo/accounts" className="strong blue">
              Kiểm tra tài khoản →
            </Link>
          </span>
        </div>
      )}

      {/* Unified Architectural Metric Ledger (1 cohesive frame, 4 hairlined cells — zero rainbow boxes) */}
      <section className="zo-ledger" aria-label="Chỉ số vận hành Kênh Zalo">
        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Tài khoản trực tuyến</div>
          <div className="zo-ledger-val">
            {loading ? '—' : data?.online_accounts ?? 0}
            <span className="zo-ledger-denom"> / {loading ? '—' : data?.total_accounts ?? 0}</span>
          </div>
          <div className="zo-ledger-sub">
            {(data?.restricted_accounts ?? 0) > 0 ? (
              <span style={{ color: 'var(--danger)', fontWeight: 600 }}>
                {data?.restricted_accounts} hạn chế · {data?.offline_accounts ?? 0} ngoại tuyến
              </span>
            ) : (
              <span>
                {data?.offline_accounts ?? 0} ngoại tuyến · 0 hạn chế
              </span>
            )}
          </div>
        </div>

        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Hạn mức gửi hôm nay</div>
          <div className="zo-ledger-val">
            {loading ? '—' : data?.sent_today ?? 0}
            <span className="zo-ledger-denom"> / {loading ? '—' : data?.online_daily_cap ?? 0}</span>
          </div>
          <div className="zo-quota-row">
            <span className="zo-quota-track">
              <i style={{ width: `${capPct}%` }} />
            </span>
            <span className="zo-ledger-sub">{capPct}%</span>
          </div>
        </div>

        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Chiến dịch hoạt động</div>
          <div className="zo-ledger-val">{loading ? '—' : data?.running_campaigns ?? 0}</div>
          <div className="zo-ledger-sub">
            {data?.pending_campaigns ?? 0} chờ duyệt · {data?.completed_campaigns ?? 0} hoàn thành
          </div>
        </div>

        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Tỷ lệ phản hồi</div>
          <div className="zo-ledger-val">
            {loading || data?.reply_rate === null || data?.reply_rate === undefined
              ? '—'
              : `${data.reply_rate}%`}
          </div>
          <div className="zo-ledger-sub">
            {data?.reply_total ?? 0} phản hồi / {data?.sent_total ?? 0} lượt gửi
          </div>
        </div>
      </section>

      {/* Asymmetric 2-Column Studio Grid (Operations Left 62% | Live Fleet & Launchpad Right 38%) */}
      <div className="zo-grid">
        {/* LEFT COLUMN: Traffic Chart + Recent Campaigns */}
        <div className="zo-col-main">
          <section className="zo-panel">
            <div className="zo-panel-head">
              <div>
                <h2>Lưu lượng gửi 7 ngày</h2>
                <p className="tiny muted">Biến động lượt gửi thực tế theo ngày (UTC+7)</p>
              </div>
              <div className="zo-chart-total">
                <strong>{total7d.toLocaleString('vi-VN')}</strong>
                <span className="tiny muted">lượt / 7 ngày</span>
              </div>
            </div>

            <div className="zo-chart" role="img" aria-label="Biểu đồ lượt tin gửi Zalo 7 ngày">
              <div className="zo-y-axis">
                {yTicks.map((t, i) => (
                  <span key={i}>{t}</span>
                ))}
              </div>
              <div className="zo-plot">
                <div className="zo-gridlines" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </div>
                <div className="zo-bars">
                  {chart.map((col, idx) => {
                    const isToday = idx === chart.length - 1;
                    const pct = col.count > 0 ? Math.max(6, Math.round((col.count / maxChart) * 100)) : 0;
                    return (
                      <div key={col.date} className="zo-bar-col" title={`${col.label}: ${col.count} lượt`}>
                        <div className="zo-bar-wrap">
                          {col.count > 0 && <span className="zo-bar-val">{col.count}</span>}
                          <div
                            className={`zo-bar ${isToday ? 'today' : ''} ${col.count === 0 ? 'zero' : ''}`}
                            style={{ height: col.count > 0 ? `${pct}%` : '2px' }}
                          />
                        </div>
                        <span className={`zo-bar-lbl ${isToday ? 'today' : ''}`}>{col.label}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </section>

          <section className="zo-panel">
            <div className="zo-panel-head">
              <div>
                <h2>Chiến dịch gần đây</h2>
                <p className="tiny muted">Mọi chiến dịch mới đều qua bước duyệt mức đỏ trước khi chạy</p>
              </div>
              <Link className="zo-text-link" to="/zalo/campaigns">
                Xem tất cả
                <ArrowUpRight style={{ width: 14, height: 14 }} />
              </Link>
            </div>

            {campaigns.length === 0 ? (
              <div className="zo-empty-inline">
                <div>
                  <div className="strong small" style={{ color: 'var(--ink)' }}>
                    Chưa có chiến dịch nào được khởi tạo
                  </div>
                  <p className="tiny muted" style={{ marginTop: 3 }}>
                    Chọn 1 tác vụ ở cột bên phải hoặc bấm Tạo chiến dịch để thiết lập mục tiêu và trình duyệt.
                  </p>
                </div>
                <Link className="btn sm" to="/zalo/campaigns/new">
                  <Plus style={{ width: 14, height: 14 }} />
                  Tạo ngay
                </Link>
              </div>
            ) : (
              <div className="tablewrap zo-table-wrap">
                <table className="zo-table zo-recent-table">
                  <thead>
                    <tr>
                      <th>Chiến dịch</th>
                      <th>Loại</th>
                      <th>Trạng thái</th>
                      <th>Tiến độ</th>
                      <th>Cập nhật</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {campaigns.map((c) => {
                      const st = ZALO_CAMPAIGN_STATUS_META[c.status] || { label: c.status, badge: '' };
                      const pct = c.target_count > 0 ? Math.round((c.sent_count / c.target_count) * 100) : 0;
                      return (
                        <tr key={c.id}>
                          <td>
                            <Link
                              className="strong zo-recent-title"
                              style={{ color: 'var(--ink)' }}
                              title={c.title}
                              to={`/zalo/campaigns/${c.id}`}
                            >
                              {c.title}
                            </Link>
                            <div className="tiny muted">
                              {c.code} · {c.account_ids.length || 'Tự chọn'} tài khoản
                            </div>
                          </td>
                          <td className="zo-recent-type">
                            <span className="zo-recent-type-pill">
                              {ZALO_TASK_TYPE_LABELS[c.task_type] || c.task_type}
                            </span>
                          </td>
                          <td className="zo-recent-status">
                            <span className={`badge ${st.badge}`}>{st.label}</span>
                          </td>
                          <td className="zo-recent-prog">
                            <div className="zo-recent-prog-top">
                              <span className="tiny strong" style={{ fontVariantNumeric: 'tabular-nums' }}>
                                {c.sent_count}/{c.target_count}
                              </span>
                              <span className="tiny muted zo-recent-pct">{pct}%</span>
                            </div>
                            <div className="zo-quota-track" style={{ marginTop: 4 }}>
                              <i style={{ width: `${pct}%` }} />
                            </div>
                          </td>
                          <td className="tiny muted zo-recent-date">{formatDateVi(c.updated_at)}</td>
                          <td className="zo-recent-act" style={{ textAlign: 'right' }}>
                            <Link className="zo-text-link zo-recent-detail-btn" to={`/zalo/campaigns/${c.id}`}>
                              Chi tiết
                              <ArrowUpRight className="zo-recent-detail-ico" style={{ width: 13, height: 13 }} />
                            </Link>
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

        {/* RIGHT COLUMN: Live Connected Fleet + 2x2 Quick Launchpad */}
        <div className="zo-col-side">
          <section className="zo-panel">
            <div className="zo-panel-head">
              <div>
                <h2>Tài khoản kết nối</h2>
                <p className="tiny muted">Trạng thái phiên & tài nguyên đồng bộ</p>
              </div>
              <Link className="zo-text-link" to="/zalo/accounts">
                Quản lý
                <ArrowUpRight style={{ width: 14, height: 14 }} />
              </Link>
            </div>

            {accounts.length === 0 ? (
              <div className="zo-empty-inline">
                <div className="tiny muted">Chưa kết nối tài khoản Zalo nào.</div>
                <Link className="btn sm primary" to="/zalo/accounts">
                  Quét QR
                </Link>
              </div>
            ) : (
              <div className="zo-acc-list">
                {accounts.slice(0, 4).map((acc) => {
                  const limit = acc.daily_stranger_limit || 30;
                  const usedPct = Math.min(100, Math.round(((acc.sent_today || 0) / limit) * 100));
                  const isOnline = acc.status === 'active';
                  const isRestricted = acc.status === 'restricted';
                  return (
                    <div key={acc.id} className="zo-acc-row">
                      <div className="row" style={{ gap: 10, minWidth: 0 }}>
                        <div className="zo-acc-avt-wrap">
                          <AccountAvatar acc={acc} />
                          <span
                            className={`zo-acc-dot ${
                              isOnline ? 'online' : isRestricted ? 'restricted' : 'offline'
                            }`}
                          />
                        </div>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div className="between" style={{ gap: 8 }}>
                            <strong className="small truncate" style={{ color: 'var(--ink)' }}>
                              {acc.name}
                            </strong>
                            <span className="tiny muted" style={{ fontVariantNumeric: 'tabular-nums', flex: 'none' }}>
                              {acc.sent_today || 0}/{limit} lượt
                            </span>
                          </div>
                          <div className="tiny muted" style={{ marginTop: 2 }}>
                            {(acc.groups_count || 0).toLocaleString('vi-VN')} nhóm ·{' '}
                            {(acc.friends_count || 0).toLocaleString('vi-VN')} bạn bè
                          </div>
                          <div className="zo-quota-track" style={{ marginTop: 6 }}>
                            <i style={{ width: `${usedPct}%` }} />
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="zo-panel-foot">
              <Link to="/zalo/inbox" className="zo-foot-action">
                <Inbox style={{ width: 14, height: 14 }} />
                Mở Hộp thư hợp nhất
              </Link>
              <Link to="/zalo/groups" className="zo-foot-action">
                Nhóm & Danh bạ
                <ArrowUpRight style={{ width: 13, height: 13 }} />
              </Link>
            </div>
          </section>

          <section className="zo-panel">
            <div className="zo-panel-head">
              <div>
                <h2>Khởi tạo nhanh</h2>
                <p className="tiny muted">Chọn loại chiến dịch muốn thiết lập</p>
              </div>
            </div>

            <div className="zo-launch-grid">
              {QUICK_LAUNCH.map((item) => {
                const Icon = item.icon;
                return (
                  <Link key={item.key} to={item.to} className="zo-launch-tile">
                    <div className="between">
                      <span className="zo-launch-ico">
                        <Icon style={{ width: 16, height: 16 }} />
                      </span>
                      <ArrowUpRight className="zo-launch-arrow" />
                    </div>
                    <div className="zo-launch-title">{item.title}</div>
                    <div className="zo-launch-desc">{item.desc}</div>
                  </Link>
                );
              })}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
