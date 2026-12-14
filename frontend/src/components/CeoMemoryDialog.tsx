import React, { useCallback, useEffect, useState } from 'react';
import {
  Brain,
  Loader2,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/context/ToastContext';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { formatDateVi, formatTimeVi } from '@/lib/utils';
import type { CeoMemory, CeoMemoryCategory, CeoMemorySummary } from '@/types';

const CATEGORY_META: Record<CeoMemoryCategory, { label: string; badge: string }> = {
  hard_rule: { label: 'Quy tắc cứng', badge: 'red' },
  director_preference: { label: 'Thói quen GĐ', badge: 'blue' },
  entity_fact: { label: 'Sự thật vận hành', badge: 'green' },
  decision_log: { label: 'Quyết định', badge: 'purple' },
  lesson_learned: { label: 'Bài học', badge: 'orange' },
};

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCountChange?: (count: number) => void;
}

export function CeoMemoryDialog({ open, onOpenChange, onCountChange }: Props) {
  const { showToast } = useToast();
  const [memories, setMemories] = useState<CeoMemory[]>([]);
  const [summaries, setSummaries] = useState<CeoMemorySummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [backfilling, setBackfilling] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<string>('');
  const [search, setSearch] = useState('');

  // Form thêm ký ức thủ công
  const [showAdd, setShowAdd] = useState(false);
  const [saving, setSaving] = useState(false);
  const [newCategory, setNewCategory] = useState<CeoMemoryCategory>('hard_rule');
  const [newTitle, setNewTitle] = useState('');
  const [newContent, setNewContent] = useState('');
  const [newPinned, setNewPinned] = useState(true);

  const loadMemories = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listCeoMemories({
        category: categoryFilter || undefined,
        q: search.trim() || undefined,
      });
      setMemories(res.data || []);
      setSummaries(res.summaries || []);
      if (!categoryFilter && !search.trim()) {
        onCountChange?.((res.data || []).length);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không tải được trí nhớ AI CEO.');
    } finally {
      setLoading(false);
    }
  }, [categoryFilter, search, onCountChange, showToast]);

  useEffect(() => {
    if (open) void loadMemories();
  }, [open, loadMemories]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() || !newContent.trim()) return;
    setSaving(true);
    try {
      await api.createCeoMemory({
        category: newCategory,
        title: newTitle.trim(),
        content: newContent.trim(),
        importance: newCategory === 'hard_rule' ? 5 : 4,
        pinned: newPinned,
      });
      setNewTitle('');
      setNewContent('');
      setShowAdd(false);
      showToast('Đã nạp ký ức mới cho AI CEO.');
      await loadMemories();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không lưu được ký ức.');
    } finally {
      setSaving(false);
    }
  };

  const handleTogglePin = async (m: CeoMemory) => {
    try {
      const updated = await api.updateCeoMemory(m.id, { pinned: !m.pinned });
      setMemories((prev) => prev.map((x) => (x.id === m.id ? updated : x)));
      showToast(updated.pinned ? 'Đã ghim nhớ vĩnh viễn.' : 'Đã bỏ ghim ký ức.');
    } catch {
      showToast('Không cập nhật được trạng thái ghim.');
    }
  };

  const handleDelete = async (m: CeoMemory) => {
    if (!window.confirm(`Xóa ký ức "${m.title}" khỏi trí nhớ AI CEO?`)) return;
    try {
      await api.deleteCeoMemory(m.id);
      setMemories((prev) => prev.filter((x) => x.id !== m.id));
      onCountChange?.(Math.max(0, memories.length - 1));
      showToast('Đã xóa ký ức.');
    } catch {
      showToast('Xóa ký ức thất bại.');
    }
  };

  const handleBackfill = async () => {
    setBackfilling(true);
    try {
      const stats = await api.backfillCeoMemories();
      showToast(
        `Đã ôn ${stats.scanned_messages} chỉ đạo cũ: học thêm ${stats.created_memories} ký ức, cập nhật ${stats.updated_summaries} bản tóm tắt.`
      );
      await loadMemories();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể ôn lại lịch sử chat.');
    } finally {
      setBackfilling(false);
    }
  };

  const companySummary = summaries.find((s) => s.thread_key === 'company');

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="Trí nhớ dài hạn AI CEO (Bộ não 4 tầng)"
        description="AI CEO tự học từ chỉ đạo của Giám đốc, tự cập nhật khi có thay đổi và tóm tắt cuốn chiếu để nhớ sâu mà không cần hiển thị hết lịch sử chat."
        className="modalbox v2-modal"
        style={{ maxWidth: 680 }}
      >
        <div className="stack" style={{ gap: 12 }}>
          {/* Action toolbar */}
          <div className="between wrap" style={{ gap: 8 }}>
            <div className="row wrap" style={{ gap: 6 }}>
              <button
                type="button"
                className="btn primary sm"
                onClick={() => setShowAdd((v) => !v)}
              >
                <Plus style={{ width: 13, height: 13 }} />
                <span>{showAdd ? 'Đóng form' : 'Thêm quy tắc / ký ức'}</span>
              </button>
              <button
                type="button"
                className="btn sm"
                disabled={backfilling}
                onClick={() => void handleBackfill()}
                title="Quét lại lịch sử chat cũ để trích xuất ký ức nền & tóm tắt cuốn chiếu"
              >
                {backfilling ? (
                  <Loader2 className="voice-spin" style={{ width: 13, height: 13 }} />
                ) : (
                  <Sparkles style={{ width: 13, height: 13 }} />
                )}
                <span>{backfilling ? 'Đang ôn lịch sử...' : 'Ôn lại lịch sử chat cũ'}</span>
              </button>
            </div>
            <button
              type="button"
              className="btn ghost sm"
              disabled={loading}
              onClick={() => void loadMemories()}
            >
              <RefreshCw style={{ width: 13, height: 13 }} />
              <span>Làm mới</span>
            </button>
          </div>

          {/* Inline add memory form */}
          {showAdd && (
            <form
              onSubmit={handleCreate}
              style={{
                padding: 12,
                borderRadius: 10,
                background: 'var(--surface-subtle, #f8fafc)',
                border: '1px solid var(--border)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div className="grid2">
                <label className="zjg-field">
                  <span>Nhóm ký ức</span>
                  <select
                    className="field"
                    value={newCategory}
                    onChange={(e) => setNewCategory(e.target.value as CeoMemoryCategory)}
                  >
                    <option value="hard_rule">Quy tắc cứng (bắt buộc tuân thủ)</option>
                    <option value="director_preference">Thói quen & Phong cách Giám đốc</option>
                    <option value="entity_fact">Sự thật vận hành (Zalo / Email / Kênh)</option>
                    <option value="decision_log">Quyết định đã chốt</option>
                    <option value="lesson_learned">Bài học rút kinh nghiệm</option>
                  </select>
                </label>
                <label className="zjg-field">
                  <span>Tiêu đề ngắn *</span>
                  <input
                    className="field"
                    required
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    placeholder="VD: Không tự ý gộp dự án mới vào dự án cũ"
                  />
                </label>
              </div>
              <label className="zjg-field">
                <span>Nội dung chi tiết *</span>
                <textarea
                  className="field"
                  rows={2}
                  required
                  value={newContent}
                  onChange={(e) => setNewContent(e.target.value)}
                  placeholder="Mô tả rõ để AI CEO luôn nhớ và áp dụng chính xác..."
                />
              </label>
              <div className="between wrap" style={{ gap: 8 }}>
                <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={newPinned}
                    onChange={(e) => setNewPinned(e.target.checked)}
                  />
                  <span className="small">Ghim nhớ vĩnh viễn (luôn nạp vào mọi câu trả lời)</span>
                </label>
                <div className="row" style={{ gap: 8 }}>
                  <button type="button" className="btn sm" onClick={() => setShowAdd(false)}>
                    Hủy
                  </button>
                  <button type="submit" className="btn primary sm" disabled={saving}>
                    {saving ? 'Đang lưu...' : 'Lưu ký ức'}
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* Rolling Summary preview */}
          {companySummary && companySummary.summary && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 10,
                background: 'rgba(0, 86, 224, 0.04)',
                border: '1px solid rgba(0, 86, 224, 0.16)',
              }}
            >
              <div className="between wrap" style={{ gap: 6, marginBottom: 4 }}>
                <span className="tiny strong" style={{ color: 'var(--primary-text, #003cb3)' }}>
                  Tóm tắt cuốn chiếu Toàn công ty ({companySummary.message_count} tin đã nén)
                </span>
                <span className="tiny muted">
                  Cập nhật {formatTimeVi(companySummary.updated_at)} · {formatDateVi(companySummary.updated_at)}
                </span>
              </div>
              <div className="tiny" style={{ color: 'var(--ink)', whiteSpace: 'pre-line', lineHeight: 1.5 }}>
                {companySummary.summary}
              </div>
              {companySummary.open_commitments && (
                <div className="tiny muted" style={{ marginTop: 4 }}>
                  <strong>Đang mở:</strong> {companySummary.open_commitments}
                </div>
              )}
            </div>
          )}

          {/* Filter + Search */}
          <div className="between wrap" style={{ gap: 8 }}>
            <div className="row wrap" style={{ gap: 4 }}>
              <button
                type="button"
                className={`btn sm ${categoryFilter === '' ? 'primary' : 'ghost'}`}
                onClick={() => setCategoryFilter('')}
              >
                Tất cả ({memories.length})
              </button>
              {(Object.keys(CATEGORY_META) as CeoMemoryCategory[]).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  className={`btn sm ${categoryFilter === cat ? 'primary' : 'ghost'}`}
                  onClick={() => setCategoryFilter(cat)}
                >
                  {CATEGORY_META[cat].label}
                </button>
              ))}
            </div>
            <div className="row" style={{ gap: 6, position: 'relative', minWidth: 190 }}>
              <Search style={{ width: 13, height: 13, color: 'var(--muted)' }} />
              <input
                className="field"
                style={{ padding: '5px 8px', fontSize: 12 }}
                placeholder="Tìm ký ức..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          </div>

          {/* Memory list */}
          <div className="stack" style={{ maxHeight: 340, overflowY: 'auto', gap: 8 }}>
            {loading ? (
              <div className="empty" style={{ padding: 28 }}>
                <Loader2 className="voice-spin" style={{ width: 18, height: 18 }} />
              </div>
            ) : memories.length === 0 ? (
              <div className="empty" style={{ padding: 28 }}>
                <Brain style={{ width: 28, height: 28, opacity: 0.35, marginBottom: 6 }} />
                <div className="small strong">Chưa có ký ức dài hạn nào</div>
                <p className="tiny muted" style={{ marginTop: 4 }}>
                  Bấm <b>Ôn lại lịch sử chat cũ</b> ở trên để AI CEO tự học ngay từ toàn bộ các chỉ đạo trước đây của anh.
                </p>
              </div>
            ) : (
              memories.map((m) => {
                const meta = CATEGORY_META[m.category] || { label: m.category, badge: 'neutral' };
                return (
                  <div
                    key={m.id}
                    className="card"
                    style={{
                      padding: '10px 12px',
                      borderRadius: 10,
                      borderColor: m.pinned ? 'rgba(0, 86, 224, 0.35)' : undefined,
                    }}
                  >
                    <div className="between" style={{ gap: 8, alignItems: 'flex-start' }}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div className="row wrap" style={{ gap: 6, marginBottom: 4 }}>
                          <span className={`badge ${meta.badge}`}>{meta.label}</span>
                          {m.pinned && <span className="badge blue">Ghim vĩnh viễn</span>}
                          <span className="tiny muted">
                            Ưu tiên {m.importance}/5 · Đã dùng {m.hit_count} lần
                          </span>
                        </div>
                        <div className="small strong" style={{ color: 'var(--ink)' }}>
                          {m.title}
                        </div>
                        <div className="tiny muted" style={{ marginTop: 2, lineHeight: 1.45 }}>
                          {m.content}
                        </div>
                      </div>
                      <div className="row" style={{ gap: 4, flex: 'none' }}>
                        <button
                          type="button"
                          className="btn ghost sm"
                          title={m.pinned ? 'Bỏ ghim' : 'Ghim nhớ vĩnh viễn'}
                          onClick={() => void handleTogglePin(m)}
                        >
                          {m.pinned ? (
                            <PinOff style={{ width: 13, height: 13 }} />
                          ) : (
                            <Pin style={{ width: 13, height: 13 }} />
                          )}
                        </button>
                        <button
                          type="button"
                          className="btn ghost sm"
                          style={{ color: 'var(--danger)' }}
                          title="Xóa ký ức"
                          onClick={() => void handleDelete(m)}
                        >
                          <Trash2 style={{ width: 13, height: 13 }} />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
