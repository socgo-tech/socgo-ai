// Bộ âm thanh cho Trợ lý ảo SocGO:
// - Đọc khớp 100% nội dung báo cáo động qua /api/ceo/tts (giọng nữ tiếng Việt rõ dấu, hoạt động mọi trình duyệt & mobile)
// - Nhạc nền Music Box / Kalimba du dương vui vẻ (tổng hợp bằng Web Audio API, 0KB tải thêm)
// - Tự động hạ nhỏ nhạc (ducking) khi cô trợ lý nói, lưu trạng thái tắt/bật tiếng vào localStorage.
import { withMediaToken } from '@/lib/api';

const MUTE_KEY = 'socgo.assistant_muted';

const VOICE_FILES = [
  '/brand/assistant-voice-1.mp3',
  '/brand/assistant-voice-2.mp3',
  '/brand/assistant-voice-3.mp3',
  '/brand/assistant-voice-4.mp3',
];

const FALLBACK_TEXTS = [
  'Sếp ơi, em đang chờ anh giao việc mới ạ!',
  'Giao việc mới nhé sếp ơi, đội AI sẵn sàng rồi ạ!',
  'Hôm nay mình làm video hay đăng bài Fanpage ạ sếp?',
  'Mọi việc đã xong hết rồi, chỉ chờ lệnh sếp thôi ạ!',
];

// Hợp âm du dương vui vẻ: Cmaj7 -> Am7 -> Fmaj7 -> G6 (tần số Hz)
const DAY_MELODY: number[] = [
  523.25, 659.25, 783.99, 987.77, 783.99, 659.25, // C5 E5 G5 B5 G5 E5
  440.0, 523.25, 659.25, 783.99, 659.25, 523.25,  // A4 C5 E5 G5 E5 C5
  349.23, 440.0, 523.25, 659.25, 523.25, 440.0,   // F4 A4 C5 E5 C5 A4
  392.0, 493.88, 587.33, 659.25, 587.33, 493.88,  // G4 B4 D5 E5 D5 B4
];

const NIGHT_MELODY: number[] = [
  523.25, 659.25, 783.99, 659.25, // Cmaj7 dịu êm
  440.0, 523.25, 659.25, 523.25,  // Am7
  349.23, 440.0, 523.25, 440.0,   // Fmaj7
  392.0, 493.88, 587.33, 493.88,  // G6
];

let audioCtx: AudioContext | null = null;
let masterGain: GainNode | null = null;
let melodyTimer: number | null = null;
let noteIndex = 0;
let currentVoice: HTMLAudioElement | null = null;
let melodyRunning = false;

export function isAssistantMuted(): boolean {
  try {
    return localStorage.getItem(MUTE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setAssistantMuted(muted: boolean): void {
  try {
    localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
  } catch {
    // ignore storage errors
  }
  if (muted) {
    stopAssistantAudio();
  }
}

function ensureContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!audioCtx || audioCtx.state === 'closed') {
    audioCtx = new Ctor();
    masterGain = audioCtx.createGain();
    masterGain.gain.value = 0.001;
    masterGain.connect(audioCtx.destination);
  }
  return audioCtx;
}

function setMelodyVolume(target: number, rampSec = 0.35): void {
  if (!audioCtx || !masterGain) return;
  const now = audioCtx.currentTime;
  masterGain.gain.cancelScheduledValues(now);
  masterGain.gain.setValueAtTime(Math.max(0.0005, masterGain.gain.value), now);
  masterGain.gain.exponentialRampToValueAtTime(Math.max(0.0005, target), now + rampSec);
}

function playKalimbaNote(freq: number, isNight: boolean): void {
  if (!audioCtx || !masterGain || audioCtx.state !== 'running') return;
  const now = audioCtx.currentTime;

  // Âm chính (sine mềm như đàn Kalimba / hộp nhạc)
  const osc1 = audioCtx.createOscillator();
  const osc2 = audioCtx.createOscillator();
  const noteGain = audioCtx.createGain();

  osc1.type = 'sine';
  osc1.frequency.setValueAtTime(freq, now);

  // Họa âm nhẹ tạo cảm giác trong trẻo vui tươi
  osc2.type = 'triangle';
  osc2.frequency.setValueAtTime(freq * 2, now);

  const subGain = audioCtx.createGain();
  subGain.gain.value = isNight ? 0.06 : 0.11;

  osc1.connect(noteGain);
  osc2.connect(subGain);
  subGain.connect(noteGain);
  noteGain.connect(masterGain);

  const decay = isNight ? 1.4 : 1.05;
  noteGain.gain.setValueAtTime(0.0005, now);
  noteGain.gain.linearRampToValueAtTime(0.85, now + 0.025);
  noteGain.gain.exponentialRampToValueAtTime(0.0005, now + decay);

  osc1.start(now);
  osc2.start(now);
  osc1.stop(now + decay + 0.05);
  osc2.stop(now + decay + 0.05);
}

export async function startAssistantMelody(phase: 'day' | 'sunset' | 'night' = 'day'): Promise<boolean> {
  if (isAssistantMuted()) return false;
  const ctx = ensureContext();
  if (!ctx) return false;

  if (ctx.state === 'suspended') {
    try {
      await ctx.resume();
    } catch {
      return false;
    }
  }
  if (ctx.state !== 'running') return false;

  if (melodyRunning) {
    setMelodyVolume(0.11, 0.35);
    return true;
  }

  melodyRunning = true;
  noteIndex = 0;
  const isNight = phase === 'night';
  const notes = isNight ? NIGHT_MELODY : DAY_MELODY;
  const stepMs = isNight ? 680 : 480;

  setMelodyVolume(0.11, 0.6);
  playKalimbaNote(notes[noteIndex % notes.length], isNight);
  noteIndex += 1;

  melodyTimer = window.setInterval(() => {
    if (!melodyRunning || isAssistantMuted()) {
      stopAssistantMelody();
      return;
    }
    playKalimbaNote(notes[noteIndex % notes.length], isNight);
    noteIndex += 1;
  }, stepMs);

  return true;
}

export function stopAssistantMelody(): void {
  melodyRunning = false;
  if (melodyTimer !== null) {
    window.clearInterval(melodyTimer);
    melodyTimer = null;
  }
  if (audioCtx && masterGain && audioCtx.state === 'running') {
    setMelodyVolume(0.0005, 0.25);
  }
}

export function stopAssistantVoice(): void {
  if (currentVoice) {
    try {
      currentVoice.pause();
      currentVoice.currentTime = 0;
    } catch {
      // ignore
    }
    currentVoice = null;
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }
}

export function stopAssistantAudio(): void {
  stopAssistantVoice();
  stopAssistantMelody();
}

export async function speakAssistantLine(lineIndex: number): Promise<boolean> {
  if (isAssistantMuted()) return false;
  stopAssistantVoice();

  const idx = ((lineIndex % VOICE_FILES.length) + VOICE_FILES.length) % VOICE_FILES.length;
  const src = VOICE_FILES[idx];

  // Hạ nhỏ nhạc nền (auto-ducking) khi cô trợ lý cất tiếng
  if (melodyRunning) setMelodyVolume(0.035, 0.2);

  try {
    const audio = new Audio(src);
    audio.volume = 0.92;
    audio.playbackRate = 1.05; // Hơi nhanh & tươi sáng, dễ thương
    currentVoice = audio;

    audio.onended = () => {
      if (currentVoice === audio) currentVoice = null;
      if (melodyRunning && !isAssistantMuted()) setMelodyVolume(0.11, 0.45);
    };
    audio.onerror = () => {
      if (currentVoice === audio) currentVoice = null;
      if (melodyRunning && !isAssistantMuted()) setMelodyVolume(0.11, 0.45);
      // Dự phòng bằng Web Speech API nếu file audio không tải được
      speakFallbackTts(idx);
    };

    await audio.play();
    return true;
  } catch {
    if (melodyRunning && !isAssistantMuted()) setMelodyVolume(0.11, 0.35);
    return false;
  }
}

function pickVietnameseFemaleVoice(): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices() || [];
  const viVoices = voices.filter((v) => /^vi\b/i.test(v.lang));
  if (viVoices.length === 0) return null;
  // Loại bỏ hoàn toàn giọng nam (Microsoft An, NamMinh, Male)
  const female = viVoices.find(
    (v) =>
      /(hoaimy|linh|mai|my|chi|female|nữ|nu|google tiếng việt)/i.test(v.name) &&
      !/(namminh|\ban\b|male|nam)/i.test(v.name)
  );
  return female || null;
}

