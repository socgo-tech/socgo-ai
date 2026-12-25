import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { config } from '../config.js';
import { AppError } from '../utils/errors.js';
import { decideSideEffect } from '../sandbox/executionGuard.js';
import {
  evaluateExecutionPolicy,
  type PolicyEntryPoint,
  type ServerVerifiedSubject,
} from '../policy/policyEngine.js';
import {
  buildExecutionSnapshot,
  computeExecutionSnapshotDigest,
  detectInternalInstructionsInSnapshot,
  isUuidString,
  resolveStoredApprovalRecord,
  verifyExecutionApprovalBinding,
  type StoredApprovalRecord,
} from '../policy/approvalBinding.js';
import {
  mergeStrictQuotaRules,
  recheckLiveQuotaLimits,
  runControlledExternalExecution,
  type ExecutionMode,
  type ExecutionQuotaRules,
} from '../execution/idempotencyEngine.js';
import { readEmergencyStopState, type EmergencyStopState } from '../emergency/emergencyService.js';
import type { EnvironmentPolicy } from '../sandbox/envPolicy.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { emailRepo } from './emailRepo.js';
import type { EmailAccount } from './types.js';

export function buildTemplateVariables(params: {
  email: string;
  name?: string;
  customVars?: Record<string, string>;
}): Record<string, string> {
  const fullName = (params.name || '').trim() || params.email.split('@')[0] || 'Anh/Chị';
  const parts = fullName.split(/\s+/);
  const firstName = parts[parts.length - 1] || fullName;
  return {
    email: params.email,
    ten: firstName,
    ho_ten: fullName,
    name: fullName,
    cong_ty: params.customVars?.company || params.customVars?.cong_ty || '',
    sdt: params.customVars?.phone || params.customVars?.sdt || '',
    ...(params.customVars || {}),
  };
}

export function renderTemplateString(template: string, vars: Record<string, string>): string {
  return (template || '').replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key) => {
    const val = vars[key];
    return val !== undefined && val !== '' ? val : key === 'ten' ? 'Anh/Chị' : '';
  });
}

export function ensureHtmlBody(rawBody: string): string {
  const trimmed = (rawBody || '').trim();
  if (!trimmed) return '<p></p>';
  if (/<(p|div|br|table|ul|ol|h[1-6]|html|body)\b/i.test(trimmed)) {
    return trimmed;
  }
  const escaped = trimmed
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return escaped
    .split(/\n{2,}/)
    .map((para) => `<p style="margin:0 0 12px 0;line-height:1.6;">${para.replace(/\n/g, '<br/>')}</p>`)
    .join('');
}

