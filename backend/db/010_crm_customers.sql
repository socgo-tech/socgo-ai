-- =============================================================================
-- SocGO AI Official — Quản lý Khách hàng & Hành trình Khách hàng (CRM 360°)
-- Mở rộng từ crm_tags & crm_pipeline_stages đã có ở 005_zalo.sql
-- =============================================================================

-- 1. Khách hàng / Ứng viên hợp nhất đa kênh (Zalo, Email, Facebook, TikTok, YouTube)
CREATE TABLE IF NOT EXISTS public.crm_customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  full_name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  company_name TEXT NOT NULL DEFAULT '',
  customer_type TEXT NOT NULL DEFAULT 'lead'
    CHECK (customer_type IN ('driver', 'passenger', 'partner', 'enterprise', 'lead')),
  source_channel TEXT NOT NULL DEFAULT 'manual'
    CHECK (source_channel IN ('zalo', 'email', 'facebook', 'tiktok', 'youtube', 'manual')),
  stage_number INTEGER NOT NULL DEFAULT 1,
  assigned_agent_id UUID REFERENCES public.agents(id) ON DELETE SET NULL,
  zalo_uid TEXT NOT NULL DEFAULT '',
  social_url TEXT NOT NULL DEFAULT '',
  estimated_value BIGINT NOT NULL DEFAULT 0,
  tags TEXT[] NOT NULL DEFAULT '{}',
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'won', 'lost')),
  last_contacted_at TIMESTAMPTZ,
  next_follow_up_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_crm_customers_company ON public.crm_customers(company_id, stage_number, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_crm_customers_phone ON public.crm_customers(company_id, phone);
CREATE INDEX IF NOT EXISTS idx_crm_customers_email ON public.crm_customers(company_id, email);

-- 2. Nhật ký Hành trình & Tương tác Khách hàng
CREATE TABLE IF NOT EXISTS public.crm_activities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES public.crm_customers(id) ON DELETE CASCADE,
  activity_type TEXT NOT NULL DEFAULT 'note'
    CHECK (activity_type IN ('stage_change', 'call', 'zalo', 'email', 'social', 'note', 'task')),
  channel TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  actor TEXT NOT NULL DEFAULT 'Giám đốc',
  from_stage INTEGER,
  to_stage INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_crm_activities_customer ON public.crm_activities(customer_id, created_at DESC);

-- 3. Seed 6 bước Hành trình Khách hàng mặc định (nếu công ty chưa có)
INSERT INTO public.crm_pipeline_stages (company_id, stage_number, name, short_name, color, sort_order)
SELECT c.id, v.stage_number, v.name, v.short_name, v.color, v.stage_number
FROM public.companies c
CROSS JOIN (
  VALUES
    (1, 'Tiếp cận mới', 'Mới', '#64748b'),
    (2, 'Đã liên hệ / Gửi thông tin', 'Đã liên hệ', '#0056e0'),
    (3, 'Đang quan tâm / Tư vấn', 'Tư vấn', '#7c3aed'),
    (4, 'Thẩm định / Hoàn tất hồ sơ', 'Hồ sơ', '#d97706'),
    (5, 'Chốt thành công', 'Thành công', '#16a34a'),
    (6, 'Chăm sóc lại / Tạm hoãn', 'Chăm sóc lại', '#dc2626')
) AS v(stage_number, name, short_name, color)
WHERE NOT EXISTS (
  SELECT 1 FROM public.crm_pipeline_stages s WHERE s.company_id = c.id
);

-- RLS & GRANT
DO $$
DECLARE
  tbl TEXT;
  tables TEXT[] := ARRAY['crm_customers', 'crm_activities'];
BEGIN
  FOREACH tbl IN ARRAY tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS "authenticated_all_%I" ON public.%I;', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY "authenticated_all_%I" ON public.%I FOR ALL TO authenticated USING (true) WITH CHECK (true);',
      tbl, tbl
    );
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated, service_role;', tbl);
  END LOOP;
END $$;

-- Realtime publication
DO $$
DECLARE
  tbl TEXT;
  rt_tables TEXT[] := ARRAY['crm_customers', 'crm_activities', 'crm_pipeline_stages'];
BEGIN
  FOREACH tbl IN ARRAY rt_tables LOOP
    BEGIN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I;', tbl);
    EXCEPTION WHEN duplicate_object THEN
      NULL;
    END;
  END LOOP;
END $$;
