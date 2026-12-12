import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  BarChart3,
  BookOpen,
  Bot,
  Check,
  Columns3,
  FileText,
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
import { formatDateVi, formatTimeVi, TASK_STATUS_META } from '@/lib/utils';
import type { Agent, ProjectDetail, ProjectStatus } from '@/types';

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

  useRealtime(['projects', 'tasks', 'approvals', 'knowledge'], loadData);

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

  const tabs: { key: ProjectTab; label: string }[] = [
    { key: 'overview', label: 'Tổng quan' },
    { key: 'tasks', label: `Công việc (${project.tasks.length})` },
    { key: 'people', label: `Nhân sự (${project.agents.length})` },
    { key: 'docs', label: `Tài liệu (${project.documents.length})` },
    { key: 'knowledge', label: `Tri thức (${project.knowledge.length})` },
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
          <button type="button" className="btn pd-edit" onClick={openEditModal}>
            <Pencil className="icon" />
            Sửa dự án
          </button>
          <button
            type="button"
            className="btn ghost pd-delete"
            style={{ color: 'var(--danger)' }}
            onClick={() => setDeleteOpen(true)}
          >
            <Trash2 className="icon" />
            Xóa
          </button>
          <Link className="btn primary pd-chat" to="/ceo">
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
            {t.label}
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

          <div className="split">
            <section className="card">
              <div className="between" style={{ marginBottom: 15 }}>
                <h2>Mục tiêu dự án</h2>
              </div>
              <p>{project.goal || 'Chưa cập nhật mô tả mục tiêu.'}</p>
              <div className="line" />
              <h3>Cột mốc triển khai</h3>
              <div className="listrow">
                <span className="avatar">01</span>
                <div className="grow">
                  <div className="strong small">Khởi tạo & Phân tích nghiệp vụ</div>
                  <div className="muted tiny">{formatDateVi(project.start_date)}</div>
                </div>
                <span className="badge green">Hoàn thành</span>
              </div>
              <div className="listrow">
                <span className="avatar">02</span>
                <div className="grow">
                  <div className="strong small">Thực thi & Kiểm thử tích hợp</div>
                  <div className="muted tiny">Đang chạy {project.tasks.length} phiếu</div>
                </div>
                <span className="badge blue">Đang xử lý</span>
              </div>
              <div className="listrow">
                <span className="avatar">03</span>
                <div className="grow">
                  <div className="strong small">Nghiệm thu & Phát hành</div>
                  <div className="muted tiny">{formatDateVi(project.due_date)}</div>
                </div>
                <span className="badge">Kế hoạch</span>
              </div>
            </section>

            <section className="card">
              <div className="between" style={{ marginBottom: 15 }}>
                <h2>Cập nhật từ AI CEO</h2>
              </div>
              {project.messages.length === 0 ? (
                <div className="empty">Chưa có trao đổi nào gắn với dự án này.</div>
              ) : (
                project.messages.slice(-4).map((m) => (
                  <div key={m.id} className="listrow">
                    <span className={`avatar ${m.sender === 'director' ? 'dark' : ''}`}>
                      {m.sender === 'director' ? 'GĐ' : 'AI'}
                    </span>
                    <div className="grow">
                      <div className="strong small">{m.content.slice(0, 90)}</div>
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
          <div className="between" style={{ marginBottom: 15 }}>
            <div>
              <h2>Công việc dự án</h2>
              <p className="muted small">Tổng cộng {project.tasks.length} phiếu giao việc</p>
            </div>
            <Link className="btn" to={`/tasks?projectId=${project.id}`}>
              <Columns3 className="icon" />
              Mở Kanban
            </Link>
          </div>
          {project.tasks.length === 0 ? (
            <div className="empty">Chưa có công việc nào trong dự án này.</div>
          ) : (
            project.tasks.map((t) => {
              const st = TASK_STATUS_META[t.status];
              return (
                <div key={t.id} className="listrow">
                  <AiAvatar name={t.assignee?.name || 'AI'} size={34} />
                  <div className="grow">
                    <Link className="strong small blue" to={`/tasks?task=${t.code}`}>
                      {t.title}
                    </Link>
                    <div className="muted tiny">
                      {t.code} · {t.assignee?.name || 'Chưa phân công'} · Hạn {formatDateVi(t.due_date)}
                    </div>
                  </div>
                  <span className={`badge ${st.badge}`}>{st.label}</span>
                </div>
              );
            })
          )}
        </section>
      )}

      {tab === 'people' && (
        <section className="card">
          <div className="between" style={{ marginBottom: 15 }}>
            <div>
              <h2>Nhân sự dự án</h2>
              <p className="muted small">Điều phối bởi AI CEO</p>
            </div>
            <Link className="btn" to="/people">
              <Users className="icon" />
              Sơ đồ tổ chức
            </Link>
          </div>
          {project.agents.length === 0 ? (
            <div className="empty">Chưa có nhân sự AI được gán phiếu trong dự án này.</div>
          ) : (
            project.agents.map((a) => (
              <div key={a.id} className="listrow">
                <AiAvatar name={a.name} size={36} status={a.status} />
                <div className="grow">
                  <Link className="strong small blue" to={`/people/${a.id}`}>
                    {a.name}
                  </Link>
                  <div className="muted tiny">{a.role}</div>
                </div>
                <span className={`badge ${a.status === 'active' ? 'green' : 'yellow'}`}>
                  {a.status === 'active' ? 'Hoạt động' : 'Tạm dừng'}
                </span>
              </div>
            ))
          )}
        </section>
      )}

      {tab === 'docs' && (
        <section className="card">
          <div className="between" style={{ marginBottom: 15 }}>
            <h2>Tài liệu dự án</h2>
          </div>
          {project.documents.length === 0 ? (
            <div className="empty">Chưa có tệp kết quả hoặc tệp đính kèm nào.</div>
          ) : (
            project.documents.map((doc, idx) => (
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
            ))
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
    </div>
  );
}
