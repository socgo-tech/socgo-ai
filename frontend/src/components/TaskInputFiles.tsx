import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  Download,
  FileText,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  Paperclip,
  X,
} from 'lucide-react';
import { API_BASE, getStoredToken } from '@/lib/api';
import { useToast } from '@/context/ToastContext';

const PREVIEWABLE_IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif']);

export function formatInputFileName(ref: string): string {
  const normalized = String(ref || '').trim().replace(/\\/g, '/');
  if (!normalized) return '';
  const segments = normalized.split('/').filter(Boolean);
  const rawBase = segments[segments.length - 1] || normalized;
  let decoded = rawBase;
  try {
    decoded = decodeURIComponent(rawBase);
  } catch {
    decoded = rawBase;
  }
  return decoded.replace(/^\d{10,}-(?=.+)/, '');
}

export function isPreviewableImageRef(ref: string): boolean {
  const name = formatInputFileName(ref).toLowerCase();
  const dot = name.lastIndexOf('.');
  if (dot < 0 || dot === name.length - 1) return false;
  return PREVIEWABLE_IMAGE_EXTS.has(name.slice(dot + 1));
}

export function buildUploadRefUrl(ref: string): string {
  const cleaned = String(ref || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/?(?:uploads\/)+/i, '')
    .replace(/^\/+/, '');
  const encodedPath = cleaned
    .split('/')
    .filter(Boolean)
    .map((part) => encodeURIComponent(part))
    .join('/');
  const origin = /^https?:\/\//i.test(API_BASE) ? API_BASE.replace(/\/api\/?$/i, '') : '';
  return `${origin}/uploads/${encodedPath}`;
}

async function fetchAuthorizedBlob(ref: string, signal?: AbortSignal): Promise<Blob> {
  const token = getStoredToken();
  const headers: Record<string, string> = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(buildUploadRefUrl(ref), {
    method: 'GET',
    headers,
    signal,
  });
  if (!res.ok) {
    throw new Error(`Không thể tải tệp (HTTP ${res.status}).`);
  }
  return res.blob();
}

