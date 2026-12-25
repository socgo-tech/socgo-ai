/**
 * SOCGO AI Facebook Marketing Manager V1.0 — Publishing Engine & Health Monitor
 * - Chính thức dùng Meta Graph API thông qua FacebookGraphClient (không hardcode version/Page ID).
 * - Khóa job nguyên tử (PostgreSQL atomic lock) tránh đăng trùng khi nhiều worker chạy.
 * - Không tự đăng bài khi chưa duyệt (require_approval=true) hoặc chưa bật auto_publish_enabled.
 * - Lỗi timeout/mạng -> chuyển trạng thái unknown_result (tuyệt đối không retry mù).
 * - Tôn trọng Dừng khẩn cấp (Emergency Stop), giới hạn ngày (mặc định 3 bài/ngày), tạm dừng worker.
 * - Kiểm tra sức khỏe kết nối (Connection Health Check) & cảnh báo hết hạn Token/Data Access.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { decryptSessionData } from '../zalo/crypto.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { broadcastRealtime } from '../utils/realtime.js';
import { repo } from '../db/index.js';
import { socialRepo } from './socialRepo.js';
import type { SocialAccount, SocialPost } from './types.js';
import { isEmergencyStopActive, readEmergencyStopState } from '../emergency/emergencyService.js';
import {
  DEFAULT_META_GRAPH_API_VERSION,
  FacebookGraphClient,
  FacebookGraphError,
  normalizeGraphApiVersion,
  redactToken,
} from './facebookGraphClient.js';
import { decideSideEffect } from '../sandbox/executionGuard.js';
import {
  buildDirectorSubject,
  buildScheduledDelegationSubject,
  evaluateExecutionPolicy,
  type PolicyEntryPoint,
  type ServerVerifiedSubject,
} from '../policy/policyEngine.js';
import {
  computeExecutionSnapshotDigest,
  detectInternalInstructionsInSnapshot,
  isUuidString,
  resolveStoredApprovalRecord,
  verifyExecutionApprovalBinding,
  verifyLocalFilesMatchSnapshot,
  type StoredApprovalRecord,
} from '../policy/approvalBinding.js';
import {
  mergeStrictQuotaRules,
  recheckLiveQuotaLimits,
  runControlledExternalExecution,
  type ExecutionMode,
  type ExecutionQuotaRules,
} from '../execution/idempotencyEngine.js';
import { buildFacebookPostExecutionSnapshot } from '../policy/executionSnapshotBuilders.js';
import type { AuthUser } from '../types.js';

const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.avi', '.webm']);

export class FacebookApiError extends Error {
  code?: number | string;
  subcode?: number | string;
  fbtraceId?: string;
  isTimeout?: boolean;
  isRateLimit?: boolean;
  constructor(
    message: string,
    opts?: number | { code?: number | string; subcode?: number | string; fbtraceId?: string; isTimeout?: boolean; isRateLimit?: boolean },
  ) {
    super(redactToken(message));
    if (typeof opts === 'number') {
      this.code = opts;
    } else if (opts) {
      this.code = opts.code;
      this.subcode = opts.subcode;
      this.fbtraceId = opts.fbtraceId;
      this.isTimeout = opts.isTimeout;
      this.isRateLimit = opts.isRateLimit;
    }
  }
}

let workerPaused = false;
let workerPauseReason = '';
let lastTickAt: string | null = null;
let lastHealthCheckAt: string | null = null;
let ticking = false;
let lastStatsAt = 0;
let lastHealthAt = 0;

export function pauseFacebookWorker(reason = 'Quản trị viên tạm dừng'): void {
  workerPaused = true;
  workerPauseReason = reason;
  logWarn('Facebook publishing worker paused', { reason });
}

export function resumeFacebookWorker(): void {
  workerPaused = false;
  workerPauseReason = '';
  logInfo('Facebook publishing worker resumed');
}

export function isFacebookWorkerPaused(): boolean {
  return workerPaused;
}

export function getFacebookWorkerStatus() {
  return {
    paused: workerPaused,
    pause_reason: workerPauseReason,
    ticking,
    last_tick_at: lastTickAt,
    last_health_check_at: lastHealthCheckAt,
    default_graph_api_version: DEFAULT_META_GRAPH_API_VERSION,
  };
}

export function getDecryptedPageCredentials(acc: SocialAccount): {
  token: string;
  appSecret: string;
} {
  const raw = decryptSessionData(acc.encrypted_credentials);
  if (!raw) {
    throw new FacebookApiError(
      'Page chưa có mã truy cập (Token). Bấm "Kết nối Facebook API" để cấu hình.',
      { code: 190 },
    );
  }
  try {
    const parsed = JSON.parse(raw) as { token?: string; app_secret?: string };
    if (parsed.token) {
      return {
        token: parsed.token,
        appSecret: String(parsed.app_secret || process.env.META_APP_SECRET || '').trim(),
      };
    }
  } catch {
    // ignore
  }
  throw new FacebookApiError('Mã truy cập Page bị hỏng. Hãy cập nhật Token mới.', { code: 190 });
}

export function getDecryptedPageToken(acc: SocialAccount): string {
  return getDecryptedPageCredentials(acc).token;
}

export interface FacebookPageInfo {
  id: string;
  name: string;
  access_token: string;
  avatar: string | null;
  followers: number;
  link: string;
}

/**
 * Legacy helper preserved for compatibility: resolves Page(s) from a Page or User token.
 * Uses configurable META_GRAPH_API_VERSION instead of hardcoded v21.0.
 */
