import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { config } from '../config.js';
import { repo } from '../db/index.js';
import { AppError } from '../utils/errors.js';
import { autoApproveIfFullMode } from '../utils/autoApprove.js';
import { broadcastRealtime } from '../utils/realtime.js';
import { sanitizeSocialAccount, socialRepo } from './socialRepo.js';
import { resolvePagesFromToken } from './facebookPublisher.js';
import { browserStatus, retryBrowserJob } from './browserJobs.js';
import { findSavedClient, finishOAuth, redirectUriFor, startOAuth, type VideoPlatform } from './videoPublishers.js';
import type { SocialPlatform } from './types.js';

export const socialRouter = Router();

const socialMediaDir = path.join(config.uploadsDir, 'social');
fs.mkdirSync(socialMediaDir, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, socialMediaDir),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').slice(0, 12) || '.bin';
      cb(null, `${Date.now()}-${crypto.randomUUID().slice(0, 8)}${ext}`);
    },
  }),
  limits: { fileSize: 50 * 1024 * 1024 },
});

function parsePlatform(raw: unknown): SocialPlatform | undefined {
  if (raw === 'facebook' || raw === 'tiktok' || raw === 'youtube') return raw;
  return undefined;
}

socialRouter.get('/summary', async (_req, res, next) => {
  try {
    const summary = await socialRepo.getSummary();
    res.json({ data: summary });
  } catch (err) {
    next(err);
  }
});

// ---- AI Completed Deliverables (for 1-click social publishing) ----
socialRouter.get('/ai-assets', async (_req, res, next) => {
  try {
    const tasks = await repo.listTasks();
    const ready = tasks
      .filter((t) => t.status === 'COMPLETED' && (t.output_text.trim() || t.output_files.length > 0))
      .slice(0, 20)
      .map((t) => ({
        id: t.id,
        code: t.code,
        title: t.title,
        output_text: t.output_text,
        output_files: t.output_files,
        updated_at: t.updated_at,
      }));
    res.json({ data: ready });
  } catch (err) {
    next(err);
  }
});

socialRouter.post('/upload', upload.single('file'), (req, res, next) => {
  try {
    if (!req.file) throw new AppError('Chưa chọn tệp ảnh hoặc video.', 400, 'NO_FILE');
    res.status(201).json({
      data: {
        name: req.file.originalname,
        url: `/api/social-media/${req.file.filename}`,
        size: req.file.size,
      },
    });
  } catch (err) {
    next(err);
  }
});

// ---- Kết nối Facebook Page bằng mã truy cập (Graph API) ----
const fbConnectSchema = z.object({
  access_token: z.string().trim().min(20, 'Mã truy cập không hợp lệ.'),
  daily_post_limit: z.number().int().min(1).max(50).optional(),
});

const oauthPlatform = (v: string): VideoPlatform => {
  if (v !== 'youtube' && v !== 'tiktok') throw new AppError('Nền tảng không hỗ trợ.', 400, 'BAD_PLATFORM');
  return v;
};
const originSchema = z.string().regex(/^https?:\/\/[^/\s]+$/, 'Địa chỉ trang không hợp lệ');

// Thông tin để người dùng khai báo trong ứng dụng Google/TikTok
socialRouter.get('/:platform/oauth/info', async (req, res, next) => {
  try {
    const platform = oauthPlatform(req.params.platform);
    const origin = originSchema.parse(String(req.query.origin || ''));
    const saved = await findSavedClient(platform);
    res.json({ data: { redirect_uri: redirectUriFor(origin, platform), has_saved_client: Boolean(saved) } });
  } catch (err) {
    next(err);
  }
});

const oauthStartSchema = z.object({
  origin: originSchema,
  client_id: z.string().trim().max(300).optional().default(''),
  client_secret: z.string().trim().max(300).optional().default(''),
  daily_post_limit: z.number().int().min(1).max(50).optional(),
});

// Bắt đầu đăng nhập Google/TikTok để kết nối kênh
socialRouter.post('/:platform/oauth/start', async (req, res, next) => {
  try {
    const platform = oauthPlatform(req.params.platform);
    const body = oauthStartSchema.parse(req.body || {});
    let { client_id, client_secret } = body;
    if (!client_id || !client_secret) {
      const saved = await findSavedClient(platform);
      if (!saved) throw new AppError('Hãy nhập Client ID và Client Secret của ứng dụng.', 400, 'MISSING_CLIENT');
      client_id = client_id || saved.client_id;
      client_secret = client_secret || saved.client_secret;
    }
    const out = startOAuth({ platform, client_id, client_secret, origin: body.origin, daily_post_limit: body.daily_post_limit });
    res.json({ data: out });
  } catch (err) {
    next(err);
  }
});