function triggerBlobDownload(blobUrl: string, filename: string) {
  const anchor = document.createElement('a');
  anchor.href = blobUrl;
  anchor.download = filename || 'tep-dinh-kem';
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

interface ImageEntryState {
  status: 'loading' | 'ready' | 'error';
  blobUrl?: string;
  error?: string;
}

interface TaskInputFilesProps {
  files?: string[] | null;
}

export function TaskInputFiles({ files }: TaskInputFilesProps) {
  const { showToast } = useToast();

  const validFiles = useMemo(() => {
    if (!Array.isArray(files)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of files) {
      const cleaned = String(raw || '').trim();
      if (!cleaned || seen.has(cleaned)) continue;
      seen.add(cleaned);
      out.push(cleaned);
    }
    return out;
  }, [files]);

  const filesKey = validFiles.join('\n');

  const { imageRefs, otherRefs } = useMemo(() => {
    const imgs: string[] = [];
    const others: string[] = [];
    for (const ref of validFiles) {
      if (isPreviewableImageRef(ref)) {
        imgs.push(ref);
      } else {
        others.push(ref);
      }
    }
    return { imageRefs: imgs, otherRefs: others };
  }, [filesKey]);

  const [imageStates, setImageStates] = useState<Record<string, ImageEntryState>>({});
  const [downloadingRef, setDownloadingRef] = useState<string | null>(null);
  const [lightboxRef, setLightboxRef] = useState<string | null>(null);

  // Tải trước ảnh thu nhỏ bằng fetch có header Authorization rồi dùng blob URL
  useEffect(() => {
    setLightboxRef(null);

    if (imageRefs.length === 0) {
      setImageStates({});
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    const createdUrls: string[] = [];

    const initial: Record<string, ImageEntryState> = {};
    for (const ref of imageRefs) {
      initial[ref] = { status: 'loading' };
    }
    setImageStates(initial);

    imageRefs.forEach((ref) => {
      fetchAuthorizedBlob(ref, controller.signal)
        .then((blob) => {
          if (cancelled) return;
          const url = URL.createObjectURL(blob);
          createdUrls.push(url);
          setImageStates((prev) => ({
            ...prev,
            [ref]: { status: 'ready', blobUrl: url },
          }));
        })
        .catch((err) => {
          if (cancelled || (err instanceof DOMException && err.name === 'AbortError')) return;
          const msg = err instanceof Error ? err.message : 'Không thể tải ảnh.';
          setImageStates((prev) => ({
            ...prev,
            [ref]: { status: 'error', error: msg },
          }));
        });
    });

    return () => {
      cancelled = true;
      controller.abort();
      for (const url of createdUrls) {
        URL.revokeObjectURL(url);
      }
    };
  }, [filesKey, imageRefs]);

  // Đóng lightbox bằng phím Escape
  useEffect(() => {
    if (!lightboxRef) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setLightboxRef(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxRef]);

  if (validFiles.length === 0) {
    return null;
  }

  const handleDownload = async (ref: string) => {
    const filename = formatInputFileName(ref);
    const existingUrl = imageStates[ref]?.blobUrl;
    if (existingUrl) {
      triggerBlobDownload(existingUrl, filename);
      return;
    }

    setDownloadingRef(ref);
    try {
      const blob = await fetchAuthorizedBlob(ref);
      const blobUrl = URL.createObjectURL(blob);
      triggerBlobDownload(blobUrl, filename);
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải tệp đính kèm.');
    } finally {
      setDownloadingRef((curr) => (curr === ref ? null : curr));
    }
  };

  const lightboxEntry = lightboxRef ? imageStates[lightboxRef] : null;
  const lightboxName = lightboxRef ? formatInputFileName(lightboxRef) : '';

  return (
    <div className="tasks-spec-block" data-testid="task-input-files">
      <div className="between" style={{ gap: 8 }}>
        <h4 className="row" style={{ gap: 6 }}>
          <Paperclip style={{ width: 13, height: 13 }} />
          Tệp Giám đốc đính kèm
        </h4>
        <span className="tiny muted">{validFiles.length} tệp</span>
      </div>

      {imageRefs.length > 0 && (
        <div className="tasks-input-img-grid" role="list" aria-label="Ảnh Giám đốc đính kèm">
          {imageRefs.map((ref) => {
            const displayName = formatInputFileName(ref);
            const state = imageStates[ref] || { status: 'loading' };

            return (
              <div
                key={ref}
                className="tasks-input-img-card"
                role="listitem"
                data-testid="task-input-image-item"
              >
                {state.status === 'ready' && state.blobUrl ? (
                  <button
                    type="button"
                    className="tasks-input-thumb-btn"
                    title={`Bấm để xem ảnh ${displayName}`}
                    aria-label={`Xem ảnh ${displayName}`}
                    onClick={() => setLightboxRef(ref)}
                  >
                    <img
                      src={state.blobUrl}
                      alt={displayName}
                      className="tasks-input-thumb"
                    />
                    <span className="tasks-input-zoom-badge" aria-hidden="true">
                      <Maximize2 style={{ width: 12, height: 12 }} />
                    </span>
                  </button>
                ) : state.status === 'error' ? (
                  <div className="tasks-input-thumb-fallback is-error" title={state.error}>
                    <AlertCircle style={{ width: 18, height: 18 }} />
                    <span>Không tải được ảnh</span>
                  </div>
                ) : (
                  <div className="tasks-input-thumb-fallback" aria-label={`Đang tải ${displayName}`}>
                    <Loader2 className="spin" style={{ width: 18, height: 18 }} />
                    <span>Đang tải...</span>
                  </div>
                )}

                <div className="tasks-input-img-foot">
                  <span className="tasks-input-caption" title={displayName}>
                    <ImageIcon style={{ width: 12, height: 12, flex: 'none' }} />
                    <span className="truncate">{displayName}</span>
                  </span>
                  <button
                    type="button"
                    className="tasks-input-icon-dl"
                    title={`Tải xuống ${displayName}`}
                    aria-label={`Tải xuống ${displayName}`}
                    disabled={downloadingRef === ref}
                    onClick={() => handleDownload(ref)}
                  >
                    <Download style={{ width: 13, height: 13 }} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {otherRefs.length > 0 && (
        <div className="tasks-input-file-list" role="list" aria-label="Tệp tài liệu Giám đốc đính kèm">
          {otherRefs.map((ref) => {
            const displayName = formatInputFileName(ref);
            const isDownloading = downloadingRef === ref;

            return (
              <div
                key={ref}
                className="tasks-input-file-row"
                role="listitem"
                data-testid="task-input-file-item"
              >
                <div className="tasks-input-file-info">
                  <span className="tasks-input-file-ico" aria-hidden="true">
                    <FileText style={{ width: 15, height: 15 }} />
                  </span>
                  <span className="tasks-input-file-name" title={displayName}>
                    {displayName}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn ghost sm tasks-input-dl-btn"
                  disabled={isDownloading}
                  onClick={() => handleDownload(ref)}
                >
                  {isDownloading ? (
                    <Loader2 className="spin" style={{ width: 13, height: 13 }} />
                  ) : (
                    <Download style={{ width: 13, height: 13 }} />
                  )}
                  {isDownloading ? 'Đang tải...' : 'Tải xuống'}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {lightboxRef &&
        lightboxEntry?.status === 'ready' &&
        lightboxEntry.blobUrl &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="sg-att-lightbox"
            role="dialog"
            aria-modal="true"
            aria-label={`Xem ảnh ${lightboxName}`}
            data-testid="task-input-lightbox"
            onClick={() => setLightboxRef(null)}
          >
            <div className="sg-att-lightbox-box" onClick={(e) => e.stopPropagation()}>
              <div className="sg-att-lightbox-head">
                <span className="truncate" title={lightboxName}>
                  {lightboxName}
                </span>
                <div className="row" style={{ gap: 6, flex: 'none' }}>
                  <button
                    type="button"
                    className="btn ghost sm"
                    onClick={() => handleDownload(lightboxRef)}
                  >
                    <Download style={{ width: 13, height: 13 }} />
                    Tải xuống
                  </button>
                  <button
                    type="button"
                    className="sg-att-lightbox-close"
                    aria-label="Đóng xem ảnh"
                    onClick={() => setLightboxRef(null)}
                  >
                    <X style={{ width: 16, height: 16 }} />
                  </button>
                </div>
              </div>
              <img
                src={lightboxEntry.blobUrl}
                alt={lightboxName}
                className="sg-att-lightbox-img"
              />
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
