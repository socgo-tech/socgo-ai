import { Loader2, Mic, Square, Volume2 } from 'lucide-react';
import type { VoiceState } from '@/hooks/useVoiceInput';
import { canSpeak, useSpeaker } from '@/hooks/useVoiceInput';

/** Round mic button that sits in the bottom-right corner of a composer textarea. */
export function VoiceMicButton({
  state,
  onToggle,
  disabled,
}: {
  state: VoiceState;
  onToggle: () => void;
  disabled?: boolean;
}) {
  const active = state === 'listening' || state === 'recording';
  const busy = state === 'transcribing';
  const label = busy
    ? 'Đang chuyển giọng nói thành chữ…'
    : active
      ? 'Bấm để dừng nói'
      : 'Bấm để nói (tiếng Việt)';
  return (
    <button
      type="button"
      className={`voice-mic-btn${active ? ' is-active' : ''}${busy ? ' is-busy' : ''}`}
      onClick={onToggle}
      disabled={disabled || busy}
      aria-pressed={active}
      aria-label={label}
      title={label}
    >
      {busy ? (
        <Loader2 className="voice-spin" style={{ width: 17, height: 17 }} />
      ) : active ? (
        <Square style={{ width: 13, height: 13 }} fill="currentColor" />
      ) : (
        <Mic style={{ width: 17, height: 17 }} />
      )}
    </button>
  );
}

export function voicePlaceholder(state: VoiceState, fallback: string): string {
  if (state === 'listening') return 'Đang nghe… anh cứ nói, xong bấm nút đỏ để dừng';
  if (state === 'recording') return 'Đang ghi âm… nói xong bấm nút đỏ để dừng';
  if (state === 'transcribing') return 'Đang chuyển giọng nói thành chữ…';
  return fallback;
}

/** Small "read aloud" button for an AI CEO reply. */
export function SpeakButton({ id, text }: { id: string; text: string }) {
  const { speaking, toggle } = useSpeaker(id);
  if (!canSpeak() || !text.trim()) return null;
  return (
    <button
      type="button"
      className={`voice-speak-btn${speaking ? ' is-active' : ''}`}
      onClick={() => toggle(text)}
      aria-label={speaking ? 'Dừng đọc' : 'Đọc to câu trả lời'}
      title={speaking ? 'Dừng đọc' : 'Đọc to câu trả lời'}
    >
      {speaking ? (
        <Square style={{ width: 11, height: 11 }} fill="currentColor" />
      ) : (
        <Volume2 style={{ width: 13, height: 13 }} />
      )}
      <span>{speaking ? 'Dừng' : 'Nghe'}</span>
    </button>
  );
}
