import { useEffect, useState } from 'react';
import { Download, PlusSquare, Share, X } from 'lucide-react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const DISMISS_KEY = 'socgo-install-dismissed-at';
const DISMISS_DAYS = 3;

function isStandalone() {
  return (
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

function recentlyDismissed() {
  try {
    const at = Number(localStorage.getItem(DISMISS_KEY) || 0);
    return at > 0 && Date.now() - at < DISMISS_DAYS * 86400000;
  } catch {
    return false;
  }
}

function isIosSafari() {
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  // Only Safari can add to Home Screen on older iOS; skip in-app browsers (Zalo, Facebook...).
  const inApp = /FBAN|FBAV|Instagram|Zalo|Line\//i.test(ua);
  return ios && !inApp;
}

/** Shows "Cài đặt ứng dụng" on phones: a real install button on Android/Chrome, step hints on iPhone. */
export function InstallAppBanner() {
  const [evt, setEvt] = useState<BeforeInstallPromptEvent | null>(null);
  const [hidden, setHidden] = useState(() => isStandalone() || recentlyDismissed());
  const [ios] = useState(() => isIosSafari());

  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setEvt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setEvt(null);
      setHidden(true);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  if (hidden) return null;
  if (!evt && !ios) return null;

  const install = async () => {
    if (!evt) return;
    await evt.prompt();
    const choice = await evt.userChoice.catch(() => null);
    setEvt(null);
    if (choice?.outcome !== 'accepted') dismiss();
  };

  const dismiss = () => {
    try {
      localStorage.setItem(DISMISS_KEY, String(Date.now()));
    } catch {
      /* ignore */
    }
    setHidden(true);
  };

  if (!evt && ios) {
    return (
      <div className="install-banner install-banner--ios" role="dialog" aria-label="Cài đặt ứng dụng SocGO AI">
        <img src="/icons/icon-192.png" alt="" className="install-banner__icon" />
        <div className="install-banner__text">
          <strong>Cài app SocGO AI lên iPhone</strong>
          <span>
            Bấm nút Chia sẻ <Share size={14} className="install-banner__glyph" /> bên dưới, rồi chọn{' '}
            <b>
              Thêm vào MH chính <PlusSquare size={14} className="install-banner__glyph" />
            </b>
          </span>
        </div>
        <button type="button" className="install-banner__close" onClick={dismiss} aria-label="Để sau">
          <X size={18} />
        </button>
      </div>
    );
  }

  return (
    <div className="install-banner" role="dialog" aria-label="Cài đặt ứng dụng SocGO AI">
      <img src="/icons/icon-192.png" alt="" className="install-banner__icon" />
      <div className="install-banner__text">
        <strong>Cài app SocGO AI</strong>
        <span>Mở nhanh từ màn hình điện thoại</span>
      </div>
      <button type="button" className="install-banner__btn" onClick={install}>
        <Download size={16} /> Cài đặt
      </button>
      <button type="button" className="install-banner__close" onClick={dismiss} aria-label="Để sau">
        <X size={18} />
      </button>
    </div>
  );
}
