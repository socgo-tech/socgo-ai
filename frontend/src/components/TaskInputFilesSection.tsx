import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Download,
  FileText,
  Image as ImageIcon,
  Loader2,
  Paperclip,
  RefreshCw,
  X,
  ZoomIn,
} from 'lucide-react';
import { API_BASE, getStoredToken } from '@/lib/api';
import { ALLOWED_IMAGE_EXTENSIONS, getFileExtension } from '@/lib/attachments';
import { useToast } from '@/context/ToastContext';

interface TaskInputFilesSectionProps {
  inputFiles?: string[] | null;
}

interface ParsedInputFile {
  ref: string;
  displayName: string;
  isImage: boolean;
}

interface ImageLoadState {
  status: 'loading' | 'ready' | 'error';
  blobUrl?: string;
}

export function normalizeUploadRef(ref: string): string {
  return ref
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/?uploads\//i, '')
    .replace(/^\/+/, '');
}

export function buildUploadUrl(ref: string): string {
  const normalized = normalizeUploadRef(ref);
  const encodedPath = normalized
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  const relativePath = `/uploads/${encodedPath}`;

  if (/^https?:\/\//i.test(API_BASE)) {
    try {
      return `${new URL(API_BASE).origin}${relativePath}`;
    } catch {
      return relativePath;
    }
  }
  return relativePath;
}

export function formatInputFileName(ref: string): string {
  const normalized = normalizeUploadRef(ref);
  const segments = normalized.split(/[\\/]/).filter(Boolean);
  const base = segments[segments.length - 1] || normalized;
  const stripped = base.replace(/^\d{10,}-/, '');
  return stripped || base;
}

export function isImageUploadRef(ref: string): boolean {
  const ext = getFileExtension(formatInputFileName(ref));
  return ext !== '' && ALLOWED_IMAGE_EXTENSIONS.has(ext);
}

async function fetchUploadBlob(
  ref: string,
  options?: { signal?: AbortSignal; expectImage?: boolean }
): Promise<Blob> {
  const token = getStoredToken();
  const headers: Record<string, string> = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(buildUploadUrl(ref), {
    method: 'GET',
    headers,
    signal: options?.signal,
  });

  if (!res.ok) {
    throw new Error(`Không thể tải tệp (HTTP ${res.status})`);
  }

  if (options?.expectImage) {
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType && !contentType.startsWith('image/') && !contentType.startsWith('application/octet-stream')) {
      throw new Error('Phản hồi máy chủ không phải dữ liệu ảnh hợp lệ.');
    }
  }

  return res.blob();
}

