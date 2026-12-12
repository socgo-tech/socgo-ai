import { useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';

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
  'Hết việc chờ duyệt rồi — mình chạy chiến dịch mới nhé sếp? 🚀',
  'Hôm nay sếp muốn làm video, bài Fanpage hay nhắn Zalo ạ?',
  'Đội AI đang sung sức 100%, chỉ chờ lệnh sếp thôi ạ! 💪',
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

  // Preload all sprites for zero-flicker frame animation
  useEffect(() => {
    for (const src of ALL_SPRITES) {
      const img = new Image();
      img.src = src;
    }
  }, []);

  // Rotate encouraging speech lines every 6.5s
  useEffect(() => {
    const id = window.setInterval(() => {
      setLineIdx((i) => (i + 1) % BUBBLE_LINES.length);
    }, 6500);
    return () => window.clearInterval(id);
  }, []);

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
  // Clamp speech bubble anchor between 26% and 74% so it never clips off the card edges
  const bubbleLeft = Math.max(26, Math.min(74, posX));

  return (
    <div
      className={`asst-stage phase-${phase}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={() => {
        setBurstKey((k) => k + 1);
        setLineIdx((i) => (i + 1) % BUBBLE_LINES.length);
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
      {/* Cozy pastel office backdrop */}
      <div className="asst-backdrop" aria-hidden="true">
        <div className="asst-window">
          <span className="asst-win-orb" />
          <span className="asst-win-cloud c1" />
          <span className="asst-win-cloud c2" />
        </div>
        <svg className="asst-decor" viewBox="0 0 420 170" preserveAspectRatio="none">
          {/* Soft potted plant on left */}
          <g opacity="0.55">
            <path d="M32 132 C22 110 14 102 22 92 C30 98 34 114 36 132 Z" fill="#34d399" />
            <path d="M38 132 C46 106 58 98 54 88 C44 92 39 112 36 132 Z" fill="#10b981" />
            <path d="M35 132 C34 108 32 90 38 82 C44 92 40 112 37 132 Z" fill="#059669" />
            <rect x="25" y="130" width="22" height="16" rx="4" fill="#cbd5e1" />
          </g>
          {/* Minimal floating shelf / accent frame on right */}
          <rect x="315" y="42" width="58" height="36" rx="6" fill="currentColor" opacity="0.06" />
          <rect x="323" y="50" width="26" height="4" rx="2" fill="currentColor" opacity="0.14" />
          <rect x="323" y="59" width="40" height="3" rx="1.5" fill="currentColor" opacity="0.1" />
        </svg>
        <div className="asst-floor" />
      </div>

      {/* Speech bubble floating right above her head — always upright */}
      <div className="asst-bubble-track" style={{ left: `${bubbleLeft}%` }}>
        <div className="asst-bubble" key={lineIdx}>
          <span>{BUBBLE_LINES[lineIdx]}</span>
          <i className="asst-bubble-tail" aria-hidden="true" />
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

      {/* Subtle bottom CTA pill to jump straight into assigning a task */}
      <div className="asst-foot">
        <span className="asst-status-text">Đã xử lý hết · Sẵn sàng nhận lệnh</span>
        <button
          type="button"
          className="asst-cta-btn"
          onClick={(e) => {
            e.stopPropagation();
            onAssignNewTask();
          }}
        >
          <Sparkles style={{ width: 12, height: 12 }} />
          <span>Giao việc mới</span>
        </button>
      </div>
    </div>
  );
}
