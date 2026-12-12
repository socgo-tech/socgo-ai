import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bot,
  Calendar,
  Check,
  Crosshair,
  Eye,
  HeartHandshake,
  KeyRound,
  Loader2,
  MessageSquare,
  Play,
  Plus,
  Radio,
  Reply,
  Search,
  Send,
  Square,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { formatTimeVi, getInitials, normalizeVi } from '@/lib/utils';
import type { ZaloAccount, ZaloGroup, ZaloRadarLead, ZaloRadarSession } from '@/types';

function buildLeadExcerpt(text: string, matchedKeywords?: string[], maxLen = 135): { excerpt: string; truncated: boolean } {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  if (!normalized) return { excerpt: '', truncated: false };
  if (normalized.length <= maxLen && !String(text || '').includes('\n')) {
    return { excerpt: normalized, truncated: false };
  }
  const low = normalizeVi(normalized).toLowerCase();
  let start = 0;
  if (matchedKeywords && matchedKeywords.length > 0) {
    for (const kw of matchedKeywords) {
      const k = normalizeVi(kw).toLowerCase().trim();
      if (!k) continue;
      const idx = low.indexOf(k);
      if (idx > 65) {
        start = Math.max(0, idx - 35);
        break;
      }
    }
  }
  const end = Math.min(normalized.length, start + maxLen);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < normalized.length ? '…' : '';
  return {
    excerpt: `${prefix}${normalized.slice(start, end).trim()}${suffix}`,
    truncated: start > 0 || end < normalized.length || String(text || '').includes('\n'),
  };
}

function MiniAvatar({ src, name, size = 32 }: { src?: string | null; name: string; size?: number }) {
  const [broken, setBroken] = useState(false);
  if (src && !broken) {
    return (
      <img
        src={src}
        alt={name}
        onError={() => setBroken(true)}
        style={{ width: size, height: size, borderRadius: '50%', objectFit: 'cover', flex: '0 0 auto' }}
      />
    );
  }
  return (
    <span
      className="avatar"
      style={{ width: size, height: size, fontSize: 11, flex: '0 0 auto', display: 'inline-grid', placeItems: 'center' }}
    >
      {getInitials(name || 'Z')}
    </span>
  );
}

const CUSTOM_TIME_PRESETS = [
  { mins: 15, label: '15 phút' },
  { mins: 30, label: '30 phút' },
  { mins: 60, label: '1 giờ' },
  { mins: 180, label: '3 giờ' },
  { mins: 360, label: '6 giờ' },
  { mins: 720, label: '12 giờ' },
  { mins: 1440, label: '24 giờ' },
];

function formatCustomMins(mins: number): string {
  if (mins < 60) return `${mins} phút trước`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m === 0 ? `${h} giờ trước` : `${h} giờ ${m} phút trước`;
}