function speakFallbackTts(idx: number): void {
  if (isAssistantMuted() || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  const femaleVoice = pickVietnameseFemaleVoice();
  if (!femaleVoice) return; // Không bao giờ phát giọng nam mặc định của Windows
  try {
    const utter = new SpeechSynthesisUtterance(FALLBACK_TEXTS[idx] || FALLBACK_TEXTS[0]);
    utter.voice = femaleVoice;
    utter.lang = 'vi-VN';
    utter.pitch = 1.2;
    utter.rate = 1.06;
    utter.volume = 0.88;
    window.speechSynthesis.speak(utter);
  } catch {
    // ignore
  }
}

/** Đọc khớp 100% câu báo cáo động bằng giọng nữ trẻ trung, hoạt bát (/api/ceo/tts v2) — tuyệt đối không phát giọng nam. */
export async function speakAssistantText(text: string, _fallbackIdx = 0): Promise<boolean> {
  if (isAssistantMuted()) return false;
  const clean = String(text || '')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2700}-\u{27BF}]/gu, '')
    .replace(/[“”"]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return false;

  stopAssistantVoice();
  if (melodyRunning) setMelodyVolume(0.035, 0.2);

  try {
    const src = withMediaToken(`/api/ceo/tts?v=3&text=${encodeURIComponent(clean)}`);
    const audio = new Audio(src);
    audio.volume = 0.95;
    audio.playbackRate = 1.02; // Giữ sắc thái giọng nữ miền Nam trong trẻo, nhí nhảnh tự nhiên
    currentVoice = audio;

    audio.onended = () => {
      if (currentVoice === audio) currentVoice = null;
      if (melodyRunning && !isAssistantMuted()) setMelodyVolume(0.11, 0.45);
    };
    audio.onerror = () => {
      if (currentVoice === audio) currentVoice = null;
      if (melodyRunning && !isAssistantMuted()) setMelodyVolume(0.11, 0.45);
      // Chỉ dùng Web Speech API khi trình duyệt có đúng giọng NỮ tiếng Việt (không dùng giọng nam Microsoft An)
      const femaleVoice = pickVietnameseFemaleVoice();
      if (femaleVoice && typeof window !== 'undefined' && 'speechSynthesis' in window) {
        try {
          const utter = new SpeechSynthesisUtterance(clean);
          utter.voice = femaleVoice;
          utter.lang = 'vi-VN';
          utter.pitch = 1.2;
          utter.rate = 1.06;
          window.speechSynthesis.speak(utter);
        } catch {
          // ignore
        }
      }
    };

    await audio.play();
    return true;
  } catch {
    if (melodyRunning && !isAssistantMuted()) setMelodyVolume(0.11, 0.35);
    return false;
  }
}
