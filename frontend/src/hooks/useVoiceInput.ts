import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';

/**
 * Vietnamese voice input for text boxes.
 * - Chrome / Android / Edge: live Web Speech recognition (vi-VN), text appears while speaking.
 * - iPhone (Safari / installed app) and browsers without Web Speech: record audio,
 *   convert to 16 kHz WAV and let the backend (Gemini) transcribe it.
 */

export type VoiceState = 'idle' | 'listening' | 'recording' | 'transcribing';

const MAX_RECORD_MS = 60_000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRecognition = any;

function getRecognitionCtor(): (new () => AnyRecognition) | null {
  if (typeof window === 'undefined') return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const w = window as any;
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

function isIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /iPad|iPhone|iPod/.test(ua) || (ua.includes('Macintosh') && navigator.maxTouchPoints > 1);
}

function canRecord(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    !!navigator.mediaDevices?.getUserMedia &&
    typeof window !== 'undefined' &&
    'MediaRecorder' in window
  );
}

function joinText(base: string, add: string): string {
  const a = add.trim();
  if (!a) return base;
  if (!base.trim()) return a;
  return /\s$/.test(base) ? base + a : `${base} ${a}`;
}

function pickMime(): string {
  const list = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/ogg'];
  for (const m of list) {
    try {
      if (MediaRecorder.isTypeSupported(m)) return m;
    } catch {
      /* ignore */
    }
  }
  return '';
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = String(reader.result || '');
      resolve(s.slice(s.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** Decode any recorded blob and re-encode as 16 kHz mono 16-bit WAV (small + universally supported). */
async function toWav16k(blob: Blob): Promise<Blob> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const AC: typeof AudioContext = window.AudioContext || (window as any).webkitAudioContext;
  const ctx = new AC();
  try {
    const buf = await new Promise<AudioBuffer>((resolve, reject) => {
      blob.arrayBuffer().then((ab) => {
        const p = ctx.decodeAudioData(ab, resolve, reject);
        if (p && typeof p.then === 'function') p.then(resolve, reject);
      }, reject);
    });
    const rate = 16000;
    const length = Math.max(1, Math.ceil(buf.duration * rate));
    const off = new OfflineAudioContext(1, length, rate);
    const src = off.createBufferSource();
    src.buffer = buf;
    src.connect(off.destination);
    src.start(0);
    const out = await off.startRendering();
    const data = out.getChannelData(0);
    const view = new DataView(new ArrayBuffer(44 + data.length * 2));
    const w = (o: number, s: string) => {
      for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i));
    };
    w(0, 'RIFF');
    view.setUint32(4, 36 + data.length * 2, true);
    w(8, 'WAVE');
    w(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    w(36, 'data');
    view.setUint32(40, data.length * 2, true);
    for (let i = 0; i < data.length; i++) {
      const v = Math.max(-1, Math.min(1, data[i]));
      view.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
    }
    return new Blob([view], { type: 'audio/wav' });
  } finally {
    void ctx.close().catch(() => undefined);
  }
}

// Self-hosted VietASR on the server gives proper Vietnamese text (casing, punctuation,
// numbers). When it is up, every device records + sends audio to it.
let asrStatusPromise: Promise<boolean> | null = null;
function serverAsrAvailable(): Promise<boolean> {
  if (!asrStatusPromise) {
    asrStatusPromise = api.asrStatus().catch(() => {
      asrStatusPromise = null;
      return false;
    });
  }
  return asrStatusPromise;
}

export function useVoiceInput(opts: {
  getText: () => string;
  setText: (v: string) => void;
  onError?: (msg: string) => void;
}) {
  const [state, setState] = useState<VoiceState>('idle');
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const recRef = useRef<AnyRecognition>(null);
  const mediaRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);
  const useRecorderRef = useRef<boolean>(isIOS() || !getRecognitionCtor());

  const supported = Boolean(getRecognitionCtor()) || canRecord();

  useEffect(() => {
    let alive = true;
    void serverAsrAvailable().then((ok) => {
      if (alive && ok && canRecord()) useRecorderRef.current = true;
    });
    return () => {
      alive = false;
    };
  }, []);

  const fail = (msg: string) => optsRef.current.onError?.(msg);

  const cleanupStream = () => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  };

  const startRecorder = useCallback(async () => {
    if (!canRecord()) {
      fail('Máy này chưa hỗ trợ ghi âm. Anh bấm biểu tượng micro trên bàn phím để nói nhé.');
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      fail('Anh cần cho phép dùng micro (Cài đặt → trình duyệt/ứng dụng → Micro) rồi thử lại.');
      return;
    }
    streamRef.current = stream;
    const mime = pickMime();
    const mr = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    const chunks: BlobPart[] = [];
    mr.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };
    mr.onstop = async () => {
      cleanupStream();
      mediaRef.current = null;
      const raw = new Blob(chunks, { type: mr.mimeType || mime || 'audio/webm' });
      if (raw.size < 1000) {
        setState('idle');
        return;
      }
      setState('transcribing');
      try {
        let blob: Blob = raw;
        try {
          blob = await toWav16k(raw);
        } catch {
          blob = raw;
        }
        const b64 = await blobToBase64(blob);
        if (b64.length > 4_400_000) {
          fail('Đoạn ghi âm hơi dài, anh nói ngắn hơn (dưới 45 giây) giúp em nhé.');
          return;
        }
        const text = await api.transcribeAudio(b64, blob.type || 'audio/webm');
        if (text.trim()) {
          optsRef.current.setText(joinText(optsRef.current.getText(), text));
        } else {
          fail('Chưa nghe rõ, anh nói lại giúp em nhé.');
        }
      } catch (err) {
        // Clear cached ASR availability so subsequent attempts don't stay pinned to a failing endpoint
        asrStatusPromise = null;
        if (!isIOS() && getRecognitionCtor()) {
          useRecorderRef.current = false;
          fail('Máy chủ nhận giọng nói đang bận, đã tự chuyển sang nhận giọng nói trực tiếp — anh bấm micro nói lại nhé.');
        } else {
          fail(err instanceof Error ? err.message : 'Không đổi được giọng nói thành chữ.');
        }
      } finally {
        setState('idle');
      }
    };
    mediaRef.current = mr;
    mr.start();
    setState('recording');
    timerRef.current = window.setTimeout(() => {
      if (mr.state !== 'inactive') mr.stop();
    }, MAX_RECORD_MS);
  }, []);

  const startRecognition = useCallback(() => {
    const Ctor = getRecognitionCtor();
    if (!Ctor) {
      useRecorderRef.current = true;
      void startRecorder();
      return;
    }
    const rec = new Ctor();
    rec.lang = 'vi-VN';
    rec.continuous = true;
    rec.interimResults = true;
    const base = optsRef.current.getText();
    let finals = '';
    let gotResult = false;
    rec.onresult = (e: AnyRecognition) => {
      gotResult = true;
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finals = joinText(finals, r[0].transcript);
        else interim = joinText(interim, r[0].transcript);
      }
      optsRef.current.setText(joinText(joinText(base, finals), interim));
    };
    rec.onerror = (e: AnyRecognition) => {
      const code = String(e?.error || '');
      if (code === 'no-speech' || code === 'aborted') return;
      if (!gotResult && (code === 'service-not-allowed' || code === 'network' || code === 'language-not-supported')) {
        // Browser speech service unavailable here: switch to record + server transcription.
        useRecorderRef.current = true;
        fail('Trình duyệt này chưa nhận giọng nói trực tiếp. Anh bấm micro lần nữa để ghi âm nhé.');
        return;
      }
      if (code === 'not-allowed' || code === 'audio-capture') {
        fail('Anh cần cho phép dùng micro (biểu tượng ổ khóa cạnh địa chỉ web → Micro → Cho phép).');
        return;
      }
      fail('Nhận giọng nói bị lỗi, anh thử lại nhé.');
    };
    rec.onend = () => {
      recRef.current = null;
      optsRef.current.setText(joinText(base, finals));
      setState('idle');
    };
    recRef.current = rec;
    try {
      rec.start();
      setState('listening');
    } catch {
      recRef.current = null;
      useRecorderRef.current = true;
      void startRecorder();
    }
  }, [startRecorder]);

  const stop = useCallback(() => {
    if (recRef.current) {
      try {
        recRef.current.stop();
      } catch {
        /* ignore */
      }
    }
    if (mediaRef.current && mediaRef.current.state !== 'inactive') mediaRef.current.stop();
  }, []);

  const toggle = useCallback(() => {
    if (state === 'transcribing') return;
    if (state === 'listening' || state === 'recording') {
      stop();
      return;
    }
    if (useRecorderRef.current) void startRecorder();
    else startRecognition();
  }, [state, stop, startRecorder, startRecognition]);

  useEffect(
    () => () => {
      try {
        recRef.current?.abort?.();
      } catch {
        /* ignore */
      }
      if (mediaRef.current && mediaRef.current.state !== 'inactive') {
        mediaRef.current.onstop = null;
        mediaRef.current.stop();
      }
      cleanupStream();
    },
    []
  );

  return { state, toggle, stop, supported };
}

