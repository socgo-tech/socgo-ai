import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowUpRight,
  Building2,
  ChevronDown,
  Eye,
  EyeOff,
  GitFork,
  Layers,
  List,
  Pencil,
  Plus,
  Search,
  ShieldCheck,
  SlidersHorizontal,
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
import type { Agent, AgentScoreSummary, Department } from '@/types';

type ViewMode = 'org3d' | 'directory';
type SortKey = 'default' | 'first_pass_desc' | 'completed_desc' | 'name_asc';

interface DeptTheme {
  id: string;
  label: string;
  accent: string;
  base: string;
  soft: string;
  codeTag: string;
  subtitle: string;
}

const COLOR_PRESETS: Omit<DeptTheme, 'codeTag' | 'subtitle'>[] = [
  { id: 'blue', label: 'Xanh SocGO', accent: '#0056e0', base: '#cbd9f5', soft: '#eff6ff' },
  { id: 'amber', label: 'Hổ phách', accent: '#d97706', base: '#f5d9a6', soft: '#fffbeb' },
  { id: 'green', label: 'Xanh lá', accent: '#16a34a', base: '#bce8cb', soft: '#f0fdf4' },
  { id: 'purple', label: 'Tím kiến trúc', accent: '#7c3aed', base: '#d8ccf7', soft: '#f5f3ff' },
  { id: 'rose', label: 'Đỏ san hô', accent: '#e11d48', base: '#f6c5d0', soft: '#fff1f2' },
  { id: 'teal', label: 'Xanh ngọc', accent: '#0d9488', base: '#b5e5df', soft: '#f0fdfa' },
];

const BUILTIN_DEPT_META: Record<string, { colorId: string; codeTag: string; subtitle: string }> = {
  tech: {
    colorId: 'blue',
    codeTag: 'KHỐI KỸ THUẬT',
    subtitle: 'Sản phẩm, Kiến trúc & Kiểm thử',
  },
  marketing: {
    colorId: 'amber',
    codeTag: 'KHỐI TRUYỀN THÔNG',
    subtitle: 'Nội dung, Thiết kế & Video',
  },
  sales: {
    colorId: 'green',
    codeTag: 'KHỐI KINH DOANH',
    subtitle: 'Tìm khách, Tư vấn & CSKH',
  },
};

function resolveDeptTheme(dept: Department, fallbackIndex = 0): DeptTheme {
  const builtin = BUILTIN_DEPT_META[dept.code];
  const colorKey = dept.color || builtin?.colorId;
  const preset =
    COLOR_PRESETS.find((c) => c.id === colorKey || c.accent === colorKey) ||
    COLOR_PRESETS[fallbackIndex % COLOR_PRESETS.length];

  return {
    ...preset,
    codeTag: builtin?.codeTag || `KHỐI ${dept.code.toUpperCase()}`,
    subtitle: dept.description?.trim() || builtin?.subtitle || 'Đơn vị chuyên môn SocGO AI',
  };
}

