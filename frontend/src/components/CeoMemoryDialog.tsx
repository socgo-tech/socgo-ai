import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Brain,
  Check,
  ChevronDown,
  ChevronUp,
  Loader2,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/context/ToastContext';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { formatDateVi, formatTimeVi, normalizeVi } from '@/lib/utils';
import type { CeoMemory, CeoMemoryCategory, CeoMemorySummary } from '@/types';

const CATEGORY_ORDER: CeoMemoryCategory[] = [
  'hard_rule',
  'director_preference',
  'entity_fact',
  'decision_log',
  'lesson_learned',
];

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
  const [summaryExpanded, setSummaryExpanded] = useState(false);

  // Form thêm mới
  const [showAdd, setShowAdd] = useState(false);
  const [saving, setSaving] = useState(false);
  const [newCategory, setNewCategory] = useState<CeoMemoryCategory>('hard_rule');
  const [newTitle, setNewTitle] = useState('');
  const [newContent, setNewContent] = useState('');
  const [newImportance, setNewImportance] = useState(5);
  const [newPinned, setNewPinned] = useState(true);

  // Form sửa trực tiếp trên thẻ
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editCategory, setEditCategory] = useState<CeoMemoryCategory>('hard_rule');
  const [editTitle, setEditTitle] = useState('');
  const [editContent, setEditContent] = useState('');
  const [editImportance, setEditImportance] = useState(4);
  const [editPinned, setEditPinned] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);

  const loadMemories = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listCeoMemories();
      const list = res.data || [];
      setMemories(list);
      setSummaries(res.summaries || []);
      onCountChange?.(list.length);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không tải được trí nhớ AI CEO.');
    } finally {
      setLoading(false);
    }
  }, [onCountChange, showToast]);

  useEffect(() => {
    if (open) void loadMemories();
  }, [open, loadMemories]);

  const countsByCategory = useMemo(() => {
    const map: Record<string, number> = { all: memories.length };
    for (const c of CATEGORY_ORDER) map[c] = 0;
    for (const m of memories) {
      map[m.category] = (map[m.category] || 0) + 1;
    }
    return map;
  }, [memories]);

  const pinnedCount = useMemo(() => memories.filter((m) => m.pinned).length, [memories]);

  const filteredMemories = useMemo(() => {
    const q = normalizeVi(search.trim());
    return memories.filter((m) => {
      if (categoryFilter && m.category !== categoryFilter) return false;
      if (!q) return true;
      return normalizeVi(`${m.title} ${m.content} ${(m.tags || []).join(' ')}`).includes(q);
    });
  }, [memories, categoryFilter, search]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() || !newContent.trim()) return;
    setSaving(true);
    try {
      await api.createCeoMemory({
        category: newCategory,
        title: newTitle.trim(),
        content: newContent.trim(),
        importance: newImportance,
        pinned: newPinned,
      });
      setNewTitle('');
      setNewContent('');
      setShowAdd(false);
      showToast('Đã nạp quy tắc / ký ức mới cho AI CEO.');
      await loadMemories();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không lưu được ký ức.');
    } finally {
      setSaving(false);
    }
  };

  const startEdit = (m: CeoMemory) => {
    setEditingId(m.id);
    setEditCategory(m.category);
    setEditTitle(m.title);
    setEditContent(m.content);
    setEditImportance(m.importance || 4);
    setEditPinned(Boolean(m.pinned));
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingId || !editTitle.trim() || !editContent.trim()) return;
    setSavingEdit(true);
    try {
      const updated = await api.updateCeoMemory(editingId, {
        category: editCategory,
        title: editTitle.trim(),
        content: editContent.trim(),
        importance: editImportance,
        pinned: editPinned,
      });
      setMemories((prev) => prev.map((x) => (x.id === editingId ? updated : x)));
      setEditingId(null);
      showToast('Đã cập nhật ký ức AI CEO.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Cập nhật thất bại.');
    } finally {
      setSavingEdit(false);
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
      setMemories((prev) => {
        const next = prev.filter((x) => x.id !== m.id);
        onCountChange?.(next.length);
        return next;
      });
      if (editingId === m.id) setEditingId(null);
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
        title="Trí nhớ dài hạn AI CEO"
        description="Quy tắc cứng, thói quen của Giám đốc và tri thức vận hành — anh có thể đọc, cập nhật, ghim vĩnh viễn hoặc xóa bất cứ lúc nào."
        className="modalbox v2-modal cmem-modal"
      >
        <div className="cmem-shell">
          {/* Compact 4-KPI Strip */}
          <div className="cmem-kpis">
            <div className="cmem-kpi">
              <span className="cmem-kpi-lbl">Tổng ký ức</span>
              <strong className="cmem-kpi-val">{memories.length}</strong>
            </div>
            <div className="cmem-kpi">
              <span className="cmem-kpi-lbl">Ghim vĩnh viễn</span>
              <strong className="cmem-kpi-val is-blue">{pinnedCount}</strong>
            </div>
            <div className="cmem-kpi">
              <span className="cmem-kpi-lbl">Quy tắc cứng</span>
              <strong className="cmem-kpi-val is-red">{countsByCategory.hard_rule || 0}</strong>
            </div>
            <div className="cmem-kpi">
              <span className="cmem-kpi-lbl">Tóm tắt nén</span>
              <strong className="cmem-kpi-val">{summaries.length}</strong>
            </div>
          </div>

          {/* Row 1: Search + Primary Actions */}
          <div className="cmem-toolbar">
            <div className="cmem-search-box">
              <Search className="cmem-search-ico" aria-hidden="true" />
              <input
                type="text"
                className="field cmem-search-input"
                placeholder="Tìm quy tắc, thói quen, từ khóa..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              {search && (
                <button
                  type="button"
                  className="cmem-search-clear"
                  aria-label="Xóa từ khóa"
                  onClick={() => setSearch('')}
                >
                  <X style={{ width: 13, height: 13 }} />
                </button>
              )}
            </div>

            <div className="cmem-toolbar-btns">
              <button
                type="button"
                className="btn primary sm"
                onClick={() => {
                  setShowAdd((v) => !v);
                  setEditingId(null);
                }}
              >
                <Plus style={{ width: 14, height: 14 }} />
                <span>{showAdd ? 'Đóng form' : 'Thêm quy tắc'}</span>
              </button>
              <button
                type="button"
                className="btn sm"
                disabled={backfilling}
                onClick={() => void handleBackfill()}
                title="Quét lại lịch sử chat cũ để trích xuất ký ức nền & tóm tắt cuốn chiếu"
              >
                {backfilling ? (
                  <Loader2 className="voice-spin" style={{ width: 14, height: 14 }} />
                ) : (
                  <Sparkles style={{ width: 14, height: 14 }} />
                )}
                <span>{backfilling ? 'Đang ôn...' : 'Ôn lịch sử chat'}</span>
              </button>
              <button
                type="button"
                className="btn ghost sm cmem-refresh-btn"
                disabled={loading}
                onClick={() => void loadMemories()}
                title="Làm mới danh sách"
                aria-label="Làm mới danh sách"
              >
                <RefreshCw style={{ width: 14, height: 14 }} />
              </button>
            </div>
          </div>

          {/* Row 2: Horizontally Scrollable Category Pill Tabs with Live Counts */}
          <div className="cmem-tabs" role="tablist" aria-label="Nhóm ký ức AI CEO">
            <button
              type="button"
              role="tab"
              aria-selected={categoryFilter === ''}
              className={`cmem-tab ${categoryFilter === '' ? 'active' : ''}`}
              onClick={() => setCategoryFilter('')}
            >
              <span>Tất cả</span>
              <span className="cmem-tab-cnt">{countsByCategory.all || 0}</span>
            </button>
            {CATEGORY_ORDER.map((cat) => (
              <button
                key={cat}
                type="button"
                role="tab"
                aria-selected={categoryFilter === cat}
                className={`cmem-tab ${categoryFilter === cat ? 'active' : ''}`}
                onClick={() => setCategoryFilter(cat)}
              >
                <span>{CATEGORY_META[cat].label}</span>
                <span className="cmem-tab-cnt">{countsByCategory[cat] || 0}</span>
              </button>
            ))}
          </div>

          {/* Inline Add Memory Form */}
          {showAdd && (
            <form onSubmit={handleCreate} className="cmem-form">
              <div className="cmem-form-grid">
                <label className="zjg-field">
                  <span>Nhóm ký ức</span>
                  <select
                    className="field"
                    value={newCategory}
                    onChange={(e) => setNewCategory(e.target.value as CeoMemoryCategory)}
                  >
                    <option value="hard_rule">Quy tắc cứng (bắt buộc tuân thủ)</option>
                    <option value="director_preference">Thói quen &amp; Phong cách Giám đốc</option>
                    <option value="entity_fact">Sự thật vận hành (Zalo / Email / Kênh)</option>
                    <option value="decision_log">Quyết định đã chốt</option>
                    <option value="lesson_learned">Bài học rút kinh nghiệm</option>
                  </select>
                </label>
                <label className="zjg-field">
                  <span>Mức ưu tiên (1–5)</span>
                  <select
                    className="field"
                    value={newImportance}
                    onChange={(e) => setNewImportance(Number(e.target.value))}
                  >
                    <option value={5}>5 — Cực kỳ quan trọng</option>
                    <option value={4}>4 — Quan trọng</option>
                    <option value={3}>3 — Trung bình</option>
                    <option value={2}>2 — Tham khảo</option>
                  </select>
                </label>
              </div>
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
              <label className="zjg-field">
                <span>Nội dung chi tiết *</span>
                <textarea
                  className="field"
                  rows={2}
                  required
                  value={newContent}
                  onChange={(e) => setNewContent(e.target.value)}
                  placeholder="Mô tả rõ ràng để AI CEO luôn nhớ và áp dụng chính xác..."
                />
              </label>
              <div className="cmem-form-foot">
                <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={newPinned}
                    onChange={(e) => setNewPinned(e.target.checked)}
                  />
                  <span className="small">Ghim nhớ vĩnh viễn</span>
                </label>
                <div className="row" style={{ gap: 8 }}>
                  <button type="button" className="btn sm" onClick={() => setShowAdd(false)}>
                    Hủy
                  </button>
                  <button type="submit" className="btn primary sm" disabled={saving}>
                    <Check style={{ width: 14, height: 14 }} />
                    <span>{saving ? 'Đang lưu...' : 'Lưu quy tắc'}</span>
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* Collapsible Rolling Summary Banner */}
          {companySummary && companySummary.summary && (
            <div className="cmem-summary">
              <button
                type="button"
                className="cmem-summary-head"
                onClick={() => setSummaryExpanded((v) => !v)}
              >
                <div className="row" style={{ gap: 6, minWidth: 0 }}>
                  <Sparkles style={{ width: 14, height: 14, color: 'var(--primary-text, #003cb3)', flex: 'none' }} />
                  <span className="tiny strong truncate" style={{ color: 'var(--primary-text, #003cb3)' }}>
                    Tóm tắt cuốn chiếu Toàn công ty ({companySummary.message_count} tin đã nén)
                  </span>
                </div>
                <div className="row" style={{ gap: 6, flex: 'none' }}>
                  <span className="tiny muted">
                    {formatTimeVi(companySummary.updated_at)} · {formatDateVi(companySummary.updated_at)}
                  </span>
                  {summaryExpanded ? (
                    <ChevronUp style={{ width: 14, height: 14 }} />
                  ) : (
                    <ChevronDown style={{ width: 14, height: 14 }} />
                  )}
                </div>
              </button>
              {summaryExpanded && (
                <div className="cmem-summary-body">
                  <div className="tiny" style={{ color: 'var(--ink)', whiteSpace: 'pre-line', lineHeight: 1.55 }}>
                    {companySummary.summary}
                  </div>
                  {companySummary.key_decisions && (
                    <div className="tiny muted" style={{ marginTop: 6 }}>
                      <strong>Quyết định đã chốt:</strong> {companySummary.key_decisions}
                    </div>
                  )}
                  {companySummary.open_commitments && (
                    <div className="tiny muted" style={{ marginTop: 4 }}>
                      <strong>Đang mở:</strong> {companySummary.open_commitments}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Scrollable Memory Cards */}
          <div className="cmem-list">
            {loading ? (
              <div className="empty" style={{ padding: 32 }}>
                <Loader2 className="voice-spin" style={{ width: 20, height: 20 }} />
              </div>
            ) : filteredMemories.length === 0 ? (
              <div className="cmem-empty">
                <div className="cmem-empty-ico" aria-hidden="true">
                  <Brain style={{ width: 24, height: 24 }} />
                </div>
                <div className="cmem-empty-title">
                  {memories.length === 0
                    ? 'Chưa có ký ức dài hạn nào'
                    : 'Chưa có ký ức nào trong nhóm này'}
                </div>
                <p className="cmem-empty-desc">
                  {memories.length === 0
                    ? 'Bấm Ôn lịch sử chat để AI CEO tự học từ các chỉ đạo cũ, hoặc bấm Thêm quy tắc để nạp trực tiếp.'
                    : 'Anh có thể chuyển sang tab Tất cả hoặc thêm mới một quy tắc cho nhóm này.'}
                </p>
                <div className="row wrap" style={{ gap: 8, justifyContent: 'center', marginTop: 4 }}>
                  {memories.length === 0 ? (
                    <>
                      <button
                        type="button"
                        className="btn primary sm"
                        onClick={() => {
                          setShowAdd(true);
                          setEditingId(null);
                        }}
                      >
                        <Plus style={{ width: 14, height: 14 }} />
                        <span>Thêm quy tắc</span>
                      </button>
                      <button
                        type="button"
                        className="btn sm"
                        disabled={backfilling}
                        onClick={() => void handleBackfill()}
                      >
                        <Sparkles style={{ width: 14, height: 14 }} />
                        <span>Ôn lịch sử chat</span>
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn sm"
                        onClick={() => {
                          setCategoryFilter('');
                          setSearch('');
                        }}
                      >
                        Xem tất cả ({memories.length})
                      </button>
                      <button
                        type="button"
                        className="btn primary sm"
                        onClick={() => {
                          if (categoryFilter) setNewCategory(categoryFilter as CeoMemoryCategory);
                          setShowAdd(true);
                          setEditingId(null);
                        }}
                      >
                        <Plus style={{ width: 14, height: 14 }} />
                        <span>Thêm vào nhóm này</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            ) : (
              filteredMemories.map((m) => {
                const meta = CATEGORY_META[m.category] || { label: m.category, badge: 'neutral' };
                const isEditing = editingId === m.id;

                if (isEditing) {
                  return (
                    <form key={m.id} onSubmit={handleSaveEdit} className="cmem-card is-editing">
                      <div className="cmem-form-grid">
                        <label className="zjg-field">
                          <span>Nhóm</span>
                          <select
                            className="field"
                            value={editCategory}
                            onChange={(e) => setEditCategory(e.target.value as CeoMemoryCategory)}
                          >
                            {CATEGORY_ORDER.map((cat) => (
                              <option key={cat} value={cat}>
                                {CATEGORY_META[cat].label}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="zjg-field">
                          <span>Ưu tiên</span>
                          <select
                            className="field"
                            value={editImportance}
                            onChange={(e) => setEditImportance(Number(e.target.value))}
                          >
                            <option value={5}>5 — Cực kỳ quan trọng</option>
                            <option value={4}>4 — Quan trọng</option>
                            <option value={3}>3 — Trung bình</option>
                            <option value={2}>2 — Tham khảo</option>
                            <option value={1}>1 — Thấp</option>
                          </select>
                        </label>
                      </div>
                      <label className="zjg-field">
                        <span>Tiêu đề *</span>
                        <input
                          className="field"
                          required
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                        />
                      </label>
                      <label className="zjg-field">
                        <span>Nội dung *</span>
                        <textarea
                          className="field"
                          rows={3}
                          required
                          value={editContent}
                          onChange={(e) => setEditContent(e.target.value)}
                        />
                      </label>
                      <div className="cmem-form-foot">
                        <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={editPinned}
                            onChange={(e) => setEditPinned(e.target.checked)}
                          />
                          <span className="small">Ghim nhớ vĩnh viễn</span>
                        </label>
                        <div className="row" style={{ gap: 8 }}>
                          <button type="button" className="btn sm" onClick={() => setEditingId(null)}>
                            Hủy
                          </button>
                          <button type="submit" className="btn primary sm" disabled={savingEdit}>
                            <Check style={{ width: 14, height: 14 }} />
                            <span>{savingEdit ? 'Đang lưu...' : 'Lưu thay đổi'}</span>
                          </button>
                        </div>
                      </div>
                    </form>
                  );
                }

                return (
                  <article key={m.id} className={`cmem-card ${m.pinned ? 'is-pinned' : ''}`}>
                    <div className="cmem-card-top">
                      <div className="row wrap" style={{ gap: 6 }}>
                        <span className={`badge ${meta.badge}`}>{meta.label}</span>
                        {m.pinned && <span className="badge blue">Ghim vĩnh viễn</span>}
                        <span className="tiny muted">Ưu tiên {m.importance}/5</span>
                        {m.hit_count > 0 && <span className="tiny muted">· Đã dùng {m.hit_count} lần</span>}
                      </div>
                      <div className="cmem-card-actions">
                        <button
                          type="button"
                          className="btn ghost sm"
                          title="Chỉnh sửa quy tắc"
                          onClick={() => startEdit(m)}
                        >
                          <Pencil style={{ width: 13, height: 13 }} />
                          <span>Sửa</span>
                        </button>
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
                          <span>{m.pinned ? 'Bỏ ghim' : 'Ghim'}</span>
                        </button>
                        <button
                          type="button"
                          className="btn ghost sm cmem-del-btn"
                          title="Xóa ký ức"
                          onClick={() => void handleDelete(m)}
                        >
                          <Trash2 style={{ width: 13, height: 13 }} />
                        </button>
                      </div>
                    </div>

                    <h3 className="cmem-card-title">{m.title}</h3>
                    <p className="cmem-card-body">{m.content}</p>
                  </article>
                );
              })
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
