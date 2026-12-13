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
  if (state === 'listening') return 'Đang nghe trực tiếp… anh cứ nói, chữ sẽ hiện ngay tại đây';
  if (state === 'recording') return 'Đang ghi âm… nói xong bấm nút đỏ để chuyển thành chữ';
  if (state === 'transcribing') return 'Đang chuyển giọng nói thành chữ…';
  return fallback;
}

function formatVoiceTimer(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/** Realtime transcript bar displayed right above the composer while speaking. */
export function VoiceLiveBar({
  state,
  liveFinal,
  liveInterim,
  elapsedSec,
  onStop,
}: {
  state: VoiceState;
  liveFinal: string;
  liveInterim: string;
  elapsedSec: number;
  onStop: () => void;
}) {
  if (state === 'idle') return null;

  const isListening = state === 'listening';
  const isRecording = state === 'recording';
  const isTranscribing = state === 'transcribing';

  return (
    <div className={`voice-live-bar${isTranscribing ? ' is-busy' : ''}`} role="status" aria-live="polite">
      <div className="voice-live-head">
        <div className="voice-live-status">
          {isTranscribing ? (
            <Loader2 className="voice-spin" style={{ width: 13, height: 13 }} />
          ) : (
            <span className="voice-live-dot" aria-hidden="true" />
          )}
          <span>
            {isListening
              ? 'Đang nghe trực tiếp'
              : isRecording
                ? 'Đang ghi âm giọng nói'
                : 'Đang chuyển giọng nói thành chữ…'}
          </span>
          {(isListening || isRecording) && (
            <span className="voice-live-timer">{formatVoiceTimer(elapsedSec)}</span>
          )}
        </div>
        {(isListening || isRecording) && (
          <button type="button" className="voice-live-stop" onClick={onStop}>
            <Square style={{ width: 10, height: 10 }} fill="currentColor" />
            <span>Dừng</span>
          </button>
        )}
      </div>

      {isListening && (
        <div className="voice-live-text">
          {liveFinal || liveInterim ? (
            <>
              {liveFinal && <span className="voice-live-final">{liveFinal}</span>}
              {liveFinal && liveInterim ? ' ' : ''}
              {liveInterim && <span className="voice-live-interim">{liveInterim}</span>}
              <span className="voice-live-caret" aria-hidden="true" />
            </>
          ) : (
            <span className="voice-live-hint">Anh bắt đầu nói, chữ sẽ hiện trực tiếp từng từ…</span>
          )}
        </div>
      )}

      {isRecording && (
        <div className="voice-live-text">
          <span className="voice-live-hint">Nói xong bấm Dừng để hệ thống chuyển thành chữ.</span>
        </div>
      )}
    </div>
  );
}

/** Small "read aloud" button for an AI CEO reply. */
export function SpeakButton({ id, text }: { id: string; text: string }) {
  const { speaking, loading, toggle } = useSpeaker(id);
  if (!canSpeak() || !text.trim()) return null;
  return (
    <button
      type="button"
      className={`voice-speak-btn${speaking ? ' is-active' : ''}`}
      onClick={() => toggle(text)}
      aria-label={speaking ? 'Dừng đọc' : 'Đọc to câu trả lời'}
      title={speaking ? 'Dừng đọc' : 'Đọc to câu trả lời'}
    >
      {loading ? (
        <Loader2 className="voice-spin" style={{ width: 12, height: 12 }} />
      ) : speaking ? (
        <Square style={{ width: 11, height: 11 }} fill="currentColor" />
      ) : (
        <Volume2 style={{ width: 13, height: 13 }} />
      )}
      <span>{loading ? 'Đang tải…' : speaking ? 'Dừng' : 'Nghe'}</span>
    </button>
  );
}
