import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowUpRight,
  Cpu,
  Download,
  Radio,
  ShieldCheck,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { AiAvatar } from '@/components/AiAvatar';
import {
  DateRangeFilter,
  INITIAL_DATE_RANGE,
  isDateRangeActive,
  matchesDateRange,
  type DateRangeValue,
} from '@/components/DateRangeFilter';
import { formatDateVi, formatTimeVi } from '@/lib/utils';
import type {
  Agent,
  Approval,
  AutonomyLevel,
  Department,
  Project,
  ReportSummary,
  Task,
  WorkerMetrics,
  WorkerRecord,
} from '@/types';

const DEPT_COLORS: Record<string, string> = {
  tech: '#0056e0',
  marketing: '#d97706',
  sales: '#16a34a',
  blue: '#0056e0',
  amber: '#d97706',
  green: '#16a34a',
  purple: '#7c3aed',
  rose: '#e11d48',
  teal: '#0d9488',
};

function formatDuration(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return '—';
  if (sec < 60) return `${Math.round(sec)}s`;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return rem > 0 ? `${mins}p ${rem}s` : `${mins}p`;
}

function getLocalDateKey(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

export function ReportsPage() {
  const { showToast } = useToast();
  const [summary, setSummary] = useState<ReportSummary | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [workers, setWorkers] = useState<WorkerRecord[]>([]);
  const [workerMetrics, setWorkerMetrics] = useState<WorkerMetrics | null>(null);

  // Filters
  const [deptFilter, setDeptFilter] = useState('');
  const [projectFilter, setProjectFilter] = useState('');
  const [autonomyFilter, setAutonomyFilter] = useState<'' | AutonomyLevel>('');
  const [dateRange, setDateRange] = useState<DateRangeValue>(INITIAL_DATE_RANGE);
  const [loading, setLoading] = useState(true);

  const loadData = useCallback(async () => {
    try {
      const [res, taskList, projList, agentRes, approvalList, workerRes] = await Promise.all([
        api.summary(),
        api.listTasks().catch(() => []),
        api.listProjects().catch(() => []),
        api.listAgents().catch(() => ({ data: [], departments: [] })),
        api.listApprovals().catch(() => []),
        api.listWorkers().catch(() => ({ data: [], metrics: undefined })),
      ]);
      setSummary(res);
      setTasks(taskList);
      setProjects(projList);
      setAgents(agentRes.data);
      setDepartments(agentRes.departments);
      setApprovals(approvalList);
      setWorkers(workerRes.data || []);
      setWorkerMetrics(workerRes.metrics || null);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải báo cáo.');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useRealtime(['tasks', 'projects', 'approvals', 'agents', 'zalo_campaigns', 'zalo_accounts'], loadData);

  const hasFilters = Boolean(
    deptFilter || projectFilter || autonomyFilter || isDateRangeActive(dateRange)
  );

  const agentDeptMap = useMemo(
    () => new Map(agents.map((a) => [a.id, a.department_id])),
    [agents]
  );

  const deptById = useMemo(
    () => new Map(departments.map((d) => [d.id, d])),
    [departments]
  );

  const getDeptColor = useCallback(
    (deptId: string, fallbackCode?: string) => {
      const d = deptById.get(deptId);
      if (d?.color && DEPT_COLORS[d.color]) return DEPT_COLORS[d.color];
      const code = d?.code || fallbackCode || '';
      return DEPT_COLORS[code] || '#0056e0';
    },
    [deptById]
  );

  // Filtered Tasks
  const filteredTasks = useMemo(() => {
    return tasks.filter((t) => {
      if (projectFilter && t.project_id !== projectFilter) return false;
      if (autonomyFilter && t.autonomy !== autonomyFilter) return false;
      const tDept =
        t.assignee?.department_id ||
        (t.assignee_agent_id ? agentDeptMap.get(t.assignee_agent_id) : null);
      if (deptFilter && tDept !== deptFilter) return false;
      if (isDateRangeActive(dateRange) && !matchesDateRange(t.updated_at || t.created_at, dateRange)) {
        return false;
      }
      return true;
    });
  }, [tasks, projectFilter, autonomyFilter, deptFilter, dateRange, agentDeptMap]);

  // Filtered Approvals
  const filteredApprovals = useMemo(() => {
    return approvals.filter((a) => {
      if (projectFilter && a.project_id !== projectFilter) return false;
      if (isDateRangeActive(dateRange) && !matchesDateRange(a.created_at, dateRange)) return false;
      return true;
    });
  }, [approvals, projectFilter, dateRange]);

  // Core KPIs & Department Breakdown
  const computed = useMemo(() => {
    const calcMetrics = (list: Task[]) => {
      const completed = list.filter((t) => t.status === 'COMPLETED');
      const blocked = list.filter((t) => t.status === 'BLOCKED' || t.status === 'FAILED');
      const active = list.filter((t) => !['COMPLETED', 'FAILED', 'BLOCKED'].includes(t.status));
      const reviewed = list.filter(
        (t) => t.status === 'COMPLETED' || t.status === 'REWORK' || t.rework_count > 0
      );
      const firstPassCount = completed.filter((t) => t.rework_count === 0).length;
      const firstPassRate =
        completed.length > 0 ? Math.round((firstPassCount / completed.length) * 100) : null;
      const withDue = completed.filter((t) => Boolean(t.due_date));
      const onTime = withDue.filter(
        (t) => t.due_date && new Date(t.updated_at) <= new Date(`${t.due_date}T23:59:59`)
      ).length;
      const onTimeRate = withDue.length > 0 ? Math.round((onTime / withDue.length) * 100) : null;
      const totalReworks = reviewed.reduce((s, t) => s + (t.rework_count || 0), 0);
      const avgRework =
        reviewed.length > 0 ? Number((totalReworks / reviewed.length).toFixed(2)) : null;

      return {
        total_tasks: list.length,
        completed_count: completed.length,
        active_count: active.length,
        blocked_count: blocked.length,
        first_pass_count: firstPassCount,
        first_pass_rate: firstPassRate,
        on_time_rate: onTimeRate,
        avg_rework_rounds: avgRework,
        total_reworks: totalReworks,
        reviewed_count: reviewed.length,
      };
    };

    const overall = calcMetrics(filteredTasks);
    const completionPct =
      overall.total_tasks > 0
        ? Math.round((overall.completed_count / overall.total_tasks) * 100)
        : 0;

    // Build department rows from live departments list (includes custom departments!)
    const deptSource =
      departments.length > 0
        ? departments
        : (summary?.by_department || []).map((d) => ({
            id: d.department_id,
            company_id: '',
            code: d.code,
            name: d.name,
          }));

    const depts = deptSource
      .filter((d) => !deptFilter || d.id === deptFilter)
      .map((d) => {
        const dTasks = filteredTasks.filter((t) => {
          const tDept =
            t.assignee?.department_id ||
            (t.assignee_agent_id ? agentDeptMap.get(t.assignee_agent_id) : null);
          return tDept === d.id;
        });
        const agentCount = agents.filter((a) => a.department_id === d.id).length;
        const m = calcMetrics(dTasks);
        return {
          department_id: d.id,
          code: d.code,
          name: d.name,
          agent_count: agentCount,
          ...m,
        };
      });

    // If no filters active and summary has backend on_time_rate fallback
    const effectiveOnTime =
      !hasFilters && overall.on_time_rate === null && summary?.kpis.on_time_rate !== undefined
        ? summary.kpis.on_time_rate
        : overall.on_time_rate;

    return {
      overall: {
        ...overall,
        completion_pct: completionPct,
        on_time_rate: effectiveOnTime,
      },
      depts,
    };
  }, [filteredTasks, departments, summary, deptFilter, agents, agentDeptMap, hasFilters]);

  // Chart 1: 7-Day Activity Trend (Created vs Completed)
  const sevenDayTrend = useMemo(() => {
    const days: { key: string; label: string; created: number; completed: number }[] = [];
    const now = new Date();
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(now.getDate() - i);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
        d.getDate()
      ).padStart(2, '0')}`;
      days.push({
        key,
        label: `${d.getDate()}/${d.getMonth() + 1}`,
        created: 0,
        completed: 0,
      });
    }
    const dayMap = new Map(days.map((d) => [d.key, d]));
    for (const t of filteredTasks) {
      const ck = getLocalDateKey(t.created_at);
      if (dayMap.has(ck)) dayMap.get(ck)!.created += 1;
      if (t.status === 'COMPLETED') {
        const uk = getLocalDateKey(t.updated_at || t.created_at);
        if (dayMap.has(uk)) dayMap.get(uk)!.completed += 1;
      }
    }
    const maxVal = Math.max(1, ...days.flatMap((d) => [d.created, d.completed]));
    return { days, maxVal };
  }, [filteredTasks]);

  // Chart 2: Task Lifecycle Donut Breakdown & Autonomy Mix
  const statusDonut = useMemo(() => {
    const groups = [
      {
        key: 'done',
        label: 'Hoàn thành',
        color: '#16a34a',
        count: filteredTasks.filter((t) => t.status === 'COMPLETED').length,
      },
      {
        key: 'doing',
        label: 'Đang thực hiện',
        color: '#0056e0',
        count: filteredTasks.filter((t) => t.status === 'IN_PROGRESS').length,
      },
      {
        key: 'queued',
        label: 'Chờ / Hàng đợi',
        color: '#64748b',
        count: filteredTasks.filter((t) =>
          ['NEW', 'PLANNING', 'PENDING_APPROVAL', 'QUEUED'].includes(t.status)
        ).length,
      },
      {
        key: 'review',
        label: 'Kiểm tra / Làm lại',
        color: '#d97706',
        count: filteredTasks.filter((t) => ['REVIEWING', 'REWORK'].includes(t.status)).length,
      },
      {
        key: 'blocked',
        label: 'Bị chặn / Lỗi',
        color: '#dc2626',
        count: filteredTasks.filter((t) => ['BLOCKED', 'FAILED'].includes(t.status)).length,
      },
    ];
    const total = filteredTasks.length;
    const radius = 54;
    const circumference = 2 * Math.PI * radius;
    let offset = 0;
    const segments = groups
      .filter((g) => g.count > 0)
      .map((g) => {
        const len = total > 0 ? (g.count / total) * circumference : 0;
        const seg = { ...g, len, offset };
        offset += len;
        return seg;
      });

    const autonomy = {
      green: filteredTasks.filter((t) => t.autonomy === 'green').length,
      yellow: filteredTasks.filter((t) => t.autonomy === 'yellow').length,
      red: filteredTasks.filter((t) => t.autonomy === 'red').length,
    };

    return { groups, segments, total, radius, circumference, autonomy };
  }, [filteredTasks]);

  // Chart 4B: Top AI Performers Leaderboard
  const agentLeaderboard = useMemo(() => {
    const specialists = agents.filter((a) => a.department_id !== null);
    return specialists
      .filter((a) => !deptFilter || a.department_id === deptFilter)
      .map((a) => {
        const aTasks = filteredTasks.filter((t) => t.assignee_agent_id === a.id);
        const done = aTasks.filter((t) => t.status === 'COMPLETED');
        const active = aTasks.filter((t) => !['COMPLETED', 'FAILED', 'BLOCKED'].includes(t.status));
        const firstPass = done.filter((t) => t.rework_count === 0).length;
        const fpr = done.length > 0 ? Math.round((firstPass / done.length) * 100) : null;
        return {
          agent: a,
          total: aTasks.length,
          done: done.length,
          active: active.length,
          fpr,
          reworks: aTasks.reduce((s, t) => s + (t.rework_count || 0), 0),
        };
      })
      .filter((r) => r.total > 0)
      .sort((a, b) => b.done - a.done || (b.fpr ?? -1) - (a.fpr ?? -1))
      .slice(0, 6);
  }, [agents, deptFilter, filteredTasks]);

  // Approvals Governance Stats
  const approvalStats = useMemo(() => {
    const total = filteredApprovals.length;
    const approved = filteredApprovals.filter((a) => a.status === 'approved').length;
    const pending = filteredApprovals.filter((a) => a.status === 'pending').length;
    const changes = filteredApprovals.filter((a) => a.status === 'changes_requested').length;
    const rejected = filteredApprovals.filter((a) => a.status === 'rejected').length;
    const redCount = filteredApprovals.filter((a) => a.level === 'red').length;
    const yellowCount = filteredApprovals.filter((a) => a.level === 'yellow').length;
    const decided = approved + changes + rejected;
    const approvalRate = decided > 0 ? Math.round((approved / decided) * 100) : null;

    // Average Director response time
    const decisionTimesSec = filteredApprovals
      .filter((a) => a.decided_at && a.created_at)
      .map((a) => (new Date(a.decided_at!).getTime() - new Date(a.created_at).getTime()) / 1000)
      .filter((s) => Number.isFinite(s) && s >= 0);
    const avgDecisionSec =
      decisionTimesSec.length > 0
        ? Math.round(decisionTimesSec.reduce((a, b) => a + b, 0) / decisionTimesSec.length)
        : null;

    return {
      total,
      approved,
      pending,
      changes,
      rejected,
      redCount,
      yellowCount,
      approvalRate,
      avgDecisionSec,
    };
  }, [filteredApprovals]);

  const onlineWorkers = workers.filter((w) => w.computed_status === 'online').length;
  const maxDeptTotal = Math.max(
    1,
    ...computed.depts.map((d) => d.completed_count + d.active_count + d.blocked_count)
  );

  const handleExportCsv = () => {
    if (!summary) return;
    const rows = [
      ['Phòng', 'Nhân sự AI', 'Hoàn thành', 'Đang xử lý', 'Bị chặn', 'Đạt lần đầu (%)', 'Đúng hạn (%)', 'Làm lại TB'],
      ...computed.depts.map((d) => [
        d.name,
        String(d.agent_count),
        String(d.completed_count),
        String(d.active_count),
        String(d.blocked_count),
        d.first_pass_rate !== null ? `${d.first_pass_rate}%` : '—',
        d.on_time_rate !== null ? `${d.on_time_rate}%` : '—',
        d.avg_rework_rounds !== null ? String(d.avg_rework_rounds) : '—',
      ]),
    ];
    const csv = '\ufeff' + rows.map((r) => r.join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `socgo-bao-cao-${summary.today}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Đã xuất tệp báo cáo CSV thành công.');
  };

  const resetFilters = () => {
    setDeptFilter('');
    setProjectFilter('');
    setAutonomyFilter('');
    setDateRange(INITIAL_DATE_RANGE);
  };

  // Build SVG polyline points for 7-day trend
  const svgW = 520;
  const svgH = 175;
  const padL = 28;
  const padR = 16;
  const padT = 18;
  const padB = 26;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;

  const trendPoints = sevenDayTrend.days.map((d, idx) => {
    const x = padL + (idx / Math.max(1, sevenDayTrend.days.length - 1)) * plotW;
    const yDone = padT + plotH - (d.completed / sevenDayTrend.maxVal) * plotH;
    const yCreated = padT + plotH - (d.created / sevenDayTrend.maxVal) * plotH;
    return { ...d, x, yDone, yCreated };
  });

  const donePolyline = trendPoints.map((p) => `${p.x.toFixed(1)},${p.yDone.toFixed(1)}`).join(' ');
  const doneArea =
    trendPoints.length > 0
      ? `${trendPoints[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} ${donePolyline} ${trendPoints[
          trendPoints.length - 1
        ].x.toFixed(1)},${(padT + plotH).toFixed(1)}`
      : '';
  const createdPolyline = trendPoints
    .map((p) => `${p.x.toFixed(1)},${p.yCreated.toFixed(1)}`)
    .join(' ');

  return (
    <div className="zo-page m-bleed">
      {/* Executive Header */}
      <header className="zo-head">
        <div>
          <div className="row wrap" style={{ gap: 10 }}>
            <h1>Báo cáo điều hành</h1>
            <span className="zo-state-pill live">
              <i />
              {summary
                ? `Cập nhật ${formatTimeVi(summary.generated_at)} · ${formatDateVi(
                    summary.generated_at
                  )}`
                : 'Đang đồng bộ'}
            </span>
          </div>
          <p className="muted small" style={{ marginTop: 4 }}>
            Phân tích hiệu suất thực thi, chất lượng nghiệm thu, phê duyệt, AI Worker và Kênh Zalo.
          </p>
        </div>

        <button type="button" className="btn primary" onClick={handleExportCsv} disabled={!summary}>
          <Download className="icon" />
          Tải báo cáo CSV
        </button>
      </header>

      {/* Unified Filter Toolbar */}
      <div className="tasks-toolbar">
        <div className="tasks-filter-selects">
          <DateRangeFilter value={dateRange} onChange={setDateRange} label="Lọc kỳ báo cáo" />

          <select
            className="tasks-select"
            aria-label="Lọc báo cáo theo phòng ban"
            value={deptFilter}
            onChange={(e) => setDeptFilter(e.target.value)}
          >
            <option value="">Tất cả phòng ban ({departments.length || computed.depts.length})</option>
            {departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>

          {projects.length > 0 && (
            <select
              className="tasks-select"
              aria-label="Lọc báo cáo theo dự án"
              value={projectFilter}
              onChange={(e) => setProjectFilter(e.target.value)}
            >
              <option value="">Tất cả dự án</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}

          <select
            className="tasks-select"
            aria-label="Lọc theo mức quyền tự chủ"
            value={autonomyFilter}
            onChange={(e) => setAutonomyFilter(e.target.value as '' | AutonomyLevel)}
          >
            <option value="">Tất cả mức quyền</option>
            <option value="green">Mức xanh (Tự chạy)</option>
            <option value="yellow">Mức vàng (Cần duyệt)</option>
            <option value="red">Mức đỏ (Bắt buộc duyệt)</option>
          </select>

          {hasFilters && (
            <button type="button" className="btn ghost sm" onClick={resetFilters}>
              <X style={{ width: 13, height: 13 }} />
              Đặt lại
            </button>
          )}
        </div>

        <span className="tiny muted" style={{ fontVariantNumeric: 'tabular-nums' }}>
          Phạm vi: <b>{filteredTasks.length}</b> phiếu · <b>{filteredApprovals.length}</b> phê duyệt
        </span>
      </div>

      {/* Unified 5-Cell Architectural KPI Ledger */}
      <section className="rp-ledger" aria-label="Chỉ số điều hành trọng tâm">
        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Tỷ lệ hoàn thành</div>
          <div className="zo-ledger-val">
            {loading ? '—' : `${computed.overall.completion_pct}%`}
          </div>
          <div className="zo-quota-row">
            <span className="zo-quota-track">
              <i style={{ width: `${computed.overall.completion_pct}%` }} />
            </span>
          </div>
          <div className="zo-ledger-sub" style={{ marginTop: 4 }}>
            {computed.overall.completed_count} / {computed.overall.total_tasks} phiếu xong
          </div>
        </div>

        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Đạt chất lượng lần 1</div>
          <div className="zo-ledger-val">
            {loading || computed.overall.first_pass_rate === null
              ? '—'
              : `${computed.overall.first_pass_rate}%`}
          </div>
          <div className="zo-quota-row">
            <span className="zo-quota-track">
              <i
                style={{
                  width: `${computed.overall.first_pass_rate ?? 0}%`,
                  background: '#7c3aed',
                }}
              />
            </span>
          </div>
          <div className="zo-ledger-sub" style={{ marginTop: 4 }}>
            {computed.overall.first_pass_count}/{computed.overall.completed_count} phiếu đạt ngay
          </div>
        </div>

        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Tỷ lệ đúng hạn</div>
          <div className="zo-ledger-val">
            {loading || computed.overall.on_time_rate === null
              ? '—'
              : `${computed.overall.on_time_rate}%`}
          </div>
          <div className="zo-ledger-sub">
            {computed.overall.active_count} đang chạy ·{' '}
            <span style={{ color: computed.overall.blocked_count > 0 ? 'var(--danger)' : undefined }}>
              {computed.overall.blocked_count} bị chặn
            </span>
          </div>
        </div>

        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Vòng làm lại TB</div>
          <div className="zo-ledger-val">
            {loading || computed.overall.avg_rework_rounds === null
              ? '—'
              : String(computed.overall.avg_rework_rounds).replace('.', ',')}
          </div>
          <div className="zo-ledger-sub">
            {computed.overall.total_reworks} lượt sửa / {computed.overall.reviewed_count} phiếu
          </div>
        </div>

        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Tốc độ & Phê duyệt</div>
          <div className="zo-ledger-val">
            {loading ? '—' : formatDuration(workerMetrics?.avg_duration_sec)}
          </div>
          <div className="zo-ledger-sub">
            TB mỗi việc ·{' '}
            <span style={{ color: approvalStats.pending > 0 ? 'var(--warning)' : undefined }}>
              {approvalStats.pending} chờ duyệt
            </span>
          </div>
        </div>
      </section>

      {/* Row 1: 7-Day Activity Trend + Lifecycle Donut & Autonomy Mix */}
      <div className="rp-grid-asym">
        {/* Chart 1: 7-Day Trend SVG */}
        <section className="rp-card">
          <div className="rp-card-head">
            <div>
              <h2>Xu hướng công việc 7 ngày gần nhất</h2>
              <p className="tiny muted">So sánh số phiếu tạo mới và phiếu hoàn thành theo ngày</p>
            </div>
            <div className="rp-inline-legend">
              <span>
                <i style={{ background: '#0056e0' }} />
                Hoàn thành
              </span>
              <span>
                <i style={{ background: '#94a3b8' }} />
                Tạo mới
              </span>
            </div>
          </div>

          <div className="rp-svg-wrap">
            <svg
              viewBox={`0 0 ${svgW} ${svgH}`}
              className="rp-trend-svg"
              role="img"
              aria-label="Biểu đồ đường xu hướng công việc 7 ngày"
            >
              <defs>
                <linearGradient id="rpDoneGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#0056e0" stopOpacity="0.22" />
                  <stop offset="100%" stopColor="#0056e0" stopOpacity="0.01" />
                </linearGradient>
              </defs>

              {/* Horizontal Gridlines */}
              {[0, 0.5, 1].map((t) => {
                const y = padT + plotH * (1 - t);
                const val = Math.round(sevenDayTrend.maxVal * t);
                return (
                  <g key={t}>
                    <line
                      x1={padL}
                      y1={y}
                      x2={svgW - padR}
                      y2={y}
                      stroke="#e2e8f0"
                      strokeDasharray={t === 0 ? undefined : '3 3'}
                    />
                    <text
                      x={padL - 8}
                      y={y + 3.5}
                      textAnchor="end"
                      fontSize="10"
                      fill="#94a3b8"
                    >
                      {val}
                    </text>
                  </g>
                );
              })}

              {/* Area under Completed */}
              {doneArea && <polygon points={doneArea} fill="url(#rpDoneGrad)" />}

              {/* Created Line (Dashed Neutral) */}
              {createdPolyline && (
                <polyline
                  points={createdPolyline}
                  fill="none"
                  stroke="#94a3b8"
                  strokeWidth="1.8"
                  strokeDasharray="4 4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}

              {/* Completed Line (Solid SocGO Blue) */}
              {donePolyline && (
                <polyline
                  points={donePolyline}
                  fill="none"
                  stroke="#0056e0"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}

              {/* Data Points + X Labels */}
              {trendPoints.map((p) => (
                <g key={p.key}>
                  <circle cx={p.x} cy={p.yCreated} r="3" fill="#ffffff" stroke="#94a3b8" strokeWidth="1.6">
                    <title>{`${p.label}: ${p.created} phiếu tạo mới`}</title>
                  </circle>
                  <circle cx={p.x} cy={p.yDone} r="4" fill="#0056e0" stroke="#ffffff" strokeWidth="1.8">
                    <title>{`${p.label}: ${p.completed} phiếu hoàn thành`}</title>
                  </circle>
                  {p.completed > 0 && (
                    <text
                      x={p.x}
                      y={p.yDone - 8}
                      textAnchor="middle"
                      fontSize="10"
                      fontWeight="700"
                      fill="#0056e0"
                    >
                      {p.completed}
                    </text>
                  )}
                  <text
                    x={p.x}
                    y={svgH - 6}
                    textAnchor="middle"
                    fontSize="10.5"
                    fill="#64748b"
                  >
                    {p.label}
                  </text>
                </g>
              ))}
            </svg>
          </div>
        </section>

        {/* Chart 2: Lifecycle SVG Donut + Autonomy Mix */}
        <section className="rp-card">
          <div className="rp-card-head">
            <div>
              <h2>Phân bổ trạng thái phiếu</h2>
              <p className="tiny muted">Cơ cấu vòng đời công việc & mức quyền tự chủ</p>
            </div>
          </div>

          <div className="rp-donut-layout">
            <div className="rp-donut-box">
              <svg viewBox="0 0 140 140" className="rp-donut-svg" role="img" aria-label="Biểu đồ tròn phân bổ trạng thái phiếu">
                <circle
                  cx="70"
                  cy="70"
                  r={statusDonut.radius}
                  fill="none"
                  stroke="#f1f5f9"
                  strokeWidth="16"
                />
                {statusDonut.segments.map((seg) => (
                  <circle
                    key={seg.key}
                    cx="70"
                    cy="70"
                    r={statusDonut.radius}
                    fill="none"
                    stroke={seg.color}
                    strokeWidth="16"
                    strokeDasharray={`${seg.len} ${statusDonut.circumference}`}
                    strokeDashoffset={-seg.offset}
                    transform="rotate(-90 70 70)"
                  >
                    <title>{`${seg.label}: ${seg.count} phiếu`}</title>
                  </circle>
                ))}
                <text
                  x="70"
                  y="67"
                  textAnchor="middle"
                  fontSize="24"
                  fontWeight="800"
                  fill="#0f172a"
                >
                  {statusDonut.total}
                </text>
                <text x="70" y="84" textAnchor="middle" fontSize="10.5" fill="#64748b">
                  phiếu
                </text>
              </svg>
            </div>

            <div className="rp-donut-legend">
              {statusDonut.groups.map((g) => {
                const pct = statusDonut.total > 0 ? Math.round((g.count / statusDonut.total) * 100) : 0;
                return (
                  <div key={g.key} className="rp-donut-row">
                    <i className="rp-swatch" style={{ background: g.color }} />
                    <span className="rp-donut-label">{g.label}</span>
                    <b className="rp-donut-count">{g.count}</b>
                    <span className="rp-donut-pct">{pct}%</span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Autonomy Mix Bar */}
          <div className="rp-autonomy-strip">
            <div className="between tiny muted" style={{ marginBottom: 6 }}>
              <span>Cơ cấu quyền tự chủ</span>
              <span>
                Xanh {statusDonut.autonomy.green} · Vàng {statusDonut.autonomy.yellow} · Đỏ{' '}
                {statusDonut.autonomy.red}
              </span>
            </div>
            <div className="rp-stacked-bar">
              {statusDonut.total > 0 && (
                <>
                  <i
                    style={{
                      width: `${(statusDonut.autonomy.green / statusDonut.total) * 100}%`,
                      background: '#16a34a',
                    }}
                    title={`Mức xanh: ${statusDonut.autonomy.green}`}
                  />
                  <i
                    style={{
                      width: `${(statusDonut.autonomy.yellow / statusDonut.total) * 100}%`,
                      background: '#d97706',
                    }}
                    title={`Mức vàng: ${statusDonut.autonomy.yellow}`}
                  />
                  <i
                    style={{
                      width: `${(statusDonut.autonomy.red / statusDonut.total) * 100}%`,
                      background: '#dc2626',
                    }}
                    title={`Mức đỏ: ${statusDonut.autonomy.red}`}
                  />
                </>
              )}
            </div>
          </div>
        </section>
      </div>

      {/* Row 2: Department Workload Grouped Bar Chart + Top AI Performers */}
      <div className="rp-grid-2">
        {/* Chart 3: Department Workload with Explicit Labels */}
        <section className="rp-card">
          <div className="rp-card-head">
            <div>
              <h2>Khối lượng công việc theo phòng</h2>
              <p className="tiny muted">So sánh hoàn thành, đang xử lý và bị chặn từng phòng ban</p>
            </div>
            <div className="rp-inline-legend">
              <span>
                <i style={{ background: '#0056e0' }} />
                Xong
              </span>
              <span>
                <i style={{ background: '#93c5fd' }} />
                Đang chạy
              </span>
              <span>
                <i style={{ background: '#ef4444' }} />
                Bị chặn
              </span>
            </div>
          </div>

          <div className="rp-hbars">
            {computed.depts.length === 0 ? (
              <div className="agp-empty">Chưa có dữ liệu phòng ban.</div>
            ) : (
              computed.depts.map((d) => {
                const total = d.completed_count + d.active_count + d.blocked_count;
                const seg = (v: number) => `${(v / maxDeptTotal) * 100}%`;
                return (
                  <div key={d.department_id} className="rp-hbar-row">
                    <div className="rp-hbar-head">
                      <span className="rp-hbar-name">
                        <span
                          className="pp-dept-dot"
                          style={{ background: getDeptColor(d.department_id, d.code) }}
                        />
                        <span className="truncate">{d.name}</span>
                      </span>
                      <span className="rp-hbar-nums">
                        <b>{d.completed_count}</b> xong
                        {d.active_count > 0 && <> · {d.active_count} chạy</>}
                        {d.blocked_count > 0 && (
                          <span className="rp-hbar-blocked"> · {d.blocked_count} chặn</span>
                        )}
                      </span>
                    </div>
                    <div
                      className="rp-hbar-track"
                      title={`${d.name}: ${d.completed_count} xong · ${d.active_count} đang chạy · ${d.blocked_count} bị chặn`}
                    >
                      {total > 0 && (
                        <>
                          <i style={{ width: seg(d.completed_count), background: '#0056e0' }} />
                          <i style={{ width: seg(d.active_count), background: '#93c5fd' }} />
                          <i style={{ width: seg(d.blocked_count), background: '#ef4444' }} />
                        </>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* Chart 4: Top AI Personnel Leaderboard */}
        <section className="rp-card">
          <div className="rp-card-head">
            <div>
              <h2>Bảng hiệu suất nhân sự AI</h2>
              <p className="tiny muted">Xếp hạng theo số phiếu hoàn thành và tỷ lệ đạt lần đầu</p>
            </div>
            <Link to="/people" className="zo-text-link">
              Sơ đồ 3D ↗
            </Link>
          </div>

          {agentLeaderboard.length === 0 ? (
            <div className="agp-empty">Chưa có dữ liệu công việc trong phạm vi lọc.</div>
          ) : (
            <div className="rp-leader-list">
              {agentLeaderboard.map((row) => {
                const maxDone = Math.max(1, agentLeaderboard[0]?.done || 1);
                const barPct = Math.round((row.done / maxDone) * 100);
                return (
                  <Link
                    key={row.agent.id}
                    to={`/people/${row.agent.id}`}
                    className="rp-leader-row"
                  >
                    <AiAvatar name={row.agent.name} size={32} status={row.agent.status} />
                    <div className="rp-leader-info">
                      <div className="between">
                        <strong className="small">{row.agent.name}</strong>
                        <span className="tiny muted" style={{ fontVariantNumeric: 'tabular-nums' }}>
                          <b>{row.done}</b> xong
                          {row.active > 0 ? ` · ${row.active} chạy` : ''}
                        </span>
                      </div>
                      <div className="rp-leader-bar-wrap">
                        <div className="pr-progress-track" style={{ flex: 1 }}>
                          <i
                            style={{
                              width: `${barPct}%`,
                              background: getDeptColor(row.agent.department_id || ''),
                            }}
                          />
                        </div>
                        <span
                          className={`rp-fpr-tag ${
                            row.fpr !== null && row.fpr >= 80
                              ? 'good'
                              : row.fpr !== null && row.fpr < 60
                              ? 'warn'
                              : ''
                          }`}
                        >
                          {row.fpr !== null ? `${row.fpr}% lần 1` : '—'}
                        </span>
                      </div>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Row 3: Governance Approvals & AI Worker / Knowledge Health */}
      <div className="rp-grid-2">
        <section className="rp-card">
          <div className="rp-card-head">
            <div className="row" style={{ gap: 8 }}>
              <ShieldCheck style={{ width: 16, height: 16, color: 'var(--primary-text)' }} />
              <div>
                <h2>Phê duyệt & Quản trị rủi ro</h2>
                <p className="tiny muted">
                  Tỷ lệ duyệt {approvalStats.approvalRate !== null ? `${approvalStats.approvalRate}%` : '—'} ·
                  Thời gian duyệt TB: {formatDuration(approvalStats.avgDecisionSec)}
                </p>
              </div>
            </div>
            <Link to="/approvals" className="zo-text-link">
              Phê duyệt ↗
            </Link>
          </div>

          <div className="rp-stacked-bar lg" style={{ marginBottom: 14 }}>
            {approvalStats.total > 0 && (
              <>
                <i
                  style={{
                    width: `${(approvalStats.approved / approvalStats.total) * 100}%`,
                    background: '#16a34a',
                  }}
                  title={`Đã duyệt: ${approvalStats.approved}`}
                />
                <i
                  style={{
                    width: `${(approvalStats.pending / approvalStats.total) * 100}%`,
                    background: '#f59e0b',
                  }}
                  title={`Chờ duyệt: ${approvalStats.pending}`}
                />
                <i
                  style={{
                    width: `${(approvalStats.changes / approvalStats.total) * 100}%`,
                    background: '#3b82f6',
                  }}
                  title={`Yêu cầu sửa: ${approvalStats.changes}`}
                />
                <i
                  style={{
                    width: `${(approvalStats.rejected / approvalStats.total) * 100}%`,
                    background: '#dc2626',
                  }}
                  title={`Từ chối: ${approvalStats.rejected}`}
                />
              </>
            )}
          </div>

          <div className="rp-mini-grid4">
            <div>
              <span className="tiny muted">Đã duyệt</span>
              <strong style={{ color: 'var(--success)' }}>{approvalStats.approved}</strong>
            </div>
            <div>
              <span className="tiny muted">Chờ duyệt</span>
              <strong style={{ color: approvalStats.pending > 0 ? 'var(--warning)' : undefined }}>
                {approvalStats.pending}
              </strong>
            </div>
            <div>
              <span className="tiny muted">Yêu cầu sửa</span>
              <strong>{approvalStats.changes}</strong>
            </div>
            <div>
              <span className="tiny muted">Từ chối</span>
              <strong style={{ color: approvalStats.rejected > 0 ? 'var(--danger)' : undefined }}>
                {approvalStats.rejected}
              </strong>
            </div>
          </div>

          <div className="rp-foot-note">
            Phân cấp: <b>{approvalStats.redCount}</b> mức đỏ (bắt buộc) ·{' '}
            <b>{approvalStats.yellowCount}</b> mức vàng (cần xem)
          </div>
        </section>

        <section className="rp-card">
          <div className="rp-card-head">
            <div className="row" style={{ gap: 8 }}>
              <Cpu style={{ width: 16, height: 16, color: 'var(--primary-text)' }} />
              <div>
                <h2>AI Worker & Tri thức nội bộ</h2>
                <p className="tiny muted">Tải thực thi tự động và tài sản tri thức tích lũy</p>
              </div>
            </div>
            <span className={`zo-state-pill ${onlineWorkers > 0 ? 'live' : 'paused'}`}>
              <i />
              {onlineWorkers > 0 ? `${onlineWorkers} Worker online` : 'Worker offline'}
            </span>
          </div>

          <div className="rp-mini-grid4" style={{ marginTop: 4 }}>
            <div>
              <span className="tiny muted">Lượt chạy xong</span>
              <strong>{workerMetrics?.completed_runs_count ?? 0}</strong>
            </div>
            <div>
              <span className="tiny muted">Đang chạy song song</span>
              <strong style={{ color: 'var(--primary-text)' }}>
                {workerMetrics?.active_task_count ?? 0}
              </strong>
            </div>
            <div>
              <span className="tiny muted">Kho tri thức</span>
              <strong>{summary?.kpis.knowledge_count ?? 0}</strong>
            </div>
            <div>
              <span className="tiny muted">Kỹ năng dùng lại</span>
              <strong>{summary?.kpis.skills_count ?? 0}</strong>
            </div>
          </div>

          <div className="rp-foot-note">
            Thời gian thực thi trung bình: <b>{formatDuration(workerMetrics?.avg_duration_sec)}</b> ·{' '}
            <Link to="/settings" className="agp-inline-link">
              Cấu hình Worker ↗
            </Link>
          </div>
        </section>
      </div>

      {/* Row 4: Department Detail Table */}
      <section className="zo-panel">
        <div className="rp-table-head">
          <div>
            <h2>Chi tiết hiệu suất theo phòng ban</h2>
            <p className="tiny muted">Đối chiếu nhân sự, sản lượng, chất lượng nghiệm thu và đúng hạn</p>
          </div>
        </div>
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th>Phòng ban</th>
                <th>Nhân sự AI</th>
                <th>Hoàn thành</th>
                <th>Đang xử lý</th>
                <th>Bị chặn</th>
                <th>Đạt lần đầu</th>
                <th>Đúng hạn</th>
                <th>Làm lại TB</th>
                <th style={{ width: 72 }} />
              </tr>
            </thead>
            <tbody>
              {computed.depts.map((d) => {
                const color = getDeptColor(d.department_id, d.code);
                return (
                  <tr key={d.department_id}>
                    <td>
                      <span className="row" style={{ gap: 8 }}>
                        <span className="pp-dept-dot" style={{ background: color }} />
                        <b>{d.name}</b>
                      </span>
                    </td>
                    <td style={{ fontVariantNumeric: 'tabular-nums' }}>{d.agent_count}</td>
                    <td style={{ fontVariantNumeric: 'tabular-nums' }}>
                      <b>{d.completed_count}</b>
                      <span className="tiny muted"> / {d.total_tasks}</span>
                    </td>
                    <td style={{ fontVariantNumeric: 'tabular-nums' }}>{d.active_count}</td>
                    <td
                      style={{
                        fontVariantNumeric: 'tabular-nums',
                        color: d.blocked_count > 0 ? 'var(--danger)' : undefined,
                        fontWeight: d.blocked_count > 0 ? 600 : undefined,
                      }}
                    >
                      {d.blocked_count}
                    </td>
                    <td style={{ minWidth: 130 }}>
                      {d.first_pass_rate !== null ? (
                        <div className="row" style={{ gap: 8 }}>
                          <span
                            className="small strong"
                            style={{ width: 34, fontVariantNumeric: 'tabular-nums' }}
                          >
                            {d.first_pass_rate}%
                          </span>
                          <div className="pr-progress-track" style={{ flex: 1 }}>
                            <i style={{ width: `${d.first_pass_rate}%`, background: color }} />
                          </div>
                        </div>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {d.on_time_rate !== null ? `${d.on_time_rate}%` : '—'}
                    </td>
                    <td style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {d.avg_rework_rounds !== null
                        ? String(d.avg_rework_rounds).replace('.', ',')
                        : '—'}
                    </td>
                    <td>
                      <Link
                        to={`/tasks`}
                        className="btn ghost sm"
                        title={`Xem phiếu của ${d.name}`}
                      >
                        <ArrowUpRight style={{ width: 14, height: 14 }} />
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Row 5: Zalo Multi-Account Channel Analytics */}
      {summary?.zalo && (
        <section className="rp-card">
          <div className="rp-card-head">
            <div className="row" style={{ gap: 8 }}>
              <Radio style={{ width: 16, height: 16, color: 'var(--primary-text)' }} />
              <div>
                <h2>Hiệu suất Kênh Zalo đa tài khoản</h2>
                <p className="tiny muted">
                  {summary.zalo.online_accounts}/{summary.zalo.total_accounts} tài khoản online ·{' '}
                  {summary.zalo.running_campaigns} chiến dịch chạy · {summary.zalo.completed_campaigns}{' '}
                  hoàn thành
                </p>
              </div>
            </div>
            <div className="row" style={{ gap: 10 }}>
              <span className={`zo-state-pill ${summary.zalo.global_paused ? 'paused' : 'live'}`}>
                <i />
                {summary.zalo.global_paused ? 'Tạm dừng toàn bộ' : 'Đang hoạt động'}
              </span>
              <Link to="/zalo" className="zo-text-link">
                Mở Kênh Zalo ↗
              </Link>
            </div>
          </div>

          <div className="rp-zalo-split">
            <div className="rp-mini-grid2">
              <div className="rp-zalo-stat">
                <span className="tiny muted">Tổng lượt gửi</span>
                <strong>{summary.zalo.sent_total}</strong>
                <span className="tiny muted">
                  Hôm nay: {summary.zalo.sent_today} / {summary.zalo.online_daily_cap}
                </span>
              </div>
              <div className="rp-zalo-stat">
                <span className="tiny muted">Thành công</span>
                <strong style={{ color: 'var(--success)' }}>{summary.zalo.success_total}</strong>
                <span className="tiny muted">
                  {summary.zalo.sent_total > 0
                    ? `${Math.round((summary.zalo.success_total / summary.zalo.sent_total) * 100)}% lượt gửi`
                    : 'Chưa có lượt gửi'}
                </span>
              </div>
              <div className="rp-zalo-stat">
                <span className="tiny muted">Lỗi & Hạn chế</span>
                <strong style={{ color: summary.zalo.error_total > 0 ? 'var(--danger)' : undefined }}>
                  {summary.zalo.error_total}
                </strong>
                <span className="tiny muted">{summary.zalo.restricted_accounts} tài khoản hạn chế</span>
              </div>
              <div className="rp-zalo-stat">
                <span className="tiny muted">Phản hồi từ khách</span>
                <strong>{summary.zalo.reply_total}</strong>
                <span className="tiny muted">
                  Tỷ lệ: {summary.zalo.reply_rate !== null ? `${summary.zalo.reply_rate}%` : '—'}
                </span>
              </div>
            </div>

            {/* 7-Day Zalo Send Volume Mini Chart */}
            <div className="rp-zalo-chart-box">
              <div className="between tiny muted" style={{ marginBottom: 10 }}>
                <span>Lượt gửi Zalo 7 ngày gần nhất</span>
                <span>UTC+7</span>
              </div>
              <div className="rp-zalo-bars">
                {(summary.zalo.daily_chart || []).map((day, i, arr) => {
                  const maxZ = Math.max(1, ...arr.map((x) => x.count));
                  const h = day.count > 0 ? Math.max(12, Math.round((day.count / maxZ) * 100)) : 4;
                  const isLast = i === arr.length - 1;
                  return (
                    <div key={day.date} className="rp-zalo-bar-col">
                      <span className="rp-bar-num">{day.count > 0 ? day.count : ''}</span>
                      <div className="rp-zalo-bar-track">
                        <div
                          className={`rp-zalo-bar-fill ${isLast ? 'is-today' : ''}`}
                          style={{ height: `${h}%` }}
                          title={`${day.label}: ${day.count} lượt`}
                        />
                      </div>
                      <span className="tiny muted">{day.label}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