// Đăng qua trình duyệt trên máy Giám đốc: trạng thái máy + kết quả từng nhóm
socialRouter.get('/browser/status', async (_req, res, next) => {
  try {
    res.json({ data: await browserStatus() });
  } catch (err) {
    next(err);
  }
});

socialRouter.post('/browser/jobs/:id/retry', async (req, res, next) => {
  try {
    await retryBrowserJob(req.params.id);
    res.json({ data: { ok: true } });
  } catch (err) {
    next(err instanceof Error && !(err instanceof AppError) ? new AppError(err.message, 400, 'RETRY_FAILED') : err);
  }
});

// Anh đã đăng nhập lại Facebook trên máy -> cho các tài khoản đăng qua trình duyệt chạy tiếp
socialRouter.post('/browser/relogin-done', async (_req, res, next) => {
  try {
    const accounts = await socialRepo.listAccounts('facebook');
    for (const a of accounts) {
      if (a.status === 'needs_auth' && !(a.account_type === 'page' && a.connection_mode === 'api_token')) {
        await socialRepo.updateAccount(a.id, { status: 'active' });
      }
    }
    broadcastRealtime('social_accounts', 'UPDATE');
    res.json({ data: { ok: true } });
  } catch (err) {
    next(err);
  }
});

socialRouter.post('/facebook/connect', async (req, res, next) => {
  try {
    const body = fbConnectSchema.parse(req.body || {});
    let pages;
    try {
      pages = await resolvePagesFromToken(body.access_token);
    } catch (err) {
      throw new AppError(
        err instanceof Error ? err.message : 'Không kiểm tra được mã với Facebook.',
        400,
        'FB_TOKEN_INVALID'
      );
    }
    if (pages.length === 0) {
      throw new AppError('Mã này không quản lý Page nào. Hãy dùng mã của tài khoản là quản trị viên Page.', 400, 'FB_NO_PAGE');
    }
    const existing = await socialRepo.listAccounts('facebook');
    const out = [];
    for (const pg of pages) {
      const found = existing.find((a) => a.account_type === 'page' && a.platform_account_id === pg.id);
      const fields = {
        name: pg.name,
        handle: pg.id,
        profile_url: pg.link,
        platform_account_id: pg.id,
        followers_count: pg.followers,
        avatar: pg.avatar,
        status: 'active' as const,
        connection_mode: 'api_token' as const,
        enabled: true,
        access_token: pg.access_token,
        ...(body.daily_post_limit ? { daily_post_limit: body.daily_post_limit } : {}),
      };
      const saved = found
        ? await socialRepo.updateAccount(found.id, fields)
        : await socialRepo.updateAccount(
            (
              await socialRepo.createAccount({
                platform: 'facebook',
                account_type: 'page',
                name: pg.name,
                platform_account_id: pg.id,
                access_token: pg.access_token,
                connection_mode: 'api_token',
                daily_post_limit: body.daily_post_limit ?? 5,
              })
            ).id,
            fields
          );
      out.push(sanitizeSocialAccount(saved));
    }
    broadcastRealtime('social_accounts', 'UPDATE');
    res.json({ data: out });
  } catch (err) {
    next(err);
  }
});

