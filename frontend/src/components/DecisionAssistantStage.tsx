import { useEffect, useMemo, useRef, useState } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import {
  isAssistantMuted,
  setAssistantMuted,
  speakAssistantText,
  startAssistantMelody,
  stopAssistantAudio,
} from '@/lib/assistantAudio';

export interface AssistantWorkSummary {
  runningProjectsCount: number;
  todayProjectsCount: number;
  doneTodayProjectsCount: number;
  pendingApprovalsCount: number;
  latestRunningProjectName?: string;
}

interface DecisionAssistantStageProps {
  onAssignNewTask: () => void;
  summary?: AssistantWorkSummary;
  compact?: boolean;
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

export function DecisionAssistantStage({
  onAssignNewTask,
  summary,
  compact = false,
}: DecisionAssistantStageProps) {
  const bubbleLines = useMemo(() => {
    const pending = summary?.pendingApprovalsCount ?? 0;
    const running = summary?.runningProjectsCount ?? 0;
    const today = summary?.todayProjectsCount ?? 0;
    const doneToday = summary?.doneTodayProjectsCount ?? 0;
    const latestName = (summary?.latestRunningProjectName || '').trim();

    if (pending > 0) {
      return [
        `Sếp ơi, có ${pending} việc cần sếp duyệt, sếp xem nhé! 📋`,
        `Sếp duyệt nhanh ${pending} việc bên dưới để đội AI triển khai tiếp ạ! ✨`,
      ];
    }

    if (running > 0) {
      const lines = [
        `Sếp ơi, hiện có ${running} việc đang triển khai và chưa có việc nào cần sếp duyệt, sếp giao thêm việc mới cho nhân viên nhé! ✨`,
        today > 0
          ? `Hôm nay có ${today} dự án (${doneToday} đã xong), đội AI sẵn sàng nhận thêm lệnh sếp ạ! 🚀`
          : `Đội AI đang chạy ${running} dự án rất mượt, sếp giao thêm việc mới nhé! 🚀`,
      ];
      if (latestName) {
        const shortName = latestName.length > 42 ? `${latestName.slice(0, 40)}…` : latestName;
        lines.push(`Đang triển khai “${shortName}” — chưa có việc cần duyệt ạ sếp! 💪`);
      }
      return lines;
    }

    if (doneToday > 0) {
      return [
        `Sếp ơi, cả ${doneToday} dự án hôm nay đã xong 100% và chưa có việc cần duyệt — sếp giao thêm việc mới nhé! 🚀`,
        'Sếp ơi, em đang chờ anh giao việc mới ạ! ✨',
        'Hôm nay làm video hay đăng Fanpage ạ sếp?',
      ];
    }

    return BUBBLE_LINES;
  }, [
    summary?.pendingApprovalsCount,
    summary?.runningProjectsCount,
    summary?.todayProjectsCount,
    summary?.doneTodayProjectsCount,
    summary?.latestRunningProjectName,
  ]);

  const bubbleLinesRef = useRef(bubbleLines);
  bubbleLinesRef.current = bubbleLines;

  const [lineIdx, setLineIdx] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [posX, setPosX] = useState(compact ? 24 : 26); // percentage 16..84
  const [facing, setFacing] = useState<'right' | 'left'>('right');
  const [waving, setWaving] = useState(false);
  const [walkFrame, setWalkFrame] = useState(0);
  const [burstKey, setBurstKey] = useState(0);
  const [phase] = useState<'day' | 'sunset' | 'night'>(() => getPhase());
  const [muted, setMuted] = useState<boolean>(() => isAssistantMuted());
  const greetedRef = useRef(false);
  const audioUnlockedRef = useRef(false);

  // Reset về câu báo cáo chính khi số lượng việc cần duyệt thay đổi
  useEffect(() => {
    setLineIdx(0);
  }, [summary?.pendingApprovalsCount, summary?.runningProjectsCount]);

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
        voiceOk = await speakAssistantText(bubbleLinesRef.current[0] || BUBBLE_LINES[0], 0);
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
            void speakAssistantText(bubbleLinesRef.current[0] || BUBBLE_LINES[0], 0);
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
      const curText = bubbleLinesRef.current[lineIdx % bubbleLinesRef.current.length] || BUBBLE_LINES[0];
      void speakAssistantText(curText, lineIdx);
    }
  };

  // Preload all sprites for zero-flicker frame animation
  useEffect(() => {
    for (const src of ALL_SPRITES) {
      const img = new Image();
      img.src = src;
    }
  }, []);

  // Tự động đổi câu thoại & đọc giọng nói mỗi 8 giây (đủ thời gian đọc trọn câu báo cáo không bị cắt ngang)
  useEffect(() => {
    const id = window.setInterval(() => {
      setLineIdx((prev) => {
        const lines = bubbleLinesRef.current;
        const next = (prev + 1) % Math.max(1, lines.length);
        if (!muted && audioUnlockedRef.current && !document.hidden) {
          void speakAssistantText(lines[next] || BUBBLE_LINES[0], next);
        }
        return next;
      });
    }, 8000);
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

  const safeLineIdx = lineIdx % Math.max(1, bubbleLines.length);
  const currentLine = bubbleLines[safeLineIdx] || BUBBLE_LINES[0];
  const pendingCount = summary?.pendingApprovalsCount ?? 0;
  const runningCount = summary?.runningProjectsCount ?? 0;
  const todayCount = summary?.todayProjectsCount ?? 0;
  const doneTodayCount = summary?.doneTodayProjectsCount ?? 0;

  const statusText =
    pendingCount > 0
      ? `Có ${pendingCount} việc chờ sếp duyệt${runningCount > 0 ? ` · ${runningCount} dự án đang chạy` : ''}`
      : todayCount > 0
      ? `Hôm nay: ${todayCount} dự án · ${runningCount} đang chạy · ${doneTodayCount} xong`
      : runningCount > 0
      ? `Đang triển khai ${runningCount} dự án · Sẵn sàng nhận lệnh`
      : 'Đã xử lý hết · Sẵn sàng nhận lệnh';

  return (
    <div
      className={`asst-stage phase-${phase}${compact ? ' is-compact' : ''}${pendingCount > 0 ? ' has-pending' : ''}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={() => {
        setBurstKey((k) => k + 1);
        const nextIdx = (safeLineIdx + 1) % Math.max(1, bubbleLines.length);
        setLineIdx(nextIdx);
        if (!muted) {
          greetedRef.current = true;
          audioUnlockedRef.current = true;
          void startAssistantMelody(phase);
          void speakAssistantText(bubbleLines[nextIdx] || BUBBLE_LINES[0], nextIdx);
        }
      }}
      role="button"
      tabIndex={0}
      aria-label={pendingCount > 0 ? `Trợ lý SocGO báo có ${pendingCount} việc cần sếp duyệt` : 'Trợ lý ảo SocGO đang báo cáo và chờ giao việc mới'}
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

      {/* Compact speech bubble gliding right above her head below the wall logo */}
      <div className="asst-bubble-track" style={{ left: `${bubbleLeft}%` }}>
        <div className="asst-bubble" key={`${safeLineIdx}-${pendingCount}`}>
          <span>{currentLine}</span>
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
        <span className="asst-status-text">{statusText}</span>
      </div>
    </div>
  );
}
