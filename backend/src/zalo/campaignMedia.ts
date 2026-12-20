import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

/** Ảnh / video đính kèm chiến dịch Zalo. Lưu trong campaign.attachments dưới dạng "zalo/<tên tệp>". */
export type CampaignMediaKind = 'image' | 'video' | 'file';

export interface CampaignMediaMeta {
  kind: CampaignMediaKind;
  original_name?: string;
  thumb?: string | null; // tên tệp ảnh bìa (cùng thư mục) cho video
  duration?: number; // ms
  width?: number;
  height?: number;
}

export interface CampaignMediaInfo extends CampaignMediaMeta {
  ref: string;
  name: string;
  url: string | null;
  thumb_url: string | null;
  missing?: boolean;
}

const IMAGE_RE = /\.(jpe?g|png|gif|webp|bmp)$/i;
const VIDEO_RE = /\.mp4$/i;

export function mediaKindOf(fileName: string): CampaignMediaKind {
  if (IMAGE_RE.test(fileName)) return 'image';
  if (VIDEO_RE.test(fileName)) return 'video';
  return 'file';
}

/** Đổi ref thành đường dẫn tuyệt đối an toàn (chỉ trong thư mục uploads hoặc repo, chống symlink thoát thư mục). */
export function resolveMediaRef(ref: string): string | null {
  const raw = String(ref || '').trim();
  if (!raw || raw.includes('\0') || raw.includes('..')) return null;
  const clean = raw.split('?')[0].trim();
  const uploadsRoot = path.resolve(config.uploadsDir);
  const repoRoot = path.resolve(config.repoRootDir);
  const roots = [uploadsRoot, repoRoot];
  const realRoots = roots.map((r) => {
    try {
      return fs.realpathSync(r);
    } catch {
      return r;
    }
  });

  const isInsideAllowedReal = (candidate: string): string | null => {
    if (!fs.existsSync(candidate)) return null;
    let realPath: string;
    try {
      realPath = fs.realpathSync(candidate);
    } catch {
      return null;
    }
    const inside = realRoots.some((rr) => realPath === rr || realPath.startsWith(rr + path.sep));
    return inside ? realPath : null;
  };

  // 1. App virtual media URLs (/uploads/..., /api/uploads/..., /api/zalo-media/..., /api/social-media/...)
  const mZalo = /^\/?api\/zalo-media\/(.+)$/.exec(clean);
  if (mZalo) return isInsideAllowedReal(path.resolve(uploadsRoot, 'zalo', mZalo[1]));
  const mSocial = /^\/?api\/social-media\/(.+)$/.exec(clean);
  if (mSocial) return isInsideAllowedReal(path.resolve(uploadsRoot, 'social', mSocial[1]));
  const mUploads = /^\/?(?:api\/)?uploads\/(.+)$/.exec(clean);
  if (mUploads) return isInsideAllowedReal(path.resolve(uploadsRoot, mUploads[1]));

  // 2. Real OS absolute path inside uploads or repo
  if (path.isAbsolute(clean)) {
    const abs = path.resolve(clean);
    const hit = isInsideAllowedReal(abs);
    if (hit) return hit;
  }

  // 3. Relative path inside uploads or repo (e.g. "zalo/file.png")
  for (const root of roots) {
    const hit = isInsideAllowedReal(path.resolve(root, clean.replace(/^\/+/, '')));
    if (hit) return hit;
  }
  return null;
}

export function readMediaMeta(absPath: string): CampaignMediaMeta {
  try {
    const raw = fs.readFileSync(`${absPath}.meta.json`, 'utf8');
    const parsed = JSON.parse(raw) as CampaignMediaMeta;
    return { ...parsed, kind: parsed.kind || mediaKindOf(absPath) };
  } catch {
    return { kind: mediaKindOf(absPath) };
  }
}

export function writeMediaMeta(absPath: string, meta: CampaignMediaMeta): void {
  fs.writeFileSync(`${absPath}.meta.json`, JSON.stringify(meta));
}

/** Thông tin hiển thị cho giao diện (URL xem trước cần ?token=). */
export function describeMedia(refs: string[] | null | undefined): CampaignMediaInfo[] {
  return (Array.isArray(refs) ? refs : []).map((ref) => {
    const abs = resolveMediaRef(ref);
    const base = path.basename(ref);
    const inZaloDir = abs ? path.dirname(abs) === path.join(config.uploadsDir, 'zalo') : false;
    const meta = abs ? readMediaMeta(abs) : { kind: mediaKindOf(ref) };
    return {
      ref,
      name: meta.original_name || base.replace(/^\d{10,}-[0-9a-f]{6,}/, '').replace(/^[-_]/, '') || base,
      ...meta,
      url: abs && inZaloDir ? `/api/zalo-media/${encodeURIComponent(base)}` : null,
      thumb_url: abs && inZaloDir && meta.thumb ? `/api/zalo-media/${encodeURIComponent(meta.thumb)}` : null,
      missing: !abs,
    };
  });
}
