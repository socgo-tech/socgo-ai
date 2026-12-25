/**
 * Tự đăng video lên YouTube (Data API v3) và TikTok (Content Posting API) bằng API chính thức.
 * - Kết nối: người dùng nhập Client ID/Secret của ứng dụng mình tạo, bấm "Đăng nhập" (OAuth),
 *   hệ thống lưu mã làm mới (refresh token) đã mã hóa, tự đổi mã truy cập khi hết hạn.
 * - Bộ đăng: mỗi 30 giây tìm bài đã duyệt (scheduled) đến giờ của kênh đã kết nối -> tải video lên.
 * - TikTok xử lý bất đồng bộ: sau khi tải lên, bài ở trạng thái "publishing" và được kiểm tra ở các lượt sau.
 * Lưu ý chính sách: ứng dụng chưa được YouTube/TikTok kiểm duyệt (audit) chỉ đăng được ở chế độ riêng tư.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { decryptSessionData } from '../zalo/crypto.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { broadcastRealtime } from '../utils/realtime.js';
import { buildMessage, resolveMedia } from './facebookPublisher.js';
import { socialRepo } from './socialRepo.js';
import type { SocialAccount, SocialPlatform, SocialPost } from './types.js';
import { isEmergencyStopActive, readEmergencyStopState } from '../emergency/emergencyService.js';
import { config } from '../config.js';
import {
  buildScheduledDelegationSubject,
  evaluateExecutionPolicy,
  type ServerVerifiedSubject,
} from '../policy/policyEngine.js';
import {
  computeExecutionSnapshotDigest,
  detectInternalInstructionsInSnapshot,
  isUuidString,
  resolveStoredApprovalRecord,
  verifyExecutionApprovalBinding,
  verifyLocalFilesMatchSnapshot,
  type ApprovalExecutionSnapshot,
  type StoredApprovalRecord,
} from '../policy/approvalBinding.js';
import { buildVideoPostExecutionSnapshot } from '../policy/executionSnapshotBuilders.js';
import {
  mergeStrictQuotaRules,
  recheckLiveQuotaLimits,
  runControlledExternalExecution,
  type ExecutionIdempotencyRecord,
  type ExecutionMode,
  type ExecutionQuotaRules,
  type ExecutionSlotLeaseBinding,
} from '../execution/idempotencyEngine.js';
import { decideSideEffect } from '../sandbox/executionGuard.js';

export type VideoPlatform = 'youtube' | 'tiktok';
const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.avi', '.webm', '.mkv']);

export class SocialApiError extends Error {
  kind: 'auth' | 'rate' | 'other';
  constructor(message: string, kind: 'auth' | 'rate' | 'other' = 'other') {
    super(message);
    this.kind = kind;
  }
}

interface OAuthCreds {
  client_id: string;
  client_secret: string;
  refresh_token: string;
  access_token?: string;
  expires_at?: number; // ms
  open_id?: string;
}

// ---------------------------------------------------------------- tiện ích chung
async function httpJson<T>(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<{ status: number; json: T; headers: Headers }> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(init.timeoutMs ?? 120_000) });
  } catch (err) {
    throw new SocialApiError(
      `Không kết nối được tới máy chủ ${new URL(url).hostname} (${err instanceof Error ? err.message : 'lỗi mạng'}).`
    );
  }
  const text = await res.text();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let json: any = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text.slice(0, 300) };
  }
  return { status: res.status, json: json as T, headers: res.headers };
}

function readCreds(acc: SocialAccount): OAuthCreds {
  const raw = decryptSessionData(acc.encrypted_credentials);
  if (!raw) throw new SocialApiError('Kênh chưa kết nối. Bấm "Kết nối" để đăng nhập.', 'auth');
  try {
    const outer = JSON.parse(raw) as { token?: string };
    const creds = JSON.parse(outer.token || '') as OAuthCreds;
    if (!creds.refresh_token || !creds.client_id) throw new Error('thiếu');
    return creds;
  } catch {
    throw new SocialApiError('Mã kết nối không hợp lệ. Bấm "Kết nối lại".', 'auth');
  }
}

async function saveCreds(acc: SocialAccount, creds: OAuthCreds): Promise<void> {
  await socialRepo.updateAccount(acc.id, { access_token: JSON.stringify(creds) });
}

function pickVideo(post: SocialPost): string {
  const media = (post.media_urls || []).map((m) => ({ ref: m, ...resolveMedia(m) }));
  const v = media.find((m) => VIDEO_EXT.has(path.extname(m.ref.split('?')[0]).toLowerCase()));
  if (!v) throw new SocialApiError('Bài chưa có video. YouTube và TikTok chỉ đăng được video, hãy đính kèm tệp .mp4.');
  if (!v.file) throw new SocialApiError(`Không tìm thấy tệp video trên máy chủ: ${v.ref}. Hãy tải video lên trong bài đăng.`);
  return v.file;
}

function fileStream(file: string, start?: number, end?: number): ReadableStream {
  return Readable.toWeb(fs.createReadStream(file, start === undefined ? undefined : { start, end })) as ReadableStream;
}

// ---------------------------------------------------------------- OAuth (đăng nhập)
const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const YT = 'https://www.googleapis.com/youtube/v3';
const YT_UPLOAD = 'https://www.googleapis.com/upload/youtube/v3/videos';
const YT_SCOPES = ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly'];

const TT_AUTH = 'https://www.tiktok.com/v2/auth/authorize/';
const TT = 'https://open.tiktokapis.com/v2';
const TT_SCOPES = ['user.info.basic', 'user.info.profile', 'user.info.stats', 'video.publish', 'video.list'];

interface PendingAuth {
  platform: VideoPlatform;
  client_id: string;
  client_secret: string;
  redirect_uri: string;
  origin: string;
  daily_post_limit?: number;
  created: number;
}
const pending = new Map<string, PendingAuth>();

export function redirectUriFor(origin: string, platform: VideoPlatform): string {
  return `${origin.replace(/\/$/, '')}/api/social-oauth/${platform}/callback`;
}

/** Tìm Client ID/Secret đã dùng lần trước (để kết nối thêm kênh không phải nhập lại). */
export async function findSavedClient(platform: VideoPlatform): Promise<{ client_id: string; client_secret: string } | null> {
  const accounts = await socialRepo.listAccounts(platform);
  for (const a of accounts) {
    try {
      const c = readCreds(a);
      if (c.client_id && c.client_secret) return { client_id: c.client_id, client_secret: c.client_secret };
    } catch {
      // bỏ qua
    }
  }
  return null;
}

