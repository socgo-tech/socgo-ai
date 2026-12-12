import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, CalendarClock, Plus, Share2, Users, Video } from 'lucide-react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { formatDateVi, formatTimeVi } from '@/lib/utils';
import type { SocialPlatform, SocialSummary } from '@/types';
import { SocialNav } from './SocialNav';

const PLATFORM_META: Record<
  SocialPlatform,
  { name: string; color: string; desc: string; route: string }
> = {
  facebook: {
    name: 'Facebook',
    color: '#1877F2',
    desc: 'Fanpage, Profile, Reels & Hội nhóm cộng đồng',
    route: '/social/facebook',
  },
  tiktok: {
    name: 'TikTok',
    color: '#0f172a',
    desc: 'Kênh video ngắn, Hashtag xu hướng & Khung giờ vàng',
    route: '/social/tiktok',
  },
  youtube: {
    name: 'YouTube',
    color: '#FF0000',
    desc: 'Kênh Video dài, YouTube Shorts & Danh sách phát',
    route: '/social/youtube',
  },
};

export function SocialOverviewPage() {
  const { showToast } = useToast();
  const [summary, setSummary] = useState<SocialSummary | null>(null);
  const [loading, setLoading] = useState(true);

  const loadData = useCallback(async () => {
    try {
      const data = await api.socialSummary();
      setSummary(data);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải tổng quan Mạng xã hội.');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useRealtime(['social_accounts', 'social_targets', 'social_posts'], loadData);

  return (
    <div className="zo-page m-bleed">
      <header className="zo-head">
        <div>
          <div className="row wrap" style={{ gap: 10 }}>
            <h1>Mạng xã hội · Đa kênh</h1>
            <span className="zo-state-pill live">
              <i />
              Facebook · TikTok · YouTube
            </span>
          </div>
          <p className="muted small" style={{ marginTop: 4 }}>
            Quản lý tập trung Fanpage/Nhóm Facebook, Kênh TikTok, Kênh YouTube và lịch xuất bản nội dung AI.
          </p>
        </div>

        <Link className="btn primary" to="/social/posts?new=1">
          <Plus className="icon" />
          Lên bài đăng đa kênh
        </Link>
      </header>

      <SocialNav />

      {/* 4-Cell Ledger */}
      <section className="zo-ledger">
        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Kênh đang kết nối</div>
          <div className="zo-ledger-val">
            {loading ? '—' : summary?.active_accounts ?? 0}
            <span className="zo-ledger-denom"> / {summary?.total_accounts ?? 0}</span>
          </div>
          <div className="zo-ledger-sub">{summary?.total_targets ?? 0} nhóm / danh sách đích</div>
        </div>

        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Đã lên lịch / Chờ duyệt</div>
          <div className="zo-ledger-val">
            {loading ? '—' : (summary?.scheduled_posts ?? 0) + (summary?.pending_posts ?? 0)}
          </div>
          <div className="zo-ledger-sub">
            {summary?.scheduled_posts ?? 0} hẹn giờ · {summary?.pending_posts ?? 0} chờ CEO duyệt
          </div>
        </div>

        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Nội dung đã xuất bản</div>
          <div className="zo-ledger-val" style={{ color: 'var(--success)' }}>
            {loading ? '—' : summary?.published_posts ?? 0}
          </div>
          <div className="zo-ledger-sub">Trên tổng {summary?.total_posts ?? 0} bài đã tạo</div>
        </div>

        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Lượt xem & Tương tác</div>
          <div className="zo-ledger-val">
            {loading ? '—' : (summary?.total_views ?? 0).toLocaleString('vi-VN')}
          </div>
          <div className="zo-ledger-sub">
            {(summary?.total_engagement ?? 0).toLocaleString('vi-VN')} lượt thích · bình luận · chia sẻ
          </div>
        </div>
      </section>

      {/* 3 Platform Architectural Pillars */}
      <div className="grid3">
        {(['facebook', 'tiktok', 'youtube'] as SocialPlatform[]).map((pl) => {
          const meta = PLATFORM_META[pl];
          const stat = summary?.by_platform.find((x) => x.platform === pl);
          return (
            <article
              key={pl}
              className="zo-panel"
              style={{ borderTop: `3px solid ${meta.color}` }}
            >
              <header className="zo-panel-head">
                <div>
                  <div className="row" style={{ gap: 8 }}>
                    <span className="pp-dept-dot" style={{ background: meta.color }} />
                    <h2>{meta.name}</h2>
                  </div>
                  <p className="tiny muted" style={{ marginTop: 2 }}>
                    {meta.desc}
                  </p>
                </div>
                <Link to={meta.route} className="btn ghost sm">
                  Mở <ArrowUpRight style={{ width: 14, height: 14 }} />
                </Link>
              </header>

              <div style={{ padding: '16px 20px' }} className="stack">
                <div className="rp-mini-grid2">
                  <div className="rp-zalo-stat">
                    <span className="tiny muted">Kênh / Trang</span>
                    <strong>{stat?.accounts_count ?? 0}</strong>
                    <span className="tiny muted">{stat?.targets_count ?? 0} nhóm / playlist</span>
                  </div>
                  <div className="rp-zalo-stat">
                    <span className="tiny muted">Theo dõi (Followers)</span>
                    <strong>{(stat?.followers_total ?? 0).toLocaleString('vi-VN')}</strong>
                    <span className="tiny muted">{stat?.published_posts ?? 0} đã đăng</span>
                  </div>
                </div>

                <div className="between tiny muted" style={{ paddingTop: 4 }}>
                  <span>
                    <CalendarClock style={{ width: 12, height: 12, display: 'inline', marginRight: 4 }} />
                    {stat?.scheduled_posts ?? 0} bài sắp đăng
                  </span>
                  <span>{(stat?.views_total ?? 0).toLocaleString('vi-VN')} lượt xem</span>
                </div>
              </div>
            </article>
          );
        })}
      </div>

      {/* Upcoming Schedule + Quick Jump */}
      <section className="zo-panel">
        <header className="zo-panel-head">
          <div className="row" style={{ gap: 8 }}>
            <Share2 style={{ width: 16, height: 16, color: 'var(--primary-text)' }} />
            <h2>Lịch xuất bản sắp tới & Chờ duyệt ({summary?.upcoming_posts.length ?? 0})</h2>
          </div>
          <Link to="/social/posts" className="zo-text-link">
            Xem toàn bộ kho bài ↗
          </Link>
        </header>

        {!summary || summary.upcoming_posts.length === 0 ? (
          <div className="agp-empty">
            Chưa có bài đăng nào đang lên lịch.{' '}
            <Link to="/social/posts?new=1" className="agp-inline-link">
              Tạo bài đăng đầu tiên từ sản phẩm AI →
            </Link>
          </div>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Bài đăng</th>
                  <th>Nền tảng</th>
                  <th>Kênh đích</th>
                  <th>Lịch đăng</th>
                  <th>Trạng thái</th>
                </tr>
              </thead>
              <tbody>
                {summary.upcoming_posts.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <div className="row" style={{ gap: 7 }}>
                        <span className="tasks-code-chip">{p.code}</span>
                        <strong className="small">{p.title}</strong>
                      </div>
                    </td>
                    <td className="small">
                      <span className="row" style={{ gap: 6 }}>
                        <span
                          className="pp-dept-dot"
                          style={{ background: PLATFORM_META[p.platform].color }}
                        />
                        {PLATFORM_META[p.platform].name} · {p.content_type}
                      </span>
                    </td>
                    <td className="tiny muted">{p.account_name || 'Chưa gán kênh'}</td>
                    <td className="tiny muted">
                      {p.scheduled_at
                        ? `${formatTimeVi(p.scheduled_at)} · ${formatDateVi(p.scheduled_at)}`
                        : 'Đăng ngay khi duyệt'}
                    </td>
                    <td>
                      <span className={`badge ${p.status === 'scheduled' ? 'blue' : 'yellow'}`}>
                        {p.status === 'scheduled' ? 'Đã lên lịch' : 'Chờ CEO duyệt'}
                      </span>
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
