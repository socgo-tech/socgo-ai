import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Clock,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  History,
  KeyRound,
  Loader2,
  Lock,
  MessageCircle,
  MessageSquare,
  PauseCircle,
  PlayCircle,
  Plus,
  Radio,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unplug,
  XCircle,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/context/ToastContext';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { formatDateVi, formatTimeVi, getInitials } from '@/lib/utils';
import type {
  FacebookConnectionStatus,
  FacebookTestConnectionResult,
  SocialAccount,
  SocialAuditLog,
  SocialBrandProfile,
  SocialPost,
  SocialPublishAttempt,
} from '@/types';

export const SOCIAL_STATUS_META: Record<string, { label: string; cls: string }> = {
  draft: { label: 'Bản nháp', cls: 'badge zst zst-draft' },
  pending_approval: { label: 'Chờ duyệt', cls: 'badge zst zst-pending' },
  approved: { label: 'Đã duyệt', cls: 'badge zst zst-done' },
  scheduled: { label: 'Đã lên lịch', cls: 'badge zst zst-running' },
  publishing: { label: 'Đang đăng', cls: 'badge zst zst-running' },
  published: { label: 'Đã đăng', cls: 'badge zst zst-done' },
  failed: { label: 'Thất bại', cls: 'badge zst zst-rejected' },
  rejected: { label: 'Bị từ chối', cls: 'badge zst zst-rejected' },
  cancelled: { label: 'Đã hủy', cls: 'badge zst zst-draft' },
  unknown_result: { label: 'Chưa rõ kết quả', cls: 'badge zst zst-pending' },
};

const CONN_STATUS_META: Record<
  FacebookConnectionStatus,
  { label: string; cls: string }
> = {
  CONNECTED: { label: 'Đã kết nối API', cls: 'ok' },
  DISCONNECTED: { label: 'Chưa cấu hình API', cls: 'bad' },
  TOKEN_INVALID: { label: 'Token không hợp lệ', cls: 'bad' },
  TOKEN_EXPIRED: { label: 'Token đã hết hạn', cls: 'bad' },
  PERMISSION_MISSING: { label: 'Thiếu quyền API', cls: 'bad' },
  RATE_LIMITED: { label: 'Giới hạn tần suất', cls: 'bad' },
  CONNECTION_ERROR: { label: 'Lỗi kết nối', cls: 'bad' },
  PAUSED: { label: 'Đang tạm dừng', cls: '' },
};

function todayVn(): string {
  return new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
}

function fmtDateTime(iso?: string | null): string {
  if (!iso) return 'Chưa có dữ liệu';
  return `${formatTimeVi(iso)} · ${formatDateVi(iso)}`;
}

function PageAvatar({ acc }: { acc: SocialAccount }) {
  const [broken, setBroken] = useState(false);
  if (acc.avatar && !broken) {
    return (
      <img
        className="fbp-ava"
        src={acc.avatar}
        alt={acc.name}
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
      />
    );
  }
  return <span className="fbp-ava ph">{getInitials(acc.name)}</span>;
}

