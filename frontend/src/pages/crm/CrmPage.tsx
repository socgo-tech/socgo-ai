import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  ArrowRight,
  Bot,
  Building2,
  CalendarClock,
  CheckCircle2,
  Columns3,
  Download,
  GitMerge,
  FileSpreadsheet,
  FolderOpen,
  Globe,
  List,
  Mail,
  MessageCircle,
  Phone,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Tag,
  Trash2,
  Upload,
  UserPlus,
  X,
} from 'lucide-react';
import './crm-labels.css';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { AiAvatar } from '@/components/AiAvatar';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import {
  DateRangeFilter,
  INITIAL_DATE_RANGE,
  isDateRangeActive,
  matchesDateRange,
  type DateRangeValue,
} from '@/components/DateRangeFilter';
import { formatDateVi, formatTimeVi, normalizeVi } from '@/lib/utils';
import type {
  Agent,
  CrmActivityType,
  CrmCustomer,
  CrmCustomerDetail,
  CrmCustomerStatus,
  CrmCustomerType,
  CrmPipelineStage,
  CrmSourceChannel,
  CrmSummary,
} from '@/types';

const CUSTOMER_TYPE_LABELS: Record<CrmCustomerType, string> = {
  driver: 'Tài xế',
  passenger: 'Hành khách',
  partner: 'Đối tác',
  enterprise: 'Doanh nghiệp',
  lead: 'Tiềm năng',
};

const SOURCE_CHANNEL_META: Record<
  CrmSourceChannel,
  { label: string; badgeClass: string; short: string }
> = {
  zalo: { label: 'Zalo', badgeClass: 'blue', short: 'Zalo' },
  email: { label: 'Email', badgeClass: 'amber', short: 'Email' },
  facebook: { label: 'Facebook', badgeClass: 'blue', short: 'FB' },
  tiktok: { label: 'TikTok', badgeClass: 'neutral', short: 'TikTok' },
  youtube: { label: 'YouTube', badgeClass: 'red', short: 'YT' },
  manual: { label: 'Nhập tay', badgeClass: 'neutral', short: 'Thủ công' },
};

const STATUS_META: Record<CrmCustomerStatus, { label: string; badgeClass: string }> = {
  active: { label: 'Đang chăm sóc', badgeClass: 'blue' },
  won: { label: 'Đã chốt', badgeClass: 'green' },
  lost: { label: 'Ngừng theo dõi', badgeClass: 'neutral' },
};

const ACTIVITY_TYPE_META: Record<CrmActivityType, { label: string; icon: React.ComponentType<{ className?: string }> }> = {
  stage_change: { label: 'Chuyển chặng', icon: ArrowRight },
  call: { label: 'Cuộc gọi', icon: Phone },
  zalo: { label: 'Nhắn Zalo', icon: MessageCircle },
  email: { label: 'Email', icon: Mail },
  social: { label: 'Mạng xã hội', icon: Globe },
  note: { label: 'Ghi chú', icon: Sparkles },
  task: { label: 'Công việc AI', icon: CheckCircle2 },
};

const LEAD_LABEL_OPTIONS = ['Hot', 'Warm', 'Cool'] as const;
type LeadLabelOption = (typeof LEAD_LABEL_OPTIONS)[number];

const LEAD_PALETTE: Record<
  LeadLabelOption,
  { dot: string; idleBg: string; idleBorder: string; idleText: string; activeBg: string }
> = {
  Hot: {
    dot: '#dc2626',
    idleBg: '#fef2f2',
    idleBorder: '#fca5a5',
    idleText: '#b91c1c',
    activeBg: '#dc2626',
  },
  Warm: {
    dot: '#d97706',
    idleBg: '#fffbeb',
    idleBorder: '#fcd34d',
    idleText: '#b45309',
    activeBg: '#d97706',
  },
  Cool: {
    dot: '#0284c7',
    idleBg: '#eff6ff',
    idleBorder: '#93c5fd',
    idleText: '#0369a1',
    activeBg: '#0056e0',
  },
};

function getCustomerLeadLabel(tags: string[] | undefined): LeadLabelOption | '' {
  for (const t of tags || []) {
    const low = t.trim().toLowerCase();
    if (low === 'hot') return 'Hot';
    if (low === 'warm') return 'Warm';
    if (low === 'cool') return 'Cool';
  }
  return '';
}

function getCustomerExtraTags(tags: string[] | undefined): string[] {
  return (tags || []).filter((t) => !['hot', 'warm', 'cool'].includes(t.trim().toLowerCase()));
}

function normalizeLeadInput(raw: string): LeadLabelOption | '' {
  const v = raw.trim().toLowerCase();
  if (v === 'hot' || v === 'nong' || v === 'nóng') return 'Hot';
  if (v === 'warm' || v === 'am' || v === 'ấm') return 'Warm';
  if (v === 'cool' || v === 'mat' || v === 'mát' || v === 'lanh' || v === 'lạnh') return 'Cool';
  return '';
}

function CrmAvatar({
  src,
  name,
  className = 'crm-row-avt',
}: {
  src?: string | null;
  name: string;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [src]);
  if (src && !failed) {
    return (
      <span className={className} style={{ padding: 0, overflow: 'hidden' }}>
        <img
          src={src}
          alt={name}
          referrerPolicy="no-referrer"
          loading="lazy"
          onError={() => setFailed(true)}
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', borderRadius: 'inherit' }}
        />
      </span>
    );
  }
  return <span className={className}>{getInitials(name)}</span>;
}

const SOURCE_TAG_RE = /inbox|lead|zalo|email|facebook|tiktok|youtube|nhóm|nhom|fanpage/i;

function getCustomerSourceTitle(tags: string[] | undefined): string {
  return getCustomerExtraTags(tags).find((t) => SOURCE_TAG_RE.test(t)) || '';
}

const LEAD_MENU_META: Record<LeadLabelOption, { text: string }> = {
  Hot: { text: 'Hot (Nóng)' },
  Warm: { text: 'Warm (Ấm)' },
  Cool: { text: 'Cool (Mát)' },
};

