-- Fix company_id default and existing seeded rows in business_directory
-- to match config.defaultCompanyId ('11111111-1111-4111-8111-111111111111')
ALTER TABLE business_directory
  ALTER COLUMN company_id SET DEFAULT '11111111-1111-4111-8111-111111111111';

UPDATE business_directory
SET company_id = '11111111-1111-4111-8111-111111111111'
WHERE company_id = '11111111-1111-1111-1111-111111111111';
