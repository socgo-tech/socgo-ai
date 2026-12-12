import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Contact,
  EyeOff,
  Info,
  RefreshCw,
  Search,
  ShieldAlert,
  Users,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import {
  DateRangeFilter,
  INITIAL_DATE_RANGE,
  isDateRangeActive,
  matchesDateRange,
  type DateRangeValue,
} from '@/components/DateRangeFilter';
import { formatDateVi, getInitials, normalizeVi } from '@/lib/utils';
import { ZaloNavTabs } from '@/components/ZaloNavTabs';
import type { ZaloGroup, ZaloGroupPermission, ZaloLead } from '@/types';

type GroupSort = 'members_desc' | 'members_asc' | 'name_asc';

function EntityAvatar({
  src,
  name,
  tone = '',
}: {
  src?: string | null;
  name: string;
  tone?: string;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (src && !failed) {
    return (
      <span className={`avatar zg-avatar ${tone}`} style={{ padding: 0, overflow: 'hidden' }}>
        <img
          src={src}
          alt={name}
          referrerPolicy="no-referrer"
          loading="lazy"
          onError={() => setFailed(true)}
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
        />
      </span>
    );
  }

  return <span className={`avatar zg-avatar ${tone}`}>{getInitials(name)}</span>;
}

function getPageNumbers(current: number, total: number): (number | 'ellipsis')[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const pages: (number | 'ellipsis')[] = [1];
  if (current > 3) pages.push('ellipsis');
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  for (let i = start; i <= end; i++) pages.push(i);
  if (current < total - 2) pages.push('ellipsis');
  pages.push(total);
  return pages;
}

export function ZaloGroupsPage() {
  const { showToast } = useToast();
  const [tab, setTab] = useState<'groups' | 'leads'>('groups');
  const [groups, setGroups] = useState<ZaloGroup[]>([]);
  const [leads, setLeads] = useState<ZaloLead[]>([]);
  const [loading, setLoading] = useState(true);

  // Filters & Pagination
  const [search, setSearch] = useState('');
  const [accountFilter, setAccountFilter] = useState('');
  const [permFilter, setPermFilter] = useState<'' | ZaloGroupPermission>('');
  const [memberSizeFilter, setMemberSizeFilter] = useState<'' | '100+' | '50-99' | '<50'>('');
  const [dateRange, setDateRange] = useState<DateRangeValue>(INITIAL_DATE_RANGE);
  const [leadLabelFilter, setLeadLabelFilter] = useState('');
  const [sortBy, setSortBy] = useState<GroupSort>('members_desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  // Bulk selection for groups
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkSaving, setBulkSaving] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const [gList, lList] = await Promise.all([api.zaloListGroups(), api.zaloListLeads()]);
      setGroups(gList);
      setLeads(lList);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải danh sách nhóm & danh bạ.');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useRealtime(['zalo_accounts', 'zalo_inbox'], loadData);

  // Reset to page 1 when filters/tab change
  useEffect(() => {
    setPage(1);
  }, [tab, search, accountFilter, permFilter, memberSizeFilter, dateRange, leadLabelFilter, sortBy, pageSize]);

  const accountNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const g of groups) {
      if (g.account_id) map.set(g.account_id, g.account_name || 'Tài khoản Zalo');
    }
    for (const l of leads) {
      if (l.account_id) map.set(l.account_id, l.account_name || 'Tài khoản Zalo');
    }
    return Array.from(map.entries());
  }, [groups, leads]);

  const groupStats = useMemo(() => {
    const allowed = groups.filter((g) => g.post_permission === 'allowed').length;
    const confirm = groups.filter((g) => g.post_permission === 'confirm').length;
    const readonly = groups.filter((g) => g.post_permission === 'readonly').length;
    const totalMembers = groups.reduce((sum, g) => sum + (g.total_members || 0), 0);
    return { total: groups.length, allowed, confirm, readonly, totalMembers };
  }, [groups]);

  const filteredGroups = useMemo(() => {
    const q = normalizeVi(search);
    const list = groups.filter((g) => {
      if (accountFilter && g.account_id !== accountFilter) return false;
      if (permFilter && g.post_permission !== permFilter) return false;
      if (memberSizeFilter === '100+' && g.total_members < 100) return false;
      if (memberSizeFilter === '50-99' && (g.total_members < 50 || g.total_members >= 100)) return false;
      if (memberSizeFilter === '<50' && g.total_members >= 50) return false;
      if (isDateRangeActive(dateRange) && !matchesDateRange(g.last_posted_at, dateRange)) return false;
      if (
        q &&
        !normalizeVi(g.group_name).includes(q) &&
        !normalizeVi(g.account_name || '').includes(q) &&
        !String(g.group_id).includes(q)
      ) {
        return false;
      }
      return true;
    });
    return [...list].sort((a, b) => {
      if (sortBy === 'members_asc') return (a.total_members || 0) - (b.total_members || 0);
      if (sortBy === 'name_asc') return a.group_name.localeCompare(b.group_name, 'vi');
      return (b.total_members || 0) - (a.total_members || 0);
    });
  }, [groups, search, accountFilter, permFilter, memberSizeFilter, dateRange, sortBy]);

  const filteredLeads = useMemo(() => {
    const q = normalizeVi(search);
    return leads.filter((l) => {
      if (accountFilter && l.account_id !== accountFilter) return false;
      if (leadLabelFilter === '__none__' && l.lead_label) return false;
      if (leadLabelFilter && leadLabelFilter !== '__none__' && l.lead_label !== leadLabelFilter) return false;
      if (
        q &&
        !normalizeVi(l.name).includes(q) &&
        !(l.phone || '').includes(q) &&
        !normalizeVi(l.lead_label || '').includes(q) &&
        !normalizeVi(l.account_name || '').includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [leads, search, accountFilter, leadLabelFilter]);

  const totalItems = tab === 'groups' ? filteredGroups.length : filteredLeads.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(page, totalPages);
  const startIdx = (safePage - 1) * pageSize;
  const endIdx = Math.min(startIdx + pageSize, totalItems);

  const pagedGroups = useMemo(
    () => filteredGroups.slice(startIdx, startIdx + pageSize),
    [filteredGroups, startIdx, pageSize]
  );
  const pagedLeads = useMemo(
    () => filteredLeads.slice(startIdx, startIdx + pageSize),
    [filteredLeads, startIdx, pageSize]
  );

  const handlePermissionChange = async (g: ZaloGroup, next: ZaloGroupPermission) => {
    setGroups((prev) => prev.map((x) => (x.id === g.id ? { ...x, post_permission: next } : x)));
    try {
      await api.zaloUpdateGroup(g.id, next);
      showToast(`Đã cập nhật quyền đăng cho "${g.group_name}".`);
    } catch (err) {
      await loadData();
      showToast(err instanceof Error ? err.message : 'Cập nhật quyền đăng thất bại.');
    }
  };

  const handleBulkPermission = async (next: ZaloGroupPermission) => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setBulkSaving(true);
    try {
      await api.zaloBulkUpdateGroups(ids, next);
      setGroups((prev) => prev.map((x) => (selectedIds.has(x.id) ? { ...x, post_permission: next } : x)));
      setSelectedIds(new Set());
      const label = next === 'allowed' ? 'Cho phép đăng' : next === 'confirm' ? 'Cần xác nhận' : 'Chỉ đọc';
      showToast(`Đã chuyển ${ids.length} nhóm sang "${label}".`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Cập nhật hàng loạt thất bại.');
    } finally {
      setBulkSaving(false);
    }
  };

  const allOnPageSelected =
    pagedGroups.length > 0 && pagedGroups.every((g) => selectedIds.has(g.id));

  const togglePageSelection = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allOnPageSelected) {
        for (const g of pagedGroups) next.delete(g.id);
      } else {
        for (const g of pagedGroups) next.add(g.id);
      }
      return next;
    });
  };

  const toggleRowSelection = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const hasFilters = Boolean(
    search.trim() || accountFilter || permFilter || memberSizeFilter || isDateRangeActive(dateRange) || leadLabelFilter
  );

  return (
    <div className="zg-page m-bleed">
      {/* Page Head */}
      <div className="pagehead">
        <div>
          <div className="eyebrow">KÊNH ZALO</div>
          <h1>Nhóm & Danh bạ</h1>
          <p>Quản lý tập trung nhóm Zalo đã tham gia, phân quyền đăng bài và danh bạ lead đồng bộ.</p>
        </div>
        <div className="row wrap" style={{ gap: 8 }}>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setLoading(true);
              void loadData();
            }}
          >
            <RefreshCw className="icon" />
            Làm mới
          </button>
          <Link to="/zalo/accounts" className="btn primary">
            Đồng bộ từ Zalo
          </Link>
        </div>
      </div>

      <ZaloNavTabs />

      {/* Summary KPI Strip */}
      <section className="zg-kpi-strip" aria-label="Tổng quan nhóm và danh bạ">
        <button
          type="button"
          className={`zg-kpi ${tab === 'groups' && permFilter === '' ? 'active' : ''}`}
          onClick={() => {
            setTab('groups');
            setPermFilter('');
          }}
        >
          <span className="zg-kpi-ico blue">
            <Users style={{ width: 16, height: 16 }} />
          </span>
          <div>
            <div className="tiny muted">Tổng nhóm Zalo</div>
            <div className="zg-kpi-num">{groupStats.total.toLocaleString('vi-VN')}</div>
          </div>
        </button>

        <button
          type="button"
          className={`zg-kpi ${tab === 'groups' && permFilter === 'allowed' ? 'active' : ''}`}
          onClick={() => {
            setTab('groups');
            setPermFilter(permFilter === 'allowed' ? '' : 'allowed');
          }}
        >
          <span className="zg-kpi-ico green">
            <CheckCircle2 style={{ width: 16, height: 16 }} />
          </span>
          <div>
            <div className="tiny muted">Cho phép đăng</div>
            <div className="zg-kpi-num">{groupStats.allowed.toLocaleString('vi-VN')}</div>
          </div>
        </button>

        <button
          type="button"
          className={`zg-kpi ${tab === 'groups' && permFilter === 'confirm' ? 'active' : ''}`}
          onClick={() => {
            setTab('groups');
            setPermFilter(permFilter === 'confirm' ? '' : 'confirm');
          }}
        >
          <span className="zg-kpi-ico amber">
            <ShieldAlert style={{ width: 16, height: 16 }} />
          </span>
          <div>
            <div className="tiny muted">Cần xác nhận</div>
            <div className="zg-kpi-num">{groupStats.confirm.toLocaleString('vi-VN')}</div>
          </div>
        </button>

        <button
          type="button"
          className={`zg-kpi ${tab === 'groups' && permFilter === 'readonly' ? 'active' : ''}`}
          onClick={() => {
            setTab('groups');
            setPermFilter(permFilter === 'readonly' ? '' : 'readonly');
          }}
        >
          <span className="zg-kpi-ico slate">
            <EyeOff style={{ width: 16, height: 16 }} />
          </span>
          <div>
            <div className="tiny muted">Chỉ đọc</div>
            <div className="zg-kpi-num">{groupStats.readonly.toLocaleString('vi-VN')}</div>
          </div>
        </button>

        <button
          type="button"
          className={`zg-kpi ${tab === 'leads' ? 'active' : ''}`}
          onClick={() => setTab('leads')}
        >
          <span className="zg-kpi-ico purple">
            <Contact style={{ width: 16, height: 16 }} />
          </span>
          <div>
            <div className="tiny muted">Danh bạ & Lead</div>
            <div className="zg-kpi-num">{leads.length.toLocaleString('vi-VN')}</div>
          </div>
        </button>
      </section>

      {/* Unified Command & Filter Toolbar */}
      <div className="zg-toolbar">
        <div className="tasks-view-switch" role="tablist" aria-label="Chọn danh sách">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'groups'}
            className={`tasks-view-btn ${tab === 'groups' ? 'active' : ''}`}
            onClick={() => setTab('groups')}
          >
            <Users style={{ width: 14, height: 14 }} />
            Nhóm Zalo ({groups.length.toLocaleString('vi-VN')})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'leads'}
            className={`tasks-view-btn ${tab === 'leads' ? 'active' : ''}`}
            onClick={() => setTab('leads')}
          >
            <Contact style={{ width: 14, height: 14 }} />
            Danh bạ lead ({leads.length.toLocaleString('vi-VN')})
          </button>
        </div>

        <div className="tasks-search-box" style={{ maxWidth: 320 }}>
          <Search className="tasks-search-ico" />
          <input
            type="search"
            placeholder={
              tab === 'groups'
                ? 'Tìm tên nhóm (có/không dấu) hoặc ID...'
                : 'Tìm tên, SĐT hoặc nhãn lead...'
            }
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

        <div className="tasks-filter-selects">
          {accountNames.length > 0 && (
            <select
              className="tasks-select"
              aria-label="Lọc theo tài khoản Zalo"
              value={accountFilter}
              onChange={(e) => setAccountFilter(e.target.value)}
            >
              <option value="">Tất cả tài khoản</option>
              {accountNames.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          )}

          {tab === 'groups' ? (
            <>
              <select
                className="tasks-select"
                aria-label="Lọc theo quyền đăng"
                value={permFilter}
                onChange={(e) => setPermFilter(e.target.value as '' | ZaloGroupPermission)}
              >
                <option value="">Tất cả quyền đăng</option>
                <option value="allowed">Cho phép đăng</option>
                <option value="confirm">Cần xác nhận</option>
                <option value="readonly">Chỉ đọc</option>
              </select>

              <select
                className="tasks-select"
                aria-label="Lọc theo quy mô thành viên"
                value={memberSizeFilter}
                onChange={(e) => setMemberSizeFilter(e.target.value as '' | '100+' | '50-99' | '<50')}
              >
                <option value="">Quy mô nhóm</option>
                <option value="100+">≥ 100 thành viên</option>
                <option value="50-99">50 – 99 thành viên</option>
                <option value="<50">&lt; 50 thành viên</option>
              </select>

              <DateRangeFilter value={dateRange} onChange={setDateRange} label="Lọc theo lần đăng gần nhất" />

              <select
                className="tasks-select"
                aria-label="Sắp xếp nhóm"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as GroupSort)}
              >
                <option value="members_desc">Thành viên: Nhiều → Ít</option>
                <option value="members_asc">Thành viên: Ít → Nhiều</option>
                <option value="name_asc">Tên nhóm: A → Z</option>
              </select>
            </>
          ) : (
            <select
              className="tasks-select"
              aria-label="Lọc theo nhãn lead"
              value={leadLabelFilter}
              onChange={(e) => setLeadLabelFilter(e.target.value)}
            >
              <option value="">Tất cả nhãn lead</option>
              <option value="Hot">Hot</option>
              <option value="Warm">Warm</option>
              <option value="Cool">Cool</option>
              <option value="__none__">Chưa gắn nhãn</option>
            </select>
          )}

          {hasFilters && (
            <button
              type="button"
              className="btn ghost sm"
              onClick={() => {
                setSearch('');
                setAccountFilter('');
                setPermFilter('');
                setMemberSizeFilter('');
                setDateRange(INITIAL_DATE_RANGE);
                setLeadLabelFilter('');
              }}
            >
              <X style={{ width: 13, height: 13 }} />
              Đặt lại
            </button>
          )}
        </div>
      </div>

      {/* Bulk Action Bar when groups selected */}
      {tab === 'groups' && selectedIds.size > 0 && (
        <div className="zg-bulk-bar">
          <div className="row" style={{ gap: 10 }}>
            <strong className="small">Đã chọn {selectedIds.size} nhóm</strong>
            {selectedIds.size < filteredGroups.length && (
              <button
                type="button"
                className="link-btn"
                style={{ fontSize: 12 }}
                onClick={() => setSelectedIds(new Set(filteredGroups.map((g) => g.id)))}
              >
                Chọn tất cả {filteredGroups.length} nhóm khớp lọc
              </button>
            )}
          </div>
          <div className="row wrap" style={{ gap: 6 }}>
            <button
              type="button"
              className="btn sm"
              disabled={bulkSaving}
              onClick={() => void handleBulkPermission('allowed')}
            >
              Cho phép đăng
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={bulkSaving}
              onClick={() => void handleBulkPermission('confirm')}
            >
              Cần xác nhận
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={bulkSaving}
              onClick={() => void handleBulkPermission('readonly')}
            >
              Đặt Chỉ đọc
            </button>
            <button
              type="button"
              className="btn ghost sm"
              onClick={() => setSelectedIds(new Set())}
            >
              Bỏ chọn
            </button>
          </div>
        </div>
      )}

      {/* MAIN DATA CARD WITH PAGINATION */}
      <section className="card zg-table-card">
        <div className="zg-table-head">
          <div>
            <h2 style={{ fontSize: 15 }}>
              {tab === 'groups'
                ? `Nhóm đã tham gia (${filteredGroups.length.toLocaleString('vi-VN')})`
                : `Danh bạ lead & bạn bè (${filteredLeads.length.toLocaleString('vi-VN')})`}
            </h2>
            {tab === 'groups' && (
              <span className="tiny muted">
                Tổng quy mô tiếp cận: <b>{groupStats.totalMembers.toLocaleString('vi-VN')}</b> thành viên
              </span>
            )}
          </div>
          <div className="row" style={{ gap: 8 }}>
            <span className="tiny muted">Hiển thị</span>
            <select
              className="tasks-select"
              style={{ minHeight: 30, padding: '2px 8px' }}
              aria-label="Số dòng mỗi trang"
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value))}
            >
              <option value={25}>25 / trang</option>
              <option value={50}>50 / trang</option>
              <option value={100}>100 / trang</option>
            </select>
          </div>
        </div>

        {loading ? (
          <div className="empty" style={{ padding: 40 }}>
            Đang tải dữ liệu nhóm và danh bạ Zalo...
          </div>
        ) : totalItems === 0 ? (
          <div className="empty" style={{ padding: 40 }}>
            {tab === 'groups'
              ? 'Không tìm thấy nhóm Zalo nào khớp điều kiện lọc.'
              : 'Không tìm thấy liên hệ / lead nào khớp điều kiện lọc.'}
          </div>
        ) : tab === 'groups' ? (
          <div className="tablewrap">
            <table className="zg-table">
              <thead>
                <tr>
                  <th style={{ width: 42, textAlign: 'center' }}>
                    <input
                      type="checkbox"
                      aria-label="Chọn tất cả nhóm trong trang"
                      checked={allOnPageSelected}
                      onChange={togglePageSelection}
                    />
                  </th>
                  <th>Tên nhóm</th>
                  <th style={{ width: 150 }}>Tài khoản</th>
                  <th style={{ width: 120, textAlign: 'right' }}>Thành viên</th>
                  <th style={{ width: 145 }}>Lần đăng gần nhất</th>
                  <th style={{ width: 175 }}>Quyền đăng</th>
                </tr>
              </thead>
              <tbody>
                {pagedGroups.map((g) => (
                  <tr key={g.id} className={selectedIds.has(g.id) ? 'zg-row-selected' : ''}>
                    <td style={{ textAlign: 'center' }}>
                      <input
                        type="checkbox"
                        aria-label={`Chọn nhóm ${g.group_name}`}
                        checked={selectedIds.has(g.id)}
                        onChange={() => toggleRowSelection(g.id)}
                      />
                    </td>
                    <td className="zg-name-cell">
                      <div className="row" style={{ gap: 10 }}>
                        <EntityAvatar src={g.avatar} name={g.group_name} tone="orange" />
                        <div style={{ minWidth: 0 }}>
                          <div className="zg-entity-name">{g.group_name}</div>
                          <div className="tiny muted zg-mono-id">ID {g.group_id}</div>
                        </div>
                      </div>
                    </td>
                    <td>
                      <span className="zg-acc-pill">{g.account_name}</span>
                    </td>
                    <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                      <strong style={{ color: 'var(--ink)' }}>
                        {g.total_members.toLocaleString('vi-VN')}
                      </strong>
                    </td>
                    <td className="tiny muted">
                      {g.last_posted_at ? formatDateVi(g.last_posted_at) : 'Chưa đăng'}
                    </td>
                    <td>
                      <select
                        className={`zg-perm-select perm-${g.post_permission}`}
                        aria-label={`Quyền đăng ${g.group_name}`}
                        value={g.post_permission}
                        onChange={(e) =>
                          handlePermissionChange(g, e.target.value as ZaloGroupPermission)
                        }
                      >
                        <option value="allowed">Cho phép đăng</option>
                        <option value="confirm">Cần xác nhận</option>
                        <option value="readonly">Chỉ đọc</option>
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="tablewrap">
            <table className="zg-table">
              <thead>
                <tr>
                  <th>Tên lead / bạn bè</th>
                  <th style={{ width: 140 }}>Số điện thoại</th>
                  <th style={{ width: 155 }}>Tài khoản</th>
                  <th style={{ width: 135 }}>Nhãn lead</th>
                  <th style={{ width: 170 }}>Căn cứ liên hệ</th>
                </tr>
              </thead>
              <tbody>
                {pagedLeads.map((l) => (
                  <tr key={`${l.source}-${l.id}`}>
                    <td className="zg-name-cell">
                      <div className="row" style={{ gap: 10 }}>
                        <EntityAvatar src={l.avatar} name={l.name} />
                        <div style={{ minWidth: 0 }}>
                          <div className="zg-entity-name">{l.name}</div>
                          <div className="tiny muted zg-mono-id">UID {l.uid}</div>
                        </div>
                      </div>
                    </td>
                    <td style={{ fontVariantNumeric: 'tabular-nums' }}>{l.phone}</td>
                    <td>
                      <span className="zg-acc-pill">{l.account_name}</span>
                    </td>
                    <td>
                      {l.lead_label ? (
                        <span
                          className={`badge ${
                            l.lead_label === 'Hot' || l.lead_label === 'Đã hẹn'
                              ? 'red'
                              : l.lead_label === 'Warm'
                              ? 'orange'
                              : l.lead_label === 'Cool' || l.lead_label === 'Quan tâm'
                              ? 'blue'
                              : ''
                          }`}
                        >
                          {l.lead_label}
                        </span>
                      ) : (
                        <span className="tiny muted">—</span>
                      )}
                    </td>
                    <td className="small muted">{l.contact_basis}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Clean Pagination Footer */}
        {totalItems > 0 && (
          <footer className="zg-pagination">
            <span className="tiny muted">
              Hiển thị <b>{startIdx + 1}</b>–<b>{endIdx}</b> trên{' '}
              <b>{totalItems.toLocaleString('vi-VN')}</b> {tab === 'groups' ? 'nhóm' : 'liên hệ'}
            </span>

            <div className="zg-page-btns">
              <button
                type="button"
                className="zg-page-btn"
                disabled={safePage <= 1}
                aria-label="Trang trước"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                <ChevronLeft style={{ width: 15, height: 15 }} />
              </button>

              {getPageNumbers(safePage, totalPages).map((item, idx) =>
                item === 'ellipsis' ? (
                  <span key={`e-${idx}`} className="zg-page-dots">
                    …
                  </span>
                ) : (
                  <button
                    key={item}
                    type="button"
                    className={`zg-page-btn ${safePage === item ? 'active' : ''}`}
                    onClick={() => setPage(item)}
                  >
                    {item}
                  </button>
                )
              )}

              <button
                type="button"
                className="zg-page-btn"
                disabled={safePage >= totalPages}
                aria-label="Trang sau"
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                <ChevronRight style={{ width: 15, height: 15 }} />
              </button>
            </div>
          </footer>
        )}
      </section>

      <div className="zalo-note info">
        <Info className="icon" />
        <span>
          Chỉ hiển thị nhóm và danh bạ mà tài khoản Zalo đã kết nối có quyền truy cập; các nhóm đánh
          dấu <b>Chỉ đọc</b> sẽ tự động bị loại khỏi chiến dịch đăng nhóm.
        </span>
      </div>
    </div>
  );
}
