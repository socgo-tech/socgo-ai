import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Pause, Play, RefreshCw } from 'lucide-react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { formatDateVi, formatTimeVi } from '@/lib/utils';
import type { EmailCampaignDetail } from '@/types';
import { EmailNav } from './EmailNav';

const LOG_STATUS_META: Record<string, { label: string; cls: string }> = {
  queued: { label: 'Chờ gửi', cls: '' },
  sent: { label: 'Đã gửi', cls: '' },
  opened: { label: 'Đã mở đọc', cls: 'blue' },
  clicked: { label: 'Đã bấm link', cls: 'purple' },
  replied: { label: 'Đã trả lời', cls: 'green' },
  bounced: { label: 'Lỗi địa chỉ', cls: 'red' },
  failed: { label: 'Gửi lỗi', cls: 'red' },
};

export function EmailCampaignDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { showToast } = useToast();
  const [detail, setDetail] = useState<EmailCampaignDetail | null>(null);
  const [loading, setLoading] = useState(true);

  const loadData = useCallback(async () => {
    if (!id) return;
    try {
      const data = await api.emailGetCampaign(id);
      setDetail(data);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải chi tiết chiến dịch.');
    } finally {
      setLoading(false);
    }
  }, [id, showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useRealtime(['email_campaigns', 'email_inbox', 'approvals'], loadData);

  const handleToggle = async () => {
    if (!detail) return;
    try {
      if (detail.status === 'running') {
        await api.emailPauseCampaign(detail.id);
        showToast('Đã tạm dừng chiến dịch.');
      } else {
        await api.emailResumeCampaign(detail.id);
        showToast('Đã kích hoạt chạy tiếp chiến dịch.');
      }
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Thao tác thất bại.');
    }
  };

  if (loading) {
    return (
      <div className="zo-page">
        <EmailNav />
        <div className="zo-panel agp-empty">Đang tải chi tiết chiến dịch...</div>
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="zo-page">
        <EmailNav />
        <div className="zo-panel agp-empty">Không tìm thấy chiến dịch Email.</div>
      </div>
    );
  }

  const openRate = detail.sent_count > 0 ? Math.round((detail.open_count / detail.sent_count) * 100) : 0;
  const clickRate = detail.sent_count > 0 ? Math.round((detail.click_count / detail.sent_count) * 100) : 0;
  const replyRate = detail.sent_count > 0 ? Math.round((detail.reply_count / detail.sent_count) * 100) : 0;

  return (
    <div className="zo-page m-bleed">
      <div className="agp-crumb">
        <Link to="/email/campaigns" className="agp-back-link">
          <ArrowLeft style={{ width: 14, height: 14 }} />
          Chiến dịch Email
        </Link>
        <span className="muted">/</span>
        <strong>{detail.code}</strong>
      </div>

      <header className="zo-head">
        <div>
          <div className="row wrap" style={{ gap: 10 }}>
            <span className="tasks-code-chip">{detail.code}</span>
            <h1>{detail.title}</h1>
          </div>
          <p className="muted small" style={{ marginTop: 4 }}>
            {(detail.steps || []).length} bước tự động ·{' '}
            {detail.auto_reply_enabled ? 'AI Tự động trả lời 100%' : 'Trả lời thủ công'}
            {detail.status === 'pending_approval' && ' · Đang chờ Giám đốc duyệt tại mục Phê duyệt'}
          </p>
        </div>

        <div className="row" style={{ gap: 8 }}>
          <button type="button" className="btn ghost sm" onClick={loadData}>
            <RefreshCw style={{ width: 14, height: 14 }} />
            Làm mới
          </button>
          {(detail.status === 'running' || detail.status === 'paused') && (
            <button
              type="button"
              className={`btn ${detail.status === 'running' ? 'ap-reject-btn' : 'primary'}`}
              onClick={handleToggle}
            >
              {detail.status === 'running' ? <Pause className="icon" /> : <Play className="icon" />}
              {detail.status === 'running' ? 'Tạm dừng' : 'Tiếp tục chạy'}
            </button>
          )}
          {detail.status === 'pending_approval' && (
            <Link to="/approvals" className="btn primary">
              Mở Phê duyệt ↗
            </Link>
          )}
        </div>
      </header>

      <EmailNav />

      {/* 5-Cell Funnel Ledger */}
      <section className="rp-ledger">
        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Người nhận</div>
          <div className="zo-ledger-val">{detail.target_count}</div>
          <div className="zo-ledger-sub">Đã đăng ký vào chuỗi</div>
        </div>
        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Đã gửi</div>
          <div className="zo-ledger-val">{detail.sent_count}</div>
          <div className="zo-ledger-sub">Hôm nay: {detail.sent_today} email</div>
        </div>
        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Đã mở đọc</div>
          <div className="zo-ledger-val" style={{ color: 'var(--primary-text)' }}>
            {detail.open_count}
          </div>
          <div className="zo-ledger-sub">Tỷ lệ mở: {detail.sent_count > 0 ? `${openRate}%` : '—'}</div>
        </div>
        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Đã bấm link</div>
          <div className="zo-ledger-val">{detail.click_count}</div>
          <div className="zo-ledger-sub">Tỷ lệ click: {detail.sent_count > 0 ? `${clickRate}%` : '—'}</div>
        </div>
        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Đã trả lời</div>
          <div className="zo-ledger-val" style={{ color: 'var(--success)' }}>
            {detail.reply_count}
          </div>
          <div className="zo-ledger-sub">Tỷ lệ rep: {detail.sent_count > 0 ? `${replyRate}%` : '—'}</div>
        </div>
      </section>

      {/* Sequence Steps Summary */}
      <section className="zo-panel">
        <header className="zo-panel-head">
          <h2>Kịch bản chuỗi Email ({(detail.steps || []).length} bước)</h2>
        </header>
        <div className="st-rows">
          {(detail.steps || []).map((s) => (
            <div key={s.id} className="st-row">
              <div>
                <div className="row wrap" style={{ gap: 8 }}>
                  <span className="badge blue">Bước {s.step_order}</span>
                  <strong>{s.subject}</strong>
                </div>
                <p className="tiny muted">
                  {s.step_order === 1
                    ? 'Gửi ngay khi duyệt'
                    : `Chờ ${s.delay_days} ngày · Điều kiện: ${s.condition}`}
                </p>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Detailed Recipient Tracking Log */}
      <section className="zo-panel">
        <header className="zo-panel-head">
          <h2>Nhật ký Tracking từng người nhận ({detail.logs.length})</h2>
        </header>
        {detail.logs.length === 0 ? (
          <div className="agp-empty">Chưa có email nào được gửi trong chiến dịch này.</div>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Người nhận</th>
                  <th>Bước</th>
                  <th>Tài khoản gửi</th>
                  <th>Trạng thái</th>
                  <th>Gửi lúc</th>
                  <th>Mở đọc</th>
                  <th>Bấm link</th>
                  <th>Trả lời</th>
                </tr>
              </thead>
              <tbody>
                {detail.logs.map((l) => {
                  const st = LOG_STATUS_META[l.status] || { label: l.status, cls: '' };
                  return (
                    <tr key={l.id}>
                      <td>
                        <strong className="small">{l.recipient_name || l.recipient_email}</strong>
                        <div className="tiny muted">{l.recipient_email}</div>
                      </td>
                      <td className="small">Bước {l.step_order}</td>
                      <td className="tiny muted">{l.sender_email}</td>
                      <td>
                        <span className={`badge ${st.cls}`}>{st.label}</span>
                        {l.error_msg && (
                          <div className="tiny" style={{ color: 'var(--danger)' }}>
                            {l.error_msg}
                          </div>
                        )}
                      </td>
                      <td className="tiny muted" style={{ fontVariantNumeric: 'tabular-nums' }}>
                        {formatTimeVi(l.sent_at)} · {formatDateVi(l.sent_at)}
                      </td>
                      <td className="tiny" style={{ fontVariantNumeric: 'tabular-nums' }}>
                        {l.opened_at ? (
                          <span style={{ color: 'var(--primary-text)', fontWeight: 600 }}>
                            {l.open_count} lần · {formatTimeVi(l.opened_at)}
                          </span>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td className="tiny" style={{ fontVariantNumeric: 'tabular-nums' }}>
                        {l.clicked_at ? (
                          <span style={{ color: '#7c3aed', fontWeight: 600 }}>
                            {l.click_count} lần · {formatTimeVi(l.clicked_at)}
                          </span>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td className="tiny" style={{ fontVariantNumeric: 'tabular-nums' }}>
                        {l.replied_at ? (
                          <span style={{ color: 'var(--success)', fontWeight: 600 }}>
                            {formatTimeVi(l.replied_at)} · {formatDateVi(l.replied_at)}
                          </span>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
