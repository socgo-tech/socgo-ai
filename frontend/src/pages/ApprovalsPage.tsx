import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, Check, Clock, Lock, RotateCcw, Search, ShieldCheck, X, Zap } from 'lucide-react';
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
import {
  AUTO_APPROVE_DELAY_OPTIONS,
  AUTO_APPROVE_PRESET_VALUES,
  formatAutoApproveDelayVi,
  getAutoApproveBadge,
  parseAutoApproveScope,
  type AutoApproveScope,
} from '@/lib/autoApprove';
import { ZALO_TASK_TYPE_LABELS } from '@/components/ZaloNavTabs';
import type { Approval, ApprovalExecutionSnapshotRecord, ApprovalStatus } from '@/types';

function ExecutionSnapshotPreview({ record }: { record: ApprovalExecutionSnapshotRecord }) {
  const [targetSearch, setTargetSearch] = useState('');
  const [showAllTargets, setShowAllTargets] = useState(false);
  const [showHtmlSource, setShowHtmlSource] = useState(false);

  const snap = record.snapshot;
  if (!snap) return null;

  const allTargets = Array.isArray(snap.target_ids) ? snap.target_ids : [];
  const filteredTargets = targetSearch.trim()
    ? allTargets.filter((t) => t.toLowerCase().includes(targetSearch.trim().toLowerCase()))
    : allTargets;
  const visibleTargets = showAllTargets ? filteredTargets : filteredTargets.slice(0, 25);
  const mediaItems =
    Array.isArray(snap.media_items) && snap.media_items.length > 0
      ? snap.media_items
      : (snap.media_refs || []).map((ref, idx) => ({ ref, order: idx, sha256: '' }));
  const changedFields = Array.isArray(record.changed_fields) ? record.changed_fields : [];

  return (
    <div
      className="stack"
      style={{
        gap: 12,
        padding: 12,
        borderRadius: 10,
        border: '1px solid var(--border)',
        background: 'var(--bg-soft, #f8fafc)',
      }}
    >
      <div className="between wrap" style={{ gap: 8 }}>
        <div className="row wrap" style={{ gap: 6 }}>
          <span className="badge" style={{ fontWeight: 600 }}>
            Phiên bản v{record.version ?? 1}
          </span>
          <span className="tiny muted" style={{ fontFamily: 'monospace' }}>
            {record.digest}
          </span>
        </div>
        {record.approved_by_name && (
          <span className="tiny muted">
            Người duyệt: <strong>{record.approved_by_name}</strong> ({record.approved_by_id})
          </span>
        )}
      </div>

      {changedFields.length > 0 && (
        <div
          style={{
            padding: '8px 10px',
            borderRadius: 8,
            background: '#fffbeb',
            border: '1px solid #fde68a',
            fontSize: 12,
          }}
        >
          <strong>Thay đổi so với bản đã duyệt trước:</strong> {changedFields.join(', ')}
          {record.previous_digest ? (
            <div className="tiny muted" style={{ fontFamily: 'monospace', marginTop: 2 }}>
              Bản cũ: {record.previous_digest}
            </div>
          ) : null}
        </div>
      )}

      <div className="ap-kv-grid">
        <div>
          <span className="tiny muted">Hành động & Kênh</span>
          <div className="strong small">
            {snap.action} ({snap.channel})
          </div>
        </div>
        <div>
          <span className="tiny muted">Tài khoản gửi / Kênh</span>
          <div className="strong small" style={{ wordBreak: 'break-all' }}>
            {snap.sender_account_id}
          </div>
        </div>
        <div>
          <span className="tiny muted">Lịch dự kiến</span>
          <div className="strong small">{snap.scheduled_at || 'Ngay sau khi duyệt'}</div>
        </div>
        <div>
          <span className="tiny muted">Tổng đích nhận</span>
          <div className="strong small">{allTargets.length} đích (đầy đủ)</div>
        </div>
      </div>

      <div>
        <div className="between wrap" style={{ gap: 6, marginBottom: 6 }}>
          <div className="ap-sec-label" style={{ marginBottom: 0 }}>
            Danh sách đích nhận ({filteredTargets.length}/{allTargets.length})
          </div>
          {allTargets.length > 10 && (
            <input
              type="text"
              className="field"
              style={{ maxWidth: 220, padding: '4px 8px', fontSize: 12 }}
              placeholder="Lọc người nhận..."
              value={targetSearch}
              onChange={(e) => setTargetSearch(e.target.value)}
            />
          )}
        </div>
        <div
          className="ap-content-box"
          style={{ maxHeight: showAllTargets ? 320 : 140, overflowY: 'auto', fontSize: 12 }}
        >
          {visibleTargets.length === 0 ? (
            <span className="muted">(Không có đích nhận khớp bộ lọc)</span>
          ) : (
            visibleTargets.map((t, idx) => (
              <div key={`${t}-${idx}`} style={{ padding: '2px 0' }}>
                {idx + 1}. {t}
              </div>
            ))
          )}
        </div>
        {filteredTargets.length > 25 && (
          <button
            type="button"
            className="btn ghost sm"
            style={{ marginTop: 4 }}
            onClick={() => setShowAllTargets((v) => !v)}
          >
            {showAllTargets
              ? 'Thu gọn danh sách'
              : `Xem đủ toàn bộ ${filteredTargets.length} đích nhận`}
          </button>
        )}
      </div>

      {snap.channel === 'email' ? (
        <div className="stack" style={{ gap: 10 }}>
          <div>
            <div className="ap-sec-label">Tiêu đề Email (Subject)</div>
            <div className="ap-content-box">{snap.email_subject || '(trống)'}</div>
          </div>
          <div>
            <div className="ap-sec-label">Nội dung Plain Text (đầy đủ)</div>
            <div className="ap-content-box">{snap.email_text || snap.content_text || '(trống)'}</div>
          </div>
          <div>
            <div className="between" style={{ marginBottom: 4 }}>
              <div className="ap-sec-label" style={{ marginBottom: 0 }}>
                Nội dung HTML Email (đầy đủ)
              </div>
              <button
                type="button"
                className="btn ghost sm"
                onClick={() => setShowHtmlSource((v) => !v)}
              >
                {showHtmlSource ? 'Ẩn mã HTML' : 'Xem mã nguồn HTML đầy đủ'}
              </button>
            </div>
            <div
              className="ap-content-box"
              style={{
                fontFamily: 'monospace',
                fontSize: 12,
                whiteSpace: 'pre-wrap',
                maxHeight: showHtmlSource ? 400 : 160,
                overflowY: 'auto',
              }}
            >
              {snap.email_html || '(trống)'}
            </div>
          </div>
        </div>
      ) : (
        <div className="stack" style={{ gap: 8 }}>
          {snap.title && (
            <div>
              <div className="ap-sec-label">Tiêu đề</div>
              <div className="ap-content-box">{snap.title}</div>
            </div>
          )}
          {snap.hashtags && snap.hashtags.length > 0 && (
            <div>
              <div className="ap-sec-label">Hashtags</div>
              <div className="ap-content-box">{snap.hashtags.join(' ')}</div>
            </div>
          )}
          <div>
            <div className="ap-sec-label">Nội dung thực thi (đầy đủ)</div>
            <div className="ap-content-box">{snap.caption || snap.content_text || '(trống)'}</div>
          </div>
        </div>
      )}

      {mediaItems.length > 0 && (
        <div>
          <div className="ap-sec-label">
            Tệp đính kèm theo đúng thứ tự ({mediaItems.length} tệp)
          </div>
          <div className="ap-content-box" style={{ fontSize: 12 }}>
            {mediaItems.map((m) => (
              <div key={`${m.order}-${m.ref}`} style={{ padding: '3px 0', wordBreak: 'break-all' }}>
                <strong>#{m.order + 1}</strong> {m.ref}
                {m.sha256 ? (
                  <span className="tiny muted" style={{ fontFamily: 'monospace', marginLeft: 6 }}>
                    [sha256: {m.sha256.slice(0, 16)}…]
                  </span>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

const DELAY_PRESETS = AUTO_APPROVE_DELAY_OPTIONS;
const PRESET_VALUES = AUTO_APPROVE_PRESET_VALUES;
const formatDelayVi = formatAutoApproveDelayVi;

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

  // Auto-approve timeout & scope settings
  const [autoEnabled, setAutoEnabled] = useState(true);
  const [autoDelayMinutes, setAutoDelayMinutes] = useState(0);
  const [autoScope, setAutoScope] = useState<AutoApproveScope>('all');
  const [customDelayMode, setCustomDelayMode] = useState(false);
  const [customDelayInput, setCustomDelayInput] = useState('30');
  const [savingAuto, setSavingAuto] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const loadData = useCallback(async () => {
    try {
      const [list, settingsRes] = await Promise.all([api.listApprovals(), api.getSettings()]);
      setApprovals(list);
      setSelectedId((prev) => {
        if (prev && list.some((a) => a.id === prev)) return prev;
        const firstPending = list.find((a) => a.status === 'pending');
        return firstPending?.id || list[0]?.id || '';
      });
      const s = settingsRes.settings;
      const enabled = s.auto_approve_all !== false;
      const delay = Math.max(0, Math.floor(Number(s.auto_approve_delay_minutes ?? 0) || 0));
      const scope: AutoApproveScope = parseAutoApproveScope(s.auto_approve_scope);
      setAutoEnabled(enabled);
      setAutoDelayMinutes(delay);
      setAutoScope(scope);
      if (!PRESET_VALUES.has(delay)) {
        setCustomDelayMode(true);
        setCustomDelayInput(String(delay));
      } else {
        setCustomDelayMode(false);
        setCustomDelayInput(String(delay || 30));
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải danh sách phê duyệt.');
    }
  }, [showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useRealtime(['approvals', 'settings'], loadData);

  const pendingList = useMemo(() => approvals.filter((a) => a.status === 'pending'), [approvals]);

  useEffect(() => {
    if (!autoEnabled || autoDelayMinutes <= 0 || pendingList.length === 0) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [autoEnabled, autoDelayMinutes, pendingList.length]);

  const saveAutoConfig = async (
    patch: {
      auto_approve_all?: boolean;
      auto_approve_delay_minutes?: number;
      auto_approve_scope?: AutoApproveScope;
    },
    successMessage: string
  ) => {
    setSavingAuto(true);
    try {
      const res = await api.updateSettings(patch);
      const s = res.settings;
      const enabled = s.auto_approve_all !== false;
      const delay = Math.max(0, Math.floor(Number(s.auto_approve_delay_minutes ?? 0) || 0));
      const scope: AutoApproveScope = parseAutoApproveScope(s.auto_approve_scope);
      setAutoEnabled(enabled);
      setAutoDelayMinutes(delay);
      setAutoScope(scope);
      showToast(successMessage);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể lưu cấu hình tự động duyệt.');
      await loadData();
    } finally {
      setSavingAuto(false);
    }
  };

  const handleToggleAuto = (next: boolean) => {
    setAutoEnabled(next);
    const msg = next
      ? autoDelayMinutes > 0
        ? `Đã bật tự động phê duyệt sau ${formatDelayVi(autoDelayMinutes)} không phản hồi.`
        : 'Đã bật tự động phê duyệt ngay.'
      : 'Đã tắt tự động phê duyệt: mọi yêu cầu sẽ chờ Giám đốc duyệt.';
    void saveAutoConfig({ auto_approve_all: next }, msg);
  };

  const handleScopeChange = (nextScope: AutoApproveScope) => {
    setAutoScope(nextScope);
    if (nextScope === 'full') {
      setAutoDelayMinutes(0);
      setCustomDelayMode(false);
      void saveAutoConfig(
        { auto_approve_all: true, auto_approve_scope: 'full', auto_approve_delay_minutes: 0 },
        'Đã bật Tự duyệt toàn bộ: công việc được giao sẽ chạy thẳng ngay, không hỏi duyệt lại lần nào nữa.'
      );
      return;
    }
    const msg =
      nextScope === 'yellow_only'
        ? 'Chỉ tự động duyệt Mức vàng; Mức đỏ luôn chờ Giám đốc duyệt.'
        : 'Áp dụng tự động duyệt cho tất cả yêu cầu (cả Mức đỏ & Mức vàng).';
    void saveAutoConfig({ auto_approve_scope: nextScope }, msg);
  };

  const handlePresetDelayChange = (val: string) => {
    if (val === 'custom') {
      setCustomDelayMode(true);
      setCustomDelayInput(String(autoDelayMinutes > 0 ? autoDelayMinutes : 45));
      return;
    }
    const mins = Math.max(0, Math.min(10080, Number(val) || 0));
    setCustomDelayMode(false);
    setAutoDelayMinutes(mins);
    const msg =
      mins > 0
        ? `Đã cài tự động duyệt sau ${formatDelayVi(mins)} nếu Giám đốc chưa trả lời.`
        : 'Đã cài chế độ tự động duyệt ngay (0 phút).';
    void saveAutoConfig({ auto_approve_delay_minutes: mins }, msg);
  };

  const handleSaveCustomDelay = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = Math.floor(Number(customDelayInput));
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 10080) {
      showToast('Thời gian chờ phải từ 0 đến 10.080 phút (tối đa 7 ngày).');
      return;
    }
    setAutoDelayMinutes(parsed);
    if (PRESET_VALUES.has(parsed)) {
      setCustomDelayMode(false);
    }
    const msg =
      parsed > 0
        ? `Đã cài tự động duyệt sau ${formatDelayVi(parsed)} nếu Giám đốc chưa trả lời.`
        : 'Đã cài chế độ tự động duyệt ngay (0 phút).';
    void saveAutoConfig({ auto_approve_delay_minutes: parsed }, msg);
  };

  const getAutoBadge = (item: Approval) =>
    getAutoApproveBadge({
      status: item.status,
      level: item.level,
      enabled: autoEnabled,
      delayMinutes: autoDelayMinutes,
      scope: autoScope,
      createdAt: item.created_at,
      nowMs,
    });

  useEffect(() => {
    if (!autoEnabled || pendingList.length === 0) return;
    const hasOverdue = pendingList.some((a) => {
      if (autoScope === 'yellow_only' && a.level === 'red') return false;
      const delayMs = autoDelayMinutes > 0 ? autoDelayMinutes * 60_000 : 3_000;
      return Date.now() - new Date(a.created_at).getTime() >= delayMs;
    });
    if (!hasOverdue) return;
    const timer = window.setInterval(() => {
      void loadData();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [autoEnabled, autoDelayMinutes, autoScope, pendingList, loadData, nowMs]);

  const autoSummaryText = useMemo(() => {
    if (!autoEnabled) {
      return 'Đang tắt: Mọi yêu cầu đều chờ Giám đốc duyệt thủ công.';
    }
    if (autoScope === 'full') {
      return 'Đang bật Tự duyệt toàn bộ: Mọi kế hoạch, phiếu mức đỏ & chiến dịch được duyệt thẳng ngay khi giao — không hiển thị thông báo chờ duyệt lại.';
    }
    const scopeText =
      autoScope === 'yellow_only'
        ? 'Yêu cầu Mức vàng'
        : 'Mọi yêu cầu (cả Mức đỏ & Mức vàng)';
    const redNote = autoScope === 'yellow_only' ? ' Mức đỏ luôn chờ anh duyệt.' : '';
    if (autoDelayMinutes <= 0) {
      return `Đang bật: ${scopeText} được tự động duyệt ngay sau vài giây.${redNote}`;
    }
    return `Đang bật: ${scopeText} gửi tới quá ${formatDelayVi(autoDelayMinutes)} mà anh chưa phản hồi sẽ tự động duyệt.${redNote}`;
  }, [autoEnabled, autoDelayMinutes, autoScope]);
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
    <div className="ap-page m-bleed">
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

      {/* Auto-approve on no-response configuration bar */}
      <section className={`ap-auto-panel ${autoEnabled ? 'is-on' : ''}`} aria-label="Cấu hình phê duyệt tự động">
        <div className="ap-auto-main">
          <div className="ap-auto-title-row">
            <label className="ap-auto-toggle">
              <input
                className="switch"
                type="checkbox"
                aria-label="Bật tắt phê duyệt tự động khi không phản hồi"
                checked={autoEnabled}
                disabled={savingAuto}
                onChange={(e) => handleToggleAuto(e.target.checked)}
              />
              <ShieldCheck style={{ width: 16, height: 16, color: autoEnabled ? 'var(--brand, #2563eb)' : 'var(--muted)' }} />
              <span className="strong small pd-label-pc">Phê duyệt tự động khi Giám đốc không phản hồi</span>
              <span className="strong small pd-label-mb">Tự động duyệt</span>
            </label>
            <span className={`badge ${autoEnabled ? 'green' : 'neutral'}`}>
              {autoEnabled
                ? autoScope === 'full'
                  ? 'Tự duyệt toàn bộ'
                  : autoDelayMinutes > 0
                  ? `Sau ${formatDelayVi(autoDelayMinutes)}`
                  : 'Duyệt ngay'
                : 'Đang tắt'}
            </span>
          </div>
          <p className="tiny muted ap-auto-desc">{autoSummaryText}</p>
        </div>

        {autoEnabled && (
          <div className="ap-auto-controls">
            <label className="ap-auto-field">
              <span className="tiny muted">Phạm vi</span>
              <select
                className="tasks-select"
                aria-label="Phạm vi phê duyệt tự động"
                value={autoScope}
                disabled={savingAuto}
                onChange={(e) => handleScopeChange(e.target.value as AutoApproveScope)}
              >
                <option value="full">Tự duyệt toàn bộ (Không hỏi lại)</option>
                <option value="all">Tất cả (Đỏ &amp; Vàng)</option>
                <option value="yellow_only">Chỉ Mức vàng</option>
              </select>
            </label>

            {autoScope !== 'full' && (
              <label className="ap-auto-field">
                <span className="tiny muted">Tự duyệt sau</span>
                <select
                  className="tasks-select"
                  aria-label="Thời gian chờ trước khi tự động duyệt"
                  value={customDelayMode ? 'custom' : String(autoDelayMinutes)}
                  disabled={savingAuto}
                  onChange={(e) => handlePresetDelayChange(e.target.value)}
                >
                  {DELAY_PRESETS.map((p) => (
                    <option key={p.value} value={String(p.value)}>
                      {p.label}
                    </option>
                  ))}
                  <option value="custom">Tùy chỉnh (phút)...</option>
                </select>
              </label>
            )}

            {autoScope !== 'full' && customDelayMode && (
              <form className="ap-auto-custom" onSubmit={handleSaveCustomDelay}>
                <input
                  type="number"
                  className="field ap-auto-num"
                  min={0}
                  max={10080}
                  step={1}
                  aria-label="Số phút chờ tùy chỉnh"
                  value={customDelayInput}
                  disabled={savingAuto}
                  onChange={(e) => setCustomDelayInput(e.target.value)}
                />
                <span className="tiny muted">phút</span>
                <button type="submit" className="btn primary sm" disabled={savingAuto}>
                  Lưu
                </button>
              </form>
            )}
          </div>
        )}
      </section>

      {/* Unified Filter Bar */}
      <div className="tasks-toolbar ap-toolbar">
        <div className="tasks-view-switch ap-status-switch" role="tablist" aria-label="Lọc trạng thái phê duyệt">
          {(
            [
              { key: 'pending', label: `Chờ duyệt (${pendingList.length})`, short: 'Chờ', count: pendingList.length },
              { key: 'approved', label: 'Đã duyệt', short: 'Duyệt' },
              { key: 'changes_requested', label: 'Cần sửa', short: 'Sửa' },
              { key: 'rejected', label: 'Từ chối', short: 'Từ chối' },
              { key: 'all', label: `Tất cả (${approvals.length})`, short: 'Tất cả', count: approvals.length },
            ] as Array<{ key: 'pending' | 'approved' | 'changes_requested' | 'rejected' | 'all'; label: string; short: string; count?: number }>
          ).map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={filterStatus === item.key}
              className={`tasks-view-btn ${filterStatus === item.key ? 'active' : ''}`}
              onClick={() => setFilterStatus(item.key)}
            >
              <span className="pd-label-pc">{item.label}</span>
              <span className="ap-tab-mb">
                {typeof item.count === 'number' ? (
                  <>
                    <b>{item.count}</b>
                    <span>{item.short}</span>
                  </>
                ) : (
                  <span className="ap-tab-mb-only">{item.short}</span>
                )}
              </span>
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
              const autoBadge = getAutoBadge(item);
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
                    {autoBadge ? (
                      <span className={`ap-auto-chip is-${autoBadge.kind}`}>
                        {autoBadge.kind === 'locked' ? (
                          <Lock style={{ width: 10, height: 10 }} />
                        ) : autoBadge.kind === 'instant' ? (
                          <Zap style={{ width: 10, height: 10 }} />
                        ) : (
                          <Clock style={{ width: 10, height: 10 }} />
                        )}
                        {autoBadge.text}
                      </span>
                    ) : (
                      filterStatus === 'all' && (
                        <span className={`badge ${stMeta.badge}`} style={{ fontSize: 10 }}>
                          {stMeta.label}
                        </span>
                      )
                    )}
                  </div>
                </button>
              );
            })
          )}
        </aside>

        {/* RIGHT: Spacious Decision Canvas */}
        <section className={`ap-detail-card ${!active ? 'is-empty' : ''}`}>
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
                    {(() => {
                      const detailBadge = getAutoBadge(active);
                      if (!detailBadge) return null;
                      return (
                        <span className={`ap-auto-chip is-${detailBadge.kind}`}>
                          {detailBadge.kind === 'locked' ? (
                            <Lock style={{ width: 11, height: 11 }} />
                          ) : detailBadge.kind === 'instant' ? (
                            <Zap style={{ width: 11, height: 11 }} />
                          ) : (
                            <Clock style={{ width: 11, height: 11 }} />
                          )}
                          {detailBadge.text}
                        </span>
                      );
                    })()}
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
                {active.execution_snapshot?.snapshot && (
                  <ExecutionSnapshotPreview record={active.execution_snapshot} />
                )}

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
