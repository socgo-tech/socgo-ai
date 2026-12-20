/**
 * SOCGO AI CEO 2.0 — Step 07.1/48 (F03 & F04):
 * Evidence-Based Real Publish Verification, Real Video/MP4 Binary Inspection & Verdict Integrity
 *
 * Guarantees:
 * - F03: Real publish tasks NEVER pass when channelEvidence is null/missing (rejects AI self-report text
 *   like "Đã đăng thành công"), reject simulated IDs (sim_*), verify ALL required targets (not just first),
 *   enforce channel-specific proofs (Facebook visibility_verified + permalink; YouTube/TikTok non-sim ID + URL;
 *   Browser done + result_url/screenshot_url), and fail closed (BLOCKED + reconciliation) on DB error or unknown status.
 * - F04: Video/MP4 tasks inspect real files inside allowed uploadsDir: file exists, size > 0, valid container
 *   magic bytes (ISO BMFF `ftyp` for MP4; EBML for WebM/MKV when MP4 is not strictly required); rejects missing,
 *   0-byte, renamed text files, fake URLs, and path traversal.
 * - Verdict integrity: Reviewer and AI CEO verdicts MUST come from a succeeded, non-timed-out run bound to the
 *   current output version. Timeout, CLI error, missing/malformed verdict, or exhausted rework NEVER auto-pass.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import type { Task } from '../types.js';
import { detectInternalInstructionsInContent } from './approvalBinding.js';

export type VerificationReasonCode =
  | 'VERIFIED'
  | 'MISSING_OUTPUT_EVIDENCE'
  | 'MISSING_VIDEO_MP4_EVIDENCE'
  | 'INVALID_VIDEO_MP4_FILE'
  | 'SCHEDULE_NOT_PUBLISHED'
  | 'PUBLISH_UNVERIFIED_RECONCILIATION'
  | 'SIMULATED_NOT_REAL_PUBLISH'
  | 'EVIDENCE_LOOKUP_ERROR'
  | 'INTERNAL_INSTRUCTIONS_LEAKED'
  | 'REVIEWER_VERDICT_INVALID'
  | 'REVIEWER_RUN_FAILED'
  | 'OUTPUT_VERSION_MISMATCH'
  | 'CEO_VERDICT_MISSING'
  | 'CEO_REWORK_LIMIT_EXCEEDED';

export interface ChannelPublishEvidence {
  channel?: 'facebook' | 'youtube' | 'tiktok' | 'browser' | 'zalo' | 'email';
  post_id?: string | null;
  task_id?: string | null;
  account_id?: string | null;
  target_id?: string | null;
  content_digest?: string | null;
  status?:
    | 'draft'
    | 'pending_approval'
    | 'scheduled'
    | 'publishing'
    | 'published'
    | 'done'
    | 'failed'
    | 'unknown_result'
    | 'pending_review';
  external_id?: string | null;
  permalink_url?: string | null;
  result_url?: string | null;
  screenshot_url?: string | null;
  visibility_verified?: boolean;
}

export interface TaskEvidenceVerificationResult {
  passed: boolean;
  reason_code: VerificationReasonCode;
  recommended_status: 'COMPLETED' | 'REWORK' | 'BLOCKED';
  needs_reconciliation?: boolean;
  message: string;
}

const VIDEO_EXT_RE = /\.(mp4|mov|m4v|webm|mkv|avi)(\?.*)?$/i;
const MP4_BRANDS = new Set([
  'mp41',
  'mp42',
  'isom',
  'iso2',
  'iso3',
  'iso4',
  'iso5',
  'iso6',
  'avc1',
  'm4v ',
  'mp4 ',
  'dash',
  'msnv',
  'mp71',
  'f4v ',
  'qt  ',
]);

function normVi(s: string): string {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd');
}

export function taskRequiresVideoFile(
  task: Pick<Task, 'title' | 'goal' | 'expected_output' | 'acceptance_criteria' | 'task_category'>,
): boolean {
  const hay = normVi(`${task.title || ''} ${task.goal || ''} ${task.expected_output || ''} ${task.acceptance_criteria || ''}`);
  // Exclude tasks that explicitly ask ONLY for script/prompt
  if (/\b(chi viet kich ban|chi tao prompt|chi soan prompt|script only|prompt only)\b/.test(hay)) {
    return false;
  }
  if (task.task_category === 'video') return true;
  if (/\b(mp4|video8|xuat video|file video|tep video|render video|dung video)\b/.test(hay)) {
    return true;
  }
  return false;
}

export function taskRequiresMp4Specifically(
  task: Pick<Task, 'title' | 'goal' | 'expected_output' | 'acceptance_criteria'>,
): boolean {
  const hay = normVi(`${task.title || ''} ${task.goal || ''} ${task.expected_output || ''} ${task.acceptance_criteria || ''}`);
  return /\bmp4\b/.test(hay);
}

export function taskRequiresActualPublish(
  task: Pick<Task, 'title' | 'goal' | 'expected_output' | 'acceptance_criteria' | 'tools'>,
): boolean {
  const hay = normVi(`${task.title || ''} ${task.goal || ''} ${task.expected_output || ''} ${task.acceptance_criteria || ''}`);
  const onlyDraft = /\b(chi viet nhap|chi tao ban nhap|draft only|chi soan noi dung)\b/.test(hay);
  const onlySchedule = /\b(chi len lich|chi dat lich|schedule only)\b/.test(hay);
  if (onlyDraft || onlySchedule) return false;
  const asksPublish = /\b(dang bai that|dang len fanpage|xuat ban len|dang len page|publish to page|dang video len youtube|dang video len tiktok|dang bai len nhom)\b/.test(
    hay,
  );
  return asksPublish;
}

export function taskProducesPublicPublishContent(
  task: Pick<Task, 'title' | 'goal' | 'expected_output' | 'task_category'>,
): boolean {
  const hay = normVi(`${task.title || ''} ${task.goal || ''} ${task.expected_output || ''}`);
  return /\b(caption|bai dang|fanpage|facebook|tiktok|youtube|zalo|email marketing)\b/.test(hay);
}

export interface VideoFileInspectionResult {
  valid: boolean;
  reason: string;
  container?: 'mp4' | 'webm' | 'avi';
  sizeBytes?: number;
}

/**
 * F04: Real binary container inspection of a local video file inside the allowed uploads directory.
 * Rejects: fake external URLs, path traversal, files outside uploadsDir, missing files, 0-byte files,
 * text files renamed to .mp4, and non-MP4 containers when MP4 is explicitly required.
 */
