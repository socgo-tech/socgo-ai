import { repo } from '../db/index.js';
import { getPool } from '../db/pgClient.js';
import { decideApproval } from '../routes/approvals.js';
import { broadcastRealtime } from './realtime.js';
import { logInfo, logWarn } from './logger.js';
import { readEmergencyStopState } from '../emergency/emergencyService.js';
import {
  detectInternalInstructionsInSnapshot,
  resolveStoredApprovalRecord,
} from '../policy/approvalBinding.js';

/**
 * Chế độ Tự động phê duyệt khi Giám đốc không phản hồi:
 * - auto_approve_all = false: tắt hoàn toàn, mọi yêu cầu chờ Giám đốc duyệt thủ công.
 * - auto_approve_all = true:
 *   + auto_approve_scope = 'full': TỰ DUYỆT TOÀN BỘ — duyệt ngay lập tức mọi kế hoạch/phiếu đỏ/chiến dịch, không hiện popup duyệt lại.
 *   + auto_approve_scope = 'all' (Đỏ + Vàng) hoặc 'yellow_only' (chỉ tự duyệt Vàng, Đỏ luôn chờ Giám đốc).
 *   + auto_approve_delay_minutes = 0: duyệt ngay sau vài giây (MIN_AGE_MS); > 0: duyệt tự động sau đúng số phút không phản hồi.
 */
const MIN_AGE_MS = 3_000; // chờ nơi tạo phê duyệt cập nhật xong phiếu liên quan
const INTERVAL_MS = 10_000;
let running = false;
let timer: NodeJS.Timeout | null = null;

export function normalizeAutoApproveScope(scope?: string | null): 'all' | 'yellow_only' | 'full' {
  if (scope === 'yellow_only') return 'yellow_only';
  if (scope === 'full') return 'full';
  return 'all';
}

export function isFullAutoApproveEnabled(settings: {
  auto_approve_all?: boolean;
  auto_approve_scope?: string | null;
}): boolean {
  return settings.auto_approve_all !== false && settings.auto_approve_scope === 'full';
}

