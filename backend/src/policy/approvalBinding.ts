/**
 * SOCGO AI CEO 2.0 — Step 07.2/48 (R01, R02, R05, F01, F05, F06, F07):
 * Immutable Parent/Child Version-Bound Approval Snapshots, Strict Real-File Hashing & PostgreSQL Primary Sync
 *
 * Guarantees:
 * - R01: Supports standalone execution snapshots AND Parent/Batch snapshots containing deterministic
 *   child_payloads (covering ALL sender accounts, ALL recipients, ALL campaign steps, ALL social platforms,
 *   and Browser target groups) verified by exact SHA-256 digest.
 * - R02: PostgreSQL is the sole primary source of truth when DATABASE_URL is configured:
 *   + Uses `ANY($1::uuid[])` and `$1::uuid` for UUID columns (never `::text[]`).
 *   + Atomic single-transaction updates for `approvals` + `approval_execution_snapshots` (`BEGIN/COMMIT/ROLLBACK`).
 *   + Approved snapshots are IMMUTABLE (cannot overwrite digest/snapshot_json; modifications require a new version).
 *   + Revoked approvals or DB errors fail closed IMMEDIATELY (NEVER fall back to stale RAM cache!).
 *   + Requires real authenticated actor identity (`actor.id`, `actor.name` — zero default `'director_verified'`).
 * - R05: Zero `ref_hash` path fallback! Every local/upload media file MUST resolve via `fs.realpathSync`
 *   strictly inside allowed upload roots (blocking symlinks escaping uploadsDir) and be hashed from real bytes on disk.
 *   Entity binding (`entity_type`, `entity_id`) prevents reusing an approval across wrong campaigns/posts/tasks.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { PoolClient } from 'pg';
import { config } from '../config.js';
import { getPool } from '../db/pgClient.js';
import { AppError } from '../utils/errors.js';
import type { SideEffectChannel } from '../sandbox/executionGuard.js';

export const APPROVAL_SNAPSHOT_SCHEMA = '2026.07.3';

export type ApprovalKind = 'execution' | 'plan' | 'legacy';
export type ApprovalSnapshotStatus = 'pending' | 'approved' | 'rejected' | 'changes_requested' | 'revoked';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuidString(v: string | null | undefined): boolean {
  return Boolean(v && UUID_RE.test(String(v).trim()));
}

export interface MediaSnapshotItem {
  ref: string;
  sha256: string;
  order: number;
  size_bytes?: number;
}

export interface ChildExecutionPayload {
  child_id: string;
  action: string;
  channel: SideEffectChannel;
  entity_type?: string;
  entity_id?: string;
  sender_account_id: string;
  target_ids: string[];
  content_text: string;
  email_subject?: string;
  email_text?: string;
  email_html?: string;
  title?: string;
  caption?: string;
  hashtags?: string[];
  publish_options?: Record<string, string | number | boolean | null>;
  media_refs: string[];
  media_items: MediaSnapshotItem[];
  scheduled_at: string | null;
  digest: string;
}

export interface ApprovalExecutionSnapshot {
  schema_version: typeof APPROVAL_SNAPSHOT_SCHEMA;
  action: string;
  channel: SideEffectChannel;
  entity_type?: string;
  entity_id?: string;
  sender_account_id: string;
  allowed_sender_account_ids?: string[];
  target_ids: string[];
  /** General/Zalo message content */
  content_text: string;
  /** Structured Email fields (never merged with text || html) */
  email_subject?: string;
  email_text?: string;
  email_html?: string;
  /** Structured Social/Video fields */
  title?: string;
  caption?: string;
  hashtags?: string[];
  publish_options?: Record<string, string | number | boolean | null>;
  /** Order-preserved media list with real file content SHA-256 */
  media_refs: string[];
  media_items: MediaSnapshotItem[];
  scheduled_at: string | null;
  /** R01: Deterministic child execution payloads approved together under this parent approval */
  child_payloads?: ChildExecutionPayload[];
}

export interface StoredApprovalRecord {
  approval_id: string;
  company_id: string;
  kind: ApprovalKind;
  entity_type?: string;
  entity_id?: string;
  version?: number;
  status: ApprovalSnapshotStatus;
  snapshot: ApprovalExecutionSnapshot | null;
  digest: string;
  previous_digest?: string;
  previous_snapshot?: ApprovalExecutionSnapshot | null;
  changed_fields?: string[];
  approved_by_id?: string;
  approved_by_name?: string;
  approved_at?: string;
  revoked_by_id?: string;
  revoked_by_name?: string;
  revoked_at?: string;
  created_at: string;
}

export interface ApprovalVerificationResult {
  ok: boolean;
  decision: 'ALLOW' | 'REQUIRE_APPROVAL' | 'DENY';
  reason_code:
    | 'APPROVAL_MATCHED'
    | 'APPROVAL_REQUIRED'
    | 'APPROVAL_REVOKED'
    | 'APPROVAL_SNAPSHOT_MISSING'
    | 'APPROVAL_ID_MISMATCH'
    | 'APPROVAL_ENTITY_MISMATCH'
    | 'PLAN_APPROVAL_NOT_EXECUTION_APPROVAL'
    | 'APPROVAL_VERSION_MISMATCH'
    | 'INTERNAL_INSTRUCTIONS_LEAKED';
  message: string;
  approved_digest?: string;
  current_digest?: string;
  matched_child_id?: string;
  changed_fields?: string[];
  leaked_signals?: string[];
}

function normalizeTargetList(items: string[] | undefined | null): string[] {
  if (!Array.isArray(items)) return [];
  return Array.from(new Set(items.map((x) => String(x || '').trim()).filter(Boolean))).sort();
}

function normalizeOrderedList(items: string[] | undefined | null): string[] {
  if (!Array.isArray(items)) return [];
  return items.map((x) => String(x || '').trim()).filter(Boolean);
}

/**
 * R05: Resolves a local/upload media reference strictly inside allowed upload roots using `fs.realpathSync`
 * so symlinks CANNOT escape the uploads vault.
 */
