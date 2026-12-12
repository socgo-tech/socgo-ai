-- ============================================================================
-- 042_business_directory_scale.sql
-- Indexes & pg_trgm support for 1.37M+ rows in business_directory
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS idx_biz_dir_company_created
  ON business_directory (company_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_biz_dir_company_province
  ON business_directory (company_id, province)
  WHERE province <> '';

CREATE INDEX IF NOT EXISTS idx_biz_dir_has_website
  ON business_directory (company_id)
  WHERE website <> '';

CREATE INDEX IF NOT EXISTS idx_biz_dir_has_phone
  ON business_directory (company_id)
  WHERE phone <> '';

CREATE INDEX IF NOT EXISTS idx_biz_dir_has_email
  ON business_directory (company_id)
  WHERE email <> '';

CREATE INDEX IF NOT EXISTS idx_biz_dir_name_trgm
  ON business_directory USING GIN (business_name gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_biz_dir_phone_trgm
  ON business_directory USING GIN (phone gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_biz_dir_addr_trgm
  ON business_directory USING GIN (address gin_trgm_ops);
