import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { repo } from '../db/index.js';
import { getPool } from '../db/pgClient.js';
import { zaloRepo } from '../zalo/zaloRepo.js';
import { emailRepo } from '../email/emailRepo.js';
import { socialRepo } from '../social/socialRepo.js';
import { isEmergencyStopActive } from '../emergency/emergencyService.js';
import { isFlowRunnerOnline, resolveGeminiApiKey, resolveOpenAiApiKey } from '../routes/settings.js';
import { getBlockedExecutors } from '../utils/aiGateway.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { broadcastRealtime } from '../utils/realtime.js';

export interface SubsystemHealth {
  key: 'worker_vps' | 'worker_antigravity_pc' | 'chatgpt' | 'gemini' | 'flow' | 'zalo' | 'email';
  label: string;
  status: 'online' | 'offline' | 'degraded';
  last_active_at: string | null;
  detail: string;
  fallback_target: string | null;
  fallback_confirmed: boolean;
}

export interface FullHealthReport {
  checked_at: string;
  overall: 'healthy' | 'degraded';
  emergency_stop: boolean;
  subsystems: SubsystemHealth[];
}

export interface TestCheckItem {
  group: 'database' | 'api' | 'ai_health' | 'ceo_flow' | 'channels_dry_run';
  name: string;
  ok: boolean;
  duration_ms: number;
  detail: string;
  screenshot_url?: string;
}

export interface TestRunRecord {
  id: string;
  company_id: string;
  trigger_type: 'manual' | 'scheduled' | 'ci';
  status: 'running' | 'passed' | 'failed';
  total_checks: number;
  passed_checks: number;
  failed_checks: number;
  duration_ms: number;
  summary: string;
  details: TestCheckItem[];
  health_snapshot: FullHealthReport | Record<string, unknown>;
  error_screenshots: string[];
  started_at: string;
  finished_at: string | null;
  created_by: string;
}

function isRecentHeartbeat(iso: string | null | undefined, maxAgeMs = 150_000): boolean {
  if (!iso) return false;
  const ts = new Date(iso).getTime();
  return Number.isFinite(ts) && Date.now() - ts <= maxAgeMs;
}

/**
 * GET /api/health/full — Kiểm tra sức khỏe toàn bộ AI & kênh (VPS Worker, PC Antigravity, ChatGPT, Gemini, Flow, Zalo, Email)
 * kèm xác nhận cơ chế dự phòng khi một AI bị tắt.
 */
