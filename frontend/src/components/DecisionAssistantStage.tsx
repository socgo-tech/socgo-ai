import { useEffect, useRef, useState } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import {
  isAssistantMuted,
  setAssistantMuted,
  speakAssistantLine,
  startAssistantMelody,
  stopAssistantAudio,
} from '@/lib/assistantAudio';

interface DecisionAssistantStageProps {
  onAssignNewTask: () => void;
}

const WALK_FRAMES = [
  '/brand/assistant-walk.png',
  '/brand/assistant-walk-2.png',
  '/brand/assistant-walk-3.png',
  '/brand/assistant-walk-2.png',
];
const ALL_SPRITES = [
  '/brand/assistant-walk.png',
  '/brand/assistant-walk-2.png',
  '/brand/assistant-walk-3.png',
  '/brand/assistant-wave.png',
];

const BUBBLE_LINES = [
  'Sếp ơi, em đang chờ anh giao việc mới ạ! ✨',
  'Giao việc mới nhé sếp ơi, đội AI sẵn sàng rồi ạ! 🚀',
  'Hôm nay làm video hay đăng Fanpage ạ sếp?',
  'Mọi việc đã xong hết, chờ lệnh sếp thôi ạ! 💪',
];

function getPhase(): 'day' | 'sunset' | 'night' {
  const h = new Date().getHours();
  if (h >= 19 || h < 5) return 'night';
  if (h >= 17 && h < 19) return 'sunset';
  return 'day';
}

