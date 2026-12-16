/**
 * SOCGO AI CEO 2.0 — Step 05/48: Centralized Execution Decision Guard & Sandbox Audit Store
 *
 * Placed at every side-effect boundary. Guarantees:
 * - No real SDK/API/SMTP/IMAP/Zalo/Meta/AI/Browser call in sandbox, staging (Step 05), DRY_RUN, or test.
 * - Unknown routes or missing simulated adapters fail CLOSED (BLOCKED).
 * - Never falls back from simulated adapter to real adapter.
 * - Audit log records trace_id, env, task_id, run_id, channel, action, decision (SIMULATED|BLOCKED),
 *   reason, timestamp, fake_target_id — NEVER real recipients, raw prompts, or secrets.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  resolveEnvironmentPolicy,
  type EnvironmentPolicy,
  type SocgoEnv,
} from './envPolicy.js';

export type SideEffectChannel =
  | 'zalo'
  | 'email'
  | 'facebook'
  | 'tiktok'
  | 'youtube'
  | 'browser'
  | 'ai'
  | 'crm_sync'
  | 'url_fetch'
  | 'asr'
  | 'connection_test'
  | 'recurring'
  | 'unknown';

export type ExecutionDecision = 'ALLOW_REAL' | 'SIMULATED' | 'BLOCKED';

export interface SideEffectContext {
  channel: SideEffectChannel;
  action: string;
  taskId?: string | null;
  runId?: string | null;
  targetId?: string | null;
  traceId?: string;
  emergencyStop?: boolean;
  hasPermission?: boolean;
  hasSimulatedAdapter?: boolean;
  policyOverride?: EnvironmentPolicy;
}

export interface SideEffectDecisionResult {
  decision: ExecutionDecision;
  reason: string;
  trace_id: string;
  env: SocgoEnv;
  fake_target_id: string;
}

export interface SandboxAuditEntry {
  trace_id: string;
  env: SocgoEnv;
  task_id: string;
  run_id: string;
  channel: SideEffectChannel;
  action: string;
  decision: 'SIMULATED' | 'BLOCKED';
  reason: string;
  timestamp: string;
  fake_target_id: string;
}

const KNOWN_CHANNELS = new Set<SideEffectChannel>([
  'zalo',
  'email',
  'facebook',
  'tiktok',
  'youtube',
  'browser',
  'ai',
  'crm_sync',
  'url_fetch',
  'asr',
  'connection_test',
  'recurring',
]);

/**
 * Redact anything that looks like a real email, phone number, token, or secret before writing audit logs.
 */
export function sanitizeFakeTargetId(raw: string | null | undefined, channel: SideEffectChannel): string {
  const s = String(raw || '').trim();
  if (!s) return `sim_${channel}_target`;
  // Allow only explicitly synthetic fixture IDs (sim_*, test_*, fixture_*, *@sandbox.local)
  if (/^(sim_|test_|fixture_)/i.test(s) || /@(sandbox|example)\.local$/i.test(s)) {
    return s.slice(0, 80);
  }
  const hash = crypto.createHash('sha256').update(s).digest('hex').slice(0, 10);
  return `sim_${channel}_${hash}`;
}

export class SandboxAuditStore {
  private entries: SandboxAuditEntry[] = [];
  private logFilePath: string | null;

  constructor(logFilePath?: string | null) {
    this.logFilePath = logFilePath ?? (process.env.SOCGO_SANDBOX_AUDIT_LOG || null);
    if (this.logFilePath && fs.existsSync(this.logFilePath)) {
      try {
        const lines = fs.readFileSync(this.logFilePath, 'utf8').split('\n').filter(Boolean);
        this.entries = lines
          .slice(-2000)
          .map((l) => JSON.parse(l) as SandboxAuditEntry);
      } catch {
        this.entries = [];
      }
    }
  }

  record(entry: SandboxAuditEntry): void {
    this.entries.push(entry);
    if (this.entries.length > 5000) {
      this.entries = this.entries.slice(-5000);
    }
    if (this.logFilePath) {
      try {
        fs.mkdirSync(path.dirname(this.logFilePath), { recursive: true });
        fs.appendFileSync(this.logFilePath, `${JSON.stringify(entry)}\n`, 'utf8');
      } catch {
        // Non-fatal in sandbox
      }
    }
  }

