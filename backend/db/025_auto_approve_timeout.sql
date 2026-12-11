-- Migration 025: cấu hình thời gian chờ & phạm vi tự động phê duyệt khi Giám đốc không phản hồi
ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS auto_approve_delay_minutes INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS auto_approve_scope TEXT NOT NULL DEFAULT 'all'
    CHECK (auto_approve_scope IN ('all', 'yellow_only'));
