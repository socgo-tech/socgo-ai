/**
 * Script thử tải 30 việc nhỏ cùng lúc qua API (socgo-ai).
 * - Đọc tài khoản từ biến môi trường LOADTEST_USER / LOADTEST_PASS (hoặc E2E_USER / E2E_PASS), KHÔNG ghi mật khẩu vào code.
 * - Mọi dự án và phiếu gắn nhãn [LOADTEST], chỉ tạo việc text ngắn an toàn (DRY_RUN, không gửi Zalo/Email thật, không chạy Flow/video).
 * - Đo chi tiết thời gian chờ, thời gian làm, tổng thời gian, lỗi/treo/làm lại, tình trạng AI/API, ghi vào LOAD_TEST_REPORT.md.
 * - Tự động xóa sạch toàn bộ dự án & phiếu [LOADTEST] sau khi kết thúc.
 *
 * Cách chạy:
 *   npx tsx scripts/load-test.ts --phase before
 *   npx tsx scripts/load-test.ts --phase after
 */
import fs from 'node:fs';
import path from 'node:path';

const BASE_URL = (process.env.LOADTEST_BASE_URL || 'https://ceo.socgo.vn').replace(/\/$/, '');
const USER = process.env.LOADTEST_USER || process.env.E2E_USER || '';
const PASS = process.env.LOADTEST_PASS || process.env.E2E_PASS || '';
const TOTAL_TASKS = Math.max(6, Math.min(200, Number(process.env.LOADTEST_COUNT || 30)));
const MAX_WAIT_MS = Number(process.env.LOADTEST_TIMEOUT_MS || (TOTAL_TASKS >= 80 ? 15 * 60_000 : 8 * 60_000));
const PHASE = process.argv.includes('--phase')
  ? process.argv[process.argv.indexOf('--phase') + 1] || 'before'
  : 'before';

interface AgentRow {
  id: string;
  name: string;
  department_id?: string | null;
  department?: { id: string; name: string; code?: string } | null;
}

interface TaskRow {
  id: string;
  code: string;
  title: string;
  status: string;
  created_at: string;
  updated_at: string;
  rework_count?: number;
  executor?: string | null;
}

interface TaskSpec {
  group: string;
  deptHints: string[];
  title: string;
  goal: string;
  dueDateOffsetDays?: number;
}

