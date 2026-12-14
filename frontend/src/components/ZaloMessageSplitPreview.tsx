import React, { useMemo, useRef, useState } from 'react';
import { Plus, Sparkles, X } from 'lucide-react';
import { previewPersonalizedMessage, splitZaloMessageParts } from '@/lib/zaloMessagePreview';

interface Props {
  value: string;
  onChange: (next: string) => void;
  sampleTargetName?: string;
  isFriendRequest?: boolean;
  maxParts?: number;
}

const DELIMITER = '\n---\n';

function parseEditableParts(value: string, maxParts: number): string[] {
  const normalized = (value || '').replace(/\r\n/g, '\n');
  if (!normalized.trim()) return [''];
  if (/\n[ \t]*-{3,}[ \t]*\n/.test(normalized)) {
    const parts = normalized.split(/\n[ \t]*-{3,}[ \t]*\n/);
    return parts.slice(0, maxParts);
  }
  return [normalized];
}

/**
 * Trình soạn tin nhắn Zalo trực quan theo từng bong bóng (Tin 1, Tin 2, Tin 3...):
 * - Gõ Enter trong mỗi ô chỉ xuống dòng bên trong chính tin đó.
 * - Bấm "+ Thêm tin ngắn tiếp theo" để tạo tin mới gửi nối tiếp cách nhau 2–5 giây như người bạn đang nhắn.
 * - Lưu tường minh bằng dấu phân cách `\n---\n`, không bao giờ tự cắt bừa văn bản dài.
 */
