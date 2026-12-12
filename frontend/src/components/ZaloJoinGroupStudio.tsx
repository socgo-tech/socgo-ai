import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Database,
  Download,
  FileSpreadsheet,
  Loader2,
  RefreshCw,
  Rocket,
  Search,
  ShieldAlert,
  Users,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/context/ToastContext';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { getInitials, normalizeVi } from '@/lib/utils';
import type { ZaloAccount, ZaloCampaignTarget, ZaloGroup } from '@/types';

export function extractZaloGroupLinks(raw: string): string[] {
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

function downloadSampleJoinLinks() {
  const csv =
    '\uFEFFLink nhóm Zalo,Ghi chú\nhttps://zalo.me/g/abcdef123,Hội tài xế miền Bắc\nhttps://zalo.me/g/xyz789012,Nhóm đối tác vận tải\n';
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'mau-tham-gia-nhom-zalo.csv';
  a.click();
  URL.revokeObjectURL(url);
}

interface PreviewItem {
  link: string;
  valid: boolean;
  group_id: string | null;
  name: string;
  total_member: number;
  avatar: string | null;
  already_member: boolean;
  error?: string;
}

function MiniAvatar({ src, name }: { src?: string | null; name: string }) {
  const [broken, setBroken] = useState(false);
  if (src && !broken) {
    return (
      <img
        src={src}
        alt={name}
        onError={() => setBroken(true)}
        style={{ width: 32, height: 32, borderRadius: '50%', objectFit: 'cover', flex: '0 0 auto' }}
      />
    );
  }
  return (
    <span
      className="avatar"
      style={{ width: 32, height: 32, fontSize: 11, flex: '0 0 auto', display: 'inline-grid', placeItems: 'center' }}
    >
      {getInitials(name || 'Z')}
    </span>
  );
}

export function ZaloJoinGroupStudio({
  accounts,
  groups,
  initialTitle,
  onChangeType,
  onCancel,
  onCreated,
}: {
  accounts: ZaloAccount[];
  groups: ZaloGroup[];
  initialTitle?: string;
  onChangeType: () => void;
  onCancel: () => void;
  onCreated: (code: string) => void;
}) {
  const { showToast } = useToast();

  // Cột 1: Cấu hình kịch bản
  const [title, setTitle] = useState(initialTitle || '');
  const [delaySec, setDelaySec] = useState(300);
  const [dailyLimit, setDailyLimit] = useState(10);
  const [startTime, setStartTime] = useState('07:00');
  const [endTime, setEndTime] = useState('21:00');
  const [distributionMode, setDistributionMode] = useState<'rotate' | 'all_accounts'>('rotate');
  const [groupNote, setGroupNote] = useState('');

  // Cột 2: Danh sách nhóm
  const [linksText, setLinksText] = useState('');
  const [previews, setPreviews] = useState<PreviewItem[]>([]);
  const [previewLoading, setPreviewLoading] = useState(false);

  // Cột 3: Tài khoản Zalo
  const activeAccounts = useMemo(() => accounts.filter((a) => a.status === 'active' && a.enabled), [accounts]);
  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>(() =>
    activeAccounts.length > 0 ? [activeAccounts[0].id] : []
  );

  // Popups
  const [ruleOpen, setRuleOpen] = useState(false);
  const [warehouseOpen, setWarehouseOpen] = useState(false);
  const [sourceAccId, setSourceAccId] = useState('');
  const [sourceGroupIds, setSourceGroupIds] = useState<string[]>([]);
  const [warehouseSearch, setWarehouseSearch] = useState('');
  const [fetchingInvite, setFetchingInvite] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const sourceAccountGroups = useMemo(
    () => (sourceAccId ? groups.filter((g) => g.account_id === sourceAccId) : []),
    [groups, sourceAccId]
  );

  const filteredSourceGroups = useMemo(() => {
    const q = normalizeVi(warehouseSearch.trim());
    if (!q) return sourceAccountGroups;
    return sourceAccountGroups.filter((g) => normalizeVi(g.group_name).includes(q));
  }, [sourceAccountGroups, warehouseSearch]);

  const allFilteredWarehouseSelected =
    filteredSourceGroups.length > 0 && filteredSourceGroups.every((g) => sourceGroupIds.includes(g.group_id));

  const toggleAllFilteredWarehouse = () => {
    const filteredIds = filteredSourceGroups.map((g) => g.group_id);
    if (allFilteredWarehouseSelected) {
      const drop = new Set(filteredIds);
      setSourceGroupIds((prev) => prev.filter((id) => !drop.has(id)));
    } else {
      setSourceGroupIds((prev) => Array.from(new Set([...prev, ...filteredIds])));
    }
  };

  const uniqueLinks = useMemo(() => extractZaloGroupLinks(linksText), [linksText]);
  const allActiveSelected =
    activeAccounts.length > 0 && activeAccounts.every((a) => selectedAccountIds.includes(a.id));

  const isOverHardLimit = dailyLimit > 50;
  const isOverWarnLimit = dailyLimit > 20 && dailyLimit <= 50;

  const toggleAccount = (id: string) => {
    setSelectedAccountIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleAllAccounts = () => {
    if (allActiveSelected) {
      setSelectedAccountIds([]);
    } else {
      setSelectedAccountIds(activeAccounts.map((a) => a.id));
    }
  };

  const handleImportFile = async (file: File | null) => {
    if (!file) return;
    try {
      let rawContent = '';
      if (/\.xlsx$/i.test(file.name)) {
        const { readSheet } = await import('read-excel-file/browser');
        const rows = await readSheet(file);
        rawContent = rows.map((r) => r.map((c) => (c == null ? '' : String(c))).join(' ')).join('\n');
      } else if (/\.xls$/i.test(file.name)) {
        showToast('Tệp .xls cũ chưa hỗ trợ. Anh lưu lại dạng .xlsx hoặc .csv giúp em nhé.');
        return;
      } else {
        rawContent = await file.text();
      }
      const found = extractZaloGroupLinks(rawContent);
      if (found.length === 0) {
        showToast('Không tìm thấy liên kết https://zalo.me/g/... nào trong tệp.');
        return;
      }
      const merged = extractZaloGroupLinks(`${linksText}\n${found.join('\n')}`);
      setLinksText(merged.join('\n'));
      showToast(`Đã nạp ${found.length} link nhóm (tổng ${merged.length} nhóm duy nhất).`);
    } catch {
      showToast('Không đọc được tệp danh sách nhóm.');
    }
  };

  const handlePreviewLinks = async () => {
    if (uniqueLinks.length === 0) {
      showToast('Chưa có liên kết nhóm hợp lệ (https://zalo.me/g/...).');
      return;
    }
    setPreviewLoading(true);
    try {
      const data = await api.zaloPreviewGroupLinks(uniqueLinks, selectedAccountIds[0] || null);
      setPreviews(data);
      const ready = data.filter((p) => p.valid && !p.already_member).length;
      showToast(`Đã kiểm tra ${data.length} link: ${ready} nhóm hợp lệ sẵn sàng tham gia.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không kiểm tra được danh sách link.');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handlePruneBadLinks = () => {
    const bad = new Set(previews.filter((p) => !p.valid || p.already_member).map((p) => p.link.toLowerCase()));
    const kept = uniqueLinks.filter((l) => !bad.has(l.toLowerCase()));
    setLinksText(kept.join('\n'));
    setPreviews((prev) => prev.filter((p) => p.valid && !p.already_member));
    showToast(`Đã giữ lại ${kept.length} link nhóm hợp lệ.`);
  };

  const handleFetchFromWarehouse = async () => {
    if (!sourceAccId || sourceGroupIds.length === 0) {
      showToast('Vui lòng chọn tài khoản nguồn và ít nhất 1 nhóm.');
      return;
    }
    setFetchingInvite(true);
    try {
      const res = await api.zaloFetchGroupInviteLinks(sourceAccId, sourceGroupIds);
      const found = res.map((x) => x.link).filter((x): x is string => Boolean(x));
      if (found.length === 0) {
        showToast('Các nhóm đã chọn chưa bật link mời nhóm.');
        return;
      }
      const merged = extractZaloGroupLinks(`${linksText}\n${found.join('\n')}`);
      setLinksText(merged.join('\n'));
      setWarehouseOpen(false);
      showToast(`Đã lấy ${found.length}/${res.length} link mời nhóm đang bật.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không lấy được link mời nhóm.');
    } finally {
      setFetchingInvite(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      showToast('Vui lòng nhập Tên kịch bản.');
      return;
    }
    if (uniqueLinks.length === 0) {
      showToast('Vui lòng nhập hoặc tải lên ít nhất 1 liên kết nhóm Zalo.');
      return;
    }
    if (selectedAccountIds.length === 0) {
      showToast('Vui lòng chọn ít nhất 1 tài khoản Zalo để tham gia nhóm.');
      return;
    }
    if (isOverHardLimit) {
      showToast('Số lượt/ngày không được vượt quá 50 nhóm để tránh khóa tài khoản Zalo.');
      return;
    }

    setSubmitting(true);
    try {
      const previewByLink = new Map(previews.map((p) => [p.link.toLowerCase(), p]));
      const targets: ZaloCampaignTarget[] = uniqueLinks.map((link) => {
        const pv = previewByLink.get(link.toLowerCase());
        return {
          group_link: link,
          group_id: pv?.group_id || undefined,
          name: pv?.name || link.replace(/^https?:\/\/(?:www\.)?zalo\.me\/g\//i, 'Nhóm '),
          basis: groupNote.trim() ? `Tham gia nhóm · ${groupNote.trim()}` : 'Liên kết nhóm Zalo',
        };
      });

      const safeMinDelay = Math.max(30, Number(delaySec) || 300);
      const safeMaxDelay = Math.min(3600, Math.round(safeMinDelay * 1.25));

      const created = await api.zaloCreateCampaign({
        title: title.trim(),
        task_type: 'join_group',
        account_ids: selectedAccountIds,
        target_source: `Danh sách liên kết nhóm Zalo (${uniqueLinks.length} nhóm)`,
        targets,
        message_content: groupNote.trim() || 'Tham gia nhóm Zalo theo danh sách liên kết',
        variant_content: '',
        attachments: [],
        start_time: startTime,
        end_time: endTime,
        daily_limit: Math.min(50, Math.max(1, Number(dailyLimit) || 10)),
        min_delay_sec: safeMinDelay,
        max_delay_sec: safeMaxDelay,
        distribution_mode: distributionMode,
        source_task_id: null,
        content_task_id: null,
        draft: false,
      });

      showToast(`Đã tạo kịch bản ${created.code} (${uniqueLinks.length} nhóm) thành công!`);
      onCreated(created.code);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Tạo kịch bản tham gia nhóm thất bại.');
    } finally {
      setSubmitting(false);
    }
  };

  const totalEstimatedRuns =
    distributionMode === 'all_accounts' && selectedAccountIds.length > 1
      ? uniqueLinks.length * selectedAccountIds.length
      : uniqueLinks.length;

  return (
    <form className="card zjg-studio" onSubmit={handleSubmit}>
      {/* 3-Column Studio Body */}
      <div className="zjg-grid">
        {/* CỘT 1: Cấu hình kịch bản */}
        <div className="zjg-col">
          <div className="zjg-col-title">1. Cấu hình</div>

          <label className="zjg-field">
            <span>
              Tên kịch bản <b className="zjg-req">*</b>
            </span>
            <input
              type="text"
              className="field"
              placeholder="VD: Tham gia hội tài xế miền Bắc đợt 1..."
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
            />
          </label>

          <div className="zjg-rule-row">
            <label className="zjg-field">
              <span>Thời gian chờ (giây)</span>
              <input
                type="number"
                className="field"
                min={30}
                max={3600}
                value={delaySec}
                onChange={(e) => setDelaySec(Number(e.target.value))}
              />
            </label>

            <button
              type="button"
              className="zjg-rule-btn"
              title="Xem quy tắc an toàn khi tham gia nhóm"
              aria-label="Xem quy tắc an toàn khi tham gia nhóm"
              onClick={() => setRuleOpen(true)}
            >
              <AlertTriangle style={{ width: 17, height: 17 }} />
            </button>

            <label className="zjg-field">
              <span>Số lượt / ngày</span>
              <input
                type="number"
                className="field"
                min={1}
                max={100}
                value={dailyLimit}
                onChange={(e) => setDailyLimit(Number(e.target.value))}
              />
            </label>
          </div>

          {isOverHardLimit && (
            <div className="zjg-alert danger">
              <ShieldAlert style={{ width: 15, height: 15, flex: 'none' }} />
              <span>Trên 50 nhóm/ngày sẽ bị chặn chạy. Nên đặt 5–15.</span>
            </div>
          )}
          {isOverWarnLimit && (
            <div className="zjg-alert warn">
              <AlertTriangle style={{ width: 15, height: 15, flex: 'none' }} />
              <span>Trên 20 nhóm/ngày dễ bị Zalo hạn chế. Nên đặt 5–15.</span>
            </div>
          )}

          <div className="zjg-field">
            <span className="row" style={{ gap: 5 }}>
              <Clock style={{ width: 13, height: 13, color: 'var(--primary)' }} />
              Khung giờ chạy (UTC+7)
            </span>
            <div className="zjg-time-pair">
              <input
                type="time"
                className="field"
                min="07:00"
                max="21:00"
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
              />
              <input
                type="time"
                className="field"
                min="07:00"
                max="21:00"
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
              />
            </div>
          </div>

          <label className="zjg-field">
            <span>Phân bổ nhiều nick</span>
            <select
              className="field"
              value={distributionMode}
              onChange={(e) => setDistributionMode(e.target.value as 'rotate' | 'all_accounts')}
            >
              <option value="rotate">Chia đều nhóm cho các nick</option>
              <option value="all_accounts">Tất cả nick cùng tham gia</option>
            </select>
          </label>

          <label className="zjg-field">
            <span>Ghi chú (tùy chọn)</span>
            <input
              type="text"
              className="field"
              placeholder="VD: Tài xế miền Bắc, Hội xe ghép..."
              value={groupNote}
              onChange={(e) => setGroupNote(e.target.value)}
            />
          </label>
        </div>

        {/* CỘT 2: Danh sách nhóm */}
        <div className="zjg-col zjg-col-sep">
          <div className="zjg-col-title">
            <Users style={{ width: 14, height: 14, color: 'var(--primary)' }} />
            2. Danh sách nhóm <b className="zjg-req">*</b>
          </div>

          <div className="zjg-group-tools">
            <label className="zjg-tool-btn green" style={{ cursor: 'pointer' }}>
              <FileSpreadsheet style={{ width: 14, height: 14 }} />
              <span>Import Excel</span>
              <input
                type="file"
                accept=".xlsx,.xls,.csv,.txt"
                hidden
                onChange={(e) => {
                  void handleImportFile(e.target.files?.[0] || null);
                  e.target.value = '';
                }}
              />
            </label>

            <button
              type="button"
              className="zjg-tool-btn purple"
              onClick={() => {
                if (!sourceAccId && activeAccounts.length > 0) setSourceAccId(activeAccounts[0].id);
                setWarehouseOpen(true);
              }}
            >
              <Database style={{ width: 14, height: 14 }} />
              <span>Chọn từ kho</span>
            </button>

            <button type="button" className="zjg-tool-btn blue" onClick={downloadSampleJoinLinks}>
              <Download style={{ width: 14, height: 14 }} />
              <span>Tải file mẫu</span>
            </button>
          </div>

          <textarea
            className="field zjg-links-area"
            placeholder={'Dán link nhóm, mỗi dòng 1 link\nhttps://zalo.me/g/abc123\nhttps://zalo.me/g/xyz456'}
            value={linksText}
            onChange={(e) => setLinksText(e.target.value)}
          />

          <div className="zjg-count-bar">
            <span className="zjg-count-pill">
              <b>{uniqueLinks.length}</b> nhóm hợp lệ
            </span>
            <button
              type="button"
              className="btn ghost sm"
              disabled={previewLoading || uniqueLinks.length === 0}
              onClick={() => void handlePreviewLinks()}
            >
              {previewLoading ? (
                <Loader2 className="voice-spin" style={{ width: 13, height: 13 }} />
              ) : (
                <Search style={{ width: 13, height: 13 }} />
              )}
              <span>{previewLoading ? 'Đang kiểm tra...' : 'Kiểm tra link'}</span>
            </button>
          </div>

          {previews.length > 0 && (
            <div className="zjg-preview-box">
              <div className="between" style={{ gap: 6, marginBottom: 6 }}>
                <span className="tiny muted">
                  <b>{previews.filter((p) => p.valid && !p.already_member).length}</b> sẵn sàng ·{' '}
                  <b>{previews.filter((p) => p.already_member).length}</b> đã vào ·{' '}
                  <b>{previews.filter((p) => !p.valid).length}</b> lỗi
                </span>
                {previews.some((p) => !p.valid || p.already_member) && (
                  <button type="button" className="btn ghost sm" onClick={handlePruneBadLinks}>
                    <X style={{ width: 12, height: 12 }} />
                    Lọc bỏ lỗi
                  </button>
                )}
              </div>
              <div className="zjg-preview-list">
                {previews.map((pv) => (
                  <div
                    key={pv.link}
                    className={`zjg-preview-item ${!pv.valid ? 'err' : pv.already_member ? 'warn' : 'ok'}`}
                  >
                    <MiniAvatar src={pv.avatar} name={pv.name} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="tiny strong truncate">{pv.name}</div>
                      <div className="tiny muted truncate">
                        {!pv.valid
                          ? pv.error || 'Link hết hạn / không hợp lệ'
                          : pv.already_member
                            ? `Đã tham gia · ${pv.total_member} TV`
                            : `${pv.total_member} thành viên · Sẵn sàng`}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* CỘT 3: Tài khoản Zalo */}
        <div className="zjg-col zjg-col-sep">
          <div className="between" style={{ marginBottom: 6 }}>
            <div className="zjg-col-title" style={{ marginBottom: 0 }}>
              3. Tài khoản Zalo <b className="zjg-req">*</b>
            </div>
            <span className="zjg-acc-badge">{selectedAccountIds.length} đã chọn</span>
          </div>

          <p className="tiny zjg-acc-note">
            Nhiều nick: tự chia đều nhóm, hoặc cùng tham gia (theo mục Phân bổ).
          </p>

          <label className="zjg-select-all">
            <input
              type="checkbox"
              checked={allActiveSelected}
              disabled={activeAccounts.length === 0}
              onChange={toggleAllAccounts}
            />
            <span>Chọn tất cả nick Online ({activeAccounts.length})</span>
          </label>

          <div className="zjg-acc-list">
            {accounts.length === 0 ? (
              <div className="tiny muted" style={{ padding: 14, textAlign: 'center' }}>
                Chưa có tài khoản Zalo nào kết nối.
              </div>
            ) : (
              accounts.map((acc) => {
                const isOnline = acc.status === 'active' && acc.enabled;
                const checked = selectedAccountIds.includes(acc.id);
                return (
                  <label
                    key={acc.id}
                    className={`zjg-acc-item${checked ? ' selected' : ''}${!isOnline ? ' disabled' : ''}`}
                  >
                    <input
                      type="checkbox"
                      disabled={!isOnline}
                      checked={checked}
                      onChange={() => toggleAccount(acc.id)}
                    />
                    <span className="zacc-ava">
                      <MiniAvatar src={acc.avatar} name={acc.name} />
                      <i className={`zacc-dot ${isOnline ? 'on' : acc.status === 'restricted' ? 'bad' : ''}`} />
                    </span>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="strong small truncate">{acc.name}</div>
                      <div className="tiny muted truncate">
                        {isOnline ? 'Online' : acc.status === 'restricted' ? 'Hạn chế' : 'Offline'}
                        {acc.phone ? ` · ${acc.phone}` : ''}
                      </div>
                    </div>
                  </label>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Studio Footer */}
      <div className="zjg-foot">
        <div className="tiny muted zjg-foot-summary">
          <CheckCircle2 style={{ width: 14, height: 14, color: '#16a34a', flex: 'none' }} />
          <span>
            <b>{totalEstimatedRuns}</b> lượt · <b>{selectedAccountIds.length}</b> nick · Chờ{' '}
            <b>{delaySec}s</b> · <b>{dailyLimit}</b>/ngày · {startTime}–{endTime}
          </span>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <button type="button" className="btn" onClick={onCancel}>
            Hủy
          </button>
          <button type="submit" className="btn primary" disabled={submitting || isOverHardLimit}>
            {submitting ? (
              <Loader2 className="voice-spin" style={{ width: 15, height: 15 }} />
            ) : (
              <Rocket style={{ width: 15, height: 15 }} />
            )}
            <span>{submitting ? 'Đang gửi...' : 'Lưu & gửi duyệt'}</span>
          </button>
        </div>
      </div>

      {/* Popup Quy tắc an toàn */}
      <Dialog open={ruleOpen} onOpenChange={setRuleOpen}>
        <DialogContent
          title="Quy tắc an toàn khi tham gia nhóm"
          description="Không nên auto join quá nhiều nhóm trong thời gian ngắn."
          className="modalbox v2-modal"
          style={{ maxWidth: 560 }}
        >
          <div className="between" style={{ marginBottom: 12 }}>
            <div className="row" style={{ gap: 10 }}>
              <span className="zjg-rule-ico">
                <AlertTriangle style={{ width: 18, height: 18 }} />
              </span>
              <div>
                <h3 style={{ margin: 0, fontSize: 16 }}>Quy tắc an toàn khi tham gia nhóm</h3>
                <p className="tiny muted" style={{ marginTop: 2 }}>
                  Không nên auto join quá nhiều nhóm trong thời gian ngắn.
                </p>
              </div>
            </div>
          </div>

          <div className="stack" style={{ gap: 12 }}>
            <div>
              <div className="small strong" style={{ marginBottom: 6 }}>
                Giới hạn nên đặt
              </div>
              <table className="zo-table" style={{ width: '100%' }}>
                <thead>
                  <tr>
                    <th>Quy tắc</th>
                    <th>Mức an toàn</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>Tham gia nhóm / ngày</td>
                    <td>
                      <span className="badge green">5 – 15 nhóm</span>
                    </td>
                  </tr>
                  <tr>
                    <td>Tham gia nhóm / giờ</td>
                    <td>
                      <span className="badge green">1 – 3 nhóm</span>
                    </td>
                  </tr>
                  <tr>
                    <td>Thời gian chờ (Delay)</td>
                    <td>
                      <span className="badge green">300 giây – 30 phút</span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div className="zjg-alert warn">
              <AlertTriangle style={{ width: 15, height: 15, flex: 'none' }} />
              <span>
                Nếu nhập <b>&gt; 20 nhóm/ngày</b> hệ thống sẽ cảnh báo rủi ro hạn chế tài khoản.
              </span>
            </div>
            <div className="zjg-alert danger">
              <ShieldAlert style={{ width: 15, height: 15, flex: 'none' }} />
              <span>
                Nếu nhập <b>&gt; 50 nhóm/ngày</b> hệ thống tự động khóa không cho chạy để bảo vệ tài khoản Zalo.
              </span>
            </div>
          </div>

          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
            <button type="button" className="btn primary" onClick={() => setRuleOpen(false)}>
              Đã hiểu
            </button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Popup Chọn từ kho nhóm tài khoản khác */}
      <Dialog open={warehouseOpen} onOpenChange={setWarehouseOpen}>
        <DialogContent
          title="Lấy link mời từ kho nhóm Zalo"
          description="Chọn tài khoản đang ở trong nhóm và tích chọn các nhóm muốn lấy link mời."
          className="modalbox v2-modal"
          style={{ maxWidth: 640 }}
        >
          <div className="stack" style={{ gap: 10 }}>
            <label className="zjg-field">
              <span>Tài khoản nguồn</span>
              <select
                className="field"
                value={sourceAccId}
                onChange={(e) => {
                  setSourceAccId(e.target.value);
                  setSourceGroupIds([]);
                  setWarehouseSearch('');
                }}
              >
                <option value="">— Chọn tài khoản Zalo Online —</option>
                {activeAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({groups.filter((g) => g.account_id === a.id).length} nhóm)
                  </option>
                ))}
              </select>
            </label>

            {sourceAccId && (
              <>
                <div className="row wrap between" style={{ gap: 8 }}>
                  <label className="row" style={{ gap: 6, cursor: 'pointer', fontSize: 13, fontWeight: 600 }}>
                    <input
                      type="checkbox"
                      checked={allFilteredWarehouseSelected}
                      disabled={filteredSourceGroups.length === 0}
                      onChange={toggleAllFilteredWarehouse}
                      style={{ width: 15, height: 15 }}
                    />
                    <span>
                      Chọn tất cả ({filteredSourceGroups.length} nhóm)
                    </span>
                  </label>
                  <div className="row" style={{ gap: 6, flex: '1 1 200px', justifyContent: 'flex-end' }}>
                    <div style={{ position: 'relative', flex: '1 1 180px', maxWidth: 240 }}>
                      <Search
                        style={{
                          width: 13,
                          height: 13,
                          position: 'absolute',
                          left: 9,
                          top: '50%',
                          transform: 'translateY(-50%)',
                          color: 'var(--muted)',
                          pointerEvents: 'none',
                        }}
                      />
                      <input
                        type="search"
                        className="field"
                        placeholder="Tìm tên nhóm..."
                        value={warehouseSearch}
                        onChange={(e) => setWarehouseSearch(e.target.value)}
                        style={{ paddingLeft: 28, minHeight: 32, fontSize: 12.5 }}
                      />
                    </div>
                    {sourceGroupIds.length > 0 && (
                      <button
                        type="button"
                        className="btn ghost sm"
                        onClick={() => setSourceGroupIds([])}
                      >
                        Bỏ chọn
                      </button>
                    )}
                  </div>
                </div>

                {filteredSourceGroups.length === 0 ? (
                  <div className="tiny muted" style={{ textAlign: 'center', padding: '18px 8px' }}>
                    Không tìm thấy nhóm phù hợp.
                  </div>
                ) : (
                  <div className="grid2" style={{ maxHeight: 280, overflowY: 'auto' }}>
                    {filteredSourceGroups.map((g) => {
                      const checked = sourceGroupIds.includes(g.group_id);
                      return (
                        <label key={g.id} className={`zalo-choice ${checked ? 'selected' : ''}`}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setSourceGroupIds((prev) =>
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
              </>
            )}
          </div>

          <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
            <button type="button" className="btn" onClick={() => setWarehouseOpen(false)}>
              Đóng
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={fetchingInvite || !sourceAccId || sourceGroupIds.length === 0}
              onClick={() => void handleFetchFromWarehouse()}
            >
              {fetchingInvite ? (
                <Loader2 className="voice-spin" style={{ width: 14, height: 14 }} />
              ) : (
                <RefreshCw style={{ width: 14, height: 14 }} />
              )}
              <span>{fetchingInvite ? 'Đang lấy link...' : `Lấy link mời (${sourceGroupIds.length})`}</span>
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </form>
  );
}
