import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CalendarClock,
  CheckCircle2,
  Clock,
  History,
  Loader2,
  PauseCircle,
  Pencil,
  Play,
  Plus,
  Repeat,
  Trash2,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { formatDateVi, formatTimeVi } from '@/lib/utils';
import type { Agent, Department, RecurringFrequency, RecurringTask, RecurringTaskRun } from '@/types';

const WEEKDAY_LABELS: Record<number, string> = {
  1: 'T2',
  2: 'T3',
  3: 'T4',
  4: 'T5',
  5: 'T6',
  6: 'T7',
  7: 'CN',
};

function describeSchedule(rt: RecurringTask): string {
  if (rt.frequency === 'daily') return `Hằng ngày · ${rt.run_time}`;
  if (rt.frequency === 'weekly') {
    const days = (rt.days_of_week || [1]).map((d) => WEEKDAY_LABELS[d] || `T${d + 1}`).join(', ');
    return `Hằng tuần (${days}) · ${rt.run_time}`;
  }
  return `Hằng tháng (ngày ${rt.day_of_month || 1}) · ${rt.run_time}`;
}

function formatDateTimeVn(iso: string | null | undefined): string {
  if (!iso) return '—';
  return `${formatTimeVi(iso)} · ${formatDateVi(iso)}`;
}

const EMPTY_FORM = {
  title: '',
  description: '',
  department_id: '',
  agent_id: '',
  frequency: 'weekly' as RecurringFrequency,
  days_of_week: [1] as number[],
  day_of_month: 1,
  run_time: '08:00',
  start_date: new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10),
  end_date: '',
  enabled: true,
};

