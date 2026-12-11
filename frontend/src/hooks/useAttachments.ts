import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';
import {
  DEFAULT_MAX_ATTACHMENT_COUNT,
  MAX_ATTACHMENT_SIZE_BYTES,
  extractClipboardFiles,
  isAllowedImageFile,
  validateAttachmentFiles,
  type AttachmentInputSource,
  type AttachmentValidationMode,
} from '@/lib/attachments';

export interface PendingAttachment {
  id: string;
  file: File;
  previewUrl: string | null;
  isImage: boolean;
  source: AttachmentInputSource;
}

export interface UseAttachmentsOptions {
  maxCount?: number;
  maxSizeBytes?: number;
  mode?: AttachmentValidationMode;
  onError?: (message: string) => void;
  onAdded?: (added: PendingAttachment[], source: AttachmentInputSource) => void;
}

let nextAttachmentSeq = 1;

function createAttachmentId(): string {
  nextAttachmentSeq += 1;
  return `att-${Date.now()}-${nextAttachmentSeq}`;
}

export function useAttachments(options: UseAttachmentsOptions = {}) {
  const {
    maxCount = DEFAULT_MAX_ATTACHMENT_COUNT,
    maxSizeBytes = MAX_ATTACHMENT_SIZE_BYTES,
    mode = 'general',
    onError,
    onAdded,
  } = options;

  const [items, setItems] = useState<PendingAttachment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const itemsRef = useRef<PendingAttachment[]>(items);
  itemsRef.current = items;

  const revokeUrl = useCallback((url: string | null) => {
    if (url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(url);
    }
  }, []);

  // Revoke all object URLs when component unmounts
  useEffect(() => {
    return () => {
      for (const item of itemsRef.current) {
        revokeUrl(item.previewUrl);
      }
    };
  }, [revokeUrl]);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  /**
   * Single unified entry point for BOTH file picker button and Ctrl+V/Cmd+V clipboard paste.
   */
  const addFiles = useCallback(
    (incoming: FileList | File[] | null, source: AttachmentInputSource = 'picker'): PendingAttachment[] => {
      const { valid, errors } = validateAttachmentFiles(incoming, {
        existingCount: itemsRef.current.length,
        maxCount,
        maxSizeBytes,
        mode,
        source,
      });

      if (errors.length > 0) {
        const message = errors[0];
        setError(message);
        onError?.(message);
      } else if (valid.length > 0) {
        setError(null);
      }

      if (valid.length === 0) return [];

      const created: PendingAttachment[] = valid.map((file) => {
        const isImage = isAllowedImageFile(file);
        const previewUrl =
          isImage && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
            ? URL.createObjectURL(file)
            : null;
        return {
          id: createAttachmentId(),
          file,
          previewUrl,
          isImage,
          source,
        };
      });

      setItems((prev) => [...prev, ...created]);
      onAdded?.(created, source);
      return created;
    },
    [maxCount, maxSizeBytes, mode, onAdded, onError]
  );

  const handlePaste = useCallback(
    (e: React.ClipboardEvent) => {
      const clipboardFiles = extractClipboardFiles(e.clipboardData);
      if (clipboardFiles.length === 0) {
        // Plain text paste — do not preventDefault, keep native browser behavior untouched.
        return;
      }
      e.preventDefault();
      addFiles(clipboardFiles, 'paste');
    },
    [addFiles]
  );

  const removeAttachment = useCallback(
    (id: string) => {
      setItems((prev) => {
        const target = prev.find((item) => item.id === id);
        if (target) revokeUrl(target.previewUrl);
        return prev.filter((item) => item.id !== id);
      });
    },
    [revokeUrl]
  );

  const clearAttachments = useCallback(() => {
    setItems((prev) => {
      for (const item of prev) {
        revokeUrl(item.previewUrl);
      }
      return [];
    });
    setError(null);
  }, [revokeUrl]);

  return {
    items,
    files: items.map((item) => item.file),
    error,
    clearError,
    addFiles,
    handlePaste,
    removeAttachment,
    clearAttachments,
  };
}
