export const MAX_ATTACHMENT_SIZE_MB = 10;
export const MAX_ATTACHMENT_SIZE_BYTES = MAX_ATTACHMENT_SIZE_MB * 1024 * 1024;
export const DEFAULT_MAX_ATTACHMENT_COUNT = 10;

export const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
]);

export const ALLOWED_IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);

export const ALLOWED_DOCUMENT_EXTENSIONS = new Set([
  'pdf',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'csv',
  'txt',
  'md',
  'json',
  'zip',
  'rar',
]);

export const ALLOWED_VIDEO_MIME_TYPES = new Set([
  'video/mp4',
  'video/webm',
  'video/quicktime',
]);

export const ALLOWED_VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mov']);

export type AttachmentValidationMode = 'general' | 'image' | 'social';
export type AttachmentInputSource = 'picker' | 'paste';

export interface ValidateAttachmentsOptions {
  existingCount?: number;
  maxCount?: number;
  maxSizeBytes?: number;
  mode?: AttachmentValidationMode;
  source?: AttachmentInputSource;
}

export interface ValidateAttachmentsResult {
  valid: File[];
  errors: string[];
}

export function getFileExtension(filename: string): string {
  const clean = filename.trim().toLowerCase();
  const lastDot = clean.lastIndexOf('.');
  if (lastDot < 0 || lastDot === clean.length - 1) return '';
  return clean.slice(lastDot + 1);
}

export function formatAttachmentSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function isAllowedImageFile(file: File): boolean {
  const mime = (file.type || '').toLowerCase().trim();
  const ext = getFileExtension(file.name);
  if (mime) {
    if (!ALLOWED_IMAGE_MIME_TYPES.has(mime)) return false;
    if (ext && !ALLOWED_IMAGE_EXTENSIONS.has(ext)) return false;
    return true;
  }
  return ext !== '' && ALLOWED_IMAGE_EXTENSIONS.has(ext);
}

export function isAllowedVideoFile(file: File): boolean {
  const mime = (file.type || '').toLowerCase().trim();
  const ext = getFileExtension(file.name);
  if (mime) {
    return ALLOWED_VIDEO_MIME_TYPES.has(mime);
  }
  return ext !== '' && ALLOWED_VIDEO_EXTENSIONS.has(ext);
}

export function isAllowedGeneralFile(file: File): boolean {
  if (isAllowedImageFile(file)) return true;
  const ext = getFileExtension(file.name);
  if (ext && ALLOWED_DOCUMENT_EXTENSIONS.has(ext)) return true;
  return false;
}

function extensionFromMime(mime: string): string {
  switch (mime.toLowerCase()) {
    case 'image/jpeg':
    case 'image/jpg':
      return 'jpg';
    case 'image/gif':
      return 'gif';
    case 'image/webp':
      return 'webp';
    case 'image/png':
      return 'png';
    default: {
      const sub = mime.split('/')[1]?.split('+')[0]?.replace(/[^a-z0-9]/gi, '').toLowerCase();
      return sub || 'bin';
    }
  }
}

function buildClipboardImageName(mime: string, index: number): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const ext = extensionFromMime(mime);
  const suffix = index > 0 ? `-${index + 1}` : '';
  return `anh-dan-${stamp}${suffix}.${ext}`;
}

function normalizeClipboardFile(file: File, index: number): File {
  const rawName = (file.name || '').trim();
  const lower = rawName.toLowerCase();
  const isGenericImageName =
    file.type.toLowerCase().startsWith('image/') &&
    (!rawName || lower === 'image.png' || lower === 'image.jpg' || lower === 'image.jpeg' || lower === 'blob');

  if (!isGenericImageName) return file;

  const normalizedName = buildClipboardImageName(file.type, index);
  try {
    return new File([file], normalizedName, {
      type: file.type,
      lastModified: file.lastModified || Date.now(),
    });
  } catch {
    return file;
  }
}

/**
 * Extracts file items from a paste ClipboardEvent's DataTransfer.
 * Returns an empty array for plain text / rich text pastes so normal typing/pasting is unaffected.
 */
export function extractClipboardFiles(clipboardData: DataTransfer | null): File[] {
  if (!clipboardData) return [];

  const extracted: File[] = [];
  const items = clipboardData.items;

  if (items && items.length > 0) {
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item && item.kind === 'file') {
        const file = item.getAsFile();
        if (file) extracted.push(file);
      }
    }
  }

  // Fallback for environments/synthetic events that populate clipboardData.files directly
  if (extracted.length === 0 && clipboardData.files && clipboardData.files.length > 0) {
    for (let i = 0; i < clipboardData.files.length; i += 1) {
      const file = clipboardData.files[i];
      if (file) extracted.push(file);
    }
  }

  return extracted.map((file, idx) => normalizeClipboardFile(file, idx));
}

export function validateAttachmentFiles(
  incoming: FileList | File[] | null,
  options: ValidateAttachmentsOptions = {}
): ValidateAttachmentsResult {
  if (!incoming) return { valid: [], errors: [] };

  const files = Array.from(incoming);
  if (files.length === 0) return { valid: [], errors: [] };

  const {
    existingCount = 0,
    maxCount = DEFAULT_MAX_ATTACHMENT_COUNT,
    maxSizeBytes = MAX_ATTACHMENT_SIZE_BYTES,
    mode = 'general',
    source = 'picker',
  } = options;

  const maxSizeMb = Math.round((maxSizeBytes / (1024 * 1024)) * 10) / 10;
  const valid: File[] = [];
  const errors: string[] = [];

  for (const file of files) {
    const label = file.name || 'tệp không tên';

    if (file.size === 0) {
      errors.push(`Tệp "${label}" rỗng (0 B), không thể đính kèm.`);
      continue;
    }

    if (file.size > maxSizeBytes) {
      errors.push(
        `Tệp "${label}" vượt quá dung lượng tối đa ${maxSizeMb}MB (hiện tại ${formatAttachmentSize(file.size)}).`
      );
      continue;
    }

    const effectiveMode: AttachmentValidationMode = source === 'paste' ? 'image' : mode;
    let formatOk = false;
    if (effectiveMode === 'image') {
      formatOk = isAllowedImageFile(file);
    } else if (effectiveMode === 'social') {
      formatOk = isAllowedImageFile(file) || isAllowedVideoFile(file);
    } else {
      formatOk = isAllowedGeneralFile(file);
    }

    if (!formatOk) {
      if (source === 'paste') {
        errors.push(
          `Định dạng tệp "${label}" không được hỗ trợ khi dán ảnh. Chỉ chấp nhận ảnh PNG, JPG, GIF, WEBP.`
        );
      } else if (effectiveMode === 'image') {
        errors.push(
          `Định dạng tệp "${label}" không được hỗ trợ. Chỉ chấp nhận ảnh PNG, JPG, GIF, WEBP.`
        );
      } else if (effectiveMode === 'social') {
        errors.push(
          `Định dạng tệp "${label}" không được hỗ trợ. Chỉ chấp nhận ảnh (PNG, JPG, GIF, WEBP) hoặc video (MP4, WebM, MOV).`
        );
      } else {
        errors.push(
          `Định dạng tệp "${label}" không được hỗ trợ. Chỉ chấp nhận ảnh (PNG, JPG, GIF, WEBP) và tài liệu (PDF, Word, Excel, PowerPoint, CSV, TXT, ZIP).`
        );
      }
      continue;
    }

    if (existingCount + valid.length >= maxCount) {
      errors.push(`Chỉ được đính kèm tối đa ${maxCount} tệp mỗi lần gửi.`);
      break;
    }

    valid.push(file);
  }

  return { valid, errors };
}
