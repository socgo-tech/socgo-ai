import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  Cloud,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSun,
  MapPin,
  Moon,
  Sparkles,
  Sun,
} from 'lucide-react';

interface CityPreset {
  id: string;
  name: string;
  lat: number;
  lon: number;
}

const VN_CITIES: CityPreset[] = [
  { id: 'hanoi', name: 'Hà Nội', lat: 21.0285, lon: 105.8542 },
  { id: 'hcm', name: 'TP.HCM', lat: 10.8231, lon: 106.6297 },
  { id: 'danang', name: 'Đà Nẵng', lat: 16.0544, lon: 108.2022 },
  { id: 'haiphong', name: 'Hải Phòng', lat: 20.8449, lon: 106.6881 },
  { id: 'cantho', name: 'Cần Thơ', lat: 10.0452, lon: 105.7469 },
];

interface WeatherState {
  temp: number;
  humidity: number;
  code: number;
  isDay: boolean;
  cityName: string;
  fetchedAt: number;
}

interface OccasionTheme {
  id: string;
  badge: string;
  emoji: string;
  subtitle: string;
  tone: 'default' | 'tet' | 'holiday' | 'xmas' | 'business' | 'autumn' | 'weekend';
}

const WEATHER_CITY_KEY = 'socgo_weather_city';
const WEATHER_CACHE_PREFIX = 'socgo_weather_cache_v1_';
const CACHE_TTL_MS = 20 * 60 * 1000;

function pad2(n: number) {
  return String(n).padStart(2, '0');
}

