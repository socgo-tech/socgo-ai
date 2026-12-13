import { describe, it, expect, beforeAll, vi } from 'vitest';
import request from 'supertest';
import { app } from '../src/index.js';
import { isZaloDryRunMode, triggerZaloSchedulerTick } from '../src/zalo/zaloScheduler.js';
import { isEmailDryRunMode, triggerEmailSchedulerTick } from '../src/email/emailScheduler.js';
import { zaloPersonalService } from '../src/zalo/zaloPersonalService.js';
import { findDuplicateProject } from '../src/utils/projectMerge.js';
import { cleanupOldTestRunsAndScreenshots } from '../src/health/healthService.js';
import { getPool } from '../src/db/pgClient.js';
import { config } from '../src/config.js';
import { runMigrations } from '../src/db/migrate.js';
import { repo } from '../src/db/index.js';
import type { Project } from '../src/types.js';

const HAS_DB = Boolean(process.env.DATABASE_URL);
const TEST_EMAIL = process.env.DIRECTOR_EMAIL || 'giamdoc@socgo.vn';
const TEST_PASSWORD = process.env.DIRECTOR_PASSWORD || 'socgo2026';

describe('1. Kiểm tra an toàn DRY_RUN & nền tảng Express', () => {
  it('GET /api/health trả 200 ok', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.service).toBe('socgo-ai-backend');
  });

  it('Chặn truy cập API bảo vệ khi không có JWT token (401)', async () => {
    const res = await request(app).get('/api/tasks');
    expect(res.status).toBe(401);
  });

  it('Zalo và Email luôn chạy chế độ DRY_RUN trong test, tuyệt đối không gửi thật', async () => {
    expect(isZaloDryRunMode()).toBe(true);
    expect(isEmailDryRunMode()).toBe(true);

    const sendSpy = vi.spyOn(zaloPersonalService, 'sendMessage');
    await triggerZaloSchedulerTick();
    await triggerEmailSchedulerTick();
    expect(sendSpy).not.toHaveBeenCalled();
    sendSpy.mockRestore();
  });

  it('Chống tạo trùng dự án khi tin bổ sung đổi deadline cùng chủ đề', () => {
    const now = Date.now();
    const existing: Project[] = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        company_id: '00000000-0000-0000-0000-000000000001',
        code: 'PRJ-001',
        name: 'Chiến dịch Ra mắt Khóa học AI Doanh nghiệp',
        goal: 'Tăng 50 đăng ký',
        status: 'active',
        progress: 10,
        due_date: null,
        created_at: new Date(now - 60_000).toISOString(),
        updated_at: new Date(now - 60_000).toISOString(),
      },
    ];
    const dup = findDuplicateProject(
      existing,
      'Chiến dịch Ra mắt Khóa học AI Doanh nghiệp (đổi deadline)',
      now
    );
    expect(dup).not.toBeNull();
    expect(dup?.id).toBe(existing[0].id);
  });
});

