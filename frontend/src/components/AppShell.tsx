import React, { useCallback, useEffect, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  AlertOctagon,
  ArrowRight,
  BarChart3,
  Bell,
  BookOpen,
  Building2,
  CalendarClock,
  Check,
  ChevronRight,
  Columns3,
  FolderArchive,
  FolderKanban,
  HeartHandshake,
  Home,
  Layers,
  LogOut,
  Mail,
  Menu,
  MessageCircle,
  PanelLeft,
  Play,
  Search,
  Settings,
  Share2,
  ShieldCheck,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useRealtime } from '@/context/RealtimeContext';
import { api } from '@/lib/api';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { ApprovalPopupModal } from '@/components/ApprovalPopupModal';
import { parseAutoApproveScope, type AutoApproveScope } from '@/lib/autoApprove';
import { formatDateVi, normalizeVi } from '@/lib/utils';
import { useToast } from '@/context/ToastContext';
import type { Approval, EmergencyStatus, Project, Task, WorkerMetrics, WorkerRecord } from '@/types';

const PAGE_TITLES: Record<string, { section: string; title: string }> = {
  '/': { section: 'Điều hành', title: 'Tổng quan' },
  '/ceo': { section: 'Điều hành', title: 'AI CEO' },
  '/projects': { section: 'Điều hành', title: 'Dự án' },
  '/tasks': { section: 'Điều hành', title: 'Công việc' },
  '/recurring': { section: 'Điều hành', title: 'Việc định kỳ' },
  '/templates': { section: 'Điều hành', title: 'Mẫu việc' },
  '/library': { section: 'Điều hành', title: 'Kho tài sản' },
  '/approvals': { section: 'Điều hành', title: 'Phê duyệt' },
  '/people': { section: 'Nguồn lực AI', title: 'Nhân sự AI' },
  '/knowledge': { section: 'Nguồn lực AI', title: 'Kho tri thức' },
  '/zalo': { section: 'Khách hàng & Kênh', title: 'Kênh Zalo · Tổng quan' },
  '/zalo/accounts': { section: 'Khách hàng & Kênh', title: 'Tài khoản Zalo' },
  '/zalo/campaigns': { section: 'Khách hàng & Kênh', title: 'Chiến dịch Zalo' },
  '/zalo/campaigns/new': { section: 'Khách hàng & Kênh', title: 'Tạo chiến dịch Zalo' },
  '/zalo/inbox': { section: 'Khách hàng & Kênh', title: 'Hộp thư hợp nhất' },
  '/zalo/groups': { section: 'Khách hàng & Kênh', title: 'Nhóm & Danh bạ' },
  '/email': { section: 'Khách hàng & Kênh', title: 'Kênh Email · Tổng quan' },
  '/email/accounts': { section: 'Khách hàng & Kênh', title: 'Tài khoản Gmail' },
  '/email/campaigns': { section: 'Khách hàng & Kênh', title: 'Chiến dịch Email' },
  '/email/campaigns/new': { section: 'Khách hàng & Kênh', title: 'Tạo chiến dịch Email' },
  '/email/inbox': { section: 'Khách hàng & Kênh', title: 'Hộp thư Email' },
  '/email/contacts': { section: 'Khách hàng & Kênh', title: 'Danh bạ Email' },
  '/social': { section: 'Khách hàng & Kênh', title: 'Mạng xã hội · Tổng quan' },
  '/social/facebook': { section: 'Khách hàng & Kênh', title: 'Mạng xã hội · Facebook' },
  '/social/tiktok': { section: 'Khách hàng & Kênh', title: 'Mạng xã hội · TikTok' },
  '/social/youtube': { section: 'Khách hàng & Kênh', title: 'Mạng xã hội · YouTube' },
  '/social/posts': { section: 'Khách hàng & Kênh', title: 'Kho bài & Lịch đăng' },
  '/crm': { section: 'Khách hàng & Kênh', title: 'Khách hàng CRM' },
  '/businesses': { section: 'Khách hàng & Kênh', title: 'Danh bạ Đối Tác' },
  '/reports': { section: 'Hệ thống', title: 'Báo cáo' },
  '/settings': { section: 'Hệ thống', title: 'Cấu hình' },
};

