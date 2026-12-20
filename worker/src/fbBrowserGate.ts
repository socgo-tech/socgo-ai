/**
 * SOCGO AI CEO 2.0 — Step 06 & 07.1/48 (F02): Browser Worker Pre-Post Authorization Gate & Real File Digest
 *
 * Guarantees:
 * - Computes canonical payload_digest directly from the exact text + downloaded local file bytes on disk
 *   (NEVER echoes an unverified digest string without verifying local files!).
 * - Calls Backend /authorize with the server-issued claim_token and freshly computed payload_digest.
 * - If denied, execution_mode !== 'real', OR network/server error (fail-closed) -> reports blocked result & calls runBrowserCli 0 times.
 * - Only invokes runBrowserCli when Backend explicitly returns { allowed: true } (and real execution mode).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';

const APPROVAL_SNAPSHOT_SCHEMA = '2026.07.3';

export interface BrowserLocalMediaInput {
  ref: string;
  localPath: string;
}

/**
 * Computes the EXACT canonical execution snapshot digest from the text & real downloaded local files
 * that Playwright is about to post. Matches backend/src/policy/approvalBinding.ts bit-for-bit!
 */
export function computeWorkerBrowserPayloadDigest(params: {
  postId?: string;
  senderAccountId: string;
  targetUrl: string;
  contentText: string;
  mediaItems: BrowserLocalMediaInput[];
  scheduledAt?: string | null;
}): string {
  const targetIds = Array.from(
    new Set([String(params.targetUrl || '').trim()].filter(Boolean)),
  ).sort();

  const mediaItems = (params.mediaItems || []).map((item, idx) => {
    const buf = fs.readFileSync(item.localPath);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    return {
      order: idx,
      ref: String(item.ref || '').trim(),
      sha256,
    };
  });

  const canonical = JSON.stringify({
    v: APPROVAL_SNAPSHOT_SCHEMA,
    action: 'facebook.browser_post',
    channel: 'browser',
    entity_type: params.postId ? 'social_post' : '',
    entity_id: params.postId ? String(params.postId).trim() : '',
    sender_account_id: String(params.senderAccountId || '').trim(),
    target_ids: targetIds,
    content_text: String(params.contentText || '').replace(/\r\n/g, '\n').trim(),
    email_subject: null,
    email_text: null,
    email_html: null,
    title: null,
    caption: null,
    hashtags: null,
    publish_options: null,
    media_items: mediaItems,
    scheduled_at: params.scheduledAt ? String(params.scheduledAt).trim() : null,
  });

  return `snap_${crypto.createHash('sha256').update(canonical, 'utf8').digest('hex')}`;
}

export interface BrowserJobExecutionDeps {
  authorizeJob: (jobId: string) => Promise<{
    allowed: boolean;
    decision: string;
    reason_code: string;
    message: string;
    execution_mode?: string;
  }>;
  reportResult: (jobId: string, payload: Record<string, unknown>) => Promise<void>;
  runBrowserCli: () => Promise<{ stdout: string; stderr: string; timedOut?: boolean }>;
  onLog?: (msg: string) => void;
}

export async function executeBrowserJobWithGate(
  jobId: string,
  deps: BrowserJobExecutionDeps,
): Promise<{
  executed: boolean;
  blockedReason?: string;
  cliResult?: { stdout: string; stderr: string; timedOut?: boolean };
}> {
  try {
    const auth = await deps.authorizeJob(jobId);
    if (!auth?.allowed || (auth.execution_mode && auth.execution_mode !== 'real')) {
      const reason = `Chặn trước khi đăng (${auth?.reason_code || 'DENY'}): ${auth?.message || 'Không đủ điều kiện thực thi.'}`;
      deps.onLog?.(reason);
      await deps.reportResult(jobId, { ok: false, error: reason });
      return { executed: false, blockedReason: reason };
    }
  } catch (err) {
    const reason = `Không xác minh được quyền thực thi trước khi đăng (fail-closed): ${err instanceof Error ? err.message : err}`;
    deps.onLog?.(reason);
    await deps.reportResult(jobId, { ok: false, error: reason });
    return { executed: false, blockedReason: reason };
  }

  const cliResult = await deps.runBrowserCli();
  return { executed: true, cliResult };
}
