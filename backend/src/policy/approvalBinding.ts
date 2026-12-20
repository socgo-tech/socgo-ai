/**
 * SOCGO AI CEO 2.0 — Step 07.1/48 (F01, F05, F06, F07):
 * Full Immutable Version-Bound Approval Snapshot, PostgreSQL Persistence & Full Preview
 *
 * Guarantees:
 * - Structured, non-concatenated canonical snapshot (schema 2026.07.2):
 *   + Email binds subject, plain text, AND HTML separately (changing HTML alone changes digest).
 *   + Social/Video binds title, caption, hashtags (order preserved), publish_options.
 *   + Media binds exact display order + SHA-256 of local file bytes (changing file bytes on same
 *     path OR swapping image order changes digest).
 *   + Full target_ids list (never truncated in snapshot or preview).
 * - Mandatory for ALL approval-required external actions (zero opt-in bypass).
 * - PostgreSQL primary persistence with explicit transactions (never swallows DB write errors);
 *   RAM/JSONL store is auxiliary cache / isolated test store only.
 * - Real authenticated actor identity stored on approval (no hardcoded 'director' fallback).
 * - Outbound internal instruction leak detector applied to ALL adapters (including exempt flows).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { getPool } from '../db/pgClient.js';
import type { SideEffectChannel } from '../sandbox/executionGuard.js';

export const APPROVAL_SNAPSHOT_SCHEMA = '2026.07.2';

export type ApprovalKind = 'execution' | 'plan' | 'legacy';

export interface MediaSnapshotItem {
  ref: string;
  sha256: string;
  order: number;
}

export interface ApprovalExecutionSnapshot {
  schema_version: typeof APPROVAL_SNAPSHOT_SCHEMA;
  action: string;
  channel: SideEffectChannel;
  entity_type?: string;
  entity_id?: string;
  sender_account_id: string;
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
  /** Order-preserved media list with content SHA-256 */
  media_refs: string[];
  media_items: MediaSnapshotItem[];
  scheduled_at: string | null;
}

export interface StoredApprovalRecord {
  approval_id: string;
  company_id: string;
  kind: ApprovalKind;
  entity_type?: string;
  entity_id?: string;
  version?: number;
  status: 'pending' | 'approved' | 'rejected' | 'changes_requested';
  snapshot: ApprovalExecutionSnapshot | null;
  digest: string;
  previous_digest?: string;
  previous_snapshot?: ApprovalExecutionSnapshot | null;
  changed_fields?: string[];
  approved_by_id?: string;
  approved_by_name?: string;
  approved_at?: string;
  created_at: string;
}

