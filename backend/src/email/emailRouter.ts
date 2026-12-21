import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { repo } from '../db/index.js';
import { AppError } from '../utils/errors.js';
import { autoApproveIfFullMode } from '../utils/autoApprove.js';
import { broadcastRealtime } from '../utils/realtime.js';
import { zaloRepo } from '../zalo/zaloRepo.js';
import {
  getDirectoryEmailFacets,
  queryDirectoryEmailTargets,
  syncDirectoryEmailsToContacts,
} from '../business/directoryEmailSync.js';
import { generateEmailAutoReply } from './emailAiReply.js';
import { emailRepo, sanitizeEmailAccount } from './emailRepo.js';
import {
  ensureHtmlBody,
  injectTrackingIntoHtml,
  resolvePublicTrackingBase,
  sendAccountEmail,
  stripHtmlToText,
  syncAccountInboxReplies,
  verifyEmailCredentials,
} from './emailService.js';
import { handleAutoReplyForInbound, triggerEmailSchedulerTick } from './emailScheduler.js';
import { buildDirectorSubject } from '../policy/policyEngine.js';
import {
  detectInternalInstructionsInSnapshot,
  formatApprovalExecutionPreview,
  saveAndPersistApprovalSnapshot,
} from '../policy/approvalBinding.js';
import { buildEmailCampaignApprovalSnapshot } from '../policy/executionSnapshotBuilders.js';
import { config } from '../config.js';

// 1x1 transparent GIF (43 bytes)
const TRANSPARENT_GIF = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  'base64'
);

// =============================================================================
// Public Tracking Routes (/api/email/t/...) — NO Auth Required (loaded by Gmail/recipients)
// =============================================================================
export const emailTrackingRouter = Router();

function escapeHtml(v: string): string {
  return v.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] as string);
}

emailTrackingRouter.get('/o/:token', async (req, res) => {
  const token = req.params.token.replace(/\.gif$/i, '').trim();
  if (token) {
    void emailRepo
      .recordEmailOpen(token)
      .then((log) => {
        if (log) {
          broadcastRealtime('email_campaigns', 'UPDATE', log.campaign_id || undefined);
          broadcastRealtime('email_inbox', 'UPDATE');
        }
      })
      .catch(() => {});
  }
  res.setHeader('Content-Type', 'image/gif');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.status(200).send(TRANSPARENT_GIF);
});

emailTrackingRouter.get('/c/:token', async (req, res) => {
  const token = req.params.token.trim();
  const targetUrl = typeof req.query.url === 'string' ? req.query.url : 'https://socgo.vn';
  const FALLBACK = 'https://socgo.vn';
  let validToken = false;
  if (token) {
    try {
      const log = await emailRepo.recordEmailClick(token);
      if (log) {
        validToken = true;
        broadcastRealtime('email_campaigns', 'UPDATE', log.campaign_id || undefined);
        broadcastRealtime('email_inbox', 'UPDATE');
      }
    } catch {
      // ignore
    }
  }
  // Chỉ chuyển hướng tới link ngoài khi token theo dõi là thật (tránh bị lợi dụng làm open-redirect lừa đảo)
  const safeTarget = validToken && /^https?:\/\//i.test(targetUrl) ? targetUrl : FALLBACK;
  res.redirect(302, safeTarget);
});

emailTrackingRouter.get('/u/:token', async (req, res) => {
  const token = req.params.token.trim();
  let unsubEmail = '';
  if (token) {
    try {
      const logs = await emailRepo.listCampaignLogs(undefined, 1000);
      const matched = logs.find((l) => l.tracking_token === token);
      if (matched?.recipient_email) {
        unsubEmail = matched.recipient_email;
        await emailRepo.markContactUnsubscribedByEmail(matched.recipient_email);
        broadcastRealtime('email_campaigns', 'UPDATE', matched.campaign_id || undefined);
      }
    } catch {
      // ignore
    }
  }
  res
    .status(200)
    .send(
      `<!doctype html><html lang="vi"><meta charset="utf-8"><title>Hủy đăng ký nhận email</title>` +
        `<body style="font-family:Arial,sans-serif;background:#f8fafc;color:#0f172a;display:grid;place-items:center;min-height:100vh;margin:0;">` +
        `<div style="background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:32px;max-width:440px;text-align:center;">` +
        `<h2 style="margin:0 0 10px;">Đã cập nhật tùy chọn nhận email</h2>` +
        `<p style="color:#475569;font-size:14px;line-height:1.6;">Địa chỉ <b>${escapeHtml(unsubEmail) || 'của anh/chị'}</b> đã được gỡ khỏi danh sách gửi tự động. Anh/chị sẽ không nhận thêm email tiếp theo từ chiến dịch này.</p>` +
        `</div></body></html>`
    );
});