export function ZaloMultiMessageComposer({
  value,
  onChange,
  sampleTargetName,
  isFriendRequest = false,
  maxParts = 4,
}: Props) {
  const [activeIdx, setActiveIdx] = useState(0);
  const [sampleMode, setSampleMode] = useState<'person' | 'target' | 'org'>('person');
  const refs = useRef<Array<HTMLTextAreaElement | null>>([]);

  const parts = useMemo(() => parseEditableParts(value, maxParts), [value, maxParts]);
  const safeActiveIdx = Math.min(activeIdx, Math.max(0, parts.length - 1));

  const commitParts = (nextParts: string[]) => {
    if (nextParts.length <= 1) {
      onChange(nextParts[0] || '');
    } else {
      onChange(nextParts.join(DELIMITER));
    }
  };

  const updatePart = (idx: number, text: string) => {
    const next = [...parts];
    next[idx] = text;
    commitParts(next);
  };

  const addPart = () => {
    if (parts.length >= maxParts) return;
    const next = [...parts, ''];
    commitParts(next);
    const newIdx = next.length - 1;
    setActiveIdx(newIdx);
    requestAnimationFrame(() => refs.current[newIdx]?.focus());
  };

  const removePart = (idx: number) => {
    if (parts.length <= 1) return;
    const next = parts.filter((_, i) => i !== idx);
    commitParts(next);
    setActiveIdx(Math.max(0, idx - 1));
  };

  const insertToken = (snippet: string) => {
    const idx = safeActiveIdx;
    const el = refs.current[idx];
    const current = parts[idx] || '';
    if (!el) {
      updatePart(idx, `${current}${snippet}`);
      return;
    }
    const start = el.selectionStart ?? current.length;
    const end = el.selectionEnd ?? current.length;
    const nextText = current.slice(0, start) + snippet + current.slice(end);
    updatePart(idx, nextText);
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + snippet.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const sampleName =
    sampleMode === 'target' && sampleTargetName
      ? sampleTargetName
      : sampleMode === 'org'
        ? 'Khu Công Nghiệp Đông Mai'
        : 'Ngọc Anh';

  const previewParts = useMemo(() => {
    const nonEmpty = parts.map((p) => p.trim()).filter(Boolean);
    if (nonEmpty.length === 0) return [];
    if (nonEmpty.length === 1) {
      return splitZaloMessageParts(previewPersonalizedMessage(nonEmpty[0], sampleName), maxParts);
    }
    return nonEmpty.map((p) => previewPersonalizedMessage(p, sampleName));
  }, [parts, sampleName, maxParts]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {/* Danh sách từng ô Tin 1, Tin 2, Tin 3 */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {parts.map((partText, idx) => (
          <div
            key={idx}
            style={{
              border: `1px solid ${safeActiveIdx === idx ? '#93c5fd' : '#e2e8f0'}`,
              borderRadius: 10,
              padding: '8px 10px',
              background: '#fff',
            }}
          >
            <div className="between" style={{ marginBottom: 5 }}>
              <span style={{ fontSize: 11.5, fontWeight: 700, color: '#1d4ed8' }}>
                {parts.length > 1 ? `Tin ${idx + 1}` : 'Nội dung tin nhắn'}
                {idx > 0 && (
                  <span style={{ fontWeight: 400, color: '#64748b', marginLeft: 6 }}>
                    (gửi nối tiếp sau 2–5 giây)
                  </span>
                )}
              </span>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: 11, color: '#94a3b8' }}>{partText.length} ký tự</span>
                {parts.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removePart(idx)}
                    title={`Xóa Tin ${idx + 1}`}
                    aria-label={`Xóa Tin ${idx + 1}`}
                    style={{
                      border: 0,
                      background: '#fee2e2',
                      color: '#dc2626',
                      borderRadius: 999,
                      width: 20,
                      height: 20,
                      display: 'inline-grid',
                      placeItems: 'center',
                      cursor: 'pointer',
                      padding: 0,
                    }}
                  >
                    <X style={{ width: 12, height: 12 }} />
                  </button>
                )}
              </div>
            </div>
            <textarea
              ref={(el) => {
                refs.current[idx] = el;
              }}
              className="field"
              rows={parts.length > 1 ? 2 : 4}
              onFocus={() => setActiveIdx(idx)}
              placeholder={
                idx === 0
                  ? 'VD Tin 1: Chào {ten} 😊'
                  : idx === 1
                    ? 'VD Tin 2: Bên em là SocGO, đang có giải pháp hỗ trợ phát triển doanh nghiệp...'
                    : 'VD Tin 3: {xung_ho} có muốn em gửi thêm thông tin chi tiết không ạ?'
              }
              value={partText}
              onChange={(e) => updatePart(idx, e.target.value)}
            />
          </div>
        ))}
      </div>

      {/* Thanh công cụ: + Thêm tin ngắn + chèn biến */}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
        {!isFriendRequest && parts.length < maxParts && (
          <button
            type="button"
            className="btn ghost"
            style={{ padding: '4px 10px', fontSize: 12, height: 'auto', borderColor: '#bfdbfe', color: '#1d4ed8' }}
            onClick={addPart}
          >
            <Plus style={{ width: 13, height: 13 }} />
            Thêm tin ngắn tiếp theo ({parts.length}/{maxParts})
          </button>
        )}
        <button
          type="button"
          className="btn ghost"
          style={{ padding: '3px 7px', fontSize: 11.5, height: 'auto' }}
          onClick={() => insertToken('{ten}')}
          title="Tên Zalo + xưng hô (VD: chị Ngọc Anh, anh Hùng, hoặc anh/chị)"
        >
          {'{ten}'}
        </button>
        <button
          type="button"
          className="btn ghost"
          style={{ padding: '3px 7px', fontSize: 11.5, height: 'auto' }}
          onClick={() => insertToken('{xung_ho}')}
          title="Xưng hô theo giới tính Zalo (anh / chị / anh/chị)"
        >
          {'{xung_ho}'}
        </button>
        <button
          type="button"
          className="btn ghost"
          style={{ padding: '3px 7px', fontSize: 11.5, height: 'auto' }}
          onClick={() => insertToken('{ten_don_vi}')}
          title="Tên công ty/đơn vị gốc trong Danh bạ"
        >
          {'{ten_don_vi}'}
        </button>
        <button
          type="button"
          className="btn ghost"
          style={{ padding: '3px 7px', fontSize: 11.5, height: 'auto' }}
          onClick={() => insertToken('[icon]')}
          title="Chèn biểu tượng cảm xúc ngẫu nhiên"
        >
          [icon]
        </button>
      </div>

      <span className="zcs-hint" style={{ fontWeight: 400 }}>
        {isFriendRequest
          ? 'Lời mời kết bạn gửi 1 đoạn chào (nếu đã là bạn sẽ tự tách gửi lần lượt từng tin ngắn).'
          : 'Khuyến nghị chia 2–3 tin ngắn (mỗi tin 1 ý) để khách đọc tự nhiên như người bạn đang nhắn. Bấm Enter trong ô chỉ xuống dòng trong cùng tin đó.'}
      </span>

      {/* Khung Xem trước bong bóng Zalo */}
      {previewParts.length > 0 && (
        <div
          style={{
            background: '#f4f7fb',
            border: '1px solid #dbe4f0',
            borderRadius: 10,
            padding: '10px 12px',
            fontWeight: 400,
          }}
        >
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 6,
              marginBottom: 8,
              fontSize: 11.5,
              color: '#475569',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 600, color: '#1e3a8a' }}>
              <Sparkles style={{ width: 13, height: 13 }} />
              Xem trước ({previewParts.length > 1 ? `Gửi ${previewParts.length} tin ngắn nối tiếp · cách 2–5s` : '1 tin nhắn'})
            </span>
            <div style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => setSampleMode('person')}
                style={{
                  border: '1px solid #cbd5e1',
                  background: sampleMode === 'person' ? '#2563eb' : '#fff',
                  color: sampleMode === 'person' ? '#fff' : '#334155',
                  borderRadius: 999,
                  padding: '2px 8px',
                  fontSize: 11,
                  cursor: 'pointer',
                }}
              >
                Zalo Cá nhân
              </button>
              <button
                type="button"
                onClick={() => setSampleMode('org')}
                style={{
                  border: '1px solid #cbd5e1',
                  background: sampleMode === 'org' ? '#2563eb' : '#fff',
                  color: sampleMode === 'org' ? '#fff' : '#334155',
                  borderRadius: 999,
                  padding: '2px 8px',
                  fontSize: 11,
                  cursor: 'pointer',
                }}
              >
                Zalo Doanh nghiệp
              </button>
              {sampleTargetName && (
                <button
                  type="button"
                  onClick={() => setSampleMode('target')}
                  style={{
                    border: '1px solid #cbd5e1',
                    background: sampleMode === 'target' ? '#2563eb' : '#fff',
                    color: sampleMode === 'target' ? '#fff' : '#334155',
                    borderRadius: 999,
                    padding: '2px 8px',
                    fontSize: 11,
                    cursor: 'pointer',
                  }}
                >
                  Đối tượng #1
                </button>
              )}
            </div>
          </div>

          <div style={{ fontSize: 11, color: '#64748b', marginBottom: 6 }}>
            Tên Zalo mẫu: <b>{sampleName}</b>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-end' }}>
            {previewParts.map((part, idx) => (
              <div
                key={idx}
                style={{
                  maxWidth: '92%',
                  background: '#e0efff',
                  color: '#0f172a',
                  borderRadius: '12px 12px 4px 12px',
                  padding: '7px 11px',
                  fontSize: 12.5,
                  lineHeight: 1.45,
                  whiteSpace: 'pre-wrap',
                  boxShadow: '0 1px 2px rgba(15, 23, 42, 0.05)',
                }}
              >
                {previewParts.length > 1 && (
                  <span
                    style={{
                      display: 'inline-block',
                      fontSize: 10,
                      fontWeight: 600,
                      color: '#2563eb',
                      marginRight: 6,
                      background: '#fff',
                      padding: '0 5px',
                      borderRadius: 999,
                    }}
                  >
                    Tin {idx + 1}
                  </span>
                )}
                {part}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export { ZaloMultiMessageComposer as ZaloMessageSplitTools };