export function DecisionAssistantStage({ onAssignNewTask }: DecisionAssistantStageProps) {
  const [lineIdx, setLineIdx] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [posX, setPosX] = useState(26); // percentage 16..84
  const [facing, setFacing] = useState<'right' | 'left'>('right');
  const [waving, setWaving] = useState(false);
  const [walkFrame, setWalkFrame] = useState(0);
  const [burstKey, setBurstKey] = useState(0);
  const [phase] = useState<'day' | 'sunset' | 'night'>(() => getPhase());
  const [muted, setMuted] = useState<boolean>(() => isAssistantMuted());
  const greetedRef = useRef(false);
  const audioUnlockedRef = useRef(false);

  // Tự động chào + phát nhạc du dương khi mở màn hình (tôn trọng chính sách autoplay của trình duyệt)
  useEffect(() => {
    if (muted) {
      stopAssistantAudio();
      return;
    }

    let cancelled = false;
    let unlockCleanup: (() => void) | null = null;

    const tryStart = async () => {
      if (cancelled || isAssistantMuted()) return;
      const melodyOk = await startAssistantMelody(phase);
      let voiceOk = true;
      if (!greetedRef.current) {
        voiceOk = await speakAssistantLine(0);
        if (voiceOk) greetedRef.current = true;
      }
      if (melodyOk && voiceOk) {
        audioUnlockedRef.current = true;
      }
      if (!melodyOk || !voiceOk) {
        // Trình duyệt chặn autoplay trước khi chạm lần đầu → tự mở ngay khi anh click/chạm lần đầu
        const onFirstGesture = () => {
          if (unlockCleanup) {
            unlockCleanup();
            unlockCleanup = null;
          }
          if (cancelled || isAssistantMuted()) return;
          audioUnlockedRef.current = true;
          void startAssistantMelody(phase);
          if (!greetedRef.current) {
            greetedRef.current = true;
            void speakAssistantLine(0);
          }
        };
        window.addEventListener('pointerdown', onFirstGesture, { passive: true });
        window.addEventListener('keydown', onFirstGesture, { passive: true });
        unlockCleanup = () => {
          window.removeEventListener('pointerdown', onFirstGesture);
          window.removeEventListener('keydown', onFirstGesture);
        };
      }
    };

    const startTimer = window.setTimeout(() => {
      void tryStart();
    }, 350);

    return () => {
      cancelled = true;
      window.clearTimeout(startTimer);
      if (unlockCleanup) unlockCleanup();
      stopAssistantAudio();
    };
  }, [muted, phase]);

  const handleToggleMute = (e: React.MouseEvent) => {
    e.stopPropagation();
    const nextMuted = !muted;
    setMuted(nextMuted);
    setAssistantMuted(nextMuted);
    if (!nextMuted) {
      greetedRef.current = true;
      audioUnlockedRef.current = true;
      void startAssistantMelody(phase);
      void speakAssistantLine(lineIdx);
    }
  };

  // Preload all sprites for zero-flicker frame animation
  useEffect(() => {
    for (const src of ALL_SPRITES) {
      const img = new Image();
      img.src = src;
    }
  }, []);

  // Tự động đổi câu thoại & đọc giọng nói mỗi 5 giây khi không có thao tác
  useEffect(() => {
    const id = window.setInterval(() => {
      setLineIdx((prev) => {
        const next = (prev + 1) % BUBBLE_LINES.length;
        if (!muted && audioUnlockedRef.current && !document.hidden) {
          void speakAssistantLine(next);
        }
        return next;
      });
    }, 5000);
    return () => window.clearInterval(id);
  }, [muted]);

  // Gentle organic walk-pause-wave patrol loop
  useEffect(() => {
    if (hovered) return;
    let cancelled = false;
    const waypoints: { x: number; dir: 'right' | 'left'; waveMs: number }[] = [
      { x: 74, dir: 'right', waveMs: 2400 },
      { x: 48, dir: 'left', waveMs: 2800 },
      { x: 22, dir: 'left', waveMs: 2200 },
      { x: 52, dir: 'right', waveMs: 2600 },
    ];
    let step = 0;
    let timer = 0;

    const runStep = () => {
      if (cancelled) return;
      const wp = waypoints[step % waypoints.length];
      setWaving(false);
      setFacing(wp.dir);
      setPosX(wp.x);

      // Walk takes ~2.8s CSS transition, then pause and wave warmly
      timer = window.setTimeout(() => {
        if (cancelled) return;
        setWaving(true);
        timer = window.setTimeout(() => {
          if (cancelled) return;
          step += 1;
          runStep();
        }, wp.waveMs);
      }, 2800);
    };

    // Initial friendly wave for 1.6s before starting to stroll
    setWaving(true);
    timer = window.setTimeout(runStep, 1600);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [hovered]);

  const isWavingNow = hovered || waving;

  // Cycle real footstep frames while walking (175ms/frame)
  useEffect(() => {
    if (isWavingNow) return;
    const id = window.setInterval(() => {
      setWalkFrame((f) => (f + 1) % WALK_FRAMES.length);
    }, 175);
    return () => window.clearInterval(id);
  }, [isWavingNow]);

  const activeSprite = isWavingNow ? '/brand/assistant-wave.png' : WALK_FRAMES[walkFrame];
  // Bubble smoothly follows her head while staying safely inside the card bounds
  const bubbleLeft = Math.max(38, Math.min(62, posX));
  const tailOffsetPct = Math.max(20, Math.min(80, 50 + (posX - bubbleLeft) * 1.4));

  return (
    <div
      className={`asst-stage phase-${phase}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={() => {
        setBurstKey((k) => k + 1);
        const nextIdx = (lineIdx + 1) % BUBBLE_LINES.length;
        setLineIdx(nextIdx);
        if (!muted) {
          greetedRef.current = true;
          audioUnlockedRef.current = true;
          void startAssistantMelody(phase);
          void speakAssistantLine(nextIdx);
        }
      }}
      role="button"
      tabIndex={0}
      aria-label="Trợ lý ảo SocGO đang chờ giao việc mới"
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onAssignNewTask();
        }
      }}
    >
      {/* Scenic sky + branded SocGO lobby wall */}
      <div className="asst-backdrop" aria-hidden="true">
        <span className="asst-glow-orb" />
        <span className="asst-cloud c1" />
        <span className="asst-cloud c2" />
        <div className="asst-wall-brand">
          <img
            src="/brand/socgo-wall-logo.png"
            alt="SOCGO — Hẹn giờ đi - Chọn giá tốt"
            className="asst-wall-logo"
            draggable={false}
          />
        </div>
        <svg className="asst-decor" viewBox="0 0 420 170" preserveAspectRatio="none">
          {/* Soft potted plant on left */}
          <g opacity="0.6">
            <path d="M28 142 C18 120 10 112 18 102 C26 108 30 124 32 142 Z" fill="#34d399" />
            <path d="M34 142 C42 116 54 108 50 98 C40 102 35 122 32 142 Z" fill="#10b981" />
            <path d="M31 142 C30 118 28 100 34 92 C40 102 36 122 33 142 Z" fill="#059669" />
            <rect x="21" y="140" width="22" height="16" rx="4" fill="#cbd5e1" />
          </g>
        </svg>
        <div className="asst-floor" />
      </div>

      {/* Nút tắt / bật giọng nói & nhạc du dương */}
      <button
        type="button"
        className={`asst-sound-btn${muted ? ' is-muted' : ''}`}
        onClick={handleToggleMute}
        title={muted ? 'Bật giọng trợ lý & nhạc nền' : 'Tắt giọng trợ lý & nhạc nền'}
        aria-label={muted ? 'Bật giọng trợ lý và nhạc nền' : 'Tắt giọng trợ lý và nhạc nền'}
      >
        {muted ? <VolumeX style={{ width: 14, height: 14 }} /> : <Volume2 style={{ width: 14, height: 14 }} />}
      </button>

      {/* Compact 1-line speech bubble gliding right above her head below the wall logo */}
      <div className="asst-bubble-track" style={{ left: `${bubbleLeft}%` }}>
        <div className="asst-bubble" key={lineIdx}>
          <span>{BUBBLE_LINES[lineIdx]}</span>
          <i className="asst-bubble-tail" style={{ left: `${tailOffsetPct}%` }} aria-hidden="true" />
        </div>
      </div>

      {/* Walking / Waving Assistant Character */}
      <div
        className={`asst-walker ${isWavingNow ? 'is-waving' : 'is-walking'}`}
        style={{ left: `${posX}%` }}
      >
        {burstKey > 0 && (
          <span key={burstKey} className="asst-burst" aria-hidden="true">
            ✨
          </span>
        )}
        <div className={`asst-sprite-wrap ${!isWavingNow && facing === 'left' ? 'flip-left' : ''}`}>
          <img
            src={activeSprite}
            alt="Trợ lý SocGO"
            className="asst-sprite"
            draggable={false}
          />
        </div>
        <span className="asst-shadow" aria-hidden="true" />
      </div>

      {/* Subtle bottom status line */}
      <div className="asst-foot" style={{ justifyContent: 'center' }}>
        <span className="asst-status-text">Đã xử lý hết · Sẵn sàng nhận lệnh</span>
      </div>
    </div>
  );
}
