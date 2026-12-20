/**
 * SOCGO AI CEO 2.0 — Step 07.3, 07.4 & Hotfix 07.4a/48 (R03, C01, D01, D02, H01–H04):
 * Shared Authoritative Server Channel Evidence Loader, Immutable Task Execution Manifests & Fail-Closed Run Binding
 *
 * Guarantees:
 * - H01: Separates `scheduled_digest` (persisted at scheduling/approval time) from `published_digest`
 *   (persisted at actual publish time). NEVER reuses `published_digest` to verify an unpublished post!
 * - H02: Computes `manifestOutputMode` (highest strictness across approved `task_execution_manifests`) so
 *   tampering `tasks.output_mode` to `draft_only` can NEVER bypass approved verification requirements!
 * - H04: `resolveLatestTaskRunBinding` FAILS CLOSED on DB error (`RUN_LOOKUP_ERROR`) AND when no valid
 *   succeeded run (`run_id`, `attempt >= 1`) exists (`MISSING_VALID_TASK_RUN`).
 */
import crypto from 'node:crypto';
import { config } from '../config.js';
import { repo } from '../db/index.js';
import { getPool } from '../db/pgClient.js';
import { socialRepo } from '../social/socialRepo.js';
import type { BrowserJob } from '../social/browserJobs.js';
import type { SocialAccount, SocialPost } from '../social/types.js';
import {
  computeExecutionSnapshotDigest,
  resolveStoredApprovalRecord,
  type ApprovalExecutionSnapshot,
  type StoredApprovalRecord,
} from './approvalBinding.js';
import { isSocialBrowserAccount } from './executionSnapshotBuilders.js';
import type { TaskOutputMode, TaskRun } from '../types.js';
import {
  stricterOutputMode,
  type ChannelPublishEvidence,
  type ExpectedPublishTarget,
} from './taskVerification.js';

export interface TaskExecutionManifestRecord {
  company_id: string;
  task_id: string;
  approval_id: string;
  output_mode: TaskOutputMode;
  task_output_hash: string;
  expected_targets: ExpectedPublishTarget[];
  manifest_digest: string;
  created_at: string;
}

export interface TaskRunBindingResolution {
  ok: boolean;
  lookupError: boolean;
  hasRuns: boolean;
  validSucceededRun: boolean;
  latestRunId?: string;
  latestAttempt?: number;
  reason_code?: 'RUN_LOOKUP_ERROR' | 'MISSING_VALID_TASK_RUN';
  message?: string;
}

/**
 * Hotfix B07.4a (H04): Fail-closed task execution run verifier shared across
 * Reviewer (/tasks/:id/review), AI CEO (/ceo-review/submit), and AssetRepo (saveFromApprovedTask).
 *
 * - DB error from `repo.listTaskRuns` -> `ok: false, lookupError: true, reason_code: 'RUN_LOOKUP_ERROR'` (NEVER valid!).
 * - Missing/empty runs or latest attempt not `succeeded` -> `ok: false, reason_code: 'MISSING_VALID_TASK_RUN'`.
 * - ONLY returns `ok: true` when latest execution run is `succeeded` with verified `run_id` and `attempt >= 1`.
 */