const GROUPS: Array<{ group: string; deptHints: string[]; prompts: string[] }> = [
  {
    group: 'Marketing',
    deptHints: ['marketing', 'content', 'truyền thông'],
    prompts: [
      'Viết 1 caption ngắn 3 câu giới thiệu dịch vụ đặt xe đường dài giá tốt SocGO (DRY_RUN, chỉ trả text).',
      'Viết 1 bài đăng ngắn 4 câu nhắc khách đặt xe sớm cuối tuần SocGO (DRY_RUN, chỉ trả text).',
      'Viết 3 tiêu đề quảng cáo ngắn thu hút tài xế hợp tác SocGO (DRY_RUN, chỉ trả text).',
      'Viết 1 caption ngắn 3 câu về ưu điểm hẹn giờ đi chủ động SocGO (DRY_RUN, chỉ trả text).',
      'Viết 1 mô tả ngắn 3 câu cho bài giới thiệu app SocGO (DRY_RUN, chỉ trả text).',
    ],
  },
  {
    group: 'CSKH',
    deptHints: ['cskh', 'chăm sóc', 'hỗ trợ', 'sales'],
    prompts: [
      'Soạn 1 mẫu câu trả lời ngắn (3 câu) khi khách hỏi giá chuyến Hà Nội - Hải Phòng (DRY_RUN, không gửi thật).',
      'Soạn 1 mẫu câu xin lỗi lịch sự (3 câu) khi tài xế tới muộn 10 phút (DRY_RUN, không gửi thật).',
      'Soạn 1 mẫu câu xác nhận đặt chuyến thành công (3 câu) cho khách hàng (DRY_RUN, không gửi thật).',
      'Soạn 1 mẫu câu cảm ơn khách sau chuyến đi và xin đánh giá 5 sao (DRY_RUN, không gửi thật).',
      'Soạn 1 mẫu câu hướng dẫn khách đổi giờ đón trước 2 tiếng (DRY_RUN, không gửi thật).',
    ],
  },
  {
    group: 'Sales',
    deptHints: ['sales', 'kinh doanh', 'bán hàng'],
    prompts: [
      'Soạn kịch bản gọi điện ngắn 4 câu mời đối tác nhà xe kết nối SocGO (DRY_RUN, chỉ trả text).',
      'Soạn 3 câu mở đầu tin nhắn Zalo giới thiệu hợp tác doanh nghiệp SocGO (DRY_RUN, tuyệt đối không gửi thật).',
      'Soạn 3 ý xử lý từ chối khi đối tác nói "đã có app khác rồi" (DRY_RUN, chỉ trả text).',
      'Soạn 1 đoạn chào hàng ngắn 4 câu cho khách doanh nghiệp hay đi công tác tỉnh (DRY_RUN, chỉ trả text).',
      'Soạn 3 câu hỏi khai thác nhu cầu khi tư vấn khách đặt xe theo hợp đồng tháng (DRY_RUN, chỉ trả text).',
    ],
  },
  {
    group: 'Tech',
    deptHints: ['tech', 'kỹ thuật', 'công nghệ'],
    prompts: [
      'Liệt kê nhanh 3 checklist kiểm tra API hoạt động ổn định trước giờ cao điểm (chỉ trả text, KHÔNG sửa code).',
      'Liệt kê 3 nguyên nhân phổ biến gây chậm truy vấn PostgreSQL và cách tránh (chỉ trả text, KHÔNG sửa code).',
      'Tóm tắt 3 bước kiểm tra khi thấy HTTP 502 từ Nginx (chỉ trả text, KHÔNG sửa code).',
      'Gợi ý 3 chỉ số giám sát quan trọng nhất cho Worker chạy nền (chỉ trả text, KHÔNG sửa code).',
      'Liệt kê 3 nguyên tắc sao lưu database an toàn trước khi nâng cấp (chỉ trả text, KHÔNG sửa code).',
    ],
  },
  {
    group: 'Tìm khách',
    deptHints: ['tìm khách', 'marketing', 'sales'],
    prompts: [
      'Liệt kê 5 ý tưởng nhóm cộng đồng tiềm năng tìm khách đi xe ghép tuyến miền Bắc (DRY_RUN, chỉ trả text).',
      'Liệt kê 5 từ khóa tìm kiếm khách hàng doanh nghiệp cần xe đưa đón sân bay (DRY_RUN, chỉ trả text).',
      'Liệt kê 5 nhóm ngành đối tác B2B phù hợp kết nối dịch vụ vận tải SocGO (DRY_RUN, chỉ trả text).',
      'Liệt kê 5 kênh tìm tài xế chạy tuyến tỉnh uy tín không tốn phí quảng cáo (DRY_RUN, chỉ trả text).',
      'Liệt kê 5 ý tưởng chương trình giới thiệu bạn bè cho khách hàng SocGO (DRY_RUN, chỉ trả text).',
    ],
  },
  {
    group: 'Báo cáo',
    deptHints: ['báo cáo', 'tài chính', 'vận hành', 'quản trị'],
    prompts: [
      'Tóm tắt 3 chỉ số KPI quan trọng nhất cần theo dõi hằng ngày cho phòng Marketing (chỉ trả text).',
      'Tóm tắt 3 chỉ số KPI cốt lõi cho đội Sales & CSKH trong tuần (chỉ trả text).',
      'Lập mẫu khung báo cáo nhanh cuối ngày gồm 4 mục ngắn gọn cho Giám đốc (chỉ trả text).',
      'Nêu 3 tiêu chí đánh giá hiệu quả chiến dịch chăm sóc khách hàng (chỉ trả text).',
      'Tóm tắt 3 dấu hiệu cảnh báo sớm chi phí AI vượt ngân sách tháng (chỉ trả text).',
    ],
  },
];

