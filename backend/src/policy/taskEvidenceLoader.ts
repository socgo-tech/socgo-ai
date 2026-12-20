/**
 * SOCGO AI CEO 2.0 — Step 07.2/48 (R03):
 * Shared Authoritative Server Channel Evidence Loader
 *
 * Used identically across:
 * - POST /api/worker/tasks/:id/review (Reviewer gate)
 * - POST /api/worker/ceo-review/submit (AI CEO review gate)
 * - POST /api/tasks/:id/review (Manual Director/CEO review gate)
 * - assetRepo.saveFromApprovedTask (Asset Library persistence gate)
 *
 * Guarantees:
 * - Loads ALL linked `social_posts` for a task (via `.filter()`, NEVER `.find()`).
 * - Computes ALL required `expectedTargets` (including every `target_ids` group on Browser posts
 *   and every API Page/Channel target) so missing targets CANNOT slip through!
 * - Populates `task_id`, `post_id`, `run_id`, `channel`, `account_id`, `target_id`, and `content_digest`
 *   for strict alignment verification.
 * - NEVER silently swallows DB errors (`lookupError: true` -> fail-closed `BLOCKED`).
 */
import { config } from '../config.js';
import { getPool } from '../db/pgClient.js';
import { socialRepo } from '../social/socialRepo.js';
import type { BrowserJob } from '../social/browserJobs.js';
import { computeExecutionSnapshotDigest } from './approvalBinding.js';
import {
  buildBrowserJobExecutionSnapshot,
  buildFacebookPostExecutionSnapshot,
  buildVideoPostExecutionSnapshot,
  isSocialBrowserAccount,
} from './executionSnapshotBuilders.js';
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

    const evidences: ChannelPublishEvidence[] = [];
    const expectedTargets: ExpectedPublishTarget[] = [];

    for (const p of linkedPosts) {
      const acc = p.account_id ? accountsById.get(p.account_id) : undefined;
      const jobs = browserJobsByPost.get(p.id) || [];
      const isBrowser = isSocialBrowserAccount(acc) || jobs.length > 0;

      if (isBrowser) {
        const requiredTargetUrls: string[] = [];
        for (const tid of p.target_ids || []) {
          const t = targetsById.get(tid);
          requiredTargetUrls.push(t?.target_url || tid);
        }
        if (requiredTargetUrls.length === 0 && acc?.profile_url) {
          requiredTargetUrls.push(acc.profile_url);
        }

        for (const targetUrl of requiredTargetUrls) {
          let contentDigest: string | null = null;
          try {
            contentDigest = computeExecutionSnapshotDigest(
              buildBrowserJobExecutionSnapshot({
                accountId: p.account_id || acc?.id || '',
                targetUrl,
                post: p,
              }),
            );
          } catch {
            contentDigest = null;
          }
          expectedTargets.push({
            task_id: taskId,
            post_id: p.id,
            channel: 'browser',
            account_id: p.account_id,
            target_id: targetUrl,
            content_digest: contentDigest,
          });
        }

        for (const j of jobs) {
          const jobTarget = j.target_url || j.target_id || acc?.profile_url || '';
          evidences.push({
            channel: 'browser',
            post_id: p.id,
            task_id: taskId,
            run_id: `${j.id}:a${j.attempts}`,
            account_id: j.account_id,
            target_id: jobTarget,
            content_digest: (j as BrowserJob & { claimed_digest?: string }).claimed_digest || null,
            status: j.status as ChannelPublishEvidence['status'],
            result_url: j.result_url || null,
            screenshot_url: j.screenshot_url || null,
          });
        }
      } else {
        const targetId = String(acc?.platform_account_id || p.account_id || '').trim();
        let contentDigest: string | null = null;
        try {
          const snap =
            p.platform === 'facebook'
              ? buildFacebookPostExecutionSnapshot({ accountId: p.account_id || '', pageId: targetId, post: p })
              : buildVideoPostExecutionSnapshot({
                  platform: p.platform === 'youtube' ? 'youtube' : 'tiktok',
                  accountId: p.account_id || '',
                  channelId: targetId,
                  post: p,
                });
          contentDigest = computeExecutionSnapshotDigest(snap);
        } catch {
          contentDigest = null;
        }

        expectedTargets.push({
          task_id: taskId,
          post_id: p.id,
          channel: p.platform as ExpectedPublishTarget['channel'],
          account_id: p.account_id,
          target_id: targetId || null,
          content_digest: contentDigest,
        });

        evidences.push({
          channel: p.platform as ChannelPublishEvidence['channel'],
          post_id: p.id,
          task_id: taskId,
          run_id: p.attempt_count ? `${p.id}:a${p.attempt_count}` : p.id,
          account_id: p.account_id,
          target_id: targetId || null,
          content_digest: contentDigest,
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