export function inspectRealVideoFile(
  fileRef: string,
  opts?: { uploadsDir?: string; requireMp4Specifically?: boolean },
): VideoFileInspectionResult {
  const raw = String(fileRef || '').trim();
  if (!raw) return { valid: false, reason: 'Đường dẫn tệp video trống.' };
  if (/^https?:\/\//i.test(raw)) {
    return { valid: false, reason: 'Không chấp nhận URL bên ngoài chưa được tải về xác minh nhị phân.' };
  }
  const clean = raw.split('?')[0].trim();
  if (clean.includes('..') || clean.includes('\0')) {
    return { valid: false, reason: 'Đường dẫn tệp video không hợp lệ (chứa ký tự leo thư mục).' };
  }
  if (!VIDEO_EXT_RE.test(clean)) {
    return { valid: false, reason: 'Phần mở rộng tệp không phải định dạng video hợp lệ.' };
  }

  const uploadsRoot = path.resolve(opts?.uploadsDir || config.uploadsDir);
  const candidates: string[] = [];

  // Map internal API/upload references into uploadsRoot
  const mSocial = /^\/?api\/social-media\/(.+)$/.exec(clean);
  if (mSocial) candidates.push(path.resolve(uploadsRoot, 'social', mSocial[1]));
  const mZalo = /^\/?api\/zalo-media\/(.+)$/.exec(clean);
  if (mZalo) candidates.push(path.resolve(uploadsRoot, 'zalo', mZalo[1]));
  const mUploads = /^\/?(?:api\/)?uploads\/(.+)$/.exec(clean);
  if (mUploads) candidates.push(path.resolve(uploadsRoot, mUploads[1]));
  if (path.isAbsolute(clean)) {
    candidates.push(path.resolve(clean));
  } else {
    candidates.push(path.resolve(uploadsRoot, clean.replace(/^\/+/, '')));
  }

  let resolvedPath: string | null = null;
  for (const c of candidates) {
    const insideUploads = c === uploadsRoot || c.startsWith(uploadsRoot + path.sep);
    if (!insideUploads) continue;
    if (fs.existsSync(c)) {
      resolvedPath = c;
      break;
    }
  }

  if (!resolvedPath) {
    return { valid: false, reason: `Không tìm thấy tệp video thực tế trên đĩa trong thư mục uploads (${clean}).` };
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolvedPath);
  } catch {
    return { valid: false, reason: 'Không thể đọc metadata của tệp video trên đĩa.' };
  }
  if (!stat.isFile() || stat.size <= 0) {
    return { valid: false, reason: `Tệp video rỗng (0 byte) hoặc không phải tệp hợp lệ (${clean}).` };
  }

  // Read magic bytes from header
  let buf: Buffer;
  let bytesRead = 0;
  try {
    const fd = fs.openSync(resolvedPath, 'r');
    try {
      buf = Buffer.alloc(Math.min(stat.size, 32));
      bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return { valid: false, reason: 'Không đọc được header nhị phân của tệp video.' };
  }

  // 1. ISO BMFF / MP4 / M4V / MOV: bytes 4..8 === 'ftyp' and valid major brand in bytes 8..12
  if (bytesRead >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('ascii').toLowerCase();
    if (MP4_BRANDS.has(brand) || /^[a-z0-9 ]{4}$/.test(brand)) {
      return { valid: true, reason: 'Tệp MP4/ISO BMFF hợp lệ.', container: 'mp4', sizeBytes: stat.size };
    }
  }

  // 2. WebM / MKV EBML magic: 0x1A 0x45 0xDF 0xA3
  const isEbml =
    bytesRead >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
  if (isEbml) {
    if (opts?.requireMp4Specifically) {
      return {
        valid: false,
        reason: 'Phiếu yêu cầu định dạng MP4 nhưng tệp thực tế là container WebM/MKV (không phải MP4).',
      };
    }
    return { valid: true, reason: 'Tệp WebM/MKV hợp lệ.', container: 'webm', sizeBytes: stat.size };
  }

  // 3. AVI RIFF magic
  const isAvi =
    bytesRead >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'AVI ';
  if (isAvi) {
    if (opts?.requireMp4Specifically) {
      return {
        valid: false,
        reason: 'Phiếu yêu cầu định dạng MP4 nhưng tệp thực tế là container AVI (không phải MP4).',
      };
    }
    return { valid: true, reason: 'Tệp AVI hợp lệ.', container: 'avi', sizeBytes: stat.size };
  }

  return {
    valid: false,
    reason: `Header nhị phân của tệp "${path.basename(resolvedPath)}" không phải container video hợp lệ (nghi tệp văn bản đổi đuôi .mp4).`,
  };
}

