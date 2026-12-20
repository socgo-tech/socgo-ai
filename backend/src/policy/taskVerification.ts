/**
 * SOCGO AI CEO 2.0 — Step 07.2, 07.3 & 07.4/48 (R03, R04, C01, C02, D01, D02):
 * Structured Evidence-Based Publish Verification, Real Image & Video Decoding,
 * Strict Permalink Validation & Output/Run-Bound Verdicts
 *
 * Guarantees:
 * - D01 (Mandatory Approval & Immutable Manifest):
 *   + Missing required approval manifest, approval_id, attempt (>0), account_id, target_id,
 *     or immutable content_digest on `publish_real` ALWAYS returns BLOCKED — NEVER falls back to PASS!
 *   + `schedule_only` requires persisted schedule record matching task_id, approval_id,
 *     version content_digest, account_id, target_id, AND exact scheduled_at epoch!
 * - D02 (Real Media Decoding, Strict Permalink & Run-Bound Verdicts):
 *   + Images are decoded via BOTH pure-Node structural/CRC32/zlib-IDAT/IEND/SOF-EOI parser
 *     AND real `ffprobe -v error -count_frames` — 32-byte fake PNGs and truncated JPEGs ALWAYS FAIL!
 *   + Browser jobs CANNOT pass on an arbitrary screenshot alone — MUST have BOTH immutable
 *     `authorized_digest` AND a valid non-homepage Facebook post permalink!
 *   + Facebook, YouTube, AND TikTok permalinks are validated strictly against actual post/video
 *     URL patterns and `external_id` (homepage URLs, bare page/channel/profile roots, mismatched IDs,
 *     and pending `tt:*` IDs ALWAYS FAIL!).
 *   + Reviewer & CEO verdicts require `runOk === true` (when enforced on real endpoints),
 *     exact `output_hash`, AND exact latest succeeded `run_id`/`attempt`!
 */
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import zlib from 'node:zlib';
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
  | 'IMAGE_VERIFIER_UNAVAILABLE'
  | 'MISSING_EXECUTION_MANIFEST'
  | 'MISSING_EXECUTION_DIGEST'
  | 'MISSING_AUTHORIZED_DIGEST'
  | 'MISSING_SCHEDULE_EVIDENCE'
  | 'SCHEDULE_NOT_PUBLISHED'
  | 'PUBLISH_UNVERIFIED_RECONCILIATION'
  | 'EVIDENCE_MISMATCH'
  | 'SIMULATED_NOT_REAL_PUBLISH'
  | 'EVIDENCE_LOOKUP_ERROR'
  | 'INTERNAL_INSTRUCTIONS_LEAKED'
  | 'REVIEWER_VERDICT_INVALID'
  | 'REVIEWER_RUN_FAILED'
  | 'RUN_LOOKUP_ERROR'
  | 'MISSING_VALID_TASK_RUN'
  | 'RUN_ATTEMPT_MISMATCH'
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
  scheduled_at?: string | null;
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
  scheduled_digest?: string | null;
  claimed_digest?: string | null;
  authorized_digest?: string | null;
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
const IMAGE_EXT_RE = /\.(png|jpe?g|webp)(\?.*)?$/i;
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

const OUTPUT_MODE_RANK: Record<TaskOutputMode, number> = {
  draft_only: 0,
  schedule_only: 1,
  publish_real: 2,
};

export function outputModeRank(mode: TaskOutputMode): number {
  return OUTPUT_MODE_RANK[mode] ?? 2;
}

export function stricterOutputMode(
  a: TaskOutputMode,
  b?: TaskOutputMode | null,
): TaskOutputMode {
  if (!b) return a;
  return outputModeRank(b) > outputModeRank(a) ? b : a;
}

/**
 * R03, D01 & H02: Structured task output mode resolution (`draft_only` | `schedule_only` | `publish_real`).
 * - Recognizes scheduling tasks like "Lên lịch bài Fanpage" / "Lên lịch đăng bài" -> `schedule_only`.
 * - NEVER silently defaults to `draft_only` when task metadata is missing/empty OR when publish tools are attached!
 */
export function resolveTaskOutputMode(
  task: Pick<Task, 'title' | 'goal' | 'expected_output' | 'acceptance_criteria' | 'tools' | 'output_mode'> & {
    task_category?: string | null;
  },
  explicitOutputMode?: TaskOutputMode,
): TaskOutputMode {
  if (explicitOutputMode) return explicitOutputMode;
  if (task.output_mode === 'draft_only' || task.output_mode === 'schedule_only' || task.output_mode === 'publish_real') {
    return task.output_mode;
  }

  const hay = normVi(
    `${task.title || ''} ${task.goal || ''} ${task.expected_output || ''} ${task.acceptance_criteria || ''}`,
  ).trim();
  const tools = Array.isArray(task.tools) ? task.tools.map((t) => String(t || '').toLowerCase().trim()) : [];
  const hasPublishTool = tools.some((t) => PUBLISH_TOOLS.has(t));

  // H02: Missing all task metadata -> fail-closed (NEVER default to draft_only when data is missing!)
  if (!hay) {
    return 'publish_real';
  }

  if (/\b(chi viet nhap|chi tao ban nhap|chi soan noi dung|soan nhap|draft only|draft_only)\b/.test(hay)) {
    return 'draft_only';
  }

  // H02: Recognize scheduling tasks ("Lên lịch bài Fanpage", "Lên lịch đăng bài", "Đặt lịch...", "Hẹn giờ...")
  const asksSchedule = /\b(len lich|dat lich|hen gio|hen lich|schedule|schedule_only)\b/.test(hay);
  const asksImmediatePublish = /\b(dang ngay|publish now|publish_real|dang bai that|xuat ban ngay)\b/.test(hay);
  if (asksSchedule && !asksImmediatePublish) {
    return 'schedule_only';
  }

  const asksPublish = /\b(dang bai|dang facebook|dang fanpage|dang len|xuat ban|publish|dang video len youtube|dang video len tiktok|dang nhom|post to facebook|post to page)\b/.test(
    hay,
  );
  const pureDrafting =
    /^\s*(soan|viet)\s+(caption|noi dung|bai|kich ban)/.test(normVi(task.title || '')) &&
    !hasPublishTool &&
    !/\b(dang bai that|xuat ban len|dang len fanpage|dang len page|publish)\b/.test(hay);

  if (!pureDrafting && (asksPublish || hasPublishTool)) {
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
 * R03 & R04: Deterministic hash of a task's current output (text + real file hashes when available).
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

// IEEE 802.3 CRC32 table for strict PNG chunk validation (D02-1)
const CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[n] = c >>> 0;
  }
  return tbl;
})();

