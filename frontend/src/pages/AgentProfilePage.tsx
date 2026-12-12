import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowUpRight,
  Calendar,
  Pause,
  Play,
  Search,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { AiAvatar } from '@/components/AiAvatar';
import {
  AUTONOMY_META,
  formatDateVi,
  formatShortDateVi,
  formatTimeVi,
  normalizeVi,
  TASK_STATUS_META,
} from '@/lib/utils';
import type { Agent, AgentScoreDetail, DepartmentCode } from '@/types';

type TaskTab = 'active' | 'completed' | 'all';

const DEPT_ACCENT: Record<string, string> = {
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

export function AgentProfilePage() {
  const { id } = useParams<{ id: string }>();
  const { showToast } = useToast();
  const [agent, setAgent] = useState<Agent | null>(null);
  const [score, setScore] = useState<AgentScoreDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [toggling, setToggling] = useState(false);

  // Task list filter
  const [taskTab, setTaskTab] = useState<TaskTab>('active');
  const [taskQuery, setTaskQuery] = useState('');

  const loadData = useCallback(async () => {
    if (!id) return;
    try {
      const [data, scoreData] = await Promise.all([
        api.getAgent(id),
        api.getAgentScore(id).catch(() => null),
      ]);
      setAgent(data);
      setScore(scoreData);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải hồ sơ AI.');
    } finally {
      setLoading(false);
    }
  }, [id, showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useRealtime(['agents', 'tasks'], loadData);

  const handleToggleStatus = async () => {
    if (!agent) return;
    const nextStatus = agent.status === 'active' ? 'paused' : 'active';
    setToggling(true);
    try {
      await api.updateAgent(agent.id, { status: nextStatus });
      await loadData();
      showToast(
        nextStatus === 'paused'
          ? `Đã tạm dừng ${agent.name}.`
          : `Đã kích hoạt lại ${agent.name}.`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể đổi trạng thái.');
    } finally {
      setToggling(false);
    }
  };

  const allTasks = useMemo(() => agent?.tasks || [], [agent]);
  const activeTasks = useMemo(
    () => allTasks.filter((t) => t.status !== 'COMPLETED'),
    [allTasks]
  );
  const completedTasks = useMemo(
    () => allTasks.filter((t) => t.status === 'COMPLETED'),
    [allTasks]
  );

  const visibleTasks = useMemo(() => {
    const base =
      taskTab === 'active' ? activeTasks : taskTab === 'completed' ? completedTasks : allTasks;
    const q = normalizeVi(taskQuery);
    if (!q) return base;
    return base.filter(
      (t) => normalizeVi(t.title).includes(q) || normalizeVi(t.code).includes(q)
    );
  }, [taskTab, activeTasks, completedTasks, allTasks, taskQuery]);

  if (loading) {
    return (
      <div className="zo-page">
        <section className="zo-panel" style={{ padding: 48, textAlign: 'center' }}>
          <span className="muted small">Đang tải hồ sơ nhân sự AI...</span>
        </section>
      </div>
    );
  }

  if (!agent) {
    return (
      <div className="zo-page">
        <section className="zo-panel" style={{ padding: 48, textAlign: 'center' }}>
          <p className="small muted">Không tìm thấy hồ sơ nhân sự AI.</p>
          <Link className="btn primary" style={{ marginTop: 14 }} to="/people">
            Quay lại sơ đồ tổ chức
          </Link>
        </section>
      </div>
    );
  }

  const isActive = agent.status === 'active';
  const accent =
    (agent.department?.color && DEPT_ACCENT[agent.department.color]) ||
    (agent.department?.code && DEPT_ACCENT[agent.department.code]) ||
    '#0056e0';
  const isDeptHead = normalizeVi(agent.role).includes('truong phong');
  const totalRework = allTasks.reduce((s, t) => s + (t.rework_count || 0), 0);

  return (
    <div className="zo-page">
      {/* Compact Breadcrumb */}
      <nav className="agp-crumb" aria-label="Điều hướng hồ sơ">
        <Link to="/people" className="agp-back-link">
          <ArrowLeft style={{ width: 14, height: 14 }} />
          Nhân sự AI
        </Link>
        <span className="muted">/</span>
        <span>{agent.department?.name || 'Ban điều hành'}</span>
        <span className="muted">/</span>
        <strong>{agent.name}</strong>
      </nav>

      {/* Unified Executive Profile Hero */}
      <section
        className="agp-hero"
        style={{ '--agp-accent': accent } as React.CSSProperties}
      >
        <div className="agp-hero-main">
          <div className="org3d-avatar-socket">
            <AiAvatar name={agent.name} size={64} status={agent.status} />
          </div>

          <div className="agp-hero-info">
            <div className="row wrap" style={{ gap: 8 }}>
              <h1>{agent.name}</h1>
              <span className={`zo-state-pill ${isActive ? 'live' : 'paused'}`}>
                <i />
                {isActive ? 'Đang hoạt động' : 'Tạm dừng'}
              </span>
              {isDeptHead && <span className="pp-lead-tag">Trưởng phòng</span>}
              {agent.department_id === null && (
                <span className="pp-role-badge ceo">Điều phối cấp công ty</span>
              )}
            </div>

            <p className="agp-role-line">{agent.role}</p>

            <div className="agp-meta-chips">
              <span>
                <i className="pp-dept-dot" style={{ background: accent }} />
                {agent.department?.name || 'Ban điều hành SocGO'}
              </span>
              <span className="agp-sep">·</span>
              <span>
                {agent.manager ? (
                  <>
                    Báo cáo{' '}
                    <Link to={`/people/${agent.manager.id}`} className="agp-inline-link">
                      {agent.manager.name}
                    </Link>
                  </>
                ) : (
                  'Báo cáo trực tiếp Giám đốc'
                )}
              </span>
              <span className="agp-sep">·</span>
              <span>
                Gia nhập {formatTimeVi(agent.created_at)} · {formatDateVi(agent.created_at)}
              </span>
            </div>
          </div>
        </div>

        <div className="agp-hero-actions">
          <button
            type="button"
            className={`btn ${isActive ? 'ap-reject-btn' : 'primary'}`}
            disabled={toggling}
            onClick={handleToggleStatus}
          >
            {isActive ? <Pause className="icon" /> : <Play className="icon" />}
            {toggling ? 'Đang cập nhật...' : isActive ? 'Tạm dừng AI' : 'Kích hoạt AI'}
          </button>
        </div>
      </section>

      {/* Unified 4-Cell Performance Ledger */}
      <section className="zo-ledger" aria-label="Hiệu suất nhân sự AI">
        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Hoàn thành</div>
          <div className="zo-ledger-val">{agent.completed_count ?? completedTasks.length}</div>
          <div className="zo-ledger-sub">Phiếu đã nghiệm thu đạt</div>
        </div>

        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Đạt lần đầu</div>
          <div className="zo-ledger-val">
            {agent.first_pass_rate !== null && agent.first_pass_rate !== undefined
              ? `${agent.first_pass_rate}%`
              : '—'}
          </div>
          <div className="zo-quota-row">
            <span className="zo-quota-track">
              <i style={{ width: `${agent.first_pass_rate ?? 0}%` }} />
            </span>
          </div>
        </div>

        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Đang phụ trách</div>
          <div className="zo-ledger-val">{agent.active_count ?? activeTasks.length}</div>
          <div className="zo-ledger-sub">Phiếu đang mở / chờ lượt</div>
        </div>

        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Tổng phiếu giao</div>
          <div className="zo-ledger-val">{allTasks.length}</div>
          <div className="zo-ledger-sub">
            {totalRework > 0 ? `${totalRework} lượt chỉnh sửa` : 'Chưa có lượt làm lại'}
          </div>
        </div>
      </section>

      {/* Bảng chấm điểm AI 30 ngày + 3 chỉ số + Biểu đồ */}
      {score && (
        <section className="zo-panel as-score-panel" aria-label="Bảng chấm điểm AI 30 ngày">
          <div className="as-score-head">
            <div>
              <h2 style={{ margin: 0, fontSize: 15 }}>Bảng chấm điểm hiệu suất (30 ngày gần nhất)</h2>
              <p className="tiny muted" style={{ margin: '3px 0 0' }}>
                Công thức: 50% Tỉ lệ đạt lần đầu + 30% Tốc độ so với TB phòng + 20% Ít làm lại
              </p>
            </div>
            <div className="row" style={{ gap: 8 }}>
              {score.total_score !== null ? (
                <span
                  className={`badge ${
                    score.tier === 'green' ? 'green' : score.tier === 'yellow' ? 'yellow' : 'red'
                  } as-total-pill`}
                >
                  {score.total_score} / 100 điểm ·{' '}
                  {score.tier === 'green' ? 'Tốt' : score.tier === 'yellow' ? 'Khá' : 'Cần cải thiện'}
                </span>
              ) : (
                <span className="badge neutral">Chưa có phiếu hoàn thành 30 ngày qua</span>
              )}
            </div>
          </div>

          <div className="as-metrics-grid">
            <div className="as-metric-card">
              <div className="tiny muted">1. Tỉ lệ đạt ngay lần đầu (50%)</div>
              <div className="as-metric-val">
                {score.first_pass_rate !== null ? `${score.first_pass_rate}%` : '—'}
              </div>
              <div className="tiny muted">
                {score.first_pass_count}/{score.completed_count} phiếu đạt không cần làm lại
              </div>
            </div>

            <div className="as-metric-card">
              <div className="tiny muted">2. Tốc độ xử lý vs TB phòng (30%)</div>
              <div className="as-metric-val">
                {score.speed_score !== null ? `${score.speed_score}/100` : '—'}
              </div>
              <div className="tiny muted">
                {score.avg_duration_sec !== null
                  ? `TB: ${score.avg_duration_sec < 60 ? `${score.avg_duration_sec}s` : `${Math.round(score.avg_duration_sec / 60)}p`}` +
                    (score.dept_avg_duration_sec
                      ? ` · Phòng: ${score.dept_avg_duration_sec < 60 ? `${score.dept_avg_duration_sec}s` : `${Math.round(score.dept_avg_duration_sec / 60)}p`}`
                      : '')
                  : 'Chưa đủ dữ liệu tốc độ'}
              </div>
            </div>

            <div className="as-metric-card">
              <div className="tiny muted">3. Làm lại trung bình (20%)</div>
              <div className="as-metric-val">
                {score.completed_count > 0 ? `${score.avg_rework} lần/phiếu` : '—'}
              </div>
              <div className="tiny muted">
                {score.rework_score !== null ? `Điểm ít làm lại: ${score.rework_score}/100` : 'Chưa có dữ liệu'}
              </div>
            </div>
          </div>

          <div className="as-chart-wrap">
            <div className="between" style={{ marginBottom: 8 }}>
              <span className="tiny strong">Biểu đồ điểm 30 ngày</span>
              <span className="tiny muted">Xanh ≥ 80 · Vàng 60–79 · Đỏ &lt; 60</span>
            </div>
            <div className="as-bars" role="img" aria-label="Biểu đồ điểm AI 30 ngày gần nhất">
              {score.daily_series.map((pt, idx) => {
                const val = pt.score ?? 0;
                const barTone =
                  pt.score === null ? 'empty' : pt.score >= 80 ? 'green' : pt.score >= 60 ? 'yellow' : 'red';
                const showTick = idx === 0 || idx === 9 || idx === 19 || idx === 29;
                return (
                  <div
                    key={pt.date}
                    className="as-bar-col"
                    title={`${pt.label}: ${pt.score !== null ? `${pt.score} điểm` : 'Chưa có điểm'}${pt.completed > 0 ? ` (${pt.completed} phiếu xong)` : ''}`}
                  >
                    <div className="as-bar-track">
                      <div
                        className={`as-bar-fill ${barTone}`}
                        style={{ height: `${pt.score !== null ? Math.max(8, val) : 4}%` }}
                      />
                    </div>
                    <span className="as-bar-tick">{showTick ? pt.label : ''}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      )}

      {/* Asymmetric 2-Column Workspace: Left Capabilities Rail (36%) + Right Tasks Ledger (64%) */}
      <div className="agp-grid">
        {/* Left Column: Skills, Tools & Governance Info */}
        <aside className="agp-rail">
          <section className="agp-panel">
            <div className="agp-panel-head">
              <div className="row" style={{ gap: 7 }}>
                <Sparkles style={{ width: 15, height: 15, color: accent }} />
                <h2>Kỹ năng chuyên môn</h2>
              </div>
              <span className="pp-dept-count">{agent.skills.length}</span>
            </div>

            {agent.skills.length === 0 ? (
              <p className="tiny muted" style={{ padding: '4px 0' }}>
                Chưa khai báo kỹ năng chuyên môn.
              </p>
            ) : (
              <div className="agp-skill-list">
                {agent.skills.map((skill, idx) => (
                  <div key={idx} className="agp-skill-item">
                    <span className="agp-skill-dot" style={{ background: accent }} />
                    <span>{skill}</span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="agp-panel">
            <div className="agp-panel-head">
              <div className="row" style={{ gap: 7 }}>
                <Wrench style={{ width: 15, height: 15, color: 'var(--muted)' }} />
                <h2>Công cụ được cấp</h2>
              </div>
              <span className="pp-dept-count">{agent.tools.length}</span>
            </div>

            {agent.tools.length === 0 ? (
              <p className="tiny muted" style={{ padding: '4px 0' }}>
                Chưa cấp công cụ ngoài workspace.
              </p>
            ) : (
              <div className="agp-tool-list">
                {agent.tools.map((tool, idx) => (
                  <div key={idx} className="agp-tool-pill">
                    <span className="agp-tool-dot" />
                    <strong>{tool}</strong>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="agp-panel">
            <div className="agp-panel-head">
              <h2>Thông tin quản trị</h2>
            </div>
            <dl className="agp-kv">
              <div>
                <dt>Khối phòng</dt>
                <dd>{agent.department?.name || 'Cấp công ty'}</dd>
              </div>
              <div>
                <dt>Khởi tạo bởi</dt>
                <dd>{agent.created_by === 'ceo' ? 'AI CEO' : 'Giám đốc'}</dd>
              </div>
              <div>
                <dt>Kênh giao việc</dt>
                <dd>Thông qua AI CEO</dd>
              </div>
              <div>
                <dt>Thời điểm tạo</dt>
                <dd style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {formatTimeVi(agent.created_at)} · {formatDateVi(agent.created_at)}
                </dd>
              </div>
            </dl>
          </section>
        </aside>

        {/* Right Column: Assigned Tasks Ledger */}
        <section className="agp-panel agp-tasks-panel">
          <div className="agp-tasks-head">
            <div className="pp-seg-tabs" role="tablist" aria-label="Lọc trạng thái phiếu">
              <button
                type="button"
                role="tab"
                aria-selected={taskTab === 'active'}
                className={`zg-tab ${taskTab === 'active' ? 'active' : ''}`}
                onClick={() => setTaskTab('active')}
              >
                Đang xử lý <span>{activeTasks.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={taskTab === 'completed'}
                className={`zg-tab ${taskTab === 'completed' ? 'active' : ''}`}
                onClick={() => setTaskTab('completed')}
              >
                Đã hoàn thành <span>{completedTasks.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={taskTab === 'all'}
                className={`zg-tab ${taskTab === 'all' ? 'active' : ''}`}
                onClick={() => setTaskTab('all')}
              >
                Tất cả <span>{allTasks.length}</span>
              </button>
            </div>

            <div className="agp-task-search">
              <Search style={{ width: 13, height: 13, color: 'var(--muted)' }} />
              <input
                type="search"
                placeholder="Tìm mã hoặc tên phiếu..."
                value={taskQuery}
                onChange={(e) => setTaskQuery(e.target.value)}
              />
              {taskQuery && (
                <button
                  type="button"
                  className="tasks-clear-x"
                  aria-label="Xóa tìm kiếm"
                  onClick={() => setTaskQuery('')}
                >
                  <X style={{ width: 12, height: 12 }} />
                </button>
              )}
            </div>
          </div>

          {visibleTasks.length === 0 ? (
            <div className="agp-empty">
              {taskQuery
                ? 'Không tìm thấy phiếu nào khớp từ khóa.'
                : taskTab === 'active'
                ? 'Hiện không có phiếu nào đang xử lý.'
                : 'Chưa có phiếu hoàn thành nào.'}
            </div>
          ) : (
            <div className="agp-task-list">
              {visibleTasks.map((t) => {
                const st = TASK_STATUS_META[t.status];
                const auto = AUTONOMY_META[t.autonomy];
                return (
                  <Link
                    key={t.id}
                    to={`/tasks?task=${t.code}`}
                    className="agp-task-row"
                  >
                    <div className="agp-task-main">
                      <div className="row wrap" style={{ gap: 8 }}>
                        <span className="tasks-code-chip">{t.code}</span>
                        <span className={`badge ${st.badge}`}>{st.label}</span>
                        <span className={`tasks-auto-pill ${auto.badge}`}>
                          {t.autonomy === 'red' ? 'Đỏ' : t.autonomy === 'yellow' ? 'Vàng' : 'Xanh'}
                        </span>
                        {t.rework_count > 0 && (
                          <span className="tiny muted">Làm lại ×{t.rework_count}</span>
                        )}
                      </div>

                      <div className="agp-task-title">{t.title}</div>

                      <div className="agp-task-meta">
                        <span>
                          <Calendar style={{ width: 12, height: 12 }} />
                          Cập nhật: {formatTimeVi(t.updated_at || t.created_at)} ·{' '}
                          {formatDateVi(t.updated_at || t.created_at)}
                        </span>
                        {t.due_date && <span>Hạn: {formatShortDateVi(t.due_date)}</span>}
                      </div>
                    </div>

                    <span className="agp-task-open">
                      Xem phiếu
                      <ArrowUpRight style={{ width: 14, height: 14 }} />
                    </span>
                  </Link>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
