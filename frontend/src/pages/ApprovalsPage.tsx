import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, Check, RotateCcw, Search, X } from 'lucide-react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import {
  DateRangeFilter,
  INITIAL_DATE_RANGE,
  isDateRangeActive,
  matchesDateRange,
  type DateRangeValue,
} from '@/components/DateRangeFilter';
import { APPROVAL_STATUS_META, formatDateVi, formatTimeVi, normalizeVi } from '@/lib/utils';
import { ZALO_TASK_TYPE_LABELS } from '@/components/ZaloNavTabs';
import type { Approval, ApprovalStatus } from '@/types';

export function ApprovalsPage() {
  const { showToast } = useToast();
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [filterStatus, setFilterStatus] = useState<
    'pending' | 'approved' | 'changes_requested' | 'rejected' | 'all'
  >('pending');
  const [levelFilter, setLevelFilter] = useState<'' | 'red' | 'yellow'>('');
  const [projectFilter, setProjectFilter] = useState('');
  const [query, setQuery] = useState('');
  const [dateRange, setDateRange] = useState<DateRangeValue>(INITIAL_DATE_RANGE);
  const [selectedId, setSelectedId] = useState<string>('');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const list = await api.listApprovals();
      setApprovals(list);
      setSelectedId((prev) => {
        if (prev && list.some((a) => a.id === prev)) return prev;
        const firstPending = list.find((a) => a.status === 'pending');
        return firstPending?.id || list[0]?.id || '';
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải danh sách phê duyệt.');
    }
  }, [showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useRealtime(['approvals'], loadData);

  const pendingList = useMemo(() => approvals.filter((a) => a.status === 'pending'), [approvals]);
  const projectOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of approvals) {
      if (a.project?.id) map.set(a.project.id, a.project.name);
    }
    return Array.from(map.entries());
  }, [approvals]);

  const hasFilters = Boolean(
    query.trim() || levelFilter || projectFilter || isDateRangeActive(dateRange)
  );

  const visibleList = useMemo(() => {
    const q = normalizeVi(query);
    return approvals.filter((a) => {
      if (filterStatus !== 'all' && a.status !== filterStatus) return false;
      if (levelFilter && a.level !== levelFilter) return false;
      if (projectFilter && a.project?.id !== projectFilter) return false;
      if (
        q &&
        !normalizeVi(a.title).includes(q) &&
        !normalizeVi(a.content || '').includes(q) &&
        !normalizeVi(a.project?.name || '').includes(q) &&
        !normalizeVi(a.task?.code || '').includes(q)
      ) {
        return false;
      }
      if (!matchesDateRange(a.created_at, dateRange)) return false;
      return true;
    });
  }, [approvals, filterStatus, levelFilter, projectFilter, query, dateRange]);

  const active = visibleList.find((a) => a.id === selectedId) || visibleList[0] || null;

  const handleDecision = async (status: Exclude<ApprovalStatus, 'pending'>) => {
    if (!active) return;
    const trimmed = note.trim();
    if ((status === 'changes_requested' || status === 'rejected') && !trimmed) {
      showToast('Vui lòng nhập lý do khi Yêu cầu sửa hoặc Từ chối.');
      return;
    }
    setSubmitting(true);
    try {
      await api.decideApproval(active.id, status, trimmed);
      setNote('');
      await loadData();
      const label = APPROVAL_STATUS_META[status].label;
      showToast(`Đã ${label.toLowerCase()}: "${active.title}".`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể ghi nhận quyết định.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="ap-page">
      {/* Clean, Airy Executive Header (no 3 textbook cards!) */}
      <header className="ap-head">
        <div className="row" style={{ gap: 10 }}>
          <h1>Phê duyệt</h1>
          {pendingList.length > 0 && (
            <span className="ap-pending-count">{pendingList.length} chờ duyệt</span>
          )}
        </div>
        <div className="ap-legend" aria-label="Quy ước mức quyền">
          <span>
            <i className="dot-red" /> Đỏ: bắt buộc duyệt
          </span>
          <span>
            <i className="dot-amber" /> Vàng: cần xác nhận
          </span>
        </div>
      </header>

      {/* Unified Filter Bar */}
      <div className="tasks-toolbar">
        <div className="tasks-view-switch" role="tablist" aria-label="Lọc trạng thái phê duyệt">
          {(
            [
              { key: 'pending', label: `Chờ duyệt (${pendingList.length})` },
              { key: 'approved', label: 'Đã duyệt' },
              { key: 'changes_requested', label: 'Cần sửa' },
              { key: 'rejected', label: 'Từ chối' },
              { key: 'all', label: `Tất cả (${approvals.length})` },
            ] as const
          ).map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={filterStatus === item.key}
              className={`tasks-view-btn ${filterStatus === item.key ? 'active' : ''}`}
              onClick={() => setFilterStatus(item.key)}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="tasks-search-box">
          <Search className="tasks-search-ico" />
          <input
            type="search"
            placeholder="Tìm yêu cầu..."
            aria-label="Tìm yêu cầu phê duyệt"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="tasks-clear-x"
              aria-label="Xóa tìm kiếm"
              onClick={() => setQuery('')}
            >
              <X style={{ width: 13, height: 13 }} />
            </button>
          )}
        </div>

        <div className="tasks-filter-selects">
          <select
            className="tasks-select"
            aria-label="Lọc theo mức quyền"
            value={levelFilter}
            onChange={(e) => setLevelFilter(e.target.value as '' | 'red' | 'yellow')}
          >
            <option value="">Mức quyền</option>
            <option value="red">Mức đỏ</option>
            <option value="yellow">Mức vàng</option>
          </select>

          {projectOptions.length > 0 && (
            <select
              className="tasks-select"
              aria-label="Lọc theo dự án"
              value={projectFilter}
              onChange={(e) => setProjectFilter(e.target.value)}
            >
              <option value="">Tất cả dự án</option>
              {projectOptions.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          )}

          <DateRangeFilter value={dateRange} onChange={setDateRange} label="Lọc thời gian phê duyệt" />

          {hasFilters && (
            <button
              type="button"
              className="btn ghost sm"
              onClick={() => {
                setQuery('');
                setLevelFilter('');
                setProjectFilter('');
                setDateRange(INITIAL_DATE_RANGE);
              }}
            >
              <X style={{ width: 13, height: 13 }} />
              Đặt lại
            </button>
          )}
        </div>
      </div>

      {/* Airy Master-Detail Split Frame */}
      <div className="ap-split">
        {/* LEFT: Clean Scannable Queue */}
        <aside className="ap-queue">
          {visibleList.length === 0 ? (
            <div className="ap-empty">Không có yêu cầu nào.</div>
          ) : (
            visibleList.map((item) => {
              const isSelected = active?.id === item.id;
              const isRed = item.level === 'red';
              const stMeta = APPROVAL_STATUS_META[item.status];
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`ap-row ${isSelected ? 'selected' : ''}`}
                  onClick={() => {
                    setSelectedId(item.id);
                    setNote(item.director_note || '');
                  }}
                >
                  <div className="ap-row-top">
                    <span className={`ap-lvl-dot ${isRed ? 'red' : 'amber'}`}>
                      {isRed ? 'Mức đỏ' : 'Mức vàng'}
                    </span>
                    <span className="tiny muted">
                      {formatTimeVi(item.created_at)} · {formatDateVi(item.created_at)}
                    </span>
                  </div>

                  <div className="ap-row-title">{item.title}</div>

                  <div className="ap-row-foot">
                    <span className="tiny muted truncate">{item.project?.name || 'SocGO'}</span>
                    {filterStatus === 'all' && (
                      <span className={`badge ${stMeta.badge}`} style={{ fontSize: 10 }}>
                        {stMeta.label}
                      </span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </aside>

        {/* RIGHT: Spacious Decision Canvas */}
        <section className="ap-detail-card">
          {!active ? (
            <div className="ap-empty">Chọn một yêu cầu ở danh sách bên trái.</div>
          ) : (
            <div id="approval-detail" className="ap-detail">
              {/* Header */}
              <div className="ap-detail-head">
                <div className="between wrap" style={{ gap: 10 }}>
                  <div className="row" style={{ gap: 8 }}>
                    <span className={`tasks-auto-pill ${active.level === 'red' ? 'red' : 'yellow'}`}>
                      Mức {active.level === 'red' ? 'đỏ' : 'vàng'}
                    </span>
                    <span className={`badge ${APPROVAL_STATUS_META[active.status].badge}`}>
                      {APPROVAL_STATUS_META[active.status].label}
                    </span>
                    {active.task?.code && (
                      <Link to={`/tasks?task=${active.task.code}`} className="ap-task-chip">
                        {active.task.code}
                        <ArrowUpRight style={{ width: 12, height: 12 }} />
                      </Link>
                    )}
                  </div>
                  <span className="tiny muted">
                    {formatTimeVi(active.created_at)} · {formatDateVi(active.created_at)}
                  </span>
                </div>

                <h2 className="ap-detail-title">{active.title}</h2>
                <div className="tiny muted">{active.project?.name || 'SocGO'}</div>
              </div>

              {/* Body Content */}
              <div className="ap-detail-body">
                {active.zalo_campaign ? (
                  <div className="stack" style={{ gap: 16 }}>
                    <div className="ap-kv-grid">
                      <div>
                        <span className="tiny muted">Chiến dịch</span>
                        <div>
                          <Link className="strong blue small" to={`/zalo/campaigns/${active.zalo_campaign.id}`}>
                            {active.zalo_campaign.code} ↗
                          </Link>
                        </div>
                      </div>
                      <div>
                        <span className="tiny muted">Loại tác vụ</span>
                        <div className="strong small">
                          {ZALO_TASK_TYPE_LABELS[active.zalo_campaign.task_type] ||
                            active.zalo_campaign.task_type}
                        </div>
                      </div>
                      <div>
                        <span className="tiny muted">Đối tượng</span>
                        <div className="strong small">
                          {active.zalo_campaign.target_count} đối tượng
                        </div>
                      </div>
                      <div>
                        <span className="tiny muted">Khung giờ & trần</span>
                        <div className="strong small">
                          {active.zalo_campaign.start_time}–{active.zalo_campaign.end_time} ·{' '}
                          {active.zalo_campaign.daily_limit}/ngày
                        </div>
                      </div>
                    </div>

                    <div>
                      <div className="ap-sec-label">Nội dung dự kiến gửi</div>
                      <div className="ap-content-box">{active.zalo_campaign.message_content}</div>
                    </div>
                  </div>
                ) : active.zalo_reply ? (
                  <div className="stack" style={{ gap: 14 }}>
                    <div className="ap-kv-grid">
                      <div>
                        <span className="tiny muted">Khách hàng Zalo</span>
                        <div className="strong small">{active.zalo_reply.peer_name}</div>
                      </div>
                      <div>
                        <span className="tiny muted">Nguồn</span>
                        <div className="strong small">AI CSKH đề xuất</div>
                      </div>
                    </div>
                    <div>
                      <div className="ap-sec-label">Nội dung đề xuất gửi</div>
                      <div className="ap-content-box">{active.zalo_reply.ai_suggested_reply}</div>
                    </div>
                  </div>
                ) : (
                  <div>
                    <div className="ap-sec-label">Nội dung</div>
                    <div className="ap-content-box">
                      {active.content || 'Không có mô tả chi tiết.'}
                    </div>
                  </div>
                )}

                {active.decided_at && (
                  <div className="ap-decided-strip">
                    <strong>{APPROVAL_STATUS_META[active.status].label}</strong>
                    <span className="tiny muted">
                      {formatTimeVi(active.decided_at)} · {formatDateVi(active.decided_at)}
                    </span>
                    {active.director_note && (
                      <div className="small" style={{ marginTop: 4 }}>
                        “{active.director_note}”
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Clean Decision Footer */}
              <div className="ap-decision-box">
                <textarea
                  className="field ap-note-input"
                  rows={2}
                  aria-label="Ý kiến của Giám đốc"
                  placeholder="Ghi chú (tùy chọn khi duyệt; bắt buộc khi yêu cầu sửa hoặc từ chối)..."
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
                <div className="ap-decision-actions">
                  <button
                    type="button"
                    className="btn primary"
                    disabled={submitting}
                    onClick={() => handleDecision('approved')}
                  >
                    <Check className="icon" />
                    Duyệt
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={submitting}
                    onClick={() => handleDecision('changes_requested')}
                  >
                    <RotateCcw className="icon" />
                    Yêu cầu sửa
                  </button>
                  <button
                    type="button"
                    className="btn ap-reject-btn"
                    disabled={submitting}
                    onClick={() => handleDecision('rejected')}
                  >
                    <X className="icon" />
                    Từ chối
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
