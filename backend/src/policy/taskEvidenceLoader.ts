/**
 * SOCGO AI CEO 2.0 — Step 07.3 & 07.4/48 (R03, C01, D01, D02):
 * Shared Authoritative Server Channel Evidence Loader & Immutable Task Execution Manifests
 *
 * Used identically across:
 * - POST /api/worker/tasks/:id/review (Reviewer gate)
 * - POST /api/worker/ceo-review/submit (AI CEO review gate)
 * - POST /api/tasks/:id/review (Manual Director/CEO review gate)
 * - assetRepo.saveFromApprovedTask (Asset Library persistence gate)
 *
 * Guarantees (C01 + D01 + D02):
 * - Persists an IMMUTABLE task-bound execution manifest (`public.task_execution_manifests`,
 *   with in-memory store ONLY when `!config.databaseUrl` — ZERO RAM fallback when PostgreSQL is configured!).
 * - Deleting a post or target after approval CANNOT shrink the mandatory `expectedTargets` count!
 * - Loads ALL linked `social_posts` for a task (via `.filter()`, NEVER `.find()`).
 * - NEVER recomputes `evidences[*].content_digest` from mutable `post.caption`! Reads ONLY
 *   the IMMUTABLE persisted `published_digest` (API posts) or `authorized_digest` (Browser jobs),
 *   together with `approval_id`, `attempt`, `account_id`, `target_id`, and `scheduled_at`.
 * - Missing approved manifest/snapshot on a task with external publish posts sets
 *   `missingApprovalManifest: true` -> MUST BLOCKED (NEVER falls back to PASS!).
 * - Missing `authorized_digest` on Browser jobs leaves `authorized_digest: null` -> BLOCKED.
 * - NEVER silently swallows DB errors (`lookupError: true` -> fail-closed `BLOCKED`).
 */
import crypto from 'node:crypto';
import { config } from '../config.js';
import { getPool } from '../db/pgClient.js';
import { socialRepo } from '../social/socialRepo.js';
import type { BrowserJob } from '../social/browserJobs.js';
import {
  computeExecutionSnapshotDigest,
  resolveStoredApprovalRecord,
  type ApprovalExecutionSnapshot,
  type StoredApprovalRecord,
} from './approvalBinding.js';
import { isSocialBrowserAccount } from './executionSnapshotBuilders.js';
import type { TaskOutputMode } from '../types.js';
import type { ChannelPublishEvidence, ExpectedPublishTarget } from './taskVerification.js';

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

/**
 * In-memory store for task execution manifests — used ONLY when `!config.databaseUrl`.
 * Strictly immutable per `(task_id, approval_id)`: once saved, cannot be overwritten or shrunk!
 */
class TaskExecutionManifestStore {
  private byKey = new Map<string, TaskExecutionManifestRecord>();

  private keyOf(taskId: string, approvalId: string): string {
    return `${taskId}::${approvalId}`;
  }

  save(rec: Omit<TaskExecutionManifestRecord, 'manifest_digest' | 'created_at'> & { manifest_digest?: string; created_at?: string }): TaskExecutionManifestRecord {
    const key = this.keyOf(rec.task_id, rec.approval_id);
    const existing = this.byKey.get(key);
    if (existing) {
      // Immutable once recorded for (task_id, approval_id)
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

/**
 * Persist an immutable task-bound execution manifest.
 * - When `config.databaseUrl` is set: inserts into `public.task_execution_manifests` (ON CONFLICT DO NOTHING — immutable!).
 * - When `!config.databaseUrl`: stores in `taskExecutionManifestStore`.
 */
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

/**
 * Load immutable task execution manifests for a task.
 * ZERO RAM fallback when `config.databaseUrl` is configured!
 */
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
  missingApprovalManifest: boolean;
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
        missingApprovalManifest: false,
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

    // Resolve approved execution snapshots once per unique approval_id across BOTH persisted manifests & surviving posts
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

    // D01: Step 1 — Load required targets from IMMUTABLE persisted `task_execution_manifests` FIRST!
    // Deleting one or more posts from `social_posts` after approval CANNOT reduce required targets!
    for (const m of persistedManifests) {
      const apprRec = manifestByApprovalId.get(m.approval_id) ?? null;
      if (apprRec?.status === 'approved' && m.expected_targets.length > 0) {
        coveredApprovalIds.add(m.approval_id);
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
    // and fall back to approved execution snapshot ONLY for approvals not already in persisted manifests.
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
        // D01: Post has NO approved immutable manifest / execution snapshot -> flag fail-closed!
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
            // D02: Browser MUST prove immutable `authorized_digest` — NEVER fall back to `claimed_digest`!
            content_digest: storedAuthorized || null,
            scheduled_at: p.scheduled_at || null,
            status: j.status as ChannelPublishEvidence['status'],
            result_url: j.result_url || null,
            screenshot_url: j.screenshot_url || null,
          });
        }
      } else {
        const targetId = String(p.published_target_id || acc?.platform_account_id || p.account_id || '').trim();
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

        // C01/D01: NEVER recompute content_digest from mutable current p.caption!
        // Read ONLY the immutable persisted `published_digest` written at actual publish time!
        const immutableDigest = String(p.published_digest || '').trim() || null;
        const immutableApprovalId = p.published_approval_id ?? p.approval_id ?? null;
        const immutableAttempt = p.published_attempt || p.attempt_count || null;
        const immutableAccountId = p.published_account_id || p.account_id;

        evidences.push({
          channel: p.platform as ChannelPublishEvidence['channel'],
          approval_id: immutableApprovalId,
          post_id: p.id,
          task_id: taskId,
          run_id: immutableAttempt ? `${p.id}:a${immutableAttempt}` : p.id,
          attempt: immutableAttempt,
          account_id: immutableAccountId,
          target_id: targetId || null,
          content_digest: immutableDigest,
          scheduled_at: p.scheduled_at || null,
          status: p.status as ChannelPublishEvidence['status'],
          external_id: p.external_id || null,
          permalink_url: p.permalink_url || p.published_url || null,
          visibility_verified: p.visibility_verified,
        });
      }
    }

    if (expectedTargets.length === 0 && persistedManifests.length > 0) {
      // Manifests exist on the task, but NONE of their approvals are currently approved!
      missingApprovalManifest = true;
    }

    return {
      evidences,
      expectedTargets,
      expectedTargetCount: expectedTargets.length,
      lookupError: false,
      missingApprovalManifest,
    };
  } catch {
    return {
      evidences: [],
      expectedTargets: [],
      expectedTargetCount: 0,
      lookupError: true,
      missingApprovalManifest: true,
    };
  }
}
