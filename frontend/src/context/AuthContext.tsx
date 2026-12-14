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
  const initialToken = getStoredToken();
  const initialUser = initialToken ? getStoredUser() : null;

  const [user, setUser] = useState<AuthUser | null>(initialUser);
  // Nếu đã có sẵn token + user trong localStorage -> vào thẳng giao diện ngay (không treo màn hình trắng),
  // chỉ hiện màn hình chờ khi chưa có cached user nhưng đang có token cần xác thực.
  const [loading, setLoading] = useState<boolean>(() => Boolean(initialToken && !initialUser));
  const [authMode] = useState<'postgres'>('postgres');
  const [demoHint, setDemoHint] = useState<{ email: string; password: string } | null>(null);

  useEffect(() => {
    let mounted = true;

    // 1. Lấy gợi ý đăng nhập (demoHint) chạy nền song song, tuyệt đối không chặn giao diện
    api
      .getAuthMode()
      .then((modeInfo) => {
        if (mounted) setDemoHint(modeInfo.demoHint);
      })
      .catch(() => {
        // Bỏ qua khi backend đang khởi động lại
      });

    // 2. Xác thực phiên làm việc với backend (ngầm ở nền nếu đã có cached user)
    async function verifySession() {
      const token = getStoredToken();
      if (!token) {
        detachSocgoBridge();
        if (mounted) {
          setUser(null);
          setLoading(false);
        }
        return;
      }

      if (initialUser) {
        attachSocgoBridge();
      }

      try {
        const { user: verifiedUser } = await api.me();
        setStoredAuth(token, verifiedUser);
        if (mounted) setUser(verifiedUser);
        attachSocgoBridge();
      } catch (err) {
        const status = (err as { status?: number })?.status;
        // Chỉ xóa phiên & đá ra Login khi backend xác nhận rõ ràng 401/403 (token hết hạn hoặc không hợp lệ).
        // Nếu 502/503/504 hoặc mất mạng tạm lúc VPS đang deploy restart -> giữ nguyên phiên đã lưu!
        if (status === 401 || status === 403 || !initialUser) {
          clearStoredAuth();
          detachSocgoBridge();
          if (mounted) setUser(null);
        }
      } finally {
        if (mounted) setLoading(false);
      }
    }

    void verifySession();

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
