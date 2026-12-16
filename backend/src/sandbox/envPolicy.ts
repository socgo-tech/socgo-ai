/**
 * SOCGO AI CEO 2.0 — Step 05/48: Shared Execution Environment Contract
 *
 * Rules:
 * - Uses SOCGO_ENV ∈ { 'sandbox', 'staging', 'production' }.
 * - NEVER uses NODE_ENV=production as permission to perform real side effects.
 * - DRY_RUN=1 / DRY_RUN=true / NODE_ENV=test ALWAYS forbid real side effects (strictest wins).
 * - Missing/invalid SOCGO_ENV resolves to 'unknown' (locked, startup blocked before migrations/schedulers).
 * - Identical logic is mirrored in worker/src/sandbox/envPolicy.ts and verified by parity tests.
 */

export type SocgoEnv = 'sandbox' | 'staging' | 'production' | 'unknown';

export interface EnvironmentPolicy {
  env: SocgoEnv;
  rawSocgoEnv: string;
  isDryRun: boolean;
  isTest: boolean;
  isSandbox: boolean;
  isStaging: boolean;
  isProduction: boolean;
  isLocked: boolean;
  allowRealSideEffects: boolean;
  allowSimulatedAdapters: boolean;
  stagingAllowlist: string[];
  stagingDailyLimit: number;
  bannerText: string;
  configErrors: string[];
}

const VALID_ENVS = new Set<SocgoEnv>(['sandbox', 'staging', 'production']);

function isTruthyFlag(val: string | undefined): boolean {
  const s = String(val || '').trim().toLowerCase();
  return s === '1' || s === 'true' || s === 'yes';
}

