import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  CalendarClock,
  Copy,
  Film,
  Image as ImageIcon,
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
import { formatDateVi, normalizeVi } from '@/lib/utils';
import type {
  SocialAiAsset,
  SocialContentType,
  SocialPlatform,
  SocialPost,
  SocialPostStatus,
} from '@/types';
import { SocialNav } from './SocialNav';
import { CONTENT_TOPICS, extractTopicAndHashtags, mergeTopicAndHashtags } from './socialTopics';

const LIBRARY_STATUS_META: Record<SocialPostStatus, { label: string; cls: string }> = {
  draft: { label: 'Sẵn sàng', cls: 'green' },
  pending_approval: { label: 'Chờ duyệt', cls: 'yellow' },
  approved: { label: 'Đã duyệt', cls: 'green' },
  scheduled: { label: 'Đã lên lịch', cls: 'blue' },
  publishing: { label: 'Đang đăng', cls: 'blue' },
  published: { label: 'Đã đăng', cls: 'neutral' },
  failed: { label: 'Lỗi đăng', cls: 'red' },
  rejected: { label: 'Từ chối', cls: 'red' },
  cancelled: { label: 'Đã hủy', cls: 'neutral' },
  unknown_result: { label: 'Chưa rõ kết quả', cls: 'yellow' },
};

const CONTENT_TYPE_LABEL: Record<SocialContentType, string> = {
  post: 'Bài viết + Ảnh',
  short: 'Video ngắn (Reels/Shorts/TikTok)',
  video: 'Video dài',
  reel: 'Reels',
  carousel: 'Bộ nhiều ảnh (Carousel)',
};

const PLATFORM_BADGE: Record<SocialPlatform, { label: string; color: string }> = {
  facebook: { label: 'Facebook', color: '#1877F2' },
  tiktok: { label: 'TikTok', color: '#0f172a' },
  youtube: { label: 'YouTube', color: '#FF0000' },
};

function isVideoUrl(url: string): boolean {
  return /\.(mp4|webm|mov|m4v)(\?|$)/i.test(url);
}

