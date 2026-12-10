import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Pause, PieChart, Play, Send } from 'lucide-react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { formatTimeVi } from '@/lib/utils';
import {
  ZaloNavTabs,
  ZALO_CAMPAIGN_STATUS_META,
  ZALO_TASK_TYPE_LABELS,
} from '@/components/ZaloNavTabs';
import type { ZaloCampaignDetail } from '@/types';

export function ZaloCampaignDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { showToast } = useToast();
  const [camp, setCamp] = useState<ZaloCampaignDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const loadData = useCallback(async () => {
    if (!id) return;
    try {
      const res = await api.zaloGetCampaign(id);
      setCamp(res);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải chi tiết chiến dịch Zalo.');
    } finally {
      setLoading(false);
    }
  }, [id, showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useRealtime(['zalo_campaigns', 'approvals'], loadData);

  const handleTogglePause = async () => {
    if (!camp) return;
    setBusy(true);
    try {
      if (camp.status === 'running') {
        await api.zaloPauseCampaign(camp.id);
        showToast(`Đã tạm dừng chiến dịch ${camp.code}.`);
      } else {
        await api.zaloResumeCampaign(camp.id);
        showToast(`Đã tiếp tục chạy chiến dịch ${camp.code}.`);
      }
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể đổi trạng thái chiến dịch.');
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return <div className="card">Đang tải chi tiết chiến dịch Zalo...</div>;
  }

  if (!camp) {
    return (
      <div className="card">
        <p>Không tìm thấy chiến dịch Zalo.</p>
        <Link className="btn" to="/zalo/campaigns" style={{ marginTop: 12 }}>
          Quay lại danh sách
        </Link>
      </div>
    );
  }

  const st = ZALO_CAMPAIGN_STATUS_META[camp.status] || { label: camp.status, badge: '' };
  const pct = camp.target_count > 0 ? Math.round((camp.sent_count / camp.target_count) * 100) : 0;
  const successRate = camp.sent_count > 0 ? Math.round((camp.success_count / camp.sent_count) * 100) : 0;
  const isApproved = camp.approval?.status === 'approved';

  return (
    <>
      <div className="pagehead">
        <div>
          <div className="eyebrow">KÊNH ZALO · CHI TIẾT CHIẾN DỊCH</div>
          <h1>{camp.title}</h1>
          <p>Theo dõi tiến độ thực hiện, phân bổ theo tài khoản và nhật ký từng lượt gửi.</p>
        </div>
        <div className="row wrap">
          <Link className="btn" to="/zalo/campaigns">
            Danh sách
          </Link>
          {camp.status === 'running' && (
            <button type="button" className="btn danger" disabled={busy} onClick={handleTogglePause}>
              <Pause className="icon" />
              Tạm dừng
            </button>
          )}
          {camp.status === 'paused' && (
            <button type="button" className="btn primary" disabled={busy} onClick={handleTogglePause}>
              <Play className="icon" />
              Tiếp tục
            </button>
          )}
          {camp.status === 'pending_approval' && (
            <Link className="btn primary" to="/approvals">
              Mở Phê duyệt mức đỏ
            </Link>
          )}
        </div>
      </div>

      <ZaloNavTabs />

      <div className="row wrap" style={{ marginBottom: 14, gap: 8 }}>
        <span className={`badge ${st.badge}`}>{st.label}</span>
        <span className={`badge ${isApproved ? 'green' : 'red'}`}>
          {isApproved ? 'Đã duyệt bởi Giám đốc' : 'Chưa duyệt (chặn gửi)'}
        </span>
        <span className="tiny muted">
          Mã {camp.code} · Phiên bản v{camp.approved_version} · {camp.start_time}–{camp.end_time} (UTC+7)
        </span>
      </div>

      <div className="grid4">
        <section className="card stat">
          <div className="between">
            <span className="label">Tiến độ</span>
            <span className="tileicon">
              <PieChart className="icon" />
            </span>
          </div>
          <div className="num">{pct}%</div>
          <div className="delta">
            {camp.sent_count} / {camp.target_count} đối tượng
          </div>
        </section>

        <section className="card stat">
          <div className="between">
            <span className="label">Đã gửi</span>
            <span className="tileicon purple">
              <Send className="icon" />
            </span>
          </div>
          <div className="num">{camp.sent_count}</div>
          <div className="delta">{camp.reply_count} phản hồi đã ghi nhận</div>
        </section>

        <section className="card stat">
          <div className="between">
            <span className="label">Thành công</span>
            <span className="tileicon green">
              <CheckCircle2 className="icon" />
            </span>
          </div>
          <div className="num">{camp.success_count}</div>
          <div className="delta">{camp.sent_count > 0 ? `${successRate}% lượt xử lý` : '—'}</div>
        </section>

        <section className="card stat">
          <div className="between">
            <span className="label">Lỗi</span>
            <span className="tileicon orange">
              <AlertCircle className="icon" />
            </span>
          </div>
          <div className="num" style={{ color: camp.error_count > 0 ? '#b91c1c' : undefined }}>
            {camp.error_count}
          </div>
          <div className="delta">Không tự chuyển tài khoản khi hạn chế</div>
        </section>
      </div>

      <div className="zalo-split">
        <section className="card">
          <div className="between" style={{ marginBottom: 12 }}>
            <h2>Tiến độ tổng thể</h2>
            <strong>
              {camp.sent_count} / {camp.target_count}
            </strong>
          </div>
          <div className="progress" style={{ marginBottom: 14 }}>
            <i style={{ width: `${pct}%` }} />
          </div>
          <div className="zalo-kv">
            <span className="muted">Loại tác vụ</span>
            <strong>{ZALO_TASK_TYPE_LABELS[camp.task_type] || camp.task_type}</strong>
          </div>
          <div className="zalo-kv">
            <span className="muted">Nguồn đối tượng</span>
            <strong>{camp.target_source || 'Danh sách đã chọn'}</strong>
          </div>
          <div className="zalo-kv">
            <span className="muted">Lịch thực hiện</span>
            <strong>
              {camp.start_time}–{camp.end_time} · Giãn cách {camp.min_delay_sec}–{camp.max_delay_sec}s
            </strong>
          </div>
          <div className="zalo-kv">
            <span className="muted">Trần nội bộ</span>
            <strong>{camp.daily_limit} lượt / tài khoản / ngày</strong>
          </div>
        </section>

        <section className="card">
          <h2>Nội dung chiến dịch</h2>
          <div className="zalo-preview" style={{ marginTop: 12 }}>
            {camp.message_content}
          </div>
          {camp.variant_content && (
            <div style={{ marginTop: 10 }}>
              <div className="tiny muted">Biến thể:</div>
              <div className="zalo-preview" style={{ marginTop: 4 }}>
                {camp.variant_content}
              </div>
            </div>
          )}
        </section>
      </div>

      <section className="card" style={{ marginBottom: 16 }}>
        <div className="between" style={{ marginBottom: 14 }}>
          <h2>Tiến độ theo tài khoản</h2>
        </div>
        {camp.by_account.length === 0 ? (
          <div className="empty">Chưa có tài khoản nào thực thi chiến dịch này.</div>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Tài khoản</th>
                  <th>Trạng thái</th>
                  <th>Đã xử lý</th>
                  <th>Thành công</th>
                  <th>Lỗi</th>
                  <th>Trần ngày</th>
                </tr>
              </thead>
              <tbody>
                {camp.by_account.map((row) => {
                  const capPct = row.daily_limit > 0 ? Math.min(100, Math.round((row.sent_today / row.daily_limit) * 100)) : 0;
                  return (
                    <tr key={row.account_id}>
                      <td>
                        <b>{row.name}</b>
                      </td>
                      <td>
                        <span className={`badge ${row.status === 'active' ? 'green' : row.status === 'restricted' ? 'red' : ''}`}>
                          {row.status === 'active' ? 'Online' : row.status === 'restricted' ? 'Hạn chế' : 'Offline'}
                        </span>
                      </td>
                      <td>{row.processed}</td>
                      <td>{row.success}</td>
                      <td>{row.error}</td>
                      <td style={{ minWidth: 120 }}>
                        <div className="tiny muted">
                          {row.sent_today}/{row.daily_limit}
                        </div>
                        <div className="progress">
                          <i style={{ width: `${capPct}%` }} />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <div className="between" style={{ marginBottom: 14 }}>
          <h2>Nhật ký từng lượt gửi ({camp.logs.length})</h2>
        </div>
        {camp.logs.length === 0 ? (
          <div className="empty">Chưa có lượt gửi nào được ghi nhận.</div>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Thời gian</th>
                  <th>Tài khoản</th>
                  <th>Đối tượng</th>
                  <th>Kết quả</th>
                  <th>Ghi chú / Nội dung</th>
                </tr>
              </thead>
              <tbody>
                {camp.logs.map((lg) => (
                  <tr key={lg.id}>
                    <td>{formatTimeVi(lg.sent_at)}</td>
                    <td>{lg.sender_name || '—'}</td>
                    <td>
                      <div className="strong small">{lg.recipient_name || lg.recipient_phone || lg.recipient_zalo_id}</div>
                      {lg.recipient_phone && <div className="tiny muted">{lg.recipient_phone}</div>}
                    </td>
                    <td>
                      <span
                        className={`badge ${
                          lg.status === 'success' || lg.status === 'already_friends' ? 'green' : 'red'
                        }`}
                      >
                        {lg.status === 'success'
                          ? 'Thành công'
                          : lg.status === 'already_friends'
                          ? 'Đã là bạn'
                          : 'Lỗi'}
                      </span>
                    </td>
                    <td className="small muted">
                      {lg.error_msg ||
                        (lg.has_replied
                          ? 'Khách đã phản hồi · ' + lg.message_content.slice(0, 80)
                          : lg.message_content.slice(0, 100))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