  list(limit = 200): SandboxAuditEntry[] {
    return this.entries.slice(-Math.min(Math.max(limit, 1), 2000)).reverse();
  }

  getStatsByChannel(): Record<string, { simulated: number; blocked: number }> {
    const out: Record<string, { simulated: number; blocked: number }> = {};
    for (const e of this.entries) {
      if (!out[e.channel]) out[e.channel] = { simulated: 0, blocked: 0 };
      if (e.decision === 'SIMULATED') out[e.channel].simulated += 1;
      else out[e.channel].blocked += 1;
    }
    return out;
  }

  clear(): void {
    this.entries = [];
  }
}

export const sandboxAuditStore = new SandboxAuditStore();

/**
 * Central execution decision point.
 */
export function decideSideEffect(
  ctx: SideEffectContext,
  auditStore: SandboxAuditStore = sandboxAuditStore,
): SideEffectDecisionResult {
  const policy = ctx.policyOverride ?? resolveEnvironmentPolicy();
  const traceId = ctx.traceId || `tr_${crypto.randomUUID().slice(0, 12)}`;
  const fakeTargetId = sanitizeFakeTargetId(ctx.targetId, ctx.channel);

  const finalize = (decision: ExecutionDecision, reason: string): SideEffectDecisionResult => {
    if (decision === 'SIMULATED' || decision === 'BLOCKED') {
      auditStore.record({
        trace_id: traceId,
        env: policy.env,
        task_id: String(ctx.taskId || ''),
        run_id: String(ctx.runId || ''),
        channel: ctx.channel,
        action: ctx.action,
        decision,
        reason,
        timestamp: new Date().toISOString(),
        fake_target_id: fakeTargetId,
      });
    }
    return {
      decision,
      reason,
      trace_id: traceId,
      env: policy.env,
      fake_target_id: fakeTargetId,
    };
  };

  // 1. Emergency stop & RBAC permission checks ALWAYS apply in every environment (S12)
  if (ctx.emergencyStop) {
    return finalize('BLOCKED', 'EMERGENCY_STOP_ACTIVE');
  }
  if (ctx.hasPermission === false) {
    return finalize('BLOCKED', 'PERMISSION_DENIED');
  }

  // 2. Unknown channel or locked/invalid environment fails CLOSED (S01)
  if (!KNOWN_CHANNELS.has(ctx.channel)) {
    return finalize('BLOCKED', 'UNKNOWN_CHANNEL_BLOCKED');
  }
  if (policy.isLocked) {
    return finalize('BLOCKED', 'ENV_UNKNOWN_OR_INVALID');
  }

  // 3. Staging allowlist enforcement (S15)
  if (policy.isStaging) {
    const rawTarget = String(ctx.targetId || '').trim().toLowerCase();
    const inAllowlist =
      rawTarget.length > 0 &&
      policy.stagingAllowlist.some((allowed) => rawTarget === allowed || rawTarget.endsWith(allowed));
    if (!inAllowlist) {
      return finalize('BLOCKED', 'STAGING_TARGET_NOT_ALLOWLISTED');
    }
    if (ctx.hasSimulatedAdapter === false) {
      return finalize('BLOCKED', 'NO_SIMULATED_ADAPTER');
    }
    return finalize('SIMULATED', 'STAGING_SIMULATED_ADAPTER');
  }

  // 4. Sandbox / DRY_RUN / test -> NEVER ALLOW_REAL (S02, S06-S13)
  if (policy.isSandbox || policy.isDryRun || policy.isTest) {
    if (ctx.hasSimulatedAdapter === false) {
      return finalize('BLOCKED', 'NO_SIMULATED_ADAPTER');
    }
    return finalize(
      'SIMULATED',
      policy.isSandbox ? 'SANDBOX_SIMULATED' : policy.isDryRun ? 'DRY_RUN_SIMULATED' : 'TEST_SIMULATED',
    );
  }

  // 5. Production (only when explicitly SOCGO_ENV=production && !DRY_RUN && !test)
  if (policy.allowRealSideEffects) {
    return finalize('ALLOW_REAL', 'PRODUCTION_AUTHORIZED');
  }

  return finalize('BLOCKED', 'DEFAULT_DENY');
}
