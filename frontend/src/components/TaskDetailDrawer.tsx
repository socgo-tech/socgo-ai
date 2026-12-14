import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowUpRight,
  Bot,
  Calendar,
  Check,
  CheckCircle2,
  FolderKanban,
  Link2,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  User,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { AiAvatar } from '@/components/AiAvatar';
import { OutputMedia } from '@/components/OutputMedia';
import { CrmSuggestions } from '@/components/CrmSuggestions';
import { TaskInputFilesSection } from '@/components/TaskInputFilesSection';
import { TaskStatusTimeline } from '@/components/TaskStatusTimer';
import {
  AUTONOMY_META,
  formatDateVi,
  formatTimeVi,
  getInitials,
  normalizeVi,
  TASK_STATUS_META,
} from '@/lib/utils';
import { TASK_STATUSES, type Task, type TaskStatus } from '@/types';

function isBrowserActionTask(task: Task): boolean {
  const exec = (task.executor || '').toLowerCase();
  const outNorm = normalizeVi(task.output_text || '');
  return exec === 'browser' || outNorm.includes('lam bang trinh duyet');
}

interface TaskDetailDrawerProps {
  /** ID hoặc mã phiếu (vd SG-081) đang mở; null = đóng ngăn kéo */
  taskIdOrCode: string | null;
  onClose: () => void;
  /** Cho phép bấm vào phiếu phụ thuộc ngay trong ngăn kéo để chuyển nhanh */
  onSelectTask?: (idOrCode: string) => void;
  /** Gọi lại trang cha để refresh danh sách sau khi đổi trạng thái / nghiệm thu */
  onChanged?: () => void;
}

