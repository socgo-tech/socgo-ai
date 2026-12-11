import { useEffect, useState } from 'react';
import { CheckCircle2, Clock, Timer } from 'lucide-react';
import { getTaskLane, TASK_STATUS_META } from '@/lib/utils';
import type { Task, TaskStatus } from '@/types';

// Một đồng hồ chung cho cả trang: mọi thẻ cùng nhảy giây, không tạo hàng chục setInterval.
const listeners = new Set<(now: number) => void>();
let tickHandle: ReturnType<typeof setInterval> | null = null;

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    listeners.add(setNow);
    if (!tickHandle) {
      tickHandle = setInterval(() => {
        const t = Date.now();
        listeners.forEach((fn) => fn(t));
      }, 1000);
    }
    return () => {
      listeners.delete(setNow);
      if (listeners.size === 0 && tickHandle) {
        clearInterval(tickHandle);
        tickHandle = null;
      }
    };
  }, []);
  return now;
}

function toMs(iso?: string | null): number | null {
  if (!iso) return null;
  const v = new Date(iso).getTime();
  return Number.isNaN(v) ? null : v;
}

/** Thời điểm phiếu bước vào cột (nhãn tiến độ) hiện tại. */
export function getLaneStart(task: Task): number | null {
  const history = Array.isArray(task.status_history) ? task.status_history : [];
  const lane = getTaskLane(task);
  // Gán cột cho từng mốc lịch sử: từ lần REWORK đầu tiên trở đi, các trạng thái đang làm tính là cột "Làm lại"
  let reworked = false;
  const lanes = history.map((h) => {
    if (h.status === 'REWORK') reworked = true;
    return getTaskLane({ status: h.status, rework_count: reworked ? 1 : 0 });
  });
  let start: number | null = null;
  for (let i = history.length - 1; i >= 0; i--) {
    if (lanes[i] !== lane) break;
    start = toMs(history[i].at) ?? start;
  }
  return start ?? toMs(task.status_changed_at) ?? toMs(task.updated_at) ?? toMs(task.created_at);
}

export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (days > 0) return `${days} ngày ${pad(h)}:${pad(m)}:${pad(s)}`;
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

export function formatDurationVi(ms: number): string {
  const totalMin = Math.max(0, Math.floor(ms / 60000));
  const days = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;
  if (days > 0) return `${days} ngày ${h} giờ`;
  if (h > 0) return `${h} giờ ${m} phút`;
  if (m > 0) return `${m} phút`;
  return 'dưới 1 phút';
}

export function formatStamp(ms: number | null, opts?: { hideTodayDate?: boolean }): string {
  if (ms == null) return '—';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (opts?.hideTodayDate && d.toDateString() === new Date().toDateString()) return time;
  return `${time} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
}

/** Dòng thời gian trên thẻ kanban: giờ bắt đầu ở cột hiện tại + đồng hồ đếm. */
export function TaskCardTimer({ task }: { task: Task }) {
  const now = useNow();
  const isDone = task.status === 'COMPLETED';

  if (isDone) {
    const doneAt = toMs(task.completed_at) ?? toMs(task.status_changed_at) ?? toMs(task.updated_at);
    const createdAt = toMs(task.created_at);
    const total = doneAt != null && createdAt != null ? doneAt - createdAt : null;
    return (
      <div className="tasks-card-timer done" title="Thời điểm hoàn thành và tổng thời gian từ lúc tạo phiếu">
        <span className="tasks-card-timer-start">
          <CheckCircle2 style={{ width: 12, height: 12 }} />
          Xong {formatStamp(doneAt, { hideTodayDate: true })}
        </span>
        {total != null && <span className="tasks-card-timer-clock">Tổng {formatDurationVi(total)}</span>}
      </div>
    );
  }

  const start = getLaneStart(task);
  return (
    <div className="tasks-card-timer" title="Giờ bắt đầu ở trạng thái này và thời gian đã trôi qua">
      <span className="tasks-card-timer-start">
        <Clock style={{ width: 12, height: 12 }} />
        Bắt đầu {formatStamp(start, { hideTodayDate: true })}
      </span>
      {start != null && (
        <span className="tasks-card-timer-clock running">
          <Timer style={{ width: 11, height: 11 }} />
          {formatClock(now - start)}
        </span>
      )}
    </div>
  );
}

/** Bảng lịch sử thời gian theo từng trạng thái (trong ngăn chi tiết phiếu). */
export function TaskStatusTimeline({ task }: { task: Task }) {
  const now = useNow();
  const history = Array.isArray(task.status_history) ? task.status_history : [];
  if (history.length === 0) return null;
  const isDone = task.status === 'COMPLETED';

  return (
    <div className="tasks-timeline">
      <div className="tasks-timeline-head">Thời gian theo từng trạng thái</div>
      <table className="tasks-timeline-table">
        <thead>
          <tr>
            <th>Trạng thái</th>
            <th>Bắt đầu</th>
            <th>Thời gian</th>
          </tr>
        </thead>
        <tbody>
          {history.map((h, i) => {
            const start = toMs(h.at);
            const isLast = i === history.length - 1;
            const end = isLast ? (isDone ? null : now) : toMs(history[i + 1].at);
            const meta = TASK_STATUS_META[h.status as TaskStatus];
            return (
              <tr key={`${h.status}-${h.at}-${i}`} className={isLast && !isDone ? 'current' : ''}>
                <td>
                  <span className={`badge ${meta?.badge || ''}`}>{meta?.label || h.status}</span>
                </td>
                <td>
                  {formatStamp(start)}
                  {h.approx ? ' (ước tính)' : ''}
                </td>
                <td>
                  {isLast && isDone
                    ? 'Đã xong'
                    : start != null && end != null
                      ? isLast
                        ? formatClock(end - start)
                        : formatDurationVi(end - start)
                      : '—'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
