import { useCallback, useEffect, useState } from 'react';
import {
  AlertOctagon,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/context/ToastContext';
import type {
  ExecutionChannel,
  ExecutionIncidentDetail,
  ExecutionIncidentRecord,
  ExecutionIncidentStatus,
  ExecutionIncidentSummary,
  ReconciliationEvidenceType,
} from '@/types';

const STATUS_LABELS: Record<ExecutionIncidentStatus, { label: string; cls: string }> = {
  open: { label: 'Chờ đối soát', cls: 'badge red' },
  reconciled_not_sent: { label: 'Xác nhận chưa gửi', cls: 'badge amber' },
  retry_approved: { label: 'Đã cấp phép chạy lại', cls: 'badge' },
  reconciled_sent: { label: 'Đã xác nhận đã gửi', cls: 'badge green' },
  resolved: { label: 'Đã xử lý', cls: 'badge green' },
  cancelled: { label: 'Đã hủy', cls: 'badge' },
};

const CHANNEL_LABELS: Record<ExecutionChannel, string> = {
  email: 'Email',
  zalo: 'Zalo',
  facebook: 'Facebook',
  youtube: 'YouTube',
  tiktok: 'TikTok',
  browser: 'Browser Worker',
};

const STATE_LABELS: Record<string, string> = {
  not_executed: 'Chưa thực thi',
  executing: 'Đang thực thi',
  succeeded: 'Thành công',
  failed_no_side_effect: 'Thất bại (chưa gửi)',
  unknown_result: 'Chưa xác định kết quả',
  pending_reconciliation: 'Chờ đối soát',
};

function fmtTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  return d.toLocaleString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
  });
}

