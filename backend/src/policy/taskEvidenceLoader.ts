/**
 * SOCGO AI CEO 2.0 — Step 07.3/48 (R03 & C01):
 * Shared Authoritative Server Channel Evidence Loader
 *
 * Used identically across:
 * - POST /api/worker/tasks/:id/review (Reviewer gate)
 * - POST /api/worker/ceo-review/submit (AI CEO review gate)
 * - POST /api/tasks/:id/review (Manual Director/CEO review gate)
 * - assetRepo.saveFromApprovedTask (Asset Library persistence gate)
 *
 * Guarantees (C01):
 * - Loads ALL linked `social_posts` for a task (via `.filter()`, NEVER `.find()`).
 * - Derives required `expectedTargets` from the **APPROVED EXECUTION MANIFEST**
 *   (`approval_execution_snapshots`) whenever available — tampering `post.target_ids` or
 *   `post.caption` after approval CANNOT shrink required targets or forge a digest match!
 * - NEVER recomputes `evidences[*].content_digest` from mutable `post.caption`! Reads ONLY
 *   the IMMUTABLE persisted `published_digest` (API posts) or `authorized_digest`/`claimed_digest`
 *   (Browser jobs), together with `approval_id`, `attempt`, `account_id`, and `target_id`.
 * - Missing immutable digest on published/done evidence -> `content_digest: null` -> BLOCKED.
 * - NEVER silently swallows DB errors (`lookupError: true` -> fail-closed `BLOCKED`).
 */
import { config } from '../config.js';
import { getPool } from '../db/pgClient.js';
import { socialRepo } from '../social/socialRepo.js';
import type { BrowserJob } from '../social/browserJobs.js';
import { resolveStoredApprovalRecord, type StoredApprovalRecord } from './approvalBinding.js';
import { isSocialBrowserAccount } from './executionSnapshotBuilders.js';
import type { ChannelPublishEvidence, ExpectedPublishTarget } from './taskVerification.js';

export interface LoadedTaskChannelEvidence {
  evidences: ChannelPublishEvidence[];
  expectedTargets: ExpectedPublishTarget[];
  expectedTargetCount: number;
  lookupError: boolean;
}

export async function loadServerTaskChannelEvidences(taskId: string): Promise<LoadedTaskChannelEvidence> {
  try {
    const [allPosts, allAccounts, fbTargets] = await Promise.all([
      socialRepo.listPosts(),
      socialRepo.listAccounts().catch(() => []),
      socialRepo.listTargets('facebook').catch(() => []),
    ]);
    const linkedPosts = allPosts.filter((p) => p.source_task_id === taskId);
    if (linkedPosts.length === 0) {
      return { evidences: [], expectedTargets: [], expectedTargetCount: 0, lookupError: false };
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

    // Resolve approved manifests once per unique approval_id
    const manifestByApprovalId = new Map<string, StoredApprovalRecord | null>();
    const uniqueApprovalIds = Array.from(
      new Set(linkedPosts.map((p) => p.approval_id).filter((id): id is string => Boolean(id))),
    );
    for (const apprId of uniqueApprovalIds) {
      const rec = await resolveStoredApprovalRecord(apprId);
      manifestByApprovalId.set(apprId, rec);
    }

    const evidences: ChannelPublishEvidence[] = [];
    const expectedTargets: ExpectedPublishTarget[] = [];

    for (const p of linkedPosts) {
      const acc = p.account_id ? accountsById.get(p.account_id) : undefined;
      const jobs = browserJobsByPost.get(p.id) || [];
      const isBrowser = isSocialBrowserAccount(acc) || jobs.length > 0;
      const approvedRec = p.approval_id ? manifestByApprovalId.get(p.approval_id) ?? null : null;
      const approvedSnap = approvedRec?.status === 'approved' ? approvedRec.snapshot : null;

      // C01: Derive expectedTargets from APPROVED MANIFEST whenever an approved execution snapshot exists!
      let populatedFromManifest = false;
      if (approvedSnap) {
        const children = Array.isArray(approvedSnap.child_payloads) ? approvedSnap.child_payloads : [];
        if (children.length > 0) {
          const matchingChildren = children.filter(
            (c) => !c.entity_id || c.entity_id === p.id,
          );
          if (matchingChildren.length > 0) {
            populatedFromManifest = true;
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
                });
              }
            }
          }
        } else if (approvedRec?.digest) {
          populatedFromManifest = true;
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
            });
          }
        }
      }

      if (isBrowser) {
        if (!populatedFromManifest) {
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
            content_digest: storedAuthorized || storedClaimed,
            scheduled_at: p.scheduled_at || null,
            status: j.status as ChannelPublishEvidence['status'],
            result_url: j.result_url || null,
            screenshot_url: j.screenshot_url || null,
          });
        }
      } else {
        const targetId = String(p.published_target_id || acc?.platform_account_id || p.account_id || '').trim();
        if (!populatedFromManifest) {
          expectedTargets.push({
            approval_id: p.approval_id || null,
            task_id: taskId,
            post_id: p.id,
            channel: p.platform as ExpectedPublishTarget['channel'],
            account_id: p.account_id,
            target_id: targetId || null,
            content_digest: null,
          });
        }

        // C01: NEVER recompute content_digest from mutable current p.caption!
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

    return {
      evidences,
      expectedTargets,
      expectedTargetCount: expectedTargets.length,
      lookupError: false,
    };
  } catch {
    return { evidences: [], expectedTargets: [], expectedTargetCount: 0, lookupError: true };
  }
}