export async function resolveLatestTaskRunBinding(
  taskId: string,
  listRunsFn: (id: string) => Promise<TaskRun[]> = (id) => repo.listTaskRuns(id),
): Promise<TaskRunBindingResolution> {
  let runs: TaskRun[];
  try {
    runs = await listRunsFn(taskId);
  } catch {
    return {
      ok: false,
      lookupError: true,
      hasRuns: false,
      validSucceededRun: false,
      reason_code: 'RUN_LOOKUP_ERROR',
      message: 'Lỗi truy vấn lượt thực thi (task_runs) từ cơ sở dữ liệu — chặn nghiệm thu và lưu Kho tài sản (fail-closed).',
    };
  }

  if (!Array.isArray(runs) || runs.length === 0) {
    return {
      ok: false,
      lookupError: false,
      hasRuns: false,
      validSucceededRun: false,
      reason_code: 'MISSING_VALID_TASK_RUN',
      message: 'Chưa xác minh được lượt thực thi hợp lệ (run_id, attempt) của phiếu — không thể nghiệm thu hoặc lưu Kho tài sản.',
    };
  }

  const sorted = [...runs].sort((a, b) => {
    const da = Number(b.attempt || 0) - Number(a.attempt || 0);
    if (da !== 0) return da;
    return String(b.finished_at || b.started_at || '').localeCompare(String(a.finished_at || a.started_at || ''));
  });
  const newest = sorted[0];
  const validId = String(newest.id || '').trim();
  const validAttempt = Number.isInteger(Number(newest.attempt)) && Number(newest.attempt) >= 1;
  if (newest.status !== 'succeeded' || !validId || !validAttempt) {
    return {
      ok: false,
      lookupError: false,
      hasRuns: true,
      validSucceededRun: false,
      reason_code: 'MISSING_VALID_TASK_RUN',
      message: `Lượt thực thi mới nhất không đạt trạng thái succeeded hợp lệ (status="${newest.status}", run_id="${validId || 'trống'}", attempt=${newest.attempt ?? 'trống'}) — không thể nghiệm thu hoặc lưu Kho tài sản.`,
    };
  }

  return {
    ok: true,
    lookupError: false,
    hasRuns: true,
    validSucceededRun: true,
    latestRunId: validId,
    latestAttempt: Number(newest.attempt),
  };
}

/**
 * Hotfix B07.4a (H01): Extracts exact immutable schedule proof fields from an approved execution snapshot
 * when a `social_posts` record transitions to `'scheduled'` after approval.
 */
export function extractScheduleProofForPost(args: {
  post: Pick<SocialPost, 'id' | 'account_id' | 'approval_id' | 'platform'>;
  approvedRecord: StoredApprovalRecord | null;
  account?: SocialAccount;
}): {
  scheduled_digest: string;
  scheduled_approval_id: string | null;
  scheduled_account_id: string | null;
  scheduled_target_id: string;
} {
  const rec = args.approvedRecord;
  if (!rec || rec.status !== 'approved' || !rec.snapshot) {
    return {
      scheduled_digest: '',
      scheduled_approval_id: null,
      scheduled_account_id: null,
      scheduled_target_id: '',
    };
  }

  const snap = rec.snapshot;
  const children = Array.isArray(snap.child_payloads) ? snap.child_payloads : [];
  const matchingChild =
    children.find((c) => c.entity_id === args.post.id) ||
    (children.length === 1 ? children[0] : undefined);

  if (matchingChild) {
    const targetId = String(
      matchingChild.target_ids[0] ||
        args.account?.platform_account_id ||
        matchingChild.sender_account_id ||
        args.post.account_id ||
        '',
    ).trim();
    return {
      scheduled_digest: String(matchingChild.digest || '').trim(),
      scheduled_approval_id: rec.approval_id,
      scheduled_account_id: matchingChild.sender_account_id || args.post.account_id || null,
      scheduled_target_id: targetId,
    };
  }

  const digest = String(rec.digest || computeExecutionSnapshotDigest(snap)).trim();
  const targetId = String(
    snap.target_ids[0] ||
      args.account?.platform_account_id ||
      snap.sender_account_id ||
      args.post.account_id ||
      '',
  ).trim();
  return {
    scheduled_digest: digest,
    scheduled_approval_id: rec.approval_id,
    scheduled_account_id: snap.sender_account_id || args.post.account_id || null,
    scheduled_target_id: targetId,
  };
}

function stableManifestJson(input: unknown): string {
  if (input === null || typeof input !== 'object') return JSON.stringify(input);
  if (Array.isArray(input)) return `[${input.map((v) => stableManifestJson(v)).join(',')}]`;
  const obj = input as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableManifestJson(obj[k])}`).join(',')}}`;
}

