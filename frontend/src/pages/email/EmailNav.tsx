import React from 'react';
import { NavLink } from 'react-router-dom';

export function EmailNav() {
  return (
    <div className="tabs" role="tablist" aria-label="Điều hướng Kênh Email">
      <NavLink to="/email" end className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
        Tổng quan
      </NavLink>
      <NavLink to="/email/accounts" className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
        Tài khoản Gmail
      </NavLink>
      <NavLink to="/email/campaigns" className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
        Chiến dịch Email
      </NavLink>
      <NavLink to="/email/inbox" className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
        Hộp thư & AI
      </NavLink>
      <NavLink to="/email/contacts" className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
        Danh bạ Email
      </NavLink>
    </div>
  );
}
