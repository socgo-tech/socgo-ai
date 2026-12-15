import fs from 'node:fs/promises';
import path from 'node:path';
import type { FacebookCapabilities, FacebookConnectionStatus } from './types.js';

export const DEFAULT_META_GRAPH_API_VERSION =
  (process.env.META_GRAPH_API_VERSION || 'v27.0').trim() || 'v27.0';

const DEFAULT_TIMEOUT_MS = Number(process.env.META_GRAPH_TIMEOUT_MS || 25_000);
const VIDEO_TIMEOUT_MS = Number(process.env.META_GRAPH_VIDEO_TIMEOUT_MS || 90_000);

export type FetchLike = typeof fetch;

/**
 * Redact Facebook Access Tokens (EAA... or access_token=...) from any string
 * before logging, persisting error messages, or returning diagnostics.
 */
export function redactToken(input: string): string {
  if (!input) return '';
  return String(input)
    .replace(/access_token=[^&\s"']+/gi, 'access_token=[REDACTED]')
    .replace(/EAA[A-Za-z0-9_-]{15,}/g, '[REDACTED_META_TOKEN]')
    .replace(/Bearer\s+[A-Za-z0-9._-]{20,}/gi, 'Bearer [REDACTED]');
}

/**
 * Validate Graph API version string (e.g. v20.0, v27.0).
 */
export function normalizeGraphApiVersion(version?: string | null): string {
  const raw = String(version || '').trim();
  if (/^v\d+\.\d+$/.test(raw)) return raw;
  return DEFAULT_META_GRAPH_API_VERSION;
}

/**
 * Normalize Facebook Page URL for duplicate detection (strips query, trailing slash, www/m prefix).
 */
export function normalizeFacebookPageUrl(url?: string | null): string {
  const raw = String(url || '').trim();
  if (!raw) return '';
  try {
    const u = new URL(raw.startsWith('http') ? raw : `https://${raw}`);
    const host = u.hostname.toLowerCase().replace(/^(www|m|mbasic|web)\./, '');
    const pathname = u.pathname.replace(/\/+$/, '').toLowerCase();
    return `${host}${pathname}`;
  } catch {
    return raw.toLowerCase().replace(/\/+$/, '');
  }
}

/**
 * SSRF guard for remote media URLs passed to Meta Graph API or downloaded by backend.
 * Blocks private IP ranges, loopback, link-local, metadata endpoints, and non-HTTP(S) schemes.
 */
export function assertSafePublicMediaUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('URL media không hợp lệ.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Chỉ chấp nhận URL media giao thức http/https.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal' ||
    host.startsWith('127.') ||
    host.startsWith('10.') ||
    host.startsWith('169.254.') ||
    host.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
    host.startsWith('fc') ||
    host.startsWith('fd') ||
    host.startsWith('fe80')
  ) {
    throw new Error('URL media thuộc mạng nội bộ hoặc bị chặn theo chính sách bảo mật SSRF.');
  }
  return parsed;
}

const ALLOWED_IMAGE_MIME = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
]);
const ALLOWED_VIDEO_MIME = new Set([
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-msvideo',
]);

export function validateUploadMedia(mimeType: string, sizeBytes: number): {
  kind: 'image' | 'video';
} {
  const mime = String(mimeType || '').toLowerCase().trim();
  if (ALLOWED_IMAGE_MIME.has(mime)) {
    if (sizeBytes > 10 * 1024 * 1024) {
      throw new Error('Ảnh vượt quá dung lượng tối đa 10MB.');
    }
    return { kind: 'image' };
  }
  if (ALLOWED_VIDEO_MIME.has(mime)) {
    if (sizeBytes > 200 * 1024 * 1024) {
      throw new Error('Video vượt quá dung lượng tối đa 200MB.');
    }
    return { kind: 'video' };
  }
  throw new Error(
    `Định dạng tệp "${mime || 'unknown'}" không được hỗ trợ cho Facebook (chỉ nhận JPG/PNG/WEBP/GIF và MP4/MOV/WEBM).`,
  );
}

/**
 * Prompt-injection defense for untrusted text fetched from Facebook (posts, comments, messages).
 * Wraps content as passive data and strips common instruction-override patterns.
 */
export function sanitizeExternalFacebookText(raw: string): string {
  const text = String(raw || '').slice(0, 4000);
  const cleaned = text
    .replace(/ignore\s+(all\s+)?(previous|above|prior)\s+instructions?/gi, '[filtered]')
    .replace(/system\s*prompt|developer\s*message|tool_call|function_call/gi, '[filtered]')
    .replace(/<\/?(system|assistant|user|instructions?)>/gi, '[filtered]');
  return `<facebook_untrusted_data>\n${cleaned}\n</facebook_untrusted_data>`;
}

export class FacebookGraphError extends Error {
  readonly code: string;
  readonly subcode: string;
  readonly fbtraceId: string;
  readonly httpStatus: number;
  readonly isTimeout: boolean;
  readonly isRateLimit: boolean;
  readonly isAuthError: boolean;
  readonly isPermissionError: boolean;
  readonly connectionStatus: FacebookConnectionStatus;

  constructor(opts: {
    message: string;
    code?: string | number;
    subcode?: string | number;
    fbtraceId?: string;
    httpStatus?: number;
    isTimeout?: boolean;
  }) {
    const safeMsg = redactToken(opts.message || 'Lỗi kết nối Meta Graph API');
    super(safeMsg);
    this.name = 'FacebookGraphError';
    this.code = opts.code !== undefined ? String(opts.code) : '';
    this.subcode = opts.subcode !== undefined ? String(opts.subcode) : '';
    this.fbtraceId = String(opts.fbtraceId || '');
    this.httpStatus = opts.httpStatus ?? 0;
    this.isTimeout = Boolean(opts.isTimeout);

    const numCode = Number(this.code);
    const numSub = Number(this.subcode);

    this.isRateLimit =
      this.httpStatus === 429 ||
      numCode === 4 ||
      numCode === 17 ||
      numCode === 32 ||
      numCode === 613;

    this.isAuthError =
      this.httpStatus === 401 ||
      numCode === 190 ||
      numCode === 102 ||
      numSub === 463 ||
      numSub === 467;

    this.isPermissionError =
      numCode === 10 ||
      numCode === 200 ||
      numCode === 294 ||
      (numCode >= 200 && numCode <= 299);

    if (this.isAuthError) {
      this.connectionStatus =
        numSub === 463 ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID';
    } else if (this.isPermissionError) {
      this.connectionStatus = 'PERMISSION_MISSING';
    } else if (this.isRateLimit) {
      this.connectionStatus = 'RATE_LIMITED';
    } else {
      this.connectionStatus = 'CONNECTION_ERROR';
    }
  }
}

