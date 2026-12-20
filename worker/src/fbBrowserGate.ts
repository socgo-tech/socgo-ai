/**
 * SOCGO AI CEO 2.0 — Step 06/48: Browser Worker Pre-Post Authorization Gate
 *
 * Pure, side-effect-free execution gate used by worker/src/fbBrowser.ts right before launching
 * Playwright/Claude CLI. Guarantees:
 * - Calls Backend /authorize with the server-issued claim_token.
 * - If denied OR network/server error (fail-closed) -> reports blocked result & calls runBrowserCli 0 times.
 * - Only invokes runBrowserCli when Backend explicitly returns { allowed: true }.
 */
export interface BrowserJobExecutionDeps {
  authorizeJob: (jobId: string) => Promise<{
    allowed: boolean;
    decision: string;
    reason_code: string;
    message: string;
  }>;
  reportResult: (jobId: string, payload: Record<string, unknown>) => Promise<void>;
  runBrowserCli: () => Promise<{ stdout: string; stderr: string; timedOut?: boolean }>;
  onLog?: (msg: string) => void;
}

export async function executeBrowserJobWithGate(
  jobId: string,
  deps: BrowserJobExecutionDeps,
): Promise<{
  executed: boolean;
  blockedReason?: string;
  cliResult?: { stdout: string; stderr: string; timedOut?: boolean };
}> {
  try {
    const auth = await deps.authorizeJob(jobId);
    if (!auth?.allowed) {
      const reason = `Chặn trước khi đăng (${auth?.reason_code || 'DENY'}): ${auth?.message || 'Không đủ điều kiện thực thi.'}`;
      deps.onLog?.(reason);
      await deps.reportResult(jobId, { ok: false, error: reason });
      return { executed: false, blockedReason: reason };
    }
  } catch (err) {
    const reason = `Không xác minh được quyền thực thi trước khi đăng (fail-closed): ${err instanceof Error ? err.message : err}`;
    deps.onLog?.(reason);
    await deps.reportResult(jobId, { ok: false, error: reason });
    return { executed: false, blockedReason: reason };
  }

  const cliResult = await deps.runBrowserCli();
  return { executed: true, cliResult };
}