export function FacebookPagesPanel({
  pages,
  posts,
  onChanged,
}: {
  pages: SocialAccount[];
  posts: SocialPost[];
  onChanged: () => void | Promise<void>;
}) {
  const { showToast } = useToast();
  const [subTab, setSubTab] = useState<'overview' | 'capabilities' | 'brand' | 'audit'>('overview');

  // Connect / Upgrade API modal state
  const [connectOpen, setConnectOpen] = useState(false);
  const [targetAccount, setTargetAccount] = useState<SocialAccount | null>(null);
  const [formName, setFormName] = useState('');
  const [formPageId, setFormPageId] = useState('');
  const [formPageUrl, setFormPageUrl] = useState('');
  const [formToken, setFormToken] = useState('');
  const [formAppId, setFormAppId] = useState('');
  const [formAppSecret, setFormAppSecret] = useState('');
  const [formGraphVer, setFormGraphVer] = useState('v27.0');
  const [formDailyLimit, setFormDailyLimit] = useState(3);
  const [formTimezone, setFormTimezone] = useState('Asia/Ho_Chi_Minh');
  const [formAutoPublish, setFormAutoPublish] = useState(false);
  const [formRequireApproval, setFormRequireApproval] = useState(true);
  const [testingConn, setTestingConn] = useState(false);
  const [testResult, setTestResult] = useState<FacebookTestConnectionResult | null>(null);
  const [connecting, setConnecting] = useState(false);

  // Update Token / App Secret modal state
  const [tokenModalAcc, setTokenModalAcc] = useState<SocialAccount | null>(null);
  const [newTokenValue, setNewTokenValue] = useState('');
  const [newAppIdValue, setNewAppIdValue] = useState('2095743081085099');
  const [newAppSecretValue, setNewAppSecretValue] = useState('');
  const [showFormSecret, setShowFormSecret] = useState(false);
  const [showModalSecret, setShowModalSecret] = useState(false);
  const [updatingToken, setUpdatingToken] = useState(false);

  // Dedicated inline Meta App Secret config panel state
  const [inlineAppId, setInlineAppId] = useState('2095743081085099');
  const [inlineAppSecret, setInlineAppSecret] = useState('');
  const [showInlineSecret, setShowInlineSecret] = useState(false);
  const [savingInlineSecret, setSavingInlineSecret] = useState(false);

  // Compose Facebook Post modal state (draft -> submit -> approve -> publish-now)
  const [composeOpen, setComposeOpen] = useState(false);
  const [compAccountId, setCompAccountId] = useState('');
  const [compTitle, setCompTitle] = useState('');
  const [compCaption, setCompCaption] = useState('');
  const [compHashtags, setCompHashtags] = useState('#SocGO #HenGioDiChonGiaTot');
  const [compMediaUrl, setCompMediaUrl] = useState('');
  const [compScheduledAt, setCompScheduledAt] = useState('');
  const [savingPost, setSavingPost] = useState(false);

  // Attempts modal state
  const [attemptsPost, setAttemptsPost] = useState<SocialPost | null>(null);
  const [attemptsList, setAttemptsList] = useState<SocialPublishAttempt[]>([]);
  const [loadingAttempts, setLoadingAttempts] = useState(false);

  // Worker, Brand Profile, Audit Logs
  const [workerStatus, setWorkerStatus] = useState<{
    paused: boolean;
    pause_reason: string;
    last_tick_at: string | null;
    last_health_check_at: string | null;
  } | null>(null);
  const [brandProfile, setBrandProfile] = useState<SocialBrandProfile | null>(null);
  const [savingBrand, setSavingBrand] = useState(false);
  const [auditLogs, setAuditLogs] = useState<SocialAuditLog[]>([]);
  const [busyId, setBusyId] = useState('');

  useEffect(() => {
    void api
      .socialFacebookWorkerStatus()
      .then((s) => setWorkerStatus(s))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (subTab === 'brand' && !brandProfile) {
      void api
        .socialGetBrandProfile()
        .then(setBrandProfile)
        .catch(() => undefined);
    }
    if (subTab === 'audit') {
      void api
        .socialListAuditLogs(40)
        .then(setAuditLogs)
        .catch(() => undefined);
    }
  }, [subTab, brandProfile]);

  const pageIds = useMemo(() => new Set(pages.map((p) => p.id)), [pages]);
  const pagePosts = useMemo(
    () => posts.filter((p) => !p.account_id || pageIds.has(p.account_id)),
    [posts, pageIds],
  );

  const stats = useMemo(
    () => ({
      draft: pagePosts.filter((p) => p.status === 'draft').length,
      pending: pagePosts.filter((p) => p.status === 'pending_approval').length,
      scheduled: pagePosts.filter((p) => p.status === 'scheduled' || p.status === 'approved').length,
      published: pagePosts.filter((p) => p.status === 'published').length,
      failed: pagePosts.filter((p) => p.status === 'failed' || p.status === 'unknown_result').length,
    }),
    [pagePosts],
  );

  const primaryConnected = useMemo(
    () => pages.find((p) => p.connection_status === 'CONNECTED') || pages[0] || null,
    [pages],
  );

  useEffect(() => {
    if (primaryConnected?.meta_app_id) {
      setInlineAppId(primaryConnected.meta_app_id);
    }
  }, [primaryConnected?.meta_app_id]);

  const handleSaveInlineAppSecret = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!primaryConnected) {
      showToast('Chưa có Fanpage nào được kết nối.');
      return;
    }
    if (!inlineAppSecret.trim() && !primaryConnected.has_app_secret) {
      showToast('Vui lòng nhập Meta App Secret để xác minh quyền API qua debug_token.');
      return;
    }
    setSavingInlineSecret(true);
    try {
      const updated = await api.socialFacebookUpdateToken(primaryConnected.id, {
        meta_app_id: inlineAppId.trim() || '2095743081085099',
        ...(inlineAppSecret.trim() ? { meta_app_secret: inlineAppSecret.trim() } : {}),
        graph_api_version: primaryConnected.graph_api_version || 'v27.0',
      });
      setInlineAppSecret('');
      setShowInlineSecret(false);
      await onChanged();
      const scopesCount = (updated.granted_scopes || []).length;
      showToast(
        `Đã lưu bảo mật & xác minh debug_token thành công: loại ${updated.token_type || 'PAGE'}, ${scopesCount} quyền API.`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Xác minh quyền API thất bại.');
    } finally {
      setSavingInlineSecret(false);
    }
  };

  const openConnectModal = (existing?: SocialAccount | null) => {
    setTargetAccount(existing || null);
    setFormName(existing?.name || '');
    setFormPageId(existing?.platform_account_id || '');
    setFormPageUrl(existing?.profile_url || '');
    setFormToken('');
    setFormAppId(existing?.meta_app_id || '');
    setFormAppSecret('');
    setFormGraphVer(existing?.graph_api_version || 'v27.0');
    setFormDailyLimit(existing?.daily_post_limit || 3);
    setFormTimezone(existing?.timezone || 'Asia/Ho_Chi_Minh');
    setFormAutoPublish(Boolean(existing?.auto_publish_enabled));
    setFormRequireApproval(existing?.require_approval !== false);
    setTestResult(null);
    setConnectOpen(true);
  };

  const handleTestConnection = async () => {
    if (!formPageId.trim() || !formToken.trim()) {
      showToast('Vui lòng nhập đầy đủ Page ID và Page Access Token trước khi kiểm tra.');
      return;
    }
    setTestingConn(true);
    setTestResult(null);
    try {
      const res = await api.socialFacebookTestConnection({
        page_id: formPageId.trim(),
        access_token: formToken.trim(),
        meta_app_id: formAppId.trim() || undefined,
        meta_app_secret: formAppSecret.trim() || undefined,
        graph_api_version: formGraphVer.trim() || 'v27.0',
      });
      setTestResult(res);
      if (res.ok) {
        if (!formName.trim() && res.page_name) setFormName(res.page_name);
        if (!formPageUrl.trim() && res.page_url) setFormPageUrl(res.page_url);
        showToast(`Kết nối hợp lệ: ${res.page_name} (ID ${res.page_id}).`);
      } else {
        showToast(res.error_message || 'Kiểm tra kết nối thất bại.');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không kiểm tra được kết nối.');
    } finally {
      setTestingConn(false);
    }
  };

  const handleSaveAndConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formToken.trim()) {
      showToast('Vui lòng dán Page Access Token.');
      return;
    }
    setConnecting(true);
    try {
      const list = await api.socialFacebookConnect({
        account_id: targetAccount?.id,
        name: formName.trim() || undefined,
        page_id: formPageId.trim() || undefined,
        page_url: formPageUrl.trim() || undefined,
        access_token: formToken.trim(),
        meta_app_id: formAppId.trim() || undefined,
        meta_app_secret: formAppSecret.trim() || undefined,
        graph_api_version: formGraphVer.trim() || 'v27.0',
        daily_post_limit: formDailyLimit,
        timezone: formTimezone.trim() || 'Asia/Ho_Chi_Minh',
        auto_publish_enabled: formAutoPublish,
        require_approval: formRequireApproval,
      });
      setConnectOpen(false);
      setFormToken('');
      setTestResult(null);
      await onChanged();
      showToast(`Đã lưu & kết nối API cho ${list.map((p) => p.name).join(', ')}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không kết nối được Facebook API.');
    } finally {
      setConnecting(false);
    }
  };

  const handleUpdateToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tokenModalAcc) return;
    if (!newTokenValue.trim() && !newAppSecretValue.trim()) {
      showToast('Vui lòng nhập Page Access Token mới hoặc Meta App Secret để xác minh.');
      return;
    }
    setUpdatingToken(true);
    try {
      const updated = await api.socialFacebookUpdateToken(tokenModalAcc.id, {
        ...(newTokenValue.trim() ? { access_token: newTokenValue.trim() } : {}),
        graph_api_version: tokenModalAcc.graph_api_version || 'v27.0',
        meta_app_id: newAppIdValue.trim() || tokenModalAcc.meta_app_id || '2095743081085099',
        ...(newAppSecretValue.trim() ? { meta_app_secret: newAppSecretValue.trim() } : {}),
      });
      setTokenModalAcc(null);
      setNewTokenValue('');
      setNewAppSecretValue('');
      await onChanged();
      if (updated.verification_flags?.debug_token_checked) {
        showToast(
          `Đã xác minh debug_token thành công: loại ${updated.token_type || 'PAGE'} · ${(updated.granted_scopes || []).length} quyền API.`,
        );
      } else {
        showToast(
          updated.verification_flags?.debug_token_error ||
            'Đã lưu, nhưng chưa xác minh được debug_token. Vui lòng kiểm tra lại Meta App ID & App Secret.',
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không xác minh/cập nhật được.');
    } finally {
      setUpdatingToken(false);
    }
  };

  const openComposeModal = () => {
    setCompAccountId(primaryConnected?.id || pages[0]?.id || '');
    setCompTitle('');
    setCompCaption('');
    setCompHashtags('#SocGO #HenGioDiChonGiaTot');
    setCompMediaUrl('');
    setCompScheduledAt('');
    setComposeOpen(true);
  };

  const handleCreatePost = async (submitForApproval: boolean) => {
    if (!compTitle.trim() || !compCaption.trim()) {
      showToast('Vui lòng nhập đầy đủ Tiêu đề và Nội dung bài viết.');
      return;
    }
    if (!compAccountId) {
      showToast('Vui lòng chọn Fanpage.');
      return;
    }
    setSavingPost(true);
    try {
      const hashtags = compHashtags
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const mediaUrls = compMediaUrl.trim() ? [compMediaUrl.trim()] : [];
      await api.socialCreatePosts({
        platforms: ['facebook'],
        account_map: { facebook: compAccountId },
        content_type: 'post',
        title: compTitle.trim(),
        caption: compCaption.trim(),
        hashtags,
        media_urls: mediaUrls,
        scheduled_at: compScheduledAt ? new Date(compScheduledAt).toISOString() : null,
        submit_for_approval: submitForApproval,
      });
      setComposeOpen(false);
      await onChanged();
      showToast(
        submitForApproval
          ? 'Đã tạo bài viết và gửi sang trạng thái Chờ duyệt.'
          : 'Đã lưu Bản nháp thành công (chưa đăng).',
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không tạo được bài viết.');
    } finally {
      setSavingPost(false);
    }
  };

  const handleSubmitApproval = async (p: SocialPost) => {
    setBusyId(p.id);
    try {
      await api.socialSubmitApproval(p.id);
      await onChanged();
      showToast(`Đã gửi bài ${p.code} sang Chờ duyệt.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không gửi duyệt được.');
    } finally {
      setBusyId('');
    }
  };

  const handleRejectPost = async (p: SocialPost) => {
    const reason = window.prompt(`Lý do từ chối bài ${p.code} (tùy chọn):`, '') ?? '';
    setBusyId(p.id);
    try {
      await api.socialRejectPost(p.id, reason || undefined);
      await onChanged();
      showToast(`Đã từ chối bài ${p.code}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không từ chối được.');
    } finally {
      setBusyId('');
    }
  };

  const handleHealthCheck = async (a: SocialAccount) => {
    setBusyId(a.id);
    try {
      await api.socialFacebookHealthCheck(a.id);
      await onChanged();
      showToast(`Đã kiểm tra kết nối Fanpage ${a.name}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Kiểm tra kết nối thất bại.');
    } finally {
      setBusyId('');
    }
  };

  const handleSyncPosts = async (a: SocialAccount) => {
    setBusyId(a.id);
    try {
      const res = await api.socialFacebookSyncPosts(a.id);
      await onChanged();
      showToast(
        `Đã đồng bộ ${res.total} bài từ ${a.name} (thêm mới ${res.inserted}, cập nhật ${res.updated}).`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Đồng bộ bài viết thất bại.');
    } finally {
      setBusyId('');
    }
  };

  const handleDisconnect = async (a: SocialAccount) => {
    if (!window.confirm(`Ngắt kết nối API và xóa Token đã lưu của Fanpage "${a.name}"?`)) return;
    setBusyId(a.id);
    try {
      await api.socialFacebookDisconnect(a.id);
      await onChanged();
      showToast(`Đã ngắt kết nối API của ${a.name}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không ngắt kết nối được.');
    } finally {
      setBusyId('');
    }
  };

  const toggleAutoPublish = async (a: SocialAccount) => {
    setBusyId(a.id);
    try {
      await api.socialUpdateAccount(a.id, {
        auto_publish_enabled: !a.auto_publish_enabled,
      });
      await onChanged();
      showToast(
        !a.auto_publish_enabled
          ? `Đã bật tự động đăng cho ${a.name} (chỉ đăng bài đã duyệt).`
          : `Đã tắt tự động đăng cho ${a.name}.`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không cập nhật được.');
    } finally {
      setBusyId('');
    }
  };

  const toggleRequireApproval = async (a: SocialAccount) => {
    setBusyId(a.id);
    try {
      await api.socialUpdateAccount(a.id, {
        require_approval: a.require_approval === false ? true : false,
      });
      await onChanged();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không cập nhật được.');
    } finally {
      setBusyId('');
    }
  };

  const changeLimit = async (a: SocialAccount, v: number) => {
    if (!v || v === a.daily_post_limit) return;
    try {
      await api.socialUpdateAccount(a.id, {
        daily_post_limit: Math.max(1, Math.min(50, v)),
      });
      await onChanged();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không cập nhật được.');
    }
  };

  const remove = async (a: SocialAccount) => {
    if (!window.confirm(`Xóa hoàn toàn kênh "${a.name}" khỏi hệ thống?`)) return;
    setBusyId(a.id);
    try {
      await api.socialDeleteAccount(a.id);
      await onChanged();
      showToast(`Đã gỡ Page ${a.name}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không gỡ được Page.');
    } finally {
      setBusyId('');
    }
  };

  const toggleWorker = async () => {
    try {
      if (workerStatus?.paused) {
        await api.socialFacebookWorkerResume();
        showToast('Đã mở lại worker đăng bài Facebook.');
      } else {
        await api.socialFacebookWorkerPause('Tạm dừng thủ công từ Facebook Marketing Manager');
        showToast('Đã tạm dừng worker đăng bài Facebook.');
      }
      setWorkerStatus(await api.socialFacebookWorkerStatus());
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không đổi được trạng thái worker.');
    }
  };

  const openAttempts = async (p: SocialPost) => {
    setAttemptsPost(p);
    setLoadingAttempts(true);
    try {
      setAttemptsList(await api.socialListPublishAttempts(p.id));
    } catch {
      setAttemptsList([]);
    } finally {
      setLoadingAttempts(false);
    }
  };

  const handleApprovePost = async (p: SocialPost) => {
    setBusyId(p.id);
    try {
      await api.socialApprovePost(p.id);
      await onChanged();
      showToast(`Đã phê duyệt bài ${p.code}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không duyệt được bài.');
    } finally {
      setBusyId('');
    }
  };

  const handlePublishNow = async (p: SocialPost) => {
    if (!window.confirm(`Đăng ngay bài ${p.code} ("${p.title}") lên Facebook?`)) return;
    setBusyId(p.id);
    try {
      await api.socialPublishPostNow(p.id);
      await onChanged();
      showToast(`Đã đăng bài ${p.code} lên Fanpage thành công.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không đăng được bài.');
    } finally {
      setBusyId('');
    }
  };

  const handleRetryPost = async (p: SocialPost) => {
    if (
      p.status === 'unknown_result' &&
      !window.confirm(
        'Bài này từng bị timeout (unknown_result). Anh đã kiểm tra trên Fanpage và chắc chắn bài CHƯA được đăng chưa?',
      )
    ) {
      return;
    }
    setBusyId(p.id);
    try {
      await api.socialRetryPost(p.id);
      await onChanged();
      showToast(`Đã xếp lại bài ${p.code} để đăng.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không đăng lại được.');
    } finally {
      setBusyId('');
    }
  };

  const handleSaveBrandProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!brandProfile) return;
    setSavingBrand(true);
    try {
      const updated = await api.socialUpdateBrandProfile({
        brand_name: brandProfile.brand_name,
        slogan: brandProfile.slogan,
        industry: brandProfile.industry,
        customer_website: brandProfile.customer_website,
        driver_website: brandProfile.driver_website,
        fanpage_url: brandProfile.fanpage_url,
        tone_of_voice: brandProfile.tone_of_voice,
        hard_rules: brandProfile.hard_rules,
      });
      setBrandProfile(updated);
      showToast('Đã lưu Hồ sơ thương hiệu SOCGO.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không lưu được Brand Profile.');
    } finally {
      setSavingBrand(false);
    }
  };

  const today = todayVn();

  return (
    <div className="stack" style={{ gap: 16 }}>
      {/* Sub-navigation + Worker control */}
      <section className="zo-panel">
        <header className="zo-panel-head" style={{ flexWrap: 'wrap', gap: 10 }}>
          <div>
            <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Sparkles className="icon" style={{ color: 'var(--brand)' }} />
              Facebook Marketing Manager
            </h2>
            <div className="tiny muted">
              Quản trị Fanpage chính thức qua Meta Graph API · AI CEO & Phòng Marketing điều phối
            </div>
          </div>
          <div className="row wrap" style={{ gap: 8 }}>
            {workerStatus && (
              <>
                <span
                  className={`fbp-pill ${workerStatus.paused ? 'bad' : 'ok'}`}
                  title={
                    workerStatus.last_tick_at
                      ? `Quét gần nhất: ${fmtDateTime(workerStatus.last_tick_at)}`
                      : 'Facebook Publishing Worker (chạy nội bộ Backend)'
                  }
                >
                  {workerStatus.paused
                    ? 'Publishing Worker: Tạm dừng'
                    : 'Publishing Worker: Hoạt động'}
                </span>
                <button
                  type="button"
                  className={`btn sm ${workerStatus.paused ? 'primary' : ''}`}
                  onClick={() => void toggleWorker()}
                  title={workerStatus.paused ? workerStatus.pause_reason : 'Tạm dừng worker tự đăng'}
                >
                  {workerStatus.paused ? (
                    <>
                      <PlayCircle className="icon" /> Mở lại Worker
                    </>
                  ) : (
                    <>
                      <PauseCircle className="icon" /> Tạm dừng Worker
                    </>
                  )}
                </button>
              </>
            )}
            <button type="button" className="btn primary sm" onClick={() => openConnectModal(null)}>
              <KeyRound className="icon" /> Kết nối Facebook API
            </button>
          </div>
        </header>

        {/* Sub-tabs */}
        <div className="row wrap" style={{ gap: 6, marginBottom: 14 }}>
          {(
            [
              ['overview', 'Tổng quan & Fanpage'],
              ['capabilities', 'Quyền API & Giới hạn'],
              ['brand', 'Brand Profile SOCGO'],
              ['audit', 'Nhật ký kiểm toán'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`btn sm ${subTab === key ? 'primary' : 'ghost'}`}
              onClick={() => setSubTab(key)}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Real KPI Strip — zero fake numbers */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))',
            gap: 8,
          }}
        >
          <div className="fbp-card" style={{ padding: '10px 12px' }}>
            <div className="tiny muted">Bài nháp</div>
            <div className="strong" style={{ fontSize: 20 }}>
              {stats.draft}
            </div>
          </div>
          <div className="fbp-card" style={{ padding: '10px 12px' }}>
            <div className="tiny muted">Chờ duyệt</div>
            <div className="strong" style={{ fontSize: 20, color: '#b45309' }}>
              {stats.pending}
            </div>
          </div>
          <div className="fbp-card" style={{ padding: '10px 12px' }}>
            <div className="tiny muted">Đã lên lịch</div>
            <div className="strong" style={{ fontSize: 20, color: 'var(--brand)' }}>
              {stats.scheduled}
            </div>
          </div>
          <div className="fbp-card" style={{ padding: '10px 12px' }}>
            <div className="tiny muted">Đã đăng</div>
            <div className="strong" style={{ fontSize: 20, color: '#15803d' }}>
              {stats.published}
            </div>
          </div>
          <div className="fbp-card" style={{ padding: '10px 12px' }}>
            <div className="tiny muted">Thất bại / Chưa rõ</div>
            <div className="strong" style={{ fontSize: 20, color: '#b91c1c' }}>
              {stats.failed}
            </div>
          </div>
        </div>
      </section>

      {/* TAB 1: OVERVIEW & FANPAGES */}
      {subTab === 'overview' && (
        <>
          <section className="zo-panel">
            <header className="zo-panel-head">
              <h2>
                Danh sách Fanpage ({pages.filter((p) => p.connection_status === 'CONNECTED').length}/
                {pages.length} đã kết nối API)
              </h2>
            </header>
            {pages.length === 0 ? (
              <div className="agp-empty">
                Chưa có Fanpage nào. Bấm <b>Kết nối Facebook API</b> để cấu hình Page ID và Page
                Access Token.
              </div>
            ) : (
              <div className="fbp-grid">
                {pages.map((a) => {
                  const connStatus: FacebookConnectionStatus =
                    a.connection_status ||
                    (a.has_credentials && a.connection_mode === 'api_token'
                      ? 'CONNECTED'
                      : 'DISCONNECTED');
                  const meta = CONN_STATUS_META[connStatus] || CONN_STATUS_META.DISCONNECTED;
                  const isConnected = connStatus === 'CONNECTED' && a.has_credentials;
                  const used = a.last_posted_date === today ? a.posted_today : 0;
                  const pct = Math.min(
                    100,
                    Math.round((used / Math.max(1, a.daily_post_limit || 3)) * 100),
                  );
                  const warnings = a.expiry_warnings || [];

                  return (
                    <div key={a.id} className={`fbp-card fbp-card-pro ${!a.enabled ? 'off' : ''}`}>
                      {/* Header gọn: Avatar + Tên + Badge trạng thái + Mở Page */}
                      <div className="fbp-card-top">
                        <PageAvatar acc={a} />
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div className="fbp-title-row">
                            <span className="strong truncate">{a.name}</span>
                            <span className={`fbp-pill ${meta.cls}`}>
                              {isConnected ? <CheckCircle2 /> : <AlertCircle />}
                              {meta.label}
                            </span>
                          </div>
                          <div className="fbp-sub-row tiny muted">
                            <span>
                              {a.platform_account_id
                                ? `ID: ${a.platform_account_id}`
                                : 'Chưa gắn Page ID'}
                            </span>
                            {a.profile_url && (
                              <>
                                <span>·</span>
                                <a
                                  href={a.profile_url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="agp-inline-link"
                                >
                                  Mở Page{' '}
                                  <ExternalLink
                                    style={{ width: 10, height: 10, display: 'inline' }}
                                  />
                                </a>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      {!isConnected ? (
                        /* Trạng thái chưa kết nối API: 1 dòng gọn gàng, không nhồi nhét switch tắt & 4 ô trống */
                        <div className="fbp-unlinked-box tiny">
                          Kênh mới lưu đường dẫn. Bấm <b>Kết nối Facebook API</b> để xác minh Page
                          ID, đồng bộ bài viết và bật đăng bài có phê duyệt.
                        </div>
                      ) : (
                        <>
                          {/* 3 chỉ số chính trên 1 hàng gọn đẹp */}
                          <div className="fbp-mini-stats">
                            <div>
                              <span className="tiny muted">Theo dõi</span>
                              <b>
                                {a.followers_count > 0
                                  ? a.followers_count.toLocaleString('vi-VN')
                                  : 'Chưa có'}
                              </b>
                            </div>
                            <div>
                              <span className="tiny muted">Hôm nay</span>
                              <b>
                                {used}/{a.daily_post_limit || 3} bài
                              </b>
                            </div>
                            <div>
                              <span className="tiny muted">Đồng bộ</span>
                              <b>
                                {a.last_synced_at ? formatTimeVi(a.last_synced_at) : 'Chưa đồng bộ'}
                              </b>
                            </div>
                          </div>

                          {/* Cảnh báo hết hạn (chỉ hiện khi có) */}
                          {warnings.length > 0 && (
                            <div className="fbp-warn-strip tiny">
                              {warnings.map((w, idx) => (
                                <span
                                  key={idx}
                                  style={{ display: 'flex', alignItems: 'center', gap: 5 }}
                                >
                                  <AlertTriangle style={{ width: 12, height: 12, flexShrink: 0 }} />
                                  {w}
                                </span>
                              ))}
                            </div>
                          )}

                          {/* Cấu hình & Chi tiết Token gập gọn 1 chạm */}
                          <details className="fbp-details">
                            <summary className="tiny">
                              Cấu hình đăng bài &amp; Chi tiết Token (Graph{' '}
                              {a.graph_api_version || 'v27.0'})
                            </summary>
                            <div className="fbp-details-body">
                              <div className="row" style={{ justifyContent: 'space-between' }}>
                                <span className="tiny">Tự động đăng (chỉ bài đã duyệt)</span>
                                <input
                                  type="checkbox"
                                  className="switch"
                                  checked={Boolean(a.auto_publish_enabled)}
                                  disabled={busyId === a.id}
                                  onChange={() => void toggleAutoPublish(a)}
                                />
                              </div>
                              <div className="row" style={{ justifyContent: 'space-between' }}>
                                <span className="tiny">Bắt buộc phê duyệt trước khi đăng</span>
                                <input
                                  type="checkbox"
                                  className="switch"
                                  checked={a.require_approval !== false}
                                  disabled={busyId === a.id}
                                  onChange={() => void toggleRequireApproval(a)}
                                />
                              </div>
                              <div className="fbp-quota">
                                <span className="tiny muted">
                                  Giới hạn:{' '}
                                  <input
                                    type="number"
                                    min={1}
                                    max={50}
                                    defaultValue={a.daily_post_limit || 3}
                                    className="fbp-limit"
                                    title="Số bài tối đa mỗi ngày"
                                    onBlur={(e) => void changeLimit(a, Number(e.target.value))}
                                  />{' '}
                                  bài/ngày · {a.timezone || 'Asia/Ho_Chi_Minh'}
                                </span>
                                <span className="zacc-bar">
                                  <i
                                    style={{ width: `${pct}%` }}
                                    className={pct >= 100 ? 'full' : ''}
                                  />
                                </span>
                              </div>
                              <div className="fbp-meta-grid tiny muted">
                                <span>
                                  Loại Token:{' '}
                                  <b>{a.token_type ? a.token_type : 'Chưa xác minh'}</b>
                                </span>
                                <span>
                                  Trạng thái Token:{' '}
                                  <b>
                                    {a.verification_flags?.is_valid === true
                                      ? 'Hợp lệ (is_valid = true)'
                                      : a.verification_flags?.is_valid === false
                                        ? 'Không hợp lệ / Đã thu hồi'
                                        : 'Chưa xác minh'}
                                  </b>
                                </span>
                                <span>
                                  Hạn Token:{' '}
                                  <b>
                                    {a.token_expires_at
                                      ? formatDateVi(a.token_expires_at)
                                      : a.verification_flags?.debug_token_checked &&
                                          a.verification_flags?.token_never_expires
                                        ? 'Không có thời hạn cố định'
                                        : 'Chưa xác minh'}
                                  </b>
                                </span>
                                <span>
                                  Data Access:{' '}
                                  <b>
                                    {a.data_access_expires_at
                                      ? formatDateVi(a.data_access_expires_at)
                                      : 'Chưa xác minh'}
                                  </b>
                                </span>
                                <span>
                                  Xác minh gần nhất: <b>{fmtDateTime(a.last_verified_at)}</b>
                                </span>
                                <span>
                                  debug_token:{' '}
                                  <b>
                                    {a.verification_flags?.debug_token_checked
                                      ? 'Đã xác minh'
                                      : 'Chưa xác minh'}
                                  </b>
                                </span>
                                {a.meta_app_id && (
                                  <span>
                                    App ID: <b>{a.meta_app_id}</b>
                                  </span>
                                )}
                                {a.verification_flags?.profile_id && (
                                  <span>
                                    Profile ID: <b>{a.verification_flags.profile_id}</b>
                                  </span>
                                )}
                              </div>
                              {(a.granted_scopes || []).length > 0 ? (
                                <div className="row wrap" style={{ gap: 4 }}>
                                  {(a.granted_scopes || []).map((sc) => (
                                    <span
                                      key={sc}
                                      className="badge"
                                      style={{ fontSize: 10.5, padding: '2px 6px' }}
                                    >
                                      {sc}
                                    </span>
                                  ))}
                                </div>
                              ) : (
                                <div className="tiny muted">
                                  Quyền (scopes): <b>Chưa xác minh</b> (cấu hình Meta App Secret
                                  phía backend để đọc từ debug_token).
                                </div>
                              )}
                            </div>
                          </details>
                        </>
                      )}

                      {/* Thanh thao tác gọn 1 hàng */}
                      <div className="fbp-card-act fbp-act-bar">
                        {!isConnected ? (
                          <button
                            type="button"
                            className="btn primary sm"
                            onClick={() => openConnectModal(a)}
                          >
                            <KeyRound className="icon" /> Kết nối Facebook API
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="btn sm"
                              disabled={busyId === a.id}
                              onClick={() => void handleSyncPosts(a)}
                            >
                              {busyId === a.id ? (
                                <Loader2 className="icon spin" />
                              ) : (
                                <RefreshCw className="icon" />
                              )}
                              Đồng bộ
                            </button>
                            <button
                              type="button"
                              className="btn sm"
                              disabled={busyId === a.id}
                              onClick={() => void handleHealthCheck(a)}
                            >
                              <ShieldCheck className="icon" /> Kiểm tra
                            </button>
                            <button
                              type="button"
                              className="btn sm"
                              onClick={() => {
                                setTokenModalAcc(a);
                                setNewTokenValue('');
                                setNewAppIdValue(a.meta_app_id || '2095743081085099');
                                setNewAppSecretValue('');
                              }}
                            >
                              <KeyRound className="icon" /> Đổi Token
                            </button>
                            <button
                              type="button"
                              className="btn ghost sm"
                              disabled={busyId === a.id}
                              onClick={() => void handleDisconnect(a)}
                              title="Ngắt kết nối API và xóa Token"
                            >
                              <Unplug className="icon" /> Ngắt
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          className="btn ghost sm"
                          style={{ color: '#b91c1c', marginLeft: 'auto' }}
                          disabled={busyId === a.id}
                          onClick={() => void remove(a)}
                          title="Xóa kênh"
                        >
                          <Trash2 className="icon" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Cấu hình kết nối Facebook API — Meta App Secret & debug_token */}
          {primaryConnected && (
            <section className="zo-panel">
              <header className="zo-panel-head" style={{ flexWrap: 'wrap', gap: 8 }}>
                <div>
                  <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Lock className="icon" style={{ color: 'var(--brand)' }} />
                    Cấu hình kết nối Facebook API (Meta App Secret)
                  </h2>
                  <div className="tiny muted">
                    App Secret được mã hóa AES-256-GCM tại backend, tuyệt đối không trả về trình
                    duyệt hay ghi log. Chỉ Quản trị viên (Giám đốc) được cấu hình.
                  </div>
                </div>
                <span
                  className={`fbp-pill ${primaryConnected.has_app_secret ? 'ok' : 'bad'}`}
                >
                  {primaryConnected.has_app_secret ? (
                    <>
                      <CheckCircle2 /> Đã lưu App Secret (mã hóa backend)
                    </>
                  ) : (
                    <>
                      <AlertCircle /> Chưa cấu hình App Secret
                    </>
                  )}
                </span>
              </header>

              <form
                className="fbp-secret-form"
                onSubmit={(e) => void handleSaveInlineAppSecret(e)}
              >
                <div className="fbp-secret-grid">
                  <label className="zjg-field">
                    <span>Meta App ID</span>
                    <input
                      className="field"
                      placeholder="2095743081085099"
                      value={inlineAppId}
                      onChange={(e) => setInlineAppId(e.target.value)}
                      required
                    />
                  </label>
                  <label className="zjg-field">
                    <span>
                      Meta App Secret{' '}
                      {primaryConnected.has_app_secret
                        ? '(đã lưu — nhập lại nếu muốn thay đổi)'
                        : '*'}
                    </span>
                    <div className="fbp-secret-input-wrap">
                      <input
                        type={showInlineSecret ? 'text' : 'password'}
                        className="field"
                        autoComplete="new-password"
                        placeholder={
                          primaryConnected.has_app_secret
                            ? '•••••••••••••••• (đã mã hóa backend)'
                            : 'Dán Meta App Secret của App 2095743081085099...'
                        }
                        value={inlineAppSecret}
                        onChange={(e) => setInlineAppSecret(e.target.value)}
                      />
                      <button
                        type="button"
                        className="fbp-eye-btn"
                        aria-label={showInlineSecret ? 'Ẩn App Secret' : 'Hiện App Secret'}
                        onClick={() => setShowInlineSecret((v) => !v)}
                      >
                        {showInlineSecret ? <EyeOff /> : <Eye />}
                      </button>
                    </div>
                  </label>
                </div>
                <div className="row wrap" style={{ justifyContent: 'space-between', gap: 10 }}>
                  <span className="tiny muted">
                    Fanpage áp dụng: <b>{primaryConnected.name}</b> (Page ID{' '}
                    <code>{primaryConnected.platform_account_id || 'Chưa có'}</code> · Graph{' '}
                    <code>{primaryConnected.graph_api_version || 'v27.0'}</code>)
                  </span>
                  <button
                    type="submit"
                    className="btn primary sm"
                    disabled={savingInlineSecret}
                  >
                    {savingInlineSecret ? (
                      <Loader2 className="icon spin" />
                    ) : (
                      <ShieldCheck className="icon" />
                    )}
                    Lưu và xác minh quyền API
                  </button>
                </div>
              </form>
            </section>
          )}

          {/* Posts table */}
          <section className="zo-panel">
            <header className="zo-panel-head" style={{ flexWrap: 'wrap', gap: 8 }}>
              <h2>Bài viết Fanpage ({pagePosts.length})</h2>
              <div className="row wrap" style={{ gap: 8 }}>
                <button
                  type="button"
                  className="btn primary sm"
                  onClick={openComposeModal}
                  disabled={pages.length === 0}
                >
                  <Plus className="icon" /> Tạo bài viết
                </button>
                <Link to="/approvals" className="zo-text-link">
                  Trung tâm phê duyệt
                </Link>
              </div>
            </header>
            {pagePosts.length === 0 ? (
              <div className="agp-empty">
                Chưa có bài viết nào. Bấm <b>Đồng bộ dữ liệu</b> hoặc tạo bài mới để AI soạn và gửi
                duyệt.
              </div>
            ) : (
              <div className="tablewrap">
                <table className="zo-table">
                  <thead>
                    <tr>
                      <th>Bài viết</th>
                      <th>Trạng thái</th>
                      <th>Lịch / Đăng lúc</th>
                      <th>Tương tác thật</th>
                      <th style={{ textAlign: 'right' }}>Thao tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagePosts.slice(0, 30).map((p) => {
                      const st = SOCIAL_STATUS_META[p.status] || SOCIAL_STATUS_META.draft;
                      const link = p.permalink_url || p.published_url;
                      return (
                        <tr key={p.id}>
                          <td>
                            <div className="strong">
                              {p.title}{' '}
                              <span className="tiny muted">
                                ({p.code} · v{p.content_version || 1})
                              </span>
                            </div>
                            <div className="tiny muted truncate" style={{ maxWidth: 360 }}>
                              {p.caption || '—'}
                            </div>
                            {p.error_msg && (
                              <div className="tiny" style={{ color: '#b91c1c', marginTop: 2 }}>
                                {p.error_msg}
                              </div>
                            )}
                          </td>
                          <td>
                            <span className={st.cls}>{st.label}</span>
                            {p.visibility_verified && (
                              <div className="tiny" style={{ color: '#15803d', marginTop: 2 }}>
                                ✓ Đã xác minh trên FB
                              </div>
                            )}
                          </td>
                          <td className="tiny muted">
                            {p.published_at
                              ? fmtDateTime(p.published_at)
                              : p.scheduled_at
                                ? fmtDateTime(p.scheduled_at)
                                : 'Chưa đặt lịch'}
                          </td>
                          <td className="tiny">
                            {p.status === 'published' ? (
                              <span>
                                👍 {p.likes_count} · 💬 {p.comments_count} · ↗ {p.shares_count}
                              </span>
                            ) : (
                              <span className="muted">—</span>
                            )}
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            <div className="row wrap" style={{ justifyContent: 'flex-end', gap: 4 }}>
                              {(p.status === 'draft' || p.status === 'rejected') && (
                                <button
                                  type="button"
                                  className="btn sm"
                                  disabled={busyId === p.id}
                                  onClick={() => void handleSubmitApproval(p)}
                                >
                                  <ShieldCheck className="icon" /> Gửi duyệt
                                </button>
                              )}
                              {p.status === 'pending_approval' && (
                                <>
                                  <button
                                    type="button"
                                    className="btn primary sm"
                                    disabled={busyId === p.id}
                                    onClick={() => void handleApprovePost(p)}
                                  >
                                    <ShieldCheck className="icon" /> Duyệt
                                  </button>
                                  <button
                                    type="button"
                                    className="btn ghost sm"
                                    disabled={busyId === p.id}
                                    onClick={() => void handleRejectPost(p)}
                                  >
                                    Từ chối
                                  </button>
                                </>
                              )}
                              {(p.status === 'approved' || p.status === 'scheduled') && (
                                <button
                                  type="button"
                                  className="btn primary sm"
                                  disabled={busyId === p.id}
                                  onClick={() => void handlePublishNow(p)}
                                  title="Đăng thử / đăng ngay bài đã được phê duyệt lên Facebook và xác minh permalink"
                                >
                                  <Send className="icon" /> Đăng thử ngay
                                </button>
                              )}
                              {(p.status === 'failed' || p.status === 'unknown_result') && (
                                <button
                                  type="button"
                                  className="btn sm"
                                  disabled={busyId === p.id}
                                  onClick={() => void handleRetryPost(p)}
                                >
                                  <RefreshCw className="icon" /> Đăng lại
                                </button>
                              )}
                              {link && (
                                <a
                                  href={link}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="btn ghost sm"
                                  title="Mở bài trên Facebook"
                                >
                                  <ExternalLink className="icon" />
                                </a>
                              )}
                              <button
                                type="button"
                                className="btn ghost sm"
                                title="Xem lịch sử thử đăng"
                                onClick={() => void openAttempts(p)}
                              >
                                <History className="icon" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      {/* TAB 2: CAPABILITY GATES */}
      {subTab === 'capabilities' && (
        <section className="zo-panel">
          <header className="zo-panel-head" style={{ flexWrap: 'wrap', gap: 10 }}>
            <div>
              <h2>Quyền Meta Graph API &amp; Năng lực hệ thống</h2>
              <div className="tiny muted">
                Chỉ kích hoạt tính năng khi Token đã được Meta cấp đúng quyền — không suy đoán, không
                giả lập dữ liệu.
              </div>
            </div>
            {primaryConnected && (
              <div className="row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="btn sm"
                  disabled={busyId === primaryConnected.id}
                  onClick={() => void handleHealthCheck(primaryConnected)}
                >
                  <ShieldCheck className="icon" /> Kiểm tra lại
                </button>
                <button
                  type="button"
                  className="btn primary sm"
                  onClick={() => {
                    setTokenModalAcc(primaryConnected);
                    setNewTokenValue('');
                    setNewAppIdValue(primaryConnected.meta_app_id || '2095743081085099');
                    setNewAppSecretValue('');
                  }}
                >
                  <KeyRound className="icon" />
                  {primaryConnected.verification_flags?.debug_token_checked
                    ? 'Cập nhật Token'
                    : 'Nhập App Secret xác minh'}
                </button>
              </div>
            )}
          </header>

          {!primaryConnected?.capabilities ? (
            <div className="agp-empty">
              Hãy kết nối Facebook API để xem trạng thái quyền chi tiết của Fanpage.
            </div>
          ) : (() => {
            const caps = primaryConnected.capabilities;
            const isVerified = Boolean(primaryConnected.verification_flags?.debug_token_checked);
            const grantedSet = new Set(
              (primaryConnected.granted_scopes || []).map((s) => s.toLowerCase()),
            );
            const capItems = [
              {
                key: 'publishing',
                title: 'Đăng bài Fanpage',
                desc: 'Đăng bài chữ, ảnh, nhiều ảnh, video và tự xác minh permalink sau khi duyệt.',
                icon: Send,
                cap: caps.publishing,
              },
              {
                key: 'post_sync',
                title: 'Đồng bộ bài viết & Tương tác',
                desc: 'Kéo bài viết, hình ảnh, permalink và lượt thích/bình luận/chia sẻ thật từ Fanpage.',
                icon: RefreshCw,
                cap: caps.post_sync,
              },
              {
                key: 'comments_moderation',
                title: 'Quản lý bình luận',
                desc: 'Đọc, phân loại, ẩn hoặc phản hồi bình luận khách hàng trên bài viết.',
                icon: MessageSquare,
                cap: caps.comments_moderation,
              },
              {
                key: 'messenger',
                title: 'Hộp thư Messenger',
                desc: 'Tiếp nhận và phản hồi tin nhắn khách hàng gửi về Fanpage.',
                icon: MessageCircle,
                cap: caps.messenger,
              },
              {
                key: 'insights',
                title: 'Báo cáo chuyên sâu (Insights)',
                desc: 'Thống kê lượt tiếp cận (Reach), hiển thị (Impressions) và tăng trưởng trang.',
                icon: BarChart3,
                cap: caps.insights,
              },
              {
                key: 'webhook',
                title: 'Webhook thời gian thực',
                desc: 'Nhận thông báo tức thì khi có bình luận, tin nhắn hoặc sự kiện mới từ Meta.',
                icon: Radio,
                cap: caps.webhook,
              },
            ];
            const readyCount = capItems.filter((i) => i.cap.enabled).length;

            return (
              <div className="stack" style={{ gap: 14 }}>
                {/* Banner trạng thái tổng quan phân biệt chính xác từng nguyên nhân */}
                {isVerified ? (
                  <div className="fbp-cap-banner ok">
                    <div className="fbp-cap-banner-main">
                      <CheckCircle2 className="icon" />
                      <div>
                        <div className="strong small">
                          Đã xác minh qua <code>debug_token</code> · Sẵn sàng {readyCount}/
                          {capItems.length} nhóm năng lực
                        </div>
                        <div className="tiny muted">
                          Fanpage <b>{primaryConnected.name}</b> · Loại Token:{' '}
                          <b>{primaryConnected.token_type || 'PAGE'}</b> · Quyền đã cấp:{' '}
                          <b>{(primaryConnected.granted_scopes || []).length}</b> · Xác minh gần
                          nhất: <b>{fmtDateTime(primaryConnected.last_verified_at)}</b>
                        </div>
                      </div>
                    </div>
                  </div>
                ) : primaryConnected.verification_flags?.debug_token_error ? (
                  <div className="fbp-cap-banner warn">
                    <div className="fbp-cap-banner-main">
                      <AlertCircle className="icon" />
                      <div>
                        <div className="strong small">
                          Xác minh <code>debug_token</code> không thành công (
                          {primaryConnected.verification_flags.debug_token_error_code || 'LỖI META'}
                          )
                        </div>
                        <div className="tiny muted">
                          {primaryConnected.verification_flags.debug_token_error}
                        </div>
                      </div>
                    </div>
                  </div>
                ) : primaryConnected.has_app_secret ? (
                  <div className="fbp-cap-banner warn">
                    <div className="fbp-cap-banner-main">
                      <AlertTriangle className="icon" />
                      <div>
                        <div className="strong small">
                          App Secret đã được lưu mã hóa — sẵn sàng chạy <code>debug_token</code>
                        </div>
                        <div className="tiny muted">
                          Hệ thống đã có Meta App Secret được mã hóa AES-256-GCM trong Database cho
                          Fanpage <b>{primaryConnected.name}</b>. Bấm <b>Kiểm tra lại</b> ở góc
                          phải để gọi <code>debug_token</code> và mở các cổng năng lực ngay.
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="fbp-cap-banner warn">
                    <div className="fbp-cap-banner-main">
                      <AlertTriangle className="icon" />
                      <div>
                        <div className="strong small">
                          Chưa cấu hình Meta App Secret (chưa chạy <code>debug_token</code>)
                        </div>
                        <div className="tiny muted">
                          Database và server đều chưa có Meta App Secret cho App{' '}
                          <code>{primaryConnected.meta_app_id || '2095743081085099'}</code>. Bấm{' '}
                          <b>Nhập App Secret xác minh</b> để lưu mã hóa AES-256-GCM và xác thực
                          quyền thật từ Meta.
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* Lưới 6 năng lực chuyên nghiệp */}
                <div className="fbp-cap-grid">
                  {capItems.map((item) => {
                    const Icon = item.icon;
                    const stateCls = item.cap.enabled
                      ? 'ready'
                      : !isVerified
                        ? 'unverified'
                        : 'missing';
                    const badgeLabel = item.cap.enabled
                      ? 'Sẵn sàng'
                      : !isVerified
                        ? 'Chưa xác minh'
                        : 'Cần bổ sung quyền';

                    return (
                      <div key={item.key} className={`fbp-cap-card ${stateCls}`}>
                        <div className="fbp-cap-top">
                          <span className={`fbp-cap-ico ${stateCls}`}>
                            <Icon />
                          </span>
                          <div className="fbp-cap-title-wrap">
                            <div className="fbp-cap-title">{item.title}</div>
                            <span className={`fbp-cap-pill ${stateCls}`}>
                              {item.cap.enabled ? <CheckCircle2 /> : <Lock />}
                              {badgeLabel}
                            </span>
                          </div>
                        </div>
                        <p className="tiny muted fbp-cap-desc">{item.desc}</p>

                        <div className="fbp-cap-scopes">
                          {item.cap.required_scopes.map((sc) => {
                            const hasScope = isVerified && grantedSet.has(sc.toLowerCase());
                            const missingScope = isVerified && !hasScope;
                            return (
                              <span
                                key={sc}
                                className={`fbp-scope-chip ${hasScope ? 'ok' : missingScope ? 'miss' : ''}`}
                              >
                                {hasScope ? '✓ ' : missingScope ? '✕ ' : '○ '}
                                {sc}
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })()}
        </section>
      )}

      {/* TAB 3: BRAND PROFILE SOCGO */}
      {subTab === 'brand' && (
        <section className="zo-panel">
          <header className="zo-panel-head">
            <div>
              <h2>Hồ sơ thương hiệu SOCGO (Brand Profile)</h2>
              <div className="tiny muted">
                SOCGO AI Facebook Marketing Manager đọc trực tiếp hồ sơ này khi lập kế hoạch & soạn
                bài.
              </div>
            </div>
          </header>
          {!brandProfile ? (
            <div className="agp-empty">Đang tải hồ sơ thương hiệu...</div>
          ) : (
            <form className="stack" style={{ gap: 12 }} onSubmit={(e) => void handleSaveBrandProfile(e)}>
              <div className="grid2">
                <label className="zjg-field">
                  <span>Thương hiệu</span>
                  <input
                    className="field"
                    value={brandProfile.brand_name}
                    onChange={(e) =>
                      setBrandProfile({ ...brandProfile, brand_name: e.target.value })
                    }
                  />
                </label>
                <label className="zjg-field">
                  <span>Slogan</span>
                  <input
                    className="field"
                    value={brandProfile.slogan}
                    onChange={(e) => setBrandProfile({ ...brandProfile, slogan: e.target.value })}
                  />
                </label>
              </div>
              <div className="grid2">
                <label className="zjg-field">
                  <span>Website khách hàng</span>
                  <input
                    className="field"
                    value={brandProfile.customer_website}
                    onChange={(e) =>
                      setBrandProfile({ ...brandProfile, customer_website: e.target.value })
                    }
                  />
                </label>
                <label className="zjg-field">
                  <span>Website tài xế</span>
                  <input
                    className="field"
                    value={brandProfile.driver_website}
                    onChange={(e) =>
                      setBrandProfile({ ...brandProfile, driver_website: e.target.value })
                    }
                  />
                </label>
              </div>
              <label className="zjg-field">
                <span>Giọng điệu thương hiệu</span>
                <input
                  className="field"
                  value={brandProfile.tone_of_voice}
                  onChange={(e) =>
                    setBrandProfile({ ...brandProfile, tone_of_voice: e.target.value })
                  }
                />
              </label>
              <label className="zjg-field">
                <span>Nguyên tắc cứng (AI không được vi phạm)</span>
                <textarea
                  className="field"
                  rows={3}
                  value={brandProfile.hard_rules}
                  onChange={(e) =>
                    setBrandProfile({ ...brandProfile, hard_rules: e.target.value })
                  }
                />
              </label>
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button type="submit" className="btn primary" disabled={savingBrand}>
                  {savingBrand ? <Loader2 className="icon spin" /> : <FileText className="icon" />}
                  Lưu Brand Profile
                </button>
              </div>
            </form>
          )}
        </section>
      )}

      {/* TAB 4: AUDIT LOGS */}
      {subTab === 'audit' && (
        <section className="zo-panel">
          <header className="zo-panel-head">
            <h2>Nhật ký kiểm toán bảo mật (Audit Logs)</h2>
            <button
              type="button"
              className="btn ghost sm"
              onClick={() => void api.socialListAuditLogs(40).then(setAuditLogs)}
            >
              <RefreshCw className="icon" /> Làm mới
            </button>
          </header>
          {auditLogs.length === 0 ? (
            <div className="agp-empty">Chưa có bản ghi kiểm toán nào.</div>
          ) : (
            <div className="tablewrap">
              <table className="zo-table">
                <thead>
                  <tr>
                    <th>Thời gian</th>
                    <th>Người thực hiện</th>
                    <th>Hành động</th>
                    <th>Chi tiết</th>
                  </tr>
                </thead>
                <tbody>
                  {auditLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="tiny muted">{fmtDateTime(log.created_at)}</td>
                      <td className="tiny strong">{log.actor_name}</td>
                      <td>
                        <code className="tiny">{log.action}</code>
                      </td>
                      <td className="tiny">{log.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* MODAL: Connect / Upgrade Facebook API */}
      <Dialog open={connectOpen} onOpenChange={setConnectOpen}>
        <DialogContent
          title={
            targetAccount
              ? `Kết nối Facebook API — ${targetAccount.name}`
              : 'Kết nối Fanpage Facebook qua Meta Graph API'
          }
          description="Token được mã hóa AES-256-GCM tại backend, tuyệt đối không lưu localStorage hay lộ ra log."
          style={{ maxWidth: 560 }}
        >
          <div className="v2-modal-body">
            <form className="stack" style={{ gap: 10 }} onSubmit={(e) => void handleSaveAndConnect(e)}>
              <div className="grid2">
                <label className="zjg-field">
                  <span>Tên kênh</span>
                  <input
                    className="field"
                    placeholder="VD: SocGO Official"
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                  />
                </label>
                <label className="zjg-field">
                  <span>Page ID *</span>
                  <input
                    className="field"
                    placeholder="VD: 103234235617073"
                    value={formPageId}
                    onChange={(e) => setFormPageId(e.target.value)}
                    required
                  />
                </label>
              </div>
              <label className="zjg-field">
                <span>Page URL</span>
                <input
                  className="field"
                  placeholder="https://www.facebook.com/socgo.official/"
                  value={formPageUrl}
                  onChange={(e) => setFormPageUrl(e.target.value)}
                />
              </label>
              <label className="zjg-field">
                <span>Page Access Token *</span>
                <input
                  type="password"
                  className="field"
                  placeholder="Dán Page Access Token mới tạo từ Meta..."
                  value={formToken}
                  onChange={(e) => setFormToken(e.target.value)}
                  required
                />
              </label>
              <div className="grid2">
                <label className="zjg-field">
                  <span>Meta App ID</span>
                  <input
                    className="field"
                    placeholder="VD: 2095743081085099"
                    value={formAppId}
                    onChange={(e) => setFormAppId(e.target.value)}
                  />
                </label>
                <label className="zjg-field">
                  <span>Graph API Version</span>
                  <input
                    className="field"
                    placeholder="v27.0"
                    value={formGraphVer}
                    onChange={(e) => setFormGraphVer(e.target.value)}
                  />
                </label>
              </div>
              <label className="zjg-field">
                <span>Meta App Secret (tùy chọn — bật debug_token, mã hóa AES-256-GCM backend)</span>
                <div className="fbp-secret-input-wrap">
                  <input
                    type={showFormSecret ? 'text' : 'password'}
                    className="field"
                    autoComplete="new-password"
                    placeholder="Để trống nếu đã cấu hình META_APP_SECRET trên server..."
                    value={formAppSecret}
                    onChange={(e) => setFormAppSecret(e.target.value)}
                  />
                  <button
                    type="button"
                    className="fbp-eye-btn"
                    aria-label={showFormSecret ? 'Ẩn App Secret' : 'Hiện App Secret'}
                    onClick={() => setShowFormSecret((v) => !v)}
                  >
                    {showFormSecret ? <EyeOff /> : <Eye />}
                  </button>
                </div>
              </label>
              <div className="grid2">
                <label className="zjg-field">
                  <span>Giới hạn bài/ngày (mặc định 3)</span>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    className="field"
                    value={formDailyLimit}
                    onChange={(e) => setFormDailyLimit(Number(e.target.value) || 3)}
                  />
                </label>
                <label className="zjg-field">
                  <span>Múi giờ</span>
                  <input
                    className="field"
                    value={formTimezone}
                    onChange={(e) => setFormTimezone(e.target.value)}
                  />
                </label>
              </div>
              <div className="row" style={{ justifyContent: 'space-between', gap: 12 }}>
                <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={formRequireApproval}
                    onChange={(e) => setFormRequireApproval(e.target.checked)}
                  />
                  <span className="tiny">Yêu cầu phê duyệt trước khi đăng (Khuyên bật)</span>
                </label>
                <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={formAutoPublish}
                    onChange={(e) => setFormAutoPublish(e.target.checked)}
                  />
                  <span className="tiny">Bật đăng bài tự động</span>
                </label>
              </div>

              {testResult && (
                <div
                  className="tiny"
                  style={{
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: testResult.ok ? '#f0fdf4' : '#fef2f2',
                    border: `1px solid ${testResult.ok ? '#bbf7d0' : '#fecaca'}`,
                    color: testResult.ok ? '#166534' : '#991b1b',
                  }}
                >
                  {testResult.ok ? (
                    <>
                      <b>✓ Kết nối thành công:</b> {testResult.page_name} (ID {testResult.page_id})
                      {testResult.warnings.length > 0 && (
                        <div style={{ marginTop: 4 }}>{testResult.warnings.join(' · ')}</div>
                      )}
                    </>
                  ) : (
                    <>
                      <b>✗ Kết nối thất bại ({testResult.connection_status}):</b>{' '}
                      {testResult.error_message}
                    </>
                  )}
                </div>
              )}

              <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
                <button
                  type="button"
                  className="btn"
                  disabled={testingConn}
                  onClick={() => void handleTestConnection()}
                >
                  {testingConn ? <Loader2 className="icon spin" /> : <ShieldCheck className="icon" />}
                  Kiểm tra kết nối
                </button>
                <button type="submit" className="btn primary" disabled={connecting}>
                  {connecting ? <Loader2 className="icon spin" /> : <KeyRound className="icon" />}
                  Lưu và kết nối
                </button>
              </div>
            </form>
          </div>
        </DialogContent>
      </Dialog>

      {/* MODAL: Update Token / App Secret */}
      <Dialog open={Boolean(tokenModalAcc)} onOpenChange={(o) => !o && setTokenModalAcc(null)}>
        <DialogContent
          title="Cập nhật Token & Xác minh debug_token"
          description={`Fanpage: ${tokenModalAcc?.name || ''} (ID ${tokenModalAcc?.platform_account_id || ''})`}
          style={{ maxWidth: 480 }}
        >
          <div className="v2-modal-body">
            <form className="stack" style={{ gap: 12 }} onSubmit={(e) => void handleUpdateToken(e)}>
              <label className="zjg-field">
                <span>Meta App ID *</span>
                <input
                  className="field"
                  placeholder="2095743081085099"
                  value={newAppIdValue}
                  onChange={(e) => setNewAppIdValue(e.target.value)}
                  required
                />
              </label>
              <label className="zjg-field">
                <span>Page Access Token mới (để trống nếu chỉ muốn nhập App Secret)</span>
                <input
                  type="password"
                  className="field"
                  placeholder="Để trống để giữ nguyên Token hiện tại..."
                  value={newTokenValue}
                  onChange={(e) => setNewTokenValue(e.target.value)}
                />
              </label>
              <label className="zjg-field">
                <span>Meta App Secret (mã hóa AES-256-GCM tại backend, bật debug_token)</span>
                <div className="fbp-secret-input-wrap">
                  <input
                    type={showModalSecret ? 'text' : 'password'}
                    className="field"
                    autoComplete="new-password"
                    placeholder="Dán App Secret của Meta App 2095743081085099..."
                    value={newAppSecretValue}
                    onChange={(e) => setNewAppSecretValue(e.target.value)}
                  />
                  <button
                    type="button"
                    className="fbp-eye-btn"
                    aria-label={showModalSecret ? 'Ẩn App Secret' : 'Hiện App Secret'}
                    onClick={() => setShowModalSecret((v) => !v)}
                  >
                    {showModalSecret ? <EyeOff /> : <Eye />}
                  </button>
                </div>
              </label>
              <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn" onClick={() => setTokenModalAcc(null)}>
                  Hủy
                </button>
                <button type="submit" className="btn primary" disabled={updatingToken}>
                  {updatingToken ? <Loader2 className="icon spin" /> : <ShieldCheck className="icon" />}
                  Lưu và xác minh quyền API
                </button>
              </div>
            </form>
          </div>
        </DialogContent>
      </Dialog>

      {/* MODAL: Compose Facebook Post */}
      <Dialog open={composeOpen} onOpenChange={setComposeOpen}>
        <DialogContent
          title="Tạo bài viết Fanpage Facebook"
          description="Lưu nháp hoặc gửi duyệt mức đỏ. Hệ thống chỉ cho phép đăng sau khi Giám đốc phê duyệt."
          style={{ maxWidth: 560 }}
        >
          <div className="v2-modal-body">
            <div className="stack" style={{ gap: 10 }}>
              <label className="zjg-field">
                <span>Fanpage đăng bài *</span>
                <select
                  className="field"
                  value={compAccountId}
                  onChange={(e) => setCompAccountId(e.target.value)}
                >
                  {pages.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.platform_account_id || 'Chưa có ID'})
                    </option>
                  ))}
                </select>
              </label>
              <label className="zjg-field">
                <span>Tiêu đề quản trị *</span>
                <input
                  className="field"
                  placeholder="VD: Giới thiệu tính năng đặt xe hẹn giờ SocGO"
                  value={compTitle}
                  onChange={(e) => setCompTitle(e.target.value)}
                />
              </label>
              <label className="zjg-field">
                <span>Nội dung bài viết *</span>
                <textarea
                  className="field"
                  rows={5}
                  placeholder="Soạn nội dung đăng lên Fanpage SocGO Official..."
                  value={compCaption}
                  onChange={(e) => setCompCaption(e.target.value)}
                />
              </label>
              <div className="grid2">
                <label className="zjg-field">
                  <span>Hashtags</span>
                  <input
                    className="field"
                    value={compHashtags}
                    onChange={(e) => setCompHashtags(e.target.value)}
                  />
                </label>
                <label className="zjg-field">
                  <span>Lịch đăng dự kiến (tùy chọn)</span>
                  <input
                    type="datetime-local"
                    className="field"
                    value={compScheduledAt}
                    onChange={(e) => setCompScheduledAt(e.target.value)}
                  />
                </label>
              </div>
              <label className="zjg-field">
                <span>URL ảnh / video công khai (tùy chọn)</span>
                <input
                  className="field"
                  placeholder="https://..."
                  value={compMediaUrl}
                  onChange={(e) => setCompMediaUrl(e.target.value)}
                />
              </label>
              <div className="row wrap" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
                <button type="button" className="btn" onClick={() => setComposeOpen(false)}>
                  Hủy
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={savingPost}
                  onClick={() => void handleCreatePost(false)}
                >
                  <FileText className="icon" /> Lưu nháp
                </button>
                <button
                  type="button"
                  className="btn primary"
                  disabled={savingPost}
                  onClick={() => void handleCreatePost(true)}
                >
                  {savingPost ? <Loader2 className="icon spin" /> : <ShieldCheck className="icon" />}
                  Gửi duyệt
                </button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* MODAL: Publish Attempts */}
      <Dialog open={Boolean(attemptsPost)} onOpenChange={(o) => !o && setAttemptsPost(null)}>
        <DialogContent
          title={`Lịch sử thử đăng — ${attemptsPost?.code || ''}`}
          description={attemptsPost?.title || ''}
          style={{ maxWidth: 540 }}
        >
          <div className="v2-modal-body">
            {loadingAttempts ? (
              <div className="tiny muted">Đang tải lịch sử...</div>
            ) : attemptsList.length === 0 ? (
              <div className="tiny muted">Chưa có lần thử đăng nào cho bài viết này.</div>
            ) : (
              <div className="stack" style={{ gap: 8 }}>
                {attemptsList.map((a) => (
                  <div key={a.id} className="fbp-card" style={{ padding: '8px 10px' }}>
                    <div className="row" style={{ justifyContent: 'space-between' }}>
                      <span className="tiny strong">
                        Lần #{a.attempt_no} · {a.status}
                      </span>
                      <span className="tiny muted">
                        <Clock style={{ width: 11, height: 11, display: 'inline', marginRight: 3 }} />
                        {fmtDateTime(a.created_at)} ({a.duration_ms}ms)
                      </span>
                    </div>
                    {a.response_post_id && (
                      <div className="tiny" style={{ color: '#15803d' }}>
                        Post ID: <code>{a.response_post_id}</code>
                      </div>
                    )}
                    {a.error_message && (
                      <div className="tiny" style={{ color: '#b91c1c' }}>
                        <XCircle style={{ width: 11, height: 11, display: 'inline', marginRight: 3 }} />
                        {a.error_code ? `[${a.error_code}] ` : ''}
                        {a.error_message}
                        {a.fbtrace_id ? ` (fbtrace: ${a.fbtrace_id})` : ''}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
