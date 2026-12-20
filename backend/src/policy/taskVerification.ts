/**
 * SOCGO AI CEO 2.0 — Step 07.2/48 (R03 & R04):
 * Structured Evidence-Based Publish Verification, Real `ffprobe` Video Inspection & Output-Bound Verdicts
 *
 * Guarantees:
 * - R03 (Structured Publish Verification):
 *   + Uses explicit structured `output_mode` (`draft_only` | `schedule_only` | `publish_real`) plus
 *     broad structured channel/intent inference (fixes `"Đăng bài Facebook"` false-PASS!).
 *   + Verifies ALL required targets (`expectedTargets` & `expectedTargetCount`), NOT just found DB rows.
 *   + Verifies every evidence matches `task_id`, `post_id`, `run_id`, `channel`, `account_id`, `target_id`,
 *     and `content_digest`.
 *   + Verifies Browser screenshot files actually exist on disk inside `uploadsDir` (realpathSync, no symlink
 *     escape, size > 0, real PNG/JPEG/WebP image magic bytes) — NEVER accepts a bare fake path string!
 *   + Rejects `sim_*` simulated IDs, null/missing evidence on `publish_real`, DB errors, and unknown status.
 * - R04 (Real Playable Video Inspection):
 *   + Verifies local file strictly inside `uploadsDir` using `fs.realpathSync` (blocks symlink escape!).
 *   + Runs REAL `ffprobe` (`-v error -show_format -show_streams -of json`) verifying real video stream
 *     (`codec_type === 'video'`, `width > 0`, `height > 0`), `duration > 0`, valid container, and zero decode error.
 *   + Rejects 32-byte header-only MP4 (`moov atom not found`), corrupt/truncated files, 0-byte files,
 *     renamed text files, fake URLs, and wrong container when MP4 is explicitly required.
 *   + Missing `ffprobe` verifier -> BLOCKED (`VIDEO_VERIFIER_UNAVAILABLE`), NEVER defaults to PASS!
 *   + Binds file & Reviewer/CEO verdict to the exact task and output version hash (`computeTaskOutputHash`).
 */
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { config } from '../config.js';
import type { Task, TaskOutputMode } from '../types.js';
import { detectInternalInstructionsInContent } from './approvalBinding.js';

const requireFromHere = createRequire(import.meta.url);

export type VerificationReasonCode =
  | 'VERIFIED'
  | 'MISSING_OUTPUT_EVIDENCE'
  | 'MISSING_VIDEO_MP4_EVIDENCE'
  | 'INVALID_VIDEO_MP4_FILE'
  | 'VIDEO_VERIFIER_UNAVAILABLE'
  | 'MISSING_EXECUTION_DIGEST'
  | 'MISSING_SCHEDULE_EVIDENCE'
  | 'SCHEDULE_NOT_PUBLISHED'
  | 'PUBLISH_UNVERIFIED_RECONCILIATION'
  | 'EVIDENCE_MISMATCH'
  | 'SIMULATED_NOT_REAL_PUBLISH'
  | 'EVIDENCE_LOOKUP_ERROR'
  | 'INTERNAL_INSTRUCTIONS_LEAKED'
  | 'REVIEWER_VERDICT_INVALID'
  | 'REVIEWER_RUN_FAILED'
  | 'OUTPUT_HASH_MISSING'
  | 'OUTPUT_VERSION_MISMATCH'
  | 'CEO_VERDICT_MISSING'
  | 'CEO_REWORK_LIMIT_EXCEEDED';

export interface ExpectedPublishTarget {
  approval_id?: string | null;
  task_id?: string | null;
  post_id?: string | null;
  run_id?: string | null;
  attempt?: number | null;
  channel?: 'facebook' | 'youtube' | 'tiktok' | 'browser' | 'zalo' | 'email';
  account_id?: string | null;
  target_id?: string | null;
  content_digest?: string | null;
}