export function computeTaskManifestDigest(input: {
  task_id: string;
  approval_id: string;
  output_mode: TaskOutputMode;
  task_output_hash: string;
  expected_targets: ExpectedPublishTarget[];
}): string {
  return crypto
    .createHash('sha256')
    .update(stableManifestJson(input), 'utf8')
    .digest('hex');
}

export function buildExpectedTargetsFromExecutionSnapshot(args: {
  approvalId: string;
  taskId: string;
  defaultPostId?: string | null;
  snapshot: ApprovalExecutionSnapshot;
  parentDigest?: string;
}): ExpectedPublishTarget[] {
  const out: ExpectedPublishTarget[] = [];
  const children = Array.isArray(args.snapshot.child_payloads) ? args.snapshot.child_payloads : [];
  if (children.length > 0) {
    for (const c of children) {
      const cTargets = c.target_ids.length > 0 ? c.target_ids : [c.sender_account_id];
      for (const tid of cTargets) {
        out.push({
          approval_id: args.approvalId,
          task_id: args.taskId,
          post_id: c.entity_id || args.defaultPostId || null,
          channel: c.channel as ExpectedPublishTarget['channel'],
          account_id: c.sender_account_id,
          target_id: tid,
          content_digest: c.digest,
          scheduled_at: c.scheduled_at ?? args.snapshot.scheduled_at ?? null,
        });
      }
    }
    return out;
  }

  const parentDigest = args.parentDigest || computeExecutionSnapshotDigest(args.snapshot);
  const sTargets =
    args.snapshot.target_ids.length > 0 ? args.snapshot.target_ids : [args.snapshot.sender_account_id];
  for (const tid of sTargets) {
    out.push({
      approval_id: args.approvalId,
      task_id: args.taskId,
      post_id: args.defaultPostId || null,
      channel: args.snapshot.channel as ExpectedPublishTarget['channel'],
      account_id: args.snapshot.sender_account_id,
      target_id: tid,
      content_digest: parentDigest,
      scheduled_at: args.snapshot.scheduled_at ?? null,
    });
  }
  return out;
}

class TaskExecutionManifestStore {
  private byKey = new Map<string, TaskExecutionManifestRecord>();

  private keyOf(taskId: string, approvalId: string): string {
    return `${taskId}::${approvalId}`;
  }

  save(
    rec: Omit<TaskExecutionManifestRecord, 'manifest_digest' | 'created_at'> & {
      manifest_digest?: string;
      created_at?: string;
    },
  ): TaskExecutionManifestRecord {
    const key = this.keyOf(rec.task_id, rec.approval_id);
    const existing = this.byKey.get(key);
    if (existing) {
      return existing;
    }
    const clonedTargets = rec.expected_targets.map((t) => ({ ...t }));
    const full: TaskExecutionManifestRecord = {
      company_id: rec.company_id,
      task_id: rec.task_id,
      approval_id: rec.approval_id,
      output_mode: rec.output_mode,
      task_output_hash: rec.task_output_hash,
      expected_targets: clonedTargets,
      manifest_digest:
        rec.manifest_digest ||
        computeTaskManifestDigest({
          task_id: rec.task_id,
          approval_id: rec.approval_id,
          output_mode: rec.output_mode,
          task_output_hash: rec.task_output_hash,
          expected_targets: clonedTargets,
        }),
      created_at: rec.created_at || new Date().toISOString(),
    };
    this.byKey.set(key, full);
    return full;
  }

  listByTask(taskId: string): TaskExecutionManifestRecord[] {
    const res: TaskExecutionManifestRecord[] = [];
    for (const r of this.byKey.values()) {
      if (r.task_id === taskId) {
        res.push({
          ...r,
          expected_targets: r.expected_targets.map((t) => ({ ...t })),
        });
      }
    }
    res.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return res;
  }

  clear(): void {
    this.byKey.clear();
  }
}

export const taskExecutionManifestStore = new TaskExecutionManifestStore();

