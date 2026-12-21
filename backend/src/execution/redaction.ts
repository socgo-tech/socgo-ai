/**
 * SOCGO AI CEO 2.0 — Step 08.1 & 08.2/48 Hardening:
 * Secret / Token / DSN / JSON Error Redaction, PII Target Masking & Strict DTO Allowlists.
 *
 * Guarantees:
 * - `execution_token`, `execution_token_hash`, `claim_token`, `claim_token_hash`, `grant_token`,
 *   `grant_token_hash`, DSN/URL userinfo (`scheme://user:pass@host`), JSON-serialized error secrets,
 *   Bearer/Basic headers, OAuth/Meta/OpenAI/Google/Slack/GitHub keys, cookies, and sensitive query params
 *   are NEVER exposed via `/api/incidents` or stored unredacted in audit logs / error summaries.
 * - Target IDs and result payloads exposed in public DTOs pass through explicit masking & key allowlists.
 */

const SENSITIVE_KEYS = new Set([
  'execution_token',
  'execution_token_hash',
  'claim_token',
  'claim_token_hash',
  'grant_token',
  'grant_token_hash',
  'password',
  'passwd',
  'pwd',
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
  'private_key',
  'dsn',
  'database_url',
]);

const ALLOWED_PUBLIC_RESULT_PAYLOAD_KEYS = new Set([
  'ok',
  'status',
  'outcome',
  'external_id',
  'permalink_url',
  'url',
  'messageId',
  'msgId',
  'job_id',
  'post_id',
  'simulated',
  'execution_mode',
  'visibility_verified',
  'executed_digest',
  'done',
]);

export function redactSensitiveString(input: string): string {
  let out = String(input || '');
  if (!out) return out;

  // 1. Mask URL / DSN userinfo credentials across ALL schemes (postgres://, postgresql://, redis://, smtp://, http(s)://, etc.)
  out = out.replace(
    /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s:@?#]+):([^/\s@?#]+)@/g,
    '$1[REDACTED_USER]:[REDACTED_PASSWORD]@',
  );
  // Also handle single-token userinfo without colon (e.g. https://secret_token@host)
  out = out.replace(
    /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s@?#]{8,})@/g,
    '$1[REDACTED_CREDENTIAL]@',
  );

  // 2. Mask internal lease/execution/grant tokens
  out = out.replace(/\b(exec|lease|grant)_[a-fA-F0-9]{12,}\b/g, '$1_[REDACTED]');

  // 3. Mask Bearer / Basic auth headers
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]');
  out = out.replace(/(Basic\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]');

  // 4. Mask known provider API key/token patterns
  out = out.replace(/\b(EAA[A-Za-z0-9]{16,})\b/g, 'EAA[REDACTED]');
  out = out.replace(/\b(sk-[A-Za-z0-9_-]{12,})\b/g, 'sk-[REDACTED]');
  out = out.replace(/\b(AIza[0-9A-Za-z_-]{16,})\b/g, 'AIza[REDACTED]');
  out = out.replace(/\b(ghp_[A-Za-z0-9]{16,})\b/g, 'ghp_[REDACTED]');
  out = out.replace(/\b(xox[baprs]-[A-Za-z0-9-]{12,})\b/g, 'xox-[REDACTED]');

  // 5. Mask JSON-serialized secret fields inside error strings (e.g. {"password":"...", "access_token":"..."})
  out = out.replace(
    /("(?:password|passwd|pwd|smtp_password|imap_password|access_token|refresh_token|page_access_token|app_secret|meta_app_secret|client_secret|api_key|apikey|authorization|cookie|cookies|secret|jwt|token|execution_token|claim_token|grant_token|worker_token|private_key)"\s*:\s*")([^"\\]*(?:\\.[^"\\]*)*)(")/gi,
    '$1[REDACTED]$3',
  );

  // 6. Mask sensitive URL query parameters or key=value pairs
  out = out.replace(
    /([?&;,\s]|^)(access_token|refresh_token|token|password|passwd|pwd|secret|app_secret|client_secret|api_key|apikey|signature|sig|cookie|auth|jwt|worker_token)=([^&\s;"']+)/gi,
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
      if (SENSITIVE_KEYS.has(lower) || /password|secret|token|cookie|credential|authorization|private_key/i.test(lower)) {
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

/**
 * Masks PII / sensitive parts of target identifiers for public DTO exposure
 * (while internal execution engine retains exact DB target_id).
 */
export function maskSensitiveTargetForDto(channel: string, rawTarget: string): string {
  const clean = redactSensitiveString(String(rawTarget || '').trim());
  if (!clean) return '';
  const ch = String(channel || '').toLowerCase();

  // Email address: mask local part (`kh***@example.test`)
  if (ch === 'email' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
    const at = clean.indexOf('@');
    if (at > 0) {
      const local = clean.slice(0, at);
      const domain = clean.slice(at + 1);
      const visible = local.length <= 2 ? local[0] || '*' : local.slice(0, 2);
      return `${visible}***@${domain}`;
    }
  }

  // Phone number or numeric Zalo UID: preserve prefix & last 3 digits
  if (ch === 'zalo') {
    const m = clean.match(/^(group:|user:|group_|friend_|peer_)?(\+?\d{6,})$/i);
    if (m) {
      const prefix = m[1] || '';
      const digits = m[2];
      return `${prefix}${digits.slice(0, 2)}***${digits.slice(-3)}`;
    }
  }

  // URL: strip query & fragment for public summary
  if (/^https?:\/\//i.test(clean)) {
    try {
      const u = new URL(clean);
      return `${u.protocol}//${u.host}${u.pathname}`;
    } catch {
      return clean.split('?')[0];
    }
  }

  return clean.slice(0, 120);
}

/**
 * Masks sensitive target fragments inside `business_run_key` for public DTO exposure.
 */
export function maskBusinessRunKeyForDto(channel: string, rawKey: string): string {
  let out = redactSensitiveString(String(rawKey || '').trim());
  if (!out) return '';
  // Mask any email embedded inside business_run_key (e.g. email_camp:1:to:khach@example.test)
  out = out.replace(/([a-zA-Z0-9._%+-]{1,2})[a-zA-Z0-9._%+-]*@([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g, '$1***@$2');
  if (channel === 'zalo') {
    out = out.replace(/(:to:|zalo_(?:msg|vid|fr):)(\+?\d{2})\d+(\d{3})\b/gi, '$1$2***$3');
  }
  return out.slice(0, 240);
}

/**
 * Strict allowlist filter for `result_payload` returned in public DTOs.
 */
export function whitelistPublicResultPayload(
  payload: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  if (!payload || typeof payload !== 'object') return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (!ALLOWED_PUBLIC_RESULT_PAYLOAD_KEYS.has(k)) continue;
    out[k] = redactSensitiveValue(v, 1);
  }
  return out;
}