export function startOAuth(p: Omit<PendingAuth, 'created' | 'redirect_uri'>): { url: string; redirect_uri: string } {
  const now = Date.now();
  for (const [k, v] of pending) if (now - v.created > 20 * 60_000) pending.delete(k);
  const state = crypto.randomBytes(24).toString('hex');
  const redirect_uri = redirectUriFor(p.origin, p.platform);
  pending.set(state, { ...p, redirect_uri, created: now });
  if (p.platform === 'youtube') {
    const q = new URLSearchParams({
      client_id: p.client_id,
      redirect_uri,
      response_type: 'code',
      scope: YT_SCOPES.join(' '),
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      state,
    });
    return { url: `${GOOGLE_AUTH}?${q}`, redirect_uri };
  }
  const q = new URLSearchParams({
    client_key: p.client_id,
    redirect_uri,
    response_type: 'code',
    scope: TT_SCOPES.join(','),
    state,
  });
  return { url: `${TT_AUTH}?${q}`, redirect_uri };
}

/** Xử lý Google/TikTok gọi về sau khi đăng nhập. Trả về đường dẫn quay lại giao diện. */
export async function finishOAuth(platform: VideoPlatform, query: Record<string, unknown>): Promise<string> {
  const state = String(query.state || '');
  const p = pending.get(state);
  if (!p || p.platform !== platform) {
    return `/social/${platform}?connect_error=${encodeURIComponent('Phiên kết nối đã hết hạn, hãy bấm Kết nối lại.')}`;
  }
  pending.delete(state);
  const back = (q: string) => `${p.origin.replace(/\/$/, '')}/social/${platform}?${q}`;
  if (query.error) {
    const desc = String(query.error_description || query.error);
    return back(`connect_error=${encodeURIComponent(`Bạn đã hủy hoặc bị từ chối: ${desc}`)}`);
  }
  try {
    const code = String(query.code || '');
    if (!code) throw new SocialApiError('Không nhận được mã đăng nhập.');
    const names = platform === 'youtube' ? await connectYouTube(p, code) : await connectTikTok(p, code);
    return back(`connected=${encodeURIComponent(names.join(', '))}`);
  } catch (err) {
    logWarn(`Kết nối ${platform} thất bại`, { err: String(err) });
    return back(`connect_error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`);
  }
}

async function upsertChannel(
  platform: VideoPlatform,
  info: { id: string; name: string; handle: string; url: string; avatar: string | null; followers: number },
  creds: OAuthCreds,
  daily_post_limit?: number
): Promise<void> {
  const existing = await socialRepo.listAccounts(platform);
  const found = existing.find((a) => a.platform_account_id === info.id);
  const fields = {
    name: info.name,
    handle: info.handle,
    profile_url: info.url,
    platform_account_id: info.id,
    followers_count: info.followers,
    avatar: info.avatar,
    status: 'active' as const,
    connection_mode: 'api_token' as const,
    enabled: true,
    access_token: JSON.stringify(creds),
    ...(daily_post_limit ? { daily_post_limit } : {}),
  };
  if (found) {
    await socialRepo.updateAccount(found.id, fields);
  } else {
    const created = await socialRepo.createAccount({
      platform,
      account_type: 'channel',
      name: info.name,
      platform_account_id: info.id,
      access_token: JSON.stringify(creds),
      connection_mode: 'api_token',
      daily_post_limit: daily_post_limit ?? (platform === 'youtube' ? 5 : 3),
    });
    await socialRepo.updateAccount(created.id, fields);
  }
  broadcastRealtime('social_accounts', 'UPDATE');
}

// ---------------------------------------------------------------- YouTube
function ytError(status: number, json: any): SocialApiError {
  const reason = json?.error?.errors?.[0]?.reason || json?.error || '';
  const msg = json?.error?.message || json?.error_description || `HTTP ${status}`;
  if (status === 401 || reason === 'invalid_grant' || reason === 'authError')
    return new SocialApiError('Quyền đăng nhập YouTube đã hết hạn hoặc bị thu hồi. Bấm "Kết nối lại".', 'auth');
  if (reason === 'quotaExceeded' || reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded')
    return new SocialApiError('YouTube giới hạn số lần tải lên trong ngày (hạn mức API). Hệ thống sẽ thử lại sau.', 'rate');
  if (reason === 'uploadLimitExceeded')
    return new SocialApiError('Kênh đã đạt giới hạn số video tải lên trong ngày của YouTube. Hệ thống sẽ thử lại sau.', 'rate');
  if (reason === 'youtubeSignupRequired')
    return new SocialApiError('Tài khoản Google này chưa có kênh YouTube. Hãy tạo kênh rồi kết nối lại.', 'auth');
  return new SocialApiError(`YouTube báo lỗi: ${msg}`);
}

async function googleToken(body: Record<string, string>): Promise<any> {
  const r = await httpJson<any>(GOOGLE_TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
  });
  if (r.status >= 400 || r.json.error) {
    if (r.json.error === 'invalid_client') throw new SocialApiError('Client ID hoặc Client Secret không đúng.', 'auth');
    if (r.json.error === 'redirect_uri_mismatch')
      throw new SocialApiError('Địa chỉ chuyển hướng chưa khai báo trong Google Cloud (Authorized redirect URIs).', 'auth');
    throw ytError(r.status, r.json);
  }
  return r.json;
}

async function connectYouTube(p: PendingAuth, code: string): Promise<string[]> {
  const tok = await googleToken({
    code,
    client_id: p.client_id,
    client_secret: p.client_secret,
    redirect_uri: p.redirect_uri,
    grant_type: 'authorization_code',
  });
  if (!tok.refresh_token) throw new SocialApiError('Google không trả mã làm mới. Hãy gỡ quyền ứng dụng ở myaccount.google.com/permissions rồi kết nối lại.');
  const creds: OAuthCreds = {
    client_id: p.client_id,
    client_secret: p.client_secret,
    refresh_token: tok.refresh_token,
    access_token: tok.access_token,
    expires_at: Date.now() + (Number(tok.expires_in) || 3600) * 1000,
  };
  const r = await httpJson<any>(`${YT}/channels?part=snippet,statistics&mine=true`, {
    headers: { authorization: `Bearer ${creds.access_token}` },
  });
  if (r.status >= 400) throw ytError(r.status, r.json);
  const items: any[] = r.json.items || [];
  if (items.length === 0) throw new SocialApiError('Tài khoản Google này chưa có kênh YouTube. Hãy tạo kênh rồi kết nối lại.');
  for (const ch of items) {
    await upsertChannel(
      'youtube',
      {
        id: ch.id,
        name: ch.snippet?.title || 'Kênh YouTube',
        handle: ch.snippet?.customUrl || '',
        url: ch.snippet?.customUrl ? `https://www.youtube.com/${ch.snippet.customUrl}` : `https://www.youtube.com/channel/${ch.id}`,
        avatar: ch.snippet?.thumbnails?.default?.url || null,
        followers: Number(ch.statistics?.subscriberCount) || 0,
      },
      creds,
      p.daily_post_limit
    );
  }
  return items.map((c) => c.snippet?.title || c.id);
}

