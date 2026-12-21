import type { PoolClient } from 'pg';
import { config } from '../config.js';
import { getPool } from '../db/pgClient.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { broadcastRealtime } from '../utils/realtime.js';

export type EmergencyItemKind =
  | 'zalo_campaign'
  | 'email_campaign'
  | 'social_post'
  | 'browser_job'
  | 'recurring_task';

export interface EmergencyPausedItem {
  id: string;
  kind: EmergencyItemKind;
  title: string;
  detail: string;
  prev_status: string;
  paused_at: string;
}

export interface EmergencyLogRecord {
  id: string;
  action: 'stop' | 'resume';
  actor: string;
  reason: string;
  affected_items: EmergencyPausedItem[];
  created_at: string;
}

export interface EmergencyStatus {
  active: boolean;
  stopped_by: string;
  stopped_at: string | null;
  reason: string;
  paused_items: EmergencyPausedItem[];
  recent_logs: EmergencyLogRecord[];
}

export type EmergencyStopState = 'active' | 'inactive' | 'unverified';

// Fast in-memory guard cache (2s TTL), invalidated immediately on stop/resume
let cachedFlag: { value: boolean; expiresAt: number } | null = null;

export function invalidateEmergencyCache(knownValue?: boolean): void {
  if (typeof knownValue === 'boolean') {
    cachedFlag = { value: knownValue, expiresAt: Date.now() + 2000 };
  } else {
    cachedFlag = null;
  }
}

/**
 * Step 06/48: Đọc trạng thái dừng khẩn cấp với 3 trạng thái rõ ràng:
 * - 'active': đang bật dừng khẩn cấp
 * - 'inactive': đã xác minh từ DB là đang tắt
 * - 'unverified': lỗi đọc DB/kết nối -> mọi tác động ngoài phải CHẶN (fail-closed)
 */
