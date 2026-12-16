/**
 * SOCGO AI CEO 2.0 — Step 05/48: Shared Execution Environment Contract (Worker Mirror)
 * Kept 100% in parity with backend/src/sandbox/envPolicy.ts (verified by automated parity test).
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

export function assertWorkerEnvironmentSafe(
  envMap: Record<string, string | undefined> = process.env,
): EnvironmentPolicy {
  const policy = resolveEnvironmentPolicy(envMap);
  if (policy.configErrors.length > 0) {
    throw new Error(
      `[SOCGO_ENV_GUARD] Dừng Worker do lỗi cấu hình môi trường:\n- ${policy.configErrors.join('\n- ')}`,
    );
  }
  return policy;
}
