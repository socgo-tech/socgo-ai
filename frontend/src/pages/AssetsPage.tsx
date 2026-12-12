import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Copy,
  Download,
  FileText,
  Film,
  FolderArchive,
  Image as ImageIcon,
  Repeat,
  ScrollText,
  Search,
  Send,
  Sparkles,
  Tag,
  Trash2,
} from 'lucide-react';
import { api, withMediaToken } from '@/lib/api';
import { useToast } from '@/context/ToastContext';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { formatDateVi } from '@/lib/utils';
import type { AssetItem, AssetKind } from '@/types';

const KIND_META: Record<AssetKind, { label: string; color: string; icon: React.ComponentType<{ className?: string }> }> = {
  video: { label: 'Video', color: 'purple', icon: Film },
  anh: { label: 'Ảnh', color: 'blue', icon: ImageIcon },
  bai_viet: { label: 'Bài viết', color: 'green', icon: FileText },
  kich_ban: { label: 'Kịch bản', color: 'amber', icon: ScrollText },
  prompt: { label: 'Prompt mẫu', color: 'cyan', icon: Sparkles },
};

const CHANNELS = [
  { value: '', label: 'Tất cả kênh' },
  { value: 'fanpage', label: 'Fanpage' },
  { value: 'zalo', label: 'Zalo' },
  { value: 'tiktok', label: 'TikTok' },
  { value: 'youtube', label: 'YouTube' },
  { value: 'email', label: 'Email' },
  { value: 'general', label: 'Chung' },
];