function triggerBlobDownload(blobUrl: string, fileName: string) {
  const link = document.createElement('a');
  link.href = blobUrl;
  link.download = fileName;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export function TaskInputFilesSection({ inputFiles }: TaskInputFilesSectionProps) {
  const { showToast } = useToast();

  const items = useMemo<ParsedInputFile[]>(() => {
    if (!Array.isArray(inputFiles)) return [];
    const seen = new Set<string>();
    const parsed: ParsedInputFile[] = [];

    for (const raw of inputFiles) {
      if (typeof raw !== 'string') continue;
      const trimmed = raw.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      parsed.push({
        ref: trimmed,
        displayName: formatInputFileName(trimmed),
        isImage: isImageUploadRef(trimmed),
      });
    }
    return parsed;
  }, [inputFiles]);

  const filesKey = useMemo(() => items.map((item) => item.ref).join('\0'), [items]);
  const imageItems = useMemo(() => items.filter((item) => item.isImage), [items]);
  const otherItems = useMemo(() => items.filter((item) => !item.isImage), [items]);

  const [imageStates, setImageStates] = useState<Record<string, ImageLoadState>>({});
  const [downloadingRef, setDownloadingRef] = useState<string | null>(null);
  const [lightboxItem, setLightboxItem] = useState<ParsedInputFile | null>(null);

  const blobUrlsRef = useRef<Map<string, string>>(new Map());
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadImageRef = useCallback(async (ref: string, signal?: AbortSignal) => {
    setImageStates((prev) => ({ ...prev, [ref]: { status: 'loading' } }));
    try {
      const blob = await fetchUploadBlob(ref, { signal, expectImage: true });
      const objectUrl = URL.createObjectURL(blob);

      if (signal?.aborted || !mountedRef.current) {
        URL.revokeObjectURL(objectUrl);
        return;
      }

      const prevUrl = blobUrlsRef.current.get(ref);
      if (prevUrl) {
        URL.revokeObjectURL(prevUrl);
      }
      blobUrlsRef.current.set(ref, objectUrl);

      setImageStates((prev) => ({
        ...prev,
        [ref]: { status: 'ready', blobUrl: objectUrl },
      }));
    } catch {
      if (signal?.aborted || !mountedRef.current) return;
      setImageStates((prev) => ({
        ...prev,
        [ref]: { status: 'error' },
      }));
    }
  }, []);

  useEffect(() => {
    setLightboxItem(null);

    if (imageItems.length === 0) {
      blobUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      blobUrlsRef.current.clear();
      setImageStates({});
      return;
    }

    const controller = new AbortController();
    const initialStates: Record<string, ImageLoadState> = {};
    for (const item of imageItems) {
      initialStates[item.ref] = { status: 'loading' };
    }
    setImageStates(initialStates);

    for (const item of imageItems) {
      void loadImageRef(item.ref, controller.signal);
    }

    return () => {
      controller.abort();
      blobUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      blobUrlsRef.current.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filesKey, loadImageRef]);

  useEffect(() => {
    if (!lightboxItem) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxItem(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxItem]);

  const handleDownload = useCallback(
    async (item: ParsedInputFile) => {
      const cachedUrl = blobUrlsRef.current.get(item.ref);
      if (cachedUrl) {
        triggerBlobDownload(cachedUrl, item.displayName);
        return;
      }

      setDownloadingRef(item.ref);
      try {
        const blob = await fetchUploadBlob(item.ref);
        const objectUrl = URL.createObjectURL(blob);
        triggerBlobDownload(objectUrl, item.displayName);
        window.setTimeout(() => {
          URL.revokeObjectURL(objectUrl);
        }, 10_000);
      } catch (err) {
        showToast(err instanceof Error ? err.message : `Không thể tải tệp ${item.displayName}.`);
      } finally {
        if (mountedRef.current) {
          setDownloadingRef((curr) => (curr === item.ref ? null : curr));
        }
      }
    },
    [showToast]
  );

  if (items.length === 0) {
    return null;
  }

  const lightboxUrl = lightboxItem ? imageStates[lightboxItem.ref]?.blobUrl : undefined;

  return (
    <div className="tasks-spec-block" data-testid="task-input-files">
      <div className="between" style={{ gap: 8 }}>
        <h4 className="row" style={{ gap: 6 }}>
          <Paperclip style={{ width: 13, height: 13, color: 'var(--brand, #2563eb)' }} />
          Tệp Giám đốc đính kèm
        </h4>
        <span className="tiny muted">{items.length} tệp</span>
      </div>

      {imageItems.length > 0 && (
        <div className="task-input-img-grid" role="list" aria-label="Ảnh Giám đốc đính kèm">
          {imageItems.map((item) => {
            const state = imageStates[item.ref];
            const isReady = state?.status === 'ready' && Boolean(state.blobUrl);
            const isError = state?.status === 'error';

            return (
              <div
                key={item.ref}
                className="task-input-img-card"
                role="listitem"
                data-testid="task-input-image-item"
              >
                {isReady && state.blobUrl ? (
                  <button
                    type="button"
                    className="task-input-img-btn"
                    title={`Bấm để xem ảnh ${item.displayName}`}
                    aria-label={`Mở to ảnh ${item.displayName}`}
                    onClick={() => setLightboxItem(item)}
                  >
                    <img
                      src={state.blobUrl}
                      alt={item.displayName}
                      className="task-input-img-thumb"
                      onError={() =>
                        setImageStates((prev) => ({
                          ...prev,
                          [item.ref]: { status: 'error' },
                        }))
                      }
                    />
                    <span className="task-input-img-zoom" aria-hidden="true">
                      <ZoomIn style={{ width: 14, height: 14 }} />
                    </span>
                  </button>
                ) : isError ? (
                  <div className="task-input-img-fallback is-error">
                    <ImageIcon style={{ width: 18, height: 18 }} />
                    <span className="tiny">Không tải được ảnh</span>
                    <button
                      type="button"
                      className="btn ghost sm"
                      onClick={() => void loadImageRef(item.ref)}
                    >
                      <RefreshCw style={{ width: 12, height: 12 }} />
                      Thử lại
                    </button>
                  </div>
                ) : (
                  <div className="task-input-img-fallback" aria-busy="true">
                    <Loader2 className="task-input-spin" style={{ width: 18, height: 18 }} />
                    <span className="tiny muted">Đang tải ảnh...</span>
                  </div>
                )}

                <div className="task-input-img-foot">
                  <span className="task-input-img-name" title={item.displayName}>
                    {item.displayName}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {otherItems.length > 0 && (
        <div className="task-input-file-list" role="list" aria-label="Tài liệu Giám đốc đính kèm">
          {otherItems.map((item) => {
            const isDownloading = downloadingRef === item.ref;
            return (
              <div
                key={item.ref}
                className="task-input-file-row"
                role="listitem"
                data-testid="task-input-file-item"
              >
                <span className="task-input-file-ico" aria-hidden="true">
                  <FileText style={{ width: 16, height: 16 }} />
                </span>
                <span className="task-input-file-name" title={item.displayName}>
                  {item.displayName}
                </span>
                <button
                  type="button"
                  className="btn ghost sm task-input-file-dl"
                  disabled={isDownloading}
                  onClick={() => void handleDownload(item)}
                >
                  {isDownloading ? (
                    <Loader2 className="task-input-spin" style={{ width: 13, height: 13 }} />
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

      {lightboxItem &&
        lightboxUrl &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="sg-att-lightbox"
            role="dialog"
            aria-modal="true"
            aria-label={`Xem ảnh ${lightboxItem.displayName}`}
            onClick={() => setLightboxItem(null)}
          >
            <div className="sg-att-lightbox-box" onClick={(e) => e.stopPropagation()}>
              <div className="sg-att-lightbox-head">
                <span className="truncate" title={lightboxItem.displayName}>
                  {lightboxItem.displayName}
                </span>
                <div className="row" style={{ gap: 6, flex: 'none' }}>
                  <button
                    type="button"
                    className="btn ghost sm"
                    onClick={() => void handleDownload(lightboxItem)}
                  >
                    <Download style={{ width: 13, height: 13 }} />
                    Tải xuống
                  </button>
                  <button
                    type="button"
                    className="sg-att-lightbox-close"
                    aria-label="Đóng xem ảnh"
                    onClick={() => setLightboxItem(null)}
                  >
                    <X style={{ width: 16, height: 16 }} />
                  </button>
                </div>
              </div>
              <img
                src={lightboxUrl}
                alt={lightboxItem.displayName}
                className="sg-att-lightbox-img"
              />
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