function crc32Bytes(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function validatePngStructure(buf: Buffer): { ok: boolean; width?: number; height?: number; reason?: string } {
  const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    return { ok: false, reason: 'Thiếu chữ ký PNG hợp lệ hoặc tệp quá ngắn.' };
  }
  let offset = 8;
  let sawIhdr = false;
  let sawIend = false;
  let width = 0;
  let height = 0;
  const idatChunks: Buffer[] = [];

  while (offset + 12 <= buf.length) {
    const chunkLen = buf.readUInt32BE(offset);
    const chunkType = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkLen;
    const crcEnd = dataEnd + 4;
    if (crcEnd > buf.length) {
      return { ok: false, reason: `Chunk PNG "${chunkType}" bị cắt cụt (vượt kích thước tệp).` };
    }
    const expectedCrc = buf.readUInt32BE(dataEnd);
    const actualCrc = crc32Bytes(buf.subarray(offset + 4, dataEnd));
    if (actualCrc !== expectedCrc) {
      return { ok: false, reason: `Chunk PNG "${chunkType}" sai mã kiểm tra CRC32 (tệp giả/hỏng).` };
    }
    const data = buf.subarray(dataStart, dataEnd);
    if (!sawIhdr) {
      if (chunkType !== 'IHDR' || chunkLen !== 13) {
        return { ok: false, reason: 'PNG thiếu chunk IHDR hợp lệ ở đầu tệp.' };
      }
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (width <= 0 || height <= 0) {
        return { ok: false, reason: 'Kích thước ảnh PNG (width/height) không hợp lệ.' };
      }
      sawIhdr = true;
    } else if (chunkType === 'IDAT') {
      idatChunks.push(data);
    } else if (chunkType === 'IEND') {
      sawIend = true;
      break;
    }
    offset = crcEnd;
  }

  if (!sawIhdr || !sawIend || idatChunks.length === 0) {
    return { ok: false, reason: 'PNG thiếu dữ liệu ảnh IDAT hoặc thiếu chunk kết thúc IEND (tệp header giả).' };
  }
  try {
    const rawPixels = zlib.inflateSync(Buffer.concat(idatChunks));
    if (rawPixels.length === 0) {
      return { ok: false, reason: 'Luồng ảnh PNG IDAT giải nén ra 0 byte.' };
    }
  } catch {
    return { ok: false, reason: 'Luồng dữ liệu nén IDAT của ảnh PNG bị lỗi (zlib inflate thất bại).' };
  }
  return { ok: true, width, height };
}

function validateJpegStructure(buf: Buffer): { ok: boolean; width?: number; height?: number; reason?: string } {
  if (buf.length < 20 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    return { ok: false, reason: 'Thiếu header SOI của ảnh JPEG.' };
  }
  let offset = 2;
  let width = 0;
  let height = 0;
  let sawSof = false;
  let sawSos = false;
  let sawEoi = false;

  while (offset + 2 <= buf.length) {
    if (buf[offset] !== 0xff) {
      return { ok: false, reason: 'Cấu trúc marker JPEG không hợp lệ.' };
    }
    while (offset < buf.length && buf[offset] === 0xff) offset += 1;
    if (offset >= buf.length) break;
    const marker = buf[offset];
    offset += 1;
    if (marker === 0xd9) {
      sawEoi = true;
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      continue;
    }
    if (offset + 2 > buf.length) {
      return { ok: false, reason: 'Marker JPEG bị cắt cụt.' };
    }
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buf.length) {
      return { ok: false, reason: 'Độ dài segment JPEG vượt kích thước tệp (tệp bị cắt cụt).' };
    }
    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
    if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
      if (segLen >= 7) {
        height = buf.readUInt16BE(offset + 3);
        width = buf.readUInt16BE(offset + 5);
        sawSof = width > 0 && height > 0;
      }
    }
    if (marker === 0xda) {
      sawSos = true;
      // Scan compressed entropy stream for EOI (FF D9)
      for (let i = offset + segLen; i < buf.length - 1; i++) {
        if (buf[i] === 0xff && buf[i + 1] === 0xd9) {
          sawEoi = true;
          break;
        }
      }
      break;
    }
    offset += segLen;
  }

  if (!sawSof || !sawSos || !sawEoi) {
    return { ok: false, reason: 'Ảnh JPEG bị cắt cụt (thiếu SOF/SOS hoặc mã kết thúc EOI FF D9).' };
  }
  return { ok: true, width, height };
}

function validateWebpStructure(buf: Buffer): { ok: boolean; reason?: string } {
  if (
    buf.length < 24 ||
    buf.subarray(0, 4).toString('ascii') !== 'RIFF' ||
    buf.subarray(8, 12).toString('ascii') !== 'WEBP'
  ) {
    return { ok: false, reason: 'Header RIFF/WEBP không hợp lệ.' };
  }
  const riffSize = buf.readUInt32LE(4);
  if (riffSize + 8 > buf.length) {
    return { ok: false, reason: 'Tệp WebP bị cắt cụt (nhỏ hơn kích thước khai báo trong RIFF).' };
  }
  const chunk = buf.subarray(12, 16).toString('ascii');
  if (!['VP8 ', 'VP8L', 'VP8X'].includes(chunk)) {
    return { ok: false, reason: `Chunk WebP "${chunk}" không hợp lệ.` };
  }
  return { ok: true };
}

/**
 * Step 07.4/48 (D02-1): Real image decoding verification (NOT magic bytes alone!).
 * Runs BOTH strict binary format/zlib/CRC/EOI validation AND real `ffprobe -v error -count_frames`
 * decoding. Rejects 32-byte fake PNG headers, truncated JPEGs, corrupt WebP, 0-byte files, and symlinks!
 */
