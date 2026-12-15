import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowUpRight,
  CalendarClock,
  CheckCircle2,
  Clock,
  ExternalLink,
  History,
  Loader2,
  PauseCircle,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  Trash2,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { formatDateVi, formatTimeVi, normalizeVi } from '@/lib/utils';
import type {
  Agent,
  Department,
  RecurringFrequency,
  RecurringTask,
  RecurringTaskRun,
  SocialAccount,
  SocialPlatform,
  SocialPost,
} from '@/types';
import { SocialNav } from './SocialNav';
import { CONTENT_TOPICS, extractTopicAndHashtags } from './socialTopics';

const WEEKDAY_LABELS: Record<number, string> = {
  1: 'T2',
  2: 'T3',
  3: 'T4',
  4: 'T5',
  5: 'T6',
  6: 'T7',
  7: 'CN',
};

const PLATFORM_META: Record<SocialPlatform, { label: string; color: string }> = {
  facebook: { label: 'Facebook', color: '#1877F2' },
  tiktok: { label: 'TikTok', color: '#0f172a' },
  youtube: { label: 'YouTube', color: '#FF0000' },
};

function describeSchedule(rt: RecurringTask): string {
  if (rt.frequency === 'daily') return `Hằng ngày · ${rt.run_time}`;
  if (rt.frequency === 'weekly') {
    const days = (rt.days_of_week || [1]).map((d) => WEEKDAY_LABELS[d] || `T${d + 1}`).join(', ');
    return `Hằng tuần (${days}) · ${rt.run_time}`;
  }
  return `Hằng tháng (ngày ${rt.day_of_month || 1}) · ${rt.run_time}`;
}

function detectSocialPlatform(text: string): SocialPlatform | null {
  const n = normalizeVi(text);
  if (n.includes('facebook') || n.includes('fanpage')) return 'facebook';
  if (n.includes('tiktok')) return 'tiktok';
  if (n.includes('youtube')) return 'youtube';
  return null;
}

function isSocialRecurringTask(rt: RecurringTask): boolean {
  const hay = normalizeVi(`${rt.title} ${rt.description || ''}`);
  return (
    hay.includes('[mxh]') ||
    hay.includes('facebook') ||
    hay.includes('fanpage') ||
    hay.includes('tiktok') ||
    hay.includes('youtube') ||
    hay.includes('mang xa hoi') ||
    hay.includes('dang bai') ||
    hay.includes('lich dang')
  );
}

function formatDateTimeVn(iso: string | null | undefined): string {
  if (!iso) return '—';
  return `${formatTimeVi(iso)} · ${formatDateVi(iso)}`;
}

