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

/** Đổi ref thành đường dẫn tuyệt đối an toàn (chỉ trong thư mục uploads hoặc repo). */
export function resolveMediaRef(ref: string): string | null {
  if (!ref) return null;
  const roots = [config.uploadsDir, config.repoRootDir];
  if (path.isAbsolute(ref)) {
    // Chỉ cho phép tệp nằm trong thư mục uploads/dự án, không cho đọc tệp hệ thống
    const abs = path.resolve(ref);
    const inside = roots.some((r) => abs.startsWith(path.resolve(r) + path.sep));
    return inside && fs.existsSync(abs) ? abs : null;
  }
  for (const root of roots) {
    const abs = path.resolve(root, ref.replace(/^\/?uploads\//, ''));
    if (!abs.startsWith(path.resolve(root) + path.sep)) continue;
    if (fs.existsSync(abs)) return abs;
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
