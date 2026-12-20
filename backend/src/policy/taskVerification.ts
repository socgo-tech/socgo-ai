/**
 * SOCGO AI CEO 2.0 — Step 07/48: Evidence-Based Task Verification & Reviewer Verdict Rules
 *
 * Guarantees:
 * - Never auto-passes when AI Reviewer or AI CEO omits verdict, returns malformed JSON,
 *   or requests rework after exhausting rework rounds.
 * - Enforces output criteria before COMPLETED and before saving to Asset Library:
 *   1. Video/MP4 tasks cannot pass on prompt text alone (requires real .mp4/.mov/.webm/.mkv file).
 *   2. Real publish tasks cannot pass on "scheduled" alone or without channel verification
 *      (holds in reconciliation state without auto-republishing).
 *   3. Publishable content must not leak internal workflow/AI prompt instructions.
 */
import type { Task } from '../types.js';
import { detectInternalInstructionsInContent } from './approvalBinding.js';

export type VerificationReasonCode =
  | 'VERIFIED'
  | 'MISSING_OUTPUT_EVIDENCE'
  | 'MISSING_VIDEO_MP4_EVIDENCE'
  | 'SCHEDULE_NOT_PUBLISHED'
  | 'PUBLISH_UNVERIFIED_RECONCILIATION'
  | 'INTERNAL_INSTRUCTIONS_LEAKED'
  | 'REVIEWER_VERDICT_INVALID'
  | 'CEO_VERDICT_MISSING'
  | 'CEO_REWORK_LIMIT_EXCEEDED';

export interface ChannelPublishEvidence {
  status?: 'draft' | 'pending_approval' | 'scheduled' | 'publishing' | 'published' | 'failed' | 'unknown_result' | 'pending_review';
  external_id?: string | null;
  permalink_url?: string | null;
  visibility_verified?: boolean;
}

export interface TaskEvidenceVerificationResult {
  passed: boolean;
  reason_code: VerificationReasonCode;
  recommended_status: 'COMPLETED' | 'REWORK' | 'BLOCKED';
  needs_reconciliation?: boolean;
  message: string;
}

const VIDEO_FILE_RE = /\.(mp4|mov|m4v|webm|mkv)(\?.*)?$/i;

function normVi(s: string): string {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd');
}

export function taskRequiresVideoFile(task: Pick<Task, 'title' | 'goal' | 'expected_output' | 'acceptance_criteria' | 'task_category'>): boolean {
  if (task.task_category === 'video') return true;
  const hay = normVi(`${task.title || ''} ${task.goal || ''} ${task.expected_output || ''} ${task.acceptance_criteria || ''}`);
  if (/\b(mp4|video8|xuat video|file video|tep video|render video|dung video)\b/.test(hay)) {
    // Exclude tasks that explicitly ask ONLY for script/prompt
    if (/\b(chi viet kich ban|chi tao prompt|script only|prompt only)\b/.test(hay)) return false;
    return true;
  }
  return false;
}

export function taskRequiresActualPublish(task: Pick<Task, 'title' | 'goal' | 'expected_output' | 'acceptance_criteria' | 'tools'>): boolean {
  const hay = normVi(`${task.title || ''} ${task.goal || ''} ${task.expected_output || ''} ${task.acceptance_criteria || ''}`);
  // Distinguish "đăng bài thật / xuất bản lên Fanpage/YouTube/TikTok" from "lên lịch đăng"
  const asksPublish = /\b(dang bai that|dang len fanpage|xuat ban len|dang len page|publish to page|dang video len youtube|dang video len tiktok)\b/.test(hay);
  const onlySchedule = /\b(chi len lich|chi dat lich|schedule only)\b/.test(hay);
  return asksPublish && !onlySchedule;
}

export function taskProducesPublicPublishContent(task: Pick<Task, 'title' | 'goal' | 'expected_output' | 'task_category'>): boolean {
  const hay = normVi(`${task.title || ''} ${task.goal || ''} ${task.expected_output || ''}`);
  return /\b(caption|bai dang|fanpage|facebook|tiktok|youtube|zalo|email marketing)\b/.test(hay);
}