export async function resolvePagesFromToken(
  token: string,
  graphApiVersion?: string,
): Promise<FacebookPageInfo[]> {
  const version = normalizeGraphApiVersion(graphApiVersion);
  const base = `https://graph.facebook.com/${version}`;
  const t = encodeURIComponent(token.trim());

  const fetchJson = async (url: string) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(25_000) });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok || data.error) {
      const e = (data.error || {}) as Record<string, unknown>;
      throw new FacebookApiError(String(e.message || `HTTP ${res.status}`), {
        code: e.code as number | undefined,
        subcode: e.error_subcode as number | undefined,
        fbtraceId: String(e.fbtrace_id || ''),
      });
    }
    return data;
  };

  const me = await fetchJson(`${base}/me?fields=id,name&access_token=${t}`);
  let accounts: Record<string, unknown> | null = null;
  try {
    accounts = await fetchJson(
      `${base}/me/accounts?fields=id,name,access_token,link,followers_count,fan_count,picture{url}&limit=100&access_token=${t}`,
    );
  } catch {
    accounts = null;
  }

  const list = Array.isArray(accounts?.data) ? (accounts.data as Array<Record<string, unknown>>) : [];
  if (list.length > 0) {
    return list
      .filter((p) => p?.access_token)
      .map((p) => {
        const pic = p.picture as { data?: { url?: string } } | undefined;
        return {
          id: String(p.id),
          name: String(p.name || 'Fanpage'),
          access_token: String(p.access_token),
          avatar: pic?.data?.url || null,
          followers: Number(p.followers_count ?? p.fan_count ?? 0) || 0,
          link: String(p.link || `https://facebook.com/${p.id}`),
        };
      });
  }

  const meId = String(me.id || '');
  const page = await fetchJson(
    `${base}/${encodeURIComponent(meId)}?fields=id,name,link,followers_count,fan_count,picture{url}&access_token=${t}`,
  ).catch(() => me);
  const pic = page.picture as { data?: { url?: string } } | undefined;
  return [
    {
      id: String(page.id || meId),
      name: String(page.name || me.name || 'Fanpage'),
      access_token: token.trim(),
      avatar: pic?.data?.url || null,
      followers: Number(page.followers_count ?? page.fan_count ?? 0) || 0,
      link: String(page.link || `https://facebook.com/${meId}`),
    },
  ];
}

