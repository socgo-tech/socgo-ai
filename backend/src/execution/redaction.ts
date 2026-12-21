/**
 * SOCGO AI CEO 2.0 — Step 08.1/48:
 * Secret / Token Redaction & Strict DTO Whitelists for Execution Control & Incident APIs.
 *
 * Guarantees:
 * - `execution_token`, `claim_token`, `claim_token_hash`, `grant_token`, `grant_token_hash`,
 *   passwords, cookies, Bearer tokens, OAuth/Meta/OpenAI/Google keys, and sensitive URL query params
 *   are NEVER exposed via `/api/incidents` or stored unredacted in audit logs / error summaries.
 */

const SENSITIVE_KEYS = new Set([
  'execution_token',
  'claim_token',
  'claim_token_hash',
  'grant_token',
  'grant_token_hash',
  'password',
  'smtp_password',
  'imap_password',
  'app_secret',
  'meta_app_secret',
  'client_secret',
  'encrypted_credentials',
  'access_token',
  'refresh_token',
  'page_access_token',
  'api_key',
  'apikey',
  'authorization',
  'cookie',
  'cookies',
  'secret',
  'jwt',
  'worker_token',
  'x-worker-token',
]);

export function redactSensitiveString(input: string): string {
  let out = String(input || '');
  if (!out) return out;

  // Mask internal lease/execution/grant tokens
  out = out.replace(/\b(exec|lease|grant)_[a-fA-F0-9]{12,}\b/g, '$1_[REDACTED]');
  // Mask Bearer / Basic auth headers
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]');
  out = out.replace(/(Basic\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]');
  // Mask known provider API key/token patterns
  out = out.replace(/\b(EAA[A-Za-z0-9]{16,})\b/g, 'EAA[REDACTED]');
  out = out.replace(/\b(sk-[A-Za-z0-9_-]{12,})\b/g, 'sk-[REDACTED]');
  out = out.replace(/\b(AIza[0-9A-Za-z_-]{16,})\b/g, 'AIza[REDACTED]');
  out = out.replace(/\b(ghp_[A-Za-z0-9]{16,})\b/g, 'ghp_[REDACTED]');
  out = out.replace(/\b(xox[baprs]-[A-Za-z0-9-]{12,})\b/g, 'xox-[REDACTED]');
  // Mask sensitive URL query parameters or key=value pairs
  out = out.replace(
    /([?&;,\s]|^)(access_token|refresh_token|token|password|passwd|pwd|secret|app_secret|client_secret|api_key|apikey|signature|sig|cookie|auth|jwt)=([^&\s;"']+)/gi,
    '$1$2=[REDACTED]',
  );
  return out;
}

export function redactSensitiveValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactSensitiveString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => redactSensitiveValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const lower = k.toLowerCase();
      if (SENSITIVE_KEYS.has(lower) || /password|secret|token|cookie|credential|authorization/i.test(lower)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSensitiveValue(v, depth + 1);
      }
    }
    return out;
  }
  return redactSensitiveString(String(value));
}

export function redactRecord(obj: Record<string, unknown> | null | undefined): Record<string, unknown> {
  if (!obj || typeof obj !== 'object') return {};
  return redactSensitiveValue(obj, 0) as Record<string, unknown>;
}
