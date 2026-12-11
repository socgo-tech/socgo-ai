import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import type { AuthUser } from '@/types';
import { api, clearStoredAuth, getStoredToken, getStoredUser, setStoredAuth } from '@/lib/api';
import { attachSocgoBridge, detachSocgoBridge } from '@/lib/socgoBridge';

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  authMode: 'postgres';
  demoHint: { email: string; password: string } | null;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(() => getStoredUser());
  const [loading, setLoading] = useState(true);
  const [authMode] = useState<'postgres'>('postgres');
  const [demoHint, setDemoHint] = useState<{ email: string; password: string } | null>(null);

  useEffect(() => {
    let mounted = true;
    async function init() {
      try {
        const modeInfo = await api.getAuthMode();
        if (mounted) {
          setDemoHint(modeInfo.demoHint);
        }
      } catch {
        // Backend may still be booting
      }

      try {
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

    return () => {
      mounted = false;
    };
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const res = await api.login(email, password);
    setStoredAuth(res.access_token, res.user);
    setUser(res.user);
    attachSocgoBridge();
  }, []);

  const logout = useCallback(async () => {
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
