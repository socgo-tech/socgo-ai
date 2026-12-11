import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowUpRight,
  BellRing,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Lock,
  Volume2,
  X,
  Zap,
} from 'lucide-react';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { api } from '@/lib/api';
import { getAutoApproveBadge, type AutoApproveScope } from '@/lib/autoApprove';
import { bindAudioUnlock, playApprovalBell } from '@/lib/sound';
import { formatDateVi } from '@/lib/utils';
import type { Approval } from '@/types';

interface ApprovalPopupModalProps {
  pendingApprovals: Approval[];
  autoEnabled: boolean;
  autoDelayMinutes: number;
  autoScope: AutoApproveScope;
  reopenSignal?: number;
  onUpdated: () => void;
}

const REJECT_PRESETS = ['Chưa đúng yêu cầu', 'Cần chỉnh sửa lại nội dung', 'Tạm dừng chưa triển khai'];

export function ApprovalPopupModal({
  pendingApprovals,
  autoEnabled,
  autoDelayMinutes,
  autoScope,
  reopenSignal = 0,
  onUpdated,
}: ApprovalPopupModalProps) {
  const { showToast } = useToast();
  const { notifyLocal } = useRealtime();

  const [dismissedIds, setDismissedIds] = useState<Set<string>>(() => new Set());
  const [activeIndex, setActiveIndex] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [rejectMode, setRejectMode] = useState(false);
  const [rejectNote, setRejectNote] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const chimedIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    bindAudioUnlock();
  }, []);

  // Nếu người dùng bấm mở lại từ chuông thông báo, xóa danh sách đã ẩn tạm
  useEffect(() => {
    if (reopenSignal > 0) {
      setDismissedIds(new Set());
      setActiveIndex(0);
      setRejectMode(false);
      setRejectNote('');
    }
  }, [reopenSignal]);

  // Chế độ Tự duyệt toàn bộ đang bật -> không hiển thị popup
  const isFullAuto = autoEnabled && autoScope === 'full';

  const visibleApprovals = useMemo(() => {
    if (isFullAuto) return [];
    return pendingApprovals.filter((a) => !dismissedIds.has(a.id));
  }, [pendingApprovals, dismissedIds, isFullAuto]);

  // Phát chuông khi có yêu cầu duyệt mới xuất hiện
  useEffect(() => {
    if (visibleApprovals.length === 0) return;
    let hasBrandNew = false;
    for (const item of visibleApprovals) {
      if (!chimedIdsRef.current.has(item.id)) {
        chimedIdsRef.current.add(item.id);
        hasBrandNew = true;
      }
    }
    if (hasBrandNew) {
      playApprovalBell();
    }
  }, [visibleApprovals]);

  // Dọn ID đã xử lý khỏi dismissedIds
  useEffect(() => {
    const liveIds = new Set(pendingApprovals.map((a) => a.id));
    setDismissedIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (liveIds.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [pendingApprovals]);

  // Đếm ngược realtime trên popup
  useEffect(() => {
    if (visibleApprovals.length === 0 || !autoEnabled || autoDelayMinutes <= 0) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [visibleApprovals.length, autoEnabled, autoDelayMinutes]);

  const safeIdx = Math.min(activeIndex, Math.max(0, visibleApprovals.length - 1));
  const current = visibleApprovals[safeIdx] || null;
  const open = Boolean(current);

  useEffect(() => {
    setRejectMode(false);
    setRejectNote('');
  }, [current?.id]);

  const handleDeferAll = () => {
    setDismissedIds((prev) => {
      const next = new Set(prev);
      for (const a of visibleApprovals) next.add(a.id);
      return next;
    });
    setRejectMode(false);
    setRejectNote('');
  };

  const handleApproveSingle = async () => {
    if (!current || submitting) return;
    setSubmitting(true);
    try {
      await api.decideApproval(current.id, 'approved', 'Giám đốc duyệt trực tiếp trên thông báo.');
      showToast(`Đã duyệt: ${current.title}`);
      notifyLocal('approvals');
      notifyLocal('tasks');
      notifyLocal('ceo_messages');
      onUpdated();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể phê duyệt.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAutoApproveFull = async () => {
    if (!current || submitting) return;
    setSubmitting(true);
    try {
      // Bật Tự duyệt toàn bộ TRƯỚC khi duyệt để mọi phiếu đỏ/chiến dịch sinh ra sau đó chạy thẳng không hỏi lại
      await api.updateSettings({
        auto_approve_all: true,
        auto_approve_scope: 'full',
        auto_approve_delay_minutes: 0,
      });
      await api.decideApproval(
        current.id,
        'approved',
        'Giám đốc chọn Auto duyệt (bật Tự duyệt toàn bộ — không hỏi duyệt lại).'
      );
      showToast('Đã duyệt & bật Tự duyệt toàn bộ — công việc sẽ tự chạy xuyên suốt, không cần duyệt lại.');
      notifyLocal('settings');
      notifyLocal('approvals');
      notifyLocal('tasks');
      notifyLocal('ceo_messages');
      onUpdated();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể kích hoạt Auto duyệt.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmReject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!current || submitting) return;
    const reason = rejectNote.trim();
    if (!reason) {
      showToast('Vui lòng nhập lý do từ chối.');
      return;
    }
    setSubmitting(true);
    try {
      await api.decideApproval(current.id, 'rejected', reason);
      showToast(`Đã từ chối: ${current.title}`);
      setRejectMode(false);
      setRejectNote('');
      notifyLocal('approvals');
      notifyLocal('tasks');
      notifyLocal('ceo_messages');
      onUpdated();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể từ chối yêu cầu.');
    } finally {
      setSubmitting(false);
    }
  };

  if (!current) return null;

  const badge = getAutoApproveBadge({
    status: current.status,
    level: current.level,
    enabled: autoEnabled,
    delayMinutes: autoDelayMinutes,
    scope: autoScope,
    createdAt: current.created_at,
    nowMs,
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) handleDeferAll();
      }}
    >
      <DialogContent
        className="ap-popup-modal"
        title="Có việc cần Giám đốc phê duyệt"
        description={
          visibleApprovals.length > 1
            ? `Đang có ${visibleApprovals.length} yêu cầu chờ xử lý · Chọn Duyệt, Auto duyệt hoặc Từ chối.`
            : 'Chọn Duyệt, Auto duyệt (không hỏi lại các bước sau) hoặc Từ chối.'
        }
      >
        <div className="ap-pop-top">
          <div className="row wrap" style={{ gap: 8 }}>
            <span className="ap-pop-bell-badge" title="Thông báo phê duyệt mới">
              <BellRing style={{ width: 14, height: 14 }} />
            </span>
            <span className={`badge ${current.level === 'red' ? 'red' : 'amber'}`}>
              {current.level === 'red' ? 'Mức đỏ · Thực thi' : 'Mức vàng · Lưu ý'}
            </span>
            {current.project?.name && <span className="badge neutral">{current.project.name}</span>}
            {badge && (
              <span className={`ap-auto-chip is-${badge.kind}`} title={badge.title}>
                {badge.kind === 'locked' ? (
                  <Lock style={{ width: 11, height: 11 }} />
                ) : badge.kind === 'instant' ? (
                  <Zap style={{ width: 11, height: 11 }} />
                ) : (
                  <Clock style={{ width: 11, height: 11 }} />
                )}
                {badge.text}
              </span>
            )}
          </div>

          <div className="row" style={{ gap: 6 }}>
            <button
              type="button"
              className="v2-icon-btn"
              title="Phát lại chuông báo"
              aria-label="Phát lại chuông báo"
              onClick={() => playApprovalBell(true)}
            >
              <Volume2 style={{ width: 15, height: 15 }} />
            </button>
            {visibleApprovals.length > 1 && (
              <div className="ap-pop-pager">
                <button
                  type="button"
                  className="v2-icon-btn"
                  aria-label="Việc trước"
                  disabled={safeIdx <= 0}
                  onClick={() => setActiveIndex((i) => Math.max(0, i - 1))}
                >
                  <ChevronLeft style={{ width: 15, height: 15 }} />
                </button>
                <span className="tiny strong" style={{ padding: '0 4px', fontVariantNumeric: 'tabular-nums' }}>
                  {safeIdx + 1}/{visibleApprovals.length}
                </span>
                <button
                  type="button"
                  className="v2-icon-btn"
                  aria-label="Việc tiếp theo"
                  disabled={safeIdx >= visibleApprovals.length - 1}
                  onClick={() => setActiveIndex((i) => Math.min(visibleApprovals.length - 1, i + 1))}
                >
                  <ChevronRight style={{ width: 15, height: 15 }} />
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="ap-pop-card">
          <div className="between" style={{ gap: 10, marginBottom: 6 }}>
            <h3 className="ap-pop-title">{current.title}</h3>
            <span className="tiny muted" style={{ whiteSpace: 'nowrap' }}>
              {formatDateVi(current.created_at)}
            </span>
          </div>
          <div className="ap-pop-content">{current.content || 'Không có mô tả bổ sung.'}</div>
        </div>

        {rejectMode && (
          <form className="ap-pop-reject-box" onSubmit={handleConfirmReject}>
            <div className="row wrap" style={{ gap: 6, marginBottom: 8 }}>
              {REJECT_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className="ap-pop-chip-btn"
                  onClick={() => setRejectNote(preset)}
                >
                  {preset}
                </button>
              ))}
            </div>
            <div className="row" style={{ gap: 8 }}>
              <input
                type="text"
                className="field"
                autoFocus
                placeholder="Nhập lý do từ chối..."
                value={rejectNote}
                disabled={submitting}
                onChange={(e) => setRejectNote(e.target.value)}
              />
              <button type="submit" className="btn danger sm" disabled={submitting || !rejectNote.trim()}>
                Xác nhận
              </button>
              <button
                type="button"
                className="btn ghost sm"
                disabled={submitting}
                onClick={() => setRejectMode(false)}
              >
                Hủy
              </button>
            </div>
          </form>
        )}

        <div className="ap-pop-actions">
          <Link to="/approvals" className="zo-text-link" onClick={handleDeferAll}>
            Mở Phê duyệt
            <ArrowUpRight style={{ width: 14, height: 14 }} />
          </Link>

          <div className="row wrap" style={{ gap: 8 }}>
            <button
              type="button"
              className="btn ap-pop-reject-btn"
              disabled={submitting}
              onClick={() => setRejectMode((v) => !v)}
            >
              <X style={{ width: 15, height: 15 }} />
              Từ chối
            </button>
            <button
              type="button"
              className="btn ap-pop-auto-btn"
              disabled={submitting}
              title="Duyệt ngay việc này và bật Tự duyệt toàn bộ để không hiện yêu cầu duyệt lại lần nào nữa"
              onClick={() => void handleAutoApproveFull()}
            >
              <Zap style={{ width: 15, height: 15 }} />
              Auto duyệt
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={submitting}
              onClick={() => void handleApproveSingle()}
            >
              <Check style={{ width: 15, height: 15 }} />
              Duyệt
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
