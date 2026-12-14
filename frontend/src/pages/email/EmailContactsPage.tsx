import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Mail, Plus, Search, Trash2, Upload, X } from 'lucide-react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import {
  DateRangeFilter,
  INITIAL_DATE_RANGE,
  isDateRangeActive,
  matchesDateRange,
  type DateRangeValue,
} from '@/components/DateRangeFilter';
import { formatDateVi, normalizeVi } from '@/lib/utils';
import type { EmailContact } from '@/types';
import { EmailNav } from './EmailNav';

export function EmailContactsPage() {
  const { showToast } = useToast();
  const [contacts, setContacts] = useState<EmailContact[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'' | 'active' | 'unsub'>('');
  const [dateRange, setDateRange] = useState<DateRangeValue>(INITIAL_DATE_RANGE);

  const [importOpen, setImportOpen] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [bulkTag, setBulkTag] = useState('Khách hàng');
  const [importing, setImporting] = useState(false);
  const [syncingDir, setSyncingDir] = useState(false);

  const handleSyncDirectory = async () => {
    setSyncingDir(true);
    try {
      const res = await api.emailSyncDirectory();
      await loadData();
      showToast(
        `Đã đồng bộ ${res.synced_emails} email từ Danh bạ Đối Tác (${res.by_industry.length} ngành · ${res.by_province.length} tỉnh/thành).`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Đồng bộ từ Danh bạ Đối Tác thất bại.');
    } finally {
      setSyncingDir(false);
    }
  };

  const loadData = useCallback(async () => {
    try {
      const list = await api.emailListContacts();
      setContacts(list);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải danh bạ Email.');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useRealtime(['email_contacts'], loadData);

  const handleBulkImport = async (e: React.FormEvent) => {
    e.preventDefault();
    const lines = bulkText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const items = lines
      .map((line) => {
        const parts = line.split(/[,;\t|]/).map((p) => p.trim());
        const email = parts.find((p) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p)) || '';
        const other = parts.filter((p) => p !== email);
        return {
          email,
          full_name: other[0] || '',
          company_name: other[1] || '',
          phone: other[2] || '',
          tags: bulkTag ? [bulkTag.trim()] : [],
          source: 'import',
        };
      })
      .filter((x) => Boolean(x.email));

    if (items.length === 0) {
      showToast('Không tìm thấy địa chỉ email hợp lệ nào.');
      return;
    }

    setImporting(true);
    try {
      const res = await api.emailImportContacts(items);
      setImportOpen(false);
      setBulkText('');
      await loadData();
      showToast(`Đã nhập thành công ${res.imported} liên hệ Email.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Nhập danh bạ thất bại.');
    } finally {
      setImporting(false);
    }
  };

  const handleToggleUnsub = async (c: EmailContact) => {
    try {
      await api.emailUpdateContact(c.id, { is_unsubscribed: !c.is_unsubscribed });
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Cập nhật thất bại.');
    }
  };

  const handleDelete = async (c: EmailContact) => {
    try {
      await api.emailDeleteContact(c.id);
      await loadData();
      showToast(`Đã xóa liên hệ ${c.email}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Xóa thất bại.');
    }
  };

  const hasFilters = Boolean(query.trim() || statusFilter || isDateRangeActive(dateRange));

  const filtered = useMemo(() => {
    const q = normalizeVi(query);
    return contacts.filter((c) => {
      if (statusFilter === 'active' && c.is_unsubscribed) return false;
      if (statusFilter === 'unsub' && !c.is_unsubscribed) return false;
      if (
        q &&
        !normalizeVi(c.email).includes(q) &&
        !normalizeVi(c.full_name).includes(q) &&
        !normalizeVi(c.company_name).includes(q) &&
        !(c.tags || []).some((t) => normalizeVi(t).includes(q))
      ) {
        return false;
      }
      if (!matchesDateRange(c.created_at, dateRange)) return false;
      return true;
    });
  }, [contacts, query, statusFilter, dateRange]);

  return (
    <div className="zo-page m-bleed">
      <header className="zo-head">
        <div>
          <h1>Danh bạ & Nhóm nhận Email</h1>
          <p className="muted small" style={{ marginTop: 4 }}>
            Quản lý danh sách người nhận, phân nhóm nhãn và danh sách từ chối nhận (Unsubscribe).
          </p>
        </div>

        <div className="row wrap" style={{ gap: 8 }}>
          <button
            type="button"
            className="btn"
            disabled={syncingDir}
            onClick={() => void handleSyncDirectory()}
            title="Tự động lấy toàn bộ email sạch từ Danh bạ Đối Tác và phân loại theo Ngành nghề + Tỉnh/Miền"
          >
            <Mail className="icon" />
            {syncingDir ? 'Đang đồng bộ...' : 'Đồng bộ từ Danh bạ Đối Tác'}
          </button>
          <button type="button" className="btn primary" onClick={() => setImportOpen(true)}>
            <Upload className="icon" />
            Nhập danh sách Email
          </button>
        </div>
      </header>

      <EmailNav />

      <div className="tasks-toolbar">
        <div className="tasks-search-box">
          <Search className="tasks-search-ico" />
          <input
            type="search"
            placeholder="Tìm email, họ tên, công ty..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button type="button" className="tasks-clear-x" onClick={() => setQuery('')}>
              <X style={{ width: 13, height: 13 }} />
            </button>
          )}
        </div>

        <div className="tasks-filter-selects">
          <select
            className="tasks-select"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as '' | 'active' | 'unsub')}
          >
            <option value="">Tất cả ({contacts.length})</option>
            <option value="active">Đang nhận tin</option>
            <option value="unsub">Đã hủy nhận (Unsubscribe)</option>
          </select>

          <DateRangeFilter value={dateRange} onChange={setDateRange} label="Lọc ngày thêm danh bạ" />

          {hasFilters && (
            <button
              type="button"
              className="btn ghost sm"
              onClick={() => {
                setQuery('');
                setStatusFilter('');
                setDateRange(INITIAL_DATE_RANGE);
              }}
            >
              <X style={{ width: 13, height: 13 }} />
              Đặt lại
            </button>
          )}
        </div>
      </div>

      <section className="zo-panel">
        {loading ? (
          <div className="agp-empty">Đang tải danh bạ Email...</div>
        ) : filtered.length === 0 ? (
          <div className="agp-empty">Chưa có liên hệ Email nào khớp bộ lọc.</div>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Liên hệ</th>
                  <th>Công ty / SĐT</th>
                  <th>Nhãn</th>
                  <th>Trạng thái nhận</th>
                  <th>Ngày thêm</th>
                  <th style={{ width: 64 }} />
                </tr>
              </thead>
              <tbody>
                {filtered.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <strong className="small">{c.full_name || c.email}</strong>
                      <div className="tiny muted">{c.email}</div>
                    </td>
                    <td className="tiny muted">
                      {c.company_name || '—'} {c.phone ? `· ${c.phone}` : ''}
                    </td>
                    <td>
                      <div className="pp-member-skills">
                        {(c.tags || []).map((t) => (
                          <span key={t} className="pp-skill-chip">
                            {t}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td>
                      <button
                        type="button"
                        className={`badge ${c.is_unsubscribed ? 'red' : 'green'}`}
                        style={{ border: 0, cursor: 'pointer' }}
                        onClick={() => handleToggleUnsub(c)}
                        title="Bấm để đổi trạng thái nhận email"
                      >
                        {c.is_unsubscribed ? 'Đã hủy nhận' : 'Sẵn sàng gửi'}
                      </button>
                    </td>
                    <td className="tiny muted">{formatDateVi(c.created_at)}</td>
                    <td>
                      <button
                        type="button"
                        className="org3d-room-act"
                        title="Xóa liên hệ"
                        onClick={() => handleDelete(c)}
                      >
                        <Trash2 style={{ width: 14, height: 14 }} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <Dialog open={importOpen} onOpenChange={setImportOpen}>
        <DialogContent
          className="v2-modal-lg"
          title="Nhập danh sách Email hàng loạt"
          description="Dán danh sách Email (mỗi dòng 1 địa chỉ, có thể kèm Họ tên, Công ty cách bằng dấu phẩy)."
        >
          <form className="task-modal-form" onSubmit={handleBulkImport}>
            <div className="task-modal-fields">
              <label className="tm-field">
                <span className="tm-label">Nhãn phân nhóm (Tag)</span>
                <input
                  className="field"
                  value={bulkTag}
                  onChange={(e) => setBulkTag(e.target.value)}
                  placeholder="VD: Tài xế miền Bắc"
                />
              </label>

              <label className="tm-field">
                <span className="tm-label">Danh sách Email *</span>
                <textarea
                  className="field"
                  rows={7}
                  required
                  placeholder={
                    'nguyenvana@gmail.com, Nguyễn Văn A, Công ty ABC\ntranthib@gmail.com, Trần Thị B'
                  }
                  value={bulkText}
                  onChange={(e) => setBulkText(e.target.value)}
                />
              </label>
            </div>

            <div className="v2-modal-foot">
              <span className="tiny muted">Các email trùng sẽ được tự động gộp và cập nhật.</span>
              <div className="row" style={{ gap: 8 }}>
                <button type="button" className="btn" onClick={() => setImportOpen(false)}>
                  Hủy
                </button>
                <button type="submit" className="btn primary" disabled={importing}>
                  <Plus style={{ width: 15, height: 15 }} />
                  {importing ? 'Đang nhập...' : 'Nhập danh bạ'}
                </button>
              </div>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