const QUICK_ROUTES = [
  { to: '/', label: 'Tổng quan', group: 'Điều hành', icon: Home },
  { to: '/ceo', label: 'AI CEO', group: 'Điều hành', icon: Sparkles },
  { to: '/projects', label: 'Dự án', group: 'Điều hành', icon: FolderKanban },
  { to: '/tasks', label: 'Công việc', group: 'Điều hành', icon: Columns3 },
  { to: '/recurring', label: 'Việc định kỳ', group: 'Điều hành', icon: CalendarClock },
  { to: '/templates', label: 'Mẫu việc', group: 'Điều hành', icon: Layers },
  { to: '/library', label: 'Kho tài sản', group: 'Điều hành', icon: FolderArchive },
  { to: '/approvals', label: 'Phê duyệt', group: 'Điều hành', icon: ShieldCheck },
  { to: '/crm', label: 'Khách hàng CRM', group: 'Khách hàng & Kênh', icon: HeartHandshake },
  { to: '/businesses', label: 'Danh bạ Đối Tác', group: 'Khách hàng & Kênh', icon: Building2 },
  { to: '/zalo', label: 'Kênh Zalo', group: 'Khách hàng & Kênh', icon: MessageCircle },
  { to: '/email', label: 'Kênh Email', group: 'Khách hàng & Kênh', icon: Mail },
  { to: '/social', label: 'Mạng xã hội', group: 'Khách hàng & Kênh', icon: Share2 },
  { to: '/people', label: 'Nhân sự AI', group: 'Nguồn lực AI', icon: Users },
  { to: '/knowledge', label: 'Kho tri thức', group: 'Nguồn lực AI', icon: BookOpen },
  { to: '/reports', label: 'Báo cáo', group: 'Hệ thống', icon: BarChart3 },
  { to: '/settings', label: 'Cấu hình', group: 'Hệ thống', icon: Settings },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const { user, logout } = useAuth();
  const { showToast } = useToast();
  const location = useLocation();
  const navigate = useNavigate();

  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('socgo-collapsed') === 'true';
    } catch {
      return false;
    }
  });

  const [activeDrawer, setActiveDrawer] = useState<'none' | 'worker' | 'notifications' | 'menu'>('none');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<{ projects: Project[]; tasks: Task[] }>({
    projects: [],
    tasks: [],
  });

  const [pendingApprovals, setPendingApprovals] = useState<Approval[]>([]);
  const [autoEnabled, setAutoEnabled] = useState(true);
  const [autoDelayMinutes, setAutoDelayMinutes] = useState(0);
  const [autoScope, setAutoScope] = useState<AutoApproveScope>('all');
  const [reopenPopupSignal, setReopenPopupSignal] = useState(0);
  const [workers, setWorkers] = useState<WorkerRecord[]>([]);
  const [workerEnabled, setWorkerEnabled] = useState(true);
  const [workerMetrics, setWorkerMetrics] = useState<WorkerMetrics>({
    active_task_count: 0,
    avg_duration_sec: null,
    completed_runs_count: 0,
  });

  // Emergency Stop state
  const [emergency, setEmergency] = useState<EmergencyStatus>({
    active: false,
    stopped_by: '',
    stopped_at: null,
    reason: '',
    paused_items: [],
    recent_logs: [],
  });
  const [stopConfirmOpen, setStopConfirmOpen] = useState(false);
  const [stopReason, setStopReason] = useState('');
  const [stopBusy, setStopBusy] = useState(false);
  const [resumeModalOpen, setResumeModalOpen] = useState(false);
  const [selectedResumeIds, setSelectedResumeIds] = useState<string[]>([]);
  const [resumeBusy, setResumeBusy] = useState(false);

  const loadShellData = useCallback(async () => {
    try {
      const [appRes, workerRes, settingsRes, emRes] = await Promise.all([
        api.listApprovals('pending').catch(() => []),
        api.listWorkers().catch(() => ({
          data: [],
          settings: { worker_enabled: true, max_rework: 2, auto_ceo: true, max_concurrency: 3 },
          metrics: { active_task_count: 0, avg_duration_sec: null, completed_runs_count: 0 },
        })),
        api.getSettings().catch(() => null),
        api.getEmergencyStatus().catch(() => null),
      ]);
      setPendingApprovals(appRes);
      setWorkers(workerRes.data);
      setWorkerEnabled(workerRes.settings.worker_enabled);
      if (workerRes.metrics) setWorkerMetrics(workerRes.metrics);
      if (emRes) setEmergency(emRes);
      if (settingsRes?.settings) {
        setAutoEnabled(settingsRes.settings.auto_approve_all !== false);
        setAutoDelayMinutes(
          Math.max(0, Math.floor(Number(settingsRes.settings.auto_approve_delay_minutes ?? 0) || 0))
        );
        setAutoScope(parseAutoApproveScope(settingsRes.settings.auto_approve_scope));
      }
    } catch {
      // silent
    }
  }, []);

  useEffect(() => {
    loadShellData();
  }, [loadShellData]);

  useRealtime(['approvals', 'workers', 'settings', 'tasks'], loadShellData);

  // Close drawer on route change
  useEffect(() => {
    setActiveDrawer('none');
  }, [location.pathname]);

  // Global keyboard shortcuts: Ctrl+K / Cmd+K and Esc
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(true);
      }
      if (e.key === 'Escape') {
        setActiveDrawer('none');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (!searchOpen) return;
    Promise.all([api.listProjects(), api.listTasks()])
      .then(([projects, tasks]) => setSearchResults({ projects, tasks }))
      .catch(() => {});
  }, [searchOpen]);

  const toggleCollapse = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('socgo-collapsed', String(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const handleLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  const handleConfirmEmergencyStop = async (e: React.FormEvent) => {
    e.preventDefault();
    setStopBusy(true);
    try {
      const st = await api.triggerEmergencyStop(stopReason.trim() || 'Giám đốc bấm nút Dừng khẩn cấp');
      setEmergency(st);
      setStopConfirmOpen(false);
      setStopReason('');
      showToast(`Đã bật Dừng khẩn cấp — tạm dừng ${st.paused_items.length} mục gửi ra ngoài.`);
    } catch (err) {
      showToast(`Không bật được Dừng khẩn cấp: ${err instanceof Error ? err.message : ''}`);
    } finally {
      setStopBusy(false);
    }
  };

  const openResumeDialog = () => {
    setSelectedResumeIds([]);
    setResumeModalOpen(true);
  };

  const handleResume = async (mode: 'none' | 'selected' | 'all' | 'dismiss') => {
    setResumeBusy(true);
    try {
      const res = await api.resumeEmergencyStop({
        ids: mode === 'selected' ? selectedResumeIds : [],
        resume_all: mode === 'all',
        dismiss_all: mode === 'dismiss',
      });
      setEmergency(res.status);
      setResumeModalOpen(false);
      setSelectedResumeIds([]);
      showToast(
        mode === 'dismiss'
          ? 'Đã bỏ qua danh sách tạm dừng (các mục vẫn giữ trạng thái dừng).'
          : res.resumed.length > 0
          ? `Đã tắt Dừng khẩn cấp và chạy lại ${res.resumed.length} mục.`
          : 'Đã tắt Dừng khẩn cấp (chưa tự chạy lại chiến dịch nào).'
      );
    } catch (err) {
      showToast(`Không chạy lại được: ${err instanceof Error ? err.message : ''}`);
    } finally {
      setResumeBusy(false);
    }
  };

  const isZaloSection = location.pathname.startsWith('/zalo');
  const isEmailSection = location.pathname.startsWith('/email');
  const isSocialSection = location.pathname.startsWith('/social');
  const isInboxFullBleed =
    location.pathname === '/zalo/inbox' || location.pathname === '/email/inbox';
  const isFullBleedPage = isInboxFullBleed || location.pathname === '/ceo';
  const effectiveCollapsed = collapsed || isInboxFullBleed;
  const onlineWorkers = workers.filter((w) => w.computed_status === 'online').length;
  const pendingCount = pendingApprovals.length;

  const crumb = (() => {
    if (location.pathname.startsWith('/projects/')) return { section: 'Điều hành', title: 'Chi tiết dự án' };
    if (location.pathname.startsWith('/people/')) return { section: 'Nguồn lực AI', title: 'Hồ sơ AI' };
    if (location.pathname.startsWith('/zalo/campaigns/') && location.pathname !== '/zalo/campaigns/new') {
      return { section: 'Khách hàng & Kênh', title: 'Chi tiết chiến dịch Zalo' };
    }
    if (location.pathname.startsWith('/email/campaigns/') && location.pathname !== '/email/campaigns/new') {
      return { section: 'Khách hàng & Kênh', title: 'Chi tiết chiến dịch Email' };
    }
    return PAGE_TITLES[location.pathname] || { section: 'Điều hành', title: 'Tổng quan' };
  })();

  const qNorm = normalizeVi(searchQuery);
  const filteredPages = QUICK_ROUTES.filter((r) => !qNorm || normalizeVi(r.label).includes(qNorm));
  const filteredProjects = searchResults.projects
    .filter((p) => !qNorm || normalizeVi(p.name).includes(qNorm) || normalizeVi(p.code).includes(qNorm))
    .slice(0, 4);
  const filteredTasks = searchResults.tasks
    .filter((t) => !qNorm || normalizeVi(t.title).includes(qNorm) || normalizeVi(t.code).includes(qNorm))
    .slice(0, 5);

  const workerStatusClass = !workerEnabled ? 'paused' : onlineWorkers > 0 ? '' : 'offline';
  const workerLabel = !workerEnabled
    ? 'Worker tạm dừng'
    : `Worker ${onlineWorkers}/${Math.max(1, workers.length)}`;

  return (
    <div className={`v2-shell ${effectiveCollapsed ? 'v2-collapsed' : ''} ${isFullBleedPage ? 'v2-fullbleed' : ''}`}>
      {/* Desktop / Tablet Sidebar V2 */}
      <aside className="v2-sidebar" aria-label="Điều hướng chính">
        <Link className="v2-brand v2-side-brand" to="/">
          <img
            className="v2-brand-logo"
            src="/brand/socgo-logo.png"
            alt="SOCGO — Hẹn giờ đi - Chọn giá tốt"
          />
          <img className="v2-brand-mark" src="/brand/socgo-icon.png" alt="SocGO AI" />
          <span className="v2-brand-name">SocGO AI</span>
        </Link>

        <nav className="v2-nav-scroll">
          {/* Nhóm 1: Điều hành */}
          <div className="v2-nav-group">
            <div className="v2-nav-label">Điều hành</div>
            <NavLink to="/" end className={({ isActive }) => `v2-nav-item ${isActive ? 'active' : ''}`} title="Tổng quan">
              <Home className="icon" />
              <span className="v2-hide-mini grow">Tổng quan</span>
            </NavLink>
            <NavLink to="/ceo" className={({ isActive }) => `v2-nav-item ${isActive ? 'active' : ''}`} title="AI CEO">
              <Sparkles className="icon" />
              <span className="v2-hide-mini grow">AI CEO</span>
            </NavLink>
            <NavLink to="/projects" className={({ isActive }) => `v2-nav-item ${isActive ? 'active' : ''}`} title="Dự án">
              <FolderKanban className="icon" />
              <span className="v2-hide-mini grow">Dự án</span>
            </NavLink>
            <NavLink to="/tasks" className={({ isActive }) => `v2-nav-item ${isActive ? 'active' : ''}`} title="Công việc">
              <Columns3 className="icon" />
              <span className="v2-hide-mini grow">Công việc</span>
            </NavLink>
            <NavLink to="/recurring" className={({ isActive }) => `v2-nav-item ${isActive ? 'active' : ''}`} title="Việc định kỳ">
              <CalendarClock className="icon" />
              <span className="v2-hide-mini grow">Việc định kỳ</span>
            </NavLink>
            <NavLink to="/templates" className={({ isActive }) => `v2-nav-item ${isActive ? 'active' : ''}`} title="Mẫu việc">
              <Layers className="icon" />
              <span className="v2-hide-mini grow">Mẫu việc</span>
            </NavLink>
            <NavLink to="/library" className={({ isActive }) => `v2-nav-item ${isActive ? 'active' : ''}`} title="Kho tài sản">
              <FolderArchive className="icon" />
              <span className="v2-hide-mini grow">Kho tài sản</span>
            </NavLink>
            <NavLink to="/approvals" className={({ isActive }) => `v2-nav-item ${isActive ? 'active' : ''}`} title="Phê duyệt">
              <ShieldCheck className="icon" />
              <span className="v2-hide-mini grow">Phê duyệt</span>
              {pendingCount > 0 && <span className="v2-nav-count v2-hide-mini">{pendingCount}</span>}
            </NavLink>
          </div>

          {/* Nhóm 2: Khách hàng & Kênh */}
          <div className="v2-nav-group">
            <div className="v2-nav-label">Khách hàng &amp; Kênh</div>
            <NavLink to="/crm" className={({ isActive }) => `v2-nav-item ${isActive ? 'active' : ''}`} title="Khách hàng CRM">
              <HeartHandshake className="icon" />
              <span className="v2-hide-mini grow">Khách hàng CRM</span>
            </NavLink>
            <NavLink to="/businesses" className={({ isActive }) => `v2-nav-item ${isActive ? 'active' : ''}`} title="Danh bạ Đối Tác">
              <Building2 className="icon" />
              <span className="v2-hide-mini grow">Danh bạ Đối Tác</span>
            </NavLink>
            <NavLink to="/zalo" className={() => `v2-nav-item ${isZaloSection ? 'active' : ''}`} title="Kênh Zalo">
              <MessageCircle className="icon" />
              <span className="v2-hide-mini grow">Kênh Zalo</span>
            </NavLink>
            {isZaloSection && (
              <div className="v2-subnav-wrap">
                <NavLink to="/zalo" end className={({ isActive }) => `subnav ${isActive ? 'active' : ''}`}>
                  Tổng quan
                </NavLink>
                <NavLink to="/zalo/accounts" className={({ isActive }) => `subnav ${isActive ? 'active' : ''}`}>
                  Tài khoản Zalo
                </NavLink>
                <NavLink to="/zalo/campaigns" className={({ isActive }) => `subnav ${isActive ? 'active' : ''}`}>
                  Chiến dịch
                </NavLink>
                <NavLink to="/zalo/inbox" className={({ isActive }) => `subnav ${isActive ? 'active' : ''}`}>
                  Hộp thư hợp nhất
                </NavLink>
                <NavLink to="/zalo/groups" className={({ isActive }) => `subnav ${isActive ? 'active' : ''}`}>
                  Nhóm & Danh bạ
                </NavLink>
              </div>
            )}

            <NavLink to="/email" className={() => `v2-nav-item ${isEmailSection ? 'active' : ''}`} title="Kênh Email">
              <Mail className="icon" />
              <span className="v2-hide-mini grow">Kênh Email</span>
            </NavLink>
            {isEmailSection && (
              <div className="v2-subnav-wrap">
                <NavLink to="/email" end className={({ isActive }) => `subnav ${isActive ? 'active' : ''}`}>
                  Tổng quan
                </NavLink>
                <NavLink to="/email/accounts" className={({ isActive }) => `subnav ${isActive ? 'active' : ''}`}>
                  Tài khoản Gmail
                </NavLink>
                <NavLink to="/email/campaigns" className={({ isActive }) => `subnav ${isActive ? 'active' : ''}`}>
                  Chiến dịch Email
                </NavLink>
                <NavLink to="/email/inbox" className={({ isActive }) => `subnav ${isActive ? 'active' : ''}`}>
                  Hộp thư & AI
                </NavLink>
                <NavLink to="/email/contacts" className={({ isActive }) => `subnav ${isActive ? 'active' : ''}`}>
                  Danh bạ Email
                </NavLink>
              </div>
            )}

            <NavLink to="/social" className={() => `v2-nav-item ${isSocialSection ? 'active' : ''}`} title="Mạng xã hội">
              <Share2 className="icon" />
              <span className="v2-hide-mini grow">Mạng xã hội</span>
            </NavLink>
            {isSocialSection && (
              <div className="v2-subnav-wrap">
                <NavLink to="/social" end className={({ isActive }) => `subnav ${isActive ? 'active' : ''}`}>
                  Tổng quan
                </NavLink>
                <NavLink to="/social/facebook" className={({ isActive }) => `subnav ${isActive ? 'active' : ''}`}>
                  Facebook
                </NavLink>
                <NavLink to="/social/tiktok" className={({ isActive }) => `subnav ${isActive ? 'active' : ''}`}>
                  TikTok
                </NavLink>
                <NavLink to="/social/youtube" className={({ isActive }) => `subnav ${isActive ? 'active' : ''}`}>
                  YouTube
                </NavLink>
                <NavLink to="/social/posts" className={({ isActive }) => `subnav ${isActive ? 'active' : ''}`}>
                  Kho bài &amp; Lịch đăng
                </NavLink>
              </div>
            )}
          </div>

          {/* Nhóm 3: Nguồn lực AI */}
          <div className="v2-nav-group">
            <div className="v2-nav-label">Nguồn lực AI</div>
            <NavLink to="/people" className={({ isActive }) => `v2-nav-item ${isActive ? 'active' : ''}`} title="Nhân sự AI">
              <Users className="icon" />
              <span className="v2-hide-mini grow">Nhân sự AI</span>
            </NavLink>
            <NavLink to="/knowledge" className={({ isActive }) => `v2-nav-item ${isActive ? 'active' : ''}`} title="Kho tri thức">
              <BookOpen className="icon" />
              <span className="v2-hide-mini grow">Kho tri thức</span>
            </NavLink>
          </div>

          {/* Nhóm 4: Hệ thống */}
          <div className="v2-nav-group">
            <div className="v2-nav-label">Hệ thống</div>
            <NavLink to="/reports" className={({ isActive }) => `v2-nav-item ${isActive ? 'active' : ''}`} title="Báo cáo">
              <BarChart3 className="icon" />
              <span className="v2-hide-mini grow">Báo cáo</span>
            </NavLink>
            <NavLink to="/settings" className={({ isActive }) => `v2-nav-item ${isActive ? 'active' : ''}`} title="Cấu hình">
              <Settings className="icon" />
              <span className="v2-hide-mini grow">Cấu hình</span>
            </NavLink>
          </div>
        </nav>

        <div className="v2-side-footer">
          <button
            type="button"
            className="btn ghost v2-collapse-btn"
            style={{ width: '100%', justifyContent: collapsed ? 'center' : 'flex-start' }}
            aria-expanded={!collapsed}
            aria-label="Thu gọn hoặc mở rộng thanh bên"
            onClick={toggleCollapse}
          >
            <PanelLeft className="icon" />
            <span className="v2-hide-mini">Thu gọn</span>
          </button>

          <div className="v2-profile">
            <span className="avatar">GĐ</span>
            <div className="v2-hide-mini grow">
              <div className="strong small">{user?.name || 'Giám đốc'}</div>
              <div className="tiny muted">Quản trị doanh nghiệp</div>
            </div>
            <button
              type="button"
              className="v2-icon-btn v2-hide-mini"
              aria-label="Đăng xuất"
              title="Đăng xuất"
              onClick={handleLogout}
            >
              <LogOut className="icon" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Column */}
      <div className="v2-main-shell">
        {emergency.active && (
          <div className="em-banner" role="alert">
            <div className="em-banner-left">
              <AlertOctagon className="em-banner-ico" />
              <span>
                <strong>Đang dừng khẩn cấp</strong>
                {emergency.reason ? ` · ${emergency.reason}` : ''}
                {emergency.paused_items.length > 0 ? ` (${emergency.paused_items.length} mục đang tạm dừng)` : ''}
              </span>
            </div>
            <button type="button" className="em-resume-btn" onClick={openResumeDialog}>
              <Play style={{ width: 13, height: 13 }} />
              Chạy lại
            </button>
          </div>
        )}
        {!emergency.active && emergency.paused_items.length > 0 && (
          <div className="em-banner is-pending">
            <div className="em-banner-left">
              <span>
                Có <strong>{emergency.paused_items.length} mục</strong> đã tạm dừng từ đợt dừng khẩn cấp trước.
              </span>
            </div>
            <div className="row" style={{ gap: 6, flexShrink: 0 }}>
              <button type="button" className="em-resume-btn" onClick={openResumeDialog} disabled={resumeBusy}>
                <Play style={{ width: 13, height: 13 }} />
                Chọn chạy lại
              </button>
              <button
                type="button"
                className="em-resume-btn"
                style={{ background: 'transparent', border: '1px solid currentColor', opacity: 0.9 }}
                disabled={resumeBusy}
                onClick={() => void handleResume('dismiss')}
                title="Bỏ qua thông báo, giữ nguyên trạng thái đã dừng"
              >
                <X style={{ width: 13, height: 13 }} />
                Bỏ qua
              </button>
            </div>
          </div>
        )}
        <header className="v2-topbar">
          <div className="v2-crumb">
            <span>{crumb.section}</span>
            <ChevronRight className="icon" style={{ width: 15, height: 15 }} />
            <span className="strong">{crumb.title}</span>
          </div>

          <Link className="v2-brand v2-mobile-brand" to="/">
            <img className="v2-brand-mark" src="/brand/socgo-icon.png" alt="SocGO AI" />
            <span className="v2-brand-name">SocGO AI</span>
          </Link>

          <div className="v2-top-actions">
            {emergency.active ? (
              <button
                type="button"
                className="em-top-btn is-active"
                onClick={openResumeDialog}
                aria-label="Chạy lại sau dừng khẩn cấp"
                title="Đang dừng khẩn cấp — bấm để mở danh sách chạy lại"
              >
                <Play style={{ width: 15, height: 15 }} />
                <span className="em-top-full">Chạy lại</span>
              </button>
            ) : (
              <button
                type="button"
                className="em-top-btn"
                onClick={() => setStopConfirmOpen(true)}
                aria-label="Dừng khẩn cấp"
                title="Dừng khẩn cấp mọi hoạt động gửi tin / đăng bài ra ngoài"
              >
                <AlertOctagon style={{ width: 15, height: 15 }} />
                <span className="em-top-full">Dừng khẩn cấp</span>
              </button>
            )}

            <button
              type="button"
              className="v2-search-trigger"
              aria-label="Tìm kiếm lệnh (Ctrl+K)"
              onClick={() => setSearchOpen(true)}
            >
              <Search className="icon" style={{ width: 16, height: 16 }} />
              <span className="v2-search-label">Tìm kiếm lệnh</span>
              <kbd className="v2-kbd">Ctrl K</kbd>
            </button>

            <button
              type="button"
              className={`v2-worker-pill ${workerStatusClass}`}
              aria-label={workerLabel}
              onClick={() => setActiveDrawer('worker')}
            >
              <span className="v2-dot" />
              <span className="v2-worker-full">{workerLabel}</span>
              <span className="v2-worker-short">
                {workerStatusClass === 'paused' ? 'Tạm dừng' : workerStatusClass === 'offline' ? 'Offline' : 'Live'}
              </span>
            </button>

            <button
              type="button"
              className="v2-icon-btn v2-notif-btn"
              aria-label="Thông báo"
              onClick={() => setActiveDrawer('notifications')}
            >
              <Bell className="icon" />
              {pendingCount > 0 && <i className="v2-notif-dot" />}
            </button>

            <button
              type="button"
              className="v2-icon-btn v2-mobile-menu"
              aria-label="Mở menu"
              onClick={() => setActiveDrawer('menu')}
            >
              <Menu className="icon" />
            </button>
          </div>
        </header>

        <main className="v2-main-content">{children}</main>
      </div>

      {/* Mobile Bottom Nav V2 — exact 5 tabs */}
      <nav className="v2-mobile-nav" aria-label="Điều hướng nhanh">
        <NavLink to="/" end className={({ isActive }) => (isActive ? 'active' : '')}>
          <Home className="icon" />
          <span>Trang chủ</span>
        </NavLink>
        <NavLink to="/projects" className={({ isActive }) => (isActive ? 'active' : '')}>
          <FolderKanban className="icon" />
          <span>Dự án</span>
        </NavLink>
        <NavLink to="/ceo" className={({ isActive }) => (isActive ? 'active' : '')}>
          <Sparkles className="icon" />
          <span>AI CEO</span>
        </NavLink>
        <NavLink to="/approvals" className={({ isActive }) => (isActive ? 'active' : '')}>
          <ShieldCheck className="icon" />
          <span>Phê duyệt</span>
        </NavLink>
        <NavLink to="/reports" className={({ isActive }) => (isActive ? 'active' : '')}>
          <BarChart3 className="icon" />
          <span>Báo cáo</span>
        </NavLink>
      </nav>

      {/* Slide-over Drawers (Worker, Notifications, Mobile Menu) */}
      {activeDrawer !== 'none' && (
        <div
          className="v2-drawer-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget) setActiveDrawer('none');
          }}
        >
          <section className="v2-drawer" role="dialog" aria-modal="true">
            <div className="between">
              <h2>
                {activeDrawer === 'worker'
                  ? 'Trạng thái Worker'
                  : activeDrawer === 'notifications'
                  ? 'Thông báo cần xử lý'
                  : 'Menu điều hành'}
              </h2>
              <button
                type="button"
                className="v2-icon-btn"
                aria-label="Đóng"
                onClick={() => setActiveDrawer('none')}
              >
                <X className="icon" />
              </button>
            </div>

            {activeDrawer === 'worker' && (
              <>
                <div className="row wrap">
                  <span className={`badge ${!workerEnabled ? 'amber' : onlineWorkers > 0 ? 'green' : ''}`}>
                    <span className="v2-dot" />
                    {workerLabel}
                  </span>
                  <span className="tiny muted">
                    Đang chạy {workerMetrics.active_task_count} việc
                    {workerMetrics.avg_duration_sec !== null
                      ? ` · TB ${workerMetrics.avg_duration_sec}s/việc`
                      : ''}
                  </span>
                </div>

                <div className="stack" style={{ gap: 10 }}>
                  {workers.length === 0 ? (
                    <div className="v2-sample-box">
                      <p className="small muted">Chưa có Worker nào đăng ký kết nối.</p>
                    </div>
                  ) : (
                    workers.map((w) => {
                      const online = w.computed_status === 'online';
                      return (
                        <div key={w.id} className="v2-sample-box between">
                          <div>
                            <h3>{w.name}</h3>
                            <p className="tiny muted">
                              {w.tools.slice(0, 3).join(' · ') || 'CLI cục bộ'} ·{' '}
                              {w.active_count || 0} tác vụ đang chạy
                            </p>
                          </div>
                          <span style={{ color: online ? 'var(--success)' : 'var(--muted)' }}>
                            <Check className="icon" />
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>

                <div className="row" style={{ justifyContent: 'flex-end', marginTop: 'auto' }}>
                  <Link className="btn" to="/settings?tab=worker" onClick={() => setActiveDrawer('none')}>
                    Cấu hình Worker
                  </Link>
                </div>
              </>
            )}

            {activeDrawer === 'notifications' && (
              <>
                <div className="stack" style={{ gap: 10 }}>
                  {pendingApprovals.length === 0 ? (
                    <div className="v2-sample-box">
                      <h3>Không có yêu cầu chờ duyệt</h3>
                      <p className="tiny muted" style={{ marginTop: 4 }}>
                        AI CEO sẽ thông báo ngay khi có kế hoạch hoặc chiến dịch cần Giám đốc quyết định.
                      </p>
                    </div>
                  ) : (
                    pendingApprovals.slice(0, 8).map((a) => (
                      <Link
                        key={a.id}
                        to="/approvals"
                        className="v2-sample-box"
                        onClick={() => setActiveDrawer('none')}
                      >
                        <div className="between" style={{ marginBottom: 4 }}>
                          <span className={`badge ${a.level === 'red' ? 'red' : 'amber'}`}>
                            Mức {a.level === 'red' ? 'đỏ' : 'vàng'}
                          </span>
                          <span className="tiny muted">{formatDateVi(a.created_at)}</span>
                        </div>
                        <h3>{a.title}</h3>
                        <p className="tiny muted" style={{ marginTop: 4 }}>
                          {a.project?.name || 'SocGO'} · Đang chờ Giám đốc duyệt
                        </p>
                      </Link>
                    ))
                  )}
                </div>
                <div className="row wrap" style={{ justifyContent: 'flex-end', marginTop: 'auto', gap: 8 }}>
                  {pendingApprovals.length > 0 && !(autoEnabled && autoScope === 'full') && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        setActiveDrawer('none');
                        setReopenPopupSignal((n) => n + 1);
                      }}
                    >
                      Xử lý nhanh (Popup)
                    </button>
                  )}
                  <Link className="btn primary" to="/approvals" onClick={() => setActiveDrawer('none')}>
                    Mở Phê duyệt
                  </Link>
                </div>
              </>
            )}

            {activeDrawer === 'menu' && (
              <>
                <div className="stack" style={{ gap: 16 }}>
                  {(['Điều hành', 'Khách hàng & Kênh', 'Nguồn lực AI', 'Hệ thống'] as const).map((grp) => (
                    <div key={grp} className="v2-nav-group">
                      <div className="v2-nav-label">{grp}</div>
                      {QUICK_ROUTES.filter((r) => r.group === grp).map((r) => {
                        const Icon = r.icon;
                        return (
                          <button
                            key={r.to}
                            type="button"
                            className={`v2-nav-item ${location.pathname === r.to ? 'active' : ''}`}
                            onClick={() => {
                              setActiveDrawer('none');
                              navigate(r.to);
                            }}
                          >
                            <Icon className="icon" />
                            <span>{r.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>
                <div className="v2-drawer-foot">
                  <button type="button" className="btn v2-drawer-logout" style={{ width: '100%', justifyContent: 'center' }} onClick={handleLogout}>
                    <LogOut className="icon" />
                    Đăng xuất
                  </button>
                </div>
              </>
            )}
          </section>
        </div>
      )}

      {/* Emergency Stop Confirm Dialog */}
      <Dialog open={stopConfirmOpen} onOpenChange={setStopConfirmOpen}>
        <DialogContent
          title="Dừng khẩn cấp hệ thống gửi"
          description="Thao tác tức thì — có thể chọn chạy lại từng mục bất cứ lúc nào."
          className="modalbox v2-modal em-stop-modal"
        >
          <form onSubmit={handleConfirmEmergencyStop} className="em-stop-form">
            <div className="em-stop-banner">
              <span className="em-stop-emblem" aria-hidden="true">
                <AlertOctagon style={{ width: 20, height: 20 }} />
              </span>
              <div className="em-stop-banner-body">
                <div className="em-stop-banner-title">Tạm dừng ngay toàn bộ hoạt động gửi ra ngoài</div>
                <div className="em-stop-scope-grid">
                  <div className="em-stop-scope-item is-stop">
                    <span className="em-scope-dot" />
                    <div>
                      <strong>Dừng ngay</strong>
                      <span>Zalo · Email · MXH · Việc định kỳ</span>
                    </div>
                  </div>
                  <div className="em-stop-scope-item is-safe">
                    <span className="em-scope-dot" />
                    <div>
                      <strong>Vẫn chạy</strong>
                      <span>Việc nội bộ & Phòng họp AI CEO</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="em-stop-reason-box">
              <label htmlFor="em-stop-reason-input" className="em-stop-label">
                Lý do dừng <span className="muted">(tuỳ chọn)</span>
              </label>
              <div className="em-stop-presets">
                {[
                  'Kiểm tra lại nội dung',
                  'Sai đối tượng gửi',
                  'Điều chỉnh khung giờ',
                  'Tạm nghỉ bảo trì',
                ].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className={`em-stop-chip ${stopReason === preset ? 'active' : ''}`}
                    onClick={() => setStopReason(stopReason === preset ? '' : preset)}
                  >
                    {preset}
                  </button>
                ))}
              </div>
              <input
                id="em-stop-reason-input"
                className="field em-stop-input"
                placeholder="Hoặc nhập lý do cụ thể..."
                value={stopReason}
                onChange={(e) => setStopReason(e.target.value)}
              />
            </div>

            <div className="em-stop-actions">
              <button
                type="button"
                className="btn em-stop-cancel"
                onClick={() => setStopConfirmOpen(false)}
              >
                Huỷ bỏ
              </button>
              <button type="submit" className="btn em-danger-btn em-stop-confirm" disabled={stopBusy}>
                <AlertOctagon style={{ width: 16, height: 16 }} />
                {stopBusy ? 'Đang dừng hệ thống...' : 'Xác nhận dừng hết'}
              </button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Emergency Resume Selective Dialog */}
      <Dialog open={resumeModalOpen} onOpenChange={setResumeModalOpen}>
        <DialogContent
          title="Chạy lại sau dừng khẩn cấp"
          description="Để an toàn, các chiến dịch không tự chạy lại hết. Chọn từng mục anh muốn mở lại hoặc bấm Chạy lại tất cả."
        >
          <div className="stack" style={{ gap: 12 }}>
            {emergency.paused_items.length === 0 ? (
              <div className="tiny muted">Không có chiến dịch hoặc lịch nào đang tạm dừng.</div>
            ) : (
              <div className="em-resume-list">
                {emergency.paused_items.map((item) => {
                  const checked = selectedResumeIds.includes(item.id);
                  return (
                    <label key={`${item.kind}-${item.id}`} className={`em-resume-item ${checked ? 'checked' : ''}`}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setSelectedResumeIds((prev) =>
                            prev.includes(item.id) ? prev.filter((x) => x !== item.id) : [...prev, item.id]
                          )
                        }
                      />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div className="strong small truncate">{item.title}</div>
                        <div className="tiny muted">{item.detail}</div>
                      </div>
                    </label>
                  );
                })}
              </div>
            )}

            <div className="row wrap" style={{ justifyContent: 'flex-end', gap: 8 }}>
              {emergency.active && (
                <button
                  type="button"
                  className="btn"
                  disabled={resumeBusy}
                  onClick={() => void handleResume('none')}
                >
                  Chỉ tắt chế độ dừng
                </button>
              )}
              {selectedResumeIds.length > 0 && (
                <button
                  type="button"
                  className="btn primary"
                  disabled={resumeBusy}
                  onClick={() => void handleResume('selected')}
                >
                  Chạy lại đã chọn ({selectedResumeIds.length})
                </button>
              )}
              {emergency.paused_items.length > 0 && (
                <button
                  type="button"
                  className="btn ghost"
                  disabled={resumeBusy}
                  onClick={() => void handleResume('dismiss')}
                >
                  Bỏ qua, không chạy lại
                </button>
              )}
              {emergency.paused_items.length > 0 && (
                <button
                  type="button"
                  className="btn primary"
                  disabled={resumeBusy}
                  onClick={() => void handleResume('all')}
                >
                  Chạy lại tất cả ({emergency.paused_items.length})
                </button>
              )}
              {!emergency.active && emergency.paused_items.length === 0 && (
                <button type="button" className="btn" onClick={() => setResumeModalOpen(false)}>
                  Đóng
                </button>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Command Palette (Ctrl+K) */}
      <Dialog open={searchOpen} onOpenChange={setSearchOpen}>
        <DialogContent
          title="Tìm kiếm lệnh"
          description="Tìm nhanh trang, dự án hoặc phiếu công việc (Ctrl+K · Esc để đóng)."
        >
          <input
            className="field"
            autoFocus
            placeholder="Tìm trang, mã SG-001, dự án hoặc hành động…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          <div className="stack" style={{ gap: 12, maxHeight: 360, overflowY: 'auto' }}>
            <div>
              <div className="eyebrow" style={{ marginBottom: 6 }}>
                Điều hướng ({filteredPages.length})
              </div>
              {filteredPages.map((r) => {
                const Icon = r.icon;
                return (
                  <button
                    key={r.to}
                    type="button"
                    className="v2-nav-item"
                    onClick={() => {
                      setSearchOpen(false);
                      navigate(r.to);
                    }}
                  >
                    <Icon className="icon" />
                    <span className="grow">{r.label}</span>
                    <ArrowRight className="icon" style={{ width: 14, height: 14 }} />
                  </button>
                );
              })}
            </div>
            {filteredProjects.length > 0 && (
              <div>
                <div className="eyebrow" style={{ marginBottom: 6 }}>
                  Dự án ({filteredProjects.length})
                </div>
                {filteredProjects.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="v2-nav-item"
                    onClick={() => {
                      setSearchOpen(false);
                      navigate(`/projects/${p.id}`);
                    }}
                  >
                    <FolderKanban className="icon" />
                    <span className="grow">{p.name}</span>
                    <span className="tiny muted">{p.code}</span>
                  </button>
                ))}
              </div>
            )}
            {filteredTasks.length > 0 && (
              <div>
                <div className="eyebrow" style={{ marginBottom: 6 }}>
                  Phiếu công việc ({filteredTasks.length})
                </div>
                {filteredTasks.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className="v2-nav-item"
                    onClick={() => {
                      setSearchOpen(false);
                      navigate(`/tasks?task=${encodeURIComponent(t.code)}`);
                    }}
                  >
                    <Columns3 className="icon" />
                    <span className="grow">{t.title}</span>
                    <span className="tiny muted">{t.code}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <ApprovalPopupModal
        pendingApprovals={pendingApprovals}
        autoEnabled={autoEnabled}
        autoDelayMinutes={autoDelayMinutes}
        autoScope={autoScope}
        reopenSignal={reopenPopupSignal}
        onUpdated={() => void loadShellData()}
      />
    </div>
  );
}