async function ytAccessToken(acc: SocialAccount): Promise<string> {
  const creds = readCreds(acc);
  if (creds.access_token && (creds.expires_at || 0) > Date.now() + 60_000) return creds.access_token;
  const tok = await googleToken({
    client_id: creds.client_id,
    client_secret: creds.client_secret,
    refresh_token: creds.refresh_token,
    grant_type: 'refresh_token',
  });
  creds.access_token = tok.access_token;
  creds.expires_at = Date.now() + (Number(tok.expires_in) || 3600) * 1000;
  if (tok.refresh_token) creds.refresh_token = tok.refresh_token;
  await saveCreds(acc, creds);
  return creds.access_token as string;
}

async function enforceVideoPublishPolicy(
  platform: VideoPlatform,
  acc: SocialAccount,
  post: SocialPost,
  policyContext?: {
    subject?: ServerVerifiedSubject | null;
    approvalStatus?: 'none' | 'pending' | 'approved' | 'rejected' | 'changes_requested';
    approvalId?: string | null;
    approvedRecordOverride?: StoredApprovalRecord | null;
    enforceVersionBinding?: boolean;
  },
): Promise<{ simulated: PublishResult | null; executedDigest: string; currentSnapshot: ApprovalExecutionSnapshot }> {
  const emergencyRes = await readEmergencyStopState();
  const ownerCompanyId = String(acc.company_id || '').trim();
  const channelTargetId = String(acc.platform_account_id || acc.id || '').trim();
  if (!acc.id || !ownerCompanyId || !channelTargetId) {
    throw new SocialApiError(
      `Chặn đăng ${platform} theo chính sách Backend (ACCOUNT_OUT_OF_SCOPE): Kênh chưa xác minh được doanh nghiệp hoặc mã kênh.`,
    );
  }
  if (acc.enabled === false) {
    throw new SocialApiError(
      `Chặn đăng ${platform} theo chính sách Backend (PERMISSION_REVOKED): Kênh đang bị tắt/thu hồi quyền đăng.`,
    );
  }

  const subject: ServerVerifiedSubject | null = policyContext?.subject ?? null;
  const action = platform === 'youtube' ? 'youtube.upload_video' : 'tiktok.upload_video';

  // F01 + F05 + R01: Use shared canonical builder (matches SocialRouter parent/child payloads 100%)
  const currentSnapshot = buildVideoPostExecutionSnapshot({
    platform,
    accountId: acc.id,
    channelId: channelTargetId,
    post,
  });

  const leakCheck = detectInternalInstructionsInSnapshot(currentSnapshot);
  if (!leakCheck.clean) {
    throw new SocialApiError(
      `Chặn đăng ${platform} (INTERNAL_INSTRUCTIONS_LEAKED): Nội dung video chứa chỉ dẫn nội bộ (${leakCheck.matchedSignals.join(', ')}).`,
    );
  }

  let resolvedApprovedRecord: StoredApprovalRecord | null = null;
  try {
    resolvedApprovedRecord = await resolveStoredApprovalRecord(
      policyContext?.approvalId ?? post.approval_id ?? null,
      policyContext?.approvedRecordOverride,
    );
  } catch (dbErr) {
    throw new SocialApiError(
      `Chặn đăng ${platform} (POLICY_LOOKUP_ERROR): Không đọc được bản ghi phê duyệt từ cơ sở dữ liệu (${dbErr instanceof Error ? dbErr.message : String(dbErr)}).`,
    );
  }

  const policy = evaluateExecutionPolicy({
    entryPoint: 'scheduler',
    action,
    subject,
    resource: {
      companyId: config.defaultCompanyId,
      resourceOwnerCompanyId: ownerCompanyId,
      taskId: post.source_task_id,
      senderAccountId: acc.id,
      targetId: channelTargetId,
      serverAutonomy: 'red',
    },
    approval: {
      requiresApproval: true,
      approvalStatus: policyContext?.approvalStatus ?? 'none',
      approvalId: policyContext?.approvalId ?? post.approval_id ?? null,
      currentSnapshot,
      approvedRecordOverride: resolvedApprovedRecord,
      expectedEntityType: 'social_post',
      expectedEntityId: post.id,
    },
    emergencyStopState: emergencyRes.state,
  });
  if (policy.decision !== 'ALLOW') {
    throw new SocialApiError(`Chặn đăng ${platform} theo chính sách Backend (${policy.reason_code}): ${policy.message}`);
  }
  const guard = decideSideEffect({
    channel: platform,
    action: 'upload_video',
    taskId: post.source_task_id,
    targetId: channelTargetId,
    hasSimulatedAdapter: true,
  });
  if (guard.decision === 'BLOCKED') {
    throw new SocialApiError(`Chặn đăng ${platform} theo chính sách môi trường (${guard.reason}).`);
  }
  const executedDigest = computeExecutionSnapshotDigest(currentSnapshot);
  if (guard.decision === 'SIMULATED') {
    return {
      executedDigest,
      currentSnapshot,
      simulated: {
        done: true,
        external_id: `sim_${platform}_${guard.trace_id}`,
        url: '',
        note: `MÔ PHỎNG (${guard.trace_id}) — Không tải video thật lên ${platform}.`,
        executed_digest: executedDigest,
      },
    };
  }
  // R05: Verify exact local video file bytes match the approved snapshot before real upload
  const realVideoPath = pickVideo(post);
  const vidCheck = verifyLocalFilesMatchSnapshot(currentSnapshot, [realVideoPath]);
  if (!vidCheck.ok) {
    throw new SocialApiError(`Chặn đăng ${platform} (APPROVAL_VERSION_MISMATCH): ${vidCheck.reason}`);
  }
  return { simulated: null, executedDigest, currentSnapshot };
}

