import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertCircle,
  ArrowRight,
  BarChart3,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  FolderKanban,
  Layers,
  Lock,
  MessageCircle,
  Paperclip,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Users,
  X,
  Zap,
} from 'lucide-react';
import { api } from '@/lib/api';
import {
  encodeComposerAutoValue,
  getAutoApproveBadge,
  parseAutoApproveScope,
  type AutoApproveScope,
} from '@/lib/autoApprove';
import { AiAvatar } from '@/components/AiAvatar';
import { DashboardHeroHead } from '@/components/DashboardHeroHead';
import { DecisionAssistantStage, type AssistantWorkSummary } from '@/components/DecisionAssistantStage';
import { AttachmentPreviewStrip } from '@/components/AttachmentPreviewStrip';
import { useAttachments } from '@/hooks/useAttachments';
import { useVoiceInput } from '@/hooks/useVoiceInput';
import { VoiceMicButton, voicePlaceholder } from '@/components/VoiceButtons';
import { MAX_ATTACHMENT_SIZE_BYTES } from '@/lib/attachments';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { APPROVAL_STATUS_META, normalizeVi } from '@/lib/utils';
import type { Approval, ApprovalStatus, Project, ReportSummary, Task, TaskTemplate } from '@/types';

const TPL_VAR_NAMES: Record<string, string> = {
  chu_de: 'Chủ đề',
  nganh_nghe: 'Ngành nghề',
  khu_vuc: 'Khu vực',
  so_luong: 'Số lượng',
  tai_khoan_zalo: 'Tài khoản Zalo',
  ten_nhom: 'Tên nhóm Zalo',
  doi_tuong: 'Đối tượng',
  noi_dung: 'Nội dung',
  nen_tang: 'Nền tảng',
  lich_chay: 'Lịch chạy',
  han_chot: 'Hạn chót',
};

function buildQuickTemplatePrompt(tpl: TaskTemplate): string {
  const vars = (tpl.required_vars || []).map((v) => {
    const label = TPL_VAR_NAMES[v] || v;
    const def =
      v === 'so_luong'
        ? tpl.code.includes('DOI_TAC')
          ? 'tất cả'
          : '3'
        : v === 'tai_khoan_zalo'
          ? 'Hải Socgo'
          : v === 'nen_tang'
            ? 'Facebook'
            : v === 'khu_vuc'
              ? 'Hà Nội'
              : v === 'lich_chay'
                ? 'T2, T4, T6 lúc 08:30'
                : '...';
    return `${label}: ${def}`;
  });
  return vars.length > 0 ? `Chạy mẫu ${tpl.code} — ${vars.join(' | ')}` : `Chạy mẫu ${tpl.code} — ${tpl.name}`;
}

const SUGGESTIONS = [
  {
    label: 'Tuyển tài xế',
    icon: Users,
    prompt: 'Lập kế hoạch tuyển 20 tài xế đối tác SocGO tại miền Bắc trong tháng 1/2027.',
  },
  {
    label: 'Tổng hợp tiến độ',
    icon: BarChart3,
    prompt: 'Tổng hợp tiến độ các dự án đang chạy và các việc cần tôi quyết định.',
  },
  {
    label: 'Lập kế hoạch mới',
    icon: Sparkles,
    prompt: 'Đề xuất kế hoạch tiếp cận đối tác vận tải mới qua Kênh Zalo.',
  },
];

