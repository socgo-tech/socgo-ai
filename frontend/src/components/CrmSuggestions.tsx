import { useMemo, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/context/ToastContext';

type Suggestion = { code: string; label?: '' | 'Hot' | 'Warm' | 'Cool'; stage_number?: number; note?: string };

const BLOCK_RE = /```\s*crm-actions\s*([\s\S]*?)```/i;

function parseSuggestions(text: string): Suggestion[] {
  const m = BLOCK_RE.exec(text || '');
  if (!m) return [];
  try {
    const raw = JSON.parse(m[1].trim());
    if (!Array.isArray(raw)) return [];
    const out: Suggestion[] = [];
    for (const r of raw.slice(0, 200)) {
      if (!r || typeof r.code !== 'string' || !r.code.trim()) continue;
      const item: Suggestion = { code: r.code.trim() };
      if (['Hot', 'Warm', 'Cool', ''].includes(r.label)) item.label = r.label;
      const st = Number(r.stage_number);
      if (Number.isInteger(st) && st >= 1 && st <= 6) item.stage_number = st;
      if (typeof r.note === 'string' && r.note.trim()) item.note = r.note.trim().slice(0, 500);
      if (item.label !== undefined || item.stage_number !== undefined || item.note) out.push(item);
    }
    return out;
  } catch {
    return [];
  }
}

/** Hiện đề xuất cập nhật CRM của AI (khối ```crm-actions```) và cho Giám đốc duyệt trước khi ghi vào hồ sơ khách. */
export function CrmSuggestions({ outputText }: { outputText?: string | null }) {
  const { showToast } = useToast();
  const items = useMemo(() => parseSuggestions(outputText || ''), [outputText]);
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  if (items.length === 0) return null;

  const apply = async () => {
    if (!armed) {
      setArmed(true);
      return;
    }
    setBusy(true);
    try {
      const res = await api.crmApplySuggestions(items);
      const extra = [
        res.notFound.length ? `không thấy mã: ${res.notFound.slice(0, 5).join(', ')}` : '',
        res.failed.length ? `lỗi: ${res.failed.slice(0, 5).join(', ')}` : '',
      ]
        .filter(Boolean)
        .join('; ');
      showToast(`Đã áp dụng ${res.applied}/${items.length} đề xuất vào CRM${extra ? ` (${extra})` : ''}.`);
      setDone(true);
      setArmed(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể áp dụng đề xuất vào CRM.');
      setArmed(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="tasks-spec-block" style={{ border: '1px solid #bfdbfe', background: '#eff6ff', borderRadius: 10, padding: 10 }}>
      <h4 className="row" style={{ gap: 6 }}>
        <Sparkles style={{ width: 14, height: 14 }} />
        AI đề xuất cập nhật CRM ({items.length} khách)
      </h4>
      <div className="stack" style={{ gap: 4, maxHeight: 180, overflowY: 'auto' }}>
        {items.map((it) => (
          <div key={it.code} className="small">
            <strong>{it.code}</strong>
            {it.label !== undefined && <> · nhãn {it.label || '(bỏ nhãn)'}</>}
            {it.stage_number !== undefined && <> · chặng {it.stage_number}</>}
            {it.note && <span className="muted"> · {it.note}</span>}
          </div>
        ))}
      </div>
      <div className="row" style={{ marginTop: 8, gap: 8 }}>
        <button
          type="button"
          className={`btn sm ${armed ? 'danger' : 'primary'}`}
          disabled={busy || done}
          onClick={apply}
        >
          {done ? 'Đã áp dụng' : armed ? `Bấm lần nữa để ghi ${items.length} đề xuất vào CRM` : 'Duyệt & áp dụng vào CRM'}
        </button>
        <span className="tiny muted">AI chỉ đề xuất, dữ liệu khách chỉ đổi khi anh duyệt.</span>
      </div>
    </div>
  );
}