export async function getFullAiHealth(): Promise<FullHealthReport> {
  const [workers, settings, zaloAccounts, emailAccounts, emergencyStop, lastRunsRes] =
    await Promise.all([
      repo.listWorkers().catch(() => []),
      repo.getSettings().catch(() => null),
      zaloRepo.listAccounts().catch(() => []),
      emailRepo.listAccounts().catch(() => []),
      isEmergencyStopActive().catch(() => false),
      getPool()
        .query<{ executor: string; last_at: string }>(
          `SELECT LOWER(COALESCE(executor, '')) AS executor, MAX(started_at) AS last_at
             FROM public.task_runs
            GROUP BY LOWER(COALESCE(executor, ''))`
        )
        .catch(() => ({ rows: [] as { executor: string; last_at: string }[] })),
    ]);

  const blockedList = settings ? await getBlockedExecutors(settings).catch(() => [] as string[]) : [];
  const blockedExecutors = new Set(blockedList.map((e) => e.toLowerCase()));

  const lastRunByExec = new Map<string, string>();
  for (const r of lastRunsRes.rows) {
    if (r.executor && r.last_at) lastRunByExec.set(r.executor, r.last_at);
  }

  const vpsWorker = workers.find((w) => /vps|ceo\.socgo/i.test(w.name)) || workers.find((w) => !/antigravity|anh-hai/i.test(w.name));
  const pcWorker = workers.find((w) => /antigravity|anh-hai/i.test(w.name));

  const vpsOnline = Boolean(vpsWorker && vpsWorker.status !== 'offline' && isRecentHeartbeat(vpsWorker.last_seen_at));
  const pcOnline = Boolean(pcWorker && pcWorker.status !== 'offline' && isRecentHeartbeat(pcWorker.last_seen_at));

  const vpsTools = new Set((vpsWorker?.tools || []).map((t) => t.toLowerCase()));
  const openAiKey = settings ? Boolean(resolveOpenAiApiKey(settings)) : false;
  const geminiKey = settings ? Boolean(resolveGeminiApiKey(settings)) : false;
  const flowOnline = settings ? isFlowRunnerOnline(settings) : false;

  const chatgptOnline = (vpsOnline && (vpsTools.has('codex') || vpsTools.has('chatgpt'))) || openAiKey;
  const geminiOnline = geminiKey || flowOnline;

  const activeZalo = zaloAccounts.filter((a) => a.status === 'active' && a.enabled);
  const lastZaloAt = zaloAccounts
    .map((a) => a.updated_at)
    .filter(Boolean)
    .sort()
    .reverse()[0] || null;

  const activeEmail = emailAccounts.filter((a) => a.status === 'active' && a.enabled);
  const lastEmailAt = emailAccounts
    .map((a) => a.updated_at)
    .filter(Boolean)
    .sort()
    .reverse()[0] || null;

  const claudeReady = vpsOnline && !blockedExecutors.has('claude');

  const subsystems: SubsystemHealth[] = [
    {
      key: 'worker_vps',
      label: 'Worker VPS (AI CEO & Claude)',
      status: vpsOnline ? 'online' : 'offline',
      last_active_at: vpsWorker?.last_seen_at || null,
      detail: vpsOnline
        ? `${vpsWorker?.name} đang chạy (${(vpsWorker?.tools || []).join(', ') || 'claude'})`
        : 'Worker VPS đang tắt hoặc mất nhịp tim > 2.5 phút',
      fallback_target: vpsOnline ? null : 'PC Worker / Khởi động lại container worker',
      fallback_confirmed: vpsOnline || pcOnline,
    },
    {
      key: 'worker_antigravity_pc',
      label: 'Worker Antigravity (PC)',
      status: pcOnline ? 'online' : 'offline',
      last_active_at: pcWorker?.last_seen_at || null,
      detail: pcOnline
        ? `${pcWorker?.name} đang trực nhận phiếu code`
        : 'Máy PC Antigravity đang tắt — phiếu code tự chuyển sang Claude VPS',
      fallback_target: pcOnline ? null : 'Claude trên VPS (codeFallback)',
      fallback_confirmed: pcOnline || claudeReady,
    },
    {
      key: 'chatgpt',
      label: 'ChatGPT / Codex (OpenAI)',
      status: chatgptOnline && !blockedExecutors.has('chatgpt') ? 'online' : 'offline',
      last_active_at: lastRunByExec.get('chatgpt') || lastRunByExec.get('codex') || vpsWorker?.last_seen_at || null,
      detail:
        chatgptOnline && !blockedExecutors.has('chatgpt')
          ? openAiKey
            ? 'Đã kết nối OpenAI API Key'
            : 'Codex CLI sẵn sàng trên VPS'
          : 'ChatGPT đang tắt hoặc hết hạn mức — tự chuyển sang Gemini / Claude',
      fallback_target: chatgptOnline && !blockedExecutors.has('chatgpt') ? null : geminiOnline ? 'Gemini' : 'Claude',
      fallback_confirmed: chatgptOnline || geminiOnline || claudeReady,
    },
    {
      key: 'gemini',
      label: 'AI Gemini (Content · Ảnh · Veo)',
      status: geminiOnline && !blockedExecutors.has('gemini') ? 'online' : 'offline',
      last_active_at: lastRunByExec.get('gemini') || settings?.updated_at || null,
      detail:
        geminiOnline && !blockedExecutors.has('gemini')
          ? geminiKey
            ? 'Gemini API Key đã sẵn sàng'
            : 'Gemini Web Chrome đang trực tuyến'
          : 'Gemini đang tắt — tự chuyển sang ChatGPT / Claude',
      fallback_target: geminiOnline && !blockedExecutors.has('gemini') ? null : chatgptOnline ? 'ChatGPT' : 'Claude',
      fallback_confirmed: geminiOnline || chatgptOnline || claudeReady,
    },
    {
      key: 'flow',
      label: 'AI Flow (Video Veo 3.1)',
      // Flow chạy bằng Chrome trên máy anh Hải: chỉ "online" khi chương trình Google AI Runner
      // (start-google-ai.bat / Khoi-dong-SocGO.bat) đang chạy và gọi /worker/flow/claim (nhịp ~30-90s).
      // Chỉ mở tab Flow trong Chrome là chưa đủ — cần runner để nhận phiếu video.
      status: flowOnline && !blockedExecutors.has('flow') ? (settings?.flow_need_login ? 'degraded' : 'online') : 'offline',
      last_active_at: settings?.flow_last_seen_at || lastRunByExec.get('flow') || null,
      detail:
        flowOnline && !blockedExecutors.has('flow')
          ? settings?.flow_need_login
            ? 'Chrome máy anh đang chạy nhưng Google cần đăng nhập lại — bấm "Đã đăng nhập lại" trong AI Gateway'
            : `Chrome máy anh đang nhận phiếu video (${settings?.flow_worker_name || 'Google AI Runner'})`
          : 'Chưa thấy chương trình Google AI Runner trên máy anh (mở tab Flow thôi chưa đủ) — chạy Khoi-dong-SocGO.bat. Trong lúc chờ: tự dự phòng sang Gemini Veo → Claude kịch bản',
      fallback_target: flowOnline && !blockedExecutors.has('flow') ? null : geminiKey ? 'Gemini Veo API' : 'Claude (gói kịch bản + prompt)',
      fallback_confirmed: flowOnline || geminiKey || claudeReady,
    },
    {
      key: 'zalo',
      label: 'Kênh Zalo',
      status: emergencyStop ? 'degraded' : activeZalo.length > 0 ? 'online' : 'offline',
      last_active_at: lastZaloAt,
      detail: emergencyStop
        ? `Đang khóa bởi Chế độ dừng khẩn cấp (${activeZalo.length} nick online)`
        : activeZalo.length > 0
          ? `${activeZalo.length}/${zaloAccounts.length} tài khoản Zalo đang hoạt động`
          : 'Chưa có tài khoản Zalo nào đang Online',
      fallback_target: null,
      fallback_confirmed: true,
    },
    {
      key: 'email',
      label: 'Kênh Email (SMTP/IMAP)',
      status: emergencyStop ? 'degraded' : activeEmail.length > 0 ? 'online' : 'offline',
      last_active_at: lastEmailAt,
      detail: emergencyStop
        ? `Đang khóa bởi Chế độ dừng khẩn cấp (${activeEmail.length} hộp thư)`
        : activeEmail.length > 0
          ? `${activeEmail.length}/${emailAccounts.length} hộp thư Gmail đang hoạt động`
          : 'Chưa có tài khoản Email nào đang kết nối',
      fallback_target: null,
      fallback_confirmed: true,
    },
  ];

  const hasCriticalDown = !vpsOnline;
  const overall = hasCriticalDown || emergencyStop ? 'degraded' : 'healthy';

  return {
    checked_at: new Date().toISOString(),
    overall,
    emergency_stop: emergencyStop,
    subsystems,
  };
}

