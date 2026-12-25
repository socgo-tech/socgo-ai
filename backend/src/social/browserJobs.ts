/**
 * Đăng bài Facebook vào Nhóm / trang cá nhân qua TRÌNH DUYỆT trên máy Giám đốc.
 * Facebook không cho API đăng vào nhóm/cá nhân, nên Claude trên máy anh mở Chrome đã đăng nhập
 * và thao tác như người dùng: vào nhóm, viết bài, đính kèm ảnh, bấm Đăng, chụp màn hình.
 *
 * - Bài đã duyệt đến giờ (tài khoản không phải Fanpage tự động) -> tách thành việc: 1 việc / 1 nhóm.
 * - Máy anh (fbBrowser worker) nhận lần lượt từng việc. Giãn cách 4–9 phút giữa 2 lần đăng,
 *   chỉ chạy 7h–22h giờ Việt Nam, tôn trọng số bài tối đa / ngày của tài khoản để bảo vệ nick.
 */
import crypto from 'node:crypto';
import { config } from '../config.js';
import { getPool } from '../db/pgClient.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { broadcastRealtime } from '../utils/realtime.js';
import { socialRepo } from './socialRepo.js';
import type { SocialAccount, SocialPost } from './types.js';
import {
  isEmergencyStopActive,
  readEmergencyStopState,
  readEmergencyStopStateWithClient,
} from '../emergency/emergencyService.js';
import { evaluateExecutionPolicy } from '../policy/policyEngine.js';
import {
  computeExecutionSnapshotDigest,
  detectInternalInstructionsInSnapshot,
  resolveStoredApprovalRecord,
  type StoredApprovalRecord,
} from '../policy/approvalBinding.js';
import { buildBrowserJobExecutionSnapshot } from '../policy/executionSnapshotBuilders.js';
import { doesFacebookPermalinkMatchTarget } from '../policy/taskVerification.js';
import {
  acquireExecutionSlotInPgTx,
  assertRollbackKillSwitchInactiveWithClient,
  buildServerIdempotencyKey,
  completeExecutionSlotInPgTx,
  hashExecutionToken,
} from '../execution/idempotencyEngine.js';
import { recordExecutionIncident } from '../execution/incidentService.js';
import type { VerifiedWorkerScope } from '../middleware/workerAuth.js';
import type { EnvironmentPolicy } from '../sandbox/envPolicy.js';

const COMPANY = config.defaultCompanyId;
const MIN_GAP_MS = 4 * 60_000;
const MAX_GAP_MS = 9 * 60_000;
const START_HOUR = 7;
const END_HOUR = 22;
const RUNNING_TIMEOUT_MS = 25 * 60_000;

export interface BrowserJob {
  id: string;
  post_id: string;
  account_id: string | null;
  target_id: string | null;
  target_name: string;
  target_url: string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'pending_review';
  result_url: string;
  screenshot_url: string;
  error_msg: string;
  attempts: number;
  claimed_by: string;
  claimed_digest?: string;
  authorized_digest?: string;
  approval_id?: string | null;
  claim_token_hash?: string;
  lease_owner_scope?: string;
  lease_company_id?: string | null;
  lease_attempt?: number;
  lease_generation?: number;
  lease_state?: string;
  lease_expires_at?: string | Date | null;
  lease_denied_reason?: string;
  idempotency_key?: string;
  idempotency_record_id?: string | null;
  execution_token?: string;
  execution_token_hash?: string;
  execution_generation?: number;
  pending_retry_grant_id?: string | null;
  consumed_retry_grant_id?: string | null;
  consumed_retry_incident_id?: string | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
}

export function hashBrowserClaimToken(token: string): string {
  return crypto.createHash('sha256').update(String(token || ''), 'utf8').digest('hex');
}

function timingSafeHexEqual(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex);
  const b = Buffer.from(bHex);
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Trạng thái máy anh (giữ trong bộ nhớ)
let lastSeen = 0;
let lastWorkerName = '';
let nextAllowedAt = 0;
let lastNeedLogin = '';

// Step 07.2/48 (F02 & R06): Strict Browser Job Lease State Machine
// CLAIMED -> AUTHORIZING (sync lock) -> AUTHORIZED (only on /authorize with execution_mode='real') -> CONSUMED (atomic)
//        \-> DENIED / EXPIRED (terminal — NEVER resurrected!)
// Bound to exact job attempt; post-await re-verified; NEVER log claimToken!
export type BrowserJobLeaseState =
  | 'CLAIMED'
  | 'AUTHORIZING'
  | 'AUTHORIZED'
  | 'DENIED'
  | 'CONSUMED'
  | 'EXPIRED';

interface BrowserJobLease {
  claimToken: string;
  serviceScope: string;
  companyId: string;
  claimedAt: number;
  expiresAt: number;
  attempt?: number;
  state: BrowserJobLeaseState;
  claimedDigest?: string;
  authorizedDigest?: string;
  authorizedAt?: number;
  deniedReason?: string;
}
const activeJobLeases = new Map<string, BrowserJobLease>();

export function issueBrowserJobLease(
  jobId: string,
  workerScope: VerifiedWorkerScope,
  claimedDigest?: string,
  ttlMs: number = RUNNING_TIMEOUT_MS,
  attempt?: number,
): string {
  const claimToken = `lease_${crypto.randomBytes(24).toString('hex')}`;
  const now = Date.now();
  activeJobLeases.set(jobId, {
    claimToken,
    serviceScope: workerScope.serviceScope,
    companyId: workerScope.companyId,
    claimedAt: now,
    expiresAt: now + Math.max(1_000, ttlMs),
    attempt,
    state: 'CLAIMED',
    claimedDigest,
  });
  return claimToken;
}

export function getBrowserJobLeaseState(jobId: string): BrowserJobLeaseState | null {
  const lease = activeJobLeases.get(jobId);
  if (!lease) return null;
  if (lease.state !== 'CONSUMED' && lease.state !== 'DENIED' && Date.now() > lease.expiresAt) {
    lease.state = 'EXPIRED';
  }
  return lease.state;
}

/** Test helper to simulate server restart or another Backend instance with empty RAM. */
export function clearInMemoryBrowserLeasesForTest(): void {
  activeJobLeases.clear();
}

export function expireBrowserJobLeaseForTest(jobId: string): void {
  const lease = activeJobLeases.get(jobId);
  if (lease && lease.state !== 'CONSUMED') {
    lease.expiresAt = Date.now() - 1_000;
    lease.state = 'EXPIRED';
  }
}

export function revokeBrowserJobLease(jobId: string): void {
  activeJobLeases.delete(jobId);
}

export function markBrowserJobLeaseDenied(jobId: string, reason: string): void {
  const lease = activeJobLeases.get(jobId);
  if (lease && lease.state !== 'CONSUMED') {
    lease.state = 'DENIED';
    lease.deniedReason = reason;
  }
}

function verifyBrowserJobLease(
  jobId: string,
  workerScope: VerifiedWorkerScope,
  providedToken: string | undefined,
): {
  ok: boolean;
  leaseMissing?: boolean;
  expired?: boolean;
  consumed?: boolean;
  lease?: BrowserJobLease;
  reason?: string;
} {
  const lease = activeJobLeases.get(jobId);
  if (!lease) {
    return {
      ok: false,
      leaseMissing: true,
      reason: 'Không tìm thấy lượt giao việc (claim lease) hợp lệ phía máy chủ cho job này.',
    };
  }
  if (lease.companyId !== workerScope.companyId || lease.serviceScope !== workerScope.serviceScope) {
    return {
      ok: false,
      reason: 'Phạm vi Worker không khớp với lượt giao việc đã cấp.',
    };
  }
  const token = String(providedToken || '').trim();
  if (!token) {
    return {
      ok: false,
      reason: 'Thiếu mã lượt giao việc do máy chủ cấp khi claim.',
    };
  }
  const a = Buffer.from(token);
  const b = Buffer.from(lease.claimToken);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return {
      ok: false,
      reason: 'Lượt giao việc không khớp — chỉ Worker đang giữ job mới được phép thao tác.',
    };
  }
  if (lease.state === 'CONSUMED') {
    return {
      ok: false,
      consumed: true,
      lease,
      reason: 'Lượt thực thi này đã kết thúc và đã được đóng — từ chối cập nhật trùng lặp.',
    };
  }
  if (lease.state === 'EXPIRED' || Date.now() > lease.expiresAt) {
    lease.state = 'EXPIRED';
    return {
      ok: false,
      expired: true,
      lease,
      reason: 'Lượt giao việc (lease) đã quá hạn — cần đối soát thay vì ghi nhận thành công.',
    };
  }
  return { ok: true, lease };
}

function buildBrowserPostText(post: Pick<SocialPost, 'title' | 'caption' | 'hashtags'>): string {
  const tags = (post.hashtags || [])
    .map((h) => h.trim())
    .filter(Boolean)
    .map((h) => (h.startsWith('#') ? h : `#${h.replace(/\s+/g, '')}`));
  const body = (post.caption || '').trim() || post.title;
  const missingTags = tags.filter((t) => !body.includes(t));
  return missingTags.length ? `${body}\n\n${missingTags.join(' ')}` : body;
}

function vnNow(): Date {
  return new Date(Date.now() + 7 * 3600_000);
}
function vnToday(): string {
  return vnNow().toISOString().slice(0, 10);
}
function inWorkingHours(): boolean {
  const h = vnNow().getUTCHours();
  return h >= START_HOUR && h < END_HOUR;
}

/** Tài khoản Facebook đăng qua trình duyệt = mọi tài khoản không phải Fanpage đã nối API. */
export function isBrowserAccount(acc: SocialAccount | undefined): acc is SocialAccount {
  if (!acc || acc.platform !== 'facebook' || !acc.enabled) return false;
  const autoPage = acc.account_type === 'page' && acc.connection_mode === 'api_token' && Boolean(acc.encrypted_credentials);
  return !autoPage;
}

/** Đổi link media trong app -> đường dẫn worker tải được (/uploads/...). */
export function mediaForWorker(ref: string): string | null {
  const clean = String(ref || '').split('?')[0].trim();
  let m = /^\/?api\/social-media\/([^/]+)$/.exec(clean);
  if (m) return `/uploads/social/${m[1]}`;
  m = /^\/?api\/zalo-media\/([^/]+)$/.exec(clean);
  if (m) return `/uploads/zalo/${m[1]}`;
  if (/^\/uploads\/[^.]/.test(clean) && !clean.includes('..')) return clean;
  return null;
}

