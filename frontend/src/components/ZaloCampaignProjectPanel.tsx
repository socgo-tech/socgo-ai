import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ArrowUpRight,
  CalendarClock,
  CheckCircle2,
  Gauge,
  Hourglass,
  ListChecks,
  MessageCircle,
  Pause,
  Pencil,
  Play,
  Users,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/context/ToastContext';
import { useRealtime } from '@/context/RealtimeContext';
import { ZALO_CAMPAIGN_STATUS_META, ZALO_TASK_TYPE_LABELS } from '@/components/ZaloNavTabs';
import { ZaloCampaignEditDialog } from '@/components/ZaloCampaignDialogs';
import { ZaloMediaPicker } from '@/components/ZaloMediaPicker';
import { splitZaloMessageParts } from '@/lib/zaloMessagePreview';
import { buildUnifiedRecipients } from '@/lib/zaloCampaignRecipients';
import type { ZaloCampaignDetail } from '@/types';

function HighlightVars({ text }: { text: string }) {
  const parts = (text || '').split(/(\{ten_don_vi\}|\{ten\}|\{xung_ho\}|\[customer_name\]|\[icon\])/gi);
  return (
    <>
      {parts.map((p, i) =>
        /^(\{ten_don_vi\}|\{ten\}|\{xung_ho\}|\[customer_name\]|\[icon\])$/i.test(p) ? (
          <mark
            key={i}
            style={{
              background: '#dbeafe',
              color: '#1d4ed8',
              borderRadius: 4,
              padding: '0 4px',
              fontWeight: 600,
            }}
          >
            {p}
          </mark>
        ) : (
          <React.Fragment key={i}>{p}</React.Fragment>
        )
      )}
    </>
  );
}

interface Props {
  campaignIds: string[];
  onChanged?: () => void | Promise<void>;
}

/**
 * Khối hiển thị đồng bộ Chi tiết Chiến dịch Zalo ngay trong trang Quản lý Dự án:
 * tiến độ, 4 KPI, nội dung tin nhắn đã chốt gửi đi (tách từng tin), tài khoản gửi, nhật ký gửi & nút thao tác nhanh.
 */
