import React from 'react';
import { Paperclip } from 'lucide-react';
import { withMediaToken } from '@/lib/api';

// Hiện video/ảnh/tệp kết quả của nhân sự AI để Giám đốc xem ngay (12/12: 2 MP4 của SG-051 chỉ hiện dạng chữ).
const VIDEO_RE = /\.(mp4|webm|mov|m4v)(\?|$)/i;
const IMAGE_RE = /\.(png|jpe?g|gif|webp)(\?|$)/i;

export function isMediaRef(s: string): boolean {
  return /^(\/uploads\/|https?:\/\/)/.test(s.trim());
}

/** Đường dẫn /uploads/… nằm trong nội dung tin nhắn (báo cáo CEO cũ chỉ ghi chữ). */
export function findUploadRefs(text: string): string[] {
  const out = new Set<string>();
  for (const m of String(text || '').matchAll(/\/uploads\/[^\s)"'<>\]]+\.(?:mp4|webm|mov|m4v|png|jpe?g|gif|webp)/gi)) {
    out.add(m[0]);
  }
  return Array.from(out);
}

function fileName(url: string): string {
  const last = decodeURIComponent(url.split('?')[0].split('/').pop() || url);
  return last.replace(/^\d{10,}-/, '');
}

export function OutputMedia({ files }: { files: string[] }) {
  const list = Array.from(new Set(files.filter(Boolean)));
  if (list.length === 0) return null;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 8, maxWidth: 560 }}>
      {list.map((f) => {
        if (!isMediaRef(f)) {
          return (
            <span key={f} className="filechip">
              <Paperclip style={{ width: 12, height: 12 }} />
              {f}
            </span>
          );
        }
        const src = withMediaToken(f);
        const name = fileName(f);
        if (VIDEO_RE.test(f)) {
          return (
            <figure key={f} style={{ margin: 0 }}>
              <video
                src={src}
                controls
                playsInline
                preload="metadata"
                style={{ width: '100%', borderRadius: 10, background: '#000', display: 'block' }}
              />
              <figcaption className="tiny muted" style={{ marginTop: 4 }}>
                {name} ·{' '}
                <a href={src} target="_blank" rel="noreferrer" download={name}>
                  Tải về
                </a>
              </figcaption>
            </figure>
          );
        }
        if (IMAGE_RE.test(f)) {
          return (
            <a key={f} href={src} target="_blank" rel="noreferrer">
              <img src={src} alt={name} style={{ width: '100%', borderRadius: 10, display: 'block' }} />
            </a>
          );
        }
        return (
          <a key={f} className="filechip" href={src} target="_blank" rel="noreferrer">
            <Paperclip style={{ width: 12, height: 12 }} />
            {name}
          </a>
        );
      })}
    </div>
  );
}
