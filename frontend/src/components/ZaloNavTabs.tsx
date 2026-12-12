import React from 'react';
import { NavLink } from 'react-router-dom';

export function ZaloNavTabs() {
  return (
    <div className="tabs" role="tablist" aria-label="Điều hướng Kênh Zalo">
      <NavLink to="/zalo" end className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
        Tổng quan
      </NavLink>
      <NavLink to="/zalo/accounts" className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
        Tài khoản Zalo
      </NavLink>
      <NavLink to="/zalo/campaigns" className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
        Chiến dịch
      </NavLink>
      <NavLink to="/zalo/inbox" className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
        Hộp thư hợp nhất
      </NavLink>
      <NavLink to="/zalo/groups" className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
        Nhóm & Danh bạ
      </NavLink>
    </div>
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