describe.skipIf(!HAS_DB)('2. Kiểm tra đầy đủ API Backend & Luồng AI CEO (PostgreSQL thật)', () => {
  let token = '';

  beforeAll(async () => {
    await runMigrations();
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: TEST_EMAIL, password: TEST_PASSWORD });
    expect(loginRes.status).toBe(200);
    expect(typeof loginRes.body.access_token).toBe('string');
    token = loginRes.body.access_token;
  });

  const auth = () => ({ Authorization: `Bearer ${token}` });

  it('Từ chối đăng nhập sai mật khẩu (401)', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: TEST_EMAIL, password: 'wrong-password-123' });
    expect(res.status).toBe(401);
  });

  it('Tất cả API danh sách cốt lõi trả 200 và không lỗi', async () => {
    const endpoints = [
      '/api/tasks',
      '/api/projects',
      '/api/approvals',
      '/api/ceo/messages',
      '/api/agents',
      '/api/knowledge',
      '/api/crm/customers',
      '/api/zalo/overview',
      '/api/email/summary',
      '/api/social/summary',
      '/api/health/full',
      '/api/system-tests/runs',
    ];

    for (const ep of endpoints) {
      const res = await request(app).get(ep).set(auth());
      expect(res.status, `Endpoint ${ep} phải trả 200`).toBe(200);
    }
  });

  it('GET /api/health/full trả đủ 7 thành phần AI & trạng thái dự phòng', async () => {
    const res = await request(app).get('/api/health/full').set(auth());
    expect(res.status).toBe(200);
    const subsystems = res.body?.data?.subsystems || [];
    const keys = subsystems.map((s: { key: string }) => s.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        'worker_vps',
        'worker_antigravity_pc',
        'chatgpt',
        'gemini',
        'flow',
        'zalo',
        'email',
      ])
    );
    // Nếu AI nào tắt thì phải có thông tin dự phòng (fallback_target)
    for (const sub of subsystems) {
      if (sub.status === 'offline' && ['worker_antigravity_pc', 'chatgpt', 'gemini', 'flow'].includes(sub.key)) {
        expect(typeof sub.fallback_target).toBe('string');
      }
    }
  });

  it('Luồng CEO đầy đủ: giao việc -> lập kế hoạch -> duyệt -> tạo đúng 1 dự án -> đổi deadline không trùng -> xong -> CEO nghiệm thu', async () => {
    const beforeProjects = await repo.listProjects();
    const beforeCount = beforeProjects.length;

    // 1. Giám đốc gửi tin giao việc mẫu
    const msgRes = await request(app)
      .post('/api/ceo/messages')
      .set(auth())
      .send({ content: '[E2E-TEST] Viết 2 bài giới thiệu SocGO AI, hạn chót hôm nay 18:00' });
    expect(msgRes.status).toBe(201);

    // 2. CEO lập kế hoạch kèm danh sách phiếu
    const planTitle = 'Chiến dịch Giới thiệu SocGO AI Tự động Test';
    const planRes = await request(app)
      .post('/api/ceo/reply')
      .set(auth())
      .send({
        text: 'Dạ em đã lập kế hoạch triển khai bài viết giới thiệu SocGO AI, mời anh duyệt ạ.',
        plan: {
          title: planTitle,
          goal: 'Xuất bản 2 bài giới thiệu SocGO AI chuẩn thương hiệu',
          level: 'red',
          allocations: [
            { department: 'Phòng Marketing', summary: 'Soạn 2 bài viết giới thiệu', timeline: 'Hôm nay 18:00' },
          ],
          tasks: [
            {
              title: 'Viết 2 bài giới thiệu SocGO AI',
              goal: 'Hoàn thiện 2 bài chuẩn giọng văn SocGO',
              department: 'Phòng Marketing',
              expected_output: '2 bài viết đầy đủ tiêu đề và CTA',
              acceptance_criteria: 'Đúng giọng văn, không lỗi chính tả',
              autonomy: 'green',
            },
          ],
        },
      });
    expect(planRes.status).toBe(201);
    const approvalId = planRes.body?.approval?.id as string;
    expect(approvalId).toBeTruthy();

    // 3. Giám đốc duyệt -> tạo ĐÚNG 1 dự án
    const approveRes = await request(app)
      .post(`/api/approvals/${approvalId}/decide`)
      .set(auth())
      .send({ status: 'approved', note: 'Duyệt triển khai' });
    expect(approveRes.status).toBe(200);

    const afterFirstApprove = await repo.listProjects();
    expect(afterFirstApprove.length).toBe(beforeCount + 1);
    const createdProject = afterFirstApprove.find((p) => p.name === planTitle) || afterFirstApprove[0];
    expect(createdProject).toBeTruthy();

    // Kiểm tra phiếu được giao đúng phòng Marketing qua API /api/tasks
    const tasksRes = await request(app)
      .get(`/api/tasks?projectId=${createdProject.id}`)
      .set(auth());
    expect(tasksRes.status).toBe(200);
    const projectTasks = tasksRes.body?.data || [];
    expect(projectTasks.length).toBeGreaterThanOrEqual(1);
    const mainTask = projectTasks[0];
    const deptName = String(mainTask.department?.name || mainTask.assignee?.name || '').toLowerCase();
    expect(deptName).toMatch(/marketing|content|truyền thông|nội dung/);

    // 4. Giám đốc gửi tin bổ sung "đổi deadline" -> KHÔNG được tạo dự án mới
    const changeMsgRes = await request(app)
      .post('/api/ceo/messages')
      .set(auth())
      .send({
        projectId: createdProject.id,
        content: 'Đổi deadline sang 20:00 ngày mai nhé',
      });
    expect(changeMsgRes.status).toBe(201);

    // Kể cả khi có 1 kế hoạch cập nhật cùng tên/dự án được duyệt lại -> vẫn KHÔNG tạo dự án thứ 2
    const updatePlanRes = await request(app)
      .post('/api/ceo/reply')
      .set(auth())
      .send({
        projectId: createdProject.id,
        text: 'Dạ em đã cập nhật hạn chót mới cho dự án hiện tại.',
        plan: {
          title: planTitle,
          goal: 'Cập nhật hạn chót 20:00 ngày mai',
          level: 'red',
          tasks: [],
        },
      });
    expect(updatePlanRes.status).toBe(201);
    const updateApprovalId = updatePlanRes.body?.approval?.id as string;
    if (updateApprovalId) {
      await request(app)
        .post(`/api/approvals/${updateApprovalId}/decide`)
        .set(auth())
        .send({ status: 'approved', note: 'Xác nhận đổi deadline' });
    }

    const afterDeadlineChange = await repo.listProjects();
    expect(afterDeadlineChange.length).toBe(beforeCount + 1);

    // 5. Phiếu hoàn thành -> CEO nghiệm thu và gửi báo cáo
    const doneRes = await request(app)
      .patch(`/api/tasks/${mainTask.id}`)
      .set(auth())
      .send({
        status: 'COMPLETED',
        output_text: 'Đã hoàn thành 2 bài viết giới thiệu SocGO AI đạt tiêu chuẩn.',
      });
    expect(doneRes.status).toBe(200);
    expect(doneRes.body?.data?.status).toBe('COMPLETED');

    const reportRes = await request(app)
      .post('/api/ceo/reply')
      .set(auth())
      .send({
        projectId: createdProject.id,
        text: `Báo cáo nghiệm thu: Phiếu "${mainTask.title}" đạt 100%, dự án ${createdProject.code} hoàn thành.`,
      });
    expect(reportRes.status).toBe(201);
  });

  it('Chế độ DRY_RUN: tạo chiến dịch Zalo và Email không gửi thật ra khách', async () => {
    const sendSpy = vi.spyOn(zaloPersonalService, 'sendMessage');
    await triggerZaloSchedulerTick();
    await triggerEmailSchedulerTick();
    expect(sendSpy).not.toHaveBeenCalled();
    sendSpy.mockRestore();
  });

  it('Tự xóa kết quả kiểm tra cũ hơn 5 ngày nhưng luôn giữ lần chạy gần nhất có lỗi', async () => {
    const pool = getPool();
    // Chèn 1 bản ghi đạt cũ 10 ngày, 1 bản ghi lỗi cũ 9 ngày, 1 bản ghi lỗi cũ 7 ngày (lỗi gần nhất)
    const oldPassed = await pool.query<{ id: string }>(
      `INSERT INTO public.test_runs (company_id, trigger_type, status, total_checks, passed_checks, failed_checks, started_at, finished_at)
       VALUES ($1, 'scheduled', 'passed', 10, 10, 0, NOW() - INTERVAL '10 days', NOW() - INTERVAL '10 days')
       RETURNING id`,
      [config.defaultCompanyId]
    );
    const olderFailed = await pool.query<{ id: string }>(
      `INSERT INTO public.test_runs (company_id, trigger_type, status, total_checks, passed_checks, failed_checks, started_at, finished_at)
       VALUES ($1, 'scheduled', 'failed', 10, 8, 2, NOW() - INTERVAL '9 days', NOW() - INTERVAL '9 days')
       RETURNING id`,
      [config.defaultCompanyId]
    );
    const latestFailed = await pool.query<{ id: string }>(
      `INSERT INTO public.test_runs (company_id, trigger_type, status, total_checks, passed_checks, failed_checks, started_at, finished_at)
       VALUES ($1, 'scheduled', 'failed', 10, 9, 1, NOW() - INTERVAL '7 days', NOW() - INTERVAL '7 days')
       RETURNING id`,
      [config.defaultCompanyId]
    );

    const res = await cleanupOldTestRunsAndScreenshots(5);
    expect(res.deletedRuns).toBeGreaterThanOrEqual(2);
    expect(res.keptFailedRunId).toBe(latestFailed.rows[0].id);

    const remaining = await pool.query<{ id: string }>(
      `SELECT id FROM public.test_runs WHERE id = ANY($1::uuid[])`,
      [[oldPassed.rows[0].id, olderFailed.rows[0].id, latestFailed.rows[0].id]]
    );
    const remIds = remaining.rows.map((r) => r.id);
    expect(remIds).toEqual([latestFailed.rows[0].id]);
  });
});
