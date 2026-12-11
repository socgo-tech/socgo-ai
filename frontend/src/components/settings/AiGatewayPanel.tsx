import { useCallback, useEffect, useState } from 'react';
import { Check, Clapperboard, ExternalLink, KeyRound, RefreshCw, ShieldAlert, Sparkles, Trash2 } from 'lucide-react';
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

  // Gemini connection form
  const [geminiEnabled, setGeminiEnabled] = useState(false);
  const [geminiApiKey, setGeminiApiKey] = useState('');
  const [geminiTextModel, setGeminiTextModel] = useState('gemini-2.5-flash');
  const [geminiImageModel, setGeminiImageModel] = useState('gemini-2.5-flash-image');
  const [geminiVideoModel, setGeminiVideoModel] = useState('veo-2.0-generate-001');
  const [savingGemini, setSavingGemini] = useState(false);
  const [testingGemini, setTestingGemini] = useState(false);
  const [geminiTestInfo, setGeminiTestInfo] = useState<{
    ok: boolean;
    text: string;
    capabilities?: { text: boolean; image: boolean; video: boolean };
  } | null>(null);

  // AI Flow connection form
  const [flowEnabled, setFlowEnabled] = useState(false);
  const [flowUrl, setFlowUrl] = useState('https://labs.google/fx/tools/flow');
  const [flowMode, setFlowMode] = useState<'auto' | 'browser' | 'veo_fallback'>('auto');
  const [savingFlow, setSavingFlow] = useState(false);
  const [geminiInit, setGeminiInit] = useState(false);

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
      if (d.connections && !geminiInit) {
        setGeminiEnabled(d.connections.gemini_enabled);
        setGeminiTextModel(d.connections.gemini_text_model || 'gemini-2.5-flash');
        setGeminiImageModel(d.connections.gemini_image_model || 'gemini-2.5-flash-image');
        setGeminiVideoModel(d.connections.gemini_video_model || 'veo-2.0-generate-001');
        setFlowEnabled(d.connections.flow_enabled);
        setFlowUrl(d.connections.flow_url || 'https://labs.google/fx/tools/flow');
        setFlowMode(d.connections.flow_mode || 'auto');
        setGeminiInit(true);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không tải được AI Gateway.');
    }
  }, [showToast, geminiInit]);

  useEffect(() => {
    load();
  }, [load]);
  useRealtime(['workers', 'settings', 'tasks'], load);

  const saveGemini = async (clearKey = false) => {
    setSavingGemini(true);
    try {
      const patch: Record<string, unknown> = {
        gemini_enabled: clearKey ? false : geminiEnabled || Boolean(geminiApiKey.trim()),
        gemini_text_model: geminiTextModel.trim() || 'gemini-2.5-flash',
        gemini_image_model: geminiImageModel.trim() || 'gemini-2.5-flash-image',
        gemini_video_model: geminiVideoModel.trim() || 'veo-2.0-generate-001',
      };
      if (clearKey) {
        patch.clear_gemini_key = true;
      } else if (geminiApiKey.trim()) {
        patch.gemini_api_key = geminiApiKey.trim();
        patch.gemini_enabled = true;
      }
      await api.updateSettings(patch);
      if (clearKey) {
        setGeminiApiKey('');
        setGeminiEnabled(false);
        setGeminiTestInfo(null);
        showToast('Đã xóa Gemini API Key.');
      } else {
        if (geminiApiKey.trim()) setGeminiEnabled(true);
        setGeminiApiKey('');
        showToast('Đã lưu cấu hình AI Gemini (Content · Ảnh · Video Veo).');
      }
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không lưu được cấu hình Gemini.');
    } finally {
      setSavingGemini(false);
    }
  };

  const testGemini = async () => {
    setTestingGemini(true);
    setGeminiTestInfo(null);
    try {
      const res = await api.testGeminiGateway(geminiApiKey.trim() || undefined);
      const caps: string[] = [];
      if (res.capabilities.text) caps.push('Content');
      if (res.capabilities.image) caps.push('Thiết kế ảnh');
      if (res.capabilities.video) caps.push('Video Veo');
      setGeminiTestInfo({
        ok: true,
        text: `Kết nối thành công (${res.model_count} model · Sẵn sàng: ${caps.join(', ') || 'Gemini API'}).`,
        capabilities: res.capabilities,
      });
      showToast('Kiểm tra Gemini API Key thành công!');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Kiểm tra Gemini API thất bại.';
      setGeminiTestInfo({ ok: false, text: msg });
      showToast(msg);
    } finally {
      setTestingGemini(false);
    }
  };

  const saveFlow = async () => {
    setSavingFlow(true);
    try {
      await api.updateSettings({
        flow_enabled: flowEnabled,
        flow_url: flowUrl.trim() || 'https://labs.google/fx/tools/flow',
        flow_mode: flowMode,
      });
      showToast('Đã lưu cấu hình AI Flow làm video.');
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không lưu được cấu hình AI Flow.');
    } finally {
      setSavingFlow(false);
    }
  };

  const handleFlowReloginDone = async () => {
    try {
      await api.flowReloginDone();
      showToast('Đã xác nhận đăng nhập lại AI Flow.');
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không cập nhật được trạng thái Flow.');
    }
  };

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
        <p className="tiny muted gw-empty">Đang tải AI Gateway…</p>
      </section>
    );
  }

  const conn = data.connections;

  return (
    <>
      <section className="st-panel">
        <header className="st-panel-head">
          <div>
            <div className="row wrap" style={{ gap: 8 }}>
              <Sparkles style={{ width: 17, height: 17, color: 'var(--brand, #2563eb)' }} />
              <h2>Kết nối AI Gemini (Content · Thiết kế ảnh · Video Veo)</h2>
              <span className={`badge ${conn?.gemini_configured && conn?.gemini_enabled ? 'green' : 'neutral'}`}>
                {conn?.gemini_configured && conn?.gemini_enabled
                  ? `Đã kết nối (${conn.gemini_key_hint})`
                  : conn?.gemini_configured
                  ? `Đã lưu Key (${conn.gemini_key_hint}) · Đang tắt`
                  : 'Chưa nhập API Key'}
              </span>
            </div>
            <p className="tiny muted">
              Khi AI CEO giao việc phòng Marketing (viết content, thiết kế ảnh, hoặc làm video Veo), hệ thống tự chạy qua
              Gemini API bên cạnh ChatGPT.
            </p>
          </div>
          <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
            <span className="tiny strong">{geminiEnabled ? 'Đang bật' : 'Đang tắt'}</span>
            <input
              type="checkbox"
              className="switch"
              aria-label="Bật tắt AI Gemini API"
              checked={geminiEnabled}
              onChange={(e) => setGeminiEnabled(e.target.checked)}
            />
          </label>
        </header>

        <div className="st-panel-body stack" style={{ gap: 12 }}>
          <div className="st-form-grid2">
            <label className="st-field" style={{ gridColumn: '1 / -1' }}>
              <span className="row" style={{ gap: 6 }}>
                <KeyRound style={{ width: 13, height: 13 }} />
                Gemini API Key (Google AI Studio)
              </span>
              <div className="row wrap" style={{ gap: 8 }}>
                <input
                  type="password"
                  className="field grow"
                  autoComplete="new-password"
                  placeholder={
                    conn?.gemini_configured
                      ? `Đã lưu ${conn.gemini_key_hint} (nhập key mới nếu muốn thay)`
                      : 'Dán Gemini API Key (bắt đầu bằng AIza...)'
                  }
                  value={geminiApiKey}
                  onChange={(e) => setGeminiApiKey(e.target.value)}
                />
                {conn?.gemini_configured && (
                  <button
                    type="button"
                    className="btn ghost sm"
                    disabled={savingGemini}
                    onClick={() => void saveGemini(true)}
                  >
                    <Trash2 style={{ width: 14, height: 14 }} />
                    Xóa Key
                  </button>
                )}
              </div>
            </label>

            <label className="st-field">
              <span>Model Content / Phân tích</span>
              <select className="field" value={geminiTextModel} onChange={(e) => setGeminiTextModel(e.target.value)}>
                <option value="gemini-2.5-flash">gemini-2.5-flash (Nhanh, ổn định)</option>
                <option value="gemini-2.5-pro">gemini-2.5-pro (Chuyên sâu)</option>
                <option value="gemini-2.0-flash">gemini-2.0-flash</option>
              </select>
            </label>

            <label className="st-field">
              <span>Model Thiết kế ảnh</span>
              <select className="field" value={geminiImageModel} onChange={(e) => setGeminiImageModel(e.target.value)}>
                <option value="gemini-2.5-flash-image">gemini-2.5-flash-image (Nano Banana)</option>
                <option value="imagen-3.0-generate-002">imagen-3.0-generate-002 (Imagen 3)</option>
              </select>
            </label>

            <label className="st-field">
              <span>Model Làm video (Veo)</span>
              <select className="field" value={geminiVideoModel} onChange={(e) => setGeminiVideoModel(e.target.value)}>
                <option value="veo-2.0-generate-001">veo-2.0-generate-001 (Veo 2)</option>
                <option value="veo-3.0-generate-preview">veo-3.0-generate-preview (Veo 3)</option>
              </select>
            </label>
          </div>

          {geminiTestInfo && (
            <div className={`bpp-login`} style={geminiTestInfo.ok ? { background: '#f0faf4', borderColor: '#bbe5cb', color: '#166534' } : undefined}>
              <span className="small">{geminiTestInfo.text}</span>
              {geminiTestInfo.capabilities && (
                <div className="row" style={{ gap: 6 }}>
                  {geminiTestInfo.capabilities.text && <span className="badge green">Content</span>}
                  {geminiTestInfo.capabilities.image && <span className="badge green">Ảnh</span>}
                  {geminiTestInfo.capabilities.video && <span className="badge green">Video Veo</span>}
                </div>
              )}
            </div>
          )}

          <div className="row wrap" style={{ justifyContent: 'space-between', gap: 10 }}>
            <a
              href="https://aistudio.google.com/apikey"
              target="_blank"
              rel="noreferrer"
              className="zo-text-link"
            >
              Lấy Gemini API Key tại Google AI Studio
              <ExternalLink style={{ width: 13, height: 13 }} />
            </a>
            <div className="row wrap" style={{ gap: 8 }}>
              <button type="button" className="btn" onClick={() => void testGemini()} disabled={testingGemini || savingGemini}>
                <RefreshCw style={{ width: 14, height: 14 }} />
                {testingGemini ? 'Đang kiểm tra…' : 'Kiểm tra kết nối'}
              </button>
              <button type="button" className="btn primary" onClick={() => void saveGemini(false)} disabled={savingGemini}>
                <Check style={{ width: 14, height: 14 }} />
                {savingGemini ? 'Đang lưu…' : 'Lưu Gemini'}
              </button>
            </div>
          </div>
        </div>
      </section>

      <section className="st-panel">
        <header className="st-panel-head">
          <div>
            <div className="row wrap" style={{ gap: 8 }}>
              <Clapperboard style={{ width: 17, height: 17, color: '#7c3aed' }} />
              <h2>Kết nối AI Flow (Làm video Marketing)</h2>
              <span className={`badge ${conn?.flow_online ? 'green' : conn?.gemini_configured && conn?.gemini_enabled && flowMode !== 'browser' ? 'blue' : 'neutral'}`}>
                {conn?.flow_online
                  ? `Flow Browser Online (${conn.flow_worker_name || 'Máy anh'})`
                  : conn?.gemini_configured && conn?.gemini_enabled && flowMode !== 'browser'
                  ? 'Sẵn sàng qua Gemini Veo (dự phòng)'
                  : 'Chưa bật Flow Browser'}
              </span>
            </div>
            <p className="tiny muted">
              AI CEO giao phiếu làm video (<code>executor: "flow"</code>) cho phòng Marketing → chạy trực tiếp trên Google
              Flow (trình duyệt máy anh) hoặc tự động dùng Gemini Veo API 24/7 trên VPS.
            </p>
          </div>
          <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
            <span className="tiny strong">{flowEnabled ? 'Đang bật' : 'Đang tắt'}</span>
            <input
              type="checkbox"
              className="switch"
              aria-label="Bật tắt AI Flow làm video"
              checked={flowEnabled}
              onChange={(e) => setFlowEnabled(e.target.checked)}
            />
          </label>
        </header>

        <div className="st-panel-body stack" style={{ gap: 12 }}>
          {conn?.flow_need_login && (
            <div className="bpp-login">
              <div className="row" style={{ gap: 8 }}>
                <ShieldAlert style={{ width: 16, height: 16 }} />
                <span>Google Flow trên Chrome đang yêu cầu đăng nhập lại. Chạy <b>dang-nhap-flow.bat</b> rồi xác nhận:</span>
              </div>
              <button type="button" className="btn sm" onClick={() => void handleFlowReloginDone()}>
                Đã đăng nhập lại
              </button>
            </div>
          )}

          {conn?.flow_last_error && !conn?.flow_need_login && (
            <p className="tiny" style={{ color: '#b91c1c' }}>
              Lỗi gần nhất: {conn.flow_last_error}
            </p>
          )}

          <div className="st-form-grid2">
            <label className="st-field">
              <span>Chế độ thực thi Video phòng Marketing</span>
              <select
                className="field"
                value={flowMode}
                onChange={(e) => setFlowMode(e.target.value as 'auto' | 'browser' | 'veo_fallback')}
              >
                <option value="auto">Tự động (Ưu tiên AI Flow trên máy anh; tắt thì dùng Gemini Veo)</option>
                <option value="browser">Chỉ chạy qua AI Flow trên trình duyệt Chrome máy anh</option>
                <option value="veo_fallback">Luôn chạy 24/7 qua Gemini Veo API trên VPS</option>
              </select>
            </label>

            <label className="st-field">
              <span>URL AI Flow</span>
              <input
                type="url"
                className="field"
                value={flowUrl}
                onChange={(e) => setFlowUrl(e.target.value)}
                placeholder="https://labs.google/fx/tools/flow"
              />
            </label>
          </div>

          <ol className="fbp-guide">
            <li>
              Muốn dùng trực tiếp <b>Google Flow</b> trên Chrome máy anh: trong thư mục <code>D:\SocgoAI\socgo-ai</code> chạy{' '}
              <b>dang-nhap-flow.bat</b> để đăng nhập tài khoản Google (1 lần), rồi đóng Chrome.
            </li>
            <li>
              Chạy <b>start-flow-browser.bat</b> để Worker nhận các phiếu làm video từ AI CEO giao cho phòng Marketing, tạo video &amp;
              nộp file <code>.mp4</code> về phiếu việc.
            </li>
          </ol>

          <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn primary" onClick={() => void saveFlow()} disabled={savingFlow}>
              <Check style={{ width: 14, height: 14 }} />
              {savingFlow ? 'Đang lưu…' : 'Lưu AI Flow'}
            </button>
          </div>
        </div>
      </section>

      <section className="st-panel gw-panel">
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
                  <tr key={u.ai} className="gw-row">
                    <td className="gw-cell gw-cell-ai" data-label="AI">
                      <div className="gw-ai-head">
                        <strong>{u.label}</strong>
                        {u.blocked && <span className="badge red gw-badge">Hết hạn mức</span>}
                      </div>
                    </td>
                    <td className="gw-cell gw-cell-conn" data-label="Kết nối">
                      {u.machines.length === 0 ? (
                        <span className="muted">Chưa máy nào</span>
                      ) : (
                        <div className="gw-machines">
                          {u.machines.map((m) => (
                            <div key={m.name} className="tiny gw-machine-item">
                              <span className={`gw-dot ${m.online ? 'on' : 'off'}`} aria-hidden />
                              <span>
                                {m.name} · {m.online ? 'Online' : 'Offline'}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="gw-cell gw-cell-metric" data-label="Hôm nay">
                      <span className="gw-val">
                        {u.runs_today}
                        {u.limit_per_day ? <span className="muted"> / {u.limit_per_day}</span> : null}
                      </span>
                    </td>
                    <td className="gw-cell gw-cell-metric" data-label="7 ngày">
                      <span className="gw-val">{u.runs_7d}</span>
                    </td>
                    <td className="gw-cell gw-cell-metric" data-label="Thành công">
                      <span className="gw-val">{rate === null ? '—' : `${rate}%`}</span>
                    </td>
                    <td className={`gw-cell gw-cell-metric${u.failed_7d > 0 ? ' gw-err' : ''}`} data-label="Lỗi 7 ngày">
                      <span className="gw-val">{u.failed_7d}</span>
                    </td>
                    <td className="gw-cell gw-cell-metric" data-label="TB / lượt">
                      <span className="gw-val">{formatSec(u.avg_duration_sec_7d)}</span>
                    </td>
                    <td
                      className={`gw-cell gw-cell-metric ${u.last_run_at ? 'gw-time' : 'muted'}`}
                      data-label="Chạy gần nhất"
                    >
                      <span className="gw-val">{formatLastRunVn(u.last_run_at)}</span>
                    </td>
                    <td className="gw-cell gw-cell-limit" data-label="Hạn mức / ngày">
                      {u.ai === 'antigravity' ? (
                        <span className="tiny muted">Không giới hạn</span>
                      ) : (
                        <input
                          type="number"
                          min={0}
                          className="field st-num-input gw-limit-input"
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

      <section className="st-panel gw-panel">
        <header className="st-panel-head">
          <div>
            <h2>Máy Worker đang kết nối</h2>
            <p className="tiny muted">VPS chạy 24/7; máy anh Hải chạy Antigravity cho việc code.</p>
          </div>
        </header>
        {data.machines.length === 0 ? (
          <p className="tiny muted gw-empty">Chưa có máy nào.</p>
        ) : (
          data.machines.map((m) => (
            <div className="st-row gw-machine-row" key={m.id}>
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