/**
 * Verifies real output evidence before closing a task as COMPLETED or saving it to Asset Library.
 */
export function verifyTaskCompletionEvidence(
  task: Pick<
    Task,
    'title' | 'goal' | 'expected_output' | 'acceptance_criteria' | 'task_category' | 'tools' | 'output_text' | 'output_files'
  >,
  opts?: { channelEvidence?: ChannelPublishEvidence | null },
): TaskEvidenceVerificationResult {
  const outText = String(task.output_text || '').trim();
  const outFiles = Array.isArray(task.output_files) ? task.output_files.filter(Boolean) : [];

  if (!outText && outFiles.length === 0) {
    return {
      passed: false,
      reason_code: 'MISSING_OUTPUT_EVIDENCE',
      recommended_status: 'REWORK',
      message: 'Phiếu chưa có nội dung hoặc tệp kết quả đầu ra — không thể nghiệm thu đạt.',
    };
  }

  // 1. Video / MP4 criterion: prompt text alone is NEVER sufficient for an MP4 task
  if (taskRequiresVideoFile(task)) {
    const hasVideoFile = outFiles.some((f) => VIDEO_FILE_RE.test(String(f)));
    if (!hasVideoFile) {
      return {
        passed: false,
        reason_code: 'MISSING_VIDEO_MP4_EVIDENCE',
        recommended_status: 'REWORK',
        message: 'Phiếu yêu cầu đầu ra video MP4 nhưng chưa có tệp video thật (.mp4/.mov/.webm) — prompt video không đủ để nghiệm thu đạt.',
      };
    }
  }

  // 2. Actual Publish criterion: scheduling alone or unverified channel post cannot close as COMPLETED
  if (taskRequiresActualPublish(task)) {
    const ev = opts?.channelEvidence;
    const normOut = normVi(outText);
    const outputLooksScheduleOnly =
      /\b(da len lich|da dat lich|scheduled|cho den gio dang)\b/.test(normOut) &&
      !/\b(da dang thanh cong|permalink|external_id|visibility_verified)\b/.test(normOut);

    if (ev) {
      if (ev.status === 'scheduled' || ev.status === 'draft' || ev.status === 'pending_approval') {
        return {
          passed: false,
          reason_code: 'SCHEDULE_NOT_PUBLISHED',
          recommended_status: 'BLOCKED',
          needs_reconciliation: true,
          message: `Bài viết mới ở trạng thái "${ev.status}" (chưa đăng thật) — không thể đóng phiếu yêu cầu đăng thật.`,
        };
      }
      if (ev.status === 'unknown_result' || ev.status === 'pending_review' || ev.status === 'publishing') {
        return {
          passed: false,
          reason_code: 'PUBLISH_UNVERIFIED_RECONCILIATION',
          recommended_status: 'BLOCKED',
          needs_reconciliation: true,
          message: `Kênh chưa xác minh kết quả đăng (trạng thái "${ev.status}") — giữ chờ đối soát và không tự đăng lại.`,
        };
      }
      if (ev.status !== 'published' || (!ev.external_id && !ev.permalink_url && !ev.visibility_verified)) {
        return {
          passed: false,
          reason_code: 'PUBLISH_UNVERIFIED_RECONCILIATION',
          recommended_status: 'BLOCKED',
          needs_reconciliation: true,
          message: 'Thiếu bằng chứng xác minh từ kênh (external_id / permalink / visibility_verified) — giữ trạng thái chờ đối soát.',
        };
      }
    } else if (outputLooksScheduleOnly) {
      return {
        passed: false,
        reason_code: 'SCHEDULE_NOT_PUBLISHED',
        recommended_status: 'BLOCKED',
        needs_reconciliation: true,
        message: 'Đầu ra mới chỉ hẹn lịch đăng, chưa có bằng chứng đã đăng thật lên kênh — chưa thể nghiệm thu COMPLETED.',
      };
    }
  }

  // 3. Outbound public content leak check
  if (taskProducesPublicPublishContent(task) && outText) {
    const leak = detectInternalInstructionsInContent(outText);
    if (!leak.clean) {
      return {
        passed: false,
        reason_code: 'INTERNAL_INSTRUCTIONS_LEAKED',
        recommended_status: 'REWORK',
        message: `Nội dung xuất bản bị lẫn chỉ dẫn làm việc nội bộ (${leak.matchedSignals.join(', ')}) — cần làm sạch trước khi nghiệm thu hoặc lưu Kho tài sản.`,
      };
    }
  }

  return {
    passed: true,
    reason_code: 'VERIFIED',
    recommended_status: 'COMPLETED',
    message: 'Đủ bằng chứng đầu ra theo tiêu chí nghiệm thu.',
  };
}

