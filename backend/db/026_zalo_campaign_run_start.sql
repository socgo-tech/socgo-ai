-- Migration 026: mốc bắt đầu lượt chạy hiện tại của chiến dịch Zalo (dùng khi "Chạy lại từ đầu")
ALTER TABLE public.zalo_campaigns
  ADD COLUMN IF NOT EXISTS run_started_at TIMESTAMPTZ;
