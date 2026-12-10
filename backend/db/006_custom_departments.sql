-- =============================================================================
-- SocGO AI Official — Migration 006: Custom Departments Support
-- Allows Director to create additional departments beyond tech/marketing/sales.
-- =============================================================================

ALTER TABLE public.departments
  DROP CONSTRAINT IF EXISTS departments_code_check;

ALTER TABLE public.departments
  ADD CONSTRAINT departments_code_check
  CHECK (code ~ '^[a-z0-9][a-z0-9_-]{1,39}$');

ALTER TABLE public.departments
  ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS color TEXT NOT NULL DEFAULT '';

ALTER TABLE public.skills
  DROP CONSTRAINT IF EXISTS skills_department_code_check;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.departments TO authenticated, service_role;