/** Đổi đường dẫn media trong app -> tệp trên đĩa (hoặc giữ nguyên URL công khai). */
export function resolveMedia(ref: string): { file?: string; url?: string } {
  const r = String(ref || '').trim();
  if (/^https?:\/\//i.test(r)) return { url: r };
  const clean = r.split('?')[0];
  const candidates: string[] = [];
  const m1 = /^\/?api\/social-media\/(.+)$/.exec(clean);
  if (m1) candidates.push(path.join(config.uploadsDir, 'social', m1[1]));
  const m2 = /^\/?api\/zalo-media\/(.+)$/.exec(clean);
  if (m2) candidates.push(path.join(config.uploadsDir, 'zalo', m2[1]));
  const m3 = /^\/?(?:api\/)?uploads\/(.+)$/.exec(clean);
  if (m3) candidates.push(path.join(config.uploadsDir, m3[1]));
  candidates.push(path.resolve(config.repoRootDir, clean.replace(/^\/+/, '')));
  const roots = [path.resolve(config.uploadsDir), path.resolve(config.repoRootDir)];
  for (const c of candidates) {
    const abs = path.resolve(c);
    if (!roots.some((root) => abs.startsWith(root + path.sep))) continue;
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return { file: abs };
  }
  return {};
}

export function buildMessage(post: SocialPost): string {
  const tags = (post.hashtags || [])
    .map((h) => h.trim())
    .filter(Boolean)
    .map((h) => (h.startsWith('#') ? h : `#${h.replace(/\s+/g, '')}`));
  const caption = (post.caption || '').trim() || post.title;
  const missing = tags.filter((t) => !caption.includes(t));
  return missing.length ? `${caption}\n\n${missing.join(' ')}` : caption;
}

/**
 * Publish a single post to a connected Facebook Page via FacebookGraphClient.
 */
export async function publishToPage(
  acc: SocialAccount,
  post: SocialPost,
  clientOverride?: FacebookGraphClient,
  policyContext?: {
    entryPoint?: PolicyEntryPoint;
    subject?: ServerVerifiedSubject | null;
    approvalStatus?: 'none' | 'pending' | 'approved' | 'rejected' | 'changes_requested';
    approvalId?: string | null;
    approvedRecordOverride?: StoredApprovalRecord | null;
    enforceVersionBinding?: boolean;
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
      runMockAdapter?: boolean;
    };
  },
): Promise<{
  id: string;
  url: string;
  permalink_url: string;
  visibility_verified: boolean;
  executed_digest: string;
}> {
  // Step 06 & 07/48: Backend Policy Engine + Version-Bound Approval + Caption Leak Check BEFORE Meta Graph API
  const emergencyRes = await readEmergencyStopState();
  const ownerCompanyId = String(acc.company_id || '').trim();
  const pageTargetId = String(acc.platform_account_id || '').trim();
  if (!acc.id || !ownerCompanyId || !pageTargetId) {
    throw new FacebookApiError(
      'Chặn đăng Facebook theo chính sách Backend (ACCOUNT_OUT_OF_SCOPE): Fanpage chưa xác minh được doanh nghiệp hoặc Page ID.',
    );
  }
  if (acc.enabled === false) {
    throw new FacebookApiError(
      'Chặn đăng Facebook theo chính sách Backend (PERMISSION_REVOKED): Fanpage đang bị tắt/thu hồi quyền đăng.',
    );
  }
  if (acc.connection_status === 'PAUSED' || isFacebookWorkerPaused()) {
    throw new FacebookApiError(
      'Chặn đăng Facebook (CHANNEL_PAUSED): Kênh/Fanpage Facebook đang ở trạng thái tạm dừng.',
    );
  }

  const subject: ServerVerifiedSubject | null = policyContext?.subject ?? null;
  // F01 + F05 + R01: Use shared canonical builder (matches SocialRouter parent/child payloads 100%)
  const currentSnapshot = buildFacebookPostExecutionSnapshot({
    accountId: acc.id,
    pageId: pageTargetId,
    post,
  });

  const leakCheck = detectInternalInstructionsInSnapshot(currentSnapshot);
  if (!leakCheck.clean) {
    throw new FacebookApiError(
      `Chặn đăng Facebook (INTERNAL_INSTRUCTIONS_LEAKED): Nội dung chứa chỉ dẫn nội bộ (${leakCheck.matchedSignals.join(', ')}).`,
    );
  }

  let resolvedApprovedRecord: StoredApprovalRecord | null = null;
  try {
    resolvedApprovedRecord = await resolveStoredApprovalRecord(
      policyContext?.approvalId ?? post.approval_id ?? null,
      policyContext?.approvedRecordOverride,
    );
  } catch (dbErr) {
    throw new FacebookApiError(
      `Chặn đăng Facebook (POLICY_LOOKUP_ERROR): Không đọc được bản ghi phê duyệt từ cơ sở dữ liệu (${dbErr instanceof Error ? dbErr.message : String(dbErr)}).`,
    );
  }

  const policyCheck = evaluateExecutionPolicy({
    entryPoint: policyContext?.entryPoint ?? 'scheduler',
    action: 'facebook.publish_page',
    subject,
    resource: {
      companyId: config.defaultCompanyId,
      resourceOwnerCompanyId: ownerCompanyId,
      taskId: post.source_task_id,
      senderAccountId: acc.id,
      targetId: pageTargetId,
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
  if (policyCheck.decision === 'DENY') {
    throw new FacebookApiError(`Chặn đăng Facebook theo chính sách Backend (${policyCheck.reason_code}): ${policyCheck.message}`);
  }
  if (policyCheck.decision === 'REQUIRE_APPROVAL') {
    throw new FacebookApiError(`Bài đăng Facebook đang chờ phê duyệt (${policyCheck.reason_code}).`);
  }

  // Step 05/48: Final execution guard BEFORE calling Meta Graph API
  const guard = decideSideEffect({
    channel: 'facebook',
    action: 'publish_to_page',
    targetId: acc.platform_account_id || acc.id,
    taskId: post.source_task_id,
    hasSimulatedAdapter: true,
  });
  if (guard.decision === 'BLOCKED') {
    throw new FacebookApiError(`Chặn đăng Facebook theo chính sách môi trường (${guard.reason}).`);
  }
  const executedDigest = computeExecutionSnapshotDigest(currentSnapshot);
  const execCtrl = policyContext?.executionControl;
  if (guard.decision === 'SIMULATED' && !execCtrl?.runMockAdapter && !execCtrl?.retryGrantId) {
    return {
      id: `sim_fb_post_${guard.trace_id}`,
      url: '',
      permalink_url: '',
      visibility_verified: false,
      executed_digest: executedDigest,
    };
  }

  const derivedAccountLimit =
    typeof acc.daily_post_limit === 'number' && Number.isFinite(acc.daily_post_limit)
      ? acc.daily_post_limit
      : undefined;
  const effectiveQuota = mergeStrictQuotaRules(
    derivedAccountLimit !== undefined ? { accountDailyLimit: derivedAccountLimit } : undefined,
    execCtrl?.quota,
  );
  const isTestEnv = Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test';
  const effectiveExecMode: ExecutionMode | undefined =
    execCtrl?.executionModeOverride ??
    (guard.decision === 'SIMULATED' && !execCtrl?.runMockAdapter ? 'simulated' : undefined);
  const effectiveApprovalId = policyContext?.approvalId ?? post.approval_id ?? null;

  let liveAccountForSend = acc;

  return runControlledExternalExecution({
    companyId: ownerCompanyId,
    action: 'facebook.publish_page',
    channel: 'facebook',
    senderAccountId: acc.id,
    targetId: pageTargetId,
    taskId: post.source_task_id ?? null,
    approvalId: effectiveApprovalId,
    approvalDigest: executedDigest,
    entityType: 'social_post',
    entityId: post.id,
    businessRunKey: execCtrl?.businessRunKey || `social_post:facebook:${post.id}`,
    workerId: execCtrl?.workerId || 'facebook-publisher',
    leaseTtlMs: execCtrl?.leaseTtlMs,
    quota: effectiveQuota,
    retryGrantId: execCtrl?.retryGrantId,
    retryGrantToken: execCtrl?.retryGrantToken,
    allowAuthorizedRetry: execCtrl?.allowAuthorizedRetry,
    expectedIdempotencyId: execCtrl?.expectedIdempotencyId,
    expectedIdempotencyKey: execCtrl?.expectedIdempotencyKey,
    expectedSourceAttemptNo: execCtrl?.expectedSourceAttemptNo,
    executionModeOverride: effectiveExecMode,
    // B08.2 (F02): NEVER pass captured `emergencyRes.state` as override! Runner MUST read LIVE emergency state!
    reverifyBeforeSend: async (slotRec, slotAuth) => {
      if (isFacebookWorkerPaused()) {
        return {
          ok: false,
          code: 'CHANNEL_PAUSED',
          message: 'Facebook Publishing Worker đang tạm dừng ngay trước lúc đăng.',
          statusCode: 409,
        };
      }
      // Reload LIVE account & post from DB (always in prod; and in tests for UUID entities!)
      let liveAcc = acc;
      let livePost = post;
      if (!isTestEnv || isUuidString(acc.id)) {
        liveAcc = await socialRepo.getAccount(acc.id);
      }
      if (!liveAcc || liveAcc.enabled === false || liveAcc.connection_status === 'PAUSED' || liveAcc.status === 'restricted') {
        return {
          ok: false,
          code: 'ACCOUNT_PAUSED',
          message: 'Fanpage Facebook vừa chuyển sang trạng thái tạm dừng hoặc bị tắt ngay trước lúc đăng.',
          statusCode: 409,
        };
      }
      // H06 + J02/J03: Lease-fenced live quota & cooldown admission recheck!
      const livePostLimit = typeof liveAcc.daily_post_limit === 'number' ? liveAcc.daily_post_limit : undefined;
      const liveQuota = mergeStrictQuotaRules(
        livePostLimit !== undefined ? { accountDailyLimit: livePostLimit } : undefined,
        execCtrl?.quota,
      );
      const qCheck = await recheckLiveQuotaLimits({
        companyId: ownerCompanyId,
        channel: 'facebook',
        senderAccountId: liveAcc.id,
        executionMode: slotAuth?.executionMode ?? (slotRec?.execution_mode === 'simulated' ? 'simulated' : 'real'),
        liveQuota,
        idempotencyId: slotAuth?.idempotencyId ?? slotRec?.id,
        idempotencyKey: slotAuth?.idempotencyKey ?? slotRec?.idempotency_key,
        attemptNo: slotAuth?.attemptNo ?? slotRec?.attempt_no,
        executionGeneration: slotAuth?.executionGeneration ?? slotRec?.execution_generation,
        executionToken: slotAuth?.executionToken,
        workerId: slotAuth?.workerId ?? slotRec?.worker_id,
        startedAtIso: slotAuth?.startedAtIso ?? (slotRec?.started_at || undefined),
        dayWindowOverride: slotAuth?.quotaWindowKey ?? (slotRec?.quota_window_key || undefined),
        nowMs: execCtrl?.quota?.nowMs,
      });
      if (!qCheck.ok) return qCheck;
      liveAccountForSend = liveAcc;
      if (!isTestEnv || isUuidString(post.id)) {
        livePost = await socialRepo.getPost(post.id);
        const liveSnap = buildFacebookPostExecutionSnapshot({
          accountId: liveAcc.id,
          pageId: String(liveAcc.platform_account_id || liveAcc.id).trim(),
          post: livePost,
        });
        const liveDigest = computeExecutionSnapshotDigest(liveSnap);
        if (liveDigest !== executedDigest) {
          return {
            ok: false,
            code: 'APPROVAL_VERSION_MISMATCH',
            message: 'Nội dung/tệp bài đăng Facebook đã bị thay đổi sau khi giữ slot — chặn đăng (fail-closed).',
            statusCode: 403,
          };
        }
      }
      // G04: Reuse canonical Parent/Child approval verifier (supports standalone AND multi-platform social batch!)
      if (effectiveApprovalId && !policyContext?.approvedRecordOverride) {
        const liveAppr = await resolveStoredApprovalRecord(effectiveApprovalId);
        const bind = verifyExecutionApprovalBinding({
          approvalId: effectiveApprovalId,
          companyId: ownerCompanyId,
          currentSnapshot,
          approvedRecordOverride: liveAppr,
          expectedEntityType: 'social_post',
          expectedEntityId: post.id,
        });
        if (!bind.ok) {
          return {
            ok: false,
            code: bind.reason_code,
            message: `Phê duyệt bài đăng Facebook không còn hợp lệ ngay trước lúc đăng (${bind.reason_code}): ${bind.message}`,
            statusCode: 403,
          };
        }
      }
      return { ok: true };
    },
    fromCachedResult: (cached, rec) => ({
      id: String(cached.id || rec.external_id || ''),
      url: String(cached.url || cached.permalink_url || rec.result_url || ''),
      permalink_url: String(cached.permalink_url || cached.url || rec.result_url || ''),
      visibility_verified: Boolean(cached.visibility_verified),
      executed_digest: String(cached.executed_digest || executedDigest),
    }),
    toSuccessMeta: (res) => ({
      externalId: res.id,
      resultUrl: res.permalink_url || res.url,
      payload: res as unknown as Record<string, unknown>,
    }),
    execute: async () => {
      if (guard.decision === 'SIMULATED' && !execCtrl?.runMockAdapter) {
        return {
          id: `sim_fb_post_${guard.trace_id}`,
          url: '',
          permalink_url: '',
          visibility_verified: false,
          executed_digest: executedDigest,
        };
      }
      const token = clientOverride ? 'override_token' : getDecryptedPageToken(liveAccountForSend);
      const pageId = String(liveAccountForSend.platform_account_id || '').trim();
      if (!pageId) {
        throw new FacebookApiError('Page chưa có Page ID. Hãy cấu hình kết nối Facebook API.');
      }

      const version = normalizeGraphApiVersion(liveAccountForSend.graph_api_version);
      const client = clientOverride ?? new FacebookGraphClient({ graphApiVersion: version });
      const message = buildMessage(post);
      const localUploadDir = path.resolve(config.uploadsDir);

      const media = (post.media_urls || []).map((m) => ({ ref: m, ...resolveMedia(m) }));
      const missing = media.filter((m) => !m.file && !m.url);
      if (missing.length > 0) {
        throw new FacebookApiError(
          `Không tìm thấy tệp đính kèm: ${missing.map((m) => m.ref).join(', ')}`,
        );
      }
      // R05: Verify exact local files opened for upload match the approved snapshot SHA-256
      const localMediaFiles = media.map((m) => m.file).filter((f): f is string => Boolean(f));
      if (localMediaFiles.length > 0 && localMediaFiles.length === media.length) {
        const fileMatch = verifyLocalFilesMatchSnapshot(currentSnapshot, localMediaFiles);
        if (!fileMatch.ok) {
          throw new FacebookApiError(`Chặn đăng Facebook (APPROVAL_VERSION_MISMATCH): ${fileMatch.reason}`);
        }
      }

      const isVideo = (m: { ref: string }) =>
        VIDEO_EXT.has(path.extname(m.ref.split('?')[0]).toLowerCase());
      const videos = media.filter(isVideo);
      const images = media.filter((m) => !isVideo(m));

      const toClientMediaRef = (m: { ref: string; file?: string; url?: string }) => {
        if (m.url) return m.url;
        if (m.file) return m.file;
        return m.ref;
      };

      try {
        let result;
        if (videos.length > 0) {
          result = await client.publishVideo({
            pageId,
            accessToken: token,
            title: post.title?.slice(0, 250),
            description: message,
            mediaUrl: toClientMediaRef(videos[0]),
            localUploadDir,
            graphApiVersion: version,
          });
        } else if (images.length === 1) {
          result = await client.publishSinglePhoto({
            pageId,
            accessToken: token,
            message,
            mediaUrl: toClientMediaRef(images[0]),
            localUploadDir,
            graphApiVersion: version,
          });
        } else if (images.length > 1) {
          result = await client.publishMultiPhoto({
            pageId,
            accessToken: token,
            message,
            mediaUrls: images.map(toClientMediaRef),
            localUploadDir,
            graphApiVersion: version,
          });
        } else {
          result = await client.publishText({
            pageId,
            accessToken: token,
            message,
            graphApiVersion: version,
          });
        }

        return {
          id: result.external_id,
          url: result.permalink_url,
          permalink_url: result.permalink_url,
          visibility_verified: result.visibility_verified,
          executed_digest: executedDigest,
        };
      } catch (err) {
        if (err instanceof FacebookGraphError) {
          throw new FacebookApiError(err.message, {
            code: err.code,
            subcode: err.subcode,
            fbtraceId: err.fbtraceId,
            isTimeout: err.isTimeout,
            isRateLimit: err.isRateLimit,
          });
        }
        throw err;
      }
    },
  });
}

export function isFacebookAccountEligibleForAutoPublish(acc: SocialAccount | undefined): acc is SocialAccount {
  if (!acc) return false;
  if (acc.platform !== 'facebook' || acc.account_type !== 'page') return false;
  if (acc.connection_mode !== 'api_token' || !acc.encrypted_credentials) return false;
  if (!acc.enabled) return false;
  if (acc.connection_status && acc.connection_status !== 'CONNECTED') return false;
  if (acc.auto_publish_enabled !== true) return false;
  return true;
}

/**
 * Execute locked publish for a single post with full attempt logging, unknown_result handling,
 * daily limit enforcement, and approval check.
 */
export async function executeLockedFacebookPublish(params: {
  postId: string;
  actorName?: string;
  requester?: AuthUser;
  bypassAutoPublishToggle?: boolean;
  clientOverride?: FacebookGraphClient;
}): Promise<{ ok: boolean; status: string; post?: SocialPost; error?: string }> {
  if (await isEmergencyStopActive()) {
    return { ok: false, status: 'blocked_emergency_stop', error: 'Hệ thống đang bật Dừng khẩn cấp.' };
  }

  const post = await socialRepo.getPost(params.postId);
  if (post.platform !== 'facebook') {
    return { ok: false, status: 'invalid_platform', error: 'Bài viết không thuộc kênh Facebook.' };
  }
  if (!post.account_id) {
    return { ok: false, status: 'missing_account', error: 'Bài viết chưa chọn Fanpage.' };
  }

  const acc = await socialRepo.getAccount(post.account_id);
  if (acc.connection_status && acc.connection_status !== 'CONNECTED') {
    return {
      ok: false,
      status: 'account_not_connected',
      error: `Fanpage đang ở trạng thái ${acc.connection_status}, chưa thể đăng bài.`,
    };
  }
  if (!params.bypassAutoPublishToggle && acc.auto_publish_enabled !== true) {
    return {
      ok: false,
      status: 'auto_publish_disabled',
      error: 'Fanpage đang tắt chế độ tự động đăng (auto_publish_enabled = false).',
    };
  }

  // Enforce approval gate: draft / pending_approval / rejected / cancelled / unknown_result can NEVER auto-publish
  const requireApproval = acc.require_approval !== false;
  const allowedStatuses: SocialPost['status'][] = requireApproval
    ? ['scheduled', 'approved']
    : ['scheduled', 'approved'];
  if (!allowedStatuses.includes(post.status)) {
    return {
      ok: false,
      status: 'not_approved',
      error: `Bài viết đang ở trạng thái "${post.status}", cần được phê duyệt trước khi đăng.`,
    };
  }

  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const postedToday = acc.last_posted_date === today ? acc.posted_today : 0;
  const dailyLimit = acc.daily_post_limit || 3;
  if (postedToday >= dailyLimit) {
    return {
      ok: false,
      status: 'daily_limit_reached',
      error: `Fanpage đã đạt giới hạn ${dailyLimit} bài/ngày.`,
    };
  }

  const lock = await socialRepo.acquirePublishLock(post.id, allowedStatuses);
  if (!lock.acquired || !lock.lockToken || !lock.post) {
    return {
      ok: false,
      status: 'lock_busy',
      error: 'Bài viết đang được tiến trình khác xử lý hoặc không còn ở trạng thái chờ đăng.',
    };
  }

  const startedAt = Date.now();
  const attemptNo = lock.post.attempt_count || 1;
  broadcastRealtime('social_posts', 'UPDATE', post.id);

  try {
    const fbSubject = params.requester
      ? buildDirectorSubject(params.requester, config.defaultCompanyId)
      : buildScheduledDelegationSubject({
          serviceId: 'facebook_scheduler',
          companyId: acc.company_id || config.defaultCompanyId,
          tool: 'facebook',
          delegationRecordId: post.id,
          allowedSenderAccountIds: [acc.id],
          allowedTargetIds: acc.platform_account_id ? [acc.platform_account_id] : undefined,
          active: acc.enabled !== false,
        });
    const out = await publishToPage(acc, lock.post, params.clientOverride, {
      entryPoint: params.requester ? 'manual_api' : 'scheduler',
      subject: fbSubject,
      // F01: NEVER infer approved from post.status; rely strictly on stored version-bound approval snapshot
      approvalStatus: 'none',
      approvalId: post.approval_id ?? null,
      executionControl: {
        businessRunKey: `social_post:facebook:${post.id}`,
        workerId: params.actorName ? `director:${params.actorName}` : 'facebook-scheduler',
        quota: {
          accountDailyLimit: dailyLimit,
        },
      },
    });
    const durationMs = Date.now() - startedAt;

    const updatedPost = await socialRepo.releasePublishLock(post.id, lock.lockToken, {
      status: 'published',
      published_at: new Date().toISOString(),
      published_url: out.permalink_url,
      permalink_url: out.permalink_url,
      visibility_verified: out.visibility_verified,
      external_id: out.id,
      published_digest: out.executed_digest,
      published_approval_id: post.approval_id ?? null,
      published_attempt: attemptNo,
      published_account_id: acc.id,
      published_target_id: acc.platform_account_id || acc.id,
      error_msg: '',
      last_error_code: '',
      last_error_subcode: '',
      last_fbtrace_id: '',
    });

    await socialRepo.recordPublishAttempt({
      post_id: post.id,
      account_id: acc.id,
      attempt_no: attemptNo,
      status: 'published',
      request_summary: {
        page_id: acc.platform_account_id,
        content_type: post.content_type,
        media_count: (post.media_urls || []).length,
        content_version: post.content_version || 1,
      },
      response_post_id: out.id,
      permalink_url: out.permalink_url,
      duration_ms: durationMs,
    });

    await socialRepo.updateAccount(acc.id, {
      posted_today: postedToday + 1,
      last_posted_date: today,
      status: 'active',
      connection_status: 'CONNECTED',
      last_error_code: '',
      last_error_subcode: '',
      last_error_message: '',
      last_fbtrace_id: '',
    });

    await socialRepo.writeAuditLog({
      actor_name: params.actorName || 'FacebookPublisher',
      actor_role: params.actorName ? 'director' : 'system',
      action: 'facebook_post_published',
      resource_type: 'social_post',
      resource_id: post.id,
      summary: `Đã đăng bài ${post.code} lên Fanpage ${acc.name} (${out.id})`,
      metadata: {
        post_code: post.code,
        external_id: out.id,
        permalink_url: out.permalink_url,
        visibility_verified: out.visibility_verified,
      },
    });

    broadcastRealtime('social_posts', 'UPDATE', post.id);
    broadcastRealtime('social_accounts', 'UPDATE', acc.id);

    // Nếu bài viết gắn với phiếu công việc dự án (source_task_id), lúc này mới chính thức hoàn tất phiếu & dự án!
    if (post.source_task_id) {
      try {
        await repo.updateTask(post.source_task_id, {
          status: 'COMPLETED',
          output_text: [
            `Đã đăng bài **${post.code}** lên Fanpage **${acc.name}** thành công qua Meta Graph API!`,
            `- Post ID: \`${out.id}\``,
            `- Link bài viết thật: ${out.permalink_url}`,
            `- Xác minh hiển thị trên Facebook: ${out.visibility_verified ? 'Đã xác minh (✓)' : 'Chưa xác minh'}`,
          ].join('\n'),
        });
        await repo.addTaskLog({
          task_id: post.source_task_id,
          actor: 'FacebookPublisher',
          action: 'FACEBOOK_POST_PUBLISHED_COMPLETED',
          note: `Đã đăng thật bài ${post.code} lên Fanpage ${acc.name} (${out.permalink_url}). Tự động đóng phiếu COMPLETED.`,
        });
        broadcastRealtime('tasks', 'UPDATE', post.source_task_id);
      } catch (taskErr) {
        logWarn('Không thể tự đóng phiếu source_task_id sau khi đăng Facebook', {
          source_task_id: post.source_task_id,
          err: String(taskErr),
        });
      }
    }

    logInfo(`Đã đăng bài ${post.code} lên Page ${acc.name}`, {
      external_id: out.id,
      permalink_url: out.permalink_url,
    });
    return { ok: true, status: 'published', post: updatedPost || undefined };
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    const isFbErr = err instanceof FacebookApiError || err instanceof FacebookGraphError;
    const msg = redactToken(err instanceof Error ? err.message : String(err));
    const code = isFbErr && err.code !== undefined ? String(err.code) : '';
    const subcode = isFbErr && err.subcode !== undefined ? String(err.subcode) : '';
    const fbtraceId = isFbErr && err.fbtraceId ? String(err.fbtraceId) : '';
    const isTimeout = isFbErr ? Boolean(err.isTimeout) : false;
    const isRateLimit = isFbErr
      ? Boolean(err.isRateLimit)
      : ['4', '17', '32', '613'].includes(code);
    const isAuth = ['190', '102'].includes(code) || ['463', '467'].includes(subcode);
    const isPerm = ['10', '200', '294'].includes(code);

    // Timeout / network uncertainty -> NEVER blind retry, mark unknown_result!
    const nextPostStatus: SocialPost['status'] = isTimeout
      ? 'unknown_result'
      : isRateLimit
        ? 'scheduled'
        : 'failed';

    const attemptStatus = isTimeout
      ? 'unknown_result'
      : isRateLimit
        ? 'rate_limited'
        : 'failed';

    const updatedPost = await socialRepo.releasePublishLock(post.id, lock.lockToken, {
      status: nextPostStatus,
      error_msg: isTimeout
        ? `${msg} — Trạng thái không chắc chắn (unknown_result). Hãy kiểm tra Fanpage trước khi đăng lại để tránh đăng trùng.`
        : msg,
      last_error_code: code,
      last_error_subcode: subcode,
      last_fbtrace_id: fbtraceId,
      ...(isRateLimit
        ? { scheduled_at: new Date(Date.now() + 15 * 60_000).toISOString() }
        : {}),
    });

    await socialRepo.recordPublishAttempt({
      post_id: post.id,
      account_id: acc.id,
      attempt_no: attemptNo,
      status: attemptStatus,
      request_summary: {
        page_id: acc.platform_account_id,
        content_type: post.content_type,
        media_count: (post.media_urls || []).length,
      },
      error_code: code,
      error_subcode: subcode,
      error_message: msg,
      fbtrace_id: fbtraceId,
      duration_ms: durationMs,
    });

    if (isAuth || isPerm || isRateLimit) {
      const nextConnStatus = isAuth
        ? subcode === '463'
          ? 'TOKEN_EXPIRED'
          : 'TOKEN_INVALID'
        : isPerm
          ? 'PERMISSION_MISSING'
          : 'RATE_LIMITED';
      await socialRepo
        .updateAccount(acc.id, {
          status: isAuth || isPerm ? 'needs_auth' : acc.status,
          connection_status: nextConnStatus,
          last_error_code: code,
          last_error_subcode: subcode,
          last_error_message: msg,
          last_fbtrace_id: fbtraceId,
        })
        .catch(() => undefined);
    }

    await socialRepo.writeAuditLog({
      actor_name: params.actorName || 'FacebookPublisher',
      actor_role: 'system',
      action: isTimeout ? 'facebook_post_unknown_result' : 'facebook_post_failed',
      resource_type: 'social_post',
      resource_id: post.id,
      summary: `Đăng bài ${post.code} thất bại (${attemptStatus}): ${msg}`,
      metadata: { error_code: code, error_subcode: subcode, fbtrace_id: fbtraceId },
    });

    broadcastRealtime('social_posts', 'UPDATE', post.id);
    broadcastRealtime('social_accounts', 'UPDATE', acc.id);
    logWarn(`Đăng bài ${post.code} lên Page ${acc.name} lỗi (${attemptStatus})`, {
      code,
      fbtraceId,
      err: msg,
    });
    return { ok: false, status: nextPostStatus, post: updatedPost || undefined, error: msg };
  }
}

/**
 * Run Connection Health Check for one or all Facebook Pages with API credentials.
 */
export async function runFacebookHealthCheck(accountId?: string) {
  const accounts = accountId
    ? [await socialRepo.getAccount(accountId)]
    : (await socialRepo.listAccounts('facebook')).filter(
        (a) => a.account_type === 'page' && a.encrypted_credentials,
      );

  const results = [];
  for (const acc of accounts) {
    if (!acc.encrypted_credentials || !acc.platform_account_id) continue;
    let token = '';
    let appSecret = '';
    try {
      const creds = getDecryptedPageCredentials(acc);
      token = creds.token;
      appSecret = creds.appSecret;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await socialRepo.updateAccount(acc.id, {
        connection_status: 'TOKEN_INVALID',
        status: 'needs_auth',
        last_verified_at: new Date().toISOString(),
        last_error_message: msg,
        verification_flags: {
          ...(acc.verification_flags || {}),
          is_valid: false,
        },
      });
      results.push({ account_id: acc.id, ok: false, connection_status: 'TOKEN_INVALID', error: msg });
      continue;
    }

    const client = new FacebookGraphClient({
      graphApiVersion: acc.graph_api_version || DEFAULT_META_GRAPH_API_VERSION,
      appSecret,
    });
    const check = await client.testConnection({
      pageId: acc.platform_account_id,
      accessToken: token,
      metaAppId: acc.meta_app_id,
      metaAppSecret: appSecret,
      graphApiVersion: acc.graph_api_version,
      declaredScopes: acc.granted_scopes,
    });

    const nowIso = new Date().toISOString();
    await socialRepo.updateAccount(acc.id, {
      connection_status: check.connection_status,
      status: check.ok ? 'active' : 'needs_auth',
      ...(!check.ok ? { auto_publish_enabled: false } : {}),
      avatar: check.avatar || acc.avatar,
      followers_count:
        check.followers_count !== null ? check.followers_count : acc.followers_count,
      granted_scopes: check.debug_token_checked ? check.granted_scopes : [],
      token_type: check.token_type,
      token_expires_at: check.token_expires_at,
      data_access_expires_at: check.data_access_expires_at,
      last_verified_at: nowIso,
      last_error_code: check.error_code || '',
      last_error_subcode: check.error_subcode || '',
      last_error_message: check.error_message || '',
      last_fbtrace_id: check.fbtrace_id || '',
      verification_flags: {
        is_valid: check.is_valid,
        debug_token_checked: check.debug_token_checked,
        token_never_expires: check.token_never_expires,
        scopes_verified: check.scopes_verified,
        profile_id: check.profile_id,
        granular_scopes: check.granular_scopes,
        debug_token_error: check.debug_token_error || '',
        debug_token_error_code: check.debug_token_error_code || '',
      },
    });

    if (!check.ok) {
      await socialRepo.writeAuditLog({
        actor_name: 'FacebookHealthCheck',
        actor_role: 'system',
        action: 'facebook_token_alert',
        resource_type: 'social_account',
        resource_id: acc.id,
        summary: `Cảnh báo kết nối Fanpage ${acc.name} (${check.connection_status}): ${check.error_message || 'Token không hợp lệ hoặc hết hạn.'}`,
        metadata: {
          connection_status: check.connection_status,
          is_valid: check.is_valid,
          data_access_expires_at: check.data_access_expires_at,
        },
      });
    }

    broadcastRealtime('social_accounts', 'UPDATE', acc.id);
    results.push({
      account_id: acc.id,
      ok: check.ok,
      connection_status: check.connection_status,
      warnings: check.warnings,
    });
  }
  lastHealthCheckAt = new Date().toISOString();
  return results;
}

/**
 * Sync published posts from Facebook Page into social_posts (deduplicated by external_id).
 */
export async function syncFacebookPagePosts(accountId: string, actorName = 'Director') {
  const acc = await socialRepo.getAccount(accountId);
  if (acc.platform !== 'facebook') {
    throw new FacebookApiError('Tài khoản không phải Fanpage Facebook.');
  }
  const token = getDecryptedPageToken(acc);
  const client = new FacebookGraphClient({
    graphApiVersion: acc.graph_api_version || DEFAULT_META_GRAPH_API_VERSION,
  });

  const items = await client.syncPagePosts({
    pageId: acc.platform_account_id,
    accessToken: token,
    graphApiVersion: acc.graph_api_version,
    limit: 25,
    maxPages: 2,
  });

  let inserted = 0;
  let updated = 0;
  for (const item of items) {
    const res = await socialRepo.upsertSyncedFacebookPost({
      accountId: acc.id,
      externalId: item.external_id,
      message: item.message,
      createdTime: item.created_time,
      permalinkUrl: item.permalink_url,
      mediaUrls: item.media_urls,
      likesCount: item.likes_count,
      commentsCount: item.comments_count,
      sharesCount: item.shares_count,
    });
    if (res.action === 'inserted') inserted += 1;
    else updated += 1;
  }

  const syncedAt = new Date().toISOString();
  await socialRepo.updateAccount(acc.id, {
    last_synced_at: syncedAt,
    connection_status: 'CONNECTED',
    status: 'active',
  });

  await socialRepo.writeAuditLog({
    actor_name: actorName,
    actor_role: 'director',
    action: 'facebook_posts_synced',
    resource_type: 'social_account',
    resource_id: acc.id,
    summary: `Đồng bộ ${items.length} bài viết từ Fanpage ${acc.name} (thêm mới ${inserted}, cập nhật ${updated}).`,
    metadata: { total: items.length, inserted, updated },
  });

  broadcastRealtime('social_posts', 'UPDATE');
  broadcastRealtime('social_accounts', 'UPDATE', acc.id);
  return { total: items.length, inserted, updated, last_synced_at: syncedAt };
}

export async function publishDuePosts(): Promise<void> {
  lastTickAt = new Date().toISOString();
  if (workerPaused) return;
  if (await isEmergencyStopActive()) return;

  const [posts, accounts] = await Promise.all([
    socialRepo.listPosts('facebook'),
    socialRepo.listAccounts('facebook'),
  ]);
  const accMap = new Map(accounts.map((a) => [a.id, a]));
  const now = Date.now();

  const due = posts
    .filter(
      (p) =>
        p.status === 'scheduled' &&
        (!p.scheduled_at || new Date(p.scheduled_at).getTime() <= now),
    )
    .filter((p) =>
      isFacebookAccountEligibleForAutoPublish(
        p.account_id ? accMap.get(p.account_id) : undefined,
      ),
    )
    .sort(
      (a, b) =>
        new Date(a.scheduled_at || a.created_at).getTime() -
        new Date(b.scheduled_at || b.created_at).getTime(),
    );

  for (const post of due.slice(0, 3)) {
    await executeLockedFacebookPublish({ postId: post.id });
  }
}

export function startFacebookPublisher(): void {
  const tick = async () => {
    if (ticking) return;
    ticking = true;
    try {
      await publishDuePosts();
      if (Date.now() - lastHealthAt > 60 * 60_000) {
        lastHealthAt = Date.now();
        await runFacebookHealthCheck().catch((err) =>
          logWarn('Facebook health check error', { err: redactToken(String(err)) }),
        );
      }
      if (Date.now() - lastStatsAt > 30 * 60_000) {
        lastStatsAt = Date.now();
        const fbPages = (await socialRepo.listAccounts('facebook')).filter(
          (a) =>
            a.account_type === 'page' &&
            a.encrypted_credentials &&
            a.connection_status === 'CONNECTED',
        );
        for (const acc of fbPages) {
          await syncFacebookPagePosts(acc.id, 'SystemScheduler').catch(() => undefined);
        }
      }
    } catch (err) {
      logWarn('Bộ tự đăng Facebook lỗi', { err: redactToken(String(err)) });
    } finally {
      ticking = false;
    }
  };
  setInterval(() => void tick(), 30_000);
  setTimeout(() => void tick(), 15_000);
  logInfo('Bộ tự đăng & giám sát Facebook Marketing Manager V1.0 đã chạy (30 giây/lần).');
}
