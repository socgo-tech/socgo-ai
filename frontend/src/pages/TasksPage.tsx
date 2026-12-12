import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  Bot,
  Calendar,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  FolderKanban,
  LayoutGrid,
  Link2,
  List,
  Paperclip,
  Plus,
  RotateCcw,
  Search,
  ShieldAlert,
  Sparkles,
  User,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { AiAvatar } from '@/components/AiAvatar';
import { CrmSuggestions } from '@/components/CrmSuggestions';
import { TaskInputFilesSection } from '@/components/TaskInputFilesSection';
import { TaskCardTimer, TaskStatusTimeline } from '@/components/TaskStatusTimer';
import {
  DateRangeFilter,
  INITIAL_DATE_RANGE,
  isDateRangeActive,
  matchesDateRange,
  type DateRangeValue,
} from '@/components/DateRangeFilter';
import {
  AUTONOMY_META,
  formatDateVi,
  formatShortDateVi,
  formatTimeVi,
  getInitials,
  getTaskLane,
  normalizeVi,
  TASK_STATUS_META,
} from '@/lib/utils';
import {
  TASK_STATUSES,
  type Agent,
  type AutonomyLevel,
  type Department,
  type Project,
  type Task,
  type TaskStatus,
} from '@/types';

type LaneKey = 'todo' | 'doing' | 'review' | 'rework' | 'done';
type ViewMode = 'board' | 'list';
type QuickFocus = 'all' | 'attention' | LaneKey;

const TASKS_PER_PAGE = 10; // 10 hàng / trang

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

const LANES: { key: LaneKey; label: string; dotColor: string; accentClass: string }[] = [
  { key: 'todo', label: 'Chờ thực hiện', dotColor: '#64748b', accentClass: 'lane-slate' },
  { key: 'doing', label: 'Đang xử lý', dotColor: '#0056e0', accentClass: 'lane-blue' },
  { key: 'review', label: 'Kiểm tra', dotColor: '#7c3aed', accentClass: 'lane-purple' },
  { key: 'rework', label: 'Làm lại', dotColor: '#d97706', accentClass: 'lane-amber' },
  { key: 'done', label: 'Hoàn thành', dotColor: '#16a34a', accentClass: 'lane-green' },
];

function getCardAccent(task: Task): string {
  if (task.status === 'BLOCKED' || task.status === 'PENDING_APPROVAL') return 'accent-red';
  if (task.status === 'REWORK' || task.status === 'WAITING_ANTIGRAVITY') return 'accent-amber';
  if (task.status === 'IN_PROGRESS') return 'accent-blue';
  if (task.status === 'CEO_REVIEW') return 'accent-purple';
  if (task.status === 'COMPLETED') return 'accent-green';
  if (task.autonomy === 'red') return 'accent-red-soft';
  return '';
}

function isBrowserActionTask(task: Task): boolean {
  const exec = (task.executor || '').toLowerCase();
  const outNorm = normalizeVi(task.output_text || '');
  return exec === 'browser' || outNorm.includes('lam bang trinh duyet');
}

