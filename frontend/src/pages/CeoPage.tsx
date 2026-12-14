import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Activity,
  ArrowRight,
  Brain,
  Building2,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  FileText,
  FolderKanban,
  History,
  Layers,
  Loader2,
  Lock,
  Menu,
  Paperclip,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  X,
  Zap,
} from 'lucide-react';
import { api } from '@/lib/api';
import { LiveQueueBar } from '@/components/LiveQueueBar';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { APPROVAL_STATUS_META, formatDateVi, formatTimeVi, normalizeVi } from '@/lib/utils';
import {
  encodeComposerAutoValue,
  getAutoApproveBadge,
  parseAutoApproveScope,
  type AutoApproveScope,
} from '@/lib/autoApprove';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { AiAvatar } from '@/components/AiAvatar';
import { CeoMemoryDialog } from '@/components/CeoMemoryDialog';
import { AttachmentPreviewStrip } from '@/components/AttachmentPreviewStrip';
import { useAttachments } from '@/hooks/useAttachments';
import { useVoiceInput } from '@/hooks/useVoiceInput';
import { SpeakButton, VoiceMicButton, voicePlaceholder } from '@/components/VoiceButtons';
import { MAX_ATTACHMENT_SIZE_BYTES } from '@/lib/attachments';
import { OutputMedia, findUploadRefs, isMediaRef } from '@/components/OutputMedia';
import type { CeoMessage, CeoMonitorLog, Project, TaskTemplate } from '@/types';

const STARTER_PROMPTS = [
  'Báo cáo tiến độ công việc hôm nay và các việc đang bị chặn.',
  'Lập kế hoạch triển khai mục tiêu tuần này cho các phòng ban.',
  'Đề xuất phương án tăng tốc thu hút tài xế mới trên Zalo & Facebook.',
];

const TPL_VAR_NAMES: Record<string, string> = {
  chu_de: 'Chủ đề',
  so_luong: 'Số lượng',
  nganh_nghe: 'Ngành nghề',
  khu_vuc: 'Khu vực',
  tai_khoan_zalo: 'Tài khoản Zalo',
  ten_nhom: 'Tên nhóm Zalo',
  nen_tang: 'Nền tảng MXH',
  doi_tuong: 'Đối tượng nhận',
  lich_chay: 'Lịch chạy',
  thoi_luong: 'Thời lượng (giây)',
};

function buildTemplateChatPrompt(tpl: TaskTemplate): string {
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
  return vars.length > 0
    ? `Chạy mẫu ${tpl.code} (${vars.join(', ')}), hạn hôm nay.`
    : `Chạy mẫu ${tpl.code}, hạn hôm nay.`;
}

function isLongOrSystemReport(content: string): boolean {
  const s = (content || '').trim();
  if (s.length > 420) return true;
  if (/^(KÍNH GỬI GIÁM ĐỐC|BÁO CÁO |⚠️ \*\*\[Giám sát CEO\]|📊 \*\*Báo cáo)/i.test(s) && s.length > 180) {
    return true;
  }
  return false;
}

