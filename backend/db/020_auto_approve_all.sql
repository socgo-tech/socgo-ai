-- Migration 020: Chế độ tự động duyệt mọi yêu cầu phê duyệt (anh Hải yêu cầu 11/12/2026, SG-027)
ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS auto_approve_all BOOLEAN NOT NULL DEFAULT true;
