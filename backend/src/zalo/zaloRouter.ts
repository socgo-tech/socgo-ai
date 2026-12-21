import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { config } from '../config.js';
import { getPool } from '../db/pgClient.js';
import { crmRepo } from '../crm/crmRepo.js';
import { repo } from '../db/index.js';
import { AppError } from '../utils/errors.js';
import { autoApproveIfFullMode } from '../utils/autoApprove.js';
import { broadcastRealtime } from '../utils/realtime.js';
import { sanitizeAccount } from './crypto.js';
import { buildAiCskhDraftReply } from './personalize.js';
import type { ZaloCampaign, ZaloCampaignTarget } from './types.js';
import { zaloPersonalService } from './zaloPersonalService.js';
import { zaloRadarService } from './zaloRadarService.js';
import { zaloRepo } from './zaloRepo.js';
import { extractSentMsgId, resetCampaignScheduleWait, triggerZaloSchedulerTick } from './zaloScheduler.js';
import { describeMedia, mediaKindOf, writeMediaMeta } from './campaignMedia.js';
import { getDirectoryPhoneFacets, queryDirectoryPhoneTargets } from '../business/directoryZaloTargets.js';
import { buildDirectorSubject } from '../policy/policyEngine.js';
import {
  buildExecutionSnapshot,
  detectInternalInstructionsInSnapshot,
  formatApprovalExecutionPreview,
  resolveStoredApprovalRecord,
  saveAndPersistApprovalSnapshot,
} from '../policy/approvalBinding.js';
import { buildZaloCampaignApprovalSnapshot } from '../policy/executionSnapshotBuilders.js';

export const zaloRouter = Router();

const zaloMediaDir = path.join(config.uploadsDir, 'zalo');
fs.mkdirSync(zaloMediaDir, { recursive: true });

const zaloUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      fs.mkdirSync(zaloMediaDir, { recursive: true });
      cb(null, zaloMediaDir);
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').slice(0, 12).toLowerCase() || '.bin';
      cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`);
    },
  }),
  limits: { fileSize: 20 * 1024 * 1024 },
});

// Ảnh / video cho chiến dịch (video .mp4 tối đa 50MB, kèm ảnh bìa do trình duyệt tạo)
const campaignMediaUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      fs.mkdirSync(zaloMediaDir, { recursive: true });
      cb(null, zaloMediaDir);
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').slice(0, 12).toLowerCase() || '.bin';
      cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`);
    },
  }),
  limits: { fileSize: 50 * 1024 * 1024, files: 2 },
  fileFilter: (_req, file, cb) => {
    const name = (file.originalname || '').toLowerCase();
    const ok = /\.(jpe?g|png|gif|webp|mp4)$/.test(name);
    if (ok) cb(null, true);
    else cb(new AppError('Chỉ nhận ảnh (JPG, PNG, GIF, WEBP) hoặc video MP4.', 400, 'BAD_FILE_TYPE'));
  },
});

const TASK_TYPE_LABELS: Record<string, string> = {
  friend: 'Kết bạn Zalo',
  message: 'Nhắn bạn bè / Người lạ',
  group: 'Tương tác nhóm',
  post: 'Đăng nhóm Zalo',
};

// ---- 1. Overview & Global Kill Switch ----
zaloRouter.get('/overview', async (_req, res, next) => {
  try {
    const [summary, campaigns, accounts] = await Promise.all([
      zaloRepo.getZaloSummary(),
      zaloRepo.listCampaigns(),
      zaloRepo.listAccounts(),
    ]);
    res.json({
      data: {
        ...summary,
        recent_campaigns: campaigns.slice(0, 8),
        accounts: accounts.map(sanitizeAccount),
      },
    });
  } catch (err) {
    next(err);
  }
});

zaloRouter.post('/global-pause', async (req, res, next) => {
  try {
    const paused = Boolean(req.body?.paused);
    await zaloRepo.setGlobalPaused(paused);
    broadcastRealtime('zalo_campaigns', 'UPDATE');
    broadcastRealtime('settings', 'UPDATE');
    res.json({ data: { global_paused: paused } });
  } catch (err) {
    next(err);
  }
});

// ---- 2. Accounts & Real QR Login ----
zaloRouter.get('/accounts', async (_req, res, next) => {
  try {
    const [accounts, globalPaused] = await Promise.all([
      zaloRepo.listAccounts(),
      zaloRepo.getGlobalPaused(),
    ]);
    res.json({
      data: accounts.map(sanitizeAccount),
      global_paused: globalPaused,
    });
  } catch (err) {
    next(err);
  }
});

zaloRouter.post('/accounts/qr', async (req, res, next) => {
  try {
    const existingId = typeof req.body?.accountId === 'string' ? req.body.accountId : '';
    let acc = existingId ? await zaloRepo.getAccount(existingId) : null;
    if (!acc) {
      acc = await zaloRepo.createAccount({
        name: String(req.body?.name || 'Tài khoản Zalo mới').trim(),
        phone: String(req.body?.phone || '').trim(),
        account_group: String(req.body?.account_group || 'Tuyển dụng').trim(),
        status: 'QR_WAITING',
      });
    }
    const qrRes = await zaloPersonalService.startQrSession(acc.id);
    broadcastRealtime('zalo_accounts', 'INSERT', acc.id);
    res.status(201).json({
      data: {
        account: sanitizeAccount(acc),
        ...qrRes,
      },
    });
  } catch (err) {
    next(err);
  }
});

zaloRouter.get('/accounts/:id/qr-status', async (req, res, next) => {
  try {
    const status = await zaloPersonalService.getQrStatus(req.params.id);
    res.json({ data: status });
  } catch (err) {
    next(err);
  }
});

const updateAccountSchema = z.object({
  name: z.string().trim().min(1).optional(),
  phone: z.string().trim().optional(),
  enabled: z.boolean().optional(),
  account_group: z.string().trim().min(1).optional(),
  daily_friend_limit: z.number().int().min(0).max(200).optional(),
  daily_stranger_limit: z.number().int().min(0).max(200).optional(),
  daily_group_post_limit: z.number().int().min(0).max(100).optional(),
  reset_restricted: z.boolean().optional(),
});

zaloRouter.patch('/accounts/:id', async (req, res, next) => {
  try {
    const acc = await zaloRepo.getAccount(req.params.id);
    if (!acc) throw new AppError('Không tìm thấy tài khoản Zalo.', 404, 'NOT_FOUND');
    const body = updateAccountSchema.parse(req.body);
    const { reset_restricted, ...patch } = body;
    const finalPatch: Record<string, unknown> = { ...patch };
    if (reset_restricted && acc.status === 'restricted') {
      finalPatch.status = acc.session_data ? 'active' : 'disconnected';
      finalPatch.restricted_reason = '';
      finalPatch.health_score = 80;
    }
    const updated = await zaloRepo.updateAccount(acc.id, finalPatch);
    broadcastRealtime('zalo_accounts', 'UPDATE', updated.id);
    res.json({ data: sanitizeAccount(updated) });
  } catch (err) {
    next(err);
  }
});

zaloRouter.post('/accounts/:id/sync', async (req, res, next) => {
  try {
    const acc = await zaloRepo.getAccount(req.params.id);
    if (!acc) throw new AppError('Không tìm thấy tài khoản Zalo.', 404, 'NOT_FOUND');
    const result = await zaloPersonalService.syncAll(acc.id);
    const fresh = await zaloRepo.getAccount(acc.id);
    res.json({
      data: {
        ...result,
        account: fresh ? sanitizeAccount(fresh) : sanitizeAccount(acc),
      },
    });
  } catch (err) {
    next(err);
  }
});

zaloRouter.post('/accounts/:id/check', async (req, res, next) => {
  try {
    const result = await zaloPersonalService.checkConnection(req.params.id);
    res.json({ data: result });
  } catch (err) {
    next(err);
  }
});

