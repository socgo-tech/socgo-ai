import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowUpRight,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Clock,
  LayoutGrid,
  List,
  Pause,
  Pencil,
  Play,
  Plus,
  Search,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { AiAvatar } from '@/components/AiAvatar';
import {
  DateRangeFilter,
  INITIAL_DATE_RANGE,
  isDateRangeActive,
  matchesDateRange,
  type DateRangeValue,
} from '@/components/DateRangeFilter';
import { formatDateVi, formatTimeVi, normalizeVi } from '@/lib/utils';
import type { Agent, Project, ProjectStatus } from '@/types';

type ProjectStatusTab = '' | 'active' | 'paused' | 'done';
type ProjectSort = 'newest' | 'progress_desc' | 'due_asc' | 'name_asc';
type ViewMode = 'grid' | 'list';

const PROJECTS_PER_PAGE = 15; // 5 hàng × 3 dự án

function getPaginationRange(current: number, total: number): Array<number | 'ellipsis'> {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const pages: Array<number | 'ellipsis'> = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  if (start > 2) pages.push('ellipsis');
  for (let p = start; p <= end; p += 1) pages.push(p);
  if (end < total - 1) pages.push('ellipsis');
  pages.push(total);
  return pages;
}

export function ProjectsPage() {
  const { showToast } = useToast();
  const [searchParams] = useSearchParams();
  const initialStatus = (() => {
    const raw = searchParams.get('status') || '';
    return raw === 'active' || raw === 'paused' || raw === 'done' ? raw : '';
  })();
  const [projects, setProjects] = useState<Project[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [loading, setLoading] = useState(true);

  // Filters, View & Sort
  const [viewMode, setViewMode] = useState<ViewMode>('grid');
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<ProjectStatusTab>(initialStatus);
  const [pmFilter, setPmFilter] = useState('');
  const [sortBy, setSortBy] = useState<ProjectSort>('newest');
  const [dateRange, setDateRange] = useState<DateRangeValue>(INITIAL_DATE_RANGE);
  const [currentPage, setCurrentPage] = useState(1);

  // Create modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');
  const [pmAgentId, setPmAgentId] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [saving, setSaving] = useState(false);

  // Edit / Delete modal state
  const [editingProject, setEditingProject] = useState<Project | null>(null);
  const [editName, setEditName] = useState('');
  const [editGoal, setEditGoal] = useState('');
  const [editStatus, setEditStatus] = useState<ProjectStatus>('active');
  const [editPmId, setEditPmId] = useState('');
  const [editDueDate, setEditDueDate] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const [deletingProject, setDeletingProject] = useState<Project | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);
  const [togglingPauseId, setTogglingPauseId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [projs, agentRes] = await Promise.all([api.listProjects(), api.listAgents()]);
      setProjects(projs);
      setAgents(agentRes.data);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải danh sách dự án.');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useRealtime(['projects', 'tasks'], loadData);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    try {
      await api.createProject({
        name: name.trim(),
        goal: goal.trim(),
        pm_agent_id: pmAgentId || null,
        due_date: dueDate || null,
      });
      setName('');
      setGoal('');
      setPmAgentId('');
      setDueDate('');
      setCreateOpen(false);
      await loadData();
      showToast('Đã tạo dự án mới thành công.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tạo dự án.');
    } finally {
      setSaving(false);
    }
  };

  const openEditModal = (p: Project) => {
    setEditingProject(p);
    setEditName(p.name || '');
    setEditGoal(p.goal || '');
    setEditStatus(p.status || 'active');
    setEditPmId(p.pm_agent_id || '');
    setEditDueDate(p.due_date ? String(p.due_date).slice(0, 10) : '');
  };

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProject || !editName.trim()) return;
    setSavingEdit(true);
    try {
      await api.updateProject(editingProject.id, {
        name: editName.trim(),
        goal: editGoal.trim(),
        status: editStatus,
        pm_agent_id: editPmId || null,
        due_date: editDueDate || null,
      });
      setEditingProject(null);
      await loadData();
      showToast('Đã cập nhật thông tin dự án.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể cập nhật dự án.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDelete = async () => {
    if (!deletingProject) return;
    setDeletingBusy(true);
    try {
      await api.deleteProject(deletingProject.id);
      const code = deletingProject.code;
      setDeletingProject(null);
      await loadData();
      showToast(`Đã xóa dự án ${code}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể xóa dự án.');
    } finally {
      setDeletingBusy(false);
    }
  };

  const handleTogglePause = async (project: Project) => {
    if (togglingPauseId) return;
    const isPaused = project.status === 'paused';
    const isFullyCompleted =
      (project.task_count ?? 0) > 0 && (project.completed_count ?? 0) >= (project.task_count ?? 0);
    const nextStatus: ProjectStatus = isPaused ? (isFullyCompleted ? 'done' : 'active') : 'paused';

    setTogglingPauseId(project.id);
    try {
      await api.updateProject(project.id, { status: nextStatus });
      await loadData();
      showToast(
        nextStatus === 'paused'
          ? `Đã tạm dừng dự án ${project.code} (chuyển sang tab Tạm dừng).`
          : `Đã tiếp tục dự án ${project.code}.`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể đổi trạng thái dự án.');
    } finally {
      setTogglingPauseId(null);
    }
  };

  const stats = useMemo(() => {
    const active = projects.filter((p) => p.status === 'active').length;
    const paused = projects.filter((p) => p.status === 'paused').length;
    const done = projects.filter((p) => p.status === 'done').length;
    const totalTasks = projects.reduce((s, p) => s + (p.task_count || 0), 0);
    const completedTasks = projects.reduce((s, p) => s + (p.completed_count || 0), 0);
    const pendingApprovals = projects.reduce((s, p) => s + (p.pending_approvals || 0), 0);
    const avgProgress =
      projects.length > 0
        ? Math.round(projects.reduce((s, p) => s + (p.progress ?? 0), 0) / projects.length)
        : 0;
    return {
      total: projects.length,
      active,
      paused,
      done,
      totalTasks,
      completedTasks,
      pendingApprovals,
      avgProgress,
    };
  }, [projects]);

  const hasFilters = Boolean(
    query.trim() || statusFilter || pmFilter || isDateRangeActive(dateRange)
  );

  const filtered = useMemo(() => {
    const qNorm = normalizeVi(query);
    const list = projects.filter((p) => {
      if (statusFilter) {
        if (p.status !== statusFilter) return false;
      } else if (p.status === 'paused') {
        // Dự án tạm dừng nằm riêng ở tab "Tạm dừng"
        return false;
      }
      if (pmFilter && p.pm_agent_id !== pmFilter) return false;
      if (
        qNorm &&
        !normalizeVi(p.name).includes(qNorm) &&
        !normalizeVi(p.code).includes(qNorm) &&
        !normalizeVi(p.goal || '').includes(qNorm) &&
        !normalizeVi(p.pm_agent?.name || '').includes(qNorm)
      ) {
        return false;
      }
      if (
        isDateRangeActive(dateRange) &&
        !matchesDateRange(p.due_date, dateRange) &&
        !matchesDateRange(p.created_at, dateRange)
      ) {
        return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'progress_desc') return (b.progress ?? 0) - (a.progress ?? 0);
      if (sortBy === 'name_asc') return a.name.localeCompare(b.name, 'vi');
      if (sortBy === 'due_asc') {
        const da = a.due_date ? new Date(a.due_date).getTime() : Number.MAX_SAFE_INTEGER;
        const db = b.due_date ? new Date(b.due_date).getTime() : Number.MAX_SAFE_INTEGER;
        return da - db;
      }
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    });
  }, [projects, query, statusFilter, pmFilter, dateRange, sortBy]);

  useEffect(() => {
    setCurrentPage(1);
  }, [query, statusFilter, pmFilter, sortBy, dateRange.preset, dateRange.from, dateRange.to]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PROJECTS_PER_PAGE));
  const safePage = Math.min(currentPage, totalPages);
  const startIndex = (safePage - 1) * PROJECTS_PER_PAGE;
  const paginatedProjects = useMemo(
    () => filtered.slice(startIndex, startIndex + PROJECTS_PER_PAGE),
    [filtered, startIndex]
  );
  const pageNumbers = useMemo(() => getPaginationRange(safePage, totalPages), [safePage, totalPages]);

  const goToPage = (nextPage: number) => {
    const clamped = Math.max(1, Math.min(totalPages, nextPage));
    setCurrentPage(clamped);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const statusMeta = (st: Project['status']) =>
    st === 'active'
      ? { text: 'Đang chạy', cls: 'green' }
      : st === 'paused'
      ? { text: 'Tạm dừng', cls: 'yellow' }
      : { text: 'Xong', cls: 'blue' };

  return (
    <div className="zo-page m-bleed">
      {/* Clean Executive Header */}
      <header className="zo-head">
        <div>
          <div className="row" style={{ gap: 10 }}>
            <h1>Dự án</h1>
            <span className="zo-state-pill live">
              <i />
              {stats.active} đang chạy
            </span>
          </div>
          <p className="muted small" style={{ marginTop: 4 }}>
            Theo dõi mục tiêu, tiến độ bàn giao và nhân sự AI phụ trách theo từng dự án.
          </p>
        </div>

        <div className="row wrap pr-head-actions" style={{ gap: 10 }}>
          <div className="tasks-view-switch" role="tablist" aria-label="Chế độ hiển thị dự án">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'grid'}
              className={`tasks-view-btn ${viewMode === 'grid' ? 'active' : ''}`}
              onClick={() => setViewMode('grid')}
            >
              <LayoutGrid style={{ width: 15, height: 15 }} />
              Thẻ
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'list'}
              className={`tasks-view-btn ${viewMode === 'list' ? 'active' : ''}`}
              onClick={() => setViewMode('list')}
            >
              <List style={{ width: 15, height: 15 }} />
              Danh sách
            </button>
          </div>

          <button type="button" className="btn primary" onClick={() => setCreateOpen(true)}>
            <Plus className="icon" />
            Tạo dự án
          </button>
        </div>
      </header>

      {/* Unified 4-Cell Architectural Ledger */}
      <section className="zo-ledger" aria-label="Tổng hợp danh mục dự án">
        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Tổng dự án</div>
          <div className="zo-ledger-val">{loading ? '—' : stats.total}</div>
          <div className="zo-ledger-sub">
            {stats.active} hoạt động · {stats.paused} tạm dừng · {stats.done} xong
          </div>
        </div>

        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Tiến độ trung bình</div>
          <div className="zo-ledger-val">{loading ? '—' : `${stats.avgProgress}%`}</div>
          <div className="zo-quota-row">
            <span className="zo-quota-track">
              <i style={{ width: `${stats.avgProgress}%` }} />
            </span>
          </div>
        </div>

        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Phiếu công việc</div>
          <div className="zo-ledger-val">
            {loading ? '—' : stats.completedTasks}
            <span className="zo-ledger-denom"> / {loading ? '—' : stats.totalTasks}</span>
          </div>
          <div className="zo-ledger-sub">
            {Math.max(0, stats.totalTasks - stats.completedTasks)} phiếu đang xử lý
          </div>
        </div>

        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Chờ phê duyệt</div>
          <div
            className="zo-ledger-val"
            style={{ color: stats.pendingApprovals > 0 ? 'var(--warning)' : undefined }}
          >
            {loading ? '—' : stats.pendingApprovals}
          </div>
          <div className="zo-ledger-sub">Yêu cầu gắn theo dự án</div>
        </div>
      </section>

      {/* Full Search, Filter & Date Toolbar */}
      <div className="tasks-toolbar">
        <div className="tasks-view-switch" role="tablist" aria-label="Lọc theo trạng thái dự án">
          {(
            [
              { key: '', label: `Tất cả (${stats.active + stats.done})` },
              { key: 'active', label: `Đang chạy (${stats.active})` },
              { key: 'paused', label: `Tạm dừng (${stats.paused})` },
              { key: 'done', label: `Xong (${stats.done})` },
            ] as const
          ).map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={statusFilter === item.key}
              className={`tasks-view-btn ${statusFilter === item.key ? 'active' : ''}`}
              onClick={() => setStatusFilter(item.key)}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="tasks-search-box">
          <Search className="tasks-search-ico" />
          <input
            type="search"
            placeholder="Tìm tên, mã PRJ-..., PM..."
            aria-label="Tìm dự án"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="tasks-clear-x"
              aria-label="Xóa tìm kiếm"
              onClick={() => setQuery('')}
            >
              <X style={{ width: 13, height: 13 }} />
            </button>
          )}
        </div>

        <div className="tasks-filter-selects">
          <select
            className="tasks-select"
            aria-label="Lọc theo AI phụ trách"
            value={pmFilter}
            onChange={(e) => setPmFilter(e.target.value)}
          >
            <option value="">AI phụ trách</option>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>

          <DateRangeFilter value={dateRange} onChange={setDateRange} label="Lọc thời gian dự án" />

          <select
            className="tasks-select"
            aria-label="Sắp xếp dự án"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as ProjectSort)}
          >
            <option value="newest">Mới nhất</option>
            <option value="progress_desc">Tiến độ cao → thấp</option>
            <option value="due_asc">Hạn gần nhất</option>
            <option value="name_asc">Tên A → Z</option>
          </select>

          {hasFilters && (
            <button
              type="button"
              className="btn ghost sm"
              onClick={() => {
                setQuery('');
                setStatusFilter('');
                setPmFilter('');
                setDateRange(INITIAL_DATE_RANGE);
              }}
            >
              <X style={{ width: 13, height: 13 }} />
              Đặt lại
            </button>
          )}
        </div>
      </div>

      {/* MAIN CONTENT: Spacious Grid or Executive Table */}
      {loading ? (
        <div className="zo-panel empty" style={{ padding: 40 }}>
          Đang tải danh sách dự án...
        </div>
      ) : filtered.length === 0 ? (
        <div className="zo-panel">
          <div className="zo-empty-inline">
            <div>
              <div className="strong small" style={{ color: 'var(--ink)' }}>
                Không có dự án nào khớp bộ lọc
              </div>
              <p className="tiny muted" style={{ marginTop: 3 }}>
                Thử xóa bộ lọc hoặc tạo một dự án mới để AI CEO bắt đầu điều phối.
              </p>
            </div>
            {hasFilters ? (
              <button
                type="button"
                className="btn sm"
                onClick={() => {
                  setQuery('');
                  setStatusFilter('');
                  setPmFilter('');
                  setDateRange(INITIAL_DATE_RANGE);
                }}
              >
                Đặt lại bộ lọc
              </button>
            ) : (
              <button type="button" className="btn primary sm" onClick={() => setCreateOpen(true)}>
                <Plus style={{ width: 14, height: 14 }} />
                Tạo dự án mới
              </button>
            )}
          </div>
        </div>
      ) : viewMode === 'grid' ? (
        <div className="pr-grid">
          {paginatedProjects.map((p) => {
            const st = statusMeta(p.status);
            const pct = p.progress ?? 0;
            const pmName = p.pm_agent?.name || 'AI Tech';
            return (
              <article key={p.id} className="pr-card">
                <div className="pr-card-top">
                  <span className="tasks-code-chip">{p.code}</span>
                  <div className="row" style={{ gap: 6 }}>
                    <span className={`badge ${st.cls}`}>{st.text}</span>
                    <button
                      type="button"
                      className="org3d-room-act"
                      title="Sửa dự án"
                      aria-label={`Sửa ${p.name}`}
                      onClick={() => openEditModal(p)}
                    >
                      <Pencil style={{ width: 13, height: 13 }} />
                    </button>
                    <button
                      type="button"
                      className="org3d-room-act"
                      title="Xóa dự án"
                      aria-label={`Xóa ${p.name}`}
                      style={{ color: 'var(--danger)' }}
                      onClick={() => setDeletingProject(p)}
                    >
                      <Trash2 style={{ width: 13, height: 13 }} />
                    </button>
                  </div>
                </div>

                <div className="pr-card-main">
                  <Link to={`/projects/${p.id}`} className="pr-card-title">
                    {p.name}
                  </Link>
                  {p.goal && <p className="pr-card-goal">{p.goal}</p>}
                </div>

                {/* Progress Bar */}
                <div className="pr-progress-block">
                  <div className="between" style={{ marginBottom: 6 }}>
                    <span className="tiny muted">
                      Hoàn thành <b>{p.completed_count ?? 0}</b>/{p.task_count ?? 0} việc
                    </span>
                    <strong className="small" style={{ color: 'var(--ink)', fontVariantNumeric: 'tabular-nums' }}>
                      {pct}%
                    </strong>
                  </div>
                  <div
                    className="pr-progress-track"
                    role="progressbar"
                    aria-valuenow={pct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                  >
                    <i style={{ width: `${pct}%` }} />
                  </div>
                </div>

                {/* Dates & Resource Meta */}
                <div className="pr-meta-row">
                  <span className="pr-meta-item" title="Ngày giờ khởi tạo">
                    <Clock style={{ width: 13, height: 13 }} />
                    Tạo: {formatTimeVi(p.created_at)} · {formatDateVi(p.created_at)}
                  </span>
                  <span className="pr-meta-item" title="Hạn hoàn thành">
                    <Calendar style={{ width: 13, height: 13 }} />
                    {p.due_date ? `Hạn: ${formatDateVi(p.due_date)}` : 'Chưa đặt hạn'}
                  </span>
                </div>

                {/* Footer: PM Avatar + Team Count + Link */}
                <div className="pr-card-foot">
                  <div className="row" style={{ gap: 8, minWidth: 0 }}>
                    <AiAvatar name={pmName} size={28} />
                    <div style={{ minWidth: 0 }}>
                      <div className="tiny strong truncate" style={{ color: 'var(--ink)' }}>
                        {pmName}
                      </div>
                      <div className="tiny muted row" style={{ gap: 4 }}>
                        <Users style={{ width: 11, height: 11 }} />
                        {p.agent_count ?? 0} nhân sự AI
                      </div>
                    </div>
                  </div>

                  <div className="pr-card-foot-actions">
                    <button
                      type="button"
                      className={`pr-pause-btn ${p.status === 'paused' ? 'is-resume' : ''}`}
                      disabled={togglingPauseId === p.id}
                      title={p.status === 'paused' ? 'Tiếp tục dự án' : 'Chuyển dự án sang tab Tạm dừng'}
                      onClick={() => void handleTogglePause(p)}
                    >
                      {p.status === 'paused' ? (
                        <>
                          <Play style={{ width: 12, height: 12 }} />
                          {togglingPauseId === p.id ? 'Đang mở...' : 'Tiếp tục'}
                        </>
                      ) : (
                        <>
                          <Pause style={{ width: 12, height: 12 }} />
                          {togglingPauseId === p.id ? 'Đang dừng...' : 'Tạm dừng'}
                        </>
                      )}
                    </button>

                    <Link className="zo-text-link" to={`/projects/${p.id}`}>
                      Chi tiết
                      <ArrowUpRight style={{ width: 14, height: 14 }} />
                    </Link>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <section className="zo-panel za-table-panel">
          <div className="tablewrap">
            <table className="zo-table za-table">
              <thead>
                <tr>
                  <th style={{ width: 95 }}>Mã</th>
                  <th>Tên dự án</th>
                  <th style={{ width: 165 }}>AI phụ trách</th>
                  <th style={{ width: 140 }}>Tiến độ</th>
                  <th style={{ width: 120 }}>Trạng thái</th>
                  <th style={{ width: 165 }}>Ngày tạo / Hạn</th>
                  <th style={{ width: 225, textAlign: 'right' }}>Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {paginatedProjects.map((p) => {
                  const st = statusMeta(p.status);
                  const pct = p.progress ?? 0;
                  const pmName = p.pm_agent?.name || 'AI Tech';
                  return (
                    <tr key={p.id}>
                      <td>
                        <span className="tasks-code-chip">{p.code}</span>
                      </td>
                      <td style={{ whiteSpace: 'normal', minWidth: 220 }}>
                        <Link to={`/projects/${p.id}`} className="strong" style={{ color: 'var(--ink)' }}>
                          {p.name}
                        </Link>
                        {p.goal && <div className="tiny muted truncate" style={{ maxWidth: 360 }}>{p.goal}</div>}
                      </td>
                      <td>
                        <span className="row" style={{ gap: 8 }}>
                          <AiAvatar name={pmName} size={26} />
                          <span className="small">{pmName}</span>
                        </span>
                      </td>
                      <td>
                        <div className="between" style={{ gap: 6 }}>
                          <span className="tiny strong" style={{ fontVariantNumeric: 'tabular-nums' }}>
                            {pct}%
                          </span>
                          <span className="tiny muted">
                            {p.completed_count ?? 0}/{p.task_count ?? 0}
                          </span>
                        </div>
                        <div className="zo-quota-track" style={{ marginTop: 4 }}>
                          <i style={{ width: `${pct}%` }} />
                        </div>
                      </td>
                      <td>
                        <span className={`badge ${st.cls}`}>{st.text}</span>
                      </td>
                      <td className="tiny muted">
                        <div>
                          Tạo: {formatTimeVi(p.created_at)} {formatDateVi(p.created_at)}
                        </div>
                        <div>Hạn: {p.due_date ? formatDateVi(p.due_date) : '—'}</div>
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                          <button
                            type="button"
                            className={`pr-pause-btn ${p.status === 'paused' ? 'is-resume' : ''}`}
                            disabled={togglingPauseId === p.id}
                            title={p.status === 'paused' ? 'Tiếp tục dự án' : 'Chuyển dự án sang tab Tạm dừng'}
                            onClick={() => void handleTogglePause(p)}
                          >
                            {p.status === 'paused' ? (
                              <>
                                <Play style={{ width: 12, height: 12 }} />
                                Tiếp tục
                              </>
                            ) : (
                              <>
                                <Pause style={{ width: 12, height: 12 }} />
                                Tạm dừng
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            className="org3d-room-act"
                            title="Sửa dự án"
                            aria-label={`Sửa ${p.name}`}
                            onClick={() => openEditModal(p)}
                          >
                            <Pencil style={{ width: 13, height: 13 }} />
                          </button>
                          <button
                            type="button"
                            className="org3d-room-act"
                            title="Xóa dự án"
                            aria-label={`Xóa ${p.name}`}
                            style={{ color: 'var(--danger)' }}
                            onClick={() => setDeletingProject(p)}
                          >
                            <Trash2 style={{ width: 13, height: 13 }} />
                          </button>
                          <Link className="zo-text-link" to={`/projects/${p.id}`}>
                            Chi tiết ↗
                          </Link>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {!loading && filtered.length > 0 && (
        <nav className="pr-pagination" aria-label="Phân trang dự án">
          <span className="tiny muted">
            Hiển thị <b>{startIndex + 1}</b>–<b>{Math.min(startIndex + PROJECTS_PER_PAGE, filtered.length)}</b> /{' '}
            <b>{filtered.length}</b> dự án (5 hàng × 3 dự án/trang)
          </span>
          <div className="pr-pagination-controls">
            <button
              type="button"
              className="btn ghost sm"
              disabled={safePage <= 1}
              onClick={() => goToPage(safePage - 1)}
              aria-label="Trang trước"
            >
              <ChevronLeft style={{ width: 14, height: 14 }} />
              Trước
            </button>
            <div className="pr-pagination-pages">
              {pageNumbers.map((item, idx) =>
                item === 'ellipsis' ? (
                  <span key={`e-${idx}`} className="pr-page-ellipsis" aria-hidden="true">
                    …
                  </span>
                ) : (
                  <button
                    key={item}
                    type="button"
                    className={`pr-page-btn ${item === safePage ? 'active' : ''}`}
                    aria-current={item === safePage ? 'page' : undefined}
                    onClick={() => goToPage(item)}
                  >
                    {item}
                  </button>
                )
              )}
            </div>
            <button
              type="button"
              className="btn ghost sm"
              disabled={safePage >= totalPages}
              onClick={() => goToPage(safePage + 1)}
              aria-label="Trang sau"
            >
              Sau
              <ChevronRight style={{ width: 14, height: 14 }} />
            </button>
          </div>
        </nav>
      )}

      {/* Polished Create Project Modal */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent
          className="v2-modal-lg"
          title="Tạo dự án mới"
          description="Dự án sẽ được gán cho AI PM và đồng bộ ngay với phòng họp AI CEO."
        >
          <form className="task-modal-form" onSubmit={handleCreate}>
            <div className="task-modal-fields">
              <label className="tm-field">
                <span className="tm-label">
                  Tên dự án <span style={{ color: 'var(--danger)' }}>*</span>
                </span>
                <input
                  className="field"
                  required
                  autoFocus
                  placeholder="Ví dụ: SocGO – Ứng dụng Tài xế"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>

              <div className="tm-grid2">
                <label className="tm-field">
                  <span className="tm-label">AI phụ trách (PM)</span>
                  <select
                    className="field"
                    value={pmAgentId}
                    onChange={(e) => setPmAgentId(e.target.value)}
                  >
                    <option value="">Chọn AI phụ trách...</option>
                    {agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="tm-field">
                  <span className="tm-label">Hạn hoàn thành</span>
                  <input
                    className="field"
                    type="date"
                    value={dueDate}
                    onChange={(e) => setDueDate(e.target.value)}
                  />
                </label>
              </div>

              <label className="tm-field">
                <span className="tm-label">Mục tiêu & phạm vi bàn giao</span>
                <textarea
                  className="field tm-textarea"
                  rows={3}
                  placeholder="Mô tả ngắn gọn mục tiêu chính và kết quả kỳ vọng của dự án..."
                  value={goal}
                  onChange={(e) => setGoal(e.target.value)}
                />
              </label>
            </div>

            <div className="v2-modal-foot">
              <span className="tiny muted">AI CEO sẽ tự động theo dõi tiến độ theo các phiếu trong dự án.</span>
              <div className="row" style={{ gap: 8 }}>
                <button type="button" className="btn" onClick={() => setCreateOpen(false)}>
                  Hủy
                </button>
                <button type="submit" className="btn primary" disabled={saving || !name.trim()}>
                  <Plus style={{ width: 15, height: 15 }} />
                  {saving ? 'Đang tạo...' : 'Tạo dự án'}
                </button>
              </div>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Edit Project Modal */}
      <Dialog open={Boolean(editingProject)} onOpenChange={(o) => !o && setEditingProject(null)}>
        <DialogContent
          className="v2-modal-lg"
          title={`Sửa dự án ${editingProject?.code || ''}`}
          description="Cập nhật tên, trạng thái vận hành, AI phụ trách và thời hạn dự án."
        >
          <form className="task-modal-form" onSubmit={handleUpdate}>
            <div className="task-modal-fields">
              <div className="tm-grid2">
                <label className="tm-field">
                  <span className="tm-label">
                    Tên dự án <span style={{ color: 'var(--danger)' }}>*</span>
                  </span>
                  <input
                    className="field"
                    required
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                  />
                </label>

                <label className="tm-field">
                  <span className="tm-label">Trạng thái</span>
                  <select
                    className="field"
                    value={editStatus}
                    onChange={(e) => setEditStatus(e.target.value as ProjectStatus)}
                  >
                    <option value="active">Đang chạy</option>
                    <option value="paused">Tạm dừng</option>
                    <option value="done">Xong</option>
                  </select>
                </label>
              </div>

              <div className="tm-grid2">
                <label className="tm-field">
                  <span className="tm-label">AI phụ trách (PM)</span>
                  <select
                    className="field"
                    value={editPmId}
                    onChange={(e) => setEditPmId(e.target.value)}
                  >
                    <option value="">Chọn AI phụ trách...</option>
                    {agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="tm-field">
                  <span className="tm-label">Hạn hoàn thành</span>
                  <input
                    className="field"
                    type="date"
                    value={editDueDate}
                    onChange={(e) => setEditDueDate(e.target.value)}
                  />
                </label>
              </div>

              <label className="tm-field">
                <span className="tm-label">Mục tiêu & phạm vi bàn giao</span>
                <textarea
                  className="field tm-textarea"
                  rows={3}
                  value={editGoal}
                  onChange={(e) => setEditGoal(e.target.value)}
                />
              </label>
            </div>

            <div className="v2-modal-foot">
              <span className="tiny muted">Thay đổi lưu trực tiếp xuống PostgreSQL và cập nhật toàn hệ thống.</span>
              <div className="row" style={{ gap: 8 }}>
                <button type="button" className="btn" onClick={() => setEditingProject(null)}>
                  Hủy
                </button>
                <button type="submit" className="btn primary" disabled={savingEdit || !editName.trim()}>
                  {savingEdit ? 'Đang lưu...' : 'Lưu thay đổi'}
                </button>
              </div>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete Project Confirmation Modal */}
      <Dialog open={Boolean(deletingProject)} onOpenChange={(o) => !o && setDeletingProject(null)}>
        <DialogContent
          title={`Xóa dự án ${deletingProject?.code || ''}?`}
          description="Thao tác này không thể hoàn tác. Hãy cân nhắc chuyển trạng thái sang Tạm dừng nếu chỉ muốn ngưng tạm thời."
        >
          <div className="stack" style={{ gap: 14 }}>
            <div
              className="callout"
              style={{
                borderColor: 'color-mix(in srgb, var(--danger) 35%, var(--border))',
                background: 'color-mix(in srgb, var(--danger) 8%, var(--surface))',
                color: 'var(--danger)',
              }}
            >
              Dự án <b>{deletingProject?.name}</b> hiện có <b>{deletingProject?.task_count ?? 0}</b> phiếu công việc.
              Khi xóa dự án, toàn bộ phiếu công việc thuộc dự án và yêu cầu chờ duyệt liên quan sẽ bị xóa bỏ.
            </div>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" onClick={() => setDeletingProject(null)}>
                Giữ lại
              </button>
              <button
                type="button"
                className="btn danger"
                disabled={deletingBusy}
                onClick={() => void handleDelete()}
              >
                <Trash2 className="icon" />
                {deletingBusy ? 'Đang xóa...' : 'Xóa vĩnh viễn'}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
