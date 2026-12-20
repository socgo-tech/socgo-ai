/**
 * SOCGO AI CEO 2.0 — Step 07/48: Version-Bound Approval Snapshot & Outbound Content Guard
 *
 * Guarantees:
 * - Every approval-required outbound action (Zalo, Email, Facebook, TikTok, YouTube, Browser)
 *   binds an immutable canonical snapshot (action, channel, sender_account_id, target_ids,
 *   content_text, media_refs, scheduled_at) to its approval_id via SHA-256 digest.
 * - Immediately before adapter execution, current execution data is compared against the
 *   approved snapshot. ANY change to caption/text, media/files, sender account, target(s),
 *   or schedule invalidates the prior approval -> REQUIRE_APPROVAL (APPROVAL_VERSION_MISMATCH).
 * - Never infers execution approval solely from approval_id presence, scheduled/publishing
 *   status, or a plan-level approval. Legacy records lacking a snapshot require re-confirmation.
 * - Detects leaked internal workflow/AI prompt instructions in outbound publish captions.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { SideEffectChannel } from '../sandbox/executionGuard.js';

export const APPROVAL_SNAPSHOT_SCHEMA = '2026.07.1';

export type ApprovalKind = 'execution' | 'plan' | 'legacy';

export interface ApprovalExecutionSnapshot {
  schema_version: typeof APPROVAL_SNAPSHOT_SCHEMA;
  action: string;
  channel: SideEffectChannel;
  sender_account_id: string;
  target_ids: string[];
  content_text: string;
  media_refs: string[];
  scheduled_at: string | null;
}

export interface StoredApprovalRecord {
  approval_id: string;
  company_id: string;
  kind: ApprovalKind;
  status: 'pending' | 'approved' | 'rejected' | 'changes_requested';
  snapshot: ApprovalExecutionSnapshot | null;
  digest: string;
  approved_by?: string;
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

function normalizeStringList(items: string[] | undefined | null): string[] {
  if (!Array.isArray(items)) return [];
  return Array.from(new Set(items.map((x) => String(x || '').trim()).filter(Boolean))).sort();
}

export function buildExecutionSnapshot(params: {
  action: string;
  channel: SideEffectChannel;
  senderAccountId: string;
  targetIds: string[];
  contentText: string;
  mediaRefs?: string[] | null;
  scheduledAt?: string | null;
}): ApprovalExecutionSnapshot {
  return {
    schema_version: APPROVAL_SNAPSHOT_SCHEMA,
    action: String(params.action || '').trim(),
    channel: params.channel,
    sender_account_id: String(params.senderAccountId || '').trim(),
    target_ids: normalizeStringList(params.targetIds),
    content_text: String(params.contentText || '').replace(/\r\n/g, '\n').trim(),
    media_refs: normalizeStringList(params.mediaRefs),
    scheduled_at: params.scheduledAt ? String(params.scheduledAt).trim() : null,
  };
}

export function computeExecutionSnapshotDigest(snapshot: ApprovalExecutionSnapshot): string {
  const canonical = JSON.stringify({
    v: snapshot.schema_version,
    action: snapshot.action,
    channel: snapshot.channel,
    sender_account_id: snapshot.sender_account_id,
    target_ids: normalizeStringList(snapshot.target_ids),
    content_text: snapshot.content_text.replace(/\r\n/g, '\n').trim(),
    media_refs: normalizeStringList(snapshot.media_refs),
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
  if (approved.sender_account_id !== current.sender_account_id) changed.push('sender_account_id');
  if (JSON.stringify(normalizeStringList(approved.target_ids)) !== JSON.stringify(normalizeStringList(current.target_ids))) {
    changed.push('target_ids');
  }
  if (approved.content_text.replace(/\r\n/g, '\n').trim() !== current.content_text.replace(/\r\n/g, '\n').trim()) {
    changed.push('content_text');
  }
  if (JSON.stringify(normalizeStringList(approved.media_refs)) !== JSON.stringify(normalizeStringList(current.media_refs))) {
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

/**
 * Checks whether outbound publishable text accidentally contains internal AI/workflow instructions.
 */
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

/**
 * Formats full execution details for display on the Director Approval screen so the reviewer
 * sees the exact action, account, targets, schedule, media files, and full content text.
 */
export function formatApprovalExecutionPreview(snapshot: ApprovalExecutionSnapshot): string {
  const digest = computeExecutionSnapshotDigest(snapshot);
  const targetsPreview =
    snapshot.target_ids.length <= 5
      ? snapshot.target_ids.join(', ') || '(trống)'
      : `${snapshot.target_ids.slice(0, 5).join(', ')} (+${snapshot.target_ids.length - 5} đích khác)`;
  const mediaPreview = snapshot.media_refs.length > 0 ? snapshot.media_refs.join(', ') : 'Không có tệp đính kèm';
  return [
    `Hành động: ${snapshot.action} (${snapshot.channel})`,
    `Tài khoản gửi: ${snapshot.sender_account_id}`,
    `Đích nhận (${snapshot.target_ids.length}): ${targetsPreview}`,
    `Lịch thực thi: ${snapshot.scheduled_at || 'Gửi ngay sau khi duyệt'}`,
    `Tệp đính kèm (${snapshot.media_refs.length}): ${mediaPreview}`,
    `Mã phiên bản duyệt: ${digest}`,
    `--- NỘI DUNG THỰC THI ---`,
    snapshot.content_text || '(trống)',
  ].join('\n');
}

/**
 * Server-side store for version-bound approval snapshots (in-memory + optional JSONL persistence).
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

  private persist(rec: StoredApprovalRecord): void {
    if (!this.filePath) return;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.appendFileSync(this.filePath, `${JSON.stringify(rec)}\n`, 'utf8');
    } catch {
      // non-fatal
    }
  }

  save(rec: Omit<StoredApprovalRecord, 'digest' | 'created_at'> & { created_at?: string }): StoredApprovalRecord {
    const digest = rec.snapshot ? computeExecutionSnapshotDigest(rec.snapshot) : '';
    const full: StoredApprovalRecord = {
      ...rec,
      digest,
      created_at: rec.created_at || new Date().toISOString(),
    };
    this.records.set(full.approval_id, full);
    this.persist(full);
    return full;
  }

  approve(approvalId: string, approvedBy: string): StoredApprovalRecord | null {
    const existing = this.records.get(approvalId);
    if (!existing) return null;
    const updated: StoredApprovalRecord = {
      ...existing,
      status: 'approved',
      approved_by: approvedBy,
      approved_at: new Date().toISOString(),
    };
    this.records.set(approvalId, updated);
    this.persist(updated);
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
 * 1. Content has zero leaked internal instructions.
 * 2. A valid, approved EXECUTION snapshot exists for approvalId (rejecting plan approvals & legacy records without snapshots).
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
  // 1. Check leaked internal instructions before publishing/sending
  if (params.checkInternalLeak !== false) {
    const leak = detectInternalInstructionsInContent(params.currentSnapshot.content_text);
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