function isSimulatedExternalId(id?: string | null): boolean {
  const s = String(id || '').trim();
  return /^sim_/i.test(s) || /^simulated_/i.test(s);
}

function verifySingleChannelEvidence(ev: ChannelPublishEvidence): TaskEvidenceVerificationResult | null {
  // Reject simulated IDs unconditionally!
  if (isSimulatedExternalId(ev.external_id)) {
    return {
      passed: false,
      reason_code: 'SIMULATED_NOT_REAL_PUBLISH',
      recommended_status: 'BLOCKED',
      needs_reconciliation: true,
      message: `Mã xuất bản "${ev.external_id}" là kết quả MÔ PHỎNG (Sandbox/DRY_RUN) — không thể nghiệm thu như đăng bài thật.`,
    };
  }

  if (ev.status === 'scheduled' || ev.status === 'draft' || ev.status === 'pending_approval') {
    return {
      passed: false,
      reason_code: 'SCHEDULE_NOT_PUBLISHED',
      recommended_status: 'BLOCKED',
      needs_reconciliation: true,
      message: `Bài viết mới ở trạng thái "${ev.status}" (chưa đăng thật) — không thể đóng phiếu yêu cầu đăng thật.`,
    };
  }

  if (ev.status === 'unknown_result' || ev.status === 'pending_review' || ev.status === 'publishing' || ev.status === 'failed') {
    return {
      passed: false,
      reason_code: 'PUBLISH_UNVERIFIED_RECONCILIATION',
      recommended_status: 'BLOCKED',
      needs_reconciliation: true,
      message: `Kênh chưa xác minh kết quả đăng (trạng thái "${ev.status}") — giữ chờ đối soát và không tự đăng lại.`,
    };
  }

  const channel = ev.channel;
  const url = String(ev.permalink_url || ev.result_url || '').trim();

  if (channel === 'browser' || ev.status === 'done') {
    if (ev.status !== 'done' || (!url && !String(ev.screenshot_url || '').trim())) {
      return {
        passed: false,
        reason_code: 'PUBLISH_UNVERIFIED_RECONCILIATION',
        recommended_status: 'BLOCKED',
        needs_reconciliation: true,
        message: 'Công việc đăng qua trình duyệt chưa có trạng thái done kèm result_url hoặc ảnh chụp xác minh.',
      };
    }
    return null;
  }

  if (ev.status !== 'published') {
    return {
      passed: false,
      reason_code: 'PUBLISH_UNVERIFIED_RECONCILIATION',
      recommended_status: 'BLOCKED',
      needs_reconciliation: true,
      message: `Trạng thái kênh "${ev.status || 'trống'}" không phải đã xuất bản thật (published).`,
    };
  }

  if (channel === 'facebook') {
    const validFbLink = /^https:\/\/(www\.|m\.|mbasic\.|web\.)?facebook\.com\//i.test(url);
    if (!ev.external_id || !validFbLink || ev.visibility_verified !== true) {
      return {
        passed: false,
        reason_code: 'PUBLISH_UNVERIFIED_RECONCILIATION',
        recommended_status: 'BLOCKED',
        needs_reconciliation: true,
        message: 'Bài Facebook thiếu external_id thật, permalink Facebook hợp lệ hoặc visibility_verified=true — giữ trạng thái chờ đối soát.',
      };
    }
    return null;
  }

  if (channel === 'youtube') {
    const validYt = /^https:\/\/(www\.)?(youtube\.com|youtu\.be)\//i.test(url);
    if (!ev.external_id || !validYt) {
      return {
        passed: false,
        reason_code: 'PUBLISH_UNVERIFIED_RECONCILIATION',
        recommended_status: 'BLOCKED',
        needs_reconciliation: true,
        message: 'Video YouTube thiếu external_id thật hoặc đường dẫn YouTube hợp lệ — giữ trạng thái chờ đối soát.',
      };
    }
    return null;
  }

  if (channel === 'tiktok') {
    const validTt = /^https:\/\/(www\.|vm\.|vt\.)?tiktok\.com\//i.test(url);
    if (!ev.external_id || !validTt) {
      return {
        passed: false,
        reason_code: 'PUBLISH_UNVERIFIED_RECONCILIATION',
        recommended_status: 'BLOCKED',
        needs_reconciliation: true,
        message: 'Video TikTok thiếu external_id thật hoặc đường dẫn TikTok hợp lệ — giữ trạng thái chờ đối soát.',
      };
    }
    return null;
  }

  // Generic channel check (requires real non-simulated external_id AND permalink/visibility confirmation)
  if (!ev.external_id || (!url && ev.visibility_verified !== true)) {
    return {
      passed: false,
      reason_code: 'PUBLISH_UNVERIFIED_RECONCILIATION',
      recommended_status: 'BLOCKED',
      needs_reconciliation: true,
      message: 'Thiếu bằng chứng xác minh từ kênh (external_id thật + permalink/visibility_verified) — giữ trạng thái chờ đối soát.',
    };
  }
  return null;
}

