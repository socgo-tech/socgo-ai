import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  CalendarClock,
  CheckCircle2,
  Copy,
  ExternalLink,
  ImagePlus,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { api, withMediaToken } from '@/lib/api';
import {
  MAX_ATTACHMENT_SIZE_BYTES,
  extractClipboardFiles,
  validateAttachmentFiles,
  type AttachmentInputSource,
} from '@/lib/attachments';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import {
  DateRangeFilter,
  INITIAL_DATE_RANGE,
  isDateRangeActive,
  matchesDateRange,
  type DateRangeValue,
} from '@/components/DateRangeFilter';
import { formatDateVi, formatTimeVi, normalizeVi } from '@/lib/utils';
import type {
  SocialAccount,
  SocialAiAsset,
  SocialContentType,
  SocialPlatform,
  SocialPost,
  SocialPostStatus,
  SocialTarget,
} from '@/types';
import { SocialNav } from './SocialNav';

const STATUS_META: Record<SocialPostStatus, { label: string; cls: string }> = {
  draft: { label: 'Nháp', cls: '' },
  pending_approval: { label: 'Chờ CEO duyệt', cls: 'yellow' },
  scheduled: { label: 'Đã lên lịch', cls: 'blue' },
  publishing: { label: 'Đang đăng', cls: 'blue' },
  published: { label: 'Đã xuất bản', cls: 'green' },
  failed: { label: 'Lỗi đăng', cls: 'red' },
  rejected: { label: 'Từ chối', cls: 'red' },
};

const PLATFORM_BADGE: Record<SocialPlatform, { label: string; color: string }> = {
  facebook: { label: 'Facebook', color: '#1877F2' },
  tiktok: { label: 'TikTok', color: '#0f172a' },
  youtube: { label: 'YouTube', color: '#FF0000' },
};

