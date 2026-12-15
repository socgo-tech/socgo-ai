import React, { useCallback, useEffect, useState } from 'react';
import { Check, ExternalLink, Globe, Pencil, Plus, Trash2, X } from 'lucide-react';
import { api } from '@/lib/api';
import { useRealtime } from '@/context/RealtimeContext';
import { useToast } from '@/context/ToastContext';
import type { SocialAccount, SocialAccountType, SocialPlatform, SocialPost } from '@/types';
import { SocialNav } from './SocialNav';
import { FacebookPagesPanel } from './FacebookPagesPanel';

const PLATFORM_META: Record<
  SocialPlatform,
  {
    name: string;
    color: string;
    defaultType: SocialAccountType;
    namePlaceholder: string;
    urlPlaceholder: string;
  }
> = {
  facebook: {
    name: 'Facebook',
    color: '#1877F2',
    defaultType: 'page',
    namePlaceholder: 'VD: Fanpage SocGO Official, Nhóm Tài xế SocGO...',
    urlPlaceholder: 'https://www.facebook.com/...',
  },
  tiktok: {
    name: 'TikTok',
    color: '#0f172a',
    defaultType: 'channel',
    namePlaceholder: 'VD: Kênh TikTok SocGO Official...',
    urlPlaceholder: 'https://www.tiktok.com/@...',
  },
  youtube: {
    name: 'YouTube',
    color: '#FF0000',
    defaultType: 'channel',
    namePlaceholder: 'VD: Kênh YouTube SocGO Official...',
    urlPlaceholder: 'https://www.youtube.com/@...',
  },
};

function normalizeChannelUrl(raw: string): string {
  const s = raw.trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  return `https://${s}`;
}

