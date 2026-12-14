import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  Building2,
  ClipboardList,
  Plus,
  Send,
  Sparkles,
  Trash2,
  Users,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/context/ToastContext';
import type { EmailAccount, EmailContact, EmailStepCondition } from '@/types';
import { EmailNav } from './EmailNav';
import './email-campaigns.css';

interface DraftStep {
  delay_days: number;
  delay_hours: number;
  condition: EmailStepCondition;
  subject: string;
  variant_subject: string;
  body_html: string;
}

const QUICK_LIMITS = [50, 200, 500, 1000];
const TEMPLATE_VARS = [
  { token: '{{ten}}', label: 'Tên' },
  { token: '{{cong_ty}}', label: 'Công ty' },
  { token: '{{email}}', label: 'Email' },
];

export function EmailCreateCampaignPage() {
  const navigate = useNavigate();
  const { showToast } = useToast();

  const [accounts, setAccounts] = useState<EmailAccount[]>([]);
  const [contacts, setContacts] = useState<EmailContact[]>([]);
  const [selectedAccIds, setSelectedAccIds] = useState<string[]>([]);
  const [title, setTitle] = useState('');
  const [rawEmails, setRawEmails] = useState('');
  const [selectedContactIds, setSelectedContactIds] = useState<string[]>([]);
  const [recipientSource, setRecipientSource] = useState<'paste' | 'contacts' | 'directory'>('directory');

  // Danh bạ Đối Tác filter (Ngành nghề × Tỉnh/Miền)
  const [dirFacets, setDirFacets] = useState<{
    total_businesses_with_email: number;
    total_unique_emails: number;
    by_industry: { name: string; count: number }[];
    by_province: { name: string; region: string; count: number }[];
    by_region: { name: string; count: number }[];
  } | null>(null);
  const [dirIndustry, setDirIndustry] = useState('');
  const [dirLocation, setDirLocation] = useState(''); // '' | 'region:Miền Bắc' | 'province:Hà Nội'
  const [dirLimit, setDirLimit] = useState(200);
  const [dirTakeAll, setDirTakeAll] = useState(true);
  const [dirExcludeDays, setDirExcludeDays] = useState(7);
  const [dirLoading, setDirLoading] = useState(false);
  const [dirTotalMatched, setDirTotalMatched] = useState(0);
  const [dirTargets, setDirTargets] = useState<
    { email: string; name: string; company: string; phone: string; industry_group: string; province: string }[]
  >([]);

  // Tracking & Automation flags
  const [stopOnReply, setStopOnReply] = useState(true);
  const [trackOpens, setTrackOpens] = useState(true);
  const [trackClicks, setTrackClicks] = useState(true);
  const [autoReplyEnabled, setAutoReplyEnabled] = useState(false);
  const [autoReplyInstructions, setAutoReplyInstructions] = useState(
    'Trả lời lịch sự, giải đáp thắc mắc dựa trên thông tin tuyển dụng/dịch vụ của SocGO và mời ứng viên/khách hàng để lại SĐT hoặc gọi hotline 0898.998.138.'
  );
  const [dailyLimit, setDailyLimit] = useState(80);
  const [saving, setSaving] = useState(false);

  // Multi-step Drip Sequence
  const [steps, setSteps] = useState<DraftStep[]>([
    {
      delay_days: 0,
      delay_hours: 0,
      condition: 'all',
      subject: 'Cơ hội hợp tác cùng SocGO – Thu nhập ổn định mỗi tháng',
      variant_subject: '',
      body_html:
        'Chào {{ten}},\n\nSocGO đang mở rộng đội ngũ và trân trọng gửi tới anh/chị thông tin hợp tác mới nhất.\n\nAnh/chị có thể trả lời trực tiếp email này để bộ phận AI CSKH tư vấn chi tiết ngay ạ.\n\nTrân trọng!',
    },
    {
      delay_days: 2,
      delay_hours: 0,
      condition: 'if_not_replied',
      subject: 'Re: Nhắc nhẹ thư mời hợp tác từ SocGO',
      variant_subject: '',
      body_html:
        'Chào {{ten}},\n\nEm xin phép gửi lại thông tin để tránh bị trôi trong hộp thư của anh/chị.\n\nNếu anh/chị cần thêm chi tiết về quyền lợi hoặc thời gian làm việc, cứ phản hồi lại em nhé.\n\nCảm ơn anh/chị!',
    },
  ]);

  useEffect(() => {
    Promise.all([
      api.emailListAccounts(),
      api.emailListContacts(),
      api.emailDirectoryFacets().catch(() => null),
    ])
      .then(([accs, conts, facets]) => {
        setAccounts(accs);
        setSelectedAccIds(accs.filter((a) => a.enabled).map((a) => a.id));
        setContacts(conts.filter((c) => !c.is_unsubscribed));
        if (facets) {
          setDirFacets(facets);
          if (facets.total_unique_emails === 0) {
            setRecipientSource('paste');
          }
        } else {
          setRecipientSource('paste');
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (recipientSource !== 'directory') return;
    let cancelled = false;
    setDirLoading(true);
    const province = dirLocation.startsWith('province:') ? dirLocation.slice('province:'.length) : undefined;
    const region = dirLocation.startsWith('region:') ? dirLocation.slice('region:'.length) : undefined;
    api
      .emailDirectoryTargets({
        industry: dirIndustry || undefined,
        province,
        region,
        limit: dirTakeAll ? 0 : Math.max(1, Math.min(25_000, Number(dirLimit) || 200)),
        excludeRecentDays: dirExcludeDays,
      })
      .then((res) => {
        if (cancelled) return;
        setDirTotalMatched(res.total_matched);
        setDirTargets(res.targets);
      })
      .catch(() => {
        if (cancelled) return;
        setDirTotalMatched(0);
        setDirTargets([]);
      })
      .finally(() => {
        if (!cancelled) setDirLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [recipientSource, dirIndustry, dirLocation, dirLimit, dirTakeAll, dirExcludeDays]);

  const addStep = () => {
    setSteps((prev) => [
      ...prev,
      {
        delay_days: 3,
        delay_hours: 0,
        condition: 'if_not_replied',
        subject: `Theo dõi lần ${prev.length + 1} – SocGO`,
        variant_subject: '',
        body_html: 'Chào {{ten}},\n\nEm gửi thêm thông tin cập nhật mới nhất từ SocGO...',
      },
    ]);
  };

  const removeStep = (idx: number) => {
    if (steps.length <= 1) return;
    setSteps((prev) => prev.filter((_, i) => i !== idx));
  };

  const updateStep = (idx: number, patch: Partial<DraftStep>) => {
    setSteps((prev) => prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)));
  };

  const appendVarToStep = (idx: number, token: string) => {
    setSteps((prev) =>
      prev.map((s, i) => (i === idx ? { ...s, body_html: `${s.body_html}${s.body_html.endsWith(' ') ? '' : ' '}${token}` } : s))
    );
  };

  const parsePastedTargets = () => {
    const lines = rawEmails
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const out: { email: string; name?: string; company?: string }[] = [];
    for (const line of lines) {
      const parts = line.split(/[,;\t|]/).map((p) => p.trim());
      const emailPart = parts.find((p) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p));
      if (!emailPart) continue;
      const other = parts.filter((p) => p !== emailPart);
      out.push({
        email: emailPart.toLowerCase(),
        name: other[0] || '',
        company: other[1] || '',
      });
    }
    return out;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      showToast('Vui lòng nhập tên chiến dịch Email.');
      return;
    }

    const targets =
      recipientSource === 'paste'
        ? parsePastedTargets()
        : recipientSource === 'directory'
        ? dirTargets.map((d) => ({
            email: d.email,
            name: d.name,
            company: d.company,
            phone: d.phone,
          }))
        : contacts
            .filter((c) => selectedContactIds.includes(c.id))
            .map((c) => ({
              email: c.email,
              name: c.full_name,
              company: c.company_name,
              phone: c.phone,
            }));

    if (targets.length === 0) {
      showToast('Vui lòng nhập hoặc chọn ít nhất 1 địa chỉ email người nhận hợp lệ.');
      return;
    }

    if (selectedAccIds.length === 0 && accounts.length > 0) {
      showToast('Chọn ít nhất 1 tài khoản Gmail để gửi chiến dịch.');
      return;
    }

    setSaving(true);
    try {
      const res = await api.emailCreateCampaign({
        title: title.trim(),
        account_ids: selectedAccIds,
        targets,
        stop_on_reply: stopOnReply,
        track_opens: trackOpens,
        track_clicks: trackClicks,
        auto_reply_enabled: autoReplyEnabled,
        auto_reply_instructions: autoReplyInstructions,
        daily_limit: Number(dailyLimit) || 80,
        steps: steps.map((s, i) => ({
          step_order: i + 1,
          delay_days: i === 0 ? 0 : Number(s.delay_days) || 0,
          delay_hours: i === 0 ? 0 : Number(s.delay_hours) || 0,
          condition: i === 0 ? 'all' : s.condition,
          subject: s.subject.trim(),
          variant_subject: s.variant_subject.trim(),
          body_html: s.body_html,
        })),
      });
      showToast('Đã tạo chiến dịch Email và gửi lên mục Phê duyệt! Giám đốc duyệt là tự chạy 100%.');
      navigate(`/email/campaigns/${res.data.id}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tạo chiến dịch.');
    } finally {
      setSaving(false);
    }
  };

  const parsedCount =
    recipientSource === 'paste'
      ? parsePastedTargets().length
      : recipientSource === 'directory'
      ? dirTargets.length
      : selectedContactIds.length;

  const locationDisplay = dirLocation.startsWith('province:')
    ? dirLocation.slice('province:'.length)
    : dirLocation.startsWith('region:')
    ? dirLocation.slice('region:'.length)
    : 'Toàn quốc';

  return (
    <div className="zo-page m-bleed">
      <div className="agp-crumb">
        <Link to="/email/campaigns" className="agp-back-link">
          <ArrowLeft style={{ width: 14, height: 14 }} />
          Chiến dịch Email
        </Link>
        <span className="muted">/</span>
        <strong>Lên chiến dịch nhiều Email</strong>
      </div>

      <EmailNav />

      <form onSubmit={handleSubmit} className="emcreate-layout">
        {/* Cột chính: 4 bước tuần tự rõ ràng, không bị chèn ép */}
        <div className="emcreate-main">
          {/* Bước 1: Thông tin & Tài khoản gửi */}
          <section className="emcreate-card">
            <header className="emcreate-card-head">
              <div className="emcreate-card-title">
                <span className="emcreate-step-num">1</span>
                <h2>Cấu hình chiến dịch &amp; Tài khoản gửi</h2>
              </div>
              <span className="tiny muted">{selectedAccIds.length} tài khoản Gmail đã chọn</span>
            </header>

            <div className="emcreate-card-body">
              <div className="st-form-grid2">
                <label className="st-field">
                  <span>Tên chiến dịch Email *</span>
                  <input
                    className="field"
                    required
                    placeholder="VD: Giới thiệu SocGO tới đối tác Du lịch Hà Nội – Đợt 1"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </label>

                <label className="st-field">
                  <span>Trần gửi tối đa / ngày</span>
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

              <div className="st-field">
                <span>Tài khoản Gmail gửi (chọn nhiều để xoay vòng tự động)</span>
                {accounts.length === 0 ? (
                  <div className="agp-empty">
                    Chưa có tài khoản Gmail nào.{' '}
                    <Link to="/email/accounts" className="agp-inline-link">
                      Kết nối Gmail ngay
                    </Link>
                  </div>
                ) : (
                  <div className="emcreate-toggles">
                    {accounts.map((a) => {
                      const checked = selectedAccIds.includes(a.id);
                      return (
                        <label key={a.id} className={`emcreate-toggle-chip ${checked ? 'is-on' : ''}`}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setSelectedAccIds((prev) =>
                                checked ? prev.filter((x) => x !== a.id) : [...prev, a.id]
                              )
                            }
                          />
                          <span>
                            {a.display_name} ({a.email})
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="st-field">
                <span>Theo dõi &amp; An toàn gửi</span>
                <div className="emcreate-toggles">
                  <label className={`emcreate-toggle-chip ${trackOpens ? 'is-on' : ''}`}>
                    <input type="checkbox" checked={trackOpens} onChange={(e) => setTrackOpens(e.target.checked)} />
                    Theo dõi mở đọc Email
                  </label>
                  <label className={`emcreate-toggle-chip ${trackClicks ? 'is-on' : ''}`}>
                    <input type="checkbox" checked={trackClicks} onChange={(e) => setTrackClicks(e.target.checked)} />
                    Theo dõi bấm link
                  </label>
                  <label className={`emcreate-toggle-chip ${stopOnReply ? 'is-on' : ''}`}>
                    <input type="checkbox" checked={stopOnReply} onChange={(e) => setStopOnReply(e.target.checked)} />
                    Tự dừng chuỗi khi khách trả lời
                  </label>
                </div>
              </div>
            </div>
          </section>

          {/* Bước 2: Người nhận Email */}
          <section className="emcreate-card">
            <header className="emcreate-card-head">
              <div className="emcreate-card-title">
                <span className="emcreate-step-num">2</span>
                <h2>Chọn người nhận Email</h2>
              </div>
              <span className={`badge ${parsedCount > 0 ? 'blue' : 'neutral'}`}>
                {parsedCount.toLocaleString('vi-VN')} người nhận
              </span>
            </header>

            <div className="emcreate-card-body">
              {/* Thanh chuyển nguồn tách riêng, rộng rãi cho cả PC & Mobile */}
              <div className="emcreate-src-tabs" role="tablist" aria-label="Nguồn danh sách Email">
                <button
                  type="button"
                  role="tab"
                  aria-selected={recipientSource === 'directory'}
                  className={`emcreate-src-tab ${recipientSource === 'directory' ? 'active' : ''}`}
                  onClick={() => setRecipientSource('directory')}
                >
                  <span className="row" style={{ gap: 6 }}>
                    <Building2 style={{ width: 14, height: 14 }} />
                    Danh bạ Đối Tác
                  </span>
                  <span className="emcreate-src-count">
                    {(dirFacets?.total_unique_emails ?? 0).toLocaleString('vi-VN')}
                  </span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={recipientSource === 'contacts'}
                  className={`emcreate-src-tab ${recipientSource === 'contacts' ? 'active' : ''}`}
                  onClick={() => setRecipientSource('contacts')}
                >
                  <span className="row" style={{ gap: 6 }}>
                    <Users style={{ width: 14, height: 14 }} />
                    Danh bạ Email
                  </span>
                  <span className="emcreate-src-count">{contacts.length.toLocaleString('vi-VN')}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={recipientSource === 'paste'}
                  className={`emcreate-src-tab ${recipientSource === 'paste' ? 'active' : ''}`}
                  onClick={() => setRecipientSource('paste')}
                >
                  <span className="row" style={{ gap: 6 }}>
                    <ClipboardList style={{ width: 14, height: 14 }} />
                    Dán danh sách
                  </span>
                </button>
              </div>

              {recipientSource === 'directory' ? (
                <div className="stack" style={{ gap: 12 }}>
                  <div className="emcreate-filter-grid">
                    <label className="st-field">
                      <span>Ngành nghề</span>
                      <select
                        className="field"
                        value={dirIndustry}
                        onChange={(e) => setDirIndustry(e.target.value)}
                      >
                        <option value="">
                          Tất cả ngành ({(dirFacets?.total_unique_emails ?? 0).toLocaleString('vi-VN')})
                        </option>
                        {(dirFacets?.by_industry || []).map((ind) => (
                          <option key={ind.name} value={ind.name}>
                            {ind.name} ({ind.count.toLocaleString('vi-VN')})
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="st-field">
                      <span>Khu vực / Tỉnh thành</span>
                      <select
                        className="field"
                        value={dirLocation}
                        onChange={(e) => setDirLocation(e.target.value)}
                      >
                        <option value="">Toàn quốc</option>
                        {(dirFacets?.by_region || []).length > 0 && (
                          <optgroup label="Theo Miền">
                            {(dirFacets?.by_region || []).map((r) => (
                              <option key={r.name} value={`region:${r.name}`}>
                                {r.name} ({r.count.toLocaleString('vi-VN')})
                              </option>
                            ))}
                          </optgroup>
                        )}
                        {(dirFacets?.by_province || []).length > 0 && (
                          <optgroup label="Theo Tỉnh / Thành phố">
                            {(dirFacets?.by_province || []).map((p) => (
                              <option key={p.name} value={`province:${p.name}`}>
                                {p.name} ({p.count.toLocaleString('vi-VN')})
                              </option>
                            ))}
                          </optgroup>
                        )}
                      </select>
                    </label>
                  </div>

                  <div className="emcreate-qty-bar">
                    <div className="emcreate-qty-left">
                      <label htmlFor="email-dir-qty">Số lượng gửi</label>
                      <input
                        id="email-dir-qty"
                        className="field emcreate-qty-input"
                        type="text"
                        inputMode="numeric"
                        disabled={dirTakeAll}
                        placeholder={dirTakeAll ? 'Toàn bộ' : 'VD: 200'}
                        value={
                          dirTakeAll
                            ? dirTargets.length > 0
                              ? dirTargets.length.toLocaleString('vi-VN')
                              : ''
                            : dirLimit > 0
                            ? dirLimit.toLocaleString('vi-VN')
                            : ''
                        }
                        onChange={(e) => {
                          const raw = e.target.value.replace(/\D/g, '');
                          const n = raw ? Math.min(25_000, Number(raw)) : 0;
                          setDirTakeAll(false);
                          setDirLimit(n);
                        }}
                      />
                    </div>
                    <div className="emcreate-quick-nums">
                      {QUICK_LIMITS.map((n) => (
                        <button
                          key={n}
                          type="button"
                          className={`emcreate-quick-num ${!dirTakeAll && dirLimit === n ? 'active' : ''}`}
                          onClick={() => {
                            setDirTakeAll(false);
                            setDirLimit(n);
                          }}
                        >
                          {n.toLocaleString('vi-VN')}
                        </button>
                      ))}
                      <button
                        type="button"
                        className={`emcreate-quick-num ${dirTakeAll ? 'active' : ''}`}
                        onClick={() => setDirTakeAll((prev) => !prev)}
                        title="Lấy toàn bộ email khớp bộ lọc, hệ thống tự động gửi dần mỗi ngày theo trần gửi cho tới khi hoàn thành"
                      >
                        Lấy tất cả
                      </button>
                    </div>
                  </div>

                  <div className="emcreate-toggles">
                    <label className={`emcreate-toggle-chip ${dirExcludeDays > 0 ? 'is-on' : ''}`}>
                      <input
                        type="checkbox"
                        checked={dirExcludeDays > 0}
                        onChange={(e) => setDirExcludeDays(e.target.checked ? 7 : 0)}
                      />
                      Bỏ qua email đã gửi trong 7 ngày gần nhất (chống spam trùng)
                    </label>
                    <span className="tiny muted" style={{ alignSelf: 'center' }}>
                      Tự chia lịch gửi dần <b>{dailyLimit} email/ngày</b> cho tới khi gửi hết 100% danh sách.
                    </span>
                  </div>

                  <div className="emcreate-preview">
                    <div className="emcreate-preview-head">
                      <strong style={{ color: 'var(--ink)' }}>
                        {dirLoading
                          ? 'Đang lọc danh sách đối tác...'
                          : dirTakeAll
                          ? `Đã chọn toàn bộ ${dirTargets.length.toLocaleString('vi-VN')} email khớp · Gửi dần ${dailyLimit}/ngày (≈ ${Math.max(1, Math.ceil(dirTargets.length / Math.max(1, Number(dailyLimit) || 80)))} ngày tới khi xong)`
                          : `Tìm thấy ${dirTotalMatched.toLocaleString('vi-VN')} email khớp · Đang chọn ${dirTargets.length.toLocaleString('vi-VN')} đối tác đầu tiên`}
                      </strong>
                      <span className="muted">
                        {dirIndustry || 'Tất cả ngành'} · {locationDisplay}
                      </span>
                    </div>

                    {!dirLoading && dirTargets.length === 0 ? (
                      <div style={{ padding: 14 }} className="tiny muted">
                        Chưa tìm thấy email đối tác khớp bộ lọc này. Anh thử mở rộng ngành/tỉnh hoặc bấm quét Website ở mục Danh bạ Đối Tác.
                      </div>
                    ) : (
                      <div className="emcreate-preview-list">
                        {dirTargets.slice(0, 8).map((t) => (
                          <div key={t.email} className="emcreate-preview-row">
                            <div className="emcreate-preview-info">
                              <div className="emcreate-preview-name">{t.company || t.name}</div>
                              <div className="emcreate-preview-email">{t.email}</div>
                            </div>
                            <div className="emcreate-preview-tags">
                              <span className="emcreate-tag-pill">{t.industry_group}</span>
                              <span className="emcreate-tag-pill">{t.province}</span>
                            </div>
                          </div>
                        ))}
                        {dirTargets.length > 8 && (
                          <div style={{ padding: '8px 12px' }} className="tiny muted">
                            … và {(dirTargets.length - 8).toLocaleString('vi-VN')} đối tác khác trong danh sách gửi
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              ) : recipientSource === 'paste' ? (
                <div className="stack" style={{ gap: 8 }}>
                  <textarea
                    className="field"
                    rows={6}
                    placeholder={
                      'Mỗi dòng 1 người nhận (Email hoặc Email, Họ tên, Công ty):\nnguyenvana@gmail.com, Nguyễn Văn A, Công ty ABC\ntranthib@gmail.com, Trần Thị B'
                    }
                    value={rawEmails}
                    onChange={(e) => setRawEmails(e.target.value)}
                  />
                  <span className="tiny muted">
                    Hỗ trợ tách tự động bằng dấu phẩy (<code>,</code>), chấm phẩy (<code>;</code>) hoặc Tab.
                  </span>
                </div>
              ) : contacts.length === 0 ? (
                <div className="agp-empty">
                  Danh bạ Email đang trống. Anh có thể chọn tab <b>Danh bạ Đối Tác</b> ở trên hoặc thêm tại{' '}
                  <Link to="/email/contacts" className="agp-inline-link">
                    Danh bạ Email
                  </Link>
                  .
                </div>
              ) : (
                <div className="stack" style={{ gap: 8 }}>
                  <div className="between wrap" style={{ gap: 8 }}>
                    <span className="tiny muted">
                      Đã chọn {selectedContactIds.length}/{contacts.length} liên hệ
                    </span>
                    <button
                      type="button"
                      className="btn ghost sm"
                      onClick={() =>
                        setSelectedContactIds((prev) =>
                          prev.length === contacts.length ? [] : contacts.map((c) => c.id)
                        )
                      }
                    >
                      {selectedContactIds.length === contacts.length ? 'Bỏ chọn tất cả' : 'Chọn tất cả'}
                    </button>
                  </div>
                  <div className="emcreate-preview">
                    <div className="emcreate-preview-list" style={{ maxHeight: 240 }}>
                      {contacts.map((c) => {
                        const checked = selectedContactIds.includes(c.id);
                        return (
                          <label
                            key={c.id}
                            className="emcreate-preview-row"
                            style={{ cursor: 'pointer', background: checked ? 'rgba(0, 86, 224, 0.04)' : undefined }}
                          >
                            <span className="row" style={{ gap: 10, minWidth: 0, flex: 1 }}>
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() =>
                                  setSelectedContactIds((prev) =>
                                    checked ? prev.filter((x) => x !== c.id) : [...prev, c.id]
                                  )
                                }
                              />
                              <span className="emcreate-preview-info">
                                <div className="emcreate-preview-name">{c.full_name || c.company_name || c.email}</div>
                                <div className="emcreate-preview-email">{c.email}</div>
                              </span>
                            </span>
                            {(c.tags || []).length > 0 && (
                              <span className="emcreate-preview-tags">
                                {(c.tags || []).slice(0, 2).map((tg) => (
                                  <span key={tg} className="emcreate-tag-pill">
                                    {tg}
                                  </span>
                                ))}
                              </span>
                            )}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* Bước 3: Chuỗi kịch bản Email */}
          <section className="emcreate-card">
            <header className="emcreate-card-head">
              <div className="emcreate-card-title">
                <span className="emcreate-step-num">3</span>
                <div>
                  <h2>Chuỗi kịch bản Email ({steps.length} bước)</h2>
                </div>
              </div>
              <button type="button" className="btn sm" onClick={addStep}>
                <Plus style={{ width: 14, height: 14 }} />
                Thêm bước tiếp theo
              </button>
            </header>

            <div className="emcreate-card-body">
              {steps.map((s, idx) => (
                <div
                  key={idx}
                  style={{
                    border: '1px solid var(--border)',
                    borderRadius: 12,
                    padding: '14px 16px',
                    background: 'var(--surface-subtle, #f8fafc)',
                  }}
                  className="stack"
                >
                  <div className="between wrap" style={{ gap: 8 }}>
                    <div className="row wrap" style={{ gap: 8 }}>
                      <span className="badge blue">Bước {idx + 1}</span>
                      {idx === 0 ? (
                        <span className="tiny muted">Gửi ngay sau khi chiến dịch được kích hoạt</span>
                      ) : (
                        <div className="row wrap" style={{ gap: 6 }}>
                          <span className="tiny muted">Chờ</span>
                          <input
                            type="number"
                            min={0}
                            max={60}
                            className="field"
                            style={{ width: 64, height: 30, minHeight: 30 }}
                            value={s.delay_days}
                            onChange={(e) => updateStep(idx, { delay_days: Number(e.target.value) })}
                          />
                          <span className="tiny muted">ngày · Điều kiện:</span>
                          <select
                            className="tasks-select"
                            style={{ height: 30, minHeight: 30 }}
                            value={s.condition}
                            onChange={(e) =>
                              updateStep(idx, { condition: e.target.value as EmailStepCondition })
                            }
                          >
                            <option value="if_not_replied">Nếu chưa trả lời</option>
                            <option value="if_not_opened">Nếu chưa mở đọc</option>
                            <option value="if_opened_not_replied">Nếu đã mở nhưng chưa trả lời</option>
                            <option value="all">Gửi tất cả</option>
                          </select>
                        </div>
                      )}
                    </div>

                    {steps.length > 1 && (
                      <button
                        type="button"
                        className="org3d-room-act"
                        title="Xóa bước này"
                        onClick={() => removeStep(idx)}
                      >
                        <Trash2 style={{ width: 14, height: 14 }} />
                      </button>
                    )}
                  </div>

                  <div className="st-form-grid2">
                    <label className="st-field">
                      <span>Tiêu đề Email (Subject) *</span>
                      <input
                        className="field"
                        required
                        value={s.subject}
                        onChange={(e) => updateStep(idx, { subject: e.target.value })}
                      />
                    </label>
                    <label className="st-field">
                      <span>Tiêu đề luân phiên B (tùy chọn chống spam)</span>
                      <input
                        className="field"
                        placeholder="Bỏ trống nếu dùng 1 tiêu đề"
                        value={s.variant_subject}
                        onChange={(e) => updateStep(idx, { variant_subject: e.target.value })}
                      />
                    </label>
                  </div>

                  <div className="st-field">
                    <div className="between wrap" style={{ gap: 6, marginBottom: 4 }}>
                      <span>Nội dung Email *</span>
                      <div className="emcreate-var-bar">
                        <span className="tiny muted">Chèn nhanh:</span>
                        {TEMPLATE_VARS.map((v) => (
                          <button
                            key={v.token}
                            type="button"
                            className="emcreate-var-chip"
                            onClick={() => appendVarToStep(idx, v.token)}
                            title={`Chèn ${v.label}`}
                          >
                            + {v.token}
                          </button>
                        ))}
                      </div>
                    </div>
                    <textarea
                      className="field"
                      required
                      rows={4}
                      value={s.body_html}
                      onChange={(e) => updateStep(idx, { body_html: e.target.value })}
                    />
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Bước 4: AI tự động trả lời */}
          <section className="emcreate-card">
            <header className="emcreate-card-head">
              <div className="emcreate-card-title">
                <span className="emcreate-step-num">4</span>
                <Sparkles style={{ width: 15, height: 15, color: 'var(--primary-text)' }} />
                <h2>AI tự động trả lời khi khách phản hồi</h2>
              </div>
              <label className="row small" style={{ gap: 8, cursor: 'pointer' }}>
                <span className="tiny muted">{autoReplyEnabled ? 'Đang bật' : 'Đang tắt'}</span>
                <input
                  type="checkbox"
                  className="switch"
                  checked={autoReplyEnabled}
                  onChange={(e) => setAutoReplyEnabled(e.target.checked)}
                />
              </label>
            </header>

            {autoReplyEnabled && (
              <div className="emcreate-card-body">
                <label className="st-field">
                  <span>Hướng dẫn cho AI khi trả lời phản hồi khách hàng</span>
                  <textarea
                    className="field"
                    rows={3}
                    value={autoReplyInstructions}
                    onChange={(e) => setAutoReplyInstructions(e.target.value)}
                  />
                </label>
              </div>
            )}
          </section>
        </div>

        {/* Cột phải (Sticky trên PC, gọn dưới cùng trên Mobile): Tóm tắt & Kích hoạt */}
        <aside className="emcreate-side">
          <div className="emcreate-summary">
            <h3>Tóm tắt chiến dịch</h3>
            <div className="emcreate-sum-rows">
              <div className="emcreate-sum-row">
                <span>Tài khoản gửi</span>
                <strong>{selectedAccIds.length} Gmail</strong>
              </div>
              <div className="emcreate-sum-row">
                <span>Nguồn nhận</span>
                <strong>
                  {recipientSource === 'directory'
                    ? 'Danh bạ Đối Tác'
                    : recipientSource === 'contacts'
                    ? 'Danh bạ Email'
                    : 'Dán danh sách'}
                </strong>
              </div>
              {recipientSource === 'directory' && (
                <div className="emcreate-sum-row">
                  <span>Bộ lọc</span>
                  <strong>
                    {dirIndustry || 'Tất cả ngành'} · {locationDisplay}
                  </strong>
                </div>
              )}
              <div className="emcreate-sum-row">
                <span>Số người nhận</span>
                <strong style={{ color: parsedCount > 0 ? 'var(--primary-text)' : 'var(--danger)' }}>
                  {parsedCount.toLocaleString('vi-VN')} email
                </strong>
              </div>
              <div className="emcreate-sum-row">
                <span>Kịch bản</span>
                <strong>
                  {steps.length} bước · {dailyLimit}/ngày
                </strong>
              </div>
              <div className="emcreate-sum-row">
                <span>AI tự trả lời</span>
                <strong>{autoReplyEnabled ? 'Bật 100%' : 'Tắt'}</strong>
              </div>
            </div>

            <button
              type="submit"
              className="btn primary"
              style={{ width: '100%', justifyContent: 'center', minHeight: 42 }}
              disabled={saving || parsedCount === 0}
            >
              <Send className="icon" />
              {saving ? 'Đang tạo chiến dịch...' : 'Trình duyệt & Kích hoạt'}
            </button>

            <p className="tiny muted" style={{ margin: 0, lineHeight: 1.45 }}>
              Chiến dịch sẽ gửi vào mục <b>Phê duyệt (Mức đỏ)</b> hoặc tự động chạy ngay nếu đang bật Tự duyệt toàn bộ.
            </p>
          </div>
        </aside>
      </form>
    </div>
  );
}
