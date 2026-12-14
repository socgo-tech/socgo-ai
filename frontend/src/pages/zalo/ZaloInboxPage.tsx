import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  AtSign,
  Bell,
  BellOff,
  Check,
  CheckCheck,
  ChevronDown,
  Download,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  Info,
  Loader2,
  MessageSquare,
  Mic,
  PanelRight,
  Paperclip,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Star,
  Users,
  X,
} from 'lucide-react';
import { api, withMediaToken } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { ZaloCustomerProfileCard } from '@/components/ZaloCustomerProfileCard';
import {
  INITIAL_DATE_RANGE,
  isDateRangeActive,
  matchesDateRange,
  type DatePreset,
  type DateRangeValue,
} from '@/components/DateRangeFilter';
import { formatDateVi, formatTimeVi, normalizeVi } from '@/lib/utils';
import {
  MAX_ATTACHMENT_SIZE_BYTES,
  extractClipboardFiles,
  validateAttachmentFiles,
  type AttachmentInputSource,
  type AttachmentValidationMode,
} from '@/lib/attachments';
import type {
  CrmCustomer,
  ZaloAccount,
  ZaloCampaign,
  ZaloChatMessage,
  ZaloConversation,
} from '@/types';

type InboxFilterTab = 'all' | 'direct' | 'group' | 'unread';
type RightPanelTab = 'ai' | 'info';

interface PendingZaloFile {
  stored_name: string;
  original_name: string;
  url: string;
  mimetype: string;
  size: number;
  is_image: boolean;
}

interface ZaloMemberItem {
  uid: string;
  name: string;
  avatar: string | null;
  is_all: boolean;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatFileSize(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function parseAttachmentUrls(raw?: string | null): string[] {
  if (!raw) return [];
  const trimmed = raw.trim();
  if (trimmed.startsWith('[')) {
    try {
      const arr = JSON.parse(trimmed);
      if (Array.isArray(arr)) return arr.filter((u): u is string => typeof u === 'string' && Boolean(u));
    } catch {
      // fall through
    }
  }
  return [trimmed];
}

function renderRichZaloText(
  text: string,
  knownNames: string[],
  ownAccountName?: string | null
): React.ReactNode {
  if (!text) return null;

  // Build dynamic regex matching: URLs | @All | known @MemberName | fallback capitalized @Name
  const sortedNames = Array.from(
    new Set(knownNames.map((n) => n.trim()).filter((n) => n.length >= 2 && n.toLowerCase() !== 'all'))
  ).sort((a, b) => b.length - a.length);

  const parts: string[] = ['https?:\\/\\/[^\\s]+', '@All\\b'];
  if (sortedNames.length > 0) {
    parts.push(`@(?:${sortedNames.map(escapeRegExp).join('|')})`);
  }
  // Fallback for Vietnamese capitalized mentions (e.g. @Lê Công Minh, @Tiến Thao)
  parts.push(
    '@[A-ZÀ-Ỹ][\\p{L}\\d_.-]*(?:\\s+[A-ZÀ-Ỹ][\\p{L}\\d_.-]*){0,3}'
  );

  const re = new RegExp(`(${parts.join('|')})`, 'gu');
  const ownLower = (ownAccountName || '').trim().toLowerCase();
  const nodes: React.ReactNode[] = [];
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = re.exec(text)) !== null) {
    const start = match.index;
    const token = match[0];
    // Avoid matching emails like abc@Domain.com
    if (token.startsWith('@') && start > 0 && /[\w.]/.test(text[start - 1])) {
      continue;
    }
    if (start > lastIdx) {
      nodes.push(<React.Fragment key={`t-${keyIdx++}`}>{text.slice(lastIdx, start)}</React.Fragment>);
    }
    if (/^https?:\/\//i.test(token)) {
      nodes.push(
        <a
          key={`u-${keyIdx++}`}
          href={token}
          target="_blank"
          rel="noopener noreferrer"
          className="zalo-inline-link"
        >
          {token}
        </a>
      );
    } else {
      const bare = token.slice(1).trim().toLowerCase();
      const isAll = bare === 'all';
      const isMe = Boolean(ownLower && bare === ownLower);
      nodes.push(
        <span
          key={`m-${keyIdx++}`}
          className={`zalo-mention ${isAll ? 'all' : isMe ? 'me' : ''}`}
        >
          {token}
        </span>
      );
    }
    lastIdx = start + token.length;
  }

  if (lastIdx < text.length) {
    nodes.push(<React.Fragment key={`t-${keyIdx++}`}>{text.slice(lastIdx)}</React.Fragment>);
  }
  return nodes;
}

function ZaloMessageBody({
  msg,
  knownNames,
  ownAccountName,
  onPreviewImage,
}: {
  msg: ZaloChatMessage;
  knownNames: string[];
  ownAccountName?: string | null;
  onPreviewImage: (url: string, name?: string | null) => void;
}) {
  const type = (msg.message_type || 'text').toLowerCase();
  const urls = parseAttachmentUrls(msg.attachment_url);
  const primaryUrl = urls[0] || '';
  const isImageByUrl =
    Boolean(primaryUrl) &&
    (/\.(jpe?g|png|gif|webp|bmp)(\?.*)?$/i.test(primaryUrl) || primaryUrl.includes('/api/zalo-media/'));
  const hidePlaceholderText =
    urls.length > 0 &&
    ['[Hình ảnh]', '[Đính kèm]', '[Tệp đính kèm]', '[Nhãn dán]', '[Video]', '[Tin nhắn thoại]'].includes(
      (msg.content || '').trim()
    );

  return (
    <div className="zalo-msg-content">
      {/* Image / Album / Sticker */}
      {(type === 'image' || type === 'sticker' || (type !== 'file' && type !== 'video' && type !== 'voice' && type !== 'link' && isImageByUrl)) &&
        urls.length > 0 && (
          <div className={urls.length > 1 ? 'zalo-msg-album' : 'zalo-msg-media'}>
            {urls.map((u, idx) => (
              <button
                key={idx}
                type="button"
                className={`zalo-img-btn ${type === 'sticker' ? 'sticker' : ''}`}
                onClick={() => onPreviewImage(u, msg.attachment_name)}
                title="Bấm để xem ảnh lớn"
              >
                <img
                  src={withMediaToken(u)}
                  alt={msg.attachment_name || 'Ảnh đính kèm Zalo'}
                  referrerPolicy="no-referrer"
                  loading="lazy"
                />
              </button>
            ))}
          </div>
        )}

      {/* Video */}
      {type === 'video' && primaryUrl && (
        <div className="zalo-msg-media">
          <video controls preload="metadata" src={withMediaToken(primaryUrl)} className="zalo-msg-video" />
        </div>
      )}

      {/* Voice / Audio */}
      {type === 'voice' && primaryUrl && (
        <div className="zalo-voice-box">
          <Mic style={{ width: 15, height: 15, flex: 'none', color: 'var(--primary-text)' }} />
          <audio controls preload="metadata" src={withMediaToken(primaryUrl)} style={{ height: 32, maxWidth: 230 }} />
        </div>
      )}

      {/* Document / File Attachment */}
      {type === 'file' && (
        <a
          href={primaryUrl ? withMediaToken(primaryUrl) : '#'}
          target="_blank"
          rel="noopener noreferrer"
          className="zalo-file-card"
          onClick={(e) => {
            if (!primaryUrl) e.preventDefault();
          }}
        >
          <span className="zalo-file-ico">
            <FileText style={{ width: 18, height: 18 }} />
          </span>
          <span className="grow" style={{ minWidth: 0 }}>
            <span className="zalo-file-name truncate">
              {msg.attachment_name || msg.content || 'Tệp đính kèm'}
            </span>
            <span className="tiny muted">
              {primaryUrl ? 'Bấm để mở / tải tệp' : 'Tệp Zalo (không có liên kết tải trực tiếp)'}
            </span>
          </span>
          {primaryUrl && <Download style={{ width: 15, height: 15, flex: 'none', color: 'var(--primary-text)' }} />}
        </a>
      )}

      {/* Shared Link Card */}
      {type === 'link' && primaryUrl && (
        <a href={primaryUrl} target="_blank" rel="noopener noreferrer" className="zalo-link-card">
          <ExternalLink style={{ width: 15, height: 15, flex: 'none', color: 'var(--primary-text)', marginTop: 2 }} />
          <span className="grow" style={{ minWidth: 0 }}>
            <span className="strong small truncate" style={{ display: 'block', color: 'var(--ink)' }}>
              {msg.attachment_name || primaryUrl}
            </span>
            <span className="tiny muted truncate" style={{ display: 'block' }}>
              {primaryUrl}
            </span>
          </span>
        </a>
      )}

      {/* Text / Caption */}
      {!hidePlaceholderText &&
        !(type === 'file' && msg.content === msg.attachment_name) &&
        msg.content && (
          <div style={{ marginTop: urls.length > 0 || type === 'file' || type === 'link' ? 6 : 0 }}>
            {renderRichZaloText(msg.content, knownNames, ownAccountName)}
          </div>
        )}
    </div>
  );
}

const LEAD_OPTIONS = ['Hot', 'Warm', 'Cool'] as const;

function getLeadBadgeTone(label?: string | null): string {
  if (label === 'Hot') return 'red';
  if (label === 'Warm') return 'orange';
  if (label === 'Cool') return 'blue';
  if (label === 'Đã hẹn') return 'green';
  if (label === 'Quan tâm') return 'blue';
  return '';
}

const FALLBACK_CRM_STAGES: { stage_number: number; name: string; short_name: string | null; color: string }[] = [
  { stage_number: 1, name: 'Tiếp cận mới', short_name: 'Mới', color: '#64748b' },
  { stage_number: 2, name: 'Đã liên hệ / Gửi thông tin', short_name: 'Đã liên hệ', color: '#0056e0' },
  { stage_number: 3, name: 'Đang quan tâm / Tư vấn', short_name: 'Tư vấn', color: '#7c3aed' },
  { stage_number: 4, name: 'Thẩm định / Hoàn tất hồ sơ', short_name: 'Hồ sơ', color: '#d97706' },
  { stage_number: 5, name: 'Chốt thành công', short_name: 'Thành công', color: '#16a34a' },
  { stage_number: 6, name: 'Chăm sóc lại / Tạm hoãn', short_name: 'Chăm sóc lại', color: '#dc2626' },
];

const QUICK_TEMPLATES = [
  'Chào anh/chị, SocGO gửi anh/chị thông tin đăng ký đối tác tài xế xe 4–7 chỗ nhé. Anh/chị cần hỗ trợ thêm bước nào không ạ?',
  'Dạ em đã ghi nhận thông tin của anh/chị. Đội ngũ SocGO sẽ gọi tư vấn chi tiết vào khung giờ thuận tiện nhất ạ.',
  'Dạ cảm ơn anh/chị đã phản hồi. Chúc anh/chị một ngày nhiều sức khỏe và bình an!',
];

