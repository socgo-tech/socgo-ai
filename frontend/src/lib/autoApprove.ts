import type { ApprovalLevel, ApprovalStatus } from '@/types';

export type AutoApproveScope = 'all' | 'yellow_only' | 'full';

export function parseAutoApproveScope(scope?: string | null): AutoApproveScope {
  if (scope === 'yellow_only') return 'yellow_only';
  if (scope === 'full') return 'full';
  return 'all';
}

export function encodeComposerAutoValue(scope: AutoApproveScope, delayMinutes: number): string {
  if (scope === 'full') return 'full';
  return String(delayMinutes);
}

export const AUTO_APPROVE_DELAY_OPTIONS: { value: number; shortLabel: string; label: string }[] = [
  { value: 0, shortLabel: 'Ngay', label: 'Duyệt ngay (0 phút)' },
  { value: 5, shortLabel: 'Sau 5p', label: 'Sau 5 phút' },
  { value: 15, shortLabel: 'Sau 15p', label: 'Sau 15 phút' },
  { value: 30, shortLabel: 'Sau 30p', label: 'Sau 30 phút' },
  { value: 60, shortLabel: 'Sau 1g', label: 'Sau 1 giờ' },
  { value: 180, shortLabel: 'Sau 3g', label: 'Sau 3 giờ' },
  { value: 360, shortLabel: 'Sau 6g', label: 'Sau 6 giờ' },
  { value: 720, shortLabel: 'Sau 12g', label: 'Sau 12 giờ' },
  { value: 1440, shortLabel: 'Sau 24g', label: 'Sau 24 giờ' },
];

export const AUTO_APPROVE_PRESET_VALUES = new Set(AUTO_APPROVE_DELAY_OPTIONS.map((p) => p.value));

export function formatAutoApproveDelayVi(minutes: number): string {
  if (minutes <= 0) return 'ngay lập tức';
  if (minutes < 60) return `${minutes} phút`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m > 0 ? `${h} giờ ${m} phút` : `${h} giờ`;
}

export function formatAutoApproveCountdownVi(remainingMs: number): string {
  if (remainingMs <= 0) return 'Đang tự duyệt...';
  const totalSec = Math.ceil(remainingMs / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) return `Tự duyệt sau ${hours}g ${mins}p`;
  if (mins > 0) return `Tự duyệt sau ${mins}p ${secs < 10 ? `0${secs}` : secs}s`;
  return `Tự duyệt sau ${secs}s`;
}

export interface AutoApproveBadgeInfo {
  text: string;
  kind: 'countdown' | 'instant' | 'locked' | 'paused';
  remainingMs: number | null;
  title?: string;
}

export function getAutoApproveBadge(params: {
  status: ApprovalStatus;
  level: ApprovalLevel;
  enabled: boolean;
  delayMinutes: number;
  scope: AutoApproveScope;
  createdAt?: string | null;
  nowMs: number;
  showWhenDisabled?: boolean;
}): AutoApproveBadgeInfo | null {
  if (params.status !== 'pending') return null;
  if (!params.enabled) {
    return params.showWhenDisabled
      ? {
          text: 'Tự duyệt đang tắt',
          kind: 'paused',
          remainingMs: null,
          title: 'Chế độ tự động duyệt đang tắt — cần anh bấm duyệt thủ công.',
        }
      : null;
  }
  if (params.scope === 'full') {
    return {
      text: 'Tự duyệt toàn bộ',
      kind: 'instant',
      remainingMs: 0,
      title: 'Chế độ Tự duyệt toàn bộ đang bật — hệ thống tự phê duyệt ngay, không hỏi lại.',
    };
  }
  if (params.scope === 'yellow_only' && params.level === 'red') {
    return {
      text: 'Luôn chờ duyệt (Mức đỏ)',
      kind: 'locked',
      remainingMs: null,
      title: 'Phạm vi tự duyệt hiện chỉ áp dụng Mức vàng; Mức đỏ luôn chờ Giám đốc duyệt.',
    };
  }
  if (params.delayMinutes <= 0) {
    return {
      text: 'Sắp tự duyệt',
      kind: 'instant',
      remainingMs: 0,
      title: 'Hệ thống sẽ tự động duyệt trong vài giây tới.',
    };
  }
  const createdMs = params.createdAt ? new Date(params.createdAt).getTime() : NaN;
  if (!Number.isFinite(createdMs)) {
    return {
      text: `Tự duyệt sau ${formatAutoApproveDelayVi(params.delayMinutes)}`,
      kind: 'countdown',
      remainingMs: params.delayMinutes * 60_000,
    };
  }
  const remainingMs = createdMs + params.delayMinutes * 60_000 - params.nowMs;
  return {
    text: formatAutoApproveCountdownVi(remainingMs),
    kind: 'countdown',
    remainingMs,
    title: `Tự động duyệt sau ${formatAutoApproveDelayVi(params.delayMinutes)} nếu Giám đốc chưa phản hồi.`,
  };
}