/* ------------------------------------------------------------------ */
/* Read text aloud (Vietnamese)                                         */
/* ------------------------------------------------------------------ */

export function canSpeak(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

function cleanForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[*_#`>|~]+/g, ' ')
    .replace(/\[(.*?)\]\(.*?\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

let speakingId: string | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

export function useSpeaker(id: string) {
  const [, force] = useState(0);
  useEffect(() => {
    const l = () => force((n) => n + 1);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);

  const speaking = speakingId === id;

  const toggle = useCallback(
    (text: string) => {
      if (!canSpeak()) return;
      const synth = window.speechSynthesis;
      if (speakingId === id) {
        synth.cancel();
        speakingId = null;
        notify();
        return;
      }
      synth.cancel();
      const u = new SpeechSynthesisUtterance(cleanForSpeech(text));
      u.lang = 'vi-VN';
      const vi = synth.getVoices().find((v) => v.lang?.toLowerCase().startsWith('vi'));
      if (vi) u.voice = vi;
      u.rate = 1;
      const done = () => {
        if (speakingId === id) {
          speakingId = null;
          notify();
        }
      };
      u.onend = done;
      u.onerror = done;
      speakingId = id;
      notify();
      synth.speak(u);
    },
    [id]
  );

  return { speaking, toggle };
}
