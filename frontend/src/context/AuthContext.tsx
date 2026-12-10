import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import type { AuthUser } from '@/types';
import { api, clearStoredAuth, getStoredToken, getStoredUser, setStoredAuth } from '@/lib/api';
import { hasSupabaseConfig, supabase } from '@/lib/supabase';
import { attachSocgoBridge, detachSocgoBridge } from '@/lib/socgoBridge';

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  authMode: 'supabase' | 'local';
  demoHint: { email: string; password: string } | null;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(() => getStoredUser());
  const [loading, setLoading] = useState(true);
  const [authMode, setAuthMode] = useState<'supabase' | 'local'>(hasSupabaseConfig ? 'supabase' : 'local');
  const [demoHint, setDemoHint] = useState<{ email: string; password: string } | null>(null);

  useEffect(() => {
    let mounted = true;
    async function init() {
      try {
        const modeInfo = await api.getAuthMode();
        if (mounted) {
          setAuthMode(modeInfo.mode);
          setDemoHint(modeInfo.demoHint);
        }
      } catch {
        // Backend may still be booting
      }

      try {
        if (hasSupabaseConfig && supabase) {
          const { data } = await supabase.auth.getSession();
          if (data.session?.access_token && data.session.user) {
            const authUser: AuthUser = {
              id: data.session.user.id,
              email: data.session.user.email || '',
              role: 'director',
              name: (data.session.user.user_metadata?.name as string) || 'Giám đốc',
            };
            setStoredAuth(data.session.access_token, authUser);
            if (mounted) setUser(authUser);
            attachSocgoBridge();
            return;
          }
        }

        const token = getStoredToken();
        if (token) {
          const { user: verifiedUser } = await api.me();
          setStoredAuth(token, verifiedUser);
          if (mounted) setUser(verifiedUser);
          attachSocgoBridge();
        } else {
          detachSocgoBridge();
          if (mounted) setUser(null);
        }
      } catch {
        clearStoredAuth();
        detachSocgoBridge();
        if (mounted) setUser(null);
      } finally {
        if (mounted) setLoading(false);
      }
    }
    init();

    if (hasSupabaseConfig && supabase) {
      const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
        if (session?.access_token && session.user) {
          const authUser: AuthUser = {
            id: session.user.id,
            email: session.user.email || '',
            role: 'director',
            name: (session.user.user_metadata?.name as string) || 'Giám đốc',
          };
          setStoredAuth(session.access_token, authUser);
          setUser(authUser);
          attachSocgoBridge();
        } else {
          clearStoredAuth();
          detachSocgoBridge();
          setUser(null);
        }
      });
      return () => {
        mounted = false;
        sub.subscription.unsubscribe();
      };
    }

    return () => {
      mounted = false;
    };
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    if (hasSupabaseConfig && supabase) {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (error || !data.session || !data.user) {
        throw new Error(error?.message || 'Đăng nhập Supabase thất bại.');
      }
      const authUser: AuthUser = {
        id: data.user.id,
        email: data.user.email || email,
        role: 'director',
        name: (data.user.user_metadata?.name as string) || 'Giám đốc',
      };
      setStoredAuth(data.session.access_token, authUser);
      setUser(authUser);
      attachSocgoBridge();
      return;
    }

    const res = await api.login(email, password);
    setStoredAuth(res.access_token, res.user);
    setUser(res.user);
    attachSocgoBridge();
  }, []);

  const logout = useCallback(async () => {
    if (hasSupabaseConfig && supabase) {
      await supabase.auth.signOut().catch(() => {});
    }
    clearStoredAuth();
    detachSocgoBridge();
    setUser(null);
  }, []);

  return (
    <AuthContext.Provider value={{ user, loading, authMode, demoHint, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