export async function autoApproveIfFullMode(approvalId: string, reason?: string): Promise<boolean> {
  try {
    // Step 06/07.1: Full auto-approve NEVER overrides Emergency Stop (active or unverified!)
    const emergency = await readEmergencyStopState();
    if (emergency.state !== 'inactive') {
      logWarn('autoApproveIfFullMode bị chặn vì Dừng khẩn cấp đang bật hoặc chưa xác minh', {
        approvalId,
        state: emergency.state,
      });
      return false;
    }
    const settings = await repo.getSettings();
    if (!isFullAutoApproveEnabled(settings)) return false;

    // F01: Full auto-approve NEVER approves execution records with missing snapshot or leaked internal instructions
    const snapRec = await resolveStoredApprovalRecord(approvalId).catch(() => null);
    if (snapRec?.kind === 'execution') {
      if (!snapRec.snapshot || !snapRec.digest) {
        logWarn('autoApproveIfFullMode bị chặn vì thiếu snapshot thực thi hợp lệ', { approvalId });
        return false;
      }
      const leak = detectInternalInstructionsInSnapshot(snapRec.snapshot);
      if (!leak.clean) {
        logWarn('autoApproveIfFullMode bị chặn vì phát hiện chỉ dẫn nội bộ trong nội dung xuất bản', {
          approvalId,
          signals: leak.matchedSignals,
        });
        return false;
      }
    }

    await decideApproval(
      approvalId,
      'approved',
      reason || 'Tự duyệt toàn bộ đang bật — hệ thống tự phê duyệt ngay, không hiển thị chờ duyệt lại.',
      { id: 'system_auto_approve', name: 'Chính sách Tự động phê duyệt' },
    );
    return true;
  } catch (err) {
    logWarn('autoApproveIfFullMode lỗi', {
      approvalId,
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

function formatDelayLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} phút`;
  const hours = Math.floor(minutes / 60);
  const rem = minutes % 60;
  return rem > 0 ? `${hours} giờ ${rem} phút` : `${hours} giờ`;
}

export async function runAutoApproveTick(): Promise<number> {
  if (running) return 0;
  running = true;
  let count = 0;
  try {
    // Tự vá phiếu mức đỏ bị thiếu bản ghi approval (tránh treo im lặng ở QUEUED/PENDING_APPROVAL)
    try {
      const orphanRed = await getPool().query<{
        id: string;
        project_id: string;
        code: string;
        title: string;
        goal: string;
        expected_output: string;
      }>(
        `SELECT t.id, t.project_id, t.code, t.title, t.goal, t.expected_output
           FROM public.tasks t
          WHERE t.autonomy = 'red'
            AND t.status IN ('QUEUED', 'PENDING_APPROVAL')
            AND NOT EXISTS (SELECT 1 FROM public.approvals a WHERE a.task_id = t.id)
          LIMIT 10`
      );
      for (const t of orphanRed.rows) {
        const appr = await repo.createApproval({
          project_id: t.project_id,
          task_id: t.id,
          title: `Duyệt thực thi mức đỏ: ${t.code} – ${t.title}`.slice(0, 180),
          content: `${t.goal || ''}\nĐầu ra kỳ vọng: ${t.expected_output || ''}`.trim().slice(0, 1000),
          level: 'red',
        });
        broadcastRealtime('approvals', 'INSERT', appr.id);
        logInfo('Auto-heal: tạo bản ghi phê duyệt cho phiếu mức đỏ bị thiếu', {
          taskCode: t.code,
          approvalId: appr.id,
        });
      }
    } catch {
      // ignore self-heal error
    }

    const settings = await repo.getSettings();
    if (settings.auto_approve_all === false) return 0;
    // Step 06/07.1: Auto-approve scheduler NEVER overrides Emergency Stop (active or unverified!)
    const emergency = await readEmergencyStopState();
    if (emergency.state !== 'inactive') return 0;

    const delayMinutes = Math.max(0, Math.floor(Number(settings.auto_approve_delay_minutes ?? 0) || 0));
    const scope = normalizeAutoApproveScope(settings.auto_approve_scope);
    const isFull = scope === 'full';
    const requiredAgeMs = isFull ? 0 : delayMinutes > 0 ? delayMinutes * 60_000 : MIN_AGE_MS;

    const pending = await repo.listApprovals({ status: 'pending' });
    const now = Date.now();
    // Cũ trước, mới sau: kế hoạch được duyệt trước khi duyệt phiếu con.
    const due = pending
      .filter((a) => {
        if (scope === 'yellow_only' && a.level === 'red') return false;
        return now - new Date(a.created_at).getTime() >= requiredAgeMs;
      })
      .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());

    const autoNote = isFull
      ? 'Tự duyệt toàn bộ đang bật — hệ thống tự phê duyệt ngay, không cần duyệt lại.'
      : delayMinutes > 0
      ? `Tự động duyệt sau ${formatDelayLabel(delayMinutes)} Giám đốc không phản hồi.`
      : 'Tự động duyệt ngay (chế độ Tự động duyệt đang bật).';

    for (const a of due) {
      try {
        const snapRec = await resolveStoredApprovalRecord(a.id).catch(() => null);
        if (snapRec?.kind === 'execution') {
          if (!snapRec.snapshot || !snapRec.digest) continue;
          if (!detectInternalInstructionsInSnapshot(snapRec.snapshot).clean) continue;
        }
        await decideApproval(a.id, 'approved', autoNote, {
          id: 'system_auto_approve',
          name: 'Chính sách Tự động phê duyệt',
        });
        count += 1;
        logInfo('Auto-approve: đã duyệt', {
          approvalId: a.id,
          title: a.title,
          level: a.level,
          delayMinutes,
          scope,
        });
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
