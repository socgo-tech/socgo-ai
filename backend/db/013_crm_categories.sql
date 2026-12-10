-- ============================================================
-- SocGO AI — CRM Customer Categories (Import Batch / Danh mục dữ liệu)
-- ============================================================

ALTER TABLE public.crm_customers
  ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_crm_customers_category
  ON public.crm_customers(company_id, category);
