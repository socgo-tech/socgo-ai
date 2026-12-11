-- Migration 032: Kết nối AI Gemini (content, thiết kế ảnh, video Veo) & AI Flow (làm video qua trình duyệt)
ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS gemini_api_key_enc TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS gemini_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS gemini_text_model TEXT NOT NULL DEFAULT 'gemini-2.5-flash',
  ADD COLUMN IF NOT EXISTS gemini_image_model TEXT NOT NULL DEFAULT 'gemini-2.5-flash-image',
  ADD COLUMN IF NOT EXISTS gemini_video_model TEXT NOT NULL DEFAULT 'veo-2.0-generate-001',
  ADD COLUMN IF NOT EXISTS flow_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS flow_url TEXT NOT NULL DEFAULT 'https://labs.google/fx/tools/flow',
  ADD COLUMN IF NOT EXISTS flow_mode TEXT NOT NULL DEFAULT 'auto',
  ADD COLUMN IF NOT EXISTS flow_last_seen_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS flow_worker_name TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS flow_need_login BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS flow_last_error TEXT NOT NULL DEFAULT '';

DO $$
DECLARE
  c_name TEXT;
BEGIN
  SELECT con.conname INTO c_name
  FROM pg_constraint con
  JOIN pg_class rel ON rel.oid = con.conrelid
  JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
  WHERE nsp.nspname = 'public'
    AND rel.relname = 'company_settings'
    AND con.contype = 'c'
    AND pg_get_constraintdef(con.oid) ILIKE '%flow_mode%';

  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.company_settings DROP CONSTRAINT %I;', c_name);
  END IF;
END $$;

ALTER TABLE public.company_settings
  ADD CONSTRAINT company_settings_flow_mode_check
  CHECK (flow_mode IN ('auto', 'browser', 'veo_fallback'));
