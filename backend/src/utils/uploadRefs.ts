import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

/**
 * Tệp tải lên được lưu ở uploads/<companyId>/<Date.now()>-<tênAnToàn>, nhưng tin nhắn CEO chỉ lưu TÊN gốc.
 * Hàm này tìm lại đúng tệp trên đĩa từ tên gốc (SG-023).
 */
export interface UploadRef {
  name: string; // tên gốc
  ref: string; // "<companyId>/<ts>-<safe>" — dùng cho /worker/files?ref=
  url: string; // "/uploads/<companyId>/<ts>-<safe>"
  size: number;
}

export function safeUploadName(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_');
}

function companyDir(companyId: string): string | null {
  if (!/^[0-9a-fA-F-]{36}$/.test(companyId)) return null;
  return path.join(config.uploadsDir, companyId);
}

/** Nếu tên đã là "<ts>-<safe>" hoặc url "/uploads/<company>/<ts>-<safe>" thì dùng thẳng. */
export function resolveUploadRefs(
  companyId: string,
  names: string[] | null | undefined,
  createdAt?: string | null
): UploadRef[] {
  const dir = companyDir(companyId);
  if (!dir || !names || names.length === 0 || !fs.existsSync(dir)) return [];
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const limit = createdAt ? new Date(createdAt).getTime() + 60_000 : Number.POSITIVE_INFINITY;
  const out: UploadRef[] = [];
  const used = new Set<string>();
  for (const raw of names) {
    if (!raw) continue;
    const base = path.basename(String(raw));
    let chosen: string | null = null;
    if (/^\d{12,}-/.test(base) && entries.includes(base)) {
      chosen = base;
    } else {
      const safe = safeUploadName(base);
      let bestTs = -1;
      for (const e of entries) {
        if (used.has(e)) continue;
        const m = /^(\d{12,})-(.+)$/.exec(e);
        if (!m || m[2] !== safe) continue;
        const ts = Number(m[1]);
        if (ts <= limit && ts > bestTs) {
          bestTs = ts;
          chosen = e;
        }
      }
    }
    if (!chosen) continue;
    used.add(chosen);
    let size = 0;
    try {
      size = fs.statSync(path.join(dir, chosen)).size;
    } catch {
      continue;
    }
    out.push({ name: base, ref: `${companyId}/${chosen}`, url: `/uploads/${companyId}/${chosen}`, size });
  }
  return out;
}

/** Trả về đường dẫn tuyệt đối an toàn (chỉ trong thư mục uploads) cho một ref, hoặc null. */
export function uploadRefToPath(ref: string): string | null {
  const m = /^([0-9a-fA-F-]{36})\/([^/\\]+)$/.exec(ref || '');
  if (!m || m[2].startsWith('.')) return null;
  const root = path.resolve(config.uploadsDir);
  const full = path.resolve(root, m[1], m[2]);
  if (!full.startsWith(root + path.sep)) return null;
  return fs.existsSync(full) ? full : null;
}
