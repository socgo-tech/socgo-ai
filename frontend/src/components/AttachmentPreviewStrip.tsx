import { useState } from 'react';
import { AlertCircle, FileText, X } from 'lucide-react';
import { formatAttachmentSize } from '@/lib/attachments';
import type { PendingAttachment } from '@/hooks/useAttachments';

interface AttachmentPreviewStripProps {
  items: PendingAttachment[];
  error?: string | null;
  onRemove: (id: string) => void;
  onClearError?: () => void;
  compact?: boolean;
}

export function AttachmentPreviewStrip({
  items,
  error,
  onRemove,
  onClearError,
  compact = false,
}: AttachmentPreviewStripProps) {
  const [lightboxItem, setLightboxItem] = useState<PendingAttachment | null>(null);

  if (items.length === 0 && !error) return null;

  return (
    <div className={`sg-att-wrap ${compact ? 'compact' : ''}`} data-testid="attachment-preview-strip">
      {error && (
        <div className="sg-att-error" role="alert" data-testid="attachment-error">
          <AlertCircle className="sg-att-error-ico" aria-hidden="true" />
          <span className="sg-att-error-text">{error}</span>
          {onClearError && (
            <button
              type="button"
              className="sg-att-error-close"
              aria-label="Đóng thông báo lỗi đính kèm"
              onClick={onClearError}
            >
              <X style={{ width: 13, height: 13 }} />
            </button>
          )}
        </div>
      )}

      {items.length > 0 && (
        <div className="sg-att-strip" role="list" aria-label="Danh sách tệp đính kèm">
          {items.map((item) => (
            <div
              key={item.id}
              className={`sg-att-card ${item.isImage ? 'is-image' : 'is-file'}`}
              role="listitem"
              data-testid="attachment-item"
              data-source={item.source}
            >
              {item.isImage && item.previewUrl ? (
                <button
                  type="button"
                  className="sg-att-thumb-btn"
                  title={`Xem trước ${item.file.name}`}
                  aria-label={`Xem trước ảnh ${item.file.name}`}
                  onClick={() => setLightboxItem(item)}
                >
                  <img
                    src={item.previewUrl}
                    alt={item.file.name}
                    className="sg-att-thumb"
                    data-testid="attachment-image-preview"
                  />
                </button>
              ) : (
                <span className="sg-att-file-ico" aria-hidden="true">
                  <FileText style={{ width: 17, height: 17 }} />
                </span>
              )}

              <div className="sg-att-meta">
                <div className="sg-att-name" title={item.file.name}>
                  {item.file.name}
                </div>
                <div className="sg-att-sub">
                  <span>{formatAttachmentSize(item.file.size)}</span>
                  {item.source === 'paste' && <span className="sg-att-badge">Đã dán</span>}
                </div>
              </div>

              <button
                type="button"
                className="sg-att-rm"
                aria-label={`Xóa ${item.file.name}`}
                title={`Xóa ${item.file.name}`}
                data-testid="attachment-remove-btn"
                onClick={() => onRemove(item.id)}
              >
                <X style={{ width: 12, height: 12 }} />
              </button>
            </div>
          ))}
        </div>
      )}

      {lightboxItem && lightboxItem.previewUrl && (
        <div
          className="sg-att-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={`Xem trước ${lightboxItem.file.name}`}
          onClick={() => setLightboxItem(null)}
        >
          <div className="sg-att-lightbox-box" onClick={(e) => e.stopPropagation()}>
            <div className="sg-att-lightbox-head">
              <span className="truncate">{lightboxItem.file.name}</span>
              <button
                type="button"
                className="sg-att-lightbox-close"
                aria-label="Đóng xem trước ảnh"
                onClick={() => setLightboxItem(null)}
              >
                <X style={{ width: 16, height: 16 }} />
              </button>
            </div>
            <img
              src={lightboxItem.previewUrl}
              alt={lightboxItem.file.name}
              className="sg-att-lightbox-img"
            />
          </div>
        </div>
      )}
    </div>
  );
}