export function TasksPage() {
  const { showToast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  const [tasks, setTasks] = useState<Task[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);

  // View & Filters
  const [viewMode, setViewMode] = useState<ViewMode>('board');
  const [quickFocus, setQuickFocus] = useState<QuickFocus>(() => {
    const raw = searchParams.get('focus') || '';
    return raw === 'todo' || raw === 'doing' || raw === 'review' || raw === 'rework' || raw === 'done' || raw === 'attention'
      ? raw
      : 'all';
  });
  const [query, setQuery] = useState('');
  const [projectId, setProjectId] = useState(searchParams.get('projectId') || '');
  const [departmentId, setDepartmentId] = useState('');
  const [assigneeId, setAssigneeId] = useState('');
  const [autonomyFilter, setAutonomyFilter] = useState('');
  const [dateRange, setDateRange] = useState<DateRangeValue>(INITIAL_DATE_RANGE);
  const [currentPage, setCurrentPage] = useState(1);
  const summaryBarRef = useRef<HTMLElement | null>(null);

  // Drawer state
  const [selectedTask, setSelectedTask] = useState<Task | null>(null);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [nextStatus, setNextStatus] = useState<TaskStatus>('NEW');
  const [statusNote, setStatusNote] = useState('');
  const [updatingStatus, setUpdatingStatus] = useState(false);

  // Create task modal
  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newGoal, setNewGoal] = useState('');
  const [newProjectId, setNewProjectId] = useState('');
  const [newAssigneeId, setNewAssigneeId] = useState('');
  const [newAutonomy, setNewAutonomy] = useState<AutonomyLevel>('green');
  const [newInputs, setNewInputs] = useState('');
  const [newOutput, setNewOutput] = useState('');
  const [newCriteria, setNewCriteria] = useState('');
  const [newDue, setNewDue] = useState('');
  const [creating, setCreating] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const [taskList, projList, agentRes] = await Promise.all([
        api.listTasks({
          projectId: projectId || undefined,
          departmentId: departmentId || undefined,
          assigneeAgentId: assigneeId || undefined,
          autonomy: autonomyFilter || undefined,
        }),
        api.listProjects(),
        api.listAgents(),
      ]);
      setTasks(taskList);
      setProjects(projList);
      setAgents(agentRes.data);
      setDepartments(agentRes.departments);
      if (!newProjectId && projList.length > 0) {
        setNewProjectId(projList[0].id);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải danh sách công việc.');
    }
  }, [projectId, departmentId, assigneeId, autonomyFilter, showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const openTaskDetail = useCallback(
    async (idOrCode: string) => {
      setDrawerLoading(true);
      try {
        const detail = await api.getTask(idOrCode);
        setSelectedTask(detail);
        setNextStatus(detail.status);
        setStatusNote('');
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Không thể tải chi tiết phiếu.');
      } finally {
        setDrawerLoading(false);
      }
    },
    [showToast]
  );

  useRealtime(['tasks', 'approvals', 'task_runs'], () => {
    loadData();
    if (selectedTask) {
      openTaskDetail(selectedTask.id);
    }
  });

  useEffect(() => {
    const code = searchParams.get('task');
    if (code) {
      openTaskDetail(code);
    }
  }, [searchParams, openTaskDetail]);

  const closeDrawer = () => {
    setSelectedTask(null);
    if (searchParams.has('task')) {
      const next = new URLSearchParams(searchParams);
      next.delete('task');
      setSearchParams(next, { replace: true });
    }
  };

  const handleStatusChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTask) return;
    setUpdatingStatus(true);
    try {
      await api.setTaskStatus(selectedTask.id, nextStatus, statusNote.trim(), 'director');
      setStatusNote('');
      await Promise.all([loadData(), openTaskDetail(selectedTask.id)]);
      showToast(`Đã cập nhật trạng thái phiếu ${selectedTask.code} → ${TASK_STATUS_META[nextStatus].label}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể đổi trạng thái.');
    } finally {
      setUpdatingStatus(false);
    }
  };

  const handleQuickReview = async (pass: boolean) => {
    if (!selectedTask) return;
    setUpdatingStatus(true);
    try {
      await api.reviewTask(selectedTask.id, {
        pass,
        note: statusNote.trim() || (pass ? 'Nghiệm thu đạt.' : 'Cần điều chỉnh lại theo tiêu chí.'),
        actor: 'director',
      });
      setStatusNote('');
      await Promise.all([loadData(), openTaskDetail(selectedTask.id)]);
      showToast(pass ? 'Đã nghiệm thu ĐẠT → Hoàn thành.' : 'Đã chuyển sang Làm lại (REWORK).');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể nghiệm thu.');
    } finally {
      setUpdatingStatus(false);
    }
  };

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    setCreating(true);
    try {
      await api.createTask({
        project_id: newProjectId || projects[0]?.id,
        title: newTitle.trim(),
        goal: newGoal.trim(),
        assignee_agent_id: newAssigneeId || null,
        autonomy: newAutonomy,
        inputs: newInputs.trim(),
        expected_output: newOutput.trim(),
        acceptance_criteria: newCriteria.trim(),
        due_date: newDue || null,
        status: newAutonomy === 'red' ? 'PENDING_APPROVAL' : 'NEW',
        actor: 'director',
      });
      setCreateOpen(false);
      setNewTitle('');
      setNewGoal('');
      setNewInputs('');
      setNewOutput('');
      setNewCriteria('');
      await loadData();
      showToast('Đã tạo phiếu giao việc mới.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tạo phiếu công việc.');
    } finally {
      setCreating(false);
    }
  };

  const hasActiveFilters = Boolean(
    query.trim() ||
      projectId ||
      departmentId ||
      assigneeId ||
      autonomyFilter ||
      quickFocus !== 'all' ||
      isDateRangeActive(dateRange)
  );

  const resetFilters = () => {
    setQuery('');
    setProjectId('');
    setDepartmentId('');
    setAssigneeId('');
    setAutonomyFilter('');
    setQuickFocus('all');
    setDateRange(INITIAL_DATE_RANGE);
  };

  // Summary metrics across current server-filtered task set
  const metrics = useMemo(() => {
    const total = tasks.length;
    const byLane: Record<LaneKey, number> = { todo: 0, doing: 0, review: 0, rework: 0, done: 0 };
    tasks.forEach((t) => {
      const lane = getTaskLane(t);
      if (lane) byLane[lane] += 1;
    });
    const completed = byLane.done;
    const attention = tasks.filter(
      (t) => t.status === 'BLOCKED' || t.status === 'PENDING_APPROVAL' || (t.autonomy === 'red' && t.status !== 'COMPLETED')
    ).length;
    const pct = total > 0 ? Math.round((completed / total) * 100) : 0;
    return { total, completed, byLane, attention, pct };
  }, [tasks]);

  const visibleTasks = useMemo(() => {
    const qNorm = normalizeVi(query);
    return tasks.filter((t) => {
      if (
        qNorm &&
        !normalizeVi(t.code).includes(qNorm) &&
        !normalizeVi(t.title).includes(qNorm) &&
        !normalizeVi(t.assignee?.name || '').includes(qNorm) &&
        !normalizeVi(t.project?.code || '').includes(qNorm)
      ) {
        return false;
      }
      if (quickFocus === 'attention') {
        return (
          t.status === 'BLOCKED' ||
          t.status === 'PENDING_APPROVAL' ||
          (t.autonomy === 'red' && t.status !== 'COMPLETED')
        );
      }
      if (quickFocus !== 'all' && getTaskLane(t) !== quickFocus) {
        return false;
      }
      if (
        isDateRangeActive(dateRange) &&
        !matchesDateRange(t.updated_at || t.created_at, dateRange) &&
        !matchesDateRange(t.due_date, dateRange)
      ) {
        return false;
      }
      return true;
    });
  }, [tasks, query, quickFocus, dateRange]);

  const tasksByLane = useMemo(() => {
    const map: Record<LaneKey, Task[]> = { todo: [], doing: [], review: [], rework: [], done: [] };
    visibleTasks.forEach((t) => {
      const lane = getTaskLane(t);
      if (lane) map[lane].push(t);
    });
    return map;
  }, [visibleTasks]);

  const visibleLanes = useMemo(() => {
    if (quickFocus === 'all') return LANES;
    if (quickFocus === 'attention') {
      const nonEmpty = LANES.filter((lane) => tasksByLane[lane.key].length > 0);
      return nonEmpty.length > 0 ? nonEmpty : LANES;
    }
    return LANES.filter((lane) => lane.key === quickFocus);
  }, [quickFocus, tasksByLane]);

  const handleSelectFocus = (next: QuickFocus) => {
    setQuickFocus(next);
    if (typeof window !== 'undefined' && window.innerWidth <= 767) {
      window.requestAnimationFrame(() => {
        summaryBarRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  };

  useEffect(() => {
    setCurrentPage(1);
  }, [viewMode, query, quickFocus, projectId, departmentId, assigneeId, autonomyFilter, dateRange.preset, dateRange.from, dateRange.to]);

  const maxBoardLaneLength = useMemo(
    () => Math.max(0, ...LANES.map((lane) => tasksByLane[lane.key].length)),
    [tasksByLane]
  );

  const totalPages =
    viewMode === 'board'
      ? Math.max(1, Math.ceil(maxBoardLaneLength / TASKS_PER_PAGE))
      : Math.max(1, Math.ceil(visibleTasks.length / TASKS_PER_PAGE));

  const safePage = Math.min(currentPage, totalPages);
  const startIndex = (safePage - 1) * TASKS_PER_PAGE;

  const paginatedListTasks = useMemo(
    () => visibleTasks.slice(startIndex, startIndex + TASKS_PER_PAGE),
    [visibleTasks, startIndex]
  );

  const pageNumbers = useMemo(() => getPaginationRange(safePage, totalPages), [safePage, totalPages]);

  const goToPage = (nextPage: number) => {
    const clamped = Math.max(1, Math.min(totalPages, nextPage));
    setCurrentPage(clamped);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div className="tasks-v2">
      {/* Executive Header */}
      <div className="tasks-v2-head">
        <div>
          <div className="row" style={{ gap: 10 }}>
            <h1>Công việc</h1>
            <span className="tasks-live-pill" title="Tự động đồng bộ theo thời gian thực">
              <span className="tasks-live-dot" />
              Realtime
            </span>
          </div>
          <p className="muted small" style={{ marginTop: 4 }}>
            Điều phối vòng đời phiếu giao việc AI — theo dõi tiến độ, điểm chặn và nghiệm thu tập trung.
          </p>
        </div>

        <div className="tasks-head-actions">
          <div className="tasks-view-switch" role="tablist" aria-label="Chế độ hiển thị công việc">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'board'}
              className={`tasks-view-btn ${viewMode === 'board' ? 'active' : ''}`}
              onClick={() => setViewMode('board')}
            >
              <LayoutGrid style={{ width: 15, height: 15 }} />
              Kanban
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

          <button type="button" className="btn primary tasks-create-btn" onClick={() => setCreateOpen(true)}>
            <Plus className="icon" />
            Tạo phiếu công việc
          </button>
        </div>
      </div>

      {/* Executive Summary & Quick Focus Strip */}
      <section ref={summaryBarRef} className="tasks-summary-bar" aria-label="Tóm tắt tiến độ công việc">
        <div className="tasks-quick-pills">
          <button
            type="button"
            className={`tasks-stat-pill ${quickFocus === 'all' ? 'active' : ''}`}
            onClick={() => handleSelectFocus('all')}
          >
            <span className="tasks-stat-label">Tổng phiếu</span>
            <strong className="tasks-stat-val">{metrics.total}</strong>
          </button>

          {LANES.map((lane) => (
            <button
              key={lane.key}
              type="button"
              className={`tasks-stat-pill ${quickFocus === lane.key ? 'active' : ''}`}
              onClick={() => handleSelectFocus(quickFocus === lane.key ? 'all' : lane.key)}
              title={`Chỉ xem cột ${lane.label}`}
            >
              <span className="tasks-lane-dot" style={{ background: lane.dotColor }} />
              <span className="tasks-stat-label">{lane.label}</span>
              <strong className="tasks-stat-val">{metrics.byLane[lane.key]}</strong>
            </button>
          ))}

          <span className="tasks-stat-divider" aria-hidden="true" />

          <button
            type="button"
            className={`tasks-stat-pill ${metrics.attention > 0 ? 'warn' : ''} ${
              quickFocus === 'attention' ? 'active' : ''
            }`}
            onClick={() => handleSelectFocus(quickFocus === 'attention' ? 'all' : 'attention')}
            title="Phiếu bị chặn, chờ duyệt hoặc mức Đỏ chưa xong (nằm rải rác trong các cột)"
          >
            <ShieldAlert
              style={{
                width: 14,
                height: 14,
                color: metrics.attention > 0 ? 'var(--danger)' : 'var(--muted)',
              }}
            />
            <span className="tasks-stat-label">Cần chú ý</span>
            <strong className="tasks-stat-val">{metrics.attention}</strong>
          </button>
        </div>

        <div className="tasks-progress-box">
          <div className="between" style={{ gap: 10, marginBottom: 6 }}>
            <span className="tiny muted strong">Tiến độ hoàn thành</span>
            <span className="tiny strong" style={{ color: 'var(--ink)', fontVariantNumeric: 'tabular-nums' }}>
              {metrics.completed}/{metrics.total} phiếu ({metrics.pct}%)
            </span>
          </div>
          <div className="tasks-progress-track">
            <div className="tasks-progress-fill" style={{ width: `${metrics.pct}%` }} />
          </div>
        </div>
      </section>

      {/* Unified Command & Filter Toolbar */}
      <div className="tasks-toolbar">
        <div className="tasks-search-box">
          <Search className="tasks-search-ico" />
          <input
            type="search"
            placeholder="Tìm mã SG-..., tên phiếu, nhân sự AI..."
            aria-label="Tìm phiếu"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="tasks-clear-x"
              aria-label="Xóa từ khóa"
              onClick={() => setQuery('')}
            >
              <X style={{ width: 13, height: 13 }} />
            </button>
          )}
        </div>

        <div className="tasks-filter-selects">
          <select
            className="tasks-select"
            aria-label="Lọc theo dự án"
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
          >
            <option value="">Tất cả dự án</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>

          <select
            className="tasks-select"
            aria-label="Lọc theo phòng ban"
            value={departmentId}
            onChange={(e) => setDepartmentId(e.target.value)}
          >
            <option value="">Tất cả phòng</option>
            {departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>

          <select
            className="tasks-select"
            aria-label="Lọc theo nhân sự AI"
            value={assigneeId}
            onChange={(e) => setAssigneeId(e.target.value)}
          >
            <option value="">Tất cả nhân sự AI</option>
            {agents
              .filter((a) => a.department_id !== null)
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
          </select>

          <select
            className="tasks-select"
            aria-label="Lọc theo mức quyền"
            value={autonomyFilter}
            onChange={(e) => setAutonomyFilter(e.target.value)}
          >
            <option value="">Mức quyền</option>
            <option value="green">Mức xanh · Tự chủ</option>
            <option value="yellow">Mức vàng · Thông báo</option>
            <option value="red">Mức đỏ · Cần duyệt</option>
          </select>

          <DateRangeFilter value={dateRange} onChange={setDateRange} label="Lọc thời gian công việc" />

          {hasActiveFilters && (
            <button type="button" className="btn ghost sm" onClick={resetFilters}>
              <X style={{ width: 13, height: 13 }} />
              Đặt lại
            </button>
          )}
        </div>
      </div>

      {/* MAIN VIEW: PRO KANBAN BOARD OR EXECUTIVE TABLE LIST */}
      {viewMode === 'board' ? (
        <div className={`tasks-board${visibleLanes.length === 1 ? ' tasks-board-focused' : ''}`} id="board">
          {visibleLanes.map((lane) => {
            const laneTasks = tasksByLane[lane.key];
            const pagedLaneTasks = laneTasks.slice(startIndex, startIndex + TASKS_PER_PAGE);
            return (
              <section key={lane.key} className={`tasks-lane ${lane.accentClass}`} data-lane={lane.key}>
                <header className="tasks-lane-head">
                  <div className="row" style={{ gap: 8 }}>
                    <span className="tasks-lane-dot" style={{ background: lane.dotColor }} />
                    <h2 className="tasks-lane-title">{lane.label}</h2>
                    <span className="tasks-lane-count">{laneTasks.length}</span>
                  </div>
                  {lane.key === 'todo' && (
                    <button
                      type="button"
                      className="tasks-lane-add"
                      title="Tạo phiếu mới"
                      aria-label="Tạo phiếu mới"
                      onClick={() => setCreateOpen(true)}
                    >
                      <Plus style={{ width: 15, height: 15 }} />
                    </button>
                  )}
                </header>

                <div className="tasks-lane-body">
                  {pagedLaneTasks.length === 0 ? (
                    <div className="tasks-lane-empty">
                      <span>{laneTasks.length === 0 ? 'Chưa có phiếu' : `Hết phiếu ở trang ${safePage}`}</span>
                    </div>
                  ) : (
                    pagedLaneTasks.map((t) => {
                      const autoMeta = AUTONOMY_META[t.autonomy];
                      const stMeta = TASK_STATUS_META[t.status];
                      const accentCls = getCardAccent(t);
                      const isBlocked = t.status === 'BLOCKED';
                      const isPendingApp = t.status === 'PENDING_APPROVAL';
                      const showSubStatus =
                        (getTaskLane(t) === 'rework' && t.status !== 'REWORK') ||
                        (t.status !== 'IN_PROGRESS' &&
                        t.status !== 'REVIEWING' &&
                        t.status !== 'REWORK' &&
                        t.status !== 'COMPLETED');
                      const dueText = t.due_date ? formatShortDateVi(t.due_date) : '';

                      return (
                        <button
                          key={t.id}
                          type="button"
                          className={`tasks-card ${accentCls}`}
                          data-task-code={t.code}
                          onClick={() => openTaskDetail(t.id)}
                        >
                          {/* Top row: Code + Project | Autonomy pill */}
                          <div className="tasks-card-top">
                            <div className="row" style={{ gap: 6 }}>
                              <span className="tasks-code-chip">{t.code}</span>
                              {t.project?.code && (
                                <span className="tasks-prj-tag">{t.project.code}</span>
                              )}
                            </div>
                            <span className={`tasks-auto-pill ${autoMeta.badge}`}>
                              {autoMeta.label}
                            </span>
                          </div>

                          {/* Card Title */}
                          <h3 className="tasks-card-title">{t.title}</h3>

                          {/* Contextual Chips (only meaningful signals) */}
                          {(showSubStatus || t.rework_count > 0 || isBrowserActionTask(t) || t.antigravity_doc_path) && (
                            <div className="tasks-card-tags">
                              {showSubStatus && (
                                <span
                                  className={`tasks-status-chip ${
                                    isBlocked || isPendingApp ? 'danger' : stMeta.badge || 'neutral'
                                  }`}
                                >
                                  {isBlocked && <AlertTriangle style={{ width: 11, height: 11 }} />}
                                  {stMeta.label}
                                </span>
                              )}
                              {isBrowserActionTask(t) && (
                                <span className="tasks-status-chip yellow">
                                  Cần thao tác trình duyệt
                                </span>
                              )}
                              {t.antigravity_doc_path && (
                                <span className="tasks-status-chip neutral" title={t.antigravity_doc_path}>
                                  {t.antigravity_doc_path}
                                </span>
                              )}
                              {t.rework_count > 0 && (
                                <span className="tasks-status-chip yellow">
                                  <RotateCcw style={{ width: 11, height: 11 }} />
                                  Làm lại ×{t.rework_count}
                                </span>
                              )}
                            </div>
                          )}

                          {/* Giờ bắt đầu ở trạng thái hiện tại + đồng hồ đếm */}
                          <TaskCardTimer task={t} />

                          {/* Footer: Assignee + Due date */}
                          <div className="tasks-card-foot">
                            <span className="row" style={{ gap: 7, minWidth: 0 }}>
                              <AiAvatar name={t.assignee?.name || 'AI'} size={24} />
                              <span className="tasks-assignee-name truncate">
                                {t.assignee?.name || 'Chưa phân công'}
                              </span>
                            </span>
                            {dueText && dueText !== '—' && (
                              <span className="tasks-due-chip">
                                <Calendar style={{ width: 11, height: 11 }} />
                                {dueText}
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              </section>
            );
          })}
        </div>
      ) : (
        <div className="card tasks-list-card" id="board">
          <div className="tablewrap">
            <table className="tasks-table">
              <thead>
                <tr>
                  <th style={{ width: 95 }}>Mã phiếu</th>
                  <th>Tiêu đề công việc</th>
                  <th style={{ width: 140 }}>Trạng thái</th>
                  <th style={{ width: 100 }}>Mức quyền</th>
                  <th style={{ width: 165 }}>Nhân sự AI</th>
                  <th style={{ width: 105 }}>Làm lại</th>
                  <th style={{ width: 115 }}>Hạn</th>
                </tr>
              </thead>
              <tbody>
                {visibleTasks.length === 0 ? (
                  <tr>
                    <td colSpan={7} style={{ textAlign: 'center', padding: 36, color: 'var(--muted)' }}>
                      Không tìm thấy phiếu công việc nào khớp bộ lọc.
                    </td>
                  </tr>
                ) : (
                  paginatedListTasks.map((t) => {
                    const autoMeta = AUTONOMY_META[t.autonomy];
                    const stMeta = TASK_STATUS_META[t.status];
                    const dueText = t.due_date ? formatShortDateVi(t.due_date) : '—';
                    return (
                      <tr
                        key={t.id}
                        className="tasks-table-row"
                        data-task-code={t.code}
                        onClick={() => openTaskDetail(t.id)}
                      >
                        <td>
                          <span className="tasks-code-chip">{t.code}</span>
                        </td>
                        <td className="tasks-table-title-cell">
                          <div className="strong" style={{ color: 'var(--ink)' }}>
                            {t.title}
                          </div>
                          <div className="row wrap" style={{ gap: 6, marginTop: 3 }}>
                            {t.project?.code && (
                              <span className="tiny muted">{t.project.code}</span>
                            )}
                            {isBrowserActionTask(t) && (
                              <span className="tasks-status-chip yellow">Cần thao tác trình duyệt</span>
                            )}
                            {t.antigravity_doc_path && (
                              <span className="tasks-status-chip neutral">{t.antigravity_doc_path}</span>
                            )}
                          </div>
                        </td>
                        <td>
                          <span className={`badge ${stMeta.badge}`}>{stMeta.label}</span>
                        </td>
                        <td>
                          <span className={`tasks-auto-pill ${autoMeta.badge}`}>{autoMeta.label}</span>
                        </td>
                        <td>
                          <span className="row" style={{ gap: 7 }}>
                            <AiAvatar name={t.assignee?.name || 'AI'} size={24} />
                            <span className="small">{t.assignee?.name || 'Chưa gán'}</span>
                          </span>
                        </td>
                        <td>
                          {t.rework_count > 0 ? (
                            <span className="tasks-status-chip yellow">×{t.rework_count}</span>
                          ) : (
                            <span className="tiny muted">0</span>
                          )}
                        </td>
                        <td className="tiny muted">{dueText}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {visibleTasks.length > 0 && (
        <nav className="pr-pagination" aria-label="Phân trang công việc">
          <span className="tiny muted">
            {viewMode === 'board' ? (
              <>
                Trang <b>{safePage}</b>/<b>{totalPages}</b> · Tối đa <b>{TASKS_PER_PAGE}</b> hàng/cột · Tổng{' '}
                <b>{visibleTasks.length}</b> phiếu công việc
              </>
            ) : (
              <>
                Hiển thị <b>{startIndex + 1}</b>–<b>{Math.min(startIndex + TASKS_PER_PAGE, visibleTasks.length)}</b> /{' '}
                <b>{visibleTasks.length}</b> phiếu công việc ({TASKS_PER_PAGE} hàng/trang)
              </>
            )}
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

      {/* Task Detail Drawer */}
      {selectedTask && (
        <>
          <div className="scrim" onClick={closeDrawer} />
          <aside className="drawer tasks-drawer" role="dialog" aria-modal="true" aria-labelledby="task-title">
            <div className="tasks-drawer-head">
              <div className="row wrap" style={{ gap: 8 }}>
                <span className="tasks-code-chip">{selectedTask.code}</span>
                <span className={`tasks-auto-pill ${AUTONOMY_META[selectedTask.autonomy].badge}`}>
                  {AUTONOMY_META[selectedTask.autonomy].label}
                </span>
                <span className={`badge ${TASK_STATUS_META[selectedTask.status].badge}`}>
                  {TASK_STATUS_META[selectedTask.status].label}
                </span>
              </div>
              <button type="button" className="v2-icon-btn" aria-label="Đóng phiếu" onClick={closeDrawer}>
                <X className="icon" />
              </button>
            </div>

            {drawerLoading ? (
              <div className="empty" style={{ padding: 40 }}>
                Đang tải chi tiết phiếu...
              </div>
            ) : (
              <div className="tasks-drawer-body">
                <div>
                  <h2 id="task-title" className="tasks-drawer-title">
                    {selectedTask.title}
                  </h2>
                  <p className="muted tiny" style={{ marginTop: 6 }}>
                    Trạng thái hệ thống: <b>{selectedTask.status}</b> · Số lần làm lại:{' '}
                    <b>{selectedTask.rework_count}</b>
                    {selectedTask.plan_code ? ` · Kế hoạch: ${selectedTask.plan_code}` : ''}
                  </p>
                  {(isBrowserActionTask(selectedTask) || selectedTask.antigravity_doc_path || selectedTask.ceo_review_note) && (
                    <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                      {isBrowserActionTask(selectedTask) && (
                        <span className="badge yellow">Cần thao tác trình duyệt</span>
                      )}
                      {selectedTask.antigravity_doc_path && (
                        <span className="badge orange">
                          Tệp Antigravity: {selectedTask.antigravity_doc_path}
                        </span>
                      )}
                      {selectedTask.ceo_review_note && (
                        <span className="badge purple">
                          Ghi chú CEO: {selectedTask.ceo_review_note}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                <TaskStatusTimeline task={selectedTask} />

                {/* Metadata Card */}
                <div className="tasks-meta-card">
                  <div className="tasks-meta-item">
                    <span className="tasks-meta-label">
                      <User style={{ width: 13, height: 13 }} /> Người thực hiện
                    </span>
                    <span className="tasks-meta-val row" style={{ gap: 7 }}>
                      <AiAvatar name={selectedTask.assignee?.name || 'AI'} size={22} />
                      <span>{selectedTask.assignee?.name || 'Chưa phân công'}</span>
                    </span>
                  </div>
                  <div className="tasks-meta-item">
                    <span className="tasks-meta-label">
                      <FolderKanban style={{ width: 13, height: 13 }} /> Dự án
                    </span>
                    <span className="tasks-meta-val">
                      {selectedTask.project ? (
                        <Link className="blue" to={`/projects/${selectedTask.project.id}`}>
                          {selectedTask.project.name}
                        </Link>
                      ) : (
                        '—'
                      )}
                    </span>
                  </div>
                  <div className="tasks-meta-item">
                    <span className="tasks-meta-label">
                      <Calendar style={{ width: 13, height: 13 }} /> Hạn hoàn thành
                    </span>
                    <span className="tasks-meta-val">{formatDateVi(selectedTask.due_date)}</span>
                  </div>
                  <div className="tasks-meta-item">
                    <span className="tasks-meta-label">
                      <ShieldAlert style={{ width: 13, height: 13 }} /> Mức quyền
                    </span>
                    <span className="tasks-meta-val">
                      {AUTONOMY_META[selectedTask.autonomy].label} ·{' '}
                      {AUTONOMY_META[selectedTask.autonomy].desc}
                    </span>
                  </div>
                  <div className="tasks-meta-item">
                    <span className="tasks-meta-label">
                      <Sparkles style={{ width: 13, height: 13 }} /> Công cụ
                    </span>
                    <span className="tasks-meta-val">
                      {selectedTask.tools.length > 0 ? selectedTask.tools.join(' · ') : 'Mặc định'}
                    </span>
                  </div>
                  <div className="tasks-meta-item">
                    <span className="tasks-meta-label">
                      <Link2 style={{ width: 13, height: 13 }} /> Phụ thuộc
                    </span>
                    <span className="tasks-meta-val">
                      {selectedTask.dependencies && selectedTask.dependencies.length > 0
                        ? selectedTask.dependencies
                            .map((d) => `${d.code} (${TASK_STATUS_META[d.status].label})`)
                            .join(', ')
                        : 'Không'}
                    </span>
                  </div>
                </div>

                {/* Spec Sections */}
                <div className="tasks-spec-stack">
                  <div className="tasks-spec-block">
                    <h4>Mục tiêu</h4>
                    <p className="small muted">{selectedTask.goal || 'Chưa cập nhật.'}</p>
                  </div>
                  <div className="tasks-spec-block">
                    <h4>Đầu vào</h4>
                    <p className="small muted">{selectedTask.inputs || 'Chưa cập nhật.'}</p>
                  </div>
                  <TaskInputFilesSection inputFiles={selectedTask.input_files} />
                  <div className="tasks-spec-block">
                    <h4>Đầu ra kỳ vọng</h4>
                    <p className="small muted">{selectedTask.expected_output || 'Chưa cập nhật.'}</p>
                  </div>
                  <div className="tasks-spec-block">
                    <h4>Tiêu chí nghiệm thu</h4>
                    <div className="stack" style={{ gap: 5 }}>
                      {(selectedTask.acceptance_criteria || 'Đạt chuẩn SocGO')
                        .split(';')
                        .filter((s) => s.trim())
                        .map((item, i) => (
                          <div key={i} className="row" style={{ gap: 7, alignItems: 'flex-start' }}>
                            <CheckCircle2
                              style={{ width: 14, height: 14, color: 'var(--success)', marginTop: 3, flex: 'none' }}
                            />
                            <span className="small">{item.trim()}</span>
                          </div>
                        ))}
                    </div>
                  </div>
                  <div className="tasks-spec-block">
                    <h4>Kết quả & Tệp bàn giao</h4>
                    <p className="small muted" style={{ whiteSpace: 'pre-wrap' }}>
                      {selectedTask.output_text || 'Chưa nộp kết quả cuối.'}
                    </p>
                    <CrmSuggestions outputText={selectedTask.output_text} />
                    {selectedTask.output_files && selectedTask.output_files.length > 0 && (
                      <div className="row wrap" style={{ marginTop: 8 }}>
                        {selectedTask.output_files.map((f, idx) => (
                          <span key={idx} className="filechip">
                            <Paperclip style={{ width: 12, height: 12 }} />
                            {f}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Action Box: Status & Review */}
                <form className="tasks-action-box" onSubmit={handleStatusChange}>
                  <h4>Cập nhật trạng thái / Nghiệm thu</h4>
                  <div className="row wrap" style={{ gap: 8 }}>
                    <select
                      className="field grow"
                      value={nextStatus}
                      onChange={(e) => setNextStatus(e.target.value as TaskStatus)}
                      aria-label="Chọn trạng thái mới"
                    >
                      {TASK_STATUSES.map((st) => (
                        <option key={st} value={st}>
                          {st} — {TASK_STATUS_META[st].label}
                        </option>
                      ))}
                    </select>
                    <button type="submit" className="btn primary" disabled={updatingStatus}>
                      Đổi trạng thái
                    </button>
                  </div>
                  <input
                    className="field"
                    placeholder="Ghi chú nhật ký (tùy chọn)..."
                    value={statusNote}
                    onChange={(e) => setStatusNote(e.target.value)}
                  />
                  <div className="row wrap" style={{ gap: 8 }}>
                    <button
                      type="button"
                      className="btn grow"
                      disabled={updatingStatus}
                      onClick={() => handleQuickReview(true)}
                    >
                      <Check className="icon" />
                      Nghiệm thu Đạt
                    </button>
                    <button
                      type="button"
                      className="btn danger grow"
                      disabled={updatingStatus}
                      onClick={() => handleQuickReview(false)}
                    >
                      <RotateCcw className="icon" />
                      Yêu cầu làm lại
                    </button>
                  </div>
                </form>

                {/* Worker Runs */}
                <div className="tasks-spec-block">
                  <h4>Lần chạy Worker ({selectedTask.runs?.length || 0})</h4>
                  {!selectedTask.runs || selectedTask.runs.length === 0 ? (
                    <p className="tiny muted">Chưa có lần chạy tự động nào.</p>
                  ) : (
                    <div className="stack" style={{ gap: 8 }}>
                      {selectedTask.runs.map((run) => {
                        const badgeCls =
                          run.status === 'succeeded'
                            ? 'green'
                            : run.status === 'failed'
                            ? 'red'
                            : 'blue';
                        const statusLabel =
                          run.status === 'succeeded'
                            ? 'Thành công'
                            : run.status === 'failed'
                            ? 'Thất bại'
                            : 'Đang chạy';
                        return (
                          <div key={run.id} className="tasks-run-item">
                            <span className="avatar tasks-mini-avt">#{run.attempt}</span>
                            <div className="grow" style={{ minWidth: 0 }}>
                              <div className="between">
                                <div className="strong small">{run.executor}</div>
                                <span className={`badge ${badgeCls}`}>{statusLabel}</span>
                              </div>
                              <div className="muted tiny">
                                Bắt đầu: {formatTimeVi(run.started_at)} {formatDateVi(run.started_at)}
                                {run.finished_at ? ` · Kết thúc: ${formatTimeVi(run.finished_at)}` : ''}
                              </div>
                              {run.output && (
                                <div className="tiny muted" style={{ marginTop: 4 }}>
                                  Kết quả: {run.output.slice(0, 220)}
                                  {run.output.length > 220 ? '…' : ''}
                                </div>
                              )}
                              {run.error && (
                                <div className="tiny" style={{ color: 'var(--danger)', marginTop: 4 }}>
                                  Lỗi: {run.error.slice(0, 220)}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Execution History Logs */}
                <div className="tasks-spec-block">
                  <h4>Lịch sử thực thi ({selectedTask.logs?.length || 0})</h4>
                  {!selectedTask.logs || selectedTask.logs.length === 0 ? (
                    <p className="tiny muted">Chưa có nhật ký.</p>
                  ) : (
                    <div className="stack" style={{ gap: 8 }}>
                      {selectedTask.logs.map((log) => (
                        <div key={log.id} className="tasks-run-item">
                          <span className="avatar tasks-mini-avt">{getInitials(log.actor)}</span>
                          <div className="grow" style={{ minWidth: 0 }}>
                            <div className="strong small">
                              {log.actor} · {log.action}
                            </div>
                            {log.note && <div className="muted tiny">{log.note}</div>}
                            <div className="muted tiny">
                              {formatDateVi(log.created_at)} · {formatTimeVi(log.created_at)}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="callout">
                  Giám đốc trao đổi chỉ đạo qua AI CEO; công việc mức Đỏ không thể chuyển sang
                  QUEUED khi phê duyệt liên quan chưa được duyệt.
                </div>

                <Link className="btn primary" to="/ceo" style={{ width: '100%' }}>
                  <Bot className="icon" />
                  Gửi phản hồi cho AI CEO
                </Link>
              </div>
            )}
          </aside>
        </>
      )}

      {/* Create Task Dialog (Compact 2-column executive layout — fixed header & footer, zero scroll) */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent
          className="v2-modal-lg"
          title="Tạo phiếu giao việc mới"
          description="Điền nhanh thông tin chuẩn SocGO. Phiếu sẽ xuất hiện ngay trên bảng Kanban."
        >
          <form className="task-modal-form" onSubmit={handleCreateTask}>
            <div className="task-modal-fields">
              <label className="tm-field">
                <span className="tm-label">
                  Tiêu đề công việc <span style={{ color: 'var(--danger)' }}>*</span>
                </span>
                <input
                  className="field"
                  required
                  autoFocus
                  placeholder="Ví dụ: Kiểm thử luồng thanh toán cước xe"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                />
              </label>

              <div className="tm-grid2">
                <label className="tm-field">
                  <span className="tm-label">Dự án</span>
                  <select
                    className="field"
                    value={newProjectId}
                    onChange={(e) => setNewProjectId(e.target.value)}
                  >
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="tm-field">
                  <span className="tm-label">Nhân sự AI phụ trách</span>
                  <select
                    className="field"
                    value={newAssigneeId}
                    onChange={(e) => setNewAssigneeId(e.target.value)}
                  >
                    <option value="">Chọn nhân sự AI...</option>
                    {agents
                      .filter((a) => a.department_id !== null)
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                  </select>
                </label>
              </div>

              <div className="tm-grid2">
                <div className="tm-field">
                  <span className="tm-label">Mức quyền tự chủ</span>
                  <div className="tm-autonomy-group" role="radiogroup" aria-label="Mức quyền tự chủ">
                    {(
                      [
                        { value: 'green', label: 'Xanh', sub: 'Tự làm' },
                        { value: 'yellow', label: 'Vàng', sub: 'Báo cáo' },
                        { value: 'red', label: 'Đỏ', sub: 'Cần duyệt' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        role="radio"
                        aria-checked={newAutonomy === opt.value}
                        className={`tm-auto-btn tone-${opt.value} ${newAutonomy === opt.value ? 'active' : ''}`}
                        onClick={() => setNewAutonomy(opt.value)}
                      >
                        <span className="tm-auto-dot" />
                        <span>{opt.label}</span>
                        <span className="tm-auto-sub">{opt.sub}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <label className="tm-field">
                  <span className="tm-label">Hạn hoàn thành</span>
                  <input
                    className="field"
                    type="date"
                    value={newDue}
                    onChange={(e) => setNewDue(e.target.value)}
                  />
                </label>
              </div>

              <div className="tm-grid2">
                <label className="tm-field">
                  <span className="tm-label">Đầu vào</span>
                  <input
                    className="field"
                    placeholder="Tài liệu, đặc tả, liên kết..."
                    value={newInputs}
                    onChange={(e) => setNewInputs(e.target.value)}
                  />
                </label>

                <label className="tm-field">
                  <span className="tm-label">Đầu ra kỳ vọng</span>
                  <input
                    className="field"
                    placeholder="Sản phẩm, báo cáo hoặc mã nguồn..."
                    value={newOutput}
                    onChange={(e) => setNewOutput(e.target.value)}
                  />
                </label>
              </div>

              <div className="tm-grid2">
                <label className="tm-field">
                  <span className="tm-label">Mục tiêu</span>
                  <textarea
                    className="field tm-textarea"
                    rows={2}
                    placeholder="Mục tiêu cụ thể cần đạt được..."
                    value={newGoal}
                    onChange={(e) => setNewGoal(e.target.value)}
                  />
                </label>

                <label className="tm-field">
                  <span className="tm-label">Tiêu chí nghiệm thu (ngăn cách bằng ;)</span>
                  <textarea
                    className="field tm-textarea"
                    rows={2}
                    placeholder="Đúng thiết kế; Không lỗi console; Chạy mượt mobile"
                    value={newCriteria}
                    onChange={(e) => setNewCriteria(e.target.value)}
                  />
                </label>
              </div>
            </div>

            <div className="v2-modal-foot">
              <span className="tiny muted">
                {newAutonomy === 'red'
                  ? 'Phiếu mức Đỏ sẽ chờ Giám đốc phê duyệt trước khi vào Hàng đợi.'
                  : 'Phiếu sẽ hiển thị ngay trên bảng Công việc.'}
              </span>
              <div className="row" style={{ gap: 8 }}>
                <button type="button" className="btn" onClick={() => setCreateOpen(false)}>
                  Hủy
                </button>
                <button type="submit" className="btn primary" disabled={creating || !newTitle.trim()}>
                  <Plus style={{ width: 15, height: 15 }} />
                  {creating ? 'Đang tạo...' : 'Tạo phiếu'}
                </button>
              </div>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
