import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, Plus, Send, Sparkles, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/context/ToastContext';
import type { EmailAccount, EmailContact, EmailStepCondition } from '@/types';
import { EmailNav } from './EmailNav';

interface DraftStep {
  delay_days: number;
  delay_hours: number;
  condition: EmailStepCondition;
  subject: string;
  variant_subject: string;
  body_html: string;
}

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
  const [dirLimit, setDirLimit] = useState(50);
  const [dirExcludeDays, setDirExcludeDays] = useState(7);
  const [dirLoading, setDirLoading] = useState(false);
  const [dirTotalMatched, setDirTotalMatched] = useState(0);
  const [dirTargets, setDirTargets] = useState<
    { email: string; name: string; company: string; phone: string; industry_group: string; province: string }[]
  >([]);

  // Tracking & Automation flags (default 100% automation after CEO approval)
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
        limit: Math.max(1, Math.min(500, Number(dirLimit) || 50)),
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
  }, [recipientSource, dirIndustry, dirLocation, dirLimit, dirExcludeDays]);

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
    if (!title.trim()) return;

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

      <form onSubmit={handleSubmit} className="stack" style={{ gap: 18 }}>
        {/* 1. General & Recipients */}
        <div className="zo-main-split">
          <section className="zo-panel">
            <header className="zo-panel-head">
              <h2>1. Cấu hình chiến dịch & Tài khoản gửi</h2>
            </header>
            <div style={{ padding: '18px 20px' }} className="stack">
              <label className="st-field">
                <span>Tên chiến dịch Email *</span>
                <input
                  className="field"
                  required
                  placeholder="VD: Tuyển tài xế SocGO miền Bắc qua Email – Đợt 1"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>

              <div className="st-field">
                <span>Chọn tài khoản Gmail gửi (xoay vòng nếu chọn nhiều)</span>
                {accounts.length === 0 ? (
                  <p className="tiny" style={{ color: 'var(--warning)' }}>
                    Chưa có Gmail nào được kết nối.{' '}
                    <Link to="/email/accounts" className="agp-inline-link">
                      Kết nối ngay →
                    </Link>
                  </p>
                ) : (
                  <div className="row wrap" style={{ gap: 8 }}>
                    {accounts.map((a) => {
                      const checked = selectedAccIds.includes(a.id);
                      return (
                        <label
                          key={a.id}
                          className={`pp-color-pill ${checked ? 'active' : ''}`}
                          style={{ width: 'auto' }}
                        >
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

              <div className="st-form-grid2">
                <label className="st-field">
                  <span>Trần gửi / ngày</span>
                  <input
                    className="field"
                    type="number"
                    min={1}
                    max={500}
                    value={dailyLimit}
                    onChange={(e) => setDailyLimit(Number(e.target.value))}
                  />
                </label>

                <div className="st-field">
                  <span>Tùy chọn Tracking & Tự động</span>
                  <div className="stack" style={{ gap: 6, paddingTop: 4 }}>
                    <label className="row tiny" style={{ gap: 7, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={trackOpens}
                        onChange={(e) => setTrackOpens(e.target.checked)}
                      />
                      Tracking người nhận Mở đọc Email
                    </label>
                    <label className="row tiny" style={{ gap: 7, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={trackClicks}
                        onChange={(e) => setTrackClicks(e.target.checked)}
                      />
                      Tracking bấm vào link trong Email
                    </label>
                    <label className="row tiny" style={{ gap: 7, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={stopOnReply}
                        onChange={(e) => setStopOnReply(e.target.checked)}
                      />
                      Tự dừng chuỗi khi khách đã trả lời
                    </label>
                  </div>
                </div>
              </div>
            </div>
          </section>

          <section className="zo-panel">
            <header className="zo-panel-head">
              <h2>2. Người nhận Email ({parsedCount})</h2>
              <div className="pp-seg-tabs">
                <button
                  type="button"
                  className={`zg-tab ${recipientSource === 'directory' ? 'active' : ''}`}
                  onClick={() => setRecipientSource('directory')}
                >
                  Danh bạ Đối Tác ({dirFacets?.total_unique_emails ?? 0})
                </button>
                <button
                  type="button"
                  className={`zg-tab ${recipientSource === 'contacts' ? 'active' : ''}`}
                  onClick={() => setRecipientSource('contacts')}
                >
                  Danh bạ Email ({contacts.length})
                </button>
                <button
                  type="button"
                  className={`zg-tab ${recipientSource === 'paste' ? 'active' : ''}`}
                  onClick={() => setRecipientSource('paste')}
                >
                  Dán danh sách
                </button>
              </div>
            </header>

            <div style={{ padding: '16px 20px' }} className="stack">
              {recipientSource === 'directory' ? (
                <div className="stack" style={{ gap: 12 }}>
                  <div className="st-form-grid2">
                    <label className="st-field">
                      <span>Ngành nghề (tự động phân loại)</span>
                      <select
                        className="field"
                        value={dirIndustry}
                        onChange={(e) => setDirIndustry(e.target.value)}
                      >
                        <option value="">
                          Tất cả ngành ({dirFacets?.total_unique_emails ?? 0} email)
                        </option>
                        {(dirFacets?.by_industry || []).map((ind) => (
                          <option key={ind.name} value={ind.name}>
                            {ind.name} ({ind.count})
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="st-field">
                      <span>Vị trí địa lý (Miền / Tỉnh thành)</span>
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
                                {r.name} ({r.count})
                              </option>
                            ))}
                          </optgroup>
                        )}
                        {(dirFacets?.by_province || []).length > 0 && (
                          <optgroup label="Theo Tỉnh / Thành phố">
                            {(dirFacets?.by_province || []).map((p) => (
                              <option key={p.name} value={`province:${p.name}`}>
                                {p.name} ({p.count})
                              </option>
                            ))}
                          </optgroup>
                        )}
                      </select>
                    </label>
                  </div>

                  <div className="st-form-grid2">
                    <label className="st-field">
                      <span>Số lượng email lấy vào chiến dịch</span>
                      <input
                        className="field"
                        type="number"
                        min={1}
                        max={500}
                        value={dirLimit}
                        onChange={(e) => setDirLimit(Number(e.target.value))}
                      />
                    </label>

                    <div className="st-field">
                      <span>Chống gửi trùng lặp</span>
                      <label className="row tiny" style={{ gap: 7, paddingTop: 10, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={dirExcludeDays > 0}
                          onChange={(e) => setDirExcludeDays(e.target.checked ? 7 : 0)}
                        />
                        Bỏ qua email đã gửi trong 7 ngày gần nhất
                      </label>
                    </div>
                  </div>

                  <div
                    style={{
                      padding: '10px 12px',
                      borderRadius: 10,
                      border: '1px solid var(--border)',
                      background: 'var(--bg-soft, #f8fafc)',
                    }}
                  >
                    {dirLoading ? (
                      <div className="tiny muted">Đang lọc email từ Danh bạ Đối Tác...</div>
                    ) : dirTargets.length === 0 ? (
                      <div className="tiny muted">
                        Chưa tìm thấy email đối tác khớp bộ lọc này. Anh thử mở rộng ngành/tỉnh hoặc bấm quét Website ở mục Danh bạ Đối Tác.
                      </div>
                    ) : (
                      <div className="stack" style={{ gap: 6 }}>
                        <div className="tiny strong" style={{ color: 'var(--ink)' }}>
                          Tìm thấy {dirTotalMatched} email khớp · Sẽ gửi cho {dirTargets.length} đối tác đầu tiên
                        </div>
                        <div className="stack" style={{ gap: 4, maxHeight: 130, overflowY: 'auto' }}>
                          {dirTargets.slice(0, 6).map((t) => (
                            <div key={t.email} className="between tiny" style={{ gap: 8 }}>
                              <span className="truncate">
                                <strong>{t.company || t.name}</strong> · {t.email}
                              </span>
                              <span className="muted" style={{ whiteSpace: 'nowrap' }}>
                                {t.industry_group} · {t.province}
                              </span>
                            </div>
                          ))}
                          {dirTargets.length > 6 && (
                            <div className="tiny muted">… và {dirTargets.length - 6} đối tác khác</div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              ) : recipientSource === 'paste' ? (
                <>
                  <textarea
                    className="field"
                    rows={7}
                    placeholder={
                      'Mỗi dòng 1 người nhận (Email hoặc Email, Họ tên):\nnguyenvana@gmail.com, Nguyễn Văn A\ntranthib@gmail.com, Trần Thị B'
                    }
                    value={rawEmails}
                    onChange={(e) => setRawEmails(e.target.value)}
                  />
                  <span className="tiny muted">
                    Hỗ trợ biến cá nhân hóa trong nội dung: <code>{'{{ten}}'}</code>,{' '}
                    <code>{'{{ho_ten}}'}</code>, <code>{'{{email}}'}</code>, <code>{'{{cong_ty}}'}</code>
                  </span>
                </>
              ) : contacts.length === 0 ? (
                <div className="agp-empty">
                  Danh bạ trống. Chuyển sang tab "Dán danh sách" hoặc thêm tại{' '}
                  <Link to="/email/contacts" className="agp-inline-link">
                    Danh bạ Email
                  </Link>
                  .
                </div>
              ) : (
                <div className="stack" style={{ maxHeight: 240, overflowY: 'auto', gap: 6 }}>
                  <button
                    type="button"
                    className="btn ghost sm"
                    style={{ alignSelf: 'flex-start' }}
                    onClick={() =>
                      setSelectedContactIds((prev) =>
                        prev.length === contacts.length ? [] : contacts.map((c) => c.id)
                      )
                    }
                  >
                    {selectedContactIds.length === contacts.length ? 'Bỏ chọn tất cả' : 'Chọn tất cả'}
                  </button>
                  {contacts.map((c) => {
                    const checked = selectedContactIds.includes(c.id);
                    return (
                      <label
                        key={c.id}
                        className="row between"
                        style={{
                          padding: '6px 10px',
                          borderRadius: 8,
                          border: '1px solid var(--border)',
                          cursor: 'pointer',
                        }}
                      >
                        <span className="row" style={{ gap: 8 }}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setSelectedContactIds((prev) =>
                                checked ? prev.filter((x) => x !== c.id) : [...prev, c.id]
                              )
                            }
                          />
                          <span className="small strong">{c.full_name || c.email}</span>
                        </span>
                        <span className="tiny muted">{c.email}</span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        </div>

        {/* 2. Multi-step Sequence */}
        <section className="zo-panel">
          <header className="zo-panel-head">
            <div>
              <h2>3. Chuỗi kịch bản nhiều Email ({steps.length} bước)</h2>
              <p className="tiny muted">
                Hệ thống tự động gửi các bước nối tiếp theo số ngày chờ và điều kiện Mở / Trả lời.
              </p>
            </div>
            <button type="button" className="btn sm" onClick={addStep}>
              <Plus style={{ width: 14, height: 14 }} />
              Thêm bước tiếp theo
            </button>
          </header>

          <div style={{ padding: '18px 20px' }} className="stack">
            {steps.map((s, idx) => (
              <div
                key={idx}
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: 12,
                  padding: '16px 18px',
                  background: 'var(--surface-subtle)',
                }}
                className="stack"
              >
                <div className="between wrap">
                  <div className="row wrap" style={{ gap: 8 }}>
                    <span className="badge blue">Bước {idx + 1}</span>
                    {idx === 0 ? (
                      <span className="tiny muted">Gửi ngay sau khi Giám đốc duyệt chiến dịch</span>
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

                <label className="st-field">
                  <span>Nội dung Email *</span>
                  <textarea
                    className="field"
                    required
                    rows={4}
                    value={s.body_html}
                    onChange={(e) => updateStep(idx, { body_html: e.target.value })}
                  />
                </label>
              </div>
            ))}
          </div>
        </section>

        {/* 3. AI 100% Auto-Reply Config */}
        <section className="zo-panel">
          <header className="zo-panel-head">
            <div className="row" style={{ gap: 8 }}>
              <Sparkles style={{ width: 16, height: 16, color: 'var(--primary-text)' }} />
              <h2>4. AI tự động trả lời 100% khi khách phản hồi</h2>
            </div>
            <label className="row small" style={{ gap: 8, cursor: 'pointer' }}>
              <span>Bật tự động trả lời 100%</span>
              <input
                type="checkbox"
                className="switch"
                checked={autoReplyEnabled}
                onChange={(e) => setAutoReplyEnabled(e.target.checked)}
              />
            </label>
          </header>

          {autoReplyEnabled && (
            <div style={{ padding: '16px 20px' }} className="stack">
              <label className="st-field">
                <span>Kịch bản / Hướng dẫn cho AI khi trả lời phản hồi khách hàng</span>
                <textarea
                  className="field"
                  rows={2}
                  value={autoReplyInstructions}
                  onChange={(e) => setAutoReplyInstructions(e.target.value)}
                />
              </label>
            </div>
          )}

          <div
            style={{
              padding: '14px 20px',
              borderTop: '1px solid var(--border)',
              background: 'var(--surface-subtle)',
            }}
            className="between wrap"
          >
            <span className="small muted">
              Tạo xong chiến dịch sẽ chuyển vào <b>Phê duyệt (Mức đỏ)</b>. CEO duyệt là tự chạy & trả lời 100%.
            </span>
            <button type="submit" className="btn primary" disabled={saving}>
              <Send className="icon" />
              {saving ? 'Đang tạo chiến dịch...' : 'Trình Giám đốc duyệt & Kích hoạt'}
            </button>
          </div>
        </section>
      </form>
    </div>
  );
}
