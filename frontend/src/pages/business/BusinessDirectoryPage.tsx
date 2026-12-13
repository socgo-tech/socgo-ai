import React, { useCallback, useEffect, useState } from 'react';
import {
  Building2,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Globe,
  HeartHandshake,
  Layers,
  Loader2,
  Mail,
  MapPin,
  Pencil,
  Phone,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/context/ToastContext';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import type { BusinessRecord } from '@/types';

type QuickFilter = '' | 'has_website' | 'has_phone' | 'has_email' | 'enriched' | 'pending' | 'imported' | 'not_imported';

function formatHost(url: string): string {
  try {
    const full = /^https?:\/\//i.test(url) ? url : `https://${url}`;
    return new URL(full).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function safeHref(url: string): string {
  const s = (url || '').trim();
  if (!s) return '';
  return /^https?:\/\//i.test(s) ? s : `https://${s}`;
}

function exportBusinessesCsv(rows: BusinessRecord[]) {
  const headers = [
    'Tên đối tác / Đơn vị',
    'Hotline / SĐT',
    'Email',
    'Website',
    'Địa chỉ',
    'Tỉnh / Thành',
    'Facebook',
    'Zalo',
    'Instagram',
    'TikTok',
    'Trạng thái cập nhật',
    'Đã nhập CRM',
  ];
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [
    headers.map(esc).join(','),
    ...rows.map((r) =>
      [
        r.business_name,
        r.phone,
        r.email,
        r.website,
        r.address,
        r.province,
        r.facebook_url,
        r.zalo_url,
        r.instagram_url,
        r.tiktok_url,
        r.enrich_status,
        r.is_imported_to_crm ? 'Có' : 'Chưa',
      ]
        .map(esc)
        .join(',')
    ),
  ];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `danh-ba-doi-tac-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const EMPTY_FORM = {
  business_name: '',
  province: '',
  address: '',
  phone: '',
  email: '',
  website: '',
  facebook_url: '',
  zalo_url: '',
  instagram_url: '',
  tiktok_url: '',
  industry: '',
};

export function BusinessDirectoryPage() {
  const { showToast } = useToast();
  const [items, setItems] = useState<BusinessRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [stats, setStats] = useState({ total: 0, withWebsite: 0, withPhone: 0, withEmail: 0, imported: 0 });
  const [provinces, setProvinces] = useState<[string, number][]>([]);
  const [loading, setLoading] = useState(true);

  // Filters & Pagination (server-side for 1.37M+ records)
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [provinceFilter, setProvinceFilter] = useState('');
  const [quickFilter, setQuickFilter] = useState<QuickFilter>('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  // Selection & Enrich visual states
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [scanningIds, setScanningIds] = useState<Set<string>>(new Set());
  const [rowFlash, setRowFlash] = useState<Record<string, 'enriched' | 'no_data' | 'error'>>({});
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number } | null>(null);

  // Create / Edit Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);

  // Deduplicate Modal (Giai đoạn 1)
  const [dedupOpen, setDedupOpen] = useState(false);
  const [dedupLoading, setDedupLoading] = useState(false);
  const [dedupRunning, setDedupRunning] = useState(false);
  const [dedupStage, setDedupStage] = useState('');
  const [dedupPreview, setDedupPreview] = useState<{
    total_records: number;
    by_layer: { place_id: number; name_province_phone: number; name_domain: number };
    estimated_removable: number;
  } | null>(null);
  const [dedupResult, setDedupResult] = useState<{
    before_total: number;
    after_total: number;
    removed_total: number;
    by_layer: { place_id: number; name_province_phone: number; name_domain: number };
    duration_ms: number;
  } | null>(null);

  // Batch Website Enricher (ưu tiên dữ liệu mới thêm gần nhất — 10s/web)
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchProvince, setBatchProvince] = useState('');
  const [batchScope, setBatchScope] = useState<'all_pending' | 'newest_only'>('all_pending');
  const [batchScopeTouched, setBatchScopeTouched] = useState(false);
  const [batchConcurrency, setBatchConcurrency] = useState(16);
  const [batchStatus, setBatchStatus] = useState<Awaited<ReturnType<typeof api.businessBatchEnrichStatus>> | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);

  const loadBatchStatus = useCallback(async (prov?: string) => {
    try {
      const st = await api.businessBatchEnrichStatus(prov);
      setBatchStatus(st);
      return st;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    void loadBatchStatus();
  }, [loadBatchStatus]);

  // Nếu có dữ liệu mới thêm sau lần quét gần nhất -> tự ưu tiên chọn chế độ "Chỉ quét dữ liệu mới thêm"
  useEffect(() => {
    if (batchScopeTouched || !batchStatus || batchStatus.running) return;
    if (batchStatus.overview.last_enriched_at && batchStatus.overview.newest_pending > 0) {
      setBatchScope('newest_only');
    } else {
      setBatchScope('all_pending');
    }
  }, [batchStatus, batchScopeTouched]);

  useEffect(() => {
    if (!batchStatus?.running && !batchOpen) return;
    const ms = batchStatus?.running ? 3000 : 8000;
    const id = window.setInterval(() => {
      void loadBatchStatus(batchOpen && !batchStatus?.running ? batchProvince : undefined);
    }, ms);
    return () => window.clearInterval(id);
  }, [batchStatus?.running, batchOpen, batchProvince, loadBatchStatus]);

  const handleStartBatchEnrich = async () => {
    setBatchBusy(true);
    try {
      const st = await api.businessBatchEnrichStart({
        province: batchProvince,
        scope: batchScope,
        concurrency: batchConcurrency,
        timeout_ms: 10_000,
      });
      setBatchStatus(st);
      showToast(
        batchScope === 'newest_only'
          ? 'Đã bật Quét Website cho dữ liệu mới thêm gần nhất (10 giây/web).'
          : 'Đã bật Quét Website hàng loạt — ưu tiên dữ liệu mới nhất trước (10 giây/web).'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không bật được quét hàng loạt.');
    } finally {
      setBatchBusy(false);
    }
  };

  const handleStopBatchEnrich = async () => {
    setBatchBusy(true);
    try {
      const st = await api.businessBatchEnrichStop();
      setBatchStatus(st);
      showToast('Đang tạm dừng quét hàng loạt — dữ liệu đã quét được lưu an toàn.');
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không dừng được.');
    } finally {
      setBatchBusy(false);
    }
  };

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 320);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, provinceFilter, quickFilter, pageSize]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.businessList({
        page,
        pageSize,
        search: debouncedSearch,
        province: provinceFilter,
        filter: quickFilter,
      });
      setItems(res.items);
      setTotal(res.total);
      setStats(res.stats);
      setProvinces(res.provinces);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không tải được danh bạ đối tác.');
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, debouncedSearch, provinceFilter, quickFilter, showToast]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, totalPages);
  const startIdx = (safePage - 1) * pageSize;
  const endIdx = Math.min(startIdx + items.length, total);
  const paged = items;
  const filtered = items;

  const allOnPageSelected = paged.length > 0 && paged.every((r) => selectedIds.has(r.id));

  const togglePageSelection = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allOnPageSelected) {
        for (const r of paged) next.delete(r.id);
      } else {
        for (const r of paged) next.add(r.id);
      }
      return next;
    });
  };

  const toggleRow = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleEnrichOne = async (row: BusinessRecord) => {
    if (!row.website?.trim()) {
      showToast(`"${row.business_name}" chưa có Website để quét.`);
      return;
    }
    setScanningIds((prev) => new Set(prev).add(row.id));
    try {
      const res = await api.businessEnrich(row.id);
      setItems((prev) => prev.map((x) => (x.id === row.id ? res.record : x)));
      const flashKey =
        res.record.enrich_status === 'enriched'
          ? 'enriched'
          : res.record.enrich_status === 'error'
            ? 'error'
            : 'no_data';
      setRowFlash((prev) => ({ ...prev, [row.id]: flashKey }));
      setTimeout(() => {
        setRowFlash((prev) => {
          const copy = { ...prev };
          delete copy[row.id];
          return copy;
        });
      }, 3500);
      showToast(
        res.found_any
          ? `Đã quét xong "${row.business_name}" (${res.pages_scanned} trang) và cập nhật liên hệ!`
          : res.record.enrich_note || `Đã quét "${row.business_name}" nhưng chưa tìm thêm liên hệ mới.`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Quét Website thất bại.');
    } finally {
      setScanningIds((prev) => {
        const next = new Set(prev);
        next.delete(row.id);
        return next;
      });
    }
  };

  const handleBulkEnrich = async () => {
    const targets = items.filter((r) => selectedIds.has(r.id) && r.website?.trim());
    if (targets.length === 0) {
      showToast('Các doanh nghiệp đã chọn chưa có Website để quét.');
      return;
    }
    const capped = targets.slice(0, 25);
    setBulkBusy(true);
    setBulkProgress({ done: 0, total: capped.length });
    let enrichedCount = 0;

    try {
      for (let i = 0; i < capped.length; i += 2) {
        const batch = capped.slice(i, i + 2);
        batch.forEach((b) => setScanningIds((prev) => new Set(prev).add(b.id)));
        await Promise.all(
          batch.map(async (b) => {
            try {
              const res = await api.businessEnrich(b.id);
              if (res.found_any) enrichedCount++;
              setItems((prev) => prev.map((x) => (x.id === b.id ? res.record : x)));
              const flashKey =
                res.record.enrich_status === 'enriched'
                  ? 'enriched'
                  : res.record.enrich_status === 'error'
                    ? 'error'
                    : 'no_data';
              setRowFlash((prev) => ({ ...prev, [b.id]: flashKey }));
            } catch {
              setRowFlash((prev) => ({ ...prev, [b.id]: 'error' }));
            } finally {
              setScanningIds((prev) => {
                const next = new Set(prev);
                next.delete(b.id);
                return next;
              });
              setBulkProgress((prev) => (prev ? { ...prev, done: prev.done + 1 } : null));
            }
          })
        );
      }
      showToast(
        `Hoàn tất quét Website ${capped.length} doanh nghiệp — trích xuất thêm dữ liệu cho ${enrichedCount} đơn vị.`
      );
    } finally {
      setBulkBusy(false);
      setTimeout(() => setBulkProgress(null), 1500);
    }
  };

  const handleImportOne = async (row: BusinessRecord) => {
    if (row.is_imported_to_crm) return;
    try {
      const res = await api.businessImportCrm(row.id);
      setItems((prev) => prev.map((x) => (x.id === row.id ? res.record : x)));
      showToast(`Đã nhập "${row.business_name}" vào Khách hàng CRM!`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Nhập CRM thất bại.');
    }
  };

  const handleBulkImportCrm = async () => {
    const ids = Array.from(selectedIds).filter((id) => {
      const found = items.find((x) => x.id === id);
      return found && !found.is_imported_to_crm;
    });
    if (ids.length === 0) {
      showToast('Các doanh nghiệp đã chọn đều đã có trong CRM.');
      return;
    }
    setBulkBusy(true);
    try {
      const res = await api.businessBulkImportCrm(ids);
      const updatedMap = new Map(res.records.map((r) => [r.id, r]));
      setItems((prev) => prev.map((x) => updatedMap.get(x.id) || x));
      setSelectedIds(new Set());
      showToast(`Đã nhập ${res.imported} doanh nghiệp vào Khách hàng CRM!`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Nhập CRM hàng loạt thất bại.');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleDeleteOne = async (row: BusinessRecord) => {
    if (!window.confirm(`Xóa doanh nghiệp "${row.business_name}"?`)) return;
    try {
      await api.businessDelete(row.id);
      setItems((prev) => prev.filter((x) => x.id !== row.id));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(row.id);
        return next;
      });
      showToast(`Đã xóa "${row.business_name}".`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Xóa thất bại.');
    }
  };

  const handleBulkDelete = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    if (!window.confirm(`Xóa ${ids.length} doanh nghiệp đã chọn?`)) return;
    setBulkBusy(true);
    try {
      await api.businessBulkDelete(ids);
      setItems((prev) => prev.filter((x) => !selectedIds.has(x.id)));
      setSelectedIds(new Set());
      showToast(`Đã xóa ${ids.length} doanh nghiệp.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Xóa hàng loạt thất bại.');
    } finally {
      setBulkBusy(false);
    }
  };

  const openCreateModal = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setModalOpen(true);
  };

  const openDedupModal = async () => {
    setDedupOpen(true);
    setDedupResult(null);
    setDedupPreview(null);
    setDedupLoading(true);
    try {
      const pv = await api.businessDeduplicatePreview();
      setDedupPreview(pv);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không kiểm tra được dữ liệu trùng.');
    } finally {
      setDedupLoading(false);
    }
  };

  const handleRunDedup = async () => {
    setDedupRunning(true);
    setDedupStage('Đang khởi động tiến trình gộp trùng trên PostgreSQL...');
    try {
      await api.businessDeduplicateRun();
      while (true) {
        await new Promise((r) => setTimeout(r, 2000));
        const st = await api.businessDeduplicateStatus();
        setDedupStage(st.stage || 'Đang xử lý...');
        if (!st.running) {
          if (st.error) throw new Error(st.error);
          if (st.result) {
            setDedupResult(st.result);
            showToast(
              `Đã gộp sạch ${st.result.removed_total.toLocaleString('vi-VN')} bản ghi trùng trong ${(st.result.duration_ms / 1000).toFixed(1)}s!`
            );
            await loadData();
          }
          break;
        }
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gộp dữ liệu trùng thất bại.');
    } finally {
      setDedupRunning(false);
    }
  };

  const openEditModal = (row: BusinessRecord) => {
    setEditingId(row.id);
    setForm({
      business_name: row.business_name || '',
      province: row.province || '',
      address: row.address || '',
      phone: row.phone || '',
      email: row.email || '',
      website: row.website || '',
      facebook_url: row.facebook_url || '',
      zalo_url: row.zalo_url || '',
      instagram_url: row.instagram_url || '',
      tiktok_url: row.tiktok_url || '',
      industry: row.industry || '',
    });
    setModalOpen(true);
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.business_name.trim()) {
      showToast('Vui lòng nhập tên doanh nghiệp.');
      return;
    }
    setSaving(true);
    try {
      if (editingId) {
        const updated = await api.businessUpdate(editingId, form);
        setItems((prev) => prev.map((x) => (x.id === editingId ? updated : x)));
        showToast('Đã cập nhật thông tin doanh nghiệp.');
      } else {
        const created = await api.businessCreate(form);
        setItems((prev) => [created, ...prev]);
        showToast('Đã thêm doanh nghiệp mới.');
      }
      setModalOpen(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Lưu thất bại.');
    } finally {
      setSaving(false);
    }
  };

  const hasFilters = Boolean(search.trim() || provinceFilter || quickFilter);

  const renderStatusBadges = (row: BusinessRecord, isScanning: boolean) => (
    <div className="row wrap" style={{ gap: 4 }}>
      {isScanning ? (
        <span className="badge blue">Đang quét...</span>
      ) : row.enrich_status === 'enriched' ? (
        <span className="badge green" title={row.enrich_note}>
          Đã Enrich
        </span>
      ) : row.enrich_status === 'no_data' ? (
        <span className="badge amber" title={row.enrich_note}>
          Ít dữ liệu
        </span>
      ) : row.enrich_status === 'error' ? (
        <span className="badge red" title={row.enrich_note}>
          Lỗi web
        </span>
      ) : (
        <span className="badge neutral">Chờ quét</span>
      )}
      {row.is_imported_to_crm && (
        <span className="badge green" title="Đã lưu vào Khách hàng CRM">
          CRM
        </span>
      )}
    </div>
  );

  const renderSocialLinks = (row: BusinessRecord) => {
    const hasAny = row.facebook_url || row.zalo_url || row.instagram_url || row.tiktok_url || row.google_maps_url;
    if (!hasAny) return <span className="tiny muted">—</span>;
    return (
      <div className="bd-socials">
        {row.facebook_url && (
          <a href={safeHref(row.facebook_url)} target="_blank" rel="noreferrer" className="bd-soc fb" title="Facebook">
            FB
          </a>
        )}
        {row.zalo_url && (
          <a href={safeHref(row.zalo_url)} target="_blank" rel="noreferrer" className="bd-soc zalo" title="Zalo">
            ZL
          </a>
        )}
        {row.instagram_url && (
          <a href={safeHref(row.instagram_url)} target="_blank" rel="noreferrer" className="bd-soc ig" title="Instagram">
            IG
          </a>
        )}
        {row.tiktok_url && (
          <a href={safeHref(row.tiktok_url)} target="_blank" rel="noreferrer" className="bd-soc tt" title="TikTok">
            TT
          </a>
        )}
        {row.google_maps_url && (
          <a href={safeHref(row.google_maps_url)} target="_blank" rel="noreferrer" className="bd-soc map" title="Google Maps">
            Map
          </a>
        )}
      </div>
    );
  };

  return (
    <div className="bd-page m-bleed">
      {/* Page Head */}
      <div className="pagehead bd-pagehead">
        <div>
          <div className="eyebrow">KHÁCH HÀNG &amp; KÊNH</div>
          <h1>Danh bạ Đối Tác</h1>
          <p>Quản lý danh bạ đối tác B2B, tự động cập nhật thông tin liên hệ công khai từ Website và đồng bộ sang CRM.</p>
        </div>
        <div className="bd-head-actions">
          <button type="button" className="btn" onClick={() => void openDedupModal()}>
            <Layers className="icon" />
            <span>Gộp trùng</span>
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => exportBusinessesCsv(filtered)}
            disabled={filtered.length === 0}
          >
            <Download className="icon" />
            <span>Xuất Excel</span>
          </button>
          <button type="button" className="btn primary" onClick={openCreateModal}>
            <Plus className="icon" />
            <span className="bd-add-full">Thêm đối tác</span>
            <span className="bd-add-short">Thêm</span>
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <section className="bd-kpi-strip" aria-label="Tổng quan danh bạ đối tác">
        <button
          type="button"
          className={`zg-kpi bd-kpi-card ${quickFilter === '' ? 'active' : ''}`}
          onClick={() => setQuickFilter('')}
        >
          <span className="zg-kpi-ico blue">
            <Building2 style={{ width: 16, height: 16 }} />
          </span>
          <div className="bd-kpi-body">
            <div className="tiny muted truncate">Tổng đối tác</div>
            <div className="zg-kpi-num">{stats.total.toLocaleString('vi-VN')}</div>
          </div>
        </button>

        <button
          type="button"
          className={`zg-kpi bd-kpi-card ${quickFilter === 'has_website' ? 'active' : ''}`}
          onClick={() => setQuickFilter(quickFilter === 'has_website' ? '' : 'has_website')}
        >
          <span className="zg-kpi-ico purple">
            <Globe style={{ width: 16, height: 16 }} />
          </span>
          <div className="bd-kpi-body">
            <div className="tiny muted truncate">Có Website</div>
            <div className="zg-kpi-num">{stats.withWebsite.toLocaleString('vi-VN')}</div>
          </div>
        </button>

        <button
          type="button"
          className={`zg-kpi bd-kpi-card ${quickFilter === 'has_phone' ? 'active' : ''}`}
          onClick={() => setQuickFilter(quickFilter === 'has_phone' ? '' : 'has_phone')}
        >
          <span className="zg-kpi-ico green">
            <Phone style={{ width: 16, height: 16 }} />
          </span>
          <div className="bd-kpi-body">
            <div className="tiny muted truncate">Có Hotline / SĐT</div>
            <div className="zg-kpi-num">{stats.withPhone.toLocaleString('vi-VN')}</div>
          </div>
        </button>

        <button
          type="button"
          className={`zg-kpi bd-kpi-card ${quickFilter === 'has_email' ? 'active' : ''}`}
          onClick={() => setQuickFilter(quickFilter === 'has_email' ? '' : 'has_email')}
        >
          <span className="zg-kpi-ico amber">
            <Mail style={{ width: 16, height: 16 }} />
          </span>
          <div className="bd-kpi-body">
            <div className="tiny muted truncate">Có Email</div>
            <div className="zg-kpi-num">{stats.withEmail.toLocaleString('vi-VN')}</div>
          </div>
        </button>

        <button
          type="button"
          className={`zg-kpi bd-kpi-card ${quickFilter === 'imported' ? 'active' : ''}`}
          onClick={() => setQuickFilter(quickFilter === 'imported' ? '' : 'imported')}
        >
          <span className="zg-kpi-ico slate">
            <HeartHandshake style={{ width: 16, height: 16 }} />
          </span>
          <div className="bd-kpi-body">
            <div className="tiny muted truncate">Đã nhập CRM</div>
            <div className="zg-kpi-num">{stats.imported.toLocaleString('vi-VN')}</div>
          </div>
        </button>
      </section>

      {/* Thanh điều khiển Quét Website hàng loạt (10s/web, ưu tiên dữ liệu mới nhất) */}
      {batchStatus && (
        <div className={`card bd-batch-bar ${batchStatus.running ? 'is-running' : ''}`}>
          <div className="bd-batch-left">
            <span className="zg-kpi-ico purple" aria-hidden="true">
              {batchStatus.running ? (
                <Loader2 className="voice-spin" style={{ width: 16, height: 16 }} />
              ) : (
                <Sparkles style={{ width: 16, height: 16 }} />
              )}
            </span>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className="strong small">
                {batchStatus.running
                  ? `Đang quét Website (${batchStatus.scope === 'newest_only' ? 'dữ liệu mới thêm' : 'mới nhất trước'} · ${batchStatus.concurrency} luồng)${batchStatus.province ? ` · ${batchStatus.province}` : ''}`
                  : 'Quét bổ sung Email & SĐT từ Website (10s/web · 0đ)'}
              </div>
              <div className="tiny muted">
                {batchStatus.running ? (
                  <>
                    Phiên này: <strong>{batchStatus.processed.toLocaleString('vi-VN')}</strong> web ·{' '}
                    <span style={{ color: 'var(--success)' }}>+{batchStatus.found_email} Email</span> ·{' '}
                    +{batchStatus.found_phone} SĐT · {batchStatus.rate_per_min} web/phút
                    {batchStatus.eta_minutes ? ` · Còn ~${batchStatus.eta_minutes >= 60 ? `${(batchStatus.eta_minutes / 60).toFixed(1)}g` : `${batchStatus.eta_minutes}p`}` : ''}
                    {batchStatus.last_item ? ` · ${batchStatus.last_item}` : ''}
                  </>
                ) : (
                  <>
                    {batchStatus.overview.last_enriched_at && batchStatus.overview.newest_pending > 0 ? (
                      <>
                        Có <strong style={{ color: 'var(--primary)' }}>{batchStatus.overview.newest_pending.toLocaleString('vi-VN')}</strong> đối tác mới thêm chờ quét ·{' '}
                      </>
                    ) : null}
                    Tổng chờ quét: <strong>{batchStatus.overview.pending.toLocaleString('vi-VN')}</strong> / {batchStatus.overview.total_with_website.toLocaleString('vi-VN')} đối tác có Website (tự động quét từ mới nhất, không quét lại bản ghi cũ).
                  </>
                )}
              </div>
            </div>
          </div>
          <div className="row" style={{ gap: 8, flexShrink: 0 }}>
            {batchStatus.running ? (
              <button
                type="button"
                className="btn sm"
                disabled={batchBusy || batchStatus.stopping}
                onClick={() => void handleStopBatchEnrich()}
              >
                {batchStatus.stopping ? 'Đang dừng...' : 'Tạm dừng'}
              </button>
            ) : null}
            <button
              type="button"
              className="btn primary sm"
              onClick={() => {
                setBatchOpen(true);
                void loadBatchStatus(batchProvince);
              }}
            >
              <Globe style={{ width: 14, height: 14 }} />
              <span>{batchStatus.running ? 'Xem tiến độ' : 'Quét Website'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Main Unified Workspace Card */}
      <section className="card bd-main-card">
        {/* Toolbar: Search + Filters + Page Size */}
        <div className="bd-toolbar">
          <div className="bd-search-box">
            <Search className="bd-search-ico" />
            <input
              type="search"
              className="bd-search-input"
              placeholder="Tìm tên đối tác, SĐT, email, website, địa chỉ..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <div className="bd-filter-row">
            <select
              className="tasks-select bd-select"
              aria-label="Lọc theo tỉnh thành"
              value={provinceFilter}
              onChange={(e) => setProvinceFilter(e.target.value)}
            >
              <option value="">Tất cả tỉnh / thành ({provinces.length})</option>
              {provinces.map(([p, count]) => (
                <option key={p} value={p}>
                  {p} ({count})
                </option>
              ))}
            </select>

            <select
              className="tasks-select bd-select"
              aria-label="Lọc theo trạng thái dữ liệu"
              value={quickFilter}
              onChange={(e) => setQuickFilter(e.target.value as QuickFilter)}
            >
              <option value="">Tất cả trạng thái</option>
              <option value="has_website">Có Website (quét được)</option>
              <option value="has_phone">Có Hotline / SĐT</option>
              <option value="has_email">Có Email</option>
              <option value="enriched">Đã quét Enrich</option>
              <option value="pending">Chưa quét Enrich</option>
              <option value="not_imported">Chưa nhập CRM</option>
              <option value="imported">Đã nhập CRM</option>
            </select>

            <select
              className="tasks-select bd-select-sm"
              aria-label="Số dòng mỗi trang"
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value))}
            >
              <option value={20}>20 / trang</option>
              <option value={50}>50 / trang</option>
              <option value={100}>100 / trang</option>
              <option value={500}>500 / trang</option>
              <option value={1000}>1.000 / trang</option>
              <option value={5000}>5.000 / trang</option>
            </select>

            {hasFilters && (
              <button
                type="button"
                className="btn ghost sm"
                onClick={() => {
                  setSearch('');
                  setProvinceFilter('');
                  setQuickFilter('');
                }}
              >
                <X style={{ width: 13, height: 13 }} />
                <span>Đặt lại</span>
              </button>
            )}
          </div>
        </div>

        {/* Subheader Info & Select All (Mobile-friendly) */}
        <div className="bd-list-meta">
          <div className="row" style={{ gap: 8 }}>
            <label className="bd-mobile-check-all">
              <input
                type="checkbox"
                checked={allOnPageSelected}
                disabled={paged.length === 0}
                onChange={togglePageSelection}
              />
              <span>Chọn trang này</span>
            </label>
            <strong className="small">
              {total.toLocaleString('vi-VN')} đối tác
            </strong>
            <span className="tiny muted bd-desktop-hint">
              · Tích chọn hoặc bấm cập nhật ở từng dòng để lấy SĐT, Email, MXH công khai từ Website
            </span>
          </div>
          {!loading && total > 0 && (
            <span className="tiny muted">
              Trang <b>{safePage.toLocaleString('vi-VN')}</b>/{totalPages.toLocaleString('vi-VN')}
            </span>
          )}
        </div>

        {/* Contextual Bulk Action Bar */}
        {selectedIds.size > 0 && (
          <div className="bd-bulk-strip">
            <div className="row wrap" style={{ gap: 8 }}>
              <span className="badge blue">Đã chọn {selectedIds.size}</span>
              {bulkProgress && (
                <span className="tiny strong" style={{ color: 'var(--primary-text)' }}>
                  Đang quét Website: {bulkProgress.done}/{bulkProgress.total}
                </span>
              )}
            </div>
            <div className="bd-bulk-btns">
              <button
                type="button"
                className="btn primary sm"
                disabled={bulkBusy}
                onClick={() => void handleBulkEnrich()}
              >
                {bulkBusy ? (
                  <Loader2 className="voice-spin" style={{ width: 13, height: 13 }} />
                ) : (
                  <Sparkles style={{ width: 13, height: 13 }} />
                )}
                <span>Quét Website</span>
              </button>
              <button
                type="button"
                className="btn sm"
                disabled={bulkBusy}
                onClick={() => void handleBulkImportCrm()}
              >
                <HeartHandshake style={{ width: 13, height: 13 }} />
                <span>Nhập CRM</span>
              </button>
              <button
                type="button"
                className="btn ghost sm"
                style={{ color: 'var(--danger)' }}
                disabled={bulkBusy}
                onClick={() => void handleBulkDelete()}
              >
                <Trash2 style={{ width: 13, height: 13 }} />
                <span>Xóa</span>
              </button>
              <button
                type="button"
                className="btn ghost sm"
                disabled={bulkBusy}
                onClick={() => setSelectedIds(new Set())}
              >
                Bỏ chọn
              </button>
            </div>
          </div>
        )}

        {/* Loading / Empty / Content */}
        {loading ? (
          <div className="empty" style={{ padding: 48 }}>
            <Loader2 className="voice-spin" style={{ width: 22, height: 22, marginBottom: 8, color: 'var(--primary)' }} />
            <div>Đang tải kho thông tin doanh nghiệp...</div>
          </div>
        ) : filtered.length === 0 ? (
          <div className="empty" style={{ padding: 48 }}>
            <Building2 style={{ width: 28, height: 28, opacity: 0.35, marginBottom: 8 }} />
            <div className="strong small">Chưa có đối tác nào khớp bộ lọc</div>
            <p className="tiny muted" style={{ marginTop: 4 }}>
              Thử đổi từ khóa tìm kiếm, đặt lại bộ lọc hoặc bấm Thêm đối tác mới.
            </p>
          </div>
        ) : (
          <>
            {/* DESKTOP TABLE VIEW (>= 960px, no horizontal scroll) */}
            <div className="bd-desktop-table-wrap">
              <table className="bd-table">
                <thead>
                  <tr>
                    <th style={{ width: '36px', textAlign: 'center' }}>
                      <input
                        type="checkbox"
                        aria-label="Chọn tất cả doanh nghiệp trong trang"
                        checked={allOnPageSelected}
                        onChange={togglePageSelection}
                      />
                    </th>
                    <th style={{ width: '34%' }}>Đối tác &amp; Website</th>
                    <th style={{ width: '15%' }}>Hotline / SĐT</th>
                    <th style={{ width: '17%' }}>Email</th>
                    <th style={{ width: '10%' }}>MXH / Map</th>
                    <th style={{ width: '11%' }}>Trạng thái</th>
                    <th style={{ width: '13%', textAlign: 'right' }}>Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {paged.map((row) => {
                    const isScanning = scanningIds.has(row.id);
                    const flash = rowFlash[row.id];
                    const rowCls = [
                      selectedIds.has(row.id) ? 'zg-row-selected' : '',
                      isScanning ? 'bd-row-scanning' : '',
                      flash === 'enriched' ? 'bd-row-enriched' : '',
                      flash === 'no_data' ? 'bd-row-nodata' : '',
                      flash === 'error' ? 'bd-row-error' : '',
                    ]
                      .filter(Boolean)
                      .join(' ');

                    return (
                      <tr key={row.id} className={rowCls}>
                        <td style={{ textAlign: 'center' }}>
                          <input
                            type="checkbox"
                            aria-label={`Chọn ${row.business_name}`}
                            checked={selectedIds.has(row.id)}
                            onChange={() => toggleRow(row.id)}
                          />
                        </td>
                        <td>
                          <div className="bd-biz-name" title={row.business_name}>
                            {row.business_name}
                          </div>
                          <div className="bd-biz-sub">
                            {row.website ? (
                              <a
                                href={safeHref(row.website)}
                                target="_blank"
                                rel="noreferrer"
                                className="bd-web-link"
                                title={row.website}
                              >
                                <Globe style={{ width: 11, height: 11, flex: 'none' }} />
                                <span className="truncate">{formatHost(row.website)}</span>
                                <ExternalLink style={{ width: 10, height: 10, flex: 'none' }} />
                              </a>
                            ) : (
                              <span className="tiny muted">Chưa có website</span>
                            )}
                            {row.province && <span className="bd-prov-pill">{row.province}</span>}
                          </div>
                          {row.address && (
                            <div className="tiny muted bd-addr-line" title={row.address}>
                              <MapPin style={{ width: 10, height: 10, flex: 'none' }} />
                              <span className="truncate">{row.address}</span>
                            </div>
                          )}
                        </td>
                        <td>
                          {row.phone ? (
                            <span className="bd-phone-badge">{row.phone}</span>
                          ) : row.website ? (
                            <button
                              type="button"
                              className="bd-scan-inline"
                              disabled={isScanning}
                              onClick={() => void handleEnrichOne(row)}
                            >
                              {isScanning ? 'Đang quét...' : 'Quét tìm SĐT'}
                            </button>
                          ) : (
                            <span className="tiny muted">—</span>
                          )}
                        </td>
                        <td>
                          {row.email ? (
                            <div className="bd-email-cell" title={row.email}>
                              {row.email}
                            </div>
                          ) : (
                            <span className="tiny muted">—</span>
                          )}
                        </td>
                        <td>{renderSocialLinks(row)}</td>
                        <td>{renderStatusBadges(row, isScanning)}</td>
                        <td>
                          <div className="zcl-actions" style={{ justifyContent: 'flex-end' }}>
                            <button
                              type="button"
                              className="zcl-icon"
                              title={row.website ? 'Quét chi tiết Website (SĐT, Email, MXH)' : 'Chưa có Website'}
                              aria-label="Quét Website"
                              disabled={!row.website || isScanning}
                              onClick={() => void handleEnrichOne(row)}
                            >
                              {isScanning ? (
                                <Loader2 className="voice-spin" style={{ width: 14, height: 14 }} />
                              ) : (
                                <RefreshCw style={{ width: 14, height: 14 }} />
                              )}
                            </button>
                            <button
                              type="button"
                              className="zcl-icon"
                              title={row.is_imported_to_crm ? 'Đã nhập vào Khách hàng CRM' : 'Nhập vào Khách hàng CRM'}
                              aria-label="Nhập CRM"
                              disabled={row.is_imported_to_crm}
                              onClick={() => void handleImportOne(row)}
                            >
                              {row.is_imported_to_crm ? (
                                <Check style={{ width: 14, height: 14, color: 'var(--success)' }} />
                              ) : (
                                <HeartHandshake style={{ width: 14, height: 14 }} />
                              )}
                            </button>
                            <button
                              type="button"
                              className="zcl-icon"
                              title="Sửa thông tin"
                              aria-label="Sửa"
                              onClick={() => openEditModal(row)}
                            >
                              <Pencil style={{ width: 14, height: 14 }} />
                            </button>
                            <button
                              type="button"
                              className="zcl-icon danger"
                              title="Xóa doanh nghiệp"
                              aria-label="Xóa"
                              onClick={() => void handleDeleteOne(row)}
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

            {/* MOBILE / TABLET CARD VIEW (< 960px) */}
            <div className="bd-mobile-list">
              {paged.map((row) => {
                const isScanning = scanningIds.has(row.id);
                const flash = rowFlash[row.id];
                const cardCls = [
                  'bd-m-card',
                  selectedIds.has(row.id) ? 'is-selected' : '',
                  isScanning ? 'is-scanning' : '',
                  flash === 'enriched' ? 'is-enriched' : '',
                  flash === 'no_data' ? 'is-nodata' : '',
                  flash === 'error' ? 'is-error' : '',
                ]
                  .filter(Boolean)
                  .join(' ');

                return (
                  <article key={row.id} className={cardCls}>
                    <div className="bd-m-top">
                      <input
                        type="checkbox"
                        aria-label={`Chọn ${row.business_name}`}
                        checked={selectedIds.has(row.id)}
                        onChange={() => toggleRow(row.id)}
                        style={{ marginTop: 3, flex: 'none' }}
                      />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div className="bd-biz-name">{row.business_name}</div>
                        <div className="bd-biz-sub" style={{ marginTop: 4 }}>
                          {row.province && <span className="bd-prov-pill">{row.province}</span>}
                          {renderStatusBadges(row, isScanning)}
                        </div>
                      </div>
                    </div>

                    <div className="bd-m-info">
                      {row.website && (
                        <a
                          href={safeHref(row.website)}
                          target="_blank"
                          rel="noreferrer"
                          className="bd-m-info-row is-link"
                        >
                          <Globe style={{ width: 13, height: 13, flex: 'none' }} />
                          <span className="truncate">{formatHost(row.website)}</span>
                          <ExternalLink style={{ width: 11, height: 11, flex: 'none', marginLeft: 'auto' }} />
                        </a>
                      )}
                      {row.phone && (
                        <a href={`tel:${row.phone.split(',')[0]?.trim()}`} className="bd-m-info-row">
                          <Phone style={{ width: 13, height: 13, flex: 'none', color: 'var(--success)' }} />
                          <span className="strong">{row.phone}</span>
                        </a>
                      )}
                      {row.email && (
                        <a href={`mailto:${row.email.split(',')[0]?.trim()}`} className="bd-m-info-row">
                          <Mail style={{ width: 13, height: 13, flex: 'none', color: '#d97706' }} />
                          <span className="truncate">{row.email}</span>
                        </a>
                      )}
                      {row.address && (
                        <div className="bd-m-info-row muted">
                          <MapPin style={{ width: 13, height: 13, flex: 'none' }} />
                          <span>{row.address}</span>
                        </div>
                      )}
                      {(row.facebook_url || row.zalo_url || row.instagram_url || row.tiktok_url || row.google_maps_url) && (
                        <div style={{ marginTop: 2 }}>{renderSocialLinks(row)}</div>
                      )}
                    </div>

                    <div className="bd-m-actions">
                      <button
                        type="button"
                        className="btn ghost sm"
                        disabled={!row.website || isScanning}
                        onClick={() => void handleEnrichOne(row)}
                      >
                        {isScanning ? (
                          <Loader2 className="voice-spin" style={{ width: 13, height: 13 }} />
                        ) : (
                          <RefreshCw style={{ width: 13, height: 13 }} />
                        )}
                        <span>Quét Web</span>
                      </button>
                      <button
                        type="button"
                        className="btn ghost sm"
                        disabled={row.is_imported_to_crm}
                        onClick={() => void handleImportOne(row)}
                      >
                        {row.is_imported_to_crm ? (
                          <Check style={{ width: 13, height: 13, color: 'var(--success)' }} />
                        ) : (
                          <HeartHandshake style={{ width: 13, height: 13 }} />
                        )}
                        <span>{row.is_imported_to_crm ? 'Đã lưu' : 'Nhập CRM'}</span>
                      </button>
                      <button type="button" className="btn ghost sm" onClick={() => openEditModal(row)}>
                        <Pencil style={{ width: 13, height: 13 }} />
                        <span>Sửa</span>
                      </button>
                      <button
                        type="button"
                        className="btn ghost sm"
                        style={{ color: 'var(--danger)' }}
                        onClick={() => void handleDeleteOne(row)}
                      >
                        <Trash2 style={{ width: 13, height: 13 }} />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          </>
        )}

        {/* Pagination */}
        {total > 0 && (
          <div className="zg-pagination">
            <span className="tiny muted">
              Hiển thị <b>{(startIdx + 1).toLocaleString('vi-VN')}</b>–<b>{endIdx.toLocaleString('vi-VN')}</b> / <b>{total.toLocaleString('vi-VN')}</b> đối tác
            </span>
            <div className="zg-page-btns">
              <button
                type="button"
                className="zg-page-btn"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                aria-label="Trang trước"
              >
                <ChevronLeft style={{ width: 14, height: 14 }} />
              </button>
              <span className="tiny strong" style={{ padding: '0 8px' }}>
                Trang {safePage.toLocaleString('vi-VN')} / {totalPages.toLocaleString('vi-VN')}
              </span>
              <button
                type="button"
                className="zg-page-btn"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                aria-label="Trang sau"
              >
                <ChevronRight style={{ width: 14, height: 14 }} />
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Modal Gộp dữ liệu trùng (Smart Merge 3 lớp) */}
      <Dialog open={dedupOpen} onOpenChange={setDedupOpen}>
        <DialogContent
          title="Gộp dữ liệu trùng (Smart Merge)"
          description="Tự động gộp bổ sung SĐT, Email, Website, MXH sang bản ghi chính rồi xóa bản ghi dư — không mất dữ liệu."
          className="modalbox v2-modal"
          style={{ maxWidth: 520 }}
        >
          <div className="stack" style={{ gap: 12 }}>
            {dedupLoading ? (
              <div className="empty" style={{ padding: 28 }}>
                <Loader2 className="voice-spin" style={{ width: 20, height: 20, marginBottom: 6 }} />
                <div className="small">Đang kiểm tra dữ liệu trùng trên PostgreSQL...</div>
              </div>
            ) : dedupResult ? (
              <div className="stack" style={{ gap: 10 }}>
                <div
                  style={{
                    padding: '12px 14px',
                    borderRadius: 10,
                    background: '#f0fdf4',
                    border: '1px solid #bbf7d0',
                    color: '#15803d',
                  }}
                >
                  <div className="strong small">
                    Hoàn tất gộp trùng trong {(dedupResult.duration_ms / 1000).toFixed(1)} giây!
                  </div>
                  <div className="tiny" style={{ marginTop: 4 }}>
                    Trước gộp: <b>{dedupResult.before_total.toLocaleString('vi-VN')}</b> → Sau gộp:{' '}
                    <b>{dedupResult.after_total.toLocaleString('vi-VN')}</b> (đã gộp sạch{' '}
                    <b>{dedupResult.removed_total.toLocaleString('vi-VN')}</b> bản ghi trùng).
                  </div>
                </div>
                <div className="tiny muted stack" style={{ gap: 4 }}>
                  <div>• Lớp 1 (Trùng địa điểm place_id): <b>{dedupResult.by_layer.place_id.toLocaleString('vi-VN')}</b></div>
                  <div>• Lớp 2 (Trùng Tên + Tỉnh + SĐT): <b>{dedupResult.by_layer.name_province_phone.toLocaleString('vi-VN')}</b></div>
                  <div>• Lớp 3 (Trùng Tên + Website): <b>{dedupResult.by_layer.name_domain.toLocaleString('vi-VN')}</b></div>
                </div>
              </div>
            ) : dedupPreview ? (
              <div className="stack" style={{ gap: 10 }}>
                <div
                  style={{
                    padding: '12px 14px',
                    borderRadius: 10,
                    background: 'var(--surface-subtle, #f8fafc)',
                    border: '1px solid var(--border)',
                  }}
                >
                  <div className="small">
                    Tổng kho hiện tại: <b>{dedupPreview.total_records.toLocaleString('vi-VN')}</b> đối tác
                  </div>
                  <div className="tiny muted" style={{ marginTop: 6 }}>
                    • Lớp 1 — Trùng địa điểm Google Maps (<code>place_id</code>):{' '}
                    <b>{dedupPreview.by_layer.place_id.toLocaleString('vi-VN')}</b> bản ghi dư
                  </div>
                  <div className="tiny muted" style={{ marginTop: 3 }}>
                    • Lớp 2 — Trùng Tên + Tỉnh/Thành + SĐT chính:{' '}
                    <b>{dedupPreview.by_layer.name_province_phone.toLocaleString('vi-VN')}</b> bản ghi dư
                  </div>
                  <div className="tiny muted" style={{ marginTop: 3 }}>
                    • Lớp 3 — Trùng Tên + Tên miền Website riêng:{' '}
                    <b>{dedupPreview.by_layer.name_domain.toLocaleString('vi-VN')}</b> bản ghi dư
                  </div>
                  {dedupRunning && dedupStage && (
                    <div className="tiny strong" style={{ marginTop: 8, color: 'var(--primary-text)' }}>
                      {dedupStage}
                    </div>
                  )}
                </div>
              </div>
            ) : null}

            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" onClick={() => setDedupOpen(false)} disabled={dedupRunning}>
                Đóng
              </button>
              {!dedupResult && dedupPreview && (
                <button
                  type="button"
                  className="btn primary"
                  disabled={dedupRunning || dedupPreview.estimated_removable === 0}
                  onClick={() => void handleRunDedup()}
                >
                  {dedupRunning ? (
                    <Loader2 className="voice-spin" style={{ width: 14, height: 14 }} />
                  ) : (
                    <Layers style={{ width: 14, height: 14 }} />
                  )}
                  <span>{dedupRunning ? 'Đang gộp dữ liệu trùng...' : 'Bắt đầu gộp trùng'}</span>
                </button>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Batch Website Enricher Modal */}
      <Dialog open={batchOpen} onOpenChange={setBatchOpen}>
        <DialogContent
          title="Quét bổ sung Email & SĐT từ Website"
          description="Mỗi Website quét tối đa 10 giây (trang chủ + /lien-he + /contact + /gioi-thieu). Luôn ưu tiên quét từ lần thêm dữ liệu gần nhất, tự lưu tiến độ vào PostgreSQL và không quét lại bản ghi cũ."
        >
          <div className="stack" style={{ gap: 14 }}>
            {batchStatus && (
              <>
                <div className="grid3" style={{ gap: 8 }}>
                  <div className="card" style={{ padding: '10px 12px' }}>
                    <div className="tiny muted">Mới thêm chờ quét</div>
                    <div className="strong" style={{ fontSize: 18, color: 'var(--primary)' }}>
                      {batchStatus.overview.newest_pending.toLocaleString('vi-VN')}
                    </div>
                  </div>
                  <div className="card" style={{ padding: '10px 12px' }}>
                    <div className="tiny muted">Tổng chờ quét</div>
                    <div className="strong" style={{ fontSize: 18 }}>
                      {batchStatus.overview.pending.toLocaleString('vi-VN')}
                    </div>
                  </div>
                  <div className="card" style={{ padding: '10px 12px' }}>
                    <div className="tiny muted">Đã có Email</div>
                    <div className="strong" style={{ fontSize: 18, color: 'var(--success)' }}>
                      {batchStatus.overview.with_email.toLocaleString('vi-VN')}
                    </div>
                  </div>
                </div>

                {batchStatus.overview.total_with_website > 0 && (
                  <div>
                    <div className="between tiny muted" style={{ marginBottom: 4 }}>
                      <span>Tiến độ tổng</span>
                      <span>
                        {Math.round(
                          ((batchStatus.overview.total_with_website - batchStatus.overview.pending) /
                            batchStatus.overview.total_with_website) *
                            100
                        )}
                        %
                      </span>
                    </div>
                    <div className="zo-quota-track" style={{ height: 8 }}>
                      <i
                        style={{
                          width: `${Math.min(
                            100,
                            Math.round(
                              ((batchStatus.overview.total_with_website - batchStatus.overview.pending) /
                                batchStatus.overview.total_with_website) *
                                100
                            )
                          )}%`,
                        }}
                      />
                    </div>
                  </div>
                )}

                {batchStatus.running && (
                  <div className="card" style={{ padding: '10px 12px', background: 'var(--surface-subtle)' }}>
                    <div className="tiny">
                      <strong>Phiên đang chạy:</strong> {batchStatus.processed.toLocaleString('vi-VN')} web ·{' '}
                      <span style={{ color: 'var(--success)' }}>+{batchStatus.found_email} Email</span> ·{' '}
                      +{batchStatus.found_phone} SĐT · +{batchStatus.found_social} MXH · {batchStatus.errors} web chết/timeout
                    </div>
                    <div className="tiny muted" style={{ marginTop: 4 }}>
                      Tốc độ: <strong>{batchStatus.rate_per_min} web/phút</strong>
                      {batchStatus.eta_minutes
                        ? ` · Ước tính còn ~${batchStatus.eta_minutes >= 60 ? `${(batchStatus.eta_minutes / 60).toFixed(1)} giờ` : `${batchStatus.eta_minutes} phút`}`
                        : ''}
                      {batchStatus.last_item ? ` · Gần nhất: ${batchStatus.last_item}` : ''}
                    </div>
                  </div>
                )}
              </>
            )}

            <label className="zjg-field">
              <span>Chế độ quét</span>
              <select
                className="field"
                value={batchScope}
                disabled={Boolean(batchStatus?.running)}
                onChange={(e) => {
                  setBatchScopeTouched(true);
                  setBatchScope(e.target.value === 'newest_only' ? 'newest_only' : 'all_pending');
                }}
              >
                <option value="newest_only">
                  Chỉ quét dữ liệu mới thêm gần nhất ({(batchStatus?.overview.newest_pending ?? 0).toLocaleString('vi-VN')} đối tác)
                </option>
                <option value="all_pending">
                  Quét toàn bộ chưa quét — ưu tiên mới nhất trước ({(batchStatus?.overview.pending ?? 0).toLocaleString('vi-VN')} đối tác)
                </option>
              </select>
            </label>

            <div className="grid2" style={{ gap: 10 }}>
              <label className="zjg-field">
                <span>Phạm vi Tỉnh / Thành</span>
                <select
                  className="field"
                  value={batchProvince}
                  disabled={Boolean(batchStatus?.running)}
                  onChange={(e) => {
                    setBatchProvince(e.target.value);
                    void loadBatchStatus(e.target.value);
                  }}
                >
                  <option value="">Toàn bộ tỉnh / thành</option>
                  {provinces.map(([p, cnt]) => (
                    <option key={p} value={p}>
                      {p} ({cnt.toLocaleString('vi-VN')})
                    </option>
                  ))}
                </select>
              </label>

              <label className="zjg-field">
                <span>Số luồng song song (10s/web)</span>
                <select
                  className="field"
                  value={batchConcurrency}
                  disabled={Boolean(batchStatus?.running)}
                  onChange={(e) => setBatchConcurrency(Number(e.target.value))}
                >
                  <option value={10}>10 luồng (nhẹ máy chủ)</option>
                  <option value={16}>16 luồng (khuyên dùng)</option>
                  <option value={22}>22 luồng (nhanh)</option>
                </select>
              </label>
            </div>

            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" onClick={() => setBatchOpen(false)}>
                Đóng
              </button>
              {batchStatus?.running ? (
                <button
                  type="button"
                  className="btn em-danger-btn"
                  disabled={batchBusy || batchStatus.stopping}
                  onClick={() => void handleStopBatchEnrich()}
                >
                  {batchStatus.stopping ? 'Đang tạm dừng...' : 'Tạm dừng quét'}
                </button>
              ) : (
                <button
                  type="button"
                  className="btn primary"
                  disabled={
                    batchBusy ||
                    (batchScope === 'newest_only'
                      ? (batchStatus?.overview.newest_pending ?? 0) === 0
                      : (batchStatus?.overview.pending ?? 0) === 0)
                  }
                  onClick={() => void handleStartBatchEnrich()}
                >
                  <Sparkles style={{ width: 14, height: 14 }} />
                  <span>{batchBusy ? 'Đang khởi động...' : 'Bắt đầu quét (10s/web)'}</span>
                </button>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Modal Thêm / Sửa đối tác */}
      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent
          title={editingId ? 'Chỉnh sửa hồ sơ đối tác' : 'Thêm đối tác mới'}
          description="Nhập thông tin cơ bản hoặc Website để hệ thống tự động cập nhật SĐT, Email, Mạng xã hội công khai."
          className="modalbox v2-modal"
          style={{ maxWidth: 580 }}
        >
          <form className="stack" style={{ gap: 10 }} onSubmit={handleSaveForm}>
            <label className="zjg-field">
              <span>Tên đối tác / Đơn vị *</span>
              <input
                className="field"
                required
                value={form.business_name}
                onChange={(e) => setForm((f) => ({ ...f, business_name: e.target.value }))}
                placeholder="VD: Công ty TNHH Thương mại SocGO"
              />
            </label>

            <div className="grid2">
              <label className="zjg-field">
                <span>Hotline / SĐT</span>
                <input
                  className="field"
                  value={form.phone}
                  onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
                  placeholder="0912345678"
                />
              </label>
              <label className="zjg-field">
                <span>Email</span>
                <input
                  className="field"
                  value={form.email}
                  onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                  placeholder="contact@company.vn"
                />
              </label>
            </div>

            <div className="grid2">
              <label className="zjg-field">
                <span>Website</span>
                <input
                  className="field"
                  value={form.website}
                  onChange={(e) => setForm((f) => ({ ...f, website: e.target.value }))}
                  placeholder="https://example.vn"
                />
              </label>
              <label className="zjg-field">
                <span>Tỉnh / Thành phố</span>
                <input
                  className="field"
                  value={form.province}
                  onChange={(e) => setForm((f) => ({ ...f, province: e.target.value }))}
                  placeholder="Hà Nội, Hồ Chí Minh..."
                />
              </label>
            </div>

            <label className="zjg-field">
              <span>Địa chỉ</span>
              <input
                className="field"
                value={form.address}
                onChange={(e) => setForm((f) => ({ ...f, address: e.target.value }))}
                placeholder="Số nhà, đường, quận/huyện..."
              />
            </label>

            <div className="grid2">
              <label className="zjg-field">
                <span>Facebook URL</span>
                <input
                  className="field"
                  value={form.facebook_url}
                  onChange={(e) => setForm((f) => ({ ...f, facebook_url: e.target.value }))}
                  placeholder="https://facebook.com/..."
                />
              </label>
              <label className="zjg-field">
                <span>Zalo URL</span>
                <input
                  className="field"
                  value={form.zalo_url}
                  onChange={(e) => setForm((f) => ({ ...f, zalo_url: e.target.value }))}
                  placeholder="https://zalo.me/..."
                />
              </label>
            </div>

            <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
              <button type="button" className="btn" onClick={() => setModalOpen(false)}>
                Hủy
              </button>
              <button type="submit" className="btn primary" disabled={saving}>
                <CheckCircle2 style={{ width: 14, height: 14 }} />
                <span>{saving ? 'Đang lưu...' : editingId ? 'Lưu thay đổi' : 'Thêm đối tác'}</span>
              </button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