function buildTaskSpecs(count: number): TaskSpec[] {
  const specs: TaskSpec[] = [];
  for (let i = 0; i < count; i++) {
    const g = GROUPS[i % GROUPS.length];
    const promptIdx = Math.floor(i / GROUPS.length) % g.prompts.length;
    specs.push({
      group: g.group,
      deptHints: g.deptHints,
      title: `[LOADTEST #${String(i + 1).padStart(2, '0')} · ${g.group}] ${g.prompts[promptIdx].slice(0, 68)}`,
      goal: `${g.prompts[promptIdx]} Trả lời ngắn gọn tối đa 5 dòng, KHÔNG gọi công cụ gửi tin/đăng bài ra ngoài.`,
      // Gắn hạn gấp cho 5 phiếu đầu để kiểm chứng hàng đợi ưu tiên
      dueDateOffsetDays: i < 5 ? 0 : 3,
    });
  }
  return specs;
}

function pickAgentForGroup(agents: AgentRow[], hints: string[]): string | null {
  for (const h of hints) {
    const found = agents.find((a) => {
      const hay = `${a.name} ${a.department?.name || ''} ${a.department?.code || ''}`.toLowerCase();
      return hay.includes(h);
    });
    if (found) return found.id;
  }
  return agents[0]?.id ?? null;
}

