import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Pencil,
  RotateCcw,
  Trash2,
  CalendarClock,
  CheckCircle2,
  Clock,
  Gauge,
  Hourglass,
  Lightbulb,
  ListChecks,
  MessageCircle,
  Pause,
  Play,
  Search,
  ShieldCheck,
  ShieldAlert,
  Users,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import {
  ZaloNavTabs,
  ZALO_CAMPAIGN_STATUS_META,
  ZALO_TASK_TYPE_LABELS,
} from '@/components/ZaloNavTabs';
import { ZaloCampaignDeleteDialog, ZaloCampaignEditDialog } from '@/components/ZaloCampaignDialogs';
import { ZaloMediaPicker } from '@/components/ZaloMediaPicker';
import { splitZaloMessageParts } from '@/lib/zaloMessagePreview';
import { buildUnifiedRecipients } from '@/lib/zaloCampaignRecipients';
import { normalizeVi } from '@/lib/utils';
import type { ZaloCampaignDetail, ZaloCampaignLog } from '@/types';

const LOGS_PER_PAGE = 20;

type LogFilter = 'all' | 'queued' | 'success' | 'error' | 'replied';

const OK_STATUSES = new Set(['success']);

/** Giải thích lỗi Zalo bằng lời dễ hiểu + gợi ý xử lý. */
function explainError(msg: string): { text: string; hint: string } {
  const m = (msg || '').toLowerCase();
  if (m.includes('tham số không hợp lệ') || m.includes('invalid param')) {
    return {
      text: 'Zalo từ chối lượt gửi này',
      hint: 'Thường do người nhận chặn tin nhắn từ người lạ, hoặc mã Zalo của người nhận không khớp với tài khoản gửi. Nên chọn người đã là bạn bè, hoặc dùng loại "Kết bạn Zalo" trước.',
    };
  }
  if (m.includes('chưa kết nối') || m.includes('hết hạn')) {
    return { text: 'Tài khoản Zalo mất kết nối', hint: 'Vào Tài khoản Zalo, quét lại mã QR để đăng nhập lại.' };
  }
  if (m.includes('không tìm thấy uid') || m.includes('không tìm thấy')) {
    return { text: 'Không tìm thấy người nhận trên Zalo', hint: 'Kiểm tra lại số điện thoại hoặc người này tắt tìm kiếm qua số điện thoại.' };
  }
  if (m.includes('quá thời gian')) {
    return { text: 'Zalo phản hồi quá chậm', hint: 'Hệ thống sẽ tiếp tục ở lượt sau; nếu lặp lại nhiều lần hãy kiểm tra mạng / tài khoản.' };
  }
  return { text: msg || 'Lỗi không rõ', hint: '' };
}