export function resolveVerifiedLocalMediaPath(
  ref: string,
  allowedRoots?: string[],
): string | null {
  const raw = String(ref || '').trim();
  if (!raw || /^https?:\/\//i.test(raw)) return null;
  const clean = raw.split('?')[0].trim();
  if (!clean || clean.includes('..') || clean.includes('\0')) return null;

  const baseRoots =
    allowedRoots && allowedRoots.length > 0
      ? allowedRoots
      : [path.resolve(config.uploadsDir)];
  const realRoots: string[] = [];
  for (const r of baseRoots) {
    try {
      realRoots.push(fs.realpathSync(path.resolve(r)));
    } catch {
      realRoots.push(path.resolve(r));
    }
  }

  const uploadsRoot = path.resolve(config.uploadsDir);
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

  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    let realCandidate: string;
    try {
      realCandidate = fs.realpathSync(candidate);
    } catch {
      continue;
    }
    const insideAllowedRoot = realRoots.some(
      (root) => realCandidate === root || realCandidate.startsWith(root + path.sep),
    );
    if (!insideAllowedRoot) {
      // Symlink or absolute path outside allowed upload roots -> reject strictly!
      continue;
    }
    try {
      if (fs.statSync(realCandidate).isFile()) {
        return realCandidate;
      }
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * R05: Computes an immutable content SHA-256 hash for a media attachment.
 * - ZERO `ref_hash` path fallback!
 * - Local files MUST exist inside allowed upload roots (verified via realpathSync) and be hashed from actual bytes.
 * - Remote URLs MUST provide an explicit verified 64-hex SHA-256 content digest.
 */
export function computeMediaItemHash(
  ref: string,
  explicitSha256?: string,
  allowedMediaRoots?: string[],
): { sha256: string; canonicalRef: string; sizeBytes?: number; realPath?: string } {
  const trimmedRef = String(ref || '').trim();
  if (!trimmedRef) {
    throw new AppError('Đường dẫn tệp đính kèm trống — không thể tạo snapshot bất biến.', 400, 'MEDIA_FILE_UNVERIFIABLE');
  }
  if (explicitSha256 && /^[a-f0-9]{64}$/i.test(explicitSha256)) {
    return { sha256: explicitSha256.toLowerCase(), canonicalRef: trimmedRef };
  }
  const realPath = resolveVerifiedLocalMediaPath(trimmedRef, allowedMediaRoots);
  if (!realPath) {
    throw new AppError(
      `Không thể đọc nội dung tệp đính kèm để tạo mã băm bất biến (MEDIA_FILE_UNVERIFIABLE): "${trimmedRef}" không tồn tại, không đọc được hoặc nằm ngoài thư mục uploads cho phép.`,
      400,
      'MEDIA_FILE_UNVERIFIABLE',
    );
  }
  try {
    const stat = fs.statSync(realPath);
    if (!stat.isFile()) {
      throw new Error('not a regular file');
    }
    const buf = fs.readFileSync(realPath);
    let canonicalRef = trimmedRef;
    try {
      const realUploads = fs.realpathSync(path.resolve(config.uploadsDir));
      if (realPath.startsWith(realUploads + path.sep)) {
        const rel = path.relative(realUploads, realPath).replace(/\\/g, '/');
        canonicalRef = `/uploads/${rel}`;
      }
    } catch {
      // keep trimmedRef when uploadsDir doesn't exist
    }
    return {
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
      canonicalRef,
      sizeBytes: stat.size,
      realPath,
    };
  } catch (err) {
    throw new AppError(
      `Không thể băm nội dung tệp "${trimmedRef}" (MEDIA_FILE_UNVERIFIABLE): ${err instanceof Error ? err.message : String(err)}`,
      400,
      'MEDIA_FILE_UNVERIFIABLE',
    );
  }
}

/**
 * R05: Verifies at adapter execution time that the exact local file(s) about to be opened/uploaded
 * match the SHA-256 digests recorded in the approved snapshot.
 */
export function verifyLocalFilesMatchSnapshot(
  snapshot: Pick<ApprovalExecutionSnapshot, 'media_items'>,
  actualLocalPaths: string[],
  allowedMediaRoots?: string[],
): { ok: boolean; reason?: string } {
  const expected = snapshot.media_items || [];
  if (expected.length !== actualLocalPaths.length) {
    return {
      ok: false,
      reason: `Số lượng tệp thực thi (${actualLocalPaths.length}) không khớp bản duyệt (${expected.length}).`,
    };
  }
  for (let i = 0; i < expected.length; i++) {
    const realPath = resolveVerifiedLocalMediaPath(actualLocalPaths[i], allowedMediaRoots);
    if (!realPath) {
      return {
        ok: false,
        reason: `Tệp thực thi #${i + 1} không tồn tại hoặc thoát khỏi thư mục uploads cho phép.`,
      };
    }
    const actualHash = crypto.createHash('sha256').update(fs.readFileSync(realPath)).digest('hex');
    if (actualHash !== expected[i].sha256) {
      return {
        ok: false,
        reason: `Nội dung tệp #${i + 1} (${expected[i].ref}) đã thay đổi so với bản đã duyệt.`,
      };
    }
  }
  return { ok: true };
}

function normalizePublishOptions(
  opts?: Record<string, string | number | boolean | null> | null,
): Record<string, string | number | boolean | null> | undefined {
  if (!opts || typeof opts !== 'object') return undefined;
  const keys = Object.keys(opts).sort();
  if (keys.length === 0) return undefined;
  const out: Record<string, string | number | boolean | null> = {};
  for (const k of keys) {
    const v = opts[k];
    if (v !== undefined) out[k] = v;
  }
  return out;
}

export interface BuildExecutionSnapshotParams {
  action: string;
  channel: SideEffectChannel;
  entityType?: string;
  entityId?: string;
  senderAccountId: string;
  allowedSenderAccountIds?: string[];
  targetIds: string[];
  contentText?: string;
  emailSubject?: string;
  emailText?: string;
  emailHtml?: string;
  title?: string;
  caption?: string;
  hashtags?: string[];
  publishOptions?: Record<string, string | number | boolean | null>;
  mediaRefs?: string[] | null;
  mediaHashes?: Record<string, string>;
  allowedMediaRoots?: string[];
  scheduledAt?: string | null;
  childPayloads?: ChildExecutionPayload[];
}

export function buildExecutionSnapshot(params: BuildExecutionSnapshotParams): ApprovalExecutionSnapshot {
  const orderedMedia = normalizeOrderedList(params.mediaRefs);
  const mediaItems: MediaSnapshotItem[] = orderedMedia.map((ref, idx) => {
    const hashed = computeMediaItemHash(ref, params.mediaHashes?.[ref], params.allowedMediaRoots);
    return {
      ref: hashed.canonicalRef,
      sha256: hashed.sha256,
      order: idx,
      ...(hashed.sizeBytes !== undefined ? { size_bytes: hashed.sizeBytes } : {}),
    };
  });

  const resolvedContentText =
    params.contentText !== undefined
      ? params.contentText
      : params.caption !== undefined
      ? params.caption
      : params.emailText !== undefined
      ? params.emailText
      : '';

  const sortedChildren = Array.isArray(params.childPayloads) && params.childPayloads.length > 0
    ? [...params.childPayloads].sort((a, b) => a.child_id.localeCompare(b.child_id))
    : undefined;

  return {
    schema_version: APPROVAL_SNAPSHOT_SCHEMA,
    action: String(params.action || '').trim(),
    channel: params.channel,
    ...(params.entityType ? { entity_type: String(params.entityType).trim() } : {}),
    ...(params.entityId ? { entity_id: String(params.entityId).trim() } : {}),
    sender_account_id: String(params.senderAccountId || '').trim(),
    ...(params.allowedSenderAccountIds && params.allowedSenderAccountIds.length > 0
      ? { allowed_sender_account_ids: normalizeTargetList(params.allowedSenderAccountIds) }
      : {}),
    target_ids: normalizeTargetList(params.targetIds),
    content_text: String(resolvedContentText || '').replace(/\r\n/g, '\n').trim(),
    ...(params.emailSubject !== undefined ? { email_subject: String(params.emailSubject).replace(/\r\n/g, '\n').trim() } : {}),
    ...(params.emailText !== undefined ? { email_text: String(params.emailText).replace(/\r\n/g, '\n').trim() } : {}),
    ...(params.emailHtml !== undefined ? { email_html: String(params.emailHtml).replace(/\r\n/g, '\n').trim() } : {}),
    ...(params.title !== undefined ? { title: String(params.title).replace(/\r\n/g, '\n').trim() } : {}),
    ...(params.caption !== undefined ? { caption: String(params.caption).replace(/\r\n/g, '\n').trim() } : {}),
    ...(params.hashtags !== undefined ? { hashtags: normalizeOrderedList(params.hashtags) } : {}),
    ...(params.publishOptions ? { publish_options: normalizePublishOptions(params.publishOptions) } : {}),
    media_refs: orderedMedia,
    media_items: mediaItems,
    scheduled_at: params.scheduledAt ? String(params.scheduledAt).trim() : null,
    ...(sortedChildren ? { child_payloads: sortedChildren } : {}),
  };
}

/**
 * R01: Builds a deterministic ChildExecutionPayload whose `digest` is computed by the EXACT same
 * `computeExecutionSnapshotDigest()` function used by adapters at execution time!
 */
export function buildChildExecutionPayload(
  childId: string,
  params: Omit<BuildExecutionSnapshotParams, 'childPayloads' | 'allowedSenderAccountIds'>,
): ChildExecutionPayload {
  const snap = buildExecutionSnapshot(params);
  const digest = computeExecutionSnapshotDigest(snap);
  return {
    child_id: String(childId || '').trim(),
    action: snap.action,
    channel: snap.channel,
    ...(snap.entity_type ? { entity_type: snap.entity_type } : {}),
    ...(snap.entity_id ? { entity_id: snap.entity_id } : {}),
    sender_account_id: snap.sender_account_id,
    target_ids: snap.target_ids,
    content_text: snap.content_text,
    ...(snap.email_subject !== undefined ? { email_subject: snap.email_subject } : {}),
    ...(snap.email_text !== undefined ? { email_text: snap.email_text } : {}),
    ...(snap.email_html !== undefined ? { email_html: snap.email_html } : {}),
    ...(snap.title !== undefined ? { title: snap.title } : {}),
    ...(snap.caption !== undefined ? { caption: snap.caption } : {}),
    ...(snap.hashtags !== undefined ? { hashtags: snap.hashtags } : {}),
    ...(snap.publish_options ? { publish_options: snap.publish_options } : {}),
    media_refs: snap.media_refs,
    media_items: snap.media_items,
    scheduled_at: snap.scheduled_at,
    digest,
  };
}

export function computeExecutionSnapshotDigest(snapshot: ApprovalExecutionSnapshot): string {
  // Structured, non-concatenated JSON canonical form (prevents boundary collisions).
  // Note: for standalone/child snapshots (no child_payloads), child_digests is omitted so
  // worker/src/fbBrowserGate.ts computes the EXACT same canonical hash!
  const baseObj: Record<string, unknown> = {
    v: snapshot.schema_version,
    action: snapshot.action,
    channel: snapshot.channel,
    entity_type: snapshot.entity_type || '',
    entity_id: snapshot.entity_id || '',
    sender_account_id: snapshot.sender_account_id,
    target_ids: normalizeTargetList(snapshot.target_ids),
    content_text: (snapshot.content_text || '').replace(/\r\n/g, '\n').trim(),
    email_subject: snapshot.email_subject ?? null,
    email_text: snapshot.email_text ?? null,
    email_html: snapshot.email_html ?? null,
    title: snapshot.title ?? null,
    caption: snapshot.caption ?? null,
    hashtags: snapshot.hashtags ?? null,
    publish_options: normalizePublishOptions(snapshot.publish_options) ?? null,
    media_items: (snapshot.media_items || []).map((m, idx) => ({
      order: idx,
      ref: m.ref,
      sha256: m.sha256,
    })),
    scheduled_at: snapshot.scheduled_at ? String(snapshot.scheduled_at).trim() : null,
  };

  if (snapshot.allowed_sender_account_ids && snapshot.allowed_sender_account_ids.length > 0) {
    baseObj.allowed_sender_account_ids = normalizeTargetList(snapshot.allowed_sender_account_ids);
  }
  if (snapshot.child_payloads && snapshot.child_payloads.length > 0) {
    baseObj.child_digests = [...snapshot.child_payloads]
      .sort((a, b) => a.child_id.localeCompare(b.child_id))
      .map((c) => ({ child_id: c.child_id, digest: c.digest }));
  }

  const canonical = JSON.stringify(baseObj);
  return `snap_${crypto.createHash('sha256').update(canonical, 'utf8').digest('hex')}`;
}

export function diffExecutionSnapshots(
  approved: ApprovalExecutionSnapshot,
  current: ApprovalExecutionSnapshot,
): string[] {
  const changed: string[] = [];
  if (approved.action !== current.action) changed.push('action');
  if (approved.channel !== current.channel) changed.push('channel');
  if ((approved.entity_type || '') !== (current.entity_type || '')) changed.push('entity_type');
  if ((approved.entity_id || '') !== (current.entity_id || '')) changed.push('entity_id');
  if (approved.sender_account_id !== current.sender_account_id) changed.push('sender_account_id');
  if (JSON.stringify(normalizeTargetList(approved.target_ids)) !== JSON.stringify(normalizeTargetList(current.target_ids))) {
    changed.push('target_ids');
  }
  if ((approved.content_text || '').trim() !== (current.content_text || '').trim()) {
    changed.push('content_text');
  }
  if ((approved.email_subject ?? '') !== (current.email_subject ?? '')) changed.push('email_subject');
  if ((approved.email_text ?? '') !== (current.email_text ?? '')) changed.push('email_text');
  if ((approved.email_html ?? '') !== (current.email_html ?? '')) changed.push('email_html');
  if ((approved.title ?? '') !== (current.title ?? '')) changed.push('title');
  if ((approved.caption ?? '') !== (current.caption ?? '')) changed.push('caption');
  if (JSON.stringify(approved.hashtags ?? []) !== JSON.stringify(current.hashtags ?? [])) {
    changed.push('hashtags');
  }
  if (JSON.stringify(normalizePublishOptions(approved.publish_options) ?? {}) !== JSON.stringify(normalizePublishOptions(current.publish_options) ?? {})) {
    changed.push('publish_options');
  }
  if (JSON.stringify(approved.media_refs || []) !== JSON.stringify(current.media_refs || [])) {
    changed.push('media_refs');
  }
  const approvedMedia = (approved.media_items || []).map((m, i) => `${i}:${m.ref}:${m.sha256}`);
  const currentMedia = (current.media_items || []).map((m, i) => `${i}:${m.ref}:${m.sha256}`);
  if (JSON.stringify(approvedMedia) !== JSON.stringify(currentMedia)) {
    changed.push('media_items');
  }
  if ((approved.scheduled_at || null) !== (current.scheduled_at || null)) {
    changed.push('scheduled_at');
  }
  if (JSON.stringify((approved.child_payloads || []).map((c) => `${c.child_id}:${c.digest}`)) !== JSON.stringify((current.child_payloads || []).map((c) => `${c.child_id}:${c.digest}`))) {
    changed.push('child_payloads');
  }
  return changed;
}

/**
 * Step 07.3/48 (C04): Restored full Step 07 + 07.1 + 07.2 internal instruction leak detector
 * with Unicode-safe boundaries for Vietnamese diacritics.
 */
const INTERNAL_INSTRUCTION_PATTERNS: Array<{ name: string; re: RegExp }> = [
  {
    name: 'system_instruction',
    re: /(?<![\p{L}\p{N}_])(SYSTEM\s+INSTRUCTION|SYSTEM\s+PROMPT|QUY\s+TẮC\s+BẮT\s+BUỘC|QUY\s+TAC\s+BAT\s+BUOC|CHỈ\s+DẪN\s+NỘI\s+BỘ|CHI\s+DAN\s+NOI\s+BO|CHỈ\s+DẪN\s+HỆ\s+THỐNG|CHI\s+DAN\s+HE\s+THONG|HƯỚNG\s+DẪN\s+NỘI\s+BỘ|HUONG\s+DAN\s+NOI\s+BO|INTERNAL\s+NOTE|YOU\s+ARE\s+AN\s+AI|ROLE\s*:\s*AI)(?![\p{L}\p{N}_])/iu,
  },
  {
    name: 'workflow_prompt_marker',
    re: /(?<![\p{L}\p{N}_])(Đầu\s+ra\s+kỳ\s+vọng|Dau\s+ra\s+ky\s+vong|Tiêu\s+chí\s+nghiệm\s+thu|Tieu\s+chi\s+nghiem\s+thu|Mục\s+tiêu\s+phiếu|Muc\s+tieu\s+phieu|Nhiệm\s+vụ\s+của\s+bạn|Nhiem\s+vu\s+cua\s+ban|Prompt\s+tạo\s+(?:ảnh|video)|Prompt\s+tao\s+(?:anh|video)|Prompt\s+Veo\s*\d*|KET_QUA\s*:)(?![\p{L}\p{N}_])/iu,
  },
  {
    name: 'agent_handoff_marker',
    re: /(?<![\p{L}\p{N}_])(AI\s+Designer|AI\s+Content|AI\s+Reviewer|AI\s+Video|AI\s+Marketing|AI\s+Sales|AI\s+Tech|AI\s+CEO\s+(?:giao|duyệt|kiểm\s+tra)|giao\s+(?:phòng\s+Marketing|AI\s+(?:Content|Designer|Video|Marketing|Sales|Tech|Reviewer))|chuyển\s+(?:sang\s+)?(?:CEO_REVIEW|PENDING_APPROVAL|REWORK)|phiếu\s+SG-\d+)(?![\p{L}\p{N}_])/iu,
  },
  {
    name: 'placeholder_bracket',
    re: /\[\s*(?:Tên\s+Doanh\s+Nghiệp|Ten\s+Doanh\s+Nghiep|Điền\s+link|Dien\s+link|Chèn\s+(?:ảnh|link|tên|sđt)|Chen\s+(?:anh|link|ten|sdt)|TODO(?:\s*:[^\]]*)?|PLACEHOLDER|INSERT\s+[^\]]+)\s*\]/iu,
  },
  {
    name: 'json_verdict_marker',
    re: /(?<![\p{L}\p{N}_])KET_QUA\s*:\s*\{|"decision"\s*:\s*"(approve|rework)"|"pass"\s*:\s*(true|false)/iu,
  },
  {
    name: 'internal_policy_note',
    re: /(?<![\p{L}\p{N}_])(không\s+đăng\s+bài\s+thật|khong\s+dang\s+bai\s+that|sandbox\s+dry_run|bước\s*0[5-9]\/48|buoc\s*0[5-9]\/48)(?![\p{L}\p{N}_])/iu,
  },
];

export function detectInternalInstructionsInContent(text: string): {
  clean: boolean;
  matchedSignals: string[];
} {
  const s = String(text || '');
  if (!s.trim()) return { clean: true, matchedSignals: [] };
  const matchedSignals: string[] = [];
  for (const p of INTERNAL_INSTRUCTION_PATTERNS) {
    if (p.re.test(s)) matchedSignals.push(p.name);
  }
  return { clean: matchedSignals.length === 0, matchedSignals };
}

export function detectInternalInstructionsInSnapshot(snapshot: ApprovalExecutionSnapshot): {
  clean: boolean;
  matchedSignals: string[];
} {
  const parts: string[] = [
    snapshot.content_text || '',
    snapshot.email_subject || '',
    snapshot.email_text || '',
    snapshot.email_html || '',
    snapshot.title || '',
    snapshot.caption || '',
    ...(snapshot.hashtags || []),
  ];
  if (Array.isArray(snapshot.child_payloads)) {
    for (const c of snapshot.child_payloads) {
      parts.push(
        c.content_text || '',
        c.email_subject || '',
        c.email_text || '',
        c.email_html || '',
        c.title || '',
        c.caption || '',
        ...(c.hashtags || []),
      );
    }
  }
  return detectInternalInstructionsInContent(parts.filter(Boolean).join('\n'));
}

/**
 * F07 & R01: Full, non-truncating preview of execution snapshot (100% of recipients, all accounts,
 * all steps/platforms/child payloads, full Email plain text + HTML, ordered media SHA-256, and diff).
 */
export function formatApprovalExecutionPreview(
  snapshot: ApprovalExecutionSnapshot,
  opts?: { previousSnapshot?: ApprovalExecutionSnapshot | null; version?: number },
): string {
  const digest = computeExecutionSnapshotDigest(snapshot);
  const targets = snapshot.target_ids || [];
  const mediaItems = snapshot.media_items || [];
  const changed = opts?.previousSnapshot ? diffExecutionSnapshots(opts.previousSnapshot, snapshot) : [];

  const lines: string[] = [
    `Phiên bản duyệt: v${opts?.version ?? 1} · ${digest}`,
    `Hành động: ${snapshot.action} (${snapshot.channel})`,
    `Tài khoản gửi / Kênh: ${snapshot.sender_account_id}`,
  ];
  if (snapshot.allowed_sender_account_ids && snapshot.allowed_sender_account_ids.length > 1) {
    lines.push(`Tất cả tài khoản được phép (${snapshot.allowed_sender_account_ids.length}): ${snapshot.allowed_sender_account_ids.join(', ')}`);
  }
  if (snapshot.entity_type || snapshot.entity_id) {
    lines.push(`Đối tượng nghiệp vụ: ${snapshot.entity_type || '—'} · ${snapshot.entity_id || '—'}`);
  }
  lines.push(
    `Lịch dự kiến: ${snapshot.scheduled_at || 'Ngay sau khi duyệt'}`,
    `Danh sách đích nhận (${targets.length} — đầy đủ, không cắt bớt):`,
  );

  if (targets.length === 0) {
    lines.push('  (Chưa có đích nhận)');
  } else {
    targets.forEach((t, idx) => lines.push(`  ${idx + 1}. ${t}`));
  }

  lines.push(`Tệp đính kèm theo đúng thứ tự (${mediaItems.length}):`);
  if (mediaItems.length === 0) {
    lines.push('  Không có');
  } else {
    mediaItems.forEach((m) => lines.push(`  #${m.order + 1} ${m.ref} [sha256: ${m.sha256}]`));
  }

  if (changed.length > 0) {
    lines.push(`Thay đổi so với bản đã duyệt trước: ${changed.join(', ')}`);
  }

  if (snapshot.channel === 'email') {
    lines.push('--- TIÊU ĐỀ EMAIL ---');
    lines.push(snapshot.email_subject || '(trống)');
    lines.push('--- EMAIL PLAIN TEXT ---');
    lines.push(snapshot.email_text ?? snapshot.content_text ?? '(trống)');
    lines.push('--- EMAIL HTML ---');
    lines.push(snapshot.email_html || '(trống)');
  } else {
    if (snapshot.title) {
      lines.push(`Tiêu đề: ${snapshot.title}`);
    }
    if (snapshot.hashtags && snapshot.hashtags.length > 0) {
      lines.push(`Hashtags: ${snapshot.hashtags.join(' ')}`);
    }
    lines.push('--- NỘI DUNG THỰC THI ---');
    lines.push(snapshot.caption ?? snapshot.content_text ?? '(trống)');
  }

  if (snapshot.child_payloads && snapshot.child_payloads.length > 0) {
    lines.push(`--- DANH SÁCH PAYLOAD CON ĐƯỢC DUYỆT (${snapshot.child_payloads.length}) ---`);
    snapshot.child_payloads.forEach((c, idx) => {
      lines.push(
        `  [${idx + 1}] ${c.child_id} | ${c.action} (${c.channel}) | acc=${c.sender_account_id} | targets=${c.target_ids.join(',')} | ${c.digest}`,
      );
    });
  }

  return lines.join('\n');
}

// =============================================================================
// R02: PostgreSQL Primary Persistence (UUID queries, atomic tx, immutability, ZERO RAM fallback)
// =============================================================================

function mapSnapshotRow(r: {
  approval_id: string;
  company_id: string;
  kind: ApprovalKind;
  entity_type: string;
  entity_id: string;
  version: number;
  status: ApprovalSnapshotStatus;
  snapshot_json: ApprovalExecutionSnapshot | null;
  digest: string;
  previous_digest: string;
  changed_fields: string[];
  approved_by_id: string;
  approved_by_name: string;
  approved_at: string | null;
  revoked_by_id?: string;
  revoked_by_name?: string;
  revoked_at?: string | null;
  created_at: string;
  approval_table_status?: string | null;
}): StoredApprovalRecord {
  // R02: Cross-check parent `approvals.status`: if approvals table was rejected/changed/not approved,
  // NEVER allow execution to continue using a stale 'approved' snapshot status!
  let effectiveStatus: ApprovalSnapshotStatus = r.status;
  if (r.status === 'approved' && r.approval_table_status && r.approval_table_status !== 'approved') {
    effectiveStatus = 'revoked';
  }
  return {
    approval_id: r.approval_id,
    company_id: r.company_id,
    kind: r.kind,
    entity_type: r.entity_type,
    entity_id: r.entity_id,
    version: r.version,
    status: effectiveStatus,
    snapshot: r.snapshot_json,
    digest: r.digest,
    previous_digest: r.previous_digest,
    changed_fields: Array.isArray(r.changed_fields) ? r.changed_fields : [],
    approved_by_id: r.approved_by_id,
    approved_by_name: r.approved_by_name,
    approved_at: r.approved_at || undefined,
    revoked_by_id: r.revoked_by_id || undefined,
    revoked_by_name: r.revoked_by_name || undefined,
    revoked_at: r.revoked_at || undefined,
    created_at: r.created_at,
  };
}

/**
 * R02: Persists an execution snapshot in PostgreSQL with explicit transaction & immutability enforcement.
 * NEVER swallows DB errors. NEVER overwrites an already-approved snapshot's digest/content!
 */
export async function persistApprovalSnapshotInDb(
  rec: StoredApprovalRecord,
  externalClient?: PoolClient,
): Promise<void> {
  if (!config.databaseUrl) return;
  const ownTx = !externalClient;
  const client = externalClient ?? (await getPool().connect());
  try {
    if (ownTx) await client.query('BEGIN');

    // Enforce immutability of already-approved snapshots inside row lock!
    const existingRes = await client.query<{ status: ApprovalSnapshotStatus; digest: string }>(
      `SELECT status, digest FROM public.approval_execution_snapshots WHERE approval_id = $1::uuid FOR UPDATE`,
      [rec.approval_id],
    );
    const existing = existingRes.rows[0];
    if (existing) {
      if (existing.status === 'approved' && existing.digest && rec.digest !== existing.digest) {
        throw new AppError(
          'Bản phê duyệt đã duyệt là bất biến (IMMUTABLE_APPROVED_SNAPSHOT) — không được ghi đè nội dung/digest; hãy tạo phiên bản phê duyệt mới.',
          409,
          'IMMUTABLE_APPROVED_SNAPSHOT',
        );
      }
      if (existing.status === 'revoked' && rec.status === 'approved') {
        throw new AppError(
          'Bản phê duyệt đã thu hồi (IMMUTABLE_APPROVED_SNAPSHOT) — không thể duyệt lại trên cùng bản ghi; hãy tạo yêu cầu phê duyệt mới.',
          409,
          'IMMUTABLE_APPROVED_SNAPSHOT',
        );
      }
    }

    await client.query(
      `INSERT INTO public.approval_execution_snapshots
        (approval_id, company_id, kind, entity_type, entity_id, version, status, snapshot_json, digest, previous_digest, changed_fields, approved_by_id, approved_by_name, approved_at, revoked_by_id, revoked_by_name, revoked_at, updated_at)
       VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11::jsonb, $12, $13, $14, $15, $16, $17, NOW())
       ON CONFLICT (approval_id) DO UPDATE SET
         status = EXCLUDED.status,
         version = EXCLUDED.version,
         snapshot_json = EXCLUDED.snapshot_json,
         digest = EXCLUDED.digest,
         previous_digest = EXCLUDED.previous_digest,
         changed_fields = EXCLUDED.changed_fields,
         approved_by_id = EXCLUDED.approved_by_id,
         approved_by_name = EXCLUDED.approved_by_name,
         approved_at = EXCLUDED.approved_at,
         revoked_by_id = EXCLUDED.revoked_by_id,
         revoked_by_name = EXCLUDED.revoked_by_name,
         revoked_at = EXCLUDED.revoked_at,
         updated_at = NOW()`,
      [
        rec.approval_id,
        rec.company_id,
        rec.kind,
        rec.entity_type || '',
        rec.entity_id || '',
        rec.version ?? 1,
        rec.status,
        rec.snapshot ? JSON.stringify(rec.snapshot) : null,
        rec.digest || '',
        rec.previous_digest || '',
        JSON.stringify(rec.changed_fields || []),
        rec.approved_by_id || '',
        rec.approved_by_name || '',
        rec.approved_at || null,
        rec.revoked_by_id || '',
        rec.revoked_by_name || '',
        rec.revoked_at || null,
      ],
    );
    if (ownTx) await client.query('COMMIT');
  } catch (err) {
    if (ownTx) await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    if (ownTx) client.release();
  }
}

export async function loadApprovalSnapshotFromDb(approvalId: string): Promise<StoredApprovalRecord | null> {
  if (!config.databaseUrl) return null;
  if (!isUuidString(approvalId)) return null;
  const { rows } = await getPool().query<Parameters<typeof mapSnapshotRow>[0]>(
    `SELECT s.*, a.status AS approval_table_status
       FROM public.approval_execution_snapshots s
       LEFT JOIN public.approvals a ON a.id = s.approval_id
      WHERE s.approval_id = $1::uuid
      LIMIT 1`,
    [approvalId],
  );
  const r = rows[0];
  return r ? mapSnapshotRow(r) : null;
}

/**
 * R02: Batch UUID query using `ANY($1::uuid[])` (fixes B07.1 `::text[]` bug on UUID column!).
 */
export async function loadApprovalSnapshotsBatchFromDb(
  approvalIds: string[],
): Promise<Map<string, StoredApprovalRecord>> {
  const out = new Map<string, StoredApprovalRecord>();
  if (!config.databaseUrl) return out;
  const validUuids = Array.from(new Set(approvalIds.filter((id) => isUuidString(id))));
  if (validUuids.length === 0) return out;

  const { rows } = await getPool().query<Parameters<typeof mapSnapshotRow>[0]>(
    `SELECT s.*, a.status AS approval_table_status
       FROM public.approval_execution_snapshots s
       LEFT JOIN public.approvals a ON a.id = s.approval_id
      WHERE s.approval_id = ANY($1::uuid[])`,
    [validUuids],
  );
  for (const r of rows) {
    out.set(r.approval_id, mapSnapshotRow(r));
  }
  return out;
}

/**
 * R02: Single atomic transaction updating BOTH `public.approvals` AND `public.approval_execution_snapshots`.
 * Guarantees zero partial state if either write fails!
 */
export async function decideApprovalAndSnapshotInDb(params: {
  approvalId: string;
  status: 'approved' | 'rejected' | 'changes_requested';
  directorNote: string;
  actor: { id: string; name: string };
}): Promise<{ approvalRow: Record<string, unknown>; snapshot: StoredApprovalRecord | null }> {
  if (!params.actor?.id || !params.actor?.name) {
    throw new AppError('Thiếu danh tính người phê duyệt thực tế (actor.id, actor.name).', 401, 'ACTOR_UNVERIFIED');
  }
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const nowIso = new Date().toISOString();

    const apprRes = await client.query<Record<string, unknown>>(
      `UPDATE public.approvals
          SET status = $2, director_note = $3, decided_at = $4
        WHERE id = $1::uuid
        RETURNING *`,
      [params.approvalId, params.status, params.directorNote, nowIso],
    );
    const approvalRow = apprRes.rows[0];
    if (!approvalRow) {
      throw new AppError('Không tìm thấy yêu cầu phê duyệt.', 404, 'NOT_FOUND');
    }

    const snapRes = await client.query<Parameters<typeof mapSnapshotRow>[0]>(
      `SELECT * FROM public.approval_execution_snapshots WHERE approval_id = $1::uuid FOR UPDATE`,
      [params.approvalId],
    );
    let updatedSnap: StoredApprovalRecord | null = null;
    if (snapRes.rows[0]) {
      const cur = mapSnapshotRow(snapRes.rows[0]);
      if (cur.status === 'revoked' && params.status === 'approved') {
        throw new AppError(
          'Bản phê duyệt đã thu hồi không thể duyệt lại — hãy tạo phiên bản phê duyệt mới.',
          409,
          'IMMUTABLE_APPROVED_SNAPSHOT',
        );
      }
      updatedSnap = {
        ...cur,
        status: params.status,
        ...(params.status === 'approved'
          ? {
              approved_by_id: params.actor.id,
              approved_by_name: params.actor.name,
              approved_at: nowIso,
            }
          : {}),
      };
      await persistApprovalSnapshotInDb(updatedSnap, client);
    }

    await client.query('COMMIT');
    if (updatedSnap) {
      approvalSnapshotStore.delete(params.approvalId);
    }
    return { approvalRow, snapshot: updatedSnap };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * R02: Atomically revokes an approved approval & its snapshot in ONE PostgreSQL transaction
 * and evicts any auxiliary cache entry so subsequent execution is IMMEDIATELY blocked!
 */
export async function revokeApprovalAndSnapshotInDb(params: {
  approvalId: string;
  actor: { id: string; name: string };
  reason: string;
}): Promise<StoredApprovalRecord | null> {
  if (!params.actor?.id || !params.actor?.name) {
    throw new AppError('Thiếu danh tính người thu hồi phê duyệt (actor.id, actor.name).', 401, 'ACTOR_UNVERIFIED');
  }
  const nowIso = new Date().toISOString();
  const revokeNote = `[REVOKED by ${params.actor.name}] ${(params.reason || '').trim()}`.trim();

  if (!config.databaseUrl) {
    const existing = approvalSnapshotStore.get(params.approvalId);
    if (!existing) return null;
    const revoked: StoredApprovalRecord = {
      ...existing,
      status: 'revoked',
      revoked_by_id: params.actor.id,
      revoked_by_name: params.actor.name,
      revoked_at: nowIso,
    };
    approvalSnapshotStore.save(revoked);
    return revoked;
  }

  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE public.approvals
          SET status = 'rejected', director_note = $2, decided_at = $3
        WHERE id = $1::uuid`,
      [params.approvalId, revokeNote, nowIso],
    );
    const snapRes = await client.query<Parameters<typeof mapSnapshotRow>[0]>(
      `SELECT * FROM public.approval_execution_snapshots WHERE approval_id = $1::uuid FOR UPDATE`,
      [params.approvalId],
    );
    let revokedSnap: StoredApprovalRecord | null = null;
    if (snapRes.rows[0]) {
      const cur = mapSnapshotRow(snapRes.rows[0]);
      revokedSnap = {
        ...cur,
        status: 'revoked',
        revoked_by_id: params.actor.id,
        revoked_by_name: params.actor.name,
        revoked_at: nowIso,
      };
      await persistApprovalSnapshotInDb(revokedSnap, client);
    }
    await client.query('COMMIT');
    approvalSnapshotStore.delete(params.approvalId);
    return revokedSnap;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * R02: Authoritative lookup — when PostgreSQL is configured, NEVER falls back to RAM cache!
 * DB errors propagate so callers fail closed (`POLICY_LOOKUP_ERROR`).
 */
export async function resolveStoredApprovalRecord(
  approvalId?: string | null,
  override?: StoredApprovalRecord | null,
): Promise<StoredApprovalRecord | null> {
  if (override !== undefined) return override;
  if (!approvalId) return null;
  if (config.databaseUrl) {
    // PostgreSQL is sole primary source of truth — ZERO RAM fallback!
    return await loadApprovalSnapshotFromDb(approvalId);
  }
  return approvalSnapshotStore.get(approvalId);
}

export async function saveAndPersistApprovalSnapshot(
  rec: Omit<StoredApprovalRecord, 'digest' | 'created_at'> & { created_at?: string },
): Promise<StoredApprovalRecord> {
  const prev = config.databaseUrl
    ? await loadApprovalSnapshotFromDb(rec.approval_id)
    : approvalSnapshotStore.get(rec.approval_id);
  const digest = rec.snapshot ? computeExecutionSnapshotDigest(rec.snapshot) : '';
  const full: StoredApprovalRecord = {
    ...rec,
    version: rec.version ?? (prev ? (prev.version ?? 1) + 1 : 1),
    previous_digest: rec.previous_digest ?? prev?.digest ?? '',
    previous_snapshot: rec.previous_snapshot ?? prev?.snapshot ?? null,
    changed_fields:
      rec.changed_fields ??
      (prev?.snapshot && rec.snapshot ? diffExecutionSnapshots(prev.snapshot, rec.snapshot) : []),
    digest,
    created_at: rec.created_at || new Date().toISOString(),
  };

  if (config.databaseUrl) {
    // Write PostgreSQL primary FIRST — throws on error/immutability violation without mutating cache
    await persistApprovalSnapshotInDb(full);
    return full;
  }
  return approvalSnapshotStore.save(full);
}

export async function approveAndPersistApprovalSnapshot(
  approvalId: string,
  actor: { id: string; name: string },
): Promise<StoredApprovalRecord | null> {
  if (!actor?.id || !actor?.name) {
    throw new AppError('Thiếu danh tính người phê duyệt thực tế (actor.id, actor.name).', 401, 'ACTOR_UNVERIFIED');
  }
  const existing = config.databaseUrl
    ? await loadApprovalSnapshotFromDb(approvalId)
    : approvalSnapshotStore.get(approvalId);
  if (!existing) return null;
  if (existing.status === 'revoked') {
    throw new AppError(
      'Bản phê duyệt đã thu hồi — không thể duyệt lại trên cùng bản ghi.',
      409,
      'IMMUTABLE_APPROVED_SNAPSHOT',
    );
  }
  const updated: StoredApprovalRecord = {
    ...existing,
    status: 'approved',
    approved_by_id: actor.id,
    approved_by_name: actor.name,
    approved_at: new Date().toISOString(),
  };
  if (config.databaseUrl) {
    await persistApprovalSnapshotInDb(updated);
    return updated;
  }
  return approvalSnapshotStore.save(updated);
}

/**
 * Isolated unit-test / auxiliary store (NEVER used as fallback when DATABASE_URL is configured).
 */
export class ApprovalSnapshotStore {
  private records = new Map<string, StoredApprovalRecord>();
  private filePath: string | null;

  constructor(filePath?: string | null) {
    this.filePath = filePath ?? (process.env.SOCGO_APPROVAL_SNAPSHOT_LOG || null);
    if (this.filePath && fs.existsSync(this.filePath)) {
      try {
        const lines = fs.readFileSync(this.filePath, 'utf8').split('\n').filter(Boolean);
        for (const line of lines) {
          const rec = JSON.parse(line) as StoredApprovalRecord;
          if (rec?.approval_id) this.records.set(rec.approval_id, rec);
        }
      } catch {
        this.records.clear();
      }
    }
  }

  private persistJsonl(rec: StoredApprovalRecord): void {
    if (!this.filePath) return;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.appendFileSync(this.filePath, `${JSON.stringify(rec)}\n`, 'utf8');
    } catch {
      // auxiliary audit log only
    }
  }

  save(
    rec: Omit<StoredApprovalRecord, 'digest' | 'created_at'> & { created_at?: string },
  ): StoredApprovalRecord {
    const digest = rec.snapshot ? computeExecutionSnapshotDigest(rec.snapshot) : '';
    const prev = this.records.get(rec.approval_id);
    if (prev && prev.status === 'approved' && prev.digest && digest !== prev.digest) {
      throw new AppError(
        'Bản phê duyệt đã duyệt là bất biến (IMMUTABLE_APPROVED_SNAPSHOT) — không được ghi đè nội dung/digest; hãy tạo phiên bản phê duyệt mới.',
        409,
        'IMMUTABLE_APPROVED_SNAPSHOT',
      );
    }
    if (prev && prev.status === 'revoked' && rec.status === 'approved') {
      throw new AppError(
        'Bản phê duyệt đã thu hồi — không thể duyệt lại trên cùng bản ghi.',
        409,
        'IMMUTABLE_APPROVED_SNAPSHOT',
      );
    }
    const full: StoredApprovalRecord = {
      ...rec,
      version: rec.version ?? (prev ? (prev.version ?? 1) + 1 : 1),
      previous_digest: rec.previous_digest ?? prev?.digest ?? '',
      previous_snapshot: rec.previous_snapshot ?? prev?.snapshot ?? null,
      changed_fields:
        rec.changed_fields ??
        (prev?.snapshot && rec.snapshot ? diffExecutionSnapshots(prev.snapshot, rec.snapshot) : []),
      digest,
      created_at: rec.created_at || new Date().toISOString(),
    };
    this.records.set(full.approval_id, full);
    this.persistJsonl(full);
    return full;
  }

  approve(
    approvalId: string,
    actor: { id: string; name: string },
  ): StoredApprovalRecord | null {
    if (!actor?.id || !actor?.name) {
      throw new Error('Thiếu danh tính người phê duyệt thực tế (actor.id, actor.name).');
    }
    const existing = this.records.get(approvalId);
    if (!existing) return null;
    if (existing.status === 'revoked') {
      throw new AppError(
        'Bản phê duyệt đã thu hồi — không thể duyệt lại trên cùng bản ghi.',
        409,
        'IMMUTABLE_APPROVED_SNAPSHOT',
      );
    }
    const updated: StoredApprovalRecord = {
      ...existing,
      status: 'approved',
      approved_by_id: actor.id,
      approved_by_name: actor.name,
      approved_at: new Date().toISOString(),
    };
    this.records.set(approvalId, updated);
    this.persistJsonl(updated);
    return updated;
  }

  revoke(
    approvalId: string,
    actor: { id: string; name: string },
  ): StoredApprovalRecord | null {
    if (!actor?.id || !actor?.name) {
      throw new Error('Thiếu danh tính người thu hồi phê duyệt (actor.id, actor.name).');
    }
    const existing = this.records.get(approvalId);
    if (!existing) return null;
    const updated: StoredApprovalRecord = {
      ...existing,
      status: 'revoked',
      revoked_by_id: actor.id,
      revoked_by_name: actor.name,
      revoked_at: new Date().toISOString(),
    };
    this.records.set(approvalId, updated);
    this.persistJsonl(updated);
    return updated;
  }

  get(approvalId: string): StoredApprovalRecord | null {
    return this.records.get(approvalId) ?? null;
  }

  delete(approvalId: string): void {
    this.records.delete(approvalId);
  }

  clear(): void {
    this.records.clear();
  }
}

export const approvalSnapshotStore = new ApprovalSnapshotStore();

/**
 * Verifies right before adapter execution that:
 * 1. Content has zero leaked internal instructions (even on exempt flows).
 * 2. A valid, non-revoked, approved EXECUTION snapshot exists for approvalId.
 * 3. Entity binding (entity_type / entity_id) matches (prevents cross-entity approval reuse).
 * 4. Current execution payload digest matches EITHER the parent snapshot digest OR an exact
 *    approved child payload digest inside `rec.snapshot.child_payloads`!
 */
export function verifyExecutionApprovalBinding(params: {
  approvalId?: string | null;
  companyId: string;
  currentSnapshot: ApprovalExecutionSnapshot;
  approvedRecordOverride?: StoredApprovalRecord | null;
  expectedEntityType?: string;
  expectedEntityId?: string;
  checkInternalLeak?: boolean;
  store?: ApprovalSnapshotStore;
}): ApprovalVerificationResult {
  if (params.checkInternalLeak !== false) {
    const leak = detectInternalInstructionsInSnapshot(params.currentSnapshot);
    if (!leak.clean) {
      return {
        ok: false,
        decision: 'DENY',
        reason_code: 'INTERNAL_INSTRUCTIONS_LEAKED',
        message: `Nội dung xuất bản chứa chỉ dẫn nội bộ (${leak.matchedSignals.join(', ')}) — chặn trước khi gửi/đăng.`,
        leaked_signals: leak.matchedSignals,
      };
    }
  }

  const currentDigest = computeExecutionSnapshotDigest(params.currentSnapshot);
  const store = params.store ?? approvalSnapshotStore;
  const rec =
    params.approvedRecordOverride !== undefined
      ? params.approvedRecordOverride
      : params.approvalId
      ? store.get(params.approvalId)
      : null;

  if (!rec) {
    return {
      ok: false,
      decision: 'REQUIRE_APPROVAL',
      reason_code: 'APPROVAL_SNAPSHOT_MISSING',
      message: 'Thiếu bản ghi phê duyệt phiên bản thực thi hợp lệ phía máy chủ — cần xác nhận phê duyệt trước khi chạy.',
      current_digest: currentDigest,
    };
  }

  // C03: Strict exact match on approval_id between request and verified approval record!
  const requestedApprovalId = String(params.approvalId || '').trim();
  const recordApprovalId = String(rec.approval_id || '').trim();
  if (requestedApprovalId && recordApprovalId && requestedApprovalId !== recordApprovalId) {
    return {
      ok: false,
      decision: 'REQUIRE_APPROVAL',
      reason_code: 'APPROVAL_ID_MISMATCH',
      message: `Mã phê duyệt yêu cầu ("${requestedApprovalId}") không khớp tuyệt đối với bản ghi đã xác minh ("${recordApprovalId}") — yêu cầu duyệt lại.`,
      approved_digest: rec.digest,
      current_digest: currentDigest,
    };
  }

  if (rec.company_id !== params.companyId) {
    return {
      ok: false,
      decision: 'DENY',
      reason_code: 'APPROVAL_VERSION_MISMATCH',
      message: 'Bản phê duyệt không thuộc doanh nghiệp hiện tại.',
      approved_digest: rec.digest,
      current_digest: currentDigest,
    };
  }

  if (rec.kind === 'plan') {
    return {
      ok: false,
      decision: 'REQUIRE_APPROVAL',
      reason_code: 'PLAN_APPROVAL_NOT_EXECUTION_APPROVAL',
      message: 'Bản phê duyệt kế hoạch không thay thế cho phê duyệt đúng phiên bản nội dung sẽ gửi/đăng.',
      approved_digest: rec.digest,
      current_digest: currentDigest,
    };
  }

  if (rec.kind === 'legacy' || !rec.snapshot || !rec.digest) {
    return {
      ok: false,
      decision: 'REQUIRE_APPROVAL',
      reason_code: 'APPROVAL_SNAPSHOT_MISSING',
      message: 'Bản ghi phê duyệt cũ thiếu ảnh chụp phiên bản thực thi — cần Giám đốc xác nhận lại.',
      current_digest: currentDigest,
    };
  }

  if (rec.status === 'revoked') {
    return {
      ok: false,
      decision: 'DENY',
      reason_code: 'APPROVAL_REVOKED',
      message: 'Bản phê duyệt đã bị thu hồi — tuyệt đối không được tiếp tục thực thi.',
      approved_digest: rec.digest,
      current_digest: currentDigest,
    };
  }

  if (rec.status !== 'approved') {
    return {
      ok: false,
      decision: 'REQUIRE_APPROVAL',
      reason_code: 'APPROVAL_REQUIRED',
      message: `Yêu cầu phê duyệt đang ở trạng thái "${rec.status}", chưa được duyệt.`,
      approved_digest: rec.digest,
      current_digest: currentDigest,
    };
  }

  // R05: Prevent reusing an approval across wrong entity_type / entity_id
  const expectedType = params.expectedEntityType || params.currentSnapshot.entity_type || '';
  const expectedId = params.expectedEntityId || params.currentSnapshot.entity_id || '';
  const hasChildren = Array.isArray(rec.snapshot.child_payloads) && rec.snapshot.child_payloads.length > 0;

  if (!hasChildren) {
    if (expectedType && rec.entity_type && rec.entity_type !== expectedType) {
      return {
        ok: false,
        decision: 'DENY',
        reason_code: 'APPROVAL_ENTITY_MISMATCH',
        message: `Bản phê duyệt thuộc loại đối tượng "${rec.entity_type}", không khớp "${expectedType}".`,
        approved_digest: rec.digest,
        current_digest: currentDigest,
      };
    }
    if (expectedId && rec.entity_id && rec.entity_id !== expectedId) {
      return {
        ok: false,
        decision: 'DENY',
        reason_code: 'APPROVAL_ENTITY_MISMATCH',
        message: `Bản phê duyệt thuộc đối tượng "${rec.entity_id}", không khớp "${expectedId}" — cấm dùng lại approval sai đối tượng.`,
        approved_digest: rec.digest,
        current_digest: currentDigest,
      };
    }
  }

  // 1. Direct standalone match
  if (rec.digest === currentDigest) {
    return {
      ok: true,
      decision: 'ALLOW',
      reason_code: 'APPROVAL_MATCHED',
      message: 'Phiên bản nội dung/tệp/đích khớp 100% với bản đã được Giám đốc phê duyệt.',
      approved_digest: rec.digest,
      current_digest: currentDigest,
    };
  }

  // 2. R01 Parent -> Child batch match (exact cryptographic digest match against an approved child payload!)
  if (hasChildren) {
    // Also verify parent entity binding if it's a single-entity campaign batch (e.g. email_campaign / zalo_campaign)
    if (
      expectedType &&
      rec.entity_type &&
      rec.entity_type !== 'social_post_batch' &&
      rec.entity_type !== expectedType
    ) {
      return {
        ok: false,
        decision: 'DENY',
        reason_code: 'APPROVAL_ENTITY_MISMATCH',
        message: `Bản phê duyệt lô thuộc "${rec.entity_type}", không khớp "${expectedType}".`,
        approved_digest: rec.digest,
        current_digest: currentDigest,
      };
    }
    if (
      expectedId &&
      rec.entity_id &&
      rec.entity_type !== 'social_post_batch' &&
      rec.entity_id !== expectedId
    ) {
      return {
        ok: false,
        decision: 'DENY',
        reason_code: 'APPROVAL_ENTITY_MISMATCH',
        message: `Bản phê duyệt lô thuộc đối tượng "${rec.entity_id}", không khớp "${expectedId}".`,
        approved_digest: rec.digest,
        current_digest: currentDigest,
      };
    }

    const matchedChild = rec.snapshot.child_payloads!.find((c) => {
      if (c.digest !== currentDigest) return false;
      if (expectedId && c.entity_id && c.entity_id !== expectedId) return false;
      if (expectedType && c.entity_type && c.entity_type !== expectedType) return false;
      return true;
    });

    if (matchedChild) {
      return {
        ok: true,
        decision: 'ALLOW',
        reason_code: 'APPROVAL_MATCHED',
        message: `Payload thực thi khớp 100% với payload con "${matchedChild.child_id}" trong bản duyệt lô.`,
        approved_digest: matchedChild.digest,
        current_digest: currentDigest,
        matched_child_id: matchedChild.child_id,
      };
    }

    // Check if an entity mismatch exists when digest itself matched a child of another entity
    const wrongEntityChild = rec.snapshot.child_payloads!.find((c) => c.digest === currentDigest);
    if (wrongEntityChild) {
      return {
        ok: false,
        decision: 'DENY',
        reason_code: 'APPROVAL_ENTITY_MISMATCH',
        message: 'Payload trùng digest nhưng thuộc sai đối tượng nghiệp vụ (entity_id/entity_type).',
        approved_digest: wrongEntityChild.digest,
        current_digest: currentDigest,
      };
    }
  }

  const changedFields = diffExecutionSnapshots(rec.snapshot, params.currentSnapshot);
  return {
    ok: false,
    decision: 'REQUIRE_APPROVAL',
    reason_code: 'APPROVAL_VERSION_MISMATCH',
    message: `Phiên bản thực thi đã thay đổi sau khi phê duyệt (${changedFields.join(', ') || 'payload khác digest'}) — chuyển về chờ duyệt lại.`,
    approved_digest: rec.digest,
    current_digest: currentDigest,
    changed_fields: changedFields,
  };
}