function makeDeptSlug(input: string): string {
  return normalizeVi(input)
    .replace(/^ai[\s_-]+/i, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
}

export function PeoplePage() {
  const { showToast } = useToast();
  const [agents, setAgents] = useState<Agent[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [loading, setLoading] = useState(true);

  // View, 2D/3D Mode (default 2D), Search, Filters & Sort
  const [viewMode, setViewMode] = useState<ViewMode>('org3d');
  const [depth3D, setDepth3D] = useState(false);
  const [query, setQuery] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'' | 'active' | 'paused'>('');
  const [dateRange, setDateRange] = useState<DateRangeValue>(INITIAL_DATE_RANGE);
  const [sortBy, setSortBy] = useState<SortKey>('default');

  // Modals & inactive dept visibility
  const [createOpen, setCreateOpen] = useState(false);
  const [deptModalOpen, setDeptModalOpen] = useState(false);
  const [editingDept, setEditingDept] = useState<Department | null>(null);
  const [showInactiveDepts, setShowInactiveDepts] = useState(false);
  const [togglingDeptId, setTogglingDeptId] = useState<string | null>(null);
  const [mobileFilterOpen, setMobileFilterOpen] = useState(false);
  const [collapsedDeptIds, setCollapsedDeptIds] = useState<Record<string, boolean>>({});

  const toggleDeptCollapse = (deptId: string) => {
    setCollapsedDeptIds((prev) => ({ ...prev, [deptId]: !prev[deptId] }));
  };

  // Recruit new AI form
  const [name, setName] = useState('');
  const [role, setRole] = useState('');
  const [selectedDeptId, setSelectedDeptId] = useState('');
  const [skillsText, setSkillsText] = useState('');
  const [toolsText, setToolsText] = useState('');
  const [saving, setSaving] = useState(false);

  // Create / Edit Department form
  const [deptName, setDeptName] = useState('');
  const [deptCodeInput, setDeptCodeInput] = useState('');
  const [deptCodeTouched, setDeptCodeTouched] = useState(false);
  const [deptDesc, setDeptDesc] = useState('');
  const [deptColorId, setDeptColorId] = useState('purple');
  const [savingDept, setSavingDept] = useState(false);
  const [scoresByAgent, setScoresByAgent] = useState<Record<string, AgentScoreSummary>>({});

  const loadData = useCallback(async () => {
    try {
      const [res, scores] = await Promise.all([
        api.listAgents(),
        api.getAgentScores().catch(() => [] as AgentScoreSummary[]),
      ]);
      setAgents(res.data);
      setDepartments(res.departments);
      const map: Record<string, AgentScoreSummary> = {};
      for (const s of scores) map[s.agent_id] = s;
      setScoresByAgent(map);
      setSelectedDeptId((prev) => {
        if (prev && res.departments.some((d) => d.id === prev)) return prev;
        const tech = res.departments.find((d) => d.code === 'tech');
        return tech?.id || res.departments[0]?.id || '';
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải danh sách nhân sự AI.');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  const renderScoreBadge = (agentId: string) => {
    const sc = scoresByAgent[agentId];
    if (!sc || sc.total_score === null) return null;
    const cls = sc.tier === 'green' ? 'green' : sc.tier === 'yellow' ? 'yellow' : 'red';
    return (
      <span
        className={`badge ${cls} as-score-badge`}
        title={`Điểm 30 ngày: ${sc.total_score}/100 · Đạt lần đầu ${sc.first_pass_rate ?? 0}% · Tốc độ ${sc.speed_score ?? 0} · Làm lại TB ${sc.avg_rework}`}
      >
        {sc.total_score} đ
      </span>
    );
  };

  useEffect(() => {
    loadData();
  }, [loadData]);

  useRealtime(['agents', 'tasks', 'settings'], loadData);

  const handleCreateAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !role.trim()) return;
    setSaving(true);
    try {
      const targetDept = departments.find((d) => d.id === selectedDeptId) || departments[0];
      await api.createAgent({
        name: name.trim(),
        role: role.trim(),
        department_id: targetDept?.id || null,
        departmentCode: targetDept?.code,
        skills: skillsText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        tools: toolsText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        created_by: 'director',
      });
      setCreateOpen(false);
      setName('');
      setRole('');
      setSkillsText('');
      setToolsText('');
      await loadData();
      showToast('Đã tuyển thêm nhân sự AI mới vào sơ đồ tổ chức.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tạo nhân sự AI.');
    } finally {
      setSaving(false);
    }
  };

  const openCreateDepartment = () => {
    setEditingDept(null);
    setDeptName('');
    setDeptCodeInput('');
    setDeptCodeTouched(false);
    setDeptDesc('');
    setDeptColorId('purple');
    setDeptModalOpen(true);
  };

  const openEditDepartment = (dept: Department, idx: number) => {
    const theme = resolveDeptTheme(dept, idx);
    setEditingDept(dept);
    setDeptName(dept.name);
    setDeptCodeInput(dept.code);
    setDeptCodeTouched(true);
    setDeptDesc(dept.description || BUILTIN_DEPT_META[dept.code]?.subtitle || '');
    setDeptColorId(theme.id);
    setDeptModalOpen(true);
  };

  const handleSaveDepartment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deptName.trim()) return;
    setSavingDept(true);
    try {
      if (editingDept) {
        const updated = await api.updateDepartment(editingDept.id, {
          name: deptName.trim(),
          description: deptDesc.trim(),
          color: deptColorId,
        });
        setDeptModalOpen(false);
        setEditingDept(null);
        await loadData();
        showToast(`Đã cập nhật phòng ban "${updated.name}".`);
      } else {
        const finalCode = (deptCodeTouched ? deptCodeInput : makeDeptSlug(deptName)).trim();
        const created = await api.createDepartment({
          name: deptName.trim(),
          code: finalCode || undefined,
          description: deptDesc.trim(),
          color: deptColorId,
        });
        setDeptModalOpen(false);
        setDeptName('');
        setDeptCodeInput('');
        setDeptCodeTouched(false);
        setDeptDesc('');
        setDeptColorId('purple');
        await loadData();
        setSelectedDeptId(created.id);
        showToast(`Đã tạo phòng ban "${created.name}" thành công.`);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể lưu thông tin phòng ban.');
    } finally {
      setSavingDept(false);
    }
  };

  const handleToggleDepartmentStatus = async (dept: Department) => {
    const isCurrentlyActive = (dept.status ?? 'active') === 'active';
    const nextStatus: 'active' | 'inactive' = isCurrentlyActive ? 'inactive' : 'active';
    setTogglingDeptId(dept.id);
    try {
      await api.updateDepartment(dept.id, { status: nextStatus });
      if (nextStatus === 'inactive' && deptFilter === dept.id) {
        setDeptFilter('');
      }
      await loadData();
      showToast(
        nextStatus === 'inactive'
          ? `Đã tắt phòng ban "${dept.name}" (OFF). Anh có thể bật lại bất cứ lúc nào.`
          : `Đã bật lại phòng ban "${dept.name}" (ON).`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể đổi trạng thái phòng ban.');
    } finally {
      setTogglingDeptId(null);
    }
  };

  const ceoAgent = useMemo(() => agents.find((a) => a.department_id === null) || null, [agents]);
  const specialistAgents = useMemo(() => agents.filter((a) => a.department_id !== null), [agents]);

  // Consistent department order: Tech → Marketing → Sales → Custom departments by creation
  const orderedDepartments = useMemo(() => {
    const order: Record<string, number> = { tech: 0, marketing: 1, sales: 2 };
    return [...departments].sort((a, b) => {
      const oa = order[a.code] ?? 10;
      const ob = order[b.code] ?? 10;
      if (oa !== ob) return oa - ob;
      return (a.created_at || '').localeCompare(b.created_at || '');
    });
  }, [departments]);

  const deptThemeMap = useMemo(() => {
    const map = new Map<string, DeptTheme>();
    orderedDepartments.forEach((d, idx) => {
      map.set(d.id, resolveDeptTheme(d, idx));
    });
    return map;
  }, [orderedDepartments]);

  const stats = useMemo(() => {
    const active = specialistAgents.filter((a) => a.status === 'active').length;
    const paused = specialistAgents.length - active;
    const rated = specialistAgents.filter(
      (a) => a.first_pass_rate !== null && a.first_pass_rate !== undefined
    );
    const avgFirstPass =
      rated.length > 0
        ? Math.round(rated.reduce((sum, a) => sum + (a.first_pass_rate ?? 0), 0) / rated.length)
        : null;
    const totalCompleted = agents.reduce((s, a) => s + (a.completed_count || 0), 0);
    const totalActiveTasks = agents.reduce((s, a) => s + (a.active_count || 0), 0);
    return {
      totalAll: agents.length,
      specialists: specialistAgents.length,
      active,
      paused,
      avgFirstPass,
      totalCompleted,
      totalActiveTasks,
    };
  }, [agents, specialistAgents]);

  const hasFilters = Boolean(
    query.trim() || deptFilter || statusFilter || isDateRangeActive(dateRange) || sortBy !== 'default'
  );

  const activeDepartments = useMemo(
    () => orderedDepartments.filter((d) => (d.status ?? 'active') === 'active'),
    [orderedDepartments]
  );
  const inactiveDepartments = useMemo(
    () => orderedDepartments.filter((d) => d.status === 'inactive'),
    [orderedDepartments]
  );

  const displayedDepartments = useMemo(
    () => (showInactiveDepts ? orderedDepartments : activeDepartments),
    [showInactiveDepts, orderedDepartments, activeDepartments]
  );

  const visibleDepartments = useMemo(
    () =>
      deptFilter
        ? displayedDepartments.filter((d) => d.id === deptFilter)
        : displayedDepartments,
    [displayedDepartments, deptFilter]
  );

  const matchAgent = useCallback(
    (a: Agent) => {
      if (deptFilter && a.department_id !== deptFilter) return false;
      if (statusFilter && a.status !== statusFilter) return false;
      const q = normalizeVi(query);
      if (
        q &&
        !normalizeVi(a.name).includes(q) &&
        !normalizeVi(a.role).includes(q) &&
        !(a.skills || []).some((s) => normalizeVi(s).includes(q)) &&
        !(a.tools || []).some((t) => normalizeVi(t).includes(q))
      ) {
        return false;
      }
      if (!matchesDateRange(a.created_at, dateRange)) return false;
      return true;
    },
    [deptFilter, statusFilter, query, dateRange]
  );

  const sortAgents = useCallback(
    (list: Agent[]) => {
      if (sortBy === 'default') {
        return [...list].sort((a, b) => {
          const aHead = normalizeVi(a.role).includes('truong phong') ? 0 : 1;
          const bHead = normalizeVi(b.role).includes('truong phong') ? 0 : 1;
          if (aHead !== bHead) return aHead - bHead;
          return 0;
        });
      }
      return [...list].sort((a, b) => {
        if (sortBy === 'first_pass_desc') {
          return (b.first_pass_rate ?? -1) - (a.first_pass_rate ?? -1);
        }
        if (sortBy === 'completed_desc') {
          return (b.completed_count ?? 0) - (a.completed_count ?? 0);
        }
        return a.name.localeCompare(b.name, 'vi');
      });
    },
    [sortBy]
  );

  const filteredSpecialists = useMemo(
    () => sortAgents(specialistAgents.filter(matchAgent)),
    [specialistAgents, matchAgent, sortAgents]
  );

  const filteredDirectory = useMemo(() => {
    const base = agents.filter((a) => {
      if (a.department_id === null) {
        if (deptFilter) return false;
        return matchAgent(a);
      }
      return matchAgent(a);
    });
    if (sortBy === 'default') {
      return [...base].sort((a, b) => {
        if (a.department_id === null) return -1;
        if (b.department_id === null) return 1;
        const aHead = normalizeVi(a.role).includes('truong phong') ? 0 : 1;
        const bHead = normalizeVi(b.role).includes('truong phong') ? 0 : 1;
        if (a.department_id === b.department_id) return aHead - bHead;
        return (a.department?.code || '').localeCompare(b.department?.code || '');
      });
    }
    return sortAgents(base);
  }, [agents, deptFilter, matchAgent, sortBy, sortAgents]);

  const deptCountMap = useMemo(() => {
    const map: Record<string, number> = {};
    for (const a of specialistAgents) {
      if (a.department_id) map[a.department_id] = (map[a.department_id] || 0) + 1;
    }
    return map;
  }, [specialistAgents]);

  const resetFilters = () => {
    setQuery('');
    setDeptFilter('');
    setStatusFilter('');
    setDateRange(INITIAL_DATE_RANGE);
    setSortBy('default');
  };

  const selectedRecruitDept = orderedDepartments.find((d) => d.id === selectedDeptId);
  const previewDeptPreset =
    COLOR_PRESETS.find((c) => c.id === deptColorId) || COLOR_PRESETS[3];
  const previewDeptCode = (deptCodeTouched ? deptCodeInput : makeDeptSlug(deptName)) || 'phong_moi';

  // Single-row grid & exact center-to-center bridge calculation for ALL department counts
  const visibleCount = visibleDepartments.length;
  const isDense = visibleCount >= 4;
  const gridColsStyle =
    visibleCount === 1
      ? 'minmax(0, 620px)'
      : `repeat(${visibleCount}, minmax(0, 1fr))`;

  const bridgeWidthStyle =
    visibleCount <= 1
      ? '0px'
      : `calc(100% - (100% / ${visibleCount}) + 4px)`;

  const activeSelectFilterCount =
    (statusFilter ? 1 : 0) + (isDateRangeActive(dateRange) ? 1 : 0) + (sortBy !== 'default' ? 1 : 0);

  return (
    <div className="zo-page pp-page">
      {/* Executive Header */}
      <header className="zo-head pp-head">
        <div>
          <div className="row" style={{ gap: 10 }}>
            <h1>Nhân sự AI</h1>
            <span className="zo-state-pill live">
              <i />
              {stats.active}/{stats.specialists} đang hoạt động
            </span>
          </div>
          <p className="muted small" style={{ marginTop: 4 }}>
            Sơ đồ cơ cấu tổ chức theo khối phòng ban và nhân sự AI · Điều phối tập trung qua AI CEO.
          </p>
        </div>

        <div className="pp-head-actions">
          <div className="tasks-view-switch pp-view-switch" role="tablist" aria-label="Chế độ xem nhân sự AI">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'org3d'}
              className={`tasks-view-btn ${viewMode === 'org3d' ? 'active' : ''}`}
              onClick={() => setViewMode('org3d')}
            >
              <GitFork style={{ width: 15, height: 15 }} />
              Sơ đồ tổ chức
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'directory'}
              className={`tasks-view-btn ${viewMode === 'directory' ? 'active' : ''}`}
              onClick={() => setViewMode('directory')}
            >
              <List style={{ width: 15, height: 15 }} />
              Danh sách
            </button>
          </div>

          <div className="pp-head-btns">
            <button type="button" className="btn" onClick={openCreateDepartment}>
              <Building2 className="icon" />
              <span>Thêm phòng ban</span>
            </button>

            <button type="button" className="btn primary" onClick={() => setCreateOpen(true)}>
              <Plus className="icon" />
              <span>Tuyển nhân sự AI</span>
            </button>
          </div>
        </div>
      </header>

      {/* Unified 4-Cell Architectural Ledger */}
      <section className="zo-ledger" aria-label="Tổng quan đội ngũ AI">
        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Tổng đội ngũ AI</div>
          <div className="zo-ledger-val">{loading ? '—' : stats.totalAll}</div>
          <div className="zo-ledger-sub">
            1 AI CEO · {stats.specialists} chuyên môn · {departments.length} phòng
          </div>
        </div>

        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Đang sẵn sàng</div>
          <div className="zo-ledger-val">
            {loading ? '—' : stats.active}
            <span className="zo-ledger-denom"> / {loading ? '—' : stats.specialists}</span>
          </div>
          <div className="zo-ledger-sub">{stats.paused} nhân sự đang tạm dừng</div>
        </div>

        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Đạt lần đầu TB</div>
          <div className="zo-ledger-val">
            {loading ? '—' : stats.avgFirstPass !== null ? `${stats.avgFirstPass}%` : '—'}
          </div>
          <div className="zo-quota-row">
            <span className="zo-quota-track">
              <i style={{ width: `${stats.avgFirstPass ?? 0}%` }} />
            </span>
          </div>
        </div>

        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Sản lượng bàn giao</div>
          <div className="zo-ledger-val">{loading ? '—' : stats.totalCompleted}</div>
          <div className="zo-ledger-sub">
            phiếu hoàn thành · {stats.totalActiveTasks} đang xử lý
          </div>
        </div>
      </section>

      {/* Unified Filter & Search Toolbar */}
      <div className={`tasks-toolbar pp-toolbar${mobileFilterOpen ? ' is-filters-open' : ''}`}>
        <div className="pp-seg-tabs" role="tablist" aria-label="Lọc theo phòng ban">
          <button
            type="button"
            role="tab"
            aria-selected={deptFilter === ''}
            className={`zg-tab ${deptFilter === '' ? 'active' : ''}`}
            onClick={() => setDeptFilter('')}
          >
            Tất cả <span>{stats.specialists}</span>
          </button>
          {displayedDepartments.map((d) => {
            const theme = deptThemeMap.get(d.id);
            const isOff = d.status === 'inactive';
            return (
              <button
                key={d.id}
                type="button"
                role="tab"
                aria-selected={deptFilter === d.id}
                className={`zg-tab ${deptFilter === d.id ? 'active' : ''}`}
                style={isOff ? { opacity: 0.65 } : undefined}
                onClick={() => setDeptFilter(d.id)}
              >
                <i
                  className="pp-dept-tab-dot"
                  style={{ background: isOff ? '#94a3b8' : theme?.accent || '#64748b' }}
                />
                {d.name} <span>{deptCountMap[d.id] || 0}</span>
              </button>
            );
          })}
        </div>

        <div className="kb-search-row pp-search-row">
          <div className="tasks-search-box">
            <Search className="tasks-search-ico" />
            <input
              type="search"
              placeholder="Tìm AI, vai trò, kỹ năng..."
              aria-label="Tìm nhân sự AI"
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

          <button
            type="button"
            className={`kb-filter-toggle${mobileFilterOpen || activeSelectFilterCount > 0 ? ' is-active' : ''}`}
            aria-expanded={mobileFilterOpen}
            onClick={() => setMobileFilterOpen((v) => !v)}
          >
            <SlidersHorizontal style={{ width: 15, height: 15 }} />
            <span>Lọc</span>
            {activeSelectFilterCount > 0 && (
              <span className="kb-filter-badge">{activeSelectFilterCount}</span>
            )}
          </button>
        </div>

        <div className="tasks-filter-selects pp-filter-selects">
          <select
            className="tasks-select"
            aria-label="Lọc theo trạng thái AI"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as '' | 'active' | 'paused')}
          >
            <option value="">Trạng thái</option>
            <option value="active">Đang hoạt động</option>
            <option value="paused">Đang tạm dừng</option>
          </select>

          <DateRangeFilter
            value={dateRange}
            onChange={setDateRange}
            label="Lọc theo ngày tạo nhân sự AI"
          />

          <select
            className="tasks-select"
            aria-label="Sắp xếp nhân sự AI"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortKey)}
          >
            <option value="default">Sắp xếp: Cơ cấu</option>
            <option value="first_pass_desc">Đạt lần đầu cao</option>
            <option value="completed_desc">Xong nhiều nhất</option>
            <option value="name_asc">Tên A → Z</option>
          </select>

          {hasFilters && (
            <button type="button" className="btn ghost sm" onClick={resetFilters}>
              <X style={{ width: 13, height: 13 }} />
              Đặt lại
            </button>
          )}
        </div>
      </div>

      {/* Main Content Area */}
      {loading ? (
        <section className="zo-panel" style={{ padding: 48, textAlign: 'center' }}>
          <span className="muted small">Đang tải cơ cấu tổ chức AI...</span>
        </section>
      ) : viewMode === 'org3d' ? (
        <section
          className={`org3d-stage ${depth3D ? 'is-3d' : 'is-flat'}`}
          aria-label="Mô hình sơ đồ tổ chức 3D SocGO AI"
        >
          {/* Architectural Perspective Floorplane */}
          <div className="org3d-floor-plane" aria-hidden="true" />

          {/* Top Bar inside 3D Studio */}
          <div className="org3d-topbar">
            <div className="org3d-tier-legend">
              <span>
                <i style={{ background: '#f59e0b' }} />
                Tầng 1 · Lãnh đạo
              </span>
              <span>
                <i style={{ background: '#0056e0' }} />
                Tầng 2 · AI CEO
              </span>
              <span>
                <i style={{ background: '#16a34a' }} />
                Tầng 3 · {visibleDepartments.length} Phòng ban ({filteredSpecialists.length} AI)
              </span>
            </div>

            <div className="row wrap" style={{ gap: 8 }}>
              {inactiveDepartments.length > 0 && (
                <button
                  type="button"
                  className={`org3d-depth-toggle ${showInactiveDepts ? 'active' : ''}`}
                  onClick={() => setShowInactiveDepts((v) => !v)}
                  title="Hiện hoặc ẩn các phòng ban đang tắt (OFF)"
                >
                  {showInactiveDepts ? (
                    <EyeOff style={{ width: 14, height: 14 }} />
                  ) : (
                    <Eye style={{ width: 14, height: 14 }} />
                  )}
                  {showInactiveDepts
                    ? `Ẩn ${inactiveDepartments.length} phòng đang tắt`
                    : `Hiện ${inactiveDepartments.length} phòng đang tắt`}
                </button>
              )}

              <button
                type="button"
                className={`org3d-depth-toggle ${depth3D ? 'active' : ''}`}
                onClick={() => setDepth3D((v) => !v)}
                title="Bật/tắt chiều sâu khối 3D"
              >
                <Layers style={{ width: 14, height: 14 }} />
                {depth3D ? 'Khối nổi 3D' : 'Góc phẳng 2D'}
              </button>
            </div>
          </div>

          {/* 3D Architectural Hierarchy Scene */}
          <div className="org3d-scene">
            {/* LEVEL 0: HUMAN DIRECTOR PEDESTAL */}
            <div className="org3d-tier-wrap">
              <div className="org3d-director-slab">
                <div className="org3d-director-face">
                  <img
                    src="/brand/socgo-icon.png"
                    alt="Giám đốc SocGO"
                    className="org3d-director-logo"
                  />
                  <div className="org3d-director-meta">
                    <span className="org3d-micro-kicker director">TẦNG LÃNH ĐẠO</span>
                    <strong>Giám đốc</strong>
                    <span>Quyết định chiến lược & phê duyệt</span>
                  </div>
                  <span className="org3d-shield">
                    <ShieldCheck style={{ width: 16, height: 16 }} />
                  </span>
                </div>
              </div>
            </div>

            {/* 3D Vertical Energy Conduit */}
            <div className="org3d-conduit-v" aria-hidden="true">
              <span className="org3d-pulse" />
            </div>

            {/* LEVEL 1: AI CEO COMMAND DECK */}
            <div className="org3d-tier-wrap">
              {ceoAgent ? (
                <Link className="org3d-ceo-deck" to={`/people/${ceoAgent.id}`}>
                  <div className="org3d-ceo-face">
                    <div className="org3d-avatar-socket ceo">
                      <AiAvatar name={ceoAgent.name} size={50} status={ceoAgent.status} />
                    </div>
                    <div className="org3d-ceo-body">
                      <div className="row" style={{ gap: 8 }}>
                        <span className="org3d-micro-kicker blue">TRUNG TÂM ĐIỀU HÀNH</span>
                        <span className="org3d-live-tag">1 CEO duy nhất</span>
                      </div>
                      <div className="org3d-ceo-title">{ceoAgent.name}</div>
                      <div className="org3d-ceo-desc">
                        {ceoAgent.role} · Điều phối {activeDepartments.length} khối hoạt động &{' '}
                        {stats.specialists} nhân sự AI
                      </div>
                    </div>
                    <span className="org3d-open-btn" aria-hidden="true">
                      <ArrowUpRight style={{ width: 17, height: 17 }} />
                    </span>
                  </div>
                </Link>
              ) : (
                <div className="org3d-ceo-deck">
                  <div className="org3d-ceo-face">
                    <div className="org3d-avatar-socket ceo">
                      <AiAvatar name="AI CEO" size={50} status="active" />
                    </div>
                    <div className="org3d-ceo-body">
                      <span className="org3d-micro-kicker blue">TRUNG TÂM ĐIỀU HÀNH</span>
                      <div className="org3d-ceo-title">AI CEO</div>
                      <div className="org3d-ceo-desc">Điều phối toàn công ty</div>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* 3D Manifold Bridge to Departments */}
            <div
              className={`org3d-bridge ${visibleCount <= 1 ? 'single' : ''}`}
              aria-hidden="true"
            >
              <div className="org3d-bridge-stem">
                <span className="org3d-pulse delay" />
              </div>
              {visibleCount > 1 && (
                <div className="org3d-bridge-rail" style={{ width: bridgeWidthStyle }}>
                  <span className="org3d-rail-pulse left" />
                  <span className="org3d-rail-pulse right" />
                </div>
              )}
            </div>

            {/* LEVEL 2 & 3: DEPARTMENT PAVILIONS & MEMBER WORKSTATIONS (ALWAYS SINGLE ROW) */}
            <div
              className={`org3d-rooms-grid ${isDense ? 'is-dense' : ''}`}
              style={{
                gridTemplateColumns: gridColsStyle,
                justifyContent: visibleCount === 1 ? 'center' : undefined,
              }}
            >
              {visibleDepartments.map((dept, idx) => {
                const theme = deptThemeMap.get(dept.id) || resolveDeptTheme(dept, idx);
                const members = filteredSpecialists.filter((a) => a.department_id === dept.id);
                const head = members.find((m) => normalizeVi(m.role).includes('truong phong'));
                const specialists = members.filter((m) => m.id !== head?.id);
                const deptCompleted = members.reduce((s, m) => s + (m.completed_count || 0), 0);
                const deptActive = members.filter((m) => m.status === 'active').length;

                const isOff = dept.status === 'inactive';
                const isCollapsed = Boolean(collapsedDeptIds[dept.id]);

                return (
                  <article
                    key={dept.id}
                    className={`org3d-room ${isOff ? 'is-off' : ''} ${isCollapsed ? 'is-collapsed' : ''}`}
                    style={
                      {
                        '--room-accent': theme.accent,
                        '--room-base': theme.base,
                        '--room-soft': theme.soft,
                      } as React.CSSProperties
                    }
                  >
                    {/* Vertical drop connector into room roof */}
                    <div className="org3d-room-drop" aria-hidden="true">
                      <span className="org3d-pulse drop" />
                      <span className="org3d-node-dot" />
                    </div>

                    {/* 3D / 2D Room Surface */}
                    <div className="org3d-room-slab">
                      {/* Department Roof Plaque */}
                      <header className="org3d-room-head">
                        <div className="org3d-room-head-top">
                          <span className="org3d-room-kicker truncate">{theme.codeTag}</span>
                          <div className="row" style={{ gap: 5, flex: 'none' }}>
                            {isOff ? (
                              <span className="org3d-off-pill">Đang tắt</span>
                            ) : (
                              <span className="org3d-room-count">{members.length} AI</span>
                            )}
                            <button
                              type="button"
                              className="org3d-room-act"
                              title={`Sửa ${dept.name}`}
                              aria-label={`Sửa ${dept.name}`}
                              onClick={() => openEditDepartment(dept, idx)}
                            >
                              <Pencil style={{ width: 12, height: 12 }} />
                            </button>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={!isOff}
                              className={`org3d-dept-switch ${!isOff ? 'is-on' : ''}`}
                              disabled={togglingDeptId === dept.id}
                              title={isOff ? `Bật lại ${dept.name} (ON)` : `Tắt ${dept.name} (OFF)`}
                              aria-label={isOff ? `Bật ${dept.name}` : `Tắt ${dept.name}`}
                              onClick={() => handleToggleDepartmentStatus(dept)}
                            >
                              <span className="org3d-dept-switch-knob" />
                            </button>
                            <button
                              type="button"
                              className={`org3d-room-collapse${isCollapsed ? ' is-collapsed' : ''}`}
                              aria-expanded={!isCollapsed}
                              aria-label={isCollapsed ? `Mở rộng ${dept.name}` : `Thu gọn ${dept.name}`}
                              onClick={() => toggleDeptCollapse(dept.id)}
                            >
                              <ChevronDown style={{ width: 14, height: 14 }} />
                            </button>
                          </div>
                        </div>
                        <div className="org3d-room-title-row">
                          <h2 className="truncate">{dept.name}</h2>
                          <span className="org3d-room-stat">
                            {deptActive} online · {deptCompleted} xong
                          </span>
                        </div>
                        <p className="org3d-room-sub truncate" title={theme.subtitle}>
                          {theme.subtitle}
                        </p>
                      </header>

                      {/* Interior: Department Head Desk + Connected Specialist Desks */}
                      <div className="org3d-room-floor">
                        {members.length === 0 ? (
                          <div className="pp-member-empty">
                            <p style={{ marginBottom: 8 }}>
                              {hasFilters
                                ? 'Không có nhân sự khớp bộ lọc.'
                                : 'Phòng ban chưa có nhân sự AI.'}
                            </p>
                            {!hasFilters && (
                              <button
                                type="button"
                                className="btn sm"
                                onClick={() => {
                                  setSelectedDeptId(dept.id);
                                  setCreateOpen(true);
                                }}
                              >
                                <Plus style={{ width: 13, height: 13 }} />
                                Tuyển AI vào phòng này
                              </button>
                            )}
                          </div>
                        ) : (
                          <>
                            {/* Department Head 3D Desk */}
                            {head && (
                              <div className="org3d-lead-zone">
                                <Link to={`/people/${head.id}`} className="org3d-desk is-lead">
                                  <div className="org3d-desk-top">
                                    <div className="org3d-avatar-socket">
                                      <AiAvatar name={head.name} size={42} status={head.status} />
                                    </div>
                                    <div className="org3d-desk-info">
                                      <div className="org3d-desk-name">
                                        <strong className="truncate">{head.name}</strong>
                                        <span className="org3d-lead-pill">Trưởng phòng</span>
                                      </div>
                                      <span className="org3d-desk-role truncate">{head.role}</span>
                                    </div>
                                    <ArrowUpRight className="org3d-desk-arrow" />
                                  </div>

                                  <div className="org3d-desk-foot">
                                    <div className="pp-member-skills">
                                      {(head.skills || []).slice(0, 2).map((sk) => (
                                        <span key={sk} className="pp-skill-chip">
                                          {sk}
                                        </span>
                                      ))}
                                      {(head.skills || []).length > 2 && (
                                        <span className="pp-skill-more">
                                          +{(head.skills || []).length - 2}
                                        </span>
                                      )}
                                    </div>
                                    <div className="pp-member-metrics">
                                      {renderScoreBadge(head.id)}
                                      <span>{head.completed_count ?? 0} xong</span>
                                      {(head.active_count ?? 0) > 0 && (
                                        <span className="is-live">{head.active_count} chạy</span>
                                      )}
                                      {head.first_pass_rate !== null &&
                                        head.first_pass_rate !== undefined && (
                                          <span
                                            className={
                                              head.first_pass_rate >= 80
                                                ? 'is-good'
                                                : head.first_pass_rate < 60
                                                ? 'is-warn'
                                                : ''
                                            }
                                          >
                                            {head.first_pass_rate}%
                                          </span>
                                        )}
                                    </div>
                                  </div>
                                </Link>

                                {specialists.length > 0 && (
                                  <div className="org3d-sub-stem" aria-hidden="true">
                                    <span>Nhân sự chuyên môn ({specialists.length})</span>
                                  </div>
                                )}
                              </div>
                            )}

                            {/* Specialist 3D Workstations */}
                            {specialists.length > 0 && (
                              <div className="org3d-desks-stack">
                                {specialists.map((m) => {
                                  const doneCount = m.completed_count ?? 0;
                                  const activeTasks = m.active_count ?? 0;
                                  const fpr = m.first_pass_rate;
                                  const topSkills = (m.skills || []).slice(0, 2);

                                  return (
                                    <Link key={m.id} to={`/people/${m.id}`} className="org3d-desk">
                                      <div className="org3d-desk-top">
                                        <div className="org3d-avatar-socket">
                                          <AiAvatar name={m.name} size={38} status={m.status} />
                                        </div>
                                        <div className="org3d-desk-info">
                                          <div className="org3d-desk-name">
                                            <strong className="truncate">{m.name}</strong>
                                          </div>
                                          <span className="org3d-desk-role truncate">{m.role}</span>
                                        </div>
                                        <ArrowUpRight className="org3d-desk-arrow" />
                                      </div>

                                      <div className="org3d-desk-foot">
                                        <div className="pp-member-skills">
                                          {topSkills.map((sk) => (
                                            <span key={sk} className="pp-skill-chip">
                                              {sk}
                                            </span>
                                          ))}
                                          {(m.skills || []).length > 2 && (
                                            <span className="pp-skill-more">
                                              +{(m.skills || []).length - 2}
                                            </span>
                                          )}
                                        </div>
                                        <div className="pp-member-metrics">
                                          {renderScoreBadge(m.id)}
                                          <span>{doneCount} xong</span>
                                          {activeTasks > 0 && (
                                            <span className="is-live">{activeTasks} chạy</span>
                                          )}
                                          {fpr !== null && fpr !== undefined && (
                                            <span
                                              className={
                                                fpr >= 80 ? 'is-good' : fpr < 60 ? 'is-warn' : ''
                                              }
                                            >
                                              {fpr}%
                                            </span>
                                          )}
                                        </div>
                                      </div>
                                    </Link>
                                  );
                                })}
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          </div>
        </section>
      ) : (
        /* Executive Directory Table View */
        <section className="zo-panel" aria-label="Danh sách chi tiết nhân sự AI">
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Nhân sự AI</th>
                  <th>Phòng ban</th>
                  <th>Kỹ năng chính</th>
                  <th>Sản lượng</th>
                  <th>Điểm 30 ngày</th>
                  <th>Đạt lần đầu</th>
                  <th>Ngày tham gia</th>
                  <th>Trạng thái</th>
                  <th style={{ width: 64 }} />
                </tr>
              </thead>
              <tbody>
                {filteredDirectory.length === 0 ? (
                  <tr>
                    <td colSpan={9} style={{ textAlign: 'center', padding: 36 }} className="muted">
                      Không có nhân sự AI nào phù hợp với bộ lọc.
                    </td>
                  </tr>
                ) : (
                  filteredDirectory.map((a) => {
                    const dept = a.department;
                    const theme = dept ? deptThemeMap.get(dept.id) : null;
                    const isHead = normalizeVi(a.role).includes('truong phong');
                    const fpr = a.first_pass_rate;

                    return (
                      <tr key={a.id}>
                        <td>
                          <Link to={`/people/${a.id}`} className="row" style={{ gap: 10 }}>
                            <AiAvatar name={a.name} size={36} status={a.status} />
                            <div style={{ minWidth: 0 }}>
                              <div className="row" style={{ gap: 6 }}>
                                <strong className="small">{a.name}</strong>
                                {a.department_id === null && (
                                  <span className="pp-role-badge ceo">Cấp công ty</span>
                                )}
                                {isHead && <span className="pp-lead-tag">Trưởng phòng</span>}
                              </div>
                              <div className="tiny muted">{a.role}</div>
                            </div>
                          </Link>
                        </td>
                        <td>
                          {dept ? (
                            <span className="row small" style={{ gap: 6 }}>
                              <span
                                className="pp-dept-dot"
                                style={{ background: theme?.accent || '#64748b' }}
                              />
                              {dept.name}
                            </span>
                          ) : (
                            <span className="small muted">Ban điều hành</span>
                          )}
                        </td>
                        <td>
                          <div className="pp-member-skills">
                            {(a.skills || []).slice(0, 3).map((s) => (
                              <span key={s} className="pp-skill-chip">
                                {s}
                              </span>
                            ))}
                            {(a.skills || []).length > 3 && (
                              <span className="pp-skill-more">+{(a.skills || []).length - 3}</span>
                            )}
                            {(!a.skills || a.skills.length === 0) && (
                              <span className="tiny muted">—</span>
                            )}
                          </div>
                        </td>
                        <td className="small" style={{ fontVariantNumeric: 'tabular-nums' }}>
                          <b>{a.completed_count ?? 0}</b> <span className="muted">xong</span>
                          {(a.active_count ?? 0) > 0 && (
                            <span className="tiny blue" style={{ marginLeft: 6 }}>
                              · {a.active_count} chạy
                            </span>
                          )}
                        </td>
                        <td>
                          {renderScoreBadge(a.id) || <span className="tiny muted">Chưa có</span>}
                        </td>
                        <td style={{ minWidth: 120 }}>
                          {fpr !== null && fpr !== undefined ? (
                            <div className="row" style={{ gap: 8 }}>
                              <span
                                className="small strong"
                                style={{ fontVariantNumeric: 'tabular-nums', width: 34 }}
                              >
                                {fpr}%
                              </span>
                              <div className="pr-progress-track" style={{ flex: 1 }}>
                                <i style={{ width: `${fpr}%` }} />
                              </div>
                            </div>
                          ) : (
                            <span className="tiny muted">—</span>
                          )}
                        </td>
                        <td>
                          <div className="small" style={{ fontVariantNumeric: 'tabular-nums' }}>
                            {formatDateVi(a.created_at)}
                          </div>
                          <div className="tiny muted" style={{ fontVariantNumeric: 'tabular-nums' }}>
                            {formatTimeVi(a.created_at)}
                          </div>
                        </td>
                        <td>
                          <span className={`badge ${a.status === 'active' ? 'green' : 'yellow'}`}>
                            {a.status === 'active' ? 'Hoạt động' : 'Tạm dừng'}
                          </span>
                        </td>
                        <td>
                          <Link
                            to={`/people/${a.id}`}
                            className="btn ghost sm"
                            aria-label={`Xem hồ sơ ${a.name}`}
                          >
                            <ArrowUpRight style={{ width: 15, height: 15 }} />
                          </Link>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Zero-Scroll Modal: Add / Edit Department */}
      <Dialog
        open={deptModalOpen}
        onOpenChange={(open) => {
          setDeptModalOpen(open);
          if (!open) setEditingDept(null);
        }}
      >
        <DialogContent
          className="v2-modal-lg"
          title={editingDept ? `Sửa phòng ban · ${editingDept.name}` : 'Thêm phòng ban mới'}
          description={
            editingDept
              ? 'Cập nhật tên, mô tả chức năng và màu nhận diện của phòng ban.'
              : 'Phòng ban mới sẽ hiển thị ngay cùng hàng trên sơ đồ tổ chức và bộ lọc toàn hệ thống.'
          }
        >
          <form className="task-modal-form" onSubmit={handleSaveDepartment}>
            <div className="task-modal-fields">
              {/* Live Department Roof Preview */}
              <div
                className="pp-dept-preview"
                style={
                  {
                    '--room-accent': previewDeptPreset.accent,
                    '--room-base': previewDeptPreset.base,
                    '--room-soft': previewDeptPreset.soft,
                  } as React.CSSProperties
                }
              >
                <div className="between">
                  <span className="org3d-room-kicker">
                    KHỐI {(editingDept ? editingDept.code : previewDeptCode).toUpperCase()}
                  </span>
                  <span className="org3d-room-count">
                    {editingDept ? deptCountMap[editingDept.id] || 0 : 0} AI
                  </span>
                </div>
                <strong style={{ fontSize: 15.5, color: 'var(--ink)' }}>
                  {deptName.trim() || 'Tên phòng ban mới'}
                </strong>
                <span className="tiny muted">
                  {deptDesc.trim() || 'Mô tả ngắn về chức năng, phạm vi phụ trách của phòng ban'}
                </span>
              </div>

              <div className="tm-grid2">
                <label className="tm-field">
                  <span className="tm-label">
                    Tên phòng ban <span style={{ color: 'var(--danger)' }}>*</span>
                  </span>
                  <input
                    className="field"
                    required
                    autoFocus
                    placeholder="Ví dụ: AI Vận hành, Phòng Tài chính..."
                    value={deptName}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDeptName(val);
                      if (!editingDept && !deptCodeTouched) {
                        setDeptCodeInput(makeDeptSlug(val));
                      }
                    }}
                  />
                </label>

                <label className="tm-field">
                  <span className="tm-label">Mã phòng ban (slug không dấu)</span>
                  <input
                    className="field"
                    disabled={Boolean(editingDept)}
                    placeholder="Ví dụ: van_hanh, finance..."
                    value={
                      editingDept
                        ? editingDept.code
                        : deptCodeTouched
                        ? deptCodeInput
                        : makeDeptSlug(deptName)
                    }
                    onChange={(e) => {
                      setDeptCodeTouched(true);
                      setDeptCodeInput(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''));
                    }}
                  />
                </label>
              </div>

              <label className="tm-field">
                <span className="tm-label">Mô tả chức năng</span>
                <input
                  className="field"
                  placeholder="Ví dụ: Điều phối tài xế, quản lý chất lượng chuyến & SLA"
                  value={deptDesc}
                  onChange={(e) => setDeptDesc(e.target.value)}
                />
              </label>

              <div className="tm-field">
                <span className="tm-label">Màu nhận diện khối trên sơ đồ</span>
                <div className="pp-color-picker">
                  {COLOR_PRESETS.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      className={`pp-color-pill ${deptColorId === c.id ? 'active' : ''}`}
                      onClick={() => setDeptColorId(c.id)}
                    >
                      <span className="pp-color-swatch" style={{ background: c.accent }} />
                      {c.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="v2-modal-foot">
              <span className="tiny muted">
                {editingDept
                  ? 'Thay đổi sẽ cập nhật ngay trên sơ đồ tổ chức và báo cáo.'
                  : 'Sau khi tạo, anh có thể tuyển ngay nhân sự AI vào phòng này.'}
              </span>
              <div className="row" style={{ gap: 8 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setDeptModalOpen(false);
                    setEditingDept(null);
                  }}
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  className="btn primary"
                  disabled={savingDept || !deptName.trim()}
                >
                  <Building2 style={{ width: 15, height: 15 }} />
                  {savingDept
                    ? 'Đang lưu...'
                    : editingDept
                    ? 'Lưu thay đổi'
                    : 'Tạo phòng ban'}
                </button>
              </div>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Zero-Scroll 2-Column Recruit AI Modal */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent
          className="v2-modal-lg"
          title="Tuyển thêm nhân sự AI"
          description="Nhân sự mới sẽ gia nhập phòng ban tương ứng và sẵn sàng nhận phiếu công việc."
        >
          <form className="task-modal-form" onSubmit={handleCreateAgent}>
            <div className="task-modal-fields">
              <div className="pp-recruit-preview">
                <AiAvatar name={name || 'AI Mới'} size={44} status="active" />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="strong small truncate">{name.trim() || 'Tên nhân sự AI mới'}</div>
                  <div className="tiny muted truncate">
                    {role.trim() || 'Vai trò chuyên môn'} ·{' '}
                    {selectedRecruitDept?.name || 'Chưa chọn phòng ban'}
                  </div>
                </div>
                <span className="badge green">Sẵn sàng</span>
              </div>

              <div className="tm-grid2">
                <label className="tm-field">
                  <span className="tm-label">
                    Tên nhân sự AI <span style={{ color: 'var(--danger)' }}>*</span>
                  </span>
                  <input
                    className="field"
                    required
                    autoFocus
                    placeholder="Ví dụ: AI DevOps"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>

                <label className="tm-field">
                  <span className="tm-label">Phòng ban</span>
                  <select
                    className="field"
                    value={selectedDeptId}
                    onChange={(e) => setSelectedDeptId(e.target.value)}
                  >
                    {orderedDepartments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="tm-field">
                <span className="tm-label">
                  Vai trò chuyên môn <span style={{ color: 'var(--danger)' }}>*</span>
                </span>
                <input
                  className="field"
                  required
                  placeholder="Ví dụ: Vận hành hạ tầng & CI/CD"
                  value={role}
                  onChange={(e) => setRole(e.target.value)}
                />
              </label>

              <div className="tm-grid2">
                <label className="tm-field">
                  <span className="tm-label">Kỹ năng (ngăn cách dấu phẩy)</span>
                  <input
                    className="field"
                    placeholder="Docker, Supabase, Giám sát hệ thống"
                    value={skillsText}
                    onChange={(e) => setSkillsText(e.target.value)}
                  />
                </label>

                <label className="tm-field">
                  <span className="tm-label">Công cụ được cấp (ngăn cách dấu phẩy)</span>
                  <input
                    className="field"
                    placeholder="GitHub, Linux Worker, Antigravity"
                    value={toolsText}
                    onChange={(e) => setToolsText(e.target.value)}
                  />
                </label>
              </div>
            </div>

            <div className="v2-modal-foot">
              <span className="tiny muted">Avatar nhận diện tự động sinh theo tên và vai trò AI.</span>
              <div className="row" style={{ gap: 8 }}>
                <button type="button" className="btn" onClick={() => setCreateOpen(false)}>
                  Hủy
                </button>
                <button
                  type="submit"
                  className="btn primary"
                  disabled={saving || !name.trim() || !role.trim()}
                >
                  <Plus style={{ width: 15, height: 15 }} />
                  {saving ? 'Đang lưu...' : 'Thêm nhân sự AI'}
                </button>
              </div>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