export function ZaloRadarHunterStudio({
  accounts,
  groups,
  onChangeType,
}: {
  accounts: ZaloAccount[];
  groups: ZaloGroup[];
  onChangeType: () => void;
}) {
  const { showToast } = useToast();
  const activeAccounts = useMemo(() => accounts.filter((a) => a.status === 'active' && a.enabled), [accounts]);

  // Stats & Active Session
  const [totalSessions, setTotalSessions] = useState(0);
  const [totalLeads, setTotalLeads] = useState(0);
  const [runningCount, setRunningCount] = useState(0);
  const [activeSession, setActiveSession] = useState<ZaloRadarSession | null>(null);
  const [leads, setLeads] = useState<ZaloRadarLead[]>([]);
  const [busyToggle, setBusyToggle] = useState(false);

  // Control Panel State
  const [selectedAccountId, setSelectedAccountId] = useState<string>(() => activeAccounts[0]?.id || accounts[0]?.id || '');
  const [groupSearch, setGroupSearch] = useState('');
  const [selectedGroupIds, setSelectedGroupIds] = useState<string[]>([]);
  const [keywords, setKeywords] = useState<string[]>(['cần xe', 'tìm tài xế']);
  const [keywordInput, setKeywordInput] = useState('');
  const [timeSearch, setTimeSearch] = useState('0');
  const [customMins, setCustomMins] = useState(60);

  // AI Automation Toggles
  const [autoConnect, setAutoConnect] = useState(false);
  const [autoMessage, setAutoMessage] = useState(false);
  const [autoReply, setAutoReply] = useState(false);
  const [scriptConnect, setScriptConnect] = useState('Chào [name], mình thấy bạn đang quan tâm dịch vụ, kết bạn trao đổi nhé!');
  const [scriptMessage, setScriptMessage] = useState('Chào [name], mình hỗ trợ thông tin chi tiết cho bạn nhé.');
  const [scriptReply, setScriptReply] = useState('Cảm ơn [name] đã phản hồi, em gửi thông tin ngay ạ.');

  // Quick Action Modals
  const [detailTarget, setDetailTarget] = useState<ZaloRadarLead | null>(null);
  const [friendTarget, setFriendTarget] = useState<ZaloRadarLead | null>(null);
  const [friendMsg, setFriendMsg] = useState('');
  const [msgTarget, setMsgTarget] = useState<ZaloRadarLead | null>(null);
  const [directMsg, setDirectMsg] = useState('');
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);

  const accountGroups = useMemo(
    () => groups.filter((g) => !selectedAccountId || g.account_id === selectedAccountId),
    [groups, selectedAccountId]
  );

  const filteredGroups = useMemo(() => {
    const q = normalizeVi(groupSearch.trim());
    if (!q) return accountGroups;
    return accountGroups.filter((g) => normalizeVi(g.group_name).includes(q));
  }, [accountGroups, groupSearch]);

  // Mặc định chọn tất cả nhóm của tài khoản khi đổi tài khoản (nếu chưa có session đang chạy)
  useEffect(() => {
    if (!selectedAccountId && activeAccounts.length > 0) {
      setSelectedAccountId(activeAccounts[0].id);
    }
  }, [activeAccounts, selectedAccountId]);

  useEffect(() => {
    if (accountGroups.length > 0 && selectedGroupIds.length === 0) {
      setSelectedGroupIds(accountGroups.map((g) => g.group_id));
    }
  }, [accountGroups]);

  const loadSummary = useCallback(async (sessionId?: string | null) => {
    try {
      const data = await api.zaloRadarSummary(sessionId);
      setTotalSessions(data.total_sessions);
      setTotalLeads(data.total_leads);
      setRunningCount(data.running_count);
      setActiveSession(data.active_session);
      setLeads(data.leads);
      if (data.active_session && data.active_session.status === 'running') {
        if (data.active_session.account_id) setSelectedAccountId(data.active_session.account_id);
        if (Array.isArray(data.active_session.group_ids) && data.active_session.group_ids.length > 0) {
          setSelectedGroupIds(data.active_session.group_ids);
        }
        if (Array.isArray(data.active_session.keywords) && data.active_session.keywords.length > 0) {
          setKeywords(data.active_session.keywords);
        }
      }
    } catch {
      /* ignore initial error if migration still starting */
    }
  }, []);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  useRealtime(['zalo_accounts'], () => {
    void loadSummary(activeSession?.id || null);
  });

  const isRunning = activeSession?.status === 'running';

  const handleAddKeyword = () => {
    const parts = keywordInput
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    setKeywords((prev) => {
      const next = [...prev];
      for (const p of parts) {
        if (!next.some((k) => normalizeVi(k) === normalizeVi(p))) next.push(p);
      }
      return next;
    });
    setKeywordInput('');
  };

  const handleToggleAllGroups = () => {
    const allIds = filteredGroups.map((g) => g.group_id);
    const allSelected = allIds.length > 0 && allIds.every((id) => selectedGroupIds.includes(id));
    if (allSelected) {
      setSelectedGroupIds((prev) => prev.filter((id) => !allIds.includes(id)));
    } else {
      setSelectedGroupIds((prev) => Array.from(new Set([...prev, ...allIds])));
    }
  };

  const handleToggleRadar = async () => {
    if (isRunning && activeSession) {
      setBusyToggle(true);
      try {
        await api.zaloRadarStop(activeSession.id);
        showToast('Đã dừng phiên Rada đi săn.');
        await loadSummary(activeSession.id);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Không dừng được phiên đi săn.');
      } finally {
        setBusyToggle(false);
      }
      return;
    }

    if (!selectedAccountId) {
      showToast('Vui lòng chọn 1 tài khoản Zalo Online để chạy Rada.');
      return;
    }
    if (selectedGroupIds.length === 0) {
      showToast('Vui lòng chọn ít nhất 1 nhóm Zalo cần quét.');
      return;
    }
    const finalKeywords = keywordInput.trim()
      ? Array.from(new Set([...keywords, keywordInput.trim()]))
      : keywords;
    if (finalKeywords.length === 0) {
      showToast('Vui lòng nhập ít nhất 1 từ khóa mục tiêu.');
      return;
    }
    if (keywordInput.trim()) {
      setKeywords(finalKeywords);
      setKeywordInput('');
    }

    setBusyToggle(true);
    try {
      const effectiveTime = timeSearch === 'custom_time' ? `custom:${customMins}` : timeSearch;
      const res = await api.zaloRadarStart({
        account_id: selectedAccountId,
        group_ids: selectedGroupIds,
        keywords: finalKeywords,
        time_search: effectiveTime,
        auto_connect: autoConnect,
        auto_message: autoMessage,
        auto_reply: autoReply,
        script_connect: scriptConnect,
        script_message: scriptMessage,
        script_reply: scriptReply,
      });
      setActiveSession(res.session);
      setLeads(res.leads);
      showToast(
        effectiveTime === 'realtime'
          ? 'Rada đi săn đang quét thời gian thực các tin nhắn nhóm mới!'
          : `Đã kích hoạt Rada đi săn — phát hiện ngay ${res.scanned_initial} mục tiêu khớp từ khóa.`
      );
      await loadSummary(res.session.id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể khởi động Rada đi săn.');
    } finally {
      setBusyToggle(false);
    }
  };

  const handleClearLeads = async () => {
    if (!activeSession) return;
    try {
      await api.zaloRadarClearLeads(activeSession.id);
      setLeads([]);
      showToast('Đã xóa lịch sử tín hiệu của phiên hiện tại.');
      await loadSummary(activeSession.id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không xóa được lịch sử quét.');
    }
  };

  const handleConfirmFriend = async () => {
    if (!friendTarget) return;
    setActionBusyId(friendTarget.id);
    try {
      const updated = await api.zaloRadarLeadFriend(friendTarget.id, friendMsg);
      setLeads((prev) => prev.map((l) => (l.id === updated.id ? updated : l)));
      setFriendTarget(null);
      showToast(`Đã gửi lời mời kết bạn tới ${updated.sender_name}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gửi lời mời kết bạn thất bại.');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleConfirmMessage = async () => {
    if (!msgTarget || !directMsg.trim()) return;
    setActionBusyId(msgTarget.id);
    try {
      const updated = await api.zaloRadarLeadMessage(msgTarget.id, directMsg);
      setLeads((prev) => prev.map((l) => (l.id === updated.id ? updated : l)));
      setMsgTarget(null);
      showToast(`Đã gửi tin nhắn Zalo tới ${updated.sender_name}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gửi tin nhắn thất bại.');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleSaveCrm = async (lead: ZaloRadarLead) => {
    setActionBusyId(lead.id);
    try {
      const res = await api.zaloRadarLeadSaveCrm(lead.id);
      setLeads((prev) => prev.map((l) => (l.id === res.lead.id ? res.lead : l)));
      setDetailTarget((prev) => (prev && prev.id === res.lead.id ? res.lead : prev));
      showToast(`Đã lưu ${lead.sender_name} vào Khách hàng CRM!`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Lưu CRM thất bại.');
    } finally {
      setActionBusyId(null);
    }
  };

  const allFilteredSelected =
    filteredGroups.length > 0 && filteredGroups.every((g) => selectedGroupIds.includes(g.group_id));

  return (
    <div className="zrh-wrap">
      {/* 3 Stats Cards */}
      <div className="zrh-stats">
        <div className="card zrh-stat-card">
          <span className="zrh-stat-ico blue">
            <Radio style={{ width: 18, height: 18 }} />
          </span>
          <div>
            <div className="tiny muted">Phiên quét</div>
            <div className="zrh-stat-val">{totalSessions}</div>
          </div>
        </div>
        <div className="card zrh-stat-card">
          <span className="zrh-stat-ico purple">
            <Crosshair style={{ width: 18, height: 18 }} />
          </span>
          <div>
            <div className="tiny muted">Mục tiêu</div>
            <div className="zrh-stat-val">{totalLeads}</div>
          </div>
        </div>
        <div className="card zrh-stat-card">
          <span className="zrh-stat-ico green">
            <Play style={{ width: 18, height: 18 }} />
          </span>
          <div>
            <div className="tiny muted">Đang chạy</div>
            <div className="zrh-stat-val">{runningCount}</div>
          </div>
        </div>
      </div>

      {/* Main 3-Column Radar Studio */}
      <div className="zrh-grid">
        {/* CỘT TRÁI: Control Panel */}
        <section className="card zrh-control">
          {/* 1. Chọn tài khoản Zalo */}
          <div className="zrh-sec">
            <div className="zrh-sec-title">
              <Users style={{ width: 14, height: 14 }} />
              1. Tài khoản Zalo
            </div>
            <div className="zrh-acc-list">
              {accounts.map((acc) => {
                const isOnline = acc.status === 'active' && acc.enabled;
                const selected = selectedAccountId === acc.id;
                return (
                  <button
                    key={acc.id}
                    type="button"
                    className={`zrh-acc-btn${selected ? ' selected' : ''}${!isOnline ? ' offline' : ''}`}
                    onClick={() => {
                      setSelectedAccountId(acc.id);
                      const nextGroups = groups.filter((g) => g.account_id === acc.id).map((g) => g.group_id);
                      setSelectedGroupIds(nextGroups);
                    }}
                  >
                    <span className="zacc-ava">
                      <MiniAvatar src={acc.avatar} name={acc.name} size={30} />
                      <i className={`zacc-dot ${isOnline ? 'on' : ''}`} />
                    </span>
                    <div style={{ minWidth: 0, flex: 1, textAlign: 'left' }}>
                      <div className="strong small truncate">{acc.name}</div>
                      <div className="tiny muted truncate">{isOnline ? 'Online' : 'Offline'}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. Chọn nhóm quét */}
          <div className="zrh-sec">
            <div className="between">
              <div className="zrh-sec-title" style={{ marginBottom: 0 }}>
                <Users style={{ width: 14, height: 14 }} />
                2. Nhóm cần quét
              </div>
              <span className="tiny muted">({selectedGroupIds.length} đã chọn)</span>
            </div>

            <div className="zrh-group-bar">
              <div className="tasks-search-box" style={{ flex: 1 }}>
                <Search className="tasks-search-ico" />
                <input
                  type="search"
                  placeholder="Tìm nhóm..."
                  value={groupSearch}
                  onChange={(e) => setGroupSearch(e.target.value)}
                />
              </div>
              <label className="zrh-select-all">
                <input type="checkbox" checked={allFilteredSelected} onChange={handleToggleAllGroups} />
                <span>Tất cả</span>
              </label>
            </div>

            <div className="zrh-group-list">
              {filteredGroups.length === 0 ? (
                <div className="tiny muted" style={{ padding: 12, textAlign: 'center' }}>
                  Chưa có nhóm nào cho tài khoản này.
                </div>
              ) : (
                filteredGroups.map((g) => {
                  const checked = selectedGroupIds.includes(g.group_id);
                  return (
                    <label key={g.id} className={`zrh-group-item${checked ? ' checked' : ''}`}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setSelectedGroupIds((prev) =>
                            prev.includes(g.group_id)
                              ? prev.filter((id) => id !== g.group_id)
                              : [...prev, g.group_id]
                          )
                        }
                      />
                      <span className="small truncate" style={{ flex: 1 }}>
                        {g.group_name}
                      </span>
                      <span className="tiny muted">{g.total_members || 0}</span>
                    </label>
                  );
                })
              )}
            </div>
          </div>

          {/* 3. Từ khóa mục tiêu */}
          <div className="zrh-sec">
            <div className="zrh-sec-title">
              <KeyRound style={{ width: 14, height: 14 }} />
              3. Từ khóa
            </div>
            <div className="zrh-kw-row">
              <input
                type="text"
                className="field"
                placeholder="Nhập từ khóa, Enter để thêm"
                value={keywordInput}
                onChange={(e) => setKeywordInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddKeyword();
                  }
                }}
              />
              <button type="button" className="btn primary zrh-kw-add" title="Thêm từ khóa" onClick={handleAddKeyword}>
                <Plus style={{ width: 16, height: 16 }} />
              </button>
            </div>
            {keywords.length > 0 && (
              <div className="zrh-kw-chips">
                {keywords.map((kw) => (
                  <span key={kw} className="zrh-kw-chip">
                    {kw}
                    <button
                      type="button"
                      aria-label={`Xóa từ khóa ${kw}`}
                      onClick={() => setKeywords((prev) => prev.filter((k) => k !== kw))}
                    >
                      <X style={{ width: 11, height: 11 }} />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* 4. Thời gian tìm kiếm */}
          <div className="zrh-sec">
            <div className="zrh-sec-title">
              <Calendar style={{ width: 14, height: 14 }} />
              4. Khoảng thời gian
            </div>
            <select className="field" value={timeSearch} onChange={(e) => setTimeSearch(e.target.value)}>
              <optgroup label="Thời gian thực">
                <option value="realtime">⚡ Thời gian thực (Nhận tin nhắn mới)</option>
              </optgroup>
              <optgroup label="Theo ngày">
                <option value="0">Đầu ngày - Hiện tại</option>
                <option value="1">1 ngày trước - Hiện tại</option>
                <option value="2">2 ngày trước - Hiện tại</option>
                <option value="3">3 ngày trước - Hiện tại</option>
                <option value="7">7 ngày trước - Hiện tại</option>
              </optgroup>
              <optgroup label="Theo phút / giờ">
                <option value="15m">15 phút trước - Hiện tại</option>
                <option value="30m">30 phút trước - Hiện tại</option>
                <option value="1h">1 giờ trước - Hiện tại</option>
                <option value="3h">3 giờ trước - Hiện tại</option>
                <option value="6h">6 giờ trước - Hiện tại</option>
                <option value="12h">12 giờ trước - Hiện tại</option>
                <option value="24h">24 giờ trước - Hiện tại</option>
              </optgroup>
              <optgroup label="Tùy chỉnh">
                <option value="custom_time">Tùy chỉnh theo phút / giờ...</option>
              </optgroup>
            </select>

            {timeSearch === 'custom_time' && (
              <div className="zrh-custom-time">
                <div className="between" style={{ marginBottom: 6 }}>
                  <span className="tiny muted">Khoảng thời gian quét:</span>
                  <span className="badge blue">{formatCustomMins(customMins)}</span>
                </div>
                <input
                  type="range"
                  min={5}
                  max={1440}
                  step={5}
                  value={customMins}
                  onChange={(e) => setCustomMins(Number(e.target.value))}
                  style={{ width: '100%' }}
                />
                <div className="zrh-time-chips">
                  {CUSTOM_TIME_PRESETS.map((p) => (
                    <button
                      key={p.mins}
                      type="button"
                      className={`zrh-time-chip${customMins === p.mins ? ' active' : ''}`}
                      onClick={() => setCustomMins(p.mins)}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* 5. Chế độ vận hành AI */}
          <div className="zrh-sec">
            <div className="zrh-sec-title">
              <Bot style={{ width: 14, height: 14 }} />
              5. Tự động hóa
            </div>

            <div className="zrh-toggle-card">
              <div className="between">
                <div className="row" style={{ gap: 8 }}>
                  <UserPlus style={{ width: 15, height: 15, color: '#0056e0' }} />
                  <div>
                    <div className="small strong">Tự động Kết bạn</div>
                    <div className="tiny muted">Gửi lời mời khi bắt được tín hiệu</div>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={autoConnect}
                  onChange={(e) => setAutoConnect(e.target.checked)}
                  style={{ width: 17, height: 17, accentColor: '#0056e0' }}
                />
              </div>
              {autoConnect && (
                <textarea
                  className="field"
                  rows={2}
                  style={{ marginTop: 8, fontSize: 12 }}
                  placeholder="Chào [name], mình thấy bạn quan tâm..."
                  value={scriptConnect}
                  onChange={(e) => setScriptConnect(e.target.value)}
                />
              )}
            </div>

            <div className="zrh-toggle-card">
              <div className="between">
                <div className="row" style={{ gap: 8 }}>
                  <MessageSquare style={{ width: 15, height: 15, color: '#16a34a' }} />
                  <div>
                    <div className="small strong">Tự động Nhắn tin</div>
                    <div className="tiny muted">Nhắn riêng khi khớp từ khóa</div>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={autoMessage}
                  onChange={(e) => setAutoMessage(e.target.checked)}
                  style={{ width: 17, height: 17, accentColor: '#16a34a' }}
                />
              </div>
              {autoMessage && (
                <textarea
                  className="field"
                  rows={2}
                  style={{ marginTop: 8, fontSize: 12 }}
                  placeholder="Chào [name], mình gửi thông tin..."
                  value={scriptMessage}
                  onChange={(e) => setScriptMessage(e.target.value)}
                />
              )}
            </div>

            <div className="zrh-toggle-card">
              <div className="between">
                <div className="row" style={{ gap: 8 }}>
                  <Reply style={{ width: 15, height: 15, color: '#7c3aed' }} />
                  <div>
                    <div className="small strong">Tự động Trả lời</div>
                    <div className="tiny muted">Trả lời khi khách nhắn lại</div>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={autoReply}
                  onChange={(e) => setAutoReply(e.target.checked)}
                  style={{ width: 17, height: 17, accentColor: '#7c3aed' }}
                />
              </div>
              {autoReply && (
                <textarea
                  className="field"
                  rows={2}
                  style={{ marginTop: 8, fontSize: 12 }}
                  placeholder="Cảm ơn [name] đã quan tâm..."
                  value={scriptReply}
                  onChange={(e) => setScriptReply(e.target.value)}
                />
              )}
            </div>
          </div>

          <button
            type="button"
            className={`zrh-start-btn${isRunning ? ' is-running' : ''}`}
            disabled={busyToggle}
            onClick={() => void handleToggleRadar()}
          >
            {busyToggle ? (
              <Loader2 className="voice-spin" style={{ width: 17, height: 17 }} />
            ) : isRunning ? (
              <Square style={{ width: 15, height: 15 }} fill="currentColor" />
            ) : (
              <Play style={{ width: 16, height: 16 }} fill="currentColor" />
            )}
            <span>{isRunning ? 'Dừng đi săn' : 'Bắt đầu đi săn'}</span>
          </button>
        </section>

        {/* CỘT GIỮA: Màn hình Radar trực quan */}
        <section className={`zrh-radar-stage${isRunning ? ' is-scanning' : ''}`}>
          <div className="zrh-radar-disc">
            <div className="zrh-ring r1" />
            <div className="zrh-ring r2" />
            <div className="zrh-ring r3" />
            <div className="zrh-axis h" />
            <div className="zrh-axis v" />
            {isRunning && <div className="zrh-sweep" />}
            {leads.slice(0, 6).map((l, idx) => {
              const positions = [
                { top: '24%', left: '34%' },
                { top: '64%', left: '62%' },
                { top: '38%', left: '72%' },
                { top: '70%', left: '28%' },
                { top: '48%', left: '48%' },
                { top: '28%', left: '62%' },
              ];
              const pos = positions[idx % positions.length];
              return <span key={l.id} className="zrh-blip" style={pos} title={`${l.sender_name}: ${l.message_text}`} />;
            })}
          </div>

          <div className="zrh-terminal">
            <div>&gt;&gt; RADAR ENGINE: {isRunning ? 'SCANNING GROUPS...' : 'STANDBY'}</div>
            <div>
              &gt;&gt; GROUPS: <b>{selectedGroupIds.length}</b> · KEYWORDS: <b>{keywords.length}</b>
            </div>
            <div>
              &gt;&gt; TARGETS DETECTED: <b className="zrh-term-green">{leads.length}</b>
            </div>
            <div className="zrh-term-muted">
              &gt;&gt; STATUS: {isRunning ? 'LIVE LISTENING' : 'IDLE — READY TO HUNT'}
            </div>
          </div>
        </section>

        {/* CỘT PHẢI: Tín hiệu từ Zalo (Live Feed) */}
        <section className="card zrh-feed">
          <div className="zrh-feed-head">
            <h3>Tín hiệu từ Zalo</h3>
            <span className={`badge ${isRunning ? 'green' : ''}`}>
              {isRunning ? `Đang quét · ${leads.length}` : `${leads.length} mục tiêu`}
            </span>
          </div>

          <div className="zrh-feed-list">
            {leads.length === 0 ? (
              <div className="zrh-feed-empty">
                <Radio style={{ width: 34, height: 34, opacity: 0.35 }} />
                <p className="tiny muted">
                  Bấm <b>Bắt đầu đi săn</b> để quét khách khớp từ khóa.
                </p>
              </div>
            ) : (
              leads.map((lead) => {
                const { excerpt } = buildLeadExcerpt(lead.message_text, lead.matched_keywords);
                return (
                <article key={lead.id} className="zrh-lead-card">
                  <div className="zrh-lead-top">
                    <MiniAvatar src={lead.sender_avatar} name={lead.sender_name} size={32} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="strong small truncate">{lead.sender_name}</div>
                      <div className="tiny muted truncate">
                        {lead.group_name} · {formatTimeVi(lead.msg_timestamp)}
                      </div>
                    </div>
                  </div>

                  <div
                    className="zrh-lead-msg is-excerpt"
                    role="button"
                    tabIndex={0}
                    title="Bấm để xem toàn bộ tin nhắn"
                    onClick={() => setDetailTarget(lead)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setDetailTarget(lead);
                      }
                    }}
                  >
                    <p className="zrh-lead-msg-text">“{excerpt}”</p>
                    <div className="zrh-lead-msg-foot">
                      <div className="row wrap" style={{ gap: 4, minWidth: 0 }}>
                        {lead.matched_keywords && lead.matched_keywords.map((kw) => (
                          <span key={kw} className="zrh-match-pill">
                            #{kw}
                          </span>
                        ))}
                      </div>
                      <button
                        type="button"
                        className="zrh-lead-more"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDetailTarget(lead);
                        }}
                      >
                        <Eye style={{ width: 12, height: 12 }} />
                        <span>Xem chi tiết</span>
                      </button>
                    </div>
                  </div>

                  <div className="zrh-lead-actions">
                    <button
                      type="button"
                      className={`btn ghost sm${lead.friend_sent ? ' is-done' : ''}`}
                      disabled={actionBusyId === lead.id}
                      onClick={() => {
                        setFriendTarget(lead);
                        setFriendMsg(scriptConnect.replace(/\[name\]/gi, lead.sender_name));
                      }}
                    >
                      {lead.friend_sent ? <Check style={{ width: 12, height: 12 }} /> : <UserPlus style={{ width: 12, height: 12 }} />}
                      <span>{lead.friend_sent ? 'Đã kết bạn' : 'Kết bạn'}</span>
                    </button>

                    <button
                      type="button"
                      className={`btn ghost sm${lead.message_sent ? ' is-done' : ''}`}
                      disabled={actionBusyId === lead.id}
                      onClick={() => {
                        setMsgTarget(lead);
                        setDirectMsg(scriptMessage.replace(/\[name\]/gi, lead.sender_name));
                      }}
                    >
                      {lead.message_sent ? <Check style={{ width: 12, height: 12 }} /> : <MessageSquare style={{ width: 12, height: 12 }} />}
                      <span>{lead.message_sent ? 'Đã nhắn' : 'Nhắn tin'}</span>
                    </button>

                    <button
                      type="button"
                      className={`btn ghost sm${lead.saved_crm ? ' is-done' : ''}`}
                      disabled={lead.saved_crm || actionBusyId === lead.id}
                      onClick={() => void handleSaveCrm(lead)}
                    >
                      {lead.saved_crm ? <Check style={{ width: 12, height: 12 }} /> : <HeartHandshake style={{ width: 12, height: 12 }} />}
                      <span>{lead.saved_crm ? 'Đã lưu CRM' : 'Lưu CRM'}</span>
                    </button>
                  </div>
                </article>
                );
              })
            )}
          </div>

          {leads.length > 0 && (
            <div className="zrh-feed-foot">
              <button type="button" className="btn ghost sm" style={{ width: '100%' }} onClick={() => void handleClearLeads()}>
                <Trash2 style={{ width: 13, height: 13 }} />
                Xóa lịch sử quét
              </button>
            </div>
          )}
        </section>
      </div>

      {/* Modal Xem chi tiết tin nhắn tín hiệu */}
      <Dialog open={Boolean(detailTarget)} onOpenChange={(o) => !o && setDetailTarget(null)}>
        <DialogContent
          title={detailTarget ? detailTarget.sender_name : 'Chi tiết tin nhắn'}
          description={detailTarget ? `${detailTarget.group_name} · ${formatTimeVi(detailTarget.msg_timestamp)}` : undefined}
          className="modalbox v2-modal"
          style={{ maxWidth: 560 }}
        >
          {detailTarget && (
            <div className="stack" style={{ gap: 12 }}>
              <div className="zrh-detail-meta">
                <MiniAvatar src={detailTarget.sender_avatar} name={detailTarget.sender_name} size={36} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="strong small truncate">{detailTarget.sender_name}</div>
                  <div className="tiny muted truncate">
                    {detailTarget.group_name} · {formatTimeVi(detailTarget.msg_timestamp)}
                  </div>
                </div>
                {detailTarget.matched_keywords && detailTarget.matched_keywords.length > 0 && (
                  <div className="row wrap" style={{ gap: 4 }}>
                    {detailTarget.matched_keywords.map((kw) => (
                      <span key={kw} className="zrh-match-pill">
                        #{kw}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="zrh-detail-body">{detailTarget.message_text}</div>

              <div className="row wrap" style={{ justifyContent: 'space-between', gap: 8 }}>
                <div className="row wrap" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className={`btn ghost sm${detailTarget.friend_sent ? ' is-done' : ''}`}
                    disabled={actionBusyId === detailTarget.id}
                    onClick={() => {
                      const target = detailTarget;
                      setDetailTarget(null);
                      setFriendTarget(target);
                      setFriendMsg(scriptConnect.replace(/\[name\]/gi, target.sender_name));
                    }}
                  >
                    {detailTarget.friend_sent ? <Check style={{ width: 13, height: 13 }} /> : <UserPlus style={{ width: 13, height: 13 }} />}
                    <span>{detailTarget.friend_sent ? 'Đã kết bạn' : 'Kết bạn'}</span>
                  </button>
                  <button
                    type="button"
                    className={`btn ghost sm${detailTarget.message_sent ? ' is-done' : ''}`}
                    disabled={actionBusyId === detailTarget.id}
                    onClick={() => {
                      const target = detailTarget;
                      setDetailTarget(null);
                      setMsgTarget(target);
                      setDirectMsg(scriptMessage.replace(/\[name\]/gi, target.sender_name));
                    }}
                  >
                    {detailTarget.message_sent ? <Check style={{ width: 13, height: 13 }} /> : <MessageSquare style={{ width: 13, height: 13 }} />}
                    <span>{detailTarget.message_sent ? 'Đã nhắn' : 'Nhắn tin'}</span>
                  </button>
                  <button
                    type="button"
                    className={`btn ghost sm${detailTarget.saved_crm ? ' is-done' : ''}`}
                    disabled={detailTarget.saved_crm || actionBusyId === detailTarget.id}
                    onClick={() => void handleSaveCrm(detailTarget)}
                  >
                    {detailTarget.saved_crm ? <Check style={{ width: 13, height: 13 }} /> : <HeartHandshake style={{ width: 13, height: 13 }} />}
                    <span>{detailTarget.saved_crm ? 'Đã lưu CRM' : 'Lưu CRM'}</span>
                  </button>
                </div>
                <button type="button" className="btn sm" onClick={() => setDetailTarget(null)}>
                  Đóng
                </button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Modal Kết bạn nhanh */}
      <Dialog open={Boolean(friendTarget)} onOpenChange={(o) => !o && setFriendTarget(null)}>
        <DialogContent
          title="Kết bạn Zalo"
          description={friendTarget ? `Gửi yêu cầu kết bạn tới ${friendTarget.sender_name}` : undefined}
          className="modalbox v2-modal"
          style={{ maxWidth: 460 }}
        >
          <div className="stack" style={{ gap: 10 }}>
            <label className="zjg-field">
              <span>Lời nhắn kết bạn</span>
              <textarea
                className="field"
                rows={4}
                value={friendMsg}
                onChange={(e) => setFriendMsg(e.target.value)}
                placeholder="Chào bạn, mình kết bạn để trao đổi công việc nhé..."
              />
            </label>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" onClick={() => setFriendTarget(null)}>
                Hủy
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={Boolean(actionBusyId)}
                onClick={() => void handleConfirmFriend()}
              >
                <Send style={{ width: 14, height: 14 }} />
                Gửi lời mời
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Modal Nhắn tin nhanh */}
      <Dialog open={Boolean(msgTarget)} onOpenChange={(o) => !o && setMsgTarget(null)}>
        <DialogContent
          title="Gửi tin nhắn Zalo"
          description={msgTarget ? `Gửi tin nhắn trực tiếp tới ${msgTarget.sender_name}` : undefined}
          className="modalbox v2-modal"
          style={{ maxWidth: 480 }}
        >
          <div className="stack" style={{ gap: 10 }}>
            <label className="zjg-field">
              <span>Nội dung tin nhắn</span>
              <textarea
                className="field"
                rows={4}
                value={directMsg}
                onChange={(e) => setDirectMsg(e.target.value)}
                placeholder="Nhập nội dung tin nhắn..."
              />
            </label>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" onClick={() => setMsgTarget(null)}>
                Hủy
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={Boolean(actionBusyId) || !directMsg.trim()}
                onClick={() => void handleConfirmMessage()}
              >
                <Send style={{ width: 14, height: 14 }} />
                Gửi tin nhắn
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