export function DashboardPage() {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const quickTextareaRef = useRef<HTMLTextAreaElement>(null);
  const sendingRef = useRef(false);

  const [summary, setSummary] = useState<ReportSummary | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [loading, setLoading] = useState(true);

  const [quickText, setQuickText] = useState('');
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [sending, setSending] = useState(false);
  const [templates, setTemplates] = useState<TaskTemplate[]>([]);
  const [tplPickerOpen, setTplPickerOpen] = useState(false);
  const [tplSearch, setTplSearch] = useState('');
  const [composerOptsOpen, setComposerOptsOpen] = useState(false);

  useEffect(() => {
    api
      .listTemplates(true)
      .then((list) => setTemplates(list || []))
      .catch(() => {});
  }, []);
  const [autoApproveEnabled, setAutoApproveEnabled] = useState(true);
  const [autoApproveDelay, setAutoApproveDelay] = useState(0);
  const [autoApproveScope, setAutoApproveScope] = useState<AutoApproveScope>('all');
  const [savingAutoApprove, setSavingAutoApprove] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const attachments = useAttachments({
    maxCount: 10,
    maxSizeBytes: MAX_ATTACHMENT_SIZE_BYTES,
    mode: 'general',
    onError: showToast,
  });

  // V2 Decision Drawer state
  const [selectedDecision, setSelectedDecision] = useState<Approval | null>(null);
  const [decisionNote, setDecisionNote] = useState('');
  const [deciding, setDeciding] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const [sumRes, projRes, appRes, taskRes, settingsRes] = await Promise.all([
        api.summary(),
        api.listProjects(),
        api.listApprovals('pending'),
        api.listTasks().catch(() => []),
        api.getSettings().catch(() => null),
      ]);
      setSummary(sumRes);
      setProjects(projRes);
      setApprovals(appRes);
      setTasks(taskRes);
      if (settingsRes?.settings) {
        setAutoApproveEnabled(settingsRes.settings.auto_approve_all !== false);
        setAutoApproveDelay(
          Math.max(0, Math.floor(Number(settingsRes.settings.auto_approve_delay_minutes ?? 0) || 0))
        );
        setAutoApproveScope(parseAutoApproveScope(settingsRes.settings.auto_approve_scope));
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải dữ liệu tổng quan.');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useRealtime(
    ['projects', 'tasks', 'approvals', 'agents', 'workers', 'settings', 'zalo_accounts', 'zalo_campaigns'],
    loadData
  );

  useEffect(() => {
    if (!autoApproveEnabled || autoApproveDelay <= 0 || approvals.length === 0) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [autoApproveEnabled, autoApproveDelay, approvals.length]);

  useEffect(() => {
    if (!autoApproveEnabled || approvals.length === 0) return;
    const hasOverdue = approvals.some((a) => {
      if (autoApproveScope === 'yellow_only' && a.level === 'red') return false;
      const delayMs = autoApproveDelay > 0 ? autoApproveDelay * 60_000 : 3_000;
      return Date.now() - new Date(a.created_at).getTime() >= delayMs;
    });
    if (!hasOverdue) return;
    const id = window.setInterval(() => {
      void loadData();
    }, 5000);
    return () => window.clearInterval(id);
  }, [autoApproveEnabled, autoApproveDelay, autoApproveScope, approvals, loadData, nowMs]);

  const voice = useVoiceInput({
    getText: () => quickTextareaRef.current?.value ?? '',
    setText: (v) => setQuickText(v),
    onError: (msg) => showToast(msg),
  });
  const voiceStop = voice.stop;

  const submitQuickAssign = useCallback(async () => {
    if (sendingRef.current) return;
    const raw = quickTextareaRef.current?.value ?? quickText;
    const content = raw.trim();
    const pendingFiles = attachments.files;
    if (!content && pendingFiles.length === 0) {
      quickTextareaRef.current?.focus();
      showToast('Nhập yêu cầu hoặc đính kèm tệp trước khi giao việc cho AI CEO.');
      return;
    }
    sendingRef.current = true;
    setSending(true);
    voiceStop();
    try {
      let attachmentNames: string[] = [];
      if (pendingFiles.length > 0) {
        const uploaded = await api.uploadFiles(pendingFiles);
        attachmentNames = uploaded.map((u) => u.name);
      }
      await api.sendCeoMessage({
        content: content || `[Đính kèm ${pendingFiles.length} tệp]`,
        projectId: selectedProjectId || null,
        attachments: attachmentNames,
      });
      setQuickText('');
      if (quickTextareaRef.current) quickTextareaRef.current.value = '';
      attachments.clearAttachments();
      showToast('Đã gửi yêu cầu giao việc tới AI CEO.');
      navigate(selectedProjectId ? `/ceo?projectId=${encodeURIComponent(selectedProjectId)}` : '/ceo');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gửi tin thất bại.');
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }, [quickText, attachments, selectedProjectId, navigate, showToast, voiceStop]);

  const handleToggleAutoApprove = async () => {
    if (savingAutoApprove) return;
    const next = !autoApproveEnabled;
    setAutoApproveEnabled(next);
    setSavingAutoApprove(true);
    try {
      const res = await api.updateSettings({ auto_approve_all: next });
      const enabled = res.settings.auto_approve_all !== false;
      const delay = Math.max(0, Math.floor(Number(res.settings.auto_approve_delay_minutes ?? 0) || 0));
      setAutoApproveEnabled(enabled);
      setAutoApproveDelay(delay);
      setAutoApproveScope(parseAutoApproveScope(res.settings.auto_approve_scope));
      showToast(
        enabled
          ? res.settings.auto_approve_scope === 'full'
            ? 'Đã bật Tự duyệt toàn bộ: giao việc là chạy ngay, không hỏi duyệt lại.'
            : delay > 0
            ? `Đã bật Tự duyệt (tự động duyệt sau ${delay >= 60 && delay % 60 === 0 ? `${delay / 60} giờ` : `${delay} phút`} nếu chưa trả lời).`
            : 'Đã bật Tự duyệt ngay (không cần vào mục Phê duyệt).'
          : 'Đã tắt Tự duyệt: các yêu cầu sẽ chờ anh duyệt trong mục Phê duyệt.'
      );
    } catch (err) {
      setAutoApproveEnabled(!next);
      showToast(err instanceof Error ? err.message : 'Không thể cập nhật chế độ Tự duyệt.');
    } finally {
      setSavingAutoApprove(false);
    }
  };

  const handleChangeComposerAutoMode = async (rawValue: string) => {
    if (savingAutoApprove) return;
    const prevDelay = autoApproveDelay;
    const prevScope = autoApproveScope;

    if (rawValue === 'full') {
      setAutoApproveEnabled(true);
      setAutoApproveScope('full');
      setAutoApproveDelay(0);
      setSavingAutoApprove(true);
      try {
        await api.updateSettings({
          auto_approve_all: true,
          auto_approve_scope: 'full',
          auto_approve_delay_minutes: 0,
        });
        showToast('Đã bật Tự duyệt toàn bộ: công việc được giao sẽ chạy thẳng, không hỏi duyệt lại lần nào nữa.');
      } catch (err) {
        setAutoApproveScope(prevScope);
        setAutoApproveDelay(prevDelay);
        showToast(err instanceof Error ? err.message : 'Không thể bật Tự duyệt toàn bộ.');
      } finally {
        setSavingAutoApprove(false);
      }
      return;
    }

    const clamped = Math.max(0, Math.min(10080, Math.floor(Number(rawValue)) || 0));
    const nextScope: AutoApproveScope = prevScope === 'yellow_only' ? 'yellow_only' : 'all';
    setAutoApproveDelay(clamped);
    setAutoApproveScope(nextScope);
    setSavingAutoApprove(true);
    try {
      await api.updateSettings({
        auto_approve_all: true,
        auto_approve_scope: nextScope,
        auto_approve_delay_minutes: clamped,
      });
      setAutoApproveEnabled(true);
      showToast(
        clamped > 0
          ? `Đã cài Tự duyệt sau ${clamped >= 60 && clamped % 60 === 0 ? `${clamped / 60} giờ` : `${clamped} phút`} nếu anh chưa phản hồi.`
          : 'Đã cài Tự duyệt ngay (0 phút).'
      );
    } catch (err) {
      setAutoApproveDelay(prevDelay);
      setAutoApproveScope(prevScope);
      showToast(err instanceof Error ? err.message : 'Không thể cập nhật thời gian Tự duyệt.');
    } finally {
      setSavingAutoApprove(false);
    }
  };

  const handleDecision = async (status: Exclude<ApprovalStatus, 'pending'>) => {
    if (!selectedDecision) return;
    const trimmed = decisionNote.trim();
    if ((status === 'changes_requested' || status === 'rejected') && !trimmed) {
      showToast('Vui lòng nhập ghi chú khi Yêu cầu làm lại hoặc Từ chối.');
      return;
    }
    setDeciding(true);
    try {
      await api.decideApproval(selectedDecision.id, status, trimmed);
      showToast(`Đã ${APPROVAL_STATUS_META[status].label.toLowerCase()} "${selectedDecision.title}".`);
      setSelectedDecision(null);
      setDecisionNote('');
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể xử lý quyết định.');
    } finally {
      setDeciding(false);
    }
  };

  const kpis = summary?.kpis;
  const activeProject = projects.find((p) => p.status === 'active') || projects[0] || null;
  const projectTasks = activeProject
    ? tasks.filter((t) => t.project_id === activeProject.id)
    : tasks;
  const completedCount = projectTasks.filter((t) => t.status === 'COMPLETED').length;
  const runningCount = projectTasks.filter((t) =>
    ['IN_PROGRESS', 'REVIEWING', 'REWORK'].includes(t.status)
  ).length;
  const queuedCount = projectTasks.filter((t) =>
    ['NEW', 'PLANNING', 'PENDING_APPROVAL', 'QUEUED', 'BLOCKED'].includes(t.status)
  ).length;
  const planTotal = projectTasks.length;
  const planPct = planTotal > 0 ? Math.round((completedCount / planTotal) * 100) : activeProject?.progress ?? 0;

  return (
    <>
      {/* Page Head V2 — Thời tiết & Bối cảnh ngày đặc biệt */}
      <DashboardHeroHead />

      {/* 2-Column Asymmetric Grid V2 (60/40 desktop, prioritized 1-col mobile) */}
      <div className="v2-dashboard-grid m-bleed">
        {/* PRIMARY COLUMN */}
        <div className="v2-primary-col">
          {/* 1. Giao việc cho AI CEO */}
          <section className="card v2-ceo-card" aria-labelledby="ceo-title">
            <div className="between v2-ceo-head">
              <div className="row">
                <AiAvatar name="AI CEO" size={40} status="active" rounded="squircle" />
                <div>
                  <h2 id="ceo-title">Giao việc cho AI CEO</h2>
                  <div className="small" style={{ color: 'var(--success)' }}>
                    <span className="v2-dot" style={{ width: 6, height: 6, marginRight: 6 }} />
                    Sẵn sàng
                  </div>
                </div>
              </div>
              <Link className="link-btn" to="/ceo">
                Phòng họp <ChevronRight className="icon" style={{ width: 15, height: 15 }} />
              </Link>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submitQuickAssign();
              }}
              noValidate
            >
              <div className="v2-composer" onPaste={attachments.handlePaste}>
                <AttachmentPreviewStrip
                  items={attachments.items}
                  error={attachments.error}
                  onRemove={attachments.removeAttachment}
                  onClearError={attachments.clearError}
                  compact
                />
                <div className="voice-field">
                <textarea
                  ref={quickTextareaRef}
                  aria-label="Yêu cầu giao cho AI CEO"
                  placeholder={voicePlaceholder(
                    voice.state,
                    'Nhập yêu cầu cho AI CEO… (Enter gửi, Ctrl+V dán ảnh)'
                  )}
                  value={quickText}
                  onChange={(e) => setQuickText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void submitQuickAssign();
                    }
                  }}
                />
                {voice.supported && (
                  <VoiceMicButton state={voice.state} onToggle={voice.toggle} disabled={sending} />
                )}
                </div>
                <div className="v2-composer-footer">
                  <div className="v2-composer-tools">
                    <label
                      className="btn ghost sm v2-composer-icon-btn v2-composer-attach"
                      style={{ cursor: 'pointer' }}
                      title="Đính kèm tệp hoặc dán ảnh (Ctrl+V)"
                      aria-label="Đính kèm tệp hoặc dán ảnh"
                    >
                      <Paperclip className="icon" style={{ width: 16, height: 16 }} />
                      <input
                        type="file"
                        multiple
                        hidden
                        onChange={(e) => {
                          attachments.addFiles(e.target.files, 'picker');
                          e.target.value = '';
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      className={`btn ghost sm v2-composer-icon-btn v2-composer-tpl-btn ${tplPickerOpen ? 'is-active' : ''}`}
                      title="Chọn nhanh Mẫu việc chuẩn cho AI CEO"
                      aria-label="Chọn mẫu việc"
                      onClick={() => setTplPickerOpen(true)}
                    >
                      <Layers className="icon" style={{ width: 16, height: 16 }} />
                    </button>
                    {(() => {
                      const activeProject = selectedProjectId
                        ? projects.find((p) => p.id === selectedProjectId)
                        : null;
                      const autoLabel = !autoApproveEnabled
                        ? 'Tùy chọn'
                        : autoApproveScope === 'full'
                          ? 'Toàn bộ'
                          : autoApproveDelay === 0
                            ? 'Ngay'
                            : autoApproveDelay >= 60
                              ? `${Math.round(autoApproveDelay / 60)}g`
                              : `${autoApproveDelay}p`;
                      const optsTitle = activeProject
                        ? `Dự án: ${activeProject.name} · Tự duyệt: ${autoApproveEnabled ? autoLabel : 'Tắt'}`
                        : `Tất cả dự án · Tự duyệt: ${autoApproveEnabled ? autoLabel : 'Tắt'}`;
                      return (
                        <button
                          type="button"
                          className={`v2-composer-opts-btn ${autoApproveEnabled ? 'is-on' : ''} ${
                            autoApproveEnabled && autoApproveScope === 'full' ? 'is-full' : ''
                          } ${activeProject ? 'has-project' : ''}`}
                          title={optsTitle}
                          aria-label="Tùy chọn dự án và tự duyệt"
                          onClick={() => setComposerOptsOpen(true)}
                        >
                          {autoApproveEnabled ? (
                            <ShieldCheck className="v2-opts-ico" style={{ width: 14, height: 14 }} />
                          ) : (
                            <SlidersHorizontal className="v2-opts-ico" style={{ width: 14, height: 14 }} />
                          )}
                          <span className="v2-opts-label">
                            {activeProject ? activeProject.name : autoLabel}
                          </span>
                          {activeProject && autoApproveEnabled && (
                            <span className="v2-opts-dot" aria-hidden="true" />
                          )}
                          <ChevronDown className="v2-opts-caret" style={{ width: 13, height: 13 }} />
                        </button>
                      );
                    })()}
                  </div>

                  <button className="btn primary v2-composer-submit" type="submit" disabled={sending}>
                    <span>{sending ? 'Đang gửi...' : 'Giao việc'}</span>
                    <ArrowRight className="icon" style={{ width: 15, height: 15 }} />
                  </button>
                </div>
              </div>
            </form>

            <div className="v2-suggestions">
              {SUGGESTIONS.map((s) => {
                const Icon = s.icon;
                return (
                  <button
                    key={s.label}
                    type="button"
                    className="v2-suggestion"
                    onClick={() => {
                      setQuickText(s.prompt);
                      quickTextareaRef.current?.focus();
                    }}
                  >
                    <Icon className="icon" style={{ width: 14, height: 14 }} />
                    {s.label}
                  </button>
                );
              })}
            </div>
          </section>

          {/* 2. Tiến độ kế hoạch (tổng hợp theo số dự án) */}
          <section className="card v2-plan-card">
            <div className="between" style={{ marginBottom: 16 }}>
              <h2>Tiến độ kế hoạch</h2>
              <Link className="link-btn" to="/projects">
                Tất cả dự án <ChevronRight className="icon" style={{ width: 15, height: 15 }} />
              </Link>
            </div>

            {projects.length > 0 ? (() => {
              const totalProjects = projects.length;
              const doneProjects = projects.filter((p) => p.status === 'done').length;
              const runningProjects = projects.filter((p) => p.status === 'active').length;
              const pausedProjects = projects.filter((p) => p.status === 'paused').length;
              const projectsPct = totalProjects > 0 ? Math.round((doneProjects / totalProjects) * 100) : 0;

              return (
                <>
                  <div className="between" style={{ alignItems: 'flex-start', marginBottom: 14 }}>
                    <Link
                      to="/projects"
                      className="row"
                      title="Xem toàn bộ danh sách dự án"
                      style={{
                        alignItems: 'flex-start',
                        textDecoration: 'none',
                        color: 'inherit',
                        cursor: 'pointer',
                        minWidth: 0,
                        flex: 1,
                      }}
                    >
                      <span className="avatar gray">
                        <FolderKanban className="icon" />
                      </span>
                      <div style={{ minWidth: 0 }}>
                        <h3 style={{ fontSize: 16 }}>Tổng quan {totalProjects} dự án</h3>
                        <p className="tiny muted" style={{ marginTop: 4 }}>
                          {runningProjects > 0
                            ? `${runningProjects} dự án đang triển khai · ${doneProjects} đã hoàn thành`
                            : `Toàn bộ ${doneProjects} dự án đã hoàn thành`}
                        </p>
                      </div>
                    </Link>
                    <span className={`badge ${runningProjects > 0 ? 'blue' : 'green'}`}>
                      {runningProjects > 0 ? 'Đang chạy' : 'Hoàn thành'}
                    </span>
                  </div>

                  <div className="stack" style={{ gap: 8, margin: '14px 0 18px' }}>
                    <div className="between">
                      <span className="small muted">
                        {doneProjects} / {totalProjects} dự án hoàn thành
                      </span>
                      <span className="strong">{projectsPct}%</span>
                    </div>
                    <div
                      className="progress"
                      role="progressbar"
                      aria-valuenow={projectsPct}
                      aria-valuemin={0}
                      aria-valuemax={100}
                    >
                      <span style={{ width: `${projectsPct}%` }} />
                    </div>
                  </div>

                  <div>
                    <div className="v2-phase done">
                      <span className="v2-phase-icon">
                        <Check className="icon" style={{ width: 15, height: 15 }} />
                      </span>
                      <div className="grow">
                        <div className="strong">Dự án đã hoàn thành</div>
                        <div className="tiny muted">{doneProjects} dự án đạt 100%</div>
                      </div>
                      <span className="small" style={{ color: 'var(--success)' }}>
                        Hoàn thành
                      </span>
                    </div>

                    <div className="v2-phase running">
                      <span className="v2-phase-icon">
                        <Activity className="icon" style={{ width: 15, height: 15 }} />
                      </span>
                      <div className="grow">
                        <div className="strong">Dự án đang triển khai</div>
                        <div className="tiny muted">{runningProjects} dự án đang chạy</div>
                      </div>
                      <span className="small" style={{ color: 'var(--primary-text)' }}>
                        Đang chạy
                      </span>
                    </div>

                    <div className="v2-phase">
                      <span className="v2-phase-icon">
                        <Clock className="icon" style={{ width: 15, height: 15 }} />
                      </span>
                      <div className="grow">
                        <div className="strong">Dự án tạm dừng</div>
                        <div className="tiny muted">{pausedProjects} dự án tạm dừng</div>
                      </div>
                      <span className="small muted">Tạm dừng</span>
                    </div>
                  </div>

                  <div className="row wrap" style={{ marginTop: 16 }}>
                    <Link className="btn" to="/projects">
                      Xem tất cả dự án <ArrowRight className="icon" style={{ width: 15, height: 15 }} />
                    </Link>
                    <Link className="btn ghost" to="/tasks">
                      Mở bảng công việc
                    </Link>
                  </div>
                </>
              );
            })() : (
              <div className="empty">Chưa có dự án nào được tạo.</div>
            )}
          </section>
        </div>

        {/* SECONDARY COLUMN */}
        <div className="v2-secondary-col">
          {/* 3. Cần anh quyết định */}
          <section className="card v2-decision-card" id="decisions">
            <div className="between" style={{ marginBottom: 14 }}>
              <div>
                <h2>
                  Cần anh quyết định{' '}
                  <span className="small" style={{ color: 'var(--danger)', marginLeft: 4 }}>
                    {approvals.length}
                  </span>
                </h2>
                <p className="tiny muted" style={{ marginTop: 3 }}>
                  AI CEO đang chờ phê duyệt.
                </p>
              </div>
              <Link className="link-btn" to="/approvals">
                Tất cả <ChevronRight className="icon" style={{ width: 14, height: 14 }} />
              </Link>
            </div>

            <DecisionAssistantStage
              compact={approvals.length > 0}
              summary={(() => {
                const now = new Date();
                const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
                  now.getDate()
                ).padStart(2, '0')}`;
                const toLocalDateKey = (iso?: string | null) => {
                  if (!iso) return '';
                  const d = new Date(iso);
                  if (Number.isNaN(d.getTime())) return '';
                  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
                    d.getDate()
                  ).padStart(2, '0')}`;
                };
                const todayProjects = projects.filter((p) => toLocalDateKey(p.created_at) === todayKey);
                const runningProjects = projects.filter((p) => p.status === 'active');
                const doneTodayProjects = todayProjects.filter((p) => p.status === 'done');
                const out: AssistantWorkSummary = {
                  runningProjectsCount: runningProjects.length,
                  todayProjectsCount: todayProjects.length,
                  doneTodayProjectsCount: doneTodayProjects.length,
                  pendingApprovalsCount: approvals.length,
                  latestRunningProjectName: runningProjects[0]?.name || '',
                };
                return out;
              })()}
              onAssignNewTask={() => {
                const el = quickTextareaRef.current;
                if (el) {
                  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  setTimeout(() => el.focus(), 220);
                } else {
                  navigate('/ceo');
                }
              }}
            />

            {approvals.length > 0 && (
              <div>
                {approvals.slice(0, 4).map((item) => {
                  const isRed = item.level === 'red';
                  const badge = getAutoApproveBadge({
                    status: item.status,
                    level: item.level,
                    enabled: autoApproveEnabled,
                    delayMinutes: autoApproveDelay,
                    scope: autoApproveScope,
                    createdAt: item.created_at,
                    nowMs,
                  });
                  return (
                    <article key={item.id} className="v2-decision-item">
                      <div className="row" style={{ alignItems: 'flex-start' }}>
                        <span className={`v2-decision-icon ${isRed ? '' : 'amber'}`}>
                          {isRed ? <ShieldCheck className="icon" /> : <AlertCircle className="icon" />}
                        </span>
                        <div className="grow">
                          <h3>{item.title}</h3>
                          <div className="row wrap" style={{ gap: 6, marginTop: 4 }}>
                            <span className="tiny muted">
                              Mức {isRed ? 'đỏ' : 'vàng'} · {item.project?.name || 'SocGO'}
                            </span>
                            {badge && (
                              <span className={`ap-auto-chip is-${badge.kind}`} title={badge.title}>
                                {badge.kind === 'locked' ? (
                                  <Lock style={{ width: 10, height: 10 }} />
                                ) : badge.kind === 'instant' ? (
                                  <Zap style={{ width: 10, height: 10 }} />
                                ) : (
                                  <Clock style={{ width: 10, height: 10 }} />
                                )}
                                {badge.text}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() => {
                          setSelectedDecision(item);
                          setDecisionNote('');
                        }}
                      >
                        Xem và quyết định <ArrowRight className="icon" style={{ width: 14, height: 14 }} />
                      </button>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          {/* 4. Hoạt động hôm nay (compact 2x2 hairline grid) */}
          <section className="card v2-stats-card">
            <div className="between" style={{ marginBottom: 8 }}>
              <h2>Hoạt động hôm nay</h2>
              <Link className="link-btn" to="/reports">
                Báo cáo <ChevronRight className="icon" style={{ width: 14, height: 14 }} />
              </Link>
            </div>
            <div className="v2-stats-grid">
              <Link to="/projects?status=active" className="v2-stat-cell v2-stat-link" title="Xem các dự án đang chạy">
                <div className="between">
                  <div className="v2-stat-num">{loading ? '—' : kpis?.active_projects ?? 0}</div>
                  <FolderKanban className="icon muted" style={{ width: 16, height: 16 }} />
                </div>
                <div className="tiny muted" style={{ marginTop: 4 }}>
                  Dự án đang chạy
                </div>
              </Link>
              <Link to="/people" className="v2-stat-cell v2-stat-link" title="Xem danh sách nhân sự AI">
                <div className="between">
                  <div className="v2-stat-num">{loading ? '—' : kpis?.total_agents ?? 0}</div>
                  <Users className="icon muted" style={{ width: 16, height: 16 }} />
                </div>
                <div className="tiny muted" style={{ marginTop: 4 }}>
                  Nhân sự AI
                </div>
              </Link>
              <Link to="/tasks?focus=doing" className="v2-stat-cell v2-stat-link" title="Xem các công việc đang xử lý">
                <div className="between">
                  <div className="v2-stat-num">{loading ? '—' : kpis?.in_progress_tasks ?? 0}</div>
                  <Activity className="icon muted" style={{ width: 16, height: 16 }} />
                </div>
                <div className="tiny muted" style={{ marginTop: 4 }}>
                  Việc đang xử lý
                </div>
              </Link>
              <Link to="/tasks?focus=done" className="v2-stat-cell v2-stat-link" title="Xem các công việc đã hoàn thành">
                <div className="between">
                  <div className="v2-stat-num">{loading ? '—' : kpis?.completed_tasks ?? 0}</div>
                  <Check className="icon muted" style={{ width: 16, height: 16 }} />
                </div>
                <div className="tiny muted" style={{ marginTop: 4 }}>
                  Việc hoàn thành
                </div>
              </Link>
            </div>

            {summary?.zalo && (
              <div
                className="between"
                style={{
                  marginTop: 12,
                  paddingTop: 12,
                  borderTop: '1px solid var(--border)',
                }}
              >
                <div className="row" style={{ gap: 8 }}>
                  <MessageCircle className="icon" style={{ width: 16, height: 16, color: 'var(--primary-text)' }} />
                  <span className="small">
                    <b>Kênh Zalo:</b> {summary.zalo.online_accounts} online · {summary.zalo.sent_today} gửi hôm nay
                  </span>
                </div>
                <Link className="link-btn" to="/zalo">
                  Mở <ChevronRight className="icon" style={{ width: 14, height: 14 }} />
                </Link>
              </div>
            )}
          </section>

          {/* 5. Đội ngũ AI */}
          <section className="card v2-team-card">
            <div className="between" style={{ marginBottom: 10 }}>
              <h2>Đội ngũ AI</h2>
              <Link className="link-btn" to="/people">
                Xem đội ngũ <ChevronRight className="icon" style={{ width: 14, height: 14 }} />
              </Link>
            </div>
            {(summary?.by_department || []).map((dept) => (
              <div key={dept.department_id} className="v2-team-row">
                <AiAvatar name={dept.name} size={34} rounded="squircle" />
                <div className="grow">
                  <h3>{dept.name}</h3>
                  <p className="tiny muted">{dept.agent_count} nhân sự</p>
                </div>
                <span className="small muted">{dept.active_count} việc</span>
              </div>
            ))}
          </section>
        </div>
      </div>

      {/* V2 Decision Slide-Over Drawer */}
      {selectedDecision && (
        <div
          className="v2-drawer-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelectedDecision(null);
          }}
        >
          <section className="v2-drawer" role="dialog" aria-modal="true">
            <div className="between">
              <h2>{selectedDecision.title}</h2>
              <button
                type="button"
                className="v2-icon-btn"
                aria-label="Đóng"
                onClick={() => setSelectedDecision(null)}
              >
                <X className="icon" />
              </button>
            </div>

            <div className="row wrap" style={{ gap: 8 }}>
              <span className={`badge ${selectedDecision.level === 'red' ? 'red' : 'amber'}`}>
                Mức {selectedDecision.level === 'red' ? 'đỏ · Phê duyệt bắt buộc' : 'vàng · Cần kiểm soát'}
              </span>
              {(() => {
                const badge = getAutoApproveBadge({
                  status: selectedDecision.status,
                  level: selectedDecision.level,
                  enabled: autoApproveEnabled,
                  delayMinutes: autoApproveDelay,
                  scope: autoApproveScope,
                  createdAt: selectedDecision.created_at,
                  nowMs,
                  showWhenDisabled: true,
                });
                if (!badge) return null;
                return (
                  <span className={`ap-auto-chip is-${badge.kind}`} title={badge.title}>
                    {badge.kind === 'locked' ? (
                      <Lock style={{ width: 11, height: 11 }} />
                    ) : badge.kind === 'instant' ? (
                      <Zap style={{ width: 11, height: 11 }} />
                    ) : (
                      <Clock style={{ width: 11, height: 11 }} />
                    )}
                    {badge.text}
                  </span>
                );
              })()}
            </div>

            <div className="v2-sample-box">
              <div className="eyebrow" style={{ marginBottom: 8 }}>
                Đề xuất từ AI CEO
              </div>
              <p className="small" style={{ whiteSpace: 'pre-wrap' }}>
                {selectedDecision.content || 'Không có mô tả chi tiết.'}
              </p>
            </div>

            <label className="small strong">
              Ý kiến Giám đốc (bắt buộc nếu Yêu cầu làm lại)
              <textarea
                className="field"
                rows={3}
                placeholder="Nhập ghi chú hoặc yêu cầu điều chỉnh..."
                value={decisionNote}
                onChange={(e) => setDecisionNote(e.target.value)}
              />
            </label>

            <div className="row wrap" style={{ justifyContent: 'flex-end', marginTop: 'auto' }}>
              <button
                type="button"
                className="btn"
                disabled={deciding}
                onClick={() => handleDecision('changes_requested')}
              >
                Yêu cầu làm lại
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={deciding}
                onClick={() => handleDecision('approved')}
              >
                {deciding ? 'Đang xử lý...' : 'Phê duyệt'}
              </button>
            </div>
          </section>
        </div>
      )}

      {/* Modal Chọn nhanh Mẫu việc gọi AI CEO */}
      <Dialog open={tplPickerOpen} onOpenChange={setTplPickerOpen}>
        <DialogContent
          title="Chọn Mẫu việc gọi AI CEO"
          description="Chọn 1 mẫu bên dưới để điền sẵn câu lệnh chuẩn vào ô giao việc."
          className="modalbox v2-modal ceo-tpl-modal"
        >
          <div className="ceo-tpl-modal-shell">
            <div className="cmem-search-box" style={{ flex: '0 0 auto' }}>
              <Search className="cmem-search-ico" aria-hidden="true" />
              <input
                type="text"
                className="field cmem-search-input"
                placeholder="Tìm mã hoặc tên mẫu (VD: ZALO, EMAIL, VIDEO)..."
                value={tplSearch}
                onChange={(e) => setTplSearch(e.target.value)}
              />
              {tplSearch && (
                <button
                  type="button"
                  className="cmem-search-clear"
                  aria-label="Xóa tìm kiếm"
                  onClick={() => setTplSearch('')}
                >
                  <X style={{ width: 13, height: 13 }} />
                </button>
              )}
            </div>

            <div className="ceo-tpl-grid">
              {templates
                .filter((tpl) => {
                  const q = normalizeVi(tplSearch).trim();
                  if (!q) return true;
                  return (
                    normalizeVi(tpl.code).includes(q) ||
                    normalizeVi(tpl.name).includes(q) ||
                    normalizeVi(tpl.description || '').includes(q)
                  );
                })
                .map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    className="ceo-tpl-card"
                    onClick={() => {
                      setQuickText(buildQuickTemplatePrompt(tpl));
                      setTplPickerOpen(false);
                      setTplSearch('');
                      window.requestAnimationFrame(() => quickTextareaRef.current?.focus());
                    }}
                  >
                    <div className="between" style={{ gap: 6, width: '100%' }}>
                      <code className="tpl-code-chip" style={{ fontSize: 11 }}>{tpl.code}</code>
                      <span className="tiny muted">~{tpl.estimated_minutes} phút</span>
                    </div>
                    <div className="ceo-tpl-card-name">{tpl.name}</div>
                    {tpl.description && <div className="ceo-tpl-card-desc">{tpl.description}</div>}
                  </button>
                ))}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Modal Tùy chọn giao việc (Dự án & Tự duyệt) */}
      <Dialog open={composerOptsOpen} onOpenChange={setComposerOptsOpen}>
        <DialogContent
          title="Tùy chọn giao việc"
          description="Chọn dự án liên quan và chế độ tự động duyệt cho AI CEO."
          className="modalbox v2-modal v2-composer-opts-modal"
        >
          <div className="stack" style={{ gap: 16, marginTop: 6 }}>
            <div className="stack" style={{ gap: 6 }}>
              <label htmlFor="v2-opts-project" className="small strong">
                Dự án áp dụng
              </label>
              <select
                id="v2-opts-project"
                className="field"
                value={selectedProjectId}
                onChange={(e) => setSelectedProjectId(e.target.value)}
              >
                <option value="">Tất cả dự án (tự tạo dự án mới nếu cần)</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="stack" style={{ gap: 8 }}>
              <div className="between" style={{ gap: 10 }}>
                <span className="small strong">Chế độ tự động duyệt</span>
                <button
                  type="button"
                  className={`v2-composer-approve-btn ${autoApproveEnabled ? 'is-on' : ''} ${
                    autoApproveEnabled && autoApproveScope === 'full' ? 'is-full' : ''
                  }`}
                  disabled={savingAutoApprove}
                  aria-pressed={autoApproveEnabled}
                  onClick={() => void handleToggleAutoApprove()}
                >
                  <ShieldCheck style={{ width: 14, height: 14 }} />
                  <span>{autoApproveEnabled ? 'Đang bật' : 'Đang tắt'}</span>
                </button>
              </div>
              {autoApproveEnabled && (
                <select
                  className="field"
                  aria-label="Chế độ hoặc thời gian chờ tự động duyệt"
                  value={encodeComposerAutoValue(autoApproveScope, autoApproveDelay)}
                  disabled={savingAutoApprove}
                  onChange={(e) => void handleChangeComposerAutoMode(e.target.value)}
                >
                  <option value="full">Toàn bộ (Không hỏi lại Giám đốc)</option>
                  <option value="0">Duyệt ngay lập tức</option>
                  <option value="5">Tự duyệt sau 5 phút</option>
                  <option value="15">Tự duyệt sau 15 phút</option>
                  <option value="30">Tự duyệt sau 30 phút</option>
                  <option value="60">Tự duyệt sau 1 giờ</option>
                  <option value="180">Tự duyệt sau 3 giờ</option>
                  <option value="360">Tự duyệt sau 6 giờ</option>
                  <option value="1440">Tự duyệt sau 24 giờ</option>
                  {autoApproveScope !== 'full' &&
                    ![0, 5, 15, 30, 60, 180, 360, 1440].includes(autoApproveDelay) && (
                      <option value={String(autoApproveDelay)}>Tự duyệt sau {autoApproveDelay} phút</option>
                    )}
                </select>
              )}
            </div>

            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 4 }}>
              <button type="button" className="btn primary" onClick={() => setComposerOptsOpen(false)}>
                Xong
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