export async function readEmergencyStopState(): Promise<{
  state: EmergencyStopState;
  error?: string;
}> {
  if (cachedFlag && Date.now() < cachedFlag.expiresAt) {
    return { state: cachedFlag.value ? 'active' : 'inactive' };
  }
  try {
    const { rows } = await getPool().query<{ emergency_stop: boolean | null }>(
      `SELECT emergency_stop
         FROM public.company_settings
        WHERE company_id = $1
        LIMIT 1`,
      [config.defaultCompanyId]
    );
    // Step 06/48: Only return 'inactive' when a settings row EXISTS and confirms emergency_stop === false.
    // Missing row or non-boolean value -> 'unverified' (fail-closed, never cached as inactive!).
    if (!rows || rows.length === 0 || typeof rows[0]?.emergency_stop !== 'boolean') {
      return {
        state: 'unverified',
        error: 'Không tìm thấy bản ghi company_settings hợp lệ để xác minh trạng thái dừng khẩn cấp.',
      };
    }
    const val = rows[0].emergency_stop;
    cachedFlag = { value: val, expiresAt: Date.now() + 2000 };
    return { state: val ? 'active' : 'inactive' };
  } catch (err) {
    return {
      state: 'unverified',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Step 08.3/48 (G05): Reads LIVE Emergency Stop directly on an existing `PoolClient` inside a transaction,
 * avoiding nested `getPool().query()` calls that deadlock single-connection pools (`max=1`) and bypassing
 * the 2s memory cache for transaction-time truth!
 */
export async function readEmergencyStopStateWithClient(client: PoolClient): Promise<{
  state: EmergencyStopState;
  error?: string;
}> {
  try {
    const { rows } = await client.query<{ emergency_stop: boolean | null }>(
      `SELECT emergency_stop
         FROM public.company_settings
        WHERE company_id = $1
        LIMIT 1`,
      [config.defaultCompanyId],
    );
    if (!rows || rows.length === 0 || typeof rows[0]?.emergency_stop !== 'boolean') {
      return {
        state: 'unverified',
        error: 'Không tìm thấy bản ghi company_settings hợp lệ để xác minh trạng thái dừng khẩn cấp.',
      };
    }
    const val = rows[0].emergency_stop;
    cachedFlag = { value: val, expiresAt: Date.now() + 2000 };
    return { state: val ? 'active' : 'inactive' };
  } catch (err) {
    return {
      state: 'unverified',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Chốt chặn cuối cùng cho mọi bộ hẹn giờ, hàng đợi gửi (Zalo, Email, Social, Browser, Recurring, Worker).
 * Fail-closed: nếu không xác minh được trạng thái dừng từ DB -> coi như đang dừng (true).
 */
export async function isEmergencyStopActive(): Promise<boolean> {
  const res = await readEmergencyStopState();
  return res.state !== 'inactive';
}

export async function getEmergencyStatus(): Promise<EmergencyStatus> {
  const [settingsRes, logsRes] = await Promise.all([
    getPool().query<{
      emergency_stop: boolean;
      emergency_stopped_by: string;
      emergency_stopped_at: string | null;
      emergency_reason: string;
      emergency_paused_items: EmergencyPausedItem[];
    }>(
      `SELECT COALESCE(emergency_stop, false) AS emergency_stop,
              COALESCE(emergency_stopped_by, '') AS emergency_stopped_by,
              emergency_stopped_at,
              COALESCE(emergency_reason, '') AS emergency_reason,
              COALESCE(emergency_paused_items, '[]'::jsonb) AS emergency_paused_items
         FROM public.company_settings
        WHERE company_id = $1
        LIMIT 1`,
      [config.defaultCompanyId]
    ),
    getPool()
      .query<EmergencyLogRecord>(
        `SELECT id, action, actor, reason, affected_items, created_at
           FROM public.emergency_logs
          WHERE company_id = $1
          ORDER BY created_at DESC
          LIMIT 10`,
        [config.defaultCompanyId]
      )
      .catch(() => ({ rows: [] as EmergencyLogRecord[] })),
  ]);

  const row = settingsRes.rows[0];
  const active = Boolean(row?.emergency_stop);
  invalidateEmergencyCache(active);

  return {
    active,
    stopped_by: row?.emergency_stopped_by || '',
    stopped_at: row?.emergency_stopped_at || null,
    reason: row?.emergency_reason || '',
    paused_items: Array.isArray(row?.emergency_paused_items) ? row.emergency_paused_items : [],
    recent_logs: logsRes.rows,
  };
}

/**
 * Bật Chế độ khẩn cấp: đặt cờ ngay lập tức và tạm dừng mọi chiến dịch / lịch đăng / việc định kỳ.
 */
export async function triggerEmergencyStop(actor: string, reason: string): Promise<EmergencyStatus> {
  const companyId = config.defaultCompanyId;
  const nowIso = new Date().toISOString();
  const cleanActor = (actor || 'Giám đốc').trim().slice(0, 80);
  const cleanReason = (reason || 'Kích hoạt dừng khẩn cấp').trim().slice(0, 300);

  // 1. Set memory & DB flag FIRST so no scheduler sends another message
  invalidateEmergencyCache(true);
  await getPool().query(
    `UPDATE public.company_settings
        SET emergency_stop = true,
            emergency_stopped_by = $2,
            emergency_stopped_at = now(),
            emergency_reason = $3,
            updated_at = now()
      WHERE company_id = $1`,
    [companyId, cleanActor, cleanReason]
  );

  const paused: EmergencyPausedItem[] = [];

  // 2. Tạm dừng chiến dịch Zalo đang chạy
  try {
    const r = await getPool().query<{ id: string; code: string; title: string }>(
      `UPDATE public.zalo_campaigns
          SET status = 'paused', updated_at = now()
        WHERE company_id = $1 AND status = 'running'
        RETURNING id, code, title`,
      [companyId]
    );
    for (const row of r.rows) {
      paused.push({
        id: row.id,
        kind: 'zalo_campaign',
        title: `${row.code ? `[${row.code}] ` : ''}${row.title}`,
        detail: 'Chiến dịch Zalo',
        prev_status: 'running',
        paused_at: nowIso,
      });
    }
  } catch (err) {
    logWarn('Emergency stop: lỗi tạm dừng zalo_campaigns', { err: String(err) });
  }

  // 3. Tạm dừng chiến dịch Email đang chạy
  try {
    const r = await getPool().query<{ id: string; code: string; title: string }>(
      `UPDATE public.email_campaigns
          SET status = 'paused', updated_at = now()
        WHERE company_id = $1 AND status = 'running'
        RETURNING id, code, title`,
      [companyId]
    );
    for (const row of r.rows) {
      paused.push({
        id: row.id,
        kind: 'email_campaign',
        title: `${row.code ? `[${row.code}] ` : ''}${row.title}`,
        detail: 'Chiến dịch Email',
        prev_status: 'running',
        paused_at: nowIso,
      });
    }
  } catch (err) {
    logWarn('Emergency stop: lỗi tạm dừng email_campaigns', { err: String(err) });
  }

  // 4. Tạm dừng bài đăng Mạng xã hội đang lên lịch (Fanpage / TikTok / YouTube)
  try {
    const r = await getPool().query<{ id: string; code: string; platform: string; title: string }>(
      `UPDATE public.social_posts
          SET status = 'draft', updated_at = now()
        WHERE company_id = $1 AND status = 'scheduled'
        RETURNING id, code, platform, title`,
      [companyId]
    );
    for (const row of r.rows) {
      paused.push({
        id: row.id,
        kind: 'social_post',
        title: `${row.code ? `[${row.code}] ` : ''}${row.title}`,
        detail: `Lịch đăng ${row.platform.toUpperCase()}`,
        prev_status: 'scheduled',
        paused_at: nowIso,
      });
    }
  } catch (err) {
    logWarn('Emergency stop: lỗi tạm dừng social_posts', { err: String(err) });
  }

  // 5. Tạm dừng hàng đợi đăng nhóm Facebook qua trình duyệt
  try {
    const r = await getPool().query<{ id: string; target_name: string }>(
      `UPDATE public.social_browser_jobs
          SET status = 'paused', updated_at = now()
        WHERE company_id = $1 AND status = 'queued'
        RETURNING id, target_name`,
      [companyId]
    );
    for (const row of r.rows) {
      paused.push({
        id: row.id,
        kind: 'browser_job',
        title: row.target_name || 'Đăng nhóm Facebook qua trình duyệt',
        detail: 'Đăng Facebook (trình duyệt)',
        prev_status: 'queued',
        paused_at: nowIso,
      });
    }
  } catch (err) {
    logWarn('Emergency stop: lỗi tạm dừng social_browser_jobs', { err: String(err) });
  }

  // 6. Tạm tắt các Việc định kỳ đang bật
  try {
    const r = await getPool().query<{ id: string; title: string; run_time: string }>(
      `UPDATE public.recurring_tasks
          SET enabled = false, updated_at = now()
        WHERE company_id = $1 AND enabled = true
        RETURNING id, title, run_time`,
      [companyId]
    );
    for (const row of r.rows) {
      paused.push({
        id: row.id,
        kind: 'recurring_task',
        title: row.title,
        detail: `Việc định kỳ (${row.run_time})`,
        prev_status: 'enabled',
        paused_at: nowIso,
      });
    }
  } catch (err) {
    logWarn('Emergency stop: lỗi tạm dừng recurring_tasks', { err: String(err) });
  }

  // Merge with any previously paused items still waiting to be resumed
  const prevStatus = await getEmergencyStatus();
  const existingMap = new Map(prevStatus.paused_items.map((x) => [`${x.kind}:${x.id}`, x]));
  for (const item of paused) {
    existingMap.set(`${item.kind}:${item.id}`, item);
  }
  const mergedPaused = Array.from(existingMap.values());

  await getPool().query(
    `UPDATE public.company_settings
        SET emergency_paused_items = $2::jsonb,
            updated_at = now()
      WHERE company_id = $1`,
    [companyId, JSON.stringify(mergedPaused)]
  );

  await getPool().query(
    `INSERT INTO public.emergency_logs (company_id, action, actor, reason, affected_items)
     VALUES ($1, 'stop', $2, $3, $4::jsonb)`,
    [companyId, cleanActor, cleanReason, JSON.stringify(paused)]
  );

  logInfo(`EMERGENCY STOP kích hoạt bởi ${cleanActor}: đã dừng ${paused.length} mục`, { reason: cleanReason });
  broadcastRealtime('settings', 'UPDATE', companyId);
  broadcastRealtime('zalo_campaigns', 'UPDATE', companyId);
  broadcastRealtime('email_campaigns', 'UPDATE', companyId);
  broadcastRealtime('social_posts', 'UPDATE', companyId);

  return getEmergencyStatus();
}

/**
 * Tắt Chế độ khẩn cấp. KHÔNG tự chạy lại hết — chỉ chạy lại các mục trong `ids` (hoặc tất cả nếu `resumeAll=true`).
 */
export async function resumeEmergencyStop(
  actor: string,
  options: { ids?: string[]; resumeAll?: boolean; dismissAll?: boolean } = {}
): Promise<{ status: EmergencyStatus; resumed: EmergencyPausedItem[] }> {
  const companyId = config.defaultCompanyId;
  const cleanActor = (actor || 'Giám đốc').trim().slice(0, 80);
  const current = await getEmergencyStatus();

  // Turn off emergency flag
  invalidateEmergencyCache(false);
  await getPool().query(
    `UPDATE public.company_settings
        SET emergency_stop = false,
            updated_at = now()
      WHERE company_id = $1`,
    [companyId]
  );

  const idSet = new Set(options.ids || []);
  const toResume = options.resumeAll
    ? current.paused_items
    : current.paused_items.filter((item) => idSet.has(item.id));
  const remaining = current.paused_items.filter(
    (item) => !toResume.some((r) => r.id === item.id && r.kind === item.kind)
  );

  const actuallyResumed: EmergencyPausedItem[] = [];
  for (const item of toResume) {
    try {
      if (item.kind === 'zalo_campaign') {
        await getPool().query(
          `UPDATE public.zalo_campaigns SET status = 'running', updated_at = now() WHERE company_id = $1 AND id = $2 AND status = 'paused'`,
          [companyId, item.id]
        );
      } else if (item.kind === 'email_campaign') {
        await getPool().query(
          `UPDATE public.email_campaigns SET status = 'running', updated_at = now() WHERE company_id = $1 AND id = $2 AND status = 'paused'`,
          [companyId, item.id]
        );
      } else if (item.kind === 'social_post') {
        await getPool().query(
          `UPDATE public.social_posts SET status = 'scheduled', updated_at = now() WHERE company_id = $1 AND id = $2 AND status = 'draft'`,
          [companyId, item.id]
        );
      } else if (item.kind === 'browser_job') {
        await getPool().query(
          `UPDATE public.social_browser_jobs SET status = 'queued', updated_at = now() WHERE company_id = $1 AND id = $2 AND status = 'paused'`,
          [companyId, item.id]
        );
      } else if (item.kind === 'recurring_task') {
        await getPool().query(
          `UPDATE public.recurring_tasks SET enabled = true, updated_at = now() WHERE company_id = $1 AND id = $2`,
          [companyId, item.id]
        );
      }
      actuallyResumed.push(item);
    } catch (err) {
      logWarn(`Emergency resume lỗi với ${item.kind}:${item.id}`, { err: String(err) });
    }
  }

  const finalRemaining = options.dismissAll ? [] : remaining;
  await getPool().query(
    `UPDATE public.company_settings
        SET emergency_paused_items = $2::jsonb,
            updated_at = now()
      WHERE company_id = $1`,
    [companyId, JSON.stringify(finalRemaining)]
  );

  await getPool().query(
    `INSERT INTO public.emergency_logs (company_id, action, actor, reason, affected_items)
     VALUES ($1, 'resume', $2, $3, $4::jsonb)`,
    [
      companyId,
      cleanActor,
      options.dismissAll
        ? `Bỏ qua ${current.paused_items.length} mục đã tạm dừng (không chạy lại)`
        : actuallyResumed.length > 0
        ? `Chạy lại ${actuallyResumed.length} mục đã chọn`
        : 'Tắt chế độ dừng khẩn cấp (chưa tự chạy lại chiến dịch)',
      JSON.stringify(actuallyResumed),
    ]
  );

  logInfo(`EMERGENCY RESUME bởi ${cleanActor}: chạy lại ${actuallyResumed.length} mục`);
  broadcastRealtime('settings', 'UPDATE', companyId);
  broadcastRealtime('zalo_campaigns', 'UPDATE', companyId);
  broadcastRealtime('email_campaigns', 'UPDATE', companyId);
  broadcastRealtime('social_posts', 'UPDATE', companyId);

  return { status: await getEmergencyStatus(), resumed: actuallyResumed };
}
