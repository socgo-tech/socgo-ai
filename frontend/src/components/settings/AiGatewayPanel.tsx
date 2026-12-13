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
  const [concLimits, setConcLimits] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [activeProvider, setActiveProvider] = useState<'openai' | 'gemini' | 'flow' | 'happywan'>('openai');

  // Gemini connection form
  const [geminiEnabled, setGeminiEnabled] = useState(true);
  const [geminiMode, setGeminiMode] = useState<'auto' | 'browser' | 'api'>('auto');
  const [geminiUrl, setGeminiUrl] = useState('https://gemini.google.com/app');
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

  // OpenAI (Codex / ChatGPT) connection form
  const [openaiEnabled, setOpenaiEnabled] = useState(false);
  const [openaiApiKey, setOpenaiApiKey] = useState('');
  const [openaiModel, setOpenaiModel] = useState('gpt-4o-mini');
  const [openaiBaseUrl, setOpenaiBaseUrl] = useState('https://api.openai.com/v1');
  const [savingOpenai, setSavingOpenai] = useState(false);
  const [testingOpenai, setTestingOpenai] = useState(false);
  const [openaiTestInfo, setOpenaiTestInfo] = useState<{ ok: boolean; text: string } | null>(null);

  // HappyWan AI (Alibaba Video 45s) connection form
  const [happywanEnabled, setHappywanEnabled] = useState(false);
  const [happywanApiKey, setHappywanApiKey] = useState('');
  const [happywanModel, setHappywanModel] = useState('happywan-prime');
  const [happywanBaseUrl, setHappywanBaseUrl] = useState(
    'https://dashscope-intl.aliyuncs.com/compatible-mode/v1'
  );
  const [savingHappywan, setSavingHappywan] = useState(false);
  const [testingHappywan, setTestingHappywan] = useState(false);
  const [happywanTestInfo, setHappywanTestInfo] = useState<{ ok: boolean; text: string } | null>(null);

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
      if (d.concurrency_limits) {
        setConcLimits((prev) => {
          const next: Record<string, string> = { ...prev };
          for (const u of d.usage) {
            if (next[u.ai] === undefined) {
              const v = d.concurrency_limits?.[u.ai];
              next[u.ai] = v ? String(v) : u.ai === 'antigravity' || u.ai === 'flow' ? '1' : '4';
            }
          }
          return next;
        });
      }
      if (d.connections && !geminiInit) {
        setGeminiEnabled(d.connections.gemini_enabled);
        setGeminiMode(d.connections.gemini_mode || 'auto');
        setGeminiUrl(d.connections.gemini_url || 'https://gemini.google.com/app');
        setGeminiTextModel(d.connections.gemini_text_model || 'gemini-2.5-flash');
        setGeminiImageModel(d.connections.gemini_image_model || 'gemini-2.5-flash-image');
        setGeminiVideoModel(d.connections.gemini_video_model || 'veo-2.0-generate-001');
        setOpenaiEnabled(Boolean(d.connections.openai_enabled));
        setOpenaiModel(d.connections.openai_model || 'gpt-4o-mini');
        setOpenaiBaseUrl(d.connections.openai_base_url || 'https://api.openai.com/v1');
        setHappywanEnabled(Boolean(d.connections.happywan_enabled));
        setHappywanModel(d.connections.happywan_model || 'happywan-prime');
        setHappywanBaseUrl(
          d.connections.happywan_base_url || 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1'
        );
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
        gemini_enabled: clearKey ? geminiMode !== 'api' : geminiEnabled || Boolean(geminiApiKey.trim()),
        gemini_mode: geminiMode,
        gemini_url: geminiUrl.trim() || 'https://gemini.google.com/app',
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
          setGeminiTestInfo(null);
          showToast('Đã xóa Gemini API Key (vẫn giữ kết nối qua Email Google Chrome nếu đang bật).');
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

  const saveHappyWan = async (clearKey = false) => {
    setSavingHappywan(true);
    try {
      const patch: Record<string, unknown> = {
        happywan_enabled: clearKey ? false : happywanEnabled || Boolean(happywanApiKey.trim()),
        happywan_model: happywanModel.trim() || 'happywan-prime',
        happywan_base_url:
          happywanBaseUrl.trim() || 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
      };
      if (clearKey) {
        patch.clear_happywan_key = true;
      } else if (happywanApiKey.trim()) {
        patch.happywan_api_key = happywanApiKey.trim();
        patch.happywan_enabled = true;
      }
      await api.updateSettings(patch);
      if (clearKey) {
        setHappywanApiKey('');
        setHappywanEnabled(false);
        setHappywanTestInfo(null);
        showToast('Đã xóa HappyWan API Key.');
      } else {
        if (happywanApiKey.trim()) setHappywanEnabled(true);
        setHappywanApiKey('');
        showToast('Đã lưu cấu hình HappyWan AI (Video Alibaba 45s).');
      }
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không lưu được cấu hình HappyWan AI.');
    } finally {
      setSavingHappywan(false);
    }
  };

  const testHappyWan = async () => {
    setTestingHappywan(true);
    setHappywanTestInfo(null);
    try {
      const res = await api.testHappyWanGateway(
        happywanApiKey.trim() || undefined,
        happywanBaseUrl.trim() || undefined
      );
      const sample = res.sample_models.length > 0 ? ` · Model: ${res.sample_models.slice(0, 4).join(', ')}` : '';
      setHappywanTestInfo({
        ok: true,
        text: `Kết nối HappyWan AI thành công (${res.model_count} model${sample}).`,
      });
      showToast('Kiểm tra HappyWan API Key thành công!');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Kiểm tra HappyWan API thất bại.';
      setHappywanTestInfo({ ok: false, text: msg });
      showToast(msg);
    } finally {
      setTestingHappywan(false);
    }
  };

  const saveOpenAi = async (clearKey = false) => {
    setSavingOpenai(true);
    try {
      const patch: Record<string, unknown> = {
        openai_enabled: clearKey ? false : openaiEnabled || Boolean(openaiApiKey.trim()),
        openai_model: openaiModel.trim() || 'gpt-4o-mini',
        openai_base_url: openaiBaseUrl.trim() || 'https://api.openai.com/v1',
      };
      if (clearKey) {
        patch.clear_openai_key = true;
      } else if (openaiApiKey.trim()) {
        patch.openai_api_key = openaiApiKey.trim();
        patch.openai_enabled = true;
      }
      await api.updateSettings(patch);
      if (clearKey) {
        setOpenaiApiKey('');
        setOpenaiEnabled(false);
        setOpenaiTestInfo(null);
        showToast('Đã xóa OpenAI API Key.');
      } else {
        if (openaiApiKey.trim()) setOpenaiEnabled(true);
        setOpenaiApiKey('');
        showToast('Đã lưu cấu hình Codex / ChatGPT (OpenAI API).');
      }
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không lưu được cấu hình OpenAI.');
    } finally {
      setSavingOpenai(false);
    }
  };

  const testOpenAi = async () => {
    setTestingOpenai(true);
    setOpenaiTestInfo(null);
    try {
      const res = await api.testOpenAiGateway(openaiApiKey.trim() || undefined, openaiBaseUrl.trim() || undefined);
      setOpenaiTestInfo({
        ok: true,
        text: `Kết nối thành công (${res.model_count} model${res.sample_models.length ? ` · Có sẵn: ${res.sample_models.slice(0, 4).join(', ')}` : ''}).`,
      });
      showToast('Kiểm tra OpenAI API Key thành công!');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Kiểm tra OpenAI API thất bại.';
      setOpenaiTestInfo({ ok: false, text: msg });
      showToast(msg);
    } finally {
      setTestingOpenai(false);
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
      const concPayload: Record<string, number> = {};
      for (const [ai, v] of Object.entries(concLimits)) {
        concPayload[ai] = Math.min(10, Math.max(1, Math.floor(Number(v) || 1)));
      }
      await api.updateSettings({ ai_gateway_limits: payload, ai_concurrency_limits: concPayload });
      showToast('Đã lưu hạn mức & giới hạn song song AI Gateway.');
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

  const providerTabs: {
    key: 'openai' | 'gemini' | 'flow' | 'happywan';
    label: string;
    sub: string;
    online: boolean;
    icon: typeof KeyRound;
    color: string;
  }[] = [
    {
      key: 'openai',
      label: 'ChatGPT / Codex',
      sub: 'OpenAI API',
      online: Boolean(conn?.openai_configured && conn?.openai_enabled),
      icon: KeyRound,
      color: '#10a37f',
    },
    {
      key: 'gemini',
      label: 'AI Gemini',
      sub: 'Content · Ảnh · Veo',
      online: Boolean(conn?.flow_online || (conn?.gemini_configured && conn?.gemini_enabled)),
      icon: Sparkles,
      color: '#2563eb',
    },
    {
      key: 'flow',
      label: 'AI Flow',
      sub: 'Video Google Labs',
      online: Boolean(conn?.flow_online || (conn?.gemini_configured && conn?.gemini_enabled && flowMode !== 'browser')),
      icon: Clapperboard,
      color: '#7c3aed',
    },
    {
      key: 'happywan',
      label: 'HappyWan AI',
      sub: 'Video Alibaba 45s',
      online: Boolean(conn?.happywan_configured && conn?.happywan_enabled),
      icon: Clapperboard,
      color: '#ea580c',
    },
  ];

  return (
    <>
      <section className="st-panel gw-integrations-panel">
        <div className="gw-ai-tabs" role="tablist" aria-label="Chọn AI để cấu hình tích hợp API">
          {providerTabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeProvider === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={active}
                className={`gw-ai-tab${active ? ' active' : ''}`}
                onClick={() => setActiveProvider(tab.key)}
              >
                <span className={`gw-dot ${tab.online ? 'on' : 'off'}`} aria-hidden />
                <Icon style={{ width: 15, height: 15, color: tab.color, flexShrink: 0 }} />
                <span className="gw-ai-tab-label">{tab.label}</span>
              </button>
            );
          })}
        </div>

        {activeProvider === 'openai' && (
          <div className="gw-ai-pane">
            <header className="st-panel-head">
              <div>
                <div className="row wrap" style={{ gap: 8 }}>
                  <KeyRound style={{ width: 17, height: 17, color: '#10a37f' }} />
                  <h2>Kết nối Codex / ChatGPT (OpenAI API)</h2>
                  <span className={`badge ${conn?.openai_configured && conn?.openai_enabled ? 'green' : conn?.openai_configured ? 'blue' : 'neutral'}`}>
                    {conn?.openai_configured && conn?.openai_enabled
                      ? `API Key Online (${conn.openai_key_hint})`
                      : conn?.openai_configured
                      ? `Đã lưu Key (${conn.openai_key_hint}) · Đang tắt`
                      : 'Chưa cấu hình API Key'}
                  </span>
                </div>
                <p className="tiny muted">
                  Nhập OpenAI API Key để kết nối <b>Codex / ChatGPT (OpenAI)</b> chạy 24/7 trên VPS (mã hóa AES-256 trong PostgreSQL).
                </p>
              </div>
              <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
                <span className="tiny strong">{openaiEnabled ? 'Đang bật' : 'Đang tắt'}</span>
                <input
                  type="checkbox"
                  className="switch"
                  aria-label="Bật tắt OpenAI API"
                  checked={openaiEnabled}
                  onChange={(e) => setOpenaiEnabled(e.target.checked)}
                />
              </label>
            </header>

            <div className="st-panel-body stack" style={{ gap: 12 }}>
              <ol className="fbp-guide">
                <li>
                  <b>Bước 1 — Lấy API Key:</b> Mở{' '}
                  <a
                    href="https://platform.openai.com/api-keys"
                    target="_blank"
                    rel="noreferrer"
                    className="zo-text-link"
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}
                  >
                    OpenAI Platform
                    <ExternalLink style={{ width: 12, height: 12 }} />
                  </a>{' '}
                  → bấm <b>Create new secret key</b> → sao chép chuỗi bắt đầu bằng <code>sk-...</code>.
                </li>
                <li>
                  <b>Bước 2 — Dán Key &amp; Kiểm tra:</b> Dán khóa vào ô bên dưới, chọn model phù hợp rồi bấm <b>Kiểm tra API Key</b> và <b>Lưu OpenAI</b>.
                </li>
              </ol>

              <div className="st-form-grid2">
                <label className="st-field">
                  <span>
                    OpenAI API Key{' '}
                    {conn?.openai_configured && (
                      <small className="muted">(đang lưu: {conn.openai_key_hint})</small>
                    )}
                  </span>
                  <div className="row" style={{ gap: 6 }}>
                    <input
                      type="password"
                      className="field"
                      value={openaiApiKey}
                      onChange={(e) => setOpenaiApiKey(e.target.value)}
                      placeholder={conn?.openai_configured ? 'Để trống nếu giữ Key hiện tại, hoặc dán Key mới (sk-...)' : 'Dán OpenAI API Key (sk-...)'}
                      autoComplete="off"
                    />
                    {conn?.openai_configured && conn.openai_key_source === 'settings' && (
                      <button
                        type="button"
                        className="btn ghost sm"
                        title="Xóa OpenAI API Key đã lưu"
                        onClick={() => void saveOpenAi(true)}
                        disabled={savingOpenai}
                      >
                        <Trash2 style={{ width: 14, height: 14 }} />
                      </button>
                    )}
                  </div>
                </label>

                <label className="st-field">
                  <span>Model mặc định</span>
                  <select
                    className="field"
                    value={openaiModel}
                    onChange={(e) => setOpenaiModel(e.target.value)}
                  >
                    <option value="gpt-4o-mini">gpt-4o-mini (Nhanh · Tiết kiệm)</option>
                    <option value="gpt-4o">gpt-4o (Đa năng · Chất lượng cao)</option>
                    <option value="gpt-4.1-mini">gpt-4.1-mini (Nhanh · Chính xác)</option>
                    <option value="gpt-4.1">gpt-4.1 (Suy luận &amp; Code mạnh)</option>
                    <option value="o4-mini">o4-mini (Tư duy logic)</option>
                  </select>
                </label>
              </div>

              <label className="st-field">
                <span>API Base URL (mặc định OpenAI hoặc proxy tương thích OpenAI)</span>
                <input
                  type="url"
                  className="field"
                  value={openaiBaseUrl}
                  onChange={(e) => setOpenaiBaseUrl(e.target.value)}
                  placeholder="https://api.openai.com/v1"
                />
              </label>

              {openaiTestInfo && (
                <div
                  className="tiny"
                  style={{
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: openaiTestInfo.ok ? '#f0fdf4' : '#fef2f2',
                    color: openaiTestInfo.ok ? '#15803d' : '#b91c1c',
                    border: `1px solid ${openaiTestInfo.ok ? '#bbf7d0' : '#fecaca'}`,
                  }}
                >
                  {openaiTestInfo.text}
                </div>
              )}

              <div className="row wrap" style={{ justifyContent: 'space-between', gap: 10 }}>
                <a
                  href="https://platform.openai.com/api-keys"
                  target="_blank"
                  rel="noreferrer"
                  className="zo-text-link"
                >
                  Lấy API Key tại OpenAI Platform
                  <ExternalLink style={{ width: 13, height: 13 }} />
                </a>
                <div className="row wrap" style={{ gap: 8 }}>
                  {(openaiApiKey.trim() || conn?.openai_configured) && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => void testOpenAi()}
                      disabled={testingOpenai || savingOpenai}
                    >
                      <RefreshCw style={{ width: 14, height: 14 }} />
                      {testingOpenai ? 'Đang kiểm tra…' : 'Kiểm tra API Key'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => void saveOpenAi(false)}
                    disabled={savingOpenai}
                  >
                    <Check style={{ width: 14, height: 14 }} />
                    {savingOpenai ? 'Đang lưu…' : 'Lưu OpenAI'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {activeProvider === 'gemini' && (
          <div className="gw-ai-pane">
            <header className="st-panel-head">
              <div>
                <div className="row wrap" style={{ gap: 8 }}>
                  <Sparkles style={{ width: 17, height: 17, color: 'var(--brand, #2563eb)' }} />
                  <h2>Kết nối AI Gemini (Email Google · Content · Ảnh · Video Veo)</h2>
                  <span className={`badge ${conn?.flow_online || (conn?.gemini_configured && conn?.gemini_enabled) ? 'green' : conn?.gemini_enabled ? 'blue' : 'neutral'}`}>
                    {conn?.flow_online
                      ? `Chrome Email Google Online (${conn.flow_worker_name || 'Máy anh'})`
                      : conn?.gemini_configured && conn?.gemini_enabled
                      ? `API Key (${conn.gemini_key_hint})`
                      : conn?.gemini_enabled
                      ? 'Sẵn sàng qua Chrome Email Google'
                      : 'Đang tắt'}
                  </span>
                </div>
                <p className="tiny muted">
                  Bổ sung thêm lựa chọn cho AI CEO giao phòng Marketing. Nếu ChatGPT lỗi khi chạy, hệ thống tự động đổi sang <b>Gemini</b> (Content/Ảnh) hoặc <b>AI Flow</b> (Video).
                </p>
              </div>
              <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
                <span className="tiny strong">{geminiEnabled ? 'Đang bật' : 'Đang tắt'}</span>
                <input
                  type="checkbox"
                  className="switch"
                  aria-label="Bật tắt AI Gemini"
                  checked={geminiEnabled}
                  onChange={(e) => setGeminiEnabled(e.target.checked)}
                />
              </label>
            </header>

            <div className="st-panel-body stack" style={{ gap: 12 }}>
              <div className="st-form-grid2">
                <label className="st-field">
                  <span>Hình thức chạy AI Gemini</span>
                  <select
                    className="field"
                    value={geminiMode}
                    onChange={(e) => setGeminiMode(e.target.value as 'auto' | 'browser' | 'api')}
                  >
                    <option value="auto">Tự động (Ưu tiên đăng nhập Email Google trên Chrome; có Key thì dự phòng)</option>
                    <option value="browser">Chỉ đăng nhập Email Google trên Chrome máy anh (gemini.google.com)</option>
                    <option value="api">Chỉ dùng Gemini API Key (chạy 24/7 trên VPS)</option>
                  </select>
                </label>

                <label className="st-field">
                  <span>URL Gemini Web (đăng nhập Email Google)</span>
                  <input
                    type="url"
                    className="field"
                    value={geminiUrl}
                    onChange={(e) => setGeminiUrl(e.target.value)}
                    placeholder="https://gemini.google.com/app"
                  />
                </label>
              </div>

              <ol className="fbp-guide">
                <li>
                  <b>Đăng nhập bằng Email Google (1 lần dùng chung cả Gemini &amp; AI Flow):</b> Trong thư mục{' '}
                  <code>D:\SocgoAI\socgo-ai</code> chạy <b>dang-nhap-google.bat</b> → Chrome riêng mở sẵn 2 tab <b>Gemini</b> &amp;{' '}
                  <b>Google Flow</b> → đăng nhập Email Google (tick Ghi nhớ) rồi đóng Chrome.
                </li>
                <li>
                  Chạy <b>start-google-ai.bat</b> để Worker tự động nhận phiếu Content/Ảnh (Gemini) và Video (AI Flow) khi AI CEO giao
                  hoặc khi ChatGPT lỗi tự chuyển qua.
                </li>
              </ol>

              <details>
                <summary className="tiny strong" style={{ cursor: 'pointer', color: 'var(--brand, #2563eb)' }}>
                  Tùy chọn bổ sung: Kết nối Gemini API Key (chạy tự động 24/7 trên VPS ngay cả khi tắt máy)
                </summary>
                <div className="st-form-grid2" style={{ marginTop: 10 }}>
                  <label className="st-field" style={{ gridColumn: '1 / -1' }}>
                    <span className="row" style={{ gap: 6 }}>
                      <KeyRound style={{ width: 13, height: 13 }} />
                      Gemini API Key (Google AI Studio — không bắt buộc nếu dùng Chrome Email Google)
                    </span>
                    <div className="row wrap" style={{ gap: 8 }}>
                      <input
                        type="password"
                        className="field grow"
                        autoComplete="new-password"
                        placeholder={
                          conn?.gemini_configured
                            ? `Đã lưu ${conn.gemini_key_hint} (nhập key mới nếu muốn thay)`
                            : 'Dán Gemini API Key (tùy chọn, bắt đầu bằng AIza...)'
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
                    <span>Model Content (API)</span>
                    <select className="field" value={geminiTextModel} onChange={(e) => setGeminiTextModel(e.target.value)}>
                      <option value="auto">Tự động chọn Gemini mới &amp; thông minh nhất (Khuyên dùng)</option>
                      <option value="gemini-2.5-pro">gemini-2.5-pro (Cũ — tự nâng lên 3.x nếu key mới)</option>
                      <option value="gemini-2.5-flash">gemini-2.5-flash (Cũ — tự nâng lên 3.x nếu key mới)</option>
                    </select>
                  </label>

                  <label className="st-field">
                    <span>Model Thiết kế ảnh (API)</span>
                    <select className="field" value={geminiImageModel} onChange={(e) => setGeminiImageModel(e.target.value)}>
                      <option value="gemini-2.5-flash-image">gemini-2.5-flash-image (Nano Banana)</option>
                      <option value="imagen-3.0-generate-002">imagen-3.0-generate-002 (Imagen 3)</option>
                    </select>
                  </label>

                  <label className="st-field">
                    <span>Model Làm video Veo (API)</span>
                    <select className="field" value={geminiVideoModel} onChange={(e) => setGeminiVideoModel(e.target.value)}>
                      <option value="veo-2.0-generate-001">veo-2.0-generate-001 (Veo 2)</option>
                      <option value="veo-3.0-generate-preview">veo-3.0-generate-preview (Veo 3)</option>
                    </select>
                  </label>
                </div>
              </details>

              {geminiTestInfo && (
                <div className="bpp-login" style={geminiTestInfo.ok ? { background: '#f0faf4', borderColor: '#bbe5cb', color: '#166534' } : undefined}>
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
                  Lấy API Key (tùy chọn) tại Google AI Studio
                  <ExternalLink style={{ width: 13, height: 13 }} />
                </a>
                <div className="row wrap" style={{ gap: 8 }}>
                  {(geminiApiKey.trim() || conn?.gemini_configured) && (
                    <button type="button" className="btn" onClick={() => void testGemini()} disabled={testingGemini || savingGemini}>
                      <RefreshCw style={{ width: 14, height: 14 }} />
                      {testingGemini ? 'Đang kiểm tra…' : 'Kiểm tra API Key'}
                    </button>
                  )}
                  <button type="button" className="btn primary" onClick={() => void saveGemini(false)} disabled={savingGemini}>
                    <Check style={{ width: 14, height: 14 }} />
                    {savingGemini ? 'Đang lưu…' : 'Lưu Gemini'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {activeProvider === 'flow' && (
          <div className="gw-ai-pane">
            <header className="st-panel-head">
              <div>
                <div className="row wrap" style={{ gap: 8 }}>
                  <Clapperboard style={{ width: 17, height: 17, color: '#7c3aed' }} />
                  <h2>Kết nối AI Flow (Làm video Marketing qua Email Google)</h2>
                  <span className={`badge ${conn?.flow_online ? 'green' : conn?.gemini_configured && conn?.gemini_enabled && flowMode !== 'browser' ? 'blue' : 'neutral'}`}>
                    {conn?.flow_online
                      ? `Chrome Email Google Online (${conn.flow_worker_name || 'Máy anh'})`
                      : conn?.gemini_configured && conn?.gemini_enabled && flowMode !== 'browser'
                      ? 'Sẵn sàng qua Gemini Veo API (dự phòng)'
                      : 'Chưa bật start-google-ai.bat'}
                  </span>
                </div>
                <p className="tiny muted">
                  Dùng chung phiên đăng nhập Email Google để AI Flow (<code>labs.google/fx/tools/flow</code>) tạo video khi AI CEO giao việc hoặc dự phòng qua Gemini Veo API.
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
                    <span>Tài khoản Email Google trên Chrome đang yêu cầu đăng nhập lại. Chạy <b>dang-nhap-google.bat</b> rồi xác nhận:</span>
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

              <ol className="fbp-guide">
                <li>
                  <b>Cách 1 (Chrome máy anh):</b> Chạy <b>dang-nhap-google.bat</b> (đăng nhập Email Google 1 lần) rồi mở <b>start-google-ai.bat</b> để Worker tự tạo video trên Google Flow (tối đa 8 giây/cảnh, tự Extend/Scenebuilder ghép dài tới 120s).
                </li>
                <li>
                  <b>Cách 2 (Dự phòng 24/7 trên VPS):</b> Dán Gemini API Key ở tab <b>AI Gemini</b> rồi chọn chế độ <b>Tự động</b> hoặc <b>Gemini Veo API</b> bên dưới.
                </li>
              </ol>

              <div className="st-form-grid2">
                <label className="st-field">
                  <span>Chế độ thực thi Video AI Flow</span>
                  <select
                    className="field"
                    value={flowMode}
                    onChange={(e) => setFlowMode(e.target.value as 'auto' | 'browser' | 'veo_fallback')}
                  >
                    <option value="auto">Tự động (Ưu tiên Chrome Email Google; tắt thì dùng Veo nếu có API Key)</option>
                    <option value="browser">Chỉ chạy qua Google Flow trên Chrome Email Google</option>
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

              <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn primary" onClick={() => void saveFlow()} disabled={savingFlow}>
                  <Check style={{ width: 14, height: 14 }} />
                  {savingFlow ? 'Đang lưu…' : 'Lưu AI Flow'}
                </button>
              </div>
            </div>
          </div>
        )}

        {activeProvider === 'happywan' && (
          <div className="gw-ai-pane">
            <header className="st-panel-head">
              <div>
                <div className="row wrap" style={{ gap: 8 }}>
                  <Clapperboard style={{ width: 17, height: 17, color: '#ea580c' }} />
                  <h2>Kết nối HappyWan AI (Video Alibaba dài tới 45s · Native Audio)</h2>
                  <span className={`badge ${conn?.happywan_configured && conn?.happywan_enabled ? 'green' : 'neutral'}`}>
                    {conn?.happywan_configured && conn?.happywan_enabled
                      ? `API Sẵn sàng (${conn.happywan_key_hint})`
                      : conn?.happywan_configured
                      ? 'Đã lưu Key (đang tắt)'
                      : 'Chưa cấu hình API Key'}
                  </span>
                </div>
                <p className="tiny muted">
                  Tạo video dài một mạch tới 45 giây (1080p, có âm thanh gốc &amp; nhận tới 70 ảnh/clip tham chiếu nhân vật).
                  Chạy 24/7 trên VPS qua API Key Alibaba Cloud Model Studio (DashScope) hoặc nhà cung cấp trung gian.
                </p>
              </div>
              <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
                <span className="tiny strong">{happywanEnabled ? 'Đang bật' : 'Đang tắt'}</span>
                <input
                  type="checkbox"
                  className="switch"
                  aria-label="Bật tắt HappyWan AI"
                  checked={happywanEnabled}
                  onChange={(e) => setHappywanEnabled(e.target.checked)}
                />
              </label>
            </header>

            <div className="st-panel-body stack" style={{ gap: 12 }}>
              <ol className="fbp-guide">
                <li>
                  <b>Bước 1 — Lấy API Key:</b> Truy cập{' '}
                  <a
                    href="https://modelstudio.console.alibabacloud.com/?tab=globalset#/efm/api_key"
                    target="_blank"
                    rel="noreferrer"
                    className="zo-text-link"
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}
                  >
                    Alibaba Cloud Model Studio (DashScope)
                    <ExternalLink style={{ width: 12, height: 12 }} />
                  </a>{' '}
                  → đăng nhập tài khoản Alibaba Cloud → chọn vùng <b>Singapore (International)</b> → vào mục <b>API Keys</b> →
                  bấm <b>Create API Key</b> (key bắt đầu bằng <code>sk-...</code>).
                </li>
                <li>
                  <b>Bước 2 — Kích hoạt dịch vụ &amp; nạp hạn mức:</b> Bật kích hoạt <b>Model Studio</b> (được tặng hạn mức miễn
                  phí ban đầu hoặc nạp thanh toán theo lượt). Nếu dùng cổng trung gian (Kie.ai / Krea / Proxy), đổi ô{' '}
                  <b>Base URL</b> tương ứng bên dưới.
                </li>
                <li>
                  <b>Bước 3 — Dán Key &amp; Kiểm tra:</b> Dán API Key vào ô bên dưới → bấm <b>Kiểm tra API Key</b> để xác nhận
                  kết nối → bấm <b>Lưu HappyWan AI</b> (khóa được mã hóa AES-256 trong PostgreSQL).
                </li>
              </ol>

              <div className="st-form-grid2">
                <label className="st-field" style={{ gridColumn: '1 / -1' }}>
                  <span className="row" style={{ gap: 6 }}>
                    <KeyRound style={{ width: 13, height: 13 }} />
                    HappyWan / DashScope API Key
                  </span>
                  <div className="row wrap" style={{ gap: 8 }}>
                    <input
                      type="password"
                      className="field grow"
                      autoComplete="new-password"
                      placeholder={
                        conn?.happywan_configured
                          ? `Đã lưu ${conn.happywan_key_hint} (dán key mới nếu muốn thay)`
                          : 'Dán API Key (bắt đầu bằng sk-...)'
                      }
                      value={happywanApiKey}
                      onChange={(e) => setHappywanApiKey(e.target.value)}
                    />
                    {conn?.happywan_configured && (
                      <button
                        type="button"
                        className="btn ghost sm"
                        disabled={savingHappywan}
                        onClick={() => void saveHappyWan(true)}
                      >
                        <Trash2 style={{ width: 14, height: 14 }} />
                        Xóa Key
                      </button>
                    )}
                  </div>
                </label>

                <label className="st-field">
                  <span>Model HappyWan mặc định</span>
                  <select className="field" value={happywanModel} onChange={(e) => setHappywanModel(e.target.value)}>
                    <option value="happywan-prime">happywan-prime (Nhanh · 45s · Native Audio)</option>
                    <option value="happywan">happywan (Chuẩn chất lượng cao 1080p)</option>
                    <option value="wan2.6-t2v">wan2.6-t2v (Text-to-Video Wan)</option>
                    <option value="wan2.6-i2v">wan2.6-i2v (Image-to-Video Wan)</option>
                  </select>
                </label>

                <label className="st-field">
                  <span>Base URL API</span>
                  <input
                    type="url"
                    className="field"
                    value={happywanBaseUrl}
                    onChange={(e) => setHappywanBaseUrl(e.target.value)}
                    placeholder="https://dashscope-intl.aliyuncs.com/compatible-mode/v1"
                  />
                </label>
              </div>

              {happywanTestInfo && (
                <div
                  className="bpp-login"
                  style={
                    happywanTestInfo.ok
                      ? { background: '#f0faf4', borderColor: '#bbe5cb', color: '#166534' }
                      : undefined
                  }
                >
                  <span className="small">{happywanTestInfo.text}</span>
                </div>
              )}

              <div className="row wrap" style={{ justifyContent: 'space-between', gap: 10 }}>
                <a
                  href="https://modelstudio.console.alibabacloud.com/?tab=globalset#/efm/api_key"
                  target="_blank"
                  rel="noreferrer"
                  className="zo-text-link"
                >
                  Mở trang lấy API Key Alibaba Model Studio
                  <ExternalLink style={{ width: 13, height: 13 }} />
                </a>
                <div className="row wrap" style={{ gap: 8 }}>
                  {(happywanApiKey.trim() || conn?.happywan_configured) && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => void testHappyWan()}
                      disabled={testingHappywan || savingHappywan}
                    >
                      <RefreshCw style={{ width: 14, height: 14 }} />
                      {testingHappywan ? 'Đang kiểm tra…' : 'Kiểm tra API Key'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => void saveHappyWan(false)}
                    disabled={savingHappywan}
                  >
                    <Check style={{ width: 14, height: 14 }} />
                    {savingHappywan ? 'Đang lưu…' : 'Lưu HappyWan AI'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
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
                <th>Song song</th>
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
                    <td className="gw-cell gw-cell-limit" data-label="Song song">
                      {u.ai === 'antigravity' || u.ai === 'flow' ? (
                        <span className="tiny muted">1 luồng</span>
                      ) : (
                        <input
                          type="number"
                          min={1}
                          max={10}
                          className="field st-num-input gw-limit-input"
                          style={{ width: 68 }}
                          aria-label={`Số việc song song tối đa của ${u.label}`}
                          value={concLimits[u.ai] ?? '4'}
                          onChange={(e) => setConcLimits((p) => ({ ...p, [u.ai]: e.target.value }))}
                        />
                      )}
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