zaloRouter.delete('/accounts/:id', async (req, res, next) => {
  try {
    zaloPersonalService.deleteSession(req.params.id);
    await zaloRepo.deleteAccount(req.params.id);
    broadcastRealtime('zalo_accounts', 'DELETE', req.params.id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ---- 3. AI Sources for Wizard (Completed AI Tasks) ----
zaloRouter.get('/ai-sources', async (_req, res, next) => {
  try {
    const tasks = await repo.listTasks({ status: 'COMPLETED' });
    const phoneRegex = /(?:\+84|84|0)(?:3|5|7|8|9)\d{8}\b/g;

    const items = tasks.map((t) => {
      const text = t.output_text || '';
      const phones = Array.from(new Set(text.match(phoneRegex) || []));
      return {
        id: t.id,
        code: t.code,
        title: t.title,
        output_text: text,
        output_files: t.output_files || [],
        extracted_phones: phones,
        updated_at: t.updated_at,
      };
    });

    res.json({ data: items });
  } catch (err) {
    next(err);
  }
});

// ---- 4. Campaigns ----
zaloRouter.get('/campaigns', async (req, res, next) => {
  try {
    const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined;
    const task_type = typeof req.query.type === 'string' && req.query.type ? req.query.type : undefined;
    const [campaigns, approvals] = await Promise.all([
      zaloRepo.listCampaigns({ status, task_type }),
      repo.listApprovals(),
    ]);
    const appMap = new Map(approvals.map((a) => [a.id, a]));
    const enriched = campaigns.map((c) => ({
      ...c,
      approval: c.approval_id ? appMap.get(c.approval_id) || null : null,
      media: describeMedia(c.attachments),
    }));
    res.json({ data: enriched });
  } catch (err) {
    next(err);
  }
});

const targetSchema = z.object({
  id: z.string().optional(),
  phone: z.string().optional(),
  uid: z.string().optional(),
  group_id: z.string().optional(),
  group_link: z.string().optional(),
  account_id: z.string().optional(),
  name: z.string().optional(),
  basis: z.string().optional(),
  is_self: z.boolean().optional(),
  action: z.enum(['message', 'friend']).optional(),
});

const createCampaignSchema = z.object({
  title: z.string().trim().min(1, 'Tên chiến dịch không được để trống.'),
  task_type: z.enum(['friend', 'message', 'group', 'post', 'join_group']).default('message'),
  account_ids: z.array(z.string().uuid()).optional().default([]),
  target_source: z.string().optional().default(''),
  targets: z.array(targetSchema).optional().default([]),
  targets_text: z.string().optional(),
  message_content: z.string().trim().optional().default(''),
  variant_content: z.string().optional().default(''),
  attachments: z.array(z.string()).optional().default([]),
  start_time: z.string().optional().default('07:00'),
  end_time: z.string().optional().default('21:00'),
  daily_limit: z.number().int().min(1).max(200).optional().default(30),
  min_delay_sec: z.number().int().min(10).max(3600).optional().default(25),
  max_delay_sec: z.number().int().min(10).max(3600).optional().default(60),
  distribution_mode: z.string().optional().default('rotate'),
  source_task_id: z.string().uuid().nullable().optional(),
  content_task_id: z.string().uuid().nullable().optional(),
  draft: z.boolean().optional().default(false),
  created_by: z.string().optional().default('director'),
});

function parseTargetsFromText(text?: string, taskType?: string): ZaloCampaignTarget[] {
  if (!text) return [];
  if (taskType === 'join_group') {
    const matches = text.match(/https?:\/\/(?:www\.)?zalo\.me\/g\/[a-zA-Z0-9_-]+/gi) || [];
    const seen = new Set<string>();
    const out: ZaloCampaignTarget[] = [];
    for (const raw of matches) {
      const link = raw.replace(/^http:\/\//i, 'https://');
      const key = link.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        group_link: link,
        name: link.replace(/^https?:\/\/(?:www\.)?zalo\.me\/g\//i, 'Nhóm '),
        basis: 'Liên kết nhóm Zalo',
      });
    }
    return out;
  }
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const out: ZaloCampaignTarget[] = [];
  for (const line of lines) {
    if (line.toLowerCase() === 'self') {
      out.push({ uid: 'self', is_self: true, name: 'Chính tài khoản Zalo của tôi', basis: 'Kiểm thử nội bộ' });
      continue;
    }
    const linkMatch = /https?:\/\/(?:www\.)?zalo\.me\/g\/[a-zA-Z0-9_-]+/i.exec(line);
    if (linkMatch) {
      const link = linkMatch[0].replace(/^http:\/\//i, 'https://');
      const namePart = line.replace(linkMatch[0], '').replace(/[-,|;]+/g, ' ').trim();
      out.push({
        group_link: link,
        name: namePart || link.replace(/^https?:\/\/(?:www\.)?zalo\.me\/g\//i, 'Nhóm '),
        basis: 'Liên kết nhóm Zalo',
      });
      continue;
    }
    const phoneMatch = /(?:\+84|84|0)(?:3|5|7|8|9)\d{8}/.exec(line.replace(/[\s.-]/g, ''));
    if (phoneMatch) {
      const phone = phoneMatch[0].replace(/^(\+84|84)/, '0');
      const namePart = line.replace(phoneMatch[0], '').replace(/[-,|;]+/g, ' ').trim();
      out.push({ phone, name: namePart || phone, basis: 'Danh sách nhập' });
    } else if (/^\d{8,22}$/.test(line)) {
      out.push({ uid: line, name: `Zalo ${line.slice(-4)}`, basis: 'Danh sách nhập' });
    } else {
      out.push({ name: line, basis: 'Danh sách nhập' });
    }
  }
  return out;
}

zaloRouter.post('/campaigns', async (req, res, next) => {
  try {
    const body = createCampaignSchema.parse(req.body);
    if (body.task_type !== 'join_group' && !body.message_content.trim()) {
      res.status(400).json({ error: { message: 'Nội dung chiến dịch không được để trống.' } });
      return;
    }
    const effectiveMessage =
      body.message_content.trim() ||
      (body.task_type === 'join_group' ? 'Tham gia nhóm Zalo theo danh sách liên kết' : '');
    let parsedTargets: ZaloCampaignTarget[] =
      body.targets.length > 0 ? body.targets : parseTargetsFromText(body.targets_text, body.task_type);

    // Chế độ "all_accounts" cho Tham gia nhóm: nhân bản danh sách link cho từng tài khoản đã chọn
    if (body.task_type === 'join_group' && body.distribution_mode === 'all_accounts' && body.account_ids.length > 1) {
      const expanded: ZaloCampaignTarget[] = [];
      for (const t of parsedTargets) {
        for (const accId of body.account_ids) {
          expanded.push({ ...t, account_id: accId });
        }
      }
      parsedTargets = expanded;
    }

    // Chế độ Đăng nhóm (post): BẮT BUỘC xác thực nhóm thuộc đúng tài khoản Zalo đã chọn & ghim account_id
    if (body.task_type === 'post' && parsedTargets.length > 0) {
      const allGroups = await zaloRepo.listGroups();
      const allowedAccIds = new Set(body.account_ids);
      const validatedTargets: ZaloCampaignTarget[] = [];
      for (const t of parsedTargets) {
        const gid = String(t.group_id || t.uid || '').trim();
        if (!gid) {
          validatedTargets.push(t);
          continue;
        }
        const matchingRows = allGroups.filter(
          (g) =>
            g.group_id === gid &&
            g.is_joined !== false &&
            (allowedAccIds.size === 0 || allowedAccIds.has(g.account_id))
        );
        if (matchingRows.length === 0) {
          throw new AppError(
            `Tài khoản Zalo đã chọn không phải thành viên của nhóm "${t.name || gid}". Vui lòng chọn đúng tài khoản thuộc nhóm đó.`,
            400,
            'GROUP_ACCOUNT_MISMATCH'
          );
        }
        const preferred =
          (t.account_id ? matchingRows.find((g) => g.account_id === t.account_id) : undefined) || matchingRows[0];
        validatedTargets.push({
          ...t,
          group_id: gid,
          account_id: preferred.account_id,
        });
      }
      parsedTargets = validatedTargets;
    }
    body.message_content = effectiveMessage;

    // Every outbound Zalo campaign is ALWAYS level = 'red' and starts in 'pending_approval' (unless explicit draft)
    const code = await zaloRepo.nextCampaignCode();
    const campaign = await zaloRepo.createCampaign({
      code,
      title: body.title,
      task_type: body.task_type,
      status: body.draft ? 'draft' : 'pending_approval',
      approval_id: null,
      source_task_id: body.source_task_id ?? null,
      content_task_id: body.content_task_id ?? null,
      account_ids: body.account_ids,
      target_source: body.target_source,
      targets: parsedTargets,
      target_count: parsedTargets.length,
      message_content: body.message_content,
      variant_content: body.variant_content,
      attachments: body.attachments,
      start_time: body.start_time,
      end_time: body.end_time,
      daily_limit: body.daily_limit,
      min_delay_sec: body.min_delay_sec,
      max_delay_sec: body.max_delay_sec,
      distribution_mode: body.distribution_mode,
      created_by: body.created_by,
    });

    let approvalId: string | null = null;
    let zaloCampSnapshot = null;
    if (!body.draft) {
      const accounts = await zaloRepo.listAccounts();
      const selectedAccounts =
        body.account_ids.length > 0
          ? accounts.filter((a) => body.account_ids.includes(a.id))
          : accounts.filter((a) => a.status === 'active' && a.enabled);
      const accountsForSnap =
        selectedAccounts.length > 0
          ? selectedAccounts
          : body.account_ids.map((id) => ({ id, zalo_id: '', name: id }));
      const selectedAccNames = accountsForSnap.map((a) => a.name);

      // R01: Build Parent + ALL Child payloads covering EVERY selected account x EVERY target x EVERY personalized part
      zaloCampSnapshot = buildZaloCampaignApprovalSnapshot({
        campaignId: campaign.id,
        taskType: body.task_type,
        accounts: accountsForSnap,
        targets: parsedTargets,
        messageContent: body.message_content,
        variantContent: body.variant_content,
        attachments: body.attachments || [],
        scheduleWindow: `${body.start_time}-${body.end_time}`,
        startTime: body.start_time,
        endTime: body.end_time,
        dailyLimit: body.daily_limit,
        minDelaySec: body.min_delay_sec,
        maxDelaySec: body.max_delay_sec,
        distributionMode: body.distribution_mode,
        approvedVersion: 1,
      });
      const leak = detectInternalInstructionsInSnapshot(zaloCampSnapshot);
      if (!leak.clean) {
        await zaloRepo.updateCampaign(campaign.id, { status: 'rejected' }).catch(() => undefined);
        throw new AppError(
          `Không thể tạo chiến dịch Zalo chứa chỉ dẫn nội bộ (${leak.matchedSignals.join(', ')}).`,
          400,
          'INTERNAL_INSTRUCTIONS_LEAKED',
        );
      }

      const approvalSummary = [
        `Chiến dịch Zalo (${code}): ${body.title}`,
        `Loại tác vụ: ${TASK_TYPE_LABELS[body.task_type] || body.task_type}`,
        `Nguồn đối tượng: ${body.target_source || 'Danh sách đã chọn'}`,
        `Tài khoản sử dụng (${accountsForSnap.length}): ${selectedAccNames.length > 0 ? selectedAccNames.join(', ') : 'Chưa chọn tài khoản online'}`,
        `Khung giờ: ${body.start_time}–${body.end_time} (UTC+7) · Trần nội bộ: ${body.daily_limit} lượt/tài khoản/ngày`,
        '',
        formatApprovalExecutionPreview(zaloCampSnapshot),
      ].join('\n');

      const approval = await repo.createApproval({
        title: `[Kênh Zalo] ${code} – ${body.title}`,
        content: approvalSummary,
        level: 'red',
        plan_version: 1,
      });
      approvalId = approval.id;
      campaign.approval_id = approval.id;
      await zaloRepo.updateCampaign(campaign.id, { approval_id: approval.id });
    }

    if (approvalId && zaloCampSnapshot) {
      await saveAndPersistApprovalSnapshot({
        approval_id: approvalId,
        company_id: config.defaultCompanyId,
        kind: 'execution',
        entity_type: 'zalo_campaign',
        entity_id: campaign.id,
        version: 1,
        status: 'pending',
        snapshot: zaloCampSnapshot,
      });
    }

    let finalCampaign = campaign;
    if (approvalId && !body.draft) {
      const didAuto = await autoApproveIfFullMode(approvalId);
      if (didAuto) {
        finalCampaign = (await zaloRepo.getCampaign(campaign.id)) || campaign;
      } else {
        broadcastRealtime('approvals', 'INSERT', approvalId);
      }
    }

    broadcastRealtime('zalo_campaigns', 'INSERT', finalCampaign.id);
    res.status(201).json({ data: finalCampaign });
  } catch (err) {
    next(err);
  }
});

zaloRouter.get('/campaigns/:id', async (req, res, next) => {
  try {
    const camp = await zaloRepo.getCampaign(req.params.id);
    if (!camp) throw new AppError('Không tìm thấy chiến dịch Zalo.', 404, 'NOT_FOUND');

    const logLimit = Math.max(500, Math.min(5000, (camp.target_count || 0) + 100));
    const [logs, accounts, approval] = await Promise.all([
      zaloRepo.listCampaignLogs(camp.id, logLimit),
      zaloRepo.listAccounts(),
      camp.approval_id ? repo.getApproval(camp.approval_id) : Promise.resolve(null),
    ]);

    // Bổ sung ảnh đại diện người nhận cho các lượt cũ chưa lưu avatar
    const missingUids = logs
      .filter((l) => !l.recipient_avatar && l.recipient_zalo_id)
      .map((l) => String(l.recipient_zalo_id));
    if (missingUids.length > 0) {
      const avatars = await zaloRepo.findAvatarsByUids(missingUids).catch(() => new Map<string, string>());
      logs.forEach((l) => {
        if (!l.recipient_avatar && l.recipient_zalo_id) {
          l.recipient_avatar = avatars.get(String(l.recipient_zalo_id)) || null;
        }
      });
    }

    // Liên kết từng lượt gửi với hội thoại trong Hộp thư + tin trả lời của khách
    const convLinks = await zaloRepo
      .findCampaignLogConversations(logs)
      .catch(() => new Map<string, { conversation_id: string; reply_text: string | null; reply_at: string | null }>());
    const logsOut = logs.map((l) => {
      const link = convLinks.get(l.id);
      return {
        ...l,
        conversation_id: link?.conversation_id ?? null,
        reply_text: link?.reply_text ?? null,
        reply_at: link?.reply_at ?? l.replied_at ?? null,
      };
    });

    const accMap = new Map(accounts.map((a) => [a.id, a]));
    const selectedIds =
      camp.account_ids.length > 0
        ? camp.account_ids
        : Array.from(new Set(logs.map((l) => l.account_id).filter((x): x is string => Boolean(x))));

    const byAccount = selectedIds.map((aid) => {
      const acc = accMap.get(aid);
      const aLogs = logs.filter((l) => l.account_id === aid);
      return {
        account_id: aid,
        name: acc?.name || aLogs[0]?.sender_name || 'Tài khoản Zalo',
        avatar: acc?.avatar || null,
        status: acc?.status || 'disconnected',
        processed: aLogs.length,
        success: aLogs.filter((l) => l.status === 'success').length,
        error: aLogs.filter((l) => l.status === 'error' || l.status === 'blocked').length,
        sent_today: acc?.sent_today || 0,
        daily_limit: acc?.daily_stranger_limit || camp.daily_limit,
      };
    });

    res.json({
      data: {
        ...camp,
        approval,
        media: describeMedia(camp.attachments),
        by_account: byAccount,
        logs: logsOut,
      },
    });
  } catch (err) {
    next(err);
  }
});

zaloRouter.post('/campaigns/:id/pause', async (req, res, next) => {
  try {
    const camp = await zaloRepo.getCampaign(req.params.id);
    if (!camp) throw new AppError('Không tìm thấy chiến dịch Zalo.', 404, 'NOT_FOUND');
    const updated = await zaloRepo.updateCampaign(camp.id, { status: 'paused' });
    broadcastRealtime('zalo_campaigns', 'UPDATE', updated.id);
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

zaloRouter.post('/campaigns/:id/resume', async (req, res, next) => {
  try {
    const camp = await zaloRepo.getCampaign(req.params.id);
    if (!camp) throw new AppError('Không tìm thấy chiến dịch Zalo.', 404, 'NOT_FOUND');
    // Strict guardrail: NEVER resume/run unapproved campaign!
    if (!camp.approval_id) {
      throw new AppError('Chiến dịch chưa có yêu cầu phê duyệt mức đỏ từ Giám đốc.', 400, 'APPROVAL_REQUIRED');
    }
    const approval = await repo.getApproval(camp.approval_id);
    if (!approval || approval.status !== 'approved') {
      throw new AppError(
        'Chiến dịch chưa được Giám đốc phê duyệt mức đỏ nên không thể chạy.',
        400,
        'APPROVAL_REQUIRED'
      );
    }
    const updated = await zaloRepo.updateCampaign(camp.id, { status: 'running' });
    broadcastRealtime('zalo_campaigns', 'UPDATE', updated.id);
    void triggerZaloSchedulerTick();
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

const updateCampaignSchema = z.object({
  title: z.string().trim().min(1, 'Tên chiến dịch không được để trống.').optional(),
  message_content: z.string().trim().min(1, 'Nội dung chiến dịch không được để trống.').optional(),
  variant_content: z.string().optional(),
  account_ids: z.array(z.string().uuid()).optional(),
  start_time: z.string().regex(/^\d{1,2}:\d{2}$/).optional(),
  end_time: z.string().regex(/^\d{1,2}:\d{2}$/).optional(),
  daily_limit: z.number().int().min(1).max(200).optional(),
  min_delay_sec: z.number().int().min(10).max(3600).optional(),
  max_delay_sec: z.number().int().min(10).max(3600).optional(),
  attachments: z.array(z.string().max(300).refine((r) => !r.includes('..'), 'Tệp đính kèm không hợp lệ.')).max(10).optional(),
  // continue: giữ tiến độ, chạy tiếp người tiếp theo · restart: gửi lại từ người đầu tiên · save: chỉ lưu
  mode: z.enum(['continue', 'restart', 'save']).default('continue'),
});

// Sửa chiến dịch: đổi nội dung -> cần duyệt lại (mức đỏ); chạy tiếp hoặc chạy lại từ đầu
zaloRouter.patch('/campaigns/:id', async (req, res, next) => {
  try {
    const camp = await zaloRepo.getCampaign(req.params.id);
    if (!camp) throw new AppError('Không tìm thấy chiến dịch Zalo.', 404, 'NOT_FOUND');
    const body = updateCampaignSchema.parse(req.body);
    const { mode, ...fields } = body;
    if (
      fields.min_delay_sec !== undefined &&
      fields.max_delay_sec !== undefined &&
      fields.max_delay_sec < fields.min_delay_sec
    ) {
      throw new AppError('Giãn cách tối đa phải lớn hơn hoặc bằng tối thiểu.', 400, 'VALIDATION_ERROR');
    }

    const patch: Partial<ZaloCampaign> = {};
    (Object.keys(fields) as (keyof typeof fields)[]).forEach((k) => {
      if (fields[k] !== undefined) (patch as Record<string, unknown>)[k] = fields[k];
    });

    const sameList = (a: string[] = [], b: string[] = []) => a.length === b.length && a.every((x, i) => x === b[i]);
    const contentChanged =
      (fields.message_content !== undefined && fields.message_content !== camp.message_content) ||
      (fields.variant_content !== undefined && (fields.variant_content || '') !== (camp.variant_content || '')) ||
      (fields.attachments !== undefined && !sameList(fields.attachments, camp.attachments || []));

    if (mode === 'restart') {
      Object.assign(patch, {
        sent_count: 0,
        success_count: 0,
        error_count: 0,
        reply_count: 0,
        sent_today: 0,
        run_started_at: new Date().toISOString(),
      });
    }

    const targetCount = Array.isArray(camp.targets) ? camp.targets.length : camp.target_count;
    const progressAfter = mode === 'restart' ? 0 : camp.sent_count;
    const hasWorkLeft = progressAfter < targetCount;

    let approval = camp.approval_id ? await repo.getApproval(camp.approval_id) : null;
    const needsReapproval = contentChanged && camp.status !== 'draft' && hasWorkLeft;
    if (needsReapproval) {
      // Nội dung gửi ra ngoài đã đổi -> luôn cần Giám đốc duyệt lại (mức đỏ) kèm snapshot phiên bản mới & diff
      const newVersion = (camp.approved_version || 1) + 1;
      const title = fields.title ?? camp.title;
      const prevRec = camp.approval_id
        ? await resolveStoredApprovalRecord(camp.approval_id).catch(() => null)
        : null;
      const accounts = await zaloRepo.listAccounts();
      const targetAccountIds = fields.account_ids ?? camp.account_ids ?? [];
      const selectedAccounts =
        targetAccountIds.length > 0
          ? accounts.filter((a) => targetAccountIds.includes(a.id))
          : accounts.filter((a) => a.status === 'active' && a.enabled);
      const accountsForSnap =
        selectedAccounts.length > 0
          ? selectedAccounts
          : targetAccountIds.map((id) => ({ id, zalo_id: '', name: id }));

      const reapprovalSnap = buildZaloCampaignApprovalSnapshot({
        campaignId: camp.id,
        taskType: camp.task_type,
        accounts: accountsForSnap,
        targets: Array.isArray(camp.targets) ? camp.targets : [],
        messageContent: fields.message_content ?? camp.message_content,
        variantContent: fields.variant_content ?? camp.variant_content,
        attachments: fields.attachments ?? camp.attachments ?? [],
        scheduleWindow: `${fields.start_time ?? camp.start_time}-${fields.end_time ?? camp.end_time}`,
        startTime: fields.start_time ?? camp.start_time,
        endTime: fields.end_time ?? camp.end_time,
        dailyLimit: fields.daily_limit ?? camp.daily_limit,
        minDelaySec: fields.min_delay_sec ?? camp.min_delay_sec,
        maxDelaySec: fields.max_delay_sec ?? camp.max_delay_sec,
        distributionMode: camp.distribution_mode,
        approvedVersion: newVersion,
      });
      const leak = detectInternalInstructionsInSnapshot(reapprovalSnap);
      if (!leak.clean) {
        throw new AppError(
          `Không thể cập nhật nội dung Zalo chứa chỉ dẫn nội bộ (${leak.matchedSignals.join(', ')}).`,
          400,
          'INTERNAL_INSTRUCTIONS_LEAKED',
        );
      }

      approval = await repo.createApproval({
        title: `[Kênh Zalo] ${camp.code} – ${title} (sửa lần ${newVersion - 1})`,
        content: [
          `Chiến dịch Zalo (${camp.code}) đã được sửa nội dung, cần duyệt lại trước khi gửi tiếp.`,
          `Cách chạy sau khi duyệt: ${mode === 'restart' ? 'Chạy lại từ đầu' : 'Chạy tiếp từ người tiếp theo'}`,
          '',
          formatApprovalExecutionPreview(reapprovalSnap, {
            previousSnapshot: prevRec?.snapshot ?? null,
            version: newVersion,
          }),
        ].join('\n'),
        level: 'red',
        plan_version: newVersion,
      });
      await saveAndPersistApprovalSnapshot({
        approval_id: approval.id,
        company_id: config.defaultCompanyId,
        kind: 'execution',
        entity_type: 'zalo_campaign',
        entity_id: camp.id,
        version: newVersion,
        status: 'pending',
        snapshot: reapprovalSnap,
        previous_snapshot: prevRec?.snapshot ?? null,
      });
      patch.approval_id = approval.id;
      patch.approved_version = newVersion;
    }

    let nextStatus: ZaloCampaign['status'] = camp.status;
    if (!hasWorkLeft) nextStatus = 'completed';
    else if (needsReapproval) nextStatus = 'pending_approval';
    else if (camp.status === 'draft') nextStatus = 'draft';
    else if (mode === 'save') {
      if (camp.status === 'completed') nextStatus = 'paused';
    } else if (approval?.status === 'approved') nextStatus = 'running';
    else nextStatus = 'pending_approval';
    patch.status = nextStatus;

    let updated = await zaloRepo.updateCampaign(camp.id, patch);
    let finalNeedsApproval = needsReapproval;
    if (needsReapproval && approval) {
      const didAuto = await autoApproveIfFullMode(approval.id);
      if (didAuto) {
        finalNeedsApproval = false;
        updated = (await zaloRepo.getCampaign(camp.id)) || updated;
      } else {
        broadcastRealtime('approvals', 'INSERT', approval.id);
      }
    }
    broadcastRealtime('zalo_campaigns', 'UPDATE', updated.id);
    if (updated.status === 'running') {
      resetCampaignScheduleWait(updated.id);
      void triggerZaloSchedulerTick();
    }
    res.json({ data: { ...updated, media: describeMedia(updated.attachments || []) }, needs_approval: finalNeedsApproval });
  } catch (err) {
    next(err);
  }
});

zaloRouter.delete('/campaigns/:id', async (req, res, next) => {
  try {
    const camp = await zaloRepo.getCampaign(req.params.id);
    if (!camp) throw new AppError('Không tìm thấy chiến dịch Zalo.', 404, 'NOT_FOUND');
    await zaloRepo.deleteCampaign(camp.id);
    broadcastRealtime('zalo_campaigns', 'DELETE', camp.id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ---- 5. Unified Inbox & AI CSKH ----
zaloRouter.get('/inbox', async (req, res, next) => {
  try {
    const accountId = typeof req.query.accountId === 'string' && req.query.accountId ? req.query.accountId : undefined;
    const campaignId =
      typeof req.query.campaignId === 'string' && req.query.campaignId ? req.query.campaignId : undefined;
    const leadLabel =
      typeof req.query.leadLabel === 'string' && req.query.leadLabel ? req.query.leadLabel : undefined;
    const q = typeof req.query.q === 'string' && req.query.q ? req.query.q : undefined;

    const [conversations, accounts, campaigns, friends, groups] = await Promise.all([
      zaloRepo.listConversations({ accountId, campaignId, leadLabel, q }),
      zaloRepo.listAccounts(),
      zaloRepo.listCampaigns(),
      zaloRepo.listFriends(accountId).catch(() => []),
      zaloRepo.listGroups(accountId).catch(() => []),
    ]);

    const accMap = new Map(accounts.map((a) => [a.id, a]));
    const campMap = new Map(campaigns.map((c) => [c.id, c]));
    const friendAvatarMap = new Map<string, string>();
    for (const f of friends) {
      if (f.avatar) friendAvatarMap.set(`${f.account_id}:${f.zalo_user_id}`, f.avatar);
    }
    const groupAvatarMap = new Map<string, string>();
    for (const g of groups) {
      if (g.avatar) groupAvatarMap.set(`${g.account_id}:${g.group_id}`, g.avatar);
    }

    // Backfill missing avatars from synced friends/groups first, then live Zalo getUserInfo for top missing direct chats
    const missingDirectByAcc = new Map<string, string[]>();
    const resolvedConvAvatars = new Map<string, string>();

    for (const c of conversations) {
      if (c.peer_avatar) continue;
      if (c.conversation_type === 'GROUP') {
        const gAvt = groupAvatarMap.get(`${c.account_id}:${c.peer_id}`);
        if (gAvt) {
          resolvedConvAvatars.set(c.id, gAvt);
          void zaloRepo.updateConversation(c.id, { peer_avatar: gAvt }).catch(() => {});
        }
      } else {
        const acc = accMap.get(c.account_id);
        if (c.peer_id === acc?.zalo_id || c.peer_id === '0') {
          if (acc?.avatar) {
            resolvedConvAvatars.set(c.id, acc.avatar);
            void zaloRepo.updateConversation(c.id, { peer_avatar: acc.avatar }).catch(() => {});
          }
          continue;
        }
        const fAvt = friendAvatarMap.get(`${c.account_id}:${c.peer_id}`);
        if (fAvt) {
          resolvedConvAvatars.set(c.id, fAvt);
          void zaloRepo.updateConversation(c.id, { peer_avatar: fAvt }).catch(() => {});
        } else {
          const list = missingDirectByAcc.get(c.account_id) || [];
          if (list.length < 15) {
            list.push(c.peer_id);
            missingDirectByAcc.set(c.account_id, list);
          }
        }
      }
    }

    // Resolve remaining missing direct peer avatars asynchronously so inbox list returns instantly
    if (missingDirectByAcc.size > 0) {
      void (async () => {
        for (const [accId, peerIds] of missingDirectByAcc.entries()) {
          const profiles = await zaloPersonalService.resolveMultipleUserProfiles(accId, peerIds).catch(() => new Map());
          for (const c of conversations) {
            if (c.account_id !== accId || c.peer_avatar || resolvedConvAvatars.has(c.id) || c.conversation_type === 'GROUP') {
              continue;
            }
            const prof = profiles.get(c.peer_id);
            if (prof?.avatar) {
              void zaloRepo.updateConversation(c.id, { peer_avatar: prof.avatar }).catch(() => {});
            }
          }
        }
      })();
    }

    const enriched = conversations.map((c) => ({
      ...c,
      peer_avatar: c.peer_avatar || resolvedConvAvatars.get(c.id) || null,
      account_name: accMap.get(c.account_id)?.name || 'Tài khoản Zalo',
      campaign_title: c.campaign_id ? campMap.get(c.campaign_id)?.title || null : null,
    }));

    res.json({ data: enriched });
  } catch (err) {
    next(err);
  }
});

const accountAvatarCache = new Map<string, { avatar: string | null; ts: number }>();

async function getCachedAccountAvatar(accountId: string): Promise<string | null> {
  const hit = accountAvatarCache.get(accountId);
  if (hit && Date.now() - hit.ts < 5 * 60 * 1000) return hit.avatar;
  const acc = await zaloRepo.getAccount(accountId).catch(() => null);
  const avatar = acc?.avatar || null;
  accountAvatarCache.set(accountId, { avatar, ts: Date.now() });
  return avatar;
}

zaloRouter.get('/inbox/:id/messages', async (req, res, next) => {
  try {
    const limitRaw = Number(req.query.limit);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(100, Math.max(10, limitRaw)) : 50;
    const before = typeof req.query.before === 'string' && req.query.before.trim() ? req.query.before.trim() : undefined;

    const [conv, page] = await Promise.all([
      zaloRepo.getConversation(req.params.id),
      zaloRepo.listChatMessagesPage(req.params.id, { limit, before }),
    ]);
    if (!conv) throw new AppError('Không tìm thấy hội thoại.', 404, 'NOT_FOUND');

    const ownAvatar = accountAvatarCache.get(conv.account_id)?.avatar ?? null;
    if (!accountAvatarCache.has(conv.account_id)) {
      void getCachedAccountAvatar(conv.account_id).catch(() => {});
    }

    const messages = page.messages.map((m) => {
      if (m.sender_avatar) return m;
      if (m.is_self && ownAvatar) return { ...m, sender_avatar: ownAvatar };
      if (!m.is_self && conv.conversation_type !== 'GROUP' && conv.peer_avatar) {
        return { ...m, sender_avatar: conv.peer_avatar };
      }
      return m;
    });

    // Non-blocking background avatar backfill if any sender_avatar is still missing
    const missingSenders = new Set<string>();
    for (const m of messages) {
      if (!m.sender_avatar && !m.is_self && m.sender_id && m.sender_id !== '0') {
        missingSenders.add(m.sender_id);
      }
    }
    if (missingSenders.size > 0) {
      void (async () => {
        try {
          const friends = await zaloRepo.listFriends(conv.account_id).catch(() => []);
          const friendMap = new Map(friends.filter((f) => f.avatar).map((f) => [f.zalo_user_id, f.avatar!]));
          const unresolved: string[] = [];
          for (const sid of missingSenders) {
            const avt = friendMap.get(sid);
            if (avt) {
              void zaloRepo.updateChatMessageSenderAvatar(conv.id, sid, avt).catch(() => {});
            } else {
              unresolved.push(sid);
            }
          }
          if (unresolved.length > 0) {
            const live = await zaloPersonalService.resolveMultipleUserProfiles(conv.account_id, unresolved).catch(() => new Map());
            for (const sid of unresolved) {
              const avt = live.get(sid)?.avatar;
              if (avt) void zaloRepo.updateChatMessageSenderAvatar(conv.id, sid, avt).catch(() => {});
            }
          }
        } catch {
          // silent background backfill
        }
      })();
    }

    let updatedConv = conv;
    if (!before && conv.unread_count > 0) {
      updatedConv = { ...conv, unread_count: 0 };
      void zaloRepo.updateConversation(conv.id, { unread_count: 0 }).catch(() => {});
    }
    const crmCustomer = await crmRepo
      .findByZaloPeer(conv.peer_id, conv.peer_phone)
      .catch(() => null);
    res.json({
      data: {
        conversation: updatedConv,
        messages,
        has_more: page.hasMore,
        crm_customer: crmCustomer,
      },
    });
  } catch (err) {
    next(err);
  }
});

// Members list for @mention autocomplete inside a Zalo conversation
zaloRouter.get('/inbox/:id/members', async (req, res, next) => {
  try {
    const conv = await zaloRepo.getConversation(req.params.id);
    if (!conv) throw new AppError('Không tìm thấy hội thoại.', 404, 'NOT_FOUND');

    if (conv.conversation_type !== 'GROUP') {
      return res.json({
        data: conv.peer_id
          ? [
              {
                uid: conv.peer_id,
                name: conv.peer_name,
                avatar: conv.peer_avatar || null,
                is_all: false,
              },
            ]
          : [],
      });
    }

    const [liveMembers, messages, friends, acc] = await Promise.all([
      zaloPersonalService.getGroupMembers(conv.account_id, conv.peer_id).catch(() => []),
      zaloRepo.listChatMessages(conv.id).catch(() => []),
      zaloRepo.listFriends(conv.account_id).catch(() => []),
      zaloRepo.getAccount(conv.account_id).catch(() => null),
    ]);

    const map = new Map<string, { uid: string; name: string; avatar: string | null; is_all: boolean }>();
    for (const m of liveMembers) {
      map.set(m.uid, { uid: m.uid, name: m.name, avatar: m.avatar, is_all: false });
    }
    const friendMap = new Map(friends.map((f) => [f.zalo_user_id, f]));
    // Also merge recent senders in this group so active participants are always taggable
    for (const msg of messages) {
      if (!msg.sender_id || msg.sender_id === '0') continue;
      if (acc?.zalo_id && msg.sender_id === acc.zalo_id) continue;
      if (!map.has(msg.sender_id) && msg.sender_name && msg.sender_name !== 'Thành viên Zalo') {
        const f = friendMap.get(msg.sender_id);
        map.set(msg.sender_id, {
          uid: msg.sender_id,
          name: msg.sender_name,
          avatar: msg.sender_avatar || f?.avatar || null,
          is_all: false,
        });
      }
    }

    const sorted = Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name, 'vi'));
    res.json({
      data: [
        { uid: '-1', name: 'All', avatar: null, is_all: true },
        ...sorted,
      ],
    });
  } catch (err) {
    next(err);
  }
});

zaloRouter.post('/inbox/:id/suggest', async (req, res, next) => {
  try {
    const conv = await zaloRepo.getConversation(req.params.id);
    if (!conv) throw new AppError('Không tìm thấy hội thoại.', 404, 'NOT_FOUND');
    const text =
      typeof req.body?.text === 'string' && req.body.text.trim()
        ? req.body.text.trim()
        : buildAiCskhDraftReply(conv.peer_name, conv.last_message);
    const updated = await zaloRepo.updateConversation(conv.id, {
      ai_suggested_reply: text,
      ai_reply_status: 'suggested',
    });
    broadcastRealtime('zalo_inbox', 'UPDATE', conv.id);
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

// Upload image/file attachment for Zalo Unified Inbox composer
zaloRouter.post(
  '/campaign-media',
  campaignMediaUpload.fields([
    { name: 'file', maxCount: 1 },
    { name: 'thumb', maxCount: 1 },
  ]),
  async (req, res, next) => {
    try {
      const files = req.files as Record<string, Express.Multer.File[]> | undefined;
      const main = files?.file?.[0];
      if (!main) throw new AppError('Chưa chọn ảnh hoặc video.', 400, 'NO_FILES');
      const thumb = files?.thumb?.[0];
      let originalName = main.originalname || main.filename;
      try {
        const decoded = Buffer.from(originalName, 'latin1').toString('utf8');
        if (decoded && !decoded.includes('\ufffd')) originalName = decoded;
      } catch {
        // giữ nguyên
      }
      const kind = mediaKindOf(main.filename);
      const num = (v: unknown) => {
        const n = Math.round(Number(v));
        return Number.isFinite(n) && n > 0 ? n : undefined;
      };
      writeMediaMeta(main.path, {
        kind,
        original_name: originalName,
        thumb: kind === 'video' && thumb ? thumb.filename : null,
        duration: kind === 'video' ? num(req.body?.duration) : undefined,
        width: num(req.body?.width),
        height: num(req.body?.height),
      });
      const [info] = describeMedia([`zalo/${main.filename}`]);
      res.status(201).json({ data: info });
    } catch (err) {
      next(err);
    }
  }
);

zaloRouter.post('/inbox/upload', zaloUpload.array('files', 5), async (req, res, next) => {
  try {
    const files = req.files as Express.Multer.File[] | undefined;
    if (!files || files.length === 0) {
      throw new AppError('Chưa chọn ảnh hoặc tệp đính kèm.', 400, 'NO_FILES');
    }
    const items = files.map((f) => {
      // Fix latin1-encoded UTF-8 Vietnamese filenames from multipart headers
      let originalName = f.originalname || f.filename;
      try {
        const decoded = Buffer.from(originalName, 'latin1').toString('utf8');
        if (decoded && !decoded.includes('\ufffd')) originalName = decoded;
      } catch {
        // keep original
      }
      const isImage = /^image\//i.test(f.mimetype) || /\.(jpe?g|png|gif|webp|bmp)$/i.test(originalName);
      return {
        stored_name: f.filename,
        original_name: originalName,
        url: `/api/zalo-media/${encodeURIComponent(f.filename)}`,
        mimetype: f.mimetype,
        size: f.size,
        is_image: isImage,
      };
    });
    res.status(201).json({ data: items });
  } catch (err) {
    next(err);
  }
});

// Director clicks "Duyệt gửi" (mode='approve_and_send') OR submits to Approvals page (mode='request_approval')
zaloRouter.post('/inbox/:id/send-reply', async (req, res, next) => {
  try {
    const conv = await zaloRepo.getConversation(req.params.id);
    if (!conv) throw new AppError('Không tìm thấy hội thoại.', 404, 'NOT_FOUND');

    interface ReqAttachment {
      stored_name?: string;
      original_name?: string;
      url?: string;
      is_image?: boolean;
    }
    const rawAttachments: ReqAttachment[] = Array.isArray(req.body?.attachments) ? req.body.attachments : [];
    const safeAttachments = rawAttachments
      .map((a) => {
        const safeName = path.basename(String(a?.stored_name || '')).trim();
        if (!safeName) return null;
        const localPath = path.join(zaloMediaDir, safeName);
        if (!fs.existsSync(localPath)) return null;
        return {
          stored_name: safeName,
          original_name: String(a?.original_name || safeName),
          url: String(a?.url || `/api/zalo-media/${encodeURIComponent(safeName)}`),
          is_image: Boolean(a?.is_image) || /\.(jpe?g|png|gif|webp|bmp)$/i.test(safeName),
          localPath,
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));

    const text = String(req.body?.text ?? (safeAttachments.length > 0 ? '' : conv.ai_suggested_reply || '')).trim();
    if (!text && safeAttachments.length === 0) {
      throw new AppError('Vui lòng nhập nội dung hoặc đính kèm ảnh/tệp trước khi gửi.', 400, 'EMPTY_MESSAGE');
    }
    const mode = req.body?.mode === 'request_approval' ? 'request_approval' : 'approve_and_send';

    const acc = await zaloRepo.getAccount(conv.account_id);
    if (!acc) throw new AppError('Không tìm thấy tài khoản Zalo gửi.', 404, 'NOT_FOUND');

    const attSummary =
      safeAttachments.length > 0
        ? `\nĐính kèm (${safeAttachments.length}): ${safeAttachments.map((a) => a.original_name).join(', ')}`
        : '';

    if (mode === 'request_approval') {
      const replySnap = buildExecutionSnapshot({
        action: conv.conversation_type === 'GROUP' ? 'zalo.group_message' : 'zalo.direct_message',
        channel: 'zalo',
        senderAccountId: acc.id,
        targetIds: [conv.peer_id],
        contentText: text || '',
        mediaRefs: safeAttachments.map((a) => a.localPath),
      });
      const leak = detectInternalInstructionsInSnapshot(replySnap);
      if (!leak.clean) {
        throw new AppError(
          `Không thể trình duyệt phản hồi Zalo chứa chỉ dẫn nội bộ (${leak.matchedSignals.join(', ')}).`,
          400,
          'INTERNAL_INSTRUCTIONS_LEAKED',
        );
      }
      const approval = await repo.createApproval({
        title: `[Zalo CSKH] Trả lời ${conv.peer_name} (qua ${acc.name})`,
        content: `Khách hàng: ${conv.peer_name}\nTài khoản Zalo: ${acc.name}\nTin nhắn khách gần nhất: ${conv.last_message || '—'}\n\n${formatApprovalExecutionPreview(replySnap)}`,
        level: 'red',
        plan_version: 1,
      });
      await saveAndPersistApprovalSnapshot({
        approval_id: approval.id,
        company_id: config.defaultCompanyId,
        kind: 'execution',
        entity_type: 'zalo_reply',
        entity_id: conv.id,
        version: 1,
        status: 'pending',
        snapshot: replySnap,
      });
      const updated = await zaloRepo.updateConversation(conv.id, {
        ai_suggested_reply: text,
        ai_reply_status: 'pending_approval',
        ai_reply_approval_id: approval.id,
      });
      const didAuto = await autoApproveIfFullMode(approval.id);
      if (!didAuto) {
        broadcastRealtime('approvals', 'INSERT', approval.id);
      }
      broadcastRealtime('zalo_inbox', 'UPDATE', conv.id);
      return res.json({ data: { conversation: updated, approval, sent: didAuto } });
    }

    // Compute exact non-overlapping Zalo mentions ({ pos, uid, len }) against final text
    interface ReqMention {
      uid?: string;
      name?: string;
      pos?: number;
      len?: number;
    }
    const rawMentions: ReqMention[] = Array.isArray(req.body?.mentions) ? req.body.mentions : [];
    const computedMentions: { pos: number; uid: string; len: number }[] = [];
    if (conv.conversation_type === 'GROUP' && text) {
      const usedRanges: [number, number][] = [];
      const overlaps = (start: number, end: number) =>
        usedRanges.some(([s, e]) => start < e && end > s);

      // Always support typing @All directly even without clicking picker
      const allRe = /@All\b/gi;
      let am: RegExpExecArray | null;
      while ((am = allRe.exec(text)) !== null) {
        const start = am.index;
        const len = am[0].length;
        if (!overlaps(start, start + len)) {
          computedMentions.push({ pos: start, uid: '-1', len });
          usedRanges.push([start, start + len]);
        }
      }

      // Match explicit picked mentions by @Name in text
      for (const rm of rawMentions) {
        const uid = String(rm?.uid || '').trim();
        const name = String(rm?.name || '').trim();
        if (!uid || uid === '-1' || !name) continue;
        const token = `@${name}`;
        let searchFrom = 0;
        while (searchFrom < text.length) {
          const idx = text.indexOf(token, searchFrom);
          if (idx === -1) break;
          if (!overlaps(idx, idx + token.length)) {
            computedMentions.push({ pos: idx, uid, len: token.length });
            usedRanges.push([idx, idx + token.length]);
            break;
          }
          searchFrom = idx + token.length;
        }
      }
      computedMentions.sort((a, b) => a.pos - b.pos);
    }

    // Director directly approved sending from Inbox -> pass server-verified req.user subject + deterministic occurrence key
    const zaloOccHash = crypto
      .createHash('sha256')
      .update(`${conv.id}|${conv.last_message_at || ''}|${text}|${safeAttachments.map((a) => a.url).join(',')}`)
      .digest('hex')
      .slice(0, 16);
    const sentRes = await zaloPersonalService.sendMessage(acc.id, conv.peer_id, {
      content: text,
      isGroup: conv.conversation_type === 'GROUP',
      filePaths: safeAttachments.map((a) => a.localPath),
      mentions: computedMentions,
      policyContext: {
        entryPoint: 'manual_api',
        entityType: 'zalo_conversation',
        entityId: conv.id,
        subject: buildDirectorSubject(req.user, config.defaultCompanyId) ?? undefined,
        executionControl: {
          businessRunKey: `zalo_manual:${conv.id}:occ:${zaloOccHash}`,
          workerId: `director:${req.user?.id || 'manual'}`,
          quota: {
            accountDailyLimit:
              conv.conversation_type === 'GROUP'
                ? acc.daily_group_post_limit
                : acc.daily_stranger_limit,
          },
        },
      },
    });
    const sentMsgId = extractSentMsgId(sentRes?.res);

    const approval = await repo.createApproval({
      title: `[Zalo CSKH] Duyệt gửi cho ${conv.peer_name} (qua ${acc.name})`,
      content: `Giám đốc duyệt gửi trực tiếp từ Hộp thư hợp nhất:\n${text || '[Đính kèm]'}${attSummary}`,
      level: 'red',
      plan_version: 1,
    });
    await repo.updateApproval(approval.id, {
      status: 'approved',
      director_note: 'Giám đốc bấm Duyệt gửi từ Hộp thư hợp nhất.',
      decided_at: new Date().toISOString(),
    });

    let msgType = 'text';
    let attachmentUrl: string | null = null;
    let attachmentName: string | null = null;
    if (safeAttachments.length > 0) {
      const allImages = safeAttachments.every((a) => a.is_image);
      msgType = allImages ? 'image' : 'file';
      attachmentUrl =
        allImages && safeAttachments.length > 1
          ? JSON.stringify(safeAttachments.map((a) => a.url))
          : safeAttachments[0].url;
      attachmentName = safeAttachments.map((a) => a.original_name).join(', ');
    }

    const displayContent =
      text ||
      (safeAttachments.length > 0
        ? msgType === 'image'
          ? `[Hình ảnh]`
          : safeAttachments[0].original_name
        : '');

    const msg = await zaloRepo.addChatMessage({
      conversation_id: conv.id,
      msg_id: sentMsgId,
      sender_id: acc.zalo_id || null,
      sender_type: 'ai_cskh',
      sender_name: `${acc.name} (AI CSKH · Đã duyệt)`,
      sender_avatar: acc.avatar || null,
      is_self: true,
      message_type: msgType,
      content: displayContent,
      attachment_url: attachmentUrl,
      attachment_name: attachmentName,
    });

    const updated = await zaloRepo.updateConversation(conv.id, {
      last_message: displayContent,
      last_message_at: new Date().toISOString(),
      ai_reply_status: 'sent',
      ai_reply_approval_id: approval.id,
    });

    broadcastRealtime('zalo_inbox', 'INSERT', conv.id);
    broadcastRealtime('approvals', 'INSERT', approval.id);
    res.json({ data: { conversation: updated, message: msg, sent: true } });
  } catch (err) {
    next(err);
  }
});

const inboxProfileSchema = z.object({
  full_name: z.string().trim().min(1, 'Tên khách hàng không được để trống.').max(200),
  phone: z.string().trim().max(40).default(''),
  email: z.string().trim().max(200).default(''),
  address: z.string().trim().max(300).default(''),
  industry: z.string().trim().max(120).default(''),
  company_name: z.string().trim().max(200).default(''),
  notes: z.string().max(5000).optional(),
});

// Sửa thông tin khách ngay trong Hộp thư -> lưu vào hội thoại + cập nhật/tạo hồ sơ CRM
zaloRouter.put('/inbox/:id/profile', async (req, res, next) => {
  try {
    const conv = await zaloRepo.getConversation(req.params.id);
    if (!conv) throw new AppError('Không tìm thấy hội thoại.', 404, 'NOT_FOUND');
    if (conv.conversation_type === 'GROUP') {
      throw new AppError('Hội thoại nhóm không lưu được thông tin khách hàng.', 400, 'VALIDATION_ERROR');
    }
    const body = inboxProfileSchema.parse(req.body || {});
    const phone = body.phone.replace(/[\s.]/g, '').replace(/^(\+84|84)(?=\d{9}$)/, '0');
    if (phone && !/^[0-9+()-]{8,15}$/.test(phone)) {
      throw new AppError('Số điện thoại không hợp lệ.', 400, 'VALIDATION_ERROR');
    }
    if (body.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email)) {
      throw new AppError('Email không hợp lệ.', 400, 'VALIDATION_ERROR');
    }
    const updatedConv = await zaloRepo.updateConversation(conv.id, {
      peer_name: body.full_name,
      peer_phone: phone || null,
    });
    const base = await crmRepo.syncFromZaloConversation(updatedConv, { ensureExists: true });
    if (!base) throw new AppError('Không tạo được hồ sơ CRM.', 500, 'CRM_ERROR');
    const crmCustomer = await crmRepo.updateCustomer(
      base.id,
      {
        full_name: body.full_name,
        phone,
        email: body.email.toLowerCase(),
        address: body.address,
        industry: body.industry,
        company_name: body.company_name,
        ...(body.notes !== undefined ? { notes: body.notes } : {}),
        ...(base.zalo_uid ? {} : { zalo_uid: conv.peer_id }),
      },
      'Giám đốc (Hộp thư Zalo)'
    );
    broadcastRealtime('crm_customers', 'UPDATE', crmCustomer.id);
    broadcastRealtime('zalo_inbox', 'UPDATE', conv.id);
    res.json({ data: updatedConv, crm_customer: crmCustomer });
  } catch (err) {
    next(err);
  }
});

zaloRouter.patch('/inbox/:id', async (req, res, next) => {
  try {
    const conv = await zaloRepo.getConversation(req.params.id);
    if (!conv) throw new AppError('Không tìm thấy hội thoại.', 404, 'NOT_FOUND');
    const patch: Record<string, unknown> = {};
    const hasLeadChange = typeof req.body?.lead_label === 'string';
    const hasStageChange =
      typeof req.body?.pipeline_stage === 'number' &&
      Number.isInteger(req.body.pipeline_stage) &&
      req.body.pipeline_stage >= 1 &&
      req.body.pipeline_stage <= 6;

    if (hasLeadChange) patch.lead_label = req.body.lead_label;
    if (hasStageChange) patch.pipeline_stage = req.body.pipeline_stage;
    if (typeof req.body?.contact_basis === 'string') patch.contact_basis = req.body.contact_basis;
    if (typeof req.body?.is_pinned === 'boolean') patch.is_pinned = req.body.is_pinned;
    if (typeof req.body?.is_muted === 'boolean') patch.is_muted = req.body.is_muted;

    const updated =
      Object.keys(patch).length > 0 ? await zaloRepo.updateConversation(conv.id, patch) : conv;

    let crmCustomer = null;
    if (hasLeadChange || hasStageChange || req.body?.sync_crm === true) {
      crmCustomer = await crmRepo
        .syncFromZaloConversation(updated, {
          ensureExists: true,
          leadLabel: hasLeadChange ? String(req.body.lead_label) : undefined,
          stageNumber: hasStageChange ? Number(req.body.pipeline_stage) : undefined,
        })
        .catch(() => null);
      if (crmCustomer) {
        broadcastRealtime('crm_customers', 'UPDATE', crmCustomer.id);
      }
    }

    broadcastRealtime('zalo_inbox', 'UPDATE', conv.id);
    res.json({ data: updated, crm_customer: crmCustomer });
  } catch (err) {
    next(err);
  }
});

// ---- 6. Groups & Leads ----
// Nhóm nào cho xem đủ thành viên / nhóm nào bị khóa danh sách
zaloRouter.get('/groups/member-visibility', async (req, res, next) => {
  try {
    const accountIds = String(req.query.accountIds || '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
    const groups = await zaloRepo.listGroups();
    const out: Record<string, { locked: boolean; total: number; visible: number }> = {};
    for (const aid of accountIds.length ? accountIds : Array.from(new Set(groups.map((g) => g.account_id)))) {
      const ids = groups.filter((g) => g.account_id === aid).map((g) => g.group_id);
      const vis = await zaloPersonalService.getGroupsMemberVisibility(aid, ids).catch(() => ({}));
      for (const [gid, v] of Object.entries(vis)) out[`${aid}|${gid}`] = v;
    }
    res.json({ data: out });
  } catch (err) {
    next(err);
  }
});

// Toàn bộ thành viên của 1 nhóm (chiến dịch kết bạn từ nhóm)
// Nếu không truyền accountId: tự chọn tài khoản Zalo đang kết nối có nhóm này.
async function resolveGroupAccountId(gid: string, rawAccountId: unknown): Promise<string> {
  const given = typeof rawAccountId === 'string' ? rawAccountId.trim() : '';
  if (given) {
    const acc = await zaloRepo.getAccount(given);
    if (!acc) throw new AppError('Không tìm thấy tài khoản Zalo.', 404, 'NOT_FOUND');
    return given;
  }
  const groups = (await zaloRepo.listGroups()).filter(
    (g) => String(g.group_id).replace(/^group_/, '') === gid
  );
  if (groups.length === 0) {
    throw new AppError(
      'Chưa thấy nhóm này trong danh sách nhóm đã đồng bộ. Anh vào Nhóm & Danh bạ, đồng bộ nhóm rồi thử lại.',
      404,
      'NOT_FOUND'
    );
  }
  const accounts = await zaloRepo.listAccounts();
  const active = new Set(accounts.filter((a) => a.status === 'active').map((a) => a.id));
  return (groups.find((g) => active.has(g.account_id)) || groups[0]).account_id;
}

async function handleGroupMembers(req: Request, res: Response, next: NextFunction, forceRefresh: boolean) {
  try {
    const gid = String(req.params.groupId).replace(/^group_/, '').trim();
    if (!/^\d+$/.test(gid)) throw new AppError('Mã nhóm Zalo không hợp lệ.', 400, 'VALIDATION_ERROR');
    const accountId = await resolveGroupAccountId(gid, req.query.accountId ?? req.body?.accountId);
    // Người từng nhắn trong nhóm (đã lưu ở Hộp thư) để bổ sung khi Zalo không trả đủ danh sách
    const senders = await getPool()
      .query<{ uid: string; name: string; avatar: string | null }>(
        `SELECT DISTINCT ON (m.sender_id) m.sender_id AS uid, COALESCE(m.sender_name, '') AS name, m.sender_avatar AS avatar
           FROM public.zalo_chat_messages m
           JOIN public.zalo_conversations c ON c.id = m.conversation_id
          WHERE c.account_id = $1 AND c.conversation_type = 'GROUP' AND c.peer_id IN ($2, $3)
            AND m.is_self = false AND m.sender_id ~ '^[0-9]+$'
          ORDER BY m.sender_id, m.created_at DESC`,
        [accountId, gid, `group_${gid}`]
      )
      .then((r) => r.rows.map((x) => ({ ...x, name: x.name === 'Thành viên Zalo' ? '' : x.name })))
      .catch(() => []);
    let members: { uid: string; name: string; avatar: string | null; is_admin: boolean }[];
    let meta: unknown = null;
    try {
      const out = await zaloPersonalService.getAllGroupMembers(accountId, gid, {
        force: forceRefresh || req.query.refresh === '1',
        extraUids: senders,
      });
      members = out.members;
      meta = out.meta;
    } catch (err) {
      throw new AppError(
        err instanceof Error && err.message !== 'timeout'
          ? err.message
          : 'Zalo phản hồi chậm, chưa lấy được thành viên nhóm. Anh thử lại sau ít phút.',
        502,
        'ZALO_ERROR'
      );
    }
    const friends = await zaloRepo.listFriends(accountId).catch(() => []);
    const friendSet = new Set(friends.map((f) => String(f.zalo_user_id)));
    const selfIds = new Set(
      (await zaloRepo.listAccounts()).map((a) => String(a.zalo_id || '')).filter(Boolean)
    );
    res.json({
      data: members
        .filter((m) => !selfIds.has(m.uid))
        .map((m) => ({ ...m, is_friend: friendSet.has(m.uid) })),
      meta: meta ? { ...(meta as object), account_id: accountId } : { account_id: accountId },
    });
  } catch (err) {
    next(err);
  }
}

zaloRouter.get('/groups/:groupId/members', (req, res, next) => handleGroupMembers(req, res, next, false));
// "Quét lại thành viên": luôn bỏ cache, lấy mới từ Zalo
zaloRouter.get('/groups/:groupId/sync-members', (req, res, next) => handleGroupMembers(req, res, next, true));
zaloRouter.post('/groups/:groupId/sync-members', (req, res, next) => handleGroupMembers(req, res, next, true));

zaloRouter.get('/directory-facets', async (req, res, next) => {
  try {
    const force = req.query.refresh === '1';
    const data = await getDirectoryPhoneFacets(force);
    res.json({ data });
  } catch (err) {
    next(err);
  }
});

zaloRouter.get('/directory-targets', async (req, res, next) => {
  try {
    const data = await queryDirectoryPhoneTargets({
      industry: typeof req.query.industry === 'string' ? req.query.industry : undefined,
      province: typeof req.query.province === 'string' ? req.query.province : undefined,
      region: typeof req.query.region === 'string' ? req.query.region : undefined,
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      limit: req.query.limit !== undefined && req.query.limit !== '' ? Number(req.query.limit) : undefined,
      excludeFriends: req.query.excludeFriends === '1' || req.query.excludeFriends === 'true',
      excludeRecentDays: req.query.excludeRecentDays ? Number(req.query.excludeRecentDays) : undefined,
    });
    res.json({ data });
  } catch (err) {
    next(err);
  }
});

zaloRouter.get('/groups', async (req, res, next) => {
  try {
    const accountId = typeof req.query.accountId === 'string' && req.query.accountId ? req.query.accountId : undefined;
    const [groups, accounts] = await Promise.all([
      zaloRepo.listGroups(accountId),
      zaloRepo.listAccounts(),
    ]);
    const accMap = new Map(accounts.map((a) => [a.id, a.name]));
    res.json({
      data: groups.map((g) => ({
        ...g,
        account_name: accMap.get(g.account_id) || 'Tài khoản Zalo',
      })),
    });
  } catch (err) {
    next(err);
  }
});

zaloRouter.patch('/groups/:id', async (req, res, next) => {
  try {
    const perm = req.body?.post_permission;
    if (!['allowed', 'confirm', 'readonly'].includes(perm)) {
      throw new AppError('Quyền đăng không hợp lệ.', 400, 'INVALID_PERMISSION');
    }
    const updated = await zaloRepo.updateGroup(req.params.id, { post_permission: perm });
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

zaloRouter.post('/groups/preview-links', async (req, res, next) => {
  try {
    const accountId = typeof req.body?.account_id === 'string' && req.body.account_id.trim() ? req.body.account_id.trim() : null;
    const links: string[] = Array.isArray(req.body?.links)
      ? req.body.links.filter((x: unknown): x is string => typeof x === 'string' && x.trim().length > 0)
      : [];
    if (links.length === 0) {
      res.status(400).json({ error: { message: 'Vui lòng nhập ít nhất 1 liên kết nhóm Zalo (https://zalo.me/g/...).' } });
      return;
    }
    const items = await zaloPersonalService.previewGroupLinks(accountId, links);
    res.json({ data: items });
  } catch (err) {
    next(err);
  }
});

zaloRouter.post('/groups/invite-links', async (req, res, next) => {
  try {
    const accountId = typeof req.body?.account_id === 'string' ? req.body.account_id.trim() : '';
    const groupIds: string[] = Array.isArray(req.body?.group_ids)
      ? req.body.group_ids.filter((x: unknown): x is string => typeof x === 'string' && x.trim().length > 0)
      : [];
    if (!accountId || groupIds.length === 0) {
      res.status(400).json({ error: { message: 'Cần chọn tài khoản nguồn và ít nhất 1 nhóm.' } });
      return;
    }
    const items = await zaloPersonalService.fetchGroupInviteLinks(accountId, groupIds);
    res.json({ data: items });
  } catch (err) {
    next(err);
  }
});

zaloRouter.post('/groups/bulk-permission', async (req, res, next) => {
  try {
    const ids = Array.isArray(req.body?.ids)
      ? req.body.ids.filter((x: unknown): x is string => typeof x === 'string' && x.length > 0)
      : [];
    const perm = req.body?.post_permission;
    if (!['allowed', 'confirm', 'readonly'].includes(perm)) {
      throw new AppError('Quyền đăng không hợp lệ.', 400, 'INVALID_PERMISSION');
    }
    if (ids.length === 0) {
      throw new AppError('Chưa chọn nhóm nào để cập nhật.', 400, 'EMPTY_IDS');
    }
    const updatedCount = await zaloRepo.bulkUpdateGroupPermission(ids, perm);
    res.json({ data: { updated: updatedCount, post_permission: perm } });
  } catch (err) {
    next(err);
  }
});

zaloRouter.get('/leads', async (req, res, next) => {
  try {
    const accountId = typeof req.query.accountId === 'string' && req.query.accountId ? req.query.accountId : undefined;
    const [friends, conversations, accounts] = await Promise.all([
      zaloRepo.listFriends(accountId),
      zaloRepo.listConversations({ accountId }),
      zaloRepo.listAccounts(),
    ]);
    const accMap = new Map(accounts.map((a) => [a.id, a.name]));

    const leadsMap = new Map<
      string,
      {
        id: string;
        uid: string;
        name: string;
        zalo_name: string | null;
        avatar: string | null;
        phone: string;
        gender: number;
        account_id: string;
        account_name: string;
        lead_label: string;
        contact_basis: string;
        source: 'conversation' | 'friend';
      }
    >();

    for (const c of conversations) {
      if (c.conversation_type === 'GROUP') continue;
      const key = `${c.account_id}:${c.peer_id}`;
      leadsMap.set(key, {
        id: c.id,
        uid: c.peer_id,
        name: c.peer_name,
        zalo_name: null,
        avatar: c.peer_avatar || null,
        phone: c.peer_phone || '—',
        gender: 2,
        account_id: c.account_id,
        account_name: accMap.get(c.account_id) || 'Tài khoản Zalo',
        lead_label: c.lead_label || '',
        contact_basis: c.contact_basis || 'Tương tác Zalo',
        source: 'conversation',
      });
    }

    for (const f of friends) {
      const key = `${f.account_id}:${f.zalo_user_id}`;
      const existing = leadsMap.get(key);
      if (!existing) {
        leadsMap.set(key, {
          id: f.id,
          uid: f.zalo_user_id,
          name: f.display_name || f.zalo_name || 'Bạn bè Zalo',
          zalo_name: f.zalo_name || null,
          avatar: f.avatar || null,
          phone: f.phone_number || '—',
          gender: typeof f.gender === 'number' ? f.gender : 2,
          account_id: f.account_id,
          account_name: accMap.get(f.account_id) || 'Tài khoản Zalo',
          lead_label: f.lead_label || '',
          contact_basis: f.contact_basis || 'Bạn bè Zalo',
          source: 'friend',
        });
      } else {
        // Bổ sung thông tin đầy đủ từ danh bạ bạn bè Zalo (avatar, SĐT, tên Zalo, giới tính)
        if (!existing.avatar && f.avatar) existing.avatar = f.avatar;
        if ((!existing.phone || existing.phone === '—') && f.phone_number) existing.phone = f.phone_number;
        if (!existing.zalo_name && f.zalo_name) existing.zalo_name = f.zalo_name;
        if (existing.gender === 2 && typeof f.gender === 'number') existing.gender = f.gender;
        if (!existing.lead_label && f.lead_label) existing.lead_label = f.lead_label;
      }
    }

    res.json({ data: Array.from(leadsMap.values()) });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// 7. Rada đi săn (Auto Hunter) — quét nhóm theo từ khóa & bắt khách tiềm năng
// ---------------------------------------------------------------------------
zaloRouter.get('/radar/summary', async (req, res, next) => {
  try {
    const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId : null;
    const data = await zaloRadarService.getSummary(sessionId);
    res.json({ data });
  } catch (err) {
    next(err);
  }
});

const startRadarSchema = z.object({
  account_id: z.string().uuid('Vui lòng chọn tài khoản Zalo hợp lệ.'),
  group_ids: z.array(z.string().min(1)).min(1, 'Vui lòng chọn ít nhất 1 nhóm Zalo.'),
  keywords: z.array(z.string().min(1)).min(1, 'Vui lòng nhập ít nhất 1 từ khóa.'),
  time_search: z.string().optional().default('0'),
  auto_connect: z.boolean().optional().default(false),
  auto_message: z.boolean().optional().default(false),
  auto_reply: z.boolean().optional().default(false),
  script_connect: z.string().optional().default(''),
  script_message: z.string().optional().default(''),
  script_reply: z.string().optional().default(''),
});

zaloRouter.post('/radar/start', async (req, res, next) => {
  try {
    const body = startRadarSchema.parse(req.body);
    const data = await zaloRadarService.startSession(body);
    res.status(201).json({ data });
  } catch (err) {
    next(err);
  }
});

zaloRouter.post('/radar/:id/stop', async (req, res, next) => {
  try {
    const session = await zaloRadarService.stopSession(req.params.id);
    res.json({ data: session });
  } catch (err) {
    next(err);
  }
});

zaloRouter.delete('/radar/:id/leads', async (req, res, next) => {
  try {
    await zaloRadarService.clearSessionLeads(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

zaloRouter.post('/radar/leads/:id/friend', async (req, res, next) => {
  try {
    const message = typeof req.body?.message === 'string' ? req.body.message : '';
    const lead = await zaloRadarService.sendFriendToLead(req.params.id, message, req.user);
    res.json({ data: lead });
  } catch (err) {
    next(err);
  }
});

zaloRouter.post('/radar/leads/:id/message', async (req, res, next) => {
  try {
    const message = typeof req.body?.message === 'string' ? req.body.message : '';
    const lead = await zaloRadarService.sendMessageToLead(req.params.id, message, req.user);
    res.json({ data: lead });
  } catch (err) {
    next(err);
  }
});

zaloRouter.post('/radar/leads/:id/save-crm', async (req, res, next) => {
  try {
    const data = await zaloRadarService.saveLeadToCrm(req.params.id);
    res.json({ data });
  } catch (err) {
    next(err);
  }
});