function getInitials(name?: string | null): string {
  const parts = String(name || 'Z')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'ZL';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[parts.length - 1][0] || ''}`.toUpperCase() || 'ZL';
}

const MAX_CACHE_CONVS = 50;

interface CachedThreadEntry {
  conversation: ZaloConversation;
  messages: ZaloChatMessage[];
  hasMore: boolean;
  crmCustomer?: CrmCustomer | null;
  ts: number;
}

function lruGet<K, V>(map: Map<K, V>, key: K): V | undefined {
  if (!map.has(key)) return undefined;
  const val = map.get(key)!;
  map.delete(key);
  map.set(key, val);
  return val;
}

function lruSet<K, V>(map: Map<K, V>, key: K, val: V, max = MAX_CACHE_CONVS) {
  if (map.has(key)) map.delete(key);
  map.set(key, val);
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

const ZaloAvatar = React.memo(function ZaloAvatar({
  src,
  name,
  className = 'avatar',
  style,
}: {
  src?: string | null;
  name?: string | null;
  className?: string;
  style?: React.CSSProperties;
}) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [src]);

  if (src && !imgFailed) {
    return (
      <span className={className} style={{ ...style, padding: 0, overflow: 'hidden' }}>
        <img
          src={src}
          alt={name || 'Avatar'}
          referrerPolicy="no-referrer"
          loading="lazy"
          onError={() => setImgFailed(true)}
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', borderRadius: 'inherit' }}
        />
      </span>
    );
  }

  return (
    <span className={className} style={style}>
      {getInitials(name)}
    </span>
  );
});

const ZaloConvRow = React.memo(function ZaloConvRow({
  conv,
  isSelected,
  showAccountName,
  onSelect,
  onPrefetch,
}: {
  conv: ZaloConversation;
  isSelected: boolean;
  showAccountName: boolean;
  onSelect: (conv: ZaloConversation) => void;
  onPrefetch: (id: string) => void;
}) {
  const isGroup = conv.conversation_type === 'GROUP';
  return (
    <button
      type="button"
      className={`zalo-conv-item ${isSelected ? 'selected' : ''}`}
      onPointerDown={(e) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        onSelect(conv);
      }}
      onClick={() => onSelect(conv)}
      onMouseEnter={() => onPrefetch(conv.id)}
    >
      <div className="zalo-conv-avatar">
        <ZaloAvatar
          src={conv.peer_avatar}
          name={conv.peer_name}
          className={`avatar ${isGroup ? 'orange' : ''}`}
        />
        {isGroup && (
          <span className="zalo-grp-dot" title="Nhóm Zalo">
            <Users style={{ width: 10, height: 10 }} />
          </span>
        )}
      </div>

      <div style={{ minWidth: 0, flex: 1 }}>
        <div className="between" style={{ gap: 6 }}>
          <strong className="small truncate" style={{ fontWeight: conv.unread_count > 0 ? 700 : 600 }}>
            {conv.is_pinned ? '📌 ' : ''}
            {conv.peer_name}
          </strong>
          <span className="tiny muted">{formatTimeVi(conv.last_message_at)}</span>
        </div>
        <div className="between" style={{ gap: 6, marginTop: 2 }}>
          <span
            className="tiny truncate"
            style={{
              color: conv.unread_count > 0 ? 'var(--ink)' : 'var(--muted)',
              fontWeight: conv.unread_count > 0 ? 600 : 400,
            }}
          >
            {conv.last_message || '—'}
          </span>
          {conv.unread_count > 0 && <span className="zalo-unread-pill">{conv.unread_count}</span>}
        </div>
        {(showAccountName || conv.lead_label) && (
          <div className="row" style={{ gap: 6, marginTop: 3 }}>
            {showAccountName && <span className="tiny blue">{conv.account_name}</span>}
            {conv.lead_label && (
              <span
                className={`badge ${getLeadBadgeTone(conv.lead_label)}`}
                style={{ padding: '0 6px', fontSize: 10 }}
              >
                {conv.lead_label}
              </span>
            )}
          </div>
        )}
      </div>
    </button>
  );
});

const ZaloMessageStream = React.memo(function ZaloMessageStream({
  groupedMessages,
  activeConv,
  knownMentionNames,
  hasMore,
  loadingMore,
  onLoadOlder,
  onPreviewImage,
  streamRef,
  chatEndRef,
  onScroll,
}: {
  groupedMessages: { dateLabel: string; items: ZaloChatMessage[] }[];
  activeConv: ZaloConversation;
  knownMentionNames: string[];
  hasMore: boolean;
  loadingMore: boolean;
  onLoadOlder: () => void;
  onPreviewImage: (url: string, name?: string | null) => void;
  streamRef: React.RefObject<HTMLDivElement | null>;
  chatEndRef: React.RefObject<HTMLDivElement | null>;
  onScroll: () => void;
}) {
  return (
    <div className="zalo-ws-messages" ref={streamRef} onScroll={onScroll}>
      {hasMore && (
        <div style={{ display: 'flex', justifyContent: 'center', padding: '4px 0 8px' }}>
          <button
            type="button"
            className="btn ghost sm"
            disabled={loadingMore}
            onClick={onLoadOlder}
            style={{ fontSize: 11.5 }}
          >
            {loadingMore ? 'Đang tải tin cũ...' : '↑ Tải thêm tin nhắn cũ hơn'}
          </button>
        </div>
      )}
      {groupedMessages.length === 0 ? (
        <div className="empty" style={{ margin: 'auto' }}>
          <p className="small muted">Chưa có tin nhắn nào trong hội thoại này.</p>
        </div>
      ) : (
        groupedMessages.map((group) => (
          <React.Fragment key={group.dateLabel}>
            <div className="zalo-date-pill">{group.dateLabel}</div>
            {group.items.map((m, idx) => {
              const prev = idx > 0 ? group.items[idx - 1] : null;
              const sameSenderAsPrev =
                Boolean(prev) &&
                prev!.is_self === m.is_self &&
                (prev!.sender_id || prev!.sender_name) === (m.sender_id || m.sender_name);
              const showSenderName = !m.is_self && activeConv.conversation_type === 'GROUP' && !sameSenderAsPrev;
              const senderDisplayName = m.sender_name || activeConv.peer_name || 'Zalo';
              const senderAvatarUrl =
                m.sender_avatar || (activeConv.conversation_type !== 'GROUP' ? activeConv.peer_avatar : null);

              return (
                <div
                  key={m.id}
                  className={`zalo-msg-row ${m.is_self ? 'out' : 'in'} ${sameSenderAsPrev ? 'grouped' : ''}`}
                >
                  {!m.is_self && (
                    <ZaloAvatar
                      src={sameSenderAsPrev ? null : senderAvatarUrl}
                      name={senderDisplayName}
                      className={`zalo-msg-avatar ${sameSenderAsPrev ? 'spacer' : ''}`}
                    />
                  )}
                  <div className="zalo-msg-bubble">
                    {showSenderName && m.sender_name && (
                      <div className="zalo-msg-sender">{m.sender_name}</div>
                    )}
                    <ZaloMessageBody
                      msg={m}
                      knownNames={knownMentionNames}
                      ownAccountName={activeConv.account_name}
                      onPreviewImage={onPreviewImage}
                    />
                    <div className="zalo-msg-time">
                      <span>{formatTimeVi(m.created_at)}</span>
                      {m.is_self && (
                        <CheckCheck style={{ width: 13, height: 13, color: 'var(--primary-text)' }} />
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </React.Fragment>
        ))
      )}
      <div ref={chatEndRef} />
    </div>
  );
});

export function ZaloInboxPage() {
  const { showToast } = useToast();
  const chatStreamRef = useRef<HTMLDivElement>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const chatInputRef = useRef<HTMLTextAreaElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const sendingRef = useRef(false);

  // High-speed LRU caches + concurrency / abort guards
  const messageCacheRef = useRef<Map<string, CachedThreadEntry>>(new Map());
  const memberCacheRef = useRef<Map<string, ZaloMemberItem[]>>(new Map());
  const inflightPrefetchRef = useRef<Set<string>>(new Set());
  const messagesAbortRef = useRef<AbortController | null>(null);
  const membersAbortRef = useRef<AbortController | null>(null);
  const msgReqIdRef = useRef(0);
  const selectedIdRef = useRef('');
  const conversationsRef = useRef<ZaloConversation[]>([]);
  const realtimeTimerRef = useRef<number | null>(null);
  const skipNextAutoScrollRef = useRef(false);
  const prevSelectedScrollRef = useRef('');

  const [accounts, setAccounts] = useState<ZaloAccount[]>([]);
  const [campaigns, setCampaigns] = useState<ZaloCampaign[]>([]);
  const [conversations, setConversations] = useState<ZaloConversation[]>([]);
  conversationsRef.current = conversations;
  const [selectedId, setSelectedId] = useState<string>('');
  // Mở thẳng một hội thoại khi đi từ trang chiến dịch (?conv=<id>)
  const [searchParams] = useSearchParams();
  const focusConvRef = useRef<string>(searchParams.get('conv') || '');
  const [messages, setMessages] = useState<ZaloChatMessage[]>([]);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [loadingMoreMessages, setLoadingMoreMessages] = useState(false);

  // Filters & Navigation
  const [selectedAccountId, setSelectedAccountId] = useState(''); // Zone A left rail
  const [filterTab, setFilterTab] = useState<InboxFilterTab>('all');
  const [searchText, setSearchText] = useState('');
  const [campaignFilter, setCampaignFilter] = useState('');
  const [leadFilter, setLeadFilter] = useState('');
  const [dateRange, setDateRange] = useState<DateRangeValue>(INITIAL_DATE_RANGE);
  const [mobileChatOpen, setMobileChatOpen] = useState(false);

  // Mobile-first sheets for managing 10-50+ Zalo accounts & compact chat UX
  const [mobileAccountSheetOpen, setMobileAccountSheetOpen] = useState(false);
  const [accountSearch, setAccountSearch] = useState('');
  const [accountFilterMode, setAccountFilterMode] = useState<'all' | 'unread' | 'issue'>('all');
  const [pinnedAccountIds, setPinnedAccountIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('socgo_zalo_pinned_accounts');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
    } catch {
      return [];
    }
  });
  const [mobileFilterSheetOpen, setMobileFilterSheetOpen] = useState(false);
  const [mobileAttachMenuOpen, setMobileAttachMenuOpen] = useState(false);

  const togglePinAccount = useCallback((accId: string) => {
    setPinnedAccountIds((prev) => {
      const next = prev.includes(accId) ? prev.filter((id) => id !== accId) : [accId, ...prev];
      try {
        localStorage.setItem('socgo_zalo_pinned_accounts', JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  }, []);

  const activeFilterCount =
    (campaignFilter ? 1 : 0) + (leadFilter ? 1 : 0) + (isDateRangeActive(dateRange) ? 1 : 0);

  const selectedAccountObj = useMemo(
    () => accounts.find((a) => a.id === selectedAccountId) || null,
    [accounts, selectedAccountId]
  );

  const closeRightOnMobile = useCallback(() => {
    if (window.innerWidth <= 900) {
      setRightOpen(false);
    }
  }, []);

  // Right Panel (Zone D): collapsible + 2 tabs (AI CSKH | Thông tin)
  const [rightOpen, setRightOpen] = useState<boolean>(() => window.innerWidth >= 1200);
  const [rightTab, setRightTab] = useState<RightPanelTab>('ai');

  // Chat composer, attachments, @mentions & AI draft
  const [chatInput, setChatInput] = useState('');
  const [pendingFiles, setPendingFiles] = useState<PendingZaloFile[]>([]);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [lightbox, setLightbox] = useState<{ url: string; name?: string | null } | null>(null);
  const [convMembers, setConvMembers] = useState<ZaloMemberItem[]>([]);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionStart, setMentionStart] = useState<number>(-1);
  const [mentionIdx, setMentionIdx] = useState<number>(0);
  const [selectedMentions, setSelectedMentions] = useState<{ uid: string; name: string }[]>([]);
  const [aiDraft, setAiDraft] = useState('');
  const [leadLabel, setLeadLabel] = useState('');
  const [crmStages, setCrmStages] = useState<{ stage_number: number; name: string; short_name: string | null; color: string }[]>(FALLBACK_CRM_STAGES);
  const [crmCustomer, setCrmCustomer] = useState<CrmCustomer | null>(null);
  const [pipelineStage, setPipelineStage] = useState<number>(0);
  const [savingStage, setSavingStage] = useState(false);
  const [sending, setSending] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const isZaloOnline = (status?: string | null) =>
    ['active', 'online'].includes(String(status || '').toLowerCase());

  const loadAccountsAndCampaigns = useCallback(async () => {
    try {
      const accRes = await api.zaloListAccounts();
      setAccounts(accRes.data || []);
    } catch {
      // keep existing accounts on transient failure
    }
    try {
      const campList = await api.zaloListCampaigns();
      setCampaigns(campList || []);
    } catch {
      // keep existing campaigns
    }
    try {
      const sum = await api.crmSummary();
      if (sum?.stages && sum.stages.length > 0) {
        setCrmStages(
          sum.stages.map((s) => ({
            stage_number: s.stage_number,
            name: s.name,
            short_name: s.short_name ?? s.name,
            color: s.color,
          }))
        );
      }
    } catch {
      // keep fallback stages
    }
  }, []);

  const prefetchConversation = useCallback(async (convId: string) => {
    if (!convId || inflightPrefetchRef.current.has(convId)) return;
    const cached = messageCacheRef.current.get(convId);
    if (cached && Date.now() - cached.ts < 30_000) return;
    inflightPrefetchRef.current.add(convId);
    try {
      const res = await api.zaloInboxMessages(convId, { limit: 50 });
      lruSet(messageCacheRef.current, convId, {
        conversation: res.conversation,
        messages: res.messages,
        hasMore: Boolean(res.has_more),
        crmCustomer: res.crm_customer ?? null,
        ts: Date.now(),
      });
    } catch {
      // silent prefetch failure
    } finally {
      inflightPrefetchRef.current.delete(convId);
    }
  }, []);

  const loadConversations = useCallback(async () => {
    try {
      const convList = await api.zaloInbox({
        accountId: selectedAccountId || undefined,
        campaignId: campaignFilter || undefined,
      });
      setConversations(convList);
      const focusId = focusConvRef.current;
      if (focusId && convList.some((c) => c.id === focusId)) {
        focusConvRef.current = '';
        selectedIdRef.current = focusId;
        setSelectedId(focusId);
        setMobileChatOpen(true);
      }
      setSelectedId((prev) => {
        if (prev && convList.some((c) => c.id === prev)) {
          selectedIdRef.current = prev;
          return prev;
        }
        const firstId = convList[0]?.id || '';
        selectedIdRef.current = firstId;
        return firstId;
      });
      // Prefetch top 10 conversations cleanly in background (max 3 concurrent)
      const topIds = convList
        .slice(0, 10)
        .map((c) => c.id)
        .filter((id) => !messageCacheRef.current.has(id));
      if (topIds.length > 0) {
        window.setTimeout(() => {
          void (async () => {
            for (let i = 0; i < topIds.length; i += 3) {
              await Promise.all(topIds.slice(i, i + 3).map((id) => prefetchConversation(id)));
            }
          })();
        }, 60);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải hộp thư Zalo.');
    }
  }, [selectedAccountId, campaignFilter, prefetchConversation, showToast]);

  const loadMessages = useCallback(async (targetId?: string) => {
    const convId = targetId ?? selectedIdRef.current;
    if (!convId) {
      setMessages([]);
      setHasMoreMessages(false);
      return;
    }

    // 1. Instant render from LRU cache (or optimistic preview from last_message)
    const cached = lruGet(messageCacheRef.current, convId);
    if (cached) {
      setMessages(cached.messages);
      setHasMoreMessages(cached.hasMore);
      setAiDraft(cached.conversation.ai_suggested_reply || '');
      setLeadLabel(cached.conversation.lead_label || '');
      setCrmCustomer(cached.crmCustomer ?? null);
      setPipelineStage(cached.crmCustomer?.stage_number || cached.conversation.pipeline_stage || 0);
    } else {
      const convPreview = conversationsRef.current.find((c) => c.id === convId);
      setHasMoreMessages(false);
      setCrmCustomer(null);
      setPipelineStage(convPreview?.pipeline_stage || 0);
      if (convPreview?.last_message) {
        setMessages([
          {
            id: `opt-${convId}`,
            conversation_id: convId,
            sender_id: convPreview.peer_id,
            sender_type: 'customer',
            sender_name: convPreview.peer_name,
            sender_avatar: convPreview.peer_avatar || null,
            is_self: false,
            message_type: 'text',
            content: convPreview.last_message,
            attachment_url: null,
            attachment_name: null,
            created_at: convPreview.last_message_at || new Date().toISOString(),
          },
        ]);
        setAiDraft(convPreview.ai_suggested_reply || '');
        setLeadLabel(convPreview.lead_label || '');
      }
    }

    // 2. Abort stale in-flight request and fetch latest 50 in background (stale-while-revalidate)
    messagesAbortRef.current?.abort();
    const controller = new AbortController();
    messagesAbortRef.current = controller;
    const reqId = ++msgReqIdRef.current;

    try {
      const res = await api.zaloInboxMessages(convId, { limit: 50, signal: controller.signal });
      if (controller.signal.aborted || selectedIdRef.current !== convId || reqId !== msgReqIdRef.current) {
        return;
      }
      const prevCached = messageCacheRef.current.get(convId);
      const isIdentical =
        Boolean(prevCached) &&
        prevCached!.messages.length === res.messages.length &&
        prevCached!.messages[prevCached!.messages.length - 1]?.id === res.messages[res.messages.length - 1]?.id;

      lruSet(messageCacheRef.current, convId, {
        conversation: res.conversation,
        messages: res.messages,
        hasMore: Boolean(res.has_more),
        crmCustomer: res.crm_customer ?? null,
        ts: Date.now(),
      });
      if (!isIdentical) {
        setMessages(res.messages);
      }
      setHasMoreMessages(Boolean(res.has_more));
      setAiDraft(res.conversation.ai_suggested_reply || '');
      setLeadLabel(res.conversation.lead_label || '');
      setCrmCustomer(res.crm_customer ?? null);
      setPipelineStage(res.crm_customer?.stage_number || res.conversation.pipeline_stage || 0);
      if (res.conversation.peer_avatar) {
        setConversations((prev) =>
          prev.map((c) =>
            c.id === res.conversation.id && (!c.peer_avatar || c.unread_count > 0)
              ? { ...c, peer_avatar: c.peer_avatar || res.conversation.peer_avatar, unread_count: 0 }
              : c
          )
        );
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
    }
  }, []);

  const loadOlderMessages = useCallback(async () => {
    const convId = selectedIdRef.current;
    if (!convId || loadingMoreMessages || !hasMoreMessages || messages.length === 0) return;
    const oldest = messages[0];
    if (!oldest?.created_at || oldest.id.startsWith('opt-')) return;

    setLoadingMoreMessages(true);
    const streamEl = chatStreamRef.current;
    const prevHeight = streamEl?.scrollHeight || 0;
    try {
      const res = await api.zaloInboxMessages(convId, { limit: 50, before: oldest.created_at });
      if (selectedIdRef.current !== convId) return;
      skipNextAutoScrollRef.current = true;
      setMessages((prev) => {
        const seen = new Set(prev.map((m) => m.id));
        const merged = [...res.messages.filter((m) => !seen.has(m.id)), ...prev];
        const cached = messageCacheRef.current.get(convId);
        if (cached) {
          lruSet(messageCacheRef.current, convId, {
            ...cached,
            messages: merged,
            hasMore: Boolean(res.has_more),
          });
        }
        return merged;
      });
      setHasMoreMessages(Boolean(res.has_more));
      requestAnimationFrame(() => {
        if (streamEl) {
          streamEl.scrollTop = Math.max(0, streamEl.scrollHeight - prevHeight);
        }
      });
    } catch {
      // silent
    } finally {
      setLoadingMoreMessages(false);
    }
  }, [loadingMoreMessages, hasMoreMessages, messages]);

  const ensureMembersLoaded = useCallback(async (convId: string) => {
    if (!convId) return;
    const cached = lruGet(memberCacheRef.current, convId);
    if (cached) {
      if (selectedIdRef.current === convId) setConvMembers(cached);
      return;
    }
    membersAbortRef.current?.abort();
    const controller = new AbortController();
    membersAbortRef.current = controller;
    try {
      const list = await api.zaloInboxMembers(convId, controller.signal);
      if (controller.signal.aborted) return;
      lruSet(memberCacheRef.current, convId, list);
      if (selectedIdRef.current === convId) setConvMembers(list);
    } catch {
      if (!controller.signal.aborted && selectedIdRef.current === convId) setConvMembers([]);
    }
  }, []);

  const handleSelectConversation = useCallback(
    (conv: ZaloConversation) => {
      if (selectedIdRef.current === conv.id && mobileChatOpen) return;
      selectedIdRef.current = conv.id;
      setSelectedId(conv.id);
      setMobileChatOpen(true);

      // Optimistic unread clear immediately on UI
      if (conv.unread_count > 0) {
        setConversations((prev) =>
          prev.map((item) => (item.id === conv.id ? { ...item, unread_count: 0 } : item))
        );
      }

      // Immediately hydrate from cache so perception is < 16ms
      const cached = lruGet(messageCacheRef.current, conv.id);
      if (cached) {
        setMessages(cached.messages);
        setHasMoreMessages(cached.hasMore);
        setAiDraft(cached.conversation.ai_suggested_reply || '');
        setLeadLabel(cached.conversation.lead_label || '');
        setCrmCustomer(cached.crmCustomer ?? null);
        setPipelineStage(cached.crmCustomer?.stage_number || cached.conversation.pipeline_stage || 0);
      } else {
        setCrmCustomer(null);
        setPipelineStage(conv.pipeline_stage || 0);
      }
      const cachedMembers = lruGet(memberCacheRef.current, conv.id);
      if (cachedMembers) setConvMembers(cachedMembers);
    },
    [mobileChatOpen]
  );

  useEffect(() => {
    void loadAccountsAndCampaigns();
  }, [loadAccountsAndCampaigns]);

  useEffect(() => {
    void loadConversations();
  }, [loadConversations]);

  useEffect(() => {
    selectedIdRef.current = selectedId;
    void loadMessages(selectedId);
  }, [selectedId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Defer @mention members loading (cached per conversation; loads on @ or after 500ms)
  useEffect(() => {
    setMentionQuery(null);
    setSelectedMentions([]);
    if (!selectedId) {
      setConvMembers([]);
      return;
    }
    const cached = lruGet(memberCacheRef.current, selectedId);
    if (cached) {
      setConvMembers(cached);
      return;
    }
    setConvMembers([]);
    const timer = window.setTimeout(() => {
      void ensureMembersLoaded(selectedId);
    }, 500);
    return () => {
      window.clearTimeout(timer);
    };
  }, [selectedId, ensureMembersLoaded]);

  // Debounced 300ms realtime sync: updates current conversation & list without re-fetching all threads
  useRealtime(['zalo_inbox', 'zalo_accounts', 'crm_customers'], () => {
    if (realtimeTimerRef.current !== null) {
      window.clearTimeout(realtimeTimerRef.current);
    }
    realtimeTimerRef.current = window.setTimeout(() => {
      realtimeTimerRef.current = null;
      void loadAccountsAndCampaigns();
      void loadConversations();
      if (selectedIdRef.current) {
        void loadMessages(selectedIdRef.current);
      }
    }, 300);
  });

  useEffect(() => {
    return () => {
      if (realtimeTimerRef.current !== null) window.clearTimeout(realtimeTimerRef.current);
      messagesAbortRef.current?.abort();
      membersAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (skipNextAutoScrollRef.current) {
      skipNextAutoScrollRef.current = false;
      return;
    }
    const switched = prevSelectedScrollRef.current !== selectedId;
    prevSelectedScrollRef.current = selectedId;
    chatEndRef.current?.scrollIntoView({ behavior: switched ? 'auto' : 'smooth' });
  }, [messages.length, selectedId]);

  // Compute unread count per account for Zone A Left Rail
  const unreadByAccount = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of conversations) {
      if (c.unread_count > 0) {
        map.set(c.account_id, (map.get(c.account_id) || 0) + c.unread_count);
      }
    }
    return map;
  }, [conversations]);

  const filteredConversations = useMemo(() => {
    const q = normalizeVi(searchText);
    return conversations.filter((c) => {
      if (filterTab === 'direct' && c.conversation_type === 'GROUP') return false;
      if (filterTab === 'group' && c.conversation_type !== 'GROUP') return false;
      if (filterTab === 'unread' && !(c.unread_count > 0)) return false;
      if (leadFilter === '__none__' && c.lead_label) return false;
      if (leadFilter && leadFilter !== '__none__' && c.lead_label !== leadFilter) return false;
      if (!matchesDateRange(c.last_message_at, dateRange)) return false;
      if (
        q &&
        !normalizeVi(c.peer_name).includes(q) &&
        !normalizeVi(c.last_message || '').includes(q) &&
        !(c.peer_phone || '').includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [conversations, filterTab, leadFilter, dateRange, searchText]);

  const activeConv =
    conversations.find((c) => c.id === selectedId) || filteredConversations[0] || null;
  const unreadTotal = conversations.reduce((s, c) => s + (c.unread_count || 0), 0);
  const directCount = conversations.filter((c) => c.conversation_type !== 'GROUP').length;
  const groupCount = conversations.filter((c) => c.conversation_type === 'GROUP').length;

  // Collect all known participant names for accurate @mention highlighting inside bubbles
  const knownMentionNames = useMemo(() => {
    const names = new Set<string>();
    if (activeConv?.account_name) names.add(activeConv.account_name);
    if (activeConv?.peer_name && activeConv.conversation_type !== 'GROUP') names.add(activeConv.peer_name);
    for (const m of convMembers) {
      if (m.name && !m.is_all) names.add(m.name);
    }
    for (const msg of messages) {
      if (msg.sender_name && msg.sender_name !== 'Thành viên Zalo') {
        names.add(msg.sender_name.replace(/\s*\(AI CSKH.*\)$/, '').trim());
      }
    }
    return Array.from(names);
  }, [activeConv, convMembers, messages]);

  const filteredMentionMembers = useMemo(() => {
    if (mentionQuery === null) return [];
    const q = normalizeVi(mentionQuery);
    return convMembers
      .filter((m) => !q || normalizeVi(m.name).includes(q) || (m.is_all && 'tat ca all'.includes(q)))
      .slice(0, 12);
  }, [convMembers, mentionQuery]);

  const activeTaggedMentions = useMemo(
    () => selectedMentions.filter((m) => chatInput.includes(`@${m.name}`)),
    [selectedMentions, chatInput]
  );

  const detectMentionAtCursor = useCallback((val: string, cursorPos: number) => {
    const before = val.slice(0, cursorPos);
    const match = /(?:^|[\s\n])@([^\s@\n]{0,28})$/.exec(before);
    if (match) {
      if (selectedIdRef.current) void ensureMembersLoaded(selectedIdRef.current);
      const atPos = before.lastIndexOf('@');
      setMentionStart(atPos);
      setMentionQuery(match[1] || '');
      setMentionIdx(0);
    } else {
      setMentionQuery(null);
      setMentionStart(-1);
    }
  }, [ensureMembersLoaded]);

  const pickMention = useCallback(
    (member: ZaloMemberItem) => {
      const el = chatInputRef.current;
      const curVal = el?.value ?? chatInput;
      const curPos = el?.selectionStart ?? curVal.length;
      const start = mentionStart >= 0 ? mentionStart : curPos;
      const inserted = `@${member.name} `;
      const nextVal = curVal.slice(0, start) + inserted + curVal.slice(curPos);
      setChatInput(nextVal);
      if (!member.is_all) {
        setSelectedMentions((prev) =>
          prev.some((x) => x.uid === member.uid) ? prev : [...prev, { uid: member.uid, name: member.name }]
        );
      }
      setMentionQuery(null);
      setMentionStart(-1);
      requestAnimationFrame(() => {
        if (el) {
          el.focus();
          const newCursor = start + inserted.length;
          el.setSelectionRange(newCursor, newCursor);
        }
      });
    },
    [chatInput, mentionStart]
  );

  const triggerAtButton = useCallback(() => {
    if (selectedIdRef.current) void ensureMembersLoaded(selectedIdRef.current);
    const el = chatInputRef.current;
    const curVal = el?.value ?? chatInput;
    const curPos = el?.selectionStart ?? curVal.length;
    const needsSpace = curPos > 0 && !/[\s\n]$/.test(curVal.slice(0, curPos));
    const prefix = needsSpace ? ' @' : '@';
    const nextVal = curVal.slice(0, curPos) + prefix + curVal.slice(curPos);
    const newCursor = curPos + prefix.length;
    setChatInput(nextVal);
    setMentionStart(newCursor - 1);
    setMentionQuery('');
    setMentionIdx(0);
    requestAnimationFrame(() => {
      if (el) {
        el.focus();
        el.setSelectionRange(newCursor, newCursor);
      }
    });
  }, [chatInput, ensureMembersLoaded]);

  const handleAttachFiles = useCallback(
    async (
      fileList: FileList | File[] | null,
      source: AttachmentInputSource = 'picker',
      mode: AttachmentValidationMode = 'general'
    ) => {
      if (!fileList) return;
      const { valid, errors } = validateAttachmentFiles(fileList, {
        existingCount: pendingFiles.length,
        maxCount: 5,
        maxSizeBytes: MAX_ATTACHMENT_SIZE_BYTES,
        mode,
        source,
      });
      if (errors.length > 0) {
        showToast(errors[0]);
      }
      if (valid.length === 0) return;
      setUploadingFiles(true);
      try {
        const uploaded = await api.zaloUploadInboxFiles(valid);
        setPendingFiles((prev) => [...prev, ...uploaded].slice(0, 5));
        showToast(`Đã đính kèm ${uploaded.length} tệp sẵn sàng gửi.`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Tải tệp đính kèm thất bại.');
      } finally {
        setUploadingFiles(false);
      }
    },
    [pendingFiles.length, showToast]
  );

  const sendZaloMessage = useCallback(
    async (
      textToSend: string,
      mode: 'approve_and_send' | 'request_approval' = 'approve_and_send',
      fromComposer = false
    ) => {
      if (!activeConv || sendingRef.current) return;
      const clean = textToSend.trim();
      const attachmentsToSend = fromComposer ? pendingFiles : [];
      if (!clean && attachmentsToSend.length === 0) {
        showToast('Vui lòng nhập nội dung hoặc đính kèm ảnh/tệp.');
        return;
      }
      sendingRef.current = true;
      setSending(true);
      try {
        const mentionsToSend = fromComposer
          ? selectedMentions.filter((m) => clean.includes(`@${m.name}`))
          : [];
        const res = await api.zaloSendReply(
          activeConv.id,
          clean,
          mode,
          attachmentsToSend.map((f) => ({
            stored_name: f.stored_name,
            original_name: f.original_name,
            url: f.url,
            is_image: f.is_image,
          })),
          mentionsToSend
        );
        if (res.sent) {
          if (fromComposer) {
            setChatInput('');
            setPendingFiles([]);
            setSelectedMentions([]);
            setMentionQuery(null);
            if (chatInputRef.current) chatInputRef.current.value = '';
          }
          showToast(
            attachmentsToSend.length > 0
              ? `Đã gửi ${attachmentsToSend.length} tệp đính kèm qua Zalo tới ${activeConv.peer_name}.`
              : `Đã gửi tin nhắn qua Zalo tới ${activeConv.peer_name}.`
          );
        } else {
          if (fromComposer) setPendingFiles([]);
          showToast('Đã trình bản trả lời AI CSKH sang trang Phê duyệt mức đỏ.');
        }
        await loadMessages();
        await loadConversations();
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Gửi tin nhắn Zalo thất bại.');
      } finally {
        sendingRef.current = false;
        setSending(false);
      }
    },
    [activeConv, pendingFiles, selectedMentions, loadConversations, loadMessages, showToast]
  );

  const handleRegenerateSuggestion = async () => {
    if (!activeConv) return;
    try {
      const updated = await api.zaloSuggestReply(activeConv.id);
      setAiDraft(updated.ai_suggested_reply || '');
      showToast('AI CSKH đã tạo gợi ý mới theo ngữ cảnh tin nhắn gần nhất.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tạo gợi ý AI CSKH.');
    }
  };

  const insertIntoComposer = (text: string) => {
    if (!text.trim()) return;
    setChatInput(text);
    chatInputRef.current?.focus();
  };

  const handleLeadLabelChange = async (val: string) => {
    if (!activeConv) return;
    const next = leadLabel === val ? '' : val;
    setLeadLabel(next);
    try {
      const updated = await api.zaloUpdateConversation(activeConv.id, {
        lead_label: next,
        sync_crm: true,
      });
      if (updated.crm_customer) {
        setCrmCustomer(updated.crm_customer);
        setPipelineStage(updated.crm_customer.stage_number);
      }
      const prevCache = messageCacheRef.current.get(activeConv.id);
      if (prevCache) {
        lruSet(messageCacheRef.current, activeConv.id, {
          ...prevCache,
          conversation: updated,
          crmCustomer: updated.crm_customer ?? prevCache.crmCustomer,
        });
      }
      await loadConversations();
      showToast(
        next
          ? `Đã gắn nhãn "${next}" và đồng bộ vào CRM khách hàng.`
          : 'Đã bỏ nhãn lead và đồng bộ CRM.'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Cập nhật nhãn lead thất bại.');
    }
  };

  const handlePipelineStageChange = async (stageNum: number) => {
    if (!activeConv || !stageNum || savingStage) return;
    setPipelineStage(stageNum);
    setSavingStage(true);
    try {
      const updated = await api.zaloUpdateConversation(activeConv.id, {
        pipeline_stage: stageNum,
        sync_crm: true,
      });
      if (updated.crm_customer) {
        setCrmCustomer(updated.crm_customer);
      }
      const prevCache = messageCacheRef.current.get(activeConv.id);
      if (prevCache) {
        lruSet(messageCacheRef.current, activeConv.id, {
          ...prevCache,
          conversation: updated,
          crmCustomer: updated.crm_customer ?? prevCache.crmCustomer,
        });
      }
      await loadConversations();
      const stageName = crmStages.find((s) => s.stage_number === stageNum)?.name || `Chặng ${stageNum}`;
      showToast(`Đã gắn/chuyển hành trình "${stageName}" vào CRM khách hàng.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể cập nhật hành trình khách hàng.');
    } finally {
      setSavingStage(false);
    }
  };

  const handleTogglePin = async () => {
    if (!activeConv) return;
    try {
      await api.zaloUpdateConversation(activeConv.id, { is_pinned: !activeConv.is_pinned });
      await loadConversations();
      showToast(activeConv.is_pinned ? 'Đã bỏ ghim hội thoại.' : 'Đã ghim hội thoại lên đầu.');
    } catch {
      // ignore
    }
  };

  const handleToggleMute = async () => {
    if (!activeConv) return;
    try {
      await api.zaloUpdateConversation(activeConv.id, { is_muted: !activeConv.is_muted });
      await loadConversations();
      showToast(activeConv.is_muted ? 'Đã bật thông báo hội thoại.' : 'Đã tắt chuông hội thoại.');
    } catch {
      // ignore
    }
  };

  const handleManualRefresh = async () => {
    setRefreshing(true);
    if (selectedIdRef.current) messageCacheRef.current.delete(selectedIdRef.current);
    await Promise.all([loadAccountsAndCampaigns(), loadConversations(), loadMessages()]);
    setRefreshing(false);
  };

  const handlePreviewImage = useCallback((url: string, name?: string | null) => {
    setLightbox({ url, name });
  }, []);

  const handleMessagesScroll = useCallback(() => {
    const el = chatStreamRef.current;
    if (el && el.scrollTop <= 40) {
      void loadOlderMessages();
    }
  }, [loadOlderMessages]);

  // Group messages by date for clean Zalo date dividers
  const groupedMessages = useMemo(() => {
    const out: { dateLabel: string; items: ZaloChatMessage[] }[] = [];
    for (const m of messages) {
      const d = formatDateVi(m.created_at);
      const last = out[out.length - 1];
      if (last && last.dateLabel === d) last.items.push(m);
      else out.push({ dateLabel: d, items: [m] });
    }
    return out;
  }, [messages]);

  const openPanelOnTab = (tab: RightPanelTab) => {
    if (rightOpen && rightTab === tab) {
      setRightOpen(false);
    } else {
      setRightTab(tab);
      setRightOpen(true);
    }
  };

  return (
    <>
      {/* Compact Zalo Module Top Strip (42px — maximizes chat viewport!) */}
      <div className="zalo-topstrip">
        <div className="zalo-topstrip-links">
          <NavLink to="/zalo" end className={({ isActive }) => `zalo-topstrip-link ${isActive ? 'active' : ''}`}>
            Tổng quan
          </NavLink>
          <NavLink to="/zalo/accounts" className={({ isActive }) => `zalo-topstrip-link ${isActive ? 'active' : ''}`}>
            Tài khoản Zalo ({accounts.filter((a) => isZaloOnline(a.status)).length})
          </NavLink>
          <NavLink to="/zalo/campaigns" className={({ isActive }) => `zalo-topstrip-link ${isActive ? 'active' : ''}`}>
            Chiến dịch
          </NavLink>
          <NavLink to="/zalo/inbox" className={({ isActive }) => `zalo-topstrip-link ${isActive ? 'active' : ''}`}>
            Hộp thư hợp nhất
          </NavLink>
          <NavLink to="/zalo/groups" className={({ isActive }) => `zalo-topstrip-link ${isActive ? 'active' : ''}`}>
            Nhóm & Danh bạ
          </NavLink>
        </div>

        <button
          type="button"
          className="btn ghost sm"
          onClick={handleManualRefresh}
          disabled={refreshing}
          title="Làm mới hội thoại"
        >
          <RefreshCw className="icon" style={{ width: 14, height: 14 }} />
          <span className="desktop-only">{refreshing ? 'Đang tải...' : 'Làm mới'}</span>
        </button>
      </div>

      {/* 4-ZONE FULL-BLEED ZALO PC WORKSPACE */}
      <div
        className={`zalo-pc ${rightOpen ? '' : 'panel-closed'} ${mobileChatOpen ? 'mobile-chat-open' : ''}`}
      >
        {/* ZONE A: Left Zalo Account Rail (blue Zalo PC rail) */}
        <aside className="zalo-rail" aria-label="Chuyển nhanh tài khoản Zalo">
          <button
            type="button"
            className={`zalo-rail-btn ${selectedAccountId === '' ? 'active' : ''}`}
            title="Tất cả tài khoản Zalo"
            aria-label="Tất cả tài khoản Zalo"
            onClick={() => setSelectedAccountId('')}
          >
            <MessageSquare style={{ width: 20, height: 20 }} />
            {unreadTotal > 0 && <span className="zalo-rail-badge">{unreadTotal > 99 ? '99+' : unreadTotal}</span>}
          </button>

          <div className="zalo-rail-divider" />

          {accounts.map((acc) => {
            const init = (acc.name || 'ZL')
              .split(/\s+/)
              .slice(-2)
              .map((w) => w[0] || '')
              .join('')
              .toUpperCase();
            const accUnread = unreadByAccount.get(acc.id) || 0;
            const stCls = isZaloOnline(acc.status) ? '' : acc.status === 'restricted' ? 'restricted' : 'offline';
            return (
              <button
                key={acc.id}
                type="button"
                className={`zalo-rail-btn ${selectedAccountId === acc.id ? 'active' : ''}`}
                title={`${acc.name} (${isZaloOnline(acc.status) ? 'Online' : 'Offline'})`}
                aria-label={acc.name}
                onClick={() => setSelectedAccountId(acc.id)}
              >
                {acc.avatar ? (
                  <img src={acc.avatar} alt={acc.name} referrerPolicy="no-referrer" />
                ) : (
                  <span style={{ fontSize: 12, fontWeight: 700 }}>{init}</span>
                )}
                <span className={`zalo-rail-status ${stCls}`} />
                {accUnread > 0 && <span className="zalo-rail-badge">{accUnread > 99 ? '99+' : accUnread}</span>}
              </button>
            );
          })}

          <Link
            to="/zalo/accounts"
            className="zalo-rail-btn"
            style={{ marginTop: 'auto' }}
            title="Thêm tài khoản Zalo (Quét QR)"
            aria-label="Thêm tài khoản Zalo"
          >
            <Plus style={{ width: 20, height: 20 }} />
          </Link>
        </aside>

        {/* ZONE B: Conversation List */}
        <section className="zalo-ws-list">
          <div className="zalo-ws-list-head">
            {/* Mobile Account Switcher + Filter Bar (replaces 56px left rail on <=900px) */}
            <div className="zm-account-bar">
              <button
                type="button"
                className="zm-account-picker-btn"
                onClick={() => setMobileAccountSheetOpen(true)}
                aria-label="Chọn tài khoản Zalo"
              >
                {selectedAccountObj ? (
                  <>
                    <ZaloAvatar
                      src={selectedAccountObj.avatar}
                      name={selectedAccountObj.name}
                      className="zm-acc-mini-ava"
                    />
                    <span className="zm-acc-picker-name truncate">{selectedAccountObj.name}</span>
                    {(unreadByAccount.get(selectedAccountObj.id) || 0) > 0 && (
                      <span className="zm-unread-pill">
                        {(unreadByAccount.get(selectedAccountObj.id) || 0) > 99
                          ? '99+'
                          : unreadByAccount.get(selectedAccountObj.id)}
                      </span>
                    )}
                  </>
                ) : (
                  <>
                    <span className="zm-acc-all-ico">
                      <MessageSquare style={{ width: 14, height: 14 }} />
                    </span>
                    <span className="zm-acc-picker-name truncate">
                      Tất cả ({accounts.length} nick)
                    </span>
                    {unreadTotal > 0 && (
                      <span className="zm-unread-pill">{unreadTotal > 99 ? '99+' : unreadTotal}</span>
                    )}
                  </>
                )}
                <ChevronDown style={{ width: 15, height: 15, flexShrink: 0, opacity: 0.7 }} />
              </button>

              <button
                type="button"
                className={`zm-head-icon-btn ${activeFilterCount > 0 ? 'has-active' : ''}`}
                onClick={() => setMobileFilterSheetOpen(true)}
                title="Bộ lọc nâng cao"
                aria-label="Bộ lọc nâng cao"
              >
                <SlidersHorizontal style={{ width: 16, height: 16 }} />
                {activeFilterCount > 0 && <span className="zm-filter-dot">{activeFilterCount}</span>}
              </button>

              <Link
                to="/zalo/accounts"
                className="zm-head-icon-btn"
                title="Thêm tài khoản Zalo"
                aria-label="Thêm tài khoản Zalo"
              >
                <Plus style={{ width: 17, height: 17 }} />
              </Link>
            </div>

            <div className="row" style={{ gap: 6 }}>
              <div className="zalo-search-wrap">
                <Search className="zalo-search-icon" />
                <input
                  type="search"
                  aria-label="Tìm kiếm hội thoại Zalo"
                  placeholder="Tìm tên khách, nhóm, SĐT..."
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                />
              </div>
              {campaigns.length > 0 && (
                <select
                  className="field zalo-desktop-only"
                  style={{ width: 92, minHeight: 34, padding: '4px 6px', fontSize: 11.5 }}
                  aria-label="Lọc theo chiến dịch"
                  value={campaignFilter}
                  onChange={(e) => setCampaignFilter(e.target.value)}
                >
                  <option value="">Chiến dịch</option>
                  {campaigns.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.code}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="row zalo-desktop-only" style={{ gap: 6 }}>
              <select
                className="tasks-select"
                style={{ flex: 1, minHeight: 28, padding: '2px 6px', fontSize: 11.5 }}
                aria-label="Lọc hội thoại theo nhãn lead"
                value={leadFilter}
                onChange={(e) => setLeadFilter(e.target.value)}
              >
                <option value="">Nhãn lead</option>
                {LEAD_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
                <option value="__none__">Chưa gắn nhãn</option>
              </select>

              <select
                className="tasks-select"
                style={{ flex: 1, minHeight: 28, padding: '2px 6px', fontSize: 11.5 }}
                aria-label="Lọc hội thoại theo thời gian"
                value={dateRange.preset}
                onChange={(e) =>
                  setDateRange({
                    preset: e.target.value as DatePreset,
                    from: '',
                    to: '',
                  })
                }
              >
                <option value="all">Mọi thời gian</option>
                <option value="today">Hôm nay</option>
                <option value="7d">7 ngày qua</option>
                <option value="30d">30 ngày qua</option>
                <option value="month">Tháng này</option>
              </select>

              {(leadFilter || isDateRangeActive(dateRange)) && (
                <button
                  type="button"
                  className="v2-icon-btn"
                  style={{ width: 28, height: 28 }}
                  title="Đặt lại bộ lọc"
                  aria-label="Đặt lại bộ lọc"
                  onClick={() => {
                    setLeadFilter('');
                    setDateRange(INITIAL_DATE_RANGE);
                  }}
                >
                  <X style={{ width: 13, height: 13 }} />
                </button>
              )}
            </div>

            <div className="zalo-list-tabs" role="tablist" aria-label="Phân loại hội thoại">
              <button
                type="button"
                role="tab"
                aria-selected={filterTab === 'all'}
                className={`zalo-list-tab ${filterTab === 'all' ? 'active' : ''}`}
                onClick={() => setFilterTab('all')}
              >
                <span>Tất cả</span>
                <span className="zalo-tab-cnt">{conversations.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={filterTab === 'direct'}
                className={`zalo-list-tab ${filterTab === 'direct' ? 'active' : ''}`}
                onClick={() => setFilterTab('direct')}
              >
                <span>Cá nhân</span>
                <span className="zalo-tab-cnt">{directCount}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={filterTab === 'group'}
                className={`zalo-list-tab ${filterTab === 'group' ? 'active' : ''}`}
                onClick={() => setFilterTab('group')}
              >
                <span>Nhóm</span>
                <span className="zalo-tab-cnt">{groupCount}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={filterTab === 'unread'}
                className={`zalo-list-tab ${filterTab === 'unread' ? 'active' : ''}`}
                onClick={() => setFilterTab('unread')}
              >
                <span>Chưa đọc</span>
              </button>
            </div>
          </div>

          <div className="zalo-conv-scroll">
            {filteredConversations.length === 0 ? (
              <div className="empty" style={{ padding: 28 }}>
                <p className="small muted">Không có hội thoại nào trong mục này.</p>
              </div>
            ) : (
              filteredConversations.map((c) => (
                <ZaloConvRow
                  key={c.id}
                  conv={c}
                  isSelected={activeConv?.id === c.id}
                  showAccountName={selectedAccountId === ''}
                  onSelect={handleSelectConversation}
                  onPrefetch={prefetchConversation}
                />
              ))
            )}
          </div>
        </section>

        {/* ZONE C: Main Zalo Chat Box */}
        <section className="zalo-ws-chat">
          {!activeConv ? (
            <div className="empty" style={{ margin: 'auto' }}>
              <MessageSquare className="icon muted" style={{ width: 34, height: 34 }} />
              <h3>Chọn một cuộc trò chuyện</h3>
              <p className="small muted">Chọn hội thoại ở cột bên trái để xem nội dung và nhắn tin ngay.</p>
            </div>
          ) : (
            <>
              {/* Chat Header (Zalo PC style with right-panel tab toggles!) */}
              <div className="zalo-ws-chat-head">
                <div className="row" style={{ minWidth: 0, gap: 10 }}>
                  <button
                    type="button"
                    className="v2-icon-btn zalo-mobile-back"
                    aria-label="Quay lại danh sách"
                    onClick={() => setMobileChatOpen(false)}
                  >
                    <ArrowLeft className="icon" />
                  </button>
                  <ZaloAvatar
                    src={activeConv.peer_avatar}
                    name={activeConv.peer_name}
                    className={`avatar ${activeConv.conversation_type === 'GROUP' ? 'orange' : ''}`}
                    style={{ borderRadius: '50%' }}
                  />
                  <div style={{ minWidth: 0 }}>
                    <div className="row" style={{ gap: 8 }}>
                      <h3 className="truncate" style={{ fontSize: 15 }}>
                        {activeConv.peer_name}
                      </h3>
                      {leadLabel && (
                        <span className="badge green" style={{ fontSize: 11, padding: '1px 7px' }}>
                          {leadLabel}
                        </span>
                      )}
                    </div>
                    <div className="tiny muted truncate">
                      {activeConv.conversation_type === 'GROUP' ? 'Nhóm Zalo' : 'Trò chuyện 1-1'} · Qua{' '}
                      <b>{activeConv.account_name}</b>
                    </div>
                  </div>
                </div>

                {/* Right-side Zalo PC action buttons */}
                <div className="row" style={{ gap: 4 }}>
                  <button
                    type="button"
                    className={`v2-icon-btn ${rightOpen && rightTab === 'ai' ? 'active' : ''}`}
                    style={
                      rightOpen && rightTab === 'ai'
                        ? { background: 'var(--primary-soft)', color: 'var(--primary-text)' }
                        : undefined
                    }
                    title="Gợi ý AI CSKH"
                    aria-label="Gợi ý AI CSKH"
                    onClick={() => openPanelOnTab('ai')}
                  >
                    <Sparkles className="icon" />
                  </button>
                  <button
                    type="button"
                    className={`v2-icon-btn ${rightOpen && rightTab === 'info' ? 'active' : ''}`}
                    style={
                      rightOpen && rightTab === 'info'
                        ? { background: 'var(--primary-soft)', color: 'var(--primary-text)' }
                        : undefined
                    }
                    title="Thông tin hội thoại & Nhãn lead"
                    aria-label="Thông tin hội thoại"
                    onClick={() => openPanelOnTab('info')}
                  >
                    <PanelRight className="icon" />
                  </button>
                </div>
              </div>

              {/* Message Stream (grouped like Zalo PC, memoized + scroll-up load more) */}
              <ZaloMessageStream
                groupedMessages={groupedMessages}
                activeConv={activeConv}
                knownMentionNames={knownMentionNames}
                hasMore={hasMoreMessages}
                loadingMore={loadingMoreMessages}
                onLoadOlder={() => void loadOlderMessages()}
                onPreviewImage={handlePreviewImage}
                streamRef={chatStreamRef}
                chatEndRef={chatEndRef}
                onScroll={handleMessagesScroll}
              />

              {/* Inline 1-Click AI Suggestion Strip (works even when Right Panel is closed!) */}
              {aiDraft && !rightOpen && (
                <div className="zalo-inline-ai">
                  <Sparkles style={{ width: 15, height: 15, flex: 'none' }} />
                  <span className="truncate grow">
                    <b>AI CSKH:</b> {aiDraft}
                  </span>
                  <button
                    type="button"
                    className="btn sm"
                    style={{ minHeight: 28, padding: '2px 9px' }}
                    onClick={() => insertIntoComposer(aiDraft)}
                  >
                    Chèn
                  </button>
                  <button
                    type="button"
                    className="btn primary sm"
                    style={{ minHeight: 28, padding: '2px 9px' }}
                    disabled={sending}
                    onClick={() => void sendZaloMessage(aiDraft, 'approve_and_send', false)}
                  >
                    Duyệt gửi
                  </button>
                </div>
              )}

              {/* Real Zalo Chat Input Composer */}
              <form
                className="zalo-ws-composer"
                style={{ position: 'relative' }}
                onSubmit={(e) => {
                  e.preventDefault();
                  void sendZaloMessage(chatInputRef.current?.value ?? chatInput, 'approve_and_send', true);
                }}
              >
                {/* Floating Zalo @Mention Picker */}
                {mentionQuery !== null && filteredMentionMembers.length > 0 && (
                  <div className="zalo-mention-popover" role="listbox" aria-label="Chọn người để tag tên">
                    <div className="zalo-mention-pop-head">
                      <span>
                        {activeConv.conversation_type === 'GROUP'
                          ? `Tag thành viên nhóm (${filteredMentionMembers.length})`
                          : 'Tag người trò chuyện'}
                      </span>
                      <span className="tiny muted">↑↓ chọn · Enter chèn</span>
                    </div>
                    <div className="zalo-mention-pop-list">
                      {filteredMentionMembers.map((mem, idx) => (
                        <button
                          key={mem.uid}
                          type="button"
                          role="option"
                          aria-selected={idx === mentionIdx}
                          className={`zalo-mention-item ${idx === mentionIdx ? 'active' : ''}`}
                          onMouseEnter={() => setMentionIdx(idx)}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            pickMention(mem);
                          }}
                        >
                          {mem.is_all ? (
                            <span className="zalo-mention-all-avt">@</span>
                          ) : (
                            <ZaloAvatar src={mem.avatar} name={mem.name} className="zalo-mention-avt" />
                          )}
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div className="small strong truncate" style={{ color: 'var(--ink)' }}>
                              {mem.is_all ? '@All' : mem.name}
                            </div>
                            {mem.is_all && (
                              <div className="tiny muted">Báo cho tất cả thành viên trong nhóm</div>
                            )}
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="zalo-composer-bar">
                  <div className="row" style={{ gap: 4 }}>
                    <input
                      ref={imageInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/gif,image/webp"
                      multiple
                      hidden
                      onChange={(e) => {
                        void handleAttachFiles(e.target.files, 'picker', 'image');
                        e.target.value = '';
                      }}
                    />
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      hidden
                      onChange={(e) => {
                        void handleAttachFiles(e.target.files, 'picker', 'general');
                        e.target.value = '';
                      }}
                    />
                    <button
                      type="button"
                      className="btn ghost sm"
                      disabled={uploadingFiles || sending}
                      onClick={() => imageInputRef.current?.click()}
                      title="Gửi hình ảnh qua Zalo"
                    >
                      <ImageIcon className="icon" style={{ width: 15, height: 15 }} />
                      Ảnh
                    </button>
                    <button
                      type="button"
                      className="btn ghost sm"
                      disabled={uploadingFiles || sending}
                      onClick={() => fileInputRef.current?.click()}
                      title="Đính kèm tệp (PDF, Word, Excel, ZIP...)"
                    >
                      <Paperclip className="icon" style={{ width: 15, height: 15 }} />
                      Tệp
                    </button>
                    <button
                      type="button"
                      className="btn ghost sm"
                      disabled={sending || !activeConv}
                      onClick={triggerAtButton}
                      title="Tag tên thành viên (@)"
                    >
                      <AtSign className="icon" style={{ width: 14, height: 14 }} />
                      Tag tên
                    </button>
                    <button
                      type="button"
                      className="btn ghost sm"
                      disabled={!aiDraft.trim()}
                      onClick={() => insertIntoComposer(aiDraft)}
                      title="Chèn gợi ý AI CSKH vào ô chat"
                    >
                      <Sparkles className="icon" style={{ width: 14, height: 14 }} />
                      Gợi ý AI
                    </button>
                    <button
                      type="button"
                      className="btn ghost sm"
                      disabled={(!chatInput.trim() && pendingFiles.length === 0) || sending}
                      onClick={() =>
                        void sendZaloMessage(chatInputRef.current?.value ?? chatInput, 'request_approval', true)
                      }
                      title="Gửi sang trang Phê duyệt mức đỏ thay vì gửi ngay"
                    >
                      <ShieldCheck className="icon" style={{ width: 14, height: 14 }} />
                      Trình duyệt
                    </button>
                  </div>
                  <span className="tiny muted desktop-only">
                    {uploadingFiles ? 'Đang tải tệp...' : 'Enter gửi · Gõ @ tag tên'}
                  </span>
                </div>

                {/* Active Tagged Members Indicator */}
                {activeTaggedMentions.length > 0 && (
                  <div className="zalo-tagged-bar">
                    <span className="tiny muted">Đang tag:</span>
                    {activeTaggedMentions.map((m) => (
                      <span key={m.uid} className="zalo-mention">
                        @{m.name}
                      </span>
                    ))}
                  </div>
                )}

                {/* Pending Attachment Preview Strip */}
                {(pendingFiles.length > 0 || uploadingFiles) && (
                  <div className="zalo-pending-bar">
                    {pendingFiles.map((f) => (
                      <div key={f.stored_name} className="zalo-pending-chip">
                        {f.is_image ? (
                          <img src={withMediaToken(f.url)} alt={f.original_name} className="zalo-pending-thumb" />
                        ) : (
                          <span className="zalo-pending-ico">
                            <FileText style={{ width: 16, height: 16 }} />
                          </span>
                        )}
                        <div style={{ minWidth: 0, maxWidth: 140 }}>
                          <div className="tiny strong truncate">{f.original_name}</div>
                          <div className="tiny muted">{formatFileSize(f.size)}</div>
                        </div>
                        <button
                          type="button"
                          className="zalo-pending-rm"
                          aria-label={`Gỡ ${f.original_name}`}
                          onClick={() =>
                            setPendingFiles((prev) => prev.filter((item) => item.stored_name !== f.stored_name))
                          }
                        >
                          <X style={{ width: 12, height: 12 }} />
                        </button>
                      </div>
                    ))}
                    {uploadingFiles && (
                      <div className="zalo-pending-chip">
                        <Loader2 className="icon" style={{ width: 15, height: 15, animation: 'spin 1s linear infinite' }} />
                        <span className="tiny muted">Đang tải lên...</span>
                      </div>
                    )}
                  </div>
                )}

                {/* Mobile quick attach tray (+ button above 1-row composer) */}
                {mobileAttachMenuOpen && (
                  <div className="zm-attach-tray">
                    <button
                      type="button"
                      className="zm-attach-item"
                      disabled={uploadingFiles || sending}
                      onClick={() => {
                        setMobileAttachMenuOpen(false);
                        imageInputRef.current?.click();
                      }}
                    >
                      <span className="zm-attach-ico blue">
                        <ImageIcon style={{ width: 17, height: 17 }} />
                      </span>
                      <span>Gửi ảnh</span>
                    </button>
                    <button
                      type="button"
                      className="zm-attach-item"
                      disabled={uploadingFiles || sending}
                      onClick={() => {
                        setMobileAttachMenuOpen(false);
                        fileInputRef.current?.click();
                      }}
                    >
                      <span className="zm-attach-ico slate">
                        <Paperclip style={{ width: 17, height: 17 }} />
                      </span>
                      <span>Đính tệp</span>
                    </button>
                    <button
                      type="button"
                      className="zm-attach-item"
                      disabled={sending || !activeConv}
                      onClick={() => {
                        setMobileAttachMenuOpen(false);
                        triggerAtButton();
                      }}
                    >
                      <span className="zm-attach-ico purple">
                        <AtSign style={{ width: 17, height: 17 }} />
                      </span>
                      <span>Tag @tên</span>
                    </button>
                    <button
                      type="button"
                      className="zm-attach-item"
                      disabled={(!chatInput.trim() && pendingFiles.length === 0) || sending}
                      onClick={() => {
                        setMobileAttachMenuOpen(false);
                        void sendZaloMessage(chatInputRef.current?.value ?? chatInput, 'request_approval', true);
                      }}
                    >
                      <span className="zm-attach-ico amber">
                        <ShieldCheck style={{ width: 17, height: 17 }} />
                      </span>
                      <span>Trình duyệt</span>
                    </button>
                  </div>
                )}

                <div className="zalo-composer-input-row">
                  <button
                    type="button"
                    className={`zm-composer-btn zm-mobile-only ${mobileAttachMenuOpen ? 'active' : ''}`}
                    aria-label="Đính kèm ảnh, tệp hoặc tag tên"
                    aria-expanded={mobileAttachMenuOpen}
                    onClick={() => setMobileAttachMenuOpen((v) => !v)}
                  >
                    {mobileAttachMenuOpen ? (
                      <X style={{ width: 18, height: 18 }} />
                    ) : (
                      <Plus style={{ width: 19, height: 19 }} />
                    )}
                  </button>
                  <textarea
                    ref={chatInputRef}
                    rows={1}
                    aria-label={`Nhập tin nhắn tới ${activeConv.peer_name}`}
                    placeholder={`Nhập @, tin nhắn tới ${activeConv.peer_name}...`}
                    value={chatInput}
                    disabled={sending}
                    onChange={(e) => {
                      const val = e.target.value;
                      setChatInput(val);
                      detectMentionAtCursor(val, e.target.selectionStart ?? val.length);
                    }}
                    onClick={(e) => {
                      const target = e.currentTarget;
                      detectMentionAtCursor(target.value, target.selectionStart ?? target.value.length);
                    }}
                    onPaste={(e) => {
                      const pastedFiles = extractClipboardFiles(e.clipboardData);
                      if (pastedFiles.length > 0) {
                        e.preventDefault();
                        void handleAttachFiles(pastedFiles, 'paste', 'image');
                      }
                    }}
                    onKeyDown={(e) => {
                      if (mentionQuery !== null && filteredMentionMembers.length > 0) {
                        if (e.key === 'ArrowDown') {
                          e.preventDefault();
                          setMentionIdx((i) => (i + 1) % filteredMentionMembers.length);
                          return;
                        }
                        if (e.key === 'ArrowUp') {
                          e.preventDefault();
                          setMentionIdx((i) => (i - 1 + filteredMentionMembers.length) % filteredMentionMembers.length);
                          return;
                        }
                        if (e.key === 'Enter' || e.key === 'Tab') {
                          e.preventDefault();
                          pickMention(filteredMentionMembers[mentionIdx] || filteredMentionMembers[0]);
                          return;
                        }
                        if (e.key === 'Escape') {
                          e.preventDefault();
                          setMentionQuery(null);
                          return;
                        }
                      }
                      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        void sendZaloMessage(chatInputRef.current?.value ?? chatInput, 'approve_and_send', true);
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="zm-composer-btn zm-composer-ai-btn zm-mobile-only"
                    title="Gợi ý AI CSKH"
                    aria-label="Mở gợi ý AI CSKH"
                    onClick={() => {
                      setMobileAttachMenuOpen(false);
                      openPanelOnTab('ai');
                    }}
                  >
                    <Sparkles style={{ width: 17, height: 17 }} />
                  </button>
                  <button
                    type="submit"
                    className="btn primary zalo-send-btn"
                    style={{ minHeight: 38, padding: '6px 14px' }}
                    disabled={sending || uploadingFiles || (!chatInput.trim() && pendingFiles.length === 0)}
                  >
                    <Send className="icon" style={{ width: 15, height: 15 }} />
                    <span className="zalo-send-label">{sending ? 'Đang gửi...' : 'Gửi'}</span>
                  </button>
                </div>
              </form>
            </>
          )}
        </section>

        {/* ZONE D: Right Tabbed Contextual Panel (AI CSKH | Thông tin) */}
        {rightOpen && (
          <>
            <div
              className="zm-sheet-backdrop zm-right-backdrop"
              aria-hidden="true"
              onClick={() => setRightOpen(false)}
            />
            <aside className="zalo-ws-right">
              <div className="zm-sheet-handle zm-mobile-only" aria-hidden="true" />
              <div className="zalo-right-tabs">
              <div className="row" style={{ gap: 4 }}>
                <button
                  type="button"
                  className={`zalo-topstrip-link ${rightTab === 'ai' ? 'active' : ''}`}
                  onClick={() => setRightTab('ai')}
                >
                  <Sparkles style={{ width: 13, height: 13, display: 'inline', marginRight: 4 }} />
                  AI CSKH
                </button>
                <button
                  type="button"
                  className={`zalo-topstrip-link ${rightTab === 'info' ? 'active' : ''}`}
                  onClick={() => setRightTab('info')}
                >
                  <Info style={{ width: 13, height: 13, display: 'inline', marginRight: 4 }} />
                  Thông tin
                </button>
              </div>
              <button
                type="button"
                className="v2-icon-btn"
                style={{ width: 32, height: 32 }}
                aria-label="Đóng bảng phụ"
                onClick={() => setRightOpen(false)}
              >
                <X className="icon" style={{ width: 16, height: 16 }} />
              </button>
            </div>

            <div className="zalo-right-body">
              {rightTab === 'ai' ? (
                <>
                  <div className="zalo-note info" style={{ padding: '8px 10px' }}>
                    <ShieldCheck className="icon" style={{ width: 15, height: 15 }} />
                    <span>AI chỉ gợi ý bản nháp — chỉ gửi qua Zalo khi Giám đốc bấm <b>Duyệt gửi</b>.</span>
                  </div>

                  <div>
                    <div className="between" style={{ marginBottom: 6 }}>
                      <span className="small strong">Gợi ý trả lời theo ngữ cảnh</span>
                      <button
                        type="button"
                        className="link-btn"
                        style={{ fontSize: 12 }}
                        disabled={!activeConv}
                        onClick={handleRegenerateSuggestion}
                      >
                        Gợi ý lại
                      </button>
                    </div>
                    <textarea
                      className="field"
                      rows={5}
                      style={{ fontSize: 13 }}
                      placeholder="Bản nháp AI CSKH..."
                      value={aiDraft}
                      disabled={!activeConv}
                      onChange={(e) => setAiDraft(e.target.value)}
                    />
                    <div className="row" style={{ gap: 6, marginTop: 8 }}>
                      <button
                        type="button"
                        className="btn sm grow"
                        disabled={!activeConv || !aiDraft.trim()}
                        onClick={() => {
                          insertIntoComposer(aiDraft);
                          closeRightOnMobile();
                        }}
                      >
                        Đưa vào ô chat
                      </button>
                      <button
                        type="button"
                        className="btn primary sm grow"
                        disabled={!activeConv || !aiDraft.trim() || sending}
                        onClick={() => {
                          void sendZaloMessage(aiDraft, 'approve_and_send', false);
                          closeRightOnMobile();
                        }}
                      >
                        <Send className="icon" style={{ width: 13, height: 13 }} />
                        Duyệt gửi
                      </button>
                    </div>
                  </div>

                  <hr className="divider" />

                  <div>
                    <div className="small strong" style={{ marginBottom: 8 }}>
                      Tin nhắn nhanh (1 chạm chèn vào chat)
                    </div>
                    <div className="stack" style={{ gap: 6 }}>
                      {QUICK_TEMPLATES.map((tpl, i) => (
                        <button
                          key={i}
                          type="button"
                          className="zalo-quick-tpl"
                          disabled={!activeConv}
                          onClick={() => {
                            insertIntoComposer(tpl);
                            closeRightOnMobile();
                          }}
                        >
                          {tpl}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              ) : activeConv ? (
                <>
                  <div style={{ textAlign: 'center', padding: '8px 0' }}>
                    <ZaloAvatar
                      src={activeConv.peer_avatar}
                      name={activeConv.peer_name}
                      className={`avatar ${activeConv.conversation_type === 'GROUP' ? 'orange' : ''}`}
                      style={{ width: 56, height: 56, borderRadius: '50%', fontSize: 18, margin: '0 auto 10px' }}
                    />
                    <h3 style={{ fontSize: 16 }}>{activeConv.peer_name}</h3>
                    <p className="tiny muted" style={{ marginTop: 3 }}>
                      {activeConv.conversation_type === 'GROUP' ? 'Nhóm Zalo' : 'Khách hàng 1-1'} · {activeConv.account_name}
                    </p>
                    <div className="row" style={{ justifyContent: 'center', gap: 10, marginTop: 12 }}>
                      <button type="button" className="btn sm" onClick={handleTogglePin}>
                        <Pin className="icon" style={{ width: 14, height: 14 }} />
                        {activeConv.is_pinned ? 'Bỏ ghim' : 'Ghim'}
                      </button>
                      <button type="button" className="btn sm" onClick={handleToggleMute}>
                        {activeConv.is_muted ? (
                          <Bell className="icon" style={{ width: 14, height: 14 }} />
                        ) : (
                          <BellOff className="icon" style={{ width: 14, height: 14 }} />
                        )}
                        {activeConv.is_muted ? 'Bật chuông' : 'Tắt chuông'}
                      </button>
                    </div>
                  </div>

                  <hr className="divider" />

                  <div>
                    <div className="between" style={{ marginBottom: 6 }}>
                      <div className="small strong">Phân loại nhãn Lead</div>
                      {leadLabel && (
                        <span className={`badge ${getLeadBadgeTone(leadLabel)}`} style={{ fontSize: 10.5 }}>
                          {leadLabel}
                        </span>
                      )}
                    </div>
                    <div className="zalo-lead-pills" style={{ gap: 8 }}>
                      {LEAD_OPTIONS.map((opt) => {
                        const isActive = leadLabel === opt;
                        const palette: Record<
                          string,
                          {
                            dot: string;
                            idleBg: string;
                            idleBorder: string;
                            idleText: string;
                            activeBg: string;
                          }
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
                        const c = palette[opt];
                        return (
                          <button
                            key={opt}
                            type="button"
                            className={`zalo-lead-pill ${isActive ? 'active' : ''}`}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 6,
                              fontWeight: isActive ? 700 : 600,
                              background: isActive ? c.activeBg : c.idleBg,
                              borderColor: isActive ? c.activeBg : c.idleBorder,
                              color: isActive ? '#ffffff' : c.idleText,
                              boxShadow: isActive ? '0 2px 8px rgba(15, 23, 42, 0.16)' : undefined,
                            }}
                            onClick={() => handleLeadLabelChange(opt)}
                          >
                            <span
                              aria-hidden="true"
                              style={{
                                width: 7,
                                height: 7,
                                borderRadius: '50%',
                                background: isActive ? '#ffffff' : c.dot,
                                flex: 'none',
                              }}
                            />
                            {opt}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <hr className="divider" />

                  <div>
                    <div className="between" style={{ marginBottom: 6, gap: 6 }}>
                      <div className="small strong">Hành trình khách hàng (CRM)</div>
                      {crmCustomer ? (
                        <Link
                          to="/crm"
                          className="badge green"
                          style={{ fontSize: 10.5, textDecoration: 'none' }}
                          title={`Xem ${crmCustomer.code} trong CRM`}
                        >
                          CRM · {crmCustomer.code}
                        </Link>
                      ) : (
                        <span className="tiny muted">Chưa lưu CRM</span>
                      )}
                    </div>

                    <select
                      className="field"
                      aria-label="Chọn chặng hành trình khách hàng"
                      style={{ minHeight: 34, fontSize: 12.5, marginBottom: 8 }}
                      value={pipelineStage || ''}
                      disabled={savingStage}
                      onChange={(e) => {
                        const num = Number(e.target.value);
                        if (num >= 1 && num <= 6) {
                          void handlePipelineStageChange(num);
                        }
                      }}
                    >
                      <option value="">-- Gắn vào hành trình CRM --</option>
                      {crmStages.map((st) => (
                        <option key={st.stage_number} value={st.stage_number}>
                          {st.stage_number}. {st.name}
                        </option>
                      ))}
                    </select>

                    <div className="zalo-lead-pills" style={{ gap: 6 }}>
                      {crmStages.map((st) => {
                        const isCur = pipelineStage === st.stage_number;
                        return (
                          <button
                            key={st.stage_number}
                            type="button"
                            disabled={savingStage}
                            className={`zalo-lead-pill ${isCur ? 'active' : ''}`}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 5,
                              borderColor: isCur ? st.color : `${st.color}4d`,
                              color: isCur ? '#ffffff' : st.color,
                              background: isCur ? st.color : `${st.color}0d`,
                              fontWeight: isCur ? 700 : 500,
                              boxShadow: isCur ? '0 2px 8px rgba(15, 23, 42, 0.14)' : undefined,
                            }}
                            onClick={() => handlePipelineStageChange(st.stage_number)}
                            title={st.name}
                          >
                            <span
                              aria-hidden="true"
                              style={{
                                width: 6,
                                height: 6,
                                borderRadius: '50%',
                                background: isCur ? '#ffffff' : st.color,
                                flex: 'none',
                              }}
                            />
                            {st.stage_number}. {st.short_name || st.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <hr className="divider" />

                  {activeConv.conversation_type !== 'GROUP' && (
                    <>
                      <ZaloCustomerProfileCard
                        conv={activeConv}
                        crmCustomer={crmCustomer}
                        onSaved={async (res) => {
                          setCrmCustomer(res.crm_customer);
                          const prevCache = messageCacheRef.current.get(activeConv.id);
                          if (prevCache) {
                            lruSet(messageCacheRef.current, activeConv.id, {
                              ...prevCache,
                              conversation: res.data,
                              crmCustomer: res.crm_customer,
                            });
                          }
                          await loadConversations();
                        }}
                      />
                      <hr className="divider" />
                    </>
                  )}

                  <div className="stack" style={{ gap: 4 }}>
                    <div className="small strong" style={{ marginBottom: 4 }}>
                      Chi tiết hội thoại
                    </div>
                    <div className="zalo-kv" style={{ padding: '7px 0', fontSize: 12.5 }}>
                      <span className="muted">Nick Zalo</span>
                      <strong>{activeConv.account_name}</strong>
                    </div>
                    <div className="zalo-kv" style={{ padding: '7px 0', fontSize: 12.5 }}>
                      <span className="muted">Căn cứ liên hệ</span>
                      <strong>{activeConv.contact_basis || 'Tương tác Zalo'}</strong>
                    </div>
                    {activeConv.campaign_title && (
                      <div className="zalo-kv" style={{ padding: '7px 0', fontSize: 12.5 }}>
                        <span className="muted">Chiến dịch</span>
                        <strong>{activeConv.campaign_title}</strong>
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <div className="empty">Chọn hội thoại để xem thông tin.</div>
              )}
            </div>
          </aside>
          </>
        )}
      </div>

      {/* MOBILE BOTTOM SHEET A: Account Switcher (Optimized for 10-50+ Zalo accounts) */}
      {mobileAccountSheetOpen && (
        <div
          className="zm-sheet-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Chọn tài khoản Zalo"
          onClick={() => setMobileAccountSheetOpen(false)}
        >
          <div className="zm-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="zm-sheet-handle" aria-hidden="true" />
            <div className="zm-sheet-head">
              <strong>Chọn tài khoản Zalo ({accounts.length})</strong>
              <button
                type="button"
                className="v2-icon-btn"
                style={{ width: 32, height: 32 }}
                aria-label="Đóng"
                onClick={() => setMobileAccountSheetOpen(false)}
              >
                <X style={{ width: 16, height: 16 }} />
              </button>
            </div>

            <div className="zm-sheet-search-wrap">
              <Search className="zalo-search-icon" />
              <input
                type="search"
                placeholder="Tìm tên nick hoặc SĐT Zalo..."
                value={accountSearch}
                onChange={(e) => setAccountSearch(e.target.value)}
              />
            </div>

            {(() => {
              const unreadAccCount = accounts.filter((a) => (unreadByAccount.get(a.id) || 0) > 0).length;
              const issueAccCount = accounts.filter((a) => !isZaloOnline(a.status)).length;
              const q = normalizeVi(accountSearch.trim());
              const filteredAccounts = accounts
                .filter((a) => {
                  if (accountFilterMode === 'unread' && (unreadByAccount.get(a.id) || 0) === 0) return false;
                  if (accountFilterMode === 'issue' && isZaloOnline(a.status)) return false;
                  if (!q) return true;
                  return (
                    normalizeVi(a.name || '').includes(q) ||
                    normalizeVi(a.phone || '').includes(q)
                  );
                })
                .sort((a, b) => {
                  const aPin = pinnedAccountIds.includes(a.id) ? 1 : 0;
                  const bPin = pinnedAccountIds.includes(b.id) ? 1 : 0;
                  if (aPin !== bPin) return bPin - aPin;
                  const aUn = unreadByAccount.get(a.id) || 0;
                  const bUn = unreadByAccount.get(b.id) || 0;
                  if (aUn !== bUn) return bUn - aUn;
                  const aOn = isZaloOnline(a.status) ? 1 : 0;
                  const bOn = isZaloOnline(b.status) ? 1 : 0;
                  if (aOn !== bOn) return bOn - aOn;
                  return (a.name || '').localeCompare(b.name || '', 'vi');
                });

              return (
                <>
                  <div className="zm-sheet-chips">
                    <button
                      type="button"
                      className={`zm-chip ${accountFilterMode === 'all' ? 'active' : ''}`}
                      onClick={() => setAccountFilterMode('all')}
                    >
                      Tất cả ({accounts.length})
                    </button>
                    <button
                      type="button"
                      className={`zm-chip ${accountFilterMode === 'unread' ? 'active' : ''}`}
                      onClick={() => setAccountFilterMode('unread')}
                    >
                      Có tin mới ({unreadAccCount})
                    </button>
                    <button
                      type="button"
                      className={`zm-chip ${accountFilterMode === 'issue' ? 'active' : ''}`}
                      onClick={() => setAccountFilterMode('issue')}
                    >
                      Ngoại tuyến ({issueAccCount})
                    </button>
                  </div>

                  <div className="zm-sheet-list">
                    <button
                      type="button"
                      className={`zm-acc-row ${selectedAccountId === '' ? 'selected' : ''}`}
                      onClick={() => {
                        setSelectedAccountId('');
                        setMobileAccountSheetOpen(false);
                      }}
                    >
                      <span className="zm-acc-all-ico lg">
                        <MessageSquare style={{ width: 17, height: 17 }} />
                      </span>
                      <div className="zm-acc-row-meta">
                        <strong>Tất cả tài khoản Zalo</strong>
                        <span className="tiny muted">Xem gộp {accounts.length} nick</span>
                      </div>
                      {unreadTotal > 0 && (
                        <span className="zm-unread-pill">{unreadTotal > 99 ? '99+' : unreadTotal}</span>
                      )}
                      {selectedAccountId === '' && <Check style={{ width: 16, height: 16, color: 'var(--primary)' }} />}
                    </button>

                    {filteredAccounts.length === 0 ? (
                      <div className="empty" style={{ padding: 24 }}>
                        <p className="small muted">Không tìm thấy tài khoản Zalo phù hợp.</p>
                      </div>
                    ) : (
                      filteredAccounts.map((acc) => {
                        const accUnread = unreadByAccount.get(acc.id) || 0;
                        const online = isZaloOnline(acc.status);
                        const isPinned = pinnedAccountIds.includes(acc.id);
                        return (
                          <div
                            key={acc.id}
                            className={`zm-acc-row ${selectedAccountId === acc.id ? 'selected' : ''}`}
                          >
                            <button
                              type="button"
                              className={`zm-pin-btn ${isPinned ? 'pinned' : ''}`}
                              title={isPinned ? 'Bỏ ghim nick' : 'Ghim nick lên đầu'}
                              aria-label={isPinned ? 'Bỏ ghim nick' : 'Ghim nick lên đầu'}
                              onClick={() => togglePinAccount(acc.id)}
                            >
                              <Star style={{ width: 15, height: 15 }} fill={isPinned ? 'currentColor' : 'none'} />
                            </button>
                            <button
                              type="button"
                              className="zm-acc-row-main"
                              onClick={() => {
                                setSelectedAccountId(acc.id);
                                setMobileAccountSheetOpen(false);
                              }}
                            >
                              <span className="zm-acc-ava-wrap">
                                <ZaloAvatar src={acc.avatar} name={acc.name} className="zm-acc-sheet-ava" />
                                <span
                                  className={`zm-acc-status-dot ${
                                    online ? 'on' : acc.status === 'restricted' ? 'err' : 'off'
                                  }`}
                                />
                              </span>
                              <div className="zm-acc-row-meta">
                                <strong className="truncate">{acc.name}</strong>
                                <span className="tiny muted truncate">
                                  {acc.phone || (online ? 'Đang hoạt động' : 'Ngoại tuyến')}
                                </span>
                              </div>
                              {accUnread > 0 && (
                                <span className="zm-unread-pill">{accUnread > 99 ? '99+' : accUnread}</span>
                              )}
                              {selectedAccountId === acc.id && (
                                <Check style={{ width: 16, height: 16, color: 'var(--primary)', flexShrink: 0 }} />
                              )}
                            </button>
                          </div>
                        );
                      })
                    )}
                  </div>

                  <div className="zm-sheet-foot">
                    <Link
                      to="/zalo/accounts"
                      className="btn primary"
                      style={{ width: '100%', justifyContent: 'center' }}
                      onClick={() => setMobileAccountSheetOpen(false)}
                    >
                      <Plus style={{ width: 15, height: 15 }} />
                      Thêm tài khoản Zalo
                    </Link>
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}

      {/* MOBILE BOTTOM SHEET B: Advanced Conversation Filters */}
      {mobileFilterSheetOpen && (
        <div
          className="zm-sheet-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Bộ lọc hội thoại Zalo"
          onClick={() => setMobileFilterSheetOpen(false)}
        >
          <div className="zm-sheet zm-filter-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="zm-sheet-handle" aria-hidden="true" />
            <div className="zm-sheet-head">
              <strong>Bộ lọc hội thoại</strong>
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  setCampaignFilter('');
                  setLeadFilter('');
                  setDateRange(INITIAL_DATE_RANGE);
                }}
              >
                Xóa lọc
              </button>
            </div>

            <div className="zm-filter-body">
              {campaigns.length > 0 && (
                <div className="zm-filter-group">
                  <label className="small strong" htmlFor="zm-camp-filter">
                    Chiến dịch Zalo
                  </label>
                  <select
                    id="zm-camp-filter"
                    className="field"
                    value={campaignFilter}
                    onChange={(e) => setCampaignFilter(e.target.value)}
                  >
                    <option value="">Tất cả chiến dịch</option>
                    {campaigns.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.code} · {c.title}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="zm-filter-group">
                <div className="small strong">Nhãn khách hàng (Lead)</div>
                <div className="zm-sheet-chips wrap">
                  <button
                    type="button"
                    className={`zm-chip ${leadFilter === '' ? 'active' : ''}`}
                    onClick={() => setLeadFilter('')}
                  >
                    Tất cả
                  </button>
                  {LEAD_OPTIONS.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      className={`zm-chip ${leadFilter === opt ? 'active' : ''}`}
                      onClick={() => setLeadFilter(opt)}
                    >
                      {opt}
                    </button>
                  ))}
                  <button
                    type="button"
                    className={`zm-chip ${leadFilter === '__none__' ? 'active' : ''}`}
                    onClick={() => setLeadFilter('__none__')}
                  >
                    Chưa gắn nhãn
                  </button>
                </div>
              </div>

              <div className="zm-filter-group">
                <div className="small strong">Thời gian</div>
                <div className="zm-sheet-chips wrap">
                  {(
                    [
                      ['all', 'Mọi lúc'],
                      ['today', 'Hôm nay'],
                      ['7d', '7 ngày qua'],
                      ['30d', '30 ngày qua'],
                      ['month', 'Tháng này'],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      className={`zm-chip ${dateRange.preset === val ? 'active' : ''}`}
                      onClick={() => setDateRange({ preset: val, from: '', to: '' })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="zm-sheet-foot">
              <button
                type="button"
                className="btn primary"
                style={{ width: '100%', justifyContent: 'center' }}
                onClick={() => setMobileFilterSheetOpen(false)}
              >
                Áp dụng ({filteredConversations.length} hội thoại)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Full-screen Image Lightbox Preview */}
      {lightbox && (
        <div
          className="zalo-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="Xem ảnh đính kèm"
          onClick={() => setLightbox(null)}
        >
          <div className="zalo-lightbox-inner" onClick={(e) => e.stopPropagation()}>
            <div className="zalo-lightbox-bar">
              <span className="small strong truncate" style={{ color: '#fff' }}>
                {lightbox.name || 'Ảnh đính kèm Zalo'}
              </span>
              <div className="row" style={{ gap: 8 }}>
                <a
                  href={withMediaToken(lightbox.url)}
                  target="_blank"
                  rel="noopener noreferrer"
                  download
                  className="btn sm"
                  style={{ background: '#ffffff22', color: '#fff', borderColor: '#ffffff33' }}
                >
                  <Download style={{ width: 14, height: 14 }} />
                  Tải về
                </a>
                <button
                  type="button"
                  className="btn sm"
                  style={{ background: '#ffffff22', color: '#fff', borderColor: '#ffffff33' }}
                  onClick={() => setLightbox(null)}
                >
                  <X style={{ width: 15, height: 15 }} />
                </button>
              </div>
            </div>
            <img src={withMediaToken(lightbox.url)} alt={lightbox.name || 'Ảnh Zalo'} referrerPolicy="no-referrer" />
          </div>
        </div>
      )}
    </>
  );
}