export interface GranularScopeItem {
  scope: string;
  target_ids?: string[];
}

export interface FacebookConnectionTestResult {
  ok: boolean;
  connection_status: FacebookConnectionStatus;
  page_id: string;
  profile_id: string;
  page_name: string;
  page_url: string;
  avatar: string | null;
  followers_count: number | null;
  graph_api_version: string;
  meta_app_id: string;
  token_type: string;
  is_valid: boolean | null;
  token_never_expires: boolean;
  scopes_verified: boolean;
  granted_scopes: string[];
  granular_scopes: GranularScopeItem[];
  token_expires_at: string | null;
  data_access_expires_at: string | null;
  debug_token_checked: boolean;
  debug_token_error?: string;
  debug_token_error_code?: string;
  warnings: string[];
  error_code?: string;
  error_subcode?: string;
  error_message?: string;
  fbtrace_id?: string;
}

export interface FacebookSyncedPostItem {
  external_id: string;
  message: string;
  created_time: string;
  permalink_url: string;
  media_urls: string[];
  likes_count: number;
  comments_count: number;
  shares_count: number;
}

export interface FacebookPublishResponse {
  external_id: string;
  permalink_url: string;
  visibility_verified: boolean;
}

export function computeFacebookCapabilities(
  grantedScopes: string[] = [],
  connectionStatus: FacebookConnectionStatus = 'DISCONNECTED',
  scopesVerified = true,
  opts?: { pageId?: string; granularScopes?: GranularScopeItem[] },
): FacebookCapabilities {
  const scopes = new Set(grantedScopes.map((s) => String(s).trim().toLowerCase()));
  const connected = connectionStatus === 'CONNECTED';
  const pageId = String(opts?.pageId || '').trim();
  const granularMap = new Map<string, string[] | undefined>();
  for (const g of opts?.granularScopes || []) {
    if (g?.scope) {
      granularMap.set(String(g.scope).trim().toLowerCase(), g.target_ids);
    }
  }

  const hasScopeForPage = (reqScope: string): boolean => {
    const key = reqScope.toLowerCase();
    if (!scopes.has(key)) return false;
    if (pageId && granularMap.has(key)) {
      const targetIds = granularMap.get(key);
      if (Array.isArray(targetIds) && targetIds.length > 0) {
        return targetIds.map(String).includes(pageId);
      }
    }
    return true;
  };

  const build = (required: string[], enabledLabel: string) => {
    if (!connected) {
      return {
        enabled: false,
        required_scopes: required,
        missing_scopes: required,
        status_label: 'Chưa kết nối API',
      };
    }
    if (!scopesVerified) {
      return {
        enabled: false,
        required_scopes: required,
        missing_scopes: [],
        status_label: 'Chưa xác minh (cần debug_token)',
      };
    }
    const missing = required.filter((r) => !hasScopeForPage(r));
    const enabled = missing.length === 0;
    return {
      enabled,
      required_scopes: required,
      missing_scopes: missing,
      status_label: enabled ? enabledLabel : 'Cần bổ sung quyền API',
    };
  };

  return {
    publishing: build(['pages_manage_posts'], 'Sẵn sàng đăng bài (qua phê duyệt)'),
    post_sync: build(['pages_read_engagement'], 'Sẵn sàng đồng bộ bài viết'),
    comments_moderation: build(
      ['pages_manage_engagement', 'pages_read_user_content'],
      'Sẵn sàng quản lý bình luận',
    ),
    messenger: build(['pages_messaging'], 'Sẵn sàng kết nối Messenger'),
    insights: build(['read_insights'], 'Sẵn sàng lấy báo cáo Insights'),
    webhook: build(['pages_manage_metadata'], 'Sẵn sàng cấu hình Webhook'),
  };
}

export function computeExpiryWarnings(account: {
  token_expires_at?: string | null;
  data_access_expires_at?: string | null;
  connection_status?: FacebookConnectionStatus;
  is_valid?: boolean | null;
}): string[] {
  const warnings: string[] = [];
  const now = Date.now();
  const check = (iso: string | null | undefined, label: string) => {
    if (!iso) return;
    const ms = new Date(iso).getTime();
    if (!Number.isFinite(ms)) return;
    const days = Math.ceil((ms - now) / (24 * 60 * 60 * 1000));
    if (days <= 0) {
      warnings.push(`${label} đã hết hạn. Cần cập nhật Token mới ngay.`);
    } else if (days <= 1) {
      warnings.push(`${label} sẽ hết hạn trong vòng 24 giờ.`);
    } else if (days <= 7) {
      warnings.push(`${label} sẽ hết hạn sau ${days} ngày (mốc cảnh báo 7 ngày).`);
    } else if (days <= 30) {
      warnings.push(`${label} sẽ hết hạn sau ${days} ngày (mốc cảnh báo 30 ngày).`);
    }
  };
  check(account.token_expires_at, 'Token Facebook');
  check(account.data_access_expires_at, 'Thời hạn truy cập dữ liệu (Data Access)');

  if (account.is_valid === false || account.connection_status === 'TOKEN_INVALID') {
    warnings.push('Token đã bị thu hồi hoặc không hợp lệ. Cần tạo và cập nhật Token mới ngay.');
  } else if (account.connection_status === 'TOKEN_EXPIRED') {
    warnings.push('Token hoặc quyền truy cập dữ liệu đã hết hạn. Cần cập nhật Token mới.');
  } else if (account.connection_status === 'PERMISSION_MISSING') {
    warnings.push('Token thiếu quyền API cần thiết. Cần cấp lại quyền trên Meta.');
  } else if (
    account.connection_status &&
    account.connection_status !== 'CONNECTED' &&
    account.connection_status !== 'DISCONNECTED'
  ) {
    warnings.push(`Trạng thái kết nối hiện tại: ${account.connection_status}`);
  }
  return warnings;
}