async function reverifyVideoLiveBeforeSend(params: {
  platform: 'youtube' | 'tiktok';
  companyId: string;
  acc: SocialAccount;
  post: SocialPost;
  currentSnapshot: ApprovalExecutionSnapshot;
  executedDigest: string;
  approvalId?: string | null;
  hasApprovedOverride?: boolean;
  callerQuota?: ExecutionQuotaRules;
  slotRecord?: ExecutionIdempotencyRecord;
  slotAuth?: ExecutionSlotLeaseBinding;
  onLiveAccount?: (liveAcc: SocialAccount) => void;
}): Promise<{ ok: true } | { ok: false; code: string; message: string; statusCode?: number }> {
  const isTestEnv = Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test';
  let liveAcc = params.acc;
  if (!isTestEnv || isUuidString(params.acc.id)) {
    liveAcc = await socialRepo.getAccount(params.acc.id);
  }
  if (!liveAcc || liveAcc.enabled === false || liveAcc.status === 'restricted' || liveAcc.connection_status === 'PAUSED') {
    return {
      ok: false,
      code: 'ACCOUNT_PAUSED',
      message: `Tài khoản ${params.platform} đang tạm dừng hoặc bị tắt ngay trước lúc tải video.`,
      statusCode: 409,
    };
  }
  // H06 + J02/J03: Lease-fenced live quota & cooldown admission recheck!
  const liveLimit = typeof liveAcc.daily_post_limit === 'number' ? liveAcc.daily_post_limit : undefined;
  const liveQuota = mergeStrictQuotaRules(
    liveLimit !== undefined ? { accountDailyLimit: liveLimit } : undefined,
    params.callerQuota,
  );
  const qCheck = await recheckLiveQuotaLimits({
    companyId: params.companyId,
    channel: params.platform,
    senderAccountId: liveAcc.id,
    executionMode: params.slotAuth?.executionMode ?? (params.slotRecord?.execution_mode === 'simulated' ? 'simulated' : 'real'),
    liveQuota,
    idempotencyId: params.slotAuth?.idempotencyId ?? params.slotRecord?.id,
    idempotencyKey: params.slotAuth?.idempotencyKey ?? params.slotRecord?.idempotency_key,
    attemptNo: params.slotAuth?.attemptNo ?? params.slotRecord?.attempt_no,
    executionGeneration: params.slotAuth?.executionGeneration ?? params.slotRecord?.execution_generation,
    executionToken: params.slotAuth?.executionToken,
    workerId: params.slotAuth?.workerId ?? params.slotRecord?.worker_id,
    startedAtIso: params.slotAuth?.startedAtIso ?? (params.slotRecord?.started_at || undefined),
    dayWindowOverride: params.slotAuth?.quotaWindowKey ?? (params.slotRecord?.quota_window_key || undefined),
    nowMs: params.callerQuota?.nowMs,
  });
  if (!qCheck.ok) return qCheck;
  params.onLiveAccount?.(liveAcc);
  if (!isTestEnv || isUuidString(params.post.id)) {
    const livePost = await socialRepo.getPost(params.post.id);
    const liveSnap = buildVideoPostExecutionSnapshot({
      platform: params.platform,
      accountId: liveAcc.id,
      channelId: String(liveAcc.platform_account_id || liveAcc.id),
      post: livePost,
    });
    if (computeExecutionSnapshotDigest(liveSnap) !== params.executedDigest) {
      return {
        ok: false,
        code: 'APPROVAL_VERSION_MISMATCH',
        message: `Bài đăng ${params.platform} đã bị thay đổi sau khi giữ slot — chặn tải lên.`,
        statusCode: 403,
      };
    }
  }
  // G04: Reuse canonical Parent/Child approval verifier (supports standalone AND multi-platform social batch!)
  if (params.approvalId && !params.hasApprovedOverride) {
    const liveAppr = await resolveStoredApprovalRecord(params.approvalId);
    const bind = verifyExecutionApprovalBinding({
      approvalId: params.approvalId,
      companyId: params.companyId,
      currentSnapshot: params.currentSnapshot,
      approvedRecordOverride: liveAppr,
      expectedEntityType: 'social_post',
      expectedEntityId: params.post.id,
    });
    if (!bind.ok) {
      return {
        ok: false,
        code: bind.reason_code,
        message: `Phê duyệt ${params.platform} không còn hợp lệ ngay trước lúc tải lên (${bind.reason_code}): ${bind.message}`,
        statusCode: 403,
      };
    }
  }
  return { ok: true };
}

