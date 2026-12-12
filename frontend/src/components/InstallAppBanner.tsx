import { useEffect, useState } from 'react';
import { Download, X } from 'lucide-react';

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

/** Shows "Cài đặt ứng dụng" on phones when Chrome says the site can be installed. */
export function InstallAppBanner() {
  const [evt, setEvt] = useState<BeforeInstallPromptEvent | null>(null);
  const [hidden, setHidden] = useState(() => isStandalone() || recentlyDismissed());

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

  if (!evt || hidden) return null;

  const install = async () => {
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
