import { useCallback, useEffect, useState } from 'react';
import { Activity, Clock } from 'lucide-react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';

type QueueEtaData = Awaited<ReturnType<typeof api.getQueueEta>>;

const AI_SHORT_LABELS: Record<string, string> = {
  gemini: 'Gemini',
  codex: 'GPT',
  claude: 'Claude',
  happywan: 'HappyWan',
  flow: 'Flow',
  antigravity: 'Antigravity',
};

/** Thanh tiến độ hàng đợi Realtime (tự ẩn khi không có việc đang chờ/chạy). */
export function LiveQueueBar() {
  const [data, setData] = useState<QueueEtaData | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.getQueueEta();
      setData(res);
    } catch {
      // bỏ qua lỗi mạng thoáng qua
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useRealtime(['tasks', 'task_runs'], load, 350);

  if (!data || data.total_pending <= 0) return null;

  const activeChips = Object.entries(data.active_by_ai || {})
    .filter(([, count]) => count > 0)
    .map(([ai, count]) => `${AI_SHORT_LABELS[ai] || ai}: ${count}`);

  return (
    <div
      className="card"
      role="status"
      aria-live="polite"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: '8px 14px',
        padding: '9px 14px',
        marginBottom: 12,
        borderColor: 'rgba(37, 99, 235, 0.28)',
        background: 'linear-gradient(90deg, rgba(37, 99, 235, 0.06) 0%, var(--surface) 100%)',
        fontSize: 12.5,
      }}
    >
      <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}>
        <Activity style={{ width: 15, height: 15, color: '#2563eb', flexShrink: 0 }} />
        <span>
          Đang chạy <strong>{data.in_progress}</strong> việc · Chờ <strong>{data.queued}</strong> việc
        </span>
        {activeChips.length > 0 && (
          <span className="tiny muted">({activeChips.join(' · ')})</span>
        )}
        <div className="row wrap" style={{ gap: 5 }}>
          {data.lanes.fast > 0 && <span className="badge blue">Làn Nhanh: {data.lanes.fast}</span>}
          {data.lanes.deep > 0 && <span className="badge">Code/Sâu: {data.lanes.deep}</span>}
          {data.lanes.media > 0 && <span className="badge green">Media: {data.lanes.media}</span>}
        </div>
      </div>
      <div className="row" style={{ gap: 5, color: 'var(--ink)', fontWeight: 600 }}>
        <Clock style={{ width: 14, height: 14, color: '#2563eb' }} />
        <span>
          Dự kiến xong lúc {data.eta_vn_time} (~{Math.max(1, data.eta_minutes)} phút)
        </span>
      </div>
    </div>
  );
}
