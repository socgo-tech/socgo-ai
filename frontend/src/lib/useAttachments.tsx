import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export const MAX_ATTACH_BYTES = 10 * 1024 * 1024; // 10MB / tệp
export const PASTE_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

export interface UseAttachmentsOptions {
  onError: (message: string) => void;
}

/**
 * Luồng đính kèm dùng chung: nút "Đính kèm" và dán ảnh Ctrl+V/Cmd+V đều đi qua addFiles.
 * Tệp dán (ảnh) bị kiểm tra định dạng + dung lượng; tệp chọn từ nút chỉ kiểm tra dung lượng.
 */
export function useAttachments({ onError }: UseAttachmentsOptions) {
  const [files, setFiles] = useState<File[]>([]);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const addFiles = useCallback((incoming: File[], opts?: { imagesOnly?: boolean }) => {
    const accepted: File[] = [];
    for (const f of incoming) {
      if (opts?.imagesOnly && !PASTE_IMAGE_TYPES.includes(f.type)) {
        onErrorRef.current(`Định dạng ảnh không được hỗ trợ (${f.type || 'không rõ'}). Chỉ nhận PNG, JPG, WEBP, GIF.`);
        continue;
      }
      if (f.size > MAX_ATTACH_BYTES) {
        onErrorRef.current(`Tệp "${f.name}" vượt quá giới hạn ${MAX_ATTACH_BYTES / 1024 / 1024}MB.`);
        continue;
      }
      accepted.push(f);
    }
    if (accepted.length > 0) setFiles((prev) => [...prev, ...accepted]);
  }, []);

  const removeFile = useCallback((idx: number) => setFiles((prev) => prev.filter((_, i) => i !== idx)), []);
  const clearFiles = useCallback(() => setFiles([]), []);

  /** Gắn vào onPaste của textarea. Chỉ chặn mặc định khi clipboard có ảnh; văn bản dán bình thường. */
  const handlePaste = useCallback(
    (e: React.ClipboardEvent) => {
      const items = Array.from(e.clipboardData?.items || []);
      const imgs = items
        .filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
        .map((it) => it.getAsFile())
        .filter((f): f is File => !!f);
      if (imgs.length === 0) return;
      if (!items.some((it) => it.kind === 'string' && it.type === 'text/plain')) e.preventDefault();
      const stamp = Date.now();
      addFiles(
        imgs.map((f, i) => {
          const ext = (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
          return new File([f], `anh-dan-${stamp}-${i + 1}.${ext}`, { type: f.type });
        }),
        { imagesOnly: true }
      );
    },
    [addFiles]
  );

  return { files, addFiles, removeFile, clearFiles, handlePaste };
}

/** Xem trước ảnh (thumbnail) hoặc tên tệp, kèm nút xóa. */
export function AttachmentPreview({ file, onRemove }: { file: File; onRemove: () => void }) {
  const isImage = file.type.startsWith('image/');
  const url = useMemo(() => (isImage ? URL.createObjectURL(file) : null), [file, isImage]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  return (
    <span className="ceo-att-chip" style={{ gap: 6 }}>
      {url && (
        <img src={url} alt={`Xem trước ${file.name}`} style={{ width: 36, height: 36, objectFit: 'cover', borderRadius: 6 }} />
      )}
      <span className="truncate" style={{ maxWidth: 160 }}>{file.name}</span>
      <button type="button" className="ceo-file-rm" aria-label={`Gỡ ${file.name}`} onClick={onRemove}>×</button>
    </span>
  );
}