export function SocialSchedulePage() {
  const { showToast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  const [subTab, setSubTab] = useState<'upcoming' | 'history'>('upcoming');
  const [platformFilter, setPlatformFilter] = useState<'' | SocialPlatform>('');
  const [historyStatusFilter, setHistoryStatusFilter] = useState<'' | 'published' | 'failed'>('');

  const [posts, setPosts] = useState<SocialPost[]>([]);
  const [accounts, setAccounts] = useState<SocialAccount[]>([]);
  const [recurringTasks, setRecurringTasks] = useState<RecurringTask[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [loading, setLoading] = useState(true);
  const [runningId, setRunningId] = useState<string | null>(null);

  // Modal tạo / sửa lịch đăng định kỳ (lưu thẳng vào Việc định kỳ)
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [formPlatform, setFormPlatform] = useState<SocialPlatform>('facebook');
  const [formAccountId, setFormAccountId] = useState('');
  const [formTitle, setFormTitle] = useState('');
  const [formDesc, setFormDesc] = useState('');
  const [formFreq, setFormFreq] = useState<RecurringFrequency>('weekly');
  const [formDays, setFormDays] = useState<number[]>([1, 3, 5]);
  const [formDayOfMonth, setFormDayOfMonth] = useState(1);
  const [formRunTime, setFormRunTime] = useState('09:00');
  const [formEnabled, setFormEnabled] = useState(true);
  const [formContentMode, setFormContentMode] = useState<'topic' | 'post' | 'ai'>('topic');
  const [formTopic, setFormTopic] = useState<string>('');
  const [formPostId, setFormPostId] = useState<string>('');

  // Modal hẹn giờ đăng 1 lần cho 1 bài từ Kho nội dung (?postId=...)
  const [oneOffPost, setOneOffPost] = useState<SocialPost | null>(null);
  const [oneOffAccountId, setOneOffAccountId] = useState('');
  const [oneOffDateTime, setOneOffDateTime] = useState('');
  const [savingOneOff, setSavingOneOff] = useState(false);

  // Modal xem lịch sử chạy của 1 lịch định kỳ
  const [runsOpen, setRunsOpen] = useState(false);
  const [runsTitle, setRunsTitle] = useState('');
  const [runsList, setRunsList] = useState<RecurringTaskRun[]>([]);
  const [runsLoading, setRunsLoading] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const [postList, accList, rtList, agentRes] = await Promise.all([
        api.socialListPosts(),
        api.socialListAccounts(),
        api.listRecurringTasks().catch(() => []),
        api.listAgents().catch(() => ({ data: [] as Agent[], departments: [] as Department[] })),
      ]);
      setPosts(postList);
      setAccounts(accList);
      setRecurringTasks(rtList);
      setDepartments(agentRes.departments || []);
      setAgents(agentRes.data || []);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không tải được dữ liệu Lịch đăng.');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useRealtime(['social_posts', 'social_accounts', 'tasks', 'projects'], loadData);

  // Khi bấm "Đưa sang Lịch đăng" từ Kho nội dung (/social/schedule?postId=...) → mở ngay modal hẹn giờ cho bài đó
  useEffect(() => {
    const pid = searchParams.get('postId');
    if (!pid || posts.length === 0) return;
    const found = posts.find((p) => p.id === pid);
    if (!found) return;
    setOneOffPost(found);
    setOneOffAccountId(found.account_id || accounts.find((a) => a.platform === found.platform)?.id || '');
    const baseTime = found.scheduled_at
      ? new Date(new Date(found.scheduled_at).getTime() + 7 * 3600_000)
      : new Date(Date.now() + 8 * 3600_000); // mặc định +1 giờ (UTC+7)
    setOneOffDateTime(baseTime.toISOString().slice(0, 16));
    setSearchParams({}, { replace: true });
  }, [searchParams, setSearchParams, posts, accounts]);

  const handleSaveOneOff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!oneOffPost || !oneOffDateTime) {
      showToast('Vui lòng chọn ngày giờ đăng.');
      return;
    }
    setSavingOneOff(true);
    try {
      const iso = new Date(`${oneOffDateTime}:00+07:00`).toISOString();
      await api.socialUpdatePost(oneOffPost.id, {
        account_id: oneOffAccountId || null,
        scheduled_at: iso,
        status: 'scheduled',
      });
      setOneOffPost(null);
      await loadData();
      showToast(`Đã lên lịch đăng bài "${oneOffPost.title}"!`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể hẹn giờ đăng.');
    } finally {
      setSavingOneOff(false);
    }
  };

  const socialRecurring = useMemo(() => {
    return recurringTasks.filter((rt) => {
      if (!isSocialRecurringTask(rt)) return false;
      if (platformFilter) {
        const pl = detectSocialPlatform(`${rt.title} ${rt.description || ''}`);
        if (pl && pl !== platformFilter) return false;
      }
      return true;
    });
  }, [recurringTasks, platformFilter]);

  const upcomingPosts = useMemo(() => {
    return posts
      .filter((p) => ['scheduled', 'pending_approval', 'publishing'].includes(p.status))
      .filter((p) => !platformFilter || p.platform === platformFilter)
      .sort((a, b) => {
        const ta = new Date(a.scheduled_at || a.created_at).getTime();
        const tb = new Date(b.scheduled_at || b.created_at).getTime();
        return ta - tb;
      });
  }, [posts, platformFilter]);

  const historyPosts = useMemo(() => {
    return posts
      .filter((p) => ['published', 'failed', 'rejected'].includes(p.status))
      .filter((p) => !platformFilter || p.platform === platformFilter)
      .filter((p) => {
        if (historyStatusFilter === 'published') return p.status === 'published';
        if (historyStatusFilter === 'failed') return p.status === 'failed' || p.status === 'rejected';
        return true;
      })
      .sort((a, b) => {
        const ta = new Date(a.published_at || a.scheduled_at || a.created_at).getTime();
        const tb = new Date(b.published_at || b.scheduled_at || b.created_at).getTime();
        return tb - ta;
      });
  }, [posts, platformFilter, historyStatusFilter]);

  const openCreateModal = () => {
    setEditingId(null);
    const defaultPl: SocialPlatform = platformFilter || 'facebook';
    setFormPlatform(defaultPl);
    const firstAcc = accounts.find((a) => a.platform === defaultPl);
    setFormAccountId(firstAcc?.id || '');
    setFormTitle('');
    setFormDesc('');
    setFormFreq('weekly');
    setFormDays([1, 3, 5]);
    setFormDayOfMonth(1);
    setFormRunTime('09:00');
    setFormEnabled(true);
    setFormContentMode('topic');
    setFormTopic('');
    setFormPostId('');
    setModalOpen(true);
  };

  const openEditModal = (rt: RecurringTask) => {
    setEditingId(rt.id);
    const pl = detectSocialPlatform(`${rt.title} ${rt.description || ''}`) || 'facebook';
    setFormPlatform(pl);
    setFormAccountId('');
    setFormTitle(rt.title);
    setFormDesc(rt.description || '');
    setFormFreq(rt.frequency);
    setFormDays(rt.days_of_week && rt.days_of_week.length > 0 ? rt.days_of_week : [1]);
    setFormDayOfMonth(rt.day_of_month || 1);
    setFormRunTime(rt.run_time || '09:00');
    setFormEnabled(rt.enabled);
    setModalOpen(true);
  };

  const toggleWeekday = (d: number) => {
    setFormDays((prev) =>
      prev.includes(d) ? (prev.length > 1 ? prev.filter((x) => x !== d) : prev) : [...prev, d].sort((a, b) => a - b)
    );
  };

  const handleSaveSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    const acc = accounts.find((a) => a.id === formAccountId);
    const platformName = PLATFORM_META[formPlatform].label;
    const rawTitle = formTitle.trim() || `Đăng bài ${platformName}${acc ? ` – ${acc.name}` : ''}`;
    const finalTitle = rawTitle.startsWith('[MXH]') ? rawTitle : `[MXH] ${rawTitle}`;
    const channelLine = acc
      ? `Kênh đăng: ${platformName} — ${acc.name}${acc.profile_url ? ` (${acc.profile_url})` : ''}`
      : `Nền tảng: ${platformName}`;
    const pickedPost = formContentMode === 'post' ? posts.find((p) => p.id === formPostId) : null;
    const sourceLine =
      formContentMode === 'post' && pickedPost
        ? `Nguồn nội dung: Lấy bài [${pickedPost.code}] "${pickedPost.title}" từ Kho nội dung.`
        : formContentMode === 'topic'
        ? `Nguồn nội dung: Lấy lần lượt bài Sẵn sàng trong Kho nội dung${formTopic ? ` (Chủ đề: ${formTopic})` : ' (mọi chủ đề)'}, không đăng trùng bài cũ.`
        : 'Nguồn nội dung: AI Marketing tự soạn bài mới phù hợp.';
    const finalDesc = formDesc.trim()
      ? `${channelLine}\n${sourceLine}\n${formDesc.trim()}`
      : `${channelLine}\n${sourceLine}`;

    const mktDept = departments.find((d) => normalizeVi(d.name).includes('marketing'));
    const mktAgent = agents.find(
      (a) => normalizeVi(a.name).includes('content') || normalizeVi(a.name).includes('marketing')
    );

    setSaving(true);
    try {
      const payload: Partial<RecurringTask> = {
        title: finalTitle,
        description: finalDesc,
        department_id: mktDept?.id || undefined,
        agent_id: mktAgent?.id || undefined,
        frequency: formFreq,
        days_of_week: formFreq === 'weekly' ? formDays : [1],
        day_of_month: formFreq === 'monthly' ? formDayOfMonth : 1,
        run_time: formRunTime,
        start_date: new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10),
        enabled: formEnabled,
      };
      if (editingId) {
        await api.updateRecurringTask(editingId, payload);
        showToast('Đã cập nhật lịch đăng định kỳ.');
      } else {
        await api.createRecurringTask(payload);
        showToast('Đã tạo lịch đăng định kỳ và đồng bộ vào mục Việc định kỳ!');
      }
      setModalOpen(false);
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể lưu lịch đăng định kỳ.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleRecurring = async (rt: RecurringTask) => {
    try {
      await api.updateRecurringTask(rt.id, { enabled: !rt.enabled });
      await loadData();
      showToast(rt.enabled ? `Đã tạm dừng "${rt.title}".` : `Đã bật lại "${rt.title}".`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Cập nhật thất bại.');
    }
  };

  const handleRunNow = async (rt: RecurringTask) => {
    setRunningId(rt.id);
    try {
      const res = await api.runRecurringTaskNow(rt.id);
      await loadData();
      showToast(res.note || `Đã kích hoạt chạy ngay "${rt.title}".`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể chạy ngay.');
    } finally {
      setRunningId(null);
    }
  };

  const handleDeleteRecurring = async (rt: RecurringTask) => {
    if (!window.confirm(`Xóa lịch đăng định kỳ "${rt.title}"?`)) return;
    try {
      await api.deleteRecurringTask(rt.id);
      await loadData();
      showToast('Đã xóa lịch đăng định kỳ.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Xóa thất bại.');
    }
  };

  const openRunsModal = async (rt: RecurringTask) => {
    setRunsTitle(rt.title);
    setRunsOpen(true);
    setRunsLoading(true);
    try {
      const list = await api.getRecurringTaskRuns(rt.id);
      setRunsList(list);
    } catch {
      setRunsList([]);
    } finally {
      setRunsLoading(false);
    }
  };

  const handleMarkPublished = async (p: SocialPost) => {
    try {
      await api.socialMarkPublished(p.id, '');
      await loadData();
      showToast(`Đã đánh dấu "${p.title || p.code}" đã xuất bản.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Cập nhật thất bại.');
    }
  };

  const handleRetryPost = async (p: SocialPost) => {
    try {
      await api.socialRetryPost(p.id);
      await loadData();
      showToast(`Đã đưa "${p.title || p.code}" vào hàng chờ đăng lại.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể thử lại.');
    }
  };

  const platformAccounts = accounts.filter((a) => a.platform === formPlatform);

  return (
    <div className="zo-page m-bleed">
      <header className="zo-head">
        <div>
          <h1>Lịch đăng Mạng xã hội</h1>
          <p className="muted small" style={{ marginTop: 4 }}>
            Theo dõi lịch đăng định kỳ (đồng bộ trực tiếp từ Việc định kỳ), bài hẹn giờ cụ thể và lịch sử xuất bản đa kênh.
          </p>
        </div>

        <div className="row wrap" style={{ gap: 8 }}>
          <Link to="/recurring" className="btn">
            <CalendarClock className="icon" />
            Mở Việc định kỳ
            <ArrowUpRight style={{ width: 13, height: 13 }} />
          </Link>
          <button type="button" className="btn primary" onClick={openCreateModal}>
            <Plus className="icon" />
            Tạo lịch đăng định kỳ
          </button>
        </div>
      </header>

      <SocialNav />

      {/* Thanh chuyển 2 tab con: Lịch đang lên | Lịch sử lịch đăng + lọc nền tảng */}
      <div className="between wrap" style={{ gap: 10 }}>
        <div className="pp-seg-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'upcoming'}
            className={`zg-tab ${subTab === 'upcoming' ? 'active' : ''}`}
            onClick={() => setSubTab('upcoming')}
          >
            <Repeat style={{ width: 13, height: 13, marginRight: 5 }} />
            Lịch đang lên ({socialRecurring.length + upcomingPosts.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'history'}
            className={`zg-tab ${subTab === 'history' ? 'active' : ''}`}
            onClick={() => setSubTab('history')}
          >
            <History style={{ width: 13, height: 13, marginRight: 5 }} />
            Lịch sử lịch đăng ({historyPosts.length})
          </button>
        </div>

        <div className="row wrap" style={{ gap: 8 }}>
          <div className="pp-seg-tabs">
            {(['', 'facebook', 'tiktok', 'youtube'] as const).map((pl) => (
              <button
                key={pl || 'all'}
                type="button"
                className={`zg-tab ${platformFilter === pl ? 'active' : ''}`}
                onClick={() => setPlatformFilter(pl)}
              >
                {pl === '' ? 'Tất cả kênh' : PLATFORM_META[pl].label}
              </button>
            ))}
          </div>
          {subTab === 'history' && (
            <select
              className="tasks-select"
              value={historyStatusFilter}
              onChange={(e) => setHistoryStatusFilter(e.target.value as '' | 'published' | 'failed')}
            >
              <option value="">Mọi kết quả</option>
              <option value="published">Đã xuất bản</option>
              <option value="failed">Lỗi / Từ chối</option>
            </select>
          )}
        </div>
      </div>

      {loading ? (
        <div className="card empty">Đang tải Lịch đăng...</div>
      ) : subTab === 'upcoming' ? (
        <div className="stack" style={{ gap: 16 }}>
          {/* Khối 1: Lịch đăng định kỳ (đồng bộ Việc định kỳ) */}
          <section className="card" style={{ padding: 0, overflow: 'hidden' }}>
            <div
              className="between wrap"
              style={{
                padding: '14px 18px',
                borderBottom: '1px solid var(--border)',
                background: 'var(--surface-subtle, #f8fafc)',
                gap: 8,
              }}
            >
              <div className="row" style={{ gap: 8 }}>
                <Repeat style={{ width: 16, height: 16, color: 'var(--primary-text)' }} />
                <strong className="small" style={{ color: 'var(--ink)' }}>
                  Lịch đăng định kỳ ({socialRecurring.length})
                </strong>
                <span className="tiny muted">· Đồng bộ 2 chiều với Việc định kỳ</span>
              </div>
              <button type="button" className="btn ghost sm" onClick={openCreateModal}>
                <Plus style={{ width: 13, height: 13 }} />
                Thêm lịch định kỳ
              </button>
            </div>

            {socialRecurring.length === 0 ? (
              <div className="empty">
                Chưa có lịch đăng bài định kỳ nào. Bấm <b>Tạo lịch đăng định kỳ</b> để AI CEO tự động đăng bài theo ngày/tuần/tháng!
              </div>
            ) : (
              <div className="stack" style={{ gap: 0 }}>
                {socialRecurring.map((rt) => {
                  const pl = detectSocialPlatform(`${rt.title} ${rt.description || ''}`);
                  return (
                    <div
                      key={rt.id}
                      style={{
                        padding: '14px 18px',
                        borderBottom: '1px solid var(--border)',
                        opacity: rt.enabled ? 1 : 0.65,
                      }}
                    >
                      <div className="between wrap" style={{ gap: 12 }}>
                        <div style={{ minWidth: 0, flex: '1 1 300px' }}>
                          <div className="row wrap" style={{ gap: 7, marginBottom: 4 }}>
                            {pl && (
                              <span
                                className="badge"
                                style={{
                                  background: `${PLATFORM_META[pl].color}14`,
                                  color: PLATFORM_META[pl].color,
                                  border: `1px solid ${PLATFORM_META[pl].color}30`,
                                }}
                              >
                                {PLATFORM_META[pl].label}
                              </span>
                            )}
                            <span className={`badge ${rt.enabled ? 'green' : 'neutral'}`}>
                              {rt.enabled ? 'Đang bật' : 'Tạm dừng'}
                            </span>
                            <strong className="small" style={{ color: 'var(--ink)' }}>
                              {rt.title}
                            </strong>
                          </div>
                          {rt.description && (
                            <p className="tiny muted" style={{ margin: '0 0 6px', whiteSpace: 'pre-line' }}>
                              {rt.description.slice(0, 180)}
                              {rt.description.length > 180 ? '…' : ''}
                            </p>
                          )}
                          <div className="row wrap tiny muted" style={{ gap: 12 }}>
                            <span className="row" style={{ gap: 4 }}>
                              <Clock style={{ width: 12, height: 12 }} />
                              {describeSchedule(rt)}
                            </span>
                            <span>
                              Lần chạy tới: <b>{formatDateTimeVn(rt.next_run_at)}</b>
                            </span>
                            <span>Đã chạy: {rt.runs_count || 0} lượt</span>
                          </div>
                        </div>

                        <div className="row wrap" style={{ gap: 6, flexShrink: 0 }}>
                          <button
                            type="button"
                            className="btn ghost sm"
                            disabled={runningId === rt.id}
                            onClick={() => void handleRunNow(rt)}
                            title="Chạy ngay 1 lượt"
                          >
                            {runningId === rt.id ? (
                              <Loader2 className="voice-spin" style={{ width: 13, height: 13 }} />
                            ) : (
                              <Play style={{ width: 13, height: 13 }} />
                            )}
                            Chạy ngay
                          </button>
                          <button
                            type="button"
                            className="btn ghost sm"
                            onClick={() => void openRunsModal(rt)}
                            title="Xem lịch sử các lượt đã chạy"
                          >
                            <History style={{ width: 13, height: 13 }} />
                            Lượt chạy
                          </button>
                          <button
                            type="button"
                            className="btn ghost sm"
                            onClick={() => void handleToggleRecurring(rt)}
                          >
                            <PauseCircle style={{ width: 13, height: 13 }} />
                            {rt.enabled ? 'Tạm dừng' : 'Bật lại'}
                          </button>
                          <button
                            type="button"
                            className="btn ghost sm"
                            onClick={() => openEditModal(rt)}
                          >
                            <Pencil style={{ width: 13, height: 13 }} />
                            Sửa
                          </button>
                          <button
                            type="button"
                            className="btn ghost sm"
                            style={{ color: 'var(--danger)' }}
                            onClick={() => void handleDeleteRecurring(rt)}
                          >
                            <Trash2 style={{ width: 13, height: 13 }} />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Khối 2: Bài hẹn giờ cụ thể 1 lần */}
          <section className="card" style={{ padding: 0, overflow: 'hidden' }}>
            <div
              className="between wrap"
              style={{
                padding: '14px 18px',
                borderBottom: '1px solid var(--border)',
                background: 'var(--surface-subtle, #f8fafc)',
                gap: 8,
              }}
            >
              <div className="row" style={{ gap: 8 }}>
                <CalendarClock style={{ width: 16, height: 16, color: 'var(--primary-text)' }} />
                <strong className="small" style={{ color: 'var(--ink)' }}>
                  Bài hẹn giờ cụ thể ({upcomingPosts.length})
                </strong>
              </div>
              <Link to="/social/posts" className="small blue">
                Vào Kho nội dung →
              </Link>
            </div>

            {upcomingPosts.length === 0 ? (
              <div className="empty">
                Chưa có bài viết nào đang chờ hẹn giờ đăng. Anh có thể thêm bài mới ở mục <b>Kho nội dung</b>.
              </div>
            ) : (
              <div className="stack" style={{ gap: 0 }}>
                {upcomingPosts.map((p) => {
                  const acc = accounts.find((a) => a.id === p.account_id);
                  const pl = PLATFORM_META[p.platform];
                  return (
                    <div
                      key={p.id}
                      className="between wrap"
                      style={{ padding: '12px 18px', borderBottom: '1px solid var(--border)', gap: 10 }}
                    >
                      <div style={{ minWidth: 0, flex: '1 1 280px' }}>
                        <div className="row wrap" style={{ gap: 7, marginBottom: 3 }}>
                          <span
                            className="badge"
                            style={{
                              background: `${pl.color}14`,
                              color: pl.color,
                              border: `1px solid ${pl.color}30`,
                            }}
                          >
                            {pl.label}
                          </span>
                          <span className="tasks-code-chip">{p.code}</span>
                          <strong className="small" style={{ color: 'var(--ink)' }}>
                            {p.title || p.caption.slice(0, 60)}
                          </strong>
                        </div>
                        <div className="tiny muted">
                          {acc ? `Kênh: ${acc.name} · ` : ''}
                          Giờ dự kiến: <b>{formatDateTimeVn(p.scheduled_at || p.created_at)}</b>
                          {' · '}
                          Trạng thái:{' '}
                          <b>
                            {p.status === 'pending_approval'
                              ? 'Chờ duyệt'
                              : p.status === 'scheduled'
                                ? 'Đã lên lịch'
                                : p.status === 'approved'
                                  ? 'Đã duyệt'
                                  : p.status === 'failed'
                                    ? 'Lỗi đăng'
                                    : p.status}
                          </b>
                        </div>
                        {p.platform === 'facebook' &&
                          acc &&
                          !acc.auto_publish_enabled &&
                          (p.status === 'scheduled' || p.status === 'approved') && (
                            <div className="tiny" style={{ color: '#b45309', marginTop: 2 }}>
                              Fanpage đang tắt Tự động đăng — bấm <b>Đăng ngay qua API</b> hoặc bật
                              công tắc tại <Link to="/social/facebook">/social/facebook</Link>.
                            </div>
                          )}
                        {p.error_msg && (
                          <div className="tiny" style={{ color: '#b91c1c', marginTop: 2 }}>
                            {p.error_msg}
                          </div>
                        )}
                      </div>
                      <div className="row" style={{ gap: 6 }}>
                        {p.platform === 'facebook' ? (
                          p.status === 'pending_approval' ? (
                            <button
                              type="button"
                              className="btn primary sm"
                              onClick={async () => {
                                try {
                                  await api.socialApprovePost(p.id, p.scheduled_at);
                                  await loadData();
                                  showToast(`Đã duyệt bài ${p.code}.`);
                                } catch (err) {
                                  showToast(err instanceof Error ? err.message : 'Không duyệt được bài.');
                                }
                              }}
                            >
                              <CheckCircle2 style={{ width: 13, height: 13 }} />
                              Phê duyệt
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn primary sm"
                              onClick={async () => {
                                if (!window.confirm(`Đăng ngay bài ${p.code} lên Fanpage qua Meta Graph API?`))
                                  return;
                                try {
                                  const pub = await api.socialPublishPostNow(p.id);
                                  await loadData();
                                  showToast(
                                    `Đã đăng thật lên Facebook! ${pub.permalink_url || pub.published_url || ''}`,
                                  );
                                } catch (err) {
                                  showToast(err instanceof Error ? err.message : 'Đăng bài Facebook thất bại.');
                                }
                              }}
                            >
                              <CheckCircle2 style={{ width: 13, height: 13 }} />
                              Đăng ngay qua API
                            </button>
                          )
                        ) : (
                          <button
                            type="button"
                            className="btn ghost sm"
                            onClick={() => void handleMarkPublished(p)}
                          >
                            <CheckCircle2 style={{ width: 13, height: 13 }} />
                            Đánh dấu đã đăng tay
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      ) : (
        /* Tab 2: Lịch sử lịch đăng */
        <section className="card" style={{ padding: 0, overflow: 'hidden' }}>
          <div
            className="between wrap"
            style={{
              padding: '14px 18px',
              borderBottom: '1px solid var(--border)',
              background: 'var(--surface-subtle, #f8fafc)',
              gap: 8,
            }}
          >
            <strong className="small" style={{ color: 'var(--ink)' }}>
              Lịch sử xuất bản ({historyPosts.length} lượt)
            </strong>
            <span className="tiny muted">Xếp từ mới nhất đến cũ nhất</span>
          </div>

          {historyPosts.length === 0 ? (
            <div className="empty">Chưa có lịch sử đăng bài nào khớp bộ lọc.</div>
          ) : (
            <div className="stack" style={{ gap: 0 }}>
              {historyPosts.map((p) => {
                const acc = accounts.find((a) => a.id === p.account_id);
                const pl = PLATFORM_META[p.platform];
                const isOk = p.status === 'published';
                return (
                  <div
                    key={p.id}
                    className="between wrap"
                    style={{ padding: '12px 18px', borderBottom: '1px solid var(--border)', gap: 10 }}
                  >
                    <div style={{ minWidth: 0, flex: '1 1 280px' }}>
                      <div className="row wrap" style={{ gap: 7, marginBottom: 3 }}>
                        <span
                          className="badge"
                          style={{
                            background: `${pl.color}14`,
                            color: pl.color,
                            border: `1px solid ${pl.color}30`,
                          }}
                        >
                          {pl.label}
                        </span>
                        <span className={`badge ${isOk ? 'green' : 'red'}`}>
                          {isOk ? 'Đã xuất bản' : p.status === 'rejected' ? 'Từ chối' : 'Lỗi đăng'}
                        </span>
                        <span className="tasks-code-chip">{p.code}</span>
                        <strong className="small" style={{ color: 'var(--ink)' }}>
                          {p.title || p.caption.slice(0, 70)}
                        </strong>
                      </div>
                      <div className="tiny muted">
                        {acc ? `Kênh: ${acc.name} · ` : ''}
                        Thời gian: <b>{formatDateTimeVn(p.published_at || p.scheduled_at || p.created_at)}</b>
                        {p.error_msg && (
                          <span style={{ color: 'var(--danger)', marginLeft: 8 }}>· {p.error_msg}</span>
                        )}
                      </div>
                    </div>

                    <div className="row" style={{ gap: 6 }}>
                      {p.published_url && (
                        <a
                          href={p.published_url}
                          target="_blank"
                          rel="noreferrer"
                          className="btn ghost sm"
                        >
                          <ExternalLink style={{ width: 13, height: 13 }} />
                          Xem bài
                        </a>
                      )}
                      {!isOk && (
                        <button
                          type="button"
                          className="btn ghost sm"
                          onClick={() => void handleRetryPost(p)}
                        >
                          <RefreshCw style={{ width: 13, height: 13 }} />
                          Đăng lại
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Modal tạo / sửa lịch đăng định kỳ */}
      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent
          className="v2-modal-lg"
          title={editingId ? 'Sửa lịch đăng bài định kỳ' : 'Tạo lịch đăng bài định kỳ'}
          description="Tự động đồng bộ sang Việc định kỳ để AI CEO & AI Marketing thực thi đúng giờ mỗi kỳ."
        >
          <form className="task-modal-form" onSubmit={handleSaveSchedule}>
            <div className="task-modal-fields">
              {/* Chọn Nền tảng dạng nút trực quan + Kênh đăng */}
              <div className="st-form-grid2">
                <div className="tm-field">
                  <span className="tm-label">Nền tảng *</span>
                  <div className="row wrap" style={{ gap: 8 }}>
                    {(['facebook', 'tiktok', 'youtube'] as SocialPlatform[]).map((pl) => {
                      const active = formPlatform === pl;
                      return (
                        <button
                          key={pl}
                          type="button"
                          onClick={() => {
                            setFormPlatform(pl);
                            const first = accounts.find((a) => a.platform === pl);
                            setFormAccountId(first?.id || '');
                          }}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 7,
                            padding: '8px 13px',
                            borderRadius: 10,
                            border: active ? `1.5px solid ${PLATFORM_META[pl].color}` : '1px solid var(--border)',
                            background: active ? `${PLATFORM_META[pl].color}12` : 'var(--surface, #fff)',
                            color: active ? PLATFORM_META[pl].color : 'var(--ink)',
                            fontSize: 13,
                            fontWeight: active ? 700 : 500,
                            cursor: 'pointer',
                          }}
                        >
                          <span
                            style={{
                              width: 8,
                              height: 8,
                              borderRadius: '50%',
                              background: PLATFORM_META[pl].color,
                            }}
                          />
                          {PLATFORM_META[pl].label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <label className="tm-field">
                  <span className="tm-label">Kênh đăng (từ link đã lưu)</span>
                  <select
                    className="field"
                    value={formAccountId}
                    onChange={(e) => setFormAccountId(e.target.value)}
                  >
                    <option value="">— Chọn kênh {PLATFORM_META[formPlatform].label} —</option>
                    {platformAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="tm-field">
                <span className="tm-label">Tên lịch đăng *</span>
                <input
                  className="field"
                  required
                  placeholder={`VD: Đăng bài ${PLATFORM_META[formPlatform].label} giới thiệu SocGO`}
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value)}
                />
              </label>

              {/* Tần suất & Giờ đăng */}
              <div className="st-form-grid2">
                <label className="tm-field">
                  <span className="tm-label">Tần suất lặp</span>
                  <select
                    className="field"
                    value={formFreq}
                    onChange={(e) => setFormFreq(e.target.value as RecurringFrequency)}
                  >
                    <option value="daily">Hằng ngày</option>
                    <option value="weekly">Hằng tuần (chọn thứ)</option>
                    <option value="monthly">Hằng tháng (chọn ngày)</option>
                  </select>
                </label>

                <div className="tm-field">
                  <span className="tm-label">Giờ đăng (giờ VN)</span>
                  <div className="row wrap" style={{ gap: 6 }}>
                    <input
                      className="field"
                      type="time"
                      style={{ width: 132, flexShrink: 0 }}
                      value={formRunTime}
                      onChange={(e) => setFormRunTime(e.target.value)}
                    />
                    {['08:00', '11:30', '17:30', '20:00'].map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setFormRunTime(t)}
                        style={{
                          padding: '6px 9px',
                          borderRadius: 8,
                          border:
                            formRunTime === t ? '1px solid var(--primary, #0056e0)' : '1px solid var(--border)',
                          background:
                            formRunTime === t ? 'rgba(0, 86, 224, 0.08)' : 'var(--surface, #fff)',
                          color: formRunTime === t ? 'var(--primary-text, #003cb3)' : 'var(--muted)',
                          fontSize: 12,
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {formFreq === 'weekly' && (
                <div className="tm-field">
                  <div className="between wrap" style={{ gap: 8, marginBottom: 6 }}>
                    <span className="tm-label" style={{ margin: 0 }}>
                      Chọn các thứ trong tuần
                    </span>
                    <div className="row" style={{ gap: 6 }}>
                      <button
                        type="button"
                        className="btn ghost sm"
                        style={{ fontSize: 11.5, padding: '2px 8px', minHeight: 24 }}
                        onClick={() => setFormDays([1, 2, 3, 4, 5])}
                      >
                        T2–T6
                      </button>
                      <button
                        type="button"
                        className="btn ghost sm"
                        style={{ fontSize: 11.5, padding: '2px 8px', minHeight: 24 }}
                        onClick={() => setFormDays([1, 2, 3, 4, 5, 6, 7])}
                      >
                        Cả tuần
                      </button>
                    </div>
                  </div>
                  <div className="row wrap" style={{ gap: 8 }}>
                    {[1, 2, 3, 4, 5, 6, 7].map((d) => {
                      const active = formDays.includes(d);
                      return (
                        <button
                          key={d}
                          type="button"
                          onClick={() => toggleWeekday(d)}
                          style={{
                            minWidth: 44,
                            height: 36,
                            borderRadius: 10,
                            border: active ? '1.5px solid var(--primary, #0056e0)' : '1px solid var(--border)',
                            background: active ? 'var(--primary, #0056e0)' : 'var(--surface, #fff)',
                            color: active ? '#fff' : 'var(--ink)',
                            fontSize: 13,
                            fontWeight: 600,
                            cursor: 'pointer',
                            transition: 'all 0.15s',
                          }}
                        >
                          {WEEKDAY_LABELS[d]}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {formFreq === 'monthly' && (
                <label className="tm-field">
                  <span className="tm-label">Ngày đăng trong tháng (1–28)</span>
                  <input
                    className="field"
                    type="number"
                    min={1}
                    max={28}
                    style={{ maxWidth: 160 }}
                    value={formDayOfMonth}
                    onChange={(e) => setFormDayOfMonth(Number(e.target.value))}
                  />
                </label>
              )}

              <div className="tm-field">
                <span className="tm-label">Nguồn nội dung đăng bài</span>
                <div className="row wrap" style={{ gap: 8, marginBottom: 8 }}>
                  {(
                    [
                      { k: 'topic', label: 'Lấy tự động từ Kho nội dung' },
                      { k: 'post', label: 'Chọn 1 bài cụ thể trong Kho' },
                      { k: 'ai', label: 'AI Marketing tự soạn mới' },
                    ] as const
                  ).map((opt) => {
                    const active = formContentMode === opt.k;
                    return (
                      <button
                        key={opt.k}
                        type="button"
                        onClick={() => setFormContentMode(opt.k)}
                        style={{
                          padding: '6px 11px',
                          borderRadius: 9,
                          border: active ? '1.5px solid var(--primary, #0056e0)' : '1px solid var(--border)',
                          background: active ? 'rgba(0, 86, 224, 0.08)' : 'var(--surface, #fff)',
                          color: active ? 'var(--primary-text, #003cb3)' : 'var(--ink)',
                          fontSize: 12.5,
                          fontWeight: active ? 600 : 500,
                          cursor: 'pointer',
                        }}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

                {formContentMode === 'topic' && (
                  <select className="field" value={formTopic} onChange={(e) => setFormTopic(e.target.value)}>
                    <option value="">Tất cả chủ đề trong Kho nội dung</option>
                    {CONTENT_TOPICS.map((tp) => {
                      const cnt = posts.filter(
                        (p) =>
                          p.status === 'draft' &&
                          p.platform === formPlatform &&
                          extractTopicAndHashtags(p.hashtags).topic === tp
                      ).length;
                      return (
                        <option key={tp} value={tp}>
                          {tp} ({cnt} bài sẵn sàng)
                        </option>
                      );
                    })}
                  </select>
                )}

                {formContentMode === 'post' && (
                  <select className="field" value={formPostId} onChange={(e) => setFormPostId(e.target.value)}>
                    <option value="">— Chọn bài trong Kho nội dung ({PLATFORM_META[formPlatform].label}) —</option>
                    {posts
                      .filter((p) => p.platform === formPlatform)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          [{p.code}] {p.title}
                        </option>
                      ))}
                  </select>
                )}
              </div>

              <label className="tm-field">
                <span className="tm-label">Ghi chú thêm cho AI CEO / Marketing (tùy chọn)</span>
                <textarea
                  className="field"
                  rows={2}
                  placeholder="VD: Ưu tiên bài kèm video ngắn, giữ giọng văn thân thiện, chèn hotline 0898.998.138."
                  value={formDesc}
                  onChange={(e) => setFormDesc(e.target.value)}
                />
              </label>

              {/* Tóm tắt lịch trực quan */}
              <div
                className="tiny"
                style={{
                  padding: '10px 14px',
                  borderRadius: 10,
                  background: 'rgba(0, 86, 224, 0.05)',
                  border: '1px solid rgba(0, 86, 224, 0.18)',
                  color: 'var(--primary-text, #003cb3)',
                  lineHeight: 1.5,
                }}
              >
                <b>Tóm tắt lịch:</b> Tự động đăng lên <b>{PLATFORM_META[formPlatform].label}</b>
                {platformAccounts.find((a) => a.id === formAccountId)
                  ? ` (${platformAccounts.find((a) => a.id === formAccountId)?.name})`
                  : ''}{' '}
                ·{' '}
                <b>
                  {formFreq === 'daily'
                    ? `Hằng ngày lúc ${formRunTime}`
                    : formFreq === 'weekly'
                    ? `Hằng tuần (${formDays.map((d) => WEEKDAY_LABELS[d]).join(', ')}) lúc ${formRunTime}`
                    : `Ngày ${formDayOfMonth} hằng tháng lúc ${formRunTime}`}
                </b>
              </div>
            </div>

            <div className="v2-modal-foot">
              <label className="row small" style={{ gap: 8, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={formEnabled}
                  onChange={(e) => setFormEnabled(e.target.checked)}
                />
                <span>Kích hoạt lịch ngay sau khi lưu</span>
              </label>
              <div className="row" style={{ gap: 8 }}>
                <button type="button" className="btn" onClick={() => setModalOpen(false)}>
                  Hủy
                </button>
                <button type="submit" className="btn primary" disabled={saving}>
                  {saving ? 'Đang lưu...' : editingId ? 'Lưu thay đổi' : 'Tạo lịch đăng'}
                </button>
              </div>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Modal xem lịch sử các lượt chạy của 1 lịch định kỳ */}
      <Dialog open={runsOpen} onOpenChange={setRunsOpen}>
        <DialogContent className="v2-modal-md" title={`Lịch sử lượt chạy · ${runsTitle}`}>
          <div style={{ padding: '16px 22px' }}>
            {runsLoading ? (
              <div className="empty">Đang tải lịch sử lượt chạy...</div>
            ) : runsList.length === 0 ? (
              <div className="empty">Lịch này chưa có lượt chạy nào.</div>
            ) : (
              <div className="stack" style={{ gap: 8, maxHeight: 360, overflowY: 'auto' }}>
                {runsList.map((r) => (
                  <div
                    key={r.id}
                    style={{
                      padding: '10px 12px',
                      borderRadius: 10,
                      border: '1px solid var(--border)',
                    }}
                  >
                    <div className="between" style={{ gap: 8 }}>
                      <span className={`badge ${r.status === 'failed' ? 'red' : 'green'}`}>
                        {r.status === 'failed' ? 'Lỗi' : 'Đã kích hoạt'}
                      </span>
                      <span className="tiny muted">{formatDateTimeVn(r.ran_at)}</span>
                    </div>
                    {r.note && (
                      <div className="tiny muted" style={{ marginTop: 6 }}>
                        {r.note}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Modal hẹn giờ đăng 1 lần cho bài được chọn từ Kho nội dung */}
      <Dialog open={Boolean(oneOffPost)} onOpenChange={(open) => !open && setOneOffPost(null)}>
        <DialogContent
          className="v2-modal-md"
          title={oneOffPost ? `Hẹn lịch đăng · ${oneOffPost.code}` : 'Hẹn lịch đăng bài'}
          description="Chọn kênh đích và ngày giờ đăng cho bài từ Kho nội dung."
        >
          {oneOffPost && (
            <form className="task-modal-form" onSubmit={handleSaveOneOff}>
              <div className="task-modal-fields">
                <div
                  style={{
                    padding: '10px 14px',
                    borderRadius: 10,
                    background: 'var(--surface-subtle, #f8fafc)',
                    border: '1px solid var(--border)',
                  }}
                >
                  <div className="strong small" style={{ color: 'var(--ink)' }}>
                    {oneOffPost.title}
                  </div>
                  <div className="tiny muted" style={{ marginTop: 3 }}>
                    {PLATFORM_META[oneOffPost.platform].label} · {(oneOffPost.caption || '').slice(0, 110)}
                  </div>
                </div>

                <label className="tm-field">
                  <span className="tm-label">Kênh đăng ({PLATFORM_META[oneOffPost.platform].label})</span>
                  <select
                    className="field"
                    value={oneOffAccountId}
                    onChange={(e) => setOneOffAccountId(e.target.value)}
                  >
                    <option value="">— Chọn kênh đã lưu —</option>
                    {accounts
                      .filter((a) => a.platform === oneOffPost.platform)
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                  </select>
                </label>

                <label className="tm-field">
                  <span className="tm-label">Ngày giờ đăng (giờ VN) *</span>
                  <input
                    className="field"
                    type="datetime-local"
                    required
                    value={oneOffDateTime}
                    onChange={(e) => setOneOffDateTime(e.target.value)}
                  />
                </label>
              </div>

              <div className="v2-modal-foot">
                <span className="tiny muted">Bài sẽ hiện ngay ở mục Bài hẹn giờ cụ thể.</span>
                <div className="row" style={{ gap: 8 }}>
                  <button type="button" className="btn" onClick={() => setOneOffPost(null)}>
                    Hủy
                  </button>
                  <button type="submit" className="btn primary" disabled={savingOneOff}>
                    {savingOneOff ? 'Đang lưu...' : 'Xác nhận lên lịch'}
                  </button>
                </div>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
