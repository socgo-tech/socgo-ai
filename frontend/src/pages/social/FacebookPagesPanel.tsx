import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Loader2,
  PenSquare,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
  Bot,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/context/ToastContext';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { formatDateVi, formatTimeVi, getInitials } from '@/lib/utils';
import type { SocialAccount, SocialPost } from '@/types';

export const SOCIAL_STATUS_META: Record<string, { label: string; cls: string }> = {
  draft: { label: 'Bản nháp', cls: 'badge zst zst-draft' },
  pending_approval: { label: 'Chờ duyệt', cls: 'badge zst zst-pending' },
  scheduled: { label: 'Chờ đăng', cls: 'badge zst zst-running' },
  publishing: { label: 'Đang đăng', cls: 'badge zst zst-running' },
  published: { label: 'Đã đăng', cls: 'badge zst zst-done' },
  failed: { label: 'Lỗi', cls: 'badge zst zst-rejected' },
  rejected: { label: 'Bị từ chối', cls: 'badge zst zst-rejected' },
};

function todayVn(): string {
  return new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
}

function PageAvatar({ acc }: { acc: SocialAccount }) {
  const [broken, setBroken] = useState(false);
  if (acc.avatar && !broken) {
    return <img className="fbp-ava" src={acc.avatar} alt={acc.name} referrerPolicy="no-referrer" onError={() => setBroken(true)} />;
  }
  return <span className="fbp-ava ph">{getInitials(acc.name)}</span>;
}

