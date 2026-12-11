-- Thông tin bổ sung khách hàng CRM (điền từ Hộp thư Zalo hoặc trang CRM)
ALTER TABLE public.crm_customers ADD COLUMN IF NOT EXISTS address TEXT NOT NULL DEFAULT '';
ALTER TABLE public.crm_customers ADD COLUMN IF NOT EXISTS industry TEXT NOT NULL DEFAULT '';