export function SocialPlatformPage({ platform }: { platform: SocialPlatform }) {
  const { showToast } = useToast();
  const meta = PLATFORM_META[platform];

  const [channels, setChannels] = useState<SocialAccount[]>([]);
  const [fbPosts, setFbPosts] = useState<SocialPost[]>([]);
  const [loading, setLoading] = useState(true);

  // Form thêm mới nhanh (Tên kênh + Link kênh -> Lưu)
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [saving, setSaving] = useState(false);

  // Sửa trực tiếp trên dòng
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editUrl, setEditUrl] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const loadChannels = useCallback(async () => {
    try {
      if (platform === 'facebook') {
        const [list, posts] = await Promise.all([
          api.socialListAccounts('facebook'),
          api.socialListPosts('facebook'),
        ]);
        setChannels(list);
        setFbPosts(posts);
      } else {
        const list = await api.socialListAccounts(platform);
        setChannels(list);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : `Không tải được danh sách kênh ${meta.name}.`);
    } finally {
      setLoading(false);
    }
  }, [platform, meta.name, showToast]);

  useEffect(() => {
    setLoading(true);
    setEditingId(null);
    setName('');
    setUrl('');
    void loadChannels();
  }, [loadChannels]);

  useRealtime(['social_accounts', 'social_posts'], loadChannels);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    const cleanUrl = normalizeChannelUrl(url);
    if (!cleanName || !cleanUrl) {
      showToast('Vui lòng nhập đầy đủ Tên kênh và Link kênh.');
      return;
    }
    setSaving(true);
    try {
      await api.socialCreateAccount({
        platform,
        account_type: meta.defaultType,
        name: cleanName,
        profile_url: cleanUrl,
      });
      setName('');
      setUrl('');
      await loadChannels();
      showToast(`Đã lưu kênh ${meta.name}: ${cleanName}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể lưu kênh mới.');
    } finally {
      setSaving(false);
    }
  };

  const startEdit = (acc: SocialAccount) => {
    setEditingId(acc.id);
    setEditName(acc.name || '');
    setEditUrl(acc.profile_url || '');
  };

  const handleSaveEdit = async (id: string) => {
    const cleanName = editName.trim();
    const cleanUrl = normalizeChannelUrl(editUrl);
    if (!cleanName || !cleanUrl) {
      showToast('Tên kênh và Link kênh không được để trống.');
      return;
    }
    setSavingEdit(true);
    try {
      await api.socialUpdateAccount(id, { name: cleanName, profile_url: cleanUrl });
      setEditingId(null);
      await loadChannels();
      showToast('Đã cập nhật thông tin kênh.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Cập nhật thất bại.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDelete = async (acc: SocialAccount) => {
    if (!window.confirm(`Xóa kênh "${acc.name}" khỏi danh sách ${meta.name}?`)) return;
    try {
      await api.socialDeleteAccount(acc.id);
      await loadChannels();
      showToast(`Đã xóa kênh ${acc.name}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể xóa kênh.');
    }
  };

  return (
    <div className="zo-page m-bleed">
      <SocialNav />

      <div className="pagehead">
        <div>
          <div className="eyebrow">MẠNG XÃ HỘI</div>
          <h1 className="row" style={{ gap: 10 }}>
            <span
              style={{
                width: 12,
                height: 12,
                borderRadius: '50%',
                background: meta.color,
                display: 'inline-block',
                flexShrink: 0,
              }}
            />
            Kênh {meta.name}
          </h1>
          <p>
            {platform === 'facebook'
              ? 'Quản trị Fanpage chính thức qua Meta Graph API — AI CEO & Phòng Marketing lập kế hoạch, soạn bài, trình duyệt và đồng bộ dữ liệu thật.'
              : `Điền tên kênh và dán đường dẫn ${meta.name} rồi lưu lại — AI CEO sẽ tự dùng đúng các link này để truy cập và đăng bài khi anh yêu cầu.`}
          </p>
        </div>
        <span className="badge blue">{channels.length} kênh đã lưu</span>
      </div>

      {platform === 'facebook' ? (
        loading ? (
          <div className="empty">Đang tải Facebook Marketing Manager...</div>
        ) : (
          <FacebookPagesPanel pages={channels} posts={fbPosts} onChanged={loadChannels} />
        )
      ) : (
        <>
          {/* Form thêm kênh siêu gọn: Tên kênh + Link kênh + Lưu */}
      <section className="card" style={{ padding: '18px 20px' }}>
        <form onSubmit={handleAdd} className="stack" style={{ gap: 12 }}>
          <div className="strong small" style={{ color: 'var(--ink)' }}>
            Thêm kênh {meta.name} mới
          </div>
          <div className="st-form-grid2" style={{ alignItems: 'end' }}>
            <label className="st-field">
              <span>Tên kênh *</span>
              <input
                className="field"
                required
                placeholder={meta.namePlaceholder}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="st-field">
              <span>Link kênh ({meta.name}) *</span>
              <input
                className="field"
                required
                placeholder={meta.urlPlaceholder}
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
            </label>
          </div>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button type="submit" className="btn primary" disabled={saving}>
              <Plus className="icon" />
              {saving ? 'Đang lưu...' : 'Thêm mới & Lưu lại'}
            </button>
          </div>
        </form>
      </section>

      {/* Danh sách kênh đã lưu */}
      <section className="card" style={{ padding: 0, overflow: 'hidden' }}>
        <div
          className="between"
          style={{
            padding: '14px 18px',
            borderBottom: '1px solid var(--border)',
            background: 'var(--surface-subtle, #f8fafc)',
          }}
        >
          <strong className="small" style={{ color: 'var(--ink)' }}>
            Danh sách kênh {meta.name} đã lưu ({channels.length})
          </strong>
          <span className="tiny muted">AI CEO tự động đọc danh sách này</span>
        </div>

        {loading ? (
          <div className="empty">Đang tải danh sách kênh {meta.name}...</div>
        ) : channels.length === 0 ? (
          <div className="empty">
            Chưa có kênh {meta.name} nào. Anh điền Tên kênh và Link kênh ở khung trên rồi bấm <b>Thêm mới &amp; Lưu lại</b> nhé.
          </div>
        ) : (
          <div className="stack" style={{ gap: 0 }}>
            {channels.map((acc) => {
              const isEditing = editingId === acc.id;
              return (
                <div
                  key={acc.id}
                  style={{
                    padding: '14px 18px',
                    borderBottom: '1px solid var(--border)',
                  }}
                >
                  {isEditing ? (
                    <div className="stack" style={{ gap: 10 }}>
                      <div className="st-form-grid2">
                        <label className="st-field">
                          <span>Tên kênh</span>
                          <input
                            className="field"
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                          />
                        </label>
                        <label className="st-field">
                          <span>Link kênh</span>
                          <input
                            className="field"
                            value={editUrl}
                            onChange={(e) => setEditUrl(e.target.value)}
                          />
                        </label>
                      </div>
                      <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          className="btn ghost sm"
                          onClick={() => setEditingId(null)}
                          disabled={savingEdit}
                        >
                          <X style={{ width: 13, height: 13 }} />
                          Hủy
                        </button>
                        <button
                          type="button"
                          className="btn primary sm"
                          onClick={() => void handleSaveEdit(acc.id)}
                          disabled={savingEdit}
                        >
                          <Check style={{ width: 13, height: 13 }} />
                          {savingEdit ? 'Đang lưu...' : 'Lưu thay đổi'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="between wrap" style={{ gap: 12 }}>
                      <div className="row" style={{ gap: 12, minWidth: 0, flex: '1 1 260px' }}>
                        <span
                          style={{
                            width: 36,
                            height: 36,
                            borderRadius: 10,
                            background: `${meta.color}14`,
                            color: meta.color,
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                          }}
                        >
                          <Globe style={{ width: 17, height: 17 }} />
                        </span>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div className="strong small truncate" style={{ color: 'var(--ink)' }}>
                            {acc.name}
                          </div>
                          {acc.profile_url ? (
                            <a
                              href={acc.profile_url}
                              target="_blank"
                              rel="noreferrer"
                              className="tiny blue truncate"
                              style={{ display: 'inline-flex', alignItems: 'center', gap: 4, maxWidth: '100%' }}
                            >
                              <span className="truncate">{acc.profile_url}</span>
                              <ExternalLink style={{ width: 11, height: 11, flexShrink: 0 }} />
                            </a>
                          ) : (
                            <div className="tiny muted">Chưa có đường dẫn — bấm Sửa để bổ sung</div>
                          )}
                        </div>
                      </div>

                      <div className="row" style={{ gap: 6, flexShrink: 0 }}>
                        {acc.profile_url && (
                          <a
                            href={acc.profile_url}
                            target="_blank"
                            rel="noreferrer"
                            className="btn ghost sm"
                            title="Mở link kênh"
                          >
                            <ExternalLink style={{ width: 13, height: 13 }} />
                            Mở
                          </a>
                        )}
                        <button
                          type="button"
                          className="btn ghost sm"
                          onClick={() => startEdit(acc)}
                          title="Sửa tên hoặc link kênh"
                        >
                          <Pencil style={{ width: 13, height: 13 }} />
                          Sửa
                        </button>
                        <button
                          type="button"
                          className="btn ghost sm"
                          style={{ color: 'var(--danger)' }}
                          onClick={() => void handleDelete(acc)}
                          title="Xóa kênh"
                        >
                          <Trash2 style={{ width: 13, height: 13 }} />
                          Xóa
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
        </>
      )}
    </div>
  );
}
