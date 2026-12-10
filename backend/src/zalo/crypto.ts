import crypto from 'node:crypto';
import { config } from '../config.js';
import type { PublicZaloAccount, ZaloAccount } from './types.js';

function getKeyBuffer(): Buffer {
  const raw = config.zaloSessionSecret || config.localJwtSecret || 'socgo-zalo-fallback-key';
  return crypto.createHash('sha256').update(raw).digest();
}

export function encryptSessionData(plainJson: string): string {
  const key = getKeyBuffer();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainJson, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSessionData(stored: string | null | undefined): string | null {
  if (!stored) return null;
  if (!stored.startsWith('enc:v1:')) {
    // Legacy plaintext fallback (if any)
    return stored;
  }
  const parts = stored.split(':');
  if (parts.length !== 5) return null;
  try {
    const key = getKeyBuffer();
    const iv = Buffer.from(parts[2], 'base64');
    const tag = Buffer.from(parts[3], 'base64');
    const data = Buffer.from(parts[4], 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

export function sanitizeAccount(acc: ZaloAccount): PublicZaloAccount {
  const { session_data, qr_code_data: _qr, ...rest } = acc;
  return {
    ...rest,
    has_session: Boolean(session_data),
  };
}
