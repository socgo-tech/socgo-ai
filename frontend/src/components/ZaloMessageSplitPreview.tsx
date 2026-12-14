import React, { useMemo, useState } from 'react';
import { Scissors, Sparkles } from 'lucide-react';
import { previewPersonalizedMessage, splitZaloMessageParts } from '@/lib/zaloMessagePreview';

interface Props {
  value: string;
  onChange: (next: string) => void;
  textareaRef?: React.RefObject<HTMLTextAreaElement | null>;
  sampleTargetName?: string;
  isFriendRequest?: boolean;
}

/**
 * Thanh công cụ tách tin ngắn + chèn biến + khung xem trước dạng bong bóng chat Zalo.
 */
export function ZaloMessageSplitTools({
  value,
  onChange,
  textareaRef,
  sampleTargetName,
  isFriendRequest = false,
}: Props) {
  const [sampleMode, setSampleMode] = useState<'target' | 'person' | 'org'>(sampleTargetName ? 'target' : 'person');

  const insertAtCursor = (snippet: string) => {
    const el = textareaRef?.current;
    if (!el) {
      onChange(`${value}${snippet}`);
      return;
    }
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? value.length;
    const next = value.slice(0, start) + snippet + value.slice(end);
    onChange(next);
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + snippet.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const handleInsertSplit = () => {
    const el = textareaRef?.current;
    const start = el?.selectionStart ?? value.length;
    const before = value.slice(0, start);
    const needsLeadingNewline = before.length > 0 && !before.endsWith('\n');
    const snippet = needsLeadingNewline ? '\n\n' : '\n';
    insertAtCursor(snippet);
  };

  const sampleName =
    sampleMode === 'target' && sampleTargetName
      ? sampleTargetName
      : sampleMode === 'org'
        ? 'Khu Công Nghiệp Đông Mai'
        : 'Nguyễn Văn Hùng';

  const previewParts = useMemo(() => {
    const rendered = previewPersonalizedMessage(value, sampleName);
    return splitZaloMessageParts(rendered, 5);
  }, [value, sampleName]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 6 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
        {!isFriendRequest && (
          <button
            type="button"
            className="btn ghost"
            style={{ padding: '4px 9px', fontSize: 12, height: 'auto' }}
            onClick={handleInsertSplit}
            title="Chèn dòng trống để tách thành tin nhắn ngắn tiếp theo (gửi cách nhau 2–5 giây)"
          >
            <Scissors style={{ width: 13, height: 13 }} />
            + Tách tin ngắn
          </button>
        )}
        <button
          type="button"
          className="btn ghost"
          style={{ padding: '3px 7px', fontSize: 11.5, height: 'auto' }}
          onClick={() => insertAtCursor('{ten}')}
          title="Tên + xưng hô (cá nhân: anh Hùng / chị Mai; doanh nghiệp: anh/chị)"
        >
          {'{ten}'}
        </button>
        <button
          type="button"
          className="btn ghost"
          style={{ padding: '3px 7px', fontSize: 11.5, height: 'auto' }}
          onClick={() => insertAtCursor('{xung_ho}')}
          title="Xưng hô tự động (anh / chị / anh/chị)"
        >
          {'{xung_ho}'}
        </button>
        <button
          type="button"
          className="btn ghost"
          style={{ padding: '3px 7px', fontSize: 11.5, height: 'auto' }}
          onClick={() => insertAtCursor('{ten_don_vi}')}
          title="Tên gốc của công ty / đối tác"
        >
          {'{ten_don_vi}'}
        </button>
        <button
          type="button"
          className="btn ghost"
          style={{ padding: '3px 7px', fontSize: 11.5, height: 'auto' }}
          onClick={() => insertAtCursor('[icon]')}
          title="Chèn biểu tượng cảm xúc ngẫu nhiên"
        >
          [icon]
        </button>
      </div>

      <span className="zcs-hint" style={{ fontWeight: 400 }}>
        {isFriendRequest
          ? 'Lời mời kết bạn gửi 1 đoạn chào (nếu đã là bạn sẽ tự tách thành nhiều tin ngắn như chat thật).'
          : 'Mẹo: Nhấn Enter 2 lần (để 1 dòng trống) hoặc bấm "+ Tách tin ngắn" để tách 1 tin dài thành 2–3 tin nhắn ngắn gửi nối tiếp (cách nhau 2–5 giây như bạn bè).'}
      </span>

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
              Xem trước ({previewParts.length > 1 ? `Tách thành ${previewParts.length} tin ngắn · cách 2–5s` : '1 tin nhắn'})
            </span>
            <div style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap' }}>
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
                Mẫu Doanh nghiệp
              </button>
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
                Mẫu Cá nhân
              </button>
            </div>
          </div>

          <div style={{ fontSize: 11, color: '#64748b', marginBottom: 6 }}>
            Người nhận mẫu: <b>{sampleName}</b>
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
