import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Clock,
  Copy,
  Edit3,
  Film,
  Layers,
  Mail,
  MessageCircle,
  Play,
  Plus,
  Power,
  Search,
  Share2,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/context/ToastContext';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { formatDateVi } from '@/lib/utils';
import type { TaskTemplate, TaskTemplateStep, TemplateCategory } from '@/types';

const CATEGORY_META: Record<TemplateCategory, { label: string; color: string; icon: React.ComponentType<{ className?: string }> }> = {
  video: { label: 'Video', color: 'purple', icon: Film },
  bai_fanpage: { label: 'Bài Fanpage', color: 'blue', icon: Share2 },
  zalo_campaign: { label: 'Chiến dịch Zalo', color: 'cyan', icon: MessageCircle },
  email: { label: 'Email', color: 'amber', icon: Mail },
  khac: { label: 'Khác', color: 'gray', icon: Layers },
};

const VAR_LABELS: Record<string, { label: string; placeholder: string; type?: 'text' | 'number' }> = {
  chu_de: { label: 'Chủ đề', placeholder: 'VD: Khuyến mãi đặt xe dịp Tết 2027' },
  thoi_luong: { label: 'Thời lượng (giây, tối đa 120s)', placeholder: 'VD: 30', type: 'number' },
  so_luong: { label: 'Số lượng', placeholder: 'VD: 3', type: 'number' },
  doi_tuong: { label: 'Đối tượng nhận (chỉ gửi đúng người này)', placeholder: 'VD: Nhóm khách Hot CRM hoặc SĐT cụ thể' },
  kenh: { label: 'Kênh', placeholder: 'VD: Fanpage SocGO' },
  ghi_chu: { label: 'Ghi chú thêm', placeholder: 'VD: Tông giọng thân thiện' },
};

const EMPTY_STEP: TaskTemplateStep = {
  title: '',
  department: 'AI Marketing',
  assignee_name: 'AI Content',
  executor: 'claude',
  autonomy: 'green',
  prompt_template: '',
  depends_on_index: [],
};

interface FormState {
  code: string;
  name: string;
  description: string;
  category: TemplateCategory;
  estimated_minutes: number;
  required_vars_text: string;
  enabled: boolean;
  steps: TaskTemplateStep[];
}

function defaultForm(): FormState {
  return {
    code: '',
    name: '',
    description: '',
    category: 'khac',
    estimated_minutes: 30,
    required_vars_text: 'chu_de',
    enabled: true,
    steps: [{ ...EMPTY_STEP }],
  };
}

function todayVn(): string {
  return new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
}