function LeadLabelPicker({
  value,
  name,
  onChange,
}: {
  value: '' | LeadLabelOption;
  name: string;
  onChange: (next: '' | LeadLabelOption) => void;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const pal = value ? LEAD_PALETTE[value] : null;

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const toggle = () => {
    if (!open && btnRef.current) {
      const r = btnRef.current.getBoundingClientRect();
      const menuH = 176;
      const top = r.bottom + menuH > window.innerHeight ? Math.max(8, r.top - menuH - 4) : r.bottom + 4;
      setPos({ top, left: r.left });
    }
    setOpen((o) => !o);
  };

  const pick = (next: '' | LeadLabelOption) => {
    setOpen(false);
    if (next !== value) onChange(next);
  };

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={`crm-lead-pick ${value ? 'has' : ''}`}
        aria-label={`Nhãn Lead ${name}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={toggle}
        style={
          pal
            ? { background: pal.idleBg, borderColor: pal.idleBorder, color: pal.idleText }
            : undefined
        }
      >
        {pal ? (
          <>
            <span className="crm-lead-dot" style={{ background: pal.dot }} />
            <span>{LEAD_MENU_META[value as LeadLabelOption].text}</span>
          </>
        ) : (
          <span>+ Gắn nhãn</span>
        )}
        <span className="crm-lead-caret" aria-hidden="true">▾</span>
      </button>
      {open && pos && (
        <>
          <div className="crm-lead-backdrop" onClick={() => setOpen(false)} />
          <div className="crm-lead-menu" role="listbox" style={{ top: pos.top, left: pos.left }}>
            {LEAD_LABEL_OPTIONS.map((opt) => {
              const p = LEAD_PALETTE[opt];
              return (
                <button
                  key={opt}
                  type="button"
                  role="option"
                  aria-selected={value === opt}
                  className={`crm-lead-opt ${value === opt ? 'on' : ''}`}
                  style={{ background: p.idleBg, borderColor: p.idleBorder, color: p.idleText }}
                  onClick={() => pick(opt)}
                >
                  <span className="crm-lead-dot" style={{ background: p.dot }} />
                  <span>{LEAD_MENU_META[opt].text}</span>
                  {value === opt && <span className="crm-lead-check">✓</span>}
                </button>
              );
            })}
            {value && (
              <button type="button" className="crm-lead-opt clear" onClick={() => pick('')}>
                Bỏ nhãn
              </button>
            )}
          </div>
        </>
      )}
    </>
  );
}

interface ParsedImportRow {
  full_name: string;
  phone: string;
  email: string;
  company_name: string;
  lead_label: string;
  notes: string;
  tags: string[];
}

function splitDelimitedLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseImportText(rawText: string): ParsedImportRow[] {
  const clean = rawText.replace(/^\uFEFF/, '').trim();
  if (!clean) return [];

  const lines = clean
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];

  const sample = lines.slice(0, 5).join('\n');
  const tabCount = (sample.match(/\t/g) || []).length;
  const semiCount = (sample.match(/;/g) || []).length;
  const commaCount = (sample.match(/,/g) || []).length;
  const delimiter = tabCount >= semiCount && tabCount >= commaCount && tabCount > 0 ? '\t' : semiCount > commaCount ? ';' : ',';

  const matrix = lines.map((line) => splitDelimitedLine(line, delimiter));
  const firstRowNorm = matrix[0].map((c) => normalizeVi(c));

  const headerIdx = {
    name: firstRowNorm.findIndex((c) => /^(ho ten|ten|full ?name|name|khach hang|chu xe|tai xe)$/.test(c)),
    phone: firstRowNorm.findIndex((c) => /^(sdt|so dien thoai|dien thoai|phone|mobile|tel|zalo)$/.test(c)),
    email: firstRowNorm.findIndex((c) => /^(email|mail|thu dien tu)$/.test(c)),
    company: firstRowNorm.findIndex((c) => /^(cong ty|doi xe|don vi|company)$/.test(c)),
    label: firstRowNorm.findIndex((c) => /^(nhan|nhan lead|phan loai nhan|label|tag)$/.test(c)),
    notes: firstRowNorm.findIndex((c) => /^(ghi chu|note|notes|mo ta|nhu cau)$/.test(c)),
  };

  const hasHeader = headerIdx.name !== -1 || headerIdx.phone !== -1 || headerIdx.email !== -1;
  const startAt = hasHeader ? 1 : 0;

  const out: ParsedImportRow[] = [];
  for (let i = startAt; i < matrix.length; i += 1) {
    const cols = matrix[i];
    if (cols.every((c) => !c)) continue;

    if (hasHeader) {
      const fullName = (headerIdx.name >= 0 ? cols[headerIdx.name] : cols[0]) || '';
      if (!fullName.trim()) continue;
      const rawLabel = headerIdx.label >= 0 ? cols[headerIdx.label] || '' : '';
      const lead = normalizeLeadInput(rawLabel);
      const extraTags =
        rawLabel && !lead
          ? rawLabel
              .split(/[|/]/)
              .map((t) => t.trim())
              .filter(Boolean)
          : [];
      out.push({
        full_name: fullName.trim(),
        phone: (headerIdx.phone >= 0 ? cols[headerIdx.phone] : cols[1]) || '',
        email: (headerIdx.email >= 0 ? cols[headerIdx.email] : cols[2]) || '',
        company_name: (headerIdx.company >= 0 ? cols[headerIdx.company] : cols[3]) || '',
        lead_label: lead,
        notes: (headerIdx.notes >= 0 ? cols[headerIdx.notes] : cols[5]) || '',
        tags: extraTags,
      });
    } else {
      // Headerless smart parsing: if only 1 column with "Name - 09xx", split politely
      let working = cols;
      if (working.length === 1 && /\s[-–|]\s/.test(working[0])) {
        working = working[0].split(/\s[-–|]\s/).map((s) => s.trim());
      }
      const fullName = working[0] || '';
      if (!fullName.trim()) continue;

      let phone = '';
      let email = '';
      let company = '';
      let leadLabel = '';
      let notes = '';
      const extraTags: string[] = [];

      for (let k = 1; k < working.length; k += 1) {
        const val = (working[k] || '').trim();
        if (!val) continue;
        const asLead = normalizeLeadInput(val);
        if (!email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val)) {
          email = val;
        } else if (!phone && /^[\d+\s().-]{8,18}$/.test(val)) {
          phone = val;
        } else if (!leadLabel && asLead) {
          leadLabel = asLead;
        } else if (!company && k <= 3) {
          company = val;
        } else {
          notes = notes ? `${notes}; ${val}` : val;
        }
      }

      out.push({
        full_name: fullName.trim(),
        phone,
        email,
        company_name: company,
        lead_label: leadLabel,
        notes,
        tags: extraTags,
      });
    }
  }
  return out;
}

function formatVndDots(value: number | null | undefined): string {
  const num = Number(value || 0);
  if (!Number.isFinite(num)) return '0 VNĐ';
  return `${Math.round(num)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.')} VNĐ`;
}

function getInitials(name: string): string {
  const parts = String(name || 'KH').trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[parts.length - 1][0] || ''}`.toUpperCase();
}

/** Khách đang chăm sóc có hẹn chăm sóc đã đến hạn (hôm nay hoặc quá hạn). */
function isFollowUpDue(c: CrmCustomer): boolean {
  if (c.status !== 'active' || !c.next_follow_up_at) return false;
  const due = new Date(c.next_follow_up_at).getTime();
  if (Number.isNaN(due)) return false;
  const endOfToday = new Date();
  endOfToday.setHours(23, 59, 59, 999);
  return due <= endOfToday.getTime();
}

function isFollowUpOverdue(c: CrmCustomer): boolean {
  if (!isFollowUpDue(c)) return false;
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  return new Date(c.next_follow_up_at as string).getTime() < startOfToday.getTime();
}

/** Ô CSV an toàn: bọc ngoặc kép và chặn công thức Excel (=, +, -, @) ở đầu ô. */
function csvCell(value: unknown): string {
  let s = value === null || value === undefined ? '' : String(value);
  s = s.replace(/\r?\n/g, ' ').trim();
  if (/^[=+\-@]/.test(s) && !/^\+?\d[\d\s.()-]*$/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export function CrmPage() {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [viewMode, setViewMode] = useState<'kanban' | 'list'>('list');
  const [customers, setCustomers] = useState<CrmCustomer[]>([]);
  const [stages, setStages] = useState<CrmPipelineStage[]>([]);
  const [summary, setSummary] = useState<CrmSummary | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);

  // Filters
  const [q, setQ] = useState('');
  const [sourceFilter, setSourceFilter] = useState<string>('');
  const [typeFilter, setTypeFilter] = useState<string>('');
  const [stageFilter, setStageFilter] = useState<string>('');
  const [labelFilter, setLabelFilter] = useState<string>('');
  const [categoryFilter, setCategoryFilter] = useState<string>('');
  const [dateRange, setDateRange] = useState<DateRangeValue>(INITIAL_DATE_RANGE);
  const [dueOnly, setDueOnly] = useState(false);

  // Chọn nhiều + phân trang
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkDeleteArmed, setBulkDeleteArmed] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);

  // Khách trùng
  type DupGroup = { reasons: ('phone' | 'email' | 'zalo')[]; customers: CrmCustomer[] };
  const [dupOpen, setDupOpen] = useState(false);
  const [dupLoading, setDupLoading] = useState(false);
  const [dupGroups, setDupGroups] = useState<DupGroup[]>([]);
  const [dupPrimary, setDupPrimary] = useState<Record<string, string>>({});
  const [dupArmed, setDupArmed] = useState<string | null>(null);
  const [dupMerging, setDupMerging] = useState(false);

  // Create customer modal
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newCustomer, setNewCustomer] = useState({
    full_name: '',
    phone: '',
    email: '',
    company_name: '',
    customer_type: 'lead' as CrmCustomerType,
    source_channel: 'manual' as CrmSourceChannel,
    stage_number: 1,
    assigned_agent_id: '',
    estimated_value: '',
    lead_label: '' as '' | LeadLabelOption,
    category: '',
    tags: '',
    notes: '',
  });

  // Import modal
  const importFileRef = useRef<HTMLInputElement | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importCategory, setImportCategory] = useState('');
  const [importType, setImportType] = useState<CrmCustomerType>('lead');
  const [importSource, setImportSource] = useState<CrmSourceChannel>('manual');
  const [importStage, setImportStage] = useState(1);
  const [importDefaultLabel, setImportDefaultLabel] = useState<'' | LeadLabelOption>('');
  const [importDupMode, setImportDupMode] = useState<'skip' | 'update'>('skip');
  const [importRawText, setImportRawText] = useState('');
  const [importFileName, setImportFileName] = useState('');

  // AI Dispatch modal (gọi AI xử lý theo danh mục)
  const [aiOpen, setAiOpen] = useState(false);
  const [aiSending, setAiSending] = useState(false);
  const [aiCategory, setAiCategory] = useState('');
  const [aiSelectedIds, setAiSelectedIds] = useState<string[] | null>(null);
  const [aiLabelScope, setAiLabelScope] = useState<'' | LeadLabelOption>('');
  const [aiInstruction, setAiInstruction] = useState('');

  // Customer 360 Drawer
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<CrmCustomerDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [editForm, setEditForm] = useState({
    full_name: '',
    phone: '',
    email: '',
    company_name: '',
    customer_type: 'lead' as CrmCustomerType,
    source_channel: 'manual' as CrmSourceChannel,
    status: 'active' as CrmCustomerStatus,
    assigned_agent_id: '',
    estimated_value: '0',
    next_follow_up_at: '',
    category: '',
    address: '',
    industry: '',
    tags: '',
    notes: '',
  });
  const [savingEdit, setSavingEdit] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Log new activity inside drawer
  const [activityForm, setActivityForm] = useState({
    activity_type: 'call' as CrmActivityType,
    title: '',
    content: '',
  });
  const [addingActivity, setAddingActivity] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const [listRes, sumRes, agentsRes] = await Promise.all([
        api.crmListCustomers(),
        api.crmSummary(),
        api.listAgents(),
      ]);
      setCustomers(listRes.data || []);
      setStages(listRes.stages || sumRes.stages || []);
      setSummary(sumRes);
      setAgents(agentsRes.data || []);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải dữ liệu khách hàng CRM.');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useRealtime(['crm_customers'], loadData);

  const openDetail = useCallback(
    async (id: string) => {
      setSelectedId(id);
      setDetailLoading(true);
      setConfirmDelete(false);
      try {
        const res = await api.crmGetCustomer(id);
        setDetail(res);
        setEditForm({
          full_name: res.full_name || '',
          phone: res.phone || '',
          email: res.email || '',
          company_name: res.company_name || '',
          customer_type: res.customer_type || 'lead',
          source_channel: res.source_channel || 'manual',
          status: res.status || 'active',
          assigned_agent_id: res.assigned_agent_id || '',
          estimated_value: String(res.estimated_value || 0),
          next_follow_up_at: res.next_follow_up_at ? res.next_follow_up_at.slice(0, 10) : '',
          category: res.category || '',
          address: res.address || '',
          industry: res.industry || '',
          tags: getCustomerExtraTags(res.tags).join(', '),
          notes: res.notes || '',
        });
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Không thể tải hồ sơ khách hàng.');
        setSelectedId(null);
      } finally {
        setDetailLoading(false);
      }
    },
    [showToast]
  );

  const handleSync = async () => {
    setSyncing(true);
    try {
      const res = await api.crmSync();
      showToast(`Đã đồng bộ từ Zalo & Email: thêm ${res.added} khách mới (tổng ${res.total} khách hàng).`);
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Đồng bộ CRM thất bại.');
    } finally {
      setSyncing(false);
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCustomer.full_name.trim()) return;
    setCreating(true);
    try {
      const manualTags = newCustomer.tags
        .split(/[;,]/)
        .map((t) => t.trim())
        .filter((t) => t && !['hot', 'warm', 'cool'].includes(t.toLowerCase()));
      const finalTags = newCustomer.lead_label ? [...manualTags, newCustomer.lead_label] : manualTags;

      const created = await api.crmCreateCustomer({
        full_name: newCustomer.full_name.trim(),
        phone: newCustomer.phone.trim(),
        email: newCustomer.email.trim(),
        company_name: newCustomer.company_name.trim(),
        customer_type: newCustomer.customer_type,
        source_channel: newCustomer.source_channel,
        stage_number: Number(newCustomer.stage_number) || 1,
        assigned_agent_id: newCustomer.assigned_agent_id || null,
        estimated_value: Number(newCustomer.estimated_value) || 0,
        category: newCustomer.category.trim(),
        tags: finalTags,
        notes: newCustomer.notes.trim(),
      });
      showToast(`Đã thêm khách hàng ${created.full_name} (${created.code}).`);
      setCreateOpen(false);
      setNewCustomer({
        full_name: '',
        phone: '',
        email: '',
        company_name: '',
        customer_type: 'lead',
        source_channel: 'manual',
        stage_number: 1,
        assigned_agent_id: '',
        estimated_value: '',
        lead_label: '',
        category: '',
        tags: '',
        notes: '',
      });
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tạo khách hàng.');
    } finally {
      setCreating(false);
    }
  };

  const handleMoveStage = async (customer: CrmCustomer, targetStage: number) => {
    if (targetStage < 1 || targetStage > Math.max(6, stages.length)) return;
    try {
      const nextStatus: CrmCustomerStatus = targetStage === 5 ? 'won' : targetStage === 6 ? 'lost' : 'active';
      await api.crmUpdateCustomer(customer.id, {
        stage_number: targetStage,
        status: nextStatus,
      });
      await loadData();
      if (selectedId === customer.id) {
        await openDetail(customer.id);
      }
      const stName = stages.find((s) => s.stage_number === targetStage)?.name || `Chặng ${targetStage}`;
      showToast(`${customer.full_name} → ${stName}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể chuyển chặng hành trình.');
    }
  };

  const handleSelectLeadLabel = async (customer: CrmCustomer, nextLabel: '' | LeadLabelOption) => {
    const current = getCustomerLeadLabel(customer.tags);
    if (current === nextLabel) return;
    const baseTags = getCustomerExtraTags(customer.tags);
    const nextTags = nextLabel ? [...baseTags, nextLabel] : baseTags;
    setCustomers((prev) => prev.map((c) => (c.id === customer.id ? { ...c, tags: nextTags } : c)));
    if (detail?.id === customer.id) {
      setDetail((prev) => (prev ? { ...prev, tags: nextTags } : prev));
    }
    try {
      await api.crmUpdateCustomer(customer.id, { tags: nextTags });
      showToast(
        nextLabel
          ? `Đã gắn nhãn ${nextLabel} cho ${customer.full_name}`
          : `Đã bỏ nhãn Lead của ${customer.full_name}`
      );
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể cập nhật nhãn khách hàng.');
      await loadData();
    }
  };

  const handleToggleLeadLabel = async (customer: CrmCustomer, label: LeadLabelOption | '') => {
    const current = getCustomerLeadLabel(customer.tags);
    const nextLabel = current === label ? '' : label;
    await handleSelectLeadLabel(customer, nextLabel);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    setSavingEdit(true);
    try {
      const activeLead = getCustomerLeadLabel(detail.tags);
      const customTags = editForm.tags
        .split(/[;,]/)
        .map((t) => t.trim())
        .filter((t) => t && !['hot', 'warm', 'cool'].includes(t.toLowerCase()));
      const finalTags = activeLead ? [...customTags, activeLead] : customTags;

      await api.crmUpdateCustomer(detail.id, {
        full_name: editForm.full_name.trim(),
        phone: editForm.phone.trim(),
        email: editForm.email.trim(),
        company_name: editForm.company_name.trim(),
        customer_type: editForm.customer_type,
        source_channel: editForm.source_channel,
        status: editForm.status,
        assigned_agent_id: editForm.assigned_agent_id || null,
        estimated_value: Number(editForm.estimated_value) || 0,
        next_follow_up_at: editForm.next_follow_up_at ? `${editForm.next_follow_up_at}T09:00:00Z` : null,
        category: editForm.category.trim(),
        address: editForm.address.trim(),
        industry: editForm.industry.trim(),
        tags: finalTags,
        notes: editForm.notes.trim(),
      });
      showToast('Đã cập nhật hồ sơ khách hàng.');
      await Promise.all([loadData(), openDetail(detail.id)]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể lưu cập nhật.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleAddActivity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || !activityForm.title.trim()) return;
    setAddingActivity(true);
    try {
      await api.crmAddActivity(detail.id, {
        activity_type: activityForm.activity_type,
        channel: activityForm.activity_type,
        title: activityForm.title.trim(),
        content: activityForm.content.trim(),
        actor: 'Giám đốc',
      });
      setActivityForm({ activity_type: 'call', title: '', content: '' });
      await Promise.all([loadData(), openDetail(detail.id)]);
      showToast('Đã ghi nhận lịch sử tương tác.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể ghi nhận tương tác.');
    } finally {
      setAddingActivity(false);
    }
  };

  const handleDeleteCustomer = async () => {
    if (!detail) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    try {
      await api.crmDeleteCustomer(detail.id);
      showToast(`Đã xóa khách hàng ${detail.full_name}.`);
      setSelectedId(null);
      setDetail(null);
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể xóa khách hàng.');
    }
  };

  const agentMap = useMemo(() => {
    const map = new Map<string, Agent>();
    agents.forEach((a) => map.set(a.id, a));
    return map;
  }, [agents]);

  const categoryOptions = useMemo(() => {
    const map = new Map<
      string,
      { category: string; count: number; hot_count: number; warm_count: number; cool_count: number; won_count: number }
    >();
    (summary?.by_category || []).forEach((item) => {
      if (item.category) map.set(item.category, { ...item });
    });
    if (map.size === 0) {
      for (const c of customers) {
        const cat = (c.category || '').trim();
        if (!cat) continue;
        const cur = map.get(cat) || {
          category: cat,
          count: 0,
          hot_count: 0,
          warm_count: 0,
          cool_count: 0,
          won_count: 0,
        };
        cur.count += 1;
        const lbl = getCustomerLeadLabel(c.tags);
        if (lbl === 'Hot') cur.hot_count += 1;
        if (lbl === 'Warm') cur.warm_count += 1;
        if (lbl === 'Cool') cur.cool_count += 1;
        if (c.status === 'won' || c.stage_number === 5) cur.won_count += 1;
        map.set(cat, cur);
      }
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count);
  }, [summary, customers]);

  const parsedImportRows = useMemo(() => parseImportText(importRawText), [importRawText]);

  const handleImportFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportFileName(file.name);
    if (!importCategory.trim()) {
      const baseName = file.name.replace(/\.(csv|tsv|txt)$/i, '').replace(/[_-]+/g, ' ').trim();
      if (baseName) setImportCategory(baseName);
    }
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      setImportRawText(content);
    };
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  };

  const handleDownloadSampleCsv = () => {
    const csv =
      '\uFEFFHọ tên,Số điện thoại,Email,Công ty / Đội xe,Nhãn,Ghi chú\n' +
      'Nguyễn Văn An,0901234567,an.nguyen@example.com,Đội xe Miền Bắc,Hot,Quan tâm hợp tác chạy tuyến Hà Nội\n' +
      'Trần Thị Bình,0912345678,binh.tran@example.com,HTX Vận tải Sao Việt,Warm,Cần gửi báo giá gói doanh nghiệp\n' +
      'Lê Minh Cường,0987654321,,Tài xế tự do,Cool,Hẹn gọi lại cuối tuần\n';
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'mau-import-crm-socgo.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cat = importCategory.trim();
    if (!cat) {
      showToast('Vui lòng nhập tên Danh mục / Tiêu đề đợt dữ liệu.');
      return;
    }
    if (parsedImportRows.length === 0) {
      showToast('Chưa có dòng dữ liệu khách hàng hợp lệ để import.');
      return;
    }
    setImporting(true);
    try {
      const res = await api.crmImportCustomers({
        category: cat,
        customer_type: importType,
        source_channel: importSource,
        stage_number: importStage,
        default_label: importDefaultLabel,
        duplicate_mode: importDupMode,
        rows: parsedImportRows,
      });
      showToast(
        `Đã import danh mục "${res.category}": +${res.added} mới${res.updated ? `, cập nhật ${res.updated}` : ''}${res.skipped ? `, bỏ qua ${res.skipped} trùng` : ''}.`
      );
      setImportOpen(false);
      setImportRawText('');
      setImportFileName('');
      setCategoryFilter(res.category);
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Import dữ liệu CRM thất bại.');
    } finally {
      setImporting(false);
    }
  };

  const buildDefaultAiInstruction = useCallback(
    (catName: string, scope: '' | LeadLabelOption) => {
      const catInfo = categoryOptions.find((c) => c.category === catName);
      const countText = catInfo ? `${catInfo.count} khách` : 'danh sách khách hàng';
      const labelNote = scope ? ` (chỉ lọc nhóm nhãn ${scope})` : '';
      return catName
        ? `Xử lý dữ liệu khách hàng CRM thuộc danh mục "${catName}" (${countText})${labelNote}: phân tích nhu cầu, phân nhóm Hot/Warm/Cool, soạn kịch bản chăm sóc/gửi tin hoặc email phù hợp để trình Giám đốc duyệt trước khi gửi.`
        : 'Rà soát danh sách khách hàng CRM hiện tại theo nhãn Hot/Warm/Cool và đề xuất kế hoạch chăm sóc, chốt đơn trình Giám đốc duyệt.';
    },
    [categoryOptions]
  );

  const openAiDispatch = (presetCategory?: string, selectedOnly = false) => {
    if (selectedOnly && selectedIds.size > 0) {
      setAiSelectedIds(Array.from(selectedIds));
      setAiCategory('');
      setAiLabelScope('');
      setAiInstruction(
        'Hãy phân tích nhóm khách hàng đã chọn bên dưới: đánh giá mức độ quan tâm, đề xuất nhãn Hot/Warm/Cool, chặng hành trình phù hợp và hành động chăm sóc tiếp theo cho từng khách. Trình kế hoạch để Giám đốc duyệt.'
      );
      setAiOpen(true);
      return;
    }
    setAiSelectedIds(null);
    const chosenCat =
      presetCategory !== undefined
        ? presetCategory
        : categoryFilter && categoryFilter !== '__none__'
        ? categoryFilter
        : categoryOptions[0]?.category || '';
    setAiCategory(chosenCat);
    const scope = (labelFilter === 'Hot' || labelFilter === 'Warm' || labelFilter === 'Cool'
      ? labelFilter
      : '') as '' | LeadLabelOption;
    setAiLabelScope(scope);
    setAiInstruction(buildDefaultAiInstruction(chosenCat, scope));
    setAiOpen(true);
  };

  const handleAiDispatchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!aiInstruction.trim()) return;
    setAiSending(true);
    try {
      const pickedSet = aiSelectedIds ? new Set(aiSelectedIds) : null;
      const targetCustomers = customers.filter((c) => {
        if (pickedSet) return pickedSet.has(c.id);
        if (aiCategory && (c.category || '').trim() !== aiCategory) return false;
        if (aiLabelScope && getCustomerLeadLabel(c.tags) !== aiLabelScope) return false;
        return true;
      });
      const sampleLines = targetCustomers.slice(0, 50).map((c) => {
        const lbl = getCustomerLeadLabel(c.tags);
        return `- ${c.code} | ${c.full_name}${c.phone ? ` | ${c.phone}` : ''}${c.email ? ` | ${c.email}` : ''}${lbl ? ` | [${lbl}]` : ''} | Chặng ${c.stage_number}`;
      });
      const fullPrompt = [
        aiInstruction.trim(),
        pickedSet
          ? `\n[Ngữ cảnh CRM] Nhóm ${targetCustomers.length} khách do Giám đốc chọn.`
          : aiCategory
          ? `\n[Ngữ cảnh CRM] Danh mục: "${aiCategory}" (${targetCustomers.length} khách${aiLabelScope ? `, lọc nhãn ${aiLabelScope}` : ''}).`
          : '',
        sampleLines.length > 0
          ? `Danh sách khách hàng (${Math.min(50, targetCustomers.length)}/${targetCustomers.length}):\n${sampleLines.join('\n')}`
          : '',
        '\n[Quy ước kết quả — CEO ghi rõ vào tiêu chí của phiếu giao nhân sự] Nếu kết quả có đề xuất cập nhật hồ sơ khách trong CRM, kết thúc bằng đúng khối sau (chỉ dùng mã KH có trong danh sách; label là Hot/Warm/Cool; stage_number từ 1 đến 6; note là lý do ngắn). AI không tự sửa CRM, Giám đốc sẽ duyệt rồi mới áp dụng:\n```crm-actions\n[{"code":"KH-001","label":"Hot","stage_number":3,"note":"..."}]\n```',
      ]
        .filter(Boolean)
        .join('\n');

      await api.sendCeoMessage({ content: fullPrompt });
      showToast('Đã giao yêu cầu xử lý danh mục cho AI CEO!');
      setAiOpen(false);
      navigate('/ceo');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể gửi lệnh cho AI CEO.');
    } finally {
      setAiSending(false);
    }
  };

  const filteredCustomers = useMemo(() => {
    const normQ = normalizeVi(q);
    return customers.filter((c) => {
      if (sourceFilter && c.source_channel !== sourceFilter) return false;
      if (typeFilter && c.customer_type !== typeFilter) return false;
      if (stageFilter && String(c.stage_number) !== stageFilter) return false;
      const lead = getCustomerLeadLabel(c.tags);
      if (labelFilter === '__none__' && lead) return false;
      if (labelFilter && labelFilter !== '__none__' && lead !== labelFilter) return false;
      const cat = (c.category || '').trim();
      if (categoryFilter === '__none__' && cat) return false;
      if (categoryFilter && categoryFilter !== '__none__' && cat !== categoryFilter) return false;
      if (isDateRangeActive(dateRange) && !matchesDateRange(c.created_at, dateRange)) return false;
      if (dueOnly && !isFollowUpDue(c)) return false;
      if (normQ) {
        const hay = normalizeVi(
          `${c.code} ${c.full_name} ${c.phone} ${c.email} ${c.company_name} ${cat} ${(c.tags || []).join(' ')}`
        );
        if (!hay.includes(normQ)) return false;
      }
      return true;
    });
  }, [customers, q, sourceFilter, typeFilter, stageFilter, labelFilter, categoryFilter, dateRange, dueOnly]);

  const hasFilters = Boolean(
    dueOnly ||
    q.trim() ||
      sourceFilter ||
      typeFilter ||
      stageFilter ||
      labelFilter ||
      categoryFilter ||
      isDateRangeActive(dateRange)
  );

  const dueCustomers = useMemo(
    () =>
      customers
        .filter(isFollowUpDue)
        .sort((a, b) => new Date(a.next_follow_up_at as string).getTime() - new Date(b.next_follow_up_at as string).getTime()),
    [customers]
  );
  const overdueCount = useMemo(() => dueCustomers.filter(isFollowUpOverdue).length, [dueCustomers]);

  const handleExportCsv = () => {
    if (filteredCustomers.length === 0) {
      showToast('Không có khách nào để xuất.');
      return;
    }
    const header = [
      'Mã KH', 'Họ tên', 'Số điện thoại', 'Email', 'Công ty', 'Phân loại', 'Nguồn', 'Chặng', 'Nhãn Lead',
      'Danh mục', 'Trạng thái', 'Giá trị kỳ vọng', 'AI phụ trách', 'Hẹn chăm sóc', 'Ngày tạo', 'Ghi chú',
    ];
    const rows = filteredCustomers.map((c) => {
      const st = stages.find((s) => s.stage_number === c.stage_number);
      const agent = c.assigned_agent_id ? agentMap.get(c.assigned_agent_id) : undefined;
      return [
        c.code,
        c.full_name,
        c.phone,
        c.email,
        c.company_name,
        CUSTOMER_TYPE_LABELS[c.customer_type] || c.customer_type,
        (SOURCE_CHANNEL_META[c.source_channel] || SOURCE_CHANNEL_META.manual).label,
        st ? `${st.stage_number}. ${st.short_name || st.name}` : c.stage_number,
        getCustomerLeadLabel(c.tags),
        c.category || '',
        (STATUS_META[c.status] || STATUS_META.active).label,
        Number(c.estimated_value || 0),
        agent?.name || '',
        c.next_follow_up_at ? formatDateVi(c.next_follow_up_at) : '',
        formatDateVi(c.created_at),
        c.notes || '',
      ]
        .map(csvCell)
        .join(',');
    });
    const csv = `\uFEFF${[header.map(csvCell).join(','), ...rows].join('\r\n')}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    a.href = url;
    a.download = `khach-hang-crm-${stamp}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(`Đã xuất ${filteredCustomers.length} khách ra file CSV.`);
  };

  const totalPages = Math.max(1, Math.ceil(filteredCustomers.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageStart = (safePage - 1) * pageSize;
  const pagedCustomers = useMemo(
    () => filteredCustomers.slice(pageStart, pageStart + pageSize),
    [filteredCustomers, pageStart, pageSize]
  );

  // Về trang 1 khi đổi bộ lọc / cỡ trang
  useEffect(() => {
    setPage(1);
  }, [q, sourceFilter, typeFilter, stageFilter, labelFilter, categoryFilter, dateRange, dueOnly, pageSize]);

  // Bỏ chọn những khách không còn tồn tại (sau khi xóa / tải lại)
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const alive = new Set(customers.map((c) => c.id));
      const next = new Set(Array.from(prev).filter((id) => alive.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [customers]);

  const toggleSelected = (id: string) => {
    setBulkDeleteArmed(false);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const pageAllSelected = pagedCustomers.length > 0 && pagedCustomers.every((c) => selectedIds.has(c.id));
  const pageSomeSelected = pagedCustomers.some((c) => selectedIds.has(c.id));

  const togglePageSelected = () => {
    setBulkDeleteArmed(false);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (pageAllSelected) pagedCustomers.forEach((c) => next.delete(c.id));
      else pagedCustomers.forEach((c) => next.add(c.id));
      return next;
    });
  };

  const selectAllFiltered = () => {
    setBulkDeleteArmed(false);
    setSelectedIds(new Set(filteredCustomers.slice(0, 500).map((c) => c.id)));
    if (filteredCustomers.length > 500) showToast('Mỗi lần thao tác tối đa 500 khách, đã chọn 500 khách đầu tiên.');
  };

  const clearSelection = () => {
    setSelectedIds(new Set());
    setBulkDeleteArmed(false);
  };

  const runBulk = async (
    payload: Omit<Parameters<typeof api.crmBulk>[0], 'ids'>,
    okMessage: string
  ) => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0 || bulkBusy) return;
    setBulkBusy(true);
    try {
      const res = await api.crmBulk({ ...payload, ids });
      showToast(
        res.failed > 0
          ? `${okMessage}: thành công ${res.affected}, lỗi ${res.failed} khách.`
          : `${okMessage} (${res.affected} khách).`
      );
      clearSelection();
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể thực hiện thao tác hàng loạt.');
    } finally {
      setBulkBusy(false);
    }
  };

  const dupKey = (g: DupGroup) => g.customers.map((c) => c.id).join('|');

  const loadDuplicates = async () => {
    setDupLoading(true);
    setDupArmed(null);
    try {
      const groups = await api.crmDuplicates();
      setDupGroups(groups);
      const initial: Record<string, string> = {};
      for (const g of groups) {
        // Mặc định giữ hồ sơ có nhiều thông tin nhất
        const score = (c: CrmCustomer) =>
          [c.phone, c.email, c.company_name, c.zalo_uid, c.notes, c.category].filter((v) => (v || '').trim()).length +
          0;
        initial[dupKey(g)] = [...g.customers].sort((a, b) => score(b) - score(a))[0].id;
      }
      setDupPrimary(initial);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tìm khách trùng.');
    } finally {
      setDupLoading(false);
    }
  };

  const openDuplicates = () => {
    setDupOpen(true);
    void loadDuplicates();
  };

  const handleMergeGroup = async (g: DupGroup) => {
    const key = dupKey(g);
    const primaryId = dupPrimary[key];
    if (!primaryId || dupMerging) return;
    if (dupArmed !== key) {
      setDupArmed(key);
      return;
    }
    setDupMerging(true);
    try {
      const dupIds = g.customers.filter((c) => c.id !== primaryId).map((c) => c.id);
      const merged = await api.crmMerge(primaryId, dupIds);
      showToast(`Đã gộp ${dupIds.length} hồ sơ vào ${merged.code} (${merged.full_name}).`);
      setDupArmed(null);
      await Promise.all([loadData(), loadDuplicates()]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể gộp hồ sơ.');
    } finally {
      setDupMerging(false);
    }
  };

  const resetFilters = () => {
    setDueOnly(false);
    setQ('');
    setSourceFilter('');
    setTypeFilter('');
    setStageFilter('');
    setLabelFilter('');
    setCategoryFilter('');
    setDateRange(INITIAL_DATE_RANGE);
  };

  const stageRows = useMemo(() => {
    if (summary?.by_stage && summary.by_stage.length > 0) return summary.by_stage;
    const total = Math.max(1, customers.length);
    return stages.map((st) => {
      const list = customers.filter((c) => c.stage_number === st.stage_number);
      return {
        ...st,
        count: list.length,
        pct: customers.length ? Math.round((list.length / total) * 100) : 0,
        value_sum: list.reduce((s, c) => s + Number(c.estimated_value || 0), 0),
      };
    });
  }, [summary, stages, customers]);

  return (
    <div className="zo-page crm-page m-bleed">
      {/* Header */}
      <header className="zo-head crm-head">
        <div>
          <div className="eyebrow">QUẢN LÝ KHÁCH HÀNG &amp; CRM 360°</div>
          <h1>Khách hàng &amp; Hành trình</h1>
          <p className="muted small">
            Phễu chuyển đổi 6 chặng, nhãn Hot/Warm/Cool, import theo danh mục và giao AI xử lý trong 1 màn hình.
          </p>
        </div>

        <div className="row wrap" style={{ gap: 8 }}>
          <div className="tasks-view-switch" role="tablist" aria-label="Chế độ xem khách hàng">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'list'}
              className={`tasks-view-btn ${viewMode === 'list' ? 'active' : ''}`}
              onClick={() => setViewMode('list')}
            >
              <List style={{ width: 14, height: 14 }} />
              Danh sách
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'kanban'}
              className={`tasks-view-btn ${viewMode === 'kanban' ? 'active' : ''}`}
              onClick={() => setViewMode('kanban')}
            >
              <Columns3 style={{ width: 14, height: 14 }} />
              6 chặng
            </button>
          </div>

          <button type="button" className="btn sm" onClick={() => setImportOpen(true)}>
            <Upload style={{ width: 14, height: 14 }} />
            Import
          </button>

          <button type="button" className="btn sm" onClick={handleExportCsv} title="Xuất danh sách đang lọc ra CSV">
            <Download style={{ width: 14, height: 14 }} />
            Xuất CSV
          </button>

          <button type="button" className="btn sm" onClick={openDuplicates}>
            <GitMerge style={{ width: 14, height: 14 }} />
            Khách trùng
          </button>

          <button type="button" className="btn sm" onClick={() => openAiDispatch()}>
            <Bot style={{ width: 14, height: 14 }} />
            Giao AI
          </button>

          <button type="button" className="btn sm" onClick={handleSync} disabled={syncing}>
            <RefreshCw style={{ width: 14, height: 14 }} className={syncing ? 'spin' : ''} />
            {syncing ? 'Đang đồng bộ...' : 'Đồng bộ'}
          </button>

          <button type="button" className="btn sm primary" onClick={() => setCreateOpen(true)}>
            <UserPlus style={{ width: 14, height: 14 }} />
            Thêm khách
          </button>
        </div>
      </header>

      {/* Compact 4-cell Executive KPI Ledger */}
      <section className="zo-ledger crm-ledger" aria-label="Chỉ số khách hàng CRM">
        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Tổng khách hàng</div>
          <div className="zo-ledger-val">{summary?.total ?? customers.length}</div>
          <div className="zo-ledger-sub">
            {summary?.by_channel?.length
              ? summary.by_channel
                  .filter((c) => c.count > 0 || c.channel === 'zalo' || c.channel === 'email')
                  .slice(0, 3)
                  .map((c) => `${SOURCE_CHANNEL_META[c.channel]?.short || c.channel}: ${c.count}`)
                  .join(' · ')
              : 'Đa kênh hợp nhất'}
          </div>
        </div>
        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Đang chăm sóc</div>
          <div className="zo-ledger-val">{summary?.active ?? customers.filter((c) => c.status === 'active').length}</div>
          <div className="zo-ledger-sub">{summary?.lost ?? 0} ngừng theo dõi</div>
        </div>
        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Đã chốt thành công</div>
          <div className="zo-ledger-val">{summary?.won ?? customers.filter((c) => c.status === 'won').length}</div>
          <div className="zo-ledger-sub">
            Chuyển đổi:{' '}
            <strong>
              {summary?.conversion_rate !== null && summary?.conversion_rate !== undefined
                ? `${summary.conversion_rate}%`
                : '—'}
            </strong>
          </div>
        </div>
        <div className="zo-ledger-cell">
          <div className="zo-ledger-label">Giá trị kỳ vọng</div>
          <div className="zo-ledger-val" style={{ fontSize: 'clamp(17px, 1.5vw, 21px)' }}>
            {formatVndDots(summary?.total_value ?? 0)}
          </div>
          <div className="zo-ledger-sub">Đã chốt: {formatVndDots(summary?.won_value ?? 0)}</div>
        </div>
      </section>

      {/* Sleek Architectural 6-Stage Pipeline Strip */}
      {stageRows.length > 0 && (
        <section className="crm-stage-strip" aria-label="Phễu hành trình khách hàng">
          {stageRows.map((st) => {
            const active = stageFilter === String(st.stage_number);
            return (
              <button
                key={st.id}
                type="button"
                className={`crm-stage-seg ${active ? 'active' : ''}`}
                style={{ '--stage-color': st.color || '#0056e0' } as React.CSSProperties}
                onClick={() => setStageFilter(active ? '' : String(st.stage_number))}
                title={`Lọc chặng ${st.stage_number}: ${st.name}`}
              >
                <div className="between" style={{ width: '100%', gap: 6 }}>
                  <span className="crm-stage-name">
                    <i className="crm-stage-dot" />
                    {st.stage_number}. {st.short_name || st.name}
                  </span>
                  <strong className="crm-stage-count">{st.count}</strong>
                </div>
                <div className="crm-stage-meta">
                  <span>{st.pct}%</span>
                  {st.value_sum > 0 && <span>· {formatVndDots(st.value_sum)}</span>}
                </div>
                <div className="crm-stage-bar">
                  <span style={{ width: `${st.count > 0 ? Math.max(10, st.pct) : 0}%` }} />
                </div>
              </button>
            );
          })}
        </section>
      )}

      {/* Cần chăm sóc hôm nay */}
      {dueCustomers.length > 0 && (
        <section className="crm-due" aria-label="Khách cần chăm sóc hôm nay">
          <div className="between" style={{ gap: 8, flexWrap: 'wrap' }}>
            <div className="row" style={{ gap: 8 }}>
              <CalendarClock style={{ width: 16, height: 16 }} />
              <strong className="small">Cần chăm sóc hôm nay: {dueCustomers.length} khách</strong>
              {overdueCount > 0 && <span className="badge red">{overdueCount} quá hạn</span>}
            </div>
            <button
              type="button"
              className={`btn sm ${dueOnly ? 'primary' : ''}`}
              onClick={() => {
                setDueOnly((v) => !v);
                setViewMode('list');
              }}
            >
              {dueOnly ? 'Hiện tất cả khách' : 'Chỉ xem nhóm này'}
            </button>
          </div>
          <div className="crm-due-list">
            {dueCustomers.slice(0, 6).map((c) => (
              <button
                key={c.id}
                type="button"
                className={`crm-due-item ${isFollowUpOverdue(c) ? 'overdue' : ''}`}
                onClick={() => openDetail(c.id)}
                title={`${c.full_name} · hẹn ${formatDateVi(c.next_follow_up_at)}`}
              >
                <span className="truncate">{c.full_name}</span>
                <span className="tiny">{formatDateVi(c.next_follow_up_at)}</span>
              </button>
            ))}
            {dueCustomers.length > 6 && <span className="tiny muted">+{dueCustomers.length - 6} khách khác</span>}
          </div>
        </section>
      )}

      {/* Single-row Filter Toolbar */}
      <div className="tasks-toolbar">
        <div className="tasks-search-box">
          <Search className="tasks-search-ico" />
          <input
            type="search"
            placeholder="Tìm mã KH, họ tên, SĐT, email, công ty..."
            aria-label="Tìm khách hàng"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <div className="tasks-filter-selects">
          <select
            className="tasks-select"
            aria-label="Lọc theo kênh nguồn"
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value)}
          >
            <option value="">Tất cả nguồn kênh</option>
            <option value="zalo">Zalo</option>
            <option value="email">Email</option>
            <option value="facebook">Facebook</option>
            <option value="tiktok">TikTok</option>
            <option value="youtube">YouTube</option>
            <option value="manual">Nhập thủ công</option>
          </select>

          <select
            className="tasks-select"
            aria-label="Lọc theo loại khách hàng"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
          >
            <option value="">Tất cả phân loại</option>
            <option value="driver">Tài xế</option>
            <option value="passenger">Hành khách</option>
            <option value="partner">Đối tác</option>
            <option value="enterprise">Doanh nghiệp</option>
            <option value="lead">Tiềm năng</option>
          </select>

          <select
            className="tasks-select"
            aria-label="Lọc theo chặng hành trình"
            value={stageFilter}
            onChange={(e) => setStageFilter(e.target.value)}
          >
            <option value="">Tất cả 6 chặng</option>
            {stages.map((s) => (
              <option key={s.id} value={String(s.stage_number)}>
                Chặng {s.stage_number}: {s.name}
              </option>
            ))}
          </select>

          <select
            className="tasks-select"
            aria-label="Lọc theo nhãn Lead"
            value={labelFilter}
            style={
              labelFilter === 'Hot' || labelFilter === 'Warm' || labelFilter === 'Cool'
                ? {
                    background: LEAD_PALETTE[labelFilter].idleBg,
                    borderColor: LEAD_PALETTE[labelFilter].idleBorder,
                    color: LEAD_PALETTE[labelFilter].idleText,
                    fontWeight: 700,
                  }
                : undefined
            }
            onChange={(e) => setLabelFilter(e.target.value)}
          >
            <option value="">Tất cả nhãn Lead</option>
            <option value="Hot">Hot (Nóng)</option>
            <option value="Warm">Warm (Ấm)</option>
            <option value="Cool">Cool (Mát)</option>
            <option value="__none__">Chưa gắn nhãn</option>
          </select>

          <select
            className="tasks-select"
            aria-label="Lọc theo danh mục dữ liệu"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
          >
            <option value="">Tất cả danh mục</option>
            {categoryOptions.map((cat) => (
              <option key={cat.category} value={cat.category}>
                {cat.category} ({cat.count})
              </option>
            ))}
            <option value="__none__">Chưa phân danh mục</option>
          </select>

          <DateRangeFilter value={dateRange} onChange={setDateRange} label="Lọc ngày tạo" />

          {hasFilters && (
            <button type="button" className="btn ghost sm" onClick={resetFilters}>
              Đặt lại
            </button>
          )}
        </div>
        <span className="tiny muted" style={{ whiteSpace: 'nowrap' }}>
          {filteredCustomers.length} / {customers.length} khách
        </span>
      </div>

      {/* Category Quick Strip */}
      {categoryOptions.length > 0 && (
        <div className="crm-cat-strip" aria-label="Danh mục dữ liệu đã import">
          <span className="tiny strong muted row" style={{ gap: 5, flexShrink: 0 }}>
            <FolderOpen style={{ width: 14, height: 14 }} />
            Danh mục:
          </span>
          <div className="crm-cat-chips">
            <button
              type="button"
              className={`crm-cat-chip ${categoryFilter === '' ? 'active' : ''}`}
              onClick={() => setCategoryFilter('')}
            >
              Tất cả ({customers.length})
            </button>
            {categoryOptions.map((cat) => {
              const active = categoryFilter === cat.category;
              return (
                <button
                  key={cat.category}
                  type="button"
                  className={`crm-cat-chip ${active ? 'active' : ''}`}
                  onClick={() => setCategoryFilter(active ? '' : cat.category)}
                  title={`Hot: ${cat.hot_count} · Warm: ${cat.warm_count} · Cool: ${cat.cool_count} · Chốt: ${cat.won_count}`}
                >
                  <span>{cat.category}</span>
                  <span className="crm-cat-count">{cat.count}</span>
                </button>
              );
            })}
          </div>
          {categoryFilter && categoryFilter !== '__none__' && (
            <button
              type="button"
              className="btn sm primary"
              style={{ flexShrink: 0 }}
              onClick={() => openAiDispatch(categoryFilter)}
            >
              <Bot style={{ width: 13, height: 13 }} />
              Giao AI xử lý danh mục này
            </button>
          )}
        </div>
      )}

      {/* Main Content */}
      {loading ? (
        <div className="card">
          <p className="muted small">Đang tải hành trình khách hàng CRM...</p>
        </div>
      ) : viewMode === 'kanban' ? (
        <div className="crm-board" role="region" aria-label="Bảng hành trình 6 chặng">
          {stages.map((st) => {
            const colCustomers = filteredCustomers.filter((c) => c.stage_number === st.stage_number);
            const colValue = colCustomers.reduce((s, c) => s + Number(c.estimated_value || 0), 0);
            return (
              <section
                key={st.id}
                className="crm-lane"
                style={{ '--stage-color': st.color || '#0056e0' } as React.CSSProperties}
              >
                <header className="crm-lane-head">
                  <div className="between" style={{ width: '100%' }}>
                    <div className="row" style={{ gap: 7, minWidth: 0 }}>
                      <span className="crm-lane-dot" />
                      <span className="tiny muted strong">Chặng {st.stage_number}</span>
                    </div>
                    <span className="tasks-lane-count">{colCustomers.length}</span>
                  </div>
                  <h2 className="crm-lane-title" title={st.name}>
                    {st.name}
                  </h2>
                  <div className="tiny muted">
                    {colValue > 0 ? formatVndDots(colValue) : 'Chưa phát sinh giá trị'}
                  </div>
                </header>

                <div className="crm-lane-body">
                  {colCustomers.length === 0 ? (
                    <div className="crm-lane-empty">Trống</div>
                  ) : (
                    colCustomers.map((c) => {
                      const src = SOURCE_CHANNEL_META[c.source_channel] || SOURCE_CHANNEL_META.manual;
                      const agent = c.assigned_agent_id ? agentMap.get(c.assigned_agent_id) : undefined;
                      const lead = getCustomerLeadLabel(c.tags);
                      const extraTags = getCustomerExtraTags(c.tags);
                      const cat = (c.category || '').trim();
                      return (
                        <article
                          key={c.id}
                          className="crm-card"
                          onClick={() => openDetail(c.id)}
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              openDetail(c.id);
                            }
                          }}
                        >
                          <div className="between" style={{ gap: 6 }}>
                            <div className="row" style={{ gap: 5 }}>
                              <span className="tasks-code-chip">{c.code}</span>
                              {lead && (
                                <span
                                  className="crm-lead-tag"
                                  style={{
                                    background: LEAD_PALETTE[lead].idleBg,
                                    borderColor: LEAD_PALETTE[lead].idleBorder,
                                    color: LEAD_PALETTE[lead].idleText,
                                  }}
                                >
                                  <span className="crm-lead-dot" style={{ background: LEAD_PALETTE[lead].dot }} />
                                  {lead}
                                </span>
                              )}
                            </div>
                            <span className={`badge ${src.badgeClass}`}>{src.short}</span>
                          </div>
                          <div className="row" style={{ gap: 8, minWidth: 0 }}>
                            {c.avatar_url && <CrmAvatar src={c.avatar_url} name={c.full_name} className="crm-row-avt" />}
                            <h3 className="crm-card-title" style={{ minWidth: 0 }}>{c.full_name}</h3>
                          </div>
                          {(c.phone || c.email) && (
                            <p className="tiny muted truncate">{c.phone || c.email}</p>
                          )}
                          <div className="row wrap" style={{ gap: 5 }}>
                            <span className="tasks-status-chip neutral">
                              {CUSTOMER_TYPE_LABELS[c.customer_type] || c.customer_type}
                            </span>
                            {cat && (
                              <span className="crm-cat-mini" title={`Danh mục: ${cat}`}>
                                <FolderOpen style={{ width: 10, height: 10 }} />
                                {cat}
                              </span>
                            )}
                            {extraTags.slice(0, 2).map((t) => (
                              <span key={t} className="crm-extra-tag">
                                {t}
                              </span>
                            ))}
                            {Number(c.estimated_value) > 0 && (
                              <span className="tasks-status-chip crm-value-chip">
                                {formatVndDots(c.estimated_value)}
                              </span>
                            )}
                          </div>
                          <div className="crm-card-foot between">
                            <span className="row" style={{ gap: 6, minWidth: 0 }}>
                              {agent ? (
                                <>
                                  <AiAvatar name={agent.name} size={20} />
                                  <span className="tiny muted truncate">{agent.name}</span>
                                </>
                              ) : (
                                <span className="tiny muted">Chưa gán AI</span>
                              )}
                            </span>
                            <div
                              className="row"
                              style={{ gap: 2 }}
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                className="iconbtn"
                                title="Lùi 1 chặng"
                                disabled={st.stage_number <= 1}
                                onClick={() => handleMoveStage(c, st.stage_number - 1)}
                                style={{ width: 24, height: 24 }}
                              >
                                <ArrowLeft style={{ width: 12, height: 12 }} />
                              </button>
                              <button
                                type="button"
                                className="iconbtn"
                                title="Sang chặng tiếp theo"
                                disabled={st.stage_number >= stages.length}
                                onClick={() => handleMoveStage(c, st.stage_number + 1)}
                                style={{ width: 24, height: 24 }}
                              >
                                <ArrowRight style={{ width: 12, height: 12 }} />
                              </button>
                            </div>
                          </div>
                        </article>
                      );
                    })
                  )}
                </div>
              </section>
            );
          })}
        </div>
      ) : (
        <section className="zo-panel">
          {filteredCustomers.length === 0 ? (
            <div className="agp-empty">
              Chưa có khách hàng nào phù hợp bộ lọc. Bấm <b>Đồng bộ Zalo &amp; Email</b> hoặc <b>Thêm khách hàng</b>.
            </div>
          ) : (
            <>
            {selectedIds.size > 0 && (
              <div className="crm-bulkbar" role="toolbar" aria-label="Thao tác hàng loạt">
                <strong className="small">Đã chọn {selectedIds.size} khách</strong>
                {selectedIds.size < filteredCustomers.length && (
                  <button type="button" className="btn ghost sm" onClick={selectAllFiltered}>
                    Chọn tất cả {Math.min(filteredCustomers.length, 500)} kết quả lọc
                  </button>
                )}
                <select
                  className="tasks-select"
                  aria-label="Gắn nhãn hàng loạt"
                  disabled={bulkBusy}
                  value=""
                  onChange={(e) => {
                    const v = e.target.value;
                    if (!v) return;
                    const label = (v === '__clear__' ? '' : v) as '' | LeadLabelOption;
                    runBulk(
                      { action: 'set_label', label },
                      label ? `Đã gắn nhãn ${label}` : 'Đã bỏ nhãn Lead'
                    );
                  }}
                >
                  <option value="">Gắn nhãn…</option>
                  <option value="Hot">Hot (Nóng)</option>
                  <option value="Warm">Warm (Ấm)</option>
                  <option value="Cool">Cool (Mát)</option>
                  <option value="__clear__">Bỏ nhãn</option>
                </select>
                <select
                  className="tasks-select"
                  aria-label="Chuyển chặng hàng loạt"
                  disabled={bulkBusy}
                  value=""
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    if (!n) return;
                    const name = stages.find((s) => s.stage_number === n)?.name || `Chặng ${n}`;
                    runBulk({ action: 'set_stage', stage_number: n }, `Đã chuyển sang ${name}`);
                  }}
                >
                  <option value="">Chuyển chặng…</option>
                  {stages.map((s) => (
                    <option key={s.id} value={s.stage_number}>
                      {s.stage_number}. {s.short_name || s.name}
                    </option>
                  ))}
                </select>
                <select
                  className="tasks-select"
                  aria-label="Giao AI phụ trách hàng loạt"
                  disabled={bulkBusy}
                  value=""
                  onChange={(e) => {
                    const v = e.target.value;
                    if (!v) return;
                    runBulk(
                      { action: 'assign', assigned_agent_id: v === '__none__' ? null : v },
                      v === '__none__' ? 'Đã bỏ AI phụ trách' : 'Đã giao AI phụ trách'
                    );
                  }}
                >
                  <option value="">Giao AI…</option>
                  {agents
                    .filter((a) => a.name !== 'AI CEO')
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.role})
                      </option>
                    ))}
                  <option value="__none__">Bỏ AI phụ trách</option>
                </select>
                <button
                  type="button"
                  className="btn sm"
                  disabled={bulkBusy}
                  onClick={() => openAiDispatch(undefined, true)}
                >
                  <Bot style={{ width: 14, height: 14 }} />
                  Giao AI nhóm này
                </button>
                {bulkDeleteArmed ? (
                  <button
                    type="button"
                    className="btn sm danger"
                    disabled={bulkBusy}
                    onClick={() => runBulk({ action: 'delete' }, 'Đã xóa')}
                  >
                    <Trash2 style={{ width: 14, height: 14 }} />
                    Bấm lần nữa để xóa {selectedIds.size} khách
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn ghost sm"
                    disabled={bulkBusy}
                    onClick={() => setBulkDeleteArmed(true)}
                  >
                    <Trash2 style={{ width: 14, height: 14 }} />
                    Xóa
                  </button>
                )}
                <button type="button" className="btn ghost sm" onClick={clearSelection}>
                  <X style={{ width: 14, height: 14 }} />
                  Bỏ chọn
                </button>
              </div>
            )}
            <div className="tablewrap crm-tablewrap">
              <table className="crm-table">
                <colgroup>
                  <col style={{ width: '3%' }} />
                  <col style={{ width: '22%' }} />
                  <col style={{ width: '16%' }} />
                  <col style={{ width: '14%' }} />
                  <col style={{ width: '10%' }} />
                  <col style={{ width: '15%' }} />
                  <col style={{ width: '12%' }} />
                  <col style={{ width: '8%' }} />
                </colgroup>
                <thead>
                  <tr>
                    <th style={{ textAlign: 'center' }}>
                      <input
                        type="checkbox"
                        aria-label="Chọn tất cả khách trong trang"
                        checked={pageAllSelected}
                        ref={(el) => {
                          if (el) el.indeterminate = !pageAllSelected && pageSomeSelected;
                        }}
                        onChange={togglePageSelected}
                      />
                    </th>
                    <th>Khách hàng</th>
                    <th>Liên hệ</th>
                    <th>Nhãn &amp; Danh mục</th>
                    <th>Nguồn</th>
                    <th>Hành trình</th>
                    <th>Giá trị &amp; AI</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {pagedCustomers.map((c) => {
                    const st = stages.find((s) => s.stage_number === c.stage_number);
                    const src = SOURCE_CHANNEL_META[c.source_channel] || SOURCE_CHANNEL_META.manual;
                    const stat = STATUS_META[c.status] || STATUS_META.active;
                    const agent = c.assigned_agent_id ? agentMap.get(c.assigned_agent_id) : undefined;
                    const lead = getCustomerLeadLabel(c.tags);
                    const sourceTitle = getCustomerSourceTitle(c.tags);
                    const extraTags = getCustomerExtraTags(c.tags).filter((t) => t !== sourceTitle);
                    const cat = (c.category || '').trim();
                    return (
                      <tr
                        key={c.id}
                        className={`crm-row ${selectedIds.has(c.id) ? 'selected' : ''}`}
                        onClick={() => openDetail(c.id)}
                      >
                        <td style={{ textAlign: 'center' }} onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            aria-label={`Chọn ${c.full_name}`}
                            checked={selectedIds.has(c.id)}
                            onChange={() => toggleSelected(c.id)}
                          />
                        </td>
                        <td>
                          <div className="row" style={{ gap: 9, minWidth: 0 }}>
                            <CrmAvatar src={c.avatar_url} name={c.full_name} />
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div className="row" style={{ gap: 5, minWidth: 0 }}>
                                <strong className="small truncate" title={c.full_name}>
                                  {c.full_name}
                                </strong>
                                <span className="tasks-code-chip" style={{ flexShrink: 0 }}>
                                  {c.code}
                                </span>
                              </div>
                              <div className="tiny muted truncate" title={c.company_name || formatDateVi(c.created_at)}>
                                {c.company_name ? c.company_name : `Tạo ${formatDateVi(c.created_at)}`}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td>
                          {c.phone || c.email ? (
                            <div style={{ minWidth: 0 }}>
                              {c.phone && <div className="small truncate">{c.phone}</div>}
                              {c.email && (
                                <div className="tiny muted truncate" title={c.email}>
                                  {c.email}
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="tiny muted">Chưa có SĐT / Email</span>
                          )}
                        </td>
                        <td onClick={(e) => e.stopPropagation()}>
                          <div className="stack" style={{ gap: 4, minWidth: 0 }}>
                            <LeadLabelPicker
                              value={lead}
                              name={c.full_name}
                              onChange={(next) => handleSelectLeadLabel(c, next)}
                            />
                            {(cat || extraTags.length > 0) && (
                              <div className="row wrap" style={{ gap: 3, minWidth: 0 }}>
                                {cat && (
                                  <button
                                    type="button"
                                    className="crm-cat-mini"
                                    onClick={() => setCategoryFilter(cat)}
                                    title={`Danh mục: ${cat}`}
                                  >
                                    <FolderOpen style={{ width: 10, height: 10, flexShrink: 0 }} />
                                    <span className="truncate">{cat}</span>
                                  </button>
                                )}
                                {!cat &&
                                  extraTags.slice(0, 1).map((t) => (
                                    <span key={t} className="crm-extra-tag truncate" title={t}>
                                      {t}
                                    </span>
                                  ))}
                              </div>
                            )}
                          </div>
                        </td>
                        <td>
                          <div className="stack" style={{ gap: 2, alignItems: 'flex-start' }}>
                            <span className={`badge ${src.badgeClass}`}>{src.label}</span>
                            {sourceTitle && (
                              <span className="crm-source-title truncate" title={sourceTitle}>
                                {sourceTitle}
                              </span>
                            )}
                            <span className="tiny muted">{CUSTOMER_TYPE_LABELS[c.customer_type]}</span>
                          </div>
                        </td>
                        <td onClick={(e) => e.stopPropagation()}>
                          <div className="stack" style={{ gap: 3, alignItems: 'flex-start' }}>
                            <select
                              className="crm-inline-stage"
                              aria-label={`Chặng hành trình ${c.full_name}`}
                              value={c.stage_number}
                              style={{
                                borderColor: st?.color || 'var(--border)',
                                color: st?.color || 'var(--ink)',
                              }}
                              onChange={(e) => handleMoveStage(c, Number(e.target.value))}
                            >
                              {stages.map((opt) => (
                                <option key={opt.id} value={opt.stage_number}>
                                  {opt.stage_number}. {opt.short_name || opt.name}
                                </option>
                              ))}
                            </select>
                            {c.status !== 'active' && (
                              <span className={`badge ${stat.badgeClass}`}>{stat.label}</span>
                            )}
                          </div>
                        </td>
                        <td>
                          <div className="stack" style={{ gap: 2, minWidth: 0 }}>
                            <span className={Number(c.estimated_value) > 0 ? 'small strong' : 'tiny muted'}>
                              {Number(c.estimated_value) > 0 ? formatVndDots(c.estimated_value) : '—'}
                            </span>
                            {agent ? (
                              <span className="row" style={{ gap: 5, minWidth: 0 }}>
                                <AiAvatar name={agent.name} size={18} />
                                <span className="tiny muted truncate">{agent.name}</span>
                              </span>
                            ) : (
                              <span className="tiny muted">Chưa gán AI</span>
                            )}
                          </div>
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <button type="button" className="btn ghost sm" style={{ padding: '4px 8px' }}>
                            Xem →
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="crm-pager">
              <span className="tiny muted">
                Hiển thị {pageStart + 1}–{Math.min(pageStart + pageSize, filteredCustomers.length)} /{' '}
                {filteredCustomers.length} khách
              </span>
              <div className="row" style={{ gap: 8 }}>
                <select
                  className="tasks-select"
                  aria-label="Số khách mỗi trang"
                  value={pageSize}
                  onChange={(e) => setPageSize(Number(e.target.value))}
                >
                  {[25, 50, 100, 200].map((n) => (
                    <option key={n} value={n}>
                      {n} / trang
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn ghost sm"
                  disabled={safePage <= 1}
                  onClick={() => setPage(safePage - 1)}
                  aria-label="Trang trước"
                >
                  <ChevronLeft style={{ width: 14, height: 14 }} />
                </button>
                <span className="small">
                  Trang {safePage} / {totalPages}
                </span>
                <button
                  type="button"
                  className="btn ghost sm"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage(safePage + 1)}
                  aria-label="Trang sau"
                >
                  <ChevronRight style={{ width: 14, height: 14 }} />
                </button>
              </div>
            </div>
            </>
          )}
        </section>
      )}

      {/* Modal: Khách trùng */}
      <Dialog open={dupOpen} onOpenChange={setDupOpen}>
        <DialogContent
          className="v2-modal-lg"
          title="Khách hàng trùng nhau"
          description="Hệ thống nhóm các hồ sơ trùng SĐT, email hoặc Zalo. Chọn hồ sơ giữ lại, các hồ sơ còn lại sẽ được gộp vào và xóa."
        >
          <div className="crm-dup-body">
            {dupLoading ? (
              <div className="agp-empty">Đang tìm khách trùng…</div>
            ) : dupGroups.length === 0 ? (
              <div className="agp-empty">Không có khách trùng. Dữ liệu CRM đang sạch.</div>
            ) : (
              dupGroups.map((g) => {
                const key = dupKey(g);
                const primaryId = dupPrimary[key];
                const primary = g.customers.find((c) => c.id === primaryId);
                const armed = dupArmed === key;
                const reasonText = g.reasons
                  .map((r) => (r === 'phone' ? 'SĐT' : r === 'email' ? 'Email' : 'Zalo'))
                  .join(' + ');
                return (
                  <div key={key} className="crm-dup-group">
                    <div className="tiny muted">Trùng theo: <strong>{reasonText || '—'}</strong> · {g.customers.length} hồ sơ</div>
                    {g.customers.map((c) => (
                      <label key={c.id} className={`crm-dup-row ${c.id === primaryId ? 'primary' : ''}`}>
                        <input
                          type="radio"
                          name={`dup-${key}`}
                          checked={c.id === primaryId}
                          onChange={() => {
                            setDupPrimary((p) => ({ ...p, [key]: c.id }));
                            setDupArmed(null);
                          }}
                        />
                        <CrmAvatar src={c.avatar_url} name={c.full_name} />
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div className="small strong truncate">
                            {c.full_name} <span className="tasks-code-chip">{c.code}</span>
                          </div>
                          <div className="tiny muted truncate">
                            {[c.phone, c.email, c.company_name].filter(Boolean).join(' · ') || 'Chưa có SĐT / Email'}
                          </div>
                        </div>
                        <span className="tiny muted" style={{ whiteSpace: 'nowrap' }}>
                          {(SOURCE_CHANNEL_META[c.source_channel] || SOURCE_CHANNEL_META.manual).label} ·{' '}
                          {formatDateVi(c.created_at)}
                        </span>
                        {c.id === primaryId && <span className="badge green">Giữ lại</span>}
                      </label>
                    ))}
                    <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
                      <button
                        type="button"
                        className={`btn sm ${armed ? 'danger' : 'primary'}`}
                        disabled={dupMerging || !primary}
                        onClick={() => handleMergeGroup(g)}
                      >
                        <GitMerge style={{ width: 14, height: 14 }} />
                        {armed
                          ? `Bấm lần nữa để gộp ${g.customers.length - 1} hồ sơ vào ${primary?.code}`
                          : `Gộp vào ${primary?.code || '…'}`}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Modal: Thêm khách hàng mới */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent
          className="v2-modal-lg"
          title="Thêm khách hàng mới"
          description="Lưu hồ sơ khách hàng vào CRM và đưa vào bước 1 của hành trình chăm sóc."
        >
          <form className="task-modal-form" onSubmit={handleCreateSubmit}>
            <div className="task-modal-fields">
              <div className="grid2">
                <label className="small strong">
                  Họ tên / Tên doanh nghiệp *
                  <input
                    className="field"
                    required
                    placeholder="Ví dụ: Nguyễn Văn Minh"
                    value={newCustomer.full_name}
                    onChange={(e) => setNewCustomer((p) => ({ ...p, full_name: e.target.value }))}
                  />
                </label>
                <label className="small strong">
                  Số điện thoại
                  <input
                    className="field"
                    placeholder="09xx xxx xxx"
                    value={newCustomer.phone}
                    onChange={(e) => setNewCustomer((p) => ({ ...p, phone: e.target.value }))}
                  />
                </label>
              </div>

              <div className="grid2">
                <label className="small strong">
                  Email
                  <input
                    className="field"
                    type="email"
                    placeholder="khachhang@domain.com"
                    value={newCustomer.email}
                    onChange={(e) => setNewCustomer((p) => ({ ...p, email: e.target.value }))}
                  />
                </label>
                <label className="small strong">
                  Đơn vị / Công ty
                  <input
                    className="field"
                    placeholder="Tên công ty hoặc đội xe..."
                    value={newCustomer.company_name}
                    onChange={(e) => setNewCustomer((p) => ({ ...p, company_name: e.target.value }))}
                  />
                </label>
              </div>

              <div className="grid3">
                <label className="small strong">
                  Phân loại khách
                  <select
                    className="field"
                    value={newCustomer.customer_type}
                    onChange={(e) =>
                      setNewCustomer((p) => ({ ...p, customer_type: e.target.value as CrmCustomerType }))
                    }
                  >
                    <option value="lead">Tiềm năng</option>
                    <option value="driver">Tài xế</option>
                    <option value="passenger">Hành khách</option>
                    <option value="partner">Đối tác</option>
                    <option value="enterprise">Doanh nghiệp</option>
                  </select>
                </label>

                <label className="small strong">
                  Nguồn kênh
                  <select
                    className="field"
                    value={newCustomer.source_channel}
                    onChange={(e) =>
                      setNewCustomer((p) => ({ ...p, source_channel: e.target.value as CrmSourceChannel }))
                    }
                  >
                    <option value="manual">Nhập thủ công</option>
                    <option value="zalo">Zalo</option>
                    <option value="email">Email</option>
                    <option value="facebook">Facebook</option>
                    <option value="tiktok">TikTok</option>
                    <option value="youtube">YouTube</option>
                  </select>
                </label>

                <label className="small strong">
                  Chặng hành trình ban đầu
                  <select
                    className="field"
                    value={newCustomer.stage_number}
                    onChange={(e) => setNewCustomer((p) => ({ ...p, stage_number: Number(e.target.value) }))}
                  >
                    {stages.map((s) => (
                      <option key={s.id} value={s.stage_number}>
                        {s.stage_number}. {s.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="grid2">
                <label className="small strong">
                  AI phụ trách chăm sóc
                  <select
                    className="field"
                    value={newCustomer.assigned_agent_id}
                    onChange={(e) => setNewCustomer((p) => ({ ...p, assigned_agent_id: e.target.value }))}
                  >
                    <option value="">Chưa chỉ định</option>
                    {agents
                      .filter((a) => a.name !== 'AI CEO')
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name} ({a.role})
                        </option>
                      ))}
                  </select>
                </label>
                <label className="small strong">
                  Giá trị kỳ vọng (VNĐ)
                  <input
                    className="field"
                    type="number"
                    min={0}
                    step={50000}
                    placeholder="5000000"
                    value={newCustomer.estimated_value}
                    onChange={(e) => setNewCustomer((p) => ({ ...p, estimated_value: e.target.value }))}
                  />
                </label>
              </div>

              <div className="grid2">
                <div className="small strong">
                  Nhãn Lead (màu theo mức độ)
                  <div className="zalo-lead-pills" style={{ marginTop: 6, gap: 6 }}>
                    {LEAD_LABEL_OPTIONS.map((opt) => {
                      const active = newCustomer.lead_label === opt;
                      const c = LEAD_PALETTE[opt];
                      return (
                        <button
                          key={opt}
                          type="button"
                          className={`zalo-lead-pill ${active ? 'active' : ''}`}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            fontWeight: active ? 700 : 600,
                            background: active ? c.activeBg : c.idleBg,
                            borderColor: active ? c.activeBg : c.idleBorder,
                            color: active ? '#fff' : c.idleText,
                          }}
                          onClick={() =>
                            setNewCustomer((p) => ({ ...p, lead_label: p.lead_label === opt ? '' : opt }))
                          }
                        >
                          <span
                            style={{
                              width: 8,
                              height: 8,
                              borderRadius: '50%',
                              background: active ? '#fff' : c.dot,
                            }}
                          />
                          {opt}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <label className="small strong">
                  Danh mục dữ liệu
                  <input
                    className="field"
                    list="crm-category-datalist"
                    placeholder="Ví dụ: Tài xế Hà Nội T12"
                    value={newCustomer.category}
                    onChange={(e) => setNewCustomer((p) => ({ ...p, category: e.target.value }))}
                  />
                </label>
              </div>

              <div className="grid2">
                <label className="small strong">
                  Nhãn phụ (ngăn cách bằng dấu phẩy)
                  <input
                    className="field"
                    placeholder="VIP, Miền Bắc, Xe 7 chỗ"
                    value={newCustomer.tags}
                    onChange={(e) => setNewCustomer((p) => ({ ...p, tags: e.target.value }))}
                  />
                </label>
                <label className="small strong">
                  Ghi chú nhu cầu
                  <input
                    className="field"
                    placeholder="Nhu cầu cụ thể hoặc lịch hẹn gọi lại..."
                    value={newCustomer.notes}
                    onChange={(e) => setNewCustomer((p) => ({ ...p, notes: e.target.value }))}
                  />
                </label>
              </div>
            </div>

            <div className="v2-modal-foot">
              <button type="button" className="btn" onClick={() => setCreateOpen(false)}>
                Hủy
              </button>
              <button type="submit" className="btn primary" disabled={creating}>
                <Plus className="icon" />
                {creating ? 'Đang lưu...' : 'Lưu khách hàng'}
              </button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <datalist id="crm-category-datalist">
        {categoryOptions.map((cat) => (
          <option key={cat.category} value={cat.category} />
        ))}
      </datalist>

      {/* Modal: Import dữ liệu theo Danh mục */}
      <Dialog open={importOpen} onOpenChange={setImportOpen}>
        <DialogContent
          className="v2-modal-lg"
          title="Import dữ liệu khách hàng theo Danh mục"
          description="Gắn tên Danh mục / Tiêu đề đợt import để lọc và giao AI xử lý đúng tệp dữ liệu bất cứ lúc nào."
        >
          <form className="task-modal-form" onSubmit={handleImportSubmit}>
            <div className="task-modal-fields">
              <div className="grid2">
                <label className="small strong">
                  Tên danh mục / Tiêu đề đợt dữ liệu *
                  <input
                    className="field"
                    required
                    list="crm-category-datalist"
                    placeholder="Ví dụ: Tài xế Hà Nội T12, Khách hỏi thuê xe..."
                    value={importCategory}
                    onChange={(e) => setImportCategory(e.target.value)}
                  />
                </label>
                <label className="small strong">
                  Nhãn Lead mặc định (nếu dòng chưa có)
                  <select
                    className="field"
                    value={importDefaultLabel}
                    onChange={(e) => setImportDefaultLabel(e.target.value as '' | LeadLabelOption)}
                  >
                    <option value="">Không gắn mặc định</option>
                    <option value="Hot">Hot (Đỏ)</option>
                    <option value="Warm">Warm (Cam)</option>
                    <option value="Cool">Cool (Xanh)</option>
                  </select>
                </label>
              </div>

              <div className="grid4">
                <label className="tiny strong">
                  Phân loại khách
                  <select
                    className="field"
                    value={importType}
                    onChange={(e) => setImportType(e.target.value as CrmCustomerType)}
                  >
                    <option value="lead">Tiềm năng</option>
                    <option value="driver">Tài xế</option>
                    <option value="passenger">Hành khách</option>
                    <option value="partner">Đối tác</option>
                    <option value="enterprise">Doanh nghiệp</option>
                  </select>
                </label>
                <label className="tiny strong">
                  Nguồn kênh
                  <select
                    className="field"
                    value={importSource}
                    onChange={(e) => setImportSource(e.target.value as CrmSourceChannel)}
                  >
                    <option value="manual">Import / Thủ công</option>
                    <option value="zalo">Zalo</option>
                    <option value="email">Email</option>
                    <option value="facebook">Facebook</option>
                    <option value="tiktok">TikTok</option>
                    <option value="youtube">YouTube</option>
                  </select>
                </label>
                <label className="tiny strong">
                  Chặng ban đầu
                  <select
                    className="field"
                    value={importStage}
                    onChange={(e) => setImportStage(Number(e.target.value))}
                  >
                    {stages.map((s) => (
                      <option key={s.id} value={s.stage_number}>
                        {s.stage_number}. {s.short_name || s.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="tiny strong">
                  Khi trùng SĐT / Email
                  <select
                    className="field"
                    value={importDupMode}
                    onChange={(e) => setImportDupMode(e.target.value as 'skip' | 'update')}
                  >
                    <option value="skip">Bỏ qua người trùng</option>
                    <option value="update">Cập nhật danh mục &amp; nhãn</option>
                  </select>
                </label>
              </div>

              <div className="v2-sample-box stack" style={{ gap: 8 }}>
                <div className="between wrap" style={{ gap: 8 }}>
                  <div className="row" style={{ gap: 8 }}>
                    <FileSpreadsheet style={{ width: 16, height: 16, color: 'var(--primary)' }} />
                    <strong className="small">Tải tệp CSV / TSV hoặc dán trực tiếp từ Excel</strong>
                    {importFileName && <span className="badge blue">{importFileName}</span>}
                  </div>
                  <div className="row" style={{ gap: 6 }}>
                    <button type="button" className="btn ghost sm" onClick={handleDownloadSampleCsv}>
                      <Download style={{ width: 13, height: 13 }} />
                      Tải file mẫu CSV
                    </button>
                    <input
                      ref={importFileRef}
                      type="file"
                      accept=".csv,.tsv,.txt,text/csv,text/plain"
                      style={{ display: 'none' }}
                      onChange={handleImportFileChange}
                    />
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => importFileRef.current?.click()}
                    >
                      <Upload style={{ width: 13, height: 13 }} />
                      Chọn tệp CSV/TXT
                    </button>
                  </div>
                </div>
                <textarea
                  className="field"
                  rows={5}
                  placeholder={
                    'Dán bảng từ Excel/Google Sheets hoặc nhập mỗi dòng 1 khách:\nHọ tên, Số điện thoại, Email, Công ty, Nhãn (Hot/Warm/Cool), Ghi chú\nNguyễn Văn An, 0901234567, an@gmail.com, Đội xe Bắc, Hot, Cần 5 xe'
                  }
                  value={importRawText}
                  onChange={(e) => setImportRawText(e.target.value)}
                />
                <div className="between">
                  <span className="tiny muted">
                    Hỗ trợ cột ngăn cách bằng dấu phẩy (,), chấm phẩy (;) hoặc Tab (copy từ Excel).
                  </span>
                  <strong className="tiny" style={{ color: parsedImportRows.length ? '#15803d' : 'var(--muted)' }}>
                    Đã nhận diện: {parsedImportRows.length} khách hàng
                  </strong>
                </div>
              </div>

              {parsedImportRows.length > 0 && (
                <div className="crm-import-preview">
                  <table className="crm-preview-table">
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>Họ tên</th>
                        <th>SĐT</th>
                        <th>Email</th>
                        <th>Đơn vị</th>
                        <th>Nhãn</th>
                      </tr>
                    </thead>
                    <tbody>
                      {parsedImportRows.slice(0, 6).map((r, idx) => {
                        const effLabel = normalizeLeadInput(r.lead_label) || importDefaultLabel;
                        return (
                          <tr key={`${r.full_name}-${idx}`}>
                            <td className="muted">{idx + 1}</td>
                            <td>
                              <strong>{r.full_name}</strong>
                            </td>
                            <td>{r.phone || '—'}</td>
                            <td>{r.email || '—'}</td>
                            <td>{r.company_name || '—'}</td>
                            <td>
                              {effLabel ? (
                                <span
                                  className="crm-lead-tag"
                                  style={{
                                    background: LEAD_PALETTE[effLabel].idleBg,
                                    borderColor: LEAD_PALETTE[effLabel].idleBorder,
                                    color: LEAD_PALETTE[effLabel].idleText,
                                  }}
                                >
                                  {effLabel}
                                </span>
                              ) : (
                                '—'
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  {parsedImportRows.length > 6 && (
                    <div className="tiny muted" style={{ padding: '6px 10px' }}>
                      ... và {parsedImportRows.length - 6} dòng khác.
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="v2-modal-foot">
              <button type="button" className="btn" onClick={() => setImportOpen(false)}>
                Hủy
              </button>
              <button
                type="submit"
                className="btn primary"
                disabled={importing || !importCategory.trim() || parsedImportRows.length === 0}
              >
                <Upload className="icon" />
                {importing ? 'Đang import...' : `Import ${parsedImportRows.length || ''} khách hàng`}
              </button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Modal: Giao AI xử lý theo Danh mục CRM */}
      <Dialog open={aiOpen} onOpenChange={setAiOpen}>
        <DialogContent
          className="v2-modal-lg"
          title="Giao AI xử lý dữ liệu CRM theo Danh mục"
          description="AI CEO sẽ tiếp nhận đúng tệp khách hàng thuộc danh mục anh chọn, phân tích và lập kế hoạch hành động trình anh duyệt."
        >
          <form className="task-modal-form" onSubmit={handleAiDispatchSubmit}>
            <div className="task-modal-fields">
              {aiSelectedIds && (
                <div className="row between" style={{ gap: 8, padding: '8px 10px', background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: 8 }}>
                  <span className="small strong">Đang giao cho {aiSelectedIds.length} khách đã chọn trong bảng.</span>
                  <button type="button" className="btn ghost sm" onClick={() => setAiSelectedIds(null)}>
                    Dùng theo danh mục
                  </button>
                </div>
              )}
              <div className="grid2" style={aiSelectedIds ? { opacity: 0.5, pointerEvents: 'none' } : undefined}>
                <label className="small strong">
                  Chọn danh mục dữ liệu cần xử lý
                  <select
                    className="field"
                    value={aiCategory}
                    onChange={(e) => {
                      const nextCat = e.target.value;
                      setAiCategory(nextCat);
                      setAiInstruction(buildDefaultAiInstruction(nextCat, aiLabelScope));
                    }}
                  >
                    <option value="">Toàn bộ khách hàng CRM ({customers.length})</option>
                    {categoryOptions.map((cat) => (
                      <option key={cat.category} value={cat.category}>
                        {cat.category} ({cat.count} khách)
                      </option>
                    ))}
                  </select>
                </label>
                <label className="small strong">
                  Lọc thêm theo nhãn Lead (tuỳ chọn)
                  <select
                    className="field"
                    value={aiLabelScope}
                    onChange={(e) => {
                      const nextScope = e.target.value as '' | LeadLabelOption;
                      setAiLabelScope(nextScope);
                      setAiInstruction(buildDefaultAiInstruction(aiCategory, nextScope));
                    }}
                  >
                    <option value="">Tất cả nhãn (Hot / Warm / Cool)</option>
                    <option value="Hot">Chỉ khách Hot</option>
                    <option value="Warm">Chỉ khách Warm</option>
                    <option value="Cool">Chỉ khách Cool</option>
                  </select>
                </label>
              </div>

              <label className="small strong">
                Yêu cầu giao cho AI CEO
                <textarea
                  className="field"
                  rows={4}
                  required
                  value={aiInstruction}
                  onChange={(e) => setAiInstruction(e.target.value)}
                />
              </label>

              <div className="tiny muted">
                Gợi ý: Khi gửi lệnh, hệ thống sẽ tự đính kèm tên danh mục &amp; danh sách mẫu khách hàng để AI CEO lập kế hoạch giao các phòng ban (Sale / Marketing) thực hiện và trình anh phê duyệt trước khi gửi tin.
              </div>
            </div>

            <div className="v2-modal-foot">
              <button type="button" className="btn" onClick={() => setAiOpen(false)}>
                Hủy
              </button>
              <button type="submit" className="btn primary" disabled={aiSending}>
                <Bot className="icon" />
                {aiSending ? 'Đang gửi lệnh...' : 'Gửi lệnh & mở AI CEO'}
              </button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Slide-Over Customer 360° Drawer */}
      {selectedId && (
        <div
          className="v2-drawer-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Hồ sơ khách hàng 360 độ"
          onClick={() => setSelectedId(null)}
        >
          <section className="v2-drawer crm-drawer" onClick={(e) => e.stopPropagation()}>
            {detailLoading || !detail ? (
              <div className="stack" style={{ gap: 12 }}>
                <div className="between">
                  <h2>Đang tải hồ sơ 360°...</h2>
                  <button type="button" className="iconbtn" aria-label="Đóng" onClick={() => setSelectedId(null)}>
                    <X className="icon" />
                  </button>
                </div>
                <p className="muted small">Đang đồng bộ lịch sử tương tác...</p>
              </div>
            ) : (
              <>
                {/* Drawer Header */}
                <div className="between" style={{ gap: 12, paddingBottom: 12, borderBottom: '1px solid var(--border)' }}>
                  <div className="row" style={{ gap: 12, minWidth: 0 }}>
                    <CrmAvatar src={detail.avatar_url} name={detail.full_name} className="avatar" />
                    <div style={{ minWidth: 0 }}>
                      <div className="row" style={{ gap: 6 }}>
                        <span className="tasks-code-chip">{detail.code}</span>
                        <span className={`badge ${SOURCE_CHANNEL_META[detail.source_channel]?.badgeClass || 'neutral'}`}>
                          {SOURCE_CHANNEL_META[detail.source_channel]?.label || detail.source_channel}
                        </span>
                        <span className={`badge ${STATUS_META[detail.status]?.badgeClass || 'blue'}`}>
                          {STATUS_META[detail.status]?.label || detail.status}
                        </span>
                      </div>
                      <h2 style={{ marginTop: 4, fontSize: 18 }}>{detail.full_name}</h2>
                    </div>
                  </div>
                  <button type="button" className="iconbtn" aria-label="Đóng" onClick={() => setSelectedId(null)}>
                    <X className="icon" />
                  </button>
                </div>

                {/* 6-Stage Journey Stepper */}
                <div className="v2-sample-box">
                  <div className="between" style={{ marginBottom: 8 }}>
                    <strong className="small">Hành trình khách hàng (bấm để chuyển chặng)</strong>
                    <span className="tiny muted">Chặng {detail.stage_number}/{stages.length}</span>
                  </div>
                  <div className="crm-stepper">
                    {stages.map((st) => {
                      const isCurrent = detail.stage_number === st.stage_number;
                      const isPassed = detail.stage_number > st.stage_number;
                      return (
                        <button
                          key={st.id}
                          type="button"
                          className={`crm-step-pill ${isCurrent ? 'current' : ''} ${isPassed ? 'passed' : ''}`}
                          style={{ '--stage-color': st.color || '#0056e0' } as React.CSSProperties}
                          onClick={() => handleMoveStage(detail, st.stage_number)}
                        >
                          <span className="crm-step-idx">{st.stage_number}</span>
                          <span>{st.short_name || st.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Quick Lead Label & Category Box (Syncs 2-way with Zalo) */}
                <div className="v2-sample-box">
                  <div className="between" style={{ marginBottom: 6 }}>
                    <strong className="small row" style={{ gap: 6 }}>
                      <Tag style={{ width: 14, height: 14 }} />
                      Nhãn Lead &amp; Danh mục
                    </strong>
                    {detail.category && (
                      <span className="crm-cat-mini">
                        <FolderOpen style={{ width: 11, height: 11 }} />
                        {detail.category}
                      </span>
                    )}
                  </div>
                  <div className="zalo-lead-pills" style={{ gap: 8, marginTop: 4 }}>
                    {LEAD_LABEL_OPTIONS.map((opt) => {
                      const active = getCustomerLeadLabel(detail.tags) === opt;
                      const c = LEAD_PALETTE[opt];
                      return (
                        <button
                          key={opt}
                          type="button"
                          className={`zalo-lead-pill ${active ? 'active' : ''}`}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            fontWeight: active ? 700 : 600,
                            background: active ? c.activeBg : c.idleBg,
                            borderColor: active ? c.activeBg : c.idleBorder,
                            color: active ? '#fff' : c.idleText,
                            boxShadow: active ? '0 2px 8px rgba(15, 23, 42, 0.16)' : undefined,
                          }}
                          onClick={() => handleToggleLeadLabel(detail, opt)}
                        >
                          <span
                            style={{
                              width: 8,
                              height: 8,
                              borderRadius: '50%',
                              background: active ? '#fff' : c.dot,
                            }}
                          />
                          {opt}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Log New Interaction */}
                <form className="v2-sample-box stack" style={{ gap: 8 }} onSubmit={handleAddActivity}>
                  <strong className="small">Ghi nhận tương tác mới</strong>
                  <div className="row" style={{ gap: 8 }}>
                    <select
                      className="field"
                      style={{ width: 145 }}
                      value={activityForm.activity_type}
                      onChange={(e) =>
                        setActivityForm((p) => ({ ...p, activity_type: e.target.value as CrmActivityType }))
                      }
                    >
                      <option value="call">Cuộc gọi</option>
                      <option value="zalo">Nhắn Zalo</option>
                      <option value="email">Gửi Email</option>
                      <option value="social">Mạng xã hội</option>
                      <option value="note">Ghi chú</option>
                    </select>
                    <input
                      className="field grow"
                      required
                      placeholder="Tiêu đề tương tác (vd: Đã gọi tư vấn gói cước)..."
                      value={activityForm.title}
                      onChange={(e) => setActivityForm((p) => ({ ...p, title: e.target.value }))}
                    />
                  </div>
                  <div className="row" style={{ gap: 8 }}>
                    <input
                      className="field grow"
                      placeholder="Chi tiết trao đổi, phản hồi của khách hàng..."
                      value={activityForm.content}
                      onChange={(e) => setActivityForm((p) => ({ ...p, content: e.target.value }))}
                    />
                    <button type="submit" className="btn primary sm" disabled={addingActivity}>
                      {addingActivity ? 'Đang lưu...' : 'Ghi nhận'}
                    </button>
                  </div>
                </form>

                {/* Journey Timeline */}
                <div>
                  <div className="between" style={{ marginBottom: 8 }}>
                    <strong className="small">Dòng thời gian hành trình ({detail.activities?.length || 0})</strong>
                    {detail.last_contacted_at && (
                      <span className="tiny muted">
                        Liên hệ cuối: {formatTimeVi(detail.last_contacted_at)} · {formatDateVi(detail.last_contacted_at)}
                      </span>
                    )}
                  </div>
                  <div className="crm-timeline">
                    {(!detail.activities || detail.activities.length === 0) ? (
                      <p className="tiny muted">Chưa có lịch sử tương tác nào.</p>
                    ) : (
                      detail.activities.map((act) => {
                        const meta = ACTIVITY_TYPE_META[act.activity_type] || ACTIVITY_TYPE_META.note;
                        const Icon = meta.icon;
                        return (
                          <div key={act.id} className="crm-timeline-item">
                            <span className="crm-timeline-ico">
                              <Icon className="icon" />
                            </span>
                            <div className="crm-timeline-body">
                              <div className="between" style={{ gap: 8 }}>
                                <strong className="small">{act.title}</strong>
                                <span className="tiny muted" style={{ whiteSpace: 'nowrap' }}>
                                  {formatTimeVi(act.created_at)} · {formatDateVi(act.created_at)}
                                </span>
                              </div>
                              {act.content && <p className="tiny muted" style={{ marginTop: 2 }}>{act.content}</p>}
                              <div className="tiny muted" style={{ marginTop: 2 }}>
                                {meta.label} · Bởi {act.actor || 'Hệ thống'}
                              </div>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>

                {/* Editable Customer Info */}
                <form className="stack" style={{ gap: 10, paddingTop: 12, borderTop: '1px solid var(--border)' }} onSubmit={handleSaveEdit}>
                  <strong className="small">Thông tin chi tiết khách hàng</strong>
                  <div className="grid2">
                    <label className="tiny strong">
                      Họ tên
                      <input
                        className="field"
                        required
                        value={editForm.full_name}
                        onChange={(e) => setEditForm((p) => ({ ...p, full_name: e.target.value }))}
                      />
                    </label>
                    <label className="tiny strong">
                      Trạng thái
                      <select
                        className="field"
                        value={editForm.status}
                        onChange={(e) =>
                          setEditForm((p) => ({ ...p, status: e.target.value as CrmCustomerStatus }))
                        }
                      >
                        <option value="active">Đang chăm sóc</option>
                        <option value="won">Đã chốt thành công</option>
                        <option value="lost">Ngừng theo dõi</option>
                      </select>
                    </label>
                  </div>

                  <div className="grid2">
                    <label className="tiny strong">
                      Số điện thoại
                      <input
                        className="field"
                        value={editForm.phone}
                        onChange={(e) => setEditForm((p) => ({ ...p, phone: e.target.value }))}
                      />
                    </label>
                    <label className="tiny strong">
                      Email
                      <input
                        className="field"
                        value={editForm.email}
                        onChange={(e) => setEditForm((p) => ({ ...p, email: e.target.value }))}
                      />
                    </label>
                  </div>

                  <div className="grid2">
                    <label className="tiny strong">
                      <span className="row" style={{ gap: 4 }}>
                        <Building2 style={{ width: 12, height: 12 }} />
                        Công ty / Đội xe
                      </span>
                      <input
                        className="field"
                        value={editForm.company_name}
                        onChange={(e) => setEditForm((p) => ({ ...p, company_name: e.target.value }))}
                      />
                    </label>
                    <label className="tiny strong">
                      Giá trị kỳ vọng (VNĐ)
                      <input
                        className="field"
                        type="number"
                        min={0}
                        value={editForm.estimated_value}
                        onChange={(e) => setEditForm((p) => ({ ...p, estimated_value: e.target.value }))}
                      />
                    </label>
                  </div>

                  <div className="grid2">
                    <label className="tiny strong">
                      Phân loại
                      <select
                        className="field"
                        value={editForm.customer_type}
                        onChange={(e) =>
                          setEditForm((p) => ({ ...p, customer_type: e.target.value as CrmCustomerType }))
                        }
                      >
                        <option value="lead">Tiềm năng</option>
                        <option value="driver">Tài xế</option>
                        <option value="passenger">Hành khách</option>
                        <option value="partner">Đối tác</option>
                        <option value="enterprise">Doanh nghiệp</option>
                      </select>
                    </label>
                    <label className="tiny strong">
                      AI phụ trách
                      <select
                        className="field"
                        value={editForm.assigned_agent_id}
                        onChange={(e) => setEditForm((p) => ({ ...p, assigned_agent_id: e.target.value }))}
                      >
                        <option value="">Chưa gán</option>
                        {agents
                          .filter((a) => a.name !== 'AI CEO')
                          .map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name}
                            </option>
                          ))}
                      </select>
                    </label>
                  </div>

                  <div className="grid2">
                    <label className="tiny strong">
                      <span className="row" style={{ gap: 4 }}>
                        <CalendarClock style={{ width: 12, height: 12 }} />
                        Hẹn chăm sóc tiếp theo
                      </span>
                      <input
                        className="field"
                        type="date"
                        value={editForm.next_follow_up_at}
                        onChange={(e) => setEditForm((p) => ({ ...p, next_follow_up_at: e.target.value }))}
                      />
                    </label>
                    <label className="tiny strong">
                      Nguồn kênh
                      <select
                        className="field"
                        value={editForm.source_channel}
                        onChange={(e) =>
                          setEditForm((p) => ({ ...p, source_channel: e.target.value as CrmSourceChannel }))
                        }
                      >
                        <option value="manual">Nhập thủ công</option>
                        <option value="zalo">Zalo</option>
                        <option value="email">Email</option>
                        <option value="facebook">Facebook</option>
                        <option value="tiktok">TikTok</option>
                        <option value="youtube">YouTube</option>
                      </select>
                    </label>
                  </div>

                  <div className="grid2">
                    <label className="tiny strong">
                      Địa chỉ
                      <input
                        className="field"
                        placeholder="Số nhà, đường, quận/huyện, tỉnh/thành"
                        value={editForm.address}
                        onChange={(e) => setEditForm((p) => ({ ...p, address: e.target.value }))}
                      />
                    </label>
                    <label className="tiny strong">
                      Ngành nghề
                      <input
                        className="field"
                        placeholder="Ví dụ: Tài xế công nghệ"
                        value={editForm.industry}
                        onChange={(e) => setEditForm((p) => ({ ...p, industry: e.target.value }))}
                      />
                    </label>
                  </div>

                  <div className="grid2">
                    <label className="tiny strong">
                      Danh mục dữ liệu
                      <input
                        className="field"
                        list="crm-category-datalist"
                        placeholder="Ví dụ: Tài xế Hà Nội T12"
                        value={editForm.category}
                        onChange={(e) => setEditForm((p) => ({ ...p, category: e.target.value }))}
                      />
                    </label>
                    <label className="tiny strong">
                      Nhãn phụ (cách bằng dấu phẩy)
                      <input
                        className="field"
                        placeholder="VIP, Miền Bắc..."
                        value={editForm.tags}
                        onChange={(e) => setEditForm((p) => ({ ...p, tags: e.target.value }))}
                      />
                    </label>
                  </div>

                  <label className="tiny strong">
                    Ghi chú
                    <textarea
                      className="field"
                      rows={2}
                      value={editForm.notes}
                      onChange={(e) => setEditForm((p) => ({ ...p, notes: e.target.value }))}
                    />
                  </label>

                  <div className="between" style={{ paddingTop: 6 }}>
                    <button
                      type="button"
                      className={`btn sm ${confirmDelete ? 'danger' : 'ghost'}`}
                      onClick={handleDeleteCustomer}
                    >
                      <Trash2 style={{ width: 13, height: 13 }} />
                      {confirmDelete ? 'Bấm lần nữa để xóa' : 'Xóa khách'}
                    </button>
                    <button type="submit" className="btn primary sm" disabled={savingEdit}>
                      {savingEdit ? 'Đang lưu...' : 'Lưu cập nhật'}
                    </button>
                  </div>
                </form>
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