export async function saveAndPersistTaskExecutionManifest(input: {
  company_id: string;
  task_id: string;
  approval_id: string;
  output_mode: TaskOutputMode;
  task_output_hash?: string;
  expected_targets: ExpectedPublishTarget[];
}): Promise<TaskExecutionManifestRecord> {
  const clonedTargets = input.expected_targets.map((t) => ({ ...t }));
  const taskOutputHash = String(input.task_output_hash || '');
  const manifestDigest = computeTaskManifestDigest({
    task_id: input.task_id,
    approval_id: input.approval_id,
    output_mode: input.output_mode,
    task_output_hash: taskOutputHash,
    expected_targets: clonedTargets,
  });
  const nowIso = new Date().toISOString();
  const record: TaskExecutionManifestRecord = {
    company_id: input.company_id,
    task_id: input.task_id,
    approval_id: input.approval_id,
    output_mode: input.output_mode,
    task_output_hash: taskOutputHash,
    expected_targets: clonedTargets,
    manifest_digest: manifestDigest,
    created_at: nowIso,
  };

  if (config.databaseUrl) {
    const pool = getPool();
    await pool.query(
      `INSERT INTO public.task_execution_manifests
        (company_id, task_id, approval_id, output_mode, task_output_hash, manifest_json, manifest_digest)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
       ON CONFLICT (company_id, task_id, approval_id) DO NOTHING`,
      [
        record.company_id,
        record.task_id,
        record.approval_id,
        record.output_mode,
        record.task_output_hash,
        JSON.stringify({ expected_targets: clonedTargets }),
        record.manifest_digest,
      ],
    );
    return record;
  }

  return taskExecutionManifestStore.save(record);
}

export async function loadTaskExecutionManifests(
  taskId: string,
  companyId: string = config.defaultCompanyId,
): Promise<TaskExecutionManifestRecord[]> {
  if (config.databaseUrl) {
    const pool = getPool();
    const { rows } = await pool.query<{
      company_id: string;
      task_id: string;
      approval_id: string;
      output_mode: string;
      task_output_hash: string;
      manifest_json: { expected_targets?: ExpectedPublishTarget[] } | ExpectedPublishTarget[] | null;
      manifest_digest: string;
      created_at: string | Date;
    }>(
      `SELECT company_id, task_id, approval_id, output_mode, task_output_hash, manifest_json, manifest_digest, created_at
         FROM public.task_execution_manifests
        WHERE company_id = $1 AND task_id = $2
        ORDER BY created_at DESC`,
      [companyId, taskId],
    );
    return rows.map((r) => {
      const mj = r.manifest_json;
      const targets = Array.isArray(mj)
        ? mj
        : mj && Array.isArray(mj.expected_targets)
          ? mj.expected_targets
          : [];
      return {
        company_id: r.company_id,
        task_id: r.task_id,
        approval_id: r.approval_id,
        output_mode: (r.output_mode || 'publish_real') as TaskOutputMode,
        task_output_hash: r.task_output_hash || '',
        expected_targets: targets,
        manifest_digest: r.manifest_digest || '',
        created_at: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at || ''),
      };
    });
  }
  return taskExecutionManifestStore.listByTask(taskId);
}

export interface LoadedTaskChannelEvidence {
  evidences: ChannelPublishEvidence[];
  expectedTargets: ExpectedPublishTarget[];
  expectedTargetCount: number;
  lookupError: boolean;
  manifestLookupState: 'verified_none' | 'verified_present' | 'db_error';
  missingApprovalManifest: boolean;
  manifestOutputMode: TaskOutputMode | null;
}

