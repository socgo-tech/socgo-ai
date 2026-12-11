import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, ExternalLink, Image as ImageIcon, Loader2, Monitor, RefreshCw, ShieldAlert } from 'lucide-react';
import { api, withMediaToken } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { formatDateVi, formatTimeVi } from '@/lib/utils';
import type { SocialAccount, SocialBrowserJob, SocialBrowserStatus } from '@/types';

const JOB_META: Record<SocialBrowserJob['status'], { label: string; cls: string }> = {
  queued: { label: 'Chờ lượt', cls: 'badge zst zst-draft' },
  running: { label: 'Đang đăng', cls: 'badge zst zst-running' },
  done: { label: 'Đã đăng', cls: 'badge zst zst-done' },
  pending_review: { label: 'Chờ admin nhóm duyệt', cls: 'badge zst zst-pending' },
  failed: { label: 'Lỗi', cls: 'badge zst zst-rejected' },
};

function timeVi(iso: string | null): string {
  return iso ? `${formatTimeVi(iso)} · ${formatDateVi(iso)}` : '—';
}

export function BrowserPosterPanel({ accounts }: { accounts: SocialAccount[] }) {
  const { showToast } = useToast();
  const [st, setSt] = useState<SocialBrowserStatus | null>(null);
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    try {
      setSt(await api.socialBrowserStatus());
    } catch {
      // bỏ qua, thử lại lượt sau
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 30_000);
    return () => clearInterval(t);
  }, [load]);
  useRealtime(['social_browser_jobs', 'social_posts', 'social_accounts'], load);

  const needLogin = accounts.some((a) => a.status === 'needs_auth');

  const retry = async (j: SocialBrowserJob) => {
    setBusy(j.id);
    try {
      await api.socialBrowserRetry(j.id);
      await load();
      showToast(`Đã xếp lại việc đăng vào "${j.target_name}".`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không đăng lại được.');
    } finally {
      setBusy('');
    }
  };

  const reloginDone = async () => {
    setBusy('relogin');
    try {
      await api.socialBrowserReloginDone();
      showToast('Đã ghi nhận. Bộ đăng sẽ chạy tiếp.');
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không cập nhật được.');
    } finally {
      setBusy('');
    }
  };

  const queued = st?.jobs.filter((j) => j.status === 'queued').length ?? 0;

  return (
    <div className="stack" style={{ gap: 16 }}>
      <section className="zo-panel">
        <header className="zo-panel-head">
          <h2>Đăng vào Nhóm & trang cá nhân bằng trình duyệt trên máy anh</h2>
        </header>
        <div className="bpp-top">
          <div className={`bpp-machine ${st?.online ? 'on' : ''}`}>
            <Monitor />
            <div>
              <b>{st?.online ? 'Máy anh đang bật bộ đăng' : 'Máy anh chưa bật bộ đăng'}</b>
              <small>
                {st?.online
                  ? `${st.worker_name} · Giờ đăng ${st.working_hours}${st.in_working_hours ? '' : ' (đang ngoài giờ)'}`
                  : st?.last_seen
                  ? `Lần cuối thấy: ${timeVi(st.last_seen)}. Chạy start-facebook-browser.bat để bật lại.`
                  : 'Làm theo 3 bước bên cạnh để bật.'}
              </small>
              <small>
                {queued > 0 ? `${queued} việc đang chờ lượt` : 'Không có việc chờ'}
                {st?.next_allowed_at ? ` · lượt tiếp theo sau ${formatTimeVi(st.next_allowed_at)}` : ''}
              </small>
            </div>
          </div>
          <ol className="fbp-guide bpp-steps">
            <li>
              Trong thư mục <code>D:\SocgoAI\socgo-ai</code> chạy <b>dang-nhap-facebook.bat</b>. Chrome riêng của SocGO mở ra: đăng nhập
              Facebook (tick Ghi nhớ), rồi <b>đóng</b> cửa sổ Chrome đó. Chỉ làm 1 lần.
            </li>
            <li>
              Chạy <b>start-facebook-browser.bat</b> và để cửa sổ đó mở. Đến lượt, Claude tự mở Chrome, vào nhóm, viết bài, đính kèm
              ảnh, bấm Đăng và chụp màn hình.
            </li>
            <li>
              Soạn bài ở <b>Kho bài & Lịch đăng</b>: chọn tài khoản Facebook cá nhân và tích các nhóm cần đăng. Duyệt xong là bài tự vào
              hàng đợi.
            </li>
          </ol>
        </div>
        <div className="fbp-note" style={{ marginTop: 12 }}>
          <ShieldAlert />
          <span>
            Để bảo vệ nick: mỗi lần chỉ đăng 1 nhóm, nghỉ 4–9 phút giữa 2 lần, chỉ đăng {st?.working_hours || '7h–22h'}, tối đa số bài/ngày
            đặt ở từng tài khoản. Claude không tự tham gia nhóm, không bình luận, nhắn tin hay kết bạn. Nếu Facebook đòi đăng nhập hoặc
            xác minh, bộ đăng dừng lại chờ anh.
          </span>
        </div>
        {needLogin && (
          <div className="bpp-login">
            <span>
              Facebook đang yêu cầu đăng nhập lại. Chạy <b>dang-nhap-facebook.bat</b>, đăng nhập xong rồi bấm nút bên cạnh.
            </span>
            <button type="button" className="btn primary sm" disabled={busy === 'relogin'} onClick={() => void reloginDone()}>
              {busy === 'relogin' ? <Loader2 className="icon spin" /> : <CheckCircle2 className="icon" />} Đã đăng nhập lại
            </button>
          </div>
        )}
      </section>

      <section className="zo-panel">
        <header className="zo-panel-head">
          <h2>Kết quả đăng từng nhóm ({st?.jobs.length ?? 0})</h2>
          <button type="button" className="btn ghost sm" onClick={() => void load()}>
            <RefreshCw className="icon" /> Làm mới
          </button>
        </header>
        {!st || st.jobs.length === 0 ? (
          <div className="agp-empty">Chưa có việc đăng nào. Bài đã duyệt của tài khoản Facebook cá nhân sẽ hiện ở đây, mỗi nhóm 1 dòng.</div>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Bài</th>
                  <th>Đăng vào</th>
                  <th>Tài khoản</th>
                  <th>Thời gian</th>
                  <th>Trạng thái</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {st.jobs.map((j) => {
                  const meta = JOB_META[j.status] || { label: j.status, cls: 'badge' };
                  return (
                    <tr key={j.id}>
                      <td style={{ maxWidth: 280 }}>
                        <span className="tasks-code-chip" style={{ marginRight: 7 }}>
                          {j.post_code}
                        </span>
                        <strong className="small">{j.post_title}</strong>
                        {j.error_msg && <div className={j.status === 'failed' ? 'fbp-err' : 'vcp-note'}>{j.error_msg}</div>}
                      </td>
                      <td className="small">
                        {j.target_url ? (
                          <a href={j.target_url} target="_blank" rel="noreferrer" className="agp-inline-link">
                            {j.target_name}
                          </a>
                        ) : (
                          j.target_name
                        )}
                      </td>
                      <td className="tiny muted">{j.account_name || '—'}</td>
                      <td className="tiny muted">{timeVi(j.finished_at || j.started_at || j.created_at)}</td>
                      <td>
                        <span className={meta.cls}>{meta.label}</span>
                      </td>
                      <td>
                        <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                          {j.screenshot_url && (
                            <a className="btn ghost sm" href={withMediaToken(j.screenshot_url)} target="_blank" rel="noreferrer" title="Ảnh chụp màn hình">
                              <ImageIcon className="icon" />
                            </a>
                          )}
                          {j.result_url && (
                            <a className="btn ghost sm" href={j.result_url} target="_blank" rel="noreferrer">
                              Xem bài <ExternalLink className="icon" />
                            </a>
                          )}
                          {j.status === 'failed' && (
                            <button type="button" className="btn sm" disabled={busy === j.id} onClick={() => void retry(j)}>
                              {busy === j.id ? <Loader2 className="icon spin" /> : <RefreshCw className="icon" />} Đăng lại
                            </button>
                          )}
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