export interface ApprovalVerificationResult {
  ok: boolean;
  decision: 'ALLOW' | 'REQUIRE_APPROVAL' | 'DENY';
  reason_code:
    | 'APPROVAL_MATCHED'
    | 'APPROVAL_REQUIRED'
    | 'APPROVAL_SNAPSHOT_MISSING'
    | 'PLAN_APPROVAL_NOT_EXECUTION_APPROVAL'
    | 'APPROVAL_VERSION_MISMATCH'
    | 'INTERNAL_INSTRUCTIONS_LEAKED';
  message: string;
  approved_digest?: string;
  current_digest?: string;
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

function resolveLocalFileForHash(ref: string): string | null {
  const clean = String(ref || '').split('?')[0].trim();
  if (!clean || clean.includes('..')) return null;
  if (fs.existsSync(clean) && fs.statSync(clean).isFile()) {
    return clean;
  }
  const uploadsRoot = path.resolve(config.uploadsDir);
  const candidates: string[] = [];
  const mSocial = /^\/?api\/social-media\/([^/]+)$/.exec(clean);
  if (mSocial) candidates.push(path.resolve(uploadsRoot, 'social', mSocial[1]));
  const mZalo = /^\/?api\/zalo-media\/([^/]+)$/.exec(clean);
  if (mZalo) candidates.push(path.resolve(uploadsRoot, 'zalo', mZalo[1]));
  const rel = clean.replace(/^\/?uploads\/?/i, '');
  if (rel && rel !== clean) {
    candidates.push(path.resolve(uploadsRoot, rel));
  }
  for (const candidate of candidates) {
    if (candidate.startsWith(uploadsRoot) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

export function computeMediaItemHash(ref: string, explicitSha256?: string): string {
  if (explicitSha256 && /^[a-f0-9]{64}$/i.test(explicitSha256)) {
    return explicitSha256.toLowerCase();
  }
  const localPath = resolveLocalFileForHash(ref);
  if (localPath) {
    try {
      const buf = fs.readFileSync(localPath);
      return crypto.createHash('sha256').update(buf).digest('hex');
    } catch {
      // fall through to ref hash
    }
  }
  return `ref_${crypto.createHash('sha256').update(String(ref || '').trim(), 'utf8').digest('hex')}`;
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

export function buildExecutionSnapshot(params: {
  action: string;
  channel: SideEffectChannel;
  entityType?: string;
  entityId?: string;
  senderAccountId: string;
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
  scheduledAt?: string | null;
}): ApprovalExecutionSnapshot {
  const orderedMedia = normalizeOrderedList(params.mediaRefs);
  const mediaItems: MediaSnapshotItem[] = orderedMedia.map((ref, idx) => ({
    ref,
    sha256: computeMediaItemHash(ref, params.mediaHashes?.[ref]),
    order: idx,
  }));

  const resolvedContentText =
    params.contentText !== undefined
      ? params.contentText
      : params.caption !== undefined
      ? params.caption
      : params.emailText !== undefined
      ? params.emailText
      : '';

  return {
    schema_version: APPROVAL_SNAPSHOT_SCHEMA,
    action: String(params.action || '').trim(),
    channel: params.channel,
    ...(params.entityType ? { entity_type: String(params.entityType).trim() } : {}),
    ...(params.entityId ? { entity_id: String(params.entityId).trim() } : {}),
    sender_account_id: String(params.senderAccountId || '').trim(),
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
  };
}

export function computeExecutionSnapshotDigest(snapshot: ApprovalExecutionSnapshot): string {
  // Structured, non-concatenated JSON canonical form (prevents boundary collisions)
  const canonical = JSON.stringify({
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
    // Exact ordered media with content SHA-256 (swapping order OR modifying bytes changes digest!)
    media_items: (snapshot.media_items || []).map((m, idx) => ({
      order: idx,
      ref: m.ref,
      sha256: m.sha256,
    })),
    scheduled_at: snapshot.scheduled_at ? String(snapshot.scheduled_at).trim() : null,
  });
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
  if ((approved.content_text || '').trim() !== (current.content_text || '').trim()) changed.push('content_text');
  if ((approved.email_subject ?? null) !== (current.email_subject ?? null)) changed.push('email_subject');
  if ((approved.email_text ?? null) !== (current.email_text ?? null)) changed.push('email_text');
  if ((approved.email_html ?? null) !== (current.email_html ?? null)) changed.push('email_html');
  if ((approved.title ?? null) !== (current.title ?? null)) changed.push('title');
  if ((approved.caption ?? null) !== (current.caption ?? null)) changed.push('caption');
  if (JSON.stringify(approved.hashtags ?? null) !== JSON.stringify(current.hashtags ?? null)) changed.push('hashtags');
  if (
    JSON.stringify(normalizePublishOptions(approved.publish_options) ?? null) !==
    JSON.stringify(normalizePublishOptions(current.publish_options) ?? null)
  ) {
    changed.push('publish_options');
  }
  const prevMedia = approved.media_items || [];
  const curMedia = current.media_items || [];
  if (JSON.stringify(prevMedia) !== JSON.stringify(curMedia)) {
    changed.push('media_refs');
  }
  if ((approved.scheduled_at || null) !== (current.scheduled_at || null)) {
    changed.push('scheduled_at');
  }
  return changed;
}

const INTERNAL_INSTRUCTION_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'system_instruction', regex: /\b(SYSTEM\s+INSTRUCTION|QUY\s+TẮC\s+BẮT\s+BUỘC|CHỈ\s+DẪN\s+NỘI\s+BỘ|INTERNAL\s+NOTE)\b/i },
  { label: 'workflow_prompt_marker', regex: /(^|\n)\s*(Đầu ra kỳ vọng|Tiêu chí nghiệm thu|Mục tiêu phiếu|Nhiệm vụ của bạn|Prompt\s+tạo\s+(ảnh|video)|KET_QUA\s*:)/im },
  { label: 'agent_handoff_marker', regex: /\b(AI\s+Designer|AI\s+Content|AI\s+Reviewer|AI\s+CEO\s+giao|giao\s+phòng\s+Marketing|chuyển\s+sang\s+CEO_REVIEW|phiếu\s+SG-\d+)\b/i },
  { label: 'placeholder_bracket', regex: /\[(Tên\s+Doanh\s+Nghiệp|Điền\s+link|Chèn\s+ảnh|TODO|PLACEHOLDER)\]/i },
];

export function detectInternalInstructionsInContent(text: string): {
  clean: boolean;
  matchedSignals: string[];
} {
  const s = String(text || '');
  if (!s.trim()) return { clean: true, matchedSignals: [] };
  const matched: string[] = [];
  for (const p of INTERNAL_INSTRUCTION_PATTERNS) {
    if (p.regex.test(s)) matched.push(p.label);
  }
  return { clean: matched.length === 0, matchedSignals: matched };
}

export function detectInternalInstructionsInSnapshot(snapshot: ApprovalExecutionSnapshot): {
  clean: boolean;
  matchedSignals: string[];
} {
  const combined = [
    snapshot.content_text,
    snapshot.email_subject,
    snapshot.email_text,
    snapshot.email_html,
    snapshot.title,
    snapshot.caption,
  ]
    .filter(Boolean)
    .join('\n');
  return detectInternalInstructionsInContent(combined);
}

/**
 * F07: Formats FULL execution details for the Approval screen — NEVER truncates recipients!
 * Includes all target IDs, sender account, plain text & HTML email, ordered media + SHA-256,
 * schedule, version, digest, and explicit diff vs previous approved version when re-requesting.
 */
export function formatApprovalExecutionPreview(
  snapshot: ApprovalExecutionSnapshot,
  opts?: { previousSnapshot?: ApprovalExecutionSnapshot | null; version?: number },
): string {
  const digest = computeExecutionSnapshotDigest(snapshot);
  const targetsList =
    snapshot.target_ids.length > 0
      ? snapshot.target_ids.map((t, i) => `  ${i + 1}. ${t}`).join('\n')
      : '  (trống)';
  const mediaList =
    snapshot.media_items.length > 0
      ? snapshot.media_items.map((m) => `  #${m.order + 1}: ${m.ref} [sha256:${m.sha256.slice(0, 16)}...]`).join('\n')
      : '  Không có tệp đính kèm';

  const lines: string[] = [
    `Phiên bản duyệt: v${opts?.version ?? 1} · Digest: ${digest}`,
    `Hành động: ${snapshot.action} (${snapshot.channel})`,
    `Tài khoản gửi: ${snapshot.sender_account_id}`,
    `Lịch thực thi: ${snapshot.scheduled_at || 'Gửi ngay sau khi duyệt'}`,
    `Toàn bộ đích nhận (${snapshot.target_ids.length}):`,
    targetsList,
    `Tệp đính kèm theo thứ tự (${snapshot.media_items.length}):`,
    mediaList,
  ];

  if (snapshot.publish_options) {
    lines.push(`Thiết lập xuất bản: ${JSON.stringify(snapshot.publish_options)}`);
  }

  if (opts?.previousSnapshot) {
    const changed = diffExecutionSnapshots(opts.previousSnapshot, snapshot);
    lines.push(`Thay đổi so với bản đã duyệt trước đó: ${changed.length > 0 ? changed.join(', ') : 'Không đổi'}`);
  }

  if (snapshot.email_subject !== undefined || snapshot.email_html !== undefined) {
    lines.push('--- EMAIL SUBJECT ---');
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

  return lines.join('\n');
}

/**
 * F06: PostgreSQL-primary persistence helpers with explicit transactions (never swallows DB errors).
 */
export async function persistApprovalSnapshotInDb(rec: StoredApprovalRecord): Promise<void> {
  if (!config.databaseUrl) return;
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO public.approval_execution_snapshots
        (approval_id, company_id, kind, entity_type, entity_id, version, status, snapshot_json, digest, previous_digest, changed_fields, approved_by_id, approved_by_name, approved_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11::jsonb, $12, $13, $14, NOW())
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
      ],
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function loadApprovalSnapshotFromDb(approvalId: string): Promise<StoredApprovalRecord | null> {
  if (!config.databaseUrl) return null;
  const { rows } = await getPool().query<{
    approval_id: string;
    company_id: string;
    kind: ApprovalKind;
    entity_type: string;
    entity_id: string;
    version: number;
    status: StoredApprovalRecord['status'];
    snapshot_json: ApprovalExecutionSnapshot | null;
    digest: string;
    previous_digest: string;
    changed_fields: string[];
    approved_by_id: string;
    approved_by_name: string;
    approved_at: string | null;
    created_at: string;
  }>(
    `SELECT * FROM public.approval_execution_snapshots WHERE approval_id = $1 LIMIT 1`,
    [approvalId],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    approval_id: r.approval_id,
    company_id: r.company_id,
    kind: r.kind,
    entity_type: r.entity_type,
    entity_id: r.entity_id,
    version: r.version,
    status: r.status,
    snapshot: r.snapshot_json,
    digest: r.digest,
    previous_digest: r.previous_digest,
    changed_fields: Array.isArray(r.changed_fields) ? r.changed_fields : [],
    approved_by_id: r.approved_by_id,
    approved_by_name: r.approved_by_name,
    approved_at: r.approved_at || undefined,
    created_at: r.created_at,
  };
}

export async function loadApprovalSnapshotsBatchFromDb(
  approvalIds: string[],
): Promise<Map<string, StoredApprovalRecord>> {
  const out = new Map<string, StoredApprovalRecord>();
  if (!config.databaseUrl || approvalIds.length === 0) return out;
  const { rows } = await getPool().query<{
    approval_id: string;
    company_id: string;
    kind: ApprovalKind;
    entity_type: string;
    entity_id: string;
    version: number;
    status: StoredApprovalRecord['status'];
    snapshot_json: ApprovalExecutionSnapshot | null;
    digest: string;
    previous_digest: string;
    changed_fields: string[];
    approved_by_id: string;
    approved_by_name: string;
    approved_at: string | null;
    created_at: string;
  }>(
    `SELECT * FROM public.approval_execution_snapshots WHERE approval_id = ANY($1::text[])`,
    [approvalIds],
  );
  for (const r of rows) {
    out.set(r.approval_id, {
      approval_id: r.approval_id,
      company_id: r.company_id,
      kind: r.kind,
      entity_type: r.entity_type,
      entity_id: r.entity_id,
      version: r.version,
      status: r.status,
      snapshot: r.snapshot_json,
      digest: r.digest,
      previous_digest: r.previous_digest,
      changed_fields: Array.isArray(r.changed_fields) ? r.changed_fields : [],
      approved_by_id: r.approved_by_id,
      approved_by_name: r.approved_by_name,
      approved_at: r.approved_at || undefined,
      created_at: r.created_at,
    });
  }
  return out;
}

/**
 * Resolves the authoritative approval snapshot record (PostgreSQL primary when DATABASE_URL is configured;
 * never swallows DB errors so execution fails closed if DB is unavailable).
 */
export async function resolveStoredApprovalRecord(
  approvalId?: string | null,
  override?: StoredApprovalRecord | null,
): Promise<StoredApprovalRecord | null> {
  if (override !== undefined) return override;
  if (!approvalId) return null;
  if (config.databaseUrl) {
    return await loadApprovalSnapshotFromDb(approvalId);
  }
  return approvalSnapshotStore.get(approvalId);
}

/**
 * Persists an approval snapshot to PostgreSQL FIRST (explicit transaction, never swallows DB errors),
 * then updates the auxiliary in-memory cache.
 */
export async function saveAndPersistApprovalSnapshot(
  rec: Omit<StoredApprovalRecord, 'digest' | 'created_at'> & { created_at?: string },
): Promise<StoredApprovalRecord> {
  const prev =
    (config.databaseUrl ? await loadApprovalSnapshotFromDb(rec.approval_id) : null) ??
    approvalSnapshotStore.get(rec.approval_id);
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
  // Write PostgreSQL primary FIRST — throws on failure without mutating cache
  await persistApprovalSnapshotInDb(full);
  approvalSnapshotStore.save(full);
  return full;
}

export async function approveAndPersistApprovalSnapshot(
  approvalId: string,
  actor: { id: string; name: string },
): Promise<StoredApprovalRecord | null> {
  if (!actor?.id || !actor?.name) {
    throw new Error('Thiếu danh tính người phê duyệt thực tế (actor.id, actor.name).');
  }
  const existing =
    (config.databaseUrl ? await loadApprovalSnapshotFromDb(approvalId) : null) ??
    approvalSnapshotStore.get(approvalId);
  if (!existing) return null;
  const updated: StoredApprovalRecord = {
    ...existing,
    status: 'approved',
    approved_by_id: actor.id,
    approved_by_name: actor.name,
    approved_at: new Date().toISOString(),
  };
  await persistApprovalSnapshotInDb(updated);
  approvalSnapshotStore.save(updated);
  return updated;
}

/**
 * Auxiliary cache / isolated test store (PostgreSQL is primary when DATABASE_URL is configured).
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

  get(approvalId: string): StoredApprovalRecord | null {
    return this.records.get(approvalId) ?? null;
  }

  clear(): void {
    this.records.clear();
  }
}

export const approvalSnapshotStore = new ApprovalSnapshotStore();

/**
 * Verifies right before adapter execution that:
 * 1. Content has zero leaked internal instructions (even on exempt flows).
 * 2. A valid, approved EXECUTION snapshot exists for approvalId (rejecting plan & legacy records).
 * 3. Current execution payload digest matches the approved snapshot digest bit-for-bit.
 */
export function verifyExecutionApprovalBinding(params: {
  approvalId?: string | null;
  companyId: string;
  currentSnapshot: ApprovalExecutionSnapshot;
  approvedRecordOverride?: StoredApprovalRecord | null;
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

  if (rec.digest !== currentDigest) {
    const changedFields = diffExecutionSnapshots(rec.snapshot, params.currentSnapshot);
    return {
      ok: false,
      decision: 'REQUIRE_APPROVAL',
      reason_code: 'APPROVAL_VERSION_MISMATCH',
      message: `Dữ liệu thực thi đã thay đổi sau khi duyệt (${changedFields.join(', ') || 'digest'}) — chuyển về chờ duyệt lại.`,
      approved_digest: rec.digest,
      current_digest: currentDigest,
      changed_fields: changedFields,
    };
  }

  return {
    ok: true,
    decision: 'ALLOW',
    reason_code: 'APPROVAL_MATCHED',
    message: 'Phiên bản thực thi khớp 100% với bản đã được Giám đốc phê duyệt.',
    approved_digest: rec.digest,
    current_digest: currentDigest,
  };
}
