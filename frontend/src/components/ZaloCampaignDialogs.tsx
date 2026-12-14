import React, { useEffect, useRef, useState } from 'react';
import { Play, RotateCcw, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/context/ToastContext';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { ZaloMediaPicker } from '@/components/ZaloMediaPicker';
import { ZaloMessageSplitTools } from '@/components/ZaloMessageSplitPreview';
import type { ZaloCampaign, ZaloCampaignMedia } from '@/types';

interface EditForm {
  title: string;
  message_content: string;
  variant_content: string;
  start_time: string;
  end_time: string;
  daily_limit: string;
  min_delay_sec: string;
  max_delay_sec: string;
}

function toForm(c: ZaloCampaign): EditForm {
  return {
    title: c.title,
    message_content: c.message_content,
    variant_content: c.variant_content || '',
    start_time: c.start_time,
    end_time: c.end_time,
    daily_limit: String(c.daily_limit),
    min_delay_sec: String(c.min_delay_sec),
    max_delay_sec: String(c.max_delay_sec),
  };
}

/**
 * Hộp Sửa chiến dịch Zalo. initialMode: 'continue' | 'restart' chỉ để làm nổi nút tương ứng.
 */
export function ZaloCampaignEditDialog({
  campaign,
  onClose,
  onSaved,
  highlight,
}: {
  campaign: ZaloCampaign | null;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
  highlight?: 'continue' | 'restart';
}) {
  const { showToast } = useToast();
  const [form, setForm] = useState<EditForm | null>(null);
  const [saving, setSaving] = useState<'' | 'continue' | 'restart'>('');
  const [media, setMedia] = useState<ZaloCampaignMedia[]>([]);
  const editMsgRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setForm(campaign ? toForm(campaign) : null);
    setMedia(campaign?.media ?? []);
  }, [campaign]);

  const origRefs = (campaign?.media ?? []).map((m) => m.ref).join('|');
  const mediaChanged = media.map((m) => m.ref).join('|') !== origRefs;

  const editing = campaign;
  const close = () => {
    if (saving) return;
    onClose();
  };
  const setField = (k: keyof EditForm, v: string) => setForm((f) => (f ? { ...f, [k]: v } : f));

  const contentChanged =
    editing && form
      ? form.message_content.trim() !== editing.message_content.trim() ||
        form.variant_content.trim() !== (editing.variant_content || '').trim() ||
        mediaChanged
      : false;

  const submitEdit = async (mode: 'continue' | 'restart') => {
    if (!editing || !form) return;
    if (!form.title.trim() || !form.message_content.trim()) {
      showToast('Tên chiến dịch và nội dung không được để trống.');
      return;
    }
    const minD = Number(form.min_delay_sec);
    const maxD = Number(form.max_delay_sec);
    if (!(minD >= 10) || !(maxD >= minD)) {
      showToast('Giãn cách tối thiểu từ 10 giây và tối đa phải lớn hơn hoặc bằng tối thiểu.');
      return;
    }
    setSaving(mode);
    try {
      const res = await api.zaloUpdateCampaign(editing.id, {
        mode,
        title: form.title.trim(),
        message_content: form.message_content.trim(),
        variant_content: form.variant_content.trim(),
        ...(mediaChanged ? { attachments: media.map((m) => m.ref) } : {}),
        start_time: form.start_time,
        end_time: form.end_time,
        daily_limit: Math.max(1, Math.min(200, Number(form.daily_limit) || 30)),
        min_delay_sec: minD,
        max_delay_sec: maxD,
      });
      const how = mode === 'restart' ? 'chạy lại từ đầu' : 'chạy tiếp';
      showToast(
        res.needs_approval
          ? `Đã lưu ${editing.code}. Nội dung đổi nên chờ duyệt lại, sau đó sẽ ${how}.`
          : `Đã lưu ${editing.code} và ${how}.`
      );
      onClose();
      await onSaved();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không lưu được chiến dịch.');
    } finally {
      setSaving('');
    }
  };

  const done = editing ? editing.sent_count >= editing.target_count : false;

  return (
    <Dialog open={Boolean(editing)} onOpenChange={(o) => !o && close()}>
      {editing && form && (
        <DialogContent
          className="zcl-edit-modal"
          title={`Sửa chiến dịch ${editing.code}`}
          description={`Đã xử lý ${editing.sent_count}/${editing.target_count} người. Sau khi lưu, anh chọn chạy tiếp hoặc chạy lại từ đầu.`}
        >
          <div className="zcl-form">
            <label className="zcl-field full">
              <span>Tên chiến dịch</span>
              <input className="field" value={form.title} onChange={(e) => setField('title', e.target.value)} />
            </label>
            <div className="zcl-field full">
              <span>Nội dung gửi</span>
              <textarea
                ref={editMsgRef}
                className="field"
                rows={5}
                value={form.message_content}
                onChange={(e) => setField('message_content', e.target.value)}
              />
              <ZaloMessageSplitTools
                value={form.message_content}
                onChange={(v) => setField('message_content', v)}
                textareaRef={editMsgRef}
                sampleTargetName={editing.targets?.[0]?.name}
                isFriendRequest={editing.task_type === 'friend'}
              />
            </div>
            <div className="zcl-field full">
              <span>Ảnh / video gửi kèm</span>
              <ZaloMediaPicker value={media} onChange={setMedia} disabled={Boolean(saving)} />
            </div>
            <label className="zcl-field full">
              <span>Mẫu thay thế (gửi xen kẽ, không bắt buộc)</span>
              <textarea
                className="field"
                rows={2}
                value={form.variant_content}
                onChange={(e) => setField('variant_content', e.target.value)}
              />
            </label>
            <label className="zcl-field">
              <span>Giờ bắt đầu</span>
              <input className="field" type="time" value={form.start_time} onChange={(e) => setField('start_time', e.target.value)} />
            </label>
            <label className="zcl-field">
              <span>Giờ kết thúc</span>
              <input className="field" type="time" value={form.end_time} onChange={(e) => setField('end_time', e.target.value)} />
            </label>
            <label className="zcl-field">
              <span>Tối đa lượt/tài khoản/ngày</span>
              <input
                className="field"
                type="number"
                min={1}
                max={200}
                value={form.daily_limit}
                onChange={(e) => setField('daily_limit', e.target.value)}
              />
            </label>
            <label className="zcl-field">
              <span>Giãn cách (giây)</span>
              <div className="zcl-range">
                <input
                  className="field"
                  type="number"
                  min={10}
                  value={form.min_delay_sec}
                  onChange={(e) => setField('min_delay_sec', e.target.value)}
                />
                <span>–</span>
                <input
                  className="field"
                  type="number"
                  min={10}
                  value={form.max_delay_sec}
                  onChange={(e) => setField('max_delay_sec', e.target.value)}
                />
              </div>
            </label>
          </div>

          {contentChanged && (
            <div className="zcl-note warn">
              Anh đã đổi nội dung gửi, nên chiến dịch sẽ chờ duyệt lại (theo cài đặt Tự duyệt) rồi mới gửi tiếp.
            </div>
          )}

          <div className="zcl-choice">
            <button
              type="button"
              className={`zcl-choice-btn ${highlight === 'continue' ? 'hl' : ''}`}
              disabled={Boolean(saving)}
              onClick={() => submitEdit('continue')}
            >
              <Play />
              <div>
                <b>{saving === 'continue' ? 'Đang lưu...' : done ? 'Chỉ lưu thay đổi' : 'Lưu & chạy tiếp'}</b>
                <span>
                  {done ? 'Đã gửi hết danh sách, giữ nguyên kết quả' : `Giữ tiến độ, gửi tiếp từ người thứ ${editing.sent_count + 1}`}
                </span>
              </div>
            </button>
            <button
              type="button"
              className={`zcl-choice-btn restart ${highlight === 'restart' ? 'hl' : ''}`}
              disabled={Boolean(saving)}
              onClick={() => submitEdit('restart')}
            >
              <RotateCcw />
              <div>
                <b>{saving === 'restart' ? 'Đang lưu...' : 'Lưu & chạy lại từ đầu'}</b>
                <span>Đếm lại từ 0, gửi lại cho cả {editing.target_count} người</span>
              </div>
            </button>
          </div>
          <div className="zcl-modal-foot">
            <button type="button" className="btn ghost" disabled={Boolean(saving)} onClick={close}>
              Hủy
            </button>
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}

/** Hộp xác nhận xóa chiến dịch Zalo. */
export function ZaloCampaignDeleteDialog({
  campaign,
  onClose,
  onDeleted,
}: {
  campaign: ZaloCampaign | null;
  onClose: () => void;
  onDeleted: () => void | Promise<void>;
}) {
  const { showToast } = useToast();
  const [busy, setBusy] = useState(false);
  const confirm = async () => {
    if (!campaign) return;
    setBusy(true);
    try {
      await api.zaloDeleteCampaign(campaign.id);
      showToast(`Đã xóa chiến dịch ${campaign.code}.`);
      onClose();
      await onDeleted();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không xóa được chiến dịch.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={Boolean(campaign)} onOpenChange={(o) => !o && !busy && onClose()}>
      {campaign && (
        <DialogContent title="Xóa chiến dịch?" description={`${campaign.code} · ${campaign.title}`}>
          <p className="small" style={{ margin: 0 }}>
            Chiến dịch và nhật ký gửi sẽ bị xóa vĩnh viễn, không khôi phục được. Tin nhắn đã gửi trên Zalo vẫn giữ nguyên.
          </p>
          <div className="zcl-modal-foot">
            <button type="button" className="btn ghost" disabled={busy} onClick={onClose}>
              Hủy
            </button>
            <button type="button" className="btn danger" disabled={busy} onClick={confirm}>
              <Trash2 className="icon" />
              {busy ? 'Đang xóa...' : 'Xóa chiến dịch'}
            </button>
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}
