import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Building2,
  Download,
  FileSpreadsheet,
  Info,
  Loader2,
  LogIn,
  Megaphone,
  MessageCircle,
  Radar,
  RefreshCw,
  Search,
  ShieldAlert,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/context/ToastContext';
import { ZaloNavTabs, ZALO_TASK_TYPE_LABELS } from '@/components/ZaloNavTabs';
import {
  DateRangeFilter,
  INITIAL_DATE_RANGE,
  isDateRangeActive,
  matchesDateRange,
  type DateRangeValue,
} from '@/components/DateRangeFilter';
import { getInitials, normalizeVi } from '@/lib/utils';
import { ZaloMediaPicker } from '@/components/ZaloMediaPicker';
import { ZaloMessageSplitTools } from '@/components/ZaloMessageSplitPreview';
import { ZaloJoinGroupStudio } from '@/components/ZaloJoinGroupStudio';
import { ZaloRadarHunterStudio } from '@/components/ZaloRadarHunterStudio';
import '../email/email-campaigns.css';
import type {
  CrmCustomer,
  CrmCustomerType,
  CrmPipelineStage,
  CrmSourceChannel,
  ZaloAccount,
  ZaloAiSource,
  ZaloCampaignTarget,
  ZaloGroup,
  ZaloGroupMember,
  ZaloGroupMembersMeta,
  ZaloCampaignMedia,
  ZaloLead,
  ZaloTaskType,
} from '@/types';

type TargetSourceMode = 'contacts' | 'directory' | 'crm' | 'groups' | 'manual' | 'group_members' | 'group_links' | 'from_account_groups';

// Nguồn đối tượng phù hợp từng loại chiến dịch
const SOURCES_BY_TASK: Record<ZaloTaskType, TargetSourceMode[]> = {
  // Kết bạn: người CHƯA là bạn -> lấy từ Danh bạ Đối Tác, CRM, tệp Excel hoặc thành viên nhóm
  friend: ['directory', 'crm', 'manual', 'group_members'],
  message: ['contacts', 'directory', 'crm', 'manual'],
  // Tương tác nhóm: chọn nhóm -> chọn thành viên -> nhắn tin hoặc kết bạn
  group: ['group_members'],
  post: ['groups'],
  join_group: ['group_links', 'from_account_groups'],
};

const SOURCE_HINT: Record<ZaloTaskType, string> = {
  friend: 'Người chưa kết bạn: lấy từ Danh bạ Đối Tác (SĐT di động), CRM, tệp Excel hoặc thành viên nhóm.',
  message: 'Lấy từ danh bạ Zalo, Danh bạ Đối Tác (người lạ), CRM hoặc tệp Excel.',
  group: 'Chọn nhóm, tích thành viên rồi chọn nhắn tin hoặc kết bạn.',
  post: 'Chỉ hiện nhóm cho phép đăng bài.',
  join_group: 'Dán link nhóm, tải tệp hoặc lấy link mời từ nick khác.',
};