export function inspectRealScreenshotFile(
  screenshotRef: string,
  uploadsDirOverride?: string,
  ffprobePath?: string,
): {
  valid: boolean;
  verifierUnavailable?: boolean;
  reason: string;
  format?: 'png' | 'jpeg' | 'webp';
  width?: number;
  height?: number;
  sizeBytes?: number;
} {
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
  if (!stat.isFile() || stat.size < 20) {
    return { valid: false, reason: 'Ảnh chụp xác minh rỗng hoặc quá nhỏ, không có giá trị chứng minh.' };
  }

  let buf: Buffer;
  try {
    buf = fs.readFileSync(realPath);
  } catch {
    return { valid: false, reason: 'Không thể đọc nội dung tệp ảnh xác minh.' };
  }

  let detectedFormat: 'png' | 'jpeg' | 'webp' | null = null;
  let parsedWidth: number | undefined;
  let parsedHeight: number | undefined;

  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    const pngCheck = validatePngStructure(buf);
    if (!pngCheck.ok) {
      return { valid: false, reason: `Giải mã PNG thất bại: ${pngCheck.reason}` };
    }
    detectedFormat = 'png';
    parsedWidth = pngCheck.width;
    parsedHeight = pngCheck.height;
  } else if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    const jpgCheck = validateJpegStructure(buf);
    if (!jpgCheck.ok) {
      return { valid: false, reason: `Giải mã JPEG thất bại: ${jpgCheck.reason}` };
    }
    detectedFormat = 'jpeg';
    parsedWidth = jpgCheck.width;
    parsedHeight = jpgCheck.height;
  } else if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    const webpCheck = validateWebpStructure(buf);
    if (!webpCheck.ok) {
      return { valid: false, reason: `Giải mã WebP thất bại: ${webpCheck.reason}` };
    }
    detectedFormat = 'webp';
  } else {
    return { valid: false, reason: 'Tệp ảnh chụp xác minh không phải định dạng ảnh PNG/JPEG/WebP hợp lệ.' };
  }

  // Secondary real decode via ffprobe (libavcodec frame decode) — fail-closed if unavailable or decode error!
  const ffprobeBin = resolveFfprobeBinary(ffprobePath);
  if (!ffprobeBin) {
    return {
      valid: false,
      verifierUnavailable: true,
      reason: 'Thiếu bộ giải mã ảnh (ffprobe) — chặn xác minh ảnh (BLOCKED), không mặc định PASS.',
    };
  }
  const probe = spawnSync(
    ffprobeBin,
    ['-v', 'error', '-count_frames', '-show_format', '-show_streams', '-of', 'json', realPath],
    { encoding: 'utf8', timeout: 10_000, windowsHide: true },
  );
  if (probe.error) {
    const code = (probe.error as NodeJS.ErrnoException).code;
    return {
      valid: false,
      verifierUnavailable: true,
      reason: `Không chạy được bộ giải mã ảnh ffprobe (${code || probe.error.message}) — chặn xác minh.`,
    };
  }
  const stderrTrim = String(probe.stderr || '').trim();
  if (probe.status !== 0 || stderrTrim.length > 0) {
    return {
      valid: false,
      reason: `Bộ giải mã ảnh (ffprobe) báo lỗi trên tệp "${path.basename(realPath)}": ${stderrTrim || `exit=${probe.status}`}`,
    };
  }
  let parsed: {
    streams?: Array<{
      codec_type?: string;
      width?: number;
      height?: number;
      nb_read_frames?: string | number;
    }>;
  };
  try {
    parsed = JSON.parse(String(probe.stdout || '{}'));
  } catch {
    return { valid: false, reason: 'ffprobe không trả về JSON hợp lệ khi giải mã ảnh.' };
  }
  const imgStream = (Array.isArray(parsed.streams) ? parsed.streams : []).find(
    (s) => s.codec_type === 'video' && Number(s.width || 0) > 0 && Number(s.height || 0) > 0,
  );
  if (!imgStream) {
    return { valid: false, reason: `Không giải mã được khung hình ảnh hợp lệ từ "${path.basename(realPath)}".` };
  }
  const readFrames = Number(imgStream.nb_read_frames ?? 1);
  if (Number.isFinite(readFrames) && readFrames <= 0) {
    return { valid: false, reason: `Ảnh "${path.basename(realPath)}" giải mã ra 0 khung hình.` };
  }

  const width = Number(imgStream.width || parsedWidth || 0);
  const height = Number(imgStream.height || parsedHeight || 0);
  return {
    valid: true,
    reason: `Ảnh ${detectedFormat.toUpperCase()} (${width}x${height}) giải mã hợp lệ.`,
    format: detectedFormat,
    width,
    height,
    sizeBytes: stat.size,
  };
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
 * Step 07.3 & 07.4/48 (C01 & D02-4): Validates that a Facebook URL points to a SPECIFIC published
 * post/media permalink (rejecting homepage & bare page/group/profile roots), and when `expectedExternalId`
 * contains a numeric post ID, verifies the URL references that exact post ID!
 */
