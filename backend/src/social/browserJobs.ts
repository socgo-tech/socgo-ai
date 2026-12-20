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
import { isEmergencyStopActive, readEmergencyStopState } from '../emergency/emergencyService.js';
import { evaluateExecutionPolicy } from '../policy/policyEngine.js';
import {
  buildExecutionSnapshot,
  computeExecutionSnapshotDigest,
  detectInternalInstructionsInContent,
  type StoredApprovalRecord,
} from '../policy/approvalBinding.js';
import type { VerifiedWorkerScope } from '../middleware/workerAuth.js';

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
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
}

// Trạng thái máy anh (giữ trong bộ nhớ)
let lastSeen = 0;
let lastWorkerName = '';
let nextAllowedAt = 0;
let lastNeedLogin = '';

// Step 06 & 07/48: Server-issued per-claim lease binding (jobId -> claimToken + verified workerScope + claimedDigest)
// Guarantees ONLY the exact Worker holding the server-issued claim lease can pass /authorize and /result,
// AND verifies the exact payload handed to Worker has not changed before posting.
// NEVER log claimToken anywhere!
interface BrowserJobLease {
  claimToken: string;
  serviceScope: string;
  companyId: string;
  claimedAt: number;
  claimedDigest?: string;
  denied?: boolean;
  deniedReason?: string;
}
const activeJobLeases = new Map<string, BrowserJobLease>();

export function issueBrowserJobLease(
  jobId: string,
  workerScope: VerifiedWorkerScope,
  claimedDigest?: string,
): string {
  const claimToken = `lease_${crypto.randomBytes(24).toString('hex')}`;
  activeJobLeases.set(jobId, {
    claimToken,
    serviceScope: workerScope.serviceScope,
    companyId: workerScope.companyId,
    claimedAt: Date.now(),
    claimedDigest,
    denied: false,
  });
  return claimToken;
}

export function revokeBrowserJobLease(jobId: string): void {
  activeJobLeases.delete(jobId);
}

export function markBrowserJobLeaseDenied(jobId: string, reason: string): void {
  const lease = activeJobLeases.get(jobId);
  if (lease) {
    lease.denied = true;
    lease.deniedReason = reason;
  }
}