// Đăng lại bài lỗi (bài phải đã được duyệt)
socialRouter.post('/posts/:id/retry', async (req, res, next) => {
  try {
    const post = (await socialRepo.listPosts()).find((p) => p.id === req.params.id);
    if (!post) throw new AppError('Không tìm thấy bài đăng.', 404, 'NOT_FOUND');
    if (post.status !== 'failed') throw new AppError('Chỉ đăng lại được bài đang ở trạng thái Lỗi.', 400, 'VALIDATION_ERROR');
    if (post.approval_id) {
      const app = await repo.getApproval(post.approval_id);
      if (!app || app.status !== 'approved') throw new AppError('Bài chưa được duyệt.', 400, 'APPROVAL_REQUIRED');
    }
    const updated = await socialRepo.updatePost(post.id, { status: 'scheduled', scheduled_at: null, error_msg: '' });
    broadcastRealtime('social_posts', 'UPDATE', updated.id);
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

// ---- Social Accounts ----
const createAccountSchema = z.object({
  platform: z.enum(['facebook', 'tiktok', 'youtube']),
  account_type: z.enum(['page', 'profile', 'group', 'channel']).optional().default('page'),
  name: z.string().trim().min(1, 'Tên kênh/tài khoản không được để trống.'),
  handle: z.string().optional().default(''),
  profile_url: z.string().optional().default(''),
  platform_account_id: z.string().optional().default(''),
  followers_count: z.number().int().min(0).optional().default(0),
  connection_mode: z.enum(['api_token', 'browser_ready', 'manual']).optional().default('browser_ready'),
  access_token: z.string().optional().default(''),
  daily_post_limit: z.number().int().min(1).max(100).optional().default(5),
  notes: z.string().optional().default(''),
});

socialRouter.get('/accounts', async (req, res, next) => {
  try {
    const list = await socialRepo.listAccounts(parsePlatform(req.query.platform));
    res.json({ data: list.map(sanitizeSocialAccount) });
  } catch (err) {
    next(err);
  }
});

socialRouter.post('/accounts', async (req, res, next) => {
  try {
    const body = createAccountSchema.parse(req.body);
    const created = await socialRepo.createAccount(body);
    broadcastRealtime('social_accounts', 'INSERT', created.id);
    res.status(201).json({ data: sanitizeSocialAccount(created) });
  } catch (err) {
    next(err);
  }
});

socialRouter.patch('/accounts/:id', async (req, res, next) => {
  try {
    const updated = await socialRepo.updateAccount(req.params.id, req.body || {});
    broadcastRealtime('social_accounts', 'UPDATE', updated.id);
    res.json({ data: sanitizeSocialAccount(updated) });
  } catch (err) {
    next(err);
  }
});

socialRouter.delete('/accounts/:id', async (req, res, next) => {
  try {
    await socialRepo.deleteAccount(req.params.id);
    broadcastRealtime('social_accounts', 'DELETE', req.params.id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ---- Social Targets (Facebook Groups / YouTube Playlists / Hashtag Sets) ----
const createTargetSchema = z.object({
  platform: z.enum(['facebook', 'tiktok', 'youtube']),
  account_id: z.string().uuid().nullable().optional(),
  target_type: z.enum(['group', 'playlist', 'hashtag_set']).optional().default('group'),
  name: z.string().trim().min(1, 'Tên nhóm/mục tiêu không được để trống.'),
  external_id: z.string().optional().default(''),
  target_url: z.string().optional().default(''),
  members_count: z.number().int().min(0).optional().default(0),
  post_permission: z.enum(['allowed', 'confirm', 'readonly']).optional().default('confirm'),
  notes: z.string().optional().default(''),
});

socialRouter.get('/targets', async (req, res, next) => {
  try {
    const list = await socialRepo.listTargets(parsePlatform(req.query.platform));
    res.json({ data: list });
  } catch (err) {
    next(err);
  }
});

socialRouter.post('/targets', async (req, res, next) => {
  try {
    const body = createTargetSchema.parse(req.body);
    const created = await socialRepo.createTarget(body);
    broadcastRealtime('social_targets', 'INSERT', created.id);
    res.status(201).json({ data: created });
  } catch (err) {
    next(err);
  }
});

socialRouter.patch('/targets/:id', async (req, res, next) => {
  try {
    const updated = await socialRepo.updateTarget(req.params.id, req.body || {});
    broadcastRealtime('social_targets', 'UPDATE', updated.id);
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

socialRouter.delete('/targets/:id', async (req, res, next) => {
  try {
    await socialRepo.deleteTarget(req.params.id);
    broadcastRealtime('social_targets', 'DELETE', req.params.id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ---- Social Posts & Multi-Platform Scheduling ----
const createPostsSchema = z.object({
  platforms: z.array(z.enum(['facebook', 'tiktok', 'youtube'])).min(1, 'Chọn ít nhất 1 nền tảng.'),
  account_map: z.record(z.string().uuid().nullable()).optional().default({}),
  target_ids: z.array(z.string().uuid()).optional().default([]),
  content_type: z.enum(['post', 'reel', 'short', 'video', 'carousel']).optional().default('post'),
  title: z.string().trim().min(1, 'Tiêu đề bài đăng không được để trống.'),
  caption: z.string().optional().default(''),
  hashtags: z.array(z.string()).optional().default([]),
  media_urls: z.array(z.string()).optional().default([]),
  privacy: z.enum(['public', 'unlisted', 'private']).optional().default('public'),
  scheduled_at: z.string().nullable().optional(),
  submit_for_approval: z.boolean().optional().default(true),
  source_task_id: z.string().uuid().nullable().optional(),
});

socialRouter.get('/posts', async (req, res, next) => {
  try {
    const list = await socialRepo.listPosts(parsePlatform(req.query.platform));
    res.json({ data: list });
  } catch (err) {
    next(err);
  }
});

socialRouter.post('/posts', async (req, res, next) => {
  try {
    const body = createPostsSchema.parse(req.body);

    let approvalId: string | null = null;
    if (body.submit_for_approval) {
      const projects = await repo.listProjects();
      const platformLabel = body.platforms
        .map((p) => (p === 'facebook' ? 'Facebook' : p === 'tiktok' ? 'TikTok' : 'YouTube'))
        .join(' + ');
      const app = await repo.createApproval({
        project_id: projects[0]?.id || null,
        task_id: body.source_task_id || null,
        title: `[MXH · ${platformLabel}] Duyệt đăng nội dung: "${body.title}"`,
        content: [
          `Kênh đăng: ${platformLabel} (${body.content_type}).`,
          body.scheduled_at ? `Lịch đăng dự kiến: ${new Date(body.scheduled_at).toLocaleString('vi-VN')}.` : 'Đăng ngay sau khi duyệt.',
          `Nội dung:\n${body.caption.slice(0, 600)}`,
        ].join('\n'),
        plan_version: 1,
        level: 'red',
      });
      approvalId = app.id;
    }

    const createdPosts = [];
    for (const pl of body.platforms) {
      const p = await socialRepo.createPost({
        platform: pl,
        account_id: body.account_map[pl] || null,
        target_ids: pl === 'facebook' ? body.target_ids : [],
        content_type:
          pl === 'tiktok'
            ? 'short'
            : pl === 'youtube' && body.content_type === 'post'
            ? 'short'
            : body.content_type,
        title: body.title,
        caption: body.caption,
        hashtags: body.hashtags,
        media_urls: body.media_urls,
        privacy: body.privacy,
        scheduled_at: body.scheduled_at || null,
        status: body.submit_for_approval ? 'pending_approval' : 'draft',
        approval_id: approvalId,
        source_task_id: body.source_task_id || null,
      });
      createdPosts.push(p);
    }

    if (approvalId) {
      const didAuto = await autoApproveIfFullMode(approvalId);
      if (!didAuto) {
        broadcastRealtime('approvals', 'INSERT', approvalId);
      }
    }
    broadcastRealtime('social_posts', 'INSERT');
    res.status(201).json({ data: createdPosts });
  } catch (err) {
    next(err);
  }
});

socialRouter.patch('/posts/:id', async (req, res, next) => {
  try {
    const updated = await socialRepo.updatePost(req.params.id, req.body || {});
    broadcastRealtime('social_posts', 'UPDATE', updated.id);
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

socialRouter.post('/posts/:id/mark-published', async (req, res, next) => {
  try {
    const publishedUrl = typeof req.body?.published_url === 'string' ? req.body.published_url.trim() : '';
    const updated = await socialRepo.updatePost(req.params.id, {
      status: 'published',
      published_at: new Date().toISOString(),
      published_url: publishedUrl,
    });
    broadcastRealtime('social_posts', 'UPDATE', updated.id);
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

socialRouter.delete('/posts/:id', async (req, res, next) => {
  try {
    await socialRepo.deletePost(req.params.id);
    broadcastRealtime('social_posts', 'DELETE', req.params.id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/** Router công khai: Google/TikTok chuyển hướng về đây sau khi đăng nhập (không có mã đăng nhập app). */
export const socialOAuthRouter = Router();
socialOAuthRouter.get('/:platform/callback', async (req, res) => {
  const platform = req.params.platform;
  if (platform !== 'youtube' && platform !== 'tiktok') {
    res.status(404).send('Not found');
    return;
  }
  const target = await finishOAuth(platform, req.query as Record<string, unknown>);
  res.redirect(302, target);
});