export function TaskDetailDrawer({
  taskIdOrCode,
  onClose,
  onSelectTask,
  onChanged,
}: TaskDetailDrawerProps) {
  const { showToast } = useToast();
  const [task, setTask] = useState<Task | null>(null);
  const [loading, setLoading] = useState(false);
  const [nextStatus, setNextStatus] = useState<TaskStatus>('QUEUED');
  const [statusNote, setStatusNote] = useState('');
  const [updatingStatus, setUpdatingStatus] = useState(false);

  const loadTask = useCallback(
    async (key: string, silent = false) => {
      if (!silent) setLoading(true);
      try {
        const detail = await api.getTask(key);
        setTask(detail);
        setNextStatus(detail.status);
        if (!silent) setStatusNote('');
      } catch (err) {
        if (!silent) {
          showToast(err instanceof Error ? err.message : 'Không thể tải chi tiết phiếu.');
          onClose();
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [showToast, onClose]
  );

  useEffect(() => {
    if (!taskIdOrCode) {
      setTask(null);
      return;
    }
    void loadTask(taskIdOrCode);
  }, [taskIdOrCode, loadTask]);

  useRealtime(['tasks', 'approvals', 'task_runs'], () => {
    if (taskIdOrCode) {
      void loadTask(task?.id || taskIdOrCode, true);
    }
  });

  useEffect(() => {
    if (!taskIdOrCode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [taskIdOrCode, onClose]);

  if (!taskIdOrCode) return null;

  const handleStatusChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!task) return;
    setUpdatingStatus(true);
    try {
      await api.setTaskStatus(task.id, nextStatus, statusNote.trim(), 'director');
      setStatusNote('');
      await loadTask(task.id, true);
      onChanged?.();
      showToast(`Đã cập nhật trạng thái phiếu ${task.code} → ${TASK_STATUS_META[nextStatus].label}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể đổi trạng thái.');
    } finally {
      setUpdatingStatus(false);
    }
  };

  const handleQuickReview = async (pass: boolean) => {
    if (!task) return;
    setUpdatingStatus(true);
    try {
      await api.reviewTask(task.id, {
        pass,
        note: statusNote.trim() || (pass ? 'Nghiệm thu đạt.' : 'Cần điều chỉnh lại theo tiêu chí.'),
        actor: 'director',
      });
      setStatusNote('');
      await loadTask(task.id, true);
      onChanged?.();
      showToast(pass ? 'Đã nghiệm thu ĐẠT → Hoàn thành.' : 'Đã đưa vào hàng đợi để AI triển khai lại ngay.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể nghiệm thu.');
    } finally {
      setUpdatingStatus(false);
    }
  };

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside className="drawer tasks-drawer" role="dialog" aria-modal="true" aria-labelledby="task-title">
        <div className="tasks-drawer-head">
          {task ? (
            <div className="row wrap" style={{ gap: 8 }}>
              <span className="tasks-code-chip">{task.code}</span>
              <span className={`tasks-auto-pill ${AUTONOMY_META[task.autonomy].badge}`}>
                {AUTONOMY_META[task.autonomy].label}
              </span>
              <span className={`badge ${TASK_STATUS_META[task.status].badge}`}>
                {TASK_STATUS_META[task.status].label}
              </span>
            </div>
          ) : (
            <div className="strong small">Chi tiết công việc</div>
          )}
          <button type="button" className="v2-icon-btn" aria-label="Đóng phiếu" onClick={onClose}>
            <X className="icon" />
          </button>
        </div>

        {loading || !task ? (
          <div className="empty" style={{ padding: 40 }}>
            Đang tải chi tiết phiếu...
          </div>
        ) : (
          <div className="tasks-drawer-body">
            <div>
              <h2 id="task-title" className="tasks-drawer-title">
                {task.title}
              </h2>
              <p className="muted tiny" style={{ marginTop: 6 }}>
                Trạng thái hệ thống: <b>{task.status}</b> · Số lần làm lại:{' '}
                <b>{task.rework_count}</b>
                {task.plan_code ? ` · Kế hoạch: ${task.plan_code}` : ''}
              </p>
              {(isBrowserActionTask(task) || task.antigravity_doc_path || task.ceo_review_note) && (
                <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                  {isBrowserActionTask(task) && (
                    <span className="badge yellow">Cần thao tác trình duyệt</span>
                  )}
                  {task.antigravity_doc_path && (
                    <span className="badge orange">
                      Tệp Antigravity: {task.antigravity_doc_path}
                    </span>
                  )}
                  {task.ceo_review_note && (
                    <span className="badge purple">
                      Ghi chú CEO: {task.ceo_review_note}
                    </span>
                  )}
                </div>
              )}
            </div>

            <TaskStatusTimeline task={task} />

            {/* Metadata Card */}
            <div className="tasks-meta-card">
              <div className="tasks-meta-item">
                <span className="tasks-meta-label">
                  <User style={{ width: 13, height: 13 }} /> Người thực hiện
                </span>
                <span className="tasks-meta-val row" style={{ gap: 7 }}>
                  <AiAvatar name={task.assignee?.name || 'AI'} size={22} />
                  {task.assignee ? (
                    <Link className="blue" to={`/people/${task.assignee.id}`} onClick={onClose}>
                      {task.assignee.name}
                    </Link>
                  ) : (
                    <span>Chưa phân công</span>
                  )}
                </span>
              </div>
              <div className="tasks-meta-item">
                <span className="tasks-meta-label">
                  <FolderKanban style={{ width: 13, height: 13 }} /> Dự án
                </span>
                <span className="tasks-meta-val">
                  {task.project ? (
                    <div className="row wrap" style={{ gap: 6, alignItems: 'center' }}>
                      <Link className="blue strong" to={`/projects/${task.project.id}`} onClick={onClose}>
                        {task.project.code} · {task.project.name}
                      </Link>
                      <Link
                        className="tiny blue"
                        to={`/ceo?projectId=${task.project.id}`}
                        onClick={onClose}
                        title="Mở phòng chat AI CEO của dự án này"
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}
                      >
                        <Bot style={{ width: 12, height: 12 }} />
                        Chat CEO
                      </Link>
                    </div>
                  ) : (
                    '—'
                  )}
                </span>
              </div>
              <div className="tasks-meta-item">
                <span className="tasks-meta-label">
                  <Calendar style={{ width: 13, height: 13 }} /> Hạn hoàn thành
                </span>
                <span className="tasks-meta-val">{formatDateVi(task.due_date)}</span>
              </div>
              <div className="tasks-meta-item">
                <span className="tasks-meta-label">
                  <ShieldAlert style={{ width: 13, height: 13 }} /> Mức quyền
                </span>
                <span className="tasks-meta-val">
                  {AUTONOMY_META[task.autonomy].label} · {AUTONOMY_META[task.autonomy].desc}
                </span>
              </div>
              <div className="tasks-meta-item">
                <span className="tasks-meta-label">
                  <Sparkles style={{ width: 13, height: 13 }} /> Công cụ
                </span>
                <span className="tasks-meta-val">
                  {task.tools.length > 0 ? task.tools.join(' · ') : task.executor || 'Mặc định'}
                </span>
              </div>
              {task.zalo_campaign && (
                <div className="tasks-meta-item" style={{ gridColumn: '1 / -1' }}>
                  <span className="tasks-meta-label">Chiến dịch Zalo</span>
                  <div className="stack" style={{ gap: 4 }}>
                    <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}>
                      <Link
                        to={`/zalo/campaigns/${task.zalo_campaign.id}`}
                        onClick={onClose}
                        className="badge blue"
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 4, textDecoration: 'none' }}
                      >
                        Mở chiến dịch {task.zalo_campaign.code} ({task.zalo_campaign.sent_count}/{task.zalo_campaign.target_count})
                        <ArrowUpRight style={{ width: 12, height: 12 }} />
                      </Link>
                      <span className="tiny strong" style={{ color: 'var(--ink)' }}>
                        {task.zalo_campaign.title}
                      </span>
                    </div>
                    {task.zalo_campaign.target_source && (
                      <div className="tiny muted">{task.zalo_campaign.target_source}</div>
                    )}
                  </div>
                </div>
              )}
              <div className="tasks-meta-item">
                <span className="tasks-meta-label">
                  <Link2 style={{ width: 13, height: 13 }} /> Phụ thuộc
                </span>
                <span className="tasks-meta-val">
                  {task.dependencies && task.dependencies.length > 0 ? (
                    <div className="row wrap" style={{ gap: 6 }}>
                      {task.dependencies.map((d) =>
                        onSelectTask ? (
                          <button
                            key={d.id}
                            type="button"
                            className="tasks-prj-tag"
                            style={{ cursor: 'pointer' }}
                            onClick={() => onSelectTask(d.id)}
                            title={`Xem chi tiết phiếu ${d.code}`}
                          >
                            {d.code} ({TASK_STATUS_META[d.status].label})
                          </button>
                        ) : (
                          <span key={d.id} className="tasks-prj-tag">
                            {d.code} ({TASK_STATUS_META[d.status].label})
                          </span>
                        )
                      )}
                    </div>
                  ) : (
                    'Không'
                  )}
                </span>
              </div>
            </div>

            {/* Spec Sections */}
            <div className="tasks-spec-stack">
              <div className="tasks-spec-block">
                <h4>Mục tiêu</h4>
                <p className="small muted">{task.goal || 'Chưa cập nhật.'}</p>
              </div>
              <div className="tasks-spec-block">
                <h4>Đầu vào</h4>
                <p className="small muted">{task.inputs || 'Chưa cập nhật.'}</p>
              </div>
              <TaskInputFilesSection inputFiles={task.input_files} />
              <div className="tasks-spec-block">
                <h4>Đầu ra kỳ vọng</h4>
                <p className="small muted">{task.expected_output || 'Chưa cập nhật.'}</p>
              </div>
              <div className="tasks-spec-block">
                <h4>Tiêu chí nghiệm thu</h4>
                <div className="stack" style={{ gap: 5 }}>
                  {(task.acceptance_criteria || 'Đạt chuẩn SocGO')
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
                  {task.output_text || 'Chưa nộp kết quả cuối.'}
                </p>
                <CrmSuggestions outputText={task.output_text} />
                {task.output_files && task.output_files.length > 0 && (
                  <OutputMedia files={task.output_files} />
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
              <h4>Lần chạy Worker ({task.runs?.length || 0})</h4>
              {!task.runs || task.runs.length === 0 ? (
                <p className="tiny muted">Chưa có lần chạy tự động nào.</p>
              ) : (
                <div className="stack" style={{ gap: 8 }}>
                  {task.runs.map((run) => {
                    const badgeCls =
                      run.status === 'succeeded' ? 'green' : run.status === 'failed' ? 'red' : 'blue';
                    const statusLabel =
                      run.status === 'succeeded' ? 'Thành công' : run.status === 'failed' ? 'Thất bại' : 'Đang chạy';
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
              <h4>Lịch sử thực thi ({task.logs?.length || 0})</h4>
              {!task.logs || task.logs.length === 0 ? (
                <p className="tiny muted">Chưa có nhật ký.</p>
              ) : (
                <div className="stack" style={{ gap: 8 }}>
                  {task.logs.map((log) => (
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
          </div>
        )}
      </aside>
    </>
  );
}
