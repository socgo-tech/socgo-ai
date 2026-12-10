-- =============================================================================
-- SocGO AI Official — Migration 002: Row Level Security (RLS) & Role Grants
-- Chỉ người dùng đã đăng nhập (authenticated) mới được đọc/ghi dữ liệu.
-- =============================================================================

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO authenticated, service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO authenticated, service_role;

ALTER TABLE public.companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.task_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ceo_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.knowledge ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.skills ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;

-- Helper macro via DO block to create authenticated-only policies cleanly
DO $$
DECLARE
  tbl TEXT;
  tables TEXT[] := ARRAY[
    'companies',
    'departments',
    'agents',
    'projects',
    'tasks',
    'task_logs',
    'approvals',
    'ceo_messages',
    'knowledge',
    'skills',
    'company_settings'
  ];
BEGIN
  FOREACH tbl IN ARRAY tables LOOP
    EXECUTE format('DROP POLICY IF EXISTS "authenticated_read_%s" ON public.%I;', tbl, tbl);
    EXECUTE format('DROP POLICY IF EXISTS "authenticated_write_%s" ON public.%I;', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY "authenticated_read_%s" ON public.%I FOR SELECT TO authenticated USING (true);',
      tbl, tbl
    );
    EXECUTE format(
      'CREATE POLICY "authenticated_write_%s" ON public.%I FOR ALL TO authenticated USING (true) WITH CHECK (true);',
      tbl, tbl
    );
  END LOOP;
END $$;

-- Storage policies for socgo-files bucket (authenticated users only)
DROP POLICY IF EXISTS "authenticated_read_socgo_files" ON storage.objects;
CREATE POLICY "authenticated_read_socgo_files"
  ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'socgo-files');

DROP POLICY IF EXISTS "authenticated_upload_socgo_files" ON storage.objects;
CREATE POLICY "authenticated_upload_socgo_files"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'socgo-files');

DROP POLICY IF EXISTS "authenticated_delete_socgo_files" ON storage.objects;
CREATE POLICY "authenticated_delete_socgo_files"
  ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'socgo-files');