export function SocialPostsPage() {
  const { showToast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  const [posts, setPosts] = useState<SocialPost[]>([]);
  const [accounts, setAccounts] = useState<SocialAccount[]>([]);
  const [aiAssets, setAiAssets] = useState<SocialAiAsset[]>([]);
  const [loading, setLoading] = useState(true);

  const [platformFilter, setPlatformFilter] = useState<'' | SocialPlatform>(
    (searchParams.get('platform') as SocialPlatform) || ''
  );
  const [statusFilter, setStatusFilter] = useState<'' | SocialPostStatus>('');

  // Modal xem chi tiết / chỉnh sửa / hẹn lịch đăng khi kích vào 1 bài trong Kho nội dung
  const [detailPost, setDetailPost] = useState<SocialPost | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editCaption, setEditCaption] = useState('');
  const [editHashtags, setEditHashtags] = useState('');
  const [editAccountId, setEditAccountId] = useState('');
  const [editScheduledAt, setEditScheduledAt] = useState('');
  const [savingDetail, setSavingDetail] = useState(false);

  const openDetail = (p: SocialPost) => {
    setDetailPost(p);
    setEditTitle(p.title || '');
    setEditCaption(p.caption || '');
    setEditHashtags((p.hashtags || []).join(' '));
    setEditAccountId(p.account_id || '');
    if (p.scheduled_at) {
      const dt = new Date(new Date(p.scheduled_at).getTime() + 7 * 3600_000);
      setEditScheduledAt(dt.toISOString().slice(0, 16));
    } else {
      setEditScheduledAt('');
    }
  };

  const handleSaveDetail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailPost) return;
    setSavingDetail(true);
    try {
      const hashtags = editHashtags
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => (s.startsWith('#') ? s : `#${s}`));
      const scheduledIso = editScheduledAt ? new Date(`${editScheduledAt}:00+07:00`).toISOString() : null;
      const patch: Record<string, unknown> = {
        title: editTitle.trim() || detailPost.title,
        caption: editCaption,
        hashtags,
        account_id: editAccountId || null,
        scheduled_at: scheduledIso,
      };
      if (scheduledIso && detailPost.status === 'draft') {
        patch.status = 'scheduled';
      }
      await api.socialUpdatePost(detailPost.id, patch);
      setDetailPost(null);
      await loadData();
      showToast(scheduledIso ? 'Đã lưu nội dung và cập nhật lịch đăng!' : 'Đã lưu thay đổi nội dung.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể lưu thay đổi.');
    } finally {
      setSavingDetail(false);
    }
  };

  const handleCopyCaption = async () => {
    const full = [editCaption.trim(), editHashtags.trim()].filter(Boolean).join('\n\n');
    if (!full) return;
    try {
      await navigator.clipboard.writeText(full);
      showToast('Đã sao chép nội dung & hashtag!');
    } catch {
      showToast('Không thể sao chép tự động — anh bôi đen để copy nhé.');
    }
  };
  const [query, setQuery] = useState('');
  const [dateRange, setDateRange] = useState<DateRangeValue>(INITIAL_DATE_RANGE);

  // Create modal
  const [createOpen, setCreateOpen] = useState(searchParams.get('new') === '1');
  const [selectedPlatforms, setSelectedPlatforms] = useState<SocialPlatform[]>(() => {
    const p = searchParams.get('platform') as SocialPlatform | null;
    return p && ['facebook', 'tiktok', 'youtube'].includes(p) ? [p] : ['facebook'];
  });
  const [accountMap, setAccountMap] = useState<Record<string, string>>({});
  const [fbTargets, setFbTargets] = useState<SocialTarget[]>([]);
  const [targetIds, setTargetIds] = useState<string[]>([]);
  const [contentType, setContentType] = useState<SocialContentType>('post');
  const [title, setTitle] = useState('');
  const [caption, setCaption] = useState('');
  const [hashtagsText, setHashtagsText] = useState('#socgo #tuyendung');
  const [mediaUrls, setMediaUrls] = useState<string[]>([]);
  const [scheduledAt, setScheduledAt] = useState('');
  const [submitApproval, setSubmitApproval] = useState(true);
  const [sourceTaskId, setSourceTaskId] = useState('');
  const [saving, setSaving] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const [pst, accs, assets] = await Promise.all([
        api.socialListPosts(),
        api.socialListAccounts(),
        api.socialAiAssets().catch(() => []),
      ]);
      api
        .socialListTargets('facebook')
        .then(setFbTargets)
        .catch(() => undefined);
      setPosts(pst);
      setAccounts(accs);
      setAiAssets(assets);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải kho bài đăng MXH.');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useRealtime(['social_posts', 'approvals'], loadData);

  // Tài khoản Facebook không phải Fanpage đã nối API -> đăng qua trình duyệt trên máy anh, chọn nhóm cần đăng
  const fbAcc = accounts.find((a) => a.id === accountMap.facebook);
  const fbBrowserMode = Boolean(
    selectedPlatforms.includes('facebook') &&
      fbAcc &&
      !(fbAcc.account_type === 'page' && fbAcc.connection_mode === 'api_token' && fbAcc.has_credentials)
  );
  const postableGroups = fbTargets.filter((t) => t.post_permission !== 'readonly');

  const togglePlatform = (pl: SocialPlatform) => {
    setSelectedPlatforms((prev) =>
      prev.includes(pl) ? (prev.length > 1 ? prev.filter((x) => x !== pl) : prev) : [...prev, pl]
    );
  };

  const applyAiAsset = (taskId: string) => {
    setSourceTaskId(taskId);
    const found = aiAssets.find((a) => a.id === taskId);
    if (!found) return;
    if (!title.trim()) setTitle(found.title);
    if (!caption.trim() && found.output_text) {
      setCaption(found.output_text.slice(0, 1500));
    }
    showToast(`Đã nạp nội dung từ phiếu ${found.code}.`);
  };

  const handleUploadMedia = async (
    files: FileList | File[] | null,
    source: AttachmentInputSource = 'picker'
  ) => {
    if (!files) return;
    const { valid, errors } = validateAttachmentFiles(files, {
      existingCount: mediaUrls.length,
      maxCount: 10,
      maxSizeBytes: MAX_ATTACHMENT_SIZE_BYTES,
      mode: 'social',
      source,
    });
    if (errors.length > 0) {
      showToast(errors[0]);
    }
    if (valid.length === 0) return;
    try {
      const uploaded: string[] = [];
      for (const f of valid) {
        const res = await api.socialUploadMedia(f);
        uploaded.push(res.url);
      }
      setMediaUrls((prev) => [...prev, ...uploaded]);
      showToast(`Đã tải lên ${uploaded.length} tệp ảnh/video.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Tải media thất bại.');
    }
  };

  const handleMediaPaste = (e: React.ClipboardEvent) => {
    const pastedFiles = extractClipboardFiles(e.clipboardData);
    if (pastedFiles.length === 0) return;
    e.preventDefault();
    void handleUploadMedia(pastedFiles, 'paste');
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || selectedPlatforms.length === 0) return;
    setSaving(true);
    try {
      await api.socialCreatePosts({
        platforms: selectedPlatforms,
        account_map: accountMap,
        target_ids: fbBrowserMode ? targetIds : [],
        content_type: contentType,
        title: title.trim(),
        caption,
        hashtags: hashtagsText
          .split(/[\s,]+/)
          .map((t) => t.trim())
          .filter(Boolean),
        media_urls: mediaUrls,
        scheduled_at: scheduledAt ? new Date(scheduledAt).toISOString() : null,
        submit_for_approval: submitApproval,
        source_task_id: sourceTaskId || null,
      });
      setCreateOpen(false);
      setSearchParams({});
      setTitle('');
      setCaption('');
      setMediaUrls([]);
      setTargetIds([]);
      setScheduledAt('');
      setSourceTaskId('');
      await loadData();
      showToast(
        submitApproval
          ? 'Đã tạo bài đăng và trình CEO duyệt! Duyệt xong sẽ tự lên lịch xuất bản.'
          : 'Đã lưu bản nháp bài đăng MXH.'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tạo bài đăng.');
    } finally {
      setSaving(false);
    }
  };

  const handleMarkPublished = async (p: SocialPost) => {
    try {
      await api.socialMarkPublished(p.id, p.published_url || '');
      await loadData();
      showToast(`Đã cập nhật ${p.code} thành Đã xuất bản.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Cập nhật thất bại.');
    }
  };

  const handleDelete = async (p: SocialPost) => {
    try {
      await api.socialDeletePost(p.id);
      await loadData();
      showToast(`Đã xóa bài ${p.code}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Xóa thất bại.');
    }
  };

  const hasFilters = Boolean(query.trim() || platformFilter || statusFilter || isDateRangeActive(dateRange));

  const filtered = useMemo(() => {
    const q = normalizeVi(query);
    return posts.filter((p) => {
      if (platformFilter && p.platform !== platformFilter) return false;
      if (statusFilter && p.status !== statusFilter) return false;
      if (
        q &&
        !normalizeVi(p.title).includes(q) &&
        !normalizeVi(p.code).includes(q) &&
        !normalizeVi(p.caption).includes(q)
      ) {
        return false;
      }
      if (!matchesDateRange(p.scheduled_at || p.created_at, dateRange)) return false;
      return true;
    });
  }, [posts, platformFilter, statusFilter, query, dateRange]);

  return (
    <div className="zo-page m-bleed">
      <header className="zo-head">
        <div>
          <h1>Kho nội dung Mạng xã hội</h1>
          <p className="muted small" style={{ marginTop: 4 }}>
            Lưu trữ bài viết, caption, ảnh/video chuẩn bị sẵn cho Facebook · TikTok · YouTube — hoặc lấy trực tiếp từ AI Marketing.
          </p>
        </div>

        <div className="row wrap" style={{ gap: 8 }}>
          <Link to="/social/schedule" className="btn">
            <CalendarClock className="icon" />
            Xem Lịch đăng
          </Link>
          <button type="button" className="btn primary" onClick={() => setCreateOpen(true)}>
            <Plus className="icon" />
            Thêm nội dung mới
          </button>
        </div>
      </header>

      <SocialNav />

      <div className="tasks-toolbar">
        <div className="pp-seg-tabs">
          {(
            [
              { k: '', label: `Tất cả (${posts.length})` },
              { k: 'facebook', label: 'Facebook' },
              { k: 'tiktok', label: 'TikTok' },
              { k: 'youtube', label: 'YouTube' },
            ] as const
          ).map((t) => (
            <button
              key={t.k}
              type="button"
              className={`zg-tab ${platformFilter === t.k ? 'active' : ''}`}
              onClick={() => setPlatformFilter(t.k)}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="tasks-search-box">
          <Search className="tasks-search-ico" />
          <input
            type="search"
            placeholder="Tìm mã MXH-..., tiêu đề, nội dung..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button type="button" className="tasks-clear-x" onClick={() => setQuery('')}>
              <X style={{ width: 12, height: 12 }} />
            </button>
          )}
        </div>

        <div className="tasks-filter-selects">
          <select
            className="tasks-select"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as '' | SocialPostStatus)}
          >
            <option value="">Tất cả trạng thái</option>
            <option value="draft">Nháp</option>
            <option value="pending_approval">Chờ CEO duyệt</option>
            <option value="scheduled">Đã lên lịch</option>
            <option value="published">Đã xuất bản</option>
          </select>

          <DateRangeFilter value={dateRange} onChange={setDateRange} label="Lọc lịch đăng bài" />

          {hasFilters && (
            <button
              type="button"
              className="btn ghost sm"
              onClick={() => {
                setQuery('');
                setPlatformFilter('');
                setStatusFilter('');
                setDateRange(INITIAL_DATE_RANGE);
              }}
            >
              <X style={{ width: 13, height: 13 }} />
              Đặt lại
            </button>
          )}
        </div>
      </div>

      <section className="zo-panel">
        {loading ? (
          <div className="agp-empty">Đang tải kho bài đăng...</div>
        ) : filtered.length === 0 ? (
          <div className="agp-empty">Chưa có bài đăng nào khớp bộ lọc.</div>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Nội dung bài đăng</th>
                  <th>Nền tảng</th>
                  <th>Kênh đăng</th>
                  <th>Lịch đăng</th>
                  <th>Trạng thái</th>
                  <th>Tương tác</th>
                  <th style={{ width: 110 }} />
                </tr>
              </thead>
              <tbody>
                {filtered.map((p) => {
                  const st = STATUS_META[p.status];
                  const pl = PLATFORM_BADGE[p.platform];
                  return (
                    <tr
                      key={p.id}
                      style={{ cursor: 'pointer' }}
                      title="Bấm để xem chi tiết, sửa nội dung hoặc hẹn lịch đăng"
                      onClick={() => openDetail(p)}
                    >
                      <td style={{ maxWidth: 360 }}>
                        <div className="row" style={{ gap: 7 }}>
                          <span className="tasks-code-chip">{p.code}</span>
                          <strong className="small truncate">{p.title}</strong>
                        </div>
                        <div className="tiny muted truncate" style={{ marginTop: 2 }}>
                          {p.caption || 'Không có caption'}
                        </div>
                      </td>
                      <td>
                        <span className="row small" style={{ gap: 6 }}>
                          <span className="pp-dept-dot" style={{ background: pl.color }} />
                          {pl.label} · {p.content_type}
                        </span>
                      </td>
                      <td className="tiny muted">{p.account_name || 'Chưa gán kênh'}</td>
                      <td className="tiny muted" style={{ fontVariantNumeric: 'tabular-nums' }}>
                        {p.scheduled_at
                          ? `${formatTimeVi(p.scheduled_at)} · ${formatDateVi(p.scheduled_at)}`
                          : `Tạo ${formatDateVi(p.created_at)}`}
                      </td>
                      <td>
                        <span className={`badge ${st.cls}`}>{st.label}</span>
                      </td>
                      <td className="tiny muted">
                        {p.views_count} view · {p.likes_count} like
                      </td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <div className="row" style={{ gap: 5, justifyContent: 'flex-end' }}>
                          {p.status !== 'published' && (
                            <button
                              type="button"
                              className="btn ghost sm"
                              title="Đánh dấu đã xuất bản"
                              onClick={() => handleMarkPublished(p)}
                            >
                              <CheckCircle2 style={{ width: 14, height: 14, color: 'var(--success)' }} />
                            </button>
                          )}
                          {p.published_url && (
                            <a
                              href={p.published_url}
                              target="_blank"
                              rel="noreferrer"
                              className="btn ghost sm"
                            >
                              <ExternalLink style={{ width: 13, height: 13 }} />
                            </a>
                          )}
                          <button
                            type="button"
                            className="org3d-room-act"
                            title="Xóa bài"
                            onClick={() => handleDelete(p)}
                          >
                            <Trash2 style={{ width: 13, height: 13 }} />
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

      {/* Multi-Platform Post Composer Modal */}
      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          setCreateOpen(open);
          if (!open) setSearchParams({});
        }}
      >
        <DialogContent
          className="v2-modal-lg"
          title="Lên bài đăng Mạng xã hội đa kênh"
          description="Chọn 1 hoặc đồng thời nhiều kênh Facebook, TikTok, YouTube để lên lịch đăng."
        >
          <form className="task-modal-form" onSubmit={handleCreate}>
            <div className="task-modal-fields">
              {/* Select Platforms */}
              <div className="tm-field">
                <span className="tm-label">Nền tảng xuất bản *</span>
                <div className="row wrap" style={{ gap: 8 }}>
                  {(['facebook', 'tiktok', 'youtube'] as SocialPlatform[]).map((pl) => {
                    const active = selectedPlatforms.includes(pl);
                    const plAccs = accounts.filter((a) => a.platform === pl);
                    return (
                      <div key={pl} className="row" style={{ gap: 6 }}>
                        <button
                          type="button"
                          className={`pp-color-pill ${active ? 'active' : ''}`}
                          onClick={() => togglePlatform(pl)}
                        >
                          <span
                            className="pp-color-swatch"
                            style={{ background: PLATFORM_BADGE[pl].color }}
                          />
                          {PLATFORM_BADGE[pl].label}
                        </button>
                        {active && plAccs.length > 0 && (
                          <select
                            className="tasks-select"
                            style={{ height: 32, minHeight: 32 }}
                            value={accountMap[pl] || ''}
                            onChange={(e) =>
                              setAccountMap((prev) => ({ ...prev, [pl]: e.target.value }))
                            }
                          >
                            <option value="">Chọn kênh {PLATFORM_BADGE[pl].label}</option>
                            {plAccs.map((a) => (
                              <option key={a.id} value={a.id}>
                                {a.name}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {fbBrowserMode && (
                <div className="tm-field">
                  <span className="tm-label">
                    Đăng vào nhóm Facebook ({targetIds.length}/{postableGroups.length}) · Claude đăng qua trình duyệt trên máy anh
                  </span>
                  {postableGroups.length === 0 ? (
                    <div className="tiny muted">
                      Chưa có nhóm nào. Vào Kênh Facebook &gt; Nhóm &amp; Facebook cá nhân để thêm nhóm (kèm link). Không chọn nhóm thì bài
                      đăng lên trang cá nhân của tài khoản.
                    </div>
                  ) : (
                    <div className="spp-groups">
                      <label className="spp-group all">
                        <input
                          type="checkbox"
                          checked={targetIds.length === postableGroups.length}
                          onChange={(e) => setTargetIds(e.target.checked ? postableGroups.map((t) => t.id) : [])}
                        />
                        <span>Chọn tất cả</span>
                      </label>
                      {postableGroups.map((t) => (
                        <label key={t.id} className="spp-group">
                          <input
                            type="checkbox"
                            checked={targetIds.includes(t.id)}
                            onChange={(e) =>
                              setTargetIds((prev) => (e.target.checked ? [...prev, t.id] : prev.filter((x) => x !== t.id)))
                            }
                          />
                          <span>
                            {t.name}
                            {!t.target_url && <em> · thiếu link</em>}
                          </span>
                        </label>
                      ))}
                    </div>
                  )}
                  <div className="tiny muted">Không chọn nhóm nào thì bài đăng lên trang cá nhân của tài khoản.</div>
                </div>
              )}

              {/* Optional pull from AI Task output */}
              {aiAssets.length > 0 && (
                <label className="tm-field">
                  <span className="tm-label">
                    <Sparkles style={{ width: 12, height: 12, display: 'inline', marginRight: 4 }} />
                    Lấy nhanh bài viết từ nhiệm vụ AI đã hoàn thành
                  </span>
                  <select
                    className="field"
                    value={sourceTaskId}
                    onChange={(e) => applyAiAsset(e.target.value)}
                  >
                    <option value="">— Tự nhập hoặc chọn sản phẩm AI —</option>
                    {aiAssets.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.code} · {a.title}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <div className="tm-grid2">
                <label className="tm-field">
                  <span className="tm-label">Tiêu đề bài viết / Video SEO *</span>
                  <input
                    className="field"
                    required
                    placeholder="VD: SocGO tuyển 20 tài xế thu nhập ổn định"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </label>
                <div className="tm-grid2">
                  <label className="tm-field">
                    <span className="tm-label">Định dạng</span>
                    <select
                      className="field"
                      value={contentType}
                      onChange={(e) => setContentType(e.target.value as SocialContentType)}
                    >
                      <option value="post">Bài viết + Ảnh</option>
                      <option value="reel">Facebook Reels</option>
                      <option value="short">TikTok / YT Shorts</option>
                      <option value="video">Video dài</option>
                    </select>
                  </label>
                  <label className="tm-field">
                    <span className="tm-label">Hẹn giờ đăng</span>
                    <input
                      className="field"
                      type="datetime-local"
                      value={scheduledAt}
                      onChange={(e) => setScheduledAt(e.target.value)}
                    />
                  </label>
                </div>
              </div>

              <label className="tm-field">
                <span className="tm-label">Nội dung / Mô tả (Caption)</span>
                <textarea
                  className="field"
                  rows={4}
                  placeholder="Nhập nội dung bài đăng Facebook, mô tả TikTok / YouTube... (Ctrl+V để dán ảnh đính kèm)"
                  value={caption}
                  onChange={(e) => setCaption(e.target.value)}
                  onPaste={handleMediaPaste}
                />
              </label>

              <div className="tm-grid2">
                <label className="tm-field">
                  <span className="tm-label">Hashtags</span>
                  <input
                    className="field"
                    value={hashtagsText}
                    onChange={(e) => setHashtagsText(e.target.value)}
                  />
                </label>
                <div className="tm-field">
                  <span className="tm-label">Ảnh / Video đính kèm ({mediaUrls.length})</span>
                  <label className="btn" style={{ width: 'fit-content' }}>
                    <ImagePlus className="icon" />
                    Tải ảnh / video
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/gif,image/webp,video/mp4,video/webm,video/quicktime"
                      multiple
                      hidden
                      onChange={(e) => {
                        void handleUploadMedia(e.target.files, 'picker');
                        e.target.value = '';
                      }}
                    />
                  </label>
                </div>
              </div>

              {mediaUrls.length > 0 && (
                <div className="sg-att-strip" role="list" aria-label="Ảnh và video đã đính kèm">
                  {mediaUrls.map((url, idx) => (
                    <div key={`${url}-${idx}`} className="sg-att-card is-image" role="listitem">
                      <img
                        src={withMediaToken(url)}
                        alt={`Media đính kèm ${idx + 1}`}
                        className="sg-att-thumb"
                      />
                      <div className="sg-att-meta">
                        <div className="sg-att-name">{url.split('/').pop() || `media-${idx + 1}`}</div>
                      </div>
                      <button
                        type="button"
                        className="sg-att-rm"
                        aria-label={`Xóa media ${idx + 1}`}
                        onClick={() => setMediaUrls((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        <X style={{ width: 12, height: 12 }} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="v2-modal-foot">
              <label className="row tiny" style={{ gap: 7, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={submitApproval}
                  onChange={(e) => setSubmitApproval(e.target.checked)}
                />
                Trình Giám đốc duyệt (Mức đỏ) — Duyệt xong tự chuyển Lịch đăng
              </label>
              <div className="row" style={{ gap: 8 }}>
                <button type="button" className="btn" onClick={() => setCreateOpen(false)}>
                  Hủy
                </button>
                <button type="submit" className="btn primary" disabled={saving}>
                  {saving ? 'Đang lưu...' : submitApproval ? 'Trình duyệt & Lên lịch' : 'Lưu nháp'}
                </button>
              </div>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Modal xem chi tiết, chỉnh sửa & hẹn lịch đăng khi kích vào 1 bài trong Kho nội dung */}
      <Dialog open={Boolean(detailPost)} onOpenChange={(open) => !open && setDetailPost(null)}>
        <DialogContent
          className="v2-modal-lg"
          title={detailPost ? `${detailPost.code} · Chi tiết & Sửa nội dung` : 'Chi tiết nội dung'}
          description={
            detailPost
              ? `${PLATFORM_BADGE[detailPost.platform].label} · ${STATUS_META[detailPost.status].label}`
              : undefined
          }
        >
          {detailPost && (
            <form className="task-modal-form" onSubmit={handleSaveDetail}>
              <div className="task-modal-fields">
                {/* Xem trước Ảnh / Video đính kèm */}
                {detailPost.media_urls && detailPost.media_urls.length > 0 && (
                  <div className="tm-field">
                    <span className="tm-label">Ảnh / Video đính kèm ({detailPost.media_urls.length})</span>
                    <div className="row wrap" style={{ gap: 10 }}>
                      {detailPost.media_urls.map((rawUrl, i) => {
                        const src = withMediaToken(rawUrl);
                        const isVideo = /\.(mp4|webm|mov|m4v)(\?|$)/i.test(rawUrl);
                        return isVideo ? (
                          <video
                            key={i}
                            src={src}
                            controls
                            style={{
                              maxWidth: 260,
                              maxHeight: 180,
                              borderRadius: 10,
                              border: '1px solid var(--border)',
                              background: '#000',
                            }}
                          />
                        ) : (
                          <a key={i} href={src} target="_blank" rel="noreferrer">
                            <img
                              src={src}
                              alt={`Media ${i + 1}`}
                              style={{
                                width: 120,
                                height: 90,
                                objectFit: 'cover',
                                borderRadius: 10,
                                border: '1px solid var(--border)',
                              }}
                            />
                          </a>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="st-form-grid2">
                  <label className="tm-field">
                    <span className="tm-label">Tiêu đề *</span>
                    <input
                      className="field"
                      required
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                    />
                  </label>

                  <label className="tm-field">
                    <span className="tm-label">Kênh đăng ({PLATFORM_BADGE[detailPost.platform].label})</span>
                    <select
                      className="field"
                      value={editAccountId}
                      onChange={(e) => setEditAccountId(e.target.value)}
                    >
                      <option value="">— Chọn kênh đã lưu —</option>
                      {accounts
                        .filter((a) => a.platform === detailPost.platform)
                        .map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                    </select>
                  </label>
                </div>

                <div className="tm-field">
                  <div className="between" style={{ marginBottom: 4 }}>
                    <span className="tm-label" style={{ margin: 0 }}>
                      Nội dung / Caption
                    </span>
                    <button type="button" className="btn ghost sm" onClick={() => void handleCopyCaption()}>
                      <Copy style={{ width: 12, height: 12 }} />
                      Sao chép nội dung
                    </button>
                  </div>
                  <textarea
                    className="field"
                    rows={5}
                    value={editCaption}
                    onChange={(e) => setEditCaption(e.target.value)}
                  />
                </div>

                <div className="st-form-grid2">
                  <label className="tm-field">
                    <span className="tm-label">Hashtags</span>
                    <input
                      className="field"
                      placeholder="#SocGO #DatXeGiaTot"
                      value={editHashtags}
                      onChange={(e) => setEditHashtags(e.target.value)}
                    />
                  </label>

                  <label className="tm-field">
                    <span className="tm-label">Hẹn giờ đăng (đưa sang mục Lịch đăng)</span>
                    <input
                      className="field"
                      type="datetime-local"
                      value={editScheduledAt}
                      onChange={(e) => setEditScheduledAt(e.target.value)}
                    />
                  </label>
                </div>

                {detailPost.error_msg && (
                  <div
                    className="tiny"
                    style={{
                      padding: '8px 12px',
                      borderRadius: 8,
                      background: '#fef2f2',
                      border: '1px solid #fecaca',
                      color: '#b91c1c',
                    }}
                  >
                    Lỗi đăng gần nhất: {detailPost.error_msg}
                  </div>
                )}

                {detailPost.published_url && (
                  <div className="tiny">
                    Link bài đã đăng:{' '}
                    <a href={detailPost.published_url} target="_blank" rel="noreferrer" className="blue">
                      {detailPost.published_url}
                    </a>
                  </div>
                )}
              </div>

              <div className="v2-modal-foot">
                <div className="row wrap" style={{ gap: 8 }}>
                  <button
                    type="button"
                    className="btn ghost"
                    style={{ color: 'var(--danger)' }}
                    onClick={async () => {
                      const target = detailPost;
                      setDetailPost(null);
                      await handleDelete(target);
                    }}
                  >
                    <Trash2 style={{ width: 14, height: 14 }} />
                    Xóa bài
                  </button>
                  {detailPost.status !== 'published' && (
                    <button
                      type="button"
                      className="btn"
                      onClick={async () => {
                        const target = detailPost;
                        setDetailPost(null);
                        await handleMarkPublished(target);
                      }}
                    >
                      <CheckCircle2 style={{ width: 14, height: 14, color: 'var(--success)' }} />
                      Đánh dấu đã đăng
                    </button>
                  )}
                </div>

                <div className="row" style={{ gap: 8 }}>
                  <button type="button" className="btn" onClick={() => setDetailPost(null)}>
                    Đóng
                  </button>
                  <button type="submit" className="btn primary" disabled={savingDetail}>
                    {savingDetail ? 'Đang lưu...' : 'Lưu thay đổi'}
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
