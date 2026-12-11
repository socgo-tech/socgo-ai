import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  Copy,
  ExternalLink,
  KeyRound,
  Loader2,
  PenSquare,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/context/ToastContext';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { formatDateVi, formatTimeVi, getInitials } from '@/lib/utils';
import type { SocialAccount, SocialPost } from '@/types';
import { SOCIAL_STATUS_META } from './FacebookPagesPanel';

type VideoPlatform = 'youtube' | 'tiktok';

const META: Record<
  VideoPlatform,
  { name: string; color: string; unit: string; followers: string; idLabel: string; secretLabel: string; login: string }
> = {
  youtube: {
    name: 'YouTube',
    color: '#FF0000',
    unit: 'Kênh YouTube',
    followers: 'người đăng ký',
    idLabel: 'Client ID',
    secretLabel: 'Client Secret',
    login: 'Đăng nhập Google',
  },
  tiktok: {
    name: 'TikTok',
    color: '#0f172a',
    unit: 'Tài khoản TikTok',
    followers: 'người theo dõi',
    idLabel: 'Client Key',
    secretLabel: 'Client Secret',
    login: 'Đăng nhập TikTok',
  },
};

function todayVn(): string {
  return new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
}

function ChannelAvatar({ acc, color }: { acc: SocialAccount; color: string }) {
  const [broken, setBroken] = useState(false);
  if (acc.avatar && !broken) {
    return <img className="fbp-ava" src={acc.avatar} alt={acc.name} referrerPolicy="no-referrer" onError={() => setBroken(true)} />;
  }
  return (
    <span className="fbp-ava ph" style={{ background: color }}>
      {getInitials(acc.name)}
    </span>
  );
}

function YouTubeGuide({ redirect }: { redirect: React.ReactNode }) {
  return (
    <ol className="fbp-guide">
      <li>
        Vào{' '}
        <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noreferrer">
          console.cloud.google.com
        </a>{' '}
        bằng Gmail sở hữu kênh, tạo <b>dự án mới</b> (tên tùy ý).
      </li>
      <li>
        Mở{' '}
        <a href="https://console.cloud.google.com/apis/library/youtube.googleapis.com" target="_blank" rel="noreferrer">
          YouTube Data API v3
        </a>{' '}
        và bấm <b>Enable</b> (Bật).
      </li>
      <li>
        Mở{' '}
        <a href="https://console.cloud.google.com/auth/overview" target="_blank" rel="noreferrer">
          OAuth consent screen
        </a>
        : chọn <b>External</b>, điền tên ứng dụng và email. Sang mục <b>Audience</b> bấm <b>Publish app</b> (để quyền không bị
        hết hạn sau 7 ngày).
      </li>
      <li>
        Mở{' '}
        <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noreferrer">
          Credentials
        </a>{' '}
        → <b>Create credentials</b> → <b>OAuth client ID</b> → loại <b>Web application</b>. Ở ô <b>Authorized redirect URIs</b> dán
        địa chỉ: {redirect}
      </li>
      <li>
        Copy <b>Client ID</b> và <b>Client Secret</b> vào 2 ô dưới, bấm <b>Đăng nhập Google</b> và chọn kênh. Nếu Google báo
        &quot;chưa xác minh ứng dụng&quot;, bấm <b>Nâng cao</b> → <b>Tiếp tục</b>.
      </li>
    </ol>
  );
}

