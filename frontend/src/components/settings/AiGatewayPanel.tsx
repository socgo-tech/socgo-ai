import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import type { AiGatewayData } from '@/types';

/** SG-018 · AI Gateway: kết nối từng AI, lượt chạy, hạn mức/ngày. */
function formatSec(sec: number | null): string {
  if (sec === null) return '—';
  if (sec < 60) return `${sec} giây`;
  const m = Math.round(sec / 60);
  return m < 60 ? `${m} phút` : `${Math.floor(m / 60)} giờ ${m % 60} phút`;
}

function formatLastRunVn(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ms = new Date(iso).getTime();
  if (!Number.isFinite(ms)) return '—';
  const vn = new Date(ms + 7 * 3600_000);
  const hh = String(vn.getUTCHours()).padStart(2, '0');
  const mm = String(vn.getUTCMinutes()).padStart(2, '0');
  const dd = String(vn.getUTCDate()).padStart(2, '0');
  const mo = String(vn.getUTCMonth() + 1).padStart(2, '0');
  return `${hh}:${mm} ${dd}/${mo}`;
}

export function AiGatewayPanel() {
  const { showToast } = useToast();
  const [data, setData] = useState<AiGatewayData | null>(null);
  const [limits, setLimits] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const d = await api.getAiGateway();
      setData(d);
      setLimits((prev) => {
        const next: Record<string, string> = { ...prev };
        for (const u of d.usage) {
          if (next[u.ai] === undefined) next[u.ai] = u.limit_per_day ? String(u.limit_per_day) : '';
        }
        return next;
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không tải được AI Gateway.');
    }
  }, [showToast]);

  useEffect(() => {
    load();
  }, [load]);
  useRealtime(['workers', 'settings', 'tasks'], load);

  const save = async () => {
    setSaving(true);
    try {
      const payload: Record<string, number> = {};
      for (const [ai, v] of Object.entries(limits)) {
        const n = Math.max(0, Math.floor(Number(v) || 0));
        payload[ai] = n;
      }
      await api.updateSettings({ ai_gateway_limits: payload });
      showToast('Đã lưu hạn mức AI Gateway.');
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Lưu hạn mức thất bại.');
    } finally {
      setSaving(false);
    }
  };

  if (!data) {
    return (
      <section className="st-panel">
        <p className="tiny muted">Đang tải AI Gateway…</p>
      </section>
    );
  }

  return (
    <>
      <section className="st-panel">
        <header className="st-panel-head">
          <div>
            <h2>AI Gateway · Kết nối &amp; hạn mức</h2>
            <p className="tiny muted">
              Mỗi AI: máy đang kết nối, số lượt chạy phiếu, tỉ lệ thành công. Đặt hạn mức lượt/ngày (giờ VN, để trống =
              không giới hạn). Hết hạn mức, Worker tự chuyển sang AI khác; riêng Antigravity (code) không bao giờ chuyển.
            </p>
          </div>
        </header>
        <div className="gw-table-wrap">
          <table className="gw-table">
            <thead>
              <tr>
                <th>AI</th>
                <th>Kết nối</th>
                <th>Hôm nay</th>
                <th>7 ngày</th>
                <th>Thành công</th>
                <th>Lỗi 7 ngày</th>
                <th>TB / lượt</th>
                <th>Chạy gần nhất</th>
                <th>Hạn mức / ngày</th>
              </tr>
            </thead>
            <tbody>
              {data.usage.map((u) => {
                const rate = u.runs_7d > 0 ? Math.round((u.succeeded_7d / u.runs_7d) * 100) : null;
                return (
                  <tr key={u.ai}>
                    <td>
                      <strong>{u.label}</strong>
                      {u.blocked && <span className="badge red gw-badge">Hết hạn mức</span>}
                    </td>
                    <td>
                      {u.machines.length === 0 ? (
                        <span className="muted">Chưa máy nào</span>
                      ) : (
                        u.machines.map((m) => (
                          <div key={m.name} className="tiny">
                            <span className={`gw-dot ${m.online ? 'on' : 'off'}`} aria-hidden />
                            {m.name} · {m.online ? 'Online' : 'Offline'}
                          </div>
                        ))
                      )}
                    </td>
                    <td>
                      {u.runs_today}
                      {u.limit_per_day ? <span className="muted"> / {u.limit_per_day}</span> : null}
                    </td>
                    <td>{u.runs_7d}</td>
                    <td>{rate === null ? '—' : `${rate}%`}</td>
                    <td className={u.failed_7d > 0 ? 'gw-err' : undefined}>{u.failed_7d}</td>
                    <td>{formatSec(u.avg_duration_sec_7d)}</td>
                    <td className={u.last_run_at ? 'gw-time' : 'muted'}>{formatLastRunVn(u.last_run_at)}</td>
                    <td>
                      {u.ai === 'antigravity' ? (
                        <span className="tiny muted">Không giới hạn</span>
                      ) : (
                        <input
                          type="number"
                          min={0}
                          className="field st-num-input"
                          aria-label={`Hạn mức lượt/ngày của ${u.label}`}
                          placeholder="Không giới hạn"
                          value={limits[u.ai] ?? ''}
                          onChange={(e) => setLimits((p) => ({ ...p, [u.ai]: e.target.value }))}
                        />
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="gw-actions">
          <button type="button" className="btn primary" onClick={save} disabled={saving}>
            {saving ? 'Đang lưu…' : 'Lưu hạn mức'}
          </button>
        </div>
      </section>

      <section className="st-panel">
        <header className="st-panel-head">
          <div>
            <h2>Máy Worker đang kết nối</h2>
            <p className="tiny muted">VPS chạy 24/7; máy anh Hải chạy Antigravity cho việc code.</p>
          </div>
        </header>
        {data.machines.length === 0 ? (
          <p className="tiny muted">Chưa có máy nào.</p>
        ) : (
          data.machines.map((m) => (
            <div className="st-row" key={m.id}>
              <div>
                <strong>
                  <span className={`gw-dot ${m.online ? 'on' : 'off'}`} aria-hidden />
                  {m.name}
                </strong>
                <p className="tiny muted">{(m.tools || []).join(' · ') || 'Chưa báo công cụ'}</p>
              </div>
              <span className={`badge ${m.online ? 'green' : 'yellow'}`}>{m.online ? 'Online' : 'Offline'}</span>
            </div>
          ))
        )}
      </section>
    </>
  );
}
