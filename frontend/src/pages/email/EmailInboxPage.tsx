import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCheck,
  Eye,
  Mail,
  MousePointerClick,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import { escapeHtml, formatDateVi, formatTimeVi, normalizeVi, sanitizeEmailHtml } from '@/lib/utils';
import type { EmailAccount, EmailCampaign, EmailMessage, EmailThread } from '@/types';
import { EmailNav } from './EmailNav';

type ThreadFilterTab = 'all' | 'replied' | 'opened' | 'ai_auto' | 'unread';

export function EmailInboxPage() {
  const { showToast } = useToast();
  const [threads, setThreads] = useState<EmailThread[]>([]);
  const [accounts, setAccounts] = useState<EmailAccount[]>([]);
  const [campaigns, setCampaigns] = useState<EmailCampaign[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [messages, setMessages] = useState<EmailMessage[]>([]);

  const [tabFilter, setTabFilter] = useState<ThreadFilterTab>('all');
  const [accountFilter, setAccountFilter] = useState('');
  const [campaignFilter, setCampaignFilter] = useState('');
  const [query, setQuery] = useState('');

  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [draftingAi, setDraftingAi] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const loadThreads = useCallback(async () => {
    try {
      const [list, accs, camps] = await Promise.all([
        api.emailListThreads({
          accountId: accountFilter || undefined,
          campaignId: campaignFilter || undefined,
        }),
        api.emailListAccounts(),
        api.emailListCampaigns(),
      ]);
      setThreads(list);
      setAccounts(accs);
      setCampaigns(camps);
      setSelectedId((prev) => (prev && list.some((t) => t.id === prev) ? prev : list[0]?.id || ''));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể tải hộp thư Email.');
    }
  }, [accountFilter, campaignFilter, showToast]);

  const loadThreadDetail = useCallback(
    async (id: string) => {
      if (!id) {
        setMessages([]);
        return;
      }
      try {
        const res = await api.emailGetThread(id);
        setMessages(res.messages);
      } catch {
        // silent
      }
    },
    []
  );

  useEffect(() => {
    loadThreads();
  }, [loadThreads]);

  useEffect(() => {
    if (selectedId) loadThreadDetail(selectedId);
  }, [selectedId, loadThreadDetail]);

  useRealtime(['email_inbox', 'email_campaigns'], () => {
    loadThreads();
    if (selectedId) loadThreadDetail(selectedId);
  });

  const filteredThreads = useMemo(() => {
    const q = normalizeVi(query);
    return threads.filter((t) => {
      if (tabFilter === 'replied' && !t.has_replied) return false;
      if (tabFilter === 'opened' && !t.has_opened) return false;
      if (tabFilter === 'ai_auto' && !t.ai_auto_replied) return false;
      if (tabFilter === 'unread' && t.unread_count === 0) return false;
      if (
        q &&
        !normalizeVi(t.contact_name).includes(q) &&
        !normalizeVi(t.contact_email).includes(q) &&
        !normalizeVi(t.subject).includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [threads, tabFilter, query]);

  const selectedThread = useMemo(
    () => threads.find((t) => t.id === selectedId) || null,
    [threads, selectedId]
  );

  const handleSyncAll = async () => {
    if (accounts.length === 0) return;
    setSyncing(true);
    try {
      let totalReplies = 0;
      for (const acc of accounts.filter((a) => a.enabled)) {
        const res = await api.emailSyncAccount(acc.id);
        totalReplies += res.new_replies;
      }
      await loadThreads();
      if (selectedId) await loadThreadDetail(selectedId);
      showToast(`Đã đồng bộ xong · ${totalReplies} phản hồi mới.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Đồng bộ IMAP thất bại.');
    } finally {
      setSyncing(false);
    }
  };

  const handleAiDraft = async () => {
    if (!selectedThread) return;
    setDraftingAi(true);
    try {
      const res = await api.emailAiDraft(selectedThread.id);
      if (res.replyText) {
        setDraft(res.replyText);
        showToast(`AI đã phân tích (${res.intent}) và soạn sẵn thư trả lời.`);
      } else {
        showToast(`AI ghi nhận: ${res.intent}`);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể gọi AI soạn thư.');
    } finally {
      setDraftingAi(false);
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedThread || !draft.trim()) return;
    setSending(true);
    try {
      await api.emailSendReply(selectedThread.id, draft.trim());
      setDraft('');
      await Promise.all([loadThreadDetail(selectedThread.id), loadThreads()]);
      showToast('Đã gửi email phản hồi thành công!');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gửi email thất bại.');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="zo-page em-inbox-page">
      <div className="between wrap" style={{ gap: 12 }}>
        <EmailNav />
        <button
          type="button"
          className="btn sm"
          disabled={syncing || accounts.length === 0}
          onClick={handleSyncAll}
        >
          <RefreshCw style={{ width: 14, height: 14 }} />
          {syncing ? 'Đang quét IMAP...' : 'Đồng bộ phản hồi ngay'}
        </button>
      </div>

      <div className="em-inbox-shell">
        {/* Left: Thread List */}
        <aside className="em-thread-col">
          <div className="em-thread-controls">
            <div className="em-search-box">
              <Search className="em-search-ico" />
              <input
                type="search"
                aria-label="Tìm kiếm hội thoại Email"
                placeholder="Tìm người nhận, email, tiêu đề..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query && (
                <button
                  type="button"
                  className="em-search-clear"
                  aria-label="Xóa từ khóa tìm kiếm"
                  onClick={() => setQuery('')}
                >
                  <X style={{ width: 12, height: 12 }} />
                </button>
              )}
            </div>

            <div className="em-filter-pair">
              <select
                className="tasks-select"
                aria-label="Lọc theo tài khoản Gmail"
                value={accountFilter}
                onChange={(e) => setAccountFilter(e.target.value)}
              >
                <option value="">Tất cả Gmail</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.email}
                  </option>
                ))}
              </select>
              <select
                className="tasks-select"
                aria-label="Lọc theo chiến dịch"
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

            <div className="zalo-list-tabs">
              {(
                [
                  { k: 'all', label: `Tất cả (${threads.length})` },
                  { k: 'replied', label: 'Trả lời' },
                  { k: 'opened', label: 'Đã đọc' },
                  { k: 'ai_auto', label: 'AI rep' },
                ] as const
              ).map((t) => (
                <button
                  key={t.k}
                  type="button"
                  className={`zalo-list-tab ${tabFilter === t.k ? 'active' : ''}`}
                  onClick={() => setTabFilter(t.k)}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="em-thread-list">
            {filteredThreads.length === 0 ? (
              <div className="agp-empty">Chưa có hội thoại Email nào.</div>
            ) : (
              filteredThreads.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={`em-thread-item ${t.id === selectedId ? 'selected' : ''}`}
                  onClick={() => setSelectedId(t.id)}
                >
                  <div className="between" style={{ gap: 8 }}>
                    <strong className="small truncate">
                      {t.contact_name || t.contact_email}
                    </strong>
                    <span className="tiny muted" style={{ flex: 'none' }}>
                      {formatTimeVi(t.last_message_at)}
                    </span>
                  </div>
                  <div className="tiny strong truncate" style={{ color: 'var(--text)' }}>
                    {t.subject}
                  </div>
                  <div className="tiny muted truncate">{t.last_snippet}</div>
                  <div className="row wrap" style={{ gap: 5, marginTop: 3 }}>
                    {t.has_opened && (
                      <span className="em-mini-pill open">
                        <Eye style={{ width: 10, height: 10 }} />
                        Đã đọc ×{Math.max(1, t.open_count)}
                      </span>
                    )}
                    {t.has_clicked && (
                      <span className="em-mini-pill click">
                        <MousePointerClick style={{ width: 10, height: 10 }} />
                        Click
                      </span>
                    )}
                    {t.has_replied && (
                      <span className="em-mini-pill reply">Trả lời</span>
                    )}
                    {t.ai_auto_replied && (
                      <span className="em-mini-pill ai">AI đã rep</span>
                    )}
                  </div>
                </button>
              ))
            )}
          </div>
        </aside>

        {/* Center/Right: Thread Stream + Composer */}
        <section className="em-stream-col">
          {!selectedThread ? (
            <div className="agp-empty" style={{ margin: 'auto' }}>
              <Mail style={{ width: 32, height: 32, opacity: 0.3, margin: '0 auto 10px' }} />
              <p>Chọn một hội thoại Email bên trái để xem nội dung và trạng thái tracking.</p>
            </div>
          ) : (
            <>
              <header className="em-stream-head">
                <div style={{ minWidth: 0 }}>
                  <div className="row wrap" style={{ gap: 8 }}>
                    <h2 style={{ fontSize: 16 }}>{selectedThread.subject}</h2>
                    {selectedThread.ai_intent && (
                      <span className="badge blue">Ý định: {selectedThread.ai_intent}</span>
                    )}
                  </div>
                  <p className="tiny muted" style={{ marginTop: 2 }}>
                    Khách hàng: <b>{selectedThread.contact_name || selectedThread.contact_email}</b> ({selectedThread.contact_email}) · Qua Gmail{' '}
                    <b>{selectedThread.account_email}</b>
                  </p>
                </div>

                <div className="row wrap" style={{ gap: 6 }}>
                  <span className={`badge ${selectedThread.has_opened ? 'blue' : ''}`}>
                    {selectedThread.has_opened
                      ? `Đã mở đọc (${Math.max(1, selectedThread.open_count)} lần)`
                      : 'Chưa mở'}
                  </span>
                  {selectedThread.ai_auto_replied && (
                    <span className="badge green">AI đã tự động trả lời</span>
                  )}
                </div>
              </header>

              <div className="em-messages-scroll">
                {messages.map((m) => {
                  const isInbound = m.direction === 'inbound';
                  const isAiAuto = m.direction === 'ai_auto';
                  return (
                    <article
                      key={m.id}
                      className={`em-msg-card ${isInbound ? 'inbound' : isAiAuto ? 'ai' : 'outbound'}`}
                    >
                      <div className="em-msg-meta">
                        <div className="row wrap" style={{ gap: 8 }}>
                          <strong className="small">{m.sender_name || m.sender_email}</strong>
                          <span className="tiny muted">&lt;{m.sender_email}&gt;</span>
                          {isAiAuto && (
                            <span className="badge blue">
                              <Sparkles style={{ width: 11, height: 11 }} />
                              AI Auto-Reply 100%
                            </span>
                          )}
                          {isInbound && <span className="badge green">Khách trả lời</span>}
                        </div>

                        <div className="row" style={{ gap: 8 }}>
                          {!isInbound && m.opened_at && (
                            <span className="tiny" style={{ color: 'var(--primary-text)' }}>
                              <CheckCheck style={{ width: 12, height: 12, display: 'inline', marginRight: 3 }} />
                              Đọc lúc {formatTimeVi(m.opened_at)} ({m.open_count}×)
                            </span>
                          )}
                          <span className="tiny muted">
                            {formatTimeVi(m.created_at)} · {formatDateVi(m.created_at)}
                          </span>
                        </div>
                      </div>

                      <div
                        className="em-msg-body"
                        dangerouslySetInnerHTML={{
                          __html: m.body_html
                            ? sanitizeEmailHtml(m.body_html)
                            : escapeHtml(m.body_text || '').replace(/\n/g, '<br/>'),
                        }}
                      />
                    </article>
                  );
                })}
              </div>

              <form onSubmit={handleSend} className="em-compose">
                <textarea
                  className="field"
                  rows={3}
                  placeholder={`Trả lời ${selectedThread.contact_email}...`}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                />
                <div className="between" style={{ marginTop: 8 }}>
                  <button
                    type="button"
                    className="btn ghost sm"
                    disabled={draftingAi}
                    onClick={handleAiDraft}
                  >
                    <Sparkles style={{ width: 14, height: 14 }} />
                    {draftingAi ? 'AI đang soạn...' : 'Gọi AI soạn trả lời'}
                  </button>
                  <button type="submit" className="btn primary sm" disabled={sending || !draft.trim()}>
                    <Send style={{ width: 14, height: 14 }} />
                    {sending ? 'Đang gửi...' : 'Gửi email ngay'}
                  </button>
                </div>
              </form>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
