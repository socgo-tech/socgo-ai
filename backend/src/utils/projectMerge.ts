// Chống nhân đôi dự án (anh Hải 12/12: "a giao 1 dự án, lại nhân thành 3").
// Khi Giám đốc nhắn tiếp về một việc đang chạy (đổi deadline, giục "làm luôn", "gửi luôn đi"…),
// CEO có thể lập lại kế hoạch gần giống. Kế hoạch đó phải CẬP NHẬT dự án đang mở, không tạo dự án mới.
import type { Project, Task } from '../types.js';

export function normalizeViText(text: string): string {
  return String(text || '')
    .toLocaleLowerCase('vi')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd');
}

// Từ chung chung / chỉ về hạn chót, không giúp phân biệt việc này với việc khác.
const STOP = new Set([
  'va', 'cho', 'cua', 'voi', 'tu', 'toi', 'den', 'trong', 'mot', '1', 'cac', 'nhung', 'la', 'de', 've', 'theo',
  'lam', 'gap', 'ngay', 'luon', 'phut', 'gio', 'hom', 'nay', 'mai', 'han', 'deadline', 'xong', 'truoc',
  'anh', 'em', 'giam', 'doc', 'kh', 'sg', 'prj', 'du', 'an', 'ke', 'hoach', 'giao', 'thay', 'doi', 'moi',
]);

export function titleTokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of normalizeViText(text).split(/[^a-z0-9]+/)) {
    if (!w || STOP.has(w)) continue;
    if (w.length < 2 && !/\d/.test(w)) continue;
    out.add(w);
  }
  return out;
}

/** Độ giống tiêu đề: số từ chung / số từ của tiêu đề ngắn hơn (0..1), cần ≥3 từ chung. */
export function titleSimilarity(a: string, b: string): number {
  const A = titleTokens(a);
  const B = titleTokens(b);
  if (A.size === 0 || B.size === 0) return 0;
  let common = 0;
  for (const w of A) if (B.has(w)) common++;
  if (common < Math.min(3, A.size, B.size)) return 0;
  return common / Math.min(A.size, B.size);
}

const PROJECT_MATCH = 0.7;
const TASK_MATCH = 0.6;
const RECENT_HOURS = 24;

/** Dự án đang chạy, tạo trong 24h gần đây, trùng tên với kế hoạch mới → trả về để gộp vào. */
export function findDuplicateProject(projects: Project[], planTitle: string, now = Date.now()): Project | null {
  let best: { p: Project; s: number } | null = null;
  for (const p of projects) {
    if (p.status !== 'active') continue;
    const age = now - new Date(p.created_at).getTime();
    if (!(age >= 0 && age <= RECENT_HOURS * 3600_000)) continue;
    const s = titleSimilarity(planTitle, p.name);
    if (s >= PROJECT_MATCH && (!best || s > best.s)) best = { p, s };
  }
  return best?.p ?? null;
}

export function findProjectByCode(projects: Project[], code: unknown): Project | null {
  const c = String(code || '').trim().toUpperCase();
  if (!/^PRJ-\d+$/.test(c)) return null;
  return projects.find((p) => String(p.code).toUpperCase() === c) || null;
}

/** Phiếu đã có trong dự án làm cùng việc với phiếu kế hoạch mới (để không tạo phiếu trùng). */
export function findSimilarTask(tasks: Task[], title: string, exclude: Set<string>): Task | null {
  let best: { t: Task; s: number } | null = null;
  for (const t of tasks) {
    if (exclude.has(t.id)) continue;
    const s = titleSimilarity(title, t.title);
    if (s >= TASK_MATCH && (!best || s > best.s)) best = { t, s };
  }
  return best?.t ?? null;
}

/** Hạn chót của kế hoạch = due_date của plan, hoặc hạn muộn nhất trong các phiếu. */
export function planDueDate(plan: { due_date?: string | null; tasks?: { due_date?: string | null }[] } | null | undefined): string | null {
  const ok = (d: unknown) => (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}/.test(d) ? d.slice(0, 10) : null);
  const direct = ok(plan?.due_date);
  if (direct) return direct;
  const all = (plan?.tasks || []).map((t) => ok(t.due_date)).filter((d): d is string => Boolean(d));
  return all.length > 0 ? all.sort().at(-1)! : null;
}
