import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Clock,
  Copy,
  Edit3,
  Film,
  HelpCircle,
  Layers,
  Mail,
  MessageCircle,
  MessageSquare,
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
  chu_de: { label: 'Chủ đề / Nội dung chính', placeholder: 'VD: Giới thiệu dịch vụ đặt xe SocGO' },
  thoi_luong: { label: 'Thời lượng (giây, tối đa 120s)', placeholder: 'VD: 30', type: 'number' },
  so_luong: { label: 'Số lượng (nhập số hoặc "tất cả")', placeholder: 'VD: 10 hoặc tất cả' },
  doi_tuong: { label: 'Đối tượng nhận (chỉ gửi đúng người này)', placeholder: 'VD: socgogroup@gmail.com hoặc Bạn bè Zalo' },
  nganh_nghe: { label: 'Ngành nghề (Danh bạ Đối Tác)', placeholder: 'VD: Xây dựng & Nội thất, Vận tải & Logistics, Tất cả' },
  khu_vuc: { label: 'Khu vực / Tỉnh thành', placeholder: 'VD: Hà Nội, TP. Hồ Chí Minh, Miền Bắc, Toàn quốc' },
  tai_khoan_zalo: { label: 'Tài khoản Zalo gửi', placeholder: 'VD: Hải Socgo hoặc Nhật Socgo' },
  ten_nhom: { label: 'Tên nhóm Zalo', placeholder: 'VD: Làm Affiliate AI' },
  nen_tang: { label: 'Nền tảng Mạng xã hội', placeholder: 'VD: Facebook, TikTok hoặc YouTube' },
  lich_chay: { label: 'Lịch chạy định kỳ (giờ VN)', placeholder: 'VD: T2, T4, T6 lúc 08:30' },
  kenh: { label: 'Kênh', placeholder: 'VD: Fanpage SocGO' },
  ghi_chu: { label: 'Ghi chú thêm', placeholder: 'VD: Tông giọng thân thiện' },
};

type DeadlinePreset = 'urgent' | 'today' | 'tomorrow' | '3days' | 'weekend' | 'custom';

function addDaysVn(days: number): string {
  return new Date(Date.now() + 7 * 3600_000 + days * 86_400_000).toISOString().slice(0, 10);
}

function getWeekendVn(): string {
  const vnNow = new Date(Date.now() + 7 * 3600_000);
  const dow = vnNow.getUTCDay(); // 0=CN..6=T7
  const diff = dow === 0 ? 0 : 7 - dow;
  return addDaysVn(diff);
}

function formatDeadlinePreset(preset: DeadlinePreset, estMin: number, customDate: string): { due: string; label: string } {
  if (preset === 'urgent') {
    const mins = Math.max(10, estMin || 15);
    const target = new Date(Date.now() + 7 * 3600_000 + mins * 60_000);
    const hhmm = target.toISOString().slice(11, 16);
    return { due: todayVn(), label: `Gấp — hoàn thành trong ~${mins} phút (trước ${hhmm} hôm nay)` };
  }
  if (preset === 'today') return { due: todayVn(), label: `Trong hôm nay (${todayVn()})` };
  if (preset === 'tomorrow') return { due: addDaysVn(1), label: `Ngày mai (${addDaysVn(1)})` };
  if (preset === '3days') return { due: addDaysVn(3), label: `Trong 3 ngày tới (${addDaysVn(3)})` };
  if (preset === 'weekend') {
    const d = getWeekendVn();
    return { due: d, label: `Cuối tuần này (${d})` };
  }
  return { due: customDate || todayVn(), label: `Hạn ngày ${customDate || todayVn()}` };
}

const QUICK_VAR_OPTIONS: Array<{ key: string; label: string }> = [
  { key: 'chu_de', label: 'Chủ đề' },
  { key: 'so_luong', label: 'Số lượng' },
  { key: 'nganh_nghe', label: 'Ngành nghề' },
  { key: 'khu_vuc', label: 'Khu vực' },
  { key: 'tai_khoan_zalo', label: 'Tài khoản Zalo' },
  { key: 'ten_nhom', label: 'Tên nhóm Zalo' },
  { key: 'nen_tang', label: 'Nền tảng MXH' },
  { key: 'doi_tuong', label: 'Đối tượng nhận' },
  { key: 'lich_chay', label: 'Lịch chạy' },
  { key: 'thoi_luong', label: 'Thời lượng (s)' },
];

