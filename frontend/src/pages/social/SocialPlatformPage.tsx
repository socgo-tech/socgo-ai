import React, { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertTriangle, ExternalLink, Globe, Plus, Trash2, Users } from 'lucide-react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { formatDateVi, formatTimeVi } from '@/lib/utils';
import type {
  SocialAccount,
  SocialAccountType,
  SocialPlatform,
  SocialPost,
  SocialTarget,
} from '@/types';
import { SocialNav } from './SocialNav';
import { FacebookPagesPanel } from './FacebookPagesPanel';
import { VideoChannelsPanel } from './VideoChannelsPanel';

const PLATFORM_CONFIG: Record<
  SocialPlatform,
  {
    name: string;
    color: string;
    subtitle: string;
    accountLabel: string;
    defaultType: SocialAccountType;
    typeOptions: { value: SocialAccountType; label: string }[];
    targetLabel: string;
    targetType: SocialTarget['target_type'];
    tokenHint: string;
  }
> = {
  facebook: {
    name: 'Facebook',
    color: '#1877F2',
    subtitle: 'Fanpage tự động đăng bài qua Facebook. Nhóm và Facebook cá nhân quản lý riêng, đăng tay.',
    accountLabel: 'Facebook cá nhân / Nhóm',
    defaultType: 'profile',
    typeOptions: [
      { value: 'profile', label: 'Tài khoản cá nhân' },
      { value: 'group', label: 'Nhóm quản trị' },
    ],
    targetLabel: 'Nhóm Facebook mục tiêu',
    targetType: 'group',
    tokenHint: 'Page Access Token (Graph API) — để trống nếu đăng qua trình duyệt AI CEO',
  },
  tiktok: {
    name: 'TikTok',
    color: '#0f172a',
    subtitle: 'Kết nối tài khoản TikTok để tự đăng video đã duyệt, theo dõi lượt xem. Bộ Hashtag và tài khoản đăng tay ở tab riêng.',
    accountLabel: 'Kênh TikTok',
    defaultType: 'channel',
    typeOptions: [{ value: 'channel', label: 'Kênh TikTok' }],
    targetLabel: 'Bộ Hashtag & Chủ đề TikTok',
    targetType: 'hashtag_set',
    tokenHint: 'TikTok Open API Access Token — để trống nếu đăng qua trình duyệt',
  },
  youtube: {
    name: 'YouTube',
    color: '#FF0000',
    subtitle: 'Kết nối kênh YouTube để tự tải video và Shorts đã duyệt, theo dõi lượt xem. Playlist và kênh đăng tay ở tab riêng.',
    accountLabel: 'Kênh YouTube',
    defaultType: 'channel',
    typeOptions: [{ value: 'channel', label: 'Kênh YouTube' }],
    targetLabel: 'Danh sách phát (Playlist)',
    targetType: 'playlist',
    tokenHint: 'YouTube Data API v3 OAuth Refresh Token — để trống nếu lưu quản lý/trình duyệt',
  },
};

const TAB_LABELS: Record<SocialPlatform, [string, string]> = {
  facebook: ['Fanpage', 'Nhóm & Facebook cá nhân'],
  youtube: ['Kênh YouTube', 'Playlist & kênh đăng tay'],
  tiktok: ['Tài khoản TikTok', 'Hashtag & tài khoản đăng tay'],
};

