-- Migration 031: bổ sung phạm vi 'full' (Tự duyệt toàn bộ - không hỏi duyệt lại lần nào nữa)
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
    AND pg_get_constraintdef(con.oid) ILIKE '%auto_approve_scope%';

  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.company_settings DROP CONSTRAINT %I;', c_name);
  END IF;
END $$;

ALTER TABLE public.company_settings
  ADD CONSTRAINT company_settings_auto_approve_scope_check
  CHECK (auto_approve_scope IN ('all', 'yellow_only', 'full'));