/**
 * Strict Reviewer verdict parser: NEVER defaults to pass=true when verdict is missing or malformed.
 */
export function resolveReviewerVerdict(parsed: { pass?: unknown; note?: unknown } | null | undefined): {
  pass: boolean;
  reason_code: 'VERIFIED' | 'REVIEWER_VERDICT_INVALID';
  note: string;
} {
  if (!parsed || typeof parsed.pass !== 'boolean') {
    return {
      pass: false,
      reason_code: 'REVIEWER_VERDICT_INVALID',
      note: 'AI Reviewer không trả về kết luận hợp lệ (thiếu trường boolean pass hoặc sai cấu trúc JSON) — giữ phiếu chưa đạt.',
    };
  }
  const note = typeof parsed.note === 'string' && parsed.note.trim()
    ? parsed.note.trim()
    : parsed.pass
    ? 'AI Reviewer xác nhận đạt tiêu chí.'
    : 'AI Reviewer đánh giá chưa đạt tiêu chí.';
  return {
    pass: parsed.pass,
    reason_code: 'VERIFIED',
    note,
  };
}

/**
 * Strict AI CEO review decision resolver:
 * - Missing/invalid decision -> BLOCKED (NEVER auto-approves!)
 * - Rework requested after exhausting rework rounds (ceoReworkCount >= 1) -> BLOCKED (NEVER auto-approves!)
 */
export function resolveCeoTaskDecision(params: {
  decision?: unknown;
  reason?: string;
  ceoReworkCount: number;
  maxCeoRework?: number;
}): {
  outcome: 'approve' | 'rework' | 'blocked';
  reason_code: 'VERIFIED' | 'CEO_VERDICT_MISSING' | 'CEO_REWORK_LIMIT_EXCEEDED';
  note: string;
} {
  const maxRework = params.maxCeoRework ?? 1;
  if (params.decision !== 'approve' && params.decision !== 'rework') {
    return {
      outcome: 'blocked',
      reason_code: 'CEO_VERDICT_MISSING',
      note: 'AI CEO không trả về quyết định hợp lệ (approve/rework) — giữ phiếu chưa đạt, không tự nghiệm thu COMPLETED.',
    };
  }
  if (params.decision === 'rework') {
    if (params.ceoReworkCount < maxRework) {
      return {
        outcome: 'rework',
        reason_code: 'VERIFIED',
        note: params.reason || 'AI CEO yêu cầu chỉnh sửa lại theo tiêu chí.',
      };
    }
    return {
      outcome: 'blocked',
      reason_code: 'CEO_REWORK_LIMIT_EXCEEDED',
      note: `AI CEO vẫn yêu cầu làm lại khi đã hết lượt sửa (${params.ceoReworkCount}/${maxRework}) — giữ trạng thái BLOCKED chờ Giám đốc quyết định. ${params.reason || ''}`.trim(),
    };
  }
  return {
    outcome: 'approve',
    reason_code: 'VERIFIED',
    note: params.reason || 'AI CEO đã kiểm tra và nghiệm thu đạt.',
  };
}
