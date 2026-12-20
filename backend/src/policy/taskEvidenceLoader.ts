/**
 * SOCGO AI CEO 2.0 — Step 07.1/48 (F03):
 * Shared Authoritative Server Channel Evidence Loader
 *
 * Used identically across:
 * - POST /api/worker/tasks/:id/review (Reviewer gate)
 * - POST /api/worker/ceo-review/submit (AI CEO review gate)
 * - POST /api/tasks/:id/review (Manual Director/CEO review gate)
 * - assetRepo.saveFromApprovedTask (Asset Library persistence gate)
 *
 * Guarantees:
 * - Loads ALL linked social posts for a task (via .filter, NEVER .find first!)
 * - Loads linked browser jobs when applicable
 * - NEVER silently swallows DB lookup errors (returns lookupError=true -> fail-closed BLOCKED!)
 */
import { config } from '../config.js';
import { getPool } from '../db/pgClient.js';
import { socialRepo } from '../social/socialRepo.js';
import type { BrowserJob } from '../social/browserJobs.js';
import type { ChannelPublishEvidence } from './taskVerification.js';

export async function loadServerTaskChannelEvidences(taskId: string): Promise<{
  evidences: ChannelPublishEvidence[];
  lookupError: boolean;
}> {
  try {
    const allPosts = await socialRepo.listPosts();
    const linkedPosts = allPosts.filter((p) => p.source_task_id === taskId);
    if (linkedPosts.length === 0) {
      return { evidences: [], lookupError: false };
    }

    const postIds = linkedPosts.map((p) => p.id);
    let browserJobsByPost = new Map<string, BrowserJob[]>();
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
    for (const p of linkedPosts) {
      const jobs = browserJobsByPost.get(p.id) || [];
      if (jobs.length > 0) {
        for (const j of jobs) {
          evidences.push({
            channel: 'browser',
            post_id: p.id,
            task_id: taskId,
            account_id: j.account_id,
            target_id: j.target_url || j.target_id,
            status: j.status as ChannelPublishEvidence['status'],
            result_url: j.result_url || null,
            screenshot_url: j.screenshot_url || null,
          });
        }
      } else {
        evidences.push({
          channel: p.platform as ChannelPublishEvidence['channel'],
          post_id: p.id,
          task_id: taskId,
          account_id: p.account_id,
          status: p.status as ChannelPublishEvidence['status'],
          external_id: p.external_id || null,
          permalink_url: p.permalink_url || p.published_url || null,
          visibility_verified: p.visibility_verified,
        });
      }
    }

    return { evidences, lookupError: false };
  } catch {
    // Fail-closed: NEVER treat DB lookup failure as verified!
    return { evidences: [], lookupError: true };
  }
}