function formatStamp(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === new Date().toDateString() ? time : `${time} · ${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
}

/** Tô sáng biến cá nhân hóa như {ten}, {xung_ho}. */
function HighlightVars({ text }: { text: string }) {
  const parts = text.split(/(\{[a-zA-Z_]+\})/g);
  return (
    <>
      {parts.map((p, i) =>
        /^\{[a-zA-Z_]+\}$/.test(p) ? (
          <span key={i} className="zcd-var">
            {p}
          </span>
        ) : (
          <React.Fragment key={i}>{p}</React.Fragment>
        )
      )}
    </>
  );
}

function PersonAvatar({ name, src, small }: { name: string; src?: string | null; small?: boolean }) {
  const [broken, setBroken] = useState(false);
  const cls = `zcd-avatar${small ? ' sm' : ''}`;
  if (src && !broken) {
    return <img className={`${cls} img`} src={src} alt={name} loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />;
  }
  return <span className={cls}>{initials(name)}</span>;
}

function initials(name: string): string {
  const parts = (name || '?').trim().split(/\s+/);
  return ((parts[0]?.[0] || '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase() || '?';
}

export function ZaloCampaignDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { showToast } = useToast();
  const [camp, setCamp] = useState<ZaloCampaignDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [logFilter, setLogFilter] = useState<LogFilter>('all');
  const [logPage, setLogPage] = useState(1);
  const [recipientSearch, setRecipientSearch] = useState('');
  const [editOpen, setEditOpen] = useState<null | 'continue' | 'restart'>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const navigate = useNavigate();

  const loadData = useCallback(async () => {
    if (!id) return;
    try {
      const res = await api.zaloGetCampaign(id);
      setCamp(res);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải chi tiết chiến dịch Zalo.');
    } finally {
      setLoading(false);
    }
  }, [id, showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useRealtime(['zalo_campaigns', 'approvals'], loadData);

  const handleTogglePause = async () => {
    if (!camp) return;
    setBusy(true);
    try {
      if (camp.status === 'running') {
        await api.zaloPauseCampaign(camp.id);
        showToast(`Đã tạm dừng chiến dịch ${camp.code}.`);
      } else {
        await api.zaloResumeCampaign(camp.id);
        showToast(`Đã tiếp tục chạy chiến dịch ${camp.code}.`);
      }
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể đổi trạng thái chiến dịch.');
    } finally {
      setBusy(false);
    }
  };

  const logs: ZaloCampaignLog[] = camp?.logs ?? [];
  const allRecipients = useMemo(() => buildUnifiedRecipients(camp), [camp]);
  const queuedRecipients = useMemo(() => allRecipients.filter((r) => r.state === 'queued'), [allRecipients]);
  const okRecipients = useMemo(() => allRecipients.filter((r) => r.state === 'success'), [allRecipients]);
  const errRecipients = useMemo(() => allRecipients.filter((r) => r.state === 'error'), [allRecipients]);
  const repliedRecipients = useMemo(() => allRecipients.filter((r) => r.hasReplied), [allRecipients]);
  const errLogs = useMemo(() => logs.filter((l) => !OK_STATUSES.has(l.status) && l.status !== 'pending'), [logs]);
  const repliedLogs = useMemo(() => logs.filter((l) => l.has_replied), [logs]);

  const filteredRecipients = useMemo(() => {
    const base =
      logFilter === 'queued'
        ? queuedRecipients
        : logFilter === 'success'
          ? okRecipients
          : logFilter === 'error'
            ? errRecipients
            : logFilter === 'replied'
              ? repliedRecipients
              : allRecipients;
    const q = normalizeVi(recipientSearch).trim();
    if (!q) return base;
    return base.filter(
      (r) =>
        normalizeVi(r.name).includes(q) ||
        normalizeVi(r.phone).includes(q) ||
        normalizeVi(r.uid).includes(q) ||
        normalizeVi(r.basis).includes(q)
    );
  }, [allRecipients, queuedRecipients, okRecipients, errRecipients, repliedRecipients, logFilter, recipientSearch]);

  const logsRef = useRef<HTMLElement>(null);
  const showLogs = (f: LogFilter) => {
    setLogFilter(f);
    window.setTimeout(() => logsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 30);
  };
  const logPages = Math.max(1, Math.ceil(filteredRecipients.length / LOGS_PER_PAGE));
  const safeLogPage = Math.min(logPage, logPages);
  const pagedRecipients = filteredRecipients.slice((safeLogPage - 1) * LOGS_PER_PAGE, safeLogPage * LOGS_PER_PAGE);
  useEffect(() => {
    setLogPage(1);
  }, [logFilter, recipientSearch]);

  // Lỗi phổ biến nhất để hiện cảnh báo + gợi ý
  const selectedGroups = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of camp?.targets || []) {
      const m = /^Thành viên nhóm(?:\s+Zalo)?[:\s]+(.+)$/i.exec((t.basis || '').trim());
      if (m && m[1]?.trim()) {
        const name = m[1].trim();
        counts.set(name, (counts.get(name) || 0) + 1);
      }
    }
    return Array.from(counts.entries()).map(([name, count]) => ({ name, count }));
  }, [camp?.targets]);

  const targetGroupLookup = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of camp?.targets || []) {
      const m = /^Thành viên nhóm(?:\s+Zalo)?[:\s]+(.+)$/i.exec((t.basis || '').trim());
      if (!m || !m[1]?.trim()) continue;
      const grp = m[1].trim();
      if (t.uid) map.set(`u:${t.uid}`, grp);
      if (t.phone) map.set(`p:${t.phone.replace(/\D/g, '')}`, grp);
      if (t.name) map.set(`n:${t.name.trim().toLowerCase()}`, grp);
    }
    return map;
  }, [camp?.targets]);

  const displayTargetSource = useMemo(() => {
    const raw = (camp?.target_source || '').trim();
    if (selectedGroups.length === 0) return raw || 'Danh sách đã chọn';
    const grpLabel =
      selectedGroups.length <= 2
        ? selectedGroups.map((g) => g.name).join(', ')
        : `${selectedGroups.slice(0, 2).map((g) => g.name).join(', ')} (+${selectedGroups.length - 2} nhóm)`;
    if (raw && selectedGroups.some((g) => raw.toLowerCase().includes(g.name.toLowerCase()))) {
      return raw;
    }
    return raw ? `${raw} · Nhóm: ${grpLabel}` : `Nhóm: ${grpLabel}`;
  }, [camp?.target_source, selectedGroups]);

  const topError = useMemo(() => {
    const counts = new Map<string, number>();
    errLogs.forEach((l) => {
      const key = l.error_msg || 'Lỗi không rõ';
      counts.set(key, (counts.get(key) || 0) + 1);
    });
    let best: { msg: string; count: number } | null = null;
    counts.forEach((count, msg) => {
      if (!best || count > best.count) best = { msg, count };
    });
    return best as { msg: string; count: number } | null;
  }, [errLogs]);

  if (loading) {
    return <div className="card">Đang tải chi tiết chiến dịch Zalo...</div>;
  }

  if (!camp) {
    return (
      <div className="card">
        <p>Không tìm thấy chiến dịch Zalo.</p>
        <Link className="btn" to="/zalo/campaigns" style={{ marginTop: 12 }}>
          Quay lại danh sách
        </Link>
      </div>
    );
  }

  const st = ZALO_CAMPAIGN_STATUS_META[camp.status] || { label: camp.status, badge: '' };
  const isApproved = camp.approval?.status === 'approved';
  const total = Math.max(0, camp.target_count || 0);
  const processed = Math.max(0, camp.sent_count || 0);
  const success = Math.max(0, camp.success_count || 0);
  const errors = Math.max(0, camp.error_count || 0);
  const remaining = Math.max(0, total - processed);
  const pct = total > 0 ? Math.round((processed / total) * 100) : 0;
  const successRate = processed > 0 ? Math.round((success / processed) * 100) : 0;
  const errorRate = processed > 0 ? Math.round((errors / processed) * 100) : 0;
  const seg = (n: number) => (total > 0 ? `${(n / total) * 100}%` : '0%');
  const avgDelay = Math.round(((camp.min_delay_sec || 0) + (camp.max_delay_sec || 0)) / 2);
  const etaMin = remaining > 0 && avgDelay > 0 ? Math.ceil((remaining * avgDelay) / 60) : 0;
  const etaText =
    etaMin <= 0 ? '—' : etaMin < 60 ? `~${etaMin} phút` : `~${Math.floor(etaMin / 60)} giờ ${etaMin % 60} phút`;

  return (
    <div className="zcd">
      {/* Header */}
      <div className="zcd-head">
        <div className="zcd-head-main">
          <Link to="/zalo/campaigns" className="zcd-back">
            <ArrowLeft style={{ width: 14, height: 14 }} />
            Chiến dịch Zalo
          </Link>
          <div className="zcd-title-row">
            <h1>{camp.title}</h1>
            <span className={`badge ${st.badge}`}>{st.label}</span>
          </div>
          <div className="zcd-sub">
            <span className="zcd-code">{camp.code}</span>
            <span>{ZALO_TASK_TYPE_LABELS[camp.task_type] || camp.task_type}</span>
            <span className={`zcd-approval ${isApproved ? 'ok' : 'no'}`}>
              {isApproved ? <ShieldCheck style={{ width: 13, height: 13 }} /> : <ShieldAlert style={{ width: 13, height: 13 }} />}
              {isApproved ? 'Đã được Giám đốc duyệt' : 'Chưa duyệt, đang chặn gửi'}
            </span>
          </div>
        </div>
        <div className="zcd-actions">
          {camp.status === 'running' && (
            <button type="button" className="btn" disabled={busy} onClick={handleTogglePause}>
              <Pause className="icon" />
              Tạm dừng
            </button>
          )}
          {camp.status === 'paused' && (
            <button type="button" className="btn primary" disabled={busy} onClick={handleTogglePause}>
              <Play className="icon" />
              Chạy tiếp
            </button>
          )}
          {camp.status === 'pending_approval' && (
            <Link className="btn primary" to="/approvals">
              Mở Phê duyệt
            </Link>
          )}
          <button type="button" className="btn" onClick={() => setEditOpen('restart')} title="Gửi lại cho cả danh sách từ người đầu tiên">
            <RotateCcw className="icon" />
            Chạy lại
          </button>
          <button type="button" className="btn" onClick={() => setEditOpen('continue')}>
            <Pencil className="icon" />
            Sửa
          </button>
          <button type="button" className="btn zcd-del" onClick={() => setDeleteOpen(true)} title="Xóa chiến dịch" aria-label="Xóa chiến dịch">
            <Trash2 className="icon" />
            Xóa
          </button>
        </div>
      </div>

      <ZaloNavTabs />

      {/* Tiến độ tổng thể (gọn) */}
      <section className="card zcd-hero">
        <div className="zcd-hero-row">
          <div className="zcd-hero-pct">
            <span className="zcd-hero-num">
              {pct}
              <small>%</small>
            </span>
            <span className="zcd-muted">
              <b>{processed}</b>/{total} người
            </span>
          </div>
          <div className="zcd-hero-bar">
            <div className="zcd-stack" role="img" aria-label={`Thành công ${success}, lỗi ${errors}, còn lại ${remaining}`}>
              <i className="ok" style={{ width: seg(success) }} />
              <i className="err" style={{ width: seg(errors) }} />
            </div>
            <div className="zcd-legend">
              <span>
                <i className="ok" /> Thành công <b>{success}</b>
              </span>
              <span>
                <i className="err" /> Lỗi <b>{errors}</b>
              </span>
              <span>
                <i className="rest" /> Chưa gửi <b>{remaining}</b>
              </span>
            </div>
          </div>
        </div>
        <div className="zcd-chips">
          <span title="Khung giờ gửi">
            <CalendarClock /> {camp.start_time}–{camp.end_time}
          </span>
          <span title="Giãn cách giữa 2 lượt gửi">
            <Hourglass /> {camp.min_delay_sec}–{camp.max_delay_sec}s
          </span>
          <span title="Trần gửi mỗi tài khoản mỗi ngày">
            <Gauge /> {camp.daily_limit}/ngày
          </span>
          <span title="Thời gian dự kiến gửi hết">
            <Clock /> Xong {etaText}
          </span>
          <span title={displayTargetSource} className="zcd-chip-src">
            <Users /> {displayTargetSource}
          </span>
        </div>
        {selectedGroups.length > 0 && (
          <div
            className="row wrap"
            style={{
              gap: 6,
              marginTop: 10,
              paddingTop: 10,
              borderTop: '1px solid var(--border)',
              alignItems: 'center',
            }}
          >
            <span className="tiny strong muted">Nhóm Zalo đã chọn:</span>
            {selectedGroups.map((g) => (
              <span key={g.name} className="badge blue" style={{ fontSize: 11.5 }}>
                {g.name} ({g.count} TV)
              </span>
            ))}
          </div>
        )}
      </section>

      {/* Chỉ số */}
      <div className="zcd-kpis">
        <button type="button" className={`zcd-kpi clickable ${logFilter === 'all' ? 'active' : ''}`} onClick={() => showLogs('all')} title="Xem tất cả lượt đã xử lý">
          <span className="zcd-kpi-ico blue">
            <ListChecks />
          </span>
          <div>
            <div className="zcd-label">Đã xử lý</div>
            <div className="zcd-kpi-num">{processed}</div>
            <div className="zcd-muted">trên {total} người</div>
          </div>
        </button>
        <button type="button" className={`zcd-kpi clickable ${logFilter === 'success' ? 'active' : ''}`} onClick={() => showLogs('success')} title="Xem các lượt gửi thành công">
          <span className="zcd-kpi-ico green">
            <CheckCircle2 />
          </span>
          <div>
            <div className="zcd-label">Thành công</div>
            <div className="zcd-kpi-num">{success}</div>
            <div className="zcd-muted">{processed > 0 ? `${successRate}% số lượt` : 'Chưa có lượt nào'}</div>
          </div>
        </button>
        <button type="button" className={`zcd-kpi clickable ${errors > 0 ? 'is-error' : ''} ${logFilter === 'error' ? 'active' : ''}`} onClick={() => showLogs('error')} title="Xem các lượt bị lỗi">
          <span className="zcd-kpi-ico red">
            <AlertCircle />
          </span>
          <div>
            <div className="zcd-label">Lỗi</div>
            <div className="zcd-kpi-num">{errors}</div>
            <div className="zcd-muted">{processed > 0 ? `${errorRate}% số lượt` : 'Không có lỗi'}</div>
          </div>
        </button>
        <button type="button" className={`zcd-kpi clickable ${logFilter === 'replied' ? 'active' : ''}`} onClick={() => showLogs('replied')} title="Xem khách đã phản hồi">
          <span className="zcd-kpi-ico purple">
            <MessageCircle />
          </span>
          <div>
            <div className="zcd-label">Khách phản hồi</div>
            <div className="zcd-kpi-num">{Math.max(camp.reply_count || 0, repliedLogs.length)}</div>
            <div className="zcd-muted">bấm để xem tin trả lời</div>
          </div>
        </button>
      </div>

      {topError && (
        <div className="zcd-alert">
          <AlertCircle style={{ width: 18, height: 18, flex: 'none' }} />
          <div>
            <b>
              {topError.count}/{processed} lượt bị lỗi: {explainError(topError.msg).text}
            </b>
            {explainError(topError.msg).hint && (
              <p className="zcd-hint">
                <Lightbulb style={{ width: 14, height: 14, flex: 'none', marginTop: 2 }} />
                <span>{explainError(topError.msg).hint}</span>
              </p>
            )}
          </div>
        </div>
      )}

      <div className="zcd-grid">
        {/* Nội dung */}
        <section className="card zcd-card">
          <div className="zcd-card-head">
            <h2>Nội dung gửi</h2>
            <span className="zcd-muted">
              {splitZaloMessageParts(camp.message_content).length > 1
                ? `Tách ${splitZaloMessageParts(camp.message_content).length} tin ngắn nối tiếp (2–5s) · Chữ xanh tự thay`
                : 'Chữ màu xanh sẽ tự thay theo từng người'}
            </span>
          </div>
          {splitZaloMessageParts(camp.message_content).length > 1 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {splitZaloMessageParts(camp.message_content).map((part, idx) => (
                <div key={idx} className="zcd-bubble">
                  <span
                    style={{
                      display: 'inline-block',
                      fontSize: 10.5,
                      fontWeight: 600,
                      color: '#2563eb',
                      background: '#fff',
                      padding: '1px 6px',
                      borderRadius: 999,
                      marginRight: 6,
                    }}
                  >
                    Tin {idx + 1}
                  </span>
                  <HighlightVars text={part} />
                </div>
              ))}
            </div>
          ) : (
            <div className="zcd-bubble">
              <HighlightVars text={camp.message_content} />
            </div>
          )}
          {camp.media && camp.media.length > 0 && (
            <>
              <div className="zcd-label" style={{ marginTop: 12 }}>
                Ảnh / video gửi kèm ({camp.media.length})
              </div>
              <ZaloMediaPicker value={camp.media} onChange={() => undefined} disabled />
            </>
          )}
          {camp.variant_content && (
            <>
              <div className="zcd-label" style={{ marginTop: 12 }}>
                Mẫu thay thế (gửi xen kẽ)
              </div>
              <div className="zcd-bubble alt">
                <HighlightVars text={camp.variant_content} />
              </div>
            </>
          )}
        </section>

        {/* Tài khoản */}
        <section className="card zcd-card">
          <div className="zcd-card-head">
            <h2>Tài khoản gửi</h2>
            <span className="zcd-muted">{camp.by_account.length} tài khoản</span>
          </div>
          {camp.by_account.length === 0 ? (
            <div className="zcd-empty">Chưa có tài khoản nào thực thi chiến dịch này.</div>
          ) : (
            <div className="zcd-accounts">
              {camp.by_account.map((row) => {
                const capPct =
                  row.daily_limit > 0 ? Math.min(100, Math.round((row.sent_today / row.daily_limit) * 100)) : 0;
                const online = row.status === 'active';
                const restricted = row.status === 'restricted';
                return (
                  <div key={row.account_id} className="zcd-acc">
                    <div className="zcd-acc-top">
                      <PersonAvatar name={row.name} src={row.avatar} />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div className="zcd-acc-name">{row.name}</div>
                        <span className={`zcd-dot ${online ? 'on' : restricted ? 'bad' : ''}`}>
                          {online ? 'Đang hoạt động' : restricted ? 'Bị hạn chế' : 'Ngoại tuyến'}
                        </span>
                      </div>
                    </div>
                    <div className="zcd-acc-stats">
                      <div>
                        <b>{row.processed}</b>
                        <span>Đã xử lý</span>
                      </div>
                      <div className="ok">
                        <b>{row.success}</b>
                        <span>Thành công</span>
                      </div>
                      <div className={row.error > 0 ? 'err' : ''}>
                        <b>{row.error}</b>
                        <span>Lỗi</span>
                      </div>
                    </div>
                    <div className="zcd-cap">
                      <div className="between">
                        <span className="zcd-muted">Hạn mức hôm nay</span>
                        <span className="zcd-muted">
                          <b>{row.sent_today}</b>/{row.daily_limit}
                        </span>
                      </div>
                      <div className="zcd-capbar">
                        <i style={{ width: `${capPct}%` }} />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Nhật ký */}
      <section className="card zcd-card zcd-logs-card" ref={logsRef}>
        <div className="zcd-card-head" style={{ flexWrap: 'wrap', gap: 10 }}>
          <div>
            <h2>Danh sách người nhận &amp; Nhật ký gửi</h2>
            <span className="zcd-muted" style={{ fontSize: 12 }}>
              Theo dõi đầy đủ trước, trong và sau khi gửi ({allRecipients.length} người: {queuedRecipients.length} chờ · {okRecipients.length} thành công · {errRecipients.length} lỗi)
            </span>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <div style={{ position: 'relative', minWidth: 200 }}>
              <Search
                style={{
                  position: 'absolute',
                  left: 9,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  width: 13.5,
                  height: 13.5,
                  color: '#64748b',
                  pointerEvents: 'none',
                }}
              />
              <input
                type="search"
                className="field"
                style={{ height: 32, paddingLeft: 28, paddingRight: recipientSearch ? 26 : 10, fontSize: 12.5 }}
                placeholder="Tìm tên, SĐT, ngành..."
                value={recipientSearch}
                onChange={(e) => setRecipientSearch(e.target.value)}
              />
              {recipientSearch && (
                <button
                  type="button"
                  onClick={() => setRecipientSearch('')}
                  aria-label="Xóa tìm kiếm"
                  style={{
                    position: 'absolute',
                    right: 6,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    border: 0,
                    background: 'transparent',
                    cursor: 'pointer',
                    color: '#64748b',
                    padding: 2,
                  }}
                >
                  <X style={{ width: 13, height: 13 }} />
                </button>
              )}
            </div>
            <div className="zcd-filter" role="tablist" aria-label="Lọc danh sách người nhận">
              {(
                [
                  ['all', `Tất cả (${allRecipients.length})`],
                  ['queued', `Chờ gửi (${queuedRecipients.length})`],
                  ['success', `Thành công (${okRecipients.length})`],
                  ['error', `Lỗi (${errRecipients.length})`],
                  ['replied', `Phản hồi (${repliedRecipients.length})`],
                ] as [LogFilter, string][]
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={logFilter === key}
                  className={logFilter === key ? 'active' : ''}
                  onClick={() => setLogFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>
        {filteredRecipients.length === 0 ? (
          <div className="zcd-empty">
            {allRecipients.length === 0
              ? 'Chiến dịch chưa có danh sách người nhận nào.'
              : 'Không có người nhận nào phù hợp bộ lọc này.'}
          </div>
        ) : (
          <ul className="zcd-logs">
            {pagedRecipients.map((item) => {
              const lg = item.log;
              const isQueued = item.state === 'queued' || !lg;
              const ok = item.state === 'success';
              const isPending = item.state === 'pending';
              const who = item.name;
              const err =
                !isQueued && !ok && !isPending && lg
                  ? lg.status === 'already_friends'
                    ? { text: 'Đã là bạn nhưng lúc đó chưa gửi tin chat (lỗi cũ, đã sửa)', hint: '' }
                    : explainError(lg.error_msg || '')
                  : null;

              return (
                <li key={item.key} className={isQueued ? '' : ok ? 'ok' : isPending ? '' : 'err'}>
                  <PersonAvatar name={who} src={lg?.recipient_avatar} small />
                  <div className="zcd-log-main">
                    <div className="zcd-log-top">
                      <span className="zcd-muted" style={{ fontSize: 11.5, fontVariantNumeric: 'tabular-nums' }}>
                        #{item.order}
                      </span>
                      <b className="truncate">{who}</b>
                      {isQueued ? (
                        <span
                          className="zcd-pill"
                          style={{ background: '#f1f5f9', color: '#475569', border: '1px solid #cbd5e1' }}
                        >
                          Chờ gửi
                        </span>
                      ) : isPending ? (
                        <span
                          className="zcd-pill"
                          style={{ background: '#fffbeb', color: '#b45309', border: '1px solid #fde68a' }}
                        >
                          Chờ duyệt
                        </span>
                      ) : (
                        <span className={`zcd-pill ${ok ? 'ok' : 'err'}`}>
                          {lg?.status === 'already_friends' ? 'Chưa gửi' : ok ? 'Thành công' : 'Lỗi'}
                        </span>
                      )}
                      {item.hasReplied && <span className="zcd-pill reply">Đã phản hồi</span>}
                    </div>
                    <div className="zcd-log-sub">
                      {isQueued ? (
                        <>
                          Chưa tới lượt gửi
                          {item.expectedAccountName ? ` · dự kiến từ ${item.expectedAccountName}` : ''}
                          {item.phone ? ` · ${item.phone}` : item.uid ? ` · UID ${item.uid}` : ''}
                          {item.basis ? ` · ${item.basis}` : ''}
                        </>
                      ) : (
                        <>
                          {formatStamp(lg?.sent_at)} · từ {lg?.sender_name || item.expectedAccountName || '—'}
                          {item.phone ? ` · ${item.phone}` : ''}
                          {(() => {
                            const grp =
                              (lg?.recipient_zalo_id && targetGroupLookup.get(`u:${lg.recipient_zalo_id}`)) ||
                              (lg?.recipient_phone && targetGroupLookup.get(`p:${lg.recipient_phone.replace(/\D/g, '')}`)) ||
                              (lg?.recipient_name && targetGroupLookup.get(`n:${lg.recipient_name.trim().toLowerCase()}`)) ||
                              '';
                            return grp ? ` · Nhóm: ${grp}` : item.basis ? ` · ${item.basis}` : '';
                          })()}
                        </>
                      )}
                    </div>
                    {!isQueued && lg && (
                      <>
                        {err ? (
                          <div className="zcd-log-err" title={lg.error_msg || ''}>
                            {err.text}
                            {lg.error_msg && err.text !== lg.error_msg ? ` (${lg.error_msg})` : ''}
                          </div>
                        ) : (
                          <>
                            <div className="zcd-log-msg">{lg.message_content}</div>
                            {lg.error_msg && <div className="zcd-log-sub">{lg.error_msg}</div>}
                          </>
                        )}
                        {lg.has_replied && (
                          <div className="zcd-reply">
                            <MessageCircle />
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div className="zcd-reply-head">
                                Khách trả lời{lg.reply_at ? ` · ${formatStamp(lg.reply_at)}` : ''}
                              </div>
                              <div className="zcd-reply-text">{lg.reply_text || 'Khách đã nhắn lại, bấm để xem hội thoại.'}</div>
                            </div>
                          </div>
                        )}
                        {lg.conversation_id && (
                          <Link className="zcd-convlink" to={`/zalo/inbox?conv=${encodeURIComponent(lg.conversation_id)}`}>
                            Xem hội thoại <ChevronRight />
                          </Link>
                        )}
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {filteredRecipients.length > LOGS_PER_PAGE && (
          <div className="zcd-pager">
            <span className="zcd-muted">
              {(safeLogPage - 1) * LOGS_PER_PAGE + 1}–{Math.min(safeLogPage * LOGS_PER_PAGE, filteredRecipients.length)} / {filteredRecipients.length} người
            </span>
            <div className="zcd-pager-btns">
              <button
                type="button"
                className="zcl-icon"
                aria-label="Trang trước"
                disabled={safeLogPage <= 1}
                onClick={() => setLogPage(safeLogPage - 1)}
              >
                <ChevronLeft />
              </button>
              {Array.from({ length: logPages }, (_, i) => i + 1)
                .filter((n) => n === 1 || n === logPages || Math.abs(n - safeLogPage) <= 1)
                .reduce<(number | 'gap')[]>((acc, n, i, arr) => {
                  if (i > 0 && n - (arr[i - 1] as number) > 1) acc.push('gap');
                  acc.push(n);
                  return acc;
                }, [])
                .map((n, i) =>
                  n === 'gap' ? (
                    <span key={`g${i}`} className="zcd-muted">
                      …
                    </span>
                  ) : (
                    <button
                      key={n}
                      type="button"
                      className={`zcd-page ${n === safeLogPage ? 'active' : ''}`}
                      onClick={() => setLogPage(n)}
                    >
                      {n}
                    </button>
                  )
                )}
              <button
                type="button"
                className="zcl-icon"
                aria-label="Trang sau"
                disabled={safeLogPage >= logPages}
                onClick={() => setLogPage(safeLogPage + 1)}
              >
                <ChevronRight />
              </button>
            </div>
          </div>
        )}
      </section>

      <ZaloCampaignEditDialog
        campaign={editOpen ? camp : null}
        highlight={editOpen || undefined}
        onClose={() => setEditOpen(null)}
        onSaved={loadData}
      />
      <ZaloCampaignDeleteDialog
        campaign={deleteOpen ? camp : null}
        onClose={() => setDeleteOpen(false)}
        onDeleted={() => navigate('/zalo/campaigns')}
      />
    </div>
  );
}