export interface ChannelPublishEvidence {
  channel?: 'facebook' | 'youtube' | 'tiktok' | 'browser' | 'zalo' | 'email';
  approval_id?: string | null;
  post_id?: string | null;
  task_id?: string | null;
  run_id?: string | null;
  attempt?: number | null;
  account_id?: string | null;
  target_id?: string | null;
  content_digest?: string | null;
  claimed_digest?: string | null;
  scheduled_at?: string | null;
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
const PUBLISH_TOOLS = new Set(['facebook', 'tiktok', 'youtube', 'browser', 'social', 'fanpage']);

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

/**
 * R03: Structured task output mode resolution (`draft_only` | `schedule_only` | `publish_real`).
 * - Trusts explicit structured `outputMode` / `task.output_mode` first.
 * - Otherwise infers from BOTH structured `task.tools` AND publish verbs (including `"Đăng bài Facebook"`!).
 */
export function resolveTaskOutputMode(
  task: Pick<Task, 'title' | 'goal' | 'expected_output' | 'acceptance_criteria' | 'tools' | 'output_mode'>,
  explicitOutputMode?: TaskOutputMode,
): TaskOutputMode {
  if (explicitOutputMode) return explicitOutputMode;
  if (task.output_mode === 'draft_only' || task.output_mode === 'schedule_only' || task.output_mode === 'publish_real') {
    return task.output_mode;
  }

  const hay = normVi(`${task.title || ''} ${task.goal || ''} ${task.expected_output || ''} ${task.acceptance_criteria || ''}`);
  if (/\b(chi len lich|chi dat lich|schedule only|schedule_only)\b/.test(hay)) {
    return 'schedule_only';
  }
  if (/\b(chi viet nhap|chi tao ban nhap|chi soan noi dung|soan nhap|draft only|draft_only)\b/.test(hay)) {
    return 'draft_only';
  }

  const tools = Array.isArray(task.tools) ? task.tools.map((t) => String(t || '').toLowerCase().trim()) : [];
  const hasPublishTool = tools.some((t) => PUBLISH_TOOLS.has(t));
  const asksPublish = /\b(dang bai|dang facebook|dang fanpage|dang len|xuat ban|publish|dang video len youtube|dang video len tiktok|dang nhom|post to facebook|post to page)\b/.test(
    hay,
  );
  // Pure drafting tasks like "Soạn caption bài đăng Fanpage" without publish verb & without publish tool stay draft_only
  const pureDrafting =
    /^\s*(soan|viet)\s+(caption|noi dung|bai|kich ban)/.test(normVi(task.title || '')) && !hasPublishTool && !/\b(dang bai that|xuat ban len|dang len fanpage|dang len page|publish)\b/.test(hay);

  if (!pureDrafting && (asksPublish || (hasPublishTool && /\b(dang|publish|xuat ban|post)\b/.test(hay)))) {
    return 'publish_real';
  }
  return 'draft_only';
}

export function taskRequiresActualPublish(
  task: Pick<Task, 'title' | 'goal' | 'expected_output' | 'acceptance_criteria' | 'tools' | 'output_mode'>,
  explicitOutputMode?: TaskOutputMode,
): boolean {
  return resolveTaskOutputMode(task, explicitOutputMode) === 'publish_real';
}

export function taskProducesPublicPublishContent(
  task: Pick<Task, 'title' | 'goal' | 'expected_output' | 'task_category'>,
): boolean {
  const hay = normVi(`${task.title || ''} ${task.goal || ''} ${task.expected_output || ''}`);
  return /\b(caption|bai dang|fanpage|facebook|tiktok|youtube|zalo|email marketing)\b/.test(hay);
}

/**
 * R03 & R04: Resolves a file inside `uploadsDir` using `fs.realpathSync` so symlinks CANNOT escape the vault!
 */
export function resolveUploadRealPath(
  fileRef: string,
  uploadsDirOverride?: string,
): { realPath: string | null; reason?: string } {
  const raw = String(fileRef || '').trim();
  if (!raw) return { realPath: null, reason: 'Đường dẫn tệp trống.' };
  if (/^https?:\/\//i.test(raw)) {
    return { realPath: null, reason: 'Không chấp nhận URL bên ngoài chưa được lưu và xác minh trong kho uploads.' };
  }
  const clean = raw.split('?')[0].trim();
  if (clean.includes('..') || clean.includes('\0')) {
    return { realPath: null, reason: 'Đường dẫn tệp chứa ký tự leo thư mục (..).' };
  }

  const uploadsRoot = path.resolve(uploadsDirOverride || config.uploadsDir);
  let realUploadsRoot: string;
  try {
    realUploadsRoot = fs.realpathSync(uploadsRoot);
  } catch {
    realUploadsRoot = uploadsRoot;
  }

  const candidates: string[] = [];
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

  let sawOutsideSymlink = false;
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    let realCandidate: string;
    try {
      realCandidate = fs.realpathSync(candidate);
    } catch {
      continue;
    }
    const inside =
      realCandidate === realUploadsRoot || realCandidate.startsWith(realUploadsRoot + path.sep);
    if (!inside) {
      sawOutsideSymlink = true;
      continue;
    }
    return { realPath: realCandidate };
  }

  return {
    realPath: null,
    reason: sawOutsideSymlink
      ? `Tệp "${clean}" là symlink hoặc trỏ ra ngoài thư mục uploads cho phép — bị chặn bảo mật realpath.`
      : `Không tìm thấy tệp thực tế trên đĩa trong thư mục uploads (${clean}).`,
  };
}

/**
 * R03 & R04: Deterministic hash of a task's current output (text + real file hashes when available)
 * so Reviewer/CEO verdicts and media files are cryptographically bound to the current output version.
 */
export function computeTaskOutputHash(
  task: Pick<Task, 'output_text' | 'output_files'> & { id?: string },
  uploadsDirOverride?: string,
): string {
  const files = (Array.isArray(task.output_files) ? task.output_files : [])
    .filter(Boolean)
    .map((f) => {
      const ref = String(f);
      const { realPath } = resolveUploadRealPath(ref, uploadsDirOverride);
      if (realPath) {
        try {
          const sha = crypto.createHash('sha256').update(fs.readFileSync(realPath)).digest('hex');
          return { ref, sha256: sha };
        } catch {
          // fall through
        }
      }
      return { ref, sha256: null };
    });
  const payload = JSON.stringify({
    task_id: task.id || '',
    output_text: String(task.output_text || '').replace(/\r\n/g, '\n').trim(),
    files,
  });
  return `out_${crypto.createHash('sha256').update(payload, 'utf8').digest('hex')}`;
}