export function isValidFacebookPostUrl(rawUrl?: string | null, expectedExternalId?: string | null): boolean {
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

  let matchedValidPattern = false;
  let extractedPostToken = '';

  if (lowerPath === '/permalink.php' || lowerPath === '/story.php') {
    const fbid = parsed.searchParams.get('story_fbid') || '';
    const id = parsed.searchParams.get('id') || '';
    if (fbid && id) {
      matchedValidPattern = true;
      extractedPostToken = fbid;
    }
  } else if (lowerPath === '/photo' || lowerPath === '/photo.php') {
    const fbid = parsed.searchParams.get('fbid') || '';
    if (fbid) {
      matchedValidPattern = true;
      extractedPostToken = fbid;
    }
  } else {
    const m1 = /^\/[^/]+\/(?:posts|videos|photos)\/([^/]+)/i.exec(pathname);
    const m2 = /^\/groups\/[^/]+\/(?:posts|permalink)\/([^/]+)/i.exec(pathname);
    const m3 = /^\/(?:permalink|reel|videos)\/([^/]+)/i.exec(pathname);
    const m4 = /^\/share\/(?:p|v|r)\/([^/]+)/i.exec(pathname);
    const m5 = /^\/(\d+_\d+)$/.exec(pathname);
    if (m1) {
      matchedValidPattern = true;
      extractedPostToken = m1[1];
    } else if (m2) {
      matchedValidPattern = true;
      extractedPostToken = m2[1];
    } else if (m3) {
      matchedValidPattern = true;
      extractedPostToken = m3[1];
    } else if (m4) {
      matchedValidPattern = true;
      extractedPostToken = m4[1];
    } else if (m5) {
      matchedValidPattern = true;
      extractedPostToken = m5[1];
    }
  }

  if (!matchedValidPattern) return false;

  const exp = String(expectedExternalId || '').trim();
  if (exp) {
    if (isSimulatedExternalId(exp)) return false;
    const mComp = /^\d+_(\d+)$/.exec(exp);
    const expectedPostNumeric = mComp ? mComp[1] : /^\d+$/.test(exp) ? exp : '';
    if (expectedPostNumeric) {
      // Allow pfbid... opaque tokens only when URL does not contain a conflicting numeric post ID;
      // if extracted token is numeric or composite, it MUST match expectedExternalId / expectedPostNumeric!
      if (/^\d+$/.test(extractedPostToken) && extractedPostToken !== expectedPostNumeric && extractedPostToken !== exp) {
        return false;
      }
      if (/^\d+_\d+$/.test(extractedPostToken) && extractedPostToken !== exp && !extractedPostToken.endsWith(`_${expectedPostNumeric}`)) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Step 07.4/48 (D02-4): Strictly validates YouTube published video/Shorts/Live URLs.
 * Rejects homepage (`/`), channel/handle roots (`/@socgo`, `/channel/...`), and mismatched video IDs!
 */
export function isValidYouTubeVideoUrl(rawUrl?: string | null, expectedVideoId?: string | null): boolean {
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
  const pathname = parsed.pathname.replace(/\/+$/, '') || '/';

  let extractedId = '';
  if (host === 'youtu.be') {
    const m = /^\/([A-Za-z0-9_-]{6,32})$/.exec(pathname);
    if (m) extractedId = m[1];
  } else if (/^(www\.|m\.)?youtube\.com$/.test(host)) {
    if (pathname === '/watch') {
      const v = String(parsed.searchParams.get('v') || '').trim();
      if (/^[A-Za-z0-9_-]{6,32}$/.test(v)) extractedId = v;
    } else {
      const m = /^\/(?:shorts|live|embed)\/([A-Za-z0-9_-]{6,32})$/.exec(pathname);
      if (m) extractedId = m[1];
    }
  } else {
    return false;
  }

  if (!extractedId) return false;
  const exp = String(expectedVideoId || '').trim();
  if (exp) {
    if (isSimulatedExternalId(exp)) return false;
    if (extractedId !== exp) return false;
  }
  return true;
}

/**
 * Step 07.4/48 (D02-4): Strictly validates TikTok published video/photo URLs.
 * Rejects homepage (`/`), profile roots (`/@socgo`), pending `tt:*` publish IDs, and mismatched video IDs!
 */
export function isValidTikTokVideoUrl(rawUrl?: string | null, expectedVideoId?: string | null): boolean {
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
  if (!/^(www\.|m\.)?tiktok\.com$/.test(host)) return false;

  const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
  const m = /^\/@[^/]+\/(?:video|photo)\/(\d+)$/i.exec(pathname);
  if (!m) return false;
  const extractedId = m[1];

  const exp = String(expectedVideoId || '').trim();
  if (exp) {
    if (isSimulatedExternalId(exp) || /^tt:/i.test(exp)) return false;
    if (extractedId !== exp) return false;
  }
  return true;
}

/**
 * Hotfix B07.4a (H03): Strictly verifies that a Facebook post permalink belongs to the EXACT
 * approved target (Group A vs Group B, Page A vs Page B, Profile ID A vs Profile ID B).
 * Unverifiable opaque URLs (e.g. `/share/p/...` or `/reel/...` without target owner) return `matched: false`
 * so the job/task stays in reconciliation (`pending_review` / `BLOCKED`) and NEVER passes or auto-retries!
 */
export function doesFacebookPermalinkMatchTarget(
  resultUrl?: string | null,
  expectedTarget?: string | null,
): { matched: boolean; reason: string } {
  const rawUrl = String(resultUrl || '').trim();
  const rawTarget = String(expectedTarget || '').trim();
  if (!rawUrl || !isValidFacebookPostUrl(rawUrl)) {
    return { matched: false, reason: 'Permalink bài viết Facebook không hợp lệ hoặc bị trống.' };
  }
  if (!rawTarget) {
    return { matched: false, reason: 'Thiếu thông tin đích đăng (target) đã phê duyệt để đối chiếu.' };
  }

  let resParsed: URL;
  try {
    resParsed = new URL(rawUrl);
  } catch {
    return { matched: false, reason: 'Không phân tích được URL kết quả Facebook.' };
  }
  const resPath = resParsed.pathname.replace(/\/+$/, '') || '/';
  const resLowerPath = resPath.toLowerCase();

  const mResGroup = /^\/groups\/([^/]+)\/(?:posts|permalink)\/[^/]+/i.exec(resPath);
  const resGroup = mResGroup ? mResGroup[1].toLowerCase() : null;

  let resOwner: string | null = null;
  if (!resGroup) {
    if (resLowerPath === '/permalink.php' || resLowerPath === '/story.php') {
      resOwner = String(resParsed.searchParams.get('id') || '').trim().toLowerCase() || null;
    } else {
      const mOwnerPath = /^\/([^/]+)\/(?:posts|videos|photos)\/[^/]+/i.exec(resPath);
      const mComposite = /^\/(\d+)_\d+$/.exec(resPath);
      if (mOwnerPath && mOwnerPath[1].toLowerCase() !== 'groups') {
        resOwner = mOwnerPath[1].toLowerCase();
      } else if (mComposite) {
        resOwner = mComposite[1].toLowerCase();
      }
    }
  }

  if (/^https?:\/\//i.test(rawTarget)) {
    let tgtParsed: URL;
    try {
      tgtParsed = new URL(rawTarget);
    } catch {
      return { matched: false, reason: `Đích Facebook "${rawTarget}" không hợp lệ.` };
    }
    const tgtPath = tgtParsed.pathname.replace(/\/+$/, '') || '/';
    const tgtLowerPath = tgtPath.toLowerCase();

    const mTgtGroup = /^\/groups\/([^/]+)/i.exec(tgtPath);
    if (mTgtGroup) {
      const expectedGroup = mTgtGroup[1].toLowerCase();
      if (!resGroup) {
        return {
          matched: false,
          reason: `Permalink "${rawUrl}" không xác minh được thuộc đúng nhóm Facebook đã duyệt (/groups/${expectedGroup}) — giữ chờ đối soát.`,
        };
      }
      if (resGroup !== expectedGroup) {
        return {
          matched: false,
          reason: `Permalink thuộc nhóm "/groups/${resGroup}", KHÔNG khớp nhóm đã phê duyệt "/groups/${expectedGroup}" — chặn nghiệm thu chờ đối soát.`,
        };
      }
      return { matched: true, reason: `Permalink khớp đúng nhóm Facebook /groups/${expectedGroup}.` };
    }

    if (tgtLowerPath === '/profile.php') {
      const expectedId = String(tgtParsed.searchParams.get('id') || '').trim().toLowerCase();
      if (!expectedId) {
        return { matched: false, reason: 'URL trang cá nhân đích thiếu tham số id.' };
      }
      if (resGroup || !resOwner || resOwner !== expectedId) {
        return {
          matched: false,
          reason: `Permalink "${rawUrl}" không khớp tài khoản Facebook đích (id=${expectedId}) — giữ chờ đối soát.`,
        };
      }
      return { matched: true, reason: `Permalink khớp đúng tài khoản Facebook id=${expectedId}.` };
    }

    const mTgtOwner = /^\/([^/]+)$/.exec(tgtPath);
    if (
      mTgtOwner &&
      !['groups', 'watch', 'share', 'reel', 'permalink', 'permalink.php', 'story.php'].includes(
        mTgtOwner[1].toLowerCase(),
      )
    ) {
      const expectedOwner = mTgtOwner[1].toLowerCase();
      if (resGroup || !resOwner || resOwner !== expectedOwner) {
        return {
          matched: false,
          reason: `Permalink "${rawUrl}" không khớp trang/tài khoản đích "/${expectedOwner}" — giữ chờ đối soát.`,
        };
      }
      return { matched: true, reason: `Permalink khớp đúng trang/tài khoản /${expectedOwner}.` };
    }

    return { matched: false, reason: `Không xác định được đích cụ thể từ URL "${rawTarget}" — giữ chờ đối soát.` };
  }

  if (/^\d+$/.test(rawTarget)) {
    const expId = rawTarget.toLowerCase();
    if (resGroup === expId || resOwner === expId) {
      return { matched: true, reason: `Permalink khớp đúng ID đích ${expId}.` };
    }
    return {
      matched: false,
      reason: `Permalink "${rawUrl}" không khớp ID đích đã duyệt (${expId}) — giữ chờ đối soát.`,
    };
  }

  return { matched: false, reason: `Không thể đối chiếu permalink "${rawUrl}" với đích "${rawTarget}" — giữ chờ đối soát.` };
}

function verifySingleChannelEvidence(
  ev: ChannelPublishEvidence,
  opts?: { uploadsDirOverride?: string; expectedTaskId?: string; ffprobePath?: string },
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

  // D01: Mandatory approval_id, attempt (>0), account_id & target_id on EVERY publish_real evidence!
  if (!String(ev.approval_id || '').trim()) {
    return {
      passed: false,
      reason_code: 'MISSING_EXECUTION_MANIFEST',
      recommended_status: 'BLOCKED',
      needs_reconciliation: true,
      message: 'Bằng chứng xuất bản thiếu approval_id đã phê duyệt — tuyệt đối không fallback sang PASS.',
    };
  }
  if (!Number.isInteger(Number(ev.attempt)) || Number(ev.attempt) <= 0) {
    return {
      passed: false,
      reason_code: 'EVIDENCE_MISMATCH',
      recommended_status: 'BLOCKED',
      needs_reconciliation: true,
      message: 'Bằng chứng xuất bản thiếu số lượt thực thi hợp lệ (attempt >= 1) — giữ BLOCKED.',
    };
  }
  if (!String(ev.account_id || '').trim() || !String(ev.target_id || '').trim()) {
    return {
      passed: false,
      reason_code: 'EVIDENCE_MISMATCH',
      recommended_status: 'BLOCKED',
      needs_reconciliation: true,
      message: 'Bằng chứng xuất bản thiếu account_id hoặc target_id thực tế — giữ BLOCKED.',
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
    // D02-2 & D02-3: Browser MUST have persisted real `authorized_digest`! Missing -> BLOCKED!
    const authorizedDigest = String(ev.authorized_digest || '').trim();
    if (!authorizedDigest) {
      return {
        passed: false,
        reason_code: 'MISSING_AUTHORIZED_DIGEST',
        recommended_status: 'BLOCKED',
        needs_reconciliation: true,
        message: 'Công việc trình duyệt thiếu authorized_digest đã lưu từ /authorize — chặn nghiệm thu (BLOCKED).',
      };
    }
    const claimedDigest = String(ev.claimed_digest || '').trim();
    if (claimedDigest && claimedDigest !== authorizedDigest) {
      return {
        passed: false,
        reason_code: 'EVIDENCE_MISMATCH',
        recommended_status: 'BLOCKED',
        needs_reconciliation: true,
        message: 'claimed_digest không khớp authorized_digest của công việc trình duyệt — chặn nghiệm thu (BLOCKED).',
      };
    }
    // D02-2: Browser CANNOT pass solely on an arbitrary screenshot! Valid post permalink is MANDATORY!
    if (!isValidFacebookPostUrl(url, ev.external_id)) {
      return {
        passed: false,
        reason_code: 'PUBLISH_UNVERIFIED_RECONCILIATION',
        recommended_status: 'BLOCKED',
        needs_reconciliation: true,
        message: url
          ? `Đường dẫn kết quả Browser "${url}" không phải permalink bài viết Facebook hợp lệ (từ chối URL trang chủ/root trang).`
          : 'Công việc trình duyệt thiếu permalink bài viết Facebook hợp lệ — không nghiệm thu chỉ dựa vào screenshot.',
      };
    }
    // H03: Verify permalink strictly belongs to the EXACT approved target (Group A vs Group B / Page / Profile)!
    const targetMatch = doesFacebookPermalinkMatchTarget(url, ev.target_id);
    if (!targetMatch.matched) {
      return {
        passed: false,
        reason_code: 'EVIDENCE_MISMATCH',
        recommended_status: 'BLOCKED',
        needs_reconciliation: true,
        message: targetMatch.reason,
      };
    }
    // If screenshot_url is provided, decode it with real decoder (reject fake 32B PNG / corrupt JPEG!)
    if (String(ev.screenshot_url || '').trim()) {
      const shotCheck = inspectRealScreenshotFile(ev.screenshot_url!, opts?.uploadsDirOverride, opts?.ffprobePath);
      if (!shotCheck.valid) {
        return {
          passed: false,
          reason_code: shotCheck.verifierUnavailable ? 'IMAGE_VERIFIER_UNAVAILABLE' : 'PUBLISH_UNVERIFIED_RECONCILIATION',
          recommended_status: 'BLOCKED',
          needs_reconciliation: true,
          message: `Ảnh chụp xác minh Browser không hợp lệ (${shotCheck.reason}) — chặn nghiệm thu.`,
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

  // D01-1: Immutable content_digest is ALWAYS MANDATORY on publish_real — NEVER fallback to PASS!
  if (!String(ev.content_digest || '').trim()) {
    return {
      passed: false,
      reason_code: 'MISSING_EXECUTION_DIGEST',
      recommended_status: 'BLOCKED',
      needs_reconciliation: true,
      message: 'Bằng chứng xuất bản thiếu digest nội dung thực thi bất biến (published_digest) — không fallback sang PASS, giữ BLOCKED.',
    };
  }

  if (channel === 'facebook') {
    const validFbLink = isValidFacebookPostUrl(url, ev.external_id);
    if (!ev.external_id || !validFbLink || ev.visibility_verified !== true) {
      return {
        passed: false,
        reason_code: 'PUBLISH_UNVERIFIED_RECONCILIATION',
        recommended_status: 'BLOCKED',
        needs_reconciliation: true,
        message: 'Bài Facebook thiếu external_id thật, permalink bài viết Facebook khớp bài đã đăng hoặc visibility_verified=true — giữ chờ đối soát.',
      };
    }
    return null;
  }

  if (channel === 'youtube') {
    if (!ev.external_id || !isValidYouTubeVideoUrl(url, ev.external_id)) {
      return {
        passed: false,
        reason_code: 'PUBLISH_UNVERIFIED_RECONCILIATION',
        recommended_status: 'BLOCKED',
        needs_reconciliation: true,
        message: 'Video YouTube thiếu external_id thật hoặc permalink video YouTube không khớp bài đã đăng (từ chối URL trang chủ/kênh) — giữ chờ đối soát.',
      };
    }
    return null;
  }

  if (channel === 'tiktok') {
    if (!ev.external_id || /^tt:/i.test(String(ev.external_id)) || !isValidTikTokVideoUrl(url, ev.external_id)) {
      return {
        passed: false,
        reason_code: 'PUBLISH_UNVERIFIED_RECONCILIATION',
        recommended_status: 'BLOCKED',
        needs_reconciliation: true,
        message: 'Video TikTok thiếu external_id thật hoặc permalink video TikTok không khớp bài đã đăng (từ chối URL trang chủ/profile hoặc mã chờ tt:) — giữ chờ đối soát.',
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
    missingApprovalManifest?: boolean;
    manifestOutputMode?: TaskOutputMode | null;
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

  // C02 & D02-1: Verify EVERY attached file in `output_files` exists on disk inside uploadsDir & decodes cleanly!
  for (const rawRef of outFiles) {
    const ref = String(rawRef || '').trim();
    if (!ref) continue;
    if (VIDEO_EXT_RE.test(ref)) {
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
      const imgRes = inspectRealScreenshotFile(ref, opts?.uploadsDirOverride, opts?.ffprobePath);
      if (!imgRes.valid) {
        return {
          passed: false,
          reason_code: imgRes.verifierUnavailable ? 'IMAGE_VERIFIER_UNAVAILABLE' : 'MISSING_OUTPUT_EVIDENCE',
          recommended_status: imgRes.verifierUnavailable ? 'BLOCKED' : 'REWORK',
          ...(imgRes.verifierUnavailable ? { needs_reconciliation: true } : {}),
          message: `Tệp ảnh đầu ra "${ref}" không đạt kiểm tra giải mã thực tế: ${imgRes.reason}`,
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

  // 2. B08.0 — Unconditional fail-closed when manifest / evidence DB lookup failed, EVEN on draft_only!
  // Clean DB query with 0 manifests keeps `evidenceLookupError: false` so legitimate drafts pass unaffected.
  if (opts?.evidenceLookupError) {
    return {
      passed: false,
      reason_code: 'EVIDENCE_LOOKUP_ERROR',
      recommended_status: 'BLOCKED',
      needs_reconciliation: true,
      message: 'Lỗi truy vấn manifest/bằng chứng từ cơ sở dữ liệu — chặn nghiệm thu (BLOCKED) ở mọi chế độ, không được mặc định PASS.',
    };
  }

  // R03, C01, D01 & H02 — Structured Publish Mode Verification (draft_only vs schedule_only vs publish_real)
  // H02: Approved manifest's output_mode can NEVER be downgraded by a weaker task.output_mode!
  const mode = stricterOutputMode(resolveTaskOutputMode(task, opts?.outputMode), opts?.manifestOutputMode);
  if (mode === 'publish_real') {
    if (opts?.missingApprovalManifest) {
      return {
        passed: false,
        reason_code: 'MISSING_EXECUTION_MANIFEST',
        recommended_status: 'BLOCKED',
        needs_reconciliation: true,
        message: 'Thiếu manifest phê duyệt thực thi bắt buộc cho phiếu đăng bài thật — tuyệt đối không fallback sang PASS.',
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

    // Verify EVERY single evidence record (mandatory approval_id, attempt, account, target, immutable digest, real image decode & strict permalink!)
    for (const ev of evidences) {
      const failure = verifySingleChannelEvidence(ev, {
        uploadsDirOverride: opts?.uploadsDirOverride,
        expectedTaskId: task.id,
        ffprobePath: opts?.ffprobePath,
      });
      if (failure) return failure;
    }

    // D01: Verify EVERY required expectedTarget (from immutable approved manifest!) matches ALL 6 fields!
    for (const req of requiredTargets) {
      const matched = evidences.find((ev) => {
        if (req.approval_id && ev.approval_id !== req.approval_id) return false;
        if (req.task_id && ev.task_id !== req.task_id) return false;
        if (req.post_id && ev.post_id !== req.post_id) return false;
        if (req.run_id && ev.run_id !== req.run_id) return false;
        if (req.attempt !== undefined && req.attempt !== null && ev.attempt !== req.attempt) return false;
        if (req.channel && ev.channel !== req.channel) return false;
        if (req.account_id && ev.account_id !== req.account_id) return false;
        if (req.target_id && ev.target_id !== req.target_id) return false;
        if (req.target_id && ev.channel === 'browser') {
          const evUrl = String(ev.permalink_url || ev.result_url || '').trim();
          if (!doesFacebookPermalinkMatchTarget(evUrl, req.target_id).matched) return false;
        }
        if (req.content_digest) {
          const evDigest = String(
            ev.channel === 'browser' ? ev.authorized_digest || '' : ev.content_digest || '',
          ).trim();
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
          message: `Không tìm thấy bằng chứng khớp đầy đủ 6 trường bắt buộc theo manifest đã duyệt (task=${req.task_id || '*'}, approval=${req.approval_id || '*'}, channel=${req.channel || '*'}, post=${req.post_id || '*'}, account=${req.account_id || '*'}, target=${req.target_id || '*'}, digest=${req.content_digest || '*'}).`,
        };
      }
    }
  } else if (mode === 'schedule_only') {
    // D01-5: Strict schedule_only verification — requires persisted schedule record matching
    // task_id, approval_id, version content_digest, account_id, target_id, AND exact approved scheduled_at!
    if (opts?.evidenceLookupError) {
      return {
        passed: false,
        reason_code: 'EVIDENCE_LOOKUP_ERROR',
        recommended_status: 'BLOCKED',
        needs_reconciliation: true,
        message: 'Lỗi truy vấn trạng thái lịch đăng từ cơ sở dữ liệu — chặn đóng phiếu.',
      };
    }
    if (opts?.missingApprovalManifest) {
      return {
        passed: false,
        reason_code: 'MISSING_EXECUTION_MANIFEST',
        recommended_status: 'BLOCKED',
        needs_reconciliation: true,
        message: 'Phiếu lên lịch (schedule_only) thiếu bản duyệt/manifest bắt buộc — chặn đóng phiếu.',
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
      if (task.id && ev.task_id && ev.task_id !== task.id) {
        return {
          passed: false,
          reason_code: 'EVIDENCE_MISMATCH',
          recommended_status: 'BLOCKED',
          needs_reconciliation: true,
          message: `Bản ghi lịch thuộc phiếu "${ev.task_id}", không khớp phiếu hiện tại "${task.id}".`,
        };
      }
      if (ev.status !== 'scheduled' && ev.status !== 'published' && ev.status !== 'done') {
        return {
          passed: false,
          reason_code: 'MISSING_SCHEDULE_EVIDENCE',
          recommended_status: 'BLOCKED',
          needs_reconciliation: true,
          message: `Bản ghi lịch ở trạng thái "${ev.status || 'trống'}" (chưa được lên lịch hợp lệ).`,
        };
      }
      if (ev.status === 'scheduled') {
        if (!ev.scheduled_at || Number.isNaN(new Date(ev.scheduled_at).getTime())) {
          return {
            passed: false,
            reason_code: 'MISSING_SCHEDULE_EVIDENCE',
            recommended_status: 'BLOCKED',
            needs_reconciliation: true,
            message: 'Bản ghi lịch thiếu thời gian dự kiến (scheduled_at) hợp lệ.',
          };
        }
        // H01: Unpublished scheduled post MUST carry its own immutable `scheduled_digest` — NEVER reuse `published_digest`!
        if (!String(ev.scheduled_digest || '').trim()) {
          return {
            passed: false,
            reason_code: 'MISSING_SCHEDULE_EVIDENCE',
            recommended_status: 'BLOCKED',
            needs_reconciliation: true,
            message: 'Bản ghi đặt lịch thiếu scheduled_digest đúng phiên bản (không dùng published_digest cho bài chưa đăng) — giữ BLOCKED.',
          };
        }
      }
    }
    for (const req of requiredTargets) {
      const matched = evidences.find((ev) => {
        if (req.task_id && ev.task_id !== req.task_id) return false;
        if (req.approval_id && ev.approval_id !== req.approval_id) return false;
        if (req.post_id && ev.post_id !== req.post_id) return false;
        if (req.channel && ev.channel !== req.channel) return false;
        if (req.account_id && ev.account_id !== req.account_id) return false;
        if (req.target_id && ev.target_id !== req.target_id) return false;
        if (req.content_digest) {
          // H01: Strictly match `scheduled_digest` for scheduled posts (NEVER `published_digest`),
          // `authorized_digest` for done browser posts, and `content_digest` ONLY for published posts!
          const evDigest = String(
            ev.status === 'scheduled'
              ? ev.scheduled_digest || ''
              : ev.channel === 'browser'
                ? ev.authorized_digest || ''
                : ev.content_digest || '',
          ).trim();
          if (!evDigest || evDigest !== req.content_digest) return false;
        }
        if (req.scheduled_at) {
          const reqEpoch = new Date(req.scheduled_at).getTime();
          const evEpoch = ev.scheduled_at ? new Date(ev.scheduled_at).getTime() : NaN;
          if (!Number.isFinite(reqEpoch) || !Number.isFinite(evEpoch) || reqEpoch !== evEpoch) {
            return false;
          }
        }
        return true;
      });
      if (!matched) {
        return {
          passed: false,
          reason_code: 'EVIDENCE_MISMATCH',
          recommended_status: 'BLOCKED',
          needs_reconciliation: true,
          message: `Thiếu bản ghi lịch khớp đúng phiếu, phê duyệt, phiên bản, đích và thời gian đã duyệt (task=${req.task_id || '*'}, approval=${req.approval_id || '*'}, target=${req.target_id || '*'}, scheduled_at=${req.scheduled_at || '*'}).`,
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
 * F04, R03 & D02-5: Strict Reviewer verdict parser bound to execution health, output version hash, and exact run_id/attempt.
 */
export function resolveReviewerVerdict(
  parsed: { pass?: unknown; note?: unknown } | null | undefined,
  meta?: {
    runOk?: boolean;
    requireRunOk?: boolean;
    timedOut?: boolean;
    outputHash?: string;
    expectedOutputHash?: string;
    runId?: string;
    expectedRunId?: string;
    attempt?: number;
    expectedAttempt?: number;
  },
): {
  pass: boolean;
  reason_code:
    | 'VERIFIED'
    | 'REVIEWER_VERDICT_INVALID'
    | 'REVIEWER_RUN_FAILED'
    | 'RUN_ATTEMPT_MISMATCH'
    | 'OUTPUT_HASH_MISSING'
    | 'OUTPUT_VERSION_MISMATCH';
  note: string;
} {
  if (meta?.timedOut) {
    return {
      pass: false,
      reason_code: 'REVIEWER_RUN_FAILED',
      note: 'AI Reviewer bị quá thời gian (timeout) — không thể nghiệm thu ĐẠT.',
    };
  }
  if (meta?.runOk === false || (meta?.requireRunOk && meta?.runOk !== true)) {
    return {
      pass: false,
      reason_code: 'REVIEWER_RUN_FAILED',
      note: 'Thiếu xác nhận lượt chạy hợp lệ (runOk=true) hoặc lượt chạy gặp lỗi — không thể nghiệm thu ĐẠT.',
    };
  }
  if (meta?.expectedRunId) {
    const gotRun = String(meta.runId || '').trim();
    if (!gotRun || gotRun !== meta.expectedRunId) {
      return {
        pass: false,
        reason_code: 'RUN_ATTEMPT_MISMATCH',
        note: `Kết luận AI Reviewer không khớp lượt xử lý hợp lệ mới nhất (nhận run_id="${gotRun || 'trống'}", kỳ vọng "${meta.expectedRunId}").`,
      };
    }
  }
  if (meta?.expectedAttempt !== undefined && meta.expectedAttempt !== null) {
    if (meta.attempt === undefined || meta.attempt === null || Number(meta.attempt) !== Number(meta.expectedAttempt)) {
      return {
        pass: false,
        reason_code: 'RUN_ATTEMPT_MISMATCH',
        note: `Kết luận AI Reviewer không khớp số lượt xử lý mới nhất (nhận attempt=${meta.attempt ?? 'trống'}, kỳ vọng ${meta.expectedAttempt}).`,
      };
    }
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
 * F04, R03 & D02-5: Strict AI CEO review decision resolver bound to execution health, output version hash, and exact run_id/attempt.
 */
export function resolveCeoTaskDecision(params: {
  decision?: unknown;
  reason?: string;
  ceoReworkCount: number;
  maxCeoRework?: number;
  runOk?: boolean;
  requireRunOk?: boolean;
  timedOut?: boolean;
  outputHash?: string;
  expectedOutputHash?: string;
  runId?: string;
  expectedRunId?: string;
  attempt?: number;
  expectedAttempt?: number;
}): {
  outcome: 'approve' | 'rework' | 'blocked';
  reason_code:
    | 'VERIFIED'
    | 'CEO_VERDICT_MISSING'
    | 'CEO_REWORK_LIMIT_EXCEEDED'
    | 'REVIEWER_RUN_FAILED'
    | 'RUN_ATTEMPT_MISMATCH'
    | 'OUTPUT_HASH_MISSING'
    | 'OUTPUT_VERSION_MISMATCH';
  note: string;
} {
  if (params.timedOut || params.runOk === false || (params.requireRunOk && params.runOk !== true)) {
    return {
      outcome: 'blocked',
      reason_code: 'REVIEWER_RUN_FAILED',
      note: params.timedOut
        ? 'Lượt kiểm tra của AI CEO bị quá thời gian (timeout) — giữ trạng thái BLOCKED, không tự đóng COMPLETED.'
        : 'Thiếu xác nhận lượt kiểm tra hợp lệ (runOk=true) hoặc lượt chạy bị lỗi — giữ trạng thái BLOCKED, không tự đóng COMPLETED.',
    };
  }
  if (params.expectedRunId) {
    const gotRun = String(params.runId || '').trim();
    if (!gotRun || gotRun !== params.expectedRunId) {
      return {
        outcome: 'blocked',
        reason_code: 'RUN_ATTEMPT_MISMATCH',
        note: `Quyết định của AI CEO không khớp lượt xử lý hợp lệ mới nhất (nhận run_id="${gotRun || 'trống'}", kỳ vọng "${params.expectedRunId}") — giữ BLOCKED.`,
      };
    }
  }
  if (params.expectedAttempt !== undefined && params.expectedAttempt !== null) {
    if (params.attempt === undefined || params.attempt === null || Number(params.attempt) !== Number(params.expectedAttempt)) {
      return {
        outcome: 'blocked',
        reason_code: 'RUN_ATTEMPT_MISMATCH',
        note: `Quyết định của AI CEO không khớp số lượt xử lý mới nhất (nhận attempt=${params.attempt ?? 'trống'}, kỳ vọng ${params.expectedAttempt}) — giữ BLOCKED.`,
      };
    }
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
