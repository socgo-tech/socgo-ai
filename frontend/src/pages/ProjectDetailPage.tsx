import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowUpRight,
  BarChart3,
  BookOpen,
  Bot,
  Calendar,
  Check,
  Columns3,
  FileText,
  Paperclip,
  Pencil,
  ShieldCheck,
  Trash2,
  Users,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { AiAvatar } from '@/components/AiAvatar';
import { OutputMedia } from '@/components/OutputMedia';
import { TaskDetailDrawer } from '@/components/TaskDetailDrawer';
import { ZaloCampaignProjectPanel } from '@/components/ZaloCampaignProjectPanel';
import { TaskCardTimer } from '@/components/TaskStatusTimer';
import { AUTONOMY_META, formatDateVi, formatTimeVi, TASK_STATUS_META } from '@/lib/utils';
import type { Agent, ProjectDetail, ProjectStatus, Task } from '@/types';

type ProjectTab = 'overview' | 'tasks' | 'people' | 'docs' | 'knowledge';

export function ProjectDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [allAgents, setAllAgents] = useState<Agent[]>([]);
  const [tab, setTab] = useState<ProjectTab>('overview');
  const [loading, setLoading] = useState(true);

  // Edit & Delete modals
  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState('');
  const [editGoal, setEditGoal] = useState('');
  const [editStatus, setEditStatus] = useState<ProjectStatus>('active');
  const [editPmId, setEditPmId] = useState('');
  const [editDueDate, setEditDueDate] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [selectedTaskKey, setSelectedTaskKey] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!id) return;
    try {
      const [data, agentsRes] = await Promise.all([
        api.getProject(id),
        api.listAgents().catch(() => ({ data: [] as Agent[] })),
      ]);
      setProject(data);
      setAllAgents(agentsRes.data || []);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải chi tiết dự án.');
    } finally {
      setLoading(false);
    }
  }, [id, showToast]);

  const openEditModal = () => {
    if (!project) return;
    setEditName(project.name || '');
    setEditGoal(project.goal || '');
    setEditStatus(project.status || 'active');
    setEditPmId(project.pm_agent_id || '');
    setEditDueDate(project.due_date ? String(project.due_date).slice(0, 10) : '');
    setEditOpen(true);
  };

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!project || !editName.trim()) return;
    setSavingEdit(true);
    try {
      await api.updateProject(project.id, {
        name: editName.trim(),
        goal: editGoal.trim(),
        status: editStatus,
        pm_agent_id: editPmId || null,
        due_date: editDueDate || null,
      });
      setEditOpen(false);
      await loadData();
      showToast('Đã cập nhật thông tin dự án.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể cập nhật dự án.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDelete = async () => {
    if (!project) return;
    setDeleting(true);
    try {
      await api.deleteProject(project.id);
      showToast(`Đã xóa dự án ${project.code}.`);
      navigate('/projects', { replace: true });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể xóa dự án.');
      setDeleting(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [loadData]);

  useRealtime(['projects', 'tasks', 'approvals', 'knowledge', 'zalo_campaigns'], loadData);

  if (loading) {
    return <div className="card empty">Đang tải chi tiết dự án...</div>;
  }

  if (!project) {
    return (
      <div className="card empty">
        <p>Không tìm thấy dự án.</p>
        <Link className="btn primary" style={{ marginTop: 12 }} to="/projects">
          Quay lại danh sách dự án
        </Link>
      </div>
    );
  }

  const tabs: { key: ProjectTab; label: string; short: string; count?: number }[] = [
    { key: 'overview', label: 'Tổng quan', short: 'Tổng quan' },
    { key: 'tasks', label: `Công việc (${project.tasks.length})`, short: 'Việc', count: project.tasks.length },
    { key: 'people', label: `Nhân sự (${project.agents.length})`, short: 'Nhân sự', count: project.agents.length },
    { key: 'docs', label: `Tài liệu (${project.documents.length})`, short: 'Tài liệu', count: project.documents.length },
    { key: 'knowledge', label: `Tri thức (${project.knowledge.length})`, short: 'Tri thức', count: project.knowledge.length },
  ];

  return (
    <div className="pd-page">
      <Link className="small blue pd-back" to="/projects">
        ← Tất cả dự án
      </Link>

      <div className="pagehead pd-head">
        <div>
          <h1>{project.name}</h1>
          <p>
            {project.code} · {project.pm_agent?.name || 'AI Tech'} · Hạn {formatDateVi(project.due_date)}
          </p>
        </div>
        <div className="row wrap pd-actions" style={{ gap: 8 }}>
          <button type="button" className="btn pd-edit" onClick={openEditModal} title="Sửa dự án" aria-label="Sửa dự án">
            <Pencil className="icon" />
            <span className="pd-label-pc">Sửa dự án</span>
          </button>
          <button
            type="button"
            className="btn ghost pd-delete"
            style={{ color: 'var(--danger)' }}
            onClick={() => setDeleteOpen(true)}
            title="Xóa dự án"
            aria-label="Xóa dự án"
          >
            <Trash2 className="icon" />
            <span className="pd-label-pc">Xóa</span>
          </button>
          <Link className="btn primary pd-chat" to={`/ceo?projectId=${project.id}`}>
            <Bot className="icon" />
            Trao đổi với AI CEO
          </Link>
        </div>
      </div>

      <div className="tabs pd-tabs" role="tablist">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            className={`tab ${tab === t.key ? 'active' : ''}`}
            onClick={() => setTab(t.key)}
          >
            <span className="pd-label-pc">{t.label}</span>
            <span className="pd-tab-mb">
              {typeof t.count === 'number' ? <b>{t.count}</b> : <b>•</b>}
              <span>{t.short}</span>
            </span>
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <div className="stack">
          <div className="grid4 pd-stats">
            <section className="card stat">
              <div className="between">
                <span className="label">Tiến độ</span>
                <span className="tileicon">
                  <BarChart3 className="icon" />
                </span>
              </div>
              <div className="num">{project.progress ?? 0}%</div>
              <div className="delta">
                {project.status === 'active'
                  ? 'Đang triển khai'
                  : project.status === 'paused'
                    ? 'Tạm dừng'
                    : project.status === 'done'
                      ? 'Đã hoàn thành'
                      : project.status}
              </div>
            </section>

            <section className="card stat">
              <div className="between">
                <span className="label">Hoàn thành</span>
                <span className="tileicon green">
                  <Check className="icon" />
                </span>
              </div>
              <div className="num">
                {project.completed_count ?? 0}/{project.task_count ?? 0}
              </div>
              <div className="delta">
                {(project.task_count ?? 0) - (project.completed_count ?? 0)} việc còn lại
              </div>
            </section>

            <section className="card stat">
              <div className="between">
                <span className="label">Nhân sự AI</span>
                <span className="tileicon purple">
                  <Users className="icon" />
                </span>
              </div>
              <div className="num">{project.agents.length}</div>
              <div className="delta">Đang tham gia dự án</div>
            </section>

            <section className="card stat">
              <div className="between">
                <span className="label">Chờ duyệt</span>
                <span className="tileicon orange">
                  <ShieldCheck className="icon" />
                </span>
              </div>
              <div className="num">{project.pending_approvals ?? 0}</div>
              <div className="delta">Cần Giám đốc phản hồi</div>
            </section>
          </div>

          <ZaloCampaignProjectPanel
            campaignIds={Array.from(
              new Set(
                project.tasks
                  .map((t: Task) => t.zalo_campaign?.id)
                  .filter((id): id is string => Boolean(id))
              )
            )}
            onChanged={loadData}
          />

          <div className="split">
            <section className="card">
              <div className="between pd-goal-head">
                <h2>
                  <span className="pd-label-pc">Mục tiêu &amp; Lộ trình công việc</span>
                  <span className="pd-label-mb">Mục tiêu &amp; Lộ trình</span>
                </h2>
                <Link className="small blue pd-kanban-link" to={`/tasks?projectId=${project.id}`}>
                  <span className="pd-label-pc">Mở Kanban dự án</span>
                  <span className="pd-label-mb">Kanban</span>
                  <ArrowUpRight style={{ width: 13, height: 13, flexShrink: 0 }} />
                </Link>
              </div>
              <p className="pd-goal-text">{project.goal || 'Chưa cập nhật mô tả mục tiêu.'}</p>
              <div className="line" />
              <div className="between pd-tasks-head">
                <h3 style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <span>Danh sách phiếu triển khai</span>
                  <span className="pd-count-pill">{project.tasks.length}</span>
                </h3>
                <span className="tiny muted pd-tasks-hint">Bấm vào từng việc để xem chi tiết</span>
              </div>
              {project.tasks.length === 0 ? (
                <div className="empty">Chưa có công việc nào trong dự án này.</div>
              ) : (
                <div className="stack" style={{ gap: 10 }}>
                  {project.tasks.map((t: Task, idx: number) => {
                    const st = TASK_STATUS_META[t.status];
                    const auto = AUTONOMY_META[t.autonomy];
                    return (
                      <button
                        key={t.id}
                        type="button"
                        className="pd-task-row"
                        onClick={() => setSelectedTaskKey(t.id)}
                      >
                        <div className="between" style={{ gap: 8, width: '100%' }}>
                          <div className="row wrap" style={{ gap: 6, alignItems: 'center' }}>
                            <span className="tiny muted strong">#{idx + 1}</span>
                            <span className="tasks-code-chip">{t.code}</span>
                            <span className={`tasks-auto-pill ${auto.badge}`}>{auto.label}</span>
                            <span className={`badge ${st.badge}`}>{st.label}</span>
                          </div>
                          <span className="tiny muted row" style={{ gap: 4 }}>
                            <Calendar style={{ width: 11, height: 11 }} />
                            {formatDateVi(t.due_date)}
                          </span>
                        </div>
                        <div className="strong small" style={{ textAlign: 'left', color: 'var(--ink)' }}>
                          {t.title}
                        </div>
                        {t.goal && (
                          <div className="tiny muted" style={{ textAlign: 'left', lineHeight: 1.45 }}>
                            {t.goal.length > 140 ? `${t.goal.slice(0, 140)}…` : t.goal}
                          </div>
                        )}
                        <div className="between wrap" style={{ gap: 8, width: '100%', marginTop: 2 }}>
                          <div className="row" style={{ gap: 7 }}>
                            <AiAvatar name={t.assignee?.name || 'AI'} size={22} />
                            <span className="tiny strong" style={{ color: 'var(--ink)' }}>
                              {t.assignee?.name || 'Chưa phân công'}
                            </span>
                            {t.output_files && t.output_files.length > 0 && (
                              <span className="tiny blue row" style={{ gap: 3 }}>
                                <Paperclip style={{ width: 11, height: 11 }} />
                                {t.output_files.length} tệp
                              </span>
                            )}
                            {t.zalo_campaign && (
                              <Link
                                to={`/zalo/campaigns/${t.zalo_campaign.id}`}
                                onClick={(e) => e.stopPropagation()}
                                className="badge blue"
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 3,
                                  textDecoration: 'none',
                                  fontSize: 11,
                                  padding: '2px 7px',
                                }}
                                title={t.zalo_campaign.title}
                              >
                                Mở {t.zalo_campaign.code} ({t.zalo_campaign.sent_count}/{t.zalo_campaign.target_count})
                                <ArrowUpRight style={{ width: 11, height: 11 }} />
                              </Link>
                            )}
                          </div>
                          <TaskCardTimer task={t} />
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            <section className="card">
              <div className="between" style={{ marginBottom: 15 }}>
                <h2>Trao đổi với AI CEO</h2>
                <Link className="small blue" to={`/ceo?projectId=${project.id}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  Vào phòng chat
                  <ArrowUpRight style={{ width: 13, height: 13 }} />
                </Link>
              </div>
              {project.messages.length === 0 ? (
                <div className="empty">Chưa có trao đổi nào gắn với dự án này.</div>
              ) : (
                project.messages.slice(-5).map((m) => (
                  <div key={m.id} className="listrow">
                    {m.sender === 'director' ? (
                      <span
                        className="avatar dark"
                        style={{ width: 34, height: 34, borderRadius: '50%', flexShrink: 0 }}
                        title="Giám đốc"
                      >
                        GĐ
                      </span>
                    ) : (
                      <AiAvatar name="AI CEO" size={34} />
                    )}
                    <div className="grow">
                      <div className="strong small">{m.content.slice(0, 110)}{m.content.length > 110 ? '…' : ''}</div>
                      <div className="muted tiny">
                        {formatDateVi(m.created_at)} · {formatTimeVi(m.created_at)}
                      </div>
                    </div>
                  </div>
                ))
              )}
            </section>
          </div>
        </div>
      )}

      {tab === 'tasks' && (
        <section className="card">
          <div className="between wrap" style={{ marginBottom: 15, gap: 10 }}>
            <div>
              <h2>Công việc dự án</h2>
              <p className="muted small">
                Tổng cộng {project.tasks.length} phiếu giao việc · bấm vào từng phiếu để xem đầy đủ chi tiết, thời gian & kết quả
              </p>
            </div>
            <Link className="btn" to={`/tasks?projectId=${project.id}`}>
              <Columns3 className="icon" />
              Mở Kanban dự án
            </Link>
          </div>
          {project.tasks.length === 0 ? (
            <div className="empty">Chưa có công việc nào trong dự án này.</div>
          ) : (
            <div className="stack" style={{ gap: 10 }}>
              {project.tasks.map((t: Task, idx: number) => {
                const st = TASK_STATUS_META[t.status];
                const auto = AUTONOMY_META[t.autonomy];
                return (
                  <button
                    key={t.id}
                    type="button"
                    className="pd-task-row"
                    onClick={() => setSelectedTaskKey(t.id)}
                  >
                    <div className="between" style={{ gap: 8, width: '100%' }}>
                      <div className="row wrap" style={{ gap: 6, alignItems: 'center' }}>
                        <span className="tiny muted strong">Bước {idx + 1}</span>
                        <span className="tasks-code-chip">{t.code}</span>
                        <span className={`tasks-auto-pill ${auto.badge}`}>{auto.label}</span>
                        <span className={`badge ${st.badge}`}>{st.label}</span>
                        {t.executor && <span className="tasks-status-chip neutral">{t.executor}</span>}
                      </div>
                      <span className="tiny muted row" style={{ gap: 4 }}>
                        <Calendar style={{ width: 11, height: 11 }} />
                        Hạn {formatDateVi(t.due_date)}
                      </span>
                    </div>
                    <div className="strong small" style={{ textAlign: 'left', color: 'var(--ink)' }}>
                      {t.title}
                    </div>
                    {t.goal && (
                      <div className="tiny muted" style={{ textAlign: 'left', lineHeight: 1.45 }}>
                        {t.goal}
                      </div>
                    )}
                    <div className="between wrap" style={{ gap: 8, width: '100%', marginTop: 2 }}>
                      <div className="row wrap" style={{ gap: 8 }}>
                        <span className="row" style={{ gap: 6 }}>
                          <AiAvatar name={t.assignee?.name || 'AI'} size={24} />
                          <span className="tiny strong" style={{ color: 'var(--ink)' }}>
                            {t.assignee?.name || 'Chưa phân công'}
                          </span>
                        </span>
                        {t.output_files && t.output_files.length > 0 && (
                          <span className="tiny blue row" style={{ gap: 3 }}>
                            <Paperclip style={{ width: 11, height: 11 }} />
                            {t.output_files.length} tệp bàn giao
                          </span>
                        )}
                        {t.zalo_campaign && (
                          <Link
                            to={`/zalo/campaigns/${t.zalo_campaign.id}`}
                            onClick={(e) => e.stopPropagation()}
                            className="badge blue"
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 3,
                              textDecoration: 'none',
                              fontSize: 11,
                              padding: '2px 8px',
                            }}
                            title={t.zalo_campaign.title}
                          >
                            Mở chiến dịch {t.zalo_campaign.code} ({t.zalo_campaign.sent_count}/{t.zalo_campaign.target_count})
                            <ArrowUpRight style={{ width: 11, height: 11 }} />
                          </Link>
                        )}
                      </div>
                      <TaskCardTimer task={t} />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      )}

      {tab === 'people' && (
        <section className="card">
          <div className="between" style={{ marginBottom: 15 }}>
            <div>
              <h2>Nhân sự & Phân công trong dự án</h2>
              <p className="muted small">Rõ từng nhân sự AI đảm nhiệm những đầu việc nào</p>
            </div>
            <Link className="btn" to="/people">
              <Users className="icon" />
              Sơ đồ tổ chức
            </Link>
          </div>
          {project.agents.length === 0 ? (
            <div className="empty">Chưa có nhân sự AI được gán phiếu trong dự án này.</div>
          ) : (
            <div className="stack" style={{ gap: 12 }}>
              {project.agents.map((a) => {
                const agentTasks = project.tasks.filter((t) => t.assignee_agent_id === a.id);
                const doneCount = agentTasks.filter((t) => t.status === 'COMPLETED').length;
                return (
                  <div key={a.id} className="pd-person-card">
                    <div className="between wrap" style={{ gap: 8 }}>
                      <div className="row" style={{ gap: 10 }}>
                        <AiAvatar name={a.name} size={38} status={a.status} />
                        <div>
                          <Link className="strong small blue" to={`/people/${a.id}`}>
                            {a.name}
                          </Link>
                          <div className="muted tiny">
                            {a.role} · Đảm nhiệm <b>{agentTasks.length}</b> việc (xong <b>{doneCount}/{agentTasks.length}</b>)
                          </div>
                        </div>
                      </div>
                      <span className={`badge ${a.status === 'active' ? 'green' : 'yellow'}`}>
                        {a.status === 'active' ? 'Hoạt động' : 'Tạm dừng'}
                      </span>
                    </div>
                    {agentTasks.length > 0 && (
                      <div className="row wrap" style={{ gap: 6, marginTop: 10 }}>
                        {agentTasks.map((t) => {
                          const st = TASK_STATUS_META[t.status];
                          return (
                            <button
                              key={t.id}
                              type="button"
                              className="pd-mini-task-chip"
                              onClick={() => setSelectedTaskKey(t.id)}
                              title={`Xem chi tiết ${t.code}: ${t.title}`}
                            >
                              <span className="tasks-code-chip">{t.code}</span>
                              <span className="truncate" style={{ maxWidth: 240 }}>{t.title}</span>
                              <span className={`badge ${st.badge}`}>{st.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {tab === 'docs' && (
        <section className="card">
          <div className="between" style={{ marginBottom: 15 }}>
            <h2>Tài liệu & Tệp bàn giao ({project.documents.length})</h2>
          </div>
          {project.documents.length === 0 ? (
            <div className="empty">Chưa có tệp kết quả hoặc tệp đính kèm nào.</div>
          ) : (
            <div className="stack" style={{ gap: 12 }}>
              {project.documents.some((d) => d.name.startsWith('/uploads/')) && (
                <OutputMedia
                  files={project.documents.map((d) => d.name).filter((n) => n.startsWith('/uploads/'))}
                />
              )}
              {project.documents
                .filter((d) => !d.name.startsWith('/uploads/'))
                .map((doc, idx) => (
                  <div key={idx} className="listrow">
                    <span className="avatar">
                      <FileText style={{ width: 16, height: 16 }} />
                    </span>
                    <div className="grow">
                      <div className="strong small">{doc.name}</div>
                      <div className="muted tiny">{doc.source}</div>
                    </div>
                    <span className="badge green">{doc.status}</span>
                  </div>
                ))}
            </div>
          )}
        </section>
      )}

      {tab === 'knowledge' && (
        <section className="card">
          <div className="between" style={{ marginBottom: 15 }}>
            <div>
              <h2>Tri thức dự án</h2>
              <p className="muted small">Chỉ tri thức đã nghiệm thu được sử dụng làm chuẩn.</p>
            </div>
            <Link className="btn" to="/knowledge">
              <BookOpen className="icon" />
              Kho tri thức
            </Link>
          </div>
          {project.knowledge.length === 0 ? (
            <div className="empty">Chưa có mục tri thức riêng cho dự án này.</div>
          ) : (
            project.knowledge.map((k) => (
              <div key={k.id} className="listrow">
                <span className="avatar">K</span>
                <div className="grow">
                  <div className="strong small">{k.title}</div>
                  <div className="muted tiny">
                    v{k.version} · {k.content.slice(0, 100)}
                  </div>
                </div>
                <span className={`badge ${k.verified ? 'green' : 'yellow'}`}>
                  {k.verified ? 'Đã xác minh' : 'Chờ xác minh'}
                </span>
              </div>
            ))
          )}
        </section>
      )}

      {/* Edit Project Modal */}
      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent
          className="v2-modal-lg"
          title={`Sửa dự án ${project.code}`}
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
                    <option value="active">Đang hoạt động</option>
                    <option value="paused">Tạm dừng</option>
                    <option value="done">Hoàn thành</option>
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
                    {allAgents.map((a) => (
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
                <button type="button" className="btn" onClick={() => setEditOpen(false)}>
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
      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent
          title={`Xóa dự án ${project.code}?`}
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
              Dự án <b>{project.name}</b> hiện có <b>{project.tasks.length}</b> phiếu công việc. Khi xóa dự án, toàn bộ
              phiếu công việc thuộc dự án và yêu cầu chờ duyệt liên quan sẽ bị xóa bỏ.
            </div>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" onClick={() => setDeleteOpen(false)}>
                Giữ lại
              </button>
              <button
                type="button"
                className="btn danger"
                disabled={deleting}
                onClick={() => void handleDelete()}
              >
                <Trash2 className="icon" />
                {deleting ? 'Đang xóa...' : 'Xóa vĩnh viễn'}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <TaskDetailDrawer
        taskIdOrCode={selectedTaskKey}
        onClose={() => setSelectedTaskKey(null)}
        onSelectTask={(nextKey) => setSelectedTaskKey(nextKey)}
        onChanged={() => void loadData()}
      />
    </div>
  );
}