export function CeoPage() {
  const { showToast } = useToast();
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const voiceStopRef = useRef<(() => void) | null>(null);
  const sendingRef = useRef(false);

  const [searchParams] = useSearchParams();
  const initialProjectId = searchParams.get('projectId') || '';
  const [messages, setMessages] = useState<CeoMessage[]>([]);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [totalMessages, setTotalMessages] = useState(0);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [chatFilter, setChatFilter] = useState<'all' | 'chat' | 'reports'>('all');
  const [chatSearch, setChatSearch] = useState('');
  const [expandedMsgIds, setExpandedMsgIds] = useState<Record<string, boolean>>({});
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [memoryCount, setMemoryCount] = useState<number>(0);
  const [templates, setTemplates] = useState<TaskTemplate[]>([]);
  const [tplPickerOpen, setTplPickerOpen] = useState(false);
  const [tplSearch, setTplSearch] = useState('');
  const [tplCat, setTplCat] = useState<string>('all');
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectQuery, setProjectQuery] = useState('');
  const [filterProjectId, setFilterProjectId] = useState<string>(initialProjectId);
  const [composeProjectId, setComposeProjectId] = useState<string>(initialProjectId);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [mobileListOpen, setMobileListOpen] = useState(false);
  const attachments = useAttachments({
    maxCount: 10,
    maxSizeBytes: MAX_ATTACHMENT_SIZE_BYTES,
    mode: 'general',
    onError: showToast,
  });

  // Modal điều chỉnh kế hoạch (yêu cầu ghi chú)
  const [reviseApprovalId, setReviseApprovalId] = useState<string | null>(null);
  const [reviseNote, setReviseNote] = useState('');
  const [deciding, setDeciding] = useState(false);

  // Nhật ký giám sát CEO (token-optimized)
  const [monitorOpen, setMonitorOpen] = useState(false);
  const [monitorLogs, setMonitorLogs] = useState<CeoMonitorLog[]>([]);
  const [monitorIntervalMin, setMonitorIntervalMin] = useState(15);
  const [checkingMonitor, setCheckingMonitor] = useState(false);

  // Tự duyệt nhanh ngay trên thanh soạn thảo AI CEO
  const [autoApproveEnabled, setAutoApproveEnabled] = useState(true);
  const [autoApproveDelay, setAutoApproveDelay] = useState(0);
  const [autoApproveScope, setAutoApproveScope] = useState<AutoApproveScope>('all');
  const [savingAutoApprove, setSavingAutoApprove] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const chatSearchInputRef = useRef<HTMLInputElement>(null);

  const loadData = useCallback(async (opts?: { reset?: boolean }) => {
    try {
      const [msgRes, projs, monRes, settingsRes, memRes] = await Promise.all([
        api.listCeoMessagesPaged({
          projectId: filterProjectId || undefined,
          limit: 25,
          q: chatSearch.trim() || undefined,
          filter: chatFilter,
        }),
        api.listProjects(),
        api.listCeoMonitorLogs(15).catch(() => ({ data: [], meta: { monitor_interval_minutes: 15, last_monitor_run_at: null, last_monitor_status: 'ok' } })),
        api.getSettings().catch(() => null),
        api.listCeoMemories().catch(() => null),
      ]);
      const latest = msgRes.data || [];
      setTotalMessages(msgRes.meta?.total ?? latest.length);

      if (opts?.reset) {
        setMessages(latest);
        setHasMoreMessages(Boolean(msgRes.meta?.has_more));
        setNextBefore(msgRes.meta?.next_before ?? null);
      } else {
        setMessages((prev) => {
          if (prev.length <= 25) {
            setHasMoreMessages(Boolean(msgRes.meta?.has_more));
            setNextBefore(msgRes.meta?.next_before ?? null);
            return latest;
          }
          // Giữ lại các tin cũ hơn đã tải, chỉ cập nhật & nối thêm tin mới nhất ở cuối
          const latestMap = new Map(latest.map((m) => [m.id, m]));
          const merged = prev.map((m) => latestMap.get(m.id) || m);
          const existingIds = new Set(merged.map((m) => m.id));
          for (const m of latest) {
            if (!existingIds.has(m.id)) merged.push(m);
          }
          return merged;
        });
      }

      setProjects(projs);
      setMonitorLogs(monRes.data || []);
      if (memRes?.data) {
        setMemoryCount(memRes.data.length);
      }
      if (monRes.meta?.monitor_interval_minutes) {
        setMonitorIntervalMin(monRes.meta.monitor_interval_minutes);
      }
      if (settingsRes?.settings) {
        setAutoApproveEnabled(settingsRes.settings.auto_approve_all !== false);
        setAutoApproveDelay(
          Math.max(0, Math.floor(Number(settingsRes.settings.auto_approve_delay_minutes ?? 0) || 0))
        );
        setAutoApproveScope(parseAutoApproveScope(settingsRes.settings.auto_approve_scope));
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải hội thoại AI CEO.');
    }
  }, [filterProjectId, chatSearch, chatFilter, showToast]);

  const handleLoadOlder = async () => {
    if (!nextBefore || loadingOlder) return;
    setLoadingOlder(true);
    const el = messagesContainerRef.current;
    const prevScrollHeight = el ? el.scrollHeight : 0;
    const prevScrollTop = el ? el.scrollTop : 0;
    try {
      const res = await api.listCeoMessagesPaged({
        projectId: filterProjectId || undefined,
        limit: 25,
        before: nextBefore,
        q: chatSearch.trim() || undefined,
        filter: chatFilter,
      });
      const older = res.data || [];
      setHasMoreMessages(Boolean(res.meta?.has_more));
      setNextBefore(res.meta?.next_before ?? null);
      if (older.length > 0) {
        setMessages((prev) => {
          const existing = new Set(prev.map((m) => m.id));
          const uniqueOlder = older.filter((m) => !existing.has(m.id));
          return [...uniqueOlder, ...prev];
        });
        window.requestAnimationFrame(() => {
          if (el) {
            el.scrollTop = prevScrollTop + (el.scrollHeight - prevScrollHeight);
          }
        });
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không tải thêm được tin nhắn cũ.');
    } finally {
      setLoadingOlder(false);
    }
  };

  useEffect(() => {
    void loadData({ reset: true });
  }, [loadData]);

  useEffect(() => {
    api
      .listTemplates(true)
      .then((list) => setTemplates(list || []))
      .catch(() => {});
  }, []);

  useRealtime(['ceo_messages', 'approvals', 'ceo_monitor_logs', 'projects', 'tasks', 'settings'], loadData);

  // Đồng bộ tự động dự phòng (2s khi đang chờ CEO trả lời, 6s khi mở tab) để luôn realtime ngay cả khi SSE vừa nối lại
  const waitingForCeoReply = useMemo(() => {
    const last = messages[messages.length - 1];
    if (!last || last.sender !== 'director') return false;
    return last.status === 'new' || last.status === 'read';
  }, [messages]);

  useEffect(() => {
    const intervalMs = waitingForCeoReply ? 2000 : 6000;
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadData();
      }
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [waitingForCeoReply, loadData]);

  const pendingPlanEntries = useMemo(
    () =>
      messages.filter(
        (m) => m.plan_data && m.approval_id && (m.approval?.status || 'pending') === 'pending'
      ),
    [messages]
  );

  useEffect(() => {
    if (!autoApproveEnabled || autoApproveDelay <= 0 || pendingPlanEntries.length === 0) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [autoApproveEnabled, autoApproveDelay, pendingPlanEntries.length]);

  useEffect(() => {
    if (!autoApproveEnabled || pendingPlanEntries.length === 0) return;
    const hasOverdue = pendingPlanEntries.some((m) => {
      const level = m.approval?.level || m.plan_data?.level || 'yellow';
      if (autoApproveScope === 'yellow_only' && level === 'red') return false;
      const createdAt = m.approval?.created_at || m.created_at;
      const delayMs = autoApproveDelay > 0 ? autoApproveDelay * 60_000 : 3_000;
      return Date.now() - new Date(createdAt).getTime() >= delayMs;
    });
    if (!hasOverdue) return;
    const id = window.setInterval(() => {
      void loadData();
    }, 5000);
    return () => window.clearInterval(id);
  }, [autoApproveEnabled, autoApproveDelay, autoApproveScope, pendingPlanEntries, loadData, nowMs]);

  const soonestPlanCountdown = useMemo(() => {
    if (!autoApproveEnabled || autoApproveDelay <= 0 || pendingPlanEntries.length === 0) return null;
    let best: ReturnType<typeof getAutoApproveBadge> = null;
    for (const m of pendingPlanEntries) {
      const level = m.approval?.level || m.plan_data?.level || 'yellow';
      const badge = getAutoApproveBadge({
        status: 'pending',
        level,
        enabled: autoApproveEnabled,
        delayMinutes: autoApproveDelay,
        scope: autoApproveScope,
        createdAt: m.approval?.created_at || m.created_at,
        nowMs,
      });
      if (badge?.kind === 'countdown' && badge.remainingMs !== null) {
        if (!best || (best.remainingMs !== null && badge.remainingMs < best.remainingMs)) {
          best = badge;
        }
      }
    }
    return best;
  }, [autoApproveEnabled, autoApproveDelay, autoApproveScope, pendingPlanEntries, nowMs]);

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

  const filteredProjects = useMemo(() => {
    const q = normalizeVi(projectQuery.trim());
    if (!q) return projects;
    return projects.filter(
      (p) =>
        normalizeVi(p.name).includes(q) ||
        normalizeVi(p.code || '').includes(q) ||
        normalizeVi(p.goal || '').includes(q)
    );
  }, [projects, projectQuery]);

  const groupedProjectsByDay = useMemo(() => {
    const toDayKey = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const now = new Date();
    const todayKey = toDayKey(now);
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    const yesterdayKey = toDayKey(yesterday);

    const map = new Map<string, { dayKey: string; label: string; items: Project[] }>();
    filteredProjects.forEach((p) => {
      const d = p.created_at ? new Date(p.created_at) : null;
      const valid = d && !Number.isNaN(d.getTime());
      const dayKey = valid ? toDayKey(d) : '0000-00-00';
      const dateStr = valid ? formatDateVi(p.created_at) : 'Khác';
      const label =
        dayKey === todayKey
          ? `Hôm nay · ${dateStr}`
          : dayKey === yesterdayKey
            ? `Hôm qua · ${dateStr}`
            : dateStr;
      let group = map.get(dayKey);
      if (!group) {
        group = { dayKey, label, items: [] };
        map.set(dayKey, group);
      }
      group.items.push(p);
    });

    const groups = Array.from(map.values()).sort((a, b) => b.dayKey.localeCompare(a.dayKey));
    groups.forEach((g) => {
      g.items.sort((a, b) => {
        const aDone = a.status === 'done' || (a.progress ?? 0) >= 100 ? 1 : 0;
        const bDone = b.status === 'done' || (b.progress ?? 0) >= 100 ? 1 : 0;
        if (aDone !== bDone) return aDone - bDone; // Chưa hoàn thành lên đầu tiên của ngày
        const ta = a.created_at ? new Date(a.created_at).getTime() : 0;
        const tb = b.created_at ? new Date(b.created_at).getTime() : 0;
        return tb - ta;
      });
    });
    return groups;
  }, [filteredProjects]);

  const handleRunMonitorNow = async () => {
    setCheckingMonitor(true);
    try {
      await api.runCeoMonitorCheck();
      await loadData();
      showToast('Đã chạy vòng kiểm tra giám sát hệ thống (0 token LLM).');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể chạy kiểm tra giám sát.');
    } finally {
      setCheckingMonitor(false);
    }
  };

  const lastMessageId = messages[messages.length - 1]?.id || '';
  const prevThreadRef = useRef<string>(filterProjectId);

  useEffect(() => {
    const el = messagesContainerRef.current;
    if (!el) return;
    const threadChanged = prevThreadRef.current !== filterProjectId;
    prevThreadRef.current = filterProjectId;
    const raf = window.requestAnimationFrame(() => {
      el.scrollTo({
        top: el.scrollHeight,
        behavior: threadChanged ? 'auto' : 'smooth',
      });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [lastMessageId, filterProjectId]);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === filterProjectId) || null,
    [projects, filterProjectId]
  );

  // Group messages by date for clean date dividers
  const groupedMessages = useMemo(() => {
    const groups: { date: string; items: CeoMessage[] }[] = [];
    for (const m of messages) {
      const d = formatDateVi(m.created_at);
      const last = groups[groups.length - 1];
      if (last && last.date === d) last.items.push(m);
      else groups.push({ date: d, items: [m] });
    }
    return groups;
  }, [messages]);

  const submitMessage = useCallback(
    async (overrideText?: string) => {
      if (sendingRef.current) return;
      const raw = overrideText ?? textareaRef.current?.value ?? text;
      const content = raw.trim();
      const pendingFiles = attachments.files;
      if (!content && pendingFiles.length === 0) {
        showToast('Anh vui lòng nhập nội dung hoặc đính kèm tệp gửi AI CEO.');
        return;
      }
      sendingRef.current = true;
      setSending(true);
      voiceStopRef.current?.();
      try {
        let attachmentNames: string[] = [];
        if (pendingFiles.length > 0) {
          const uploaded = await api.uploadFiles(pendingFiles);
          attachmentNames = uploaded.map((u) => u.url || u.name);
        }
        await api.sendCeoMessage({
          content: content || `[Đính kèm ${pendingFiles.length} tệp]`,
          projectId: composeProjectId || filterProjectId || null,
          attachments: attachmentNames,
        });
        setText('');
        if (textareaRef.current) textareaRef.current.value = '';
        attachments.clearAttachments();
        await loadData();
        showToast('Đã gửi chỉ đạo tới AI CEO.');
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Gửi tin nhắn thất bại.');
      } finally {
        sendingRef.current = false;
        setSending(false);
      }
    },
    [text, attachments, composeProjectId, filterProjectId, loadData, showToast]
  );

  const voice = useVoiceInput({
    getText: () => textareaRef.current?.value ?? '',
    setText: (v) => setText(v),
    onError: (msg) => showToast(msg),
  });

  voiceStopRef.current = voice.stop;

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    void submitMessage();
  };

  const handleApprovePlan = async (approvalId: string) => {
    setDeciding(true);
    try {
      await api.decideApproval(approvalId, 'approved', 'Giám đốc đã duyệt kế hoạch từ trang AI CEO.');
      await loadData();
      showToast('Đã duyệt kế hoạch thành công!');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể duyệt kế hoạch.');
    } finally {
      setDeciding(false);
    }
  };

  const handleConfirmRevise = async () => {
    if (!reviseApprovalId) return;
    if (!reviseNote.trim()) {
      showToast('Anh vui lòng nhập nội dung cần điều chỉnh.');
      return;
    }
    setDeciding(true);
    try {
      await api.decideApproval(reviseApprovalId, 'changes_requested', reviseNote.trim());
      setReviseApprovalId(null);
      setReviseNote('');
      await loadData();
      showToast('Đã gửi yêu cầu điều chỉnh kế hoạch cho AI CEO.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể gửi yêu cầu điều chỉnh.');
    } finally {
      setDeciding(false);
    }
  };

  return (
    <div className="ceo-ws">
      {/* Slim Left Scope / Thread Rail */}
      <aside className={`ceo-rail ${mobileListOpen ? 'mobile-open' : ''}`} id="chatlist">
        <div className="ceo-rail-head">
          <span className="ceo-rail-title">Luồng chỉ đạo</span>
          <button
            type="button"
            className="v2-icon-btn ceo-rail-close"
            aria-label="Đóng danh sách luồng"
            onClick={() => setMobileListOpen(false)}
          >
            <X style={{ width: 16, height: 16 }} />
          </button>
        </div>

        <div className="ceo-rail-list">
          <button
            type="button"
            className={`ceo-thread-item ${filterProjectId === '' ? 'active' : ''}`}
            onClick={() => {
              setFilterProjectId('');
              setComposeProjectId('');
              setMobileListOpen(false);
            }}
          >
            <span className="ceo-thread-ico">
              <Building2 style={{ width: 16, height: 16 }} />
            </span>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className="ceo-thread-name truncate">Toàn công ty</div>
              <div className="tiny muted">Điều phối chung SocGO</div>
            </div>
          </button>

          {projects.length > 0 && (
            <>
              <div className="ceo-rail-sep">
                <span>Theo dự án</span>
                {projectQuery.trim() && (
                  <span className="ceo-rail-sep-count">
                    {filteredProjects.length}/{projects.length}
                  </span>
                )}
              </div>
              <div className="ceo-rail-search">
                <Search className="ceo-rail-search-ico" />
                <input
                  type="search"
                  placeholder="Tìm dự án, mã PRJ-..."
                  aria-label="Tìm theo dự án"
                  value={projectQuery}
                  onChange={(e) => setProjectQuery(e.target.value)}
                />
                {projectQuery && (
                  <button
                    type="button"
                    className="ceo-rail-search-clear"
                    aria-label="Xóa từ khóa tìm dự án"
                    onClick={() => setProjectQuery('')}
                  >
                    <X style={{ width: 12, height: 12 }} />
                  </button>
                )}
              </div>
              {filteredProjects.length === 0 ? (
                <div className="ceo-rail-empty tiny muted">Không tìm thấy dự án phù hợp.</div>
              ) : (
                groupedProjectsByDay.map((group, groupIdx) => (
                  <React.Fragment key={group.dayKey}>
                    {groupIdx > 0 && <div className="ceo-rail-day-line" aria-hidden="true" />}
                    <div className="ceo-rail-day-head">
                      <span>{group.label}</span>
                      <span className="ceo-rail-day-count">{group.items.length}</span>
                    </div>
                    {group.items.map((p) => {
                      const pct = p.progress ?? 0;
                      const isDone = p.status === 'done' || pct >= 100;
                      const isPaused = p.status === 'paused';
                      const stateCls = isDone ? 'is-done' : isPaused ? 'is-paused' : '';
                      return (
                        <div
                          key={p.id}
                          className={`ceo-thread-row ${stateCls} ${filterProjectId === p.id ? 'active' : ''}`}
                        >
                          <button
                            type="button"
                            className="ceo-thread-main"
                            title={
                              isDone
                                ? `${p.name} — Hoàn thành (100% · Xong)`
                                : isPaused
                                ? `${p.name} — Tạm dừng (${pct}%)`
                                : `${p.name} — Đang chạy (${pct}%)`
                            }
                            onClick={() => {
                              setFilterProjectId(p.id);
                              setComposeProjectId(p.id);
                              setMobileListOpen(false);
                            }}
                          >
                            <span className={`ceo-thread-ico project ${stateCls}`}>
                              {isDone ? (
                                <CheckCheck style={{ width: 15, height: 15 }} />
                              ) : (
                                <FolderKanban style={{ width: 15, height: 15 }} />
                              )}
                            </span>
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div className="ceo-thread-name truncate">{p.name}</div>
                              <div className="ceo-thread-prog">
                                <span className={`ceo-prog-bar ${stateCls}`}>
                                  <i style={{ width: `${isDone ? 100 : pct}%` }} />
                                </span>
                                <span className={`tiny ceo-thread-pct ${stateCls}`}>
                                  {isDone ? '100%' : `${pct}%`}
                                </span>
                                {isDone ? (
                                  <span className="ceo-thread-badge is-done" title="Trạng thái: Hoàn thành">
                                    Xong
                                  </span>
                                ) : isPaused ? (
                                  <span className="ceo-thread-badge is-paused">Tạm dừng</span>
                                ) : null}
                              </div>
                              <div
                                className="ceo-thread-time"
                                title={`Khởi tạo: ${formatTimeVi(p.created_at)} · ${formatDateVi(p.created_at)}${
                                  p.due_date ? ` | Hạn: ${formatDateVi(p.due_date)}` : ''
                                }`}
                              >
                                <Clock style={{ width: 10, height: 10, flex: 'none' }} />
                                <span className="truncate">
                                  {formatTimeVi(p.created_at)} · {formatDateVi(p.created_at)}
                                  {p.due_date ? ` · Hạn ${formatDateVi(p.due_date)}` : ''}
                                </span>
                              </div>
                            </div>
                          </button>
                          <Link
                            to={`/projects/${p.id}`}
                            className="ceo-thread-ext"
                            title={`Mở trang dự án ${p.name}`}
                            aria-label={`Mở dự án ${p.name}`}
                          >
                            <ExternalLink style={{ width: 13, height: 13 }} />
                          </Link>
                        </div>
                      );
                    })}
                  </React.Fragment>
                ))
              )}
            </>
          )}
        </div>
      </aside>

      {mobileListOpen && <div className="ceo-mobile-scrim" onClick={() => setMobileListOpen(false)} />}

      {/* Main Executive Conversation Stage */}
      <section className="ceo-stage">
        {/* Clean Minimal Header */}
        <header className="ceo-stage-head">
          <div className="row" style={{ gap: 10, minWidth: 0, flex: '1 1 auto' }}>
            <button
              type="button"
              className="v2-icon-btn ceo-mobile-toggle"
              aria-label="Chọn luồng trao đổi"
              onClick={() => setMobileListOpen((v) => !v)}
            >
              <Menu className="icon" />
            </button>
            <AiAvatar name="AI CEO" size={36} status="active" rounded="squircle" />
            <div style={{ minWidth: 0 }}>
              <div className="ceo-head-title truncate">
                AI CEO
                {activeProject && (
                  <>
                    <span className="ceo-head-scope"> · {activeProject.name}</span>
                    {(activeProject.status === 'done' || (activeProject.progress ?? 0) >= 100) && (
                      <span className="ceo-thread-badge is-done" style={{ marginLeft: 8, verticalAlign: 'middle' }}>
                        Hoàn thành · Xong
                      </span>
                    )}
                    {activeProject.status === 'paused' && (
                      <span className="ceo-thread-badge is-paused" style={{ marginLeft: 8, verticalAlign: 'middle' }}>
                        Tạm dừng
                      </span>
                    )}
                  </>
                )}
              </div>
              <div className="tiny muted truncate">
                Sẵn sàng nhận chỉ đạo & lập kế hoạch cho đội ngũ AI
              </div>
            </div>
          </div>

          <div className="row ceo-stage-actions" style={{ gap: 4, flex: '0 0 auto' }}>
            <button
              type="button"
              className={`btn ghost sm ceo-mb-search-btn ${mobileSearchOpen || chatSearch.trim() ? 'is-active' : ''}`}
              title={mobileSearchOpen ? 'Đóng tìm kiếm' : 'Tìm trong lịch sử chat'}
              aria-label={mobileSearchOpen ? 'Đóng tìm kiếm' : 'Tìm trong lịch sử chat'}
              onClick={() => {
                setMobileSearchOpen((prev) => {
                  const next = !prev;
                  if (next) {
                    window.requestAnimationFrame(() => chatSearchInputRef.current?.focus());
                  }
                  return next;
                });
              }}
            >
              {mobileSearchOpen ? (
                <X style={{ width: 15, height: 15 }} />
              ) : (
                <Search style={{ width: 15, height: 15 }} />
              )}
            </button>
            <button
              type="button"
              className="btn ghost sm ceo-mon-btn"
              title="Trí nhớ dài hạn AI CEO (Bộ não 4 tầng)"
              onClick={() => setMemoryOpen(true)}
            >
              <Brain style={{ width: 15, height: 15 }} />
              <span className="ceo-mon-label">Trí nhớ CEO</span>
              {memoryCount > 0 && (
                <span className="badge blue ceo-mon-badge" style={{ marginLeft: 2 }}>
                  {memoryCount}
                </span>
              )}
            </button>
            <button
              type="button"
              className="btn ghost sm ceo-mon-btn"
              title="Nhật ký giám sát CEO"
              onClick={() => setMonitorOpen(true)}
            >
              <Activity style={{ width: 15, height: 15 }} />
              <span className="ceo-mon-label">Giám sát CEO</span>
              {monitorLogs[0]?.incidents_count ? (
                <span className="badge orange ceo-mon-badge" style={{ marginLeft: 2 }}>
                  {monitorLogs[0].incidents_count}
                </span>
              ) : null}
            </button>
            <Link to="/tasks" className="btn ghost sm ceo-board-link" title="Bảng công việc">
              <FolderKanban className="ceo-board-ico-mb" style={{ width: 15, height: 15 }} />
              <span className="ceo-board-label-pc">Bảng công việc</span>
              <ArrowRight className="ceo-board-label-pc" style={{ width: 13, height: 13 }} />
            </Link>
          </div>
        </header>

        {/* Compact Filter & Search Bar */}
        <div className={`between wrap ceo-filter-bar ${mobileSearchOpen ? 'is-mb-search' : ''}`}>
          <div className="row wrap ceo-filter-tabs">
            {(
              [
                { id: 'all', label: 'Tất cả', short: 'Tất cả' },
                { id: 'chat', label: 'Trao đổi trực tiếp', short: 'Trao đổi' },
                { id: 'reports', label: 'Báo cáo & Kế hoạch', short: 'Báo cáo' },
              ] as Array<{ id: 'all' | 'chat' | 'reports'; label: string; short: string }>
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={`btn sm ${chatFilter === tab.id ? 'primary' : 'ghost'}`}
                onClick={() => setChatFilter(tab.id)}
              >
                <span className="ceo-tab-pc">{tab.label}</span>
                <span className="ceo-tab-mb">{tab.short}</span>
              </button>
            ))}
          </div>
          <div className="ceo-filter-tools">
            {totalMessages > 0 && (
              <span className="tiny muted ceo-msg-count">
                <span className="ceo-msg-count-prefix">Hiển thị </span>
                {messages.length}/{totalMessages}
                <span className="ceo-msg-count-suffix"> tin</span>
              </span>
            )}
            <div className="ceo-search-box">
              <Search className="ceo-search-ico" aria-hidden="true" />
              <input
                ref={chatSearchInputRef}
                type="search"
                className="field ceo-search-input"
                placeholder="Tìm trong lịch sử chat..."
                aria-label="Tìm trong lịch sử chat"
                value={chatSearch}
                onChange={(e) => setChatSearch(e.target.value)}
              />
              {(chatSearch || mobileSearchOpen) && (
                <button
                  type="button"
                  className="ceo-search-clear"
                  aria-label="Xóa từ khóa tìm kiếm"
                  onClick={() => {
                    if (chatSearch) {
                      setChatSearch('');
                    } else {
                      setMobileSearchOpen(false);
                    }
                  }}
                >
                  <X style={{ width: 13, height: 13 }} />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Centered Editorial Message Stream */}
        <div className="ceo-stream" id="messages" ref={messagesContainerRef}>
          <div className="ceo-stream-inner">
            <LiveQueueBar />
            {hasMoreMessages && (
              <div style={{ display: 'flex', justifyContent: 'center', margin: '6px 0 12px' }}>
                <button
                  type="button"
                  className="btn sm"
                  disabled={loadingOlder}
                  onClick={() => void handleLoadOlder()}
                >
                  {loadingOlder ? (
                    <Loader2 className="voice-spin" style={{ width: 13, height: 13 }} />
                  ) : (
                    <History style={{ width: 13, height: 13 }} />
                  )}
                  <span>
                    {loadingOlder
                      ? 'Đang tải tin cũ hơn...'
                      : `Xem thêm tin nhắn cũ hơn (còn ${Math.max(0, totalMessages - messages.length)} tin)`}
                  </span>
                </button>
              </div>
            )}
            {messages.length === 0 ? (
              <div className="ceo-empty">
                <AiAvatar name="AI CEO" size={56} status="active" rounded="squircle" />
                <h2>Anh cần AI CEO triển khai việc gì?</h2>
                <p className="small muted">
                  Nhập mục tiêu ngắn gọn bên dưới — AI CEO sẽ phân tích, lập kế hoạch theo phòng ban và trình anh duyệt trước khi thực thi.
                </p>
                <div className="ceo-starters">
                  {STARTER_PROMPTS.map((prompt, idx) => (
                    <button
                      key={idx}
                      type="button"
                      className="ceo-starter-btn"
                      onClick={() => {
                        setText(prompt);
                        textareaRef.current?.focus();
                      }}
                    >
                      <span>{prompt}</span>
                      <ArrowRight style={{ width: 14, height: 14, flex: 'none', opacity: 0.6 }} />
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              groupedMessages.map((group) => (
                <React.Fragment key={group.date}>
                  <div className="ceo-date-divider">
                    <span>{group.date}</span>
                  </div>

                  {group.items.map((msg) => {
                    const isDirector = msg.sender === 'director';
                    const plan = msg.plan_data;
                    const approval = msg.approval;
                    const approvalStatus = approval?.status || 'pending';
                    const statusMeta = APPROVAL_STATUS_META[approvalStatus];
                    const planLevel = approval?.level || plan?.level || 'yellow';

                    if (isDirector) {
                      return (
                        <div key={msg.id} className="ceo-msg-director">
                          <div className="ceo-director-bubble">
                            <div className="ceo-msg-text">{msg.content}</div>
                            {msg.attachments && msg.attachments.length > 0 && (
                              <>
                                <OutputMedia files={msg.attachments.filter((f) => isMediaRef(f))} />
                                {msg.attachments.filter((f) => !isMediaRef(f)).length > 0 && (
                                  <div className="row wrap" style={{ marginTop: 8, gap: 6 }}>
                                    {msg.attachments
                                      .filter((f) => !isMediaRef(f))
                                      .map((file, i) => (
                                        <span key={i} className="ceo-att-chip light">
                                          <Paperclip style={{ width: 11, height: 11 }} />
                                          {file}
                                        </span>
                                      ))}
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                          <div className="ceo-msg-meta right">
                            <span>{formatTimeVi(msg.created_at)}</span>
                            <span className="ceo-read-state">
                              {msg.status === 'new' ? (
                                <>
                                  <Check style={{ width: 12, height: 12 }} />
                                  Đã gửi
                                </>
                              ) : (
                                <>
                                  <CheckCheck style={{ width: 12, height: 12, color: 'var(--primary-text)' }} />
                                  Đã đọc
                                </>
                              )}
                            </span>
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div key={msg.id} className="ceo-msg-ai">
                        <AiAvatar name="AI CEO" size={32} />
                        <div className="ceo-ai-col">
                          <div className="ceo-ai-header">
                            <strong className="small">AI CEO</strong>
                            <span className="tiny muted">{formatTimeVi(msg.created_at)}</span>
                            <SpeakButton id={msg.id} text={msg.content} />
                          </div>

                          {(() => {
                            const collapsible = isLongOrSystemReport(msg.content);
                            const expanded = Boolean(expandedMsgIds[msg.id]);
                            if (!collapsible || expanded) {
                              return (
                                <>
                                  <div className="ceo-ai-prose">{msg.content}</div>
                                  {collapsible && (
                                    <button
                                      type="button"
                                      className="btn ghost sm"
                                      style={{ alignSelf: 'flex-start', padding: '2px 8px', fontSize: 12, marginTop: 2 }}
                                      onClick={() =>
                                        setExpandedMsgIds((prev) => ({ ...prev, [msg.id]: false }))
                                      }
                                    >
                                      <ChevronUp style={{ width: 13, height: 13 }} />
                                      <span>Thu gọn</span>
                                    </button>
                                  )}
                                </>
                              );
                            }
                            return (
                              <>
                                <div
                                  className="ceo-ai-prose"
                                  style={{
                                    display: '-webkit-box',
                                    WebkitLineClamp: 3,
                                    WebkitBoxOrient: 'vertical',
                                    overflow: 'hidden',
                                  }}
                                >
                                  {msg.content}
                                </div>
                                <button
                                  type="button"
                                  className="btn ghost sm"
                                  style={{
                                    alignSelf: 'flex-start',
                                    padding: '2px 8px',
                                    fontSize: 12,
                                    marginTop: 2,
                                    color: 'var(--primary-text, #003cb3)',
                                  }}
                                  onClick={() =>
                                    setExpandedMsgIds((prev) => ({ ...prev, [msg.id]: true }))
                                  }
                                >
                                  <ChevronDown style={{ width: 13, height: 13 }} />
                                  <span>Xem đầy đủ</span>
                                </button>
                              </>
                            );
                          })()}

                          <OutputMedia
                            files={[
                              ...(msg.attachments || []).filter((f) => isMediaRef(f)),
                              ...findUploadRefs(msg.content),
                            ]}
                          />

                          {msg.attachments && msg.attachments.filter((f) => !isMediaRef(f)).length > 0 && (
                            <div className="row wrap" style={{ gap: 6 }}>
                              {msg.attachments.filter((f) => !isMediaRef(f)).map((file, i) => (
                                <span key={i} className="ceo-att-chip">
                                  <Paperclip style={{ width: 11, height: 11 }} />
                                  {file}
                                </span>
                              ))}
                            </div>
                          )}

                          {/* Streamlined Executive Plan Card (zero redundant badges!) */}
                          {plan && (
                            <article className="ceo-plan-card" data-plan-card="true">
                              <div className="ceo-plan-head">
                                <div className="row" style={{ gap: 8, minWidth: 0 }}>
                                  <span className="ceo-plan-ico">
                                    <FileText style={{ width: 15, height: 15 }} />
                                  </span>
                                  <div style={{ minWidth: 0 }}>
                                    <div className="ceo-plan-title">{plan.title}</div>
                                    <div className="ceo-plan-meta">
                                      {plan.code && <span className="ceo-plan-code">{plan.code}</span>}
                                      <span
                                        className={`tasks-auto-pill ${planLevel === 'red' ? 'red' : 'yellow'}`}
                                      >
                                        Mức {planLevel === 'red' ? 'đỏ' : 'vàng'}
                                      </span>
                                    </div>
                                  </div>
                                </div>
                              </div>

                              {plan.goal && <p className="ceo-plan-goal">{plan.goal}</p>}

                              {plan.allocations && plan.allocations.length > 0 && (
                                <div className="ceo-alloc-list">
                                  {plan.allocations.map((alloc, i) => (
                                    <div key={i} className="ceo-alloc-row">
                                      <AiAvatar name={alloc.department} size={28} />
                                      <div className="grow" style={{ minWidth: 0 }}>
                                          <div className="strong small" style={{ color: 'var(--ink)' }}>
                                            {alloc.department}
                                          </div>
                                          <div className="ceo-alloc-summary">{alloc.summary}</div>
                                          {alloc.timeline && (
                                            <div className="ceo-alloc-time">
                                              <Clock style={{ width: 11, height: 11, flex: 'none' }} />
                                              <span>{alloc.timeline}</span>
                                            </div>
                                          )}
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}

                              {/* Single clean footer: Actionable when pending, concise status when decided */}
                              {approvalStatus === 'pending' && msg.approval_id ? (
                                <div className="ceo-plan-foot pending">
                                  <div className="row wrap" style={{ gap: 7, fontSize: 12, color: 'var(--warning)', minWidth: 0 }}>
                                    <ShieldCheck style={{ width: 15, height: 15, flex: 'none' }} />
                                    <span>Chờ anh phê duyệt trước khi giao các phòng triển khai.</span>
                                    {(() => {
                                      const badge = getAutoApproveBadge({
                                        status: 'pending',
                                        level: planLevel,
                                        enabled: autoApproveEnabled,
                                        delayMinutes: autoApproveDelay,
                                        scope: autoApproveScope,
                                        createdAt: approval?.created_at || msg.created_at,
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
                                  <div className="row wrap" style={{ gap: 8 }}>
                                    <button
                                      type="button"
                                      className="btn primary sm"
                                      disabled={deciding}
                                      onClick={() => handleApprovePlan(msg.approval_id!)}
                                    >
                                      <Check style={{ width: 14, height: 14 }} />
                                      Duyệt kế hoạch
                                    </button>
                                    <button
                                      type="button"
                                      className="btn sm"
                                      disabled={deciding}
                                      onClick={() => {
                                        setReviseApprovalId(msg.approval_id!);
                                        setReviseNote('');
                                      }}
                                    >
                                      Điều chỉnh
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                <div className={`ceo-plan-foot decided ${approvalStatus}`}>
                                  <div className="ceo-decided-main">
                                    <span className="ceo-decided-status">
                                      <ShieldCheck style={{ width: 15, height: 15, flex: 'none' }} />
                                      {statusMeta.label}
                                    </span>
                                    {approval?.director_note &&
                                      approval.director_note !== 'Giám đốc đã duyệt kế hoạch từ trang AI CEO.' && (
                                        <span className="ceo-decided-note">{approval.director_note}</span>
                                      )}
                                  </div>
                                  <Link to="/tasks" className="ceo-plan-link">
                                    Xem công việc
                                    <ArrowRight style={{ width: 12, height: 12 }} />
                                  </Link>
                                </div>
                              )}
                            </article>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </React.Fragment>
              ))
            )}
          </div>
        </div>

        {/* Pinned Floating Executive Composer */}
        <div className="ceo-composer-wrap">
          <form
            className="ceo-composer-box"
            onSubmit={handleSend}
            onPaste={attachments.handlePaste}
            noValidate
          >
            <AttachmentPreviewStrip
              items={attachments.items}
              error={attachments.error}
              onRemove={attachments.removeAttachment}
              onClearError={attachments.clearError}
            />

            <div className="voice-field">
            <textarea
              ref={textareaRef}
              rows={2}
              aria-label="Nội dung giao việc cho AI CEO"
              placeholder={voicePlaceholder(
                voice.state,
                activeProject
                  ? `Chỉ đạo cho dự án ${activeProject.name}… (Ctrl+V để dán ảnh)`
                  : 'Nhập mục tiêu, chỉ đạo hoặc câu hỏi cho AI CEO… (Ctrl+V để dán ảnh)'
              )}
              value={text}
              disabled={sending}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void submitMessage();
                }
              }}
            />
            {voice.supported && (
              <VoiceMicButton state={voice.state} onToggle={voice.toggle} disabled={sending} />
            )}
            </div>

            <div className="ceo-composer-foot">
              <div className="ceo-composer-left">
                <label className="ceo-tool-btn" title="Đính kèm tài liệu hoặc dán ảnh (Ctrl+V)">
                  <Paperclip style={{ width: 14, height: 14, flex: 'none' }} />
                  <span className="ceo-tool-label">Đính kèm</span>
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
                  className={`ceo-tool-btn ceo-tpl-trigger-btn ${tplPickerOpen ? 'is-active' : ''}`}
                  title="Chọn nhanh Mẫu việc để chèn lệnh vào khung chat AI CEO"
                  onClick={() => setTplPickerOpen(true)}
                >
                  <Layers style={{ width: 14, height: 14, flex: 'none' }} />
                  <span className="ceo-tpl-btn-text-pc">Mẫu việc</span>
                  <span className="ceo-tpl-btn-text-mb">Mẫu</span>
                </button>

                <select
                  className="ceo-scope-select"
                  aria-label="Chọn dự án"
                  value={composeProjectId}
                  onChange={(e) => setComposeProjectId(e.target.value)}
                >
                  <option value="">Toàn công ty</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="ceo-composer-right">
                <div className="v2-composer-approve-group">
                  <button
                    type="button"
                    className={`v2-composer-approve-btn ${autoApproveEnabled ? 'is-on' : ''} ${
                      autoApproveEnabled && autoApproveScope === 'full' ? 'is-full' : ''
                    }`}
                    disabled={savingAutoApprove}
                    aria-pressed={autoApproveEnabled}
                    title={
                      autoApproveEnabled
                        ? autoApproveScope === 'full'
                          ? 'Đang bật Tự duyệt toàn bộ — không hỏi duyệt lại (bấm để tắt)'
                          : 'Đang bật Tự động duyệt (bấm để tắt)'
                        : 'Đang tắt Tự động duyệt (bấm để bật nhanh)'
                    }
                    onClick={() => void handleToggleAutoApprove()}
                  >
                    <ShieldCheck style={{ width: 14, height: 14 }} />
                    <span className="ceo-auto-word">Tự duyệt</span>
                    <span className="v2-composer-approve-state">
                      {autoApproveEnabled
                        ? autoApproveScope === 'full'
                          ? 'Toàn bộ'
                          : 'Bật'
                        : 'Tắt'}
                    </span>
                  </button>
                  {autoApproveEnabled && (
                    <>
                      <select
                        className="field v2-composer-delay"
                        aria-label="Chế độ hoặc thời gian chờ tự động duyệt"
                        title="Chọn Tự duyệt toàn bộ (không hỏi duyệt lại) hoặc thời gian chờ tự động duyệt"
                        value={encodeComposerAutoValue(autoApproveScope, autoApproveDelay)}
                        disabled={savingAutoApprove}
                        onChange={(e) => void handleChangeComposerAutoMode(e.target.value)}
                      >
                        <option value="full">Toàn bộ (Ko hỏi lại)</option>
                        <option value="0">Ngay</option>
                        <option value="5">Sau 5p</option>
                        <option value="15">Sau 15p</option>
                        <option value="30">Sau 30p</option>
                        <option value="60">Sau 1g</option>
                        <option value="180">Sau 3g</option>
                        <option value="360">Sau 6g</option>
                        <option value="1440">Sau 24g</option>
                        {autoApproveScope !== 'full' &&
                          ![0, 5, 15, 30, 60, 180, 360, 1440].includes(autoApproveDelay) && (
                            <option value={String(autoApproveDelay)}>Sau {autoApproveDelay}p</option>
                          )}
                      </select>
                      {soonestPlanCountdown && (
                        <span
                          className="ap-auto-chip is-countdown ceo-composer-countdown"
                          title={soonestPlanCountdown.title}
                        >
                          <Clock style={{ width: 11, height: 11 }} />
                          {soonestPlanCountdown.text.replace(/^Tự duyệt sau /, 'Còn ')}
                        </span>
                      )}
                    </>
                  )}
                </div>
                <button
                  className="btn primary sm ceo-send-btn"
                  type="submit"
                  disabled={sending || (!text.trim() && attachments.items.length === 0)}
                >
                  <Send style={{ width: 14, height: 14 }} />
                  {sending ? 'Đang gửi...' : 'Gửi'}
                </button>
              </div>
            </div>
          </form>
        </div>
      </section>

      <Dialog open={Boolean(reviseApprovalId)} onOpenChange={(o) => !o && setReviseApprovalId(null)}>
        <DialogContent
          title="Yêu cầu điều chỉnh kế hoạch"
          description="Nhập các điểm cần AI CEO sửa đổi trong kế hoạch này (bắt buộc ghi chú)."
        >
          <label className="small strong">
            Nội dung điều chỉnh
            <textarea
              className="field"
              value={reviseNote}
              onChange={(e) => setReviseNote(e.target.value)}
              placeholder="Ví dụ: Giảm ngân sách xuống 10 triệu và rút ngắn giai đoạn kiểm thử..."
            />
          </label>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn" onClick={() => setReviseApprovalId(null)}>
              Hủy
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={deciding}
              onClick={handleConfirmRevise}
            >
              Xác nhận yêu cầu sửa
            </button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={monitorOpen} onOpenChange={setMonitorOpen}>
        <DialogContent
          title="Nhật ký giám sát AI CEO"
          description={`Chu kỳ tự động: mỗi ${monitorIntervalMin} phút · Quét bằng mã nguồn (0 token LLM) và chỉ gọi AI CEO khi có sự cố.`}
        >
          <div className="between wrap" style={{ marginBottom: 12, gap: 8 }}>
            <span className="tiny muted">
              Hiển thị {monitorLogs.length} lần kiểm tra gần nhất
            </span>
            <button
              type="button"
              className="btn sm primary"
              disabled={checkingMonitor}
              onClick={handleRunMonitorNow}
            >
              <RefreshCw style={{ width: 13, height: 13 }} />
              {checkingMonitor ? 'Đang kiểm tra...' : 'Kiểm tra ngay (0 token)'}
            </button>
          </div>

          <div className="stack" style={{ maxHeight: 380, overflowY: 'auto', gap: 10 }}>
            {monitorLogs.length === 0 ? (
              <div className="empty" style={{ padding: 28 }}>
                Chưa có bản ghi giám sát nào. Nhấn "Kiểm tra ngay" hoặc chờ vòng tự động mỗi {monitorIntervalMin} phút.
              </div>
            ) : (
              monitorLogs.map((item) => {
                const badgeCls =
                  item.status === 'ok' || item.status === 'resolved'
                    ? 'green'
                    : item.status === 'escalated'
                    ? 'red'
                    : 'orange';
                const statusLabel =
                  item.status === 'ok'
                    ? 'Ổn định'
                    : item.status === 'resolved'
                    ? 'Đã xử lý'
                    : item.status === 'escalated'
                    ? 'Cần Giám đốc'
                    : 'Có sự cố';
                return (
                  <div
                    key={item.id}
                    className="card"
                    style={{ padding: 12, borderRadius: 10 }}
                  >
                    <div className="between wrap" style={{ gap: 8, marginBottom: 6 }}>
                      <div className="row" style={{ gap: 6 }}>
                        <span className={`badge ${badgeCls}`}>{statusLabel}</span>
                        <span className={`badge ${item.used_llm ? 'purple' : 'neutral'}`}>
                          {item.used_llm ? 'Gọi AI CEO (LLM)' : 'Code-only · 0 token'}
                        </span>
                      </div>
                      <span className="tiny muted">
                        {formatTimeVi(item.created_at)} · {formatDateVi(item.created_at)}
                      </span>
                    </div>
                    <div className="small" style={{ color: 'var(--ink)' }}>
                      {item.summary}
                    </div>
                    {item.action_taken && (
                      <div className="tiny muted" style={{ marginTop: 4 }}>
                        Xử lý: {item.action_taken}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Modal Trí nhớ dài hạn AI CEO (Bộ não 4 tầng) */}
      <CeoMemoryDialog
        open={memoryOpen}
        onOpenChange={setMemoryOpen}
        onCountChange={setMemoryCount}
      />

      {/* Modal Chọn nhanh Mẫu việc gọi AI CEO — Chuẩn PC & Mobile */}
      <Dialog open={tplPickerOpen} onOpenChange={setTplPickerOpen}>
        <DialogContent
          title="Chọn Mẫu việc gọi AI CEO"
          description="Bấm chọn 1 mẫu bên dưới để điền sẵn câu lệnh chuẩn vào khung chat — anh chỉ cần sửa nhanh vài thông tin rồi gửi."
          className="modalbox v2-modal ceo-tpl-modal"
        >
          <div className="ceo-tpl-modal-shell">
            <div className="cmem-search-box" style={{ flex: '0 0 auto' }}>
              <Search className="cmem-search-ico" aria-hidden="true" />
              <input
                type="text"
                className="field cmem-search-input"
                placeholder="Tìm mã hoặc tên mẫu (VD: EMAIL, ZALO, VIDEO, KHO)..."
                value={tplSearch}
                onChange={(e) => setTplSearch(e.target.value)}
              />
              {tplSearch && (
                <button
                  type="button"
                  className="cmem-search-clear"
                  aria-label="Xóa từ khóa"
                  onClick={() => setTplSearch('')}
                >
                  <X style={{ width: 13, height: 13 }} />
                </button>
              )}
            </div>

            <div className="cmem-tabs" role="tablist" aria-label="Nhóm mẫu việc">
              {(
                [
                  { id: 'all', label: 'Tất cả' },
                  { id: 'email', label: 'Email' },
                  { id: 'zalo_campaign', label: 'Zalo' },
                  { id: 'bai_fanpage', label: 'Mạng xã hội' },
                  { id: 'video', label: 'Video' },
                  { id: 'khac', label: 'Điều hành' },
                ] as const
              ).map((c) => {
                const cnt =
                  c.id === 'all'
                    ? templates.length
                    : templates.filter((t) => t.category === c.id).length;
                return (
                  <button
                    key={c.id}
                    type="button"
                    role="tab"
                    aria-selected={tplCat === c.id}
                    className={`cmem-tab ${tplCat === c.id ? 'active' : ''}`}
                    onClick={() => setTplCat(c.id)}
                  >
                    <span>{c.label}</span>
                    <span className="cmem-tab-cnt">{cnt}</span>
                  </button>
                );
              })}
            </div>

            <div className="ceo-tpl-grid">
              {templates
                .filter((t) => {
                  if (tplCat !== 'all' && t.category !== tplCat) return false;
                  const q = normalizeVi(tplSearch.trim());
                  if (!q) return true;
                  return normalizeVi(`${t.code} ${t.name} ${t.description}`).includes(q);
                })
                .map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    className="ceo-tpl-card"
                    onClick={() => {
                      setText(buildTemplateChatPrompt(tpl));
                      setTplPickerOpen(false);
                      setTplSearch('');
                      window.requestAnimationFrame(() => textareaRef.current?.focus());
                    }}
                  >
                    <div className="between" style={{ gap: 6, width: '100%' }}>
                      <code className="tpl-code-chip" style={{ fontSize: 11 }}>{tpl.code}</code>
                      <span className="tiny muted">~{tpl.estimated_minutes} phút</span>
                    </div>
                    <div className="ceo-tpl-card-name">{tpl.name}</div>
                    {tpl.description && (
                      <div className="ceo-tpl-card-desc">{tpl.description}</div>
                    )}
                  </button>
                ))}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