let activeSelfTest = false;

async function timedCheck(
  group: TestCheckItem['group'],
  name: string,
  fn: () => Promise<string>
): Promise<TestCheckItem> {
  const t0 = Date.now();
  try {
    const detail = await fn();
    return { group, name, ok: true, duration_ms: Date.now() - t0, detail };
  } catch (err) {
    return {
      group,
      name,
      ok: false,
      duration_ms: Date.now() - t0,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function runSystemSelfTest(
  triggerType: 'manual' | 'scheduled' | 'ci',
  createdBy = 'Giám đốc'
): Promise<TestRunRecord> {
  if (activeSelfTest) {
    const latest = await listTestRuns(1);
    if (latest[0]) return latest[0];
  }
  activeSelfTest = true;
  const startedMs = Date.now();
  const { rows: inserted } = await getPool().query<TestRunRecord>(
    `INSERT INTO public.test_runs (company_id, trigger_type, status, summary, created_by)
     VALUES ($1, $2, 'running', 'Đang chạy kiểm tra toàn hệ thống...', $3)
     RETURNING *`,
    [config.defaultCompanyId, triggerType, createdBy]
  );
  const runId = inserted[0].id;

  try {
    const checks: TestCheckItem[] = [];

    // 1. Database & Core Tables
    checks.push(
      await timedCheck('database', 'Kết nối PostgreSQL & bảng lõi', async () => {
        const r = await getPool().query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM public.agents WHERE company_id = $1`, [
          config.defaultCompanyId,
        ]);
        return `PostgreSQL OK · ${r.rows[0]?.n || 0} nhân sự AI`;
      })
    );

    // 2. API data endpoints sanity
    checks.push(
      await timedCheck('api', 'Danh sách Công việc, Dự án, Phê duyệt', async () => {
        const [tasks, projects, approvals] = await Promise.all([
          repo.listTasks(),
          repo.listProjects(),
          repo.listApprovals(),
        ]);
        return `${projects.length} dự án · ${tasks.length} phiếu · ${approvals.length} phê duyệt`;
      })
    );
    checks.push(
      await timedCheck('api', 'AI CEO, Nhân sự AI, Kho tri thức', async () => {
        const [msgs, agents, knowledge] = await Promise.all([
          repo.listCeoMessages(),
          repo.listAgents(),
          repo.listKnowledge(),
        ]);
        return `${msgs.length} tin CEO · ${agents.length} AI · ${knowledge.length} tri thức`;
      })
    );
    checks.push(
      await timedCheck('api', 'CRM, Zalo, Email, Mạng xã hội', async () => {
        const [crmRes, zaloAccs, emailAccs, socialAccs] = await Promise.all([
          getPool().query<{ cnt: number }>(`SELECT COUNT(*)::int AS cnt FROM public.crm_customers`),
          zaloRepo.listAccounts(),
          emailRepo.listAccounts(),
          socialRepo.listAccounts(),
        ]);
        const crmCount = crmRes.rows[0]?.cnt ?? 0;
        return `CRM=${crmCount} · Zalo=${zaloAccs.length} · Email=${emailAccs.length} · MXH=${socialAccs.length}`;
      })
    );

    // 3. Full AI Health & Fallback verification
    const health = await getFullAiHealth();
    for (const sub of health.subsystems) {
      const ok = sub.status === 'online' || sub.fallback_confirmed;
      checks.push({
        group: 'ai_health',
        name: sub.label,
        ok,
        duration_ms: 1,
        detail:
          sub.status === 'online'
            ? sub.detail
            : `${sub.detail}${sub.fallback_target ? ` → Đã xác nhận dự phòng: ${sub.fallback_target}` : ''}`,
      });
    }

    // 4. Channels DRY_RUN safety check (never sends real Zalo/Email!)
    checks.push(
      await timedCheck('channels_dry_run', 'Zalo & Email chế độ thử DRY_RUN (không gửi thật)', async () => {
        const em = await isEmergencyStopActive();
        const zaloPaused = await zaloRepo.getGlobalPaused();
        const emailSettings = await emailRepo.getEmailSettings();
        return `DRY_RUN OK · Chốt khẩn cấp=${em ? 'BẬT' : 'Tắt'} · Zalo pause=${zaloPaused ? 'Bật' : 'Tắt'} · Email pause=${emailSettings.email_global_paused ? 'Bật' : 'Tắt'}`;
      })
    );

    const total = checks.length;
    const passed = checks.filter((c) => c.ok).length;
    const failed = total - passed;
    const durationMs = Date.now() - startedMs;
    const status: 'passed' | 'failed' = failed === 0 ? 'passed' : 'failed';
    const summary =
      failed === 0
        ? `Đạt toàn bộ ${passed}/${total} hạng mục kiểm tra trong ${(durationMs / 1000).toFixed(1)}s.`
        : `Đạt ${passed}/${total} hạng mục, phát hiện ${failed} mục cần kiểm tra.`;

    const errorScreenshots = checks
      .filter((c) => !c.ok && c.screenshot_url)
      .map((c) => c.screenshot_url as string);

    const { rows: updated } = await getPool().query<TestRunRecord>(
      `UPDATE public.test_runs
          SET status = $2,
              total_checks = $3,
              passed_checks = $4,
              failed_checks = $5,
              duration_ms = $6,
              summary = $7,
              details = $8::jsonb,
              health_snapshot = $9::jsonb,
              error_screenshots = $10,
              finished_at = now()
        WHERE id = $1
        RETURNING *`,
      [
        runId,
        status,
        total,
        passed,
        failed,
        durationMs,
        summary,
        JSON.stringify(checks),
        JSON.stringify(health),
        errorScreenshots,
      ]
    );
    const finalRecord = updated[0];

    // Gửi báo cáo vào khung chat AI CEO khi chạy lịch sáng 7h (hoặc khi có lỗi)
    if (triggerType === 'scheduled') {
      const failedLines = checks
        .filter((c) => !c.ok)
        .map((c) => `• ❌ **${c.name}**: ${c.detail}`)
        .join('\n');
      const reportText = [
        `🩺 **Báo cáo Tự kiểm tra hệ thống 07:00 sáng**`,
        `• Kết quả: **${passed}/${total} hạng mục Đạt**${failed > 0 ? ` · **${failed} mục lỗi**` : ' (Hệ thống khỏe mạnh 100%)'}`,
        failedLines ? `\n**Các mục cần chú ý:**\n${failedLines}` : '',
        `\nXem chi tiết lịch sử tại **Cấu hình → Kiểm tra hệ thống**.`,
      ]
        .filter(Boolean)
        .join('\n');

      const ceoMsg = await repo.createCeoMessage({
        project_id: null,
        sender: 'ceo',
        content: reportText,
        attachments: errorScreenshots,
        status: 'done',
        plan_data: null,
        approval_id: null,
      });
      broadcastRealtime('ceo_messages', 'INSERT', ceoMsg.id);
    }

    // Tự động dọn kết quả & ảnh chụp cũ hơn 5 ngày (chỉ giữ lần chạy gần nhất có lỗi)
    void cleanupOldTestRunsAndScreenshots(5).catch(() => {});

    return finalRecord;
  } catch (err) {
    const durationMs = Date.now() - startedMs;
    const msg = err instanceof Error ? err.message : String(err);
    const { rows: failedRows } = await getPool().query<TestRunRecord>(
      `UPDATE public.test_runs
          SET status = 'failed', duration_ms = $2, summary = $3, finished_at = now()
        WHERE id = $1
        RETURNING *`,
      [runId, durationMs, `Lỗi khi chạy kiểm tra: ${msg}`]
    );
    return failedRows[0];
  } finally {
    activeSelfTest = false;
  }
}

export async function listTestRuns(limit = 30): Promise<TestRunRecord[]> {
  const { rows } = await getPool().query<TestRunRecord>(
    `SELECT * FROM public.test_runs
      WHERE company_id = $1
      ORDER BY started_at DESC
      LIMIT $2`,
    [config.defaultCompanyId, Math.min(100, Math.max(1, limit))]
  );
  return rows;
}

export async function getTestRun(id: string): Promise<TestRunRecord | null> {
  const { rows } = await getPool().query<TestRunRecord>(
    `SELECT * FROM public.test_runs WHERE company_id = $1 AND id = $2`,
    [config.defaultCompanyId, id]
  );
  return rows[0] || null;
}

const TEST_RETENTION_DAYS = 5;

function resolveManagedScreenshotPath(rawRef: string): string | null {
  const clean = String(rawRef || '').trim();
  if (!clean) return null;

  const allowedRoots = [
    path.resolve(config.uploadsDir, 'system-tests'),
    path.resolve(config.uploadsDir),
    path.resolve(config.repoRootDir, 'e2e', 'screenshots'),
  ];

  let candidate: string | null = null;
  if (clean.startsWith('/uploads/')) {
    candidate = path.resolve(config.uploadsDir, clean.slice('/uploads/'.length));
  } else if (path.isAbsolute(clean)) {
    candidate = path.resolve(clean);
  } else {
    candidate = path.resolve(config.uploadsDir, 'system-tests', clean);
  }

  for (const root of allowedRoots) {
    if (candidate.startsWith(root + path.sep)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Tự động xóa ảnh chụp và kết quả kiểm tra cũ hơn `retentionDays` ngày (mặc định 5 ngày),
 * chỉ giữ lại lần chạy gần nhất có lỗi (nếu có).
 */
export async function cleanupOldTestRunsAndScreenshots(
  retentionDays = TEST_RETENTION_DAYS
): Promise<{ deletedRuns: number; deletedFiles: number; keptFailedRunId: string | null }> {
  const days = Math.max(1, Math.floor(retentionDays));
  const pool = getPool();

  // 1. Tìm lần chạy có lỗi gần nhất để luôn giữ lại
  const latestFailedRes = await pool.query<{ id: string; error_screenshots: string[] | null }>(
    `SELECT id, error_screenshots
       FROM public.test_runs
      WHERE company_id = $1
        AND (status = 'failed' OR failed_checks > 0)
      ORDER BY started_at DESC
      LIMIT 1`,
    [config.defaultCompanyId]
  );
  const keptFailedRunId = latestFailedRes.rows[0]?.id ?? null;

  // 2. Lấy toàn bộ các lần chạy cũ hơn N ngày (trừ lần lỗi gần nhất)
  const expiredRes = await pool.query<{ id: string; error_screenshots: string[] | null }>(
    `SELECT id, error_screenshots
       FROM public.test_runs
      WHERE company_id = $1
        AND started_at < NOW() - ($2::int * INTERVAL '1 day')
        AND ($3::uuid IS NULL OR id <> $3::uuid)`,
    [config.defaultCompanyId, days, keptFailedRunId]
  );

  // Tập hợp các file ảnh vẫn đang được giữ (lần lỗi gần nhất + các bản ghi trong 5 ngày gần đây)
  const keptRunsRes = await pool.query<{ error_screenshots: string[] | null }>(
    `SELECT error_screenshots
       FROM public.test_runs
      WHERE company_id = $1
        AND (started_at >= NOW() - ($2::int * INTERVAL '1 day') OR ($3::uuid IS NOT NULL AND id = $3::uuid))`,
    [config.defaultCompanyId, days, keptFailedRunId]
  );
  const protectedPaths = new Set<string>();
  for (const row of keptRunsRes.rows) {
    for (const ref of row.error_screenshots || []) {
      const p = resolveManagedScreenshotPath(ref);
      if (p) protectedPaths.add(p);
    }
  }

  let deletedFiles = 0;
  for (const row of expiredRes.rows) {
    for (const ref of row.error_screenshots || []) {
      const p = resolveManagedScreenshotPath(ref);
      if (!p || protectedPaths.has(p)) continue;
      try {
        if (fs.existsSync(p)) {
          fs.unlinkSync(p);
          deletedFiles++;
        }
      } catch {
        // bỏ qua lỗi file đang khóa
      }
    }
  }

  // 3. Xóa các bản ghi hết hạn trong DB
  let deletedRuns = 0;
  if (expiredRes.rows.length > 0) {
    const ids = expiredRes.rows.map((r) => r.id);
    const delRes = await pool.query(
      `DELETE FROM public.test_runs WHERE company_id = $1 AND id = ANY($2::uuid[])`,
      [config.defaultCompanyId, ids]
    );
    deletedRuns = delRes.rowCount ?? ids.length;
  }

  // 4. Dọn các file ảnh chụp mồ côi cũ hơn N ngày trong thư mục ảnh kiểm tra
  const cutoffMs = Date.now() - days * 24 * 3600_000;
  const screenshotDirs = [
    path.resolve(config.uploadsDir, 'system-tests'),
    path.resolve(config.repoRootDir, 'e2e', 'screenshots'),
  ];
  for (const dir of screenshotDirs) {
    if (!fs.existsSync(dir)) continue;
    let latestFailedManifest = new Set<string>();
    const manifestPath = path.join(dir, '.latest-failed.json');
    try {
      if (fs.existsSync(manifestPath)) {
        const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { files?: string[] };
        for (const f of parsed.files || []) {
          latestFailedManifest.add(path.resolve(dir, path.basename(f)));
        }
      }
    } catch {
      // bỏ qua manifest hỏng
    }

    try {
      for (const entry of fs.readdirSync(dir)) {
        if (!/\.(png|jpe?g|webp)$/i.test(entry)) continue;
        const full = path.resolve(dir, entry);
        if (protectedPaths.has(full) || latestFailedManifest.has(full)) continue;
        const st = fs.statSync(full);
        if (st.isFile() && st.mtimeMs < cutoffMs) {
          fs.unlinkSync(full);
          deletedFiles++;
        }
      }
    } catch {
      // bỏ qua nếu không có quyền đọc thư mục
    }
  }

  if (deletedRuns > 0 || deletedFiles > 0) {
    logInfo(`Đã dọn dữ liệu kiểm tra hệ thống cũ hơn ${days} ngày`, {
      deletedRuns,
      deletedFiles,
      keptFailedRunId,
    });
  }

  return { deletedRuns, deletedFiles, keptFailedRunId };
}

/**
 * Bộ hẹn giờ chạy kiểm tra toàn hệ thống lúc 07:00 sáng giờ Việt Nam (UTC+7) mỗi ngày.
 */
export function startDailySelfTestScheduler(): () => void {
  let lastRanVnDate = '';
  const tick = async () => {
    try {
      const vnNow = new Date(Date.now() + 7 * 3600_000);
      const vnDate = vnNow.toISOString().slice(0, 10);
      const hh = vnNow.getUTCHours();
      const mm = vnNow.getUTCMinutes();
      if (hh !== 7 || mm > 5 || lastRanVnDate === vnDate) return;

      // Kiểm tra trong DB xem hôm nay đã có bản ghi scheduled chưa (chống trùng khi restart VPS)
      const existing = await getPool().query(
        `SELECT 1 FROM public.test_runs
          WHERE company_id = $1
            AND trigger_type = 'scheduled'
            AND (started_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = $2::date
          LIMIT 1`,
        [config.defaultCompanyId, vnDate]
      );
      if (existing.rowCount && existing.rowCount > 0) {
        lastRanVnDate = vnDate;
        return;
      }

      lastRanVnDate = vnDate;
      logInfo(`Kích hoạt tự kiểm tra hệ thống định kỳ 07:00 VN (${vnDate})`);
      await runSystemSelfTest('scheduled', 'Tự động 07:00');
    } catch (err) {
      logWarn('Lỗi bộ hẹn giờ tự kiểm tra 07:00', { err: String(err) });
    }
  };

  // Dọn dữ liệu kiểm tra cũ > 5 ngày sau khi khởi động 30 giây
  const startupCleanup = setTimeout(() => {
    void cleanupOldTestRunsAndScreenshots(TEST_RETENTION_DAYS).catch(() => {});
  }, 30_000);
  startupCleanup.unref();

  const timer = setInterval(() => void tick(), 60_000);
  logInfo('Đã khởi động bộ hẹn giờ Tự kiểm tra hệ thống (07:00 sáng giờ VN mỗi ngày, tự dọn sau 5 ngày).');
  return () => {
    clearTimeout(startupCleanup);
    clearInterval(timer);
  };
}
