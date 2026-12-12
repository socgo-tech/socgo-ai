import { recurringRepo } from './recurringRepo.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { isEmergencyStopActive } from '../emergency/emergencyService.js';

let running = false;

export async function runRecurringTaskTick(): Promise<void> {
  if (running) return;
  running = true;
  try {
    if (await isEmergencyStopActive()) return;
    const due = await recurringRepo.listDueTasks();
    for (const rt of due) {
      try {
        const res = await recurringRepo.executeRecurringTask(rt);
        if (res.ok) {
          logInfo(`Việc định kỳ "${rt.title}" đã tự động tạo phiếu`, {
            recurring_task_id: rt.id,
            project_id: res.project_id,
            task_id: res.task_id,
          });
        }
      } catch (err) {
        logWarn(`Lỗi khi chạy việc định kỳ "${rt.title}"`, {
          recurring_task_id: rt.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  } catch (err) {
    logWarn('Lỗi bộ hẹn giờ việc định kỳ', {
      error: err instanceof Error ? err.message : String(err),
    });
  } finally {
    running = false;
  }
}

export function startRecurringTaskScheduler() {
  // Chạy mỗi 60 giây theo yêu cầu
  setTimeout(() => void runRecurringTaskTick(), 15_000);
  const timer = setInterval(() => void runRecurringTaskTick(), 60_000);
  logInfo('Đã khởi động bộ hẹn giờ Việc định kỳ (chu kỳ 60 giây).');
  return () => clearInterval(timer);
}