export async function publishYouTube(
  acc: SocialAccount,
  post: SocialPost,
  policyContext?: {
    subject?: ServerVerifiedSubject | null;
    approvalStatus?: 'none' | 'approved';
    approvalId?: string | null;
    approvedRecordOverride?: StoredApprovalRecord | null;
    executionControl?: {
      businessRunKey?: string;
      workerId?: string;
      leaseTtlMs?: number;
      quota?: ExecutionQuotaRules;
      retryGrantId?: string;
      retryGrantToken?: string;
      allowAuthorizedRetry?: boolean;
      expectedIdempotencyId?: string;
      expectedIdempotencyKey?: string;
      expectedSourceAttemptNo?: number;
      executionModeOverride?: ExecutionMode;
      uploadOverride?: () => Promise<PublishResult>;
    };
  },
): Promise<PublishResult> {
  const gate = await enforceVideoPublishPolicy('youtube', acc, post, policyContext);
  const execCtrl = policyContext?.executionControl;
  if (gate.simulated && !execCtrl?.uploadOverride && !execCtrl?.retryGrantId) return gate.simulated;
  const executedDigest = gate.executedDigest;
  const derivedAccountLimit =
    typeof acc.daily_post_limit === 'number' && Number.isFinite(acc.daily_post_limit)
      ? acc.daily_post_limit
      : undefined;
  const effectiveQuota = mergeStrictQuotaRules(
    derivedAccountLimit !== undefined ? { accountDailyLimit: derivedAccountLimit } : undefined,
    execCtrl?.quota,
  );
  const effectiveApprovalId = policyContext?.approvalId ?? post.approval_id ?? null;

  const ownerCompanyId = acc.company_id || config.defaultCompanyId;
  let liveAccForYt = acc;

  return runControlledExternalExecution<PublishResult>({
    companyId: ownerCompanyId,
    action: 'youtube.upload_video',
    channel: 'youtube',
    senderAccountId: acc.id,
    targetId: String(acc.platform_account_id || acc.id),
    taskId: post.source_task_id ?? null,
    approvalId: effectiveApprovalId,
    approvalDigest: executedDigest,
    entityType: 'social_post',
    entityId: post.id,
    businessRunKey: execCtrl?.businessRunKey || `social_post:youtube:${post.id}`,
    workerId: execCtrl?.workerId || 'youtube-publisher',
    leaseTtlMs: execCtrl?.leaseTtlMs,
    quota: effectiveQuota,
    retryGrantId: execCtrl?.retryGrantId,
    retryGrantToken: execCtrl?.retryGrantToken,
    allowAuthorizedRetry: execCtrl?.allowAuthorizedRetry,
    expectedIdempotencyId: execCtrl?.expectedIdempotencyId,
    expectedIdempotencyKey: execCtrl?.expectedIdempotencyKey,
    expectedSourceAttemptNo: execCtrl?.expectedSourceAttemptNo,
    executionModeOverride:
      execCtrl?.executionModeOverride ?? (gate.simulated && !execCtrl?.uploadOverride ? 'simulated' : undefined),
    reverifyBeforeSend: (slotRec, slotAuth) =>
      reverifyVideoLiveBeforeSend({
        platform: 'youtube',
        companyId: ownerCompanyId,
        acc,
        post,
        currentSnapshot: gate.currentSnapshot,
        executedDigest,
        approvalId: effectiveApprovalId,
        hasApprovedOverride: Boolean(policyContext?.approvedRecordOverride),
        callerQuota: execCtrl?.quota,
        slotRecord: slotRec,
        slotAuth,
        onLiveAccount: (live) => {
          liveAccForYt = live;
        },
      }),
    fromCachedResult: (cached, rec) => ({
      done: cached.done !== false,
      external_id: String(cached.external_id || rec.external_id || ''),
      url: String(cached.url || rec.result_url || ''),
      note: String(cached.note || ''),
      executed_digest: String(cached.executed_digest || executedDigest),
    }),
    toSuccessMeta: (res) => ({
      externalId: res.external_id,
      resultUrl: res.url,
      payload: res as unknown as Record<string, unknown>,
    }),
    execute: async ({ markOutboundCrossed, verifyDispatchFence }) => {
      if (gate.simulated && !execCtrl?.uploadOverride) return gate.simulated;
      if (execCtrl?.uploadOverride) {
        const res = await execCtrl.uploadOverride();
        return { ...res, executed_digest: res.executed_digest || executedDigest };
      }
      const file = pickVideo(post);
      const token = await ytAccessToken(liveAccForYt);
      // H04: Full live final fence (approval/account/pause/quota/kill switch/emergency/lease) after async token refresh!
      await verifyDispatchFence();
      markOutboundCrossed();
      const size = fs.statSync(file).size;
      let description = buildMessage(post);
      const isShort = post.content_type === 'short' || post.content_type === 'reel';
      if (isShort && !/#shorts/i.test(description)) description += ' #Shorts';
      const tags = (post.hashtags || []).map((h) => h.replace(/^#/, '').trim()).filter(Boolean).slice(0, 30);
      const meta = {
        snippet: {
          title: (post.title || 'Video').slice(0, 100),
          description: description.slice(0, 4900),
          tags,
          categoryId: '22',
        },
        status: {
          privacyStatus: post.privacy || 'public',
          selfDeclaredMadeForKids: false,
        },
      };
      const init = await httpJson<any>(`${YT_UPLOAD}?uploadType=resumable&part=snippet,status`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json; charset=UTF-8',
          'x-upload-content-length': String(size),
          'x-upload-content-type': 'video/*',
        },
        body: JSON.stringify(meta),
      });
      if (init.status >= 400) throw ytError(init.status, init.json);
      const location = init.headers.get('location');
      if (!location) throw new SocialApiError('YouTube không trả địa chỉ tải lên.');
      // G04: Multi-stage fence right before PUT video bytes (stage 1 resumable init ALREADY crossed outbound boundary -> hold UNKNOWN if tripped!)
      await verifyDispatchFence({ priorOutboundStepSent: true });
      const up = await httpJson<any>(location, {
        method: 'PUT',
        headers: { 'content-type': 'video/*', 'content-length': String(size) },
        body: fileStream(file),
        // @ts-expect-error Node fetch cần duplex khi gửi stream
        duplex: 'half',
        timeoutMs: 60 * 60_000,
      });
      if (up.status >= 400) throw ytError(up.status, up.json);
      const id = up.json.id as string;
      const privacy = up.json.status?.privacyStatus;
      return {
        done: true,
        external_id: id,
        url: isShort ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}`,
        executed_digest: executedDigest,
        note:
          privacy === 'private' && post.privacy !== 'private'
            ? 'YouTube để video ở chế độ Riêng tư vì ứng dụng chưa được Google kiểm duyệt. Vào YouTube Studio đổi sang Công khai, hoặc gửi đơn kiểm duyệt ứng dụng.'
            : '',
      };
    },
  });
}

async function refreshYouTubeStats(acc: SocialAccount, posts: SocialPost[]): Promise<void> {
  const ids = posts.map((p) => p.external_id).filter(Boolean) as string[];
  if (ids.length === 0) return;
  const token = await ytAccessToken(acc);
  const r = await httpJson<any>(`${YT}/videos?part=statistics&id=${ids.slice(0, 50).join(',')}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (r.status >= 400) return;
  for (const it of r.json.items || []) {
    const post = posts.find((p) => p.external_id === it.id);
    if (!post) continue;
    await socialRepo.updatePost(post.id, {
      views_count: Number(it.statistics?.viewCount) || 0,
      likes_count: Number(it.statistics?.likeCount) || 0,
      comments_count: Number(it.statistics?.commentCount) || 0,
    });
  }
  // cập nhật số người đăng ký
  const ch = await httpJson<any>(`${YT}/channels?part=statistics&mine=true`, { headers: { authorization: `Bearer ${token}` } });
  const subs = Number(ch.json.items?.[0]?.statistics?.subscriberCount);
  if (subs) await socialRepo.updateAccount(acc.id, { followers_count: subs });
}

// ---------------------------------------------------------------- TikTok
function ttError(json: any, status = 200): SocialApiError {
  const code = String(json?.error?.code || json?.error || '');
  const msg = json?.error?.message || json?.error_description || `HTTP ${status}`;
  if (code === 'access_token_invalid' || code === 'invalid_grant' || code === 'scope_not_authorized' || status === 401)
    return new SocialApiError('Quyền đăng nhập TikTok đã hết hạn hoặc thiếu quyền. Bấm "Kết nối lại".', 'auth');
  if (code === 'rate_limit_exceeded' || code === 'spam_risk_too_many_posts' || code === 'spam_risk_too_many_pending_share')
    return new SocialApiError('TikTok giới hạn số bài đăng trong ngày. Hệ thống sẽ thử lại sau.', 'rate');
  if (code === 'unaudited_client_can_only_post_to_private_accounts')
    return new SocialApiError(
      'Ứng dụng TikTok chưa được kiểm duyệt: chỉ đăng được khi tài khoản TikTok đang để Riêng tư. Hãy chuyển tài khoản sang riêng tư hoặc gửi kiểm duyệt ứng dụng.'
    );
  if (code === 'invalid_client' || code === 'invalid_client_key') return new SocialApiError('Client Key hoặc Client Secret TikTok không đúng.', 'auth');
  return new SocialApiError(`TikTok báo lỗi: ${msg}${code ? ` (${code})` : ''}`);
}

async function ttToken(body: Record<string, string>): Promise<any> {
  const r = await httpJson<any>(`${TT}/oauth/token/`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
  });
  if (r.status >= 400 || r.json.error) throw ttError(r.json, r.status);
  return r.json;
}

async function ttApi(token: string, url: string, body?: unknown): Promise<any> {
  const r = await httpJson<any>(url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=UTF-8' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const code = r.json?.error?.code;
  if (r.status >= 400 || (code && code !== 'ok')) throw ttError(r.json, r.status);
  return r.json.data || {};
}

async function connectTikTok(p: PendingAuth, code: string): Promise<string[]> {
  const tok = await ttToken({
    client_key: p.client_id,
    client_secret: p.client_secret,
    code,
    grant_type: 'authorization_code',
    redirect_uri: p.redirect_uri,
  });
  const creds: OAuthCreds = {
    client_id: p.client_id,
    client_secret: p.client_secret,
    refresh_token: tok.refresh_token,
    access_token: tok.access_token,
    expires_at: Date.now() + (Number(tok.expires_in) || 86400) * 1000,
    open_id: tok.open_id,
  };
  const scopes = String(tok.scope || '');
  if (scopes && !scopes.includes('video.publish'))
    throw new SocialApiError('Chưa cấp quyền đăng video (video.publish). Hãy bật Content Posting API trong ứng dụng TikTok rồi kết nối lại.');
  const fields = ['open_id', 'avatar_url', 'display_name'];
  if (scopes.includes('user.info.profile')) fields.push('username', 'profile_deep_link');
  if (scopes.includes('user.info.stats')) fields.push('follower_count');
  let user: any = {};
  try {
    user = (await ttApi(creds.access_token as string, `${TT}/user/info/?fields=${fields.join(',')}`)).user || {};
  } catch {
    user = {};
  }
  const handle = user.username ? `@${user.username}` : '';
  await upsertChannel(
    'tiktok',
    {
      id: user.open_id || tok.open_id,
      name: user.display_name || handle || 'Tài khoản TikTok',
      handle,
      url: user.username ? `https://www.tiktok.com/@${user.username}` : user.profile_deep_link || '',
      avatar: user.avatar_url || null,
      followers: Number(user.follower_count) || 0,
    },
    creds,
    p.daily_post_limit
  );
  return [user.display_name || handle || 'TikTok'];
}

async function ttAccessToken(acc: SocialAccount): Promise<string> {
  const creds = readCreds(acc);
  if (creds.access_token && (creds.expires_at || 0) > Date.now() + 120_000) return creds.access_token;
  const tok = await ttToken({
    client_key: creds.client_id,
    client_secret: creds.client_secret,
    grant_type: 'refresh_token',
    refresh_token: creds.refresh_token,
  });
  creds.access_token = tok.access_token;
  creds.expires_at = Date.now() + (Number(tok.expires_in) || 86400) * 1000;
  if (tok.refresh_token) creds.refresh_token = tok.refresh_token;
  await saveCreds(acc, creds);
  return creds.access_token as string;
}

export async function publishTikTok(
  acc: SocialAccount,
  post: SocialPost,
  policyContext?: {
    subject?: ServerVerifiedSubject | null;
    approvalStatus?: 'none' | 'approved';
    approvalId?: string | null;
    approvedRecordOverride?: StoredApprovalRecord | null;
    executionControl?: {
      businessRunKey?: string;
      workerId?: string;
      leaseTtlMs?: number;
      quota?: ExecutionQuotaRules;
      retryGrantId?: string;
      retryGrantToken?: string;
      allowAuthorizedRetry?: boolean;
      expectedIdempotencyId?: string;
      expectedIdempotencyKey?: string;
      expectedSourceAttemptNo?: number;
      executionModeOverride?: ExecutionMode;
      uploadOverride?: () => Promise<PublishResult>;
    };
  },
): Promise<PublishResult> {
  const gate = await enforceVideoPublishPolicy('tiktok', acc, post, policyContext);
  const execCtrl = policyContext?.executionControl;
  if (gate.simulated && !execCtrl?.uploadOverride && !execCtrl?.retryGrantId) return gate.simulated;
  const executedDigest = gate.executedDigest;
  const derivedAccountLimit =
    typeof acc.daily_post_limit === 'number' && Number.isFinite(acc.daily_post_limit)
      ? acc.daily_post_limit
      : undefined;
  const effectiveQuota = mergeStrictQuotaRules(
    derivedAccountLimit !== undefined ? { accountDailyLimit: derivedAccountLimit } : undefined,
    execCtrl?.quota,
  );
  const effectiveApprovalId = policyContext?.approvalId ?? post.approval_id ?? null;

  const ownerCompanyId = acc.company_id || config.defaultCompanyId;
  let liveAccForTt = acc;

  return runControlledExternalExecution<PublishResult>({
    companyId: ownerCompanyId,
    action: 'tiktok.upload_video',
    channel: 'tiktok',
    senderAccountId: acc.id,
    targetId: String(acc.platform_account_id || acc.id),
    taskId: post.source_task_id ?? null,
    approvalId: effectiveApprovalId,
    approvalDigest: executedDigest,
    entityType: 'social_post',
    entityId: post.id,
    businessRunKey: execCtrl?.businessRunKey || `social_post:tiktok:${post.id}`,
    workerId: execCtrl?.workerId || 'tiktok-publisher',
    leaseTtlMs: execCtrl?.leaseTtlMs,
    quota: effectiveQuota,
    retryGrantId: execCtrl?.retryGrantId,
    retryGrantToken: execCtrl?.retryGrantToken,
    allowAuthorizedRetry: execCtrl?.allowAuthorizedRetry,
    expectedIdempotencyId: execCtrl?.expectedIdempotencyId,
    expectedIdempotencyKey: execCtrl?.expectedIdempotencyKey,
    expectedSourceAttemptNo: execCtrl?.expectedSourceAttemptNo,
    executionModeOverride:
      execCtrl?.executionModeOverride ?? (gate.simulated && !execCtrl?.uploadOverride ? 'simulated' : undefined),
    reverifyBeforeSend: (slotRec, slotAuth) =>
      reverifyVideoLiveBeforeSend({
        platform: 'tiktok',
        companyId: ownerCompanyId,
        acc,
        post,
        currentSnapshot: gate.currentSnapshot,
        executedDigest,
        approvalId: effectiveApprovalId,
        hasApprovedOverride: Boolean(policyContext?.approvedRecordOverride),
        callerQuota: execCtrl?.quota,
        slotRecord: slotRec,
        slotAuth,
        onLiveAccount: (live) => {
          liveAccForTt = live;
        },
      }),
    fromCachedResult: (cached, rec) => ({
      done: Boolean(cached.done),
      external_id: String(cached.external_id || rec.external_id || ''),
      url: String(cached.url || rec.result_url || ''),
      note: String(cached.note || ''),
      executed_digest: String(cached.executed_digest || executedDigest),
    }),
    toSuccessMeta: (res) => ({
      externalId: res.external_id,
      resultUrl: res.url,
      payload: res as unknown as Record<string, unknown>,
    }),
    execute: async ({ markOutboundCrossed, verifyDispatchFence }) => {
      if (gate.simulated && !execCtrl?.uploadOverride) return gate.simulated;
      if (execCtrl?.uploadOverride) {
        const res = await execCtrl.uploadOverride();
        return { ...res, executed_digest: res.executed_digest || executedDigest };
      }
      const file = pickVideo(post);
      const token = await ttAccessToken(liveAccForTt);
      const creator = await ttApi(token, `${TT}/post/publish/creator_info/query/`, {});
      // H04: Full live final fence (approval/account/pause/quota/kill switch/emergency/lease) right before publish init!
      await verifyDispatchFence();
      markOutboundCrossed();
      const options: string[] = creator.privacy_level_options || [];
      const want =
        post.privacy === 'private' ? 'SELF_ONLY' : post.privacy === 'unlisted' ? 'MUTUAL_FOLLOW_FRIENDS' : 'PUBLIC_TO_EVERYONE';
      const privacy = options.includes(want) ? want : options.includes('SELF_ONLY') ? 'SELF_ONLY' : options[0] || 'SELF_ONLY';

      const size = fs.statSync(file).size;
      const MB = 1024 * 1024;
      let chunk = size;
      let count = 1;
      if (size > 64 * MB) {
        chunk = 10 * MB;
        count = Math.floor(size / chunk);
      }
      const init = await ttApi(token, `${TT}/post/publish/video/init/`, {
        post_info: {
          title: buildMessage(post).slice(0, 2200),
          privacy_level: privacy,
          disable_comment: Boolean(creator.comment_disabled),
          disable_duet: Boolean(creator.duet_disabled),
          disable_stitch: Boolean(creator.stitch_disabled),
        },
        source_info: { source: 'FILE_UPLOAD', video_size: size, chunk_size: chunk, total_chunk_count: count },
      });
      const uploadUrl: string = init.upload_url;
      const publishId: string = init.publish_id;
      if (!uploadUrl || !publishId) throw new SocialApiError('TikTok không trả địa chỉ tải lên.');
      const ext = path.extname(file).toLowerCase();
      const mime = ext === '.mov' ? 'video/quicktime' : ext === '.webm' ? 'video/webm' : 'video/mp4';
      for (let i = 0; i < count; i++) {
        // G04: Multi-stage fence before EVERY chunk PUT (init already created publish_id on TikTok -> hold UNKNOWN if tripped!)
        await verifyDispatchFence({ priorOutboundStepSent: true });
        const start = i * chunk;
        const end = i === count - 1 ? size - 1 : start + chunk - 1;
        const r = await httpJson<any>(uploadUrl, {
          method: 'PUT',
          headers: {
            'content-type': mime,
            'content-length': String(end - start + 1),
            'content-range': `bytes ${start}-${end}/${size}`,
          },
          body: fileStream(file, start, end),
          // @ts-expect-error Node fetch cần duplex khi gửi stream
          duplex: 'half',
          timeoutMs: 30 * 60_000,
        });
        if (r.status >= 400) throw new SocialApiError(`TikTok từ chối tệp video (HTTP ${r.status}).`);
      }
      return {
        done: false,
        external_id: `tt:${publishId}`,
        url: '',
        executed_digest: executedDigest,
        note:
          privacy !== want
            ? 'Ứng dụng TikTok chưa được kiểm duyệt nên bài đăng ở chế độ Chỉ mình tôi. Vào TikTok đổi sang Công khai, hoặc gửi kiểm duyệt ứng dụng.'
            : '',
      };
    },
  });
}

/** Kiểm tra bài TikTok đang xử lý. */
async function checkTikTokStatus(acc: SocialAccount, post: SocialPost): Promise<void> {
  const publishId = String(post.external_id || '').replace(/^tt:/, '');
  if (!publishId) return;
  const token = await ttAccessToken(acc);
  const d = await ttApi(token, `${TT}/post/publish/status/fetch/`, { publish_id: publishId });
  const status = String(d.status || '');
  if (status === 'PUBLISH_COMPLETE') {
    const vid = (d.publicaly_available_post_id || d.publicly_available_post_id || [])[0];
    const user = acc.handle?.replace(/^@/, '');
    await socialRepo.updatePost(post.id, {
      status: 'published',
      published_at: new Date().toISOString(),
      external_id: vid ? String(vid) : post.external_id,
      published_url: vid && user ? `https://www.tiktok.com/@${user}/video/${vid}` : acc.profile_url || '',
    });
  } else if (status === 'FAILED') {
    await socialRepo.updatePost(post.id, {
      status: 'failed',
      error_msg: `TikTok xử lý video thất bại: ${d.fail_reason || 'không rõ lý do'}`,
    });
  } else if (Date.now() - new Date(post.published_at || post.created_at).getTime() > 2 * 3600_000 && status !== 'SEND_TO_USER_INBOX') {
    // quá lâu vẫn chưa xong -> báo để người dùng kiểm tra
    await socialRepo.updatePost(post.id, {
      status: 'failed',
      error_msg: `TikTok xử lý quá lâu (trạng thái ${status || 'không rõ'}). Kiểm tra trên TikTok, nếu chưa có thì bấm Đăng lại.`,
    });
  }
  broadcastRealtime('social_posts', 'UPDATE', post.id);
}

async function refreshTikTokStats(acc: SocialAccount, posts: SocialPost[]): Promise<void> {
  const ids = posts.map((p) => p.external_id).filter((x) => x && !x.startsWith('tt:')) as string[];
  const token = await ttAccessToken(acc);
  if (ids.length > 0) {
    const d = await ttApi(token, `${TT}/video/query/?fields=id,view_count,like_count,comment_count,share_count`, {
      filters: { video_ids: ids.slice(0, 20) },
    }).catch(() => ({}) as any);
    for (const v of d.videos || []) {
      const post = posts.find((p) => p.external_id === String(v.id));
      if (!post) continue;
      await socialRepo.updatePost(post.id, {
        views_count: Number(v.view_count) || 0,
        likes_count: Number(v.like_count) || 0,
        comments_count: Number(v.comment_count) || 0,
        shares_count: Number(v.share_count) || 0,
      });
    }
  }
  const u = await ttApi(token, `${TT}/user/info/?fields=follower_count`).catch(() => ({}) as any);
  const f = Number(u.user?.follower_count);
  if (f) await socialRepo.updateAccount(acc.id, { followers_count: f });
}

// ---------------------------------------------------------------- bộ đăng chung
export interface PublishResult {
  done: boolean; // false = nền tảng còn xử lý (TikTok)
  external_id: string;
  url: string;
  note: string;
  executed_digest?: string;
}

function isAuto(acc: SocialAccount | undefined, platform: SocialPlatform): acc is SocialAccount {
  return Boolean(
    acc && acc.platform === platform && acc.connection_mode === 'api_token' && acc.encrypted_credentials && acc.enabled
  );
}

export async function publishDue(platform: VideoPlatform): Promise<void> {
  if (await isEmergencyStopActive()) return;
  const [posts, accounts] = await Promise.all([socialRepo.listPosts(platform), socialRepo.listAccounts(platform)]);
  const accMap = new Map(accounts.map((a) => [a.id, a]));
  const now = Date.now();
  const today = new Date(now + 7 * 3600_000).toISOString().slice(0, 10);

  // TikTok: kiểm tra bài đang xử lý
  if (platform === 'tiktok') {
    for (const p of posts.filter((x) => x.status === 'publishing' && String(x.external_id || '').startsWith('tt:'))) {
      const acc = p.account_id ? accMap.get(p.account_id) : undefined;
      if (!isAuto(acc, platform)) continue;
      await checkTikTokStatus(acc, p).catch((err) => logWarn('Kiểm tra bài TikTok lỗi', { err: String(err) }));
    }
  }

  const due = posts
    .filter((p) => p.status === 'scheduled' && (!p.scheduled_at || new Date(p.scheduled_at).getTime() <= now))
    .filter((p) => isAuto(p.account_id ? accMap.get(p.account_id) : undefined, platform))
    .sort((a, b) => new Date(a.scheduled_at || a.created_at).getTime() - new Date(b.scheduled_at || b.created_at).getTime());

  // Video nặng: mỗi lượt chỉ đăng 1 bài/nền tảng
  for (const post of due.slice(0, 1)) {
    const acc = accMap.get(post.account_id as string) as SocialAccount;
    const postedToday = acc.last_posted_date === today ? acc.posted_today : 0;
    if (postedToday >= acc.daily_post_limit) continue;
    await socialRepo.updatePost(post.id, { status: 'publishing', error_msg: '' });
    broadcastRealtime('social_posts', 'UPDATE', post.id);
    try {
      const videoPolicyCtx = {
        subject: buildScheduledDelegationSubject({
          serviceId: `${platform}_scheduler`,
          companyId: acc.company_id || config.defaultCompanyId,
          tool: platform,
          delegationRecordId: post.id,
          allowedSenderAccountIds: [acc.id],
          allowedTargetIds: [String(acc.platform_account_id || acc.id)],
          active: acc.enabled !== false,
        }),
        // F01: Never infer approved from post.status; rely strictly on stored version-bound approval snapshot
        approvalStatus: 'none' as const,
        approvalId: post.approval_id ?? null,
        executionControl: {
          businessRunKey: `social_post:${platform}:${post.id}`,
          workerId: `${platform}-scheduler`,
          quota: {
            accountDailyLimit: acc.daily_post_limit,
          },
        },
      };
      const out =
        platform === 'youtube'
          ? await publishYouTube(acc, post, videoPolicyCtx)
          : await publishTikTok(acc, post, videoPolicyCtx);
      await socialRepo.updatePost(post.id, {
        status: out.done ? 'published' : 'publishing',
        published_at: new Date().toISOString(),
        published_url: out.url,
        external_id: out.external_id,
        published_digest: out.executed_digest || '',
        published_approval_id: post.approval_id ?? null,
        published_attempt: (post.attempt_count || 0) + 1,
        published_account_id: acc.id,
        published_target_id: String(acc.platform_account_id || acc.id),
        error_msg: out.note,
      });
      await socialRepo.updateAccount(acc.id, { posted_today: postedToday + 1, last_posted_date: today, status: 'active' });
      logInfo(`Đã tải bài ${post.code} lên ${platform} (${acc.name})`, { url: out.url, id: out.external_id });
    } catch (err) {
      let msg = err instanceof Error ? err.message : String(err);
      const uncertainOutcome =
        msg.startsWith('Không kết nối được') ||
        /\b(timeout|timed out|ETIMEDOUT|ECONNRESET|AbortError|socket hang up)\b/i.test(msg);
      if (uncertainOutcome) {
        msg += ' Trạng thái đăng chưa xác minh — chuyển unknown_result để đối soát, không tự đăng lại.';
      }
      const kind = err instanceof SocialApiError ? err.kind : 'other';
      const nextStatus = uncertainOutcome ? 'unknown_result' : kind === 'rate' ? 'scheduled' : 'failed';
      await socialRepo.updatePost(post.id, {
        status: nextStatus,
        error_msg: msg,
        ...(nextStatus === 'scheduled' ? { scheduled_at: new Date(Date.now() + 60 * 60_000).toISOString() } : {}),
      });
      if (kind === 'auth') await socialRepo.updateAccount(acc.id, { status: 'needs_auth' }).catch(() => undefined);
      logWarn(`Đăng bài ${post.code} lên ${platform} (${acc.name}) thất bại`, { err: msg, nextStatus });
    }
    broadcastRealtime('social_posts', 'UPDATE', post.id);
    broadcastRealtime('social_accounts', 'UPDATE', acc.id);
  }
}

async function refreshStats(platform: VideoPlatform): Promise<void> {
  const [posts, accounts] = await Promise.all([socialRepo.listPosts(platform), socialRepo.listAccounts(platform)]);
  for (const acc of accounts) {
    if (!isAuto(acc, platform)) continue;
    const mine = posts.filter((p) => p.account_id === acc.id && p.status === 'published' && p.external_id).slice(0, 50);
    try {
      if (platform === 'youtube') await refreshYouTubeStats(acc, mine);
      else await refreshTikTokStats(acc, mine);
    } catch {
      // bỏ qua, thử lại lượt sau
    }
  }
  broadcastRealtime('social_posts', 'UPDATE');
}

let ticking = false;
let lastStatsAt = 0;

export function startVideoPublishers(): void {
  const tick = async () => {
    if (ticking) return;
    ticking = true;
    try {
      for (const p of ['youtube', 'tiktok'] as const) {
        await publishDue(p).catch((err) => logWarn(`Bộ tự đăng ${p} lỗi`, { err: String(err) }));
      }
      if (Date.now() - lastStatsAt > 60 * 60_000) {
        lastStatsAt = Date.now();
        for (const p of ['youtube', 'tiktok'] as const) await refreshStats(p);
      }
    } finally {
      ticking = false;
    }
  };
  setInterval(() => void tick(), 30_000);
  setTimeout(() => void tick(), 20_000);
  logInfo('Bộ tự đăng YouTube & TikTok đã chạy (30 giây/lần).');
}