export function SocialPostsPage() {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  const [posts, setPosts] = useState<SocialPost[]>([]);
  const [aiAssets, setAiAssets] = useState<SocialAiAsset[]>([]);
  const [loading, setLoading] = useState(true);

  const [platformFilter, setPlatformFilter] = useState<'' | SocialPlatform>(
    (searchParams.get('platform') as SocialPlatform) || ''
  );
  const [topicFilter, setTopicFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'' | 'ready' | 'scheduled' | 'published'>('');
  const [query, setQuery] = useState('');

  // Modal thêm nội dung vào Kho nội dung (thuần nghiệp vụ kho: không hẹn giờ, không trình duyệt)
  const [createOpen, setCreateOpen] = useState(searchParams.get('compose') === '1');
  const [selectedPlatforms, setSelectedPlatforms] = useState<SocialPlatform[]>(['facebook']);
  const [topic, setTopic] = useState<string>('Giới thiệu SocGO');
  const [contentType, setContentType] = useState<SocialContentType>('post');
  const [title, setTitle] = useState('');
  const [caption, setCaption] = useState('');
  const [hashtagsText, setHashtagsText] = useState('');
  const [mediaUrls, setMediaUrls] = useState<string[]>([]);
  const [sourceTaskId, setSourceTaskId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);

  // Modal xem chi tiết / chỉnh sửa khi kích vào 1 bài trong Kho nội dung
  const [detailPost, setDetailPost] = useState<SocialPost | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editTopic, setEditTopic] = useState<string>('Khác');
  const [editCaption, setEditCaption] = useState('');
  const [editHashtags, setEditHashtags] = useState('');
  const [savingDetail, setSavingDetail] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const [postList, assets] = await Promise.all([
        api.socialListPosts(),
        api.socialAiAssets().catch(() => []),
      ]);
      setPosts(postList);
      setAiAssets(assets);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không tải được Kho nội dung.');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useRealtime(['social_posts'], loadData);

  const togglePlatform = (pl: SocialPlatform) => {
    setSelectedPlatforms((prev) =>
      prev.includes(pl) ? (prev.length > 1 ? prev.filter((p) => p !== pl) : prev) : [...prev, pl]
    );
  };

  const applyAiAsset = (asset: SocialAiAsset) => {
    setTitle(asset.title);
    setCaption(asset.output_text || '');
    setSourceTaskId(asset.id);
    if (asset.output_files && asset.output_files.length > 0) {
      setMediaUrls(asset.output_files);
      if (asset.output_files.some((u) => isVideoUrl(u))) {
        setContentType('short');
      }
    }
    showToast(`Đã lấy nội dung từ phiếu ${asset.code}.`);
  };

  const uploadSocialFiles = async (rawFiles: File[], source: AttachmentInputSource) => {
    const { valid, errors } = validateAttachmentFiles(rawFiles, {
      maxSizeBytes: MAX_ATTACHMENT_SIZE_BYTES,
      source,
    });
    if (errors.length > 0) {
      showToast(errors.join(' · '));
    }
    if (valid.length === 0) return;

    setUploading(true);
    try {
      const uploaded: string[] = [];
      for (const file of valid) {
        const res = await api.socialUploadMedia(file);
        uploaded.push(res.url);
      }
      setMediaUrls((prev) => [...prev, ...uploaded]);
      showToast(`Đã tải lên ${uploaded.length} tệp ảnh/video vào kho.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Tải tệp thất bại.');
    } finally {
      setUploading(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (files.length === 0) return;
    await uploadSocialFiles(files, 'picker');
  };

  const handleCaptionPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = extractClipboardFiles(e.clipboardData);
    if (files.length === 0) return;
    e.preventDefault();
    void uploadSocialFiles(files, 'paste');
  };

  const resetCreateForm = () => {
    setTitle('');
    setCaption('');
    setHashtagsText('');
    setMediaUrls([]);
    setSourceTaskId(null);
    setTopic('Giới thiệu SocGO');
    setContentType('post');
    setSelectedPlatforms(['facebook']);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      showToast('Vui lòng nhập tiêu đề nội dung.');
      return;
    }
    setSaving(true);
    try {
      const hashtags = mergeTopicAndHashtags(topic, hashtagsText);
      await api.socialCreatePosts({
        platforms: selectedPlatforms,
        account_map: {},
        content_type: contentType,
        title: title.trim(),
        caption: caption.trim(),
        hashtags,
        media_urls: mediaUrls,
        scheduled_at: null,
        source_task_id: sourceTaskId,
        submit_for_approval: false, // Lưu thẳng vào Kho nội dung (Sẵn sàng)
      });
      setCreateOpen(false);
      setSearchParams({});
      resetCreateForm();
      await loadData();
      showToast(`Đã lưu nội dung vào Kho (${selectedPlatforms.length} nền tảng) — trạng thái Sẵn sàng!`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể lưu nội dung.');
    } finally {
      setSaving(false);
    }
  };

  const openDetail = (p: SocialPost) => {
    const parsed = extractTopicAndHashtags(p.hashtags);
    setDetailPost(p);
    setEditTitle(p.title || '');
    setEditTopic(parsed.topic);
    setEditCaption(p.caption || '');
    setEditHashtags(parsed.hashtags.join(' '));
  };

  const handleSaveDetail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailPost) return;
    setSavingDetail(true);
    try {
      const hashtags = mergeTopicAndHashtags(editTopic, editHashtags);
      await api.socialUpdatePost(detailPost.id, {
        title: editTitle.trim() || detailPost.title,
        caption: editCaption,
        hashtags,
      });
      setDetailPost(null);
      await loadData();
      showToast('Đã lưu thay đổi nội dung trong kho.');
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

  const handleDelete = async (p: SocialPost) => {
    if (!window.confirm(`Xóa nội dung "${p.title}" khỏi Kho nội dung?`)) return;
    try {
      await api.socialDeletePost(p.id);
      await loadData();
      showToast(`Đã xóa ${p.code} khỏi Kho nội dung.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Xóa thất bại.');
    }
  };

  const hasFilters = Boolean(platformFilter || topicFilter || statusFilter || query.trim());

  const filtered = useMemo(() => {
    const q = normalizeVi(query);
    return posts.filter((p) => {
      if (platformFilter && p.platform !== platformFilter) return false;
      const { topic: pTopic, hashtags } = extractTopicAndHashtags(p.hashtags);
      if (topicFilter && pTopic !== topicFilter) return false;
      if (statusFilter === 'ready' && p.status !== 'draft') return false;
      if (statusFilter === 'scheduled' && !['scheduled', 'pending_approval', 'publishing'].includes(p.status)) {
        return false;
      }
      if (statusFilter === 'published' && p.status !== 'published') return false;
      if (
        q &&
        !normalizeVi(p.title).includes(q) &&
        !normalizeVi(p.code).includes(q) &&
        !normalizeVi(p.caption).includes(q) &&
        !normalizeVi(pTopic).includes(q) &&
        !hashtags.some((h) => normalizeVi(h).includes(q))
      ) {
        return false;
      }
      return true;
    });
  }, [posts, platformFilter, topicFilter, statusFilter, query]);

  const readyCount = posts.filter((p) => p.status === 'draft').length;

  return (
    <div className="zo-page m-bleed">
      <header className="zo-head">
        <div>
          <h1>Kho nội dung Mạng xã hội</h1>
          <p className="muted small" style={{ marginTop: 4 }}>
            Ngân hàng bài viết, ảnh &amp; video chuẩn bị sẵn ({readyCount} nội dung sẵn sàng) — lưu vào kho rồi chọn đăng bất cứ lúc nào bên Lịch đăng.
          </p>
        </div>

        <div className="row wrap" style={{ gap: 8 }}>
          <Link to="/social/schedule" className="btn">
            <CalendarClock className="icon" />
            Sang Lịch đăng
          </Link>
          <button type="button" className="btn primary" onClick={() => setCreateOpen(true)}>
            <Plus className="icon" />
            Thêm nội dung vào kho
          </button>
        </div>
      </header>

      <SocialNav />

      {/* Bộ lọc gọn cho Kho nội dung */}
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
            placeholder="Tìm tiêu đề, nội dung, chủ đề, hashtag..."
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
            value={topicFilter}
            onChange={(e) => setTopicFilter(e.target.value)}
          >
            <option value="">Tất cả chủ đề</option>
            {CONTENT_TOPICS.map((tp) => (
              <option key={tp} value={tp}>
                {tp}
              </option>
            ))}
          </select>

          <select
            className="tasks-select"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as '' | 'ready' | 'scheduled' | 'published')}
          >
            <option value="">Tất cả trạng thái</option>
            <option value="ready">Sẵn sàng dùng</option>
            <option value="scheduled">Đã đưa lên lịch</option>
            <option value="published">Đã đăng</option>
          </select>

          {hasFilters && (
            <button
              type="button"
              className="btn ghost sm"
              onClick={() => {
                setQuery('');
                setPlatformFilter('');
                setTopicFilter('');
                setStatusFilter('');
              }}
            >
              <X style={{ width: 13, height: 13 }} />
              Đặt lại
            </button>
          )}
        </div>
      </div>

      {/* Danh sách Kho nội dung (thuần nội dung, không lẫn cột lịch đăng/lượt xem) */}
      <section className="zo-panel">
        {loading ? (
          <div className="agp-empty">Đang tải Kho nội dung...</div>
        ) : filtered.length === 0 ? (
          <div className="agp-empty">
            Chưa có nội dung nào khớp bộ lọc. Bấm <b>Thêm nội dung vào kho</b> để bắt đầu lưu bài viết, ảnh hoặc video nhé.
          </div>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Nội dung</th>
                  <th>Chủ đề &amp; Định dạng</th>
                  <th>Nền tảng</th>
                  <th>Trạng thái kho</th>
                  <th>Ngày lưu</th>
                  <th style={{ width: 150 }} />
                </tr>
              </thead>
              <tbody>
                {filtered.map((p) => {
                  const st = LIBRARY_STATUS_META[p.status];
                  const pl = PLATFORM_BADGE[p.platform];
                  const { topic: pTopic } = extractTopicAndHashtags(p.hashtags);
                  const thumb = p.media_urls?.[0];
                  return (
                    <tr
                      key={p.id}
                      style={{ cursor: 'pointer' }}
                      title="Bấm để xem chi tiết, chỉnh sửa hoặc đưa sang Lịch đăng"
                      onClick={() => openDetail(p)}
                    >
                      <td style={{ maxWidth: 420 }}>
                        <div className="row" style={{ gap: 10, alignItems: 'center' }}>
                          {thumb ? (
                            isVideoUrl(thumb) ? (
                              <span
                                style={{
                                  width: 44,
                                  height: 44,
                                  borderRadius: 8,
                                  background: '#0f172a',
                                  color: '#fff',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  flexShrink: 0,
                                }}
                              >
                                <Film style={{ width: 18, height: 18 }} />
                              </span>
                            ) : (
                              <img
                                src={withMediaToken(thumb)}
                                alt=""
                                style={{
                                  width: 44,
                                  height: 44,
                                  objectFit: 'cover',
                                  borderRadius: 8,
                                  border: '1px solid var(--border)',
                                  flexShrink: 0,
                                }}
                              />
                            )
                          ) : (
                            <span
                              style={{
                                width: 44,
                                height: 44,
                                borderRadius: 8,
                                background: 'var(--surface-subtle, #f1f5f9)',
                                color: 'var(--muted)',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexShrink: 0,
                              }}
                            >
                              <ImageIcon style={{ width: 17, height: 17 }} />
                            </span>
                          )}
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div className="row" style={{ gap: 6 }}>
                              <span className="tasks-code-chip">{p.code}</span>
                              <strong className="small truncate">{p.title}</strong>
                            </div>
                            <div className="tiny muted truncate" style={{ marginTop: 2 }}>
                              {p.caption || 'Chưa có mô tả'}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td>
                        <div className="small strong" style={{ color: 'var(--ink)' }}>
                          {pTopic}
                        </div>
                        <div className="tiny muted">
                          {CONTENT_TYPE_LABEL[p.content_type] || p.content_type}
                          {p.media_urls?.length ? ` · ${p.media_urls.length} tệp` : ''}
                        </div>
                      </td>
                      <td>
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
                      </td>
                      <td>
                        <span className={`badge ${st.cls}`}>{st.label}</span>
                      </td>
                      <td className="tiny muted" style={{ fontVariantNumeric: 'tabular-nums' }}>
                        {formatDateVi(p.created_at)}
                      </td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                          <button
                            type="button"
                            className="btn ghost sm"
                            title="Đưa nội dung này sang mục Lịch đăng"
                            onClick={() => navigate(`/social/schedule?postId=${p.id}`)}
                          >
                            <CalendarClock style={{ width: 13, height: 13 }} />
                            Lên lịch
                          </button>
                          <button
                            type="button"
                            className="org3d-room-act"
                            title="Xóa khỏi kho"
                            onClick={() => void handleDelete(p)}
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

      {/* Modal Thêm nội dung vào Kho (thuần nghiệp vụ lưu kho — không hẹn giờ, không trình duyệt) */}
      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          setCreateOpen(open);
          if (!open) setSearchParams({});
        }}
      >
        <DialogContent
          className="v2-modal-lg"
          title="Thêm nội dung vào Kho"
          description="Lưu sẵn bài viết, ảnh hoặc video vào kho để dùng lại bất cứ lúc nào khi lên Lịch đăng."
        >
          <form className="task-modal-form" onSubmit={handleCreate}>
            <div className="task-modal-fields">
              {/* Lấy nhanh từ AI Marketing */}
              {aiAssets.length > 0 && (
                <label className="tm-field">
                  <span className="tm-label row" style={{ gap: 5 }}>
                    <Sparkles style={{ width: 13, height: 13, color: 'var(--primary-text)' }} />
                    Lấy nhanh sản phẩm AI Marketing đã hoàn thành (tùy chọn)
                  </span>
                  <select
                    className="field"
                    defaultValue=""
                    onChange={(e) => {
                      const found = aiAssets.find((a) => a.id === e.target.value);
                      if (found) applyAiAsset(found);
                    }}
                  >
                    <option value="">— Tự nhập mới hoặc chọn sản phẩm AI —</option>
                    {aiAssets.map((a) => (
                      <option key={a.id} value={a.id}>
                        [{a.code}] {a.title}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <div className="st-form-grid2">
                <label className="tm-field">
                  <span className="tm-label">Tiêu đề nội dung *</span>
                  <input
                    className="field"
                    required
                    placeholder="VD: Giới thiệu đặt xe giá tốt cùng SocGO"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </label>

                <label className="tm-field">
                  <span className="tm-label">Nhóm chủ đề</span>
                  <select className="field" value={topic} onChange={(e) => setTopic(e.target.value)}>
                    {CONTENT_TOPICS.map((tp) => (
                      <option key={tp} value={tp}>
                        {tp}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="st-form-grid2">
                <div className="tm-field">
                  <span className="tm-label">Phù hợp nền tảng *</span>
                  <div className="row wrap" style={{ gap: 8 }}>
                    {(['facebook', 'tiktok', 'youtube'] as SocialPlatform[]).map((pl) => {
                      const active = selectedPlatforms.includes(pl);
                      return (
                        <button
                          key={pl}
                          type="button"
                          onClick={() => togglePlatform(pl)}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 7,
                            padding: '7px 12px',
                            borderRadius: 10,
                            border: active ? `1.5px solid ${PLATFORM_BADGE[pl].color}` : '1px solid var(--border)',
                            background: active ? `${PLATFORM_BADGE[pl].color}12` : 'var(--surface, #fff)',
                            color: active ? PLATFORM_BADGE[pl].color : 'var(--ink)',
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
                              background: PLATFORM_BADGE[pl].color,
                            }}
                          />
                          {PLATFORM_BADGE[pl].label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <label className="tm-field">
                  <span className="tm-label">Định dạng nội dung</span>
                  <select
                    className="field"
                    value={contentType}
                    onChange={(e) => setContentType(e.target.value as SocialContentType)}
                  >
                    <option value="post">Bài viết + Ảnh</option>
                    <option value="short">Video ngắn (Reels / Shorts / TikTok)</option>
                    <option value="video">Video dài</option>
                  </select>
                </label>
              </div>

              <label className="tm-field">
                <span className="tm-label">Nội dung / Caption</span>
                <textarea
                  className="field"
                  rows={5}
                  placeholder="Nhập nội dung bài viết, kịch bản hoặc mô tả video... (Ctrl+V để dán ảnh đính kèm)"
                  value={caption}
                  onChange={(e) => setCaption(e.target.value)}
                  onPaste={handleCaptionPaste}
                />
              </label>

              <div className="st-form-grid2">
                <label className="tm-field">
                  <span className="tm-label">Hashtags</span>
                  <input
                    className="field"
                    placeholder="#SocGO #DatXeGiaTot"
                    value={hashtagsText}
                    onChange={(e) => setHashtagsText(e.target.value)}
                  />
                </label>

                <div className="tm-field">
                  <span className="tm-label">Ảnh / Video đính kèm ({mediaUrls.length})</span>
                  <label className="btn" style={{ cursor: 'pointer', alignSelf: 'flex-start' }}>
                    <ImagePlus className="icon" />
                    {uploading ? 'Đang tải...' : 'Tải ảnh / video'}
                    <input
                      type="file"
                      accept="image/*,video/*"
                      multiple
                      style={{ display: 'none' }}
                      onChange={handleFileUpload}
                    />
                  </label>
                </div>
              </div>

              {mediaUrls.length > 0 && (
                <div className="row wrap" style={{ gap: 10 }}>
                  {mediaUrls.map((u, idx) => (
                    <div key={idx} style={{ position: 'relative' }}>
                      {isVideoUrl(u) ? (
                        <video
                          src={withMediaToken(u)}
                          style={{
                            width: 110,
                            height: 76,
                            objectFit: 'cover',
                            borderRadius: 8,
                            border: '1px solid var(--border)',
                            background: '#000',
                          }}
                        />
                      ) : (
                        <img
                          src={withMediaToken(u)}
                          alt=""
                          style={{
                            width: 110,
                            height: 76,
                            objectFit: 'cover',
                            borderRadius: 8,
                            border: '1px solid var(--border)',
                          }}
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => setMediaUrls((prev) => prev.filter((_, i) => i !== idx))}
                        style={{
                          position: 'absolute',
                          top: -6,
                          right: -6,
                          width: 20,
                          height: 20,
                          borderRadius: '50%',
                          border: 0,
                          background: '#0f172a',
                          color: '#fff',
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                        title="Gỡ tệp"
                      >
                        <X style={{ width: 11, height: 11 }} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="v2-modal-foot" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
              <span className="tiny muted" style={{ flex: '1 1 240px' }}>
                Nội dung lưu thẳng vào kho ở trạng thái <b>Sẵn sàng</b> — khi nào cần đăng thì chọn bên <b>Lịch đăng</b>.
              </span>
              <div className="row" style={{ gap: 8, marginLeft: 'auto', flexShrink: 0, justifyContent: 'flex-end' }}>
                <button type="button" className="btn" onClick={() => setCreateOpen(false)}>
                  Hủy
                </button>
                <button type="submit" className="btn primary" disabled={saving}>
                  {saving ? 'Đang lưu...' : 'Lưu vào Kho nội dung'}
                </button>
              </div>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Modal xem chi tiết & sửa khi kích vào 1 bài trong Kho nội dung */}
      <Dialog open={Boolean(detailPost)} onOpenChange={(open) => !open && setDetailPost(null)}>
        <DialogContent
          className="v2-modal-lg"
          title={detailPost ? `${detailPost.code} · Chi tiết Kho nội dung` : 'Chi tiết nội dung'}
          description={
            detailPost
              ? `${PLATFORM_BADGE[detailPost.platform].label} · ${LIBRARY_STATUS_META[detailPost.status].label}`
              : undefined
          }
        >
          {detailPost && (
            <form className="task-modal-form" onSubmit={handleSaveDetail}>
              <div className="task-modal-fields">
                {detailPost.media_urls && detailPost.media_urls.length > 0 && (
                  <div className="tm-field">
                    <span className="tm-label">Ảnh / Video đính kèm ({detailPost.media_urls.length})</span>
                    <div className="row wrap" style={{ gap: 10 }}>
                      {detailPost.media_urls.map((rawUrl, i) => {
                        const src = withMediaToken(rawUrl);
                        return isVideoUrl(rawUrl) ? (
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
                    <span className="tm-label">Nhóm chủ đề</span>
                    <select className="field" value={editTopic} onChange={(e) => setEditTopic(e.target.value)}>
                      {CONTENT_TOPICS.map((tp) => (
                        <option key={tp} value={tp}>
                          {tp}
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

                <label className="tm-field">
                  <span className="tm-label">Hashtags</span>
                  <input
                    className="field"
                    placeholder="#SocGO #DatXeGiaTot"
                    value={editHashtags}
                    onChange={(e) => setEditHashtags(e.target.value)}
                  />
                </label>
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
                    Xóa khỏi kho
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      const targetId = detailPost.id;
                      setDetailPost(null);
                      navigate(`/social/schedule?postId=${targetId}`);
                    }}
                  >
                    <CalendarClock style={{ width: 14, height: 14 }} />
                    Đưa sang Lịch đăng →
                  </button>
                </div>

                <div className="row" style={{ gap: 8, marginLeft: 'auto', flexShrink: 0, justifyContent: 'flex-end' }}>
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