function extractZaloGroupLinks(raw: string): string[] {
  const matches = String(raw || '').match(/https?:\/\/(?:www\.)?zalo\.me\/g\/[a-zA-Z0-9_-]+/gi) || [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of matches) {
    const clean = m.replace(/^http:\/\//i, 'https://');
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

const PHONE_RE = /(?:\+84|84|0)(?:3|5|7|8|9)\d{8}/;

/** Đổi bảng (Excel/CSV) thành các dòng "SĐT - Tên" hoặc "UID - Tên". */
function rowsToTargetLines(rows: string[][]): string[] {
  const clean = rows.filter((r) => r.some((c) => c));
  if (clean.length === 0) return [];
  const norm = (v: string) => normalizeVi(v || '').toLowerCase();
  const header = clean[0].map(norm);
  let phoneCol = header.findIndex((h) => /(sdt|so dien thoai|dien thoai|phone|mobile|so dt)/.test(h));
  let uidCol = header.findIndex((h) => /(uid|zalo id|ma zalo)/.test(h));
  let nameCol = header.findIndex((h) => /(ho ten|ho va ten|ten|name|khach hang)/.test(h) && !/(zalo id|uid)/.test(h));
  const hasHeader = phoneCol >= 0 || uidCol >= 0 || nameCol >= 0;
  const body = hasHeader ? clean.slice(1) : clean;
  if (phoneCol < 0 && uidCol < 0) {
    // Không có tiêu đề: tự tìm cột chứa SĐT
    const width = Math.max(...body.map((r) => r.length));
    for (let c = 0; c < width && phoneCol < 0; c++) {
      if (body.some((r) => PHONE_RE.test((r[c] || '').replace(/[\s.-]/g, '')))) phoneCol = c;
    }
    for (let c = 0; c < width && uidCol < 0; c++) {
      if (c !== phoneCol && body.some((r) => /^\d{12,22}$/.test(r[c] || ''))) uidCol = c;
    }
  }
  if (nameCol < 0) {
    const width = Math.max(...body.map((r) => r.length));
    for (let c = 0; c < width; c++) {
      if (c === phoneCol || c === uidCol) continue;
      if (body.some((r) => /[a-zA-ZÀ-ỹ]/.test(r[c] || ''))) {
        nameCol = c;
        break;
      }
    }
  }
  const out: string[] = [];
  for (const r of body) {
    const name = nameCol >= 0 ? (r[nameCol] || '').trim() : '';
    let phone = phoneCol >= 0 ? (r[phoneCol] || '').replace(/[\s.-]/g, '') : '';
    // Excel hay làm mất số 0 đầu: 912345678 -> 0912345678
    if (/^[35789]\d{8}$/.test(phone)) phone = `0${phone}`;
    const pm = PHONE_RE.exec(phone);
    const uid = uidCol >= 0 ? (r[uidCol] || '').trim() : '';
    if (pm) out.push(name ? `${pm[0].replace(/^(\+84|84)/, '0')} - ${name}` : pm[0].replace(/^(\+84|84)/, '0'));
    else if (/^\d{8,22}$/.test(uid)) out.push(name ? `${uid} - ${name}` : uid);
  }
  return out;
}

function downloadTargetTemplate() {
  const csv = '\uFEFFSố điện thoại,Họ tên\n0912345678,Nguyễn Văn A\n0987654321,Trần Thị B\n';
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'mau-danh-sach-zalo.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const CRM_CHANNEL_LABELS: Record<CrmSourceChannel, string> = {
  zalo: 'Zalo',
  email: 'Email',
  facebook: 'Facebook',
  tiktok: 'TikTok',
  youtube: 'YouTube',
  manual: 'Nhập thủ công',
};

const CRM_TYPE_LABELS: Record<CrmCustomerType, string> = {
  driver: 'Tài xế',
  passenger: 'Hành khách',
  partner: 'Đối tác',
  enterprise: 'Doanh nghiệp',
  lead: 'Tiềm năng',
};

function getCrmLeadLabel(tags: string[] | undefined): 'Hot' | 'Warm' | 'Cool' | '' {
  for (const t of tags || []) {
    const low = t.trim().toLowerCase();
    if (low === 'hot') return 'Hot';
    if (low === 'warm') return 'Warm';
    if (low === 'cool') return 'Cool';
  }
  return '';
}

function getCrmExtraTags(tags: string[] | undefined): string[] {
  return (tags || []).filter((t) => !['hot', 'warm', 'cool'].includes(t.trim().toLowerCase()));
}

function ZaloContactAvatar({ src, name }: { src?: string | null; name: string }) {
  const [failed, setFailed] = useState(false);
  if (src && !failed) {
    return (
      <span className="zalo-contact-avatar">
        <img
          src={src}
          alt={name}
          referrerPolicy="no-referrer"
          loading="lazy"
          onError={() => setFailed(true)}
        />
      </span>
    );
  }
  return <span className="zalo-contact-avatar is-fallback">{getInitials(name || 'Z')}</span>;
}

function genderLabel(gender?: number): string {
  if (gender === 0) return 'Nam';
  if (gender === 1) return 'Nữ';
  return '';
}

const STEPS = [
  'Loại tác vụ',
  'Đối tượng',
  'Nội dung',
  'Tài khoản & lịch',
  'Xem lại & duyệt',
];

export function ZaloCreateCampaignPage() {
  const navigate = useNavigate();
  const messageTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [searchParams] = useSearchParams();
  const { showToast } = useToast();

  const rawTaskParam = searchParams.get('task') || '';
  const initialTask = (['friend', 'message', 'group', 'post', 'join_group'].includes(rawTaskParam)
    ? rawTaskParam
    : 'message') as ZaloTaskType;

  const [step, setStep] = useState(0);
  const [accounts, setAccounts] = useState<ZaloAccount[]>([]);
  const [groups, setGroups] = useState<ZaloGroup[]>([]);
  const [contacts, setContacts] = useState<ZaloLead[]>([]);
  const [crmCustomers, setCrmCustomers] = useState<CrmCustomer[]>([]);
  const [crmStages, setCrmStages] = useState<CrmPipelineStage[]>([]);
  const [aiSources, setAiSources] = useState<ZaloAiSource[]>([]);
  const [submitting, setSubmitting] = useState(false);

  // Step 1
  const [title, setTitle] = useState('');
  const [taskType, setTaskType] = useState<ZaloTaskType>(initialTask);
  const [pendingCategory, setPendingCategory] = useState<'radar' | null>(() =>
    rawTaskParam === 'radar' ? 'radar' : null
  );

  // Tham gia nhóm Zalo (join_group)
  const [joinLinksText, setJoinLinksText] = useState('');
  const [joinPreviews, setJoinPreviews] = useState<
    Array<{
      link: string;
      valid: boolean;
      group_id: string | null;
      name: string;
      total_member: number;
      avatar: string | null;
      already_member: boolean;
      error?: string;
    }>
  >([]);
  const [joinPreviewLoading, setJoinPreviewLoading] = useState(false);
  const [joinSourceAccId, setJoinSourceAccId] = useState('');
  const [joinSourceGroupIds, setJoinSourceGroupIds] = useState<string[]>([]);
  const [joinFetchingInvite, setJoinFetchingInvite] = useState(false);
  const [joinGroupNote, setJoinGroupNote] = useState('');

  // Step 2: Targets
  const [targetSourceMode, setTargetSourceMode] = useState<TargetSourceMode>(SOURCES_BY_TASK[initialTask][0]);

  // Nguồn Danh bạ Đối Tác (SĐT di động VN đã lọc sạch máy bàn/tổng đài, phân loại theo Ngành × Tỉnh/Miền)
  const [dirFacets, setDirFacets] = useState<{
    total_businesses_with_mobile: number;
    by_industry: { name: string; count: number }[];
    by_province: { name: string; region: string; count: number }[];
    by_region: { name: string; count: number }[];
  } | null>(null);
  const [dirIndustry, setDirIndustry] = useState('');
  const [dirLocation, setDirLocation] = useState(''); // '' | 'region:Miền Bắc' | 'province:Hà Nội'
  const [dirLimit, setDirLimit] = useState(initialTask === 'friend' ? 50 : 100);
  const [dirTakeAll, setDirTakeAll] = useState(true);
  const [dirExcludeFriends, setDirExcludeFriends] = useState(initialTask === 'friend');
  const [dirExcludeDays, setDirExcludeDays] = useState(14);
  const [dirLoading, setDirLoading] = useState(false);
  const [dirTotalMatched, setDirTotalMatched] = useState(0);
  const [dirTargets, setDirTargets] = useState<
    {
      phone: string;
      name: string;
      company: string;
      industry_group: string;
      province: string;
      has_zalo_url: boolean;
    }[]
  >([]);

  useEffect(() => {
    api
      .zaloDirectoryFacets()
      .then((f) => setDirFacets(f))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (taskType === 'friend') {
      setDirExcludeFriends(true);
    }
  }, [taskType]);

  useEffect(() => {
    if (targetSourceMode !== 'directory') return;
    let cancelled = false;
    setDirLoading(true);
    const province = dirLocation.startsWith('province:') ? dirLocation.slice('province:'.length) : undefined;
    const region = dirLocation.startsWith('region:') ? dirLocation.slice('region:'.length) : undefined;
    api
      .zaloDirectoryTargets({
        industry: dirIndustry || undefined,
        province,
        region,
        limit: dirTakeAll ? 0 : Math.max(1, Math.min(10_000, Number(dirLimit) || 50)),
        excludeFriends: dirExcludeFriends,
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
  }, [targetSourceMode, dirIndustry, dirLocation, dirLimit, dirTakeAll, dirExcludeFriends, dirExcludeDays]);
  // Kết bạn từ thành viên nhóm
  const [gmGroupKey, setGmGroupKey] = useState('');
  const [gmMembers, setGmMembers] = useState<ZaloGroupMember[]>([]);
  const [gmMeta, setGmMeta] = useState<ZaloGroupMembersMeta | null>(null);
  const [groupVis, setGroupVis] = useState<Record<string, { locked: boolean; total: number; visible: number }> | null>(null);
  const [gmLoading, setGmLoading] = useState(false);
  const [gmError, setGmError] = useState('');
  const [gmQuery, setGmQuery] = useState('');
  const [gmHideFriends, setGmHideFriends] = useState(true);
  const [gmAction, setGmAction] = useState<'message' | 'friend'>('message');
  const [pickedMembers, setPickedMembers] = useState<Record<string, ZaloCampaignTarget>>({});
  const [fileInfo, setFileInfo] = useState('');
  const [selectedGroupIds, setSelectedGroupIds] = useState<string[]>([]);
  const [groupQuery, setGroupQuery] = useState('');
  const [groupAccountFilter, setGroupAccountFilter] = useState('');
  const [groupOnlySelected, setGroupOnlySelected] = useState(false);
  const [selectedContactKeys, setSelectedContactKeys] = useState<string[]>([]);
  const [contactQuery, setContactQuery] = useState('');
  const [contactAccountFilter, setContactAccountFilter] = useState('');
  const [contactSourceFilter, setContactSourceFilter] = useState<'' | 'friend' | 'conversation'>('');
  const [selectedCrmIds, setSelectedCrmIds] = useState<string[]>([]);
  const [crmQuery, setCrmQuery] = useState('');
  const [crmSourceFilter, setCrmSourceFilter] = useState('');
  const [crmTypeFilter, setCrmTypeFilter] = useState('');
  const [crmStageFilter, setCrmStageFilter] = useState('');
  const [crmLabelFilter, setCrmLabelFilter] = useState('');
  const [crmCategoryFilter, setCrmCategoryFilter] = useState('');
  const [crmDateRange, setCrmDateRange] = useState<DateRangeValue>(INITIAL_DATE_RANGE);
  const [targetsText, setTargetsText] = useState('');
  const [consentChecked, setConsentChecked] = useState(true);

  // Step 3: Content
  const [selectedContentTaskId, setSelectedContentTaskId] = useState('');
  const [messageContent, setMessageContent] = useState(
    'Chào {ten}, SocGO đang tuyển tài xế đối tác. {xung_ho} có muốn nhận thông tin đăng ký không ạ?'
  );
  const [variantContent, setVariantContent] = useState('');
  const [attachments, setAttachments] = useState<string[]>([]);
  const [media, setMedia] = useState<ZaloCampaignMedia[]>([]);

  // Step 4: Accounts & Schedule
  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>([]);
  const [startTime, setStartTime] = useState('07:00');
  const [endTime, setEndTime] = useState('21:00');
  const [dailyLimit, setDailyLimit] = useState(30);
  const [minDelaySec, setMinDelaySec] = useState(25);
  const [maxDelaySec, setMaxDelaySec] = useState(60);
  const [distributionMode, setDistributionMode] = useState('rotate');

  // Step 5: Confirm
  const [confirmReview, setConfirmReview] = useState(false);

  useEffect(() => {
    Promise.all([
      api.zaloListAccounts().catch(() => ({ data: [], global_paused: false })),
      api.zaloListGroups().catch(() => []),
      api.zaloListLeads().catch(() => []),
      api.crmListCustomers().catch(() => ({ data: [] as CrmCustomer[], stages: [] as CrmPipelineStage[] })),
      api.zaloAiSources().catch(() => []),
    ]).then(([accRes, grpList, leadList, crmRes, aiList]) => {
      setAccounts(accRes.data);
      setGroups(grpList);
      const selfIds = new Set(accRes.data.map((a) => a.zalo_id).filter(Boolean));
      const cleanContacts = leadList.filter((c) => c.uid && !selfIds.has(c.uid));
      setContacts(cleanContacts);
      setCrmCustomers(crmRes.data || []);
      setCrmStages(crmRes.stages || []);
      setAiSources(aiList);
      const onlineIds = accRes.data.filter((a) => a.status === 'active' && a.enabled).map((a) => a.id);
      setSelectedAccountIds(onlineIds);
    });
  }, []);

  const contactKey = (c: ZaloLead) => `${c.account_id}:${c.uid}`;

  const groupAccounts = useMemo(() => {
    const m = new Map<string, string>();
    groups.forEach((g) => m.set(g.account_id, g.account_name || 'Tài khoản Zalo'));
    return Array.from(m.entries());
  }, [groups]);
  const postAccountGroups = useMemo(() => {
    if (taskType !== 'post') return groups;
    if (!groupAccountFilter) return [];
    return groups.filter((g) => g.account_id === groupAccountFilter && g.is_joined !== false);
  }, [groups, taskType, groupAccountFilter]);

  const visibleGroups = useMemo(() => {
    const q = normalizeVi(groupQuery.trim());
    const base = taskType === 'post' ? postAccountGroups : groups;
    return base
      .filter((g) => {
        if (taskType !== 'post' && groupAccountFilter && g.account_id !== groupAccountFilter) return false;
        if (groupOnlySelected && !selectedGroupIds.includes(g.group_id)) return false;
        if (q && !normalizeVi(g.group_name || '').includes(q)) return false;
        return true;
      })
      .sort((a, b) => b.total_members - a.total_members);
  }, [groups, postAccountGroups, taskType, groupQuery, groupAccountFilter, groupOnlySelected, selectedGroupIds]);
  const selectableVisibleGroups = useMemo(
    () => visibleGroups.filter((g) => !(g.post_permission === 'readonly' && taskType === 'post')),
    [visibleGroups, taskType]
  );
  const allVisibleGroupsSelected =
    selectableVisibleGroups.length > 0 && selectableVisibleGroups.every((g) => selectedGroupIds.includes(g.group_id));
  const someVisibleGroupsSelected = selectableVisibleGroups.some((g) => selectedGroupIds.includes(g.group_id));
  const selectedGroupMembers = useMemo(() => {
    const base = taskType === 'post' ? postAccountGroups : groups;
    return base
      .filter((g) => selectedGroupIds.includes(g.group_id))
      .reduce((n, g) => n + (g.total_members || 0), 0);
  }, [groups, postAccountGroups, taskType, selectedGroupIds]);

  const selectPostAccount = useCallback((accId: string) => {
    setGroupAccountFilter(accId);
    setSelectedAccountIds(accId ? [accId] : []);
    setSelectedGroupIds([]);
    setGroupOnlySelected(false);
  }, []);

  // Khi chuyển sang chế độ Đăng nhóm: bắt buộc chọn đích danh 1 tài khoản Zalo (không hiển thị gộp tất cả nick)
  useEffect(() => {
    if (taskType !== 'post') return;
    if (accounts.length === 0) return;
    const validCurrent = groupAccountFilter && accounts.some((a) => a.id === groupAccountFilter);
    if (validCurrent) {
      if (selectedAccountIds.length !== 1 || selectedAccountIds[0] !== groupAccountFilter) {
        setSelectedAccountIds([groupAccountFilter]);
      }
      return;
    }
    const onlineWithGroups = accounts.find(
      (a) => a.status === 'active' && a.enabled && groups.some((g) => g.account_id === a.id && g.is_joined !== false)
    );
    const firstOnline = accounts.find((a) => a.status === 'active' && a.enabled);
    const fallback = onlineWithGroups || firstOnline || accounts[0];
    if (fallback) {
      setGroupAccountFilter(fallback.id);
      setSelectedAccountIds([fallback.id]);
      setSelectedGroupIds([]);
    }
  }, [taskType, accounts, groups, groupAccountFilter, selectedAccountIds]);

  const crmReachableCustomers = useMemo(
    () => crmCustomers.filter((c) => Boolean((c.zalo_uid || '').trim() || (c.phone || '').trim())),
    [crmCustomers]
  );

  const crmCategories = useMemo(() => {
    const counts = new Map<string, number>();
    crmReachableCustomers.forEach((c) => {
      const cat = (c.category || '').trim();
      if (cat) counts.set(cat, (counts.get(cat) || 0) + 1);
    });
    return Array.from(counts.entries())
      .map(([category, count]) => ({ category, count }))
      .sort((a, b) => a.category.localeCompare(b.category, 'vi'));
  }, [crmReachableCustomers]);

  const crmStageMap = useMemo(
    () => new Map(crmStages.map((s) => [s.stage_number, s])),
    [crmStages]
  );

  const hasCrmFilters = Boolean(
    crmQuery.trim() ||
      crmSourceFilter ||
      crmTypeFilter ||
      crmStageFilter ||
      crmLabelFilter ||
      crmCategoryFilter ||
      isDateRangeActive(crmDateRange)
  );

  const resetCrmFilters = () => {
    setCrmQuery('');
    setCrmSourceFilter('');
    setCrmTypeFilter('');
    setCrmStageFilter('');
    setCrmLabelFilter('');
    setCrmCategoryFilter('');
    setCrmDateRange(INITIAL_DATE_RANGE);
  };

  const filteredCrmCustomers = useMemo(() => {
    const q = normalizeVi(crmQuery.trim());
    return crmReachableCustomers.filter((c) => {
      if (crmSourceFilter && c.source_channel !== crmSourceFilter) return false;
      if (crmTypeFilter && c.customer_type !== crmTypeFilter) return false;
      if (crmStageFilter && String(c.stage_number) !== crmStageFilter) return false;
      const lead = getCrmLeadLabel(c.tags);
      if (crmLabelFilter === '__none__' && lead) return false;
      if (crmLabelFilter && crmLabelFilter !== '__none__' && lead !== crmLabelFilter) return false;
      const cat = (c.category || '').trim();
      if (crmCategoryFilter === '__none__' && cat) return false;
      if (crmCategoryFilter && crmCategoryFilter !== '__none__' && cat !== crmCategoryFilter) return false;
      if (isDateRangeActive(crmDateRange) && !matchesDateRange(c.created_at, crmDateRange)) return false;
      if (
        q &&
        !normalizeVi(c.full_name || '').includes(q) &&
        !normalizeVi(c.code || '').includes(q) &&
        !normalizeVi(c.phone || '').includes(q) &&
        !normalizeVi(c.zalo_uid || '').includes(q) &&
        !normalizeVi(c.company_name || '').includes(q) &&
        !normalizeVi(c.category || '').includes(q) &&
        !(c.tags || []).some((t) => normalizeVi(t).includes(q))
      ) {
        return false;
      }
      return true;
    });
  }, [
    crmReachableCustomers,
    crmQuery,
    crmSourceFilter,
    crmTypeFilter,
    crmStageFilter,
    crmLabelFilter,
    crmCategoryFilter,
    crmDateRange,
  ]);

  const filteredContacts = useMemo(() => {
    const q = normalizeVi(contactQuery.trim());
    return contacts.filter((c) => {
      if (contactAccountFilter && c.account_id !== contactAccountFilter) return false;
      if (contactSourceFilter && c.source !== contactSourceFilter) return false;
      if (
        q &&
        !normalizeVi(c.name || '').includes(q) &&
        !normalizeVi(c.phone || '').includes(q) &&
        !normalizeVi(c.uid || '').includes(q) &&
        !normalizeVi(c.lead_label || '').includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [contacts, contactQuery, contactAccountFilter, contactSourceFilter]);

  // Import content + attachments from completed AI task
  const handleSelectAiContentTask = (taskId: string) => {
    setSelectedContentTaskId(taskId);
    const task = aiSources.find((t) => t.id === taskId);
    if (!task) return;
    if (task.output_text) {
      setMessageContent(task.output_text.slice(0, 1500));
    }
    if (task.output_files.length > 0) {
      setAttachments(task.output_files);
    }
    showToast(`Đã nạp nội dung từ phiếu AI ${task.code}: ${task.title}`);
  };

  const handleCsvUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;
    try {
      let rows: string[][];
      if (/\.xlsx$/i.test(file.name)) {
        const { readSheet } = await import('read-excel-file/browser');
        const data = await readSheet(file);
        rows = data.map((r) => r.map((c) => (c === null || c === undefined ? '' : String(c).trim())));
      } else if (/\.xls$/i.test(file.name)) {
        showToast('Tệp .xls (Excel cũ) chưa hỗ trợ. Anh mở tệp bằng Excel rồi Lưu thành .xlsx hoặc .csv nhé.');
        return;
      } else {
        const text = await file.text();
        rows = text
          .replace(/^\uFEFF/, '')
          .split(/\r?\n/)
          .map((l) => l.split(/[,;\t]/).map((c) => c.replace(/^"|"$/g, '').trim()));
      }
      const lines = rowsToTargetLines(rows);
      if (lines.length === 0) {
        showToast(`Không tìm thấy số điện thoại hoặc UID nào trong tệp ${file.name}.`);
        return;
      }
      setTargetsText((prev) => (prev.trim() ? `${prev.trim()}\n${lines.join('\n')}` : lines.join('\n')));
      setFileInfo(`Đã đọc ${lines.length} người từ tệp ${file.name}`);
      showToast(`Đã đọc ${lines.length} người từ tệp ${file.name}.`);
    } catch (err) {
      showToast(err instanceof Error ? `Không đọc được tệp: ${err.message}` : 'Không đọc được tệp.');
    } finally {
      input.value = '';
    }
  };

  const loadGroupMembers = async (key: string, force = false) => {
    setGmGroupKey(key);
    setGmQuery('');
    setGmError('');
    setGmMeta(null);
    if (!key) {
      setGmMembers([]);
      return;
    }
    const [accountId, groupId] = key.split('|');
    setGmLoading(true);
    try {
      const { members: list, meta } = await api.zaloGroupMembers(accountId, groupId, force);
      setGmMembers(list);
      setGmMeta(meta);
      if (force) showToast(`Đã tải lại ${list.length} thành viên.`);
    } catch (err) {
      setGmMembers([]);
      setGmError(err instanceof Error ? err.message : 'Không lấy được thành viên nhóm.');
    } finally {
      setGmLoading(false);
    }
  };

  const gmGroup = useMemo(() => {
    const [aid, gid] = gmGroupKey.split('|');
    return groups.find((g) => g.account_id === aid && g.group_id === gid) || null;
  }, [gmGroupKey, groups]);

  const wantsFriend = taskType === 'friend' || (taskType === 'group' && gmAction === 'friend');
  const filteredMembers = useMemo(() => {
    const q = normalizeVi(gmQuery.trim());
    return gmMembers.filter((m) => {
      if (gmHideFriends && wantsFriend && m.is_friend) return false;
      if (q && !normalizeVi(m.name).includes(q) && !m.uid.includes(q)) return false;
      return true;
    });
  }, [gmMembers, gmQuery, gmHideFriends, wantsFriend]);

  const memberTarget = (m: ZaloGroupMember): ZaloCampaignTarget => ({
    uid: m.uid,
    name: m.name,
    basis: `Thành viên nhóm ${gmGroup?.group_name || ''}`.trim(),
  });

  const toggleMember = (m: ZaloGroupMember) => {
    setPickedMembers((prev) => {
      const next = { ...prev };
      if (next[m.uid]) delete next[m.uid];
      else next[m.uid] = memberTarget(m);
      return next;
    });
    if (gmGroup?.account_id) {
      setSelectedAccountIds([gmGroup.account_id]);
    }
  };

  const selectAllMembers = () => {
    setPickedMembers((prev) => {
      const next = { ...prev };
      filteredMembers.forEach((m) => {
        if (!next[m.uid]) next[m.uid] = memberTarget(m);
      });
      return next;
    });
    if (gmGroup?.account_id) {
      setSelectedAccountIds([gmGroup.account_id]);
    }
  };

  const unselectGroupMembers = () => {
    setPickedMembers((prev) => {
      const next = { ...prev };
      filteredMembers.forEach((m) => delete next[m.uid]);
      return next;
    });
  };

  const pickedCount = Object.keys(pickedMembers).length;
  useEffect(() => {
    if (targetSourceMode !== 'group_members' || groupVis !== null) return;
    setGroupVis({});
    api
      .zaloGroupsMemberVisibility()
      .then(setGroupVis)
      .catch(() => setGroupVis({}));
  }, [targetSourceMode, groupVis]);

  const groupsByAccount = useMemo(() => {
    const map = new Map<string, ZaloGroup[]>();
    groups.forEach((g) => {
      const k = g.account_name || 'Tài khoản Zalo';
      map.set(k, [...(map.get(k) || []), g]);
    });
    const locked = (g: ZaloGroup) => (groupVis?.[`${g.account_id}|${g.group_id}`]?.locked ? 1 : 0);
    map.forEach((list) =>
      list.sort((a, b) => locked(a) - locked(b) || a.group_name.localeCompare(b.group_name, 'vi'))
    );
    return Array.from(map.entries());
  }, [groups, groupVis]);
  const lockedGroupCount = useMemo(
    () => Object.values(groupVis || {}).filter((v) => v.locked).length,
    [groupVis]
  );

  const buildTargetsList = (): ZaloCampaignTarget[] => {
    if (targetSourceMode === 'group_members') {
      return Object.values(pickedMembers).map((t) => (taskType === 'group' ? { ...t, action: gmAction } : t));
    }
    if (targetSourceMode === 'directory') {
      return dirTargets.map((d) => ({
        phone: d.phone,
        name: d.name,
        basis: `Danh bạ Đối Tác (${d.industry_group} · ${d.province})`,
      }));
    }
    if (targetSourceMode === 'contacts') {
      const selectedSet = new Set(selectedContactKeys);
      const seenUid = new Set<string>();
      const out: ZaloCampaignTarget[] = [];
      for (const c of contacts) {
        if (!selectedSet.has(contactKey(c))) continue;
        if (seenUid.has(c.uid)) continue;
        seenUid.add(c.uid);
        out.push({
          uid: c.uid,
          phone: c.phone && c.phone !== '—' ? c.phone : undefined,
          name: c.name || (c.phone && c.phone !== '—' ? c.phone : `Zalo ${c.uid.slice(-4)}`),
          basis: c.contact_basis || (c.source === 'friend' ? 'Danh bạ bạn bè Zalo' : 'Liên hệ đã tương tác Zalo'),
        });
      }
      return out;
    }
    if (targetSourceMode === 'crm') {
      const selectedSet = new Set(selectedCrmIds);
      const seen = new Set<string>();
      const out: ZaloCampaignTarget[] = [];
      for (const c of crmReachableCustomers) {
        if (!selectedSet.has(c.id)) continue;
        const uid = (c.zalo_uid || '').trim() || undefined;
        const rawPhone = (c.phone || '').trim();
        const cleanedPhone = rawPhone ? rawPhone.replace(/[\s.-]/g, '').replace(/^(\+84|84)/, '0') : undefined;
        const dedupKey = uid ? `uid:${uid}` : cleanedPhone ? `phone:${cleanedPhone}` : `id:${c.id}`;
        if (seen.has(dedupKey)) continue;
        seen.add(dedupKey);
        out.push({
          id: c.id,
          uid,
          phone: cleanedPhone,
          name: c.full_name || cleanedPhone || c.code,
          basis: c.category ? `Khách hàng CRM · ${c.category}` : 'Khách hàng CRM',
        });
      }
      return out;
    }
    if (taskType === 'join_group') {
      const links = extractZaloGroupLinks(joinLinksText);
      const previewByLink = new Map(joinPreviews.map((p) => [p.link.toLowerCase(), p]));
      return links.map((link) => {
        const pv = previewByLink.get(link.toLowerCase());
        return {
          group_link: link,
          group_id: pv?.group_id || undefined,
          name: pv?.name || link.replace(/^https?:\/\/(?:www\.)?zalo\.me\/g\//i, 'Nhóm '),
          basis: joinGroupNote.trim() ? `Tham gia nhóm · ${joinGroupNote.trim()}` : 'Liên kết nhóm Zalo',
        };
      });
    }
    if (targetSourceMode === 'groups' || taskType === 'post' || taskType === 'group') {
      if (selectedGroupIds.length > 0) {
        return selectedGroupIds.map((gid) => {
          const g =
            (taskType === 'post' && groupAccountFilter
              ? groups.find((x) => x.group_id === gid && x.account_id === groupAccountFilter)
              : undefined) || groups.find((x) => x.group_id === gid);
          const pinnedAccountId = taskType === 'post' ? groupAccountFilter || g?.account_id : undefined;
          const accName =
            accounts.find((a) => a.id === pinnedAccountId)?.name || g?.account_name || '';
          return {
            group_id: gid,
            ...(pinnedAccountId ? { account_id: pinnedAccountId } : {}),
            name: g?.group_name || `Nhóm ${gid}`,
            basis: accName ? `Nhóm thuộc tài khoản ${accName}` : 'Nhóm đã tham gia',
          };
        });
      }
    }
    const lines = targetsText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    return lines.map((line) => {
      const m = /(?:\+84|84|0)(?:3|5|7|8|9)\d{8}/.exec(line.replace(/[\s.-]/g, ''));
      if (m) {
        const phone = m[0].replace(/^(\+84|84)/, '0');
        const name = line.replace(m[0], '').replace(/[-,|;]+/g, ' ').trim();
        return { phone, name: name || phone, basis: 'Danh sách hợp lệ' };
      }
      const u = /^(\d{8,22})(?:\s*[-,|;:]\s*|\s+)?(.*)$/.exec(line);
      if (u) {
        return { uid: u[1], name: u[2].trim() || `Zalo ${u[1].slice(-4)}`, basis: 'Danh sách UID' };
      }
      return { name: line, basis: 'Danh sách nhập' };
    });
  };

  const toggleAccount = (id: string) => {
    if (taskType === 'post') {
      selectPostAccount(id);
      return;
    }
    setSelectedAccountIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const toggleGroup = (gid: string) => {
    setSelectedGroupIds((prev) =>
      prev.includes(gid) ? prev.filter((x) => x !== gid) : [...prev, gid]
    );
  };

  const toggleContact = (key: string) => {
    setSelectedContactKeys((prev) =>
      prev.includes(key) ? prev.filter((x) => x !== key) : [...prev, key]
    );
  };

  const handleSelectAllFilteredContacts = () => {
    setSelectedContactKeys((prev) => {
      const next = new Set(prev);
      filteredContacts.forEach((c) => next.add(contactKey(c)));
      return Array.from(next);
    });
  };

  const handleClearSelectedContacts = () => {
    setSelectedContactKeys([]);
  };

  const toggleCrmCustomer = (id: string) => {
    setSelectedCrmIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleSelectAllFilteredCrm = () => {
    setSelectedCrmIds((prev) => {
      const next = new Set(prev);
      filteredCrmCustomers.forEach((c) => next.add(c.id));
      return Array.from(next);
    });
  };

  const handleClearSelectedCrm = () => {
    setSelectedCrmIds([]);
  };

  const handlePreviewJoinLinks = async () => {
    const links = extractZaloGroupLinks(joinLinksText);
    if (links.length === 0) {
      showToast('Chưa tìm thấy liên kết nhóm hợp lệ (dạng https://zalo.me/g/...).');
      return;
    }
    setJoinPreviewLoading(true);
    try {
      const data = await api.zaloPreviewGroupLinks(links, selectedAccountIds[0] || null);
      setJoinPreviews(data);
      const validCount = data.filter((d) => d.valid && !d.already_member).length;
      showToast(`Đã kiểm tra ${data.length} liên kết: ${validCount} nhóm hợp lệ sẵn sàng tham gia.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không kiểm tra được danh sách link nhóm.');
    } finally {
      setJoinPreviewLoading(false);
    }
  };

  const handlePruneInvalidJoinLinks = () => {
    const bad = new Set(
      joinPreviews.filter((p) => !p.valid || p.already_member).map((p) => p.link.toLowerCase())
    );
    const kept = extractZaloGroupLinks(joinLinksText).filter((l) => !bad.has(l.toLowerCase()));
    setJoinLinksText(kept.join('\n'));
    setJoinPreviews((prev) => prev.filter((p) => p.valid && !p.already_member));
    showToast(`Đã giữ lại ${kept.length} link nhóm hợp lệ.`);
  };

  const handleJoinLinksFile = async (file: File | null) => {
    if (!file) return;
    try {
      const rawText = await file.text();
      const found = extractZaloGroupLinks(rawText);
      if (found.length === 0) {
        showToast('Không tìm thấy liên kết https://zalo.me/g/... nào trong tệp.');
        return;
      }
      const merged = extractZaloGroupLinks(`${joinLinksText}\n${found.join('\n')}`);
      setJoinLinksText(merged.join('\n'));
      showToast(`Đã nạp ${found.length} liên kết nhóm từ tệp (tổng ${merged.length} link duy nhất).`);
    } catch {
      showToast('Không đọc được tệp danh sách nhóm.');
    }
  };

  const handleFetchInviteLinksFromAccount = async () => {
    const accId = joinSourceAccId || accounts.find((a) => a.status === 'active')?.id || '';
    if (!accId || joinSourceGroupIds.length === 0) {
      showToast('Vui lòng chọn tài khoản nguồn và ít nhất 1 nhóm để lấy link mời.');
      return;
    }
    setJoinFetchingInvite(true);
    try {
      const res = await api.zaloFetchGroupInviteLinks(accId, joinSourceGroupIds);
      const links = res.map((x) => x.link).filter((x): x is string => Boolean(x));
      if (links.length === 0) {
        showToast('Các nhóm đã chọn hiện chưa bật liên kết mời nhóm.');
        return;
      }
      const merged = extractZaloGroupLinks(`${joinLinksText}\n${links.join('\n')}`);
      setJoinLinksText(merged.join('\n'));
      setTargetSourceMode('group_links');
      showToast(`Đã lấy ${links.length}/${res.length} link mời nhóm đang bật và thêm vào danh sách.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không lấy được link mời nhóm.');
    } finally {
      setJoinFetchingInvite(false);
    }
  };

  const targetSourceLabel = (() => {
    if (taskType === 'join_group') {
      const cnt = extractZaloGroupLinks(joinLinksText).length;
      return `Danh sách liên kết nhóm Zalo (${cnt} nhóm)`;
    }
    if (targetSourceMode === 'contacts') return `Danh bạ Zalo đã đồng bộ (${selectedContactKeys.length} liên hệ)`;
    if (targetSourceMode === 'directory') {
      const f = [
        dirIndustry ? `Ngành: ${dirIndustry}` : '',
        dirLocation.startsWith('province:')
          ? `Tỉnh: ${dirLocation.slice('province:'.length)}`
          : dirLocation.startsWith('region:')
          ? dirLocation.slice('region:'.length)
          : '',
      ]
        .filter(Boolean)
        .join(' · ');
      return `Danh bạ Đối Tác (${dirTargets.length} SĐT di động${f ? ` · ${f}` : ''})`;
    }
    if (targetSourceMode === 'crm') return `Khách hàng CRM (${selectedCrmIds.length} khách đã chọn)`;
    if (targetSourceMode === 'groups') return `${selectedGroupIds.length} nhóm Zalo đã chọn`;
    if (targetSourceMode === 'group_members') {
      const groupNames = Array.from(
        new Set(
          Object.values(pickedMembers)
            .map((t) => (t.basis || '').replace(/^Thành viên nhóm(?:\s+Zalo)?[:\s]*/i, '').trim())
            .filter(Boolean)
        )
      );
      const groupSummary =
        groupNames.length > 0
          ? groupNames.length <= 2
            ? `Nhóm: ${groupNames.join(', ')}`
            : `Nhóm: ${groupNames.slice(0, 2).join(', ')} (+${groupNames.length - 2} nhóm)`
          : 'Thành viên nhóm Zalo';
      return taskType === 'group'
        ? `${groupSummary} (${pickedCount} người) · ${gmAction === 'friend' ? 'Kết bạn' : 'Gửi tin nhắn'}`
        : `${groupSummary} (${pickedCount} người đã chọn)`;
    }
    return 'Danh sách nhập tay / CSV có căn cứ liên hệ';
  })();

  const handleNext = () => {
    if (step === 0 && pendingCategory) {
      showToast('Danh mục "Rada đi săn" chưa xử lý chức năng, vui lòng chọn tác vụ đang hoạt động để tiếp tục.');
      return;
    }
    if (step === 0 && !title.trim()) {
      showToast('Vui lòng nhập tên chiến dịch.');
      return;
    }
    if (step === 1) {
      const list = buildTargetsList();
      if (list.length === 0) {
        showToast(
          taskType === 'join_group'
            ? 'Vui lòng nhập hoặc tải lên ít nhất 1 liên kết nhóm Zalo (https://zalo.me/g/...).'
            : 'Vui lòng chọn ít nhất 1 đối tượng cho chiến dịch.'
        );
        return;
      }
      if (!consentChecked) {
        showToast('Vui lòng xác nhận căn cứ liên hệ hợp lệ.');
        return;
      }
    }
    if (step === 2 && taskType !== 'join_group' && !messageContent.trim()) {
      showToast('Vui lòng nhập nội dung chiến dịch.');
      return;
    }
    setStep((s) => Math.min(4, s + 1));
  };

  const handleSubmit = async () => {
    if (!title.trim()) {
      showToast('Vui lòng nhập tên chiến dịch.');
      return;
    }
    const targets = buildTargetsList();
    if (targets.length === 0) {
      showToast('Vui lòng chọn ít nhất 1 đối tượng cho chiến dịch.');
      return;
    }
    if (!consentChecked) {
      showToast('Vui lòng tích xác nhận căn cứ liên hệ hợp lệ.');
      return;
    }
    if (taskType !== 'join_group' && !messageContent.trim()) {
      showToast('Vui lòng nhập nội dung chiến dịch.');
      return;
    }
    if (!confirmReview) {
      showToast('Vui lòng tích xác nhận rà soát thông tin trước khi trình Giám đốc duyệt.');
      return;
    }
    setSubmitting(true);
    try {
      const created = await api.zaloCreateCampaign({
        title: title.trim(),
        task_type: taskType,
        account_ids: selectedAccountIds,
        target_source: targetSourceLabel,
        targets,
        message_content:
          taskType === 'join_group'
            ? joinGroupNote.trim() || 'Tham gia nhóm Zalo theo danh sách liên kết'
            : messageContent.trim(),
        variant_content: taskType === 'join_group' ? '' : variantContent.trim(),
        attachments:
          taskType === 'join_group'
            ? []
            : [...attachments, ...media.map((m) => m.ref).filter((r) => !attachments.includes(r))],
        start_time: startTime,
        end_time: endTime,
        daily_limit: Number(dailyLimit) || (taskType === 'join_group' ? 15 : 30),
        min_delay_sec: Number(minDelaySec) || (taskType === 'join_group' ? 90 : 25),
        max_delay_sec: Number(maxDelaySec) || (taskType === 'join_group' ? 180 : 60),
        distribution_mode: distributionMode,
        source_task_id: null,
        content_task_id: taskType === 'join_group' ? null : selectedContentTaskId || null,
        draft: false,
      });
      if (created.status === 'running') {
        showToast(`Đã tạo & tự duyệt chiến dịch ${created.code} — đang chạy!`);
        navigate(`/zalo/campaigns/${created.id}`);
      } else {
        showToast(`Đã tạo chiến dịch ${created.code} ở trạng thái Chờ duyệt mức đỏ!`);
        navigate('/approvals');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Tạo chiến dịch Zalo thất bại.');
    } finally {
      setSubmitting(false);
    }
  };

  const selectedAccountsNames = accounts
    .filter((a) => selectedAccountIds.includes(a.id))
    .map((a) => a.name);
  const previewTargets = buildTargetsList();

  return (
    <>
      <div className="pagehead">
        <div>
          <div className="eyebrow">KÊNH ZALO</div>
          <h1>Tạo chiến dịch Zalo</h1>
          <p>Chọn loại, đối tượng, nội dung rồi gửi duyệt.</p>
        </div>
        <Link className="btn" to="/zalo/campaigns">
          Về danh sách
        </Link>
      </div>

      <ZaloNavTabs />

      {/* Thanh chuyển nhanh 6 loại chiến dịch Zalo */}
      <div className="zcs-type-bar" role="tablist" aria-label="Loại chiến dịch Zalo">
        {(
          [
            ['friend', 'Kết bạn', 'Tối đa 20/ngày', UserPlus],
            ['message', 'Nhắn tin', 'Bạn bè / người lạ', MessageCircle],
            ['group', 'Tương tác nhóm', 'Nhắn / kết bạn TV', Users],
            ['post', 'Đăng nhóm', 'Nhóm cho phép đăng', Megaphone],
            ['join_group', 'Tham gia nhóm', 'Theo link / Excel', LogIn],
          ] as const
        ).map(([val, heading, sub, Icon]) => {
          const isSelected = !pendingCategory && taskType === val;
          return (
            <button
              key={val}
              type="button"
              role="tab"
              aria-selected={isSelected}
              className={`zcs-type-pill${isSelected ? ' active' : ''}`}
              onClick={() => {
                setPendingCategory(null);
                setTaskType(val);
                if (!SOURCES_BY_TASK[val].includes(targetSourceMode)) {
                  setTargetSourceMode(SOURCES_BY_TASK[val][0]);
                }
                if (val === 'join_group') {
                  setDailyLimit(15);
                  setMinDelaySec(90);
                  setMaxDelaySec(180);
                } else {
                  setDailyLimit(val === 'friend' ? 20 : val === 'post' ? 10 : 30);
                }
              }}
            >
              <i className="zcs-type-ico">
                <Icon />
              </i>
              <span className="zcs-type-txt">
                <strong>{heading}</strong>
                <span>{sub}</span>
              </span>
            </button>
          );
        })}
        <button
          type="button"
          role="tab"
          aria-selected={pendingCategory === 'radar'}
          className={`zcs-type-pill zcs-type-radar${pendingCategory === 'radar' ? ' active' : ''}`}
          onClick={() => setPendingCategory('radar')}
        >
          <i className="zcs-type-ico">
            <Radar />
          </i>
          <span className="zcs-type-txt">
            <strong>Rada đi săn</strong>
            <span>Quét từ khóa nhóm</span>
          </span>
        </button>
      </div>

      {pendingCategory === 'radar' ? (
        <ZaloRadarHunterStudio
          accounts={accounts}
          groups={groups}
          onChangeType={() => {
            setPendingCategory(null);
            setTaskType('message');
            setTargetSourceMode('contacts');
          }}
        />
      ) : !pendingCategory && taskType === 'join_group' ? (
        <ZaloJoinGroupStudio
          accounts={accounts}
          groups={groups}
          initialTitle={title}
          onChangeType={() => {
            setTaskType('message');
            setTargetSourceMode('contacts');
          }}
          onCancel={() => navigate('/zalo/campaigns')}
          onCreated={() => navigate('/approvals')}
        />
      ) : (
      <div className="zcs-studio-grid">
        <div className="zcs-main-col">
          {/* KHỐI 1: Tên chiến dịch & Đối tượng */}
          <section className="card zcs-card">
            <div className="stack">
              <div className="zcs-sec-head">
                <div>
                  <h2>
                    <span className="zcs-step">1</span>Đối tượng
                  </h2>
                  <p className="zcs-hint">{SOURCE_HINT[taskType]}</p>
                </div>
                <span className={`badge ${previewTargets.length > 0 ? 'blue' : 'neutral'}`}>
                  {previewTargets.length.toLocaleString('vi-VN')} đã chọn
                </span>
              </div>

              <label className="small strong">
                Tên chiến dịch <span style={{ color: 'var(--danger)' }}>*</span>
                <input
                  className="field"
                  placeholder="VD: Tuyển 20 tài xế SocGO tháng 1/2027"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>

              <div className="stack" style={{ gap: 6 }}>
                <span className="small strong">Nguồn đối tượng</span>
                <div
                  className={`emcreate-src-tabs cols-${Math.min(4, Math.max(1, SOURCES_BY_TASK[taskType].length))}`}
                  role="tablist"
                  aria-label="Nguồn đối tượng Zalo"
                >
                  {SOURCES_BY_TASK[taskType].map((m) => {
                    const active = targetSourceMode === m;
                    const label =
                      m === 'contacts'
                        ? 'Danh bạ Zalo'
                        : m === 'directory'
                          ? 'Danh bạ Đối Tác'
                          : m === 'crm'
                            ? 'Khách hàng CRM'
                            : m === 'groups'
                              ? 'Nhóm Zalo'
                              : m === 'group_members'
                                ? 'Thành viên nhóm'
                                : m === 'group_links'
                                  ? 'Link nhóm / tệp'
                                  : m === 'from_account_groups'
                                    ? 'Từ nhóm nick khác'
                                    : 'Excel / Nhập tay';
                    const countText =
                      m === 'contacts'
                        ? contacts.length.toLocaleString('vi-VN')
                        : m === 'directory'
                          ? (dirFacets?.total_businesses_with_mobile ?? 0).toLocaleString('vi-VN')
                          : m === 'crm'
                            ? crmReachableCustomers.length.toLocaleString('vi-VN')
                            : m === 'groups' || m === 'group_members' || m === 'from_account_groups'
                              ? groups.length.toLocaleString('vi-VN')
                              : m === 'group_links'
                                ? extractZaloGroupLinks(joinLinksText).length.toLocaleString('vi-VN')
                                : '';
                    return (
                      <button
                        key={m}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        className={`emcreate-src-tab ${active ? 'active' : ''}`}
                        onClick={() => setTargetSourceMode(m)}
                      >
                        <span className="row" style={{ gap: 6, minWidth: 0 }}>
                          {m === 'directory' ? (
                            <Building2 style={{ width: 14, height: 14, flexShrink: 0 }} />
                          ) : m === 'manual' ? (
                            <FileSpreadsheet style={{ width: 14, height: 14, flexShrink: 0 }} />
                          ) : (
                            <Users style={{ width: 14, height: 14, flexShrink: 0 }} />
                          )}
                          <span className="truncate">{label}</span>
                        </span>
                        {countText && <span className="emcreate-src-count">{countText}</span>}
                      </button>
                    );
                  })}
                </div>
              </div>

              {targetSourceMode === 'group_links' && (
                <div className="stack" style={{ gap: 12 }}>
                  <div className="between wrap" style={{ gap: 8 }}>
                    <div className="small strong">
                      Danh sách liên kết nhóm Zalo ({extractZaloGroupLinks(joinLinksText).length} link duy nhất)
                    </div>
                    <div className="row wrap" style={{ gap: 6 }}>
                      <label className="btn ghost sm" style={{ cursor: 'pointer' }}>
                        <FileSpreadsheet style={{ width: 14, height: 14 }} />
                        <span>Tải tệp .txt / .csv</span>
                        <input
                          type="file"
                          accept=".txt,.csv,text/plain,text/csv"
                          hidden
                          onChange={(e) => {
                            void handleJoinLinksFile(e.target.files?.[0] || null);
                            e.target.value = '';
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        className="btn sm"
                        disabled={joinPreviewLoading || extractZaloGroupLinks(joinLinksText).length === 0}
                        onClick={() => void handlePreviewJoinLinks()}
                      >
                        {joinPreviewLoading ? (
                          <Loader2 className="voice-spin" style={{ width: 14, height: 14 }} />
                        ) : (
                          <Search style={{ width: 14, height: 14 }} />
                        )}
                        <span>{joinPreviewLoading ? 'Đang kiểm tra...' : 'Kiểm tra nhanh link'}</span>
                      </button>
                    </div>
                  </div>

                  <textarea
                    className="field"
                    rows={6}
                    placeholder={'Dán danh sách link nhóm Zalo (mỗi dòng 1 link hoặc dán cả đoạn text có link):\nhttps://zalo.me/g/abcdef123\nhttps://zalo.me/g/xyz789012'}
                    value={joinLinksText}
                    onChange={(e) => setJoinLinksText(e.target.value)}
                  />

                  {joinPreviews.length > 0 && (
                    <div className="stack" style={{ gap: 8 }}>
                      <div className="between wrap" style={{ gap: 8 }}>
                        <span className="tiny muted">
                          Kết quả kiểm tra: <b>{joinPreviews.filter((p) => p.valid && !p.already_member).length}</b> sẵn sàng ·{' '}
                          <b>{joinPreviews.filter((p) => p.already_member).length}</b> đã tham gia ·{' '}
                          <b>{joinPreviews.filter((p) => !p.valid).length}</b> lỗi/hết hạn
                        </span>
                        {joinPreviews.some((p) => !p.valid || p.already_member) && (
                          <button type="button" className="btn ghost sm" onClick={handlePruneInvalidJoinLinks}>
                            <X style={{ width: 13, height: 13 }} />
                            Loại bỏ link lỗi & đã tham gia
                          </button>
                        )}
                      </div>
                      <div className="grid2" style={{ maxHeight: 240, overflowY: 'auto' }}>
                        {joinPreviews.map((pv) => (
                          <div
                            key={pv.link}
                            className="zalo-choice"
                            style={{
                              cursor: 'default',
                              borderColor: !pv.valid ? '#fecaca' : pv.already_member ? '#fde68a' : '#bbf7d0',
                              background: !pv.valid ? '#fef2f2' : pv.already_member ? '#fffbeb' : '#f0fdf4',
                            }}
                          >
                            <ZaloContactAvatar src={pv.avatar} name={pv.name} />
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div className="strong small truncate">{pv.name}</div>
                              <div className="tiny muted truncate">
                                {!pv.valid
                                  ? pv.error || 'Link không hợp lệ / đã hết hạn'
                                  : pv.already_member
                                    ? `Đã tham gia · ${pv.total_member} thành viên`
                                    : `${pv.total_member} thành viên · Sẵn sàng`}
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {targetSourceMode === 'from_account_groups' && (
                <div className="stack" style={{ gap: 10 }}>
                  <div className="between wrap" style={{ gap: 8 }}>
                    <label className="small strong" style={{ flex: '1 1 220px' }}>
                      Chọn tài khoản Zalo nguồn (đang ở trong nhóm)
                      <select
                        className="field"
                        value={joinSourceAccId}
                        onChange={(e) => {
                          setJoinSourceAccId(e.target.value);
                          setJoinSourceGroupIds([]);
                        }}
                      >
                        <option value="">— Chọn tài khoản Zalo —</option>
                        {accounts
                          .filter((a) => a.status === 'active')
                          .map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name} ({groups.filter((g) => g.account_id === a.id).length} nhóm)
                            </option>
                          ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      className="btn primary sm"
                      style={{ alignSelf: 'flex-end' }}
                      disabled={joinFetchingInvite || !joinSourceAccId || joinSourceGroupIds.length === 0}
                      onClick={() => void handleFetchInviteLinksFromAccount()}
                    >
                      {joinFetchingInvite ? (
                        <Loader2 className="voice-spin" style={{ width: 14, height: 14 }} />
                      ) : (
                        <RefreshCw style={{ width: 14, height: 14 }} />
                      )}
                      <span>
                        {joinFetchingInvite
                          ? 'Đang lấy link mời...'
                          : `Lấy link mời (${joinSourceGroupIds.length} nhóm)`}
                      </span>
                    </button>
                  </div>

                  {joinSourceAccId && (
                    <div className="grid2" style={{ maxHeight: 240, overflowY: 'auto' }}>
                      {groups
                        .filter((g) => g.account_id === joinSourceAccId)
                        .map((g) => {
                          const checked = joinSourceGroupIds.includes(g.group_id);
                          return (
                            <label key={g.id} className={`zalo-choice ${checked ? 'selected' : ''}`}>
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() =>
                                  setJoinSourceGroupIds((prev) =>
                                    prev.includes(g.group_id)
                                      ? prev.filter((x) => x !== g.group_id)
                                      : [...prev, g.group_id]
                                  )
                                }
                              />
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <div className="strong small truncate">{g.group_name}</div>
                                <div className="tiny muted">{g.total_members || 0} thành viên</div>
                              </div>
                            </label>
                          );
                        })}
                    </div>
                  )}
                </div>
              )}

              {targetSourceMode === 'directory' && (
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
                          Tất cả ngành ({(dirFacets?.total_businesses_with_mobile ?? 0).toLocaleString('vi-VN')} SĐT)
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
                      <label htmlFor="zalo-dir-qty">Số lượng SĐT</label>
                      <input
                        id="zalo-dir-qty"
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
                          const n = raw ? Math.min(10_000, Number(raw)) : 0;
                          setDirTakeAll(false);
                          setDirLimit(n);
                        }}
                      />
                    </div>
                    <div className="emcreate-quick-nums">
                      {[50, 200, 500, 1000].map((n) => (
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
                        title="Lấy toàn bộ SĐT khớp bộ lọc (tối đa 10.000/chiến dịch), hệ thống tự chạy dần theo hạn mức ngày cho tới khi xong"
                      >
                        Lấy tất cả
                      </button>
                    </div>
                  </div>

                  <div className="emcreate-toggles">
                    <label className={`emcreate-toggle-chip ${dirExcludeFriends ? 'is-on' : ''}`}>
                      <input
                        type="checkbox"
                        checked={dirExcludeFriends}
                        onChange={(e) => setDirExcludeFriends(e.target.checked)}
                      />
                      Chỉ lấy người lạ (loại số đã kết bạn Zalo)
                    </label>
                    <label className={`emcreate-toggle-chip ${dirExcludeDays > 0 ? 'is-on' : ''}`}>
                      <input
                        type="checkbox"
                        checked={dirExcludeDays > 0}
                        onChange={(e) => setDirExcludeDays(e.target.checked ? 14 : 0)}
                      />
                      Bỏ qua SĐT đã liên hệ trong 14 ngày qua
                    </label>
                  </div>

                  <div className="emcreate-preview">
                    <div className="emcreate-preview-head">
                      <strong style={{ color: 'var(--ink)' }}>
                        {dirLoading
                          ? 'Đang lọc SĐT di động sạch từ Danh bạ Đối Tác...'
                          : dirTakeAll
                          ? `Đã chọn toàn bộ ${dirTargets.length.toLocaleString('vi-VN')} SĐT di động · Chạy dần ${taskType === 'friend' ? 20 : 30}/ngày/nick (≈ ${Math.max(1, Math.ceil(dirTargets.length / Math.max(1, (taskType === 'friend' ? 20 : 30) * Math.max(1, selectedAccountIds.length))))} ngày)`
                          : `Tìm thấy ${dirTotalMatched.toLocaleString('vi-VN')} SĐT di động · Đang chọn ${dirTargets.length.toLocaleString('vi-VN')} đối tác đầu tiên`}
                      </strong>
                      <span className="muted">Đã lọc bỏ số máy bàn 02x &amp; tổng đài</span>
                    </div>

                    {!dirLoading && dirTargets.length === 0 ? (
                      <div style={{ padding: 14 }} className="tiny muted">
                        Chưa tìm thấy SĐT di động phù hợp với bộ lọc này (đã tự động loại số máy bàn 02x và tổng đài).
                      </div>
                    ) : (
                      <div className="emcreate-preview-list">
                        {dirTargets.slice(0, 8).map((d) => (
                          <div key={d.phone} className="emcreate-preview-row">
                            <div className="emcreate-preview-info">
                              <div className="emcreate-preview-name">
                                {d.company || d.name}
                                {d.has_zalo_url && (
                                  <span className="badge green" style={{ marginLeft: 6, fontSize: 10, padding: '1px 5px' }}>
                                    Có Zalo
                                  </span>
                                )}
                              </div>
                              <div className="emcreate-preview-email">{d.phone}</div>
                            </div>
                            <div className="emcreate-preview-tags">
                              <span className="emcreate-tag-pill">{d.industry_group}</span>
                              <span className="emcreate-tag-pill">{d.province}</span>
                            </div>
                          </div>
                        ))}
                        {dirTargets.length > 8 && (
                          <div style={{ padding: '8px 12px' }} className="tiny muted">
                            … và {(dirTargets.length - 8).toLocaleString('vi-VN')} đối tác khác trong danh sách chạy dần
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {targetSourceMode === 'contacts' && (
                <div className="stack" style={{ gap: 10 }}>
                  <div className="between wrap" style={{ gap: 8 }}>
                    <div className="small strong">
                      Danh bạ Zalo · {selectedContactKeys.length}/{contacts.length} đã chọn
                    </div>
                    {contacts.length > 0 && (
                      <div className="row wrap" style={{ gap: 6 }}>
                        <button
                          type="button"
                          className="btn ghost sm"
                          disabled={filteredContacts.length === 0}
                          onClick={handleSelectAllFilteredContacts}
                        >
                          Chọn tất cả ({filteredContacts.length})
                        </button>
                        {selectedContactKeys.length > 0 && (
                          <button
                            type="button"
                            className="btn ghost sm"
                            onClick={handleClearSelectedContacts}
                          >
                            Bỏ chọn ({selectedContactKeys.length})
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {contacts.length === 0 ? (
                    <div className="empty">
                      Chưa có danh bạ Zalo nào được đồng bộ. Vào{' '}
                      <Link to="/zalo/accounts" className="strong blue">
                        Tài khoản Zalo
                      </Link>{' '}
                      bấm <b>Đồng bộ</b> để tải danh bạ.
                    </div>
                  ) : (
                    <>
                      <div className="zalo-contact-filters">
                        <div className="tasks-search-box" style={{ flex: '1 1 220px' }}>
                          <Search className="tasks-search-ico" />
                          <input
                            type="search"
                            placeholder="Tìm tên, SĐT, UID hoặc nhãn..."
                            aria-label="Tìm liên hệ trong danh bạ Zalo"
                            value={contactQuery}
                            onChange={(e) => setContactQuery(e.target.value)}
                          />
                          {contactQuery && (
                            <button
                              type="button"
                              className="tasks-clear-x"
                              aria-label="Xóa từ khóa tìm danh bạ"
                              onClick={() => setContactQuery('')}
                            >
                              <X style={{ width: 13, height: 13 }} />
                            </button>
                          )}
                        </div>

                        {accounts.length > 1 && (
                          <select
                            className="tasks-select"
                            aria-label="Lọc theo tài khoản Zalo"
                            value={contactAccountFilter}
                            onChange={(e) => setContactAccountFilter(e.target.value)}
                          >
                            <option value="">Tất cả tài khoản Zalo</option>
                            {accounts.map((a) => (
                              <option key={a.id} value={a.id}>
                                {a.name}
                              </option>
                            ))}
                          </select>
                        )}

                        <select
                          className="tasks-select"
                          aria-label="Lọc nguồn liên hệ Zalo"
                          value={contactSourceFilter}
                          onChange={(e) =>
                            setContactSourceFilter(e.target.value as '' | 'friend' | 'conversation')
                          }
                        >
                          <option value="">Tất cả danh bạ</option>
                          <option value="friend">Bạn bè Zalo</option>
                          <option value="conversation">Đã từng nhắn tin</option>
                        </select>
                      </div>

                      {filteredContacts.length === 0 ? (
                        <div className="empty">Không tìm thấy liên hệ nào khớp từ khóa lọc.</div>
                      ) : (
                        <div className="zalo-contact-picker">
                          {filteredContacts.map((c) => {
                            const key = contactKey(c);
                            const checked = selectedContactKeys.includes(key);
                            const displayName = c.name || `Zalo ${c.uid.slice(-4)}`;
                            const subZaloName =
                              c.zalo_name &&
                              c.zalo_name.trim() &&
                              c.zalo_name.trim().toLowerCase() !== displayName.trim().toLowerCase()
                                ? c.zalo_name.trim()
                                : '';
                            const gText = genderLabel(c.gender);
                            const hasPhone = Boolean(c.phone && c.phone !== '—');
                            return (
                              <label
                                key={key}
                                className={`zalo-choice zalo-contact-card ${checked ? 'selected' : ''}`}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleContact(key)}
                                />
                                <ZaloContactAvatar src={c.avatar} name={displayName} />
                                <div className="zalo-contact-info">
                                  <div className="zalo-contact-head">
                                    <span className="strong small truncate" title={displayName}>
                                      {displayName}
                                    </span>
                                  </div>
                                  {subZaloName && (
                                    <div className="tiny muted truncate" title={`Tên Zalo: ${subZaloName}`}>
                                      Zalo: {subZaloName}
                                    </div>
                                  )}
                                  <div className="zalo-contact-meta">
                                    <span className={`badge ${c.source === 'friend' ? 'green' : 'neutral'}`}>
                                      {c.source === 'friend' ? 'Bạn bè' : 'Hội thoại'}
                                    </span>
                                    {gText && <span className="badge neutral">{gText}</span>}
                                    {c.lead_label && <span className="badge blue">{c.lead_label}</span>}
                                  </div>
                                  <div className="tiny muted truncate" title={`${hasPhone ? c.phone : 'Chưa có SĐT'} · UID ${c.uid}`}>
                                    {hasPhone ? `SĐT: ${c.phone}` : `UID: ${c.uid}`}
                                  </div>
                                  <div className="tiny muted truncate">
                                    {hasPhone ? `UID: ${c.uid} · ` : ''}
                                    TK: {c.account_name}
                                  </div>
                                </div>
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {targetSourceMode === 'crm' && (
                <div className="stack" style={{ gap: 10 }}>
                  <div className="between wrap" style={{ gap: 8 }}>
                    <div className="small strong">
                      Khách hàng CRM · {selectedCrmIds.length}/{crmReachableCustomers.length} đã chọn
                    </div>
                    {crmReachableCustomers.length > 0 && (
                      <div className="row wrap" style={{ gap: 6 }}>
                        <button
                          type="button"
                          className="btn ghost sm"
                          disabled={filteredCrmCustomers.length === 0}
                          onClick={handleSelectAllFilteredCrm}
                        >
                          Chọn tất cả ({filteredCrmCustomers.length})
                        </button>
                        {selectedCrmIds.length > 0 && (
                          <button
                            type="button"
                            className="btn ghost sm"
                            onClick={handleClearSelectedCrm}
                          >
                            Bỏ chọn ({selectedCrmIds.length})
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {crmReachableCustomers.length === 0 ? (
                    <div className="empty">
                      Chưa có Khách hàng CRM nào có SĐT hoặc Zalo UID. Vào{' '}
                      <Link to="/crm" className="strong blue">
                        Khách hàng CRM
                      </Link>{' '}
                      để thêm hoặc nhập danh sách khách hàng.
                    </div>
                  ) : (
                    <>
                      <div className="zalo-contact-filters">
                        <div className="tasks-search-box" style={{ flex: '1 1 220px' }}>
                          <Search className="tasks-search-ico" />
                          <input
                            type="search"
                            placeholder="Tìm tên, SĐT, công ty..."
                            aria-label="Tìm Khách hàng CRM"
                            value={crmQuery}
                            onChange={(e) => setCrmQuery(e.target.value)}
                          />
                          {crmQuery && (
                            <button
                              type="button"
                              className="tasks-clear-x"
                              aria-label="Xóa từ khóa tìm CRM"
                              onClick={() => setCrmQuery('')}
                            >
                              <X style={{ width: 13, height: 13 }} />
                            </button>
                          )}
                        </div>

                        <div className="tasks-filter-selects">
                          <select
                            className="tasks-select"
                            aria-label="Lọc theo kênh nguồn"
                            value={crmSourceFilter}
                            onChange={(e) => setCrmSourceFilter(e.target.value)}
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
                            value={crmTypeFilter}
                            onChange={(e) => setCrmTypeFilter(e.target.value)}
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
                            value={crmStageFilter}
                            onChange={(e) => setCrmStageFilter(e.target.value)}
                          >
                            <option value="">Tất cả 6 chặng</option>
                            {crmStages.length > 0 ? (
                              crmStages.map((st) => (
                                <option key={st.stage_number} value={String(st.stage_number)}>
                                  Chặng {st.stage_number}: {st.name}
                                </option>
                              ))
                            ) : (
                              <>
                                <option value="1">Chặng 1: Tiếp cận mới</option>
                                <option value="2">Chặng 2: Đã liên hệ / Gửi thông tin</option>
                                <option value="3">Chặng 3: Đang quan tâm / Tư vấn</option>
                                <option value="4">Chặng 4: Thẩm định / Hoàn tất hồ sơ</option>
                                <option value="5">Chặng 5: Chốt thành công</option>
                                <option value="6">Chặng 6: Chăm sóc lại / Tạm hoãn</option>
                              </>
                            )}
                          </select>

                          <select
                            className="tasks-select"
                            aria-label="Lọc theo nhãn Lead"
                            value={crmLabelFilter}
                            onChange={(e) => setCrmLabelFilter(e.target.value)}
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
                            value={crmCategoryFilter}
                            onChange={(e) => setCrmCategoryFilter(e.target.value)}
                          >
                            <option value="">Tất cả danh mục</option>
                            {crmCategories.map((cat) => (
                              <option key={cat.category} value={cat.category}>
                                {cat.category} ({cat.count})
                              </option>
                            ))}
                            <option value="__none__">Chưa phân danh mục</option>
                          </select>

                          <DateRangeFilter value={crmDateRange} onChange={setCrmDateRange} label="Lọc ngày tạo" />

                          {hasCrmFilters && (
                            <button type="button" className="btn ghost sm" onClick={resetCrmFilters}>
                              Đặt lại
                            </button>
                          )}
                        </div>
                      </div>

                      {filteredCrmCustomers.length === 0 ? (
                        <div className="empty">Không có khách hàng CRM nào khớp bộ lọc hiện tại.</div>
                      ) : (
                        <div className="zalo-contact-picker">
                          {filteredCrmCustomers.map((c) => {
                            const checked = selectedCrmIds.includes(c.id);
                            const stage = crmStageMap.get(c.stage_number);
                            const lead = getCrmLeadLabel(c.tags);
                            const extraTags = getCrmExtraTags(c.tags);
                            const displayName = c.full_name || c.code;
                            const channelLabel = CRM_CHANNEL_LABELS[c.source_channel] || c.source_channel;
                            const typeLabel = CRM_TYPE_LABELS[c.customer_type] || c.customer_type;
                            return (
                              <label
                                key={c.id}
                                className={`zalo-choice zalo-contact-card ${checked ? 'selected' : ''}`}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleCrmCustomer(c.id)}
                                />
                                <ZaloContactAvatar src={c.avatar_url} name={displayName} />
                                <div className="zalo-contact-info">
                                  <div className="zalo-contact-head">
                                    <span className="strong small truncate" title={displayName}>
                                      {displayName}
                                    </span>
                                  </div>
                                  <div className="zalo-contact-meta">
                                    {lead && (
                                      <span
                                        className={`badge ${
                                          lead === 'Hot' ? 'red' : lead === 'Warm' ? 'amber' : 'blue'
                                        }`}
                                      >
                                        {lead}
                                      </span>
                                    )}
                                    <span className="badge neutral">{channelLabel}</span>
                                    <span className="badge neutral">{typeLabel}</span>
                                    {stage && (
                                      <span className="badge blue">
                                        C{stage.stage_number}: {stage.short_name || stage.name}
                                      </span>
                                    )}
                                    {c.category && <span className="badge neutral">{c.category}</span>}
                                  </div>
                                  <div className="tiny muted truncate">
                                    {c.phone ? `SĐT: ${c.phone}` : `UID: ${c.zalo_uid}`}
                                  </div>
                                  {(c.company_name || extraTags.length > 0) && (
                                    <div className="tiny muted truncate">
                                      {[c.company_name, ...extraTags].filter(Boolean).join(' · ')}
                                    </div>
                                  )}
                                </div>
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {targetSourceMode === 'groups' && (
                <div className="stack" style={{ gap: 10 }}>
                  {groups.length === 0 ? (
                    <div className="empty">
                      Chưa có nhóm Zalo nào. Vào{' '}
                      <Link to="/zalo/accounts" className="strong blue">
                        Tài khoản Zalo
                      </Link>{' '}
                      bấm <b>Đồng bộ</b>.
                    </div>
                  ) : (
                    <>
                      {taskType === 'post' && (
                        <div
                          style={{
                            border: '1px solid #dbe4f0',
                            background: '#f8fafc',
                            borderRadius: 10,
                            padding: '10px 12px',
                            marginBottom: 10,
                          }}
                        >
                          <div className="between wrap" style={{ gap: 6, marginBottom: 8 }}>
                            <span className="small strong">Chọn tài khoản Zalo đăng nhóm (bắt buộc)</span>
                            <span className="tiny muted">Chỉ hiện đúng nhóm thuộc tài khoản này</span>
                          </div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                            {accounts.map((acc) => {
                              const accGroupCount = groups.filter(
                                (g) => g.account_id === acc.id && g.is_joined !== false && g.post_permission !== 'readonly'
                              ).length;
                              const isSelected = groupAccountFilter === acc.id;
                              const isOnline = acc.status === 'active' && acc.enabled;
                              return (
                                <button
                                  key={acc.id}
                                  type="button"
                                  onClick={() => selectPostAccount(acc.id)}
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 6,
                                    padding: '6px 11px',
                                    borderRadius: 999,
                                    border: `1px solid ${isSelected ? '#2563eb' : '#cbd5e1'}`,
                                    background: isSelected ? '#eff6ff' : '#fff',
                                    color: isSelected ? '#1d4ed8' : '#334155',
                                    fontSize: 12.5,
                                    fontWeight: isSelected ? 700 : 500,
                                    cursor: 'pointer',
                                  }}
                                >
                                  <span
                                    style={{
                                      width: 7,
                                      height: 7,
                                      borderRadius: '50%',
                                      background: isOnline ? '#16a34a' : '#94a3b8',
                                    }}
                                  />
                                  <span>{acc.name}</span>
                                  <span style={{ fontSize: 11, opacity: 0.78 }}>({accGroupCount} nhóm)</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      <div className="zgp-toolbar">
                        <div className="tasks-search-box" style={{ flex: '1 1 240px' }}>
                          <Search className="tasks-search-ico" />
                          <input
                            type="search"
                            placeholder="Tìm tên nhóm..."
                            aria-label="Tìm nhóm Zalo"
                            value={groupQuery}
                            onChange={(e) => setGroupQuery(e.target.value)}
                          />
                        </div>
                        {taskType !== 'post' && groupAccounts.length > 1 && (
                          <select
                            className="field"
                            style={{ width: 'auto', minWidth: 170 }}
                            value={groupAccountFilter}
                            onChange={(e) => setGroupAccountFilter(e.target.value)}
                          >
                            <option value="">Tất cả tài khoản</option>
                            {groupAccounts.map(([id, name]) => (
                              <option key={id} value={id}>
                                {name}
                              </option>
                            ))}
                          </select>
                        )}
                        <div className="zgp-tabs" role="tablist">
                          <button
                            type="button"
                            className={!groupOnlySelected ? 'active' : ''}
                            onClick={() => setGroupOnlySelected(false)}
                          >
                            Tất cả ({taskType === 'post' ? postAccountGroups.length : groups.length})
                          </button>
                          <button
                            type="button"
                            className={groupOnlySelected ? 'active' : ''}
                            onClick={() => setGroupOnlySelected(true)}
                          >
                            Đã chọn ({selectedGroupIds.length})
                          </button>
                        </div>
                      </div>

                      <div className="zgp-bar">
                        <label className="zgp-checkall">
                          <input
                            type="checkbox"
                            checked={allVisibleGroupsSelected}
                            ref={(el) => {
                              if (el) el.indeterminate = someVisibleGroupsSelected && !allVisibleGroupsSelected;
                            }}
                            disabled={selectableVisibleGroups.length === 0}
                            onChange={(e) => {
                              const ids = selectableVisibleGroups.map((g) => g.group_id);
                              setSelectedGroupIds((prev) =>
                                e.target.checked
                                  ? Array.from(new Set([...prev, ...ids]))
                                  : prev.filter((x) => !ids.includes(x))
                              );
                            }}
                          />
                          <span>
                            Chọn tất cả {groupQuery || groupAccountFilter ? 'đang lọc' : ''} ({selectableVisibleGroups.length})
                          </span>
                        </label>
                        <span className="tiny muted">
                          Đã chọn <b>{selectedGroupIds.length}</b> nhóm · tổng khoảng <b>{selectedGroupMembers.toLocaleString('vi-VN')}</b> thành viên
                        </span>
                        {selectedGroupIds.length > 0 && (
                          <button type="button" className="btn ghost sm" onClick={() => setSelectedGroupIds([])}>
                            Bỏ chọn tất cả
                          </button>
                        )}
                      </div>

                      {selectedGroupIds.length > 0 && (
                        <div className="zgp-chips">
                          {selectedGroupIds.map((gid) => {
                            const g = groups.find((x) => x.group_id === gid);
                            return (
                              <span key={gid} className="zgp-chip" title={g?.group_name || gid}>
                                <span className="truncate">{g?.group_name || gid}</span>
                                <button type="button" aria-label="Bỏ nhóm" onClick={() => toggleGroup(gid)}>
                                  <X />
                                </button>
                              </span>
                            );
                          })}
                        </div>
                      )}

                      {visibleGroups.length === 0 ? (
                        <div className="empty">
                          {groupOnlySelected ? 'Chưa chọn nhóm nào.' : 'Không có nhóm nào khớp từ khóa.'}
                        </div>
                      ) : (
                        <div className="zgp-list">
                          {visibleGroups.map((g) => {
                            const disabled = g.post_permission === 'readonly' && taskType === 'post';
                            const checked = selectedGroupIds.includes(g.group_id);
                            return (
                              <label
                                key={g.id}
                                className={`zgp-row ${checked ? 'selected' : ''} ${disabled ? 'disabled' : ''}`}
                                title={disabled ? 'Nhóm chỉ cho trưởng/phó nhóm đăng bài' : g.group_name}
                              >
                                <input
                                  type="checkbox"
                                  disabled={disabled}
                                  checked={checked}
                                  onChange={() => toggleGroup(g.group_id)}
                                />
                                <ZaloContactAvatar src={g.avatar} name={g.group_name} />
                                <div className="zgp-info">
                                  <div className="strong small truncate">{g.group_name}</div>
                                  <div className="tiny muted truncate">
                                    {g.total_members.toLocaleString('vi-VN')} thành viên · {g.account_name}
                                  </div>
                                </div>
                                {disabled ? (
                                  <span className="badge neutral">Chặn đăng</span>
                                ) : null}
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {targetSourceMode === 'manual' && (
                <div className="stack" style={{ gap: 10 }}>
                  <div className="zgm-upload">
                    <FileSpreadsheet className="zgm-upload-ico" />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="strong small">Nhập từ tệp Excel / CSV</div>
                      <div className="tiny muted">
                        Cần cột <b>Số điện thoại</b> (hoặc <b>UID</b>) và <b>Họ tên</b>.
                      </div>
                      {fileInfo && <div className="tiny" style={{ color: '#16a34a', marginTop: 4 }}>✓ {fileInfo}</div>}
                    </div>
                    <div className="row wrap" style={{ gap: 6 }}>
                      <button type="button" className="btn ghost sm" onClick={downloadTargetTemplate}>
                        <Download className="icon" /> Tệp mẫu
                      </button>
                      <label className="btn primary sm" style={{ cursor: 'pointer' }}>
                        Chọn tệp
                        <input type="file" accept=".xlsx,.xls,.csv,.txt" hidden onChange={handleCsvUpload} />
                      </label>
                    </div>
                  </div>
                  <label className="small strong">
                    Danh sách (mỗi dòng 1 người)
                    <textarea
                      className="field"
                      rows={6}
                      placeholder="0912345678 - Anh Tuấn&#10;0987654321 - Chị Lan"
                      value={targetsText}
                      onChange={(e) => setTargetsText(e.target.value)}
                    />
                  </label>
                  {targetsText.trim() && (
                    <div className="tiny muted">
                      Đang có <b>{targetsText.split(/\r?\n/).filter((l) => l.trim()).length}</b> dòng trong danh sách.
                    </div>
                  )}
                </div>
              )}

              {targetSourceMode === 'group_members' && (
                <div className="stack" style={{ gap: 10 }}>
                  {taskType === 'group' && (
                    <div>
                      <div className="small strong" style={{ marginBottom: 6 }}>
                        Hành động với thành viên
                      </div>
                      <div className="grid2 zcs-choice2">
                        {(
                          [
                            ['message', 'Nhắn tin riêng', 'Tối đa 30/ngày mỗi nick'],
                            ['friend', 'Kết bạn', 'Tối đa 20/ngày mỗi nick'],
                          ] as const
                        ).map(([val, head, desc]) => (
                          <label key={val} className={`zalo-choice ${gmAction === val ? 'selected' : ''}`}>
                            <input
                              type="radio"
                              name="zalo_group_action"
                              checked={gmAction === val}
                              onChange={() => {
                                setGmAction(val);
                                setDailyLimit(val === 'friend' ? 20 : 30);
                              }}
                            />
                            <div>
                              <div className="strong small">{head}</div>
                              <div className="tiny muted">{desc}</div>
                            </div>
                          </label>
                        ))}
                      </div>
                    </div>
                  )}
                  <div className="between wrap" style={{ gap: 8 }}>
                    <div className="small strong">Nhóm &amp; thành viên · {pickedCount} đã chọn</div>
                    {pickedCount > 0 && (
                      <button type="button" className="btn ghost sm" onClick={() => setPickedMembers({})}>
                        Bỏ chọn tất cả ({pickedCount})
                      </button>
                    )}
                  </div>
                  {groups.length === 0 ? (
                    <div className="empty">
                      Chưa có nhóm Zalo nào. Vào{' '}
                      <Link to="/zalo/accounts" className="strong blue">
                        Tài khoản Zalo
                      </Link>{' '}
                      bấm <b>Đồng bộ</b> để tải nhóm.
                    </div>
                  ) : (
                    <>
                      <div className="row" style={{ gap: 8 }}>
                        <select
                          className="field"
                          style={{ flex: 1, minWidth: 0 }}
                          value={gmGroupKey}
                          onChange={(e) => void loadGroupMembers(e.target.value)}
                        >
                          <option value="">— Chọn nhóm Zalo —</option>
                          {groupsByAccount.map(([accName, list]) => (
                            <optgroup key={accName} label={accName}>
                              {list.map((g) => {
                                const v = groupVis?.[`${g.account_id}|${g.group_id}`];
                                return (
                                  <option key={g.id} value={`${g.account_id}|${g.group_id}`}>
                                    {v?.locked ? '🔒 ' : v ? '✅ ' : ''}
                                    {g.group_name} ({g.total_members} thành viên)
                                    {v?.locked ? ' · nhóm khóa danh sách' : ''}
                                  </option>
                                );
                              })}
                            </optgroup>
                          ))}
                        </select>
                        {gmGroupKey && (
                          <button
                            type="button"
                            className="btn ghost sm"
                            title="Tải lại thành viên"
                            disabled={gmLoading}
                            onClick={() => void loadGroupMembers(gmGroupKey, true)}
                          >
                            <RefreshCw className="icon" />
                          </button>
                        )}
                      </div>

                      {groupVis && Object.keys(groupVis).length > 0 && (
                        <div className="tiny muted">
                          ✅ xem đủ thành viên · 🔒 khóa danh sách ({lockedGroupCount}/{Object.keys(groupVis).length} nhóm): chỉ lấy được quản trị viên và người từng nhắn trong nhóm.
                        </div>
                      )}
                      {!gmGroupKey ? (
                        <div className="empty">
                          <Users className="icon" /> Chọn 1 nhóm để xem thành viên. Có thể chọn người từ nhiều nhóm.
                        </div>
                      ) : gmLoading ? (
                        <div className="empty">
                          <Loader2 className="icon spin" /> Đang lấy thành viên từ Zalo (nhóm đông có thể mất 30–60 giây)...
                        </div>
                      ) : gmError ? (
                        <div className="zalo-note red">
                          <ShieldAlert className="icon" />
                          <div>{gmError}</div>
                        </div>
                      ) : (
                        <>
                          <div className="zalo-contact-filters">
                            <div className="tasks-search-box" style={{ flex: '1 1 220px' }}>
                              <Search className="tasks-search-ico" />
                              <input
                                type="search"
                                placeholder="Tìm tên hoặc UID thành viên..."
                                aria-label="Tìm thành viên nhóm"
                                value={gmQuery}
                                onChange={(e) => setGmQuery(e.target.value)}
                              />
                            </div>
                            {wantsFriend && (
                              <label className="row small" style={{ gap: 6, cursor: 'pointer' }}>
                                <input
                                  type="checkbox"
                                  checked={gmHideFriends}
                                  onChange={(e) => setGmHideFriends(e.target.checked)}
                                />
                                Ẩn người đã là bạn bè
                              </label>
                            )}
                          </div>
                          {gmMeta && gmMeta.total_member > gmMembers.length + 1 && (
                            <div className="zalo-note info">
                              <Info className="icon" />
                              <div className="small">
                                Zalo chỉ cho tài khoản này xem <b>{gmMembers.length}</b> trên <b>{gmMeta.total_member}</b> thành viên.{' '}
                                {gmMeta.lock_view_member
                                  ? `Nhóm này bật chế độ "Chỉ trưởng/phó nhóm xem được danh sách thành viên". Zalo chặn ở máy chủ, kể cả trên app Zalo anh cũng chỉ thấy quản trị viên. Hệ thống đã gom thêm ${gmMeta.from_history || 0} người từng nhắn trong lịch sử nhóm. Muốn lấy đủ, cần nhờ trưởng nhóm cho anh làm phó nhóm, hoặc chọn nhóm có dấu ✅.`
                                  : !gmMeta.link_enabled
                                    ? 'Với nhóm đông, Zalo chỉ trả một phần danh sách. Nếu trưởng nhóm bật "Link tham gia nhóm", hệ thống sẽ lấy được thêm (em không tự bật vì sẽ đổi cài đặt nhóm).'
                                    : 'Zalo giới hạn danh sách trả về cho nhóm này.'}{' '}
                                Danh sách đã gồm cả những người từng nhắn trong nhóm.
                              </div>
                            </div>
                          )}
                          <div className="between wrap" style={{ gap: 8 }}>
                            <span className="tiny muted">
                              {gmMeta && gmMeta.total_member > gmMembers.length + 1
                                ? `Lấy được ${gmMembers.length}/${gmMeta.total_member} thành viên`
                                : `Nhóm có ${gmMembers.length} thành viên`}
                              {` · ${gmMembers.filter((m) => m.is_friend).length} người đã là bạn bè`}
                              {' '}· đang hiện {filteredMembers.length}
                            </span>
                            <div className="row wrap" style={{ gap: 6 }}>
                              <button
                                type="button"
                                className="btn ghost sm"
                                disabled={filteredMembers.length === 0}
                                onClick={selectAllMembers}
                              >
                                Chọn tất cả đang hiện ({filteredMembers.length})
                              </button>
                              {filteredMembers.some((m) => pickedMembers[m.uid]) && (
                                <button type="button" className="btn ghost sm" onClick={unselectGroupMembers}>
                                  Bỏ chọn nhóm này
                                </button>
                              )}
                            </div>
                          </div>
                          {filteredMembers.length === 0 ? (
                            <div className="empty">Không có thành viên nào phù hợp.</div>
                          ) : (
                            <div className="zalo-contact-picker">
                              {filteredMembers.map((m) => {
                                const checked = Boolean(pickedMembers[m.uid]);
                                return (
                                  <label key={m.uid} className={`zalo-choice zalo-contact-card ${checked ? 'selected' : ''}`}>
                                    <input type="checkbox" checked={checked} onChange={() => toggleMember(m)} />
                                    <ZaloContactAvatar src={m.avatar} name={m.name} />
                                    <div className="zalo-contact-info">
                                      <div className="zalo-contact-head">
                                        <span className="strong small truncate" title={m.name}>
                                          {m.name}
                                        </span>
                                      </div>
                                      <div className="zalo-contact-meta">
                                        {m.is_admin && <span className="badge blue">Quản trị nhóm</span>}
                                        {m.is_friend ? (
                                          <span className="badge green">Đã là bạn</span>
                                        ) : (
                                          <span className="badge neutral">Chưa kết bạn</span>
                                        )}
                                      </div>
                                      <div className="tiny muted truncate">UID: {m.uid}</div>
                                    </div>
                                  </label>
                                );
                              })}
                            </div>
                          )}
                        </>
                      )}
                    </>
                  )}
                </div>
              )}

              <label className="row" style={{ gap: 8, alignItems: 'flex-start', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={consentChecked}
                  onChange={(e) => setConsentChecked(e.target.checked)}
                  style={{ marginTop: 3 }}
                />
                <span className="small">
                  Danh sách có căn cứ liên hệ, đã loại người từ chối nhận tin.
                </span>
              </label>
            </div>
          </section>

          {/* KHỐI 2: Nội dung & Đính kèm */}
          <section className="card zcs-card">
            <div className="stack">
              <div>
                <h2>
                  <span className="zcs-step">2</span>Nội dung
                </h2>
              </div>

              <label className="small strong">
                Lấy từ kết quả AI (tùy chọn)
                <select
                  className="field"
                  value={selectedContentTaskId}
                  onChange={(e) => handleSelectAiContentTask(e.target.value)}
                >
                  <option value="">— Tự soạn —</option>
                  {aiSources.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.code} · {t.title}
                      {t.output_files.length > 0 ? ` (${t.output_files.length} tệp)` : ''}
                    </option>
                  ))}
                </select>
              </label>

              <div className="small strong">
                <label htmlFor="zcs-message-content" style={{ display: 'block', marginBottom: 4 }}>
                  Nội dung chính
                </label>
                <textarea
                  id="zcs-message-content"
                  ref={messageTextareaRef}
                  className="field"
                  rows={6}
                  placeholder={'Ví dụ tách 2–3 tin ngắn:\nChào {ten} 😊\n\nBên em là SocGO, đang tuyển đối tác tài xế với chính sách linh hoạt.\n\n{xung_ho} có muốn em gửi thông tin đăng ký chi tiết không ạ?'}
                  value={messageContent}
                  onChange={(e) => setMessageContent(e.target.value)}
                />
                <ZaloMessageSplitTools
                  value={messageContent}
                  onChange={setMessageContent}
                  textareaRef={messageTextareaRef}
                  sampleTargetName={previewTargets[0]?.name}
                  isFriendRequest={taskType === 'friend'}
                />
              </div>

              <label className="small strong">
                Biến thể (tùy chọn, gửi luân phiên)
                <textarea
                  className="field"
                  rows={2}
                  placeholder="Phiên bản thay thế (nếu có)..."
                  value={variantContent}
                  onChange={(e) => setVariantContent(e.target.value)}
                />
              </label>

              <div className="small strong">
                Ảnh / video (tùy chọn)
                <ZaloMediaPicker value={media} onChange={setMedia} />
              </div>

              {attachments.length > 0 && (
                <div className="zalo-note info">
                  <Info className="icon" />
                  <div>Tệp đính kèm từ phiếu AI: {attachments.join(', ')}</div>
                </div>
              )}
            </div>
          </section>
        </div>

        <div className="zcs-side-col">
          {/* KHỐI 3: Tài khoản & Lịch chạy */}
          <section className="card zcs-card">
            <div className="stack">
              <div>
                <h2>
                  <span className="zcs-step">3</span>Tài khoản &amp; lịch chạy
                </h2>
                <p className="zcs-hint">Chỉ nick Online. Tự luân phiên, chạy trong 07:00–21:00.</p>
              </div>

              {accounts.length === 0 ? (
                <div className="zalo-note">
                  <ShieldAlert className="icon" />
                  <div>
                    Chưa kết nối Zalo. Vẫn tạo được chiến dịch chờ duyệt, rồi vào{' '}
                    <Link to="/zalo/accounts" className="strong blue">
                      Tài khoản Zalo
                    </Link>{' '}
                    quét QR sau.
                  </div>
                </div>
              ) : (
                <div className="zcs-acc-list">
                  {accounts.map((acc) => {
                    const disabled = acc.status !== 'active' || !acc.enabled;
                    const checked = selectedAccountIds.includes(acc.id);
                    return (
                      <label
                        key={acc.id}
                        className={`zalo-choice ${checked ? 'selected' : ''} ${disabled ? 'disabled' : ''}`}
                      >
                        <input
                          type="checkbox"
                          disabled={disabled}
                          checked={checked}
                          onChange={() => toggleAccount(acc.id)}
                        />
                        <span className="zacc-ava">
                          <ZaloContactAvatar src={acc.avatar} name={acc.name} />
                          <i className={`zacc-dot ${acc.status === 'active' && acc.enabled ? 'on' : acc.status === 'restricted' ? 'bad' : ''}`} />
                        </span>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div className="strong small truncate">{acc.name}</div>
                          <div className="tiny muted truncate">
                            {acc.status === 'active'
                              ? 'Online'
                              : acc.status === 'restricted'
                              ? 'Hạn chế'
                              : 'Offline'}
                            {acc.account_group ? ` · ${acc.account_group}` : ''}
                          </div>
                          {(() => {
                            const kind = taskType === 'friend' || (taskType === 'group' && gmAction === 'friend')
                              ? 'friend'
                              : taskType === 'post'
                                ? 'post'
                                : 'message';
                            const used = kind === 'friend' ? acc.friends_sent_today : kind === 'post' ? acc.posts_sent_today : acc.sent_today;
                            const limit = kind === 'friend' ? acc.daily_friend_limit : kind === 'post' ? acc.daily_group_post_limit : acc.daily_stranger_limit;
                            const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
                            return (
                              <div className="zacc-quota">
                                <span className="tiny muted">
                                  {used}/{limit} {kind === 'friend' ? 'lời mời' : kind === 'post' ? 'bài' : 'tin'} hôm nay
                                </span>
                                <span className="zacc-bar">
                                  <i style={{ width: `${pct}%` }} className={pct >= 90 ? 'full' : ''} />
                                </span>
                              </div>
                            );
                          })()}
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}

              <div className="grid2 zcs-sched">
                <label className="small strong">
                  Bắt đầu (từ 07:00)
                  <input
                    type="time"
                    min="07:00"
                    max="21:00"
                    className="field"
                    value={startTime}
                    onChange={(e) => setStartTime(e.target.value)}
                  />
                </label>
                <label className="small strong">
                  Kết thúc (đến 21:00)
                  <input
                    type="time"
                    min="07:00"
                    max="21:00"
                    className="field"
                    value={endTime}
                    onChange={(e) => setEndTime(e.target.value)}
                  />
                </label>
                <label className="small strong">
                  Giới hạn / nick / ngày
                  <input
                    type="number"
                    min={1}
                    max={200}
                    className="field"
                    value={dailyLimit}
                    onChange={(e) => setDailyLimit(Number(e.target.value))}
                  />
                </label>
                <label className="small strong">
                  Phân bổ nick
                  <select
                    className="field"
                    value={distributionMode}
                    onChange={(e) => setDistributionMode(e.target.value)}
                  >
                    <option value="rotate">Luân phiên theo hạn mức</option>
                    {taskType === 'join_group' && (
                      <option value="all_accounts">Tất cả nick cùng tham gia</option>
                    )}
                    <option value="assigned">Theo nick phụ trách</option>
                  </select>
                </label>
                <label className="small strong">
                  Giãn cách từ (giây)
                  <input
                    type="number"
                    min={10}
                    max={600}
                    className="field"
                    value={minDelaySec}
                    onChange={(e) => setMinDelaySec(Number(e.target.value))}
                  />
                </label>
                <label className="small strong">
                  Giãn cách đến (giây)
                  <input
                    type="number"
                    min={15}
                    max={900}
                    className="field"
                    value={maxDelaySec}
                    onChange={(e) => setMaxDelaySec(Number(e.target.value))}
                  />
                </label>
              </div>
            </div>
          </section>

          {/* KHỐI 4: Tóm tắt & Gửi duyệt 1 chạm */}
          <section className="card zcs-card zcs-summary-card">
            <div className="stack">
              <div className="between">
                <h2>
                  <span className="zcs-step">4</span>Xem lại &amp; gửi duyệt
                </h2>
                <span className="badge red">Mức đỏ</span>
              </div>

              <div>
                <div className="zalo-kv">
                  <span className="muted">Tác vụ</span>
                  <strong>{ZALO_TASK_TYPE_LABELS[taskType]}</strong>
                </div>
                <div className="zalo-kv">
                  <span className="muted">Đối tượng</span>
                  <strong>{previewTargets.length} đối tượng</strong>
                </div>
                <div className="zalo-kv">
                  <span className="muted">Tài khoản</span>
                  <strong>
                    {selectedAccountsNames.length > 0
                      ? `${selectedAccountsNames.length} nick · ${selectedAccountsNames.join(', ')}`
                      : 'Tự chọn nick online'}
                  </strong>
                </div>
                <div className="zalo-kv">
                  <span className="muted">Nhịp độ</span>
                  <strong>
                    {startTime}–{endTime} · {minDelaySec}–{maxDelaySec}s · {dailyLimit}/ngày
                  </strong>
                </div>
              </div>

              <label className="row" style={{ gap: 8, alignItems: 'flex-start', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={confirmReview}
                  onChange={(e) => setConfirmReview(e.target.checked)}
                  style={{ marginTop: 3 }}
                />
                <span className="small">Đã rà soát nội dung, đối tượng và quyền liên hệ.</span>
              </label>

              <div className="row zcs-submit-row" style={{ gap: 8, justifyContent: 'flex-end' }}>
                <Link className="btn" to="/zalo/campaigns">
                  Hủy
                </Link>
                <button
                  type="button"
                  className="btn primary"
                  style={{ flex: 1, justifyContent: 'center' }}
                  disabled={submitting}
                  onClick={handleSubmit}
                >
                  {submitting ? 'Đang gửi duyệt...' : 'Tạo & gửi duyệt'}
                </button>
              </div>
            </div>
          </section>
        </div>
      </div>
      )}
    </>
  );
}