function percentile(arr: number[], p: number): number {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function main() {
  if (!USER || !PASS) {
    console.error('Thiếu biến môi trường LOADTEST_USER/LOADTEST_PASS (hoặc E2E_USER/E2E_PASS).');
    process.exit(1);
  }

  const loginRes = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: USER, password: PASS }),
  });
  if (!loginRes.ok) {
    throw new Error(`Đăng nhập thất bại: HTTP ${loginRes.status}`);
  }
  const { access_token: token } = (await loginRes.json()) as { access_token: string };
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };

  const apiErrors: string[] = [];
  const apiLatencies: number[] = [];

  async function apiFetch<T>(method: string, ep: string, body?: unknown): Promise<T> {
    const t0 = Date.now();
    const res = await fetch(`${BASE_URL}${ep}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    const ms = Date.now() - t0;
    apiLatencies.push(ms);
    if (res.status >= 500) {
      apiErrors.push(`${res.status} ${method} ${ep} (${ms}ms)`);
    }
    const json = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
    if (!res.ok) {
      throw new Error(`${method} ${ep} -> HTTP ${res.status}: ${json?.error?.message || ''}`);
    }
    return json;
  }

  const agentsRes = await apiFetch<{ data: AgentRow[] }>('GET', '/api/agents');
  const agents = agentsRes.data || [];
  const gwBefore = await apiFetch<{ data: { usage: Array<{ ai: string; runs_today: number; blocked: boolean }> } }>(
    'GET',
    '/api/settings/gateway'
  );

  let projectId = '';
  const createdTaskIds: string[] = [];
  const startedAtMs = Date.now();
  const taskStartedAt = new Map<string, number>();
  const taskFinishedAt = new Map<string, number>();

  try {
    // 1. Tạo dự án [LOADTEST]
    const projRes = await apiFetch<{ data: { id: string; code: string } }>('POST', '/api/projects', {
      name: `[LOADTEST] Thử tải ${TOTAL_TASKS} việc nhỏ (${PHASE})`,
      goal: 'Kiểm tra khả năng chịu tải đồng thời, an toàn DRY_RUN, tự xóa sau khi chạy xong.',
      status: 'active',
    });
    projectId = projRes.data.id;
    console.log(`[LOADTEST] Đã tạo dự án ${projRes.data.code} (${projectId})`);

    // 2. Tạo 30 phiếu cùng lúc (song song)
    const specs = buildTaskSpecs(TOTAL_TASKS);
    const todayIso = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
    const laterIso = new Date(Date.now() + (7 + 72) * 3600_000).toISOString().slice(0, 10);

    const createT0 = Date.now();
    let burstCreateErrors = 0;
    const settled = await Promise.allSettled(
      specs.map((spec) =>
        apiFetch<{ data: TaskRow }>('POST', '/api/tasks', {
          project_id: projectId,
          title: spec.title,
          goal: spec.goal,
          assignee_agent_id: pickAgentForGroup(agents, spec.deptHints),
          expected_output: 'Nội dung ngắn gọn 3–5 dòng (LOADTEST DRY_RUN).',
          acceptance_criteria: 'Đúng yêu cầu, ngắn gọn, không gọi công cụ gửi ra ngoài.',
          autonomy: 'green',
          status: 'QUEUED',
          due_date: spec.dueDateOffsetDays === 0 ? todayIso : laterIso,
        })
      )
    );
    for (let i = 0; i < settled.length; i++) {
      const s = settled[i];
      if (s.status === 'fulfilled') {
        createdTaskIds.push(s.value.data.id);
      } else {
        burstCreateErrors++;
        // Thử tạo lại tuần tự nếu tạo song song bị race-condition mã phiếu (TSK-xxx)
        try {
          const spec = specs[i];
          const retry = await apiFetch<{ data: TaskRow }>('POST', '/api/tasks', {
            project_id: projectId,
            title: spec.title,
            goal: spec.goal,
            assignee_agent_id: pickAgentForGroup(agents, spec.deptHints),
            expected_output: 'Nội dung ngắn gọn 3–5 dòng (LOADTEST DRY_RUN).',
            acceptance_criteria: 'Đúng yêu cầu, ngắn gọn, không gọi công cụ gửi ra ngoài.',
            autonomy: 'green',
            status: 'QUEUED',
            due_date: spec.dueDateOffsetDays === 0 ? todayIso : laterIso,
          });
          createdTaskIds.push(retry.data.id);
        } catch (reErr) {
          apiErrors.push(`Retry POST /api/tasks #${i + 1}: ${String(reErr)}`);
        }
      }
    }
    const createBurstMs = Date.now() - createT0;
    console.log(
      `[LOADTEST] Đã tạo ${createdTaskIds.length}/${TOTAL_TASKS} phiếu trong ${createBurstMs}ms (lỗi tạo đồng loạt: ${burstCreateErrors})`
    );

    // 3. Theo dõi tiến độ đến khi xong toàn bộ hoặc hết timeout
    const TERMINAL = new Set(['COMPLETED', 'CEO_REVIEW', 'FAILED', 'BLOCKED']);
    let latestTasks: TaskRow[] = [];
    let maxParallelSeen = 0;

    while (Date.now() - startedAtMs < MAX_WAIT_MS) {
      await new Promise((r) => setTimeout(r, 3_000));
      const listRes = await apiFetch<{ data: TaskRow[] }>('GET', `/api/tasks?projectId=${projectId}`);
      latestTasks = listRes.data || [];

      let inProgress = 0;
      let doneCount = 0;
      const now = Date.now();
      for (const t of latestTasks) {
        if (t.status === 'IN_PROGRESS' || t.status === 'REVIEWING') {
          inProgress++;
          if (!taskStartedAt.has(t.id)) taskStartedAt.set(t.id, now);
        }
        if (TERMINAL.has(t.status)) {
          doneCount++;
          if (!taskStartedAt.has(t.id)) taskStartedAt.set(t.id, now);
          if (!taskFinishedAt.has(t.id)) taskFinishedAt.set(t.id, now);
        }
      }
      if (inProgress > maxParallelSeen) maxParallelSeen = inProgress;

      const elapsedSec = Math.round((now - startedAtMs) / 1000);
      console.log(
        `[LOADTEST ${elapsedSec}s] Xong ${doneCount}/${TOTAL_TASKS} · Đang chạy: ${inProgress} (max song song: ${maxParallelSeen})`
      );
      if (doneCount >= TOTAL_TASKS) break;
    }

    const totalSec = Math.round((Date.now() - startedAtMs) / 1000);
    const gwAfter = await apiFetch<{ data: { usage: Array<{ ai: string; runs_today: number; blocked: boolean }> } }>(
      'GET',
      '/api/settings/gateway'
    );

    const completed = latestTasks.filter((t) => t.status === 'COMPLETED' || t.status === 'CEO_REVIEW').length;
    const failed = latestTasks.filter((t) => t.status === 'FAILED' || t.status === 'BLOCKED').length;
    const stuck = latestTasks.length - completed - failed;
    const reworked = latestTasks.filter((t) => (t.rework_count || 0) > 0).length;

    const waitSecs = latestTasks
      .map((t) => {
        const s = taskStartedAt.get(t.id);
        return s ? Math.max(0, Math.round((s - startedAtMs) / 1000)) : null;
      })
      .filter((x): x is number => x !== null);

    const execSecs = latestTasks
      .map((t) => {
        const s = taskStartedAt.get(t.id);
        const f = taskFinishedAt.get(t.id);
        return s && f ? Math.max(1, Math.round((f - s) / 1000)) : null;
      })
      .filter((x): x is number => x !== null);

    const avgWait = waitSecs.length ? Math.round(waitSecs.reduce((a, b) => a + b, 0) / waitSecs.length) : 0;
    const avgExec = execSecs.length ? Math.round(execSecs.reduce((a, b) => a + b, 0) / execSecs.length) : 0;
    const p95ApiMs = percentile(apiLatencies, 95);
    const avgApiMs = apiLatencies.length
      ? Math.round(apiLatencies.reduce((a, b) => a + b, 0) / apiLatencies.length)
      : 0;

    const aiDiff = (gwAfter.data?.usage || []).map((u) => {
      const prev = (gwBefore.data?.usage || []).find((p) => p.ai === u.ai);
      return `${u.ai}: +${Math.max(0, u.runs_today - (prev?.runs_today || 0))} lượt${u.blocked ? ' (CHẠM HẠN MỨC)' : ''}`;
    });

    const reportPath = path.resolve(process.cwd(), 'LOAD_TEST_REPORT.md');
    const block = [
      `\n## Kết quả Thử tải — Pha \`${PHASE}\` (${new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })})`,
      `- **Mục tiêu:** ${TOTAL_TASKS} phiếu nhỏ đồng thời (6 phòng: Marketing, CSKH, Sales, Tech, Tìm khách, Báo cáo) · DRY_RUN an toàn`,
      `- **Thời gian tạo đồng loạt ${TOTAL_TASKS} phiếu:** \`${createBurstMs} ms\` (lỗi trùng mã khi tạo đồng loạt: \`${burstCreateErrors}\`)`,
      `- **Tổng thời gian hoàn tất:** **${totalSec} giây** (${(totalSec / 60).toFixed(1)} phút)`,
      `- **Thời gian chờ trung bình trước khi nhận:** \`${avgWait} giây\` (P95: \`${percentile(waitSecs, 95)} giây\`)`,
      `- **Thời gian xử lý trung bình mỗi phiếu:** \`${avgExec} giây\` (P95: \`${percentile(execSecs, 95)} giây\`)`,
      `- **Số việc chạy song song tối đa ghi nhận:** \`${maxParallelSeen}\``,
      `- **Kết quả phiếu:** Đạt \`${completed}/${TOTAL_TASKS}\` · Lỗi/Chặn \`${failed}\` · Treo/Chưa xong \`${stuck}\` · Làm lại \`${reworked}\``,
      `- **Phân bổ lượt chạy AI:** ${aiDiff.join(' · ')}`,
      `- **Độ trễ API trong lúc tải:** TB \`${avgApiMs} ms\` · P95 \`${p95ApiMs} ms\` · Lỗi 5xx/502: \`${apiErrors.length}\`${apiErrors.length ? ` (${apiErrors.slice(0, 3).join('; ')})` : ''}`,
      '',
    ].join('\n');

    if (!fs.existsSync(reportPath)) {
      fs.writeFileSync(reportPath, `# Báo cáo Thử tải 30 việc nhỏ cùng lúc (SocGO AI)\n${block}`, 'utf8');
    } else {
      fs.appendFileSync(reportPath, block, 'utf8');
    }
    console.log('\n' + block);
  } finally {
    // 4. Luôn dọn sạch toàn bộ phiếu & dự án [LOADTEST]
    if (projectId) {
      try {
        await apiFetch('DELETE', `/api/projects/${projectId}`);
        console.log(`[LOADTEST] Đã xóa sạch dự án & ${createdTaskIds.length} phiếu [LOADTEST].`);
      } catch (err) {
        console.warn('[LOADTEST] Không xóa được dự án tự động:', err);
      }
    }
  }
}

main().catch((err) => {
  console.error('[LOADTEST ERROR]', err);
  process.exit(1);
});
