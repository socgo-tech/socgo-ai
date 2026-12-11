import React, { useRef, useState } from 'react';
import { Film, ImagePlus, Loader2, Play, X } from 'lucide-react';
import { api, getStoredToken } from '@/lib/api';
import { useToast } from '@/context/ToastContext';
import type { ZaloCampaignMedia } from '@/types';

const MAX_IMAGE_MB = 10;
const MAX_VIDEO_MB = 50;
const MAX_ITEMS = 6;

/** Gắn token vào đường dẫn xem trước (ảnh/video cần đăng nhập). */
export function mediaSrc(url: string | null | undefined): string {
  if (!url) return '';
  const token = getStoredToken();
  return token ? `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}` : url;
}

/** Lấy ảnh bìa + thời lượng + kích thước từ video ngay trên trình duyệt. */
function captureVideoInfo(file: File): Promise<{ thumb: Blob | null; duration: number; width: number; height: number }> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    video.src = url;
    let done = false;
    const finish = (thumb: Blob | null) => {
      if (done) return;
      done = true;
      const info = {
        thumb,
        duration: Number.isFinite(video.duration) ? video.duration * 1000 : 0,
        width: video.videoWidth || 0,
        height: video.videoHeight || 0,
      };
      URL.revokeObjectURL(url);
      resolve(info);
    };
    video.onloadedmetadata = () => {
      try {
        video.currentTime = Math.min(1, (video.duration || 2) / 3);
      } catch {
        finish(null);
      }
    };
    video.onseeked = () => {
      try {
        const canvas = document.createElement('canvas');
        const w = video.videoWidth || 640;
        const h = video.videoHeight || 360;
        const scale = Math.min(1, 720 / Math.max(w, h));
        canvas.width = Math.round(w * scale);
        canvas.height = Math.round(h * scale);
        canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);
        canvas.toBlob((b) => finish(b), 'image/jpeg', 0.85);
      } catch {
        finish(null);
      }
    };
    video.onerror = () => finish(null);
    setTimeout(() => finish(null), 15_000);
  });
}

function fmtDuration(ms?: number): string {
  if (!ms) return '';
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function ZaloMediaPicker({
  value,
  onChange,
  disabled,
}: {
  value: ZaloCampaignMedia[];
  onChange: (next: ZaloCampaignMedia[]) => void;
  disabled?: boolean;
}) {
  const { showToast } = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(0);

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    let list = [...value];
    for (const file of Array.from(files)) {
      if (list.length >= MAX_ITEMS) {
        showToast(`Tối đa ${MAX_ITEMS} ảnh/video cho mỗi chiến dịch.`);
        break;
      }
      const name = file.name.toLowerCase();
      const isVideo = /\.mp4$/.test(name) || file.type === 'video/mp4';
      const isImage = /\.(jpe?g|png|gif|webp)$/.test(name) || /^image\/(jpeg|png|gif|webp)$/.test(file.type);
      if (!isVideo && !isImage) {
        showToast(`"${file.name}": chỉ nhận ảnh (JPG, PNG, GIF, WEBP) hoặc video MP4.`);
        continue;
      }
      const limit = isVideo ? MAX_VIDEO_MB : MAX_IMAGE_MB;
      if (file.size > limit * 1024 * 1024) {
        showToast(`"${file.name}" quá lớn (tối đa ${limit}MB).`);
        continue;
      }
      setUploading((n) => n + 1);
      try {
        const extra = isVideo ? await captureVideoInfo(file) : undefined;
        const item = await api.zaloUploadCampaignMedia(file, extra);
        list = [...list, item];
        onChange(list);
      } catch (err) {
        showToast(err instanceof Error ? err.message : `Không tải lên được "${file.name}".`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
    if (inputRef.current) inputRef.current.value = '';
  };

  const remove = (ref: string) => onChange(value.filter((m) => m.ref !== ref));

  return (
    <div className="zmp">
      <div className="zmp-grid">
        {value.map((m) => (
          <div
            key={m.ref}
            className={`zmp-item ${m.missing ? 'missing' : ''} ${m.url && !m.missing ? 'clickable' : ''}`}
            title={m.missing ? `${m.name} (không tìm thấy tệp)` : `${m.name} · bấm để xem`}
            onClick={() => {
              if (m.url && !m.missing) window.open(mediaSrc(m.url), '_blank', 'noopener');
            }}
          >
            {m.kind === 'image' && m.url ? (
              <img src={mediaSrc(m.url)} alt={m.name} loading="lazy" />
            ) : m.kind === 'video' ? (
              <>
                {m.thumb_url ? <img src={mediaSrc(m.thumb_url)} alt={m.name} loading="lazy" /> : <div className="zmp-ph"><Film /></div>}
                <span className="zmp-play">
                  <Play />
                </span>
                {m.duration ? <span className="zmp-dur">{fmtDuration(m.duration)}</span> : null}
              </>
            ) : (
              <div className="zmp-ph">
                <span>{m.name}</span>
              </div>
            )}
            {!disabled && (
              <button type="button" className="zmp-remove" aria-label={`Bỏ ${m.name}`} onClick={(e) => {
                  e.stopPropagation();
                  remove(m.ref);
                }}>
                <X />
              </button>
            )}
          </div>
        ))}
        {uploading > 0 &&
          Array.from({ length: uploading }).map((_, i) => (
            <div key={`up${i}`} className="zmp-item loading">
              <Loader2 className="spin" />
              <span>Đang tải...</span>
            </div>
          ))}
        {!disabled && value.length + uploading < MAX_ITEMS && (
          <button type="button" className="zmp-add" onClick={() => inputRef.current?.click()}>
            <ImagePlus />
            <span>Thêm ảnh / video</span>
          </button>
        )}
      </div>
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/gif,image/webp,video/mp4"
        multiple
        hidden
        onChange={(e) => void handleFiles(e.target.files)}
      />
      {!disabled && (
        <div className="zmp-hint">
          Ảnh tối đa {MAX_IMAGE_MB}MB, video MP4 tối đa {MAX_VIDEO_MB}MB. Video được gửi dạng phát ngay trong khung chat Zalo.
        </div>
      )}
    </div>
  );
}
