import React from 'react';
import { Calendar } from 'lucide-react';

export type DatePreset = 'all' | 'today' | '7d' | '30d' | 'month' | 'custom';

export interface DateRangeValue {
  preset: DatePreset;
  from: string; // YYYY-MM-DD
  to: string;   // YYYY-MM-DD
}

export const INITIAL_DATE_RANGE: DateRangeValue = {
  preset: 'all',
  from: '',
  to: '',
};

export function isDateRangeActive(range: DateRangeValue): boolean {
  if (range.preset === 'all') return false;
  if (range.preset === 'custom') return Boolean(range.from || range.to);
  return true;
}

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
}

function endOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
}

export function matchesDateRange(
  dateStr: string | null | undefined,
  range: DateRangeValue
): boolean {
  if (!isDateRangeActive(range)) return true;
  if (!dateStr) return false;
  const dt = new Date(dateStr);
  if (Number.isNaN(dt.getTime())) return false;

  const now = new Date();
  const todayStart = startOfDay(now);
  const todayEnd = endOfDay(now);

  if (range.preset === 'today') {
    return dt >= todayStart && dt <= todayEnd;
  }
  if (range.preset === '7d') {
    const start = new Date(todayStart);
    start.setDate(start.getDate() - 6);
    return dt >= start && dt <= todayEnd;
  }
  if (range.preset === '30d') {
    const start = new Date(todayStart);
    start.setDate(start.getDate() - 29);
    return dt >= start && dt <= todayEnd;
  }
  if (range.preset === 'month') {
    const start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    return dt >= start && dt <= todayEnd;
  }
  if (range.preset === 'custom') {
    if (range.from) {
      const fromDt = new Date(`${range.from}T00:00:00`);
      if (!Number.isNaN(fromDt.getTime()) && dt < fromDt) return false;
    }
    if (range.to) {
      const toDt = new Date(`${range.to}T23:59:59.999`);
      if (!Number.isNaN(toDt.getTime()) && dt > toDt) return false;
    }
    return true;
  }
  return true;
}

export function DateRangeFilter({
  value,
  onChange,
  label = 'Lọc theo thời gian',
  compact = false,
}: {
  value: DateRangeValue;
  onChange: (next: DateRangeValue) => void;
  label?: string;
  compact?: boolean;
}) {
  return (
    <div className={`drf-wrap ${compact ? 'compact' : ''}`}>
      <div className="drf-select-box">
        <Calendar className="drf-ico" />
        <select
          className="tasks-select drf-select"
          aria-label={label}
          value={value.preset}
          onChange={(e) => {
            const preset = e.target.value as DatePreset;
            onChange({
              preset,
              from: preset === 'custom' ? value.from : '',
              to: preset === 'custom' ? value.to : '',
            });
          }}
        >
          <option value="all">Mọi thời gian</option>
          <option value="today">Hôm nay</option>
          <option value="7d">7 ngày qua</option>
          <option value="30d">30 ngày qua</option>
          <option value="month">Tháng này</option>
          <option value="custom">Tùy chọn ngày...</option>
        </select>
      </div>

      {value.preset === 'custom' && (
        <div className="drf-custom-dates">
          <input
            type="date"
            className="tasks-select drf-date-input"
            aria-label="Từ ngày"
            value={value.from}
            onChange={(e) => onChange({ ...value, from: e.target.value })}
          />
          <span className="tiny muted">→</span>
          <input
            type="date"
            className="tasks-select drf-date-input"
            aria-label="Đến ngày"
            value={value.to}
            onChange={(e) => onChange({ ...value, to: e.target.value })}
          />
        </div>
      )}
    </div>
  );
}
