import React from 'react';
import { NavLink } from 'react-router-dom';

export function SocialNav() {
  return (
    <div className="tabs" role="tablist" aria-label="Điều hướng Mạng xã hội">
      <NavLink to="/social" end className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
        Tổng quan
      </NavLink>
      <NavLink to="/social/facebook" className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
        Facebook
      </NavLink>
      <NavLink to="/social/tiktok" className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
        TikTok
      </NavLink>
      <NavLink to="/social/youtube" className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
        YouTube
      </NavLink>
      <NavLink to="/social/posts" className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
        Kho nội dung
      </NavLink>
      <NavLink to="/social/schedule" className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
        Lịch đăng
      </NavLink>
    </div>
  );
}