export function TemplatesPage() {
  const { showToast } = useToast();
  const navigate = useNavigate();

  const [items, setItems] = useState<TaskTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [categoryFilter, setCategoryFilter] = useState<'all' | TemplateCategory>('all');
  const [query, setQuery] = useState('');

  // Create / Edit modal
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<TaskTemplate | null>(null);
  const [form, setForm] = useState<FormState>(defaultForm());
  const [saving, setSaving] = useState(false);

  // Run Trial modal
  const [runTarget, setRunTarget] = useState<TaskTemplate | null>(null);
  const [runVars, setRunVars] = useState<Record<string, string>>({});
  const [runDueDate, setRunDueDate] = useState(todayVn());
  const [running, setRunning] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await api.listTemplates(false);
      setItems(list);
    } catch (err) {
      showToast(`Lỗi tải Mẫu việc: ${err instanceof Error ? err.message : ''}`);
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((tpl) => {
      if (categoryFilter !== 'all' && tpl.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        tpl.code.toLowerCase().includes(q) ||
        tpl.name.toLowerCase().includes(q) ||
        tpl.description.toLowerCase().includes(q)
      );
    });
  }, [items, categoryFilter, query]);

  const stats = useMemo(() => {
    const enabledCount = items.filter((i) => i.enabled).length;
    const totalUsage = items.reduce((s, i) => s + (i.usage_count || 0), 0);
    return { total: items.length, enabled: enabledCount, usage: totalUsage };
  }, [items]);

  const openCreate = () => {
    setEditing(null);
    setForm(defaultForm());
    setFormOpen(true);
  };

  const openEdit = (tpl: TaskTemplate) => {
    setEditing(tpl);
    setForm({
      code: tpl.code,
      name: tpl.name,
      description: tpl.description || '',
      category: tpl.category,
      estimated_minutes: tpl.estimated_minutes || 30,
      required_vars_text: (tpl.required_vars || []).join(', '),
      enabled: tpl.enabled,
      steps:
        tpl.steps && tpl.steps.length > 0
          ? tpl.steps.map((s) => ({ ...s, depends_on_index: [...(s.depends_on_index || [])] }))
          : [{ ...EMPTY_STEP }],
    });
    setFormOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = form.code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_');
    if (!code || !form.name.trim()) {
      showToast('Vui lòng nhập Mã mẫu và Tên mẫu');
      return;
    }
    const cleanSteps = form.steps
      .filter((s) => s.title.trim())
      .map((s) => ({
        ...s,
        title: s.title.trim(),
        prompt_template: s.prompt_template.trim() || s.title.trim(),
      }));
    if (cleanSteps.length === 0) {
      showToast('Cần ít nhất 1 bước thực hiện');
      return;
    }
    const required_vars = form.required_vars_text
      .split(/[,\s]+/)
      .map((v) => v.replace(/[{}]/g, '').trim())
      .filter(Boolean);

    setSaving(true);
    try {
      const payload = {
        code,
        name: form.name.trim(),
        description: form.description.trim(),
        category: form.category,
        estimated_minutes: Math.max(1, Number(form.estimated_minutes) || 30),
        required_vars,
        enabled: form.enabled,
        steps: cleanSteps,
      };
      if (editing) {
        await api.updateTemplate(editing.id, payload);
        showToast(`Đã cập nhật mẫu ${code}`);
      } else {
        await api.createTemplate(payload);
        showToast(`Đã tạo mẫu ${code}`);
      }
      setFormOpen(false);
      await load();
    } catch (err) {
      showToast(`Không thể lưu mẫu: ${err instanceof Error ? err.message : ''}`);
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (tpl: TaskTemplate) => {
    try {
      await api.updateTemplate(tpl.id, { enabled: !tpl.enabled });
      setItems((prev) => prev.map((x) => (x.id === tpl.id ? { ...x, enabled: !tpl.enabled } : x)));
      showToast(`${tpl.code}: ${!tpl.enabled ? 'Đã bật' : 'Đã tắt'}`);
    } catch (err) {
      showToast(`Không đổi được trạng thái: ${err instanceof Error ? err.message : ''}`);
    }
  };

  const handleDuplicate = async (tpl: TaskTemplate) => {
    try {
      const copy = await api.duplicateTemplate(tpl.id);
      showToast(`Đã nhân bản thành ${copy.code}`);
      await load();
    } catch (err) {
      showToast(`Không thể nhân bản: ${err instanceof Error ? err.message : ''}`);
    }
  };

  const handleDelete = async (tpl: TaskTemplate) => {
    if (!window.confirm(`Xoá mẫu việc "${tpl.code} — ${tpl.name}"?`)) return;
    try {
      await api.deleteTemplate(tpl.id);
      setItems((prev) => prev.filter((x) => x.id !== tpl.id));
      showToast(`Đã xoá mẫu ${tpl.code}`);
    } catch (err) {
      showToast(`Không thể xoá mẫu: ${err instanceof Error ? err.message : ''}`);
    }
  };

  const openRunModal = (tpl: TaskTemplate) => {
    const initial: Record<string, string> = {};
    for (const v of tpl.required_vars || []) {
      if (v === 'thoi_luong') initial[v] = '30';
      else if (v === 'so_luong') initial[v] = '3';
      else initial[v] = '';
    }
    setRunVars(initial);
    setRunDueDate(todayVn());
    setRunTarget(tpl);
  };

  const handleRunSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!runTarget) return;
    for (const v of runTarget.required_vars || []) {
      if (!String(runVars[v] || '').trim()) {
        showToast(`Vui lòng nhập biến {${v}}`);
        return;
      }
    }
    if (runTarget.category === 'video' && runVars.thoi_luong) {
      const dur = Number(runVars.thoi_luong);
      if (!Number.isFinite(dur) || dur < 1 || dur > 120) {
        showToast('Giới hạn video Flow (Veo 3.1): tối đa 120 giây. Hãy chia thành nhiều video riêng.');
        return;
      }
    }
    setRunning(true);
    try {
      const res = await api.runTemplate(runTarget.id, {
        bien: runVars,
        han_chot: runDueDate || null,
      });
      showToast(`Đã chạy mẫu ${runTarget.code} → tạo dự án ${res.project.code} (${res.tasks.length} phiếu)`);
      setRunTarget(null);
      await load();
      navigate(`/projects/${res.project.id}`);
    } catch (err) {
      showToast(`Chạy thử thất bại: ${err instanceof Error ? err.message : ''}`);
    } finally {
      setRunning(false);
    }
  };

  const updateStep = (idx: number, patch: Partial<TaskTemplateStep>) => {
    setForm((prev) => ({
      ...prev,
      steps: prev.steps.map((s, i) => (i === idx ? { ...s, ...patch } : s)),
    }));
  };

  const addStep = () => {
    setForm((prev) => ({
      ...prev,
      steps: [...prev.steps, { ...EMPTY_STEP, depends_on_index: prev.steps.length > 0 ? [prev.steps.length - 1] : [] }],
    }));
  };

  const removeStep = (idx: number) => {
    setForm((prev) => ({
      ...prev,
      steps: prev.steps
        .filter((_, i) => i !== idx)
        .map((s) => ({
          ...s,
          depends_on_index: (s.depends_on_index || [])
            .filter((d) => d !== idx)
            .map((d) => (d > idx ? d - 1 : d)),
        })),
    }));
  };

  const runDurationNum = runVars.thoi_luong ? Number(runVars.thoi_luong) : 0;
  const runSceneCount = runDurationNum > 0 ? Math.ceil(runDurationNum / 8) : 0;

  return (
    <div className="tpl-page m-bleed">
      <div className="pagehead">
        <div>
          <div className="eyebrow">ĐIỀU HÀNH</div>
          <h1>Mẫu việc sẵn</h1>
          <p>
            Lưu sẵn quy trình việc hay làm. Chỉ cần nhắn AI CEO kiểu <strong>&ldquo;làm video mẫu VIDEO30 chủ đề Tết&rdquo;</strong> để chạy ngay, không cần lập kế hoạch lại.
          </p>
        </div>
        <button type="button" className="btn primary" onClick={openCreate}>
          <Plus className="icon" />
          Tạo mẫu mới
        </button>
      </div>

      {/* KPI Strip */}
      <div className="tpl-kpi-strip">
        <div className="tpl-kpi-card">
          <span className="zg-kpi-ico blue" aria-hidden="true">
            <Layers style={{ width: 17, height: 17 }} />
          </span>
          <div className="tpl-kpi-body">
            <div className="tiny muted">Tổng mẫu việc</div>
            <div className="tpl-kpi-val">{stats.total}</div>
          </div>
        </div>
        <div className="tpl-kpi-card">
          <span className="zg-kpi-ico green" aria-hidden="true">
            <Sparkles style={{ width: 17, height: 17 }} />
          </span>
          <div className="tpl-kpi-body">
            <div className="tiny muted">Đang bật cho CEO</div>
            <div className="tpl-kpi-val is-green">{stats.enabled}</div>
          </div>
        </div>
        <div className="tpl-kpi-card">
          <span className="zg-kpi-ico purple" aria-hidden="true">
            <Zap style={{ width: 17, height: 17 }} />
          </span>
          <div className="tpl-kpi-body">
            <div className="tiny muted">Tổng lượt đã chạy</div>
            <div className="tpl-kpi-val is-blue">{stats.usage}</div>
          </div>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="tpl-toolbar">
        <div className="tpl-pills" role="tablist" aria-label="Lọc theo loại mẫu">
          <button
            type="button"
            className={`tpl-pill ${categoryFilter === 'all' ? 'active' : ''}`}
            onClick={() => setCategoryFilter('all')}
          >
            Tất cả ({items.length})
          </button>
          {(Object.keys(CATEGORY_META) as TemplateCategory[]).map((cat) => {
            const count = items.filter((i) => i.category === cat).length;
            return (
              <button
                key={cat}
                type="button"
                className={`tpl-pill ${categoryFilter === cat ? 'active' : ''}`}
                onClick={() => setCategoryFilter(cat)}
              >
                {CATEGORY_META[cat].label} ({count})
              </button>
            );
          })}
        </div>
        <div className="tpl-search-wrap">
          <Search className="tpl-search-ico" />
          <input
            type="search"
            className="field tpl-search-input"
            placeholder="Tìm theo mã mẫu, tên, mô tả..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>

      {/* Cards Grid */}
      {loading ? (
        <div className="card" style={{ padding: 32, textAlign: 'center' }}>
          Đang tải danh sách Mẫu việc...
        </div>
      ) : filtered.length === 0 ? (
        <div className="card" style={{ padding: 36, textAlign: 'center' }}>
          <Sparkles className="icon" style={{ width: 28, height: 28, margin: '0 auto 8px', color: 'var(--muted)' }} />
          <div className="strong">Chưa có mẫu việc phù hợp</div>
          <p className="tiny muted" style={{ marginTop: 4 }}>
            Thử đổi bộ lọc hoặc tạo một mẫu việc mới để AI CEO dùng lại nhiều lần.
          </p>
        </div>
      ) : (
        <div className="tpl-grid">
          {filtered.map((tpl) => {
            const meta = CATEGORY_META[tpl.category] || CATEGORY_META.khac;
            const CatIcon = meta.icon;
            return (
              <article key={tpl.id} className={`card tpl-card ${tpl.enabled ? '' : 'is-disabled'}`}>
                <div className="tpl-card-head">
                  <div className="tpl-card-badges">
                    <span className="tpl-code-chip">{tpl.code}</span>
                    <span className={`badge ${meta.color === 'cyan' ? 'blue' : meta.color}`}>
                      <CatIcon className="tpl-cat-ico" />
                      {meta.label}
                    </span>
                  </div>
                  <button
                    type="button"
                    className={`tpl-toggle-btn ${tpl.enabled ? 'on' : 'off'}`}
                    onClick={() => void handleToggle(tpl)}
                    title={tpl.enabled ? 'Đang bật — bấm để tắt' : 'Đang tắt — bấm để bật'}
                  >
                    <Power style={{ width: 13, height: 13 }} />
                    <span>{tpl.enabled ? 'Bật' : 'Tắt'}</span>
                  </button>
                </div>

                <h3 className="tpl-card-title">{tpl.name}</h3>
                {tpl.description && <p className="tpl-card-desc">{tpl.description}</p>}

                {/* Required Vars */}
                {tpl.required_vars && tpl.required_vars.length > 0 && (
                  <div className="tpl-vars-row">
                    <span className="tiny muted">Biến:</span>
                    {tpl.required_vars.map((v) => (
                      <code key={v} className="tpl-var-chip">{`{${v}}`}</code>
                    ))}
                  </div>
                )}

                {/* Steps Preview */}
                <div className="tpl-steps-box">
                  {(tpl.steps || []).map((st, idx) => (
                    <div key={idx} className="tpl-step-line">
                      <span className="tpl-step-num">{idx + 1}</span>
                      <span className="tpl-step-text truncate" title={st.title}>
                        {st.title}
                      </span>
                      <span className="tpl-step-meta">
                        {st.assignee_name || st.department || 'AI'}
                        {st.executor ? ` · ${st.executor}` : ''}
                      </span>
                    </div>
                  ))}
                </div>

                {/* Meta + Actions */}
                <div className="tpl-card-foot">
                  <div className="tpl-card-stats">
                    <span>
                      <Clock style={{ width: 12, height: 12 }} /> ~{tpl.estimated_minutes}p
                    </span>
                    <span>Đã dùng: <strong>{tpl.usage_count}</strong></span>
                    {tpl.last_used_at && <span>Gần nhất: {formatDateVi(tpl.last_used_at)}</span>}
                  </div>
                  <div className="tpl-card-actions">
                    <button
                      type="button"
                      className="btn primary sm"
                      onClick={() => openRunModal(tpl)}
                      title="Nhập biến và chạy ngay"
                    >
                      <Play style={{ width: 13, height: 13 }} />
                      Chạy thử
                    </button>
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => openEdit(tpl)}
                      title="Sửa mẫu"
                      aria-label="Sửa mẫu"
                    >
                      <Edit3 style={{ width: 13, height: 13 }} />
                    </button>
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => void handleDuplicate(tpl)}
                      title="Nhân bản mẫu"
                      aria-label="Nhân bản mẫu"
                    >
                      <Copy style={{ width: 13, height: 13 }} />
                    </button>
                    <button
                      type="button"
                      className="btn sm tpl-del-btn"
                      onClick={() => void handleDelete(tpl)}
                      title="Xoá mẫu"
                      aria-label="Xoá mẫu"
                    >
                      <Trash2 style={{ width: 13, height: 13 }} />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Modal Chạy thử */}
      <Dialog open={Boolean(runTarget)} onOpenChange={(open) => !open && setRunTarget(null)}>
        <DialogContent
          title={runTarget ? `Chạy thử mẫu ${runTarget.code}` : 'Chạy thử mẫu'}
          description={runTarget?.name || ''}
        >
          {runTarget && (
            <form onSubmit={handleRunSubmit} className="stack" style={{ gap: 14 }}>
              {(runTarget.required_vars || []).map((v) => {
                const info = VAR_LABELS[v] || { label: `Biến {${v}}`, placeholder: `Nhập giá trị cho {${v}}` };
                return (
                  <label key={v} className="field-group">
                    <span className="field-label">
                      {info.label} <code className="tpl-var-chip">{`{${v}}`}</code>
                    </span>
                    <input
                      type={info.type || 'text'}
                      className="field"
                      min={v === 'thoi_luong' ? 1 : undefined}
                      max={v === 'thoi_luong' ? 120 : undefined}
                      placeholder={info.placeholder}
                      value={runVars[v] || ''}
                      onChange={(e) => setRunVars((prev) => ({ ...prev, [v]: e.target.value }))}
                      required
                    />
                  </label>
                );
              })}

              {runTarget.category === 'video' && runVars.thoi_luong && (
                <div className={`tpl-flow-hint ${runDurationNum > 120 ? 'is-err' : ''}`}>
                  {runDurationNum > 120 ? (
                    <>Flow (Veo 3.1) chỉ hỗ trợ tối đa <strong>120 giây</strong>. Vui lòng giảm thời lượng hoặc chia thành nhiều video.</>
                  ) : (
                    <>Flow (Veo 3.1): tự động chia thành <strong>{runSceneCount} cảnh</strong> (tối đa 8 giây/cảnh), nối bằng Extend/Scenebuilder thành 1 file MP4.</>
                  )}
                </div>
              )}

              <label className="field-group">
                <span className="field-label">Hạn chót hoàn thành</span>
                <input
                  type="date"
                  className="field"
                  value={runDueDate}
                  onChange={(e) => setRunDueDate(e.target.value)}
                />
              </label>

              <div className="tiny muted">
                Hệ thống sẽ tự tạo dự án gồm <strong>{runTarget.steps.length} phiếu</strong>, tự duyệt và đưa vào hàng đợi Worker ngay.
              </div>

              <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn" onClick={() => setRunTarget(null)}>
                  Huỷ
                </button>
                <button type="submit" className="btn primary" disabled={running}>
                  <Play className="icon" />
                  {running ? 'Đang tạo...' : 'Chạy ngay'}
                </button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* Modal Tạo / Sửa mẫu */}
      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent
          title={editing ? `Sửa mẫu ${editing.code}` : 'Tạo mẫu việc mới'}
          description="Khai báo biến dạng {chu_de}, {so_luong}, {doi_tuong}, {thoi_luong} để tái sử dụng nhanh."
          className="tpl-editor-dialog"
        >
          <form onSubmit={handleSave} className="stack" style={{ gap: 12 }}>
            <div className="tpl-form-grid">
              <label className="field-group">
                <span className="field-label">Mã mẫu *</span>
                <input
                  className="field"
                  placeholder="VD: VIDEO30, FANPAGE"
                  value={form.code}
                  onChange={(e) => setForm((p) => ({ ...p, code: e.target.value.toUpperCase() }))}
                  required
                />
              </label>
              <label className="field-group">
                <span className="field-label">Loại mẫu</span>
                <select
                  className="field"
                  value={form.category}
                  onChange={(e) => setForm((p) => ({ ...p, category: e.target.value as TemplateCategory }))}
                >
                  {(Object.keys(CATEGORY_META) as TemplateCategory[]).map((cat) => (
                    <option key={cat} value={cat}>
                      {CATEGORY_META[cat].label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="field-group">
              <span className="field-label">Tên mẫu *</span>
              <input
                className="field"
                placeholder="VD: Video quảng cáo 30 giây (Flow Veo 3.1)"
                value={form.name}
                onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                required
              />
            </label>

            <label className="field-group">
              <span className="field-label">Mô tả</span>
              <textarea
                className="field"
                rows={2}
                placeholder="Mô tả ngắn quy trình, lưu ý hoặc giới hạn công cụ..."
                value={form.description}
                onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))}
              />
            </label>

            <div className="tpl-form-grid">
              <label className="field-group">
                <span className="field-label">Biến bắt buộc (cách nhau bằng dấu phẩy)</span>
                <input
                  className="field"
                  placeholder="chu_de, so_luong, doi_tuong"
                  value={form.required_vars_text}
                  onChange={(e) => setForm((p) => ({ ...p, required_vars_text: e.target.value }))}
                />
              </label>
              <label className="field-group">
                <span className="field-label">Thời gian dự kiến (phút)</span>
                <input
                  type="number"
                  min={1}
                  max={14400}
                  className="field"
                  value={form.estimated_minutes}
                  onChange={(e) => setForm((p) => ({ ...p, estimated_minutes: Number(e.target.value) || 30 }))}
                />
              </label>
            </div>

            <div className="tpl-steps-editor">
              <div className="between" style={{ marginBottom: 8 }}>
                <span className="strong small">Các bước thực hiện ({form.steps.length})</span>
                <button type="button" className="btn sm" onClick={addStep}>
                  <Plus style={{ width: 13, height: 13 }} /> Thêm bước
                </button>
              </div>
              <div className="stack" style={{ gap: 10 }}>
                {form.steps.map((st, idx) => (
                  <div key={idx} className="tpl-step-edit-card">
                    <div className="between" style={{ marginBottom: 6 }}>
                      <span className="strong tiny">Bước {idx + 1}</span>
                      {form.steps.length > 1 && (
                        <button
                          type="button"
                          className="btn ghost sm tpl-del-btn"
                          onClick={() => removeStep(idx)}
                        >
                          <Trash2 style={{ width: 12, height: 12 }} /> Xoá bước
                        </button>
                      )}
                    </div>
                    <input
                      className="field"
                      placeholder="Tiêu đề bước (có thể dùng {chu_de}...)"
                      value={st.title}
                      onChange={(e) => updateStep(idx, { title: e.target.value })}
                      required
                    />
                    <div className="tpl-step-edit-row">
                      <input
                        className="field"
                        placeholder="Phòng (VD: AI Marketing)"
                        value={st.department || ''}
                        onChange={(e) => updateStep(idx, { department: e.target.value })}
                      />
                      <input
                        className="field"
                        placeholder="AI nhận (VD: AI Content)"
                        value={st.assignee_name || ''}
                        onChange={(e) => updateStep(idx, { assignee_name: e.target.value })}
                      />
                      <select
                        className="field"
                        value={st.executor || 'claude'}
                        onChange={(e) => updateStep(idx, { executor: e.target.value })}
                      >
                        <option value="claude">claude</option>
                        <option value="chatgpt">chatgpt</option>
                        <option value="gemini">gemini</option>
                        <option value="flow">flow</option>
                        <option value="zalo">zalo</option>
                        <option value="email">email</option>
                        <option value="antigravity">antigravity</option>
                        <option value="browser">browser</option>
                      </select>
                    </div>
                    <textarea
                      className="field"
                      rows={2}
                      placeholder="Prompt mẫu (dùng {chu_de}, {so_luong}, {doi_tuong}, {thoi_luong}, {so_canh}...)"
                      value={st.prompt_template}
                      onChange={(e) => updateStep(idx, { prompt_template: e.target.value })}
                    />
                  </div>
                ))}
              </div>
            </div>

            <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
              <button type="button" className="btn" onClick={() => setFormOpen(false)}>
                Huỷ
              </button>
              <button type="submit" className="btn primary" disabled={saving}>
                {saving ? 'Đang lưu...' : editing ? 'Lưu thay đổi' : 'Tạo mẫu'}
              </button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
