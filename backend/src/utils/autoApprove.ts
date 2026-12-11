import { repo } from '../db/index.js';
import { decideApproval } from '../routes/approvals.js';
import { logInfo, logWarn } from './logger.js';

/**
 * Chế độ "Tự động duyệt tất cả" (company_settings.auto_approve_all).
 * Bật: mọi yêu cầu phê duyệt đang chờ (kể cả mức đỏ) được duyệt tự động sau vài giây,
 * đi qua đúng luồng như khi Giám đốc bấm Duyệt (mở khóa phiếu, tạo phiếu từ kế hoạch, chạy chiến dịch...).
 */
const MIN_AGE_MS = 3_000; // chờ nơi tạo phê duyệt cập nhật xong phiếu liên quan
const INTERVAL_MS = 10_000;
let running = false;
let timer: NodeJS.Timeout | null = null;

export async function runAutoApproveTick(): Promise<number> {
  if (running) return 0;
  running = true;
  let count = 0;
  try {
    const settings = await repo.getSettings();
    if ((settings as { auto_approve_all?: boolean }).auto_approve_all === false) return 0;
    const pending = await repo.listApprovals({ status: 'pending' });
    const now = Date.now();
    // Cũ trước, mới sau: kế hoạch được duyệt trước khi duyệt phiếu con.
    const due = pending
      .filter((a) => now - new Date(a.created_at).getTime() >= MIN_AGE_MS)
      .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
    for (const a of due) {
      try {
        await decideApproval(a.id, 'approved', 'Tự động duyệt (chế độ Tự động duyệt tất cả đang bật).');
        count += 1;
        logInfo('Auto-approve: đã duyệt', { approvalId: a.id, title: a.title, level: a.level });
      } catch (err) {
        logWarn('Auto-approve: lỗi khi duyệt', {
          approvalId: a.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  } catch (err) {
    logWarn('Auto-approve tick lỗi', { error: err instanceof Error ? err.message : String(err) });
  } finally {
    running = false;
  }
  return count;
}

export function startAutoApprover() {
  if (timer) return;
  timer = setInterval(() => void runAutoApproveTick(), INTERVAL_MS);
  void runAutoApproveTick();
}