export function ExecutionIncidentsPanel() {
  const { showToast } = useToast();
  const [incidents, setIncidents] = useState<ExecutionIncidentRecord[]>([]);
  const [summary, setSummary] = useState<ExecutionIncidentSummary>({
    total: 0,
    open: 0,
    reconciled_not_sent: 0,
    retry_approved: 0,
    reconciled_sent: 0,
    cancelled: 0,
  });
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [channelFilter, setChannelFilter] = useState<string>('all');
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [detailById, setDetailById] = useState<Record<string, ExecutionIncidentDetail>>({});
  const [detailLoadingId, setDetailLoadingId] = useState<string | null>(null);
  const [noteById, setNoteById] = useState<Record<string, string>>({});
  const [evidenceTypeById, setEvidenceTypeById] = useState<Record<string, ReconciliationEvidenceType>>({});
  const [providerRefById, setProviderRefById] = useState<Record<string, string>>({});
  const [externalIdById, setExternalIdById] = useState<Record<string, string>>({});
  const [resultUrlById, setResultUrlById] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listExecutionIncidents({
        status: statusFilter,
        channel: channelFilter,
        limit: 100,
      });
      setIncidents(res.incidents || []);
      if (res.summary) setSummary(res.summary);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải danh sách sự cố thực thi.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, channelFilter, showToast]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const loadDetail = useCallback(
    async (id: string) => {
      setDetailLoadingId(id);
      try {
        const d = await api.getExecutionIncidentDetail(id);
        setDetailById((prev) => ({ ...prev, [id]: d }));
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Không thể tải chi tiết đối soát sự cố.');
      } finally {
        setDetailLoadingId(null);
      }
    },
    [showToast]
  );

  const toggleExpand = (id: string) => {
    if (expandedId === id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(id);
    void loadDetail(id);
  };

  const handleReconcile = async (
    inc: ExecutionIncidentRecord,
    decision: 'confirmed_sent' | 'confirmed_not_sent' | 'cancel'
  ) => {
    const note = (noteById[inc.id] || '').trim();
    if (!note) {
      showToast('Vui lòng nhập ghi chú xác minh trước khi đối soát sự cố.');
      return;
    }
    const evType: ReconciliationEvidenceType = evidenceTypeById[inc.id] || 'provider_dashboard_check';
    const providerRef = (providerRefById[inc.id] || '').trim();
    if (decision !== 'cancel' && providerRef.length < 3) {
      showToast('Vui lòng nhập mã tham chiếu / bằng chứng kiểm tra từ nhà cung cấp (>= 3 ký tự).');
      return;
    }
    setBusyId(inc.id);
    try {
      await api.reconcileExecutionIncident(inc.id, {
        decision,
        note,
        ...(decision !== 'cancel'
          ? {
              evidence: {
                evidence_type: evType,
                provider_check_ref: providerRef,
                checked_at: new Date().toISOString(),
                summary: note,
              },
            }
          : {}),
        external_id: (externalIdById[inc.id] || '').trim() || undefined,
        result_url: (resultUrlById[inc.id] || '').trim() || undefined,
      });
      showToast(
        decision === 'confirmed_sent'
          ? 'Đã xác nhận gửi thành công và đóng sự cố (không gửi lại).'
          : decision === 'confirmed_not_sent'
            ? 'Đã xác nhận chưa gửi thành công có bằng chứng — có thể xem xét cấp phép thực thi lại.'
            : 'Đã hủy sự cố vĩnh viễn.'
      );
      await Promise.all([loadList(), loadDetail(inc.id)]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Đối soát sự cố thất bại.');
    } finally {
      setBusyId(null);
    }
  };

  const handleAuthorizeRetry = async (inc: ExecutionIncidentRecord) => {
    setBusyId(inc.id);
    try {
      await api.authorizeExecutionIncidentRetry(
        inc.id,
        (noteById[inc.id] || '').trim() || undefined
      );
      showToast('Đã cấp quyền thực thi lại 1 lượt (single-use grant) và ghi nhận audit log.');
      await Promise.all([loadList(), loadDetail(inc.id)]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể cấp phép thực thi lại.');
    } finally {
      setBusyId(null);
    }
  };

  const handleExecuteRetry = async (inc: ExecutionIncidentRecord) => {
    setBusyId(inc.id);
    try {
      const res = await api.executeAuthorizedIncidentRetry(
        inc.id,
        (noteById[inc.id] || '').trim() || undefined
      );
      showToast(`Đã thực thi lại thành công ở lượt #${res.attempt_no} (trạng thái: ${res.status}).`);
      await Promise.all([loadList(), loadDetail(inc.id)]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Thực thi lại thất bại.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="st-panel">
      <header className="st-panel-head" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div>
          <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <ShieldAlert style={{ width: 17, height: 17, color: '#dc2626' }} />
            <span>Quản lý sự cố thực thi &amp; Đối soát</span>
          </h2>
          <p className="tiny muted">
            Các lượt gửi/đăng chưa xác định kết quả (timeout, rớt mạng, mất kết nối Worker) đều bị khóa
            không tự gửi lại cho đến khi Giám đốc đối soát và cấp phép.
          </p>
        </div>
        <div className="row wrap" style={{ gap: 6, alignItems: 'center' }}>
          {summary.open > 0 && <span className="badge red">{summary.open} chờ đối soát</span>}
          {summary.reconciled_not_sent > 0 && (
            <span className="badge amber">{summary.reconciled_not_sent} chưa gửi</span>
          )}
          <span className="badge">{summary.total} sự cố</span>
          <button type="button" className="btn" onClick={() => void loadList()} disabled={loading}>
            <RefreshCw className={`icon ${loading ? 'spin' : ''}`} />
            <span>Làm mới</span>
          </button>
        </div>
      </header>

      <div className="st-panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {/* Filter bar */}
        <div className="row wrap" style={{ gap: 8, justifyContent: 'space-between' }}>
          <div className="row wrap" style={{ gap: 6 }}>
            {[
              { id: 'all', label: `Tất cả (${summary.total})` },
              { id: 'open', label: `Chờ đối soát (${summary.open})` },
              { id: 'reconciled_not_sent', label: `Chưa gửi (${summary.reconciled_not_sent})` },
              { id: 'retry_approved', label: `Đã cấp phép chạy lại (${summary.retry_approved})` },
              { id: 'reconciled_sent', label: `Đã gửi (${summary.reconciled_sent})` },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={statusFilter === tab.id ? 'btn sm primary' : 'btn sm'}
                onClick={() => setStatusFilter(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <select
            className="field"
            aria-label="Lọc theo kênh thực thi"
            style={{ width: 'auto', minWidth: 150, height: 32, padding: '4px 10px' }}
            value={channelFilter}
            onChange={(e) => setChannelFilter(e.target.value)}
          >
            <option value="all">Tất cả kênh</option>
            <option value="email">Email</option>
            <option value="zalo">Zalo</option>
            <option value="facebook">Facebook</option>
            <option value="youtube">YouTube</option>
            <option value="tiktok">TikTok</option>
            <option value="browser">Browser Worker</option>
          </select>
        </div>

        {/* Incident list */}
        {loading && incidents.length === 0 ? (
          <div className="empty" style={{ padding: 24 }}>
            Đang tải danh sách sự cố thực thi...
          </div>
        ) : incidents.length === 0 ? (
          <div className="empty" style={{ padding: 24 }}>
            <CheckCircle2 style={{ width: 20, height: 20, color: '#16a34a', marginBottom: 4 }} />
            <div>Không có sự cố thực thi nào trong bộ lọc hiện tại.</div>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {incidents.map((inc) => {
              const isExpanded = expandedId === inc.id;
              const detail = detailById[inc.id];
              const stMeta = STATUS_LABELS[inc.incident_status] || {
                label: inc.incident_status,
                cls: 'badge',
              };
              const isBusy = busyId === inc.id;
              const canReconcile = inc.incident_status === 'open';
              const canAuthorizeRetry = inc.incident_status === 'reconciled_not_sent';
              const canExecuteRetry = inc.incident_status === 'retry_approved';

              return (
                <div
                  key={inc.id}
                  className="card"
                  style={{
                    padding: 12,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    borderColor:
                      inc.incident_status === 'open'
                        ? 'rgba(220,38,38,0.32)'
                        : inc.incident_status === 'reconciled_not_sent'
                          ? 'rgba(217,119,6,0.3)'
                          : undefined,
                  }}
                >
                  <button
                    type="button"
                    onClick={() => toggleExpand(inc.id)}
                    style={{
                      background: 'transparent',
                      border: 0,
                      padding: 0,
                      textAlign: 'left',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'flex-start',
                      justifyContent: 'space-between',
                      gap: 10,
                      flexWrap: 'wrap',
                      width: '100%',
                      color: 'inherit',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, minWidth: 0, flex: '1 1 280px' }}>
                      {isExpanded ? (
                        <ChevronDown style={{ width: 15, height: 15, marginTop: 2, flexShrink: 0 }} />
                      ) : (
                        <ChevronRight style={{ width: 15, height: 15, marginTop: 2, flexShrink: 0 }} />
                      )}
                      <AlertOctagon
                        style={{
                          width: 16,
                          height: 16,
                          marginTop: 2,
                          flexShrink: 0,
                          color: inc.incident_status === 'open' ? '#dc2626' : '#64748b',
                        }}
                      />
                      <div style={{ minWidth: 0 }}>
                        <div className="row wrap" style={{ gap: 6, alignItems: 'center' }}>
                          <strong style={{ fontSize: 13.5 }}>
                            {CHANNEL_LABELS[inc.channel] || inc.channel} · {inc.action}
                          </strong>
                          <span className="badge">{inc.reason_code || 'UNKNOWN'}</span>
                          <span className="tiny muted">Lượt #{inc.attempt_no}</span>
                        </div>
                        <div className="tiny muted" style={{ marginTop: 3, lineHeight: 1.45 }}>
                          {inc.summary}
                        </div>
                        <div className="tiny muted" style={{ marginTop: 4, display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                          <span>Trạng thái gửi: <b>{STATE_LABELS[inc.execution_state] || inc.execution_state}</b></span>
                          {inc.task_id && <span>Phiếu: <code>{inc.task_id.slice(0, 8)}</code></span>}
                          {inc.target_id && <span>Đích: <code>{inc.target_id}</code></span>}
                          <span className="row" style={{ gap: 3 }}>
                            <Clock style={{ width: 11, height: 11 }} />
                            {fmtTime(inc.created_at)}
                          </span>
                        </div>
                      </div>
                    </div>
                    <span className={stMeta.cls} style={{ flexShrink: 0 }}>
                      {stMeta.label}
                    </span>
                  </button>

                  {isExpanded && (
                    <div
                      style={{
                        marginTop: 4,
                        paddingTop: 10,
                        borderTop: '1px solid var(--border)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 10,
                      }}
                    >
                      {detailLoadingId === inc.id && !detail ? (
                        <div className="tiny muted">Đang tải bằng chứng và lịch sử đối soát...</div>
                      ) : (
                        <>
                          {/* Metadata & Evidence */}
                          <div
                            style={{
                              display: 'grid',
                              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                              gap: 8,
                              fontSize: 12,
                              background: 'var(--bg-subtle, rgba(15,23,42,0.03))',
                              padding: 10,
                              borderRadius: 8,
                            }}
                          >
                            <div>
                              <span className="muted">Idempotency Key:</span>{' '}
                              <code style={{ wordBreak: 'break-all' }}>{inc.idempotency_key || '—'}</code>
                            </div>
                            <div>
                              <span className="muted">Tài khoản gửi:</span>{' '}
                              <code>{inc.sender_account_id || '—'}</code>
                            </div>
                            <div>
                              <span className="muted">Mã phê duyệt:</span>{' '}
                              <code>{inc.approval_id || '—'}</code>
                            </div>
                            <div>
                              <span className="muted">Đối tượng:</span>{' '}
                              <code>{inc.entity_type ? `${inc.entity_type}:${inc.entity_id}` : '—'}</code>
                            </div>
                            {detail?.idempotency_record && (
                              <>
                                <div>
                                  <span className="muted">External ID:</span>{' '}
                                  <code>{detail.idempotency_record.external_id || 'Chưa có'}</code>
                                </div>
                                <div>
                                  <span className="muted">Đã trừ hạn mức:</span>{' '}
                                  <b>{detail.idempotency_record.quota_charged ? 'Có' : 'Chưa / Đã hoàn'}</b>
                                </div>
                              </>
                            )}
                          </div>

                          {Object.keys(inc.evidence_json || {}).length > 0 && (
                            <div>
                              <div className="tiny" style={{ fontWeight: 600, marginBottom: 4 }}>
                                Bằng chứng kỹ thuật
                              </div>
                              <pre
                                style={{
                                  margin: 0,
                                  padding: 8,
                                  borderRadius: 6,
                                  fontSize: 11.5,
                                  overflowX: 'auto',
                                  background: 'rgba(15,23,42,0.04)',
                                }}
                              >
                                {JSON.stringify(inc.evidence_json, null, 2)}
                              </pre>
                            </div>
                          )}

                          {/* Director Reconciliation & Retry Controls */}
                          {(canReconcile || canAuthorizeRetry || canExecuteRetry) && (
                            <div
                              style={{
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 8,
                                padding: 10,
                                borderRadius: 8,
                                border: '1px solid var(--border)',
                              }}
                            >
                              <div className="tiny" style={{ fontWeight: 600 }}>
                                {canReconcile
                                  ? 'Bước 1: Đối soát có bằng chứng nhà cung cấp (Bắt buộc trước khi cấp quyền chạy lại)'
                                  : canAuthorizeRetry
                                    ? 'Bước 2: Cấp quyền thực thi lại 1 lượt (Kiểm tra Snapshot sống, Policy, Phê duyệt, Tạm dừng & Dừng khẩn cấp)'
                                    : 'Bước 3: Thực thi lại có kiểm soát phía máy chủ (Single-use Server Grant)'}
                              </div>
                              <input
                                className="field"
                                placeholder="Nhập ghi chú đối soát / lý do cấp phép (bắt buộc)..."
                                value={noteById[inc.id] || ''}
                                onChange={(e) =>
                                  setNoteById((prev) => ({ ...prev, [inc.id]: e.target.value }))
                                }
                              />
                              {canReconcile && (
                                <div className="row wrap" style={{ gap: 8 }}>
                                  <select
                                    className="field"
                                    style={{ flex: '1 1 200px' }}
                                    value={evidenceTypeById[inc.id] || 'provider_dashboard_check'}
                                    onChange={(e) =>
                                      setEvidenceTypeById((prev) => ({
                                        ...prev,
                                        [inc.id]: e.target.value as ReconciliationEvidenceType,
                                      }))
                                    }
                                  >
                                    <option value="provider_dashboard_check">Kiểm tra trực tiếp trang/kênh (Dashboard)</option>
                                    <option value="provider_delivery_log">Nhật ký gửi của nhà cung cấp (Delivery Log)</option>
                                    <option value="provider_message_id">Mã tin/bài từ nhà cung cấp (Message/Post ID)</option>
                                    <option value="provider_api_404">API nhà cung cấp xác nhận không tồn tại (404)</option>
                                    <option value="provider_status_query">Truy vấn trạng thái từ nhà cung cấp</option>
                                    <option value="smtp_dsn_bounce">Phản hồi SMTP DSN / Bounce</option>
                                    <option value="browser_page_audit">Kiểm tra lịch sử đăng trên nhóm/Fanpage</option>
                                  </select>
                                  <input
                                    className="field"
                                    style={{ flex: '1 1 220px' }}
                                    placeholder="Mã tham chiếu/log xác minh nhà cung cấp (bắt buộc)..."
                                    value={providerRefById[inc.id] || ''}
                                    onChange={(e) =>
                                      setProviderRefById((prev) => ({
                                        ...prev,
                                        [inc.id]: e.target.value,
                                      }))
                                    }
                                  />
                                  <input
                                    className="field"
                                    style={{ flex: '1 1 180px' }}
                                    placeholder="External ID (nếu đã gửi)"
                                    value={externalIdById[inc.id] || ''}
                                    onChange={(e) =>
                                      setExternalIdById((prev) => ({
                                        ...prev,
                                        [inc.id]: e.target.value,
                                      }))
                                    }
                                  />
                                  <input
                                    className="field"
                                    style={{ flex: '1 1 220px' }}
                                    placeholder="Link bài viết / bằng chứng (tuỳ chọn)"
                                    value={resultUrlById[inc.id] || ''}
                                    onChange={(e) =>
                                      setResultUrlById((prev) => ({
                                        ...prev,
                                        [inc.id]: e.target.value,
                                      }))
                                    }
                                  />
                                </div>
                              )}
                              <div className="row wrap" style={{ gap: 8 }}>
                                {canReconcile && (
                                  <>
                                    <button
                                      type="button"
                                      className="btn sm"
                                      disabled={isBusy}
                                      onClick={() => void handleReconcile(inc, 'confirmed_sent')}
                                    >
                                      <CheckCircle2 style={{ width: 14, height: 14, color: '#16a34a' }} />
                                      <span>Xác nhận đã gửi</span>
                                    </button>
                                    <button
                                      type="button"
                                      className="btn sm primary"
                                      disabled={isBusy}
                                      onClick={() => void handleReconcile(inc, 'confirmed_not_sent')}
                                    >
                                      <AlertOctagon style={{ width: 14, height: 14 }} />
                                      <span>Xác nhận chưa gửi</span>
                                    </button>
                                    <button
                                      type="button"
                                      className="btn sm"
                                      disabled={isBusy}
                                      onClick={() => void handleReconcile(inc, 'cancel')}
                                    >
                                      <XCircle style={{ width: 14, height: 14, color: '#dc2626' }} />
                                      <span>Hủy sự cố</span>
                                    </button>
                                  </>
                                )}
                                {canAuthorizeRetry && (
                                  <button
                                    type="button"
                                    className="btn sm primary"
                                    disabled={isBusy}
                                    onClick={() => void handleAuthorizeRetry(inc)}
                                  >
                                    <RotateCcw style={{ width: 14, height: 14 }} />
                                    <span>Cấp quyền thực thi lại (1 lượt)</span>
                                  </button>
                                )}
                                {canExecuteRetry && (
                                  <button
                                    type="button"
                                    className="btn sm primary"
                                    disabled={isBusy}
                                    onClick={() => void handleExecuteRetry(inc)}
                                  >
                                    <RotateCcw style={{ width: 14, height: 14 }} />
                                    <span>Thực thi lại ngay (Server-side)</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          )}

                          {/* Audit Log Timeline */}
                          {detail?.audit_logs && detail.audit_logs.length > 0 && (
                            <div>
                              <div className="tiny" style={{ fontWeight: 600, marginBottom: 4 }}>
                                Lịch sử đối soát &amp; Audit Log ({detail.audit_logs.length})
                              </div>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                {detail.audit_logs.map((log) => (
                                  <div
                                    key={log.id}
                                    className="tiny"
                                    style={{
                                      display: 'flex',
                                      justifyContent: 'space-between',
                                      gap: 8,
                                      padding: '6px 8px',
                                      borderRadius: 6,
                                      background: 'rgba(15,23,42,0.03)',
                                    }}
                                  >
                                    <div style={{ minWidth: 0 }}>
                                      <b>{log.actor_name}</b> ({log.actor_role}) ·{' '}
                                      <code>{log.action}</code>
                                      {log.previous_status ? ` (${log.previous_status} → ${log.next_status})` : ''}
                                      <div className="muted">{log.note}</div>
                                    </div>
                                    <span className="muted" style={{ flexShrink: 0 }}>
                                      {fmtTime(log.created_at)}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