export class FacebookGraphClient {
  private readonly fetchFn: FetchLike;
  private readonly graphVersion: string;
  private readonly appSecret: string;
  private readonly appAccessToken: string;

  constructor(opts?: {
    fetchImpl?: FetchLike;
    graphApiVersion?: string;
    appSecret?: string;
    appAccessToken?: string;
  }) {
    this.fetchFn = opts?.fetchImpl ?? fetch;
    this.graphVersion = normalizeGraphApiVersion(opts?.graphApiVersion);
    this.appSecret = String(
      opts?.appSecret ?? process.env.META_APP_SECRET ?? '',
    ).trim();
    this.appAccessToken = String(
      opts?.appAccessToken ?? process.env.META_APP_ACCESS_TOKEN ?? '',
    ).trim();
  }

  private baseUrl(version?: string): string {
    return `https://graph.facebook.com/${normalizeGraphApiVersion(version || this.graphVersion)}`;
  }

  private async requestJson<T = Record<string, unknown>>(
    url: string,
    init: RequestInit & { timeoutMs?: number } = {},
  ): Promise<T> {
    const timeoutMs = init.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await this.fetchFn(url, {
        ...init,
        signal: controller.signal,
      });
      const text = await res.text();
      let data: Record<string, unknown> = {};
      try {
        data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        data = { raw: text.slice(0, 300) };
      }
      if (!res.ok || data.error) {
        const errObj = (data.error || {}) as Record<string, unknown>;
        throw new FacebookGraphError({
          message: String(
            errObj.message || `Meta Graph API trả về HTTP ${res.status}`,
          ),
          code: errObj.code as string | number | undefined,
          subcode: errObj.error_subcode as string | number | undefined,
          fbtraceId: String(errObj.fbtrace_id || ''),
          httpStatus: res.status,
        });
      }
      return data as T;
    } catch (err: unknown) {
      if (err instanceof FacebookGraphError) throw err;
      const isAbort =
        err instanceof Error &&
        (err.name === 'AbortError' || err.name === 'TimeoutError');
      throw new FacebookGraphError({
        message: isAbort
          ? 'Hết thời gian chờ phản hồi từ Meta Graph API (timeout).'
          : err instanceof Error
            ? err.message
            : 'Lỗi mạng khi gọi Meta Graph API.',
        isTimeout: isAbort,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Test Page Access Token + Page ID + authoritative debug_token (when App Secret is configured).
   * Never guesses token_type, scopes, or expiry when unverified.
   */
  async testConnection(params: {
    pageId: string;
    accessToken: string;
    metaAppId?: string;
    metaAppSecret?: string;
    graphApiVersion?: string;
    declaredScopes?: string[];
    requireDebugToken?: boolean;
  }): Promise<FacebookConnectionTestResult> {
    const version = normalizeGraphApiVersion(params.graphApiVersion || this.graphVersion);
    const pageId = String(params.pageId || '').trim();
    const accessToken = String(params.accessToken || '').trim();
    const metaAppId = String(params.metaAppId || process.env.META_APP_ID || '').trim();
    const effectiveAppSecret = String(params.metaAppSecret || this.appSecret || '').trim();

    if (!pageId || !accessToken) {
      return {
        ok: false,
        connection_status: 'DISCONNECTED',
        page_id: pageId,
        profile_id: '',
        page_name: '',
        page_url: '',
        avatar: null,
        followers_count: null,
        graph_api_version: version,
        meta_app_id: metaAppId,
        token_type: '',
        is_valid: null,
        token_never_expires: false,
        scopes_verified: false,
        granted_scopes: [],
        granular_scopes: [],
        token_expires_at: null,
        data_access_expires_at: null,
        debug_token_checked: false,
        warnings: ['Thiếu Page ID hoặc Page Access Token.'],
        error_message: 'Thiếu Page ID hoặc Page Access Token.',
      };
    }

    const warnings: string[] = [];
    let grantedScopes: string[] = [];
    let granularScopes: GranularScopeItem[] = [];
    let profileId = '';
    let tokenType = '';
    let isValid: boolean | null = null;
    let tokenNeverExpires = false;
    let scopesVerified = false;
    let tokenExpiresAt: string | null = null;
    let dataAccessExpiresAt: string | null = null;
    let debugChecked = false;
    let debugTokenError = '';
    let debugTokenErrorCode = '';
    let resolvedAppId = metaAppId;

    // 1. Verify Page node directly via Graph API
    const pageUrl = new URL(`${this.baseUrl(version)}/${encodeURIComponent(pageId)}`);
    pageUrl.searchParams.set(
      'fields',
      'id,name,link,fan_count,followers_count,picture.type(large)',
    );
    pageUrl.searchParams.set('access_token', accessToken);

    let pageData: Record<string, unknown>;
    try {
      pageData = await this.requestJson(pageUrl.toString(), { method: 'GET' });
    } catch (err) {
      const gErr =
        err instanceof FacebookGraphError
          ? err
          : new FacebookGraphError({ message: String(err) });
      return {
        ok: false,
        connection_status: gErr.connectionStatus,
        page_id: pageId,
        profile_id: '',
        page_name: '',
        page_url: '',
        avatar: null,
        followers_count: null,
        graph_api_version: version,
        meta_app_id: resolvedAppId,
        token_type: '',
        is_valid: gErr.isAuthError ? false : null,
        token_never_expires: false,
        scopes_verified: false,
        granted_scopes: [],
        granular_scopes: [],
        token_expires_at: null,
        data_access_expires_at: null,
        debug_token_checked: false,
        warnings: [gErr.message],
        error_code: gErr.code,
        error_subcode: gErr.subcode,
        error_message: gErr.message,
        fbtrace_id: gErr.fbtraceId,
      };
    }

    const returnedPageId = String(pageData.id || '');
    if (returnedPageId && returnedPageId !== pageId) {
      return {
        ok: false,
        connection_status: 'TOKEN_INVALID',
        page_id: returnedPageId,
        profile_id: '',
        page_name: String(pageData.name || ''),
        page_url: String(pageData.link || ''),
        avatar: null,
        followers_count: null,
        graph_api_version: version,
        meta_app_id: resolvedAppId,
        token_type: '',
        is_valid: false,
        token_never_expires: false,
        scopes_verified: false,
        granted_scopes: [],
        granular_scopes: [],
        token_expires_at: null,
        data_access_expires_at: null,
        debug_token_checked: false,
        warnings: [
          `Page ID trả về (${returnedPageId}) không khớp với Page ID cấu hình (${pageId}).`,
        ],
        error_message: `Page ID không khớp (${returnedPageId} ≠ ${pageId}).`,
      };
    }

    // 1b. Auto-discover Meta App ID from GET /app if missing (prevents silent debug_token skip when acc.meta_app_id is empty)
    if (!resolvedAppId && effectiveAppSecret) {
      try {
        const appUrl = new URL(`${this.baseUrl(version)}/app`);
        appUrl.searchParams.set('fields', 'id,name');
        appUrl.searchParams.set('access_token', accessToken);
        const appInfo = await this.requestJson<{ id?: string }>(appUrl.toString(), {
          method: 'GET',
        });
        if (appInfo.id) {
          resolvedAppId = String(appInfo.id).trim();
        }
      } catch {
        // Non-fatal; handled below if still missing
      }
    }

    const effectiveAppAccessToken =
      this.appAccessToken ||
      (resolvedAppId && effectiveAppSecret ? `${resolvedAppId}|${effectiveAppSecret}` : '');

    if (effectiveAppSecret && !resolvedAppId && !this.appAccessToken) {
      debugTokenErrorCode = 'META_APP_ID_MISSING';
      debugTokenError =
        'Thiếu Meta App ID (không tự lấy được từ /app). Vui lòng nhập Meta App ID để chạy debug_token.';
      warnings.push(debugTokenError);
      if (params.requireDebugToken) {
        return {
          ok: false,
          connection_status: 'CONNECTION_ERROR',
          page_id: returnedPageId || pageId,
          profile_id: '',
          page_name: String(pageData.name || ''),
          page_url: String(pageData.link || ''),
          avatar: null,
          followers_count: null,
          graph_api_version: version,
          meta_app_id: '',
          token_type: '',
          is_valid: null,
          token_never_expires: false,
          scopes_verified: false,
          granted_scopes: [],
          granular_scopes: [],
          token_expires_at: null,
          data_access_expires_at: null,
          debug_token_checked: false,
          debug_token_error: debugTokenError,
          debug_token_error_code: debugTokenErrorCode,
          warnings,
          error_message: debugTokenError,
        };
      }
    }

    // 2. Authoritative debug_token when App Access Token or (App ID + App Secret) is configured
    if (effectiveAppAccessToken) {
      try {
        const dbgUrl = new URL(`${this.baseUrl(version)}/debug_token`);
        dbgUrl.searchParams.set('input_token', accessToken);
        dbgUrl.searchParams.set('access_token', effectiveAppAccessToken);
        const dbgRes = await this.requestJson<{ data?: Record<string, unknown> }>(
          dbgUrl.toString(),
          { method: 'GET' },
        );
        const info = dbgRes.data || {};
        debugChecked = true;
        isValid = Boolean(info.is_valid);
        if (info.type) tokenType = String(info.type).toUpperCase();
        const returnedAppId = info.app_id ? String(info.app_id).trim() : '';
        const expectedAppId = resolvedAppId;
        if (returnedAppId) resolvedAppId = returnedAppId;
        if (info.profile_id) profileId = String(info.profile_id).trim();
        if (Array.isArray(info.scopes)) {
          grantedScopes = info.scopes.map((s) => String(s));
          scopesVerified = true;
        }
        if (Array.isArray(info.granular_scopes)) {
          granularScopes = info.granular_scopes
            .filter((g): g is Record<string, unknown> => Boolean(g && typeof g === 'object'))
            .map((g) => ({
              scope: String(g.scope || ''),
              ...(Array.isArray(g.target_ids)
                ? { target_ids: g.target_ids.map((id) => String(id)) }
                : {}),
            }))
            .filter((g) => Boolean(g.scope));
        }
        if (typeof info.expires_at === 'number') {
          if (info.expires_at === 0) {
            tokenNeverExpires = true;
            tokenExpiresAt = null;
          } else if (info.expires_at > 0) {
            tokenExpiresAt = new Date(info.expires_at * 1000).toISOString();
          }
        }
        const dataExp = Number(info.data_access_expires_at || 0);
        if (dataExp > 0) {
          dataAccessExpiresAt = new Date(dataExp * 1000).toISOString();
        }

        // Strict validation #1: Token validity
        if (!isValid) {
          return {
            ok: false,
            connection_status: 'TOKEN_INVALID',
            page_id: returnedPageId || pageId,
            profile_id: profileId,
            page_name: String(pageData.name || ''),
            page_url: String(pageData.link || ''),
            avatar: null,
            followers_count: null,
            graph_api_version: version,
            meta_app_id: resolvedAppId,
            token_type: tokenType,
            is_valid: false,
            token_never_expires: tokenNeverExpires,
            scopes_verified: scopesVerified,
            granted_scopes: grantedScopes,
            granular_scopes: granularScopes,
            token_expires_at: tokenExpiresAt,
            data_access_expires_at: dataAccessExpiresAt,
            debug_token_checked: true,
            debug_token_error: 'Token không hợp lệ hoặc đã bị thu hồi theo Meta debug_token.',
            debug_token_error_code: 'TOKEN_INVALID',
            warnings: ['Meta debug_token báo Token không hợp lệ hoặc đã bị thu hồi.'],
            error_message: 'Token không hợp lệ hoặc đã bị thu hồi theo Meta debug_token.',
          };
        }

        // Strict validation #2: ONLY accept PAGE Access Token (reject USER & APP tokens!)
        if (tokenType !== 'PAGE') {
          const isUserTok = tokenType === 'USER';
          const isAppTok = tokenType === 'APP';
          const errCode = isUserTok
            ? 'USER_TOKEN_REJECTED'
            : isAppTok
              ? 'APP_TOKEN_REJECTED'
              : 'INVALID_TOKEN_TYPE';
          const errMsg = isUserTok
            ? 'Từ chối USER Access Token! Hệ thống chỉ chấp nhận PAGE Access Token (debug_token.data.type = PAGE). Hướng dẫn lấy Page Access Token: mở Meta Graph API Explorer → chọn đúng ứng dụng → tại mục "User or Page" chọn "Page Access Tokens" → chọn Fanpage cần kết nối → bấm Generate Access Token rồi dán lại.'
            : isAppTok
              ? 'Từ chối APP Access Token! Hệ thống chỉ chấp nhận PAGE Access Token của Fanpage (debug_token.data.type = PAGE).'
              : `Loại Token không hợp lệ (${tokenType || 'UNKNOWN'}). Hệ thống chỉ chấp nhận PAGE Access Token (type = PAGE).`;
          return {
            ok: false,
            connection_status: 'TOKEN_INVALID',
            page_id: returnedPageId || pageId,
            profile_id: profileId,
            page_name: String(pageData.name || ''),
            page_url: String(pageData.link || ''),
            avatar: null,
            followers_count: null,
            graph_api_version: version,
            meta_app_id: resolvedAppId,
            token_type: tokenType,
            is_valid: true,
            token_never_expires: tokenNeverExpires,
            scopes_verified: scopesVerified,
            granted_scopes: grantedScopes,
            granular_scopes: granularScopes,
            token_expires_at: tokenExpiresAt,
            data_access_expires_at: dataAccessExpiresAt,
            debug_token_checked: true,
            debug_token_error: errMsg,
            debug_token_error_code: errCode,
            warnings: [errMsg],
            error_message: errMsg,
          };
        }

        // Strict validation #3: App ID must match configured Meta App ID
        if (expectedAppId && returnedAppId && returnedAppId !== expectedAppId) {
          const errMsg = `App ID của Token (${returnedAppId}) không khớp với Meta App ID đã cấu hình (${expectedAppId}). Token cũ vẫn được giữ nguyên.`;
          return {
            ok: false,
            connection_status: 'TOKEN_INVALID',
            page_id: returnedPageId || pageId,
            profile_id: profileId,
            page_name: String(pageData.name || ''),
            page_url: String(pageData.link || ''),
            avatar: null,
            followers_count: null,
            graph_api_version: version,
            meta_app_id: resolvedAppId,
            token_type: tokenType,
            is_valid: true,
            token_never_expires: tokenNeverExpires,
            scopes_verified: scopesVerified,
            granted_scopes: grantedScopes,
            granular_scopes: granularScopes,
            token_expires_at: tokenExpiresAt,
            data_access_expires_at: dataAccessExpiresAt,
            debug_token_checked: true,
            debug_token_error: errMsg,
            debug_token_error_code: 'APP_ID_MISMATCH',
            warnings: [errMsg],
            error_message: errMsg,
          };
        }

        // Strict validation #4: Page ID (profile_id) must match configured Page ID
        if (profileId && profileId !== (returnedPageId || pageId)) {
          const errMsg = `Page ID của Token (${profileId}) không khớp với Page ID đã cấu hình (${returnedPageId || pageId}). Token cũ vẫn được giữ nguyên.`;
          return {
            ok: false,
            connection_status: 'TOKEN_INVALID',
            page_id: returnedPageId || pageId,
            profile_id: profileId,
            page_name: String(pageData.name || ''),
            page_url: String(pageData.link || ''),
            avatar: null,
            followers_count: null,
            graph_api_version: version,
            meta_app_id: resolvedAppId,
            token_type: tokenType,
            is_valid: true,
            token_never_expires: tokenNeverExpires,
            scopes_verified: scopesVerified,
            granted_scopes: grantedScopes,
            granular_scopes: granularScopes,
            token_expires_at: tokenExpiresAt,
            data_access_expires_at: dataAccessExpiresAt,
            debug_token_checked: true,
            debug_token_error: errMsg,
            debug_token_error_code: 'PAGE_ID_MISMATCH',
            warnings: [errMsg],
            error_message: errMsg,
          };
        }

        if (dataAccessExpiresAt && new Date(dataAccessExpiresAt).getTime() <= Date.now()) {
          return {
            ok: false,
            connection_status: 'TOKEN_EXPIRED',
            page_id: returnedPageId || pageId,
            profile_id: profileId,
            page_name: String(pageData.name || ''),
            page_url: String(pageData.link || ''),
            avatar: null,
            followers_count: null,
            graph_api_version: version,
            meta_app_id: resolvedAppId,
            token_type: tokenType,
            is_valid: true,
            token_never_expires: tokenNeverExpires,
            scopes_verified: scopesVerified,
            granted_scopes: grantedScopes,
            granular_scopes: granularScopes,
            token_expires_at: tokenExpiresAt,
            data_access_expires_at: dataAccessExpiresAt,
            debug_token_checked: true,
            debug_token_error: 'Thời hạn truy cập dữ liệu (Data Access) của Token đã hết hạn.',
            debug_token_error_code: 'TOKEN_EXPIRED',
            warnings: ['Thời hạn truy cập dữ liệu (data_access_expires_at) đã hết hạn.'],
            error_message: 'Thời hạn truy cập dữ liệu (Data Access) của Token đã hết hạn.',
          };
        }
      } catch (err) {
        const gErr = err instanceof FacebookGraphError ? err : null;
        const rawMsg = err instanceof Error ? redactToken(err.message) : 'Lỗi gọi debug_token';
        const isSecretErr =
          gErr !== null &&
          (['100', '101', '190'].includes(gErr.code) ||
            /app secret|client secret|invalid.*access_token|application/i.test(rawMsg));
        debugTokenErrorCode = isSecretErr ? 'META_APP_SECRET_INVALID' : 'META_API_ERROR';
        debugTokenError = isSecretErr
          ? `Sai Meta App Secret hoặc App ID không khớp với ứng dụng (${rawMsg}).`
          : `Lỗi kết nối Meta khi gọi debug_token: ${rawMsg}`;
        warnings.push(debugTokenError);
        if (params.requireDebugToken) {
          return {
            ok: false,
            connection_status: 'CONNECTION_ERROR',
            page_id: returnedPageId || pageId,
            profile_id: '',
            page_name: String(pageData.name || ''),
            page_url: String(pageData.link || ''),
            avatar: null,
            followers_count: null,
            graph_api_version: version,
            meta_app_id: resolvedAppId,
            token_type: '',
            is_valid: null,
            token_never_expires: false,
            scopes_verified: false,
            granted_scopes: [],
            granular_scopes: [],
            token_expires_at: null,
            data_access_expires_at: null,
            debug_token_checked: false,
            debug_token_error: debugTokenError,
            debug_token_error_code: debugTokenErrorCode,
            warnings,
            error_code: gErr?.code || '',
            error_subcode: gErr?.subcode || '',
            error_message: debugTokenError,
            fbtrace_id: gErr?.fbtraceId || '',
          };
        }
      }
    }

    // 3. Fallback token_type detection via /me?metadata=1 (official Meta metadata.type)
    //    NEVER guesses USER_OR_OTHER! Leaves token_type empty ("Chưa xác minh") if uncertain.
    if (!tokenType) {
      try {
        const meUrl = new URL(`${this.baseUrl(version)}/me`);
        meUrl.searchParams.set('fields', 'id,name');
        meUrl.searchParams.set('metadata', '1');
        meUrl.searchParams.set('access_token', accessToken);
        const meData = await this.requestJson<{
          id?: string;
          name?: string;
          metadata?: { type?: string };
        }>(meUrl.toString(), { method: 'GET' });

        const metaType = String(meData.metadata?.type || '').toLowerCase();
        if (metaType === 'page' || (meData.id && meData.id === returnedPageId)) {
          tokenType = 'PAGE';
        } else if (metaType === 'user') {
          const userErr =
            'Từ chối USER Access Token! Hệ thống chỉ chấp nhận PAGE Access Token. Hướng dẫn: vào Meta Graph API Explorer → chọn đúng ứng dụng → tại mục "User or Page" chọn "Page Access Tokens" → chọn Fanpage → bấm Generate Access Token rồi dán lại.';
          return {
            ok: false,
            connection_status: 'TOKEN_INVALID',
            page_id: returnedPageId || pageId,
            profile_id: '',
            page_name: String(pageData.name || ''),
            page_url: String(pageData.link || ''),
            avatar: null,
            followers_count: null,
            graph_api_version: version,
            meta_app_id: resolvedAppId,
            token_type: 'USER',
            is_valid: true,
            token_never_expires: false,
            scopes_verified: false,
            granted_scopes: [],
            granular_scopes: [],
            token_expires_at: null,
            data_access_expires_at: null,
            debug_token_checked: false,
            debug_token_error: userErr,
            debug_token_error_code: 'USER_TOKEN_REJECTED',
            warnings: [userErr],
            error_message: userErr,
          };
        }
      } catch {
        // Non-fatal; keep tokenType empty ("Chưa xác minh")
      }
    }

    if (!debugChecked) {
      warnings.push(
        'Chưa xác minh debug_token (cần cấu hình Meta App Secret phía backend để đọc chính xác is_valid, expires_at, data_access_expires_at và scopes).',
      );
    }

    const pictureObj = pageData.picture as { data?: { url?: string } } | undefined;
    const avatar = pictureObj?.data?.url || null;
    const followersRaw =
      typeof pageData.followers_count === 'number'
        ? pageData.followers_count
        : typeof pageData.fan_count === 'number'
          ? pageData.fan_count
          : null;

    const expiryWarns = computeExpiryWarnings({
      token_expires_at: tokenExpiresAt,
      data_access_expires_at: dataAccessExpiresAt,
      connection_status: 'CONNECTED',
      is_valid: isValid,
    });

    return {
      ok: true,
      connection_status: 'CONNECTED',
      page_id: returnedPageId || pageId,
      profile_id: profileId,
      page_name: String(pageData.name || ''),
      page_url: String(pageData.link || ''),
      avatar,
      followers_count: followersRaw,
      graph_api_version: version,
      meta_app_id: resolvedAppId,
      token_type: tokenType,
      is_valid: isValid,
      token_never_expires: tokenNeverExpires,
      scopes_verified: scopesVerified,
      granted_scopes: grantedScopes,
      granular_scopes: granularScopes,
      token_expires_at: tokenExpiresAt,
      data_access_expires_at: dataAccessExpiresAt,
      debug_token_checked: debugChecked,
      ...(debugTokenError ? { debug_token_error: debugTokenError } : {}),
      ...(debugTokenErrorCode ? { debug_token_error_code: debugTokenErrorCode } : {}),
      warnings: [...warnings, ...expiryWarns],
    };
  }

  /**
   * Verify a published post via Graph API to obtain permalink_url and visibility_verified.
   */
  async verifyPost(params: {
    postId: string;
    accessToken: string;
    graphApiVersion?: string;
  }): Promise<{ permalink_url: string; visibility_verified: boolean }> {
    const version = normalizeGraphApiVersion(params.graphApiVersion || this.graphVersion);
    try {
      const url = new URL(`${this.baseUrl(version)}/${encodeURIComponent(params.postId)}`);
      url.searchParams.set('fields', 'id,permalink_url,is_published');
      url.searchParams.set('access_token', params.accessToken);
      const res = await this.requestJson<{
        id?: string;
        permalink_url?: string;
        is_published?: boolean;
      }>(url.toString(), { method: 'GET', timeoutMs: 12_000 });
      return {
        permalink_url:
          res.permalink_url || `https://www.facebook.com/${params.postId}`,
        visibility_verified: Boolean(res.id) && res.is_published !== false,
      };
    } catch {
      return {
        permalink_url: `https://www.facebook.com/${params.postId}`,
        visibility_verified: false,
      };
    }
  }

  /**
   * Publish text-only post to /{pageId}/feed.
   */
  async publishText(params: {
    pageId: string;
    accessToken: string;
    message: string;
    link?: string;
    graphApiVersion?: string;
  }): Promise<FacebookPublishResponse> {
    const version = normalizeGraphApiVersion(params.graphApiVersion || this.graphVersion);
    const body = new URLSearchParams();
    body.set('message', params.message);
    if (params.link) {
      assertSafePublicMediaUrl(params.link);
      body.set('link', params.link);
    }
    body.set('access_token', params.accessToken);

    const res = await this.requestJson<{ id?: string }>(
      `${this.baseUrl(version)}/${encodeURIComponent(params.pageId)}/feed`,
      { method: 'POST', body },
    );
    const postId = String(res.id || '');
    if (!postId) {
      throw new FacebookGraphError({ message: 'Meta Graph API không trả về post_id.' });
    }
    const verified = await this.verifyPost({
      postId,
      accessToken: params.accessToken,
      graphApiVersion: version,
    });
    return { external_id: postId, ...verified };
  }

  private resolveLocalUploadPath(mediaUrl: string, localUploadDir?: string): string | null {
    if (!localUploadDir) return null;
    const root = path.resolve(localUploadDir);
    const clean = String(mediaUrl || '').split('?')[0].trim();
    if (!clean || /^https?:\/\//i.test(clean)) return null;

    if (path.isAbsolute(clean)) {
      const abs = path.resolve(clean);
      if (abs.startsWith(root + path.sep)) return abs;
    }

    const stripped = clean
      .replace(/^\/?api\/uploads\//i, '')
      .replace(/^\/?uploads\//i, '')
      .replace(/^\/?api\/social-media\//i, 'social/');
    const candidate = path.resolve(root, stripped);
    if (candidate.startsWith(root + path.sep)) return candidate;
    return null;
  }

  private async uploadLocalOrRemotePhoto(params: {
    pageId: string;
    accessToken: string;
    mediaUrl: string;
    caption?: string;
    published: boolean;
    localUploadDir?: string;
    graphApiVersion?: string;
  }): Promise<{ id: string; post_id?: string }> {
    const version = normalizeGraphApiVersion(params.graphApiVersion || this.graphVersion);
    const endpoint = `${this.baseUrl(version)}/${encodeURIComponent(params.pageId)}/photos`;

    const localPath = this.resolveLocalUploadPath(params.mediaUrl, params.localUploadDir);
    if (localPath) {
      const fileName = path.basename(localPath);
      const buf = await fs.readFile(localPath);
      const ext = path.extname(fileName).toLowerCase();
      const mime =
        ext === '.png'
          ? 'image/png'
          : ext === '.webp'
            ? 'image/webp'
            : ext === '.gif'
              ? 'image/gif'
              : 'image/jpeg';
      validateUploadMedia(mime, buf.byteLength);
      const form = new FormData();
      form.append('source', new Blob([buf], { type: mime }), fileName);
      if (params.caption) form.append('caption', params.caption);
      form.append('published', params.published ? 'true' : 'false');
      form.append('access_token', params.accessToken);
      const res = await this.requestJson<{ id?: string; post_id?: string }>(endpoint, {
        method: 'POST',
        body: form,
      });
      if (!res.id) throw new FacebookGraphError({ message: 'Không tải được ảnh lên Facebook.' });
      return { id: String(res.id), post_id: res.post_id ? String(res.post_id) : undefined };
    }

    assertSafePublicMediaUrl(params.mediaUrl);
    const body = new URLSearchParams();
    body.set('url', params.mediaUrl);
    if (params.caption) body.set('caption', params.caption);
    body.set('published', params.published ? 'true' : 'false');
    body.set('access_token', params.accessToken);
    const res = await this.requestJson<{ id?: string; post_id?: string }>(endpoint, {
      method: 'POST',
      body,
    });
    if (!res.id) throw new FacebookGraphError({ message: 'Không tải được ảnh URL lên Facebook.' });
    return { id: String(res.id), post_id: res.post_id ? String(res.post_id) : undefined };
  }

  /**
   * Publish single photo post to /{pageId}/photos.
   */
  async publishSinglePhoto(params: {
    pageId: string;
    accessToken: string;
    message: string;
    mediaUrl: string;
    localUploadDir?: string;
    graphApiVersion?: string;
  }): Promise<FacebookPublishResponse> {
    const version = normalizeGraphApiVersion(params.graphApiVersion || this.graphVersion);
    const res = await this.uploadLocalOrRemotePhoto({
      pageId: params.pageId,
      accessToken: params.accessToken,
      mediaUrl: params.mediaUrl,
      caption: params.message,
      published: true,
      localUploadDir: params.localUploadDir,
      graphApiVersion: version,
    });
    const postId = res.post_id || res.id;
    const verified = await this.verifyPost({
      postId,
      accessToken: params.accessToken,
      graphApiVersion: version,
    });
    return { external_id: postId, ...verified };
  }

  /**
   * Publish multi-photo post: upload each photo with published=false, then attach to /{pageId}/feed.
   */
  async publishMultiPhoto(params: {
    pageId: string;
    accessToken: string;
    message: string;
    mediaUrls: string[];
    localUploadDir?: string;
    graphApiVersion?: string;
  }): Promise<FacebookPublishResponse> {
    const version = normalizeGraphApiVersion(params.graphApiVersion || this.graphVersion);
    const photoIds: string[] = [];
    for (const url of params.mediaUrls.slice(0, 10)) {
      const uploaded = await this.uploadLocalOrRemotePhoto({
        pageId: params.pageId,
        accessToken: params.accessToken,
        mediaUrl: url,
        published: false,
        localUploadDir: params.localUploadDir,
        graphApiVersion: version,
      });
      photoIds.push(uploaded.id);
    }

    const body = new URLSearchParams();
    body.set('message', params.message);
    photoIds.forEach((pid, idx) => {
      body.set(`attached_media[${idx}]`, JSON.stringify({ media_fbid: pid }));
    });
    body.set('access_token', params.accessToken);

    const res = await this.requestJson<{ id?: string }>(
      `${this.baseUrl(version)}/${encodeURIComponent(params.pageId)}/feed`,
      { method: 'POST', body },
    );
    const postId = String(res.id || '');
    if (!postId) throw new FacebookGraphError({ message: 'Không đăng được bài nhiều ảnh.' });
    const verified = await this.verifyPost({
      postId,
      accessToken: params.accessToken,
      graphApiVersion: version,
    });
    return { external_id: postId, ...verified };
  }

  /**
   * Publish video post to /{pageId}/videos.
   */
  async publishVideo(params: {
    pageId: string;
    accessToken: string;
    title?: string;
    description: string;
    mediaUrl: string;
    localUploadDir?: string;
    graphApiVersion?: string;
  }): Promise<FacebookPublishResponse> {
    const version = normalizeGraphApiVersion(params.graphApiVersion || this.graphVersion);
    const endpoint = `${this.baseUrl(version)}/${encodeURIComponent(params.pageId)}/videos`;

    let res: { id?: string };
    const localVideoPath = this.resolveLocalUploadPath(params.mediaUrl, params.localUploadDir);
    if (localVideoPath) {
      const fileName = path.basename(localVideoPath);
      const buf = await fs.readFile(localVideoPath);
      validateUploadMedia('video/mp4', buf.byteLength);
      const form = new FormData();
      form.append('source', new Blob([buf], { type: 'video/mp4' }), fileName);
      if (params.title) form.append('title', params.title);
      form.append('description', params.description);
      form.append('access_token', params.accessToken);
      res = await this.requestJson<{ id?: string }>(endpoint, {
        method: 'POST',
        body: form,
        timeoutMs: VIDEO_TIMEOUT_MS,
      });
    } else {
      assertSafePublicMediaUrl(params.mediaUrl);
      const body = new URLSearchParams();
      body.set('file_url', params.mediaUrl);
      if (params.title) body.set('title', params.title);
      body.set('description', params.description);
      body.set('access_token', params.accessToken);
      res = await this.requestJson<{ id?: string }>(endpoint, {
        method: 'POST',
        body,
        timeoutMs: VIDEO_TIMEOUT_MS,
      });
    }

    const postId = String(res.id || '');
    if (!postId) throw new FacebookGraphError({ message: 'Không đăng được video lên Facebook.' });
    const verified = await this.verifyPost({
      postId,
      accessToken: params.accessToken,
      graphApiVersion: version,
    });
    return { external_id: postId, ...verified };
  }

  /**
   * Sync published posts from /{pageId}/posts with pagination.
   */
  async syncPagePosts(params: {
    pageId: string;
    accessToken: string;
    graphApiVersion?: string;
    limit?: number;
    maxPages?: number;
  }): Promise<FacebookSyncedPostItem[]> {
    const version = normalizeGraphApiVersion(params.graphApiVersion || this.graphVersion);
    const limit = Math.min(Math.max(params.limit ?? 25, 1), 50);
    const maxPages = Math.min(Math.max(params.maxPages ?? 2, 1), 5);

    const items: FacebookSyncedPostItem[] = [];
    let nextUrl: string | null = (() => {
      const u = new URL(`${this.baseUrl(version)}/${encodeURIComponent(params.pageId)}/posts`);
      u.searchParams.set(
        'fields',
        'id,message,created_time,permalink_url,full_picture,attachments{media{image{src}},subattachments{media{image{src}}}},shares,likes.summary(true),comments.summary(true)',
      );
      u.searchParams.set('limit', String(limit));
      u.searchParams.set('access_token', params.accessToken);
      return u.toString();
    })();

    let pageCount = 0;
    while (nextUrl && pageCount < maxPages) {
      pageCount += 1;
      const pageResp: {
        data?: Array<Record<string, unknown>>;
        paging?: { next?: string };
      } = await this.requestJson<{
        data?: Array<Record<string, unknown>>;
        paging?: { next?: string };
      }>(nextUrl, { method: 'GET' });

      for (const row of pageResp.data || []) {
        const id = String(row.id || '').trim();
        if (!id) continue;
        const likesSummary = (row.likes as { summary?: { total_count?: number } } | undefined)
          ?.summary;
        const commentsSummary = (
          row.comments as { summary?: { total_count?: number } } | undefined
        )?.summary;
        const sharesObj = row.shares as { count?: number } | undefined;
        const mediaSet = new Set<string>();
        if (typeof row.full_picture === 'string' && row.full_picture.trim()) {
          mediaSet.add(row.full_picture.trim());
        }
        const attData = (
          row.attachments as {
            data?: Array<{
              media?: { image?: { src?: string } };
              subattachments?: { data?: Array<{ media?: { image?: { src?: string } } }> };
            }>;
          } | undefined
        )?.data;
        if (Array.isArray(attData)) {
          for (const att of attData) {
            if (att?.media?.image?.src) mediaSet.add(att.media.image.src);
            for (const sub of att?.subattachments?.data || []) {
              if (sub?.media?.image?.src) mediaSet.add(sub.media.image.src);
            }
          }
        }
        items.push({
          external_id: id,
          message: String(row.message || ''),
          created_time: String(row.created_time || new Date().toISOString()),
          permalink_url: String(
            row.permalink_url || `https://www.facebook.com/${id}`,
          ),
          media_urls: Array.from(mediaSet),
          likes_count: Number(likesSummary?.total_count ?? 0),
          comments_count: Number(commentsSummary?.total_count ?? 0),
          shares_count: Number(sharesObj?.count ?? 0),
        });
      }
      nextUrl = pageResp.paging?.next || null;
    }

    return items;
  }
}
