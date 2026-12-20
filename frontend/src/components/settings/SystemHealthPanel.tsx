import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Play,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/context/ToastContext';
import type { FullHealthReport, TestRunRecord } from '@/types';
import { ExecutionIncidentsPanel } from './ExecutionIncidentsPanel';

function fmtTime(iso: string | null | undefined): string {
  if (!iso) return 'Chưa có';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  return d.toLocaleString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
  });
}

function triggerLabel(trigger: TestRunRecord['trigger_type']): string {
  if (trigger === 'scheduled') return 'Tự động 07:00';
  if (trigger === 'ci') return 'CI GitHub';
  return 'Chạy thủ công';
}

export function SystemHealthPanel() {
  const { showToast } = useToast();
  const [health, setHealth] = useState<FullHealthReport | null>(null);
  const [runs, setRuns] = useState<TestRunRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [h, r] = await Promise.all([api.getFullHealth(), api.listTestRuns(20)]);
      setHealth(h);
      setRuns(r);
      if (r.length > 0 && !expandedId) {
        setExpandedId(r[0].id);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải trạng thái kiểm tra hệ thống.');
    } finally {
      setLoading(false);
    }
  }, [showToast, expandedId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleRunNow = async () => {
    if (running) return;
    setRunning(true);
    try {
      const run = await api.runSystemTest();
      setRuns((prev) => [run, ...prev.filter((x) => x.id !== run.id)]);
      setExpandedId(run.id);
      const h = await api.getFullHealth();
      setHealth(h);
      showToast(
        run.failed_checks === 0
          ? `Kiểm tra hoàn tất: ${run.passed_checks}/${run.total_checks} mục đạt.`
          : `Kiểm tra xong: ${run.failed_checks} mục cần chú ý.`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Chạy kiểm tra thất bại.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Panel 1: Sức khỏe AI & Kênh kết nối */}
      <section className="st-panel">
        <header className="st-panel-head" style={{ flexWrap: 'wrap', gap: 10 }}>
          <div>
            <h2>Kiểm tra sức khỏe AI & Kênh kết nối</h2>
            <p className="tiny muted">
              Tự động kiểm tra toàn bộ hệ thống lúc 07:00 mỗi sáng (giờ VN) và gửi báo cáo về AI CEO.
              {health ? ` Cập nhật lúc ${fmtTime(health.checked_at)}.` : ''}
            </p>
          </div>
          <div className="row wrap" style={{ gap: 8 }}>
            <button
              type="button"
              className="btn"
              onClick={() => void loadAll()}
              disabled={loading || running}
            >
              <RefreshCw className={`icon ${loading ? 'spin' : ''}`} />
              <span>Làm mới</span>
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={handleRunNow}
              disabled={running}
            >
              {running ? <RefreshCw className="icon spin" /> : <Play className="icon" />}
              <span>{running ? 'Đang kiểm tra...' : 'Chạy kiểm tra ngay'}</span>
            </button>
          </div>
        </header>

        <div className="st-panel-body">
          {health?.emergency_stop && (
            <div
              className="card"
              style={{
                padding: '10px 14px',
                marginBottom: 14,
                borderColor: 'rgba(220,38,38,0.35)',
                background: 'rgba(220,38,38,0.06)',
                color: '#b91c1c',
                fontSize: 13,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <AlertTriangle style={{ width: 16, height: 16, flex: '0 0 auto' }} />
              <span>Hệ thống đang bật Chế độ dừng khẩn cấp — các kênh gửi ra ngoài (Zalo, Email, Social) đang tạm khóa.</span>
            </div>
          )}

          {loading && !health ? (
            <div className="empty" style={{ padding: 28 }}>Đang kiểm tra sức khỏe các AI...</div>
          ) : (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))',
                gap: 10,
              }}
            >
              {(health?.subsystems || []).map((sub) => {
                const isOn = sub.status === 'online';
                const isDeg = sub.status === 'degraded';
                const badgeCls = isOn ? 'badge green' : isDeg ? 'badge amber' : 'badge red';
                const badgeText = isOn ? 'Online' : isDeg ? 'Cảnh báo' : 'Offline';
                return (
                  <div
                    key={sub.key}
                    className="card"
                    style={{
                      padding: 12,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      borderColor: isOn
                        ? 'rgba(22,163,74,0.22)'
                        : isDeg
                          ? 'rgba(217,119,6,0.28)'
                          : 'rgba(220,38,38,0.22)',
                    }}
                  >
                    <div className="between" style={{ gap: 8, alignItems: 'center' }}>
                      <strong style={{ fontSize: 13.5, lineHeight: 1.3 }}>{sub.label}</strong>
                      <span className={badgeCls} style={{ flexShrink: 0 }}>
                        {badgeText}
                      </span>
                    </div>
                    <p className="tiny muted" style={{ margin: 0, lineHeight: 1.45 }}>
                      {sub.detail}
                    </p>
                    <div
                      className="between tiny muted"
                      style={{ marginTop: 'auto', paddingTop: 6, borderTop: '1px solid var(--border)', gap: 6 }}
                    >
                      <span className="row" style={{ gap: 4 }}>
                        <Clock style={{ width: 12, height: 12 }} />
                        {fmtTime(sub.last_active_at)}
                      </span>
                      {sub.fallback_target && (
                        <span
                          style={{
                            color: sub.fallback_confirmed ? '#15803d' : '#b91c1c',
                            fontWeight: 600,
                            whiteSpace: 'nowrap',
                          }}
                          title={`AI dự phòng: ${sub.fallback_target}`}
                        >
                          {sub.fallback_confirmed ? `Dự phòng: ${sub.fallback_target}` : 'Chưa có dự phòng'}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Panel 2: Quản lý sự cố thực thi & Đối soát Giám đốc (Step 08/48) */}
      <ExecutionIncidentsPanel />

      {/* Panel 3: Lịch sử các lần tự kiểm tra */}
      <section className="st-panel">
        <header className="st-panel-head">
          <div>
            <h2>Lịch sử kiểm tra hệ thống</h2>
            <p className="tiny muted">
              Tự động xóa ảnh chụp & kết quả cũ hơn 5 ngày, chỉ giữ lại lần chạy gần nhất có lỗi.
            </p>
          </div>
          <span className="badge">{runs.length} lượt</span>
        </header>

        <div className="st-panel-body">
          {runs.length === 0 ? (
            <div className="empty" style={{ padding: 28 }}>
              <Activity style={{ width: 22, height: 22, opacity: 0.5, marginBottom: 6 }} />
              <div>Chưa có lượt kiểm tra nào. Bấm <b>Chạy kiểm tra ngay</b> ở trên để kiểm tra toàn hệ thống.</div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {runs.map((run) => {
                const isExpanded = expandedId === run.id;
                const isPass = run.status === 'passed';
                const isRunning = run.status === 'running';
                return (
                  <div
                    key={run.id}
                    className="card"
                    style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}
                  >
                    <button
                      type="button"
                      onClick={() => setExpandedId(isExpanded ? null : run.id)}
                      style={{
                        background: 'transparent',
                        border: 0,
                        padding: 0,
                        textAlign: 'left',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        flexWrap: 'wrap',
                        width: '100%',
                        color: 'inherit',
                      }}
                    >
                      <div className="row" style={{ gap: 8, alignItems: 'center', minWidth: 0 }}>
                        {isExpanded ? (
                          <ChevronDown style={{ width: 15, height: 15, flexShrink: 0 }} />
                        ) : (
                          <ChevronRight style={{ width: 15, height: 15, flexShrink: 0 }} />
                        )}
                        {isPass ? (
                          <CheckCircle2 style={{ width: 16, height: 16, color: '#16a34a', flexShrink: 0 }} />
                        ) : isRunning ? (
                          <RefreshCw className="spin" style={{ width: 16, height: 16, color: '#2563eb', flexShrink: 0 }} />
                        ) : (
                          <XCircle style={{ width: 16, height: 16, color: '#dc2626', flexShrink: 0 }} />
                        )}
                        <strong style={{ fontSize: 13.5 }}>
                          {run.passed_checks}/{run.total_checks} mục đạt
                        </strong>
                        <span className="badge">{triggerLabel(run.trigger_type)}</span>
                        <span className="tiny muted">{fmtTime(run.started_at)}</span>
                      </div>
                      <div className="row" style={{ gap: 8, alignItems: 'center' }}>
                        <span className="tiny muted">{run.duration_ms} ms</span>
                        <span className={isPass ? 'badge green' : isRunning ? 'badge' : 'badge red'}>
                          {isPass ? 'Đạt 100%' : isRunning ? 'Đang chạy' : `${run.failed_checks} lỗi`}
                        </span>
                      </div>
                    </button>

                    {isExpanded && (
                      <div
                        style={{
                          marginTop: 4,
                          paddingTop: 10,
                          borderTop: '1px solid var(--border)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                        }}
                      >
                        {(run.details || []).map((item, idx) => (
                          <div
                            key={`${run.id}-${idx}`}
                            style={{
                              display: 'flex',
                              alignItems: 'flex-start',
                              justifyContent: 'space-between',
                              gap: 10,
                              padding: '6px 8px',
                              borderRadius: 8,
                              background: item.ok ? 'rgba(22,163,74,0.04)' : 'rgba(220,38,38,0.06)',
                              fontSize: 12.5,
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, minWidth: 0 }}>
                              {item.ok ? (
                                <ShieldCheck style={{ width: 14, height: 14, color: '#16a34a', marginTop: 2, flexShrink: 0 }} />
                              ) : (
                                <XCircle style={{ width: 14, height: 14, color: '#dc2626', marginTop: 2, flexShrink: 0 }} />
                              )}
                              <div style={{ minWidth: 0 }}>
                                <div style={{ fontWeight: 600 }}>{item.name}</div>
                                <div className="tiny muted" style={{ wordBreak: 'break-word' }}>
                                  {item.detail}
                                </div>
                              </div>
                            </div>
                            <span className="tiny muted" style={{ flexShrink: 0 }}>
                              {item.duration_ms}ms
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
