/**
 * Tạo âm thanh chuông thông báo nhẹ nhàng bằng Web Audio API (không cần tệp MP3 ngoài).
 * Tự động mở khóa AudioContext ngay khi Giám đốc có tương tác đầu tiên trên trình duyệt.
 */
let sharedCtx: AudioContext | null = null;
let unlockBound = false;
let pendingChime = false;
let lastChimeAt = 0;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedCtx) {
    try {
      sharedCtx = new Ctor();
    } catch {
      return null;
    }
  }
  return sharedCtx;
}

function scheduleChimeNotes(ctx: AudioContext): void {
  const now = ctx.currentTime + 0.02;
  // Hợp âm chuông 3 nốt E5 -> G#5 -> B5 -> E6 vang nhẹ
  const notes = [
    { freq: 659.25, offset: 0, dur: 0.32, gain: 0.14 },
    { freq: 830.61, offset: 0.11, dur: 0.34, gain: 0.12 },
    { freq: 987.77, offset: 0.22, dur: 0.42, gain: 0.12 },
    { freq: 1318.51, offset: 0.33, dur: 0.55, gain: 0.09 },
  ];

  for (const n of notes) {
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(n.freq, now + n.offset);

    amp.gain.setValueAtTime(0.0001, now + n.offset);
    amp.gain.exponentialRampToValueAtTime(n.gain, now + n.offset + 0.015);
    amp.gain.exponentialRampToValueAtTime(0.0001, now + n.offset + n.dur);

    osc.connect(amp);
    amp.connect(ctx.destination);
    osc.start(now + n.offset);
    osc.stop(now + n.offset + n.dur + 0.02);
  }
}

export function bindAudioUnlock(): void {
  if (typeof window === 'undefined' || unlockBound) return;
  unlockBound = true;
  const unlock = () => {
    const ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().then(() => {
        if (pendingChime) {
          pendingChime = false;
          scheduleChimeNotes(ctx);
        }
      });
    } else if (pendingChime) {
      pendingChime = false;
      scheduleChimeNotes(ctx);
    }
  };
  window.addEventListener('pointerdown', unlock, { passive: true });
  window.addEventListener('keydown', unlock, { passive: true });
}

export function playApprovalBell(force = false): void {
  bindAudioUnlock();
  const nowMs = Date.now();
  if (!force && nowMs - lastChimeAt < 1800) return;
  lastChimeAt = nowMs;

  const ctx = getAudioContext();
  if (!ctx) return;

  if (ctx.state === 'suspended') {
    pendingChime = true;
    void ctx
      .resume()
      .then(() => {
        if (pendingChime) {
          pendingChime = false;
          scheduleChimeNotes(ctx);
        }
      })
      .catch(() => {
        // Trình duyệt chưa cho phát âm thanh tới khi người dùng tương tác; giữ pendingChime để kêu ngay khi bấm.
      });
    return;
  }

  pendingChime = false;
  scheduleChimeNotes(ctx);
}