/**
 * R03: Verifies a Browser screenshot proof file actually exists inside uploadsDir (realpathSync),
 * is non-empty, and has valid PNG / JPEG / WebP binary image magic bytes!
 */
export function inspectRealScreenshotFile(
  screenshotRef: string,
  uploadsDirOverride?: string,
): { valid: boolean; reason: string; format?: 'png' | 'jpeg' | 'webp'; sizeBytes?: number } {
  const { realPath, reason } = resolveUploadRealPath(screenshotRef, uploadsDirOverride);
  if (!realPath) {
    return { valid: false, reason: reason || 'Không tìm thấy tệp ảnh chụp màn hình xác minh.' };
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(realPath);
  } catch {
    return { valid: false, reason: 'Không đọc được metadata ảnh chụp xác minh.' };
  }
  if (!stat.isFile() || stat.size < 16) {
    return { valid: false, reason: 'Ảnh chụp xác minh rỗng hoặc quá nhỏ, không có giá trị chứng minh.' };
  }
  const fd = fs.openSync(realPath, 'r');
  const buf = Buffer.alloc(16);
  let n = 0;
  try {
    n = fs.readSync(fd, buf, 0, 16, 0);
  } finally {
    fs.closeSync(fd);
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (n >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { valid: true, reason: 'Ảnh PNG xác minh hợp lệ.', format: 'png', sizeBytes: stat.size };
  }
  // JPEG: FF D8 FF
  if (n >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { valid: true, reason: 'Ảnh JPEG xác minh hợp lệ.', format: 'jpeg', sizeBytes: stat.size };
  }
  // WebP: RIFF....WEBP
  if (
    n >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { valid: true, reason: 'Ảnh WebP xác minh hợp lệ.', format: 'webp', sizeBytes: stat.size };
  }
  return { valid: false, reason: 'Tệp ảnh chụp xác minh không phải định dạng ảnh PNG/JPEG/WebP hợp lệ.' };
}

/**
 * Resolves the `ffprobe` binary (explicit override > FFPROBE_PATH env > bundled ffprobe-static > PATH `ffprobe`).
 */
export function resolveFfprobeBinary(explicitPath?: string): string | null {
  if (explicitPath !== undefined) {
    return explicitPath.trim() || null;
  }
  if (process.env.FFPROBE_PATH && process.env.FFPROBE_PATH.trim()) {
    return process.env.FFPROBE_PATH.trim();
  }
  try {
    const mod = requireFromHere('ffprobe-static') as { path?: string };
    if (mod?.path && fs.existsSync(mod.path)) {
      return mod.path;
    }
  } catch {
    // fallback to system PATH
  }
  return 'ffprobe';
}

export interface VideoFileInspectionResult {
  valid: boolean;
  verifierUnavailable?: boolean;
  reason: string;
  container?: string;
  codec?: string;
  width?: number;
  height?: number;
  durationSec?: number;
  sizeBytes?: number;
  sha256?: string;
}

/**
 * R04: Real playable video inspection via `ffprobe` + `fs.realpathSync` symlink guard.
 * - Verifies real video stream (`codec_type === 'video'`, `width > 0`, `height > 0`).
 * - Verifies `duration > 0` and valid container (`mp4`/`mov` when MP4 specifically required).
 * - Rejects 32-byte header-only MP4 (`moov atom not found`), corrupt/truncated files, 0-byte files,
 *   renamed text files, fake URLs, and symlinks escaping `uploadsDir`.
 * - If `ffprobe` verifier is unavailable (`ENOENT`), returns `verifierUnavailable: true` -> BLOCKED (NEVER PASS!).
 */
export function inspectRealVideoFile(
  fileRef: string,
  opts?: {
    uploadsDir?: string;
    requireMp4Specifically?: boolean;
    ffprobePath?: string;
    expectedSha256?: string;
  },
): VideoFileInspectionResult {
  const raw = String(fileRef || '').trim();
  if (!raw) return { valid: false, reason: 'Đường dẫn tệp video trống.' };
  const clean = raw.split('?')[0].trim();
  if (!VIDEO_EXT_RE.test(clean)) {
    return { valid: false, reason: 'Phần mở rộng tệp không phải định dạng video hợp lệ.' };
  }

  const { realPath, reason } = resolveUploadRealPath(raw, opts?.uploadsDir);
  if (!realPath) {
    return { valid: false, reason: reason || `Không tìm thấy tệp video thực tế (${clean}).` };
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(realPath);
  } catch {
    return { valid: false, reason: 'Không thể đọc metadata của tệp video trên đĩa.' };
  }
  if (!stat.isFile() || stat.size <= 0) {
    return { valid: false, reason: `Tệp video rỗng (0 byte) hoặc không phải tệp hợp lệ (${clean}).` };
  }

  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(realPath)).digest('hex');
  if (opts?.expectedSha256 && sha256 !== opts.expectedSha256.toLowerCase()) {
    return {
      valid: false,
      reason: 'Mã băm SHA-256 của tệp video không khớp phiên bản kết quả đã ghi nhận của phiếu.',
    };
  }

  const ffprobeBin = resolveFfprobeBinary(opts?.ffprobePath);
  if (!ffprobeBin) {
    return {
      valid: false,
      verifierUnavailable: true,
      reason: 'Thiếu công cụ xác minh media (ffprobe) — chặn nghiệm thu (BLOCKED), không mặc định PASS.',
    };
  }

  const probe = spawnSync(
    ffprobeBin,
    ['-v', 'error', '-count_frames', '-show_format', '-show_streams', '-of', 'json', realPath],
    { encoding: 'utf8', timeout: 15_000, windowsHide: true },
  );

  if (probe.error) {
    const code = (probe.error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'EACCES') {
      return {
        valid: false,
        verifierUnavailable: true,
        reason: `Không chạy được công cụ xác minh video ffprobe (${code}) — chặn nghiệm thu (BLOCKED), không mặc định PASS.`,
      };
    }
    return {
      valid: false,
      verifierUnavailable: true,
      reason: `Lỗi thực thi ffprobe (${probe.error.message}) — chặn nghiệm thu (BLOCKED).`,
    };
  }

  const stderrTrim = String(probe.stderr || '').trim();
  if (probe.status !== 0) {
    return {
      valid: false,
      reason: `ffprobe từ chối tệp video "${path.basename(realPath)}" (exit=${probe.status}): ${stderrTrim || 'file hỏng hoặc thiếu moov atom'}.`,
    };
  }

  // Reject decoder errors even if ffprobe exited 0 (e.g. broken slice header / no decodable frame)
  if (/moov atom not found|invalid data found|decode_slice_header error|no frame!/i.test(stderrTrim)) {
    return {
      valid: false,
      reason: `ffprobe phát hiện lỗi giải mã trong tệp video "${path.basename(realPath)}": ${stderrTrim.slice(0, 240)}`,
    };
  }

  let parsed: {
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      duration?: string | number;
      nb_read_frames?: string | number;
      nb_frames?: string | number;
    }>;
    format?: {
      format_name?: string;
      duration?: string | number;
      probe_score?: number;
    };
  };
  try {
    parsed = JSON.parse(String(probe.stdout || '{}'));
  } catch {
    return { valid: false, reason: 'ffprobe không trả về JSON hợp lệ để xác minh video.' };
  }

  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const videoStream = streams.find(
    (s) => s.codec_type === 'video' && Number(s.width || 0) > 0 && Number(s.height || 0) > 0,
  );
  if (!videoStream) {
    return {
      valid: false,
      reason: `Tệp "${path.basename(realPath)}" không có video stream hợp lệ (thiếu codec_type=video hoặc width/height=0).`,
    };
  }

  const durationSec = Number(parsed.format?.duration ?? videoStream.duration ?? 0);
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    return {
      valid: false,
      reason: `Tệp video "${path.basename(realPath)}" có thời lượng không hợp lệ (duration=${durationSec}).`,
    };
  }

  const readFrames = Number(videoStream.nb_read_frames ?? videoStream.nb_frames ?? 0);
  if (Number.isFinite(readFrames) && readFrames <= 0) {
    return {
      valid: false,
      reason: `Tệp video "${path.basename(realPath)}" không có khung hình video nào đọc được (frames=${readFrames}).`,
    };
  }

  const formatName = String(parsed.format?.format_name || '').toLowerCase();
  const isMp4Container = /\b(mp4|mov)\b/.test(formatName);
  const isAllowedContainer = /\b(mp4|mov|matroska|webm|avi)\b/.test(formatName);
  if (opts?.requireMp4Specifically && !isMp4Container) {
    return {
      valid: false,
      reason: `Phiếu yêu cầu định dạng MP4 nhưng container thực tế là "${formatName || 'unknown'}".`,
    };
  }
  if (!isAllowedContainer) {
    return {
      valid: false,
      reason: `Container media "${formatName || 'unknown'}" không phải định dạng video hợp lệ.`,
    };
  }

  return {
    valid: true,
    reason: `Video ${videoStream.codec_name || 'video'} (${videoStream.width}x${videoStream.height}, ${durationSec.toFixed(2)}s) xác minh hợp lệ qua ffprobe.`,
    container: formatName,
    codec: videoStream.codec_name,
    width: Number(videoStream.width),
    height: Number(videoStream.height),
    durationSec,
    sizeBytes: stat.size,
    sha256,
  };
}

