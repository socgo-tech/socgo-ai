-- ============================================================================
-- 043_openai_gateway_settings.sql
-- Add encrypted OpenAI (Codex / ChatGPT) API configuration to company_settings
-- ============================================================================

ALTER TABLE company_settings
  ADD COLUMN IF NOT EXISTS openai_api_key_enc TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS openai_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS openai_model TEXT NOT NULL DEFAULT 'gpt-4o-mini',
  ADD COLUMN IF NOT EXISTS openai_base_url TEXT NOT NULL DEFAULT 'https://api.openai.com/v1';