const DEPARTMENT_OPTIONS = [
  'AI Marketing',
  'AI Sales',
  'AI Tech',
  'AI Tài chính – Kế toán',
  'AI CEO',
];

const ASSIGNEE_OPTIONS = [
  'AI Content',
  'AI Designer',
  'AI Video',
  'AI Marketing',
  'AI Sales',
  'AI tìm khách',
  'AI CSKH',
  'AI Tech',
  'AI Frontend',
  'AI Backend',
  'AI CEO',
];

const EXECUTOR_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'chatgpt', label: 'ChatGPT · Soạn nội dung' },
  { value: 'gemini', label: 'Gemini · Tạo ảnh / Phân tích' },
  { value: 'flow', label: 'AI Flow · Tạo Video' },
  { value: 'claude', label: 'Claude · Điều phối / Tổng hợp' },
  { value: 'zalo', label: 'Kênh Zalo nội bộ' },
  { value: 'email', label: 'Kênh Email nội bộ' },
  { value: 'antigravity', label: 'Antigravity · Code / Giao diện' },
  { value: 'browser', label: 'Trình duyệt tự động' },
];

function slugifyTemplateCode(name: string): string {
  return (name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 28);
}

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

  // Run modal
  const [runTarget, setRunTarget] = useState<TaskTemplate | null>(null);
  const [runVars, setRunVars] = useState<Record<string, string>>({});
  const [runDueDate, setRunDueDate] = useState(todayVn());
  const [deadlinePreset, setDeadlinePreset] = useState<DeadlinePreset>('today');
  const [running, setRunning] = useState(false);
  const [showGuide, setShowGuide] = useState(true);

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
      else if (v === 'so_luong') initial[v] = tpl.code.includes('DOI_TAC') ? 'tất cả' : '3';
      else if (v === 'nen_tang') initial[v] = 'Facebook';
      else if (v === 'tai_khoan_zalo') initial[v] = 'Hải Socgo';
      else if (v === 'khu_vuc') initial[v] = 'Hà Nội';
      else if (v === 'lich_chay') initial[v] = 'T2, T4, T6 lúc 08:30';
      else initial[v] = '';
    }
    setRunVars(initial);
    setDeadlinePreset('today');
    setRunDueDate(todayVn());
    setRunTarget(tpl);
  };

  const handleCopyCeoCommand = async (tpl: TaskTemplate) => {
    const varHints = (tpl.required_vars || [])
      .map((v) => `${VAR_LABELS[v]?.label || v}: [...]`)
      .join(', ');
    const cmd = `Chạy mẫu ${tpl.code} (${varHints || tpl.name}), hạn hôm nay.`;
    try {
      await navigator.clipboard.writeText(cmd);
      showToast(`Đã copy lệnh gọi AI CEO cho mẫu ${tpl.code}`);
    } catch {
      showToast(cmd);
    }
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
      const dl = formatDeadlinePreset(deadlinePreset, runTarget.estimated_minutes || 15, runDueDate);
      const res = await api.runTemplate(runTarget.id, {
        bien: runVars,
        han_chot: dl.due,
        deadline_label: dl.label,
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
      <div className="pagehead tpl-pagehead">
        <div className="tpl-pagehead-text">
          <div className="eyebrow">ĐIỀU HÀNH</div>
          <h1>Mẫu việc sẵn</h1>
          <p>
            Quy trình dựng sẵn — nhắn CEO <strong>&ldquo;mẫu VIDEO30...&rdquo;</strong> để chạy ngay.
          </p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <button
            type="button"
            className="btn ghost"
            onClick={() => setShowGuide((v) => !v)}
          >
            <HelpCircle className="icon" />
            <span>{showGuide ? 'Ẩn hướng dẫn' : 'Cách dùng'}</span>
          </button>
          <button type="button" className="btn primary tpl-add-btn" onClick={openCreate}>
            <Plus className="icon" />
            <span>Tạo mẫu</span>
          </button>
        </div>
      </div>

      {showGuide && (
        <section
          className="card"
          style={{
            padding: '12px 16px',
            marginBottom: 14,
            background: 'rgba(0, 86, 224, 0.04)',
            borderColor: 'rgba(0, 86, 224, 0.18)',
          }}
        >
          <div className="between wrap" style={{ gap: 8, marginBottom: 6 }}>
            <strong className="small" style={{ color: 'var(--primary-text, #003cb3)' }}>
              Hướng dẫn sử dụng nhanh — Chỉ cần chọn mẫu, AI CEO tự biết giao cho ai &amp; bám đúng Deadline
            </strong>
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
              gap: 10,
            }}
          >
            <div className="tiny" style={{ lineHeight: 1.5, color: 'var(--ink)' }}>
              <strong>Cách 1 · Chạy 1 chạm ngay tại đây:</strong> Bấm <b>Chạy mẫu</b> → điền 2–3 ô ngắn → chọn nhanh <b>Deadline</b> (Gấp / Hôm nay / Ngày mai…) → hệ thống tự tạo Dự án, giao đúng nhân sự AI &amp; ghi vào luồng chat CEO.
            </div>
            <div className="tiny" style={{ lineHeight: 1.5, color: 'var(--ink)' }}>
              <strong>Cách 2 · Gọi tắt trong Chat AI CEO:</strong> Bấm icon <b>Copy lệnh</b> trên thẻ mẫu hoặc nhắn thẳng: <i>&ldquo;Chạy mẫu EMAIL_DOI_TAC ngành Xây dựng ở Hà Nội, lấy tất cả, hạn hôm nay&rdquo;</i>.
            </div>
          </div>
        </section>
      )}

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
                      title="Nhập biến, chọn Deadline và chạy ngay"
                    >
                      <Play style={{ width: 13, height: 13 }} />
                      Chạy mẫu
                    </button>
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => void handleCopyCeoCommand(tpl)}
                      title="Copy câu lệnh gọi mẫu này trong Chat AI CEO"
                      aria-label="Copy lệnh gọi AI CEO"
                    >
                      <MessageSquare style={{ width: 13, height: 13 }} />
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

              <div className="field-group">
                <span className="field-label">Chọn nhanh Deadline cam kết</span>
                <div className="row wrap" style={{ gap: 6 }}>
                  {(
                    [
                      { id: 'urgent', label: `Gấp (~${runTarget.estimated_minutes || 15}p)` },
                      { id: 'today', label: 'Trong hôm nay' },
                      { id: 'tomorrow', label: 'Ngày mai' },
                      { id: '3days', label: '3 ngày tới' },
                      { id: 'weekend', label: 'Cuối tuần' },
                      { id: 'custom', label: 'Chọn ngày khác' },
                    ] as Array<{ id: DeadlinePreset; label: string }>
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`btn sm ${deadlinePreset === opt.id ? 'primary' : ''}`}
                      onClick={() => {
                        setDeadlinePreset(opt.id);
                        if (opt.id !== 'custom') {
                          setRunDueDate(formatDeadlinePreset(opt.id, runTarget.estimated_minutes || 15, runDueDate).due);
                        }
                      }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                {deadlinePreset === 'custom' && (
                  <input
                    type="date"
                    className="field"
                    style={{ marginTop: 6 }}
                    value={runDueDate}
                    onChange={(e) => setRunDueDate(e.target.value)}
                  />
                )}
                <div className="tiny muted" style={{ marginTop: 4 }}>
                  Cam kết giao cho AI CEO:{' '}
                  <strong>{formatDeadlinePreset(deadlinePreset, runTarget.estimated_minutes || 15, runDueDate).label}</strong>
                </div>
              </div>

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

      {/* Modal Tạo / Sửa mẫu — Chuẩn UI/UX PC & Mobile */}
      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent
          title={editing ? `Chỉnh sửa mẫu ${editing.code}` : 'Tạo mẫu việc mới'}
          description="Thiết lập quy trình mẫu 1 lần — sau này chỉ cần bấm Chạy mẫu hoặc gọi tên mẫu trong Chat AI CEO."
          className="modalbox v2-modal tpl-editor-dialog"
        >
          <form onSubmit={handleSave} className="tpl-ed-form">
            {/* Phần 1: Thông tin cơ bản */}
            <div className="tpl-ed-section">
              <div className="tpl-ed-sec-head">
                <span className="tpl-ed-step-dot">1</span>
                <strong>Thông tin mẫu việc</strong>
              </div>

              <label className="field-group">
                <span className="field-label">Tên mẫu việc *</span>
                <input
                  className="field"
                  placeholder="VD: Gửi Email giới thiệu SocGO theo ngành nghề"
                  value={form.name}
                  onChange={(e) => {
                    const nextName = e.target.value;
                    setForm((p) => ({
                      ...p,
                      name: nextName,
                      code: !editing && (!p.code || p.code === slugifyTemplateCode(p.name))
                        ? slugifyTemplateCode(nextName)
                        : p.code,
                    }));
                  }}
                  required
                />
              </label>

              <div className="tpl-ed-grid3">
                <label className="field-group">
                  <span className="field-label">Mã gọi nhanh *</span>
                  <input
                    className="field"
                    placeholder="VD: EMAIL_B2B"
                    value={form.code}
                    onChange={(e) =>
                      setForm((p) => ({
                        ...p,
                        code: e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, '_'),
                      }))
                    }
                    required
                  />
                </label>

                <label className="field-group">
                  <span className="field-label">Nhóm công việc</span>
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

                <label className="field-group">
                  <span className="field-label">Thời lượng dự kiến (phút)</span>
                  <input
                    type="number"
                    min={1}
                    max={14400}
                    className="field"
                    value={form.estimated_minutes}
                    onChange={(e) => setForm((p) => ({ ...p, estimated_minutes: Number(e.target.value) || 15 }))}
                  />
                </label>
              </div>

              <label className="field-group">
                <span className="field-label">Mô tả ngắn quy trình</span>
                <textarea
                  className="field"
                  rows={2}
                  placeholder="Mô tả ngắn gọn mục đích mẫu này để AI CEO hiểu và chọn đúng khi cần..."
                  value={form.description}
                  onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))}
                />
              </label>
            </div>

            {/* Phần 2: Biến đầu vào chọn 1 chạm */}
            {(() => {
              const selectedVars = form.required_vars_text
                .split(/[,\s]+/)
                .map((v) => v.replace(/[{}]/g, '').trim())
                .filter(Boolean);
              const toggleQuickVar = (key: string) => {
                const exists = selectedVars.includes(key);
                const next = exists
                  ? selectedVars.filter((k) => k !== key)
                  : [...selectedVars, key];
                setForm((p) => ({ ...p, required_vars_text: next.join(', ') }));
              };
              return (
                <div className="tpl-ed-section">
                  <div className="tpl-ed-sec-head">
                    <span className="tpl-ed-step-dot">2</span>
                    <strong>Thông tin cần điền mỗi khi chạy</strong>
                    <span className="tiny muted">Bấm chọn nhanh</span>
                  </div>

                  <div className="tpl-ed-varchips">
                    {QUICK_VAR_OPTIONS.map((opt) => {
                      const active = selectedVars.includes(opt.key);
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          className={`tpl-ed-varchip ${active ? 'active' : ''}`}
                          onClick={() => toggleQuickVar(opt.key)}
                        >
                          <span>{active ? '✓' : '+'}</span>
                          <span>{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  <label className="field-group">
                    <span className="field-label tiny muted">Danh sách biến đã chọn (có thể tự gõ thêm, cách nhau bằng dấu phẩy)</span>
                    <input
                      className="field"
                      placeholder="VD: chu_de, so_luong, nganh_nghe"
                      value={form.required_vars_text}
                      onChange={(e) => setForm((p) => ({ ...p, required_vars_text: e.target.value }))}
                    />
                  </label>
                </div>
              );
            })()}

            {/* Phần 3: Quy trình từng bước */}
            <div className="tpl-ed-section">
              <div className="between wrap" style={{ gap: 8 }}>
                <div className="tpl-ed-sec-head" style={{ marginBottom: 0 }}>
                  <span className="tpl-ed-step-dot">3</span>
                  <strong>Các bước AI thực hiện ({form.steps.length})</strong>
                </div>
                <button type="button" className="btn sm" onClick={addStep}>
                  <Plus style={{ width: 13, height: 13 }} />
                  <span>Thêm bước</span>
                </button>
              </div>

              <div className="stack" style={{ gap: 10 }}>
                {form.steps.map((st, idx) => {
                  const selectedVars = form.required_vars_text
                    .split(/[,\s]+/)
                    .map((v) => v.replace(/[{}]/g, '').trim())
                    .filter(Boolean);
                  const stepAutonomy = st.autonomy === 'red' ? 'red' : 'green';
                  return (
                    <div key={idx} className="tpl-step-edit-card">
                      <div className="between wrap" style={{ gap: 6 }}>
                        <div className="row" style={{ gap: 8 }}>
                          <span className="tpl-step-num">{idx + 1}</span>
                          <strong className="small" style={{ color: 'var(--ink)' }}>
                            Bước {idx + 1}
                          </strong>
                        </div>
                        <div className="row" style={{ gap: 6 }}>
                          <div className="tpl-ed-autonomy">
                            <button
                              type="button"
                              className={`tpl-ed-auto-btn ${stepAutonomy === 'green' ? 'is-green' : ''}`}
                              onClick={() => updateStep(idx, { autonomy: 'green' })}
                            >
                              Tự chạy (Xanh)
                            </button>
                            <button
                              type="button"
                              className={`tpl-ed-auto-btn ${stepAutonomy === 'red' ? 'is-red' : ''}`}
                              onClick={() => updateStep(idx, { autonomy: 'red' })}
                            >
                              Cần duyệt (Đỏ)
                            </button>
                          </div>
                          {form.steps.length > 1 && (
                            <button
                              type="button"
                              className="btn ghost sm tpl-del-btn"
                              onClick={() => removeStep(idx)}
                              title="Xóa bước này"
                            >
                              <Trash2 style={{ width: 13, height: 13 }} />
                            </button>
                          )}
                        </div>
                      </div>

                      <label className="field-group">
                        <span className="field-label tiny">Tên bước thực hiện *</span>
                        <input
                          className="field"
                          placeholder="VD: Soạn nội dung email cho đối tác {nganh_nghe}"
                          value={st.title}
                          onChange={(e) => updateStep(idx, { title: e.target.value })}
                          required
                        />
                      </label>

                      <div className="tpl-step-edit-row">
                        <label className="field-group">
                          <span className="field-label tiny">Phòng ban</span>
                          <select
                            className="field"
                            value={DEPARTMENT_OPTIONS.includes(st.department || '') ? st.department : 'AI Marketing'}
                            onChange={(e) => updateStep(idx, { department: e.target.value })}
                          >
                            {DEPARTMENT_OPTIONS.map((d) => (
                              <option key={d} value={d}>
                                {d}
                              </option>
                            ))}
                          </select>
                        </label>

                        <label className="field-group">
                          <span className="field-label tiny">Nhân sự AI phụ trách</span>
                          <select
                            className="field"
                            value={ASSIGNEE_OPTIONS.includes(st.assignee_name || '') ? st.assignee_name : 'AI Content'}
                            onChange={(e) => updateStep(idx, { assignee_name: e.target.value })}
                          >
                            {ASSIGNEE_OPTIONS.map((a) => (
                              <option key={a} value={a}>
                                {a}
                              </option>
                            ))}
                          </select>
                        </label>

                        <label className="field-group">
                          <span className="field-label tiny">Công cụ thực hiện</span>
                          <select
                            className="field"
                            value={st.executor || 'chatgpt'}
                            onChange={(e) => updateStep(idx, { executor: e.target.value })}
                          >
                            {EXECUTOR_OPTIONS.map((ex) => (
                              <option key={ex.value} value={ex.value}>
                                {ex.label}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>

                      <div className="field-group">
                        <div className="between wrap" style={{ gap: 6 }}>
                          <span className="field-label tiny">Hướng dẫn chi tiết cho AI</span>
                          {selectedVars.length > 0 && (
                            <div className="row wrap" style={{ gap: 4 }}>
                              {selectedVars.slice(0, 6).map((v) => (
                                <button
                                  key={v}
                                  type="button"
                                  className="tpl-ed-insert-var"
                                  title={`Chèn {${v}} vào hướng dẫn`}
                                  onClick={() =>
                                    updateStep(idx, {
                                      prompt_template: `${st.prompt_template}${st.prompt_template ? ' ' : ''}{${v}}`,
                                    })
                                  }
                                >
                                  +{`{${v}}`}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                        <textarea
                          className="field"
                          rows={2}
                          placeholder="Mô tả rõ yêu cầu, giọng văn, giới hạn để AI làm chuẩn ngay lần đầu..."
                          value={st.prompt_template}
                          onChange={(e) => updateStep(idx, { prompt_template: e.target.value })}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="tpl-ed-footer">
              <button type="button" className="btn" onClick={() => setFormOpen(false)}>
                Hủy
              </button>
              <button type="submit" className="btn primary" disabled={saving}>
                {saving ? 'Đang lưu...' : editing ? 'Lưu thay đổi' : 'Tạo mẫu việc'}
              </button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