export function RecurringTasksPage() {
  const { showToast } = useToast();
  const [items, setItems] = useState<RecurringTask[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Create / Edit Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);

  // Run History Modal
  const [historyTask, setHistoryTask] = useState<RecurringTask | null>(null);
  const [runs, setRuns] = useState<RecurringTaskRun[]>([]);
  const [loadingRuns, setLoadingRuns] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const [list, agentRes] = await Promise.all([
        api.listRecurringTasks(),
        api.listAgents().catch(() => ({ data: [] as Agent[], departments: [] as Department[] })),
      ]);
      setItems(list);
      setAgents(agentRes.data);
      setDepartments(agentRes.departments);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không tải được danh sách việc định kỳ.');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useRealtime(['tasks', 'projects'], loadData);

  const openCreate = () => {
    setEditingId(null);
    setForm({
      ...EMPTY_FORM,
      start_date: new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10),
    });
    setModalOpen(true);
  };

  const openEdit = (rt: RecurringTask) => {
    setEditingId(rt.id);
    setForm({
      title: rt.title,
      description: rt.description || '',
      department_id: rt.department_id || '',
      agent_id: rt.agent_id || '',
      frequency: rt.frequency,
      days_of_week: rt.days_of_week && rt.days_of_week.length > 0 ? rt.days_of_week : [1],
      day_of_month: rt.day_of_month || 1,
      run_time: rt.run_time || '08:00',
      start_date: String(rt.start_date || '').slice(0, 10),
      end_date: rt.end_date ? String(rt.end_date).slice(0, 10) : '',
      enabled: rt.enabled,
    });
    setModalOpen(true);
  };

  const toggleWeekday = (day: number) => {
    setForm((prev) => {
      const has = prev.days_of_week.includes(day);
      const next = has ? prev.days_of_week.filter((d) => d !== day) : [...prev.days_of_week, day].sort((a, b) => a - b);
      return { ...prev, days_of_week: next.length > 0 ? next : [day] };
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.title.trim()) {
      showToast('Vui lòng nhập tiêu đề việc định kỳ.');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        title: form.title.trim(),
        description: form.description.trim(),
        department_id: form.department_id || null,
        agent_id: form.agent_id || null,
        frequency: form.frequency,
        days_of_week: form.frequency === 'weekly' ? form.days_of_week : [],
        day_of_month: form.frequency === 'monthly' ? Number(form.day_of_month) || 1 : null,
        run_time: form.run_time || '08:00',
        start_date: form.start_date,
        end_date: form.end_date || null,
        enabled: form.enabled,
      };
      if (editingId) {
        const updated = await api.updateRecurringTask(editingId, payload);
        setItems((prev) => prev.map((x) => (x.id === editingId ? { ...x, ...updated } : x)));
        showToast('Đã cập nhật việc định kỳ.');
      } else {
        const created = await api.createRecurringTask(payload);
        setItems((prev) => [created, ...prev]);
        showToast('Đã tạo việc định kỳ mới.');
      }
      setModalOpen(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Lưu việc định kỳ thất bại.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (rt: RecurringTask) => {
    setBusyId(rt.id);
    try {
      const updated = await api.updateRecurringTask(rt.id, { enabled: !rt.enabled });
      setItems((prev) => prev.map((x) => (x.id === rt.id ? { ...x, ...updated } : x)));
      showToast(updated.enabled ? `Đã bật "${rt.title}".` : `Đã tạm dừng "${rt.title}".`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không đổi được trạng thái.');
    } finally {
      setBusyId(null);
    }
  };

  const handleRunNow = async (rt: RecurringTask) => {
    setBusyId(rt.id);
    try {
      const res = await api.runRecurringTaskNow(rt.id);
      showToast(res.note || `Đã kích hoạt chạy ngay "${rt.title}".`);
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không kích hoạt được.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (rt: RecurringTask) => {
    if (!window.confirm(`Xóa việc định kỳ "${rt.title}"?`)) return;
    setBusyId(rt.id);
    try {
      await api.deleteRecurringTask(rt.id);
      setItems((prev) => prev.filter((x) => x.id !== rt.id));
      showToast(`Đã xóa "${rt.title}".`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Xóa thất bại.');
    } finally {
      setBusyId(null);
    }
  };

  const openHistory = async (rt: RecurringTask) => {
    setHistoryTask(rt);
    setRuns([]);
    setLoadingRuns(true);
    try {
      const list = await api.getRecurringTaskRuns(rt.id);
      setRuns(list);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không tải được lịch sử chạy.');
    } finally {
      setLoadingRuns(false);
    }
  };

  const activeCount = items.filter((i) => i.enabled).length;

  return (
    <div className="rt-page m-bleed">
      <div className="pagehead bd-pagehead">
        <div>
          <div className="eyebrow">ĐIỀU HÀNH</div>
          <h1>Việc định kỳ</h1>
          <p>
            Lập lịch tự động giao việc cho AI theo ngày, tuần, tháng (giờ Việt Nam) — tới giờ tự tạo phiếu, tự duyệt và hoàn thành trong ngày.
          </p>
        </div>
        <div className="row wrap" style={{ gap: 8 }}>
          <button type="button" className="btn primary" onClick={openCreate}>
            <Plus className="icon" />
            <span>Tạo việc định kỳ</span>
          </button>
        </div>
      </div>

      {/* Compact Summary Strip */}
      <div className="rt-kpi-row">
        <div className="card rt-kpi">
          <span className="zg-kpi-ico blue" aria-hidden="true">
            <CalendarClock style={{ width: 17, height: 17 }} />
          </span>
          <div className="rt-kpi-body">
            <span className="tiny muted">Tổng lịch định kỳ</span>
            <strong>{items.length}</strong>
          </div>
        </div>
        <div className="card rt-kpi">
          <span className="zg-kpi-ico green" aria-hidden="true">
            <CheckCircle2 style={{ width: 17, height: 17 }} />
          </span>
          <div className="rt-kpi-body">
            <span className="tiny muted">Đang bật</span>
            <strong style={{ color: 'var(--success)' }}>{activeCount}</strong>
          </div>
        </div>
        <div className="card rt-kpi">
          <span className="zg-kpi-ico slate" aria-hidden="true">
            <PauseCircle style={{ width: 17, height: 17 }} />
          </span>
          <div className="rt-kpi-body">
            <span className="tiny muted">Đang tạm dừng</span>
            <strong style={{ color: 'var(--muted)' }}>{items.length - activeCount}</strong>
          </div>
        </div>
      </div>

      {/* List */}
      <section className="card bd-main-card">
        {loading ? (
          <div className="empty" style={{ padding: 42 }}>
            <Loader2 className="voice-spin" style={{ width: 20, height: 20, marginBottom: 6 }} />
            <div>Đang tải danh sách việc định kỳ...</div>
          </div>
        ) : items.length === 0 ? (
          <div className="empty" style={{ padding: 48 }}>
            <CalendarClock style={{ width: 32, height: 32, opacity: 0.35, marginBottom: 8 }} />
            <div className="strong small">Chưa có việc định kỳ nào</div>
            <p className="tiny muted" style={{ marginTop: 4, maxWidth: 420 }}>
              Anh có thể bấm <b>Tạo việc định kỳ</b> ở trên hoặc nhắn thẳng cho AI CEO kiểu:{' '}
              <i>"Mỗi sáng thứ 2 lúc 8h đăng 3 bài Fanpage"</i>.
            </p>
          </div>
        ) : (
          <div className="rt-list">
            {items.map((rt) => (
              <article key={rt.id} className={`rt-item ${rt.enabled ? '' : 'is-paused'}`}>
                <div className="rt-item-main">
                  <div className="row wrap" style={{ gap: 8 }}>
                    <strong className="rt-title">{rt.title}</strong>
                    <span className={`badge ${rt.enabled ? 'green' : 'neutral'}`}>
                      {rt.enabled ? 'Đang bật' : 'Tạm dừng'}
                    </span>
                    <span className="badge blue">
                      <Repeat style={{ width: 11, height: 11, marginRight: 4 }} />
                      {describeSchedule(rt)}
                    </span>
                  </div>
                  {rt.description && <p className="tiny muted rt-desc">{rt.description}</p>}
                  <div className="rt-meta">
                    <span>Phụ trách: <b>{rt.assignee_label || 'AI CEO tự phân công'}</b></span>
                    <span>·</span>
                    <span>
                      <Clock style={{ width: 11, height: 11, display: 'inline', marginRight: 3 }} />
                      Chạy kế tiếp: <b>{formatDateTimeVn(rt.next_run_at)}</b>
                    </span>
                    <span>·</span>
                    <span>Gần nhất: {formatDateTimeVn(rt.last_run_at)}</span>
                    {rt.end_date && (
                      <>
                        <span>·</span>
                        <span>Kết thúc: {formatDateVi(rt.end_date)}</span>
                      </>
                    )}
                  </div>
                </div>

                <div className="rt-item-actions">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={rt.enabled}
                    className={`zg-perm-toggle ${rt.enabled ? 'is-on' : 'is-off'}`}
                    disabled={busyId === rt.id}
                    onClick={() => void handleToggle(rt)}
                  >
                    <span className="zg-perm-track" aria-hidden="true">
                      <span className="zg-perm-thumb" />
                    </span>
                    <span className="zg-perm-label">{rt.enabled ? 'Bật' : 'Tắt'}</span>
                  </button>

                  <button
                    type="button"
                    className="btn ghost sm"
                    title="Chạy tạo phiếu ngay bây giờ"
                    disabled={busyId === rt.id}
                    onClick={() => void handleRunNow(rt)}
                  >
                    <Play style={{ width: 13, height: 13 }} />
                    <span>Chạy ngay</span>
                  </button>

                  <button
                    type="button"
                    className="btn ghost sm"
                    title="Xem lịch sử các lần đã chạy"
                    onClick={() => void openHistory(rt)}
                  >
                    <History style={{ width: 13, height: 13 }} />
                    <span>Lịch sử ({rt.runs_count ?? 0})</span>
                  </button>

                  <button type="button" className="btn ghost sm" title="Sửa" onClick={() => openEdit(rt)}>
                    <Pencil style={{ width: 13, height: 13 }} />
                  </button>

                  <button
                    type="button"
                    className="btn ghost sm"
                    style={{ color: 'var(--danger)' }}
                    title="Xóa"
                    disabled={busyId === rt.id}
                    onClick={() => void handleDelete(rt)}
                  >
                    <Trash2 style={{ width: 13, height: 13 }} />
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* Modal Tạo / Sửa Việc định kỳ */}
      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent
          title={editingId ? 'Chỉnh sửa việc định kỳ' : 'Tạo việc định kỳ mới'}
          description="Tới đúng giờ Việt Nam (UTC+7), hệ thống tự động tạo phiếu giao cho AI và tự duyệt."
          className="modalbox v2-modal"
          style={{ maxWidth: 560 }}
        >
          <form className="stack" style={{ gap: 12 }} onSubmit={handleSave}>
            <label className="zjg-field">
              <span>Tiêu đề công việc *</span>
              <input
                className="field"
                required
                value={form.title}
                onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
                placeholder="VD: Đăng 3 bài Fanpage SocGO đầu tuần"
              />
            </label>

            <label className="zjg-field">
              <span>Nội dung / Yêu cầu chi tiết</span>
              <textarea
                className="field"
                rows={3}
                value={form.description}
                onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                placeholder="Mô tả rõ yêu cầu để AI thực hiện đúng chuẩn mỗi kỳ..."
              />
            </label>

            <div className="grid2">
              <label className="zjg-field">
                <span>Phòng ban phụ trách</span>
                <select
                  className="field"
                  value={form.department_id}
                  onChange={(e) => setForm((f) => ({ ...f, department_id: e.target.value }))}
                >
                  <option value="">AI CEO tự phân công</option>
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="zjg-field">
                <span>Nhân sự AI cụ thể (tùy chọn)</span>
                <select
                  className="field"
                  value={form.agent_id}
                  onChange={(e) => setForm((f) => ({ ...f, agent_id: e.target.value }))}
                >
                  <option value="">Tự chọn AI điểm cao nhất phòng</option>
                  {agents
                    .filter((a) => !form.department_id || a.department_id === form.department_id)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.role})
                      </option>
                    ))}
                </select>
              </label>
            </div>

            <div className="grid2">
              <label className="zjg-field">
                <span>Chu kỳ lặp</span>
                <select
                  className="field"
                  value={form.frequency}
                  onChange={(e) => setForm((f) => ({ ...f, frequency: e.target.value as RecurringFrequency }))}
                >
                  <option value="daily">Hằng ngày</option>
                  <option value="weekly">Hằng tuần (theo thứ)</option>
                  <option value="monthly">Hằng tháng (theo ngày)</option>
                </select>
              </label>

              <label className="zjg-field">
                <span>Giờ chạy (giờ Việt Nam)</span>
                <input
                  type="time"
                  className="field"
                  value={form.run_time}
                  onChange={(e) => setForm((f) => ({ ...f, run_time: e.target.value }))}
                />
              </label>
            </div>

            {form.frequency === 'weekly' && (
              <div className="zjg-field">
                <span>Chọn các thứ trong tuần</span>
                <div className="row wrap" style={{ gap: 6, marginTop: 4 }}>
                  {[1, 2, 3, 4, 5, 6, 7].map((d) => {
                    const active = form.days_of_week.includes(d);
                    return (
                      <button
                        key={d}
                        type="button"
                        className={`btn sm ${active ? 'primary' : ''}`}
                        onClick={() => toggleWeekday(d)}
                      >
                        {WEEKDAY_LABELS[d]}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {form.frequency === 'monthly' && (
              <label className="zjg-field">
                <span>Ngày trong tháng (1 – 31)</span>
                <input
                  type="number"
                  min={1}
                  max={31}
                  className="field"
                  value={form.day_of_month}
                  onChange={(e) => setForm((f) => ({ ...f, day_of_month: Number(e.target.value) || 1 }))}
                />
              </label>
            )}

            <div className="grid2">
              <label className="zjg-field">
                <span>Ngày bắt đầu</span>
                <input
                  type="date"
                  className="field"
                  value={form.start_date}
                  onChange={(e) => setForm((f) => ({ ...f, start_date: e.target.value }))}
                />
              </label>

              <label className="zjg-field">
                <span>Ngày kết thúc (không bắt buộc)</span>
                <input
                  type="date"
                  className="field"
                  value={form.end_date}
                  onChange={(e) => setForm((f) => ({ ...f, end_date: e.target.value }))}
                />
              </label>
            </div>

            <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
              <button type="button" className="btn" onClick={() => setModalOpen(false)}>
                Hủy
              </button>
              <button type="submit" className="btn primary" disabled={saving}>
                <CheckCircle2 style={{ width: 14, height: 14 }} />
                <span>{saving ? 'Đang lưu...' : editingId ? 'Lưu thay đổi' : 'Tạo việc định kỳ'}</span>
              </button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Modal Lịch sử các lần đã chạy */}
      <Dialog open={Boolean(historyTask)} onOpenChange={(o) => !o && setHistoryTask(null)}>
        <DialogContent
          title={historyTask ? `Lịch sử chạy · ${historyTask.title}` : 'Lịch sử chạy'}
          description="Danh sách các kỳ đã tự động khởi tạo dự án và phiếu công việc."
          className="modalbox v2-modal"
          style={{ maxWidth: 580 }}
        >
          {loadingRuns ? (
            <div className="empty" style={{ padding: 28 }}>
              <Loader2 className="voice-spin" style={{ width: 18, height: 18 }} />
            </div>
          ) : runs.length === 0 ? (
            <div className="empty" style={{ padding: 28 }}>
              Chưa có lần chạy nào cho việc định kỳ này.
            </div>
          ) : (
            <div className="stack" style={{ gap: 8, maxHeight: '55vh', overflowY: 'auto' }}>
              {runs.map((r) => (
                <div key={r.id} className="rt-run-row">
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="row wrap" style={{ gap: 6 }}>
                      <strong className="small">Kỳ {r.period_key}</strong>
                      <span className={`badge ${r.status === 'error' ? 'red' : 'green'}`}>
                        {r.status === 'error' ? 'Lỗi' : 'Đã tạo phiếu'}
                      </span>
                      {r.project_code && r.project_id && (
                        <Link to={`/projects/${r.project_id}`} className="zo-text-link" style={{ fontSize: 12 }}>
                          {r.project_code}
                        </Link>
                      )}
                      {r.task_code && (
                        <Link to="/tasks" className="badge blue">
                          {r.task_code}
                        </Link>
                      )}
                    </div>
                    <div className="tiny muted" style={{ marginTop: 3 }}>
                      {r.note} · {formatDateTimeVn(r.ran_at)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