export async function loadServerTaskChannelEvidences(taskId: string): Promise<LoadedTaskChannelEvidence> {
  try {
    const [persistedManifests, allPosts, allAccounts, fbTargets] = await Promise.all([
      loadTaskExecutionManifests(taskId),
      socialRepo.listPosts(),
      socialRepo.listAccounts().catch(() => []),
      socialRepo.listTargets('facebook').catch(() => []),
    ]);
    const linkedPosts = allPosts.filter((p) => p.source_task_id === taskId);
    if (linkedPosts.length === 0 && persistedManifests.length === 0) {
      return {
        evidences: [],
        expectedTargets: [],
        expectedTargetCount: 0,
        lookupError: false,
        manifestLookupState: 'verified_none',
        missingApprovalManifest: false,
        manifestOutputMode: null,
      };
    }

    const accountsById = new Map(allAccounts.map((a) => [a.id, a]));
    const targetsById = new Map(fbTargets.map((t) => [t.id, t]));
    const postIds = linkedPosts.map((p) => p.id);

    const browserJobsByPost = new Map<string, BrowserJob[]>();
    if (config.databaseUrl && postIds.length > 0) {
      const { rows } = await getPool().query<BrowserJob>(
        `SELECT * FROM public.social_browser_jobs WHERE post_id = ANY($1::uuid[])`,
        [postIds],
      );
      for (const j of rows) {
        const list = browserJobsByPost.get(j.post_id) || [];
        list.push(j);
        browserJobsByPost.set(j.post_id, list);
      }
    }

    const manifestByApprovalId = new Map<string, StoredApprovalRecord | null>();
    const uniqueApprovalIds = Array.from(
      new Set([
        ...persistedManifests.map((m) => m.approval_id),
        ...linkedPosts.map((p) => p.approval_id).filter((id): id is string => Boolean(id)),
      ]),
    );
    for (const apprId of uniqueApprovalIds) {
      const rec = await resolveStoredApprovalRecord(apprId);
      manifestByApprovalId.set(apprId, rec);
    }

    const evidences: ChannelPublishEvidence[] = [];
    const expectedTargets: ExpectedPublishTarget[] = [];
    const coveredApprovalIds = new Set<string>();
    let missingApprovalManifest = false;
    let manifestOutputMode: TaskOutputMode | null = null;

    // D01 & H02: Step 1 — Load required targets & strictest output_mode from IMMUTABLE persisted manifests FIRST!
    for (const m of persistedManifests) {
      const apprRec = manifestByApprovalId.get(m.approval_id) ?? null;
      if (apprRec?.status === 'approved' && m.expected_targets.length > 0) {
        coveredApprovalIds.add(m.approval_id);
        manifestOutputMode = manifestOutputMode
          ? stricterOutputMode(manifestOutputMode, m.output_mode)
          : m.output_mode;
        for (const t of m.expected_targets) {
          expectedTargets.push({
            ...t,
            task_id: t.task_id || taskId,
            approval_id: t.approval_id || m.approval_id,
          });
        }
      }
    }

    // Step 2 — Collect evidences from surviving `social_posts` & `social_browser_jobs`
    for (const p of linkedPosts) {
      const acc = p.account_id ? accountsById.get(p.account_id) : undefined;
      const jobs = browserJobsByPost.get(p.id) || [];
      const isBrowser = isSocialBrowserAccount(acc) || jobs.length > 0;
      const approvedRec = p.approval_id ? manifestByApprovalId.get(p.approval_id) ?? null : null;
      const approvedSnap = approvedRec?.status === 'approved' ? approvedRec.snapshot : null;

      let populatedFromApprovedManifest = Boolean(p.approval_id && coveredApprovalIds.has(p.approval_id));

      if (!populatedFromApprovedManifest && approvedSnap && p.approval_id) {
        const children = Array.isArray(approvedSnap.child_payloads) ? approvedSnap.child_payloads : [];
        if (children.length > 0) {
          const matchingChildren = children.filter((c) => !c.entity_id || c.entity_id === p.id);
          if (matchingChildren.length > 0) {
            populatedFromApprovedManifest = true;
            for (const c of matchingChildren) {
              const cTargets = c.target_ids.length > 0 ? c.target_ids : [c.sender_account_id];
              for (const tid of cTargets) {
                expectedTargets.push({
                  approval_id: p.approval_id,
                  task_id: taskId,
                  post_id: p.id,
                  channel: c.channel as ExpectedPublishTarget['channel'],
                  account_id: c.sender_account_id,
                  target_id: tid,
                  content_digest: c.digest,
                  scheduled_at: c.scheduled_at ?? approvedSnap.scheduled_at ?? null,
                });
              }
            }
          }
        } else if (approvedRec?.digest) {
          populatedFromApprovedManifest = true;
          const sTargets =
            approvedSnap.target_ids.length > 0 ? approvedSnap.target_ids : [approvedSnap.sender_account_id];
          for (const tid of sTargets) {
            expectedTargets.push({
              approval_id: p.approval_id,
              task_id: taskId,
              post_id: p.id,
              channel: approvedSnap.channel as ExpectedPublishTarget['channel'],
              account_id: approvedSnap.sender_account_id,
              target_id: tid,
              content_digest: approvedRec.digest,
              scheduled_at: approvedSnap.scheduled_at ?? null,
            });
          }
        }
      }

      if (!populatedFromApprovedManifest) {
        missingApprovalManifest = true;
      }

      if (isBrowser) {
        if (!populatedFromApprovedManifest) {
          const requiredTargetUrls: string[] = [];
          for (const tid of p.target_ids || []) {
            const t = targetsById.get(tid);
            requiredTargetUrls.push(t?.target_url || tid);
          }
          if (requiredTargetUrls.length === 0 && acc?.profile_url) {
            requiredTargetUrls.push(acc.profile_url);
          }
          for (const targetUrl of requiredTargetUrls) {
            expectedTargets.push({
              approval_id: p.approval_id || null,
              task_id: taskId,
              post_id: p.id,
              channel: 'browser',
              account_id: p.account_id,
              target_id: targetUrl,
              content_digest: null,
              scheduled_at: p.scheduled_at || null,
            });
          }
        }

        if (jobs.length === 0 && p.status === 'scheduled') {
          const schedDigest = String(p.scheduled_digest || '').trim() || null;
          const schedTarget = String(p.scheduled_target_id || acc?.profile_url || '').trim();
          evidences.push({
            channel: 'browser',
            approval_id: p.scheduled_approval_id ?? p.approval_id ?? null,
            post_id: p.id,
            task_id: taskId,
            run_id: p.id,
            attempt: null,
            account_id: p.scheduled_account_id || p.account_id,
            target_id: schedTarget || null,
            claimed_digest: null,
            authorized_digest: null,
            content_digest: null,
            scheduled_digest: schedDigest,
            scheduled_at: p.scheduled_at || null,
            status: 'scheduled',
          });
        }

        for (const j of jobs) {
          const jobTarget = j.target_url || j.target_id || acc?.profile_url || '';
          const storedClaimed = String(j.claimed_digest || '').trim() || null;
          const storedAuthorized = String(j.authorized_digest || '').trim() || null;
          evidences.push({
            channel: 'browser',
            approval_id: j.approval_id || p.approval_id || null,
            post_id: p.id,
            task_id: taskId,
            run_id: `${j.id}:a${j.attempts}`,
            attempt: j.attempts || null,
            account_id: j.account_id,
            target_id: jobTarget,
            claimed_digest: storedClaimed,
            authorized_digest: storedAuthorized,
            content_digest: storedAuthorized || null,
            scheduled_digest: String(p.scheduled_digest || '').trim() || null,
            scheduled_at: p.scheduled_at || null,
            status: j.status as ChannelPublishEvidence['status'],
            result_url: j.result_url || null,
            screenshot_url: j.screenshot_url || null,
          });
        }
      } else {
        const isScheduledOnly = p.status === 'scheduled';
        const targetId = String(
          (isScheduledOnly ? p.scheduled_target_id : p.published_target_id) ||
            acc?.platform_account_id ||
            p.account_id ||
            '',
        ).trim();
        if (!populatedFromApprovedManifest) {
          expectedTargets.push({
            approval_id: p.approval_id || null,
            task_id: taskId,
            post_id: p.id,
            channel: p.platform as ExpectedPublishTarget['channel'],
            account_id: p.account_id,
            target_id: targetId || null,
            content_digest: null,
            scheduled_at: p.scheduled_at || null,
          });
        }

        // H01: Strictly separate `published_digest` (for published) vs `scheduled_digest` (for scheduled)!
        const immutablePublishedDigest = String(p.published_digest || '').trim() || null;
        const immutableScheduledDigest = String(p.scheduled_digest || '').trim() || null;
        const immutableApprovalId = isScheduledOnly
          ? (p.scheduled_approval_id ?? p.approval_id ?? null)
          : (p.published_approval_id ?? p.approval_id ?? null);
        const immutableAttempt = p.published_attempt || p.attempt_count || null;
        const immutableAccountId = isScheduledOnly
          ? (p.scheduled_account_id || p.account_id)
          : (p.published_account_id || p.account_id);

        evidences.push({
          channel: p.platform as ChannelPublishEvidence['channel'],
          approval_id: immutableApprovalId,
          post_id: p.id,
          task_id: taskId,
          run_id: immutableAttempt ? `${p.id}:a${immutableAttempt}` : p.id,
          attempt: immutableAttempt,
          account_id: immutableAccountId,
          target_id: targetId || null,
          content_digest: immutablePublishedDigest,
          scheduled_digest: immutableScheduledDigest,
          scheduled_at: p.scheduled_at || null,
          status: p.status as ChannelPublishEvidence['status'],
          external_id: p.external_id || null,
          permalink_url: p.permalink_url || p.published_url || null,
          visibility_verified: p.visibility_verified,
        });
      }
    }

    if (expectedTargets.length === 0 && persistedManifests.length > 0) {
      missingApprovalManifest = true;
    }

    return {
      evidences,
      expectedTargets,
      expectedTargetCount: expectedTargets.length,
      lookupError: false,
      manifestLookupState: persistedManifests.length > 0 ? 'verified_present' : 'verified_none',
      missingApprovalManifest,
      manifestOutputMode,
    };
  } catch {
    return {
      evidences: [],
      expectedTargets: [],
      expectedTargetCount: 0,
      lookupError: true,
      manifestLookupState: 'db_error',
      missingApprovalManifest: true,
      manifestOutputMode: null,
    };
  }
}