export function stripHtmlToText(html: string): string {
  return (html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function resolvePublicTrackingBase(savedBaseUrl?: string): string {
  const clean = (savedBaseUrl || '').trim().replace(/\/+$/, '');
  if (clean) return clean;
  return (config.corsOrigin || 'http://localhost:5175').replace(/\/+$/, '');
}

export function injectTrackingIntoHtml(params: {
  html: string;
  signatureHtml?: string;
  trackingToken: string;
  trackingBaseUrl: string;
  trackOpens: boolean;
  trackClicks: boolean;
  includeUnsubscribe?: boolean;
}): string {
  let body = params.html;

  if (params.trackClicks && params.trackingBaseUrl) {
    body = body.replace(
      /(<a\b[^>]*\bhref\s*=\s*["'])(https?:\/\/[^"']+)(["'][^>]*>)/gi,
      (_match, prefix, url, suffix) => {
        if (url.includes('/api/email/t/')) return `${prefix}${url}${suffix}`;
        const trackedUrl = `${params.trackingBaseUrl}/api/email/t/c/${encodeURIComponent(
          params.trackingToken
        )}?url=${encodeURIComponent(url)}`;
        return `${prefix}${trackedUrl}${suffix}`;
      }
    );
  }

  const sig = params.signatureHtml?.trim()
    ? `<div style="margin-top:20px;padding-top:12px;border-top:1px solid #e2e8f0;color:#475569;font-size:13px;">${ensureHtmlBody(
        params.signatureHtml
      )}</div>`
    : '';

  const unsub =
    params.includeUnsubscribe && params.trackingBaseUrl
      ? `<p style="margin:18px 0 0 0;font-size:11px;color:#94a3b8;">Nếu anh/chị không muốn tiếp tục nhận email từ chúng tôi, vui lòng <a href="${params.trackingBaseUrl}/api/email/t/u/${encodeURIComponent(
          params.trackingToken
        )}" style="color:#64748b;text-decoration:underline;">hủy đăng ký tại đây</a>.</p>`
      : '';

  const pixel =
    params.trackOpens && params.trackingBaseUrl
      ? `<img src="${params.trackingBaseUrl}/api/email/t/o/${encodeURIComponent(
          params.trackingToken
        )}.gif" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0;opacity:0;" />`
      : '';

  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#0f172a;">${body}${sig}${unsub}${pixel}</div>`;
}

export async function verifyEmailCredentials(opts: {
  email: string;
  password: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
}): Promise<{ smtpOk: boolean; imapOk: boolean; message: string }> {
  // Step 05/48: Final execution guard BEFORE opening any SMTP/IMAP verification connection
  const guard = decideSideEffect({
    channel: 'connection_test',
    action: 'email_verify_connection',
    targetId: opts.email,
    hasSimulatedAdapter: true,
  });
  if (guard.decision === 'BLOCKED') {
    return {
      smtpOk: false,
      imapOk: false,
      message: `Chặn kiểm tra kết nối SMTP/IMAP theo chính sách môi trường (${guard.reason}).`,
    };
  }
  if (guard.decision === 'SIMULATED') {
    return {
      smtpOk: true,
      imapOk: true,
      message: `MÔ PHỎNG (${guard.trace_id}) — Không kết nối SMTP/IMAP thật.`,
    };
  }

  const transporter = nodemailer.createTransport({
    host: opts.smtpHost,
    port: opts.smtpPort,
    secure: opts.smtpSecure,
    auth: {
      user: opts.email,
      pass: opts.password,
    },
    connectionTimeout: 12000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });

  await transporter.verify();

  const imap = new ImapFlow({
    host: opts.imapHost,
    port: opts.imapPort,
    secure: opts.imapSecure,
    auth: {
      user: opts.email,
      pass: opts.password,
    },
    logger: false,
  });

  await imap.connect();
  try {
    await imap.mailboxOpen('INBOX');
  } finally {
    await imap.logout().catch(() => {});
  }

  return {
    smtpOk: true,
    imapOk: true,
    message: 'Đã xác thực thành công cả SMTP (gửi) và IMAP (nhận phản hồi).',
  };
}

export async function sendAccountEmail(params: {
  account: EmailAccount;
  to: string;
  subject: string;
  html: string;
  text?: string;
  mediaRefs?: string[];
  inReplyTo?: string | null;
  references?: string[];
  messageId?: string;
  /** Optional server-verified authorization context (never from untrusted client body) */
  policyContext?: {
    entryPoint?: PolicyEntryPoint;
    action?: 'email.manual_send' | 'email.campaign_send' | 'email.auto_reply';
    subject?: ServerVerifiedSubject;
    approvalStatus?: 'none' | 'pending' | 'approved' | 'rejected' | 'changes_requested';
    approvalId?: string | null;
    requiresApproval?: boolean;
    /** Step 07.2 (R01/R05): Business entity binding (e.g. email_campaign + campaignId) */
    entityType?: string;
    entityId?: string;
    /** Step 07/48: Optional schedule timestamp & server approval record for strict version-binding */
    scheduledAt?: string | null;
    approvedRecordOverride?: StoredApprovalRecord | null;
    /** Deprecated in B07.1: version-binding is always mandatory for approval-required sends */
    enforceVersionBinding?: boolean;
    emergencyStopStateOverride?: EmergencyStopState;
    policyOverride?: EnvironmentPolicy;
    /** Step 08 & 08.1/48: Idempotency, quota/cooldown/budget & incident control */
    executionControl?: {
      businessRunKey?: string;
      workerId?: string;
      leaseTtlMs?: number;
      taskId?: string | null;
      quota?: ExecutionQuotaRules;
      retryGrantId?: string;
      retryGrantToken?: string;
      allowAuthorizedRetry?: boolean;
      expectedIdempotencyId?: string;
      expectedIdempotencyKey?: string;
      expectedSourceAttemptNo?: number;
      executionModeOverride?: ExecutionMode;
      transportOverride?: (mail: Record<string, unknown>) => Promise<{ messageId?: string }>;
    };
  };
}): Promise<{ messageId: string }> {
  const isTestEnv = Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test';
  const readLiveEmailPausedFailClosed = async (): Promise<boolean> => {
    try {
      const s = await emailRepo.getEmailSettings();
      return Boolean(s.email_global_paused);
    } catch (err) {
      if (!config.databaseUrl && isTestEnv && /DATABASE_URL/i.test(String(err))) {
        return false;
      }
      throw new AppError(
        `Chặn gửi email (PAUSE_STATE_UNVERIFIED): Không xác minh được trạng thái tạm dừng kênh Email (${err instanceof Error ? err.message : String(err)}).`,
        503,
        'PAUSE_STATE_UNVERIFIED',
      );
    }
  };

  // Step 06 & 07.1/48: Backend Policy Engine + MANDATORY Version-Bound Approval + Leak Check BEFORE SMTP
  const emergencyState: EmergencyStopState =
    (isTestEnv ? params.policyContext?.emergencyStopStateOverride : undefined) ??
    (await readEmergencyStopState()).state;

  const accountCompanyId = String(params.account?.company_id || '').trim();
  const emailAccStatus = String(params.account?.status || '').toLowerCase();
  const accountActive = Boolean(
    params.account?.id &&
      accountCompanyId &&
      !['disabled', 'error', 'paused'].includes(emailAccStatus),
  );
  if (!params.account?.id || !accountCompanyId) {
    throw new AppError(
      'Chặn gửi email theo chính sách Backend (ACCOUNT_OUT_OF_SCOPE): Tài khoản gửi email chưa được xác minh doanh nghiệp sở hữu.',
      403,
      'ACCOUNT_OUT_OF_SCOPE',
    );
  }
  if (!accountActive) {
    throw new AppError(
      `Chặn gửi email theo chính sách Backend (PERMISSION_REVOKED): Tài khoản gửi email đang ở trạng thái ${emailAccStatus || 'không hoạt động'}.`,
      403,
      'PERMISSION_REVOKED',
    );
  }
  // B08.2 (F05): Fail-closed live channel-level pause check across ALL entry points (manual, scheduler, auto-reply, retry!)
  if (await readLiveEmailPausedFailClosed()) {
    throw new AppError(
      'Chặn gửi email (CHANNEL_PAUSED): Kênh Email đang ở trạng thái tạm dừng toàn cục.',
      409,
      'CHANNEL_PAUSED',
    );
  }

  const subject: ServerVerifiedSubject | null = params.policyContext?.subject ?? null;
  const action = params.policyContext?.action ?? 'email.campaign_send';

  // F01 + F05 + R01: ALWAYS construct structured email snapshot (separate subject, plain text, HTML, ordered media, entity binding)
  const currentSnapshot = buildExecutionSnapshot({
    action,
    channel: 'email',
    entityType: params.policyContext?.entityType,
    entityId: params.policyContext?.entityId,
    senderAccountId: params.account.id,
    targetIds: [params.to],
    emailSubject: params.subject,
    emailText: params.text ?? '',
    emailHtml: params.html,
    mediaRefs: params.mediaRefs || [],
    scheduledAt: params.policyContext?.scheduledAt ?? null,
  });

  // F01 item 8: Check leaked internal instructions across ALL email flows (including Director manual & auto-reply)
  const leakCheck = detectInternalInstructionsInSnapshot(currentSnapshot);
  if (!leakCheck.clean) {
    throw new AppError(
      `Chặn gửi email (INTERNAL_INSTRUCTIONS_LEAKED): Nội dung chứa chỉ dẫn nội bộ (${leakCheck.matchedSignals.join(', ')}).`,
      400,
      'INTERNAL_INSTRUCTIONS_LEAKED',
    );
  }

  // F06: Read authoritative approval record from PostgreSQL when DATABASE_URL is set (fail-closed on DB error)
  let resolvedApprovedRecord: StoredApprovalRecord | null = null;
  try {
    resolvedApprovedRecord = await resolveStoredApprovalRecord(
      params.policyContext?.approvalId,
      params.policyContext?.approvedRecordOverride,
    );
  } catch (dbErr) {
    throw new AppError(
      `Chặn gửi email (POLICY_LOOKUP_ERROR): Không đọc được bản ghi phê duyệt từ cơ sở dữ liệu (${dbErr instanceof Error ? dbErr.message : String(dbErr)}).`,
      503,
      'POLICY_LOOKUP_ERROR',
    );
  }

  const policyCheck = evaluateExecutionPolicy({
    entryPoint: params.policyContext?.entryPoint ?? 'scheduler',
    action,
    subject,
    resource: {
      companyId: config.defaultCompanyId,
      resourceOwnerCompanyId: accountCompanyId,
      senderAccountId: params.account.id,
      targetId: params.to,
      serverAutonomy: 'red',
    },
    approval: {
      requiresApproval: params.policyContext?.requiresApproval,
      approvalStatus: params.policyContext?.approvalStatus ?? 'none',
      approvalId: params.policyContext?.approvalId ?? null,
      currentSnapshot,
      approvedRecordOverride: resolvedApprovedRecord,
      expectedEntityType: params.policyContext?.entityType,
      expectedEntityId: params.policyContext?.entityId,
    },
    emergencyStopState: emergencyState,
    policyOverride: params.policyContext?.policyOverride,
  });
  if (policyCheck.decision === 'DENY') {
    throw new AppError(
      `Chặn gửi email theo chính sách Backend (${policyCheck.reason_code}): ${policyCheck.message}`,
      403,
      policyCheck.reason_code,
    );
  }
  if (policyCheck.decision === 'REQUIRE_APPROVAL') {
    throw new AppError(
      `Email đang chờ phê duyệt trước khi gửi (${policyCheck.reason_code}): ${policyCheck.message}`,
      400,
      policyCheck.reason_code,
    );
  }

  // Step 05/48: Final execution guard BEFORE opening any real SMTP send connection
  const guard = decideSideEffect({
    channel: 'email',
    action: 'smtp_send',
    targetId: params.to,
    traceId: policyCheck.trace_id,
    emergencyStop: emergencyState !== 'inactive',
    hasPermission: true,
    hasSimulatedAdapter: true,
    policyOverride: params.policyContext?.policyOverride,
  });
  if (guard.decision === 'BLOCKED') {
    throw new AppError(
      `Chặn gửi email theo chính sách môi trường (${guard.reason}).`,
      403,
      'SANDBOX_BLOCKED'
    );
  }
  const approvalDigest = computeExecutionSnapshotDigest(currentSnapshot);
  const execCtrl = params.policyContext?.executionControl;
  if (guard.decision === 'SIMULATED' && !execCtrl?.transportOverride && !execCtrl?.retryGrantId) {
    return {
      messageId: `<sim_email_${guard.trace_id}@sandbox.local>`,
    };
  }

  const businessRunKey =
    execCtrl?.businessRunKey ||
    (params.policyContext?.entityId
      ? `${params.policyContext.entityType || 'email'}:${params.policyContext.entityId}:to:${params.to.toLowerCase()}`
      : `direct_email:${params.to.toLowerCase()}:${approvalDigest.slice(0, 16)}`);

  // B08.2 (F08): Server-authoritative daily quota — callers can ONLY tighten, NEVER raise or bypass (especially 0!)
  const derivedAccountLimit =
    typeof params.account.daily_limit === 'number' && Number.isFinite(params.account.daily_limit)
      ? params.account.daily_limit
      : undefined;
  const effectiveQuota = mergeStrictQuotaRules(
    derivedAccountLimit !== undefined ? { accountDailyLimit: derivedAccountLimit } : undefined,
    execCtrl?.quota,
  );
  const effectiveExecMode: ExecutionMode | undefined =
    execCtrl?.executionModeOverride ??
    (guard.decision === 'SIMULATED' && !execCtrl?.transportOverride ? 'simulated' : undefined);

  let liveAccountForSend = params.account;

  return runControlledExternalExecution<{ messageId: string }>({
    companyId: accountCompanyId,
    action,
    channel: 'email',
    senderAccountId: params.account.id,
    targetId: params.to.toLowerCase(),
    taskId: execCtrl?.taskId ?? null,
    approvalId: params.policyContext?.approvalId ?? null,
    approvalDigest,
    entityType: params.policyContext?.entityType || 'email_send',
    entityId: params.policyContext?.entityId || '',
    businessRunKey,
    workerId: execCtrl?.workerId || 'email-service',
    leaseTtlMs: execCtrl?.leaseTtlMs,
    quota: effectiveQuota,
    retryGrantId: execCtrl?.retryGrantId,
    retryGrantToken: execCtrl?.retryGrantToken,
    allowAuthorizedRetry: execCtrl?.allowAuthorizedRetry,
    expectedIdempotencyId: execCtrl?.expectedIdempotencyId,
    expectedIdempotencyKey: execCtrl?.expectedIdempotencyKey,
    expectedSourceAttemptNo: execCtrl?.expectedSourceAttemptNo,
    executionModeOverride: effectiveExecMode,
    retryContext: {
      to: params.to.toLowerCase(),
      subject: params.subject,
      html: params.html,
      text: params.text ?? '',
      mediaRefs: params.mediaRefs || [],
      action,
      scheduledAt: params.policyContext?.scheduledAt ?? null,
      ...(params.inReplyTo ? { inReplyTo: params.inReplyTo } : {}),
      ...(params.references && params.references.length > 0 ? { references: params.references } : {}),
      ...(params.messageId ? { messageId: params.messageId } : {}),
    },
    emergencyStopStateOverride: isTestEnv ? params.policyContext?.emergencyStopStateOverride : undefined,
    reverifyBeforeSend: async (slotRec, slotAuth) => {
      if (await readLiveEmailPausedFailClosed()) {
        return {
          ok: false,
          code: 'CHANNEL_PAUSED',
          message: 'Kênh Email vừa chuyển sang tạm dừng ngay trước lúc gửi.',
          statusCode: 409,
        };
      }
      if (!isTestEnv || isUuidString(params.account.id)) {
        const liveAcc = await emailRepo.getAccount(params.account.id);
        const st = String(liveAcc?.status || '').toLowerCase();
        if (!liveAcc || liveAcc.company_id !== accountCompanyId || ['disabled', 'error', 'paused'].includes(st)) {
          return {
            ok: false,
            code: 'ACCOUNT_PAUSED',
            message: `Tài khoản Email đã thay đổi trạng thái (${st || 'missing'}) ngay trước lúc gửi.`,
            statusCode: 403,
          };
        }
        // H06 + J02/J03: Lease-fenced live quota & cooldown admission recheck!
        const liveDailyLimit =
          typeof liveAcc.daily_limit === 'number' ? liveAcc.daily_limit : undefined;
        const liveQuota = mergeStrictQuotaRules(
          liveDailyLimit !== undefined ? { accountDailyLimit: liveDailyLimit } : undefined,
          execCtrl?.quota,
        );
        const qCheck = await recheckLiveQuotaLimits({
          companyId: accountCompanyId,
          channel: 'email',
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
      } else if (execCtrl?.quota) {
        const qCheck = await recheckLiveQuotaLimits({
          companyId: accountCompanyId,
          channel: 'email',
          senderAccountId: params.account.id,
          executionMode: slotAuth?.executionMode ?? (slotRec?.execution_mode === 'simulated' ? 'simulated' : 'real'),
          liveQuota: effectiveQuota,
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
      }
      // G04: Reuse canonical Parent/Child approval verifier (supports standalone AND campaign batch child digests!)
      const apprId = params.policyContext?.approvalId;
      if (apprId && !params.policyContext?.approvedRecordOverride) {
        const liveAppr = await resolveStoredApprovalRecord(apprId);
        const bind = verifyExecutionApprovalBinding({
          approvalId: apprId,
          companyId: accountCompanyId,
          currentSnapshot,
          approvedRecordOverride: liveAppr,
          expectedEntityType: params.policyContext?.entityType,
          expectedEntityId: params.policyContext?.entityId,
        });
        if (!bind.ok) {
          return {
            ok: false,
            code: bind.reason_code,
            message: `Phê duyệt Email không còn hợp lệ ngay trước lúc gửi (${bind.reason_code}): ${bind.message}`,
            statusCode: 403,
          };
        }
      }
      return { ok: true };
    },
    fromCachedResult: (cached, rec) => ({
      messageId: String(cached.messageId || rec.external_id || ''),
    }),
    toSuccessMeta: (res) => ({
      externalId: res.messageId,
      payload: { messageId: res.messageId },
    }),
    execute: async () => {
      if (guard.decision === 'SIMULATED' && !execCtrl?.transportOverride) {
        return { messageId: `<sim_email_${guard.trace_id}@sandbox.local>` };
      }
      if (execCtrl?.transportOverride) {
        const out = await execCtrl.transportOverride({
          from: liveAccountForSend.email,
          to: params.to,
          subject: params.subject,
          html: params.html,
          ...(params.inReplyTo ? { inReplyTo: params.inReplyTo } : {}),
          ...(params.references ? { references: params.references } : {}),
        });
        return { messageId: out?.messageId || params.messageId || `<sim_ctrl_${Date.now()}@sandbox.local>` };
      }

      const creds = emailRepo.getDecryptedCredentials(liveAccountForSend);
      if (!creds?.password) {
        throw new AppError(
          `Tài khoản ${liveAccountForSend.email} chưa có mật khẩu ứng dụng (App Password).`,
          400,
          'EMAIL_CREDENTIALS_MISSING'
        );
      }

      const transporter = nodemailer.createTransport({
        host: liveAccountForSend.smtp_host,
        port: liveAccountForSend.smtp_port,
        secure: liveAccountForSend.smtp_secure,
        auth: {
          user: creds.email,
          pass: creds.password,
        },
        connectionTimeout: 15000,
        socketTimeout: 20000,
      });

      const domain = creds.email.split('@')[1] || 'socgo.vn';
      const msgId =
        params.messageId ||
        `<socgo.${Date.now()}.${crypto.randomBytes(5).toString('hex')}@${domain}>`;

      const info = await transporter.sendMail({
        from: `"${liveAccountForSend.display_name || 'SocGO AI'}" <${creds.email}>`,
        to: params.to,
        subject: params.subject,
        html: params.html,
        text: params.text || stripHtmlToText(params.html),
        messageId: msgId,
        ...(params.inReplyTo ? { inReplyTo: params.inReplyTo } : {}),
        ...(params.references && params.references.length > 0
          ? { references: params.references }
          : params.inReplyTo
          ? { references: [params.inReplyTo] }
          : {}),
      });

      return { messageId: info.messageId || msgId };
    },
  });
}

export interface SyncedInboundItem {
  accountId: string;
  threadId: string;
  campaignId: string | null;
  fromEmail: string;
  fromName: string;
  subject: string;
  bodyText: string;
  messageId: string;
  inReplyTo: string | null;
  isAutoSystemMessage: boolean;
  isBounce: boolean;
}

function isAutomatedHeaders(headers: Map<string, unknown>, fromEmail: string): {
  isAutoSystem: boolean;
  isBounce: boolean;
} {
  const lowerFrom = fromEmail.toLowerCase();
  const isBounce =
    lowerFrom.includes('mailer-daemon') ||
    lowerFrom.includes('postmaster@') ||
    lowerFrom.includes('noreply') ||
    lowerFrom.includes('no-reply');

  const autoSubmitted = String(headers.get('auto-submitted') || '').toLowerCase();
  const xAutoResp = headers.get('x-autoreply') || headers.get('x-auto-response-suppress');
  const isAutoHeader = Boolean(
    (autoSubmitted && autoSubmitted !== 'no') || xAutoResp
  );

  return { isAutoSystem: isBounce || isAutoHeader, isBounce };
}

export async function syncAccountInboxReplies(account: EmailAccount): Promise<{
  checked: number;
  newInbound: SyncedInboundItem[];
}> {
  const creds = emailRepo.getDecryptedCredentials(account);
  if (!creds?.password) return { checked: 0, newInbound: [] };

  const imap = new ImapFlow({
    host: account.imap_host,
    port: account.imap_port,
    secure: account.imap_secure,
    auth: {
      user: creds.email,
      pass: creds.password,
    },
    logger: false,
  });

  const newInbound: SyncedInboundItem[] = [];
  let highestUid = account.last_imap_uid || 0;
  let checked = 0;

  try {
    await imap.connect();
    const lock = await imap.getMailboxLock('INBOX');
    try {
      const mailboxTotal = imap.mailbox ? imap.mailbox.exists : 0;
      const uidNext = imap.mailbox ? imap.mailbox.uidNext : 1;

      // On first sync, only inspect last 15 emails OR uid > last_imap_uid
      let searchCriteria: Record<string, unknown>;
      if (account.last_imap_uid && account.last_imap_uid > 0) {
        searchCriteria = { uid: `${account.last_imap_uid + 1}:*` };
      } else {
        const sinceDate = new Date(Date.now() - 3 * 24 * 3600 * 1000);
        searchCriteria = { since: sinceDate };
      }

      if (mailboxTotal === 0) {
        await emailRepo.updateAccount(account.id, {
          last_synced_at: new Date().toISOString(),
        });
        return { checked: 0, newInbound: [] };
      }

      const uids = await imap.search(searchCriteria, { uid: true });
      const recentUids = (Array.isArray(uids) ? uids : [])
        .filter((u) => u > (account.last_imap_uid || 0))
        .slice(-25);

      for await (const msg of imap.fetch(recentUids, { uid: true, source: true })) {
        if (msg.uid > highestUid) highestUid = msg.uid;
        checked += 1;
        if (!msg.source) continue;

        const parsed = await simpleParser(msg.source);
        const fromAddr = parsed.from?.value?.[0]?.address?.trim().toLowerCase() || '';
        const fromName = parsed.from?.value?.[0]?.name?.trim() || '';
        if (!fromAddr || fromAddr === account.email.toLowerCase()) continue;

        const messageId = (parsed.messageId || `imap-${account.id}-${msg.uid}`).trim();
        const inReplyTo = parsed.inReplyTo ? String(parsed.inReplyTo).trim() : null;
        const refs = Array.isArray(parsed.references)
          ? parsed.references.map((r) => String(r).trim())
          : parsed.references
          ? [String(parsed.references).trim()]
          : [];

        const matchedLog = await emailRepo.findMatchingLogForReply({
          inReplyTo,
          references: refs,
          fromEmail: fromAddr,
          accountId: account.id,
        });

        // Only pull into SocGO inbox if it relates to an outbound email/thread or matches a known contact
        const existingThreads = await emailRepo.listThreads({ accountId: account.id });
        const hasExistingThread = existingThreads.some(
          (t) => t.contact_email === fromAddr
        );

        if (!matchedLog && !hasExistingThread) {
          continue;
        }

        const headersMap = parsed.headers as unknown as Map<string, unknown>;
        const { isAutoSystem, isBounce } = isAutomatedHeaders(headersMap, fromAddr);

        const bodyText =
          (parsed.text || '').trim() ||
          stripHtmlToText(typeof parsed.html === 'string' ? parsed.html : '');
        const bodyHtml =
          typeof parsed.html === 'string' && parsed.html.trim()
            ? parsed.html
            : ensureHtmlBody(bodyText);
        const subj = parsed.subject || matchedLog?.subject || '(Không tiêu đề)';

        if (matchedLog && !isBounce) {
          await emailRepo.markLogAndCampaignReplied(matchedLog);
        }

        const thread = await emailRepo.upsertThread({
          account_id: account.id,
          campaign_id: matchedLog?.campaign_id || null,
          contact_email: fromAddr,
          contact_name: fromName || matchedLog?.recipient_name || '',
          subject: subj,
          last_message_id: messageId,
          last_snippet: bodyText.slice(0, 140),
          last_message_at: (parsed.date || new Date()).toISOString(),
          unread_delta: 1,
          has_replied: !isBounce,
        });

        const inserted = await emailRepo.addThreadMessage({
          thread_id: thread.id,
          direction: 'inbound',
          sender_email: fromAddr,
          sender_name: fromName || fromAddr,
          recipient_email: account.email,
          subject: subj,
          body_html: bodyHtml,
          body_text: bodyText,
          message_id: messageId,
          in_reply_to: inReplyTo,
          created_at: (parsed.date || new Date()).toISOString(),
        });

        if (inserted) {
          newInbound.push({
            accountId: account.id,
            threadId: thread.id,
            campaignId: thread.campaign_id,
            fromEmail: fromAddr,
            fromName: fromName || matchedLog?.recipient_name || fromAddr,
            subject: subj,
            bodyText,
            messageId,
            inReplyTo,
            isAutoSystemMessage: isAutoSystem,
            isBounce,
          });
        }
      }

      if (highestUid === 0 && uidNext > 1) {
        highestUid = uidNext - 1;
      }

      await emailRepo.updateAccount(account.id, {
        last_imap_uid: highestUid,
        last_synced_at: new Date().toISOString(),
        status: 'active',
        last_error: '',
      });
    } finally {
      lock.release();
    }

    if (newInbound.length > 0) {
      logInfo(`Đồng bộ IMAP ${account.email}: có ${newInbound.length} phản hồi mới`);
    }
    return { checked, newInbound };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logWarn(`Lỗi đồng bộ IMAP ${account.email}`, { error: msg });
    await emailRepo.updateAccount(account.id, {
      last_error: msg.slice(0, 300),
      last_synced_at: new Date().toISOString(),
    });
    return { checked, newInbound };
  } finally {
    await imap.logout().catch(() => {});
  }
}
