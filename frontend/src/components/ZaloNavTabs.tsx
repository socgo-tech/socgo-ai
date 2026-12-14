import React from 'react';
import { NavLink } from 'react-router-dom';
import { LayoutDashboard, MessageSquare, Send, Smartphone, Users } from 'lucide-react';

const ZALO_NAV_ITEMS = [
  { to: '/zalo', end: true, label: 'Tổng quan', short: 'Tổng quan', icon: LayoutDashboard },
  { to: '/zalo/accounts', end: false, label: 'Tài khoản Zalo', short: 'Tài khoản', icon: Smartphone },
  { to: '/zalo/campaigns', end: false, label: 'Chiến dịch', short: 'Chiến dịch', icon: Send },
  { to: '/zalo/inbox', end: false, label: 'Hộp thư hợp nhất', short: 'Hộp thư', icon: MessageSquare },
  { to: '/zalo/groups', end: false, label: 'Nhóm & Danh bạ', short: 'Nhóm', icon: Users },
];

export function ZaloNavTabs() {
  return (
    <nav className="zalo-nav-bar" role="tablist" aria-label="Điều hướng Kênh Zalo">
      {ZALO_NAV_ITEMS.map(({ to, end, label, short, icon: Icon }) => (
        <NavLink
          key={to}
          to={to}
          end={end}
          role="tab"
          title={label}
          className={({ isActive }) => `zalo-nav-item ${isActive ? 'active' : ''}`}
        >
          <Icon className="zalo-nav-ico" aria-hidden="true" />
          <span className="zalo-nav-label-pc">{label}</span>
          <span className="zalo-nav-label-mb">{short}</span>
        </NavLink>
      ))}
    </nav>
  );
}

export const ZALO_TASK_TYPE_LABELS: Record<string, string> = {
  friend: 'Kết bạn',
  message: 'Nhắn tin',
  group: 'Tương tác nhóm',
  post: 'Đăng nhóm',
  join_group: 'Tham gia nhóm',
};

export const ZALO_CAMPAIGN_STATUS_META: Record<string, { label: string; badge: string }> = {
  draft: { label: 'Bản nháp', badge: 'zst zst-draft' },
  pending_approval: { label: 'Chờ duyệt', badge: 'zst zst-pending' },
  running: { label: 'Đang chạy', badge: 'zst zst-running' },
  paused: { label: 'Tạm dừng', badge: 'zst zst-paused' },
  completed: { label: 'Hoàn thành', badge: 'zst zst-done' },
  rejected: { label: 'Từ chối', badge: 'zst zst-rejected' },
};
