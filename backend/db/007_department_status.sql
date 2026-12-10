-- =============================================================================
-- SocGO AI Official — Migration 007: Department Active/Inactive Toggle
-- Replaces hard deletion with soft ON/OFF status for departments.
-- =============================================================================

ALTER TABLE public.departments
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active'
  CHECK (status IN ('active', 'inactive'));