export function FacebookPagesPanel({
  pages,
  posts,
  onChanged,
}: {
  pages: SocialAccount[];
  posts: SocialPost[];
  onChanged: () => void | Promise<void>;
}) {
  const { showToast } = useToast();
  const [connectOpen, setConnectOpen] = useState(false);
  const [token, setToken] = useState('');
  const [limit, setLimit] = useState(5);
  const [connecting, setConnecting] = useState(false);
  const [busyId, setBusyId] = useState('');

  const pageIds = useMemo(() => new Set(pages.map((p) => p.id)), [pages]);
  const pagePosts = useMemo(
    () => posts.filter((p) => p.account_id && pageIds.has(p.account_id)),
    [posts, pageIds]
  );
  const connected = pages.filter((p) => p.has_credentials && p.connection_mode === 'api_token');

  const connect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token.trim()) return;
    setConnecting(true);
    try {
      const list = await api.socialFacebookConnect(token.trim(), limit);
      setConnectOpen(false);
      setToken('');
      await onChanged();
      showToast(`Đã kết nối ${list.length} Page: ${list.map((p) => p.name).join(', ')}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không kết nối được Page.');
    } finally {
      setConnecting(false);
    }
  };

  const toggle = async (a: SocialAccount) => {
    setBusyId(a.id);
    try {
      await api.socialUpdateAccount(a.id, { enabled: !a.enabled });
      await onChanged();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không cập nhật được.');
    } finally {
      setBusyId('');
    }
  };

  const changeLimit = async (a: SocialAccount, v: number) => {
    if (!v || v === a.daily_post_limit) return;
    try {
      await api.socialUpdateAccount(a.id, { daily_post_limit: Math.max(1, Math.min(50, v)) });
      await onChanged();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không cập nhật được.');
    }
  };

  const remove = async (a: SocialAccount) => {
    setBusyId(a.id);
    try {
      await api.socialDeleteAccount(a.id);
      await onChanged();
      showToast(`Đã gỡ Page ${a.name}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không gỡ được Page.');
    } finally {
      setBusyId('');
    }
  };

  const retry = async (p: SocialPost) => {
    setBusyId(p.id);
    try {
      await api.socialRetryPost(p.id);
      await onChanged();
      showToast(`Đã xếp lại bài ${p.code} để đăng.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không đăng lại được.');
    } finally {
      setBusyId('');
    }
  };

  const today = todayVn();

  return (
    <div className="stack" style={{ gap: 16 }}>
      {/* Luồng hoạt động */}
      <section className="zo-panel">
        <header className="zo-panel-head">
          <h2>Luồng tự đăng bài lên Fanpage</h2>
          <button type="button" className="btn primary sm" onClick={() => setConnectOpen(true)}>
            <KeyRound className="icon" /> Kết nối Page
          </button>
        </header>
        <ol className="fbp-flow">
          <li>
            <span className="fbp-step"><Bot /></span>
            <div>
              <b>1. Giao việc</b>
              <small>CEO AI hoặc anh giao việc viết bài cho khối Marketing (hoặc tự soạn ở "Đăng bài lên Page").</small>
            </div>
          </li>
          <li>
            <span className="fbp-step"><PenSquare /></span>
            <div>
              <b>2. Soạn bài</b>
              <small>Nội dung, hashtag, ảnh/video và giờ đăng. Chọn Page sẽ đăng.</small>
            </div>
          </li>
          <li>
            <span className="fbp-step"><ShieldCheck /></span>
            <div>
              <b>3. Duyệt</b>
              <small>Bài vào mục Phê duyệt (mức đỏ). Đang bật tự duyệt thì hệ thống tự duyệt.</small>
            </div>
          </li>
          <li>
            <span className="fbp-step"><Send /></span>
            <div>
              <b>4. Tự đăng</b>
              <small>Đến giờ, hệ thống đăng lên Page, lưu link bài và cập nhật lượt thích, bình luận.</small>
            </div>
          </li>
        </ol>
      </section>

      {/* Danh sách Page */}
      <section className="zo-panel">
        <header className="zo-panel-head">
          <h2>
            Fanpage đã kết nối ({connected.length}/{pages.length})
          </h2>
        </header>
        {pages.length === 0 ? (
          <div className="agp-empty">
            Chưa có Page nào. Bấm <b>Kết nối Page</b>, dán mã truy cập Facebook là xong. Hướng dẫn lấy mã có ngay trong cửa sổ kết nối.
          </div>
        ) : (
          <div className="fbp-grid">
            {pages.map((a) => {
              const ok = a.has_credentials && a.connection_mode === 'api_token';
              const needAuth = a.status === 'needs_auth' || !ok;
              const used = a.last_posted_date === today ? a.posted_today : 0;
              const pct = Math.min(100, Math.round((used / Math.max(1, a.daily_post_limit)) * 100));
              return (
                <div key={a.id} className={`fbp-card ${!a.enabled ? 'off' : ''}`}>
                  <div className="fbp-card-top">
                    <PageAvatar acc={a} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="strong truncate">{a.name}</div>
                      <div className="tiny muted">
                        {a.followers_count.toLocaleString('vi-VN')} người theo dõi
                        {a.profile_url && (
                          <>
                            {' · '}
                            <a href={a.profile_url} target="_blank" rel="noreferrer" className="agp-inline-link">
                              Mở Page <ExternalLink style={{ width: 10, height: 10, display: 'inline' }} />
                            </a>
                          </>
                        )}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      className="switch"
                      title={a.enabled ? 'Đang bật tự đăng' : 'Đang tắt tự đăng'}
                      checked={a.enabled}
                      disabled={busyId === a.id}
                      onChange={() => void toggle(a)}
                    />
                  </div>
                  <div className={`fbp-status ${needAuth ? 'bad' : a.enabled ? 'ok' : ''}`}>
                    {needAuth ? (
                      <>
                        <AlertCircle /> {ok ? 'Mã hết hạn, cần kết nối lại' : 'Chưa kết nối, chỉ đăng tay'}
                      </>
                    ) : a.enabled ? (
                      <>
                        <CheckCircle2 /> Đang tự đăng bài
                      </>
                    ) : (
                      <>Đã tạm tắt tự đăng</>
                    )}
                  </div>
                  <div className="fbp-quota">
                    <span className="tiny muted">
                      Hôm nay {used}/
                      <input
                        type="number"
                        min={1}
                        max={50}
                        defaultValue={a.daily_post_limit}
                        className="fbp-limit"
                        title="Số bài tối đa mỗi ngày"
                        onBlur={(e) => void changeLimit(a, Number(e.target.value))}
                      />{' '}
                      bài
                    </span>
                    <span className="zacc-bar">
                      <i style={{ width: `${pct}%` }} className={pct >= 100 ? 'full' : ''} />
                    </span>
                  </div>
                  <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                    {needAuth && (
                      <button type="button" className="btn sm" onClick={() => setConnectOpen(true)}>
                        <RefreshCw className="icon" /> Kết nối lại
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn ghost sm"
                      title="Gỡ Page khỏi hệ thống"
                      disabled={busyId === a.id}
                      onClick={() => void remove(a)}
                    >
                      <Trash2 className="icon" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Bài đăng lên Page */}
      <section className="zo-panel">
        <header className="zo-panel-head">
          <h2>Bài đăng lên Page ({pagePosts.length})</h2>
          <Link to="/social/posts?platform=facebook" className="zo-text-link">
            Quản lý tất cả bài ↗
          </Link>
        </header>
        {pagePosts.length === 0 ? (
          <div className="agp-empty">Chưa có bài nào cho Page.</div>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Bài đăng</th>
                  <th>Page</th>
                  <th>Giờ đăng</th>
                  <th>Trạng thái</th>
                  <th>Hiệu quả</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {pagePosts.slice(0, 20).map((p) => {
                  const st = SOCIAL_STATUS_META[p.status] || { label: p.status, cls: 'badge' };
                  const when = p.published_at || p.scheduled_at;
                  return (
                    <tr key={p.id}>
                      <td style={{ maxWidth: 320 }}>
                        <span className="tasks-code-chip" style={{ marginRight: 7 }}>
                          {p.code}
                        </span>
                        <strong className="small">{p.title}</strong>
                        {p.status === 'failed' && p.error_msg && <div className="fbp-err">{p.error_msg}</div>}
                      </td>
                      <td className="tiny muted">{p.account_name || '—'}</td>
                      <td className="tiny muted">
                        {when ? `${formatTimeVi(when)} · ${formatDateVi(when)}` : 'Ngay sau khi duyệt'}
                      </td>
                      <td>
                        <span className={`badge ${st.cls}`}>{st.label}</span>
                      </td>
                      <td className="tiny muted">
                        {p.status === 'published'
                          ? `${p.likes_count} thích · ${p.comments_count} bình luận · ${p.shares_count} chia sẻ`
                          : '—'}
                      </td>
                      <td>
                        {p.published_url ? (
                          <a className="btn ghost sm" href={p.published_url} target="_blank" rel="noreferrer">
                            Xem bài <ExternalLink className="icon" />
                          </a>
                        ) : p.status === 'failed' ? (
                          <button type="button" className="btn sm" disabled={busyId === p.id} onClick={() => void retry(p)}>
                            {busyId === p.id ? <Loader2 className="icon spin" /> : <RefreshCw className="icon" />} Đăng lại
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <Dialog open={connectOpen} onOpenChange={(o) => !connecting && setConnectOpen(o)}>
        <DialogContent
          className="zcl-edit-modal"
          title="Kết nối Fanpage để tự đăng bài"
          description="Làm 1 lần. Mã được mã hóa trước khi lưu, chỉ dùng để đăng bài và đọc lượt tương tác."
        >
          <form onSubmit={connect} className="stack" style={{ gap: 12 }}>
            <ol className="fbp-guide">
              <li>
                Vào{' '}
                <a href="https://developers.facebook.com/apps" target="_blank" rel="noreferrer">
                  developers.facebook.com/apps
                </a>{' '}
                bằng nick là <b>quản trị viên Page</b>. Bấm <b>Tạo ứng dụng</b>, chọn loại <b>Doanh nghiệp</b> (Business), đặt tên tùy ý.
              </li>
              <li>
                Mở{' '}
                <a href="https://developers.facebook.com/tools/explorer/" target="_blank" rel="noreferrer">
                  Graph API Explorer
                </a>
                . Ở ô <b>Meta App</b> chọn ứng dụng vừa tạo.
              </li>
              <li>
                Ở mục <b>Permissions</b>, thêm 4 quyền: <code>pages_show_list</code>, <code>pages_manage_posts</code>,{' '}
                <code>pages_read_engagement</code>, <code>pages_manage_engagement</code>.
              </li>
              <li>
                Bấm <b>Generate Access Token</b>, đăng nhập và tích chọn các Page muốn kết nối, rồi bấm Đồng ý.
              </li>
              <li>
                Để mã dùng lâu dài: mở{' '}
                <a href="https://developers.facebook.com/tools/debug/accesstoken/" target="_blank" rel="noreferrer">
                  Access Token Debugger
                </a>
                , dán mã, bấm <b>Debug</b> rồi <b>Extend Access Token</b>. Copy mã mới.
              </li>
              <li>Dán mã vào ô dưới và bấm Kết nối. Hệ thống tự tìm tất cả Page mà nick đó quản lý.</li>
            </ol>
            <label className="zcl-field full">
              <span>Mã truy cập Facebook (Access Token)</span>
              <textarea
                className="field"
                rows={3}
                required
                placeholder="EAAG..."
                value={token}
                onChange={(e) => setToken(e.target.value)}
                style={{ fontFamily: 'monospace', fontSize: 12 }}
              />
            </label>
            <label className="zcl-field">
              <span>Số bài tối đa mỗi Page mỗi ngày</span>
              <input
                className="field"
                type="number"
                min={1}
                max={50}
                value={limit}
                onChange={(e) => setLimit(Number(e.target.value))}
              />
            </label>
            <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
              <button type="button" className="btn" disabled={connecting} onClick={() => setConnectOpen(false)}>
                Hủy
              </button>
              <button type="submit" className="btn primary" disabled={connecting || !token.trim()}>
                {connecting ? <Loader2 className="icon spin" /> : <KeyRound className="icon" />} Kiểm tra & kết nối
              </button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
