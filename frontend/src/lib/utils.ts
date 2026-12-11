import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { ApprovalStatus, AutonomyLevel, KnowledgeLayer, TaskStatus } from '@/types';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function normalizeVi(text: string): string {
  return text
    .toLocaleLowerCase('vi')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd');
}

export function formatDateVi(isoOrDate?: string | null): string {
  if (!isoOrDate) return 'Chưa đặt hạn';
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return isoOrDate;
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

export function formatTimeVi(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
}

export function formatShortDateVi(isoOrDate?: string | null): string {
  if (!isoOrDate) return '—';
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return isoOrDate;
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${dd}/${mm}`;
}

export function formatVnd(amount: number): string {
  return `${amount.toLocaleString('vi-VN')} đ`;
}

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function getInitials(name: string): string {
  const cleaned = name.replace(/^AI\s+/i, '').trim();
  const parts = cleaned.split(/[\s/]+/).filter(Boolean);
  if (parts.length === 0) return 'AI';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

export type TaskLane = 'todo' | 'doing' | 'review' | 'rework' | 'done';

/**
 * Cột kanban của một phiếu. Phiếu đã bị trả về làm lại (rework_count > 0) nằm ở cột
 * "Làm lại" cho tới khi được nộp kiểm tra lại hoặc hoàn thành.
 */
export function getTaskLane(task: { status: string; rework_count?: number | null }): TaskLane {
  const base = (TASK_STATUS_META as Record<string, { lane: TaskLane }>)[task.status]?.lane ?? 'todo';
  if (base === 'review' || base === 'done') return base;
  if ((task.rework_count ?? 0) > 0) return 'rework';
  return base;
}

export const TASK_STATUS_META: Record<
  TaskStatus,
  { label: string; badge: string; lane: 'todo' | 'doing' | 'review' | 'rework' | 'done' }
> = {
  NEW: { label: 'Mới tạo', badge: '', lane: 'todo' },
  PLANNING: { label: 'Lập kế hoạch', badge: '', lane: 'todo' },
  PENDING_APPROVAL: { label: 'Chờ duyệt', badge: 'orange', lane: 'todo' },
  QUEUED: { label: 'Hàng đợi', badge: '', lane: 'todo' },
  IN_PROGRESS: { label: 'Đang xử lý', badge: 'blue', lane: 'doing' },
  BLOCKED: { label: 'Bị chặn', badge: 'red', lane: 'doing' },
  FAILED: { label: 'Thất bại', badge: 'red', lane: 'doing' },
  WAITING_ANTIGRAVITY: { label: 'Chờ Antigravity', badge: 'orange', lane: 'doing' },
  WAITING_CHATGPT: { label: 'Chờ ChatGPT', badge: 'orange', lane: 'doing' },
  REVIEWING: { label: 'Kiểm tra', badge: 'purple', lane: 'review' },
  CEO_REVIEW: { label: 'Chờ CEO kiểm tra', badge: 'purple', lane: 'review' },
  REWORK: { label: 'Làm lại', badge: 'yellow', lane: 'rework' },
  COMPLETED: { label: 'Hoàn thành', badge: 'green', lane: 'done' },
};

export const AUTONOMY_META: Record<AutonomyLevel, { label: string; desc: string; badge: string }> = {
  green: { label: 'Xanh', desc: 'Tự thực thi trong quyền đã cấp', badge: 'green' },
  yellow: { label: 'Vàng', desc: 'Cần duyệt khi mở quyền hoặc đổi phạm vi', badge: 'yellow' },
  red: { label: 'Đỏ', desc: 'Phê duyệt bắt buộc trước khi thực thi', badge: 'red' },
};

export const APPROVAL_STATUS_META: Record<ApprovalStatus, { label: string; badge: string }> = {
  pending: { label: 'Chờ duyệt', badge: 'orange' },
  approved: { label: 'Đã duyệt', badge: 'green' },
  changes_requested: { label: 'Yêu cầu sửa', badge: 'yellow' },
  rejected: { label: 'Từ chối', badge: 'red' },
};

export const KNOWLEDGE_LAYER_META: Record<
  KnowledgeLayer,
  { code: string; label: string; desc: string; badge: string }
> = {
  ceo: {
    code: '01',
    label: 'Tầng AI CEO',
    desc: 'Nguyên tắc điều phối, định hướng chiến lược và quyết định của AI CEO.',
    badge: 'blue',
  },
  company: {
    code: '02',
    label: 'Tầng Doanh nghiệp',
    desc: 'Chính sách, nhận diện thương hiệu và quy chuẩn chung toàn SocGO.',
    badge: 'orange',
  },
  project: {
    code: '03',
    label: 'Tầng Dự án',
    desc: 'Đặc tả, quyết định kỹ thuật, cột mốc và bài học theo từng dự án.',
    badge: 'green',
  },
  agent: {
    code: '04',
    label: 'Tầng Nhân sự AI',
    desc: 'Checklist chuyên môn, quy trình nghiệm thu của từng phòng/vai trò AI.',
    badge: 'purple',
  },
  task: {
    code: '05',
    label: 'Tầng Công việc',
    desc: 'Kinh nghiệm đúc rút từ từng phiếu giao việc và vòng nghiệm thu.',
    badge: 'yellow',
  },
  shared: {
    code: '06',
    label: 'Tầng Dùng chung',
    desc: 'Biểu mẫu, tài liệu tham khảo và tri thức chuẩn dùng chung toàn hệ thống.',
    badge: 'blue',
  },
  process: {
    code: '07',
    label: 'Tầng Quy trình',
    desc: 'Biên bản rút kinh nghiệm sau mỗi kế hoạch và đề xuất nâng cấp quy trình.',
    badge: 'purple',
  },
};


const SAFE_TAGS = new Set([
  'A', 'ABBR', 'B', 'BLOCKQUOTE', 'BR', 'CENTER', 'CODE', 'DIV', 'EM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HR',
  'I', 'IMG', 'LI', 'OL', 'P', 'PRE', 'SMALL', 'SPAN', 'STRONG', 'SUB', 'SUP', 'TABLE', 'TBODY', 'TD', 'TFOOT',
  'TH', 'THEAD', 'TR', 'U', 'UL',
]);
const DROP_WITH_CONTENT = new Set([
  'SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'FORM', 'SVG', 'MATH', 'BASE', 'TEMPLATE',
  'NOSCRIPT', 'INPUT', 'BUTTON', 'TEXTAREA', 'SELECT', 'VIDEO', 'AUDIO', 'CANVAS',
]);
const SAFE_ATTRS = new Set(['href', 'src', 'alt', 'title', 'colspan', 'rowspan', 'width', 'height', 'align', 'style']);

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] as string);
}

/** Làm sạch HTML của email (đặc biệt email khách gửi đến) để không chạy được mã độc trong phiên đăng nhập. */
export function sanitizeEmailHtml(html: string): string {
  if (!html) return '';
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const walk = (node: Element) => {
    for (const child of Array.from(node.children)) {
      const tag = child.tagName.toUpperCase();
      if (DROP_WITH_CONTENT.has(tag)) {
        child.remove();
        continue;
      }
      walk(child);
      if (!SAFE_TAGS.has(tag)) {
        child.replaceWith(...Array.from(child.childNodes));
        continue;
      }
      for (const attr of Array.from(child.attributes)) {
        const name = attr.name.toLowerCase();
        const value = attr.value.trim();
        if (!SAFE_ATTRS.has(name) || name.startsWith('on')) {
          child.removeAttribute(attr.name);
        } else if ((name === 'href' || name === 'src') && !/^(https?:|mailto:|tel:)/i.test(value)) {
          child.removeAttribute(attr.name);
        } else if (name === 'style' && /url\(|expression|javascript:|@import|position\s*:\s*(fixed|absolute)/i.test(value)) {
          child.removeAttribute(attr.name);
        }
      }
      if (tag === 'A') {
        child.setAttribute('target', '_blank');
        child.setAttribute('rel', 'noopener noreferrer nofollow');
      }
      if (tag === 'IMG') child.setAttribute('referrerpolicy', 'no-referrer');
    }
  };
  walk(doc.body);
  return doc.body.innerHTML;
}