// =============================================================================
// Authenticated Email Management Routes (/api/email/...)
// =============================================================================
export const emailRouter = Router();

emailRouter.get('/summary', async (_req, res, next) => {
  try {
    const summary = await emailRepo.getSummary();
    res.json({ data: summary });
  } catch (err) {
    next(err);
  }
});

emailRouter.post('/global-pause', async (req, res, next) => {
  try {
    const paused = Boolean(req.body?.paused);
    await emailRepo.setEmailSettings({ email_global_paused: paused });
    broadcastRealtime('email_campaigns', 'UPDATE');
    broadcastRealtime('email_accounts', 'UPDATE');
    res.json({ ok: true, global_paused: paused });
  } catch (err) {
    next(err);
  }
});

emailRouter.patch('/tracking-url', async (req, res, next) => {
  try {
    const url = typeof req.body?.url === 'string' ? req.body.url.trim().replace(/\/+$/, '') : '';
    await emailRepo.setEmailSettings({ email_tracking_base_url: url });
    res.json({ ok: true, tracking_base_url: url });
  } catch (err) {
    next(err);
  }
});

// ---- Accounts ----
const upsertAccountSchema = z.object({
  email: z.string().trim().email('Địa chỉ email không hợp lệ.'),
  display_name: z.string().trim().min(1, 'Tên hiển thị không được để trống.'),
  provider: z.enum(['gmail', 'smtp']).optional().default('gmail'),
  app_password: z.string().optional().default(''),
  smtp_host: z.string().optional(),
  smtp_port: z.number().int().optional(),
  smtp_secure: z.boolean().optional(),
  imap_host: z.string().optional(),
  imap_port: z.number().int().optional(),
  imap_secure: z.boolean().optional(),
  daily_limit: z.number().int().min(1).max(500).optional().default(80),
  signature_html: z.string().optional().default(''),
  auto_reply_enabled: z.boolean().optional().default(true),
  is_default: z.boolean().optional(),
  verify_now: z.boolean().optional().default(true),
});

emailRouter.get('/accounts', async (_req, res, next) => {
  try {
    const accounts = await emailRepo.listAccounts();
    res.json({ data: accounts.map(sanitizeEmailAccount) });
  } catch (err) {
    next(err);
  }
});