function TikTokGuide({ redirect }: { redirect: React.ReactNode }) {
  return (
    <ol className="fbp-guide">
      <li>
        Vào{' '}
        <a href="https://developers.tiktok.com/apps" target="_blank" rel="noreferrer">
          developers.tiktok.com/apps
        </a>
        , đăng nhập và tạo ứng dụng mới (điền tên, biểu tượng, website <code>https://ceo.socgo.vn</code>).
      </li>
      <li>
        Ở mục <b>Products</b>, thêm <b>Login Kit</b> và <b>Content Posting API</b> (bật <b>Direct Post</b>).
      </li>
      <li>
        Trong Login Kit, ô <b>Redirect URI</b> (Web) dán địa chỉ: {redirect}
      </li>
      <li>
        Ở mục <b>Scopes</b>, chọn: <code>user.info.basic</code>, <code>user.info.profile</code>, <code>user.info.stats</code>,{' '}
        <code>video.publish</code>, <code>video.list</code>.
      </li>
      <li>
        Chưa gửi duyệt thì dùng <b>Sandbox</b>: tạo Sandbox, thêm tài khoản TikTok của anh vào <b>Target users</b>, dùng Client
        Key/Secret của Sandbox. Khi chưa được TikTok duyệt, video chỉ đăng ở chế độ riêng tư.
      </li>
      <li>
        Copy <b>Client Key</b> và <b>Client Secret</b> vào 2 ô dưới, bấm <b>Đăng nhập TikTok</b> và đồng ý cấp quyền.
      </li>
    </ol>
  );
}

export function VideoChannelsPanel({
  platform,
  channels,
  posts,
  onChanged,
}: {
  platform: VideoPlatform;
  channels: SocialAccount[];
  posts: SocialPost[];
  onChanged: () => void | Promise<void>;
}) {
  const m = META[platform];
  const { showToast } = useToast();
  const [connectOpen, setConnectOpen] = useState(false);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [limit, setLimit] = useState(platform === 'youtube' ? 5 : 3);
  const [connecting, setConnecting] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [info, setInfo] = useState<{ redirect_uri: string; has_saved_client: boolean } | null>(null);

  const origin = typeof window !== 'undefined' ? window.location.origin : '';

  useEffect(() => {
    if (!connectOpen) return;
    api
      .socialOAuthInfo(platform, origin)
      .then(setInfo)
      .catch(() => setInfo({ redirect_uri: `${origin}/api/social-oauth/${platform}/callback`, has_saved_client: false }));
  }, [connectOpen, platform, origin]);

  const ids = useMemo(() => new Set(channels.map((c) => c.id)), [channels]);
  const myPosts = useMemo(() => posts.filter((p) => p.account_id && ids.has(p.account_id)), [posts, ids]);
  const connected = channels.filter((c) => c.has_credentials && c.connection_mode === 'api_token');

  const startLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const canReuse = info?.has_saved_client;
    if (!canReuse && (!clientId.trim() || !clientSecret.trim())) {
      showToast(`Hãy nhập ${m.idLabel} và ${m.secretLabel}.`);
      return;
    }
    setConnecting(true);
    try {
      const out = await api.socialOAuthStart(platform, {
        origin,
        client_id: clientId.trim() || undefined,
        client_secret: clientSecret.trim() || undefined,
        daily_post_limit: limit,
      });
      window.location.href = out.url;
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không bắt đầu đăng nhập được.');
      setConnecting(false);
    }
  };

  const copyRedirect = async () => {
    if (!info) return;
    try {
      await navigator.clipboard.writeText(info.redirect_uri);
      showToast('Đã copy địa chỉ chuyển hướng.');
    } catch {
      showToast('Không copy được, hãy bôi đen và copy tay.');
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
      showToast(`Đã gỡ ${a.name}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không gỡ được.');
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
  const redirectNode = info ? (
    <span className="vcp-redirect">
      <code>{info.redirect_uri}</code>
      <button type="button" className="btn ghost sm" onClick={() => void copyRedirect()}>
        <Copy className="icon" /> Copy
      </button>
    </span>
  ) : (
    <Loader2 className="icon spin" />
  );

  return (
    <div className="stack" style={{ gap: 16 }}>
      <section className="zo-panel">
        <header className="zo-panel-head">
          <h2>Luồng tự đăng video lên {m.name}</h2>
          <button type="button" className="btn primary sm" onClick={() => setConnectOpen(true)}>
            <KeyRound className="icon" /> Kết nối {m.unit}
          </button>
        </header>
        <ol className="fbp-flow" style={{ ['--fbp-c' as string]: m.color } as React.CSSProperties}>
          <li>
            <span className="fbp-step"><Bot /></span>
            <div>
              <b>1. Giao việc</b>
              <small>CEO AI hoặc anh giao khối Marketing làm video (hoặc tự soạn ở &quot;Đăng video&quot;).</small>
            </div>
          </li>
          <li>
            <span className="fbp-step"><PenSquare /></span>
            <div>
              <b>2. Soạn bài</b>
              <small>Tiêu đề, mô tả, hashtag, tệp video .mp4 và giờ đăng. Chọn kênh sẽ đăng.</small>
            </div>
          </li>
          <li>
            <span className="fbp-step"><ShieldCheck /></span>
            <div>
              <b>3. Duyệt</b>
              <small>Bài vào mục Phê duyệt. Đang bật tự duyệt thì hệ thống tự duyệt.</small>
            </div>
          </li>
          <li>
            <span className="fbp-step"><Send /></span>
            <div>
              <b>4. Tự đăng</b>
              <small>Đến giờ, hệ thống tải video lên {m.name}, lưu link và cập nhật lượt xem, thích, bình luận.</small>
            </div>
          </li>
        </ol>
      </section>

      <section className="zo-panel">
        <header className="zo-panel-head">
          <h2>
            {m.unit} đã kết nối ({connected.length}/{channels.length})
          </h2>
        </header>
        {channels.length === 0 ? (
          <div className="agp-empty">
            Chưa có {m.unit.toLowerCase()} nào. Bấm <b>Kết nối {m.unit}</b>, làm theo hướng dẫn rồi bấm <b>{m.login}</b> là xong.
          </div>
        ) : (
          <div className="fbp-grid">
            {channels.map((a) => {
              const ok = a.has_credentials && a.connection_mode === 'api_token';
              const needAuth = a.status === 'needs_auth' || !ok;
              const used = a.last_posted_date === today ? a.posted_today : 0;
              const pct = Math.min(100, Math.round((used / Math.max(1, a.daily_post_limit)) * 100));
              return (
                <div key={a.id} className={`fbp-card ${!a.enabled ? 'off' : ''}`}>
                  <div className="fbp-card-top">
                    <ChannelAvatar acc={a} color={m.color} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="strong truncate">{a.name}</div>
                      <div className="tiny muted">
                        {a.handle && <>{a.handle} · </>}
                        {a.followers_count.toLocaleString('vi-VN')} {m.followers}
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
                        <AlertCircle /> {ok ? 'Quyền đăng nhập hết hạn, cần kết nối lại' : 'Chưa kết nối, chỉ đăng tay'}
                      </>
                    ) : a.enabled ? (
                      <>
                        <CheckCircle2 /> Đang tự đăng video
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
                        title="Số video tối đa mỗi ngày"
                        onBlur={(e) => void changeLimit(a, Number(e.target.value))}
                      />{' '}
                      video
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
                      title="Gỡ kênh khỏi hệ thống"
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

      <section className="zo-panel">
        <header className="zo-panel-head">
          <h2>Video đăng lên {m.name} ({myPosts.length})</h2>
          <Link to={`/social/posts?platform=${platform}`} className="zo-text-link">
            Quản lý tất cả bài ↗
          </Link>
        </header>
        {myPosts.length === 0 ? (
          <div className="agp-empty">Chưa có video nào cho kênh đã kết nối.</div>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Video</th>
                  <th>Kênh</th>
                  <th>Giờ đăng</th>
                  <th>Trạng thái</th>
                  <th>Hiệu quả</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {myPosts.slice(0, 20).map((p) => {
                  const st = SOCIAL_STATUS_META[p.status] || { label: p.status, cls: 'badge' };
                  const when = p.published_at || p.scheduled_at;
                  return (
                    <tr key={p.id}>
                      <td style={{ maxWidth: 340 }}>
                        <span className="tasks-code-chip" style={{ marginRight: 7 }}>
                          {p.code}
                        </span>
                        <strong className="small">{p.title}</strong>
                        {p.error_msg && (
                          <div className={p.status === 'failed' ? 'fbp-err' : 'vcp-note'}>{p.error_msg}</div>
                        )}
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
                          ? `${p.views_count.toLocaleString('vi-VN')} xem · ${p.likes_count} thích · ${p.comments_count} bình luận`
                          : '—'}
                      </td>
                      <td>
                        {p.published_url ? (
                          <a className="btn ghost sm" href={p.published_url} target="_blank" rel="noreferrer">
                            Xem <ExternalLink className="icon" />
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
          title={`Kết nối ${m.unit} để tự đăng video`}
          description="Làm 1 lần. Quyền đăng nhập được mã hóa trước khi lưu, chỉ dùng để tải video và đọc lượt xem."
        >
          <form onSubmit={startLogin} className="stack" style={{ gap: 12 }}>
            {platform === 'youtube' ? <YouTubeGuide redirect={redirectNode} /> : <TikTokGuide redirect={redirectNode} />}
            {info?.has_saved_client && (
              <div className="vcp-note">Đã có ứng dụng từ lần kết nối trước. Để trống 2 ô dưới nếu chỉ muốn kết nối thêm kênh.</div>
            )}
            <div className="tm-grid2">
              <label className="zcl-field">
                <span>{m.idLabel}</span>
                <input
                  className="field"
                  value={clientId}
                  onChange={(e) => setClientId(e.target.value)}
                  placeholder={platform === 'youtube' ? '123...apps.googleusercontent.com' : 'aw...'}
                  autoComplete="off"
                />
              </label>
              <label className="zcl-field">
                <span>{m.secretLabel}</span>
                <input
                  className="field"
                  type="password"
                  value={clientSecret}
                  onChange={(e) => setClientSecret(e.target.value)}
                  autoComplete="new-password"
                />
              </label>
            </div>
            <label className="zcl-field">
              <span>Số video tối đa mỗi ngày</span>
              <input className="field" type="number" min={1} max={50} value={limit} onChange={(e) => setLimit(Number(e.target.value))} />
            </label>
            <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
              <button type="button" className="btn" disabled={connecting} onClick={() => setConnectOpen(false)}>
                Hủy
              </button>
              <button type="submit" className="btn primary" disabled={connecting}>
                {connecting ? <Loader2 className="icon spin" /> : <KeyRound className="icon" />} {m.login}
              </button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
