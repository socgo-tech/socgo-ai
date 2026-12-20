-- SOCGO AI CEO 2.0 — Step 07.1/48 (F06 & F02):
-- Persistent, version-bound approval execution snapshots & browser job lease/reconciliation columns.

CREATE TABLE IF NOT EXISTS public.approval_execution_snapshots (
  approval_id UUID PRIMARY KEY REFERENCES public.approvals(id) ON DELETE CASCADE,
  company_id UUID NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('execution', 'plan', 'legacy')),
  entity_type TEXT NOT NULL DEFAULT '',
  entity_id TEXT NOT NULL DEFAULT '',
  version INT NOT NULL DEFAULT 1,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'changes_requested')),
  snapshot_json JSONB,
  digest TEXT NOT NULL DEFAULT '',
  previous_digest TEXT NOT NULL DEFAULT '',
  changed_fields JSONB NOT NULL DEFAULT '[]'::jsonb,
  approved_by_id TEXT NOT NULL DEFAULT '',
  approved_by_name TEXT NOT NULL DEFAULT '',
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_approval_exec_snap_lookup
  ON public.approval_execution_snapshots (company_id, entity_type, entity_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_approval_exec_snap_digest
  ON public.approval_execution_snapshots (company_id, digest)
  WHERE digest <> '';

-- Browser job state-machine persistence support (F02)
ALTER TABLE public.social_browser_jobs
  ADD COLUMN IF NOT EXISTS claimed_digest TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS authorized_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS lease_state TEXT NOT NULL DEFAULT '';