function toYmd(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

type DayPhase = 'morning' | 'day' | 'sunset' | 'night';

function getDayPhase(hour: number): DayPhase {
  if (hour >= 5 && hour < 11) return 'morning';
  if (hour >= 11 && hour < 17) return 'day';
  if (hour >= 17 && hour < 19) return 'sunset';
  return 'night';
}

/**
 * Xác định bối cảnh lễ, Tết (Dương lịch + mốc Âm lịch 2025–2028) & mùa trong năm.
 */
function resolveOccasion(now: Date): OccasionTheme {
  const m = now.getMonth() + 1;
  const d = now.getDate();
  const ymd = toYmd(now);
  const dow = now.getDay(); // 0 = CN, 6 = T7

  // 1. Tết Nguyên Đán (28 Tết → Mùng 6 Tết) 2025–2028
  const tetRanges: [string, string][] = [
    ['2025-01-27', '2025-02-03'],
    ['2026-02-15', '2026-02-22'],
    ['2027-02-04', '2027-02-11'],
    ['2028-01-24', '2028-01-31'],
  ];
  for (const [start, end] of tetRanges) {
    if (ymd >= start && ymd <= end) {
      return {
        id: 'tet',
        emoji: '🧧',
        badge: 'Tết Nguyên Đán · An Khang Thịnh Vượng',
        subtitle: 'Chúc anh năm mới vạn sự hanh thông, đột phá doanh thu cùng đội ngũ SocGO AI!',
        tone: 'tet',
      };
    }
  }

  // 2. Giỗ Tổ Hùng Vương (10/3 Âm lịch) 2025–2028
  const hungVuongDates = ['2025-04-07', '2026-04-26', '2027-04-16', '2028-04-04'];
  if (hungVuongDates.includes(ymd)) {
    return {
      id: 'hung-vuong',
      emoji: '🇻🇳',
      badge: 'Giỗ Tổ Hùng Vương 10/3 Âm lịch',
      subtitle: 'Hôm nay là ngày lễ Giỗ Tổ. AI CEO vẫn trực 24/7 sẵn sàng hỗ trợ anh khi cần.',
      tone: 'holiday',
    };
  }

  // 3. Tết Trung Thu (14–16/8 Âm lịch) 2025–2028
  const midAutumnRanges: [string, string][] = [
    ['2025-10-05', '2025-10-07'],
    ['2026-09-24', '2026-09-26'],
    ['2027-09-14', '2027-09-16'],
    ['2028-10-02', '2028-10-04'],
  ];
  for (const [start, end] of midAutumnRanges) {
    if (ymd >= start && ymd <= end) {
      return {
        id: 'mid-autumn',
        emoji: '🏮',
        badge: 'Tết Trung Thu · Đoàn Viên',
        subtitle: 'Chúc anh và gia đình mùa Trung Thu ấm áp. AI CEO sẵn sàng triển khai kế hoạch hôm nay.',
        tone: 'autumn',
      };
    }
  }

  // 4. Các ngày lễ Dương lịch & sự kiện đặc biệt trong năm
  if ((m === 12 && d >= 30) || (m === 1 && d <= 2)) {
    return {
      id: 'new-year',
      emoji: '🎆',
      badge: `Chào Năm Mới ${m === 12 ? now.getFullYear() + 1 : now.getFullYear()}`,
      subtitle: 'Khởi đầu năm mới tràn đầy năng lượng — hôm nay anh muốn triển khai mục tiêu nào trước?',
      tone: 'tet',
    };
  }
  if (m === 2 && d === 14) {
    return {
      id: 'valentine',
      emoji: '💐',
      badge: 'Ngày 14/2 · Năng lượng tích cực',
      subtitle: 'AI CEO đã sẵn sàng đồng hành cùng anh trong các chiến dịch hôm nay.',
      tone: 'holiday',
    };
  }
  if (m === 3 && d === 8) {
    return {
      id: 'women-day',
      emoji: '🌷',
      badge: 'Quốc tế Phụ nữ 8/3',
      subtitle: 'Không khí 8/3 rộn ràng — thích hợp đẩy mạnh chiến dịch tri ân khách hàng & đối tác.',
      tone: 'holiday',
    };
  }
  if ((m === 4 && d >= 29) || (m === 5 && d <= 2)) {
    return {
      id: '30-4',
      emoji: '🇻🇳',
      badge: 'Kỳ nghỉ Lễ 30/4 – 1/5',
      subtitle: 'Chúc anh kỳ nghỉ lễ thư thái. Đội ngũ AI vẫn trực vận hành tự động 24/7.',
      tone: 'holiday',
    };
  }
  if ((m === 8 && d >= 31) || (m === 9 && d <= 3)) {
    return {
      id: '2-9',
      emoji: '🇻🇳',
      badge: 'Chào mừng Quốc khánh 2/9',
      subtitle: 'Chúc anh dịp lễ Quốc khánh bình an. AI CEO luôn sẵn sàng nhận chỉ đạo từ anh.',
      tone: 'holiday',
    };
  }
  if (m === 10 && d === 13) {
    return {
      id: 'entrepreneur',
      emoji: '🏆',
      badge: 'Ngày Doanh nhân Việt Nam 13/10',
      subtitle: 'Chúc Giám đốc bản lĩnh vững vàng, đưa SocGO bứt phá mạnh mẽ hơn nữa!',
      tone: 'business',
    };
  }
  if (m === 10 && d === 20) {
    return {
      id: 'vn-women-day',
      emoji: '🌹',
      badge: 'Ngày Phụ nữ Việt Nam 20/10',
      subtitle: 'Chào mừng 20/10 — AI CEO sẵn sàng triển khai chương trình chăm sóc khách hàng.',
      tone: 'holiday',
    };
  }
  if (m === 11 && d === 20) {
    return {
      id: 'teachers-day',
      emoji: '📚',
      badge: 'Ngày Nhà giáo Việt Nam 20/11',
      subtitle: 'Hôm nay 20/11 — AI CEO đã sẵn sàng triển khai công việc cùng anh.',
      tone: 'business',
    };
  }
  if (m === 12 && d >= 10 && d <= 26) {
    return {
      id: 'christmas',
      emoji: '🎄',
      badge: d >= 23 && d <= 25 ? 'Giáng Sinh An Lành' : 'Mùa Giáng Sinh · Tăng tốc cuối năm',
      subtitle: 'Không khí lễ hội cuối năm đã về — cùng AI CEO chốt mục tiêu tháng 12 thật rực rỡ!',
      tone: 'xmas',
    };
  }

  // 5. Cuối tuần
  if (dow === 0 || dow === 6) {
    return {
      id: 'weekend',
      emoji: '☕',
      badge: dow === 6 ? 'Thứ Bảy năng lượng' : 'Chủ Nhật thư thái',
      subtitle: 'Cuối tuần nhẹ nhàng — AI CEO vẫn trực 24/7, anh cần giao việc gì cứ nhắn em nhé.',
      tone: 'weekend',
    };
  }

  // 6. Ngày làm việc theo mùa
  if (m >= 2 && m <= 4) {
    return {
      id: 'spring',
      emoji: '🌱',
      badge: 'Nhịp làm việc Mùa Xuân',
      subtitle: 'AI CEO đã sẵn sàng. Hôm nay anh muốn triển khai việc gì?',
      tone: 'default',
    };
  }
  if (m >= 5 && m <= 7) {
    return {
      id: 'summer',
      emoji: '☀️',
      badge: 'Nhịp tăng tốc Mùa Hè',
      subtitle: 'AI CEO đã sẵn sàng. Hôm nay anh muốn triển khai việc gì?',
      tone: 'default',
    };
  }
  if (m >= 8 && m <= 10) {
    return {
      id: 'autumn',
      emoji: '🍂',
      badge: 'Nhịp làm việc Mùa Thu',
      subtitle: 'AI CEO đã sẵn sàng. Hôm nay anh muốn triển khai việc gì?',
      tone: 'autumn',
    };
  }
  return {
    id: 'winter',
    emoji: '✨',
    badge: 'Tăng tốc Quý 4',
    subtitle: 'AI CEO đã sẵn sàng. Hôm nay anh muốn triển khai việc gì?',
    tone: 'default',
  };
}

function describeWeather(code: number, isDay: boolean): { label: string; kind: 'sun' | 'moon' | 'partly' | 'cloud' | 'fog' | 'rain' | 'storm' } {
  if (code === 0) return { label: isDay ? 'Trời quang' : 'Đêm quang', kind: isDay ? 'sun' : 'moon' };
  if (code === 1 || code === 2) return { label: 'Ít mây', kind: isDay ? 'partly' : 'cloud' };
  if (code === 3) return { label: 'Nhiều mây', kind: 'cloud' };
  if (code === 45 || code === 48) return { label: 'Sương mù', kind: 'fog' };
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return { label: code >= 63 || code >= 81 ? 'Mưa rào' : 'Mưa nhẹ', kind: 'rain' };
  if (code >= 95) return { label: 'Có dông', kind: 'storm' };
  return { label: 'Có mây', kind: 'cloud' };
}

function WeatherGlyph({ kind }: { kind: ReturnType<typeof describeWeather>['kind'] }) {
  const s = { width: 15, height: 15, flex: 'none' as const };
  if (kind === 'sun') return <Sun style={{ ...s, color: '#ea580c' }} />;
  if (kind === 'moon') return <Moon style={{ ...s, color: '#4f46e5' }} />;
  if (kind === 'partly') return <CloudSun style={{ ...s, color: '#d97706' }} />;
  if (kind === 'rain') return <CloudRain style={{ ...s, color: '#0284c7' }} />;
  if (kind === 'storm') return <CloudLightning style={{ ...s, color: '#7c3aed' }} />;
  if (kind === 'fog') return <CloudFog style={{ ...s, color: '#64748b' }} />;
  return <Cloud style={{ ...s, color: '#64748b' }} />;
}

export function DashboardHeroHead() {
  const [now, setNow] = useState(() => new Date());
  const [cityId, setCityId] = useState<string>(() => localStorage.getItem(WEATHER_CITY_KEY) || 'hanoi');
  const [weather, setWeather] = useState<WeatherState | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const city = useMemo(() => VN_CITIES.find((c) => c.id === cityId) || VN_CITIES[0], [cityId]);
  const occasion = useMemo(() => resolveOccasion(now), [now]);
  const dayPhase = useMemo(() => getDayPhase(now.getHours()), [now]);

  const todayWeekday = useMemo(
    () =>
      now.toLocaleDateString('vi-VN', {
        weekday: 'long',
      }),
    [now]
  );

  const todayDateNum = useMemo(
    () =>
      now.toLocaleDateString('vi-VN', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
      }),
    [now]
  );

  const todayDisplay = `${todayWeekday}, ${todayDateNum}`;

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const cacheKey = `${WEATHER_CACHE_PREFIX}${city.id}`;
    try {
      const raw = localStorage.getItem(cacheKey);
      if (raw) {
        const parsed = JSON.parse(raw) as WeatherState;
        if (parsed && Date.now() - parsed.fetchedAt < CACHE_TTL_MS) {
          setWeather(parsed);
          return;
        }
      }
    } catch {
      // ignore storage errors
    }

    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${city.lat}&longitude=${city.lon}` +
      `&current=temperature_2m,relative_humidity_2m,weather_code,is_day&timezone=Asia%2FHo_Chi_Minh`;

    fetch(url)
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (cancelled || !json?.current) return;
        const next: WeatherState = {
          temp: Math.round(Number(json.current.temperature_2m)),
          humidity: Math.round(Number(json.current.relative_humidity_2m || 0)),
          code: Number(json.current.weather_code ?? 0),
          isDay: Number(json.current.is_day ?? 1) === 1,
          cityName: city.name,
          fetchedAt: Date.now(),
        };
        setWeather(next);
        try {
          localStorage.setItem(cacheKey, JSON.stringify(next));
        } catch {
          // ignore
        }
      })
      .catch(() => {
        // fail silently — weather pill simply hides if offline
      });

    return () => {
      cancelled = true;
    };
  }, [city]);

  const weatherMeta = weather ? describeWeather(weather.code, weather.isDay) : null;

  return (
    <div className={`v2-page-head v2-hero-banner tone-${occasion.tone} phase-${dayPhase}`}>
      {/* Painterly atmospheric canvas: celestial orb, aurora, gentle horizon hills & seasonal silhouette */}
      <div className="v2-hero-sky" aria-hidden="true">
        <span className="v2-hero-orb" />
        <span className="v2-hero-aurora" />
        <svg className="v2-hero-art" viewBox="0 0 1200 180" preserveAspectRatio="none">
          <defs>
            <linearGradient id="heroHillBack" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.14" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0.02" />
            </linearGradient>
            <linearGradient id="heroHillFront" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.22" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0.04" />
            </linearGradient>
          </defs>
          {/* Soft rolling watercolor horizon layers */}
          <path
            d="M0,140 C180,95 360,155 580,115 C800,75 980,130 1200,92 L1200,180 L0,180 Z"
            fill="url(#heroHillBack)"
          />
          <path
            d="M0,156 C240,126 420,168 680,134 C910,104 1060,148 1200,126 L1200,180 L0,180 Z"
            fill="url(#heroHillFront)"
          />
          {dayPhase === 'night' && (
            <g opacity="0.55">
              {/* Soft crescent moon in upper sky */}
              <path
                d="M845 28 A18 18 0 1 0 868 50 A14 14 0 1 1 845 28 Z"
                fill="#fef9c3"
              />
              <circle cx="770" cy="36" r="1.6" fill="#ffffff" opacity="0.85" />
              <circle cx="910" cy="48" r="1.4" fill="#e0e7ff" opacity="0.7" />
              <circle cx="655" cy="26" r="1.8" fill="#fef08a" opacity="0.75" />
              <circle cx="515" cy="42" r="1.2" fill="#ffffff" opacity="0.55" />
            </g>
          )}
          {occasion.tone === 'xmas' && (
            <g opacity="0.28" fill="currentColor">
              {/* Gentle pine tree silhouettes along the misty ridge */}
              <polygon points="620,145 632,108 644,145" />
              <polygon points="642,148 652,118 662,148" />
              <polygon points="738,142 748,112 758,142" />
            </g>
          )}
        </svg>
      </div>

      <div className="v2-hero-left">
        <div className="v2-hero-occasion">
          <span className="v2-hero-emoji" aria-hidden="true">
            {occasion.emoji}
          </span>
          <span className="v2-hero-occasion-text">{occasion.badge}</span>
          <Sparkles className="v2-hero-sparkle" style={{ width: 14, height: 14, opacity: 0.85, flex: 'none' }} />
        </div>
        <p className="muted v2-hero-sub">{occasion.subtitle}</p>
      </div>

      <div className="v2-hero-right">
        <div className="v2-date-line" title={todayDisplay}>
          <Calendar className="v2-date-ico" style={{ width: 14, height: 14 }} />
          <div className="v2-date-stack">
            <span className="v2-date-weekday">{todayWeekday}</span>
            <span className="v2-date-num">{todayDateNum}</span>
          </div>
          <span className="v2-date-inline">{todayDisplay}</span>
        </div>

        <span className="v2-hero-divider" aria-hidden="true" />

        <div className="v2-weather-wrap" ref={menuRef}>
          <button
            type="button"
            className="v2-weather-pill"
            onClick={() => setMenuOpen((v) => !v)}
            title="Bấm để đổi thành phố xem thời tiết"
            aria-expanded={menuOpen}
          >
            {weatherMeta && weather ? (
              <>
                <span className="v2-weather-glyph">
                  <WeatherGlyph kind={weatherMeta.kind} />
                </span>
                <strong className="v2-weather-temp">{weather.temp}°</strong>
                <div className="v2-weather-meta">
                  <span className="v2-weather-city">
                    <MapPin style={{ width: 11, height: 11 }} />
                    {weather.cityName}
                  </span>
                  <span className="v2-weather-desc">{weatherMeta.label}</span>
                </div>
              </>
            ) : (
              <>
                <CloudSun style={{ width: 16, height: 16, color: '#d97706' }} />
                <span className="v2-weather-city">{city.name}</span>
              </>
            )}
          </button>

          {menuOpen && (
            <div className="v2-weather-menu" role="menu">
              <div className="tiny muted v2-weather-menu-head">Chọn khu vực thời tiết</div>
              {VN_CITIES.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  role="menuitem"
                  className={`v2-weather-opt${c.id === city.id ? ' active' : ''}`}
                  onClick={() => {
                    setCityId(c.id);
                    try {
                      localStorage.setItem(WEATHER_CITY_KEY, c.id);
                    } catch {
                      // ignore
                    }
                    setMenuOpen(false);
                  }}
                >
                  <MapPin style={{ width: 13, height: 13 }} />
                  <span>{c.name}</span>
                </button>
              ))}
              {weather && weather.humidity > 0 && (
                <div className="tiny muted v2-weather-menu-foot">
                  Độ ẩm hiện tại: <b>{weather.humidity}%</b>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