/**
 * Hotfix B07.4a (H02) & Step 08 (B08.0): Shared fail-closed channel evidence loader helper used by ALL review & asset gates.
 * Always queries `loadTaskExecutionManifests(taskId)` even when `task.output_mode === 'draft_only'`:
 * - Clean DB query with 0 manifests -> `lookupError: false, manifestLookupState: 'verified_none'` (valid draft passes!)
 * - DB error reading manifests -> `lookupError: true, manifestLookupState: 'db_error'` (MUST BLOCKED across all gates!)
 */
export async function loadTaskChannelEvidencesForGate(
  taskId: string,
  resolvedOutputMode: TaskOutputMode,
): Promise<LoadedTaskChannelEvidence> {
  if (resolvedOutputMode !== 'draft_only') {
    return loadServerTaskChannelEvidences(taskId);
  }
  let manifests: TaskExecutionManifestRecord[];
  try {
    manifests = await loadTaskExecutionManifests(taskId);
  } catch {
    return {
      evidences: [],
      expectedTargets: [],
      expectedTargetCount: 0,
      lookupError: true,
      manifestLookupState: 'db_error',
      missingApprovalManifest: true,
      manifestOutputMode: null,
    };
  }
  if (manifests.length > 0) {
    return loadServerTaskChannelEvidences(taskId);
  }
  return {
    evidences: [],
    expectedTargets: [],
    expectedTargetCount: 0,
    lookupError: false,
    manifestLookupState: 'verified_none',
    missingApprovalManifest: false,
    manifestOutputMode: null,
  };
}
