import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { API_BASE, getStoredToken } from '@/lib/api';
import { useAuth } from './AuthContext';

export type RealtimeTopic =
  | 'tasks'
  | 'approvals'
  | 'ceo_messages'
  | 'projects'
  | 'agents'
  | 'knowledge'
  | 'skills'
  | 'settings'
  | 'workers'
  | 'task_runs'
  | 'zalo_accounts'
  | 'zalo_campaigns'
  | 'zalo_inbox'
  | 'email_accounts'
  | 'email_campaigns'
  | 'email_contacts'
  | 'email_inbox'
  | 'social_accounts'
  | 'social_targets'
  | 'social_posts'
  | 'social_browser_jobs'
  | 'crm_customers'
  | 'ceo_monitor_logs'
  | 'process_upgrades';

type Listener = () => void;

interface RealtimeContextValue {
  connected: boolean;
  subscribe: (topics: RealtimeTopic[], callback: Listener) => () => void;
  notifyLocal: (topic: RealtimeTopic) => void;
}

const RealtimeContext = createContext<RealtimeContextValue | null>(null);

export function RealtimeProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const [connected, setConnected] = useState(false);
  const listenersRef = useRef<Map<RealtimeTopic, Set<Listener>>>(new Map());

  const emit = useCallback((topic: RealtimeTopic) => {
    const set = listenersRef.current.get(topic);
    if (set) {
      set.forEach((fn) => fn());
    }
  }, []);

  useEffect(() => {
    if (!user) {
      setConnected(false);
      return;
    }

    const token = getStoredToken();
    if (!token) return;

    // Khi máy chủ khởi động lại, Nginx trả 502 cho luồng SSE và trình duyệt KHÔNG tự nối lại
    // (EventSource chuyển sang CLOSED). Tự nối lại và tải lại dữ liệu để không lỡ tin CEO trả lời.
    let es: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    let attempt = 0;
    let hadConnection = false;

    const connect = () => {
      if (stopped) return;
      es = new EventSource(`${API_BASE}/events?token=${encodeURIComponent(getStoredToken() || token)}`);
      es.addEventListener('connected', () => {
        setConnected(true);
        attempt = 0;
        if (hadConnection) {
          // Đã mất kết nối một lúc: báo mọi màn hình tải lại
          listenersRef.current.forEach((_set, topic) => emit(topic));
        }
        hadConnection = true;
      });
      es.addEventListener('change', (ev) => {
        try {
          const parsed = JSON.parse((ev as MessageEvent).data) as { channel?: RealtimeTopic };
          if (parsed.channel) emit(parsed.channel);
        } catch {
          // Bỏ qua payload không hợp lệ
        }
      });
      es.onerror = () => {
        setConnected(false);
        if (es && es.readyState === EventSource.CLOSED) {
          es.close();
          es = null;
          const delay = Math.min(15000, 1000 * 2 ** Math.min(attempt, 4));
          attempt++;
          retryTimer = setTimeout(connect, delay);
        }
        // readyState CONNECTING: trình duyệt đang tự nối lại
      };
    };

    connect();

    const onVisible = () => {
      if (document.visibilityState === 'visible' && !es && !stopped) {
        if (retryTimer) clearTimeout(retryTimer);
        connect();
      }
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', onVisible);
      if (retryTimer) clearTimeout(retryTimer);
      es?.close();
    };
  }, [user?.id, emit]);

  const subscribe = useCallback((topics: RealtimeTopic[], callback: Listener) => {
    topics.forEach((t) => {
      if (!listenersRef.current.has(t)) listenersRef.current.set(t, new Set());
      listenersRef.current.get(t)!.add(callback);
    });
    return () => {
      topics.forEach((t) => {
        listenersRef.current.get(t)?.delete(callback);
      });
    };
  }, []);

  const value = useMemo(
    () => ({ connected, subscribe, notifyLocal: emit }),
    [connected, subscribe, emit]
  );

  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}

export function useRealtime(topics?: RealtimeTopic[], onEvent?: Listener, debounceMs = 250) {
  const ctx = useContext(RealtimeContext);
  if (!ctx) throw new Error('useRealtime must be used inside RealtimeProvider');

  const cbRef = useRef(onEvent);
  cbRef.current = onEvent;

  useEffect(() => {
    if (!topics || topics.length === 0 || !onEvent) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsub = ctx.subscribe(topics, () => {
      if (debounceMs <= 0) {
        cbRef.current?.();
        return;
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        cbRef.current?.();
      }, debounceMs);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsub();
    };
  }, [ctx, JSON.stringify(topics), debounceMs]);

  return ctx;
}
