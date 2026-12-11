import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Loader2, Pencil, X } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/context/ToastContext';
import type { CrmCustomer, ZaloConversation } from '@/types';

type ProfileForm = {
  full_name: string;
  phone: string;
  email: string;
  address: string;
  industry: string;
  company_name: string;
  notes: string;
};

const FIELDS: { key: keyof ProfileForm; label: string; placeholder: string; type?: string; multiline?: boolean }[] = [
  { key: 'full_name', label: 'Tên khách hàng', placeholder: 'VD: Nguyễn Văn A' },
  { key: 'phone', label: 'Số điện thoại', placeholder: 'VD: 0912 345 678', type: 'tel' },
  { key: 'email', label: 'Email', placeholder: 'VD: ten@congty.vn', type: 'email' },
  { key: 'address', label: 'Địa chỉ', placeholder: 'VD: 12 Láng Hạ, Đống Đa, Hà Nội' },
  { key: 'industry', label: 'Ngành nghề', placeholder: 'VD: Tài xế công nghệ, Bán lẻ...' },
  { key: 'company_name', label: 'Công ty', placeholder: 'Tên công ty (nếu có)' },
  { key: 'notes', label: 'Ghi chú', placeholder: 'Nhu cầu, lịch hẹn, lưu ý...', multiline: true },
];

function toForm(conv: ZaloConversation, crm: CrmCustomer | null): ProfileForm {
  return {
    full_name: crm?.full_name || conv.peer_name || '',
    phone: crm?.phone || conv.peer_phone || '',
    email: crm?.email || '',
    address: crm?.address || '',
    industry: crm?.industry || '',
    company_name: crm?.company_name || '',
    notes: crm?.notes || '',
  };
}

/** Thẻ "Thông tin khách hàng" trong Hộp thư Zalo: xem + sửa, lưu là cập nhật luôn CRM. */
export function ZaloCustomerProfileCard({
  conv,
  crmCustomer,
  onSaved,
}: {
  conv: ZaloConversation;
  crmCustomer: CrmCustomer | null;
  onSaved: (res: { data: ZaloConversation; crm_customer: CrmCustomer }) => void | Promise<void>;
}) {
  const { showToast } = useToast();
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState<ProfileForm>(() => toForm(conv, crmCustomer));

  useEffect(() => {
    if (!editing) setForm(toForm(conv, crmCustomer));
  }, [conv, crmCustomer, editing]);
  useEffect(() => {
    setEditing(false);
  }, [conv.id]);

  const save = async () => {
    if (!form.full_name.trim()) {
      showToast('Vui lòng nhập tên khách hàng.');
      return;
    }
    setSaving(true);
    try {
      const res = await api.zaloSaveInboxProfile(conv.id, {
        full_name: form.full_name.trim(),
        phone: form.phone.trim(),
        email: form.email.trim(),
        address: form.address.trim(),
        industry: form.industry.trim(),
        company_name: form.company_name.trim(),
        notes: form.notes,
      });
      setEditing(false);
      await onSaved(res);
      showToast(`Đã lưu thông tin và cập nhật CRM (${res.crm_customer.code}).`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không lưu được thông tin khách hàng.');
    } finally {
      setSaving(false);
    }
  };

  const view = toForm(conv, crmCustomer);

  return (
    <div className="zcp">
      <div className="between" style={{ marginBottom: 6, gap: 6 }}>
        <div className="small strong">Thông tin khách hàng</div>
        {!editing ? (
          <button type="button" className="btn ghost sm" onClick={() => setEditing(true)}>
            <Pencil className="icon" /> Sửa
          </button>
        ) : null}
      </div>

      {!editing ? (
        <div className="zcp-view">
          {FIELDS.filter((f) => f.key !== 'notes').map((f) => (
            <div key={f.key} className="zalo-kv" style={{ padding: '6px 0', fontSize: 12.5 }}>
              <span className="muted">{f.label}</span>
              <strong className={view[f.key] ? '' : 'zcp-empty'}>{view[f.key] || 'Chưa có'}</strong>
            </div>
          ))}
          {view.notes && <div className="zcp-notes">{view.notes}</div>}
          <div className="zcp-crm">
            {crmCustomer ? (
              <Link to="/crm" className="strong blue">
                Đã có trong CRM · {crmCustomer.code}
              </Link>
            ) : (
              <span className="muted">Chưa có hồ sơ CRM. Bấm Sửa rồi Lưu để tạo.</span>
            )}
          </div>
        </div>
      ) : (
        <div className="zcp-form">
          {FIELDS.map((f) => (
            <label key={f.key} className="zcp-field">
              <span>{f.label}</span>
              {f.multiline ? (
                <textarea
                  className="field"
                  rows={3}
                  placeholder={f.placeholder}
                  value={form[f.key]}
                  onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.value }))}
                />
              ) : (
                <input
                  className="field"
                  type={f.type || 'text'}
                  placeholder={f.placeholder}
                  value={form[f.key]}
                  onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.value }))}
                />
              )}
            </label>
          ))}
          <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
            <button type="button" className="btn ghost sm" disabled={saving} onClick={() => setEditing(false)}>
              <X className="icon" /> Hủy
            </button>
            <button type="button" className="btn primary sm" disabled={saving} onClick={() => void save()}>
              {saving ? <Loader2 className="icon spin" /> : <Check className="icon" />} Lưu & cập nhật CRM
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
