import React, { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Activity,
  Building2,
  CalendarClock,
  Check,
  Copy,
  Cpu,
  Network,
  Pause,
  Play,
  Plus,
  ShieldCheck,
  Trash2,
  Wallet,
} from 'lucide-react';
import { api } from '@/lib/api';
import { AiGatewayPanel } from '@/components/settings/AiGatewayPanel';
import { SystemHealthPanel } from '@/components/settings/SystemHealthPanel';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { formatDateVi, formatTimeVi } from '@/lib/utils';
import type {
  Company,
  CompanySettings,
  Department,
  ScheduleItem,
  WorkerMetrics,
  WorkerRecord,
} from '@/types';

type SettingsSection = 'company' | 'governance' | 'worker' | 'gateway' | 'schedules' | 'budget' | 'health';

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

function formatDurationVi(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '—';
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} giây`;
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return rem > 0 ? `${mins} phút ${rem} giây` : `${mins} phút`;
}

/** Format integer VND with dot thousand separators: 5000000 -> "5.000.000" */
function formatVndDots(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  return Math.round(value)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function parseVndInput(raw: string): number {
  const digits = raw.replace(/\D/g, '');
  if (!digits) return 0;
  return Number(digits);
}

export function SettingsPage() {
  const { showToast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  const initialSection = (): SettingsSection => {
    const t = searchParams.get('tab');
    if (t === 'worker' || t === 'gateway' || t === 'governance' || t === 'schedules' || t === 'budget' || t === 'health') return t;
    return 'company';
  };

  const [section, setSection] = useState<SettingsSection>(initialSection);
  const [company, setCompany] = useState<Company | null>(null);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [settings, setSettings] = useState<CompanySettings | null>(null);
  const [workers, setWorkers] = useState<WorkerRecord[]>([]);
  const [mode, setMode] = useState<'postgres'>('postgres');
  const [saving, setSaving] = useState(false);

  // Editable fields
  const [companyName, setCompanyName] = useState('SocGO');
  const [workspaceName, setWorkspaceName] = useState('SocGO AI Official');
  const [timezone, setTimezone] = useState('Asia/Bangkok (UTC+7)');
  const [language, setLanguage] = useState('Tiếng Việt');
  const [allowHire, setAllowHire] = useState(true);
  const [autoLearning, setAutoLearning] = useState(true);
  const [monthlyBudget, setMonthlyBudget] = useState(5000000);
  const [alertThreshold, setAlertThreshold] = useState(80);
  const [schedules, setSchedules] = useState<ScheduleItem[]>([]);
  const [workerEnabled, setWorkerEnabled] = useState(true);
  const [autoCeo, setAutoCeo] = useState(true);
  const [autoApproveAll, setAutoApproveAll] = useState(true);
  const [autoApproveScope, setAutoApproveScope] = useState<'all' | 'yellow_only' | 'full'>('all');
  const [maxRework, setMaxRework] = useState(2);
  const [maxConcurrency, setMaxConcurrency] = useState(3);
  const [monitorIntervalMinutes, setMonitorIntervalMinutes] = useState(15);
  const [workerMetrics, setWorkerMetrics] = useState<WorkerMetrics>({
    active_task_count: 0,
    avg_duration_sec: null,
    completed_runs_count: 0,
  });

  // New schedule quick add
  const [newSchName, setNewSchName] = useState('');
  const [newSchCron, setNewSchCron] = useState('');
  const [newSchOwner, setNewSchOwner] = useState('AI CEO');

  // Sync URL query param -> section
  useEffect(() => {
    const t = searchParams.get('tab');
    if (t === 'worker' || t === 'gateway' || t === 'governance' || t === 'schedules' || t === 'budget') {
      setSection(t);
    } else if (!t) {
      setSection('company');
    }
  }, [searchParams]);

  const selectSection = (next: SettingsSection) => {
    setSection(next);
    if (next === 'company') {
      setSearchParams({});
    } else {
      setSearchParams({ tab: next });
    }
  };

  const loadData = useCallback(async () => {
    try {
      const [res, wRes] = await Promise.all([
        api.getSettings(),
        api.listWorkers().catch(() => ({
          data: [],
          settings: {
            worker_enabled: true,
            max_rework: 2,
            auto_ceo: true,
            max_concurrency: 3,
            monitor_interval_minutes: 15,
          },
          metrics: { active_task_count: 0, avg_duration_sec: null, completed_runs_count: 0 },
        })),
      ]);
      setCompany(res.company);
      setDepartments(res.departments);
      setSettings(res.settings);
      setWorkers(wRes.data);
      setMode(res.mode);
      setCompanyName(res.company.name);
      setWorkspaceName(res.settings.workspace_name);
      setTimezone(res.settings.timezone);
      setLanguage(res.settings.language);
      setAllowHire(res.settings.allow_ceo_hire);
      setAutoLearning(res.settings.auto_learning);
      setMonthlyBudget(res.settings.monthly_budget);
      setAlertThreshold(res.settings.alert_threshold);
      setSchedules(res.settings.schedules || []);
      setWorkerEnabled(res.settings.worker_enabled ?? wRes.settings.worker_enabled ?? true);
      setAutoCeo(res.settings.auto_ceo ?? wRes.settings.auto_ceo ?? true);
      setAutoApproveAll(res.settings.auto_approve_all ?? true);
      setAutoApproveScope(
        res.settings.auto_approve_scope === 'full'
          ? 'full'
          : res.settings.auto_approve_scope === 'yellow_only'
          ? 'yellow_only'
          : 'all'
      );
      setMaxRework(res.settings.max_rework ?? wRes.settings.max_rework ?? 2);
      setMaxConcurrency(res.settings.max_concurrency ?? wRes.settings.max_concurrency ?? 3);
      setMonitorIntervalMinutes(
        res.settings.monitor_interval_minutes ?? wRes.settings.monitor_interval_minutes ?? 15
      );
      if (wRes.metrics) {
        setWorkerMetrics(wRes.metrics);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải cấu hình.');
    }
  }, [showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useRealtime(['workers', 'settings', 'tasks', 'agents'], loadData);

  const handleSave = async () => {
    setSaving(true);
    try {
      await api.updateSettings({
        company_name: companyName.trim() || 'SocGO',
        workspace_name: workspaceName.trim() || 'SocGO AI Official',
        timezone,
        language,
        allow_ceo_hire: allowHire,
        auto_learning: autoLearning,
        monthly_budget: Number(monthlyBudget) || 0,
        alert_threshold: Math.min(100, Math.max(1, Number(alertThreshold) || 80)),
        schedules,
        worker_enabled: workerEnabled,
        auto_ceo: autoCeo,
        max_rework: Math.min(10, Math.max(0, Number(maxRework) || 2)),
        max_concurrency: Math.min(10, Math.max(1, Number(maxConcurrency) || 3)),
        monitor_interval_minutes: Math.min(1440, Math.max(1, Number(monitorIntervalMinutes) || 15)),
      });
      await loadData();
      showToast('Đã lưu toàn bộ cấu hình hệ thống.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Lưu cấu hình thất bại.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleWorkerEnabled = async () => {
    const next = !workerEnabled;
    setWorkerEnabled(next);
    try {
      await api.updateSettings({ worker_enabled: next });
      await loadData();
      showToast(
        next ? 'Đã kích hoạt lại toàn bộ SocGO AI Worker.' : 'Đã tạm dừng toàn bộ SocGO AI Worker.'
      );
    } catch (err) {
      setWorkerEnabled(!next);
      showToast(err instanceof Error ? err.message : 'Không thể cập nhật trạng thái Worker.');
    }
  };

  const handleToggleAutoCeo = async (next: boolean) => {
    setAutoCeo(next);
    try {
      await api.updateSettings({ auto_ceo: next });
      showToast(next ? 'Đã bật AI CEO tự động lập kế hoạch.' : 'Đã tắt AI CEO tự động.');
    } catch (err) {
      setAutoCeo(!next);
      showToast(err instanceof Error ? err.message : 'Không thể cập nhật AI CEO tự động.');
    }
  };

  const handleToggleAutoApproveAll = async (next: boolean) => {
    setAutoApproveAll(next);
    try {
      await api.updateSettings({ auto_approve_all: next });
      showToast(
        next
          ? 'Đã bật Tự động duyệt: mọi yêu cầu phê duyệt sẽ được duyệt ngay, không cần anh bấm.'
          : 'Đã tắt Tự động duyệt: các yêu cầu sẽ chờ anh duyệt.'
      );
    } catch (err) {
      setAutoApproveAll(!next);
      showToast(err instanceof Error ? err.message : 'Không thể cập nhật Tự động duyệt.');
    }
  };

  const handleChangeAutoApproveScope = async (nextScope: 'all' | 'yellow_only' | 'full') => {
    const prev = autoApproveScope;
    setAutoApproveScope(nextScope);
    try {
      await api.updateSettings({
        auto_approve_all: true,
        auto_approve_scope: nextScope,
        ...(nextScope === 'full' ? { auto_approve_delay_minutes: 0 } : {}),
      });
      setAutoApproveAll(true);
      showToast(
        nextScope === 'full'
          ? 'Đã bật Tự duyệt toàn bộ: công việc được giao chạy thẳng, không hỏi duyệt lại lần nào nữa.'
          : nextScope === 'yellow_only'
          ? 'Chỉ tự duyệt Mức vàng; Mức đỏ luôn chờ Giám đốc duyệt.'
          : 'Áp dụng tự duyệt cho tất cả yêu cầu theo thời gian chờ.'
      );
    } catch (err) {
      setAutoApproveScope(prev);
      showToast(err instanceof Error ? err.message : 'Không thể cập nhật phạm vi Tự động duyệt.');
    }
  };

  const handleUpdateMaxConcurrency = async (value: number) => {
    const clamped = Math.min(10, Math.max(1, Math.round(value) || 3));
    setMaxConcurrency(clamped);
    try {
      await api.updateSettings({ max_concurrency: clamped });
      showToast(`Đã cập nhật chạy song song tối đa ${clamped} việc cùng lúc.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể cập nhật số việc chạy song song.');
    }
  };

  const handleUpdateMonitorInterval = async (value: number) => {
    const clamped = Math.min(1440, Math.max(1, Math.round(value) || 15));
    setMonitorIntervalMinutes(clamped);
    try {
      await api.updateSettings({ monitor_interval_minutes: clamped });
      showToast(`Đã cập nhật chu kỳ giám sát CEO mỗi ${clamped} phút.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể cập nhật chu kỳ giám sát.');
    }
  };

  const handleDeptRename = (dept: Department, nextName: string) => {
    setDepartments((prev) => prev.map((d) => (d.id === dept.id ? { ...d, name: nextName } : d)));
  };

  const commitDeptRename = async (dept: Department) => {
    if (!dept.name.trim()) return;
    try {
      await api.updateDepartment(dept.id, { name: dept.name.trim() });
      showToast(`Đã cập nhật tên phòng "${dept.name.trim()}".`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể đổi tên phòng.');
    }
  };

  const toggleDeptStatus = async (dept: Department) => {
    const isOn = (dept.status ?? 'active') === 'active';
    const nextStatus: 'active' | 'inactive' = isOn ? 'inactive' : 'active';
    try {
      await api.updateDepartment(dept.id, { status: nextStatus });
      await loadData();
      showToast(
        nextStatus === 'inactive'
          ? `Đã tắt phòng "${dept.name}" (OFF).`
          : `Đã bật lại phòng "${dept.name}" (ON).`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể đổi trạng thái phòng ban.');
    }
  };

  const addSchedule = () => {
    if (!newSchName.trim() || !newSchCron.trim()) {
      showToast('Nhập tên lịch và khung giờ vận hành.');
      return;
    }
    setSchedules((prev) => [
      ...prev,
      {
        id: `sch-${Date.now()}`,
        name: newSchName.trim(),
        cron: newSchCron.trim(),
        owner: newSchOwner.trim() || 'AI CEO',
        enabled: true,
      },
    ]);
    setNewSchName('');
    setNewSchCron('');
  };

  const toggleSchedule = (id: string) => {
    setSchedules((prev) => prev.map((s) => (s.id === id ? { ...s, enabled: !s.enabled } : s)));
  };

  const removeSchedule = (id: string) => {
    setSchedules((prev) => prev.filter((s) => s.id !== id));
  };

  const copyCompanyId = () => {
    if (!company?.id) return;
    navigator.clipboard?.writeText(company.id).then(() => {
      showToast('Đã sao chép mã doanh nghiệp.');
    });
  };

  const onlineWorkerCount = workers.filter((w) => w.computed_status === 'online').length;
  const alertAmountVnd = Math.round((monthlyBudget * alertThreshold) / 100);

  const navItems: {
    key: SettingsSection;
    label: string;
    desc: string;
    icon: React.ComponentType<{ className?: string }>;
    badge?: string;
    badgeLive?: boolean;
  }[] = [
    {
      key: 'company',
      label: 'Doanh nghiệp & Phòng ban',
      desc: 'Hồ sơ công ty, múi giờ, phòng ban',
      icon: Building2,
    },
    {
      key: 'governance',
      label: 'AI CEO & Phân quyền',
      desc: 'Điều phối và chính sách phê duyệt',
      icon: ShieldCheck,
    },
    {
      key: 'worker',
      label: 'AI Worker tự động',
      desc: 'Tiến trình song song & máy kết nối',
      icon: Cpu,
      badge: `${onlineWorkerCount} online`,
      badgeLive: onlineWorkerCount > 0,
    },
    {
      key: 'gateway',
      label: 'AI Gateway',
      desc: 'Kết nối Claude, GPT, Gemini, AI Flow, HappyWan & hạn mức',
      icon: Network,
    },
    {
      key: 'schedules',
      label: 'Lịch vận hành',
      desc: 'Lịch định kỳ lưu trong hệ thống',
      icon: CalendarClock,
      badge: schedules.length > 0 ? String(schedules.length) : undefined,
    },
    {
      key: 'budget',
      label: 'Ngân sách & Nhật ký',
      desc: 'Hạn mức tháng và kiểm toán',
      icon: Wallet,
    },
    {
      key: 'health',
      label: 'Kiểm tra hệ thống',
      desc: 'Sức khỏe AI, lịch sử tự kiểm tra & chạy ngay',
      icon: Activity,
    },
  ];

  return (
    <div className="zo-page">
      {/* Executive Header */}
      <header className="zo-head">
        <div>
          <div className="row wrap" style={{ gap: 10 }}>
            <h1>Cấu hình hệ thống</h1>
            <span className={`zo-state-pill ${mode === 'postgres' ? 'live' : ''}`}>
              <i />
              PostgreSQL DB
            </span>
          </div>
          <p className="muted small" style={{ marginTop: 4 }}>
            Quản trị tập trung thông tin doanh nghiệp, phòng ban, phân quyền AI CEO, Worker và ngân sách.
          </p>
        </div>

        <button type="button" className="btn primary" onClick={handleSave} disabled={saving}>
          <Check className="icon" />
          {saving ? 'Đang lưu...' : 'Lưu cấu hình'}
        </button>
      </header>

      {/* Scientific Left-Nav + Content Layout */}
      <div className="st-layout">
        <aside className="st-sidebar" aria-label="Danh mục cấu hình">
          <nav className="st-nav">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = section === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  className={`st-nav-item ${active ? 'active' : ''}`}
                  onClick={() => selectSection(item.key)}
                >
                  <span className="st-nav-ico">
                    <Icon className="icon" />
                  </span>
                  <span className="st-nav-text">
                    <span className="st-nav-title-row">
                      <strong>{item.label}</strong>
                      {item.badge && (
                        <span className={`st-nav-pill ${item.badgeLive ? 'live' : ''}`}>
                          {item.badge}
                        </span>
                      )}
                    </span>
                    <span className="st-nav-desc">{item.desc}</span>
                  </span>
                </button>
              );
            })}
          </nav>

          {settings?.updated_at && (
            <div className="st-side-meta">
              <span>Lưu gần nhất</span>
              <strong>
                {formatTimeVi(settings.updated_at)} · {formatDateVi(settings.updated_at)}
              </strong>
            </div>
          )}
        </aside>

        {/* Active Settings Content */}
        <div className="st-content">
          {section === 'company' && (
            <>
              <section className="st-panel">
                <header className="st-panel-head">
                  <div>
                    <h2>Thông tin doanh nghiệp</h2>
                    <p className="tiny muted">Định danh không gian điều hành và chuẩn hiển thị thời gian.</p>
                  </div>
                </header>

                <div className="st-panel-body">
                  <div className="st-form-grid2">
                    <label className="st-field">
                      <span>Tên công ty</span>
                      <input
                        className="field"
                        value={companyName}
                        onChange={(e) => setCompanyName(e.target.value)}
                      />
                    </label>
                    <label className="st-field">
                      <span>Tên workspace</span>
                      <input
                        className="field"
                        value={workspaceName}
                        onChange={(e) => setWorkspaceName(e.target.value)}
                      />
                    </label>
                    <label className="st-field">
                      <span>Múi giờ hệ thống</span>
                      <select
                        className="field"
                        value={timezone}
                        onChange={(e) => setTimezone(e.target.value)}
                      >
                        <option value="Asia/Bangkok (UTC+7)">Asia/Bangkok (UTC+7)</option>
                        <option value="UTC">UTC</option>
                      </select>
                    </label>
                    <label className="st-field">
                      <span>Ngôn ngữ giao diện</span>
                      <select
                        className="field"
                        value={language}
                        onChange={(e) => setLanguage(e.target.value)}
                      >
                        <option value="Tiếng Việt">Tiếng Việt</option>
                        <option value="English">English</option>
                      </select>
                    </label>
                  </div>

                  {company && (
                    <div className="st-id-row">
                      <div>
                        <span className="tiny muted">Mã doanh nghiệp (Tenant ID)</span>
                        <code className="st-code-val">{company.id}</code>
                      </div>
                      <button type="button" className="btn ghost sm" onClick={copyCompanyId}>
                        <Copy style={{ width: 13, height: 13 }} />
                        Sao chép
                      </button>
                    </div>
                  )}
                </div>
              </section>

              <section className="st-panel">
                <header className="st-panel-head">
                  <div>
                    <h2>Phòng ban ({departments.length})</h2>
                    <p className="tiny muted">Đổi tên nhanh hoặc bật/tắt trạng thái hiển thị từng phòng.</p>
                  </div>
                  <Link to="/people" className="zo-text-link">
                    Sơ đồ tổ chức ↗
                  </Link>
                </header>

                <div className="st-dept-list">
                  {departments.map((d) => {
                    const color =
                      (d.color && DEPT_COLORS[d.color]) || DEPT_COLORS[d.code] || '#0056e0';
                    const isOn = (d.status ?? 'active') === 'active';
                    return (
                      <div key={d.id} className={`st-dept-row ${!isOn ? 'is-off' : ''}`}>
                        <span className="pp-dept-dot" style={{ background: isOn ? color : '#94a3b8' }} />
                        <code className="st-dept-slug">{d.code}</code>
                        <input
                          className="field grow"
                          aria-label={`Tên phòng ${d.code}`}
                          value={d.name}
                          onChange={(e) => handleDeptRename(d, e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              commitDeptRename(d);
                            }
                          }}
                        />
                        <button type="button" className="btn sm" onClick={() => commitDeptRename(d)}>
                          Lưu tên
                        </button>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={isOn}
                          className={`org3d-dept-switch ${isOn ? 'is-on' : ''}`}
                          title={isOn ? `Đang bật · Bấm để tắt ${d.name}` : `Đang tắt · Bấm để bật ${d.name}`}
                          onClick={() => toggleDeptStatus(d)}
                        >
                          <span className="org3d-dept-switch-knob" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </section>
            </>
          )}

          {section === 'governance' && (
            <>
              <section className="st-panel">
                <header className="st-panel-head">
                  <div>
                    <h2>AI CEO & Quyền điều phối</h2>
                    <p className="tiny muted">Kiểm soát phạm vi tự chủ và khả năng mở rộng đội ngũ của AI CEO.</p>
                  </div>
                </header>

                <div className="st-rows">
                  <div className="st-row">
                    <div>
                      <strong>Một AI CEO duy nhất cấp công ty</strong>
                      <p className="tiny muted">Giám đốc chỉ giao tiếp qua 1 đầu mối, không tạo thêm CEO ngang cấp.</p>
                    </div>
                    <span className="badge blue">Mặc định</span>
                  </div>

                  <div className="st-row">
                    <div>
                      <strong>Cho phép AI CEO tuyển nhân sự AI mới</strong>
                      <p className="tiny muted">AI CEO có thể đề xuất và bổ sung nhân sự chuyên môn khi dự án cần.</p>
                    </div>
                    <input
                      className="switch"
                      type="checkbox"
                      aria-label="Cho phép AI CEO tuyển nhân sự AI mới"
                      checked={allowHire}
                      onChange={(e) => setAllowHire(e.target.checked)}
                    />
                  </div>

                  <div className="st-row">
                    <div>
                      <strong>Tự học từ công việc đã nghiệm thu</strong>
                      <p className="tiny muted">Tự động đúc kết bài học vào Kho tri thức (cần xác minh trước khi áp dụng).</p>
                    </div>
                    <input
                      className="switch"
                      type="checkbox"
                      aria-label="Tự học từ công việc đã nghiệm thu"
                      checked={autoLearning}
                      onChange={(e) => setAutoLearning(e.target.checked)}
                    />
                  </div>
                </div>
              </section>

              <section className="st-panel">
                <header className="st-panel-head">
                  <div>
                    <h2>Chính sách phê duyệt 3 mức</h2>
                    <p className="tiny muted">Cơ chế cưỡng chế trực tiếp ở tầng máy chủ để bảo vệ các thao tác rủi ro.</p>
                  </div>
                </header>

                <div className="st-policy-grid">
                  <div className="st-policy-card green">
                    <div className="between">
                      <strong>Mức xanh · Tự thực thi</strong>
                      <span className="badge green">Bật</span>
                    </div>
                    <p className="tiny muted">
                      Việc nội bộ trong phạm vi đã cấp quyền; tự động thực thi và ghi nhật ký.
                    </p>
                  </div>

                  <div className="st-policy-card amber">
                    <div className="between">
                      <strong>Mức vàng · Cần duyệt</strong>
                      <span className="badge yellow">Bắt buộc</span>
                    </div>
                    <p className="tiny muted">
                      Mở rộng phạm vi dự án, vượt giới hạn vòng làm lại hoặc yêu cầu quyền mới.
                    </p>
                  </div>

                  <div className="st-policy-card red">
                    <div className="between">
                      <strong>Mức đỏ · Chặn thực thi</strong>
                      <span className="badge red">Cưỡng chế</span>
                    </div>
                    <p className="tiny muted">
                      Chi ngân sách, đăng bài/nhắn tin ra ngoài; chặn chạy cho tới khi Giám đốc duyệt.
                    </p>
                  </div>
                </div>
              </section>
            </>
          )}

          {section === 'worker' && (
            <>
              {/* Unified 3-Cell Worker Metric Ledger */}
              <section className="st-worker-ledger" aria-label="Chỉ số vận hành Worker">
                <div className="zo-ledger-cell">
                  <div className="zo-ledger-label">Đang chạy song song</div>
                  <div className="zo-ledger-val">
                    {workerMetrics.active_task_count}
                    <span className="zo-ledger-denom"> / {maxConcurrency} việc</span>
                  </div>
                  <div className="zo-ledger-sub">Tiến trình độc lập theo phiếu đủ điều kiện</div>
                </div>

                <div className="zo-ledger-cell">
                  <div className="zo-ledger-label">Thời gian TB / việc</div>
                  <div className="zo-ledger-val">
                    {formatDurationVi(workerMetrics.avg_duration_sec)}
                  </div>
                  <div className="zo-ledger-sub">
                    Trên {workerMetrics.completed_runs_count} lượt hoàn thành
                  </div>
                </div>

                <div className="zo-ledger-cell">
                  <div className="zo-ledger-label">Máy Worker trực tuyến</div>
                  <div className="zo-ledger-val">
                    {onlineWorkerCount}
                    <span className="zo-ledger-denom"> / {workers.length} máy</span>
                  </div>
                  <div className="zo-ledger-sub">Thực thi Sonnet (10p) · Kiểm tra Haiku (3p)</div>
                </div>
              </section>

              <section className="st-panel">
                <header className="st-panel-head">
                  <div>
                    <h2>Điều khiển SocGO AI Worker</h2>
                    <p className="tiny muted">
                      Thực thi cục bộ qua CLI đã đăng nhập (Claude Code, Codex, Gemini) — không dùng API trả phí.
                    </p>
                  </div>
                  <button
                    type="button"
                    className={`btn sm ${workerEnabled ? 'danger' : 'primary'}`}
                    onClick={handleToggleWorkerEnabled}
                  >
                    {workerEnabled ? <Pause style={{ width: 14, height: 14 }} /> : <Play style={{ width: 14, height: 14 }} />}
                    {workerEnabled ? 'Tạm dừng Worker' : 'Tiếp tục Worker'}
                  </button>
                </header>

                <div className="st-rows">
                  <div className="st-row">
                    <div>
                      <strong>Trạng thái vận hành</strong>
                      <p className="tiny muted">
                        Khi tạm dừng, Worker ngừng nhận phiếu mới và ngừng Auto-CEO cho tới khi bật lại.
                      </p>
                    </div>
                    <span className={`badge ${workerEnabled ? 'green' : 'yellow'}`}>
                      {workerEnabled ? 'Đang bật' : 'Đang tạm dừng'}
                    </span>
                  </div>

                  <div className="st-row">
                    <div>
                      <strong>AI CEO tự động lập kế hoạch (Auto-CEO)</strong>
                      <p className="tiny muted">
                        Tự đọc chỉ đạo mới của Giám đốc và trả về kế hoạch chờ phê duyệt.
                      </p>
                    </div>
                    <input
                      className="switch"
                      type="checkbox"
                      aria-label="Bật tắt AI CEO tự động"
                      checked={autoCeo}
                      onChange={(e) => handleToggleAutoCeo(e.target.checked)}
                    />
                  </div>

                  <div className="st-row">
                    <div>
                      <strong>Tự động duyệt yêu cầu</strong>
                      <p className="tiny muted">
                        Bật để tự duyệt theo thời gian chờ hoặc chọn Tự duyệt toàn bộ (không hỏi duyệt lại lần nào nữa).
                      </p>
                    </div>
                    <div className="row wrap" style={{ gap: 10 }}>
                      {autoApproveAll && (
                        <select
                          className="tasks-select"
                          aria-label="Phạm vi tự động duyệt"
                          value={autoApproveScope}
                          onChange={(e) =>
                            void handleChangeAutoApproveScope(e.target.value as 'all' | 'yellow_only' | 'full')
                          }
                        >
                          <option value="full">Tự duyệt toàn bộ (Không hỏi lại)</option>
                          <option value="all">Tất cả (Đỏ &amp; Vàng)</option>
                          <option value="yellow_only">Chỉ Mức vàng</option>
                        </select>
                      )}
                      <input
                        className="switch"
                        type="checkbox"
                        aria-label="Bật tắt tự động duyệt tất cả"
                        checked={autoApproveAll}
                        onChange={(e) => handleToggleAutoApproveAll(e.target.checked)}
                      />
                    </div>
                  </div>

                  <div className="st-row">
                    <div>
                      <strong>Số việc chạy song song tối đa</strong>
                      <p className="tiny muted">
                        Nhận đồng thời tối đa N phiếu đã thỏa điều kiện phụ thuộc (1 – 10).
                      </p>
                    </div>
                    <input
                      type="number"
                      min={1}
                      max={10}
                      className="field st-num-input"
                      aria-label="Số việc chạy song song tối đa"
                      value={maxConcurrency}
                      onChange={(e) => setMaxConcurrency(Number(e.target.value))}
                      onBlur={(e) => handleUpdateMaxConcurrency(Number(e.target.value))}
                    />
                  </div>

                  <div className="st-row">
                    <div>
                      <strong>Giới hạn vòng làm lại tối đa</strong>
                      <p className="tiny muted">
                        Vượt ngưỡng này phiếu tự chuyển Bị chặn và gửi yêu cầu vàng để Giám đốc xem.
                      </p>
                    </div>
                    <input
                      type="number"
                      min={0}
                      max={10}
                      className="field st-num-input"
                      aria-label="Giới hạn vòng làm lại tối đa"
                      value={maxRework}
                      onChange={(e) => setMaxRework(Number(e.target.value))}
                    />
                  </div>

                  <div className="st-row">
                    <div>
                      <strong>Chu kỳ AI CEO giám sát định kỳ (phút)</strong>
                      <p className="tiny muted">
                        Quét sự cố bằng mã nguồn (0 token LLM); chỉ gọi AI CEO khi có phiếu kẹt, lỗi hoặc quá hạn.
                      </p>
                    </div>
                    <input
                      type="number"
                      min={1}
                      max={1440}
                      className="field st-num-input"
                      aria-label="Chu kỳ giám sát CEO (phút)"
                      value={monitorIntervalMinutes}
                      onChange={(e) => setMonitorIntervalMinutes(Number(e.target.value))}
                      onBlur={(e) => handleUpdateMonitorInterval(Number(e.target.value))}
                    />
                  </div>
                </div>
              </section>

              <section className="st-panel">
                <header className="st-panel-head">
                  <div>
                    <h2>Máy Worker đã kết nối ({workers.length})</h2>
                    <p className="tiny muted">Cập nhật nhịp tim tự động mỗi 30 giây.</p>
                  </div>
                </header>

                {workers.length === 0 ? (
                  <div className="agp-empty">
                    Chưa có Worker nào đăng ký. Chạy <code>start-worker.bat</code> hoặc{' '}
                    <code>npm run worker</code> để kết nối.
                  </div>
                ) : (
                  <div className="st-rows">
                    {workers.map((w) => {
                      const st = w.computed_status || w.status;
                      const badgeCls = st === 'online' ? 'green' : st === 'paused' ? 'yellow' : '';
                      const label =
                        st === 'online' ? 'Trực tuyến' : st === 'paused' ? 'Tạm dừng' : 'Ngoại tuyến';
                      return (
                        <div key={w.id} className="st-row">
                          <div className="row" style={{ gap: 12, alignItems: 'flex-start' }}>
                            <span className="st-worker-ico">
                              <Cpu style={{ width: 16, height: 16 }} />
                            </span>
                            <div>
                              <div className="row wrap" style={{ gap: 8 }}>
                                <strong>{w.name}</strong>
                                <span className={`badge ${badgeCls}`}>{label}</span>
                              </div>
                              <p className="tiny muted" style={{ marginTop: 3 }}>
                                CLI: {w.tools.length > 0 ? w.tools.join(' · ') : 'Chưa phát hiện'} ·
                                Nhịp cuối {formatTimeVi(w.last_seen_at)} {formatDateVi(w.last_seen_at)}
                              </p>
                              <p className="tiny muted" style={{ marginTop: 2 }}>
                                {w.active_tasks && w.active_tasks.length > 0 ? (
                                  <>
                                    Đang chạy {w.active_tasks.length} việc:{' '}
                                    {w.active_tasks.map((at, idx) => (
                                      <React.Fragment key={at.id}>
                                        {idx > 0 ? ', ' : ''}
                                        <Link className="agp-inline-link" to={`/tasks?task=${at.code}`}>
                                          {at.code} – {at.title}
                                        </Link>
                                      </React.Fragment>
                                    ))}
                                  </>
                                ) : w.current_task ? (
                                  <>
                                    Đang xử lý:{' '}
                                    <Link
                                      className="agp-inline-link"
                                      to={`/tasks?task=${w.current_task.code}`}
                                    >
                                      {w.current_task.code} – {w.current_task.title}
                                    </Link>
                                  </>
                                ) : (
                                  'Đang rảnh, sẵn sàng nhận phiếu mới'
                                )}
                              </p>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </>
          )}

          {section === 'gateway' && <AiGatewayPanel />}

          {section === 'schedules' && (
            <section className="st-panel">
              <header className="st-panel-head">
                <div>
                  <h2>Lịch vận hành định kỳ</h2>
                  <p className="tiny muted">
                    Lưu cấu hình lịch vận hành vào cơ sở dữ liệu (chưa bật tự chạy nền tự động).
                  </p>
                </div>
                <span className="badge yellow">Chỉ lưu cấu hình</span>
              </header>

              <div className="st-panel-body">
                {schedules.length === 0 ? (
                  <div className="st-empty-inline">
                    Chưa có lịch định kỳ nào. Thêm lịch mẫu ở dòng dưới rồi nhấn <b>Lưu cấu hình</b>.
                  </div>
                ) : (
                  <div className="st-rows" style={{ marginBottom: 14 }}>
                    {schedules.map((sch) => (
                      <div key={sch.id} className="st-row">
                        <div className="grow">
                          <strong>{sch.name}</strong>
                          <p className="tiny muted">
                            {sch.cron} · Phụ trách: {sch.owner}
                          </p>
                        </div>
                        <div className="row" style={{ gap: 8 }}>
                          <input
                            className="switch"
                            type="checkbox"
                            aria-label={`Bật/tắt lịch ${sch.name}`}
                            checked={sch.enabled}
                            onChange={() => toggleSchedule(sch.id)}
                          />
                          <button
                            type="button"
                            className="org3d-room-act"
                            aria-label="Xóa lịch"
                            onClick={() => removeSchedule(sch.id)}
                          >
                            <Trash2 style={{ width: 14, height: 14 }} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="st-add-schedule">
                  <input
                    className="field grow"
                    placeholder="Tên lịch mới (VD: Điểm tin sáng thứ 2)"
                    value={newSchName}
                    onChange={(e) => setNewSchName(e.target.value)}
                  />
                  <input
                    className="field"
                    style={{ width: 190 }}
                    placeholder="Khung giờ (VD: 08:30 · T2-T6)"
                    value={newSchCron}
                    onChange={(e) => setNewSchCron(e.target.value)}
                  />
                  <input
                    className="field"
                    style={{ width: 120 }}
                    placeholder="Phụ trách"
                    value={newSchOwner}
                    onChange={(e) => setNewSchOwner(e.target.value)}
                  />
                  <button type="button" className="btn" onClick={addSchedule}>
                    <Plus className="icon" />
                    Thêm lịch
                  </button>
                </div>
              </div>
            </section>
          )}

          {section === 'budget' && (
            <section className="st-panel">
              <header className="st-panel-head">
                <div>
                  <h2>Ngân sách AI & Nhật ký kiểm toán</h2>
                  <p className="tiny muted">Đặt trần chi phí tháng và ngưỡng cảnh báo tự động.</p>
                </div>
              </header>

              <div className="st-panel-body">
                <div className="st-form-grid2">
                  <label className="st-field">
                    <span>Ngân sách AI hàng tháng</span>
                    <div className="st-input-suffix">
                      <input
                        type="text"
                        inputMode="numeric"
                        className="field"
                        aria-label="Ngân sách AI tháng (VNĐ)"
                        value={formatVndDots(monthlyBudget)}
                        onChange={(e) => setMonthlyBudget(parseVndInput(e.target.value))}
                      />
                      <span className="st-suffix">VNĐ</span>
                    </div>
                  </label>

                  <label className="st-field">
                    <span>Ngưỡng cảnh báo sử dụng</span>
                    <div className="st-input-suffix">
                      <input
                        type="number"
                        min={1}
                        max={100}
                        className="field"
                        aria-label="Cảnh báo khi sử dụng (%)"
                        value={alertThreshold}
                        onChange={(e) =>
                          setAlertThreshold(Math.min(100, Math.max(1, Number(e.target.value) || 0)))
                        }
                      />
                      <span className="st-suffix">%</span>
                    </div>
                  </label>
                </div>

                {/* Live formatted budget threshold summary */}
                <div className="st-budget-summary">
                  <div className="between small" style={{ marginBottom: 8 }}>
                    <span className="muted">
                      Cảnh báo khi chi tiêu chạm <b>{alertThreshold}%</b> hạn mức tháng
                    </span>
                    <strong style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--ink)' }}>
                      {formatVndDots(alertAmountVnd)} / {formatVndDots(monthlyBudget)} VNĐ
                    </strong>
                  </div>
                  <div className="pr-progress-track">
                    <i
                      style={{
                        width: `${Math.min(100, Math.max(0, alertThreshold))}%`,
                        background: alertThreshold >= 90 ? '#dc2626' : '#d97706',
                      }}
                    />
                  </div>
                </div>

                <div className="st-rows" style={{ marginTop: 14 }}>
                  <div className="st-row">
                    <div>
                      <strong>Nhật ký hành động & phê duyệt</strong>
                      <p className="tiny muted">
                        Tự động ghi nhận người thực hiện, hành động, lý do và thời điểm trên máy chủ.
                      </p>
                    </div>
                    <span className="badge green">Bắt buộc</span>
                  </div>
                </div>
              </div>
            </section>
          )}

          {section === 'health' && <SystemHealthPanel />}
        </div>
      </div>
    </div>
  );
}