/** Tạo việc cho các bài đã duyệt, đến giờ, của tài khoản đăng qua trình duyệt. */
export async function enqueueDueBrowserPosts(): Promise<void> {
  if (await isEmergencyStopActive()) return;
  const [posts, accounts, targets] = await Promise.all([
    socialRepo.listPosts('facebook'),
    socialRepo.listAccounts('facebook'),
    socialRepo.listTargets('facebook'),
  ]);
  const accMap = new Map(accounts.map((a) => [a.id, a]));
  const tgtMap = new Map(targets.map((t) => [t.id, t]));
  const now = Date.now();
  const due = posts.filter(
    (p) =>
      p.status === 'scheduled' &&
      (!p.scheduled_at || new Date(p.scheduled_at).getTime() <= now) &&
      isBrowserAccount(p.account_id ? accMap.get(p.account_id) : undefined)
  );
  const pool = getPool();
  for (const post of due) {
    const acc = accMap.get(post.account_id as string) as SocialAccount;
    const rows: { target_id: string | null; name: string; url: string }[] = [];
    for (const tid of post.target_ids || []) {
      const t = tgtMap.get(tid);
      if (!t) continue;
      rows.push({ target_id: t.id, name: t.name, url: t.target_url });
    }
    if (rows.length === 0) {
      // Không chọn nhóm -> đăng lên trang của chính tài khoản (trang cá nhân / Page / nhóm quản trị)
      rows.push({ target_id: null, name: acc.name, url: acc.profile_url });
    }
    for (const r of rows) {
      const missingUrl = !/^https?:\/\/(www\.|m\.|web\.)?facebook\.com\//i.test(r.url || '');
      await pool.query(
        `INSERT INTO social_browser_jobs (company_id, post_id, account_id, target_id, target_name, target_url, status, error_msg, finished_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          COMPANY,
          post.id,
          acc.id,
          r.target_id,
          r.name,
          r.url || '',
          missingUrl ? 'failed' : 'queued',
          missingUrl ? `"${r.name}" chưa có link Facebook. Vào tab Nhóm & cá nhân, sửa link rồi bấm Đăng lại.` : '',
          missingUrl ? new Date().toISOString() : null,
        ]
      );
    }
    await socialRepo.updatePost(post.id, { status: 'publishing', error_msg: '' });
    await refreshPostFromJobs(post.id);
    logInfo(`Bài ${post.code}: tạo ${rows.length} việc đăng qua trình duyệt`);
    broadcastRealtime('social_posts', 'UPDATE', post.id);
  }
  broadcastRealtime('social_browser_jobs', 'UPDATE');
}

/** Tổng hợp kết quả các việc -> trạng thái bài. */
async function refreshPostFromJobs(postId: string): Promise<void> {
  const { rows } = await getPool().query<BrowserJob>(
    `SELECT * FROM social_browser_jobs WHERE post_id = $1 ORDER BY created_at`,
    [postId]
  );
  if (rows.length === 0) return;
  if (rows.some((j) => j.status === 'queued' || j.status === 'running')) return;
  const ok = rows.filter((j) => j.status === 'done' || j.status === 'pending_review');
  const bad = rows.filter((j) => j.status === 'failed');
  const notes = [
    ...rows.filter((j) => j.status === 'pending_review').map((j) => `${j.target_name}: chờ quản trị viên nhóm duyệt`),
    ...bad.map((j) => `${j.target_name}: ${j.error_msg || 'lỗi'}`),
  ];
  await socialRepo.updatePost(postId, {
    status: ok.length > 0 ? 'published' : 'failed',
    published_at: ok.length > 0 ? new Date().toISOString() : null,
    published_url: ok.find((j) => j.result_url)?.result_url || '',
    error_msg: ok.length > 0 && bad.length === 0 && notes.length === 0 ? '' : `Đăng được ${ok.length}/${rows.length} nơi. ${notes.join(' · ')}`.slice(0, 1500),
  });
  broadcastRealtime('social_posts', 'UPDATE', postId);
}

/** Máy anh xin việc tiếp theo. Trả về null nếu chưa đến lượt. */
export async function claimBrowserJob(
  workerName: string,
  workerScope?: VerifiedWorkerScope,
  opts?: { envPolicyOverride?: EnvironmentPolicy },
): Promise<{
  claim_token: string;
  payload_digest: string;
  job: BrowserJob;
  post: Pick<SocialPost, 'id' | 'code' | 'title' | 'caption' | 'hashtags' | 'content_type' | 'scheduled_at'>;
  account: { id: string; name: string; account_type: string; profile_url: string };
  text: string;
  media: string[];
  wait_reason?: undefined;
} | { wait_reason: string; next_at?: string }> {
  lastSeen = Date.now();
  lastWorkerName = workerName;
  if (!workerScope || !workerScope.allowedTools.includes('browser')) {
    return { wait_reason: 'Chặn bởi chính sách Backend (TOOL_NOT_ALLOWED): Worker không có quyền trình duyệt.' };
  }
  const emergencyRes = await readEmergencyStopState();
  if (emergencyRes.state === 'unverified') {
    return { wait_reason: 'Không xác minh được trạng thái Dừng khẩn cấp (EMERGENCY_STATE_UNVERIFIED).' };
  }
  if (emergencyRes.state === 'active') {
    return { wait_reason: 'Đang bật Chế độ dừng khẩn cấp.' };
  }
  const pool = getPool();
  // H01 + H05: Live DB rollback kill switch check at claim boundary!
  const killGuardClaim = await assertRollbackKillSwitchInactiveWithClient(pool);
  if (!killGuardClaim.ok) {
    return { wait_reason: `${killGuardClaim.reason_code}: ${killGuardClaim.message}` };
  }
  // D02-6, B08.3 & G05: Atomic single-TX stale-claim sweep (job + ledger + incident in ONE TX, zero nested pool acquires!)
  const stalePostIds: string[] = [];
  const staleFallbackIncidents: Array<{ job: BrowserJob; syncErr?: string }> = [];
  if (typeof pool.connect === 'function') {
    const staleClient = await pool.connect();
    try {
      await staleClient.query('BEGIN');
      const stale = await staleClient.query<BrowserJob>(
        `SELECT * FROM social_browser_jobs
          WHERE company_id=$1 AND status='running' AND started_at < clock_timestamp() - ($2 || ' milliseconds')::interval
          FOR UPDATE SKIP LOCKED`,
        [COMPANY, String(RUNNING_TIMEOUT_MS)],
      );
      for (const j of stale.rows) {
        const errMsg =
          'Quá thời gian không thấy kết quả (máy tắt hoặc trình duyệt bị đóng). Chuyển chờ đối soát thủ công, không tự đăng lại.';
        await staleClient.query(
          `UPDATE social_browser_jobs
              SET status='pending_review', lease_state='EXPIRED', finished_at=clock_timestamp(),
                  updated_at=clock_timestamp(), error_msg=$2
            WHERE id=$1 AND company_id=$3 AND status='running'`,
          [j.id, errMsg, COMPANY],
        );
        stalePostIds.push(j.post_id);
        const tokenHash = j.execution_token_hash || (j.execution_token ? hashExecutionToken(j.execution_token) : '');
        if (j.idempotency_key && tokenHash) {
          await completeExecutionSlotInPgTx(staleClient, {
            companyId: COMPANY,
            idempotencyKey: j.idempotency_key,
            executionToken: j.execution_token || '',
            executionTokenHash: tokenHash,
            executionGeneration: j.execution_generation || undefined,
            executionMode: 'real',
            status: 'unknown_result',
            errorCode: 'BROWSER_JOB_STALE_TIMEOUT',
            errorMessage: errMsg,
            evidence: { post_id: j.post_id, claimed_digest: j.claimed_digest || '', authorized_digest: j.authorized_digest || '' },
          });
        } else {
          staleFallbackIncidents.push({ job: { ...j, error_msg: errMsg } });
        }
      }
      await staleClient.query('COMMIT');
    } catch (err) {
      await staleClient.query('ROLLBACK').catch(() => undefined);
      logWarn('Stale browser sweep TX lỗi (rollback sạch)', { err: err instanceof Error ? err.message : String(err) });
    } finally {
      staleClient.release();
    }
  } else {
    // Query-only unit-test mock pool fallback (never reached on real pg.Pool)
    const stale = await pool.query<BrowserJob>(
      `UPDATE social_browser_jobs SET status='pending_review', lease_state='EXPIRED', finished_at=now(), updated_at=now(),
         error_msg='Quá thời gian không thấy kết quả (máy tắt hoặc trình duyệt bị đóng). Chuyển chờ đối soát thủ công, không tự đăng lại.'
       WHERE company_id=$1 AND status='running' AND started_at < now() - ($2 || ' milliseconds')::interval RETURNING *`,
      [COMPANY, String(RUNNING_TIMEOUT_MS)],
    );
    for (const j of stale.rows || []) {
      stalePostIds.push(j.post_id);
      staleFallbackIncidents.push({ job: j });
    }
  }
  // Safe post-release updates (ZERO chance of pool.max=1 deadlock!)
  for (const postId of stalePostIds) {
    await refreshPostFromJobs(postId).catch(() => undefined);
  }
  for (const item of staleFallbackIncidents) {
    const j = item.job;
    await recordExecutionIncident({
      companyId: COMPANY,
      idempotencyKey: j.idempotency_key || `browser_job:${j.id}`,
      channel: 'browser',
      action: 'facebook.browser_post',
      approvalId: j.approval_id ?? null,
      entityType: 'social_browser_job',
      entityId: j.id,
      senderAccountId: j.account_id || '',
      targetId: j.target_url || j.target_id || '',
      attemptNo: j.attempts || 1,
      executionState: 'pending_reconciliation',
      severity: 'high',
      reasonCode: 'BROWSER_JOB_STALE_TIMEOUT',
      summary: j.error_msg || 'Job trình duyệt quá thời gian không thấy kết quả — chuyển đối soát.',
      evidence: { post_id: j.post_id, claimed_digest: j.claimed_digest || '', authorized_digest: j.authorized_digest || '' },
    });
  }

  const running = await pool.query(`SELECT 1 FROM social_browser_jobs WHERE company_id=$1 AND status='running' LIMIT 1`, [COMPANY]);
  if (running.rowCount) return { wait_reason: 'Đang có 1 việc chạy.' };
  if (!inWorkingHours()) return { wait_reason: `Ngoài giờ đăng (${START_HOUR}h–${END_HOUR}h).` };
  if (Date.now() < nextAllowedAt)
    return { wait_reason: 'Đang giãn cách giữa 2 lần đăng.', next_at: new Date(nextAllowedAt).toISOString() };

  const { rows } = await pool.query<BrowserJob>(
    `SELECT * FROM social_browser_jobs WHERE company_id=$1 AND status='queued' ORDER BY created_at LIMIT 50`,
    [COMPANY]
  );
  const accounts = await socialRepo.listAccounts('facebook');
  const accMap = new Map(accounts.map((a) => [a.id, a]));
  const today = vnToday();
  for (const job of rows) {
    const acc = job.account_id ? accMap.get(job.account_id) : undefined;
    if (!acc) {
      await pool.query(`UPDATE social_browser_jobs SET status='failed', error_msg='Tài khoản đã bị xóa.', finished_at=now() WHERE id=$1`, [job.id]);
      await refreshPostFromJobs(job.post_id);
      continue;
    }
    if (!acc.enabled || acc.status === 'needs_auth') continue;
    const used = acc.last_posted_date === today ? acc.posted_today : 0;
    if (used >= acc.daily_post_limit) continue; // hết lượt hôm nay -> để mai
    const post = await socialRepo.getPost(job.post_id).catch(() => null);
    if (!post) continue;

    const text = buildBrowserPostText(post);
    const media = (post.media_urls || []).map(mediaForWorker).filter((x): x is string => Boolean(x));
    const targetUrl = job.target_url || job.target_id || acc.profile_url || '';
    const claimedSnapshot = buildBrowserJobExecutionSnapshot({
      accountId: acc.id,
      targetUrl,
      post,
    });
    const claimedDigest = computeExecutionSnapshotDigest(claimedSnapshot);

    // Step 07.2 (F01 & R01): Enforce mandatory version-bound approval right at claim time using shared builder
    let approvedRec: StoredApprovalRecord | null = null;
    try {
      approvedRec = await resolveStoredApprovalRecord(post.approval_id ?? null);
    } catch {
      return { wait_reason: 'Lỗi đọc bản ghi phê duyệt từ cơ sở dữ liệu (POLICY_LOOKUP_ERROR).' };
    }

    const browserPolicy = evaluateExecutionPolicy({
      entryPoint: 'browser_job',
      action: 'facebook.browser_post',
      subject: {
        actorType: 'worker',
        actorId: workerScope.serviceScope,
        companyId: workerScope.companyId,
        verifiedRole: workerScope.serviceScope,
        allowedTools: workerScope.allowedTools,
      },
      resource: {
        companyId: COMPANY,
        resourceOwnerCompanyId: acc.company_id || COMPANY,
        taskId: post.source_task_id,
        senderAccountId: acc.id,
        targetId: targetUrl,
        serverAutonomy: 'red',
      },
      approval: {
        requiresApproval: true,
        approvalStatus: 'none',
        approvalId: post.approval_id ?? null,
        currentSnapshot: claimedSnapshot,
        approvedRecordOverride: approvedRec,
        expectedEntityType: 'social_post',
        expectedEntityId: post.id,
      },
      emergencyStopState: emergencyRes.state,
      untrustedClaims: { workerName },
      policyOverride: opts?.envPolicyOverride,
    });
    if (browserPolicy.decision !== 'ALLOW') {
      return { wait_reason: `Chặn bởi chính sách Backend (${browserPolicy.reason_code}): ${browserPolicy.message}` };
    }
    if (browserPolicy.execution_mode === 'simulated') {
      return { wait_reason: `MÔ PHỎNG (${browserPolicy.trace_id}) — Không mở trình duyệt thật trong Sandbox/DRY_RUN.` };
    }
    const claimToken = `lease_${crypto.randomBytes(24).toString('hex')}`;
    const claimTokenHash = hashBrowserClaimToken(claimToken);
    const idempotencyKey =
      job.idempotency_key ||
      buildServerIdempotencyKey(
        {
          companyId: COMPANY,
          action: 'facebook.browser_post',
          channel: 'browser',
          senderAccountId: acc.id,
          targetId: targetUrl,
          approvalId: post.approval_id ?? null,
          approvalDigest: claimedDigest,
          businessRunKey: `browser_job:${job.id}`,
        },
        'real',
      );
    const upd = await pool.query<BrowserJob>(
      `UPDATE social_browser_jobs
         SET status='running', started_at=clock_timestamp(), attempts=attempts+1, claimed_by=$2,
             claimed_digest=$3, approval_id=$4, lease_state='CLAIMED',
             lease_expires_at=clock_timestamp() + ($5 || ' milliseconds')::interval,
             claim_token_hash=$6, lease_owner_scope=$7, lease_company_id=$8,
             lease_attempt=attempts+1, lease_generation=COALESCE(lease_generation, 0)+1,
             lease_denied_reason='', idempotency_key=COALESCE(NULLIF(idempotency_key, ''), $9), updated_at=clock_timestamp()
       WHERE id=$1 AND company_id=$10 AND status='queued' RETURNING *`,
      [
        job.id,
        workerName,
        claimedDigest,
        post.approval_id ?? null,
        String(RUNNING_TIMEOUT_MS),
        claimTokenHash,
        workerScope.serviceScope,
        workerScope.companyId,
        idempotencyKey,
        COMPANY,
      ]
    );
    if (!upd.rowCount) continue;
    // Also mirror in RAM when running single-process without DB persistence
    if (!config.databaseUrl) {
      activeJobLeases.set(job.id, {
        claimToken,
        serviceScope: workerScope.serviceScope,
        companyId: workerScope.companyId,
        claimedAt: Date.now(),
        expiresAt: Date.now() + RUNNING_TIMEOUT_MS,
        attempt: upd.rows[0].attempts,
        state: 'CLAIMED',
        claimedDigest,
      });
    }
    broadcastRealtime('social_browser_jobs', 'UPDATE', job.id);
    return {
      claim_token: claimToken,
      payload_digest: claimedDigest,
      job: upd.rows[0],
      post: {
        id: post.id,
        code: post.code,
        title: post.title,
        caption: post.caption,
        hashtags: post.hashtags,
        content_type: post.content_type,
        scheduled_at: post.scheduled_at,
      },
      account: { id: acc.id, name: acc.name, account_type: acc.account_type, profile_url: acc.profile_url },
      text,
      media,
    };
  }
  return { wait_reason: 'Không có việc.' };
}

export interface FinishBrowserJobOutcome {
  accepted: boolean;
  reason_code: string;
  message: string;
  needs_reconciliation?: boolean;
  http_status: number;
}

export async function finishBrowserJob(
  id: string,
  result: {
    ok: boolean;
    url?: string;
    error?: string;
    need_login?: boolean;
    pending_review?: boolean;
    screenshot_url?: string;
    uncertain_side_effect?: boolean;
  },
  authOpts?: { workerScope?: VerifiedWorkerScope; claimToken?: string; payloadDigest?: string },
): Promise<FinishBrowserJobOutcome> {
  const workerScope = authOpts?.workerScope;
  if (!workerScope || !workerScope.allowedTools.includes('browser')) {
    return {
      accepted: false,
      reason_code: 'TOOL_NOT_ALLOWED',
      message: 'Worker không có phạm vi trình duyệt hợp lệ để báo kết quả.',
      http_status: 403,
    };
  }

  const pool = getPool();
  const { rows } = await pool.query<BrowserJob>(
    `SELECT * FROM social_browser_jobs WHERE id=$1 AND company_id=$2 LIMIT 1`,
    [id, COMPANY],
  );
  const job = rows[0];
  if (!job) {
    return {
      accepted: false,
      reason_code: 'NOT_FOUND',
      message: 'Không tìm thấy công việc trình duyệt trong phạm vi doanh nghiệp.',
      http_status: 404,
    };
  }

  // Block results for already-finished or unclaimed jobs WITHOUT mutating status
  if (job.status !== 'running') {
    return {
      accepted: false,
      reason_code: 'JOB_RESULT_REJECTED',
      message: `Công việc không còn ở trạng thái running (hiện tại: ${job.status}) — từ chối cập nhật kết quả.`,
      http_status: 409,
    };
  }

  const useDbLease = Boolean(config.databaseUrl && job.claim_token_hash);
  let wasAuthorized = false;
  let dbClaimTokenHash = '';

  if (useDbLease) {
    const token = String(authOpts?.claimToken || '').trim();
    if (!token) {
      return {
        accepted: false,
        reason_code: 'JOB_LEASE_MISMATCH',
        message: 'Thiếu mã lượt giao việc (claim_token) do máy chủ cấp khi claim.',
        http_status: 403,
      };
    }
    dbClaimTokenHash = hashBrowserClaimToken(token);
    if (
      String(job.lease_company_id || COMPANY) !== workerScope.companyId ||
      String(job.lease_owner_scope || '') !== workerScope.serviceScope ||
      !timingSafeHexEqual(dbClaimTokenHash, String(job.claim_token_hash || ''))
    ) {
      return {
        accepted: false,
        reason_code: 'JOB_LEASE_MISMATCH',
        message: 'Lượt giao việc bền vững trên DB không khớp — chỉ Worker đang giữ job mới được phép báo kết quả.',
        http_status: 403,
      };
    }
    if (job.lease_attempt && job.attempts && Number(job.lease_attempt) !== Number(job.attempts)) {
      return {
        accepted: false,
        reason_code: 'JOB_LEASE_MISMATCH',
        message: `Lượt thử không khớp trên DB (lease_attempt=${job.lease_attempt}, attempts=${job.attempts}) — chặn Worker cũ ghi đè.`,
        http_status: 403,
      };
    }
    if (job.lease_state === 'CONSUMED') {
      return {
        accepted: false,
        reason_code: 'JOB_RESULT_REJECTED',
        message: 'Lượt thực thi đã được đóng trước đó trên cơ sở dữ liệu.',
        http_status: 409,
      };
    }
    // B08.1 (R14): DB read error checking lease expiry MUST fail-closed (NEVER default expired=false!)
    let dbLeaseExpired = false;
    if (job.lease_expires_at) {
      try {
        const expCheck = await pool.query<{ expired: boolean }>(
          `SELECT (lease_expires_at IS NOT NULL AND lease_expires_at <= clock_timestamp()) AS expired
             FROM social_browser_jobs WHERE id=$1 AND company_id=$2`,
          [id, COMPANY],
        );
        if (!expCheck.rows[0]) {
          return {
            accepted: false,
            reason_code: 'EXECUTION_DB_ERROR',
            message: 'Không xác minh được hạn lease công việc trình duyệt từ DB — chặn (fail-closed).',
            http_status: 503,
          };
        }
        dbLeaseExpired = Boolean(expCheck.rows[0].expired);
      } catch (dbErr) {
        return {
          accepted: false,
          reason_code: 'EXECUTION_DB_ERROR',
          message: `Lỗi truy vấn DB kiểm tra hết hạn lease trình duyệt (${dbErr instanceof Error ? dbErr.message : String(dbErr)}) — chặn (fail-closed).`,
          http_status: 503,
        };
      }
    }
    if (job.lease_state === 'EXPIRED' || dbLeaseExpired) {
      const expMsg = 'Lượt giao việc (DB lease) đã quá hạn — chuyển đối soát (RECONCILIATION_REQUIRED), không tự đăng lại.';
      const expClient = await pool.connect();
      let jobUpdated = false;
      try {
        await expClient.query('BEGIN');
        const tokenHash =
          job.execution_token_hash || (job.execution_token ? hashExecutionToken(job.execution_token) : '');
        const expUpd = await expClient.query(
          `UPDATE social_browser_jobs
              SET status='pending_review', lease_state='EXPIRED', error_msg=$2, finished_at=clock_timestamp(), updated_at=clock_timestamp()
            WHERE id=$1 AND company_id=$3 AND status='running' AND lease_state <> 'CONSUMED'
              AND claim_token_hash=$4 AND lease_owner_scope=$5
              AND lease_attempt=attempts AND COALESCE(lease_generation, 0)=$6
              AND (lease_state <> 'AUTHORIZED' OR authorized_digest=$7)
            RETURNING id`,
          [
            id,
            expMsg,
            COMPANY,
            dbClaimTokenHash,
            workerScope.serviceScope,
            Number(job.lease_generation || 0),
            String(job.authorized_digest || ''),
          ],
        );
        jobUpdated = Boolean(expUpd.rowCount);
        if (jobUpdated && job.idempotency_key && tokenHash) {
          await completeExecutionSlotInPgTx(expClient, {
            companyId: COMPANY,
            idempotencyKey: job.idempotency_key,
            executionToken: job.execution_token || '',
            executionTokenHash: tokenHash,
            executionGeneration: job.execution_generation || undefined,
            workerId: workerScope.serviceScope,
            executionMode: 'real',
            status: 'pending_reconciliation',
            errorCode: 'BROWSER_LEASE_EXPIRED',
            errorMessage: expMsg,
            evidence: { post_id: job.post_id, result_url: result.url || '' },
          });
        }
        await expClient.query('COMMIT');
      } catch (err) {
        await expClient.query('ROLLBACK').catch(() => undefined);
        return {
          accepted: false,
          reason_code: 'EXECUTION_DB_ERROR',
          message: `Lỗi DB khi chốt trạng thái lease quá hạn (${err instanceof Error ? err.message : String(err)}).`,
          http_status: 503,
        };
      } finally {
        expClient.release();
      }
      if (jobUpdated) {
        await refreshPostFromJobs(job.post_id).catch(() => undefined);
        const hasTokenHash = Boolean(job.execution_token_hash || job.execution_token);
        if (!job.idempotency_key || !hasTokenHash) {
          await recordExecutionIncident({
            companyId: COMPANY,
            idempotencyKey: job.idempotency_key || `browser_job:${job.id}`,
            channel: 'browser',
            action: 'facebook.browser_post',
            approvalId: job.approval_id ?? null,
            entityType: 'social_browser_job',
            entityId: job.id,
            senderAccountId: job.account_id || '',
            targetId: job.target_url || job.target_id || '',
            attemptNo: job.attempts || 1,
            executionState: 'pending_reconciliation',
            reasonCode: 'BROWSER_LEASE_EXPIRED',
            summary: expMsg,
            evidence: { post_id: job.post_id, result_url: result.url || '' },
          });
        }
        broadcastRealtime('social_browser_jobs', 'UPDATE', id);
      }
      return {
        accepted: false,
        needs_reconciliation: true,
        reason_code: 'RECONCILIATION_REQUIRED',
        message: expMsg,
        http_status: 409,
      };
    }
    if (result.ok) {
      if (job.lease_state !== 'AUTHORIZED') {
        return {
          accepted: false,
          reason_code: 'JOB_RESULT_REJECTED',
          message: `Công việc chưa được cấp quyền thực thi thật qua /authorize trên DB (lease_state=${job.lease_state}) — từ chối ghi nhận thành công.`,
          http_status: 403,
        };
      }
      const reportedDigest = String(authOpts?.payloadDigest || '').trim();
      if (!reportedDigest || !job.authorized_digest || reportedDigest !== job.authorized_digest) {
        return {
          accepted: false,
          reason_code: 'APPROVAL_VERSION_MISMATCH',
          message: 'payload_digest báo kết quả không khớp authorized_digest đã lưu trên DB — từ chối ghi nhận thành công.',
          http_status: 403,
        };
      }
    }
    wasAuthorized = job.lease_state === 'AUTHORIZED';
  } else {
    const leaseCheck = verifyBrowserJobLease(id, workerScope, authOpts?.claimToken);
    if (!leaseCheck.ok) {
      if (leaseCheck.consumed) {
        return {
          accepted: false,
          reason_code: 'JOB_RESULT_REJECTED',
          message: leaseCheck.reason || 'Lượt thực thi đã kết thúc trước đó.',
          http_status: 409,
        };
      }
      if (leaseCheck.expired) {
        const expMsg = 'Lượt giao việc (lease) đã quá hạn — chuyển đối soát (RECONCILIATION_REQUIRED), không tự đăng lại.';
        await pool.query(
          `UPDATE social_browser_jobs SET status='pending_review', error_msg=$2, updated_at=now() WHERE id=$1 AND status='running'`,
          [id, expMsg],
        );
        await refreshPostFromJobs(job.post_id).catch(() => undefined);
        broadcastRealtime('social_browser_jobs', 'UPDATE', id);
        return {
          accepted: false,
          needs_reconciliation: true,
          reason_code: 'RECONCILIATION_REQUIRED',
          message: expMsg,
          http_status: 409,
        };
      }
      if (leaseCheck.leaseMissing) {
        const reconMsg = 'Cần đối soát sau khi máy chủ khởi động lại — không thể xác minh lượt nhận job.';
        await pool.query(
          `UPDATE social_browser_jobs SET status='pending_review', error_msg=$2, updated_at=now() WHERE id=$1 AND status='running'`,
          [id, reconMsg],
        );
        await refreshPostFromJobs(job.post_id).catch(() => undefined);
        broadcastRealtime('social_browser_jobs', 'UPDATE', id);
        logWarn('Browser job result cần đối soát do thiếu lease sau khởi động lại', { job: id });
        return {
          accepted: false,
          needs_reconciliation: true,
          reason_code: 'RECONCILIATION_REQUIRED',
          message: reconMsg,
          http_status: 409,
        };
      }
      return {
        accepted: false,
        reason_code: 'JOB_LEASE_MISMATCH',
        message: leaseCheck.reason || 'Từ chối kết quả vì không khớp lượt nhận job hợp lệ.',
        http_status: 403,
      };
    }

    const lease = leaseCheck.lease!;

    if (lease.attempt !== undefined && job.attempts !== undefined && job.attempts !== lease.attempt) {
      return {
        accepted: false,
        reason_code: 'JOB_LEASE_MISMATCH',
        message: `Lượt thử không khớp (lease attempt=${lease.attempt}, job attempts=${job.attempts}) — từ chối cập nhật.`,
        http_status: 403,
      };
    }

    if (activeJobLeases.get(id) !== lease) {
      return {
        accepted: false,
        reason_code: 'JOB_LEASE_MISMATCH',
        message: 'Lease đã bị thay thế hoặc thu hồi trong quá trình kiểm tra.',
        http_status: 403,
      };
    }
    if (Date.now() > lease.expiresAt || lease.state === 'EXPIRED') {
      lease.state = 'EXPIRED';
      const expMsg = 'Lượt giao việc (lease) đã quá hạn ngay trước khi ghi kết quả — chuyển đối soát (RECONCILIATION_REQUIRED).';
      await pool.query(
        `UPDATE social_browser_jobs SET status='pending_review', error_msg=$2, updated_at=now() WHERE id=$1 AND status='running'`,
        [id, expMsg],
      );
      await refreshPostFromJobs(job.post_id).catch(() => undefined);
      return {
        accepted: false,
        needs_reconciliation: true,
        reason_code: 'RECONCILIATION_REQUIRED',
        message: expMsg,
        http_status: 409,
      };
    }

    if (result.ok) {
      if (lease.state !== 'AUTHORIZED') {
        return {
          accepted: false,
          reason_code: 'JOB_RESULT_REJECTED',
          message: `Công việc chưa được cấp quyền thực thi thật qua /authorize (trạng thái lượt: ${lease.state}${lease.deniedReason ? ` · ${lease.deniedReason}` : ''}) — từ chối ghi nhận đăng thành công.`,
          http_status: 403,
        };
      }
      const reportedDigest = String(authOpts?.payloadDigest || '').trim();
      if (!reportedDigest || !lease.authorizedDigest || reportedDigest !== lease.authorizedDigest) {
        return {
          accepted: false,
          reason_code: 'APPROVAL_VERSION_MISMATCH',
          message: 'payload_digest báo kết quả thiếu hoặc không khớp phiên bản đã được /authorize cấp phép — từ chối ghi nhận thành công.',
          http_status: 403,
        };
      }
    }

    if (lease.state === 'CONSUMED') {
      return {
        accepted: false,
        reason_code: 'JOB_RESULT_REJECTED',
        message: 'Lượt thực thi đã được đóng bởi yêu cầu trước đó.',
        http_status: 409,
      };
    }
    wasAuthorized = lease.state === 'AUTHORIZED';
    lease.state = 'CONSUMED';
  }
  lastSeen = Date.now();

  // F02 item 8 + F06: ANY non-ok failure after authorization -> SINGLE PG TX updating BOTH ledger (unknown_result + incident) AND job (pending_review)!
  const uncertainAfterAuth =
    wasAuthorized &&
    !result.ok &&
    (Boolean(result.uncertain_side_effect || result.need_login) || useDbLease);
  if (uncertainAfterAuth) {
    const reconMsg =
      result.error ||
      'Kết quả đăng không chắc chắn sau khi đã cấp quyền chạy trình duyệt — chuyển đối soát (RECONCILIATION_REQUIRED), không tự xếp hàng đăng lại.';
    if (useDbLease) {
      const txClient = await pool.connect();
      try {
        await txClient.query('BEGIN');
        const tokenHash =
          job.execution_token_hash || (job.execution_token ? hashExecutionToken(job.execution_token) : '');
        if (job.idempotency_key && tokenHash) {
          const comp = await completeExecutionSlotInPgTx(txClient, {
            companyId: COMPANY,
            idempotencyKey: job.idempotency_key,
            executionToken: job.execution_token || '',
            executionTokenHash: tokenHash,
            executionGeneration: job.execution_generation || undefined,
            workerId: workerScope.serviceScope,
            executionMode: 'real',
            status: 'unknown_result',
            errorCode: 'BROWSER_UNCERTAIN_SIDE_EFFECT',
            errorMessage: reconMsg,
            evidence: { post_id: job.post_id, screenshot_url: result.screenshot_url || '', error: result.error || '' },
          });
          if (!comp.applied && !comp.incidentId) {
            await txClient.query('ROLLBACK');
            return {
              accepted: false,
              reason_code: 'EXECUTION_COMPLETION_REJECTED_STALE',
              message: 'Ledger thực thi không còn thuộc lượt Worker hiện tại — từ chối cập nhật kết quả.',
              http_status: 409,
            };
          }
        }
        const upd = await txClient.query(
          `UPDATE social_browser_jobs SET status='pending_review', lease_state='CONSUMED', error_msg=$2, screenshot_url=$3, finished_at=clock_timestamp(), updated_at=clock_timestamp()
           WHERE id=$1 AND company_id=$5 AND status='running' AND claim_token_hash=$4
             AND lease_owner_scope=$6 AND lease_attempt=attempts AND COALESCE(lease_generation, 0)=$7
             AND lease_state='AUTHORIZED' AND (lease_expires_at IS NULL OR lease_expires_at > clock_timestamp())
           RETURNING *`,
          [
            id,
            reconMsg.slice(0, 1000),
            result.screenshot_url || '',
            dbClaimTokenHash,
            COMPANY,
            workerScope.serviceScope,
            Number(job.lease_generation || 0),
          ],
        );
        if (!upd.rowCount) {
          await txClient.query('ROLLBACK');
          return {
            accepted: false,
            reason_code: 'JOB_RESULT_REJECTED',
            message: 'Công việc đã được đóng hoặc hết hạn lease trước đó trong cơ sở dữ liệu.',
            http_status: 409,
          };
        }
        await txClient.query('COMMIT');
      } catch (err) {
        await txClient.query('ROLLBACK').catch(() => undefined);
        return {
          accepted: false,
          reason_code: 'EXECUTION_DB_ERROR',
          message: `Lỗi cơ sở dữ liệu khi ghi nhận trạng thái chờ đối soát (${err instanceof Error ? err.message : String(err)}).`,
          http_status: 503,
        };
      } finally {
        txClient.release();
      }
    } else {
      const upd = await pool.query(
        `UPDATE social_browser_jobs SET status='pending_review', error_msg=$2, screenshot_url=$3, finished_at=now(), updated_at=now()
         WHERE id=$1 AND status='running' RETURNING *`,
        [id, reconMsg.slice(0, 1000), result.screenshot_url || ''],
      );
      if (!upd.rowCount) {
        return {
          accepted: false,
          reason_code: 'JOB_RESULT_REJECTED',
          message: 'Công việc đã được đóng hoặc hết hạn lease trước đó trong cơ sở dữ liệu.',
          http_status: 409,
        };
      }
    }
    if (result.need_login && job.account_id) {
      await socialRepo.updateAccount(job.account_id, { status: 'needs_auth' }).catch(() => undefined);
      lastNeedLogin = new Date().toISOString();
    }
    await refreshPostFromJobs(job.post_id).catch(() => undefined);
    broadcastRealtime('social_browser_jobs', 'UPDATE', id);
    return {
      accepted: true,
      needs_reconciliation: true,
      reason_code: 'RECONCILIATION_REQUIRED',
      message: reconMsg,
      http_status: 200,
    };
  }

  if (result.need_login) {
    const upd = useDbLease
      ? await pool.query(
          `UPDATE social_browser_jobs SET status='queued', started_at=NULL, lease_state='CONSUMED', error_msg=$2, screenshot_url=$3, updated_at=now()
           WHERE id=$1 AND company_id=$4 AND status='running' AND lease_state='CLAIMED'
             AND claim_token_hash=$5 AND lease_owner_scope=$6 AND lease_attempt=attempts
             AND COALESCE(lease_generation, 0)=$7 AND (lease_expires_at IS NULL OR lease_expires_at > now())
           RETURNING *`,
          [
            id,
            result.error || 'Facebook yêu cầu đăng nhập lại.',
            result.screenshot_url || '',
            COMPANY,
            dbClaimTokenHash,
            workerScope.serviceScope,
            Number(job.lease_generation || 0),
          ],
        )
      : await pool.query(
          `UPDATE social_browser_jobs SET status='queued', started_at=NULL, error_msg=$2, screenshot_url=$3, updated_at=now()
           WHERE id=$1 AND status='running' RETURNING *`,
          [id, result.error || 'Facebook yêu cầu đăng nhập lại.', result.screenshot_url || ''],
        );
    if (!upd.rowCount) {
      return {
        accepted: false,
        reason_code: 'JOB_RESULT_REJECTED',
        message: 'Công việc đã được đóng hoặc đã chuyển sang AUTHORIZED trong cơ sở dữ liệu.',
        http_status: 409,
      };
    }
    if (job.account_id) await socialRepo.updateAccount(job.account_id, { status: 'needs_auth' }).catch(() => undefined);
    lastNeedLogin = new Date().toISOString();
    broadcastRealtime('social_browser_jobs', 'UPDATE', id);
    broadcastRealtime('social_accounts', 'UPDATE');
    logWarn('Đăng qua trình duyệt: Facebook yêu cầu đăng nhập lại', { job: id });
    return { accepted: true, reason_code: 'NEED_LOGIN_REQUEUED', message: 'Đã ghi nhận yêu cầu đăng nhập lại.', http_status: 200 };
  }

  // Hotfix B07.4a (H03): Verify reported permalink strictly matches the authorized target (Group A vs Group B / Page / Profile)!
  let targetMismatchReason: string | null = null;
  if (result.ok && !result.pending_review) {
    const expectedTarget = String(job.target_url || job.target_id || '').trim();
    const targetCheck = doesFacebookPermalinkMatchTarget(result.url, expectedTarget);
    if (!targetCheck.matched) {
      targetMismatchReason = targetCheck.reason;
    }
  }

  const status = result.ok
    ? result.pending_review || targetMismatchReason
      ? 'pending_review'
      : 'done'
    : 'failed';
  const errorToStore = targetMismatchReason
    ? targetMismatchReason.slice(0, 1000)
    : result.ok
      ? ''
      : (result.error || 'Không rõ lỗi').slice(0, 1000);

  // CRITICAL F06 FIX: Execute ledger completion FIRST and check `comp.applied` inside the EXACT SAME PG transaction
  // as the `social_browser_jobs` CAS update! NEVER mark job='done' or refresh post when ledger is stale/unknown/failed!
  if (useDbLease) {
    const txClient = await pool.connect();
    try {
      await txClient.query('BEGIN');
      const tokenHash =
        job.execution_token_hash || (job.execution_token ? hashExecutionToken(job.execution_token) : '');

      if (wasAuthorized) {
        if (!job.idempotency_key || !tokenHash) {
          await txClient.query('ROLLBACK');
          return {
            accepted: false,
            reason_code: 'EXECUTION_COMPLETION_REJECTED_STALE',
            message: 'Thiếu liên kết ledger/token hash cho job trình duyệt đã cấp quyền — từ chối xác nhận thành công.',
            http_status: 409,
          };
        }
        const ledgerTargetStatus = targetMismatchReason
          ? 'pending_reconciliation'
          : status === 'done'
            ? 'succeeded'
            : 'pending_reconciliation';
        const comp = await completeExecutionSlotInPgTx(txClient, {
          companyId: COMPANY,
          idempotencyKey: job.idempotency_key,
          executionToken: job.execution_token || '',
          executionTokenHash: tokenHash,
          executionGeneration: job.execution_generation || undefined,
          workerId: workerScope.serviceScope,
          executionMode: 'real',
          status: ledgerTargetStatus,
          resultUrl: (result.url || '').slice(0, 500),
          resultPayload: {
            job_id: job.id,
            status,
            result_url: result.url || '',
            screenshot_url: result.screenshot_url || '',
          },
          errorCode: targetMismatchReason
            ? 'BROWSER_TARGET_MISMATCH'
            : status === 'done'
              ? ''
              : 'BROWSER_RESULT_PENDING_REVIEW',
          errorMessage: errorToStore,
          evidence: targetMismatchReason
            ? { post_id: job.post_id, result_url: result.url || '', expected_target: job.target_url || job.target_id || '' }
            : { job_id: job.id, post_id: job.post_id, result_url: result.url || '' },
        });

        if (!comp.applied) {
          // If ledger expired just now, commit the expiry->unknown_result transition and mark job pending_review (NEVER done!)
          if (comp.incidentId) {
            await txClient.query(
              `UPDATE social_browser_jobs
                  SET status='pending_review', lease_state='EXPIRED', error_msg=$2, finished_at=clock_timestamp(), updated_at=clock_timestamp()
                WHERE id=$1 AND company_id=$3 AND status='running'`,
              [id, 'Lease ledger đã hết hạn trước khi chốt kết quả — chuyển đối soát.', COMPANY],
            );
            await txClient.query('COMMIT');
          } else {
            await txClient.query('ROLLBACK');
          }
          return {
            accepted: false,
            needs_reconciliation: true,
            reason_code: 'EXECUTION_COMPLETION_REJECTED_STALE',
            message: 'Ledger thực thi đã bị thu hồi, quá hạn hoặc thuộc lượt khác — từ chối ghi nhận đăng thành công và không cập nhật bài viết.',
            http_status: 409,
          };
        }
      }

      // CAS job update inside the SAME transaction! (Pre-authorize failure restricted strictly to lease_state='CLAIMED'!)
      const upd = await txClient.query(
        `UPDATE social_browser_jobs
            SET status=$2, result_url=$3, error_msg=$4, screenshot_url=$5, lease_state='CONSUMED', finished_at=clock_timestamp(), updated_at=clock_timestamp()
          WHERE id=$1 AND company_id=$8 AND status='running' AND claim_token_hash=$6
            AND lease_owner_scope=$9 AND lease_attempt=attempts AND COALESCE(lease_generation, 0)=$10
            AND lease_state <> 'CONSUMED'
            AND (lease_expires_at IS NULL OR lease_expires_at > clock_timestamp())
            AND (
              ($7::boolean = TRUE AND lease_state='AUTHORIZED' AND authorized_digest=$11)
              OR ($7::boolean = FALSE AND lease_state='CLAIMED')
            )
          RETURNING *`,
        [
          id,
          status,
          (result.url || '').slice(0, 500),
          errorToStore,
          result.screenshot_url || '',
          dbClaimTokenHash,
          Boolean(wasAuthorized),
          COMPANY,
          workerScope.serviceScope,
          Number(job.lease_generation || 0),
          String(authOpts?.payloadDigest || job.authorized_digest || ''),
        ],
      );
      if (!upd.rowCount) {
        await txClient.query('ROLLBACK');
        return {
          accepted: false,
          reason_code: 'JOB_RESULT_REJECTED',
          message: 'Công việc đã được đóng, hết hạn lease hoặc không khớp CAS trong cơ sở dữ liệu.',
          http_status: 409,
        };
      }

      // G05: When a retried Browser job succeeds (`status='done'`), atomically resolve the original incident + audit in the SAME TX!
      if (wasAuthorized && status === 'done' && job.consumed_retry_incident_id) {
        await txClient.query(
          `UPDATE public.execution_incidents
              SET incident_status='resolved', execution_state='succeeded', updated_at=clock_timestamp()
            WHERE company_id=$1 AND id=$2 AND incident_status='retry_approved'`,
          [COMPANY, job.consumed_retry_incident_id],
        );
        await txClient.query(
          `INSERT INTO public.execution_incident_audit_logs
            (company_id, incident_id, actor_id, actor_name, actor_role, action, previous_status, next_status, note, metadata)
           VALUES ($1,$2,$3,$4,'worker','retry_executed','retry_approved','resolved',$5,$6::jsonb)`,
          [
            COMPANY,
            job.consumed_retry_incident_id,
            workerScope.serviceScope,
            workerScope.serviceScope,
            'Browser Worker hoàn tất đăng lại thành công với đúng quyền retry dùng một lần.',
            JSON.stringify({
              browser_job_id: job.id,
              retry_grant_id: job.consumed_retry_grant_id || '',
              attempt_no: job.attempts,
              result_url: (result.url || '').slice(0, 500),
            }),
          ],
        );
      }

      await txClient.query('COMMIT');
    } catch (err) {
      await txClient.query('ROLLBACK').catch(() => undefined);
      return {
        accepted: false,
        reason_code: 'EXECUTION_DB_ERROR',
        message: `Lỗi cơ sở dữ liệu khi chốt kết quả Browser & Ledger (${err instanceof Error ? err.message : String(err)}).`,
        http_status: 503,
      };
    } finally {
      txClient.release();
    }
  } else {
    const upd = await pool.query(
      `UPDATE social_browser_jobs
          SET status=$2, result_url=$3, error_msg=$4, screenshot_url=$5, lease_state='CONSUMED', finished_at=now(), updated_at=now()
        WHERE id=$1 AND status='running' RETURNING *`,
      [id, status, (result.url || '').slice(0, 500), errorToStore, result.screenshot_url || ''],
    );
    if (!upd.rowCount) {
      return {
        accepted: false,
        reason_code: 'JOB_RESULT_REJECTED',
        message: 'Công việc đã được đóng trước đó trong cơ sở dữ liệu.',
        http_status: 409,
      };
    }
  }

  if (targetMismatchReason) {
    await refreshPostFromJobs(job.post_id).catch(() => undefined);
    broadcastRealtime('social_browser_jobs', 'UPDATE', id);
    return {
      accepted: true,
      needs_reconciliation: true,
      reason_code: 'RECONCILIATION_REQUIRED',
      message: targetMismatchReason,
      http_status: 200,
    };
  }

  nextAllowedAt = Date.now() + MIN_GAP_MS + Math.floor(Math.random() * (MAX_GAP_MS - MIN_GAP_MS));
  if (result.ok && status === 'done' && job.account_id) {
    const acc = await socialRepo.getAccount(job.account_id).catch(() => null);
    if (acc) {
      const today = vnToday();
      const used = acc.last_posted_date === today ? acc.posted_today : 0;
      await socialRepo.updateAccount(acc.id, { posted_today: used + 1, last_posted_date: today, status: 'active' });
    }
    if (job.target_id) {
      await pool.query(`UPDATE social_targets SET last_posted_at=now(), updated_at=now() WHERE id=$1`, [job.target_id]).catch(() => undefined);
    }
  }
  await refreshPostFromJobs(job.post_id);
  broadcastRealtime('social_browser_jobs', 'UPDATE', id);
  broadcastRealtime('social_accounts', 'UPDATE');
  return { accepted: true, reason_code: 'RECORDED', message: 'Đã ghi nhận kết quả lượt Worker hợp lệ.', http_status: 200 };
}

export async function retryBrowserJob(id: string): Promise<void> {
  const pool = getPool();
  // lấy lại link mới nhất của nhóm (anh có thể vừa sửa link)
  await pool.query(
    `UPDATE social_browser_jobs j SET target_url = t.target_url, target_name = t.name
       FROM social_targets t WHERE j.id=$1 AND t.id = j.target_id`,
    [id]
  );
  const cur = await pool.query<BrowserJob>(`SELECT * FROM social_browser_jobs WHERE id=$1 AND company_id=$2`, [id, COMPANY]);
  if (cur.rows[0]?.status === 'pending_review') {
    throw new Error('Công việc đang chờ đối soát kết quả thực tế (pending_review) — không được tự động đăng lại.');
  }
  if (cur.rows[0] && !/^https?:\/\/(www\.|m\.|web\.)?facebook\.com\//i.test(cur.rows[0].target_url || '')) {
    throw new Error(`"${cur.rows[0].target_name}" chưa có link Facebook. Sửa link nhóm trước rồi bấm Đăng lại.`);
  }
  const { rows } = await pool.query<BrowserJob>(
    `UPDATE social_browser_jobs SET status='queued', error_msg='', started_at=NULL, finished_at=NULL, updated_at=now()
     WHERE id=$1 AND company_id=$2 AND status IN ('failed') RETURNING *`,
    [id, COMPANY]
  );
  if (!rows[0]) throw new Error('Chỉ đăng lại được việc đang lỗi.');
  await socialRepo.updatePost(rows[0].post_id, { status: 'publishing', error_msg: '' });
  broadcastRealtime('social_browser_jobs', 'UPDATE', id);
  broadcastRealtime('social_posts', 'UPDATE', rows[0].post_id);
}

export async function browserStatus(): Promise<{
  online: boolean;
  worker_name: string;
  last_seen: string | null;
  next_allowed_at: string | null;
  working_hours: string;
  in_working_hours: boolean;
  last_need_login: string;
  jobs: (BrowserJob & { post_code: string; post_title: string; account_name: string })[];
}> {
  const { rows } = await getPool().query(
    `SELECT j.*, p.code AS post_code, p.title AS post_title, a.name AS account_name
       FROM social_browser_jobs j
       LEFT JOIN social_posts p ON p.id = j.post_id
       LEFT JOIN social_accounts a ON a.id = j.account_id
      WHERE j.company_id = $1
      ORDER BY j.created_at DESC LIMIT 60`,
    [COMPANY]
  );
  return {
    online: Date.now() - lastSeen < 3 * 60_000,
    worker_name: lastWorkerName,
    last_seen: lastSeen ? new Date(lastSeen).toISOString() : null,
    next_allowed_at: nextAllowedAt > Date.now() ? new Date(nextAllowedAt).toISOString() : null,
    working_hours: `${START_HOUR}h–${END_HOUR}h`,
    in_working_hours: inWorkingHours(),
    last_need_login: lastNeedLogin,
    jobs: rows,
  };
}

/**
 * Step 06/48: Pre-execute authorization re-check right BEFORE Browser Worker launches Playwright/Post.
 * - Uses ONLY server-verified workerScope from requireWorkerAuth (NEVER trusts client workerName).
 * - Uses tri-state readEmergencyStopState() (fail-closed on 'unverified').
 * - Requires job to be actively claimed ('running') in this company; unclaimed ('queued') or
 *   revoked/finished jobs are DENIED.
 */
export async function authorizeBrowserJob(
  jobId: string,
  workerScope: VerifiedWorkerScope | undefined,
  opts?: {
    claimToken?: string;
    payloadDigest?: string;
    workerNameHint?: string;
    approvedRecordOverride?: StoredApprovalRecord | null;
    enforceVersionBinding?: boolean;
    envPolicyOverride?: EnvironmentPolicy;
    livePermissionLookup?: () => { revoked?: boolean; allowedTools?: string[]; emergencyStopActive?: boolean };
  },
): Promise<{
  allowed: boolean;
  decision: 'ALLOW' | 'REQUIRE_APPROVAL' | 'DENY';
  reason_code: string;
  message: string;
  execution_mode: string;
}> {
  if (!workerScope) {
    return {
      allowed: false,
      decision: 'DENY',
      reason_code: 'ACTOR_UNVERIFIED',
      message: 'Thiếu phạm vi Worker đã xác thực phía máy chủ.',
      execution_mode: 'blocked',
    };
  }

  // Must have browser tool permission from server-proven workerScope (never from client workerName)
  if (!workerScope.allowedTools.includes('browser')) {
    return {
      allowed: false,
      decision: 'DENY',
      reason_code: 'TOOL_NOT_ALLOWED',
      message: `Phạm vi Worker (${workerScope.serviceScope}) không được cấp quyền sử dụng công cụ trình duyệt (browser).`,
      execution_mode: 'blocked',
    };
  }

  // R06: Synchronous pre-await lease lock to prevent concurrent double-authorize & terminal-state resurrection!
  const existingLeasePre = activeJobLeases.get(jobId);
  let lockedLease: BrowserJobLease | null = null;
  if (existingLeasePre) {
    const preCheck = verifyBrowserJobLease(jobId, workerScope, opts?.claimToken);
    if (preCheck.ok && preCheck.lease) {
      if (preCheck.lease.state === 'AUTHORIZED' || preCheck.lease.state === 'AUTHORIZING') {
        return {
          allowed: false,
          decision: 'DENY',
          reason_code: 'JOB_RESULT_REJECTED',
          message: 'Lượt giao việc đang được xác thực hoặc đã được cấp quyền trước đó — cấm cấp quyền hai lần.',
          execution_mode: 'blocked',
        };
      }
      if (preCheck.lease.state === 'DENIED') {
        return {
          allowed: false,
          decision: 'DENY',
          reason_code: 'PERMISSION_REVOKED',
          message: `Lượt giao việc đã bị từ chối trước đó (${preCheck.lease.deniedReason || 'DENY'}) — không hồi sinh lease.`,
          execution_mode: 'blocked',
        };
      }
      // Lock synchronously BEFORE any await!
      preCheck.lease.state = 'AUTHORIZING';
      lockedLease = preCheck.lease;
    }
  }

  const releaseAuthLockOnError = (reason: string) => {
    if (lockedLease && lockedLease.state === 'AUTHORIZING') {
      lockedLease.state = 'DENIED';
      lockedLease.deniedReason = reason;
    }
  };

  const emergencyRes = await readEmergencyStopState();
  if (emergencyRes.state === 'unverified') {
    releaseAuthLockOnError('EMERGENCY_STATE_UNVERIFIED');
    return {
      allowed: false,
      decision: 'DENY',
      reason_code: 'EMERGENCY_STATE_UNVERIFIED',
      message: 'Không xác minh được trạng thái Dừng khẩn cấp — chặn thao tác trình duyệt (fail-closed).',
      execution_mode: 'blocked',
    };
  }

  let job: BrowserJob | undefined;
  try {
    const { rows } = await getPool().query<BrowserJob>(
      `SELECT * FROM social_browser_jobs WHERE id = $1 AND company_id = $2 LIMIT 1`,
      [jobId, COMPANY],
    );
    job = rows[0];
  } catch {
    releaseAuthLockOnError('POLICY_LOOKUP_ERROR');
    return {
      allowed: false,
      decision: 'DENY',
      reason_code: 'POLICY_LOOKUP_ERROR',
      message: 'Lỗi truy vấn trạng thái công việc trình duyệt — chặn theo nguyên tắc fail-closed.',
      execution_mode: 'blocked',
    };
  }

  // Must be actively claimed ('running'). Unclaimed ('queued') or finished/failed/revoked -> DENY!
  if (!job || job.status !== 'running') {
    releaseAuthLockOnError('PERMISSION_REVOKED');
    return {
      allowed: false,
      decision: 'DENY',
      reason_code: 'PERMISSION_REVOKED',
      message: !job
        ? 'Không tìm thấy công việc trình duyệt trong phạm vi doanh nghiệp.'
        : `Công việc trình duyệt chưa được nhận hoặc đã bị thu hồi (trạng thái: ${job.status}).`,
      execution_mode: 'blocked',
    };
  }

  // Step 06, 07.2 & 08.3: Durable DB Lease (multi-Backend & restart-safe) when config.databaseUrl & claim_token_hash exist;
  // in-memory fallback ONLY when !config.databaseUrl!
  const useDbLease = Boolean(config.databaseUrl && job.claim_token_hash);
  let lease: BrowserJobLease | null = null;
  let dbTokenHash = '';
  let claimedDigestFromLease = '';

  const denyLease = async (reason: string) => {
    if (useDbLease) {
      await getPool()
        .query(
          `UPDATE social_browser_jobs SET lease_state='DENIED', lease_denied_reason=$2, updated_at=now()
            WHERE id=$1 AND status='running' AND claim_token_hash=$3 AND lease_state <> 'CONSUMED'`,
          [jobId, reason.slice(0, 200), dbTokenHash],
        )
        .catch(() => undefined);
    } else {
      markBrowserJobLeaseDenied(jobId, reason);
    }
  };

  if (useDbLease) {
    const rawTok = String(opts?.claimToken || '').trim();
    if (!rawTok) {
      return {
        allowed: false,
        decision: 'DENY',
        reason_code: 'JOB_LEASE_MISMATCH',
        message: 'Thiếu mã lượt giao việc (claim_token) do máy chủ cấp khi claim.',
        execution_mode: 'blocked',
      };
    }
    dbTokenHash = hashBrowserClaimToken(rawTok);
    if (
      String(job.lease_company_id || COMPANY) !== workerScope.companyId ||
      String(job.lease_owner_scope || '') !== workerScope.serviceScope ||
      !timingSafeHexEqual(dbTokenHash, String(job.claim_token_hash || ''))
    ) {
      return {
        allowed: false,
        decision: 'DENY',
        reason_code: 'JOB_LEASE_MISMATCH',
        message: 'Lượt giao việc bền vững trên DB không khớp — chỉ Worker đang giữ job mới được phép xác thực.',
        execution_mode: 'blocked',
      };
    }
    if (job.lease_attempt && job.attempts && Number(job.lease_attempt) !== Number(job.attempts)) {
      await denyLease('JOB_LEASE_MISMATCH');
      return {
        allowed: false,
        decision: 'DENY',
        reason_code: 'JOB_LEASE_MISMATCH',
        message: `Lượt thử công việc không khớp trên DB (lease_attempt=${job.lease_attempt}, attempts=${job.attempts}).`,
        execution_mode: 'blocked',
      };
    }
    if (job.lease_state === 'DENIED') {
      return {
        allowed: false,
        decision: 'DENY',
        reason_code: 'PERMISSION_REVOKED',
        message: `Lượt giao việc đã bị từ chối trước đó trên DB (${job.lease_denied_reason || 'DENY'}) — không hồi sinh lease.`,
        execution_mode: 'blocked',
      };
    }
    if (job.lease_state === 'AUTHORIZED' || job.lease_state === 'AUTHORIZING' || job.lease_state === 'CONSUMED') {
      return {
        allowed: false,
        decision: 'DENY',
        reason_code: 'JOB_RESULT_REJECTED',
        message: `Lượt giao việc đã ở trạng thái "${job.lease_state}" trên DB — cấm cấp quyền hai lần.`,
        execution_mode: 'blocked',
      };
    }
    // Atomic DB lock transition CLAIMED -> AUTHORIZING (full CAS including company, owner, attempt, generation & clock_timestamp expiry!)
    const lockRes = await getPool().query<{ id: string }>(
      `UPDATE social_browser_jobs
          SET lease_state='AUTHORIZING', updated_at=clock_timestamp()
        WHERE id=$1 AND company_id=$4 AND status='running' AND lease_state='CLAIMED'
          AND claim_token_hash=$2 AND lease_owner_scope=$3 AND lease_attempt=attempts
          AND COALESCE(lease_generation, 0)=$5
          AND (lease_expires_at IS NULL OR lease_expires_at > clock_timestamp())
        RETURNING id`,
      [jobId, dbTokenHash, workerScope.serviceScope, COMPANY, Number(job.lease_generation || 0)],
    );
    if (!lockRes.rowCount) {
      return {
        allowed: false,
        decision: 'DENY',
        reason_code: 'JOB_RESULT_REJECTED',
        message: 'Không chiếm được khóa xác thực trên DB (đã bị xác thực song song hoặc hết hạn lease).',
        execution_mode: 'blocked',
      };
    }
    claimedDigestFromLease = String(job.claimed_digest || '').trim();
  } else {
    const leaseCheck = verifyBrowserJobLease(jobId, workerScope, opts?.claimToken);
    if (!leaseCheck.ok) {
      releaseAuthLockOnError(leaseCheck.expired ? 'JOB_LEASE_EXPIRED' : 'JOB_LEASE_MISMATCH');
      return {
        allowed: false,
        decision: 'DENY',
        reason_code: leaseCheck.consumed ? 'JOB_RESULT_REJECTED' : 'JOB_LEASE_MISMATCH',
        message: leaseCheck.reason || 'Không xác minh được Worker đang giữ lượt giao job này.',
        execution_mode: 'blocked',
      };
    }
    lease = leaseCheck.lease!;
    if (lockedLease && lease !== lockedLease) {
      return {
        allowed: false,
        decision: 'DENY',
        reason_code: 'JOB_LEASE_MISMATCH',
        message: 'Lease đã bị thay thế trong quá trình xác thực.',
        execution_mode: 'blocked',
      };
    }
    if (lease.attempt !== undefined && job.attempts !== undefined && job.attempts !== lease.attempt) {
      markBrowserJobLeaseDenied(jobId, 'JOB_LEASE_MISMATCH');
      return {
        allowed: false,
        decision: 'DENY',
        reason_code: 'JOB_LEASE_MISMATCH',
        message: `Lượt thử công việc không khớp (lease attempt=${lease.attempt}, job attempts=${job.attempts}).`,
        execution_mode: 'blocked',
      };
    }
    if (lease.state === 'DENIED') {
      return {
        allowed: false,
        decision: 'DENY',
        reason_code: 'PERMISSION_REVOKED',
        message: `Lượt giao việc đã bị từ chối quyền thực thi trước đó (${lease.deniedReason || 'DENY'}).`,
        execution_mode: 'blocked',
      };
    }
    claimedDigestFromLease = String(lease.claimedDigest || '').trim();
  }

  // F02 item 5: payload_digest is MANDATORY (NEVER skipped when missing!)
  const providedDigest = String(opts?.payloadDigest || '').trim();
  if (!providedDigest) {
    await denyLease('MISSING_CONTEXT');
    return {
      allowed: false,
      decision: 'DENY',
      reason_code: 'MISSING_CONTEXT',
      message: 'Thiếu payload_digest bắt buộc khi xác thực trước lúc đăng trình duyệt.',
      execution_mode: 'blocked',
    };
  }

  const [acc, post] = await Promise.all([
    job.account_id ? socialRepo.getAccount(job.account_id).catch(() => null) : Promise.resolve(null),
    socialRepo.getPost(job.post_id).catch(() => null),
  ]);
  const accountActive = Boolean(acc && acc.enabled && acc.status !== 'needs_auth');
  const targetVal = job.target_url || job.target_id || acc?.profile_url || '';

  // R01: Build canonical snapshot using the EXACT shared builder used by SocialRouter & claimBrowserJob!
  let liveSnapshot;
  try {
    liveSnapshot = buildBrowserJobExecutionSnapshot({
      accountId: job.account_id || '',
      targetUrl: targetVal,
      post: post ?? {
        id: job.post_id,
        title: '',
        caption: '',
        hashtags: [],
        media_urls: [],
        scheduled_at: null,
      },
    });
  } catch (mediaErr) {
    await denyLease('MEDIA_FILE_UNVERIFIABLE');
    return {
      allowed: false,
      decision: 'DENY',
      reason_code: 'MEDIA_FILE_UNVERIFIABLE',
      message: mediaErr instanceof Error ? mediaErr.message : 'Không thể xác minh nội dung tệp media trước khi đăng trình duyệt.',
      execution_mode: 'blocked',
    };
  }
  const liveDigest = computeExecutionSnapshotDigest(liveSnapshot);

  // Step 07.1 (F01 item 8): Check leaked internal instructions before posting via browser
  const leakCheck = detectInternalInstructionsInSnapshot(liveSnapshot);
  if (!leakCheck.clean) {
    await denyLease('INTERNAL_INSTRUCTIONS_LEAKED');
    return {
      allowed: false,
      decision: 'DENY',
      reason_code: 'INTERNAL_INSTRUCTIONS_LEAKED',
      message: `Nội dung bài đăng trình duyệt chứa chỉ dẫn nội bộ (${leakCheck.matchedSignals.join(', ')}) — chặn trước khi đăng.`,
      execution_mode: 'blocked',
    };
  }

  // Step 07.1 (F02): Verify the exact payload handed to Worker at claim time AND computed by Worker matches live server data!
  if (claimedDigestFromLease && claimedDigestFromLease !== liveDigest) {
    await denyLease('APPROVAL_VERSION_MISMATCH');
    return {
      allowed: false,
      decision: 'REQUIRE_APPROVAL',
      reason_code: 'APPROVAL_VERSION_MISMATCH',
      message: 'Nội dung/tệp/đích bài đăng đã thay đổi sau khi Worker claim job — chặn đăng và chuyển chờ duyệt lại.',
      execution_mode: 'pending_approval',
    };
  }
  if (providedDigest !== liveDigest) {
    await denyLease('APPROVAL_VERSION_MISMATCH');
    return {
      allowed: false,
      decision: 'REQUIRE_APPROVAL',
      reason_code: 'APPROVAL_VERSION_MISMATCH',
      message: 'Dữ liệu Worker chuẩn bị đăng không khớp với phiên bản hiện hành trên máy chủ — chặn đăng.',
      execution_mode: 'pending_approval',
    };
  }

  // F01 + F06 + R02: Mandatory version-bound approval (NEVER opt-in, NEVER infer from post.status!)
  let resolvedApprovedRecord: StoredApprovalRecord | null = null;
  try {
    resolvedApprovedRecord = await resolveStoredApprovalRecord(
      post?.approval_id ?? null,
      opts?.approvedRecordOverride,
    );
  } catch {
    await denyLease('POLICY_LOOKUP_ERROR');
    return {
      allowed: false,
      decision: 'DENY',
      reason_code: 'POLICY_LOOKUP_ERROR',
      message: 'Không đọc được bản ghi phê duyệt từ cơ sở dữ liệu — chặn đăng trình duyệt (fail-closed).',
      execution_mode: 'blocked',
    };
  }

  const policy = evaluateExecutionPolicy({
    entryPoint: 'browser_job',
    action: 'facebook.browser_post',
    subject: {
      actorType: 'worker',
      actorId: workerScope.serviceScope,
      companyId: workerScope.companyId,
      verifiedRole: workerScope.serviceScope,
      allowedTools: workerScope.allowedTools,
      active: accountActive,
    },
    resource: {
      companyId: COMPANY,
      resourceOwnerCompanyId: acc?.company_id || COMPANY,
      taskId: post?.source_task_id,
      senderAccountId: job.account_id || '',
      targetId: targetVal,
      serverAutonomy: 'red',
    },
    approval: {
      requiresApproval: true,
      approvalStatus: 'none',
      approvalId: post?.approval_id ?? null,
      currentSnapshot: liveSnapshot,
      approvedRecordOverride: resolvedApprovedRecord,
      expectedEntityType: 'social_post',
      expectedEntityId: post?.id ?? job.post_id,
    },
    emergencyStopState: emergencyRes.state,
    untrustedClaims: { workerName: opts?.workerNameHint },
    livePermissionLookup: opts?.livePermissionLookup,
    policyOverride: opts?.envPolicyOverride,
  });

  if (!useDbLease && lease) {
    // R06: FINAL post-await synchronous re-verification BEFORE transitioning to AUTHORIZED!
    if (
      activeJobLeases.get(jobId) !== lease ||
      lease.state !== 'AUTHORIZING' ||
      Date.now() > lease.expiresAt
    ) {
      if (Date.now() > lease.expiresAt && lease.state !== 'CONSUMED') {
        lease.state = 'EXPIRED';
      }
      return {
        allowed: false,
        decision: 'DENY',
        reason_code: 'JOB_LEASE_MISMATCH',
        message: 'Lease đã hết hạn hoặc bị thay đổi trong lúc chờ truy vấn cơ sở dữ liệu — chặn cấp quyền.',
        execution_mode: 'blocked',
      };
    }
  }

  // F02 item 3 + D02-3 + F06: Single-TX atomic ledger+quota+retry-grant acquisition + hashed execution token + AUTHORIZED CAS!
  const allowed = policy.decision === 'ALLOW' && policy.execution_mode === 'real';
  if (allowed) {
    if (useDbLease) {
      let pendingDeny: {
        denyCode: string;
        reason_code: string;
        message: string;
      } | null = null;
      const txClient = await getPool().connect();
      try {
        await txClient.query('BEGIN');
        // H01 + H05: Check LIVE DB `rollback_kill_switch` AND Emergency Stop directly on `txClient` (ZERO nested pool calls -> 0 pool=1 deadlock!)
        const txKill = await assertRollbackKillSwitchInactiveWithClient(txClient);
        const liveEmerg = txKill.ok ? await readEmergencyStopStateWithClient(txClient) : { state: 'inactive' as const };
        if (!txKill.ok) {
          await txClient.query('ROLLBACK');
          pendingDeny = {
            denyCode: txKill.reason_code,
            reason_code: txKill.reason_code,
            message: txKill.message,
          };
        } else if (liveEmerg.state !== 'inactive') {
          await txClient.query('ROLLBACK');
          const code = liveEmerg.state === 'active' ? 'EMERGENCY_STOP_ACTIVE' : 'EMERGENCY_STATE_UNVERIFIED';
          pendingDeny = {
            denyCode: code,
            reason_code: code,
            message: 'Dừng khẩn cấp hoặc lỗi xác minh dừng khẩn cấp ngay trước khi cấp quyền trình duyệt.',
          };
        } else {
          const slot = await acquireExecutionSlotInPgTx(txClient, {
            companyId: COMPANY,
            action: 'facebook.browser_post',
            channel: 'browser',
            senderAccountId: job.account_id || '',
            targetId: targetVal,
            taskId: post?.source_task_id ?? null,
            approvalId: post?.approval_id ?? null,
            approvalDigest: liveDigest,
            entityType: 'social_browser_job',
            entityId: job.id,
            businessRunKey: `browser_job:${job.id}`,
            workerId: workerScope.serviceScope,
            leaseTtlMs: RUNNING_TIMEOUT_MS,
            retryGrantId: job.pending_retry_grant_id || undefined,
            expectedIdempotencyId: job.pending_retry_grant_id ? job.idempotency_record_id || undefined : undefined,
            expectedIdempotencyKey: job.pending_retry_grant_id ? job.idempotency_key || undefined : undefined,
            executionModeOverride: 'real',
            quota:
              typeof acc?.daily_post_limit === 'number' && Number.isFinite(acc.daily_post_limit)
                ? { accountDailyLimit: acc.daily_post_limit }
                : undefined,
          });
          if (!slot.acquired) {
            await txClient.query('ROLLBACK');
            pendingDeny = {
              denyCode: slot.reason_code,
              reason_code: slot.reason_code,
              message: slot.message,
            };
          } else {
            // Store ONLY SHA-256 hash (`execution_token_hash`) + execution_generation + consumed retry linkage in ONE TX!
            const execTokenHash = hashExecutionToken(slot.executionToken);
            const upd = await txClient.query(
              `UPDATE social_browser_jobs
                  SET authorized_digest=$2,
                      claimed_digest=COALESCE(NULLIF(claimed_digest, ''), $2),
                      approval_id=COALESCE(approval_id, $3),
                      idempotency_key=$5,
                      idempotency_record_id=$6,
                      execution_token='',
                      execution_token_hash=$7,
                      execution_generation=$11,
                      pending_retry_grant_id=NULL,
                      consumed_retry_grant_id=$12,
                      consumed_retry_incident_id=$13,
                      authorized_at=clock_timestamp(),
                      lease_state='AUTHORIZED',
                      updated_at=clock_timestamp()
                WHERE id=$1 AND company_id=$8 AND status='running' AND lease_state='AUTHORIZING'
                  AND claim_token_hash=$4 AND lease_owner_scope=$9
                  AND lease_attempt=attempts AND COALESCE(lease_generation, 0)=$10
                  AND (lease_expires_at IS NULL OR lease_expires_at > clock_timestamp())
                RETURNING id`,
              [
                jobId,
                liveDigest,
                post?.approval_id ?? null,
                dbTokenHash,
                slot.record.idempotency_key,
                slot.record.id,
                execTokenHash,
                COMPANY,
                workerScope.serviceScope,
                Number(job.lease_generation || 0),
                slot.record.execution_generation,
                slot.consumedGrantId ?? null,
                slot.consumedIncidentId ?? null,
              ],
            );
            if (!upd.rowCount) {
              await txClient.query('ROLLBACK');
              pendingDeny = {
                denyCode: 'AUTHORIZATION_PERSIST_FAILED',
                reason_code: 'POLICY_LOOKUP_ERROR',
                message: 'Không lưu được xác minh quyền (authorized_digest) xuống cơ sở dữ liệu — rollback nguyên tử và chặn đăng trình duyệt.',
              };
            } else {
              await txClient.query('COMMIT');
            }
          }
        }
      } catch {
        await txClient.query('ROLLBACK').catch(() => undefined);
        pendingDeny = {
          denyCode: 'AUTHORIZATION_PERSIST_FAILED',
          reason_code: 'POLICY_LOOKUP_ERROR',
          message: 'Lỗi cơ sở dữ liệu khi cấp quyền trình duyệt — rollback nguyên tử cả ledger và hạn mức (fail-closed).',
        };
      } finally {
        // CRITICAL: Always release txClient BEFORE calling denyLease() to prevent connection-pool deadlock!
        txClient.release();
      }
      if (pendingDeny) {
        await denyLease(pendingDeny.denyCode);
        return {
          allowed: false,
          decision: 'DENY',
          reason_code: pendingDeny.reason_code,
          message: pendingDeny.message,
          execution_mode: 'blocked',
        };
      }
    } else {
      try {
        const upd = await getPool().query(
          `UPDATE social_browser_jobs
              SET authorized_digest=$2,
                  claimed_digest=COALESCE(NULLIF(claimed_digest, ''), $2),
                  approval_id=COALESCE(approval_id, $3),
                  authorized_at=now(),
                  lease_state='AUTHORIZED',
                  updated_at=now()
            WHERE id=$1 AND status='running'
            RETURNING id`,
          [jobId, liveDigest, post?.approval_id ?? null],
        );
        if (!upd || (typeof upd.rowCount === 'number' && upd.rowCount === 0)) {
          await denyLease('AUTHORIZATION_PERSIST_FAILED');
          return {
            allowed: false,
            decision: 'DENY',
            reason_code: 'POLICY_LOOKUP_ERROR',
            message: 'Không lưu được xác minh quyền (authorized_digest) xuống cơ sở dữ liệu — chặn đăng trình duyệt (fail-closed).',
            execution_mode: 'blocked',
          };
        }
      } catch {
        await denyLease('AUTHORIZATION_PERSIST_FAILED');
        return {
          allowed: false,
          decision: 'DENY',
          reason_code: 'POLICY_LOOKUP_ERROR',
          message: 'Lỗi cơ sở dữ liệu khi lưu authorized_digest — chặn đăng trình duyệt (fail-closed).',
          execution_mode: 'blocked',
        };
      }
      if (lease) {
        lease.state = 'AUTHORIZED';
        lease.authorizedDigest = liveDigest;
        lease.authorizedAt = Date.now();
      }
    }
  } else {
    await denyLease(
      policy.decision === 'ALLOW' ? 'SANDBOX_SIMULATED_NO_REAL_EXECUTION' : policy.reason_code,
    );
  }

  return {
    allowed,
    decision: policy.decision,
    reason_code: policy.reason_code,
    message: policy.message,
    execution_mode: policy.execution_mode,
  };
}

let ticking = false;
export function startBrowserJobQueue(): void {
  const tick = async () => {
    if (ticking) return;
    ticking = true;
    try {
      await enqueueDueBrowserPosts();
    } catch (err) {
      logWarn('Hàng đợi đăng qua trình duyệt lỗi', { err: String(err) });
    } finally {
      ticking = false;
    }
  };
  setInterval(() => void tick(), 30_000);
  setTimeout(() => void tick(), 25_000);
}
