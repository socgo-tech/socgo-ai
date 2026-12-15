import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Info,
  Lock,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  Sliders,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { getInitials, normalizeVi } from '@/lib/utils';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import {
  DateRangeFilter,
  INITIAL_DATE_RANGE,
  isDateRangeActive,
  matchesDateRange,
  type DateRangeValue,
} from '@/components/DateRangeFilter';
import { ZaloNavTabs } from '@/components/ZaloNavTabs';
import type { ZaloAccount } from '@/types';

type StatusTab = '' | 'online' | 'offline' | 'restricted';

function AccAvatar({ acc }: { acc: ZaloAccount }) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [acc.avatar]);

  const isOnline = acc.status === 'active';
  const isRestricted = acc.status === 'restricted';

  return (
    <div className="zo-acc-avt-wrap">
      {acc.avatar && !failed ? (
        <span className="zo-acc-avt">
          <img
            src={acc.avatar}
            alt={acc.name}
            referrerPolicy="no-referrer"
            onError={() => setFailed(true)}
          />
        </span>
      ) : (
        <span className="zo-acc-avt fallback">{getInitials(acc.name)}</span>
      )}
      <span
        className={`zo-acc-dot ${isOnline ? 'online' : isRestricted ? 'restricted' : 'offline'}`}
      />
    </div>
  );
}