emailRouter.post('/accounts', async (req, res, next) => {
  try {
    const body = upsertAccountSchema.parse(req.body);
    const smtpHost = body.provider === 'gmail' ? 'smtp.gmail.com' : body.smtp_host || 'smtp.gmail.com';
    const smtpPort = body.provider === 'gmail' ? 465 : body.smtp_port || 465;
    const smtpSecure = body.provider === 'gmail' ? true : body.smtp_secure ?? smtpPort === 465;
    const imapHost = body.provider === 'gmail' ? 'imap.gmail.com' : body.imap_host || 'imap.gmail.com';
    const imapPort = body.provider === 'gmail' ? 993 : body.imap_port || 993;
    const imapSecure = body.provider === 'gmail' ? true : body.imap_secure ?? true;

    const cleanPassword = body.app_password.replace(/\s+/g, '');
    if (body.verify_now && cleanPassword) {
      try {
        await verifyEmailCredentials({
          email: body.email,
          password: cleanPassword,
          smtpHost,
          smtpPort,
          smtpSecure,
          imapHost,
          imapPort,
          imapSecure,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        let friendlyMsg = `Không thể đăng nhập Gmail/SMTP (${msg}).`;
        if (/534-5\.7\.9|InvalidSecondFactor|Application-specific password required/i.test(msg)) {
          friendlyMsg =
            'Gmail từ chối vì đang dùng mật khẩu thường (lỗi 534-5.7.9) — trình duyệt có thể đã tự điền mật khẩu Google của bạn. Cần bật Xác minh 2 bước và tạo Mật khẩu ứng dụng (App Password 16 ký tự chữ cái) tại myaccount.google.com/apppasswords.';
        } else if (/535-5\.7\.8|Username and Password not accepted|AUTHENTICATIONFAILED/i.test(msg)) {
          friendlyMsg =
            'Sai địa chỉ Gmail hoặc Mật khẩu ứng dụng 16 ký tự (lỗi 535-5.7.8). Vui lòng kiểm tra lại đúng 16 ký tự App Password và thử lại.';
        } else if (/ECONNREFUSED|ETIMEDOUT|ENOTFOUND/i.test(msg)) {
          friendlyMsg = `Không kết nối được tới máy chủ ${smtpHost}:${smtpPort} (${msg}). Kiểm tra lại cấu hình SMTP/IMAP hoặc kết nối mạng.`;
        }
        throw new AppError(friendlyMsg, 400, 'EMAIL_VERIFY_FAILED');
      }
    }

    const saved = await emailRepo.upsertAccount({
      email: body.email,
      display_name: body.display_name,
      provider: body.provider,
      smtp_host: smtpHost,
      smtp_port: smtpPort,
      smtp_secure: smtpSecure,
      imap_host: imapHost,
      imap_port: imapPort,
      imap_secure: imapSecure,
      app_password: cleanPassword,
      daily_limit: body.daily_limit,
      signature_html: body.signature_html,
      auto_reply_enabled: body.auto_reply_enabled,
      is_default: body.is_default,
      status: 'active',
      last_error: '',
    });

    broadcastRealtime('email_accounts', 'INSERT', saved.id);
    res.status(201).json({ data: sanitizeEmailAccount(saved) });
  } catch (err) {
    next(err);
  }
});

emailRouter.patch('/accounts/:id', async (req, res, next) => {
  try {
    const patch: Record<string, unknown> = {};
    if (typeof req.body?.display_name === 'string') patch.display_name = req.body.display_name.trim();
    if (typeof req.body?.enabled === 'boolean') patch.enabled = req.body.enabled;
    if (typeof req.body?.is_default === 'boolean') patch.is_default = req.body.is_default;
    if (typeof req.body?.auto_reply_enabled === 'boolean') {
      patch.auto_reply_enabled = req.body.auto_reply_enabled;
    }
    if (typeof req.body?.signature_html === 'string') patch.signature_html = req.body.signature_html;
    if (typeof req.body?.daily_limit === 'number') {
      patch.daily_limit = Math.min(500, Math.max(1, Math.round(req.body.daily_limit)));
    }
    const updated = await emailRepo.updateAccount(req.params.id, patch);
    broadcastRealtime('email_accounts', 'UPDATE', updated.id);
    res.json({ data: sanitizeEmailAccount(updated) });
  } catch (err) {
    next(err);
  }
});

emailRouter.delete('/accounts/:id', async (req, res, next) => {
  try {
    await emailRepo.deleteAccount(req.params.id);
    broadcastRealtime('email_accounts', 'DELETE', req.params.id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

emailRouter.post('/accounts/:id/test', async (req, res, next) => {
  try {
    const acc = await emailRepo.getAccount(req.params.id);
    if (!acc) throw new AppError('Không tìm thấy tài khoản Email.', 404, 'NOT_FOUND');
    const creds = emailRepo.getDecryptedCredentials(acc);
    if (!creds?.password) {
      throw new AppError('Tài khoản chưa lưu App Password.', 400, 'EMAIL_CREDENTIALS_MISSING');
    }
    const result = await verifyEmailCredentials({
      email: creds.email,
      password: creds.password,
      smtpHost: acc.smtp_host,
      smtpPort: acc.smtp_port,
      smtpSecure: acc.smtp_secure,
      imapHost: acc.imap_host,
      imapPort: acc.imap_port,
      imapSecure: acc.imap_secure,
    });
    await emailRepo.updateAccount(acc.id, { status: 'active', last_error: '' });
    res.json({ data: result });
  } catch (err) {
    next(err);
  }
});

emailRouter.post('/accounts/:id/sync', async (req, res, next) => {
  try {
    const acc = await emailRepo.getAccount(req.params.id);
    if (!acc) throw new AppError('Không tìm thấy tài khoản Email.', 404, 'NOT_FOUND');
    const syncRes = await syncAccountInboxReplies(acc);
    for (const inbound of syncRes.newInbound) {
      await handleAutoReplyForInbound(inbound, acc);
    }
    broadcastRealtime('email_inbox', 'UPDATE');
    broadcastRealtime('email_campaigns', 'UPDATE');
    res.json({ data: { checked: syncRes.checked, new_replies: syncRes.newInbound.length } });
  } catch (err) {
    next(err);
  }
});

// ---- Contacts ----
emailRouter.get('/contacts', async (_req, res, next) => {
  try {
    const list = await emailRepo.listContacts();
    res.json({ data: list });
  } catch (err) {
    next(err);
  }
});

emailRouter.post('/contacts', async (req, res, next) => {
  try {
    const list = await emailRepo.upsertContacts([req.body]);
    broadcastRealtime('email_contacts', 'INSERT');
    res.status(201).json({ data: list[0] });
  } catch (err) {
    next(err);
  }
});

emailRouter.post('/contacts/import', async (req, res, next) => {
  try {
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    const saved = await emailRepo.upsertContacts(items);
    broadcastRealtime('email_contacts', 'INSERT');
    res.status(201).json({ data: { imported: saved.length } });
  } catch (err) {
    next(err);
  }
});

emailRouter.post('/contacts/sync-zalo', async (_req, res, next) => {
  try {
    const friends = await zaloRepo.listFriends().catch(() => []);
    // Extract emails stored in raw_data if any; otherwise skip cleanly
    const items = friends
      .map((f) => {
        const obj = f as unknown as Record<string, unknown>;
        const raw = (obj.raw_data || {}) as Record<string, unknown>;
        const maybeEmail = typeof raw.email === 'string' ? raw.email : '';
        return {
          email: maybeEmail,
          full_name: f.display_name || f.zalo_name || '',
          phone: f.phone_number || '',
          tags: ['Zalo Sync'],
          source: 'zalo_sync',
        };
      })
      .filter((x) => Boolean(x.email));
    const saved = await emailRepo.upsertContacts(items);
    res.json({ data: { imported: saved.length } });
  } catch (err) {
    next(err);
  }
});

// ---- Danh bạ Đối Tác → Kênh Email (phân loại tự động theo Ngành nghề + Tỉnh/Miền) ----
emailRouter.get('/directory-facets', async (_req, res, next) => {
  try {
    const data = await getDirectoryEmailFacets();
    res.json({ data });
  } catch (err) {
    next(err);
  }
});

emailRouter.get('/directory-targets', async (req, res, next) => {
  try {
    const data = await queryDirectoryEmailTargets({
      industry: typeof req.query.industry === 'string' ? req.query.industry : undefined,
      province: typeof req.query.province === 'string' ? req.query.province : undefined,
      region: typeof req.query.region === 'string' ? req.query.region : undefined,
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      limit: req.query.limit !== undefined && req.query.limit !== '' ? Number(req.query.limit) : undefined,
      excludeRecentDays: req.query.excludeRecentDays ? Number(req.query.excludeRecentDays) : undefined,
    });
    res.json({ data });
  } catch (err) {
    next(err);
  }
});

emailRouter.post('/contacts/sync-directory', async (req, res, next) => {
  try {
    const body = req.body || {};
    const data = await syncDirectoryEmailsToContacts({
      industry: typeof body.industry === 'string' ? body.industry : undefined,
      province: typeof body.province === 'string' ? body.province : undefined,
      region: typeof body.region === 'string' ? body.region : undefined,
    });
    broadcastRealtime('email_contacts', 'INSERT');
    res.json({ data });
  } catch (err) {
    next(err);
  }
});

emailRouter.patch('/contacts/:id', async (req, res, next) => {
  try {
    const patch: Record<string, unknown> = {};
    if (typeof req.body?.full_name === 'string') patch.full_name = req.body.full_name;
    if (typeof req.body?.company_name === 'string') patch.company_name = req.body.company_name;
    if (typeof req.body?.phone === 'string') patch.phone = req.body.phone;
    if (Array.isArray(req.body?.tags)) patch.tags = req.body.tags;
    if (typeof req.body?.is_unsubscribed === 'boolean') patch.is_unsubscribed = req.body.is_unsubscribed;
    const updated = await emailRepo.updateContact(req.params.id, patch);
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

emailRouter.delete('/contacts/:id', async (req, res, next) => {
  try {
    await emailRepo.deleteContact(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ---- Campaigns ----
const createCampaignSchema = z.object({
  title: z.string().trim().min(1, 'Tên chiến dịch không được để trống.'),
  account_ids: z.array(z.string().uuid()).optional().default([]),
  targets: z
    .array(
      z.object({
        email: z.string().email(),
        name: z.string().optional(),
        company: z.string().optional(),
        phone: z.string().optional(),
        custom_vars: z.record(z.string()).optional(),
      })
    )
    .min(1, 'Cần ít nhất 1 người nhận email.'),
  stop_on_reply: z.boolean().optional().default(true),
  track_opens: z.boolean().optional().default(true),
  track_clicks: z.boolean().optional().default(true),
  auto_reply_enabled: z.boolean().optional().default(true),
  auto_reply_instructions: z.string().optional().default(''),
  start_time: z.string().optional().default('07:00'),
  end_time: z.string().optional().default('21:00'),
  daily_limit: z.number().int().min(1).max(500).optional().default(80),
  min_delay_sec: z.number().int().min(10).max(600).optional().default(30),
  max_delay_sec: z.number().int().min(10).max(900).optional().default(75),
  steps: z
    .array(
      z.object({
        step_order: z.number().int().min(1),
        delay_days: z.number().int().min(0).max(60).optional().default(0),
        delay_hours: z.number().int().min(0).max(23).optional().default(0),
        condition: z
          .enum(['all', 'if_not_replied', 'if_not_opened', 'if_opened_not_replied'])
          .optional()
          .default('if_not_replied'),
        subject: z.string().trim().min(1, 'Tiêu đề email không được để trống.'),
        variant_subject: z.string().optional().default(''),
        body_html: z.string().trim().min(1, 'Nội dung email không được để trống.'),
      })
    )
    .min(1, 'Cần ít nhất 1 bước gửi email trong chuỗi.'),
});

emailRouter.get('/campaigns', async (_req, res, next) => {
  try {
    const camps = await emailRepo.listCampaigns();
    res.json({ data: camps });
  } catch (err) {
    next(err);
  }
});

emailRouter.get('/campaigns/:id', async (req, res, next) => {
  try {
    const camp = await emailRepo.getCampaign(req.params.id);
    if (!camp) throw new AppError('Không tìm thấy chiến dịch Email.', 404, 'NOT_FOUND');
    const [logs, enrollments] = await Promise.all([
      emailRepo.listCampaignLogs(camp.id, 500),
      emailRepo.listEnrollments(camp.id),
    ]);
    res.json({ data: { ...camp, logs, enrollments } });
  } catch (err) {
    next(err);
  }
});

emailRouter.post('/campaigns', async (req, res, next) => {
  try {
    const body = createCampaignSchema.parse(req.body);

    // Save contacts automatically into email_contacts directory
    await emailRepo.upsertContacts(
      body.targets.map((t) => ({
        email: t.email,
        full_name: t.name || '',
        company_name: t.company || '',
        phone: t.phone || '',
        source: 'campaign',
      }))
    );

    // R01: Resolve ALL selected sender accounts + tracking base URL and create campaign first so deterministic
    // per-(campaign, step, account, recipient) child payloads match emailScheduler.ts 100% bit-for-bit!
    const allAccounts = await emailRepo.listAccounts();
    const selectedAccounts =
      body.account_ids.length > 0
        ? allAccounts.filter((a) => body.account_ids.includes(a.id))
        : allAccounts.filter((a) => a.status === 'active');
    const accountsForSnapshot =
      selectedAccounts.length > 0
        ? selectedAccounts
        : body.account_ids.map((id) => ({ id, email: id, signature_html: '' }));
    const emailSettings = await emailRepo.getEmailSettings().catch(() => ({ email_tracking_base_url: '' }));
    const trackingBaseUrl = resolvePublicTrackingBase(emailSettings.email_tracking_base_url);

    const campaign = await emailRepo.createCampaign({
      ...body,
      status: 'pending_approval',
      approval_id: null,
    });

    const campSnapshot = buildEmailCampaignApprovalSnapshot({
      campaignId: campaign.id,
      accounts: accountsForSnapshot,
      steps: body.steps.map((s, idx) => ({
        step_order: s.step_order ?? idx + 1,
        delay_days: s.delay_days ?? 0,
        delay_hours: s.delay_hours ?? 0,
        condition: s.condition ?? 'all',
        subject: s.subject,
        variant_subject: s.variant_subject || '',
        body_html: s.body_html,
      })),
      targets: body.targets,
      trackOpens: body.track_opens ?? true,
      trackClicks: body.track_clicks ?? true,
      trackingBaseUrl,
      startTime: body.start_time,
      endTime: body.end_time,
      dailyLimit: body.daily_limit,
      stopOnReply: body.stop_on_reply,
      scheduledAt: null,
    });
    const leak = detectInternalInstructionsInSnapshot(campSnapshot);
    if (!leak.clean) {
      await emailRepo.updateCampaign(campaign.id, { status: 'rejected' }).catch(() => undefined);
      throw new AppError(
        `Không thể tạo chiến dịch Email chứa chỉ dẫn nội bộ (${leak.matchedSignals.join(', ')}).`,
        400,
        'INTERNAL_INSTRUCTIONS_LEAKED',
      );
    }

    // Always require CEO/Director Level-RED approval -> once approved, ALL steps/accounts/recipients execute seamlessly!
    const projects = await repo.listProjects();
    const approval = await repo.createApproval({
      project_id: projects[0]?.id || null,
      title: `[Email Marketing] Duyệt chiến dịch "${body.title}" (${body.targets.length} người nhận · ${body.steps.length} bước)`,
      content: [
        `Chiến dịch nhiều email (${body.steps.length} bước gửi tự động · ${accountsForSnapshot.length} tài khoản gửi).`,
        `Số người nhận: ${body.targets.length} địa chỉ.`,
        `Tự động dừng khi trả lời: ${body.stop_on_reply ? 'Có' : 'Không'} · Tự động trả lời AI 100%: ${
          body.auto_reply_enabled ? 'BẬT' : 'TẮT'
        }.`,
        '',
        formatApprovalExecutionPreview(campSnapshot),
      ].join('\n'),
      plan_version: 1,
      level: 'red',
    });

    campaign.approval_id = approval.id;
    await emailRepo.updateCampaign(campaign.id, { approval_id: approval.id });

    await saveAndPersistApprovalSnapshot({
      approval_id: approval.id,
      company_id: config.defaultCompanyId,
      kind: 'execution',
      entity_type: 'email_campaign',
      entity_id: campaign.id,
      version: 1,
      status: 'pending',
      snapshot: campSnapshot,
    });

    let finalCampaign = campaign;
    let finalApproval = approval;
    const didAuto = await autoApproveIfFullMode(approval.id);
    if (didAuto) {
      finalApproval = { ...approval, status: 'approved' };
      finalCampaign = (await emailRepo.getCampaign(campaign.id)) || campaign;
    } else {
      broadcastRealtime('approvals', 'INSERT', approval.id);
    }
    broadcastRealtime('email_campaigns', 'INSERT', finalCampaign.id);
    res.status(201).json({ data: finalCampaign, approval: finalApproval });
  } catch (err) {
    next(err);
  }
});

emailRouter.post('/campaigns/:id/pause', async (req, res, next) => {
  try {
    const updated = await emailRepo.updateCampaign(req.params.id, { status: 'paused' });
    broadcastRealtime('email_campaigns', 'UPDATE', updated.id);
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

emailRouter.post('/campaigns/:id/resume', async (req, res, next) => {
  try {
    const camp = await emailRepo.getCampaign(req.params.id);
    if (!camp) throw new AppError('Không tìm thấy chiến dịch.', 404, 'NOT_FOUND');
    if (!camp.approval_id) {
      throw new AppError('Chiến dịch chưa có phê duyệt của Giám đốc.', 400, 'APPROVAL_REQUIRED');
    }
    const approval = await repo.getApproval(camp.approval_id);
    if (!approval || approval.status !== 'approved') {
      throw new AppError('Chiến dịch chưa được Giám đốc duyệt.', 403, 'NOT_APPROVED');
    }
    const updated = await emailRepo.updateCampaign(camp.id, { status: 'running' });
    broadcastRealtime('email_campaigns', 'UPDATE', updated.id);
    void triggerEmailSchedulerTick();
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

// ---- Unified Email Inbox ----
emailRouter.get('/inbox', async (req, res, next) => {
  try {
    const accountId = typeof req.query.accountId === 'string' ? req.query.accountId : undefined;
    const campaignId = typeof req.query.campaignId === 'string' ? req.query.campaignId : undefined;
    const threads = await emailRepo.listThreads({ accountId, campaignId });
    res.json({ data: threads });
  } catch (err) {
    next(err);
  }
});

emailRouter.get('/inbox/:id', async (req, res, next) => {
  try {
    const thread = await emailRepo.getThread(req.params.id);
    if (!thread) throw new AppError('Không tìm thấy hội thoại Email.', 404, 'NOT_FOUND');
    const messages = await emailRepo.listThreadMessages(thread.id);
    if (thread.unread_count > 0) {
      await emailRepo.updateThread(thread.id, { unread_count: 0 });
    }
    res.json({ data: { thread, messages } });
  } catch (err) {
    next(err);
  }
});

emailRouter.post('/inbox/:id/send', async (req, res, next) => {
  try {
    const content = String(req.body?.content || '').trim();
    if (!content) throw new AppError('Nội dung trả lời không được để trống.', 400, 'EMPTY_CONTENT');

    const thread = await emailRepo.getThread(req.params.id);
    if (!thread) throw new AppError('Không tìm thấy hội thoại.', 404, 'NOT_FOUND');
    const acc = await emailRepo.getAccount(thread.account_id);
    if (!acc) throw new AppError('Không tìm thấy tài khoản gửi.', 404, 'NOT_FOUND');

    const settings = await emailRepo.getEmailSettings();
    const baseUrl = resolvePublicTrackingBase(settings.email_tracking_base_url);
    const trackingToken = crypto.randomBytes(16).toString('hex');
    const replySubj = thread.subject.toLowerCase().startsWith('re:')
      ? thread.subject
      : `Re: ${thread.subject}`;

    const finalHtml = injectTrackingIntoHtml({
      html: ensureHtmlBody(content),
      signatureHtml: acc.signature_html,
      trackingToken,
      trackingBaseUrl: baseUrl,
      trackOpens: true,
      trackClicks: true,
    });

    const replyOccHash = crypto
      .createHash('sha256')
      .update(`${thread.id}|${thread.last_message_id || ''}|${content}`)
      .digest('hex')
      .slice(0, 16);
    const sent = await sendAccountEmail({
      account: acc,
      to: thread.contact_email,
      subject: replySubj,
      html: finalHtml,
      text: content,
      inReplyTo: thread.last_message_id,
      policyContext: {
        entryPoint: 'manual_api',
        action: 'email.manual_send',
        entityType: 'email_thread',
        entityId: thread.id,
        subject: buildDirectorSubject(req.user, config.defaultCompanyId) ?? undefined,
        executionControl: {
          businessRunKey: `email_manual_reply:${thread.id}:occ:${replyOccHash}`,
          workerId: `director:${req.user?.id || 'manual'}`,
          quota: {
            accountDailyLimit: acc.daily_limit,
          },
        },
      },
    });

    await emailRepo.incrementAccountSent(acc.id);
    const savedMsg = await emailRepo.addThreadMessage({
      thread_id: thread.id,
      direction: 'outbound',
      sender_email: acc.email,
      sender_name: acc.display_name,
      recipient_email: thread.contact_email,
      subject: replySubj,
      body_html: finalHtml,
      body_text: content,
      message_id: sent.messageId,
      in_reply_to: thread.last_message_id,
      tracking_token: trackingToken,
    });

    await emailRepo.updateThread(thread.id, {
      last_message_id: sent.messageId,
      last_snippet: content.slice(0, 140),
      last_message_at: new Date().toISOString(),
      unread_count: 0,
    });

    broadcastRealtime('email_inbox', 'INSERT', thread.id);
    res.status(201).json({ data: savedMsg });
  } catch (err) {
    next(err);
  }
});

emailRouter.post('/inbox/:id/ai-draft', async (req, res, next) => {
  try {
    const thread = await emailRepo.getThread(req.params.id);
    if (!thread) throw new AppError('Không tìm thấy hội thoại.', 404, 'NOT_FOUND');
    const [acc, messages, camp] = await Promise.all([
      emailRepo.getAccount(thread.account_id),
      emailRepo.listThreadMessages(thread.id),
      thread.campaign_id ? emailRepo.getCampaign(thread.campaign_id) : Promise.resolve(null),
    ]);
    const aiRes = await generateEmailAutoReply({
      thread,
      messages,
      campaign: camp,
      accountDisplayName: acc?.display_name || 'Đội ngũ SocGO',
    });
    res.json({ data: aiRes });
  } catch (err) {
    next(err);
  }
});
