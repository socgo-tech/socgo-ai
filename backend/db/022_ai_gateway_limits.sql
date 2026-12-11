-- Migration 022 (SG-019): AI Gateway — hạn mức lượt chạy/ngày cho từng AI, ví dụ {"claude": 200, "codex": 100}
-- 0 hoặc không có khóa = không giới hạn.
ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS ai_gateway_limits JSONB NOT NULL DEFAULT '{}'::jsonb;