function verifyBrowserJobLease(
  jobId: string,
  workerScope: VerifiedWorkerScope,
  providedToken: string | undefined,
): { ok: boolean; leaseMissing?: boolean; lease?: BrowserJobLease; reason?: string } {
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
): Promise<{
  claim_token: string;
  payload_digest: string;
  job: BrowserJob;
  post: Pick<SocialPost, 'id' | 'code' | 'title' | 'caption' | 'hashtags' | 'content_type'>;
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
  // việc chạy quá lâu (máy tắt giữa chừng) -> báo lỗi để người dùng kiểm tra
  const stale = await pool.query<BrowserJob>(
    `UPDATE social_browser_jobs SET status='failed', finished_at=now(), updated_at=now(),
       error_msg='Quá thời gian không thấy kết quả (máy tắt hoặc trình duyệt bị đóng). Kiểm tra nhóm, nếu chưa có bài thì bấm Đăng lại.'
     WHERE company_id=$1 AND status='running' AND started_at < now() - ($2 || ' milliseconds')::interval RETURNING *`,
    [COMPANY, String(RUNNING_TIMEOUT_MS)]
  );
  for (const j of stale.rows) await refreshPostFromJobs(j.post_id);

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

    // Step 06/48: Re-evaluate Backend Policy Engine right before dispatching browser job
    const browserPolicy = evaluateExecutionPolicy({
      entryPoint: 'browser_job',
      action: 'facebook.browser_post',
      subject: {
        actorType: 'worker',
        actorId: 'pc_browser_worker',
        companyId: COMPANY,
        verifiedRole: 'pc_worker',
        allowedTools: ['browser'],
      },
      resource: {
        companyId: COMPANY,
        resourceOwnerCompanyId: acc.company_id || COMPANY,
        taskId: post.source_task_id,
        senderAccountId: acc.id,
        targetId: job.target_url || job.target_id || acc.profile_url,
        serverAutonomy: 'red',
      },
      approval: {
        requiresApproval: true,
        approvalStatus: post.status === 'scheduled' || post.status === 'publishing' ? 'approved' : 'none',
      },
      emergencyStopActive: false,
      untrustedClaims: { workerName },
    });
    if (browserPolicy.decision !== 'ALLOW') {
      return { wait_reason: `Chặn bởi chính sách Backend (${browserPolicy.reason_code}): ${browserPolicy.message}` };
    }
    if (browserPolicy.execution_mode === 'simulated') {
      return { wait_reason: `MÔ PHỎNG (${browserPolicy.trace_id}) — Không mở trình duyệt thật trong Sandbox/DRY_RUN.` };
    }
    const text = buildBrowserPostText(post);
    const media = (post.media_urls || []).map(mediaForWorker).filter((x): x is string => Boolean(x));
    const claimedSnapshot = buildExecutionSnapshot({
      action: 'facebook.browser_post',
      channel: 'browser',
      senderAccountId: acc.id,
      targetIds: [job.target_url || job.target_id || acc.profile_url || ''],
      contentText: text,
      mediaRefs: media,
      scheduledAt: post.scheduled_at || null,
    });
    const claimedDigest = computeExecutionSnapshotDigest(claimedSnapshot);
    const upd = await pool.query<BrowserJob>(
      `UPDATE social_browser_jobs SET status='running', started_at=now(), attempts=attempts+1, claimed_by=$2, updated_at=now()
       WHERE id=$1 AND status='queued' RETURNING *`,
      [job.id, workerName]
    );
    if (!upd.rowCount) continue;
    const claimToken = issueBrowserJobLease(job.id, workerScope, claimedDigest);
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
  result: { ok: boolean; url?: string; error?: string; need_login?: boolean; pending_review?: boolean; screenshot_url?: string },
  authOpts?: { workerScope?: VerifiedWorkerScope; claimToken?: string },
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

  const leaseCheck = verifyBrowserJobLease(id, workerScope, authOpts?.claimToken);
  if (!leaseCheck.ok) {
    // If server restarted and in-memory lease cannot be verified -> mark reconciliation required, NEVER mark done!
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
    // Wrong worker / stale token -> reject WITHOUT revoking valid holder's lease or mutating DB!
    return {
      accepted: false,
      reason_code: 'JOB_LEASE_MISMATCH',
      message: leaseCheck.reason || 'Từ chối kết quả vì không khớp lượt nhận job hợp lệ.',
      http_status: 403,
    };
  }

  // After authorization denial: allow recording failure/blocked reason, NEVER allow recording ok=true (published)!
  if (leaseCheck.lease?.denied && result.ok) {
    return {
      accepted: false,
      reason_code: 'JOB_RESULT_REJECTED',
      message: `Công việc đã bị từ chối quyền thực thi (${leaseCheck.lease.deniedReason || 'DENY'}) — không được ghi nhận đăng thành công.`,
      http_status: 403,
    };
  }

  // Valid holder confirmed -> revoke lease and update DB
  revokeBrowserJobLease(id);
  lastSeen = Date.now();
  if (result.need_login) {
    await pool.query(
      `UPDATE social_browser_jobs SET status='queued', started_at=NULL, error_msg=$2, screenshot_url=$3, updated_at=now() WHERE id=$1`,
      [id, result.error || 'Facebook yêu cầu đăng nhập lại.', result.screenshot_url || '']
    );
    if (job.account_id) await socialRepo.updateAccount(job.account_id, { status: 'needs_auth' }).catch(() => undefined);
    lastNeedLogin = new Date().toISOString();
    broadcastRealtime('social_browser_jobs', 'UPDATE', id);
    broadcastRealtime('social_accounts', 'UPDATE');
    logWarn('Đăng qua trình duyệt: Facebook yêu cầu đăng nhập lại', { job: id });
    return { accepted: true, reason_code: 'NEED_LOGIN_REQUEUED', message: 'Đã ghi nhận yêu cầu đăng nhập lại.', http_status: 200 };
  }
  const status = result.ok ? (result.pending_review ? 'pending_review' : 'done') : 'failed';
  await pool.query(
    `UPDATE social_browser_jobs SET status=$2, result_url=$3, error_msg=$4, screenshot_url=$5, finished_at=now(), updated_at=now() WHERE id=$1`,
    [id, status, (result.url || '').slice(0, 500), result.ok ? '' : (result.error || 'Không rõ lỗi').slice(0, 1000), result.screenshot_url || '']
  );
  nextAllowedAt = Date.now() + MIN_GAP_MS + Math.floor(Math.random() * (MAX_GAP_MS - MIN_GAP_MS));
  if (result.ok && job.account_id) {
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

  const emergencyRes = await readEmergencyStopState();
  if (emergencyRes.state === 'unverified') {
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

  // Step 06/48: Bind claim and authorize to the SAME server-issued claim lease (claim_token)
  // Even if two PC workers share the same pc_worker scope, ONLY the holder of claim_token can proceed.
  const leaseCheck = verifyBrowserJobLease(jobId, workerScope, opts?.claimToken);
  if (!leaseCheck.ok) {
    return {
      allowed: false,
      decision: 'DENY',
      reason_code: 'JOB_LEASE_MISMATCH',
      message: leaseCheck.reason || 'Không xác minh được Worker đang giữ lượt giao job này.',
      execution_mode: 'blocked',
    };
  }

  const [acc, post] = await Promise.all([
    job.account_id ? socialRepo.getAccount(job.account_id).catch(() => null) : Promise.resolve(null),
    socialRepo.getPost(job.post_id).catch(() => null),
  ]);
  const accountActive = Boolean(acc && acc.enabled && acc.status !== 'needs_auth');
  const targetVal = job.target_url || job.target_id || acc?.profile_url || '';
  const liveText = post ? buildBrowserPostText(post) : '';
  const liveMedia = post ? (post.media_urls || []).map(mediaForWorker).filter((x): x is string => Boolean(x)) : [];

  // Step 07/48: Check leaked internal instructions before posting via browser
  const leakCheck = detectInternalInstructionsInContent(liveText);
  if (!leakCheck.clean) {
    markBrowserJobLeaseDenied(jobId, 'INTERNAL_INSTRUCTIONS_LEAKED');
    return {
      allowed: false,
      decision: 'DENY',
      reason_code: 'INTERNAL_INSTRUCTIONS_LEAKED',
      message: `Nội dung bài đăng trình duyệt chứa chỉ dẫn nội bộ (${leakCheck.matchedSignals.join(', ')}) — chặn trước khi đăng.`,
      execution_mode: 'blocked',
    };
  }

  const liveSnapshot = buildExecutionSnapshot({
    action: 'facebook.browser_post',
    channel: 'browser',
    senderAccountId: job.account_id || '',
    targetIds: [targetVal],
    contentText: liveText,
    mediaRefs: liveMedia,
    scheduledAt: post?.scheduled_at || null,
  });
  const liveDigest = computeExecutionSnapshotDigest(liveSnapshot);

  // Step 07/48: Verify the exact payload handed to Worker at claim time still matches live post/job data!
  if (leaseCheck.lease?.claimedDigest && leaseCheck.lease.claimedDigest !== liveDigest) {
    markBrowserJobLeaseDenied(jobId, 'APPROVAL_VERSION_MISMATCH');
    return {
      allowed: false,
      decision: 'REQUIRE_APPROVAL',
      reason_code: 'APPROVAL_VERSION_MISMATCH',
      message: 'Nội dung/tệp/đích bài đăng đã thay đổi sau khi Worker claim job — chặn đăng và chuyển chờ duyệt lại.',
      execution_mode: 'pending_approval',
    };
  }
  if (opts?.payloadDigest && opts.payloadDigest !== liveDigest) {
    markBrowserJobLeaseDenied(jobId, 'APPROVAL_VERSION_MISMATCH');
    return {
      allowed: false,
      decision: 'REQUIRE_APPROVAL',
      reason_code: 'APPROVAL_VERSION_MISMATCH',
      message: 'Dữ liệu Worker chuẩn bị đăng không khớp với phiên bản hiện hành trên máy chủ — chặn đăng.',
      execution_mode: 'pending_approval',
    };
  }

  const useVersionBinding = Boolean(opts?.enforceVersionBinding || opts?.approvedRecordOverride !== undefined);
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
      approvalStatus: useVersionBinding
        ? 'none'
        : post && (post.status === 'scheduled' || post.status === 'publishing')
        ? 'approved'
        : 'none',
      approvalId: post?.approval_id ?? null,
      currentSnapshot: useVersionBinding ? liveSnapshot : undefined,
      approvedRecordOverride: opts?.approvedRecordOverride,
    },
    emergencyStopState: emergencyRes.state,
    untrustedClaims: { workerName: opts?.workerNameHint },
    livePermissionLookup: opts?.livePermissionLookup,
  });

  if (policy.decision !== 'ALLOW') {
    markBrowserJobLeaseDenied(jobId, policy.reason_code);
  }

  // In Sandbox/DRY_RUN, never allow real Playwright browser posting
  const allowed = policy.decision === 'ALLOW' && policy.execution_mode === 'real';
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