export function ZaloCampaignProjectPanel({ campaignIds, onChanged }: Props) {
  const { showToast } = useToast();
  const [selectedId, setSelectedId] = useState<string>(campaignIds[0] || '');
  const [camp, setCamp] = useState<ZaloCampaignDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [logFilter, setLogFilter] = useState<'all' | 'queued' | 'success' | 'error' | 'replied'>('all');
  const [editOpen, setEditOpen] = useState(false);

  const idsKey = campaignIds.join(',');
  useEffect(() => {
    if (!campaignIds.includes(selectedId)) {
      setSelectedId(campaignIds[0] || '');
    }
  }, [idsKey, selectedId, campaignIds]);

  const loadCampaign = useCallback(async () => {
    if (!selectedId) {
      setCamp(null);
      setLoading(false);
      return;
    }
    try {
      const data = await api.zaloGetCampaign(selectedId);
      setCamp(data);
    } catch {
      setCamp(null);
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  useEffect(() => {
    setLoading(true);
    void loadCampaign();
  }, [loadCampaign]);

  useRealtime(['zalo_campaigns', 'zalo_accounts', 'zalo_inbox'], loadCampaign);

  const handleTogglePause = async () => {
    if (!camp) return;
    setBusy(true);
    try {
      if (camp.status === 'running') {
        await api.zaloPauseCampaign(camp.id);
        showToast(`Đã tạm dừng ${camp.code}.`);
      } else {
        await api.zaloResumeCampaign(camp.id);
        showToast(`Đã tiếp tục chạy ${camp.code}.`);
      }
      await loadCampaign();
      await onChanged?.();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không đổi được trạng thái chiến dịch.');
    } finally {
      setBusy(false);
    }
  };

  const logs = camp?.logs || [];
  const allRecipients = useMemo(() => buildUnifiedRecipients(camp), [camp]);
  const queuedRecipients = useMemo(() => allRecipients.filter((r) => r.state === 'queued'), [allRecipients]);
  const okRecipients = useMemo(() => allRecipients.filter((r) => r.state === 'success'), [allRecipients]);
  const errRecipients = useMemo(() => allRecipients.filter((r) => r.state === 'error'), [allRecipients]);
  const repliedRecipients = useMemo(() => allRecipients.filter((r) => r.hasReplied), [allRecipients]);
  const filteredRecipients = useMemo(() => {
    if (logFilter === 'queued') return queuedRecipients;
    if (logFilter === 'success') return okRecipients;
    if (logFilter === 'error') return errRecipients;
    if (logFilter === 'replied') return repliedRecipients;
    return allRecipients;
  }, [allRecipients, queuedRecipients, okRecipients, errRecipients, repliedRecipients, logFilter]);

  if (campaignIds.length === 0) return null;
  if (loading && !camp) {
    return (
      <section className="card" style={{ marginBottom: 16 }}>
        <div className="muted small">Đang tải thông tin chiến dịch Zalo của dự án...</div>
      </section>
    );
  }
  if (!camp) return null;

  const st = ZALO_CAMPAIGN_STATUS_META[camp.status] || { label: camp.status, badge: '' };
  const total = Math.max(0, camp.target_count || 0);
  const processed = Math.max(0, camp.sent_count || 0);
  const success = Math.max(0, camp.success_count || 0);
  const errors = Math.max(0, camp.error_count || 0);
  const remaining = Math.max(0, total - processed);
  const pct = total > 0 ? Math.round((processed / total) * 100) : 0;
  const repliedCount = Math.max(camp.reply_count || 0, logs.filter((l) => l.has_replied).length);
  const msgParts = splitZaloMessageParts(camp.message_content);

  return (
    <>
      <section className="card" style={{ marginBottom: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
        {/* Header đồng bộ */}
        <div className="between wrap" style={{ gap: 10, alignItems: 'center' }}>
          <div className="zcp-head-info">
            <div className="zcp-title-row">
              <div className="zcp-title-left">
                <span className="tasks-code-chip">{camp.code}</span>
                <h2 className="zcp-title">{camp.title}</h2>
              </div>
              <span className={`badge ${st.badge} zcp-status-badge`}>{st.label}</span>
              <span className="tiny muted pd-label-pc">{ZALO_TASK_TYPE_LABELS[camp.task_type] || camp.task_type}</span>
            </div>
            <div className="zcp-meta-row tiny muted">
              <span className="pd-label-mb" style={{ fontWeight: 600, color: 'var(--ink)' }}>
                {ZALO_TASK_TYPE_LABELS[camp.task_type] || camp.task_type}
              </span>
              <span className="row" style={{ gap: 4 }}>
                <CalendarClock style={{ width: 13, height: 13 }} /> {camp.start_time}–{camp.end_time}
              </span>
              <span className="row" style={{ gap: 4 }}>
                <Hourglass style={{ width: 13, height: 13 }} /> {camp.min_delay_sec}–{camp.max_delay_sec}s
              </span>
              <span className="row" style={{ gap: 4 }}>
                <Gauge style={{ width: 13, height: 13 }} /> {camp.daily_limit}/ngày
              </span>
              {camp.target_source && (
                <span className="row zcp-meta-src" style={{ gap: 4 }}>
                  <Users style={{ width: 13, height: 13, flexShrink: 0 }} />
                  <span className="truncate">{camp.target_source}</span>
                </span>
              )}
            </div>
          </div>

          <div className="zcp-head-actions">
            {campaignIds.length > 1 && (
              <select
                className="field zcp-camp-select"
                value={selectedId}
                onChange={(e) => setSelectedId(e.target.value)}
              >
                {campaignIds.map((cid, idx) => (
                  <option key={cid} value={cid}>
                    Chiến dịch #{idx + 1}
                  </option>
                ))}
              </select>
            )}
            {camp.status === 'running' && (
              <button type="button" className="btn zcp-act-btn" disabled={busy} onClick={handleTogglePause}>
                <Pause className="icon" />
                <span className="pd-label-pc">Tạm dừng</span>
                <span className="pd-label-mb">Dừng</span>
              </button>
            )}
            {camp.status === 'paused' && (
              <button type="button" className="btn primary zcp-act-btn" disabled={busy} onClick={handleTogglePause}>
                <Play className="icon" />
                <span className="pd-label-pc">Chạy tiếp</span>
                <span className="pd-label-mb">Chạy tiếp</span>
              </button>
            )}
            <button type="button" className="btn zcp-act-btn" onClick={() => setEditOpen(true)}>
              <Pencil className="icon" />
              <span className="pd-label-pc">Sửa nội dung</span>
              <span className="pd-label-mb">Sửa</span>
            </button>
            <Link to={`/zalo/campaigns/${camp.id}`} className="btn primary zcp-act-btn zcp-act-open">
              <span className="pd-label-pc">Mở trang chiến dịch</span>
              <span className="pd-label-mb">Chi tiết</span>
              <ArrowUpRight className="icon" />
            </Link>
          </div>
        </div>

        {/* Thanh tiến độ + 4 KPI đồng bộ */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="zcp-prog-meta tiny">
            <span>
              Tiến độ: <b>{pct}%</b> ({processed}/{total})
            </span>
            <span className="muted">
              OK <b style={{ color: '#16a34a' }}>{success}</b> · Lỗi{' '}
              <b style={{ color: errors > 0 ? '#dc2626' : 'inherit' }}>{errors}</b> · Chờ <b>{remaining}</b>
            </span>
          </div>
          <div
            style={{
              height: 8,
              borderRadius: 999,
              background: '#e2e8f0',
              overflow: 'hidden',
              display: 'flex',
            }}
          >
            <div style={{ width: total > 0 ? `${(success / total) * 100}%` : '0%', background: '#22c55e' }} />
            <div style={{ width: total > 0 ? `${(errors / total) * 100}%` : '0%', background: '#ef4444' }} />
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
              gap: 10,
              marginTop: 4,
            }}
          >
            <div
              onClick={() => setLogFilter('all')}
              style={{
                border: `1px solid ${logFilter === 'all' ? '#2563eb' : '#e2e8f0'}`,
                borderRadius: 10,
                padding: '10px 12px',
                cursor: 'pointer',
                background: logFilter === 'all' ? '#eff6ff' : '#fff',
              }}
            >
              <div className="tiny muted row" style={{ gap: 5 }}>
                <ListChecks style={{ width: 13, height: 13, color: '#2563eb' }} /> Đã xử lý
              </div>
              <div style={{ fontSize: 20, fontWeight: 700, marginTop: 2 }}>{processed}</div>
              <div className="tiny muted">trên {total} người</div>
            </div>

            <div
              onClick={() => setLogFilter('success')}
              style={{
                border: `1px solid ${logFilter === 'success' ? '#16a34a' : '#e2e8f0'}`,
                borderRadius: 10,
                padding: '10px 12px',
                cursor: 'pointer',
                background: logFilter === 'success' ? '#f0fdf4' : '#fff',
              }}
            >
              <div className="tiny muted row" style={{ gap: 5 }}>
                <CheckCircle2 style={{ width: 13, height: 13, color: '#16a34a' }} /> Thành công
              </div>
              <div style={{ fontSize: 20, fontWeight: 700, marginTop: 2, color: '#15803d' }}>{success}</div>
              <div className="tiny muted">{processed > 0 ? `${Math.round((success / processed) * 100)}%` : '0%'}</div>
            </div>

            <div
              onClick={() => setLogFilter('error')}
              style={{
                border: `1px solid ${logFilter === 'error' ? '#dc2626' : '#e2e8f0'}`,
                borderRadius: 10,
                padding: '10px 12px',
                cursor: 'pointer',
                background: logFilter === 'error' ? '#fef2f2' : '#fff',
              }}
            >
              <div className="tiny muted row" style={{ gap: 5 }}>
                <AlertCircle style={{ width: 13, height: 13, color: '#dc2626' }} /> Lỗi
              </div>
              <div style={{ fontSize: 20, fontWeight: 700, marginTop: 2, color: errors > 0 ? '#dc2626' : '#0f172a' }}>
                {errors}
              </div>
              <div className="tiny muted">{processed > 0 ? `${Math.round((errors / processed) * 100)}%` : '0%'}</div>
            </div>

            <div
              onClick={() => setLogFilter('replied')}
              style={{
                border: `1px solid ${logFilter === 'replied' ? '#7c3aed' : '#e2e8f0'}`,
                borderRadius: 10,
                padding: '10px 12px',
                cursor: 'pointer',
                background: logFilter === 'replied' ? '#f5f3ff' : '#fff',
              }}
            >
              <div className="tiny muted row" style={{ gap: 5 }}>
                <MessageCircle style={{ width: 13, height: 13, color: '#7c3aed' }} /> Khách phản hồi
              </div>
              <div style={{ fontSize: 20, fontWeight: 700, marginTop: 2, color: '#6d28d9' }}>{repliedCount}</div>
              <div className="tiny muted">lượt trả lời</div>
            </div>
          </div>
        </div>

        {/* Nội dung đã chốt gửi đi + Tài khoản gửi */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
            gap: 14,
          }}
        >
          <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: 12, background: '#f8fafc' }}>
            <div className="between" style={{ marginBottom: 8 }}>
              <span className="small strong">Nội dung tin nhắn đã chốt gửi đi</span>
              <span className="tiny muted">
                {msgParts.length > 1 ? `Tách ${msgParts.length} tin ngắn (cách 2–5s)` : '1 tin nhắn'}
              </span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {(msgParts.length > 0 ? msgParts : [camp.message_content]).map((part, idx) => (
                <div
                  key={idx}
                  style={{
                    background: '#e0efff',
                    borderRadius: 10,
                    padding: '8px 11px',
                    fontSize: 13,
                    lineHeight: 1.5,
                    whiteSpace: 'pre-wrap',
                    color: '#0f172a',
                  }}
                >
                  {msgParts.length > 1 && (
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
                  )}
                  <HighlightVars text={part} />
                </div>
              ))}
            </div>
            {camp.media && camp.media.length > 0 && (
              <div style={{ marginTop: 10 }}>
                <div className="tiny muted" style={{ marginBottom: 4 }}>
                  Ảnh / video gửi kèm ({camp.media.length})
                </div>
                <ZaloMediaPicker value={camp.media} onChange={() => undefined} disabled />
              </div>
            )}
            {camp.variant_content && (
              <div style={{ marginTop: 10 }}>
                <div className="tiny muted" style={{ marginBottom: 4 }}>
                  Mẫu thay thế (gửi xen kẽ)
                </div>
                <div
                  style={{
                    background: '#fff',
                    border: '1px dashed #cbd5e1',
                    borderRadius: 8,
                    padding: '7px 10px',
                    fontSize: 12.5,
                    whiteSpace: 'pre-wrap',
                  }}
                >
                  <HighlightVars text={camp.variant_content} />
                </div>
              </div>
            )}
          </div>

          <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: 12, background: '#fff' }}>
            <div className="between" style={{ marginBottom: 8 }}>
              <span className="small strong">Tài khoản gửi ({camp.by_account?.length || 0})</span>
              <span className="tiny muted pd-label-pc">Cập nhật realtime</span>
            </div>
            {(!camp.by_account || camp.by_account.length === 0) ? (
              <div className="tiny muted">Chưa gắn tài khoản Zalo.</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {camp.by_account.map((row) => (
                  <div
                    key={row.account_id}
                    style={{
                      border: '1px solid #e2e8f0',
                      borderRadius: 8,
                      padding: '8px 10px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                    }}
                  >
                    <div className="between">
                      <span className="small strong">{row.name}</span>
                      <span className={`badge ${row.status === 'active' ? 'green' : row.status === 'restricted' ? 'red' : 'gray'}`}>
                        {row.status === 'active' ? 'Đang hoạt động' : row.status === 'restricted' ? 'Bị hạn chế' : 'Ngoại tuyến'}
                      </span>
                    </div>
                    <div className="between tiny muted">
                      <span>
                        Đã xử lý <b>{row.processed}</b> · Thành công <b style={{ color: '#16a34a' }}>{row.success}</b> · Lỗi <b>{row.error}</b>
                      </span>
                      <span>
                        Hạn mức: <b>{row.sent_today}/{row.daily_limit}</b>
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Danh sách người nhận (Trước · Trong · Sau gửi) */}
            <div className="line" style={{ margin: '10px 0' }} />
            <div className="between" style={{ marginBottom: 8, gap: 6 }}>
              <span className="small strong" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span>Danh sách gửi</span>
                <span className="pd-count-pill">{allRecipients.length}</span>
              </span>
              <Link to={`/zalo/campaigns/${camp.id}`} className="tiny blue" style={{ whiteSpace: 'nowrap', fontWeight: 600 }}>
                Xem đầy đủ →
              </Link>
            </div>
            <div className="zcd-filter zcd-logs-filter" role="tablist" aria-label="Lọc danh sách gửi" style={{ marginBottom: 8, width: '100%' }}>
              {(
                [
                  ['all', 'Tất cả', 'Tất cả', allRecipients.length],
                  ['queued', 'Chờ', 'Chờ', queuedRecipients.length],
                  ['success', 'OK', 'Xong', okRecipients.length],
                  ['error', 'Lỗi', 'Lỗi', errRecipients.length],
                  ['replied', 'Phản hồi', 'Trả lời', repliedRecipients.length],
                ] as const
              ).map(([k, lblPc, lblMb, cnt]) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={logFilter === k}
                  className={logFilter === k ? 'active' : ''}
                  onClick={() => setLogFilter(k)}
                >
                  <span className="zcd-flt-pc">
                    {lblPc} ({cnt})
                  </span>
                  <span className="zcd-flt-mb">
                    <b>{cnt}</b>
                    <span>{lblMb}</span>
                  </span>
                </button>
              ))}
            </div>
            {filteredRecipients.length === 0 ? (
              <div className="tiny muted">Chưa có người nhận nào theo bộ lọc này.</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 220, overflowY: 'auto' }}>
                {filteredRecipients.slice(0, 10).map((item) => {
                  const lg = item.log;
                  return (
                    <div
                      key={item.key}
                      style={{
                        border: '1px solid #f1f5f9',
                        background: '#f8fafc',
                        borderRadius: 8,
                        padding: '6px 9px',
                        fontSize: 12,
                      }}
                    >
                      <div className="between" style={{ gap: 6 }}>
                        <span className="strong">
                          <span className="tiny muted" style={{ marginRight: 5 }}>
                            #{item.order}
                          </span>
                          {item.name}
                        </span>
                        <span
                          className={`badge ${
                            item.state === 'success'
                              ? 'green'
                              : item.state === 'queued'
                                ? 'gray'
                                : item.state === 'pending'
                                  ? 'orange'
                                  : 'red'
                          }`}
                        >
                          {item.state === 'success'
                            ? 'Thành công'
                            : item.state === 'queued'
                              ? 'Chờ gửi'
                              : item.state === 'pending'
                                ? 'Chờ duyệt'
                                : 'Lỗi'}
                        </span>
                      </div>
                      <div
                        className="tiny muted truncate"
                        style={{ marginTop: 3 }}
                        title={[item.phone || item.uid, item.basis].filter(Boolean).join(' · ')}
                      >
                        {(() => {
                          const cleanBasis = (item.basis || '')
                            .replace(/Bạn bè Zalo đã đồng bộ\s*\(Bạn bè\)/gi, 'Bạn bè Zalo')
                            .trim();
                          const contact = item.phone || (cleanBasis ? '' : 'Bạn bè Zalo');
                          return [contact, cleanBasis].filter(Boolean).join(' · ') || 'Zalo';
                        })()}
                      </div>
                      {lg?.message_content && (
                        <div className="tiny muted" style={{ marginTop: 2, whiteSpace: 'pre-wrap' }}>
                          {lg.message_content.length > 120 ? `${lg.message_content.slice(0, 120)}…` : lg.message_content}
                        </div>
                      )}
                      {lg?.error_msg && item.state === 'error' && (
                        <div className="tiny" style={{ color: '#dc2626', marginTop: 2 }}>
                          {lg.error_msg}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </section>

      <ZaloCampaignEditDialog
        campaign={editOpen ? camp : null}
        onClose={() => setEditOpen(false)}
        onSaved={async () => {
          await loadCampaign();
          await onChanged?.();
        }}
      />
    </>
  );
}