export function resolveEnvironmentPolicy(
  envMap: Record<string, string | undefined> = process.env,
  opts?: { requireDatabaseUrl?: boolean; requireUploadsDir?: boolean; uploadsDir?: string },
): EnvironmentPolicy {
  const rawSocgoEnv = String(envMap.SOCGO_ENV || '').trim().toLowerCase();
  const isDryRun = isTruthyFlag(envMap.DRY_RUN);
  const isTest = String(envMap.NODE_ENV || '').trim().toLowerCase() === 'test';

  const configErrors: string[] = [];
  let env: SocgoEnv = 'unknown';

  if (!rawSocgoEnv) {
    configErrors.push('Thiếu biến môi trường bắt buộc SOCGO_ENV (chỉ chấp nhận: sandbox | staging | production).');
  } else if (VALID_ENVS.has(rawSocgoEnv as SocgoEnv)) {
    env = rawSocgoEnv as SocgoEnv;
  } else {
    configErrors.push(
      `Giá trị SOCGO_ENV không hợp lệ ("${rawSocgoEnv}"). Chỉ chấp nhận: sandbox | staging | production.`,
    );
  }

  if (opts?.requireDatabaseUrl && !String(envMap.DATABASE_URL || '').trim()) {
    configErrors.push('Thiếu biến môi trường DATABASE_URL (chưa xác định cơ sở dữ liệu).');
  }
  if (opts?.requireUploadsDir && !String(opts.uploadsDir || envMap.UPLOADS_DIR || '').trim()) {
    configErrors.push('Thiếu cấu hình thư mục lưu trữ tệp (uploadsDir / UPLOADS_DIR).');
  }

  const stagingAllowlist = String(envMap.SOCGO_STAGING_ALLOWLIST || '')
    .split(/[,;\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const stagingDailyLimit = Math.max(
    1,
    Number(envMap.SOCGO_STAGING_DAILY_LIMIT || 10) || 10,
  );

  // Strictest-wins rule: NEVER trust NODE_ENV=production; DRY_RUN / test / sandbox / staging / unknown all block real side effects
  const isSandbox = env === 'sandbox';
  const isStaging = env === 'staging';
  const isProduction = env === 'production';
  const isLocked = env === 'unknown' || configErrors.length > 0;

  const allowRealSideEffects =
    isProduction && !isDryRun && !isTest && !isLocked;

  const allowSimulatedAdapters =
    !isLocked && (isSandbox || isStaging || isDryRun || isTest);

  let bannerText = '';
  if (isLocked) {
    bannerText = 'KHÓA AN TOÀN — Môi trường chưa xác định (chặn mọi tác động ra ngoài)';
  } else if (isSandbox) {
    bannerText = 'MÔ PHỎNG — Không gửi hoặc đăng thật';
  } else if (isStaging) {
    bannerText = 'STAGING — Chỉ mô phỏng / đích thử trong danh sách cho phép';
  } else if (isDryRun) {
    bannerText = 'DRY-RUN — Chặn mọi gửi tin, đăng bài và gọi AI thật';
  }

  return {
    env,
    rawSocgoEnv,
    isDryRun,
    isTest,
    isSandbox,
    isStaging,
    isProduction,
    isLocked,
    allowRealSideEffects,
    allowSimulatedAdapters,
    stagingAllowlist,
    stagingDailyLimit,
    bannerText,
    configErrors,
  };
}

/**
 * Validate startup invariants BEFORE migrations, schedulers, or worker task claiming.
 * Throws a clear error listing ONLY missing/invalid field names (NEVER secret values).
 */
export function assertStartupEnvironmentSafe(
  envMap: Record<string, string | undefined> = process.env,
  opts?: { requireDatabaseUrl?: boolean; requireUploadsDir?: boolean; uploadsDir?: string },
): EnvironmentPolicy {
  const policy = resolveEnvironmentPolicy(envMap, opts);
  if (policy.configErrors.length > 0) {
    throw new Error(
      `[SOCGO_ENV_GUARD] Dừng khởi động trước migration/scheduler do lỗi cấu hình môi trường:\n- ${policy.configErrors.join('\n- ')}`,
    );
  }
  return policy;
}

/**
 * Verify Worker <-> Backend environment compatibility (S03).
 * Rejects legacy workers missing SOCGO_ENV or workers running in a different environment.
 */
export function verifyWorkerEnvironmentMatch(
  backendEnv: SocgoEnv,
  workerEnvHeader: string | undefined,
): { ok: boolean; code?: string; reason?: string } {
  if (backendEnv === 'unknown') {
    return {
      ok: false,
      code: 'BACKEND_ENV_UNKNOWN',
      reason: 'Backend chưa xác định SOCGO_ENV hợp lệ — từ chối giao việc cho Worker.',
    };
  }
  const normalizedWorker = String(workerEnvHeader || '').trim().toLowerCase();
  if (!normalizedWorker) {
    return {
      ok: false,
      code: 'WORKER_ENV_MISSING',
      reason:
        'Worker phiên bản cũ hoặc thiếu định danh môi trường (x-socgo-env) — từ chối nhận việc liên môi trường.',
    };
  }
  if (!VALID_ENVS.has(normalizedWorker as SocgoEnv)) {
    return {
      ok: false,
      code: 'WORKER_ENV_INVALID',
      reason: `Worker gửi SOCGO_ENV không hợp lệ ("${normalizedWorker}") — từ chối nhận việc.`,
    };
  }
  if (normalizedWorker !== backendEnv) {
    return {
      ok: false,
      code: 'WORKER_ENV_MISMATCH',
      reason: `Lệch môi trường: Backend="${backendEnv}" ≠ Worker="${normalizedWorker}" — từ chối truyền dữ liệu dự án.`,
    };
  }
  return { ok: true };
}

/**
 * Strip/detect any attempt by client (body, query, header, task field, localStorage)
 * to override server environment or unlock real side effects (S02).
 */
export function hasClientEnvOverrideAttempt(input: Record<string, unknown> | undefined): boolean {
  if (!input || typeof input !== 'object') return false;
  const forbiddenKeys = [
    'socgo_env',
    'allow_real',
    'allow_real_side_effects',
    'bypass_sandbox',
    'force_real',
    'disable_dry_run',
    'x-socgo-bypass',
  ];
  for (const key of Object.keys(input)) {
    if (forbiddenKeys.includes(key.toLowerCase())) {
      return true;
    }
  }
  return false;
}

/**
 * Read-only public environment descriptor returned to UI (ZERO secrets).
 */
export function getPublicEnvironmentIndicator(
  envMap: Record<string, string | undefined> = process.env,
) {
  const p = resolveEnvironmentPolicy(envMap);
  return {
    socgo_env: p.env,
    is_sandbox: p.isSandbox,
    is_staging: p.isStaging,
    is_locked: p.isLocked,
    is_dry_run: p.isDryRun,
    allow_real_side_effects: p.allowRealSideEffects,
    banner_text: p.bannerText,
  };
}