/**
 * Verifies real output evidence before closing a task as COMPLETED or saving it to Asset Library.
 */
export function verifyTaskCompletionEvidence(
  task: Pick<
    Task,
    'title' | 'goal' | 'expected_output' | 'acceptance_criteria' | 'task_category' | 'tools' | 'output_text' | 'output_files'
  >,
  opts?: {
    channelEvidence?: ChannelPublishEvidence | null;
    channelEvidences?: ChannelPublishEvidence[] | null;
    expectedTargetCount?: number;
    evidenceLookupError?: boolean;
    outputMode?: 'draft_only' | 'schedule_only' | 'publish_real';
    uploadsDirOverride?: string;
  },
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

  // 1. F04 — Video / MP4 criterion: MUST verify real file on disk inside uploadsDir with valid binary container magic bytes!
  if (taskRequiresVideoFile(task)) {
    const requireMp4 = taskRequiresMp4Specifically(task);
    const videoCandidates = outFiles.map((f) => String(f)).filter((f) => VIDEO_EXT_RE.test(f));
    if (videoCandidates.length === 0) {
      return {
        passed: false,
        reason_code: 'MISSING_VIDEO_MP4_EVIDENCE',
        recommended_status: 'REWORK',
        message: 'Phiếu yêu cầu đầu ra video MP4 nhưng chưa có tệp video thật (.mp4/.mov/.webm) — prompt video không đủ để nghiệm thu đạt.',
      };
    }

    const inspections = videoCandidates.map((ref) =>
      inspectRealVideoFile(ref, {
        uploadsDir: opts?.uploadsDirOverride,
        requireMp4Specifically: requireMp4,
      }),
    );
    const hasValidVideo = inspections.some((r) => r.valid);
    if (!hasValidVideo) {
      return {
        passed: false,
        reason_code: 'INVALID_VIDEO_MP4_FILE',
        recommended_status: 'REWORK',
        message: `Tệp video nộp lên không đạt kiểm tra nhị phân thực tế: ${inspections.map((i) => i.reason).join(' | ')}`,
      };
    }
  }

  // 2. F03 — Actual Publish criterion:
  //    - draft_only / schedule_only are distinguished cleanly from publish_real
  //    - For publish_real: NEVER pass when channelEvidence is null/missing (reject AI self-report text!)
  //    - Verify ALL linked targets/evidences, reject sim_* IDs, fail-closed on DB error!
  const requiresPublish =
    opts?.outputMode === 'publish_real'
      ? true
      : opts?.outputMode === 'draft_only' || opts?.outputMode === 'schedule_only'
      ? false
      : taskRequiresActualPublish(task);

  if (requiresPublish) {
    if (opts?.evidenceLookupError) {
      return {
        passed: false,
        reason_code: 'EVIDENCE_LOOKUP_ERROR',
        recommended_status: 'BLOCKED',
        needs_reconciliation: true,
        message: 'Lỗi truy vấn bằng chứng xuất bản từ cơ sở dữ liệu — chặn đóng phiếu (chờ đối soát, không tự đăng lại).',
      };
    }

    const evidences: ChannelPublishEvidence[] = Array.isArray(opts?.channelEvidences)
      ? opts.channelEvidences
      : opts?.channelEvidence
      ? [opts.channelEvidence]
      : [];

    if (evidences.length === 0) {
      const normOut = normVi(outText);
      const outputLooksScheduleOnly =
        /\b(da len lich|da dat lich|scheduled|cho den gio dang)\b/.test(normOut);
      return {
        passed: false,
        reason_code: outputLooksScheduleOnly ? 'SCHEDULE_NOT_PUBLISHED' : 'PUBLISH_UNVERIFIED_RECONCILIATION',
        recommended_status: 'BLOCKED',
        needs_reconciliation: true,
        message: outputLooksScheduleOnly
          ? 'Đầu ra mới chỉ hẹn lịch đăng, chưa có bằng chứng đã đăng thật lên kênh — chưa thể nghiệm thu COMPLETED.'
          : 'Phiếu yêu cầu đăng bài thật nhưng chưa có bằng chứng xuất bản xác minh từ hệ thống kênh phía máy chủ — không chấp nhận lời AI tự báo "đã đăng thành công".',
      };
    }

    if (opts?.expectedTargetCount && evidences.length < opts.expectedTargetCount) {
      return {
        passed: false,
        reason_code: 'PUBLISH_UNVERIFIED_RECONCILIATION',
        recommended_status: 'BLOCKED',
        needs_reconciliation: true,
        message: `Chưa đủ bằng chứng xuất bản cho tất cả đích yêu cầu (${evidences.length}/${opts.expectedTargetCount}) — giữ chờ đối soát.`,
      };
    }

    // Verify EVERY single evidence record (not just the first!)
    for (const ev of evidences) {
      const failure = verifySingleChannelEvidence(ev);
      if (failure) return failure;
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
 * F04: Strict Reviewer verdict parser:
 * - NEVER passes if CLI/API run failed, timed out, output version hash mismatched, or JSON boolean pass is missing!
 */
export function resolveReviewerVerdict(
  parsed: { pass?: unknown; note?: unknown } | null | undefined,
  meta?: {
    runOk?: boolean;
    timedOut?: boolean;
    outputHash?: string;
    expectedOutputHash?: string;
  },
): {
  pass: boolean;
  reason_code: 'VERIFIED' | 'REVIEWER_VERDICT_INVALID' | 'REVIEWER_RUN_FAILED' | 'OUTPUT_VERSION_MISMATCH';
  note: string;
} {
  if (meta?.timedOut) {
    return {
      pass: false,
      reason_code: 'REVIEWER_RUN_FAILED',
      note: 'AI Reviewer bị quá thời gian (timeout) — không thể nghiệm thu ĐẠT.',
    };
  }
  if (meta?.runOk === false) {
    return {
      pass: false,
      reason_code: 'REVIEWER_RUN_FAILED',
      note: 'Lượt chạy AI Reviewer gặp lỗi kỹ thuật (CLI/API failed) — không thể nghiệm thu ĐẠT.',
    };
  }
  if (meta?.expectedOutputHash && meta.outputHash !== meta.expectedOutputHash) {
    return {
      pass: false,
      reason_code: 'OUTPUT_VERSION_MISMATCH',
      note: 'Kết luận AI Reviewer không khớp phiên bản đầu ra hiện hành của phiếu — cần kiểm tra lại.',
    };
  }
  if (!parsed || typeof parsed.pass !== 'boolean') {
    return {
      pass: false,
      reason_code: 'REVIEWER_VERDICT_INVALID',
      note: 'AI Reviewer không trả về kết luận hợp lệ (thiếu trường boolean pass hoặc sai cấu trúc JSON) — giữ phiếu chưa đạt.',
    };
  }
  const note =
    typeof parsed.note === 'string' && parsed.note.trim()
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
 * F04: Strict AI CEO review decision resolver:
 * - CLI/API error, timeout, output version mismatch, missing/invalid decision, or exhausted rework -> BLOCKED (NEVER auto-approves!)
 */
export function resolveCeoTaskDecision(params: {
  decision?: unknown;
  reason?: string;
  ceoReworkCount: number;
  maxCeoRework?: number;
  runOk?: boolean;
  timedOut?: boolean;
  outputHash?: string;
  expectedOutputHash?: string;
}): {
  outcome: 'approve' | 'rework' | 'blocked';
  reason_code:
    | 'VERIFIED'
    | 'CEO_VERDICT_MISSING'
    | 'CEO_REWORK_LIMIT_EXCEEDED'
    | 'REVIEWER_RUN_FAILED'
    | 'OUTPUT_VERSION_MISMATCH';
  note: string;
} {
  if (params.timedOut || params.runOk === false) {
    return {
      outcome: 'blocked',
      reason_code: 'REVIEWER_RUN_FAILED',
      note: params.timedOut
        ? 'Lượt kiểm tra của AI CEO bị quá thời gian (timeout) — giữ trạng thái BLOCKED, không tự đóng COMPLETED.'
        : 'Lượt kiểm tra của AI CEO bị lỗi thực thi — giữ trạng thái BLOCKED, không tự đóng COMPLETED.',
    };
  }
  if (params.expectedOutputHash && params.outputHash !== params.expectedOutputHash) {
    return {
      outcome: 'blocked',
      reason_code: 'OUTPUT_VERSION_MISMATCH',
      note: 'Quyết định của AI CEO không khớp phiên bản đầu ra hiện hành — giữ trạng thái BLOCKED.',
    };
  }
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