function formatBytes(n: number | null): string {
  if (!n || n <= 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function AssetsPage() {
  const { showToast } = useToast();
  const navigate = useNavigate();

  const [items, setItems] = useState<AssetItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [kindFilter, setKindFilter] = useState<'all' | AssetKind>('all');
  const [channelFilter, setChannelFilter] = useState('');
  const [tagFilter, setTagFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [query, setQuery] = useState('');

  // Preview / Detail modal
  const [previewItem, setPreviewItem] = useState<AssetItem | null>(null);

  // Edit tags modal
  const [editItem, setEditItem] = useState<AssetItem | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editTags, setEditTags] = useState('');
  const [editChannel, setEditChannel] = useState('general');
  const [editPromptFlag, setEditPromptFlag] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);

  // Reuse for new task (assign CEO) modal
  const [reuseItem, setReuseItem] = useState<AssetItem | null>(null);
  const [reusePrompt, setReusePrompt] = useState('');
  const [sendingReuse, setSendingReuse] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await api.listAssets({
        kind: kindFilter === 'all' ? undefined : kindFilter,
        channel: channelFilter || undefined,
        tag: tagFilter || undefined,
        date_from: dateFrom || undefined,
        q: query.trim() || undefined,
      });
      setItems(list);
    } catch (err) {
      showToast(`Lỗi tải Kho tài sản: ${err instanceof Error ? err.message : ''}`);
    } finally {
      setLoading(false);
    }
  }, [kindFilter, channelFilter, tagFilter, dateFrom, query, showToast]);

  useEffect(() => {
    const t = window.setTimeout(() => void load(), 150);
    return () => window.clearTimeout(t);
  }, [load]);

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const it of items) {
      for (const t of it.tags || []) {
        counts.set(t, (counts.get(t) || 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 24)
      .map(([tag]) => tag);
  }, [items]);

  const stats = useMemo(() => {
    const media = items.filter((i) => i.kind === 'video' || i.kind === 'anh').length;
    const text = items.filter((i) => i.kind === 'bai_viet' || i.kind === 'kich_ban' || i.kind === 'prompt').length;
    const reuses = items.reduce((s, i) => s + (i.reuse_count || 0), 0);
    return { total: items.length, media, text, reuses };
  }, [items]);

  const openEdit = (item: AssetItem) => {
    setEditItem(item);
    setEditTitle(item.title);
    setEditTags((item.tags || []).join(', '));
    setEditChannel(item.channel || 'general');
    setEditPromptFlag(Boolean(item.is_prompt_template));
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editItem) return;
    setSavingEdit(true);
    try {
      const tags = editTags
        .split(/[,\n]+/)
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);
      await api.updateAsset(editItem.id, {
        title: editTitle.trim() || editItem.title,
        tags,
        channel: editChannel,
        is_prompt_template: editPromptFlag,
      });
      showToast('Đã cập nhật nhãn tài sản.');
      setEditItem(null);
      await load();
    } catch (err) {
      showToast(`Không thể cập nhật: ${err instanceof Error ? err.message : ''}`);
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDelete = async (item: AssetItem) => {
    if (!window.confirm(`Xoá tài sản "${item.title}" khỏi kho?`)) return;
    try {
      await api.deleteAsset(item.id);
      setItems((prev) => prev.filter((x) => x.id !== item.id));
      showToast('Đã xoá tài sản.');
    } catch (err) {
      showToast(`Không thể xoá: ${err instanceof Error ? err.message : ''}`);
    }
  };

  const handleDownload = (item: AssetItem) => {
    if (item.file_path) {
      const a = document.createElement('a');
      a.href = withMediaToken(item.file_path);
      a.download = item.title.replace(/[^a-zA-Z0-9_-]+/g, '_');
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.click();
      return;
    }
    const blob = new Blob([item.content_text || item.description || item.title], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${item.title.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 50)}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const openReuse = (item: AssetItem) => {
    setReuseItem(item);
    const refLine = `Dùng lại / chỉnh nhẹ từ tài sản #${item.id.slice(0, 8)} ("${item.title}"${item.file_path ? ` · file: ${item.file_path}` : ''}).`;
    setReusePrompt(`${refLine}\nYêu cầu mới: `);
  };

  const handleSubmitReuse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reuseItem || !reusePrompt.trim()) return;
    setSendingReuse(true);
    try {
      await api.reuseAsset(reuseItem.id);
      await api.sendCeoMessage({
        content: reusePrompt.trim(),
        attachments: reuseItem.file_path ? [reuseItem.file_path] : [],
      });
      showToast('Đã gửi yêu cầu dùng lại tài sản cho AI CEO.');
      setReuseItem(null);
      navigate('/ceo');
    } catch (err) {
      showToast(`Không thể gửi cho CEO: ${err instanceof Error ? err.message : ''}`);
    } finally {
      setSendingReuse(false);
    }
  };

  return (
    <div className="al-page m-bleed">
      <div className="pagehead tpl-pagehead">
        <div className="tpl-pagehead-text">
          <div className="eyebrow">ĐIỀU HÀNH</div>
          <h1>Kho tài sản</h1>
          <p>Video, ảnh, bài viết &amp; prompt mẫu đã nghiệm thu Đạt — dùng lại để tiết kiệm Flow &amp; token.</p>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="al-kpi-strip">
        <div className="tpl-kpi-card">
          <span className="zg-kpi-ico blue" aria-hidden="true">
            <FolderArchive style={{ width: 17, height: 17 }} />
          </span>
          <div className="tpl-kpi-body">
            <div className="tiny muted">Tổng tài sản</div>
            <div className="tpl-kpi-val">{stats.total}</div>
          </div>
        </div>
        <div className="tpl-kpi-card">
          <span className="zg-kpi-ico purple" aria-hidden="true">
            <Film style={{ width: 17, height: 17 }} />
          </span>
          <div className="tpl-kpi-body">
            <div className="tiny muted">Video &amp; Ảnh</div>
            <div className="tpl-kpi-val">{stats.media}</div>
          </div>
        </div>
        <div className="tpl-kpi-card">
          <span className="zg-kpi-ico green" aria-hidden="true">
            <FileText style={{ width: 17, height: 17 }} />
          </span>
          <div className="tpl-kpi-body">
            <div className="tiny muted">Bài viết &amp; Prompt</div>
            <div className="tpl-kpi-val is-green">{stats.text}</div>
          </div>
        </div>
        <div className="tpl-kpi-card">
          <span className="zg-kpi-ico amber" aria-hidden="true">
            <Repeat style={{ width: 17, height: 17 }} />
          </span>
          <div className="tpl-kpi-body">
            <div className="tiny muted">Lượt dùng lại</div>
            <div className="tpl-kpi-val is-blue">{stats.reuses}</div>
          </div>
        </div>
      </div>

      {/* Filter bar */}
      <div className="al-filter-bar">
        <div className="tpl-pills" role="tablist" aria-label="Lọc theo loại tài sản">
          <button
            type="button"
            className={`tpl-pill ${kindFilter === 'all' ? 'active' : ''}`}
            onClick={() => setKindFilter('all')}
          >
            Tất cả
          </button>
          {(Object.keys(KIND_META) as AssetKind[]).map((k) => (
            <button
              key={k}
              type="button"
              className={`tpl-pill ${kindFilter === k ? 'active' : ''}`}
              onClick={() => setKindFilter(k)}
            >
              {KIND_META[k].label}
            </button>
          ))}
        </div>

        <div className="al-filter-controls">
          <div className="tpl-search-wrap" style={{ flex: '1 1 200px' }}>
            <Search className="tpl-search-ico" />
            <input
              type="search"
              className="field tpl-search-input"
              placeholder="Tìm tiêu đề, nhãn, nội dung..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <select
            className="field al-select"
            value={channelFilter}
            onChange={(e) => setChannelFilter(e.target.value)}
            aria-label="Lọc theo kênh"
          >
            {CHANNELS.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
          <select
            className="field al-select"
            value={tagFilter}
            onChange={(e) => setTagFilter(e.target.value)}
            aria-label="Lọc theo nhãn"
          >
            <option value="">Tất cả nhãn</option>
            {allTags.map((t) => (
              <option key={t} value={t}>
                #{t}
              </option>
            ))}
          </select>
          <input
            type="date"
            className="field al-select"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            aria-label="Từ ngày"
            title="Từ ngày"
          />
        </div>
      </div>

      {/* Assets Grid */}
      {loading ? (
        <div className="card" style={{ padding: 32, textAlign: 'center' }}>
          Đang tải Kho tài sản...
        </div>
      ) : items.length === 0 ? (
        <div className="card" style={{ padding: 40, textAlign: 'center' }}>
          <FolderArchive className="icon" style={{ width: 30, height: 30, margin: '0 auto 8px', color: 'var(--muted)' }} />
          <div className="strong">Chưa có tài sản nào trong kho</div>
          <p className="tiny muted" style={{ marginTop: 4 }}>
            Khi AI hoàn thành phiếu và được nghiệm thu Đạt, mọi video, ảnh, bài viết và prompt mẫu sẽ tự động lưu và gắn nhãn tại đây.
          </p>
        </div>
      ) : (
        <div className="al-grid">
          {items.map((item) => {
            const meta = KIND_META[item.kind] || KIND_META.bai_viet;
            const KindIcon = meta.icon;
            const mediaSrc = item.file_path ? withMediaToken(item.file_path) : '';
            return (
              <article key={item.id} className="card al-card">
                {/* Media / Text Preview */}
                <div className="al-preview">
                  {item.kind === 'video' && mediaSrc ? (
                    <video
                      className="al-media"
                      src={mediaSrc}
                      controls
                      preload="metadata"
                      playsInline
                    />
                  ) : item.kind === 'anh' && mediaSrc ? (
                    <button
                      type="button"
                      className="al-img-btn"
                      onClick={() => setPreviewItem(item)}
                      title="Bấm xem ảnh lớn"
                    >
                      <img className="al-media" src={mediaSrc} alt={item.title} loading="lazy" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="al-text-preview"
                      onClick={() => setPreviewItem(item)}
                      title="Bấm xem toàn bộ nội dung"
                    >
                      <div className="al-text-snippet">
                        {(item.content_text || item.description || '(Không có nội dung xem trước)').slice(0, 260)}
                      </div>
                    </button>
                  )}
                  <span className={`badge al-kind-badge ${meta.color === 'cyan' ? 'blue' : meta.color}`}>
                    <KindIcon className="tpl-cat-ico" />
                    {meta.label}
                  </span>
                  {item.duration_sec ? (
                    <span className="al-dur-badge">{item.duration_sec}s</span>
                  ) : null}
                </div>

                {/* Body */}
                <div className="al-card-body">
                  <h3 className="al-card-title" title={item.title}>
                    {item.title}
                  </h3>
                  <div className="al-meta-line">
                    {item.tool_used && <span className="al-tool-chip">{item.tool_used}</span>}
                    {item.is_prompt_template && <span className="al-prompt-chip">Prompt mẫu</span>}
                    {item.created_by_agent && <span>{item.created_by_agent}</span>}
                    {item.size_bytes ? <span>· {formatBytes(item.size_bytes)}</span> : null}
                  </div>

                  {item.tags && item.tags.length > 0 && (
                    <div className="al-tags-row">
                      {item.tags.slice(0, 6).map((tg) => (
                        <button
                          key={tg}
                          type="button"
                          className="al-tag-chip"
                          onClick={() => setTagFilter(tagFilter === tg ? '' : tg)}
                        >
                          #{tg}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="al-card-foot">
                    <div className="tiny muted">
                      Dùng lại: <strong>{item.reuse_count}</strong> · {formatDateVi(item.created_at)}
                    </div>
                    <div className="al-actions">
                      <button
                        type="button"
                        className="btn primary sm"
                        onClick={() => openReuse(item)}
                        title="Dùng lại cho việc mới"
                      >
                        <Repeat style={{ width: 13, height: 13 }} />
                        Dùng lại
                      </button>
                      <button
                        type="button"
                        className="btn sm"
                        onClick={() => handleDownload(item)}
                        title="Tải về"
                        aria-label="Tải về"
                      >
                        <Download style={{ width: 13, height: 13 }} />
                      </button>
                      <button
                        type="button"
                        className="btn sm"
                        onClick={() => openEdit(item)}
                        title="Sửa nhãn"
                        aria-label="Sửa nhãn"
                      >
                        <Tag style={{ width: 13, height: 13 }} />
                      </button>
                      <button
                        type="button"
                        className="btn sm tpl-del-btn"
                        onClick={() => void handleDelete(item)}
                        title="Xoá"
                        aria-label="Xoá"
                      >
                        <Trash2 style={{ width: 13, height: 13 }} />
                      </button>
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Preview Modal */}
      <Dialog open={Boolean(previewItem)} onOpenChange={(o) => !o && setPreviewItem(null)}>
        <DialogContent
          title={previewItem?.title || 'Xem tài sản'}
          description={previewItem ? `${KIND_META[previewItem.kind]?.label || ''} · ${previewItem.tool_used || 'AI'}` : ''}
          className="tpl-editor-dialog"
        >
          {previewItem && (
            <div className="stack" style={{ gap: 12 }}>
              {previewItem.kind === 'anh' && previewItem.file_path && (
                <img
                  src={withMediaToken(previewItem.file_path)}
                  alt={previewItem.title}
                  style={{ width: '100%', maxHeight: '60vh', objectFit: 'contain', borderRadius: 10, background: '#0f172a' }}
                />
              )}
              {previewItem.content_text && (
                <pre className="al-full-text">{previewItem.content_text}</pre>
              )}
              <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
                {previewItem.content_text && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      void navigator.clipboard.writeText(previewItem.content_text);
                      showToast('Đã sao chép nội dung.');
                    }}
                  >
                    <Copy className="icon" /> Sao chép
                  </button>
                )}
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => {
                    const target = previewItem;
                    setPreviewItem(null);
                    openReuse(target);
                  }}
                >
                  <Repeat className="icon" /> Dùng lại cho việc mới
                </button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Edit Tags Modal */}
      <Dialog open={Boolean(editItem)} onOpenChange={(o) => !o && setEditItem(null)}>
        <DialogContent title="Sửa thông tin & nhãn tài sản" description="Gắn nhãn rõ để AI CEO dễ tìm và dùng lại.">
          <form onSubmit={handleSaveEdit} className="stack" style={{ gap: 12 }}>
            <label className="field-group">
              <span className="field-label">Tiêu đề</span>
              <input className="field" value={editTitle} onChange={(e) => setEditTitle(e.target.value)} required />
            </label>
            <label className="field-group">
              <span className="field-label">Nhãn (cách nhau bằng dấu phẩy)</span>
              <input
                className="field"
                placeholder="tet, tai-xe, fanpage, nhan-vat-chinh"
                value={editTags}
                onChange={(e) => setEditTags(e.target.value)}
              />
            </label>
            <label className="field-group">
              <span className="field-label">Kênh</span>
              <select className="field" value={editChannel} onChange={(e) => setEditChannel(e.target.value)}>
                {CHANNELS.filter((c) => c.value).map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={editPromptFlag}
                onChange={(e) => setEditPromptFlag(e.target.checked)}
              />
              <span className="small">Đánh dấu là Prompt mẫu Flow (giữ nhân vật thống nhất)</span>
            </label>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" onClick={() => setEditItem(null)}>
                Huỷ
              </button>
              <button type="submit" className="btn primary" disabled={savingEdit}>
                {savingEdit ? 'Đang lưu...' : 'Lưu nhãn'}
              </button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Reuse for new CEO task Modal */}
      <Dialog open={Boolean(reuseItem)} onOpenChange={(o) => !o && setReuseItem(null)}>
        <DialogContent
          title="Dùng lại cho việc mới (giao AI CEO)"
          description="Tài sản đã được gắn sẵn để AI CEO ưu tiên chỉnh nhẹ / dùng lại, tiết kiệm Flow & token."
        >
          <form onSubmit={handleSubmitReuse} className="stack" style={{ gap: 12 }}>
            <textarea
              className="field"
              rows={5}
              value={reusePrompt}
              onChange={(e) => setReusePrompt(e.target.value)}
              required
            />
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" onClick={() => setReuseItem(null)}>
                Huỷ
              </button>
              <button type="submit" className="btn primary" disabled={sendingReuse}>
                <Send className="icon" />
                {sendingReuse ? 'Đang gửi...' : 'Giao AI CEO'}
              </button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
