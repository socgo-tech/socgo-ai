-- ============================================================================
-- 050_happywan_gateway_settings.sql
-- Add encrypted HappyWan AI (Alibaba Video 45s) API configuration to company_settings
-- ============================================================================

ALTER TABLE company_settings
  ADD COLUMN IF NOT EXISTS happywan_api_key_enc TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS happywan_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS happywan_model TEXT NOT NULL DEFAULT 'happywan-prime',
  ADD COLUMN IF NOT EXISTS happywan_base_url TEXT NOT NULL DEFAULT 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1';