export function ZaloAccountsPage() {
  const { showToast } = useToast();
  const [accounts, setAccounts] = useState<ZaloAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusTab>('');
  const [groupFilter, setGroupFilter] = useState('');
  const [dateRange, setDateRange] = useState<DateRangeValue>(INITIAL_DATE_RANGE);
  const [syncingId, setSyncingId] = useState<string | null>(null);

  // Real QR Modal state
  const [qrOpen, setQrOpen] = useState(false);
  const [qrAccountId, setQrAccountId] = useState<string | null>(null);
  const [qrImage, setQrImage] = useState<string | null>(null);
  const [qrStatus, setQrStatus] = useState<string>('IDLE');
  const [qrExpires, setQrExpires] = useState<number>(100);
  const [qrRecognized, setQrRecognized] = useState<string | null>(null);
  const [qrLoading, setQrLoading] = useState(false);
  const [newAccGroup, setNewAccGroup] = useState('Tuyển dụng');
  const pollRef = useRef<number | null>(null);

  // Limit Modal state
  const [limitAcc, setLimitAcc] = useState<ZaloAccount | null>(null);
  const [friendLimit, setFriendLimit] = useState(20);
  const [strangerLimit, setStrangerLimit] = useState(30);
  const [groupPostLimit, setGroupPostLimit] = useState(10);
  const [accGroupEdit, setAccGroupEdit] = useState('Tuyển dụng');
  const [savingLimit, setSavingLimit] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const res = await api.zaloListAccounts();
      setAccounts(res.data || []);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải danh sách tài khoản Zalo.');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useRealtime(['zalo_accounts'], loadData);

  const stopQrPoll = useCallback(() => {
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!qrOpen) stopQrPoll();
    return stopQrPoll;
  }, [qrOpen, stopQrPoll]);

  const startQrFlow = async (existingAccountId?: string) => {
    stopQrPoll();
    setQrOpen(true);
    setQrLoading(true);
    setQrImage(null);
    setQrStatus('QR_WAITING');
    setQrRecognized(null);
    try {
      const res = await api.zaloStartQr(
        existingAccountId
          ? { accountId: existingAccountId }
          : { name: 'Tài khoản Zalo mới', account_group: newAccGroup }
      );
      const aid = res.id;
      setQrAccountId(aid);
      setQrImage(res.qr_image);
      setQrStatus(res.status);
      setQrExpires(res.expires_in || 95);
      await loadData();

      pollRef.current = window.setInterval(async () => {
        try {
          const st = await api.zaloQrStatus(aid);
          if (st.qrImage) setQrImage(st.qrImage);
          setQrStatus(st.status);
          if (typeof st.expires_in === 'number') setQrExpires(st.expires_in);
          if (st.recognized_name) setQrRecognized(st.recognized_name);

          if (st.status === 'ACTIVE') {
            stopQrPoll();
            showToast(
              `Đã kết nối thành công tài khoản Zalo "${st.accountName || ''}" và bắt đầu đồng bộ nhóm/bạn bè!`
            );
            setQrOpen(false);
            await loadData();
          } else if (st.status === 'EXPIRED') {
            stopQrPoll();
          }
        } catch {
          // keep polling
        }
      }, 2000);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tạo mã QR Zalo.');
      setQrStatus('ERROR');
    } finally {
      setQrLoading(false);
    }
  };

  const handleToggleEnabled = async (acc: ZaloAccount) => {
    try {
      await api.zaloUpdateAccount(acc.id, { enabled: !acc.enabled });
      await loadData();
      showToast(`${!acc.enabled ? 'Đã bật' : 'Đã tắt'} tài khoản ${acc.name}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể cập nhật tài khoản.');
    }
  };

  const handleSync = async (acc: ZaloAccount) => {
    setSyncingId(acc.id);
    try {
      const res = await api.zaloSyncAccount(acc.id);
      await loadData();
      showToast(`Đã đồng bộ ${acc.name}: ${res.friends_count} bạn bè, ${res.groups_count} nhóm.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Đồng bộ tài khoản Zalo thất bại.');
    } finally {
      setSyncingId(null);
    }
  };

  const openLimitModal = (acc: ZaloAccount) => {
    setLimitAcc(acc);
    setFriendLimit(acc.daily_friend_limit);
    setStrangerLimit(acc.daily_stranger_limit);
    setGroupPostLimit(acc.daily_group_post_limit);
    setAccGroupEdit(acc.account_group || 'Tuyển dụng');
  };

  const handleSaveLimits = async () => {
    if (!limitAcc) return;
    setSavingLimit(true);
    try {
      await api.zaloUpdateAccount(limitAcc.id, {
        daily_friend_limit: Math.max(0, Math.min(200, Number(friendLimit) || 20)),
        daily_stranger_limit: Math.max(0, Math.min(200, Number(strangerLimit) || 30)),
        daily_group_post_limit: Math.max(0, Math.min(100, Number(groupPostLimit) || 10)),
        account_group: accGroupEdit,
      });
      await loadData();
      setLimitAcc(null);
      showToast(`Đã lưu hạn mức ngày cho ${limitAcc.name}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Lưu giới hạn thất bại.');
    } finally {
      setSavingLimit(false);
    }
  };

  const handleDelete = async (acc: ZaloAccount) => {
    if (!window.confirm(`Xóa tài khoản Zalo "${acc.name}" khỏi SocGO?`)) return;
    try {
      await api.zaloDeleteAccount(acc.id);
      await loadData();
      showToast(`Đã xóa tài khoản ${acc.name}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Xóa tài khoản thất bại.');
    }
  };

  const stats = useMemo(() => {
    const online = accounts.filter((a) => a.status === 'active');
    const offline = accounts.filter((a) => a.status !== 'active' && a.status !== 'restricted');
    const restricted = accounts.filter((a) => a.status === 'restricted');
    const totalOnlineCap = online.reduce((s, a) => s + (a.enabled ? a.daily_stranger_limit || 0 : 0), 0);
    const totalUsedToday = accounts.reduce((s, a) => s + (a.sent_today || 0), 0);
    const totalGroups = accounts.reduce((s, a) => s + (a.groups_count || 0), 0);
    const totalFriends = accounts.reduce((s, a) => s + (a.friends_count || 0), 0);
    const capPct = totalOnlineCap > 0 ? Math.min(100, Math.round((totalUsedToday / totalOnlineCap) * 100)) : 0;
    return {
      total: accounts.length,
      onlineCount: online.length,
      offlineCount: offline.length,
      restrictedCount: restricted.length,
      totalOnlineCap,
      totalUsedToday,
      capPct,
      totalGroups,
      totalFriends,
    };
  }, [accounts]);

  const accountGroups = useMemo(
    () => Array.from(new Set(accounts.map((a) => a.account_group).filter(Boolean))),
    [accounts]
  );

  const hasFilters = Boolean(search.trim() || statusFilter || groupFilter || isDateRangeActive(dateRange));

  const filtered = useMemo(() => {
    const q = normalizeVi(search);
    return accounts.filter((a) => {
      if (
        q &&
        !normalizeVi(a.name || '').includes(q) &&
        !(a.phone || '').includes(q) &&
        !normalizeVi(a.account_group || '').includes(q) &&
        !String(a.zalo_id || '').includes(q)
      ) {
        return false;
      }
      if (groupFilter && a.account_group !== groupFilter) return false;
      if (statusFilter === 'online' && a.status !== 'active') return false;
      if (statusFilter === 'offline' && (a.status === 'active' || a.status === 'restricted')) return false;
      if (statusFilter === 'restricted' && a.status !== 'restricted') return false;
      if (!matchesDateRange(a.created_at, dateRange)) return false;
      return true;
    });
  }, [accounts, search, groupFilter, statusFilter, dateRange]);

  const statusBadge = (s: ZaloAccount['status']) => {
    if (s === 'active') return <span className="badge green">Trực tuyến</span>;
    if (s === 'restricted') return <span className="badge red">Hạn chế</span>;
    if (s === 'QR_WAITING') return <span className="badge yellow">Chờ quét QR</span>;
    return <span className="badge">Ngoại tuyến</span>;
  };

  return (
    <div className="zo-page m-bleed">
      {/* Architectural Header */}
      <header className="zo-head zo-head-compact">
        <div className="zo-head-left">
          <div className="row" style={{ gap: 8, alignItems: 'center' }}>
            <h1>Tài khoản Zalo</h1>
            <span className={`zo-state-pill ${stats.onlineCount > 0 ? 'live' : ''}`}>
              <i />
              <span className="pd-label-pc">{stats.onlineCount} trực tuyến</span>
              <span className="pd-label-mb">{stats.onlineCount}</span>
            </span>
          </div>
          <p className="muted small" style={{ marginTop: 4 }}>
            Quản lý phiên đăng nhập, đồng bộ tài nguyên và hạn mức an toàn cho từng tài khoản.
          </p>
        </div>

        <button type="button" className="btn primary zo-head-cta" onClick={() => startQrFlow()}>
          <Plus className="icon" />
          <span className="pd-label-pc">Thêm tài khoản (QR)</span>
          <span className="pd-label-mb">Thêm QR</span>
        </button>
      </header>

      <ZaloNavTabs />

      {/* Unified Architectural 4-Cell Metric Ledger */}
      <section className="zo-ledger" aria-label="Tổng hợp tài khoản Zalo">
        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Tài khoản kết nối</div>
          <div className="zo-ledger-val">
            {loading ? '—' : stats.onlineCount}
            <span className="zo-ledger-denom"> / {loading ? '—' : stats.total}</span>
          </div>
          <div className="zo-ledger-sub">
            {stats.offlineCount} ngoại tuyến · {stats.restrictedCount} hạn chế
          </div>
        </div>

        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Hạn mức gửi hôm nay</div>
          <div className="zo-ledger-val">
            {loading ? '—' : stats.totalUsedToday}
            <span className="zo-ledger-denom"> / {loading ? '—' : stats.totalOnlineCap}</span>
          </div>
          <div className="zo-quota-row">
            <span className="zo-quota-track">
              <i style={{ width: `${stats.capPct}%` }} />
            </span>
            <span className="zo-ledger-sub">{stats.capPct}%</span>
          </div>
        </div>

        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Nhóm đã đồng bộ</div>
          <div className="zo-ledger-val">
            {loading ? '—' : stats.totalGroups.toLocaleString('vi-VN')}
          </div>
          <div className="zo-ledger-sub">Trên toàn bộ nick kết nối</div>
        </div>

        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Bạn bè đã đồng bộ</div>
          <div className="zo-ledger-val">
            {loading ? '—' : stats.totalFriends.toLocaleString('vi-VN')}
          </div>
          <div className="zo-ledger-sub">Mặc định KB 20 · Tin 30 · Nhóm 10</div>
        </div>
      </section>

      {/* Main Fleet Table Panel with integrated Toolbar */}
      <section className="zo-panel za-table-panel">
        <div className="za-panel-bar">
          <div className="tasks-view-switch" role="tablist" aria-label="Lọc trạng thái tài khoản">
            {(
              [
                { key: '', label: `Tất cả (${stats.total})` },
                { key: 'online', label: `Trực tuyến (${stats.onlineCount})` },
                { key: 'offline', label: `Ngoại tuyến (${stats.offlineCount})` },
                { key: 'restricted', label: `Hạn chế (${stats.restrictedCount})` },
              ] as const
            ).map((item) => (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={statusFilter === item.key}
                className={`tasks-view-btn ${statusFilter === item.key ? 'active' : ''}`}
                onClick={() => setStatusFilter(item.key)}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="tasks-filter-selects">
            <div className="tasks-search-box" style={{ maxWidth: 230, minWidth: 180 }}>
              <Search className="tasks-search-ico" />
              <input
                type="search"
                placeholder="Tìm tên, SĐT..."
                aria-label="Tìm tài khoản Zalo"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              {search && (
                <button
                  type="button"
                  className="tasks-clear-x"
                  aria-label="Xóa tìm kiếm"
                  onClick={() => setSearch('')}
                >
                  <X style={{ width: 13, height: 13 }} />
                </button>
              )}
            </div>

            {accountGroups.length > 0 && (
              <select
                className="tasks-select"
                aria-label="Lọc theo nhóm tài khoản"
                value={groupFilter}
                onChange={(e) => setGroupFilter(e.target.value)}
              >
                <option value="">Tất cả nhóm</option>
                {accountGroups.map((grp) => (
                  <option key={grp} value={grp}>
                    {grp}
                  </option>
                ))}
              </select>
            )}

            <DateRangeFilter value={dateRange} onChange={setDateRange} label="Lọc thời gian kết nối" />

            {hasFilters && (
              <button
                type="button"
                className="btn ghost sm"
                onClick={() => {
                  setSearch('');
                  setStatusFilter('');
                  setGroupFilter('');
                  setDateRange(INITIAL_DATE_RANGE);
                }}
              >
                <X style={{ width: 13, height: 13 }} />
                Đặt lại
              </button>
            )}
          </div>
        </div>

        {loading ? (
          <div className="empty" style={{ padding: 36 }}>
            Đang tải danh sách tài khoản Zalo...
          </div>
        ) : filtered.length === 0 ? (
          <div className="za-empty-wrap">
            {accounts.length === 0 ? (
              <div className="zo-empty-inline">
                <div>
                  <div className="strong small" style={{ color: 'var(--ink)' }}>
                    Chưa có tài khoản Zalo nào được kết nối
                  </div>
                  <p className="tiny muted" style={{ marginTop: 3 }}>
                    Quét mã QR bằng điện thoại Zalo để kết nối an toàn và đồng bộ danh sách nhóm, bạn bè.
                  </p>
                </div>
                <button type="button" className="btn primary sm" onClick={() => startQrFlow()}>
                  <QrCode style={{ width: 14, height: 14 }} />
                  Quét mã QR ngay
                </button>
              </div>
            ) : (
              <div className="zo-empty-inline">
                <div className="small muted">Không tìm thấy tài khoản nào khớp bộ lọc hiện tại.</div>
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => {
                    setSearch('');
                    setStatusFilter('');
                    setGroupFilter('');
                    setDateRange(INITIAL_DATE_RANGE);
                  }}
                >
                  Đặt lại bộ lọc
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="tablewrap">
            <table className="zo-table za-table">
              <thead>
                <tr>
                  <th>Tài khoản</th>
                  <th style={{ width: 120 }}>Trạng thái</th>
                  <th style={{ width: 120 }}>Sức khỏe</th>
                  <th style={{ width: 175 }}>Hạn mức ngày</th>
                  <th style={{ width: 150 }}>Tài nguyên</th>
                  <th style={{ width: 72, textAlign: 'center' }}>Kích hoạt</th>
                  <th style={{ width: 220, textAlign: 'right' }}>Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((acc) => {
                  const healthColor = acc.health_score >= 70 ? '#16a34a' : '#dc2626';
                  const limit = acc.daily_stranger_limit || 30;
                  const usedPct = Math.min(100, Math.round(((acc.sent_today || 0) / limit) * 100));
                  return (
                    <tr key={acc.id}>
                      <td>
                        <div className="row" style={{ gap: 11 }}>
                          <AccAvatar acc={acc} />
                          <div style={{ minWidth: 0 }}>
                            <div className="row" style={{ gap: 7 }}>
                              <strong className="small" style={{ color: 'var(--ink)' }}>
                                {acc.name}
                              </strong>
                              {acc.account_group && (
                                <span className="za-group-tag">{acc.account_group}</span>
                              )}
                            </div>
                            <div className="tiny muted zg-mono-id" style={{ marginTop: 2 }}>
                              {acc.phone || (acc.zalo_id ? `UID ${acc.zalo_id}` : 'Chưa đồng bộ SĐT')}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td>{statusBadge(acc.status)}</td>
                      <td>
                        <div
                          className="tiny strong"
                          style={{ color: healthColor, fontVariantNumeric: 'tabular-nums' }}
                        >
                          {acc.health_score}/100
                        </div>
                        <div className="zo-quota-track" style={{ marginTop: 5 }}>
                          <i style={{ width: `${acc.health_score}%`, background: healthColor }} />
                        </div>
                      </td>
                      <td>
                        <div className="between" style={{ gap: 6 }}>
                          <strong className="tiny" style={{ color: 'var(--ink)', fontVariantNumeric: 'tabular-nums' }}>
                            {acc.sent_today || 0} / {limit} tin
                          </strong>
                          <span className="tiny muted" style={{ fontVariantNumeric: 'tabular-nums' }}>
                            {usedPct}%
                          </span>
                        </div>
                        <div className="zo-quota-track" style={{ marginTop: 4 }}>
                          <i style={{ width: `${usedPct}%` }} />
                        </div>
                        <div className="tiny muted" style={{ marginTop: 4 }}>
                          KB {acc.friends_sent_today || 0}/{acc.daily_friend_limit} · Nhóm{' '}
                          {acc.posts_sent_today || 0}/{acc.daily_group_post_limit}
                        </div>
                      </td>
                      <td>
                        <Link to="/zalo/groups" className="za-resource-link">
                          <strong className="small" style={{ color: 'var(--ink)' }}>
                            {(acc.groups_count || 0).toLocaleString('vi-VN')} nhóm
                          </strong>
                          <span className="tiny muted">
                            {(acc.friends_count || 0).toLocaleString('vi-VN')} bạn bè
                          </span>
                        </Link>
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        <input
                          type="checkbox"
                          className="switch"
                          aria-label={`Bật tắt ${acc.name}`}
                          checked={acc.enabled}
                          disabled={acc.status === 'restricted'}
                          onChange={() => handleToggleEnabled(acc)}
                        />
                      </td>
                      <td>
                        <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                          {acc.status === 'active' ? (
                            <button
                              type="button"
                              className="btn sm"
                              disabled={syncingId === acc.id}
                              onClick={() => handleSync(acc)}
                              title="Đồng bộ danh sách nhóm & bạn bè"
                            >
                              <RefreshCw style={{ width: 13, height: 13 }} />
                              {syncingId === acc.id ? 'Đang đồng bộ...' : 'Đồng bộ'}
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn primary sm"
                              onClick={() => startQrFlow(acc.id)}
                              title="Quét lại mã QR để kết nối"
                            >
                              <QrCode style={{ width: 13, height: 13 }} />
                              Quét QR
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn sm"
                            onClick={() => openLimitModal(acc)}
                            title="Cài đặt hạn mức gửi mỗi ngày"
                          >
                            <Sliders style={{ width: 13, height: 13 }} />
                            Giới hạn
                          </button>
                          <button
                            type="button"
                            className="v2-icon-btn"
                            style={{ width: 32, height: 32 }}
                            aria-label={`Xóa ${acc.name}`}
                            title="Xóa tài khoản"
                            onClick={() => handleDelete(acc)}
                          >
                            <Trash2 style={{ width: 14, height: 14 }} />
                          </button>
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

      {/* Quiet Security Footnote */}
      <footer className="za-footnote">
        <Lock style={{ width: 13, height: 13, flex: 'none' }} />
        <span>
          Phiên đăng nhập Zalo được mã hóa nội bộ; nếu Zalo gửi cảnh báo giới hạn, tài khoản sẽ tự động tạm dừng gửi để bảo vệ nick.
        </span>
      </footer>

      {/* Real QR Login Dialog */}
      <Dialog open={qrOpen} onOpenChange={setQrOpen}>
        <DialogContent
          title="Thêm tài khoản Zalo bằng mã QR"
          description="Mở ứng dụng Zalo trên điện thoại → Biểu tượng QR góc trên phải → Quét mã và bấm Đăng nhập."
        >
          <div className="stack">
            {!qrAccountId && (
              <label className="tm-field">
                <span className="tm-label">Nhóm tài khoản</span>
                <select
                  className="field"
                  value={newAccGroup}
                  onChange={(e) => setNewAccGroup(e.target.value)}
                >
                  <option value="Tuyển dụng">Tuyển dụng</option>
                  <option value="CSKH">CSKH</option>
                  <option value="Marketing">Marketing</option>
                </select>
              </label>
            )}

            <div className="zalo-qrbox">
              {qrLoading ? (
                <span className="small muted">Đang lấy mã QR thật từ Zalo...</span>
              ) : qrImage ? (
                <img src={qrImage} alt="Mã QR đăng nhập Zalo thật" />
              ) : (
                <span className="small muted">
                  {qrStatus === 'EXPIRED' ? 'Mã QR đã hết hạn' : 'Đang khởi tạo mã QR...'}
                </span>
              )}
            </div>

            <div style={{ textAlign: 'center' }}>
              {qrStatus === 'SCANNED' ? (
                <span className="badge green">
                  Đã quét QR{qrRecognized ? ` (${qrRecognized})` : ''} — Vui lòng bấm Xác nhận trên điện thoại!
                </span>
              ) : qrStatus === 'EXPIRED' ? (
                <span className="badge red">Mã QR đã hết hạn — Bấm tạo mã mới</span>
              ) : (
                <span className="badge blue">Chờ quét QR · Còn khoảng {qrExpires}s</span>
              )}
            </div>

            <div className="zalo-note info">
              <Info className="icon" />
              <div>
                Không thu thập mật khẩu hay OTP. Sau khi anh bấm đồng ý trên điện thoại, SocGO tự động mã hóa phiên đăng nhập và đồng bộ nhóm + bạn bè.
              </div>
            </div>

            <div className="between">
              <button type="button" className="btn" onClick={() => setQrOpen(false)}>
                Đóng
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={qrLoading}
                onClick={() => startQrFlow(qrAccountId || undefined)}
              >
                <RefreshCw className="icon" />
                Tạo mã QR mới
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Edit Daily Limits Modal */}
      <Dialog open={Boolean(limitAcc)} onOpenChange={(open) => !open && setLimitAcc(null)}>
        <DialogContent
          title={`Cài giới hạn ngày · ${limitAcc?.name || ''}`}
          description="Điều chỉnh hạn mức an toàn chống khóa tài khoản cho mỗi ngày (reset 00:00 UTC+7)."
        >
          <div className="stack" style={{ gap: 12 }}>
            <label className="tm-field">
              <span className="tm-label">Nhóm tài khoản</span>
              <select
                className="field"
                value={accGroupEdit}
                onChange={(e) => setAccGroupEdit(e.target.value)}
              >
                <option value="Tuyển dụng">Tuyển dụng</option>
                <option value="CSKH">CSKH</option>
                <option value="Marketing">Marketing</option>
              </select>
            </label>
            <div className="tm-grid2">
              <label className="tm-field">
                <span className="tm-label">Lời mời kết bạn / ngày</span>
                <input
                  type="number"
                  min={0}
                  max={200}
                  className="field"
                  value={friendLimit}
                  onChange={(e) => setFriendLimit(Number(e.target.value))}
                />
              </label>
              <label className="tm-field">
                <span className="tm-label">Tin nhắn / ngày</span>
                <input
                  type="number"
                  min={0}
                  max={200}
                  className="field"
                  value={strangerLimit}
                  onChange={(e) => setStrangerLimit(Number(e.target.value))}
                />
              </label>
            </div>
            <label className="tm-field">
              <span className="tm-label">Đăng nhóm & tương tác nhóm / ngày</span>
              <input
                type="number"
                min={0}
                max={100}
                className="field"
                value={groupPostLimit}
                onChange={(e) => setGroupPostLimit(Number(e.target.value))}
              />
            </label>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
              <button type="button" className="btn" onClick={() => setLimitAcc(null)}>
                Hủy
              </button>
              <button type="button" className="btn primary" disabled={savingLimit} onClick={handleSaveLimits}>
                {savingLimit ? 'Đang lưu...' : 'Lưu giới hạn'}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