export function SocialPlatformPage({ platform }: { platform: SocialPlatform }) {
  const { showToast } = useToast();
  const cfg = PLATFORM_CONFIG[platform];

  const [allAccounts, setAccounts] = useState<SocialAccount[]>([]);
  const [targets, setTargets] = useState<SocialTarget[]>([]);
  const [allPosts, setPosts] = useState<SocialPost[]>([]);
  const isFb = platform === 'facebook';
  const [searchParams, setSearchParams] = useSearchParams();
  // Mọi kênh đều có 2 tab: tự động đăng (API chính thức) và đăng tay
  const fbTab: 'page' | 'manual' = searchParams.get('tab') === 'manual' ? 'manual' : 'page';
  const setFbTab = (t: 'page' | 'manual') => {
    const next = new URLSearchParams(searchParams);
    if (t === 'page') next.delete('tab');
    else next.set('tab', t);
    setSearchParams(next, { replace: true });
  };
  // Quay về sau khi đăng nhập Google/TikTok
  useEffect(() => {
    const ok = searchParams.get('connected');
    const bad = searchParams.get('connect_error');
    if (!ok && !bad) return;
    showToast(ok ? `Đã kết nối: ${ok}. Từ giờ bài đã duyệt sẽ tự đăng.` : `Kết nối thất bại: ${bad}`);
    const next = new URLSearchParams(searchParams);
    next.delete('connected');
    next.delete('connect_error');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams, showToast]);
  const fbPages = allAccounts.filter((a) => a.account_type === 'page');
  const fbPageIds = new Set(fbPages.map((a) => a.id));
  // Tab "Nhóm & cá nhân": bỏ các Fanpage (đã có tab tự động riêng)
  const accounts = isFb ? allAccounts.filter((a) => a.account_type !== 'page') : allAccounts;
  const posts = isFb ? allPosts.filter((p) => !p.account_id || !fbPageIds.has(p.account_id)) : allPosts;
  const [loading, setLoading] = useState(true);

  // Add account modal
  const [accOpen, setAccOpen] = useState(false);
  const [accName, setAccName] = useState('');
  const [accType, setAccType] = useState<SocialAccountType>(cfg.defaultType);
  const [accHandle, setAccHandle] = useState('');
  const [accUrl, setAccUrl] = useState('');
  const [accExtId, setAccExtId] = useState('');
  const [accFollowers, setAccFollowers] = useState(0);
  const [accLimit, setAccLimit] = useState(5);
  const [accToken, setAccToken] = useState('');
  const [savingAcc, setSavingAcc] = useState(false);

  // Add target modal
  const [tgtOpen, setTgtOpen] = useState(false);
  const [tgtName, setTgtName] = useState('');
  const [tgtUrl, setTgtUrl] = useState('');
  const [tgtMembers, setTgtMembers] = useState(0);
  const [tgtPerm, setTgtPerm] = useState<'allowed' | 'confirm' | 'readonly'>('confirm');
  const [savingTgt, setSavingTgt] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [accs, tgts, pst] = await Promise.all([
        api.socialListAccounts(platform),
        api.socialListTargets(platform),
        api.socialListPosts(platform),
      ]);
      setAccounts(accs);
      setTargets(tgts);
      setPosts(pst);
    } catch (err) {
      showToast(err instanceof Error ? err.message : `Không thể tải dữ liệu ${cfg.name}.`);
    } finally {
      setLoading(false);
    }
  }, [platform, cfg.name, showToast]);

  useEffect(() => {
    setAccType(cfg.defaultType);
    loadData();
  }, [platform, cfg.defaultType, loadData]);

  useRealtime(['social_accounts', 'social_targets', 'social_posts'], loadData);

  const handleCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accName.trim()) return;
    setSavingAcc(true);
    try {
      await api.socialCreateAccount({
        platform,
        account_type: accType,
        name: accName.trim(),
        handle: accHandle.trim(),
        profile_url: accUrl.trim(),
        platform_account_id: accExtId.trim(),
        followers_count: Number(accFollowers) || 0,
        daily_post_limit: Number(accLimit) || 5,
        access_token: accToken.trim(),
      });
      setAccOpen(false);
      setAccName('');
      setAccHandle('');
      setAccUrl('');
      setAccExtId('');
      setAccFollowers(0);
      setAccToken('');
      await loadData();
      showToast(`Đã thêm ${cfg.accountLabel} "${accName.trim()}" thành công.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Thêm kênh thất bại.');
    } finally {
      setSavingAcc(false);
    }
  };

  const handleCreateTarget = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tgtName.trim()) return;
    setSavingTgt(true);
    try {
      await api.socialCreateTarget({
        platform,
        target_type: cfg.targetType,
        name: tgtName.trim(),
        target_url: tgtUrl.trim(),
        members_count: Number(tgtMembers) || 0,
        post_permission: tgtPerm,
      });
      setTgtOpen(false);
      setTgtName('');
      setTgtUrl('');
      setTgtMembers(0);
      await loadData();
      showToast(`Đã thêm ${cfg.targetLabel} "${tgtName.trim()}".`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Thêm mục tiêu thất bại.');
    } finally {
      setSavingTgt(false);
    }
  };

  const toggleAccEnabled = async (a: SocialAccount) => {
    try {
      await api.socialUpdateAccount(a.id, { enabled: !a.enabled });
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Cập nhật thất bại.');
    }
  };

  const deleteAccount = async (a: SocialAccount) => {
    try {
      await api.socialDeleteAccount(a.id);
      await loadData();
      showToast(`Đã xóa kênh ${a.name}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Xóa thất bại.');
    }
  };

  const updateTargetPerm = async (t: SocialTarget, post_permission: SocialTarget['post_permission']) => {
    try {
      await api.socialUpdateTarget(t.id, { post_permission });
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể đổi quyền đăng.');
    }
  };

  const deleteTarget = async (t: SocialTarget) => {
    try {
      await api.socialDeleteTarget(t.id);
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Xóa thất bại.');
    }
  };

  const totalFollowers = accounts.reduce((s, a) => s + (a.followers_count || 0), 0);
  const totalViews = posts.reduce((s, p) => s + (p.views_count || 0), 0);

  return (
    <div className="zo-page">
      <header className="zo-head">
        <div>
          <div className="row" style={{ gap: 10 }}>
            <span className="pp-dept-dot" style={{ width: 11, height: 11, background: cfg.color }} />
            <h1>Kênh {cfg.name}</h1>
          </div>
          <p className="muted small" style={{ marginTop: 4 }}>
            {cfg.subtitle}
          </p>
        </div>

        {fbTab === 'page' ? (
          <div className="row wrap" style={{ gap: 8 }}>
            <Link className="btn primary" to={`/social/posts?new=1&platform=${platform}`}>
              <Plus className="icon" />
              {isFb ? 'Đăng bài lên Page' : `Đăng video ${cfg.name}`}
            </Link>
          </div>
        ) : (
        <div className="row wrap" style={{ gap: 8 }}>
          <button type="button" className="btn" onClick={() => setTgtOpen(true)}>
            <Users className="icon" />
            Thêm {platform === 'facebook' ? 'Nhóm' : platform === 'youtube' ? 'Playlist' : 'Hashtag'}
          </button>
          <button type="button" className="btn" onClick={() => setAccOpen(true)}>
            <Plus className="icon" />
            Thêm {cfg.accountLabel}
          </button>
          <Link className="btn primary" to={`/social/posts?new=1&platform=${platform}`}>
            <Plus className="icon" />
            Đăng nội dung {cfg.name}
          </Link>
        </div>
        )}
      </header>

      <SocialNav />

      <div className="fbp-tabs" role="tablist">
        <button type="button" role="tab" className={`fbp-tab ${fbTab === 'page' ? 'on' : ''}`} onClick={() => setFbTab('page')}>
          {TAB_LABELS[platform][0]} <small>Tự động đăng</small>
        </button>
        <button type="button" role="tab" className={`fbp-tab ${fbTab === 'manual' ? 'on' : ''}`} onClick={() => setFbTab('manual')}>
          {TAB_LABELS[platform][1]} <small>Đăng tay</small>
        </button>
      </div>

      {fbTab === 'page' ? (
        isFb ? (
          <FacebookPagesPanel pages={fbPages} posts={allPosts} onChanged={loadData} />
        ) : (
          <VideoChannelsPanel
            platform={platform as 'youtube' | 'tiktok'}
            channels={allAccounts}
            posts={allPosts}
            onChanged={loadData}
          />
        )
      ) : (
      <>
      {isFb && fbTab === 'manual' && (
        <div className="fbp-note">
          <AlertTriangle />
          <span>
            Facebook không cho phần mềm tự đăng vào <b>Nhóm</b> hay <b>trang cá nhân</b> (đã khóa từ 04/2024). Mục này để lưu danh sách
            nhóm, soạn sẵn bài và nhân viên đăng tay; đăng xong bấm <b>Đã đăng</b> ở mục Bài đăng để ghi nhận.
          </span>
        </div>
      )}

      {/* 4-Cell Platform Ledger */}
      <section className="zo-ledger">
        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">{cfg.accountLabel}</div>
          <div className="zo-ledger-val">{loading ? '—' : accounts.length}</div>
          <div className="zo-ledger-sub">{accounts.filter((a) => a.enabled).length} đang kích hoạt</div>
        </div>
        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">{cfg.targetLabel}</div>
          <div className="zo-ledger-val">{loading ? '—' : targets.length}</div>
          <div className="zo-ledger-sub">
            {targets.filter((t) => t.post_permission === 'allowed').length} cho phép đăng ngay
          </div>
        </div>
        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Tổng người theo dõi</div>
          <div className="zo-ledger-val">{loading ? '—' : totalFollowers.toLocaleString('vi-VN')}</div>
          <div className="zo-ledger-sub">Tổng cộng các kênh {cfg.name}</div>
        </div>
        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Bài đăng & Lượt xem</div>
          <div className="zo-ledger-val">{loading ? '—' : posts.length}</div>
          <div className="zo-ledger-sub">{totalViews.toLocaleString('vi-VN')} lượt xem ghi nhận</div>
        </div>
      </section>

      {/* Accounts List + Targets List */}
      <div className="zo-main-split">
        <section className="zo-panel">
          <header className="zo-panel-head">
            <h2>Danh sách {cfg.accountLabel} ({accounts.length})</h2>
            <button type="button" className="btn ghost sm" onClick={() => setAccOpen(true)}>
              + Thêm kênh
            </button>
          </header>

          {accounts.length === 0 ? (
            <div className="agp-empty">
              Chưa có {cfg.accountLabel} nào. Bấm <b>Thêm {cfg.accountLabel}</b> để khai báo kênh và sẵn sàng lên lịch đăng nội dung.
            </div>
          ) : (
            <div className="st-rows">
              {accounts.map((a) => (
                <div key={a.id} className="st-row">
                  <div style={{ minWidth: 0 }}>
                    <div className="row wrap" style={{ gap: 7 }}>
                      <strong className="small">{a.name}</strong>
                      {a.handle && <span className="tiny muted">{a.handle}</span>}
                      <span className={`badge ${a.has_credentials ? 'blue' : ''}`}>
                        {a.has_credentials ? 'Đã gắn Token API' : 'Trình duyệt / Thủ công'}
                      </span>
                    </div>
                    <div className="tiny muted" style={{ marginTop: 3 }}>
                      {a.followers_count.toLocaleString('vi-VN')} followers · Hạn mức {a.daily_post_limit} bài/ngày
                      {a.profile_url && (
                        <>
                          {' · '}
                          <a href={a.profile_url} target="_blank" rel="noreferrer" className="agp-inline-link">
                            Mở kênh <ExternalLink style={{ width: 10, height: 10, display: 'inline' }} />
                          </a>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="row" style={{ gap: 8 }}>
                    <input
                      type="checkbox"
                      className="switch"
                      checked={a.enabled}
                      onChange={() => toggleAccEnabled(a)}
                    />
                    <button
                      type="button"
                      className="org3d-room-act"
                      title="Xóa kênh"
                      onClick={() => deleteAccount(a)}
                    >
                      <Trash2 style={{ width: 13, height: 13 }} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="zo-panel">
          <header className="zo-panel-head">
            <h2>{cfg.targetLabel} ({targets.length})</h2>
            <button type="button" className="btn ghost sm" onClick={() => setTgtOpen(true)}>
              + Thêm
            </button>
          </header>

          {targets.length === 0 ? (
            <div className="agp-empty">
              Chưa lưu {cfg.targetLabel.toLowerCase()} nào.
            </div>
          ) : (
            <div className="st-rows">
              {targets.map((t) => (
                <div key={t.id} className="st-row">
                  <div style={{ minWidth: 0 }}>
                    <strong className="small">{t.name}</strong>
                    <div className="tiny muted" style={{ marginTop: 2 }}>
                      {t.members_count > 0 ? `${t.members_count.toLocaleString('vi-VN')} thành viên` : 'Chưa ghi nhận số lượng'}
                      {t.target_url && (
                        <>
                          {' · '}
                          <a href={t.target_url} target="_blank" rel="noreferrer" className="agp-inline-link">
                            Liên kết ↗
                          </a>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="row" style={{ gap: 6 }}>
                    <select
                      className="tasks-select"
                      style={{ height: 30, minHeight: 30 }}
                      value={t.post_permission}
                      onChange={(e) =>
                        updateTargetPerm(t, e.target.value as SocialTarget['post_permission'])
                      }
                    >
                      <option value="allowed">Cho phép đăng</option>
                      <option value="confirm">Cần xác nhận</option>
                      <option value="readonly">Chỉ theo dõi</option>
                    </select>
                    <button
                      type="button"
                      className="org3d-room-act"
                      onClick={() => deleteTarget(t)}
                    >
                      <Trash2 style={{ width: 13, height: 13 }} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Platform Posts History */}
      <section className="zo-panel">
        <header className="zo-panel-head">
          <h2>Bài đăng {cfg.name} gần đây ({posts.length})</h2>
          <Link to={`/social/posts?platform=${platform}`} className="zo-text-link">
            Quản lý tất cả bài ↗
          </Link>
        </header>
        {posts.length === 0 ? (
          <div className="agp-empty">Chưa có nội dung nào cho {cfg.name}.</div>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Bài đăng</th>
                  <th>Loại</th>
                  <th>Kênh đăng</th>
                  <th>Lịch / Thời gian</th>
                  <th>Trạng thái</th>
                  <th>Hiệu quả</th>
                </tr>
              </thead>
              <tbody>
                {posts.slice(0, 10).map((p) => (
                  <tr key={p.id}>
                    <td>
                      <span className="tasks-code-chip" style={{ marginRight: 7 }}>{p.code}</span>
                      <strong className="small">{p.title}</strong>
                    </td>
                    <td className="small">{p.content_type}</td>
                    <td className="tiny muted">{p.account_name || '—'}</td>
                    <td className="tiny muted">
                      {p.scheduled_at
                        ? `${formatTimeVi(p.scheduled_at)} · ${formatDateVi(p.scheduled_at)}`
                        : formatDateVi(p.created_at)}
                    </td>
                    <td>
                      <span
                        className={`badge ${
                          p.status === 'published'
                            ? 'green'
                            : p.status === 'scheduled'
                            ? 'blue'
                            : 'yellow'
                        }`}
                      >
                        {p.status}
                      </span>
                    </td>
                    <td className="tiny muted">
                      {p.views_count} view · {p.likes_count} like · {p.comments_count} cmt
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      </>
      )}

      {/* Add Account Modal */}
      <Dialog open={accOpen} onOpenChange={setAccOpen}>
        <DialogContent
          className="v2-modal-lg"
          title={`Thêm ${cfg.accountLabel} (${cfg.name})`}
          description="Kênh sau khi lưu có thể chọn làm đích khi lên lịch đăng bài đa nền tảng."
        >
          <form className="task-modal-form" onSubmit={handleCreateAccount}>
            <div className="task-modal-fields">
              <div className="tm-grid2">
                <label className="tm-field">
                  <span className="tm-label">Tên {cfg.accountLabel} *</span>
                  <input
                    className="field"
                    required
                    autoFocus
                    placeholder={`VD: SocGO Official ${cfg.name}`}
                    value={accName}
                    onChange={(e) => setAccName(e.target.value)}
                  />
                </label>

                <label className="tm-field">
                  <span className="tm-label">Loại tài khoản</span>
                  <select
                    className="field"
                    value={accType}
                    onChange={(e) => setAccType(e.target.value as SocialAccountType)}
                  >
                    {cfg.typeOptions.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="tm-grid2">
                <label className="tm-field">
                  <span className="tm-label">Handle / @Username</span>
                  <input
                    className="field"
                    placeholder="@socgo.official"
                    value={accHandle}
                    onChange={(e) => setAccHandle(e.target.value)}
                  />
                </label>
                <label className="tm-field">
                  <span className="tm-label">Đường dẫn kênh / Fanpage URL</span>
                  <input
                    className="field"
                    placeholder="https://..."
                    value={accUrl}
                    onChange={(e) => setAccUrl(e.target.value)}
                  />
                </label>
              </div>

              <div className="tm-grid2">
                <label className="tm-field">
                  <span className="tm-label">Page ID / Channel ID (nếu có)</span>
                  <input
                    className="field"
                    value={accExtId}
                    onChange={(e) => setAccExtId(e.target.value)}
                  />
                </label>
                <div className="tm-grid2">
                  <label className="tm-field">
                    <span className="tm-label">Followers</span>
                    <input
                      className="field"
                      type="number"
                      min={0}
                      value={accFollowers}
                      onChange={(e) => setAccFollowers(Number(e.target.value))}
                    />
                  </label>
                  <label className="tm-field">
                    <span className="tm-label">Bài/ngày</span>
                    <input
                      className="field"
                      type="number"
                      min={1}
                      max={100}
                      value={accLimit}
                      onChange={(e) => setAccLimit(Number(e.target.value))}
                    />
                  </label>
                </div>
              </div>

              <label className="tm-field">
                <span className="tm-label">Access Token API (tùy chọn, mã hóa AES-256-GCM)</span>
                <input
                  className="field"
                  type="password"
                  placeholder={cfg.tokenHint}
                  value={accToken}
                  onChange={(e) => setAccToken(e.target.value)}
                />
              </label>
            </div>

            <div className="v2-modal-foot">
              <span className="tiny muted">Có thể bổ sung hoặc làm mới Token API bất cứ lúc nào sau này.</span>
              <div className="row" style={{ gap: 8 }}>
                <button type="button" className="btn" onClick={() => setAccOpen(false)}>
                  Hủy
                </button>
                <button type="submit" className="btn primary" disabled={savingAcc}>
                  {savingAcc ? 'Đang lưu...' : `Lưu ${cfg.accountLabel}`}
                </button>
              </div>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Add Target Modal */}
      <Dialog open={tgtOpen} onOpenChange={setTgtOpen}>
        <DialogContent
          className="v2-modal-lg"
          title={`Thêm ${cfg.targetLabel}`}
          description="Lưu danh sách nhóm/playlist để chọn nhanh khi lên lịch xuất bản nội dung."
        >
          <form className="task-modal-form" onSubmit={handleCreateTarget}>
            <div className="task-modal-fields">
              <label className="tm-field">
                <span className="tm-label">Tên {cfg.targetLabel} *</span>
                <input
                  className="field"
                  required
                  autoFocus
                  placeholder={
                    platform === 'facebook'
                      ? 'VD: Hội Tài Xế Xe Tiện Chuyến Miền Bắc'
                      : platform === 'youtube'
                      ? 'VD: Tuyển dụng & Chia sẻ thu nhập tài xế'
                      : 'VD: #socgo #taixe #tuyendung'
                  }
                  value={tgtName}
                  onChange={(e) => setTgtName(e.target.value)}
                />
              </label>

              <div className="tm-grid2">
                <label className="tm-field">
                  <span className="tm-label">Link / URL</span>
                  <input
                    className="field"
                    placeholder="https://..."
                    value={tgtUrl}
                    onChange={(e) => setTgtUrl(e.target.value)}
                  />
                </label>
                <label className="tm-field">
                  <span className="tm-label">Số thành viên / Quy mô</span>
                  <input
                    className="field"
                    type="number"
                    min={0}
                    value={tgtMembers}
                    onChange={(e) => setTgtMembers(Number(e.target.value))}
                  />
                </label>
              </div>

              <label className="tm-field">
                <span className="tm-label">Quyền đăng nội dung</span>
                <select
                  className="field"
                  value={tgtPerm}
                  onChange={(e) => setTgtPerm(e.target.value as 'allowed' | 'confirm' | 'readonly')}
                >
                  <option value="allowed">Cho phép đăng tự do</option>
                  <option value="confirm">Cần kiểm duyệt / xác nhận trước khi đăng</option>
                  <option value="readonly">Chỉ theo dõi / đọc tin</option>
                </select>
              </label>
            </div>

            <div className="v2-modal-foot">
              <span className="tiny muted">Quản lý tập trung giống Nhóm Zalo.</span>
              <div className="row" style={{ gap: 8 }}>
                <button type="button" className="btn" onClick={() => setTgtOpen(false)}>
                  Hủy
                </button>
                <button type="submit" className="btn primary" disabled={savingTgt}>
                  {savingTgt ? 'Đang lưu...' : 'Lưu mục tiêu'}
                </button>
              </div>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
