import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Briefcase,
  Code2,
  Eye,
  EyeOff,
  Megaphone,
  Moon,
  ShieldCheck,
  Sparkles,
  Sun,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';
import { useToast } from '@/context/ToastContext';
import { Dialog, DialogContent } from '@/components/ui/dialog';

export function LoginPage() {
  const { user, login, authMode, demoHint } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const { showToast } = useToast();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [forgotOpen, setForgotOpen] = useState(false);

  useEffect(() => {
    if (user) {
      navigate('/', { replace: true });
    }
  }, [user, navigate]);

  useEffect(() => {
    if (authMode === 'local' && demoHint) {
      setEmail(demoHint.email);
      setPassword(demoHint.password);
    }
  }, [authMode, demoHint]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await login(email.trim(), password);
      showToast('Đăng nhập thành công. Chào mừng Giám đốc trở lại!');
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Đăng nhập thất bại.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="v2-login-page">
      <section className="v2-login-main">
        <div className="v2-login-top">
          <div className="v2-brand">
            <img
              className="v2-brand-logo"
              src="/brand/socgo-logo.png"
              alt="SOCGO — Hẹn giờ đi - Chọn giá tốt"
            />
            <span className="v2-brand-name" style={{ fontSize: 15 }}>
              SocGO AI
            </span>
          </div>

          <button
            type="button"
            className="v2-icon-btn"
            aria-label={theme === 'dark' ? 'Chuyển giao diện sáng' : 'Chuyển giao diện tối'}
            onClick={toggleTheme}
          >
            {theme === 'dark' ? <Sun className="icon" /> : <Moon className="icon" />}
          </button>
        </div>

        <div className="v2-login-form-wrap">
          <h1>Đăng nhập</h1>
          <p className="muted" style={{ marginBottom: 28 }}>
            Chào mừng anh trở lại không gian điều hành SocGO AI.
          </p>

          <form className="stack" style={{ gap: 18 }} onSubmit={handleSubmit}>
            <div className="stack" style={{ gap: 6 }}>
              <label htmlFor="email" className="small strong">
                Email công việc
              </label>
              <input
                id="email"
                className="field"
                type="email"
                required
                autoComplete="username"
                placeholder="ten@socgo.vn"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>

            <div className="stack" style={{ gap: 6 }}>
              <div className="between">
                <label htmlFor="password" className="small strong">
                  Mật khẩu
                </label>
                <button type="button" className="link-btn" onClick={() => setForgotOpen(true)}>
                  Quên mật khẩu?
                </button>
              </div>
              <div className="v2-password-wrap">
                <input
                  id="password"
                  className="field"
                  type={showPass ? 'text' : 'password'}
                  required
                  minLength={6}
                  autoComplete="current-password"
                  placeholder="Nhập mật khẩu"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button
                  type="button"
                  className="v2-icon-btn"
                  aria-label={showPass ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                  aria-pressed={showPass}
                  onClick={() => setShowPass((v) => !v)}
                >
                  {showPass ? <EyeOff className="icon" /> : <Eye className="icon" />}
                </button>
              </div>
            </div>

            {error && (
              <div className="zalo-note red" role="alert">
                {error}
              </div>
            )}

            <button
              className="btn primary"
              style={{ minHeight: 46, width: '100%' }}
              type="submit"
              disabled={submitting}
            >
              {submitting ? 'Đang xác thực...' : 'Đăng nhập'}
              <ArrowRight className="icon" />
            </button>

            <div className="row" style={{ justifyContent: 'center' }}>
              <span className="tiny muted">Chưa có tài khoản?</span>
              <button type="button" className="link-btn" onClick={() => setForgotOpen(true)}>
                Liên hệ quản trị viên
              </button>
            </div>
          </form>

          {authMode === 'local' && demoHint && (
            <div style={{ marginTop: 22, paddingTop: 16, borderTop: '1px solid var(--border)' }}>
              <p className="tiny muted">
                Chế độ cục bộ · Tài khoản mặc định: <b>{demoHint.email}</b> / <b>{demoHint.password}</b>
              </p>
            </div>
          )}
        </div>

        <footer className="v2-login-footer">
          <span>© 2026 SocGO AI</span>
          <button type="button" className="link-btn" onClick={() => setForgotOpen(true)}>
            Trợ giúp
          </button>
        </footer>
      </section>

      <aside className="v2-login-visual" aria-label="Giới thiệu mô hình điều hành">
        <div className="v2-visual-kicker">
          <span className="v2-dot" style={{ color: '#60a5fa' }} />
          HỆ ĐIỀU HÀNH DOANH NGHIỆP BẰNG AI
        </div>

        <div>
          <h2>
            Một đầu mối.
            <br />
            Cả doanh nghiệp AI.
          </h2>
          <p style={{ marginTop: 16 }}>
            Anh giao mục tiêu cho AI CEO. Đội ngũ AI tự phối hợp thực thi, kiểm tra và trình các quyết định quan trọng.
          </p>
        </div>

        <div className="v2-flow-panel">
          <div className="row">
            <span className="avatar" style={{ background: '#0056E0', color: '#fff' }}>
              <Sparkles className="icon" />
            </span>
            <div>
              <div className="strong" style={{ color: '#fff' }}>
                AI CEO
              </div>
              <div style={{ fontSize: 12, color: '#b8c9e4' }}>Lập kế hoạch · Điều phối · Báo cáo</div>
            </div>
          </div>

          <div className="v2-flow-line" />

          <div className="v2-flow-teams">
            <div>
              <Code2 className="icon" style={{ margin: 'auto', color: '#DCEEFF' }} />
              <span className="strong" style={{ color: '#fff' }}>
                AI Tech
              </span>
              <small style={{ color: '#e6efff' }}>Phòng Công nghệ</small>
            </div>
            <div>
              <Megaphone className="icon" style={{ margin: 'auto', color: '#DCEEFF' }} />
              <span className="strong" style={{ color: '#fff' }}>
                AI Marketing
              </span>
              <small style={{ color: '#e6efff' }}>Phòng Marketing</small>
            </div>
            <div>
              <Briefcase className="icon" style={{ margin: 'auto', color: '#DCEEFF' }} />
              <span className="strong" style={{ color: '#fff' }}>
                AI Sales
              </span>
              <small style={{ color: '#e6efff' }}>Phòng Kinh doanh</small>
            </div>
          </div>

          <div className="v2-flow-bottom">
            <ShieldCheck className="icon" style={{ color: '#F9A10B' }} />
            <span>Giám đốc kiểm soát mọi hành động gửi ra ngoài.</span>
          </div>
        </div>
      </aside>

      <Dialog open={forgotOpen} onOpenChange={setForgotOpen}>
        <DialogContent
          title="Hỗ trợ đăng nhập"
          description="Liên hệ quản trị viên SocGO để được cấp hoặc khôi phục tài khoản Supabase Auth."
        >
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn primary" onClick={() => setForgotOpen(false)}>
              Đã hiểu
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </main>
  );
}
