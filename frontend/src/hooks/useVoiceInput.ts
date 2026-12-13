import { useCallback, useEffect, useRef, useState } from 'react';
import { api, withMediaToken } from '@/lib/api';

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

export function useVoiceInput(opts: {
  getText: () => string;
  setText: (v: string) => void;
  onError?: (msg: string) => void;
}) {
  const [state, setState] = useState<VoiceState>('idle');
  const [liveFinal, setLiveFinal] = useState('');
  const [liveInterim, setLiveInterim] = useState('');
  const [elapsedSec, setElapsedSec] = useState(0);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const recRef = useRef<AnyRecognition>(null);
  const mediaRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);
  // Prefer native Web Speech (realtime interim text while speaking) on Chrome/Android/Edge;
  // use MediaRecorder + server ASR (VietASR / Gemini) only on iOS or browsers without Web Speech.
  const useRecorderRef = useRef<boolean>(isIOS() || !getRecognitionCtor());

  const supported = Boolean(getRecognitionCtor()) || canRecord();

  useEffect(() => {
    if (state !== 'listening' && state !== 'recording') {
      setElapsedSec(0);
      return;
    }
    const startedAt = Date.now();
    const iv = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, 500);
    return () => window.clearInterval(iv);
  }, [state]);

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
    let finalText = '';
    let interimText = '';
    let gotResult = false;
    setLiveFinal('');
    setLiveInterim('');

    rec.onresult = (e: AnyRecognition) => {
      gotResult = true;
      let nextFinal = '';
      let nextInterim = '';
      // Recompute from index 0 to prevent duplicated words on Android Chrome
      for (let i = 0; i < e.results.length; i++) {
        const r = e.results[i];
        const piece = String(r?.[0]?.transcript || '').trim();
        if (!piece) continue;
        if (r.isFinal) nextFinal = joinText(nextFinal, piece);
        else nextInterim = joinText(nextInterim, piece);
      }
      finalText = nextFinal;
      interimText = nextInterim;
      setLiveFinal(nextFinal);
      setLiveInterim(nextInterim);
      optsRef.current.setText(joinText(joinText(base, nextFinal), nextInterim));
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
      // Preserve last interim speech so stopping mid-sentence never drops spoken words
      const spoken = joinText(finalText, interimText);
      if (spoken) {
        optsRef.current.setText(joinText(base, spoken));
      }
      setLiveFinal('');
      setLiveInterim('');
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

  return { state, liveFinal, liveInterim, elapsedSec, toggle, stop, supported };
}

/* ------------------------------------------------------------------ */
/* Read text aloud (Vietnamese female voice via /api/ceo/tts)           */
/* ------------------------------------------------------------------ */

export function canSpeak(): boolean {
  return typeof window !== 'undefined' && typeof Audio !== 'undefined';
}

function cleanForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\/uploads\/\S+/g, ' ')
    .replace(/[*_#`>|~]+/g, ' ')
    .replace(/\[(.*?)\]\(.*?\)/g, '$1')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2700}-\u{27BF}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitSpeechChunks(text: string, firstMaxLen = 130, restMaxLen = 360): string[] {
  if (!text) return [];
  if (text.length <= firstMaxLen) return [text];
  const sentences = text.split(/(?<=[.!?。\n:;])\s+/);
  const chunks: string[] = [];
  let current = '';
  for (const s of sentences) {
    if (!s) continue;
    const limit = chunks.length === 0 ? firstMaxLen : restMaxLen;
    if (current && current.length + s.length + 1 > limit) {
      chunks.push(current.trim());
      current = s;
    } else {
      current = current ? `${current} ${s}` : s;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks.flatMap((c, idx) => {
    const limit = idx === 0 ? firstMaxLen : restMaxLen;
    if (c.length <= limit) return [c];
    const parts: string[] = [];
    for (let i = 0; i < c.length; i += limit) {
      parts.push(c.slice(i, i + limit).trim());
    }
    return parts.filter(Boolean);
  });
}

let speakingId: string | null = null;
let loadingId: string | null = null;
let activeAudio: HTMLAudioElement | null = null;
let preloadedAudio: HTMLAudioElement | null = null;
let preloadedIndex = -1;
let speakSessionSeq = 0;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

function stopActiveSpeaker() {
  speakSessionSeq += 1;
  loadingId = null;
  if (activeAudio) {
    try {
      activeAudio.onplaying = null;
      activeAudio.onended = null;
      activeAudio.onerror = null;
      activeAudio.pause();
      activeAudio.currentTime = 0;
    } catch {
      /* ignore */
    }
    activeAudio = null;
  }
  if (preloadedAudio) {
    try {
      preloadedAudio.pause();
      preloadedAudio.src = '';
    } catch {
      /* ignore */
    }
    preloadedAudio = null;
    preloadedIndex = -1;
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      /* ignore */
    }
  }
}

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
  const loading = loadingId === id;

  const toggle = useCallback(
    (text: string) => {
      if (!canSpeak()) return;
      if (speakingId === id || loadingId === id) {
        stopActiveSpeaker();
        speakingId = null;
        notify();
        return;
      }

      stopActiveSpeaker();
      const cleaned = cleanForSpeech(text);
      const chunks = splitSpeechChunks(cleaned, 130, 360);
      if (chunks.length === 0) return;

      const session = speakSessionSeq;
      speakingId = id;
      loadingId = id;
      notify();

      const buildAudio = (chunkText: string) => {
        const url = withMediaToken(`/api/ceo/tts?v=3&text=${encodeURIComponent(chunkText)}`);
        const a = new Audio(url);
        a.preload = 'auto';
        a.volume = 0.96;
        a.playbackRate = 1.04;
        return a;
      };

      const finish = () => {
        if (session !== speakSessionSeq) return;
        activeAudio = null;
        preloadedAudio = null;
        preloadedIndex = -1;
        if (loadingId === id) loadingId = null;
        if (speakingId === id) {
          speakingId = null;
          notify();
        }
      };

      const playChunk = (index: number) => {
        if (session !== speakSessionSeq) return;
        if (index >= chunks.length) {
          finish();
          return;
        }
        const audio =
          preloadedAudio && preloadedIndex === index ? preloadedAudio : buildAudio(chunks[index]);
        preloadedAudio = null;
        preloadedIndex = -1;
        activeAudio = audio;

        // Tải trước đoạn kế tiếp song song ngay khi đoạn hiện tại bắt đầu phát → 0ms trễ giữa các câu
        if (index + 1 < chunks.length) {
          preloadedAudio = buildAudio(chunks[index + 1]);
          preloadedIndex = index + 1;
          preloadedAudio.load();
        }

        audio.onplaying = () => {
          if (session !== speakSessionSeq) return;
          if (loadingId === id) {
            loadingId = null;
            notify();
          }
        };
        audio.onended = () => playChunk(index + 1);
        audio.onerror = () => finish();
        void audio.play().catch(() => finish());
      };

      playChunk(0);
    },
    [id]
  );

  return { speaking, loading, toggle };
}
