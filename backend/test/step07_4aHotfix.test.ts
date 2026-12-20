/**
 * SOCGO AI CEO 2.0 — Hotfix B07.4a Regression & TDD Suite
 *
 * Strictly local, zero real network/AI/Zalo/Email/Meta/TikTok/YouTube/Browser calls.
 * Reproduces all 4 ChatGPT findings from B07.4 (`76c5cbcf81bf8158be7201c67cbc2179093354d7`):
 *   H01: Schedule proof persisted at scheduling time; NEVER reuse published_digest for unpublished posts; full E2E with PGlite DB
 *   H02: output_mode recognizes "Lên lịch bài Fanpage", never defaults to draft_only on missing data, and forbids downgrading after approval
 *   H03: Browser target verification (Group A approved vs Group B permalink -> BLOCKED & reconciliation, never done/auto-retry)
 *   H04: resolveLatestTaskRunBinding fails closed on DB error & missing run_id/attempt across Reviewer, CEO, and AssetRepo
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { app } from '../src/index.js';
import { config } from '../src/config.js';
import { repo } from '../src/db/index.js';
import * as pgClient from '../src/db/pgClient.js';
import * as emergencyService from '../src/emergency/emergencyService.js';
import { signJwt } from '../src/middleware/auth.js';
import {
  approvalSnapshotStore,
  computeExecutionSnapshotDigest,
} from '../src/policy/approvalBinding.js';
import {
  buildBrowserJobExecutionSnapshot,
  buildFacebookPostExecutionSnapshot,
} from '../src/policy/executionSnapshotBuilders.js';
import {
  loadServerTaskChannelEvidences,
  saveAndPersistTaskExecutionManifest,
  taskExecutionManifestStore,
} from '../src/policy/taskEvidenceLoader.js';
import {
  computeTaskOutputHash,
  resolveTaskOutputMode,
  verifyTaskCompletionEvidence,
} from '../src/policy/taskVerification.js';
import { decideApproval } from '../src/routes/approvals.js';
import { socialRepo } from '../src/social/socialRepo.js';
import {
  authorizeBrowserJob,
  finishBrowserJob,
  issueBrowserJobLease,
  retryBrowserJob,
  revokeBrowserJobLease,
} from '../src/social/browserJobs.js';
import { assetRepo } from '../src/assets/assetRepo.js';
import type { SocialAccount, SocialPost } from '../src/social/types.js';
import type { Task, TaskRun } from '../src/types.js';

describe('SOCGO AI CEO 2.0 — Hotfix B07.4a (4 Bug Fixes)', () => {
  beforeEach(() => {
    approvalSnapshotStore.clear();
    taskExecutionManifestStore.clear();
  });

  // ===========================================================================
  // BUG 1 — XÁC MINH LỊCH ĐĂNG (SCHEDULE PROOF END-TO-END & NO published_digest REUSE)
  // ===========================================================================

  it('H01-1 — Xuyên suốt phê duyệt → đặt lịch → PGlite DB → evidence loader → verifier: lưu scheduled_digest đúng phiên bản (published_digest rỗng) và PASS; sửa giờ/nội dung sau đặt lịch → BLOCKED', async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-h01-pglite-'));
    const prevDbUrl = config.databaseUrl;
    const prevJwt = config.jwtSecret;
    (config as { jwtSecret: string }).jwtSecret = prevJwt || 'synthetic-h01-jwt';
    let pg: InstanceType<typeof PGlite> | null = null;
    const poolSpy = vi.spyOn(pgClient, 'getPool');

    const taskId = '11111111-1111-4111-8111-0000000a0101';
    const projId = '22222222-2222-4222-8222-0000000a0101';
    const accId = '33333333-3333-4333-8333-0000000a0101';
    const postId = '44444444-4444-4444-8444-0000000a0101';
    const apprId = '55555555-5555-4555-8555-0000000a0101';
    const approvedTime = '2026-12-26T19:00:00+07:00';

    const fbAcc = {
      id: accId,
      company_id: config.defaultCompanyId,
      platform: 'facebook',
      account_type: 'page',
      name: 'Fanpage SocGO Official',
      platform_account_id: '103234235617073',
      connection_mode: 'api_token',
      encrypted_credentials: 'enc_fb',
      enabled: true,
    } as unknown as SocialAccount;

    const schedTask = {
      id: taskId,
      project_id: projId,
      code: 'SG-H011',
      title: 'Lên lịch bài Fanpage',
      goal: 'Đặt lịch bài cuối tuần',
      expected_output: 'Bài viết đã đặt lịch đúng giờ',
      acceptance_criteria: '',
      task_category: 'content',
      tools: ['facebook'],
      output_mode: 'schedule_only' as const,
      output_text: 'Đã đặt lịch bài viết Fanpage vào 19:00 ngày 26/12/2026.',
      output_files: [],
      status: 'REVIEWING',
    } as unknown as Task;

    const listProjSpy = vi.spyOn(repo, 'listProjects').mockResolvedValue([{ id: projId } as never]);
    const getSettingsSpy = vi.spyOn(repo, 'getSettings').mockResolvedValue({ auto_approve_mode: 'off' } as never);
    const getTaskSpy = vi.spyOn(repo, 'getTask').mockResolvedValue(schedTask);
    const addLogSpy = vi.spyOn(repo, 'addTaskLog').mockResolvedValue({} as never);
    const findCeoSpy = vi.spyOn(repo, 'findCeoMessageByApprovalId').mockResolvedValue(null);
    const emergencySpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    const listAccSpy = vi.spyOn(socialRepo, 'listAccounts').mockResolvedValue([fbAcc]);
    const listTgtSpy = vi.spyOn(socialRepo, 'listTargets').mockResolvedValue([]);
    let createPostSpy: ReturnType<typeof vi.spyOn> | null = null;
    let updPostSpy: ReturnType<typeof vi.spyOn> | null = null;
    let listPostsSpy: ReturnType<typeof vi.spyOn> | null = null;
    let findPostByApprSpy: ReturnType<typeof vi.spyOn> | null = null;
    let getPostSpy: ReturnType<typeof vi.spyOn> | null = null;
    let createApprSpy: ReturnType<typeof vi.spyOn> | null = null;
    let getApprSpy: ReturnType<typeof vi.spyOn> | null = null;

    try {
      pg = new PGlite(pgDir);
      await pg.exec(`
        CREATE TABLE IF NOT EXISTS public.approvals (
          id UUID PRIMARY KEY,
          company_id UUID NOT NULL,
          project_id UUID,
          task_id UUID,
          title TEXT NOT NULL DEFAULT '',
          content TEXT NOT NULL DEFAULT '',
          plan_version INT NOT NULL DEFAULT 1,
          level TEXT NOT NULL DEFAULT 'red',
          status TEXT NOT NULL DEFAULT 'pending',
          director_note TEXT NOT NULL DEFAULT '',
          decided_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS public.tasks (
          id UUID PRIMARY KEY,
          company_id UUID NOT NULL,
          title TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS public.social_posts (
          id UUID PRIMARY KEY,
          company_id UUID NOT NULL,
          code TEXT NOT NULL DEFAULT 'MXH-001',
          platform TEXT NOT NULL,
          account_id UUID,
          target_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
          content_type TEXT NOT NULL DEFAULT 'post',
          title TEXT NOT NULL DEFAULT '',
          caption TEXT NOT NULL DEFAULT '',
          hashtags JSONB NOT NULL DEFAULT '[]'::jsonb,
          media_urls JSONB NOT NULL DEFAULT '[]'::jsonb,
          privacy TEXT NOT NULL DEFAULT 'public',
          scheduled_at TIMESTAMPTZ,
          published_at TIMESTAMPTZ,
          published_url TEXT NOT NULL DEFAULT '',
          permalink_url TEXT NOT NULL DEFAULT '',
          visibility_verified BOOLEAN NOT NULL DEFAULT FALSE,
          external_id TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'draft',
          content_version INT NOT NULL DEFAULT 1,
          approval_id UUID,
          source_task_id UUID,
          attempt_count INT NOT NULL DEFAULT 0,
          error_msg TEXT NOT NULL DEFAULT '',
          created_by TEXT NOT NULL DEFAULT 'director',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS public.social_browser_jobs (
          id UUID PRIMARY KEY,
          post_id UUID NOT NULL
        );
      `);

      const migSql = fs.readFileSync(
        path.resolve(process.cwd(), 'db', '067_approval_execution_snapshots.sql'),
        'utf8',
      );
      await pg.exec(migSql);

      (config as { databaseUrl: string }).databaseUrl = 'pglite://h01-schedule-e2e';
      const adapter = {
        query: async (sql: string, params?: unknown[]) => {
          const res = await pg!.query(sql, params as never);
          return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
        },
        connect: async () => ({
          query: async (sql: string, params?: unknown[]) => {
            const res = await pg!.query(sql, params as never);
            return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
          },
          release: () => undefined,
        }),
      };
      poolSpy.mockReturnValue(adapter as unknown as ReturnType<typeof pgClient.getPool>);

      // Wire socialRepo & approval repo methods directly to the real PGlite tables!
      createPostSpy = vi.spyOn(socialRepo, 'createPost').mockImplementation(async (data) => {
        const res = await pg!.query<SocialPost>(
          `INSERT INTO public.social_posts
            (id, company_id, code, platform, account_id, target_ids, content_type, title, caption, hashtags, media_urls, privacy, scheduled_at, status, approval_id, source_task_id)
           VALUES ($1,$2,'MXH-H01',$3,$4,$5::jsonb,$6,$7,$8,$9::jsonb,$10::jsonb,$11,$12,$13,$14,$15)
           RETURNING *`,
          [
            postId,
            config.defaultCompanyId,
            data.platform,
            data.account_id || null,
            JSON.stringify(data.target_ids || []),
            data.content_type,
            data.title,
            data.caption,
            JSON.stringify(data.hashtags || []),
            JSON.stringify(data.media_urls || []),
            data.privacy || 'public',
            data.scheduled_at || null,
            data.status,
            data.approval_id || null,
            data.source_task_id || null,
          ],
        );
        return res.rows[0];
      });
      updPostSpy = vi.spyOn(socialRepo, 'updatePost').mockImplementation(async (id, patch) => {
        const keys = Object.keys(patch) as Array<keyof SocialPost>;
        const sets: string[] = [];
        const vals: unknown[] = [id];
        let idx = 2;
        for (const k of keys) {
          const v = patch[k];
          if (['target_ids', 'hashtags', 'media_urls'].includes(k)) {
            sets.push(`${k} = $${idx}::jsonb`);
            vals.push(JSON.stringify(v ?? []));
          } else {
            sets.push(`${k} = $${idx}`);
            vals.push(v ?? null);
          }
          idx += 1;
        }
        const res = await pg!.query<SocialPost>(
          `UPDATE public.social_posts SET ${sets.join(', ')}, updated_at=NOW() WHERE id=$1 RETURNING *`,
          vals,
        );
        return res.rows[0];
      });
      listPostsSpy = vi.spyOn(socialRepo, 'listPosts').mockImplementation(async () => {
        const res = await pg!.query<SocialPost>(`SELECT * FROM public.social_posts WHERE company_id=$1`, [
          config.defaultCompanyId,
        ]);
        return res.rows;
      });
      findPostByApprSpy = vi.spyOn(socialRepo, 'findPostByApprovalId').mockImplementation(async (aid) => {
        const res = await pg!.query<SocialPost>(`SELECT * FROM public.social_posts WHERE approval_id=$1`, [aid]);
        return res.rows;
      });
      getPostSpy = vi.spyOn(socialRepo, 'getPost').mockImplementation(async (id) => {
        const res = await pg!.query<SocialPost>(`SELECT * FROM public.social_posts WHERE id=$1`, [id]);
        return res.rows[0];
      });
      createApprSpy = vi.spyOn(repo, 'createApproval').mockImplementation(async (a) => {
        const res = await pg!.query(
          `INSERT INTO public.approvals (id, company_id, project_id, task_id, title, content, plan_version, level, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending') RETURNING *`,
          [apprId, config.defaultCompanyId, a.project_id ?? null, a.task_id ?? null, a.title, a.content, a.plan_version ?? 1, a.level],
        );
        return res.rows[0] as never;
      });
      getApprSpy = vi.spyOn(repo, 'getApproval').mockImplementation(async (id) => {
        const res = await pg!.query(`SELECT * FROM public.approvals WHERE id=$1`, [id]);
        return (res.rows[0] as never) ?? null;
      });

      const token = signJwt({ id: 'usr_dir', email: 'dir@sandbox.local', role: 'director', name: 'Giám đốc' });

      // 1. Submit scheduled post via real POST /api/social/posts
      const createRes = await request(app)
        .post('/api/social/posts')
        .set('Authorization', `Bearer ${token}`)
        .send({
          platforms: ['facebook'],
          account_map: { facebook: accId },
          source_task_id: taskId,
          content_type: 'post',
          title: 'Bài hẹn giờ cuối tuần',
          caption: 'Chào cuối tuần cùng SocGO!',
          hashtags: ['#SocGO'],
          media_urls: [],
          scheduled_at: approvedTime,
          submit_for_approval: true,
        });
      expect(createRes.status).toBe(201);

      // 2. Director approves -> schedules post in PGlite DB AND persists immutable scheduled_digest (while published_digest stays '')!
      await decideApproval(apprId, 'approved', 'Duyệt đặt lịch đúng giờ', { id: 'usr_dir', name: 'Giám đốc' });

      const dbPostRes = await pg.query<SocialPost>(`SELECT * FROM public.social_posts WHERE id=$1`, [postId]);
      const dbPost = dbPostRes.rows[0];
      expect(dbPost.status).toBe('scheduled');
      expect(dbPost.published_digest).toBe('');
      expect(String((dbPost as { scheduled_digest?: string }).scheduled_digest || '')).toMatch(/^snap_[a-f0-9]{64}$/);

      // 3. Load from real PGlite DB via loadServerTaskChannelEvidences -> verifyTaskCompletionEvidence MUST PASS!
      const loaded = await loadServerTaskChannelEvidences(taskId);
      expect(loaded.lookupError).toBe(false);
      expect(loaded.missingApprovalManifest).toBe(false);
      const verdict = verifyTaskCompletionEvidence(schedTask, {
        channelEvidences: loaded.evidences,
        expectedTargets: loaded.expectedTargets,
        expectedTargetCount: loaded.expectedTargetCount,
        evidenceLookupError: loaded.lookupError,
        missingApprovalManifest: loaded.missingApprovalManifest,
      });
      expect(verdict.passed).toBe(true);

      // 4. Shift scheduled_at in DB by +2h after approval -> MUST BLOCK!
      await pg.query(`UPDATE public.social_posts SET scheduled_at = '2026-12-26T21:00:00+07:00' WHERE id=$1`, [postId]);
      const loadedShifted = await loadServerTaskChannelEvidences(taskId);
      const verdictShifted = verifyTaskCompletionEvidence(schedTask, {
        channelEvidences: loadedShifted.evidences,
        expectedTargets: loadedShifted.expectedTargets,
        expectedTargetCount: loadedShifted.expectedTargetCount,
        evidenceLookupError: loadedShifted.lookupError,
        missingApprovalManifest: loadedShifted.missingApprovalManifest,
      });
      expect(verdictShifted.passed).toBe(false);
      expect(verdictShifted.recommended_status).toBe('BLOCKED');
    } finally {
      poolSpy.mockRestore();
      if (pg) await pg.close().catch(() => undefined);
      (config as { databaseUrl: string }).databaseUrl = prevDbUrl;
      (config as { jwtSecret: string }).jwtSecret = prevJwt;
      fs.rmSync(pgDir, { recursive: true, force: true });
      listProjSpy.mockRestore();
      getSettingsSpy.mockRestore();
      getTaskSpy.mockRestore();
      addLogSpy.mockRestore();
      findCeoSpy.mockRestore();
      emergencySpy.mockRestore();
      listAccSpy.mockRestore();
      listTgtSpy.mockRestore();
      createPostSpy?.mockRestore();
      updPostSpy?.mockRestore();
      listPostsSpy?.mockRestore();
      findPostByApprSpy?.mockRestore();
      getPostSpy?.mockRestore();
      createApprSpy?.mockRestore();
      getApprSpy?.mockRestore();
    }
  });

  it('H01-2 — Không được dùng published_digest (content_digest) để nghiệm thu bài chưa đăng (status=scheduled) khi thiếu scheduled_digest', () => {
    const schedTask = {
      id: 'task_h01_no_pub_reuse',
      title: 'Lên lịch bài Fanpage',
      goal: 'Đặt lịch',
      expected_output: 'Bài ở trạng thái scheduled',
      acceptance_criteria: '',
      task_category: 'content',
      tools: ['facebook'],
      output_mode: 'schedule_only' as const,
      output_text: 'Đã đặt lịch',
      output_files: [],
    } as unknown as Task;

    const approvedTime = '2026-12-26T19:00:00+07:00';
    const expected = [
      {
        task_id: 'task_h01_no_pub_reuse',
        post_id: 'post_h01_2',
        approval_id: 'appr_h01_2',
        channel: 'facebook' as const,
        account_id: 'acc_h01_2',
        target_id: '103234235617073',
        content_digest: 'snap_exact_v1',
        scheduled_at: approvedTime,
      },
    ];

    // Unpublished post has status='scheduled', NO scheduled_digest, ONLY content_digest (simulating published_digest) -> MUST BLOCKED!
    const badReuse = verifyTaskCompletionEvidence(schedTask, {
      expectedTargets: expected,
      channelEvidences: [
        {
          channel: 'facebook',
          task_id: 'task_h01_no_pub_reuse',
          post_id: 'post_h01_2',
          approval_id: 'appr_h01_2',
          account_id: 'acc_h01_2',
          target_id: '103234235617073',
          content_digest: 'snap_exact_v1',
          status: 'scheduled',
          scheduled_at: approvedTime,
        },
      ],
    });
    expect(badReuse.passed).toBe(false);
    expect(badReuse.recommended_status).toBe('BLOCKED');
  });

  // ===========================================================================
  // BUG 2 — KIỂM SOÁT output_mode
  // ===========================================================================

  it('H02-1 — Nhận diện đúng "Lên lịch bài Fanpage" → schedule_only và KHÔNG tự chuyển sang draft_only khi thiếu dữ liệu hoặc có công cụ đăng bài', () => {
    expect(
      resolveTaskOutputMode({
        title: 'Lên lịch bài Fanpage',
        goal: '',
        expected_output: '',
        acceptance_criteria: '',
        tools: ['facebook'],
      }),
    ).toBe('schedule_only');

    expect(
      resolveTaskOutputMode({
        title: 'Lên lịch bài Fanpage',
        goal: '',
        expected_output: '',
        acceptance_criteria: '',
        tools: [],
      }),
    ).toBe('schedule_only');

    expect(
      resolveTaskOutputMode({
        title: 'Lên lịch đăng bài',
        goal: '',
        expected_output: '',
        acceptance_criteria: '',
        tools: [],
      }),
    ).toBe('schedule_only');

    // Missing all data -> MUST NOT default to draft_only!
    expect(
      resolveTaskOutputMode({
        title: '',
        goal: '',
        expected_output: '',
        acceptance_criteria: '',
        tools: [],
      }),
    ).not.toBe('draft_only');

    // Publish tool with vague/missing verb -> MUST NOT default to draft_only!
    expect(
      resolveTaskOutputMode({
        title: 'Triển khai Fanpage SocGO',
        goal: '',
        expected_output: '',
        acceptance_criteria: '',
        tools: ['facebook'],
      }),
    ).toBe('publish_real');

    // Pure drafting without publish tool stays draft_only
    expect(
      resolveTaskOutputMode({
        title: 'Soạn caption bài đăng Fanpage',
        goal: 'Viết 3 mẫu caption',
        expected_output: 'Văn bản caption',
        acceptance_criteria: '',
        tools: [],
      }),
    ).toBe('draft_only');
  });

  it('H02-2 — Cấm thay đổi output_mode để hạ/bỏ qua điều kiện nghiệm thu đã duyệt (chặn cả tại PATCH /api/tasks/:id và tại cổng kiểm tra)', async () => {
    const prevJwt = config.jwtSecret;
    (config as { jwtSecret: string }).jwtSecret = prevJwt || 'synthetic-h02-jwt';

    const taskId = '11111111-1111-4111-8111-0000000a0202';
    const apprId = '22222222-2222-4222-8222-0000000a0202';
    const projId = '33333333-3333-4333-8333-0000000a0202';
    const fbAccId = '44444444-4444-4444-8444-0000000a0202';

    const approvedTask: Task = {
      id: taskId,
      project_id: projId,
      code: 'SG-H022',
      title: 'Đăng bài Facebook chiến dịch mới',
      goal: 'Đăng lên Fanpage',
      expected_output: 'Bài viết đã đăng',
      acceptance_criteria: '',
      tools: ['facebook'],
      output_mode: 'publish_real',
      autonomy: 'red',
      status: 'REVIEWING',
      depends_on: [],
      rework_count: 0,
      output_text: 'Đã đăng xong',
      output_files: [],
    } as unknown as Task;

    const snap = buildFacebookPostExecutionSnapshot({
      accountId: fbAccId,
      pageId: '103234235617073',
      post: { id: 'p_h022', title: 'T', caption: 'C', hashtags: [], media_urls: [], scheduled_at: null } as unknown as SocialPost,
    });
    const digest = computeExecutionSnapshotDigest(snap);
    approvalSnapshotStore.save({
      approval_id: apprId,
      company_id: config.defaultCompanyId,
      kind: 'execution',
      entity_type: 'social_post',
      entity_id: 'p_h022',
      status: 'approved',
      snapshot: snap,
    });
    await saveAndPersistTaskExecutionManifest({
      company_id: config.defaultCompanyId,
      task_id: taskId,
      approval_id: apprId,
      output_mode: 'publish_real',
      task_output_hash: computeTaskOutputHash(approvedTask),
      expected_targets: [
        {
          task_id: taskId,
          approval_id: apprId,
          post_id: 'p_h022',
          channel: 'facebook',
          account_id: fbAccId,
          target_id: '103234235617073',
          content_digest: digest,
        },
      ],
    });

    const getTaskSpy = vi.spyOn(repo, 'getTask').mockResolvedValue(approvedTask);
    const updTaskSpy = vi.spyOn(repo, 'updateTask').mockResolvedValue(approvedTask);
    const listApprSpy = vi.spyOn(repo, 'listApprovals').mockResolvedValue([
      { id: apprId, task_id: taskId, status: 'approved', level: 'red' } as never,
    ]);
    const listPostsSpy = vi.spyOn(socialRepo, 'listPosts').mockResolvedValue([]);
    const listAccSpy = vi.spyOn(socialRepo, 'listAccounts').mockResolvedValue([]);
    const listTgtSpy = vi.spyOn(socialRepo, 'listTargets').mockResolvedValue([]);

    try {
      const token = signJwt({ id: 'usr_dir', email: 'dir@sandbox.local', role: 'director', name: 'Giám đốc' });

      // 1. Attempting to downgrade output_mode to draft_only after approval -> MUST 409!
      const downgradeDraft = await request(app)
        .patch(`/api/tasks/${taskId}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ output_mode: 'draft_only' });
      expect(downgradeDraft.status).toBe(409);
      expect(updTaskSpy).toHaveBeenCalledTimes(0);

      // 2. Attempting to downgrade publish_real -> schedule_only after approval -> MUST 409!
      const downgradeSched = await request(app)
        .patch(`/api/tasks/${taskId}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ output_mode: 'schedule_only' });
      expect(downgradeSched.status).toBe(409);
      expect(updTaskSpy).toHaveBeenCalledTimes(0);

      // 3. Even if task.output_mode was tampered to 'draft_only' directly in DB, verification STILL enforces approved manifest's publish_real!
      const tamperedTask = { ...approvedTask, output_mode: 'draft_only' as const };
      const loaded = await loadServerTaskChannelEvidences(taskId);
      const verdict = verifyTaskCompletionEvidence(tamperedTask, {
        channelEvidences: loaded.evidences,
        expectedTargets: loaded.expectedTargets,
        expectedTargetCount: loaded.expectedTargetCount,
        missingApprovalManifest: loaded.missingApprovalManifest,
        manifestOutputMode: (loaded as { manifestOutputMode?: 'draft_only' | 'schedule_only' | 'publish_real' | null }).manifestOutputMode,
      });
      expect(verdict.passed).toBe(false);
      expect(verdict.recommended_status).toBe('BLOCKED');
    } finally {
      (config as { jwtSecret: string }).jwtSecret = prevJwt;
      getTaskSpy.mockRestore();
      updTaskSpy.mockRestore();
      listApprSpy.mockRestore();
      listPostsSpy.mockRestore();
      listAccSpy.mockRestore();
      listTgtSpy.mockRestore();
    }
  });

  // ===========================================================================
  // BUG 3 — XÁC MINH ĐÚNG ĐÍCH ĐĂNG BROWSER (GROUP A vs GROUP B)
  // ===========================================================================

  it('H03-1 — Manifest duyệt nhóm A nhưng permalink thuộc nhóm B (hoặc trang/tài khoản khác, hoặc /share/ không xác minh được đích) phải BLOCKED chờ đối soát', () => {
    const task = {
      id: 'task_h03_group',
      title: 'Đăng bài nhóm Facebook',
      goal: 'Đăng nhóm A',
      expected_output: 'Link bài nhóm A',
      acceptance_criteria: '',
      task_category: 'content',
      tools: ['browser'],
      output_mode: 'publish_real' as const,
      output_text: 'Đã đăng nhóm',
      output_files: [],
    } as unknown as Task;

    const groupA = 'https://www.facebook.com/groups/groupA';
    const expected = [
      {
        task_id: 'task_h03_group',
        post_id: 'post_h03',
        approval_id: 'appr_h03',
        channel: 'browser' as const,
        account_id: 'acc_h03',
        target_id: groupA,
        content_digest: 'snap_h03',
      },
    ];

    // 1. Permalink belongs to Group B while manifest approved Group A -> MUST BLOCKED!
    const wrongGroup = verifyTaskCompletionEvidence(task, {
      expectedTargets: expected,
      channelEvidences: [
        {
          channel: 'browser',
          task_id: 'task_h03_group',
          post_id: 'post_h03',
          approval_id: 'appr_h03',
          attempt: 1,
          account_id: 'acc_h03',
          target_id: groupA,
          claimed_digest: 'snap_h03',
          authorized_digest: 'snap_h03',
          content_digest: 'snap_h03',
          status: 'done',
          result_url: 'https://www.facebook.com/groups/groupB/posts/998877',
        },
      ],
    });
    expect(wrongGroup.passed).toBe(false);
    expect(wrongGroup.recommended_status).toBe('BLOCKED');
    expect(wrongGroup.needs_reconciliation).toBe(true);

    // 2. Opaque /share/p/... link cannot prove Group A -> MUST BLOCKED (reconciliation)!
    const opaqueShare = verifyTaskCompletionEvidence(task, {
      expectedTargets: expected,
      channelEvidences: [
        {
          channel: 'browser',
          task_id: 'task_h03_group',
          post_id: 'post_h03',
          approval_id: 'appr_h03',
          attempt: 1,
          account_id: 'acc_h03',
          target_id: groupA,
          claimed_digest: 'snap_h03',
          authorized_digest: 'snap_h03',
          content_digest: 'snap_h03',
          status: 'done',
          result_url: 'https://www.facebook.com/share/p/123456xyz',
        },
      ],
    });
    expect(opaqueShare.passed).toBe(false);
    expect(opaqueShare.recommended_status).toBe('BLOCKED');

    // 3. Permalink matches EXACT Group A -> PASS!
    const rightGroup = verifyTaskCompletionEvidence(task, {
      expectedTargets: expected,
      channelEvidences: [
        {
          channel: 'browser',
          task_id: 'task_h03_group',
          post_id: 'post_h03',
          approval_id: 'appr_h03',
          attempt: 1,
          account_id: 'acc_h03',
          target_id: groupA,
          claimed_digest: 'snap_h03',
          authorized_digest: 'snap_h03',
          content_digest: 'snap_h03',
          status: 'done',
          result_url: 'https://www.facebook.com/groups/groupA/posts/998877',
        },
      ],
    });
    expect(rightGroup.passed).toBe(true);
  });

  it('H03-2 — finishBrowserJob chặn ghi done khi Worker báo permalink thuộc nhóm B thay vì nhóm A → chuyển pending_review (chờ đối soát, cấm retry)', async () => {
    const prevEnv = process.env.SOCGO_ENV;
    const prevDry = process.env.DRY_RUN;
    const prevNode = process.env.NODE_ENV;
    process.env.SOCGO_ENV = 'production';
    process.env.DRY_RUN = '0';
    process.env.NODE_ENV = 'production';

    const pcScope = {
      serviceScope: 'pc_worker' as const,
      companyId: config.defaultCompanyId,
      env: 'production' as const,
      allowedTools: ['browser'],
    };
    const postObj = {
      id: 'post_h032',
      status: 'scheduled',
      title: 'H032',
      caption: 'Đăng nhóm A',
      hashtags: [],
      media_urls: [],
      scheduled_at: null,
      approval_id: 'appr_h032',
    } as unknown as SocialPost;

    const snap = buildBrowserJobExecutionSnapshot({
      accountId: 'acc_h032',
      targetUrl: 'https://www.facebook.com/groups/groupA',
      post: postObj,
    });
    const digest = computeExecutionSnapshotDigest(snap);
    approvalSnapshotStore.save({
      approval_id: 'appr_h032',
      company_id: config.defaultCompanyId,
      kind: 'execution',
      entity_type: 'social_post',
      entity_id: 'post_h032',
      status: 'approved',
      snapshot: snap,
    });

    let dbStatus = 'running';
    const emergencySpy = vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });
    const poolSpy = vi.spyOn(pgClient, 'getPool').mockReturnValue({
      query: async (sql: unknown, params?: unknown[]) => {
        const q = String(sql || '');
        if (q.includes('SELECT * FROM social_browser_jobs')) {
          return {
            rows: [
              {
                id: 'job_h032',
                post_id: 'post_h032',
                account_id: 'acc_h032',
                target_url: 'https://www.facebook.com/groups/groupA',
                status: dbStatus,
                attempts: 1,
              },
            ],
            rowCount: 1,
          };
        }
        if (q.includes('UPDATE social_browser_jobs') && q.includes('authorized_digest')) {
          return { rows: [{ id: 'job_h032' }], rowCount: 1 };
        }
        if (q.includes('UPDATE social_browser_jobs') && q.includes('SET status=')) {
          if (q.includes("status='pending_review'")) dbStatus = 'pending_review';
          else if (Array.isArray(params) && typeof params[1] === 'string') dbStatus = params[1];
          return { rows: [{ id: 'job_h032', status: dbStatus }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    } as unknown as ReturnType<typeof pgClient.getPool>);
    const accSpy = vi.spyOn(socialRepo, 'getAccount').mockResolvedValue({
      id: 'acc_h032',
      company_id: config.defaultCompanyId,
      enabled: true,
      status: 'active',
      profile_url: 'https://www.facebook.com/acc_h032',
      posted_today: 0,
      last_posted_date: '2026-12-20',
    } as unknown as SocialAccount);
    const postSpy = vi.spyOn(socialRepo, 'getPost').mockResolvedValue(postObj);
    const updPostSpy = vi.spyOn(socialRepo, 'updatePost').mockResolvedValue(postObj);

    try {
      const tok = issueBrowserJobLease('job_h032', pcScope, digest, 60_000, 1);
      const auth = await authorizeBrowserJob('job_h032', pcScope, { claimToken: tok, payloadDigest: digest });
      expect(auth.allowed).toBe(true);

      // Worker reports ok=true, BUT URL belongs to Group B instead of Group A!
      const res = await finishBrowserJob(
        'job_h032',
        { ok: true, url: 'https://www.facebook.com/groups/groupB/posts/555444' },
        { workerScope: pcScope, claimToken: tok, payloadDigest: digest },
      );
      expect(dbStatus).toBe('pending_review');
      expect(res.needs_reconciliation).toBe(true);
      await expect(retryBrowserJob('job_h032')).rejects.toThrow();
    } finally {
      revokeBrowserJobLease('job_h032');
      emergencySpy.mockRestore();
      poolSpy.mockRestore();
      accSpy.mockRestore();
      postSpy.mockRestore();
      updPostSpy.mockRestore();
      if (prevEnv === undefined) delete process.env.SOCGO_ENV;
      else process.env.SOCGO_ENV = prevEnv;
      if (prevDry === undefined) delete process.env.DRY_RUN;
      else process.env.DRY_RUN = prevDry;
      if (prevNode === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNode;
    }
  });

  // ===========================================================================
  // BUG 4 — FAIL-CLOSED KHI TRUY VẤN LƯỢT THỰC THI (listTaskRuns) LỖI HOẶC THIẾU
  // ===========================================================================

  it('H04-1 — Khi listTaskRuns lỗi DB hoặc không có lượt succeeded hợp lệ: Reviewer & CEO MUST BLOCKED (không coi lỗi DB là hợp lệ), AssetRepo KHÔNG lưu tài sản', async () => {
    const prevWorkerToken = config.workerToken;
    const prevEnv = process.env.SOCGO_ENV;
    (config as { workerToken: string }).workerToken = 'synthetic-vps-h041';
    process.env.SOCGO_ENV = 'sandbox';

    const taskId = '11111111-1111-4111-8111-0000000a0401';
    const projId = '22222222-2222-4222-8222-0000000a0401';
    let curTask: Task = {
      id: taskId,
      project_id: projId,
      plan_code: 'KH-H04',
      code: 'SG-H041',
      title: 'Viết báo cáo thị trường',
      goal: 'Báo cáo tổng hợp',
      expected_output: 'Báo cáo',
      acceptance_criteria: '',
      task_category: 'analysis',
      tools: [],
      output_mode: 'draft_only',
      output_text: 'Nội dung báo cáo đã hoàn thiện rất đầy đủ và chi tiết cho doanh nghiệp.',
      output_files: [],
      status: 'REVIEWING',
      rework_count: 0,
      ceo_rework_count: 0,
      depends_on: [],
    } as unknown as Task;

    const getTaskSpy = vi.spyOn(repo, 'getTask').mockImplementation(async () => curTask);
    const updTaskSpy = vi.spyOn(repo, 'updateTask').mockImplementation(async (_id, patch) => {
      curTask = { ...curTask, ...patch } as Task;
      return curTask;
    });
    const listRunsSpy = vi.spyOn(repo, 'listTaskRuns').mockRejectedValue(new Error('SIMULATED_PG_LIST_RUNS_ERROR'));
    const addLogSpy = vi.spyOn(repo, 'addTaskLog').mockResolvedValue({} as never);
    const getSettingsSpy = vi.spyOn(repo, 'getSettings').mockResolvedValue({ max_rework: 2 } as never);
    const createApprSpy = vi.spyOn(repo, 'createApproval').mockResolvedValue({ id: 'appr_h04' } as never);
    const createCeoMsgSpy = vi.spyOn(repo, 'createCeoMessage').mockResolvedValue({ id: 'msg_h04' } as never);
    const updProjSpy = vi.spyOn(repo, 'updateProject').mockResolvedValue({} as never);
    const saveAssetSpy = vi.spyOn(assetRepo, 'saveFromApprovedTask');

    const hash = computeTaskOutputHash(curTask);

    try {
      // 1. Reviewer pass=true when listTaskRuns throws DB error -> MUST FAIL-CLOSED (BLOCKED, NOT CEO_REVIEW!)
      const revDbErr = await request(app)
        .post(`/api/worker/tasks/${taskId}/review`)
        .set('x-worker-token', 'synthetic-vps-h041')
        .set('x-socgo-env', 'sandbox')
        .send({ pass: true, note: 'Đạt', output_hash: hash, runOk: true, run_id: 'run_1', attempt: 1 });
      expect(revDbErr.body.verification?.passed).toBe(false);
      expect(curTask.status).toBe('BLOCKED');

      // 2. CEO approve when listTaskRuns throws DB error -> MUST FAIL-CLOSED (approvedCount=0, BLOCKED, 0 asset saves!)
      curTask = { ...curTask, status: 'CEO_REVIEW' };
      const ceoDbErr = await request(app)
        .post('/api/worker/ceo-review/submit')
        .set('x-worker-token', 'synthetic-vps-h041')
        .set('x-socgo-env', 'sandbox')
        .send({
          groupKey: 'grp_h04',
          planCode: 'KH-H04',
          projectId: projId,
          runOk: true,
          decisions: [{ task_id: taskId, decision: 'approve', output_hash: hash, run_id: 'run_1', attempt: 1 }],
          director_report: 'Báo cáo',
        });
      expect(ceoDbErr.body.approvedCount).toBe(0);
      expect(curTask.status).toBe('BLOCKED');
      expect(saveAssetSpy).toHaveBeenCalledTimes(0);

      // 3. Direct assetRepo.saveFromApprovedTask when listTaskRuns throws DB error -> MUST return [] (0 assets saved!)
      const savedOnDbErr = await assetRepo.saveFromApprovedTask({ ...curTask, status: 'COMPLETED' }, null, 'AI');
      expect(savedOnDbErr).toEqual([]);

      // 4. When listTaskRuns returns [] (no verified run_id/attempt at all!) -> Reviewer, CEO & AssetRepo ALL block!
      listRunsSpy.mockResolvedValue([] as TaskRun[]);
      curTask = { ...curTask, status: 'REVIEWING' };
      const revNoRuns = await request(app)
        .post(`/api/worker/tasks/${taskId}/review`)
        .set('x-worker-token', 'synthetic-vps-h041')
        .set('x-socgo-env', 'sandbox')
        .send({ pass: true, note: 'Đạt nhưng không có run', output_hash: hash, runOk: true });
      expect(revNoRuns.body.verification?.passed).toBe(false);
      expect(curTask.status).toBe('BLOCKED');

      curTask = { ...curTask, status: 'CEO_REVIEW' };
      const ceoNoRuns = await request(app)
        .post('/api/worker/ceo-review/submit')
        .set('x-worker-token', 'synthetic-vps-h041')
        .set('x-socgo-env', 'sandbox')
        .send({
          groupKey: 'grp_h04_empty',
          planCode: 'KH-H04',
          projectId: projId,
          runOk: true,
          decisions: [{ task_id: taskId, decision: 'approve', output_hash: hash }],
          director_report: 'Báo cáo',
        });
      expect(ceoNoRuns.body.approvedCount).toBe(0);
      expect(curTask.status).toBe('BLOCKED');

      const savedOnNoRuns = await assetRepo.saveFromApprovedTask({ ...curTask, status: 'COMPLETED' }, null, 'AI');
      expect(savedOnNoRuns).toEqual([]);
    } finally {
      getTaskSpy.mockRestore();
      updTaskSpy.mockRestore();
      listRunsSpy.mockRestore();
      addLogSpy.mockRestore();
      getSettingsSpy.mockRestore();
      createApprSpy.mockRestore();
      createCeoMsgSpy.mockRestore();
      updProjSpy.mockRestore();
      saveAssetSpy.mockRestore();
      (config as { workerToken: string }).workerToken = prevWorkerToken;
      if (prevEnv === undefined) delete process.env.SOCGO_ENV;
      else process.env.SOCGO_ENV = prevEnv;
    }
  });
});