function isSimulatedExternalId(id?: string | null): boolean {
  const s = String(id || '').trim();
  return /^sim_/i.test(s) || /^simulated_/i.test(s);
}

/**
 * Step 07.3/48 (C01): Validates that a Facebook URL points to a SPECIFIC published post/media permalink,
 * explicitly REJECTING Facebook homepage (`https://www.facebook.com/`, `/home.php`) and bare page/group/profile roots!
 */
export function isValidFacebookPostUrl(rawUrl?: string | null): boolean {
  const s = String(rawUrl || '').trim();
  if (!s) return false;
  let parsed: URL;
  try {
    parsed = new URL(s);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  if (!/^(www\.|m\.|mbasic\.|web\.)?facebook\.com$/.test(host)) return false;

  const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
  const lowerPath = pathname.toLowerCase();

  // Explicit reject of homepage / shell navigation paths
  if (
    lowerPath === '/' ||
    lowerPath === '/home.php' ||
    lowerPath === '/index.php' ||
    lowerPath === '/login' ||
    lowerPath === '/login.php' ||
    lowerPath === '/watch' ||
    lowerPath === '/marketplace' ||
    lowerPath === '/notifications' ||
    lowerPath === '/messages' ||
    lowerPath === '/stories'
  ) {
    return false;
  }

  // Query-based permalinks: /permalink.php?story_fbid=...&id=... OR /story.php?story_fbid=...&id=... OR /photo.php?fbid=...
  if (lowerPath === '/permalink.php' || lowerPath === '/story.php') {
    return Boolean(parsed.searchParams.get('story_fbid') && parsed.searchParams.get('id'));
  }
  if (lowerPath === '/photo' || lowerPath === '/photo.php') {
    return Boolean(parsed.searchParams.get('fbid'));
  }

  // Specific post / media / reel / share / composite Graph ID paths
  if (/^\/[^/]+\/(posts|videos|photos)\/[^/]+/i.test(pathname)) return true;
  if (/^\/groups\/[^/]+\/(posts|permalink)\/[^/]+/i.test(pathname)) return true;
  if (/^\/(permalink|reel|videos)\/[^/]+/i.test(pathname)) return true;
  if (/^\/share\/(p|v|r)\/[^/]+/i.test(pathname)) return true;
  if (/^\/\d+_\d+$/.test(pathname)) return true;

  // Bare page root (/socgo.official), bare group root (/groups/xyz), etc. -> NOT a published post permalink!
  return false;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|webp)(\?.*)?$/i;

function verifySingleChannelEvidence(
  ev: ChannelPublishEvidence,
  opts?: { uploadsDirOverride?: string; expectedTaskId?: string; requireImmutableDigest?: boolean },
): TaskEvidenceVerificationResult | null {
  if (opts?.expectedTaskId && ev.task_id && ev.task_id !== opts.expectedTaskId) {
    return {
      passed: false,
      reason_code: 'EVIDENCE_MISMATCH',
      recommended_status: 'BLOCKED',
      needs_reconciliation: true,
      message: `Bằng chứng xuất bản thuộc phiếu "${ev.task_id}", không khớp phiếu hiện tại "${opts.expectedTaskId}".`,
    };
  }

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

  if (
    ev.status === 'unknown_result' ||
    ev.status === 'pending_review' ||
    ev.status === 'publishing' ||
    ev.status === 'failed'
  ) {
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
    if (ev.status !== 'done') {
      return {
        passed: false,
        reason_code: 'PUBLISH_UNVERIFIED_RECONCILIATION',
        recommended_status: 'BLOCKED',
        needs_reconciliation: true,
        message: 'Công việc đăng qua trình duyệt chưa ở trạng thái done.',
      };
    }
    // C01: Browser MUST have persisted real claimed_digest / content_digest! Missing digest -> BLOCKED!
    const browserDigest = String(ev.claimed_digest || ev.content_digest || '').trim();
    if (!browserDigest) {
      return {
        passed: false,
        reason_code: 'MISSING_EXECUTION_DIGEST',
        recommended_status: 'BLOCKED',
        needs_reconciliation: true,
        message: 'Công việc trình duyệt thiếu claimed_digest thực tế — chặn nghiệm thu (BLOCKED) chờ đối soát.',
      };
    }
    const validFbResultUrl = isValidFacebookPostUrl(url);
    const hasScreenshotRef = Boolean(String(ev.screenshot_url || '').trim());

    if (url && !validFbResultUrl) {
      return {
        passed: false,
        reason_code: 'PUBLISH_UNVERIFIED_RECONCILIATION',
        recommended_status: 'BLOCKED',
        needs_reconciliation: true,
        message: `Đường dẫn kết quả Browser "${url}" không phải permalink bài viết Facebook hợp lệ (từ chối URL trang chủ/root trang).`,
      };
    }
    if (!validFbResultUrl && !hasScreenshotRef) {
      return {
        passed: false,
        reason_code: 'PUBLISH_UNVERIFIED_RECONCILIATION',
        recommended_status: 'BLOCKED',
        needs_reconciliation: true,
        message: 'Công việc trình duyệt thiếu permalink bài viết Facebook hợp lệ và thiếu ảnh chụp xác minh.',
      };
    }
    // R03: Whenever screenshot_url is present (or used as sole proof), verify the actual image file on disk!
    if (hasScreenshotRef) {
      const shotCheck = inspectRealScreenshotFile(ev.screenshot_url!, opts?.uploadsDirOverride);
      if (!shotCheck.valid) {
        return {
          passed: false,
          reason_code: 'PUBLISH_UNVERIFIED_RECONCILIATION',
          recommended_status: 'BLOCKED',
          needs_reconciliation: true,
          message: `Ảnh chụp xác minh Browser không hợp lệ (${shotCheck.reason}) — không chấp nhận chuỗi đường dẫn giả.`,
        };
      }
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

  if (opts?.requireImmutableDigest && !String(ev.content_digest || '').trim()) {
    return {
      passed: false,
      reason_code: 'MISSING_EXECUTION_DIGEST',
      recommended_status: 'BLOCKED',
      needs_reconciliation: true,
      message: 'Bằng chứng xuất bản thiếu digest nội dung thực thi bất biến (published_digest) — không tính lại từ caption hiện hành, giữ BLOCKED.',
    };
  }

  if (channel === 'facebook') {
    const validFbLink = isValidFacebookPostUrl(url);
    if (!ev.external_id || !validFbLink || ev.visibility_verified !== true) {
      return {
        passed: false,
        reason_code: 'PUBLISH_UNVERIFIED_RECONCILIATION',
        recommended_status: 'BLOCKED',
        needs_reconciliation: true,
        message: 'Bài Facebook thiếu external_id thật, permalink bài viết Facebook hợp lệ (từ chối URL trang chủ/root) hoặc visibility_verified=true — giữ chờ đối soát.',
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
        message: 'Video YouTube thiếu external_id thật hoặc đường dẫn YouTube hợp lệ — giữ chờ đối soát.',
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
        message: 'Video TikTok thiếu external_id thật hoặc đường dẫn TikTok hợp lệ — giữ chờ đối soát.',
      };
    }
    return null;
  }

  if (!ev.external_id || (!url && ev.visibility_verified !== true)) {
    return {
      passed: false,
      reason_code: 'PUBLISH_UNVERIFIED_RECONCILIATION',
      recommended_status: 'BLOCKED',
      needs_reconciliation: true,
      message: 'Thiếu bằng chứng xác minh từ kênh (external_id thật + permalink/visibility_verified) — giữ chờ đối soát.',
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
    'title' | 'goal' | 'expected_output' | 'acceptance_criteria' | 'task_category' | 'tools' | 'output_text' | 'output_files' | 'output_mode'
  > & { id?: string },
  opts?: {
    channelEvidence?: ChannelPublishEvidence | null;
    channelEvidences?: ChannelPublishEvidence[] | null;
    expectedTargets?: ExpectedPublishTarget[];
    expectedTargetCount?: number;
    evidenceLookupError?: boolean;
    outputMode?: TaskOutputMode;
    uploadsDirOverride?: string;
    ffprobePath?: string;
    expectedVideoSha256?: string;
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

  // 1. R04 & C02 — Video / MP4 & ALL required output files verification (NEVER .some()!)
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
        ffprobePath: opts?.ffprobePath,
        expectedSha256: opts?.expectedVideoSha256,
      }),
    );
    // C02: EVERY attached video file MUST pass ffprobe — NEVER pass just because 1 of N was valid!
    const failedVideos = inspections.filter((r) => !r.valid);
    if (failedVideos.length > 0) {
      if (failedVideos.some((r) => r.verifierUnavailable)) {
        return {
          passed: false,
          reason_code: 'VIDEO_VERIFIER_UNAVAILABLE',
          recommended_status: 'BLOCKED',
          needs_reconciliation: true,
          message: failedVideos.find((r) => r.verifierUnavailable)?.reason || 'Thiếu công cụ xác minh video ffprobe — BLOCKED.',
        };
      }
      return {
        passed: false,
        reason_code: 'INVALID_VIDEO_MP4_FILE',
        recommended_status: 'REWORK',
        message: `Một hoặc nhiều tệp video nộp lên không đạt kiểm tra phát được (ffprobe): ${failedVideos.map((i) => i.reason).join(' | ')}`,
      };
    }
  }

  // C02: Verify EVERY attached file in `output_files` exists on disk inside uploadsDir & is valid!
  for (const rawRef of outFiles) {
    const ref = String(rawRef || '').trim();
    if (!ref) continue;
    if (VIDEO_EXT_RE.test(ref)) {
      // Already inspected above if taskRequiresVideoFile; inspect here too if non-video task attached a video file!
      if (!taskRequiresVideoFile(task)) {
        const vidRes = inspectRealVideoFile(ref, {
          uploadsDir: opts?.uploadsDirOverride,
          requireMp4Specifically: false,
          ffprobePath: opts?.ffprobePath,
        });
        if (!vidRes.valid) {
          return {
            passed: false,
            reason_code: vidRes.verifierUnavailable ? 'VIDEO_VERIFIER_UNAVAILABLE' : 'INVALID_VIDEO_MP4_FILE',
            recommended_status: vidRes.verifierUnavailable ? 'BLOCKED' : 'REWORK',
            ...(vidRes.verifierUnavailable ? { needs_reconciliation: true } : {}),
            message: vidRes.reason,
          };
        }
      }
      continue;
    }
    if (IMAGE_EXT_RE.test(ref)) {
      const imgRes = inspectRealScreenshotFile(ref, opts?.uploadsDirOverride);
      if (!imgRes.valid) {
        return {
          passed: false,
          reason_code: 'MISSING_OUTPUT_EVIDENCE',
          recommended_status: 'REWORK',
          message: `Tệp ảnh đầu ra "${ref}" không hợp lệ hoặc không tồn tại trên đĩa: ${imgRes.reason}`,
        };
      }
      continue;
    }
    const { realPath, reason } = resolveUploadRealPath(ref, opts?.uploadsDirOverride);
    if (!realPath) {
      return {
        passed: false,
        reason_code: 'MISSING_OUTPUT_EVIDENCE',
        recommended_status: 'REWORK',
        message: `Tệp đầu ra "${ref}" không tồn tại hoặc không hợp lệ: ${reason || 'không xác minh được'}`,
      };
    }
    let st: fs.Stats;
    try {
      st = fs.statSync(realPath);
    } catch {
      return {
        passed: false,
        reason_code: 'MISSING_OUTPUT_EVIDENCE',
        recommended_status: 'REWORK',
        message: `Không đọc được tệp đầu ra "${ref}".`,
      };
    }
    if (!st.isFile() || st.size <= 0) {
      return {
        passed: false,
        reason_code: 'MISSING_OUTPUT_EVIDENCE',
        recommended_status: 'REWORK',
        message: `Tệp đầu ra "${ref}" rỗng (0 byte) hoặc không phải tệp hợp lệ.`,
      };
    }
  }

  // 2. R03 & C01 — Structured Publish Mode Verification (draft_only vs schedule_only vs publish_real)
  const mode = resolveTaskOutputMode(task, opts?.outputMode);
  if (mode === 'publish_real') {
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
      const outputLooksScheduleOnly = /\b(da len lich|da dat lich|scheduled|cho den gio dang)\b/.test(normOut);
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

    const requiredTargets = Array.isArray(opts?.expectedTargets) ? opts.expectedTargets : [];
    const requiredCount = Math.max(opts?.expectedTargetCount || 0, requiredTargets.length);
    if (requiredCount > 0 && evidences.length < requiredCount) {
      return {
        passed: false,
        reason_code: 'PUBLISH_UNVERIFIED_RECONCILIATION',
        recommended_status: 'BLOCKED',
        needs_reconciliation: true,
        message: `Thiếu bằng chứng xuất bản cho toàn bộ đích bắt buộc theo manifest đã duyệt (${evidences.length}/${requiredCount}) — giữ chờ đối soát.`,
      };
    }

    const requireImmutableDigest = requiredTargets.some((t) => Boolean(t.content_digest));
    // Verify EVERY single evidence record (including immutable digest, real screenshot & non-homepage URL)
    for (const ev of evidences) {
      const failure = verifySingleChannelEvidence(ev, {
        uploadsDirOverride: opts?.uploadsDirOverride,
        expectedTaskId: task.id,
        requireImmutableDigest,
      });
      if (failure) return failure;
    }

    // R03 & C01: Verify EVERY required expectedTarget (from approved manifest!) matches approval_id, task, attempt, account, target & immutable digest!
    for (const req of requiredTargets) {
      const matched = evidences.find((ev) => {
        if (req.approval_id && ev.approval_id !== req.approval_id) return false;
        if (req.task_id && ev.task_id && ev.task_id !== req.task_id) return false;
        if (req.post_id && ev.post_id !== req.post_id) return false;
        if (req.run_id && ev.run_id !== req.run_id) return false;
        if (req.attempt !== undefined && req.attempt !== null && ev.attempt !== req.attempt) return false;
        if (req.channel && ev.channel !== req.channel) return false;
        if (req.account_id && ev.account_id !== req.account_id) return false;
        if (req.target_id && ev.target_id !== req.target_id) return false;
        if (req.content_digest) {
          const evDigest = String(ev.content_digest || ev.claimed_digest || '').trim();
          if (!evDigest || evDigest !== req.content_digest) return false;
        }
        return true;
      });
      if (!matched) {
        return {
          passed: false,
          reason_code: 'EVIDENCE_MISMATCH',
          recommended_status: 'BLOCKED',
          needs_reconciliation: true,
          message: `Không tìm thấy bằng chứng khớp đầy đủ cho đích bắt buộc trong manifest đã duyệt (approval=${req.approval_id || '*'}, channel=${req.channel || '*'}, post=${req.post_id || '*'}, account=${req.account_id || '*'}, target=${req.target_id || '*'}, digest=${req.content_digest || '*'}).`,
        };
      }
    }
  } else if (mode === 'schedule_only') {
    // C01: Strict schedule_only verification — requires persisted scheduled DB record(s), NOT AI text alone!
    if (opts?.evidenceLookupError) {
      return {
        passed: false,
        reason_code: 'EVIDENCE_LOOKUP_ERROR',
        recommended_status: 'BLOCKED',
        needs_reconciliation: true,
        message: 'Lỗi truy vấn trạng thái lịch đăng từ cơ sở dữ liệu — chặn đóng phiếu.',
      };
    }
    const evidences: ChannelPublishEvidence[] = Array.isArray(opts?.channelEvidences)
      ? opts.channelEvidences
      : opts?.channelEvidence
      ? [opts.channelEvidence]
      : [];
    const requiredTargets = Array.isArray(opts?.expectedTargets) ? opts.expectedTargets : [];
    const requiredCount = Math.max(opts?.expectedTargetCount || 0, requiredTargets.length, 1);

    if (evidences.length < requiredCount) {
      return {
        passed: false,
        reason_code: 'MISSING_SCHEDULE_EVIDENCE',
        recommended_status: 'BLOCKED',
        needs_reconciliation: true,
        message: `Phiếu chế độ lên lịch (schedule_only) thiếu bản ghi lịch đã lưu trên máy chủ (${evidences.length}/${requiredCount}) — không chấp nhận chỉ văn bản AI báo "đã lên lịch".`,
      };
    }
    for (const ev of evidences) {
      if (ev.status !== 'scheduled' && ev.status !== 'published' && ev.status !== 'done') {
        return {
          passed: false,
          reason_code: 'MISSING_SCHEDULE_EVIDENCE',
          recommended_status: 'BLOCKED',
          needs_reconciliation: true,
          message: `Bản ghi lịch ở trạng thái "${ev.status || 'trống'}" (chưa được lên lịch hợp lệ).`,
        };
      }
      if (ev.status === 'scheduled' && (!ev.scheduled_at || Number.isNaN(new Date(ev.scheduled_at).getTime()))) {
        return {
          passed: false,
          reason_code: 'MISSING_SCHEDULE_EVIDENCE',
          recommended_status: 'BLOCKED',
          needs_reconciliation: true,
          message: 'Bản ghi lịch thiếu thời gian dự kiến (scheduled_at) hợp lệ.',
        };
      }
    }
    for (const req of requiredTargets) {
      const matched = evidences.find((ev) => {
        if (req.approval_id && ev.approval_id && ev.approval_id !== req.approval_id) return false;
        if (req.post_id && ev.post_id !== req.post_id) return false;
        if (req.channel && ev.channel !== req.channel) return false;
        if (req.account_id && ev.account_id !== req.account_id) return false;
        if (req.target_id && ev.target_id !== req.target_id) return false;
        return true;
      });
      if (!matched) {
        return {
          passed: false,
          reason_code: 'EVIDENCE_MISMATCH',
          recommended_status: 'BLOCKED',
          needs_reconciliation: true,
          message: `Thiếu bản ghi lịch khớp đích bắt buộc (channel=${req.channel || '*'}, post=${req.post_id || '*'}, target=${req.target_id || '*'}).`,
        };
      }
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
 * F04 & R03: Strict Reviewer verdict parser bound to execution health & output version hash.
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
  reason_code: 'VERIFIED' | 'REVIEWER_VERDICT_INVALID' | 'REVIEWER_RUN_FAILED' | 'OUTPUT_HASH_MISSING' | 'OUTPUT_VERSION_MISMATCH';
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
  if (meta?.expectedOutputHash) {
    const providedHash = String(meta.outputHash || '').trim();
    if (!providedHash) {
      return {
        pass: false,
        reason_code: 'OUTPUT_HASH_MISSING',
        note: 'Kết luận AI Reviewer thiếu output_hash của phiên bản đầu ra — không chấp nhận nghiệm thu ĐẠT.',
      };
    }
    if (providedHash !== meta.expectedOutputHash) {
      return {
        pass: false,
        reason_code: 'OUTPUT_VERSION_MISMATCH',
        note: 'Kết luận AI Reviewer không khớp phiên bản đầu ra hiện hành của phiếu — cần kiểm tra lại.',
      };
    }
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
 * F04 & R03: Strict AI CEO review decision resolver bound to execution health & output version hash.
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
    | 'OUTPUT_HASH_MISSING'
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
  if (params.expectedOutputHash) {
    const providedHash = String(params.outputHash || '').trim();
    if (!providedHash) {
      return {
        outcome: 'blocked',
        reason_code: 'OUTPUT_HASH_MISSING',
        note: 'Quyết định của AI CEO thiếu output_hash phiên bản đầu ra — giữ trạng thái BLOCKED, không tự đóng COMPLETED.',
      };
    }
    if (providedHash !== params.expectedOutputHash) {
      return {
        outcome: 'blocked',
        reason_code: 'OUTPUT_VERSION_MISMATCH',
        note: 'Quyết định của AI CEO không khớp phiên bản đầu ra hiện hành — giữ trạng thái BLOCKED.',
      };
    }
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
