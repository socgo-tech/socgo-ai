import React from 'react';
import { Download, ExternalLink, FileText, Paperclip } from 'lucide-react';
import { withMediaToken } from '@/lib/api';

// Hiện video/ảnh/PDF/tệp kết quả của nhân sự AI để Giám đốc xem và tải ngay trong chat CEO.
const VIDEO_RE = /\.(mp4|webm|mov|m4v)(\?|$)/i;
const IMAGE_RE = /\.(png|jpe?g|gif|webp)(\?|$)/i;
const PDF_RE = /\.pdf(\?|$)/i;

export function isMediaRef(s: string): boolean {
  return /^(\/uploads\/|https?:\/\/)/.test(s.trim());
}

/** Đường dẫn /uploads/… nằm trong nội dung tin nhắn (hỗ trợ cả video, ảnh, PDF và tài liệu). */
export function findUploadRefs(text: string): string[] {
  const out = new Set<string>();
  for (const m of String(text || '').matchAll(
    /\/uploads\/[^\s)"'<>\]]+\.(?:mp4|webm|mov|m4v|png|jpe?g|gif|webp|pdf|docx?|xlsx?|pptx?|csv|zip|txt|md)/gi
  )) {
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
        const isPdf = PDF_RE.test(f);
        return (
          <div
            key={f}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              padding: '10px 12px',
              borderRadius: 10,
              border: `1px solid ${isPdf ? 'rgba(220, 38, 38, 0.25)' : 'var(--border, #e2e8f0)'}`,
              background: isPdf ? 'rgba(254, 242, 242, 0.7)' : 'var(--surface-2, #f8fafc)',
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: '1 1 180px' }}>
              <span
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 8,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                  background: isPdf ? '#dc2626' : '#2563eb',
                  color: '#fff',
                }}
              >
                {isPdf ? <FileText style={{ width: 16, height: 16 }} /> : <Paperclip style={{ width: 15, height: 15 }} />}
              </span>
              <div style={{ minWidth: 0 }}>
                <div
                  style={{
                    fontSize: 13,
                    fontWeight: 600,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    color: 'var(--ink, #0f172a)',
                  }}
                  title={name}
                >
                  {name}
                </div>
                <div className="tiny muted">{isPdf ? 'Tài liệu PDF' : 'Tệp đính kèm'}</div>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              <a
                className="btn sm"
                href={src}
                target="_blank"
                rel="noreferrer"
                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, textDecoration: 'none' }}
              >
                <ExternalLink style={{ width: 13, height: 13 }} />
                Xem
              </a>
              <a
                className="btn primary sm"
                href={src}
                download={name}
                target="_blank"
                rel="noreferrer"
                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, textDecoration: 'none' }}
              >
                <Download style={{ width: 13, height: 13 }} />
                Tải về
              </a>
            </div>
          </div>
        );
      })}
    </div>
  );
}
