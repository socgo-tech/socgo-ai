import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { API_BASE, getStoredToken } from '@/lib/api';
import { hasSupabaseConfig, supabase } from '@/lib/supabase';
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

    const cleanups: (() => void)[] = [];

    // 1. Supabase Realtime subscription when configured
    if (hasSupabaseConfig && supabase) {
      const channel = supabase
        .channel('socgo-realtime')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'tasks' }, () => emit('tasks'))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'approvals' }, () => emit('approvals'))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'ceo_messages' }, () => emit('ceo_messages'))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'projects' }, () => emit('projects'))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'agents' }, () => emit('agents'))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'workers' }, () => emit('workers'))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'task_runs' }, () => emit('task_runs'))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'zalo_accounts' }, () => emit('zalo_accounts'))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'zalo_campaigns' }, () => emit('zalo_campaigns'))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'zalo_campaign_logs' }, () => emit('zalo_campaigns'))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'zalo_conversations' }, () => emit('zalo_inbox'))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'zalo_chat_messages' }, () => emit('zalo_inbox'))
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') setConnected(true);
        });

      cleanups.push(() => {
        supabase?.removeChannel(channel);
      });
    }

    // 2. Backend SSE realtime stream (always works cleanly in local mode and supplements Supabase)
    const token = getStoredToken();
    if (token) {
      const es = new EventSource(`${API_BASE}/events?token=${encodeURIComponent(token)}`);
      es.addEventListener('connected', () => setConnected(true));
      es.addEventListener('change', (ev) => {
        try {
          const parsed = JSON.parse((ev as MessageEvent).data) as { channel?: RealtimeTopic };
          if (parsed.channel) emit(parsed.channel);
        } catch {
          // ignore malformed payload
        }
      });
      es.onerror = () => {
        // Browser auto-reconnects SSE cleanly
      };
      cleanups.push(() => es.close());
    }

    return () => {
      cleanups.forEach((fn) => fn());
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

export function useRealtime(topics?: RealtimeTopic[], onEvent?: Listener) {
  const ctx = useContext(RealtimeContext);
  if (!ctx) throw new Error('useRealtime must be used inside RealtimeProvider');

  const cbRef = useRef(onEvent);
  cbRef.current = onEvent;

  useEffect(() => {
    if (!topics || topics.length === 0 || !onEvent) return;
    return ctx.subscribe(topics, () => cbRef.current?.());
  }, [ctx, JSON.stringify(topics)]);

  return ctx;
}
