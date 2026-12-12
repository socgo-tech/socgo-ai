import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  Mail,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { formatDateVi, formatTimeVi } from '@/lib/utils';
import type { EmailAccount } from '@/types';
import { EmailNav } from './EmailNav';

export function EmailAccountsPage() {
  const { showToast } = useToast();
  const [accounts, setAccounts] = useState<EmailAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [addOpen, setAddOpen] = useState(false);

  // Add Gmail form
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [appPassword, setAppPassword] = useState('');
  const [provider, setProvider] = useState<'gmail' | 'smtp'>('gmail');
  const [smtpHost, setSmtpHost] = useState('smtp.gmail.com');
  const [smtpPort, setSmtpPort] = useState(465);
  const [imapHost, setImapHost] = useState('imap.gmail.com');
  const [imapPort, setImapPort] = useState(993);
  const [dailyLimit, setDailyLimit] = useState(80);
  const [signature, setSignature] = useState('');
  const [autoReply, setAutoReply] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      const list = await api.emailListAccounts();
      setAccounts(list);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải danh sách tài khoản Gmail.');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useRealtime(['email_accounts'], loadData);

  const cleanAppPass = appPassword.replace(/\s+/g, '');

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!email.trim() || !cleanAppPass) {
      setFormError('Vui lòng nhập đầy đủ địa chỉ Gmail và Mật khẩu ứng dụng.');
      return;
    }
    if (provider === 'gmail' && !/^[a-zA-Z]{16}$/.test(cleanAppPass)) {
      setFormError(
        `Mật khẩu ứng dụng Google phải gồm đúng 16 ký tự chữ cái (hiện tại là ${cleanAppPass.length} ký tự${
          cleanAppPass.length !== 16 ? ', có thể trình duyệt vừa tự điền mật khẩu Gmail thường' : ''
        }). Hãy vào myaccount.google.com/apppasswords để tạo mã 16 ký tự rồi dán vào đây.`
      );
      return;
    }
    setSaving(true);
    try {
      await api.emailCreateAccount({
        email: email.trim(),
        display_name: displayName.trim() || email.split('@')[0],
        provider,
        app_password: cleanAppPass,
        smtp_host: smtpHost,
        smtp_port: Number(smtpPort) || 465,
        imap_host: imapHost,
        imap_port: Number(imapPort) || 993,
        daily_limit: Number(dailyLimit) || 80,
        signature_html: signature,
        auto_reply_enabled: autoReply,
        verify_now: true,
      });
      setAddOpen(false);
      setEmail('');
      setDisplayName('');
      setAppPassword('');
      setSignature('');
      setFormError(null);
      await loadData();
      showToast('Đã xác thực SMTP/IMAP và kết nối tài khoản Gmail thành công!');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Kết nối Gmail thất bại.';
      setFormError(msg);
      showToast(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (acc: EmailAccount) => {
    setBusyId(acc.id);
    try {
      const res = await api.emailTestAccount(acc.id);
      await loadData();
      showToast(res.message);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Kiểm tra kết nối thất bại.');
    } finally {
      setBusyId(null);
    }
  };

  const handleSync = async (acc: EmailAccount) => {
    setBusyId(acc.id);
    try {
      const res = await api.emailSyncAccount(acc.id);
      await loadData();
      showToast(`Đã quét ${res.checked} thư mới · Phát hiện ${res.new_replies} phản hồi.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Đồng bộ IMAP thất bại.');
    } finally {
      setBusyId(null);
    }
  };

  const handleToggle = async (acc: EmailAccount, field: 'enabled' | 'auto_reply_enabled') => {
    try {
      await api.emailUpdateAccount(acc.id, { [field]: !acc[field] });
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Cập nhật thất bại.');
    }
  };

  const handleDelete = async (acc: EmailAccount) => {
    try {
      await api.emailDeleteAccount(acc.id);
      await loadData();
      showToast(`Đã gỡ tài khoản ${acc.email}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể gỡ tài khoản.');
    }
  };

  return (
    <div className="zo-page m-bleed">
      <header className="zo-head">
        <div>
          <h1>Tài khoản Gmail & SMTP</h1>
          <p className="muted small" style={{ marginTop: 4 }}>
            Mật khẩu ứng dụng được mã hóa AES-256-GCM. Hỗ trợ gửi xoay vòng nhiều Gmail và tự động đồng bộ IMAP.
          </p>
        </div>

        <button type="button" className="btn primary" onClick={() => setAddOpen(true)}>
          <Plus className="icon" />
          Kết nối Gmail mới
        </button>
      </header>

      <EmailNav />

      {/* 3-Step App Password Setup Tip */}
      <section className="callout" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <ShieldCheck style={{ width: 18, height: 18, flex: 'none', color: 'var(--primary-text)' }} />
        <div className="small">
          <b>Cách lấy Mật khẩu ứng dụng Gmail (16 ký tự):</b> Vào Tài khoản Google → <b>Bảo mật</b> →
          Bật <b>Xác minh 2 bước</b> → Tìm mục <b>Mật khẩu ứng dụng (App Passwords)</b> → Tạo mới cho
          "SocGO" rồi dán vào đây.
        </div>
      </section>

      {loading ? (
        <section className="zo-panel" style={{ padding: 48, textAlign: 'center' }}>
          <span className="muted small">Đang tải danh sách tài khoản...</span>
        </section>
      ) : accounts.length === 0 ? (
        <section className="zo-panel" style={{ padding: 48, textAlign: 'center' }}>
          <p className="small muted" style={{ marginBottom: 14 }}>
            Chưa có tài khoản Gmail nào được kết nối.
          </p>
          <button type="button" className="btn primary" onClick={() => setAddOpen(true)}>
            <Plus className="icon" />
            Kết nối Gmail đầu tiên
          </button>
        </section>
      ) : (
        <div className="em-acc-grid">
          {accounts.map((acc) => {
            const isOnline = acc.status === 'active' && acc.enabled;
            return (
              <article key={acc.id} className="zo-panel">
                <div className="zo-panel-head">
                  <div className="row" style={{ gap: 10 }}>
                    <span className="st-worker-ico">
                      <Mail style={{ width: 16, height: 16 }} />
                    </span>
                    <div>
                      <div className="row" style={{ gap: 7 }}>
                        <strong className="small">{acc.display_name}</strong>
                        <span className={`badge ${isOnline ? 'green' : 'yellow'}`}>
                          {isOnline ? 'Online' : acc.status === 'error' ? 'Lỗi Auth' : 'Đang tắt'}
                        </span>
                      </div>
                      <div className="tiny muted">{acc.email}</div>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="org3d-room-act"
                    title="Gỡ tài khoản"
                    onClick={() => handleDelete(acc)}
                  >
                    <Trash2 style={{ width: 14, height: 14 }} />
                  </button>
                </div>

                <div style={{ padding: '14px 20px' }} className="stack">
                  <div className="between small">
                    <span className="muted">Đã gửi hôm nay</span>
                    <b style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {acc.sent_today} / {acc.daily_limit} email
                    </b>
                  </div>
                  <div className="pr-progress-track">
                    <i
                      style={{
                        width: `${Math.min(100, Math.round((acc.sent_today / Math.max(1, acc.daily_limit)) * 100))}%`,
                      }}
                    />
                  </div>

                  <div className="between small" style={{ paddingTop: 6 }}>
                    <span>Cho phép gửi chiến dịch</span>
                    <input
                      type="checkbox"
                      className="switch"
                      checked={acc.enabled}
                      onChange={() => handleToggle(acc, 'enabled')}
                    />
                  </div>

                  <div className="between small">
                    <span>AI tự động trả lời 100%</span>
                    <input
                      type="checkbox"
                      className="switch"
                      checked={acc.auto_reply_enabled}
                      onChange={() => handleToggle(acc, 'auto_reply_enabled')}
                    />
                  </div>

                  {acc.last_error && (
                    <div className="tiny" style={{ color: 'var(--danger)' }}>
                      Lỗi: {acc.last_error}
                    </div>
                  )}

                  <div className="tiny muted">
                    Đồng bộ cuối:{' '}
                    {acc.last_synced_at
                      ? `${formatTimeVi(acc.last_synced_at)} · ${formatDateVi(acc.last_synced_at)}`
                      : 'Chưa đồng bộ'}
                  </div>
                </div>

                <div
                  style={{
                    padding: '10px 20px',
                    borderTop: '1px solid var(--border)',
                    background: 'var(--surface-subtle)',
                  }}
                  className="between"
                >
                  <button
                    type="button"
                    className="btn ghost sm"
                    disabled={busyId === acc.id}
                    onClick={() => handleTest(acc)}
                  >
                    <CheckCircle2 style={{ width: 13, height: 13 }} />
                    Kiểm tra kết nối
                  </button>
                  <button
                    type="button"
                    className="btn sm"
                    disabled={busyId === acc.id}
                    onClick={() => handleSync(acc)}
                  >
                    <RefreshCw style={{ width: 13, height: 13 }} />
                    {busyId === acc.id ? 'Đang quét...' : 'Quét trả lời ngay'}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Zero-scroll Add Gmail Modal */}
      <Dialog
        open={addOpen}
        onOpenChange={(open) => {
          setAddOpen(open);
          if (!open) setFormError(null);
        }}
      >
        <DialogContent
          className="v2-modal-lg"
          title="Kết nối tài khoản Gmail"
          description="Hệ thống kiểm tra cả SMTP (gửi) và IMAP (đọc phản hồi) ngay khi lưu."
        >
          <form className="task-modal-form" autoComplete="off" onSubmit={handleCreate}>
            <div className="task-modal-fields">
              {formError && (
                <div
                  role="alert"
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 10,
                    padding: '10px 12px',
                    borderRadius: 10,
                    border: '1px solid #fecaca',
                    background: '#fef2f2',
                    color: '#991b1b',
                    fontSize: 12.5,
                    lineHeight: 1.5,
                  }}
                >
                  <AlertCircle style={{ width: 16, height: 16, flexShrink: 0, marginTop: 2 }} />
                  <div className="grow">
                    <div>{formError}</div>
                    <a
                      href="https://myaccount.google.com/apppasswords"
                      target="_blank"
                      rel="noreferrer"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        marginTop: 4,
                        fontWeight: 600,
                        color: '#b91c1c',
                        textDecoration: 'underline',
                      }}
                    >
                      Mở trang tạo App Password 16 ký tự của Google
                      <ExternalLink style={{ width: 12, height: 12 }} />
                    </a>
                  </div>
                </div>
              )}

              <div className="tm-grid2">
                <label className="tm-field">
                  <span className="tm-label">
                    Địa chỉ Gmail <span style={{ color: 'var(--danger)' }}>*</span>
                  </span>
                  <input
                    className="field"
                    type="email"
                    name="socgo_gmail_address"
                    autoComplete="off"
                    required
                    autoFocus
                    placeholder="tuyendung@gmail.com"
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      if (formError) setFormError(null);
                    }}
                  />
                </label>

                <label className="tm-field">
                  <span className="tm-label">Tên người gửi hiển thị</span>
                  <input
                    className="field"
                    name="socgo_sender_name"
                    autoComplete="off"
                    placeholder="VD: Phòng Tuyển dụng SocGO"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                  />
                </label>
              </div>

              <div className="tm-grid2">
                <div className="tm-field">
                  <div className="between">
                    <span className="tm-label">
                      Mật khẩu ứng dụng (App Password 16 ký tự){' '}
                      <span style={{ color: 'var(--danger)' }}>*</span>
                    </span>
                    {provider === 'gmail' && appPassword.length > 0 && (
                      <span
                        className="tiny"
                        style={{
                          fontWeight: 600,
                          color: /^[a-zA-Z]{16}$/.test(cleanAppPass)
                            ? 'var(--success)'
                            : 'var(--danger)',
                        }}
                      >
                        {cleanAppPass.length}/16 ký tự
                      </span>
                    )}
                  </div>
                  <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                    <input
                      className="field"
                      style={{ paddingRight: 36, width: '100%' }}
                      type={showPassword ? 'text' : 'password'}
                      name="socgo_app_pass_16"
                      autoComplete="new-password"
                      data-lpignore="true"
                      required
                      placeholder="abcd efgh ijkl mnop (không dùng mật khẩu Gmail thường)"
                      value={appPassword}
                      onChange={(e) => {
                        setAppPassword(e.target.value);
                        if (formError) setFormError(null);
                      }}
                    />
                    <button
                      type="button"
                      className="iconbtn"
                      aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                      title={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu để kiểm tra'}
                      onClick={() => setShowPassword((v) => !v)}
                      style={{ position: 'absolute', right: 6, width: 28, height: 28 }}
                    >
                      {showPassword ? (
                        <EyeOff style={{ width: 14, height: 14 }} />
                      ) : (
                        <Eye style={{ width: 14, height: 14 }} />
                      )}
                    </button>
                  </div>
                  <div className="between" style={{ marginTop: 3 }}>
                    <span className="tiny muted">Không dùng mật khẩu đăng nhập Gmail thường</span>
                    <a
                      href="https://myaccount.google.com/apppasswords"
                      target="_blank"
                      rel="noreferrer"
                      className="tiny"
                      style={{ color: 'var(--primary-text)', fontWeight: 600 }}
                    >
                      Lấy mã 16 ký tự ↗
                    </a>
                  </div>
                </div>

                <label className="tm-field">
                  <span className="tm-label">Giới hạn gửi / ngày (chống khóa)</span>
                  <input
                    className="field"
                    type="number"
                    min={1}
                    max={500}
                    value={dailyLimit}
                    onChange={(e) => setDailyLimit(Number(e.target.value))}
                  />
                </label>
              </div>

              <div className="tm-grid2">
                <label className="tm-field">
                  <span className="tm-label">Loại máy chủ</span>
                  <select
                    className="field"
                    value={provider}
                    onChange={(e) => setProvider(e.target.value as 'gmail' | 'smtp')}
                  >
                    <option value="gmail">Gmail / Google Workspace (Mặc định)</option>
                    <option value="smtp">SMTP / IMAP tùy chỉnh</option>
                  </select>
                </label>

                <div className="tm-field">
                  <span className="tm-label">Tự động trả lời 100%</span>
                  <label className="between field" style={{ cursor: 'pointer' }}>
                    <span className="small">AI tự động rep khi có khách trả lời</span>
                    <input
                      type="checkbox"
                      className="switch"
                      checked={autoReply}
                      onChange={(e) => setAutoReply(e.target.checked)}
                    />
                  </label>
                </div>
              </div>

              {provider === 'smtp' && (
                <div className="tm-grid2">
                  <label className="tm-field">
                    <span className="tm-label">SMTP Host : Port</span>
                    <div className="row" style={{ gap: 6 }}>
                      <input
                        className="field grow"
                        value={smtpHost}
                        onChange={(e) => setSmtpHost(e.target.value)}
                      />
                      <input
                        className="field"
                        style={{ width: 80 }}
                        type="number"
                        value={smtpPort}
                        onChange={(e) => setSmtpPort(Number(e.target.value))}
                      />
                    </div>
                  </label>
                  <label className="tm-field">
                    <span className="tm-label">IMAP Host : Port</span>
                    <div className="row" style={{ gap: 6 }}>
                      <input
                        className="field grow"
                        value={imapHost}
                        onChange={(e) => setImapHost(e.target.value)}
                      />
                      <input
                        className="field"
                        style={{ width: 80 }}
                        type="number"
                        value={imapPort}
                        onChange={(e) => setImapPort(Number(e.target.value))}
                      />
                    </div>
                  </label>
                </div>
              )}

              <label className="tm-field">
                <span className="tm-label">Chữ ký email mặc định</span>
                <textarea
                  className="field"
                  rows={2}
                  placeholder="Trân trọng, Bộ phận Tuyển dụng SocGO · Hotline 0898.998.138"
                  value={signature}
                  onChange={(e) => setSignature(e.target.value)}
                />
              </label>
            </div>

            <div className="v2-modal-foot">
              <span className="tiny muted">Kết nối sẽ được xác thực trực tiếp trước khi lưu.</span>
              <div className="row" style={{ gap: 8 }}>
                <button type="button" className="btn" onClick={() => setAddOpen(false)}>
                  Hủy
                </button>
                <button type="submit" className="btn primary" disabled={saving}>
                  {saving ? 'Đang kiểm tra SMTP/IMAP...' : 'Xác thực & Lưu Gmail'}
                </button>
              </div>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
