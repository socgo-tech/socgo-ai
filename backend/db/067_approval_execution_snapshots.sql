-- SOCGO AI CEO 2.0 — Step 07.1 & 07.2/48 (F02, F06, R02, R03, R06):
-- Persistent, immutable, version-bound approval execution snapshots, structured task output_mode,
-- and browser job lease/reconciliation columns.

CREATE TABLE IF NOT EXISTS public.approval_execution_snapshots (
  approval_id UUID PRIMARY KEY REFERENCES public.approvals(id) ON DELETE CASCADE,
  company_id UUID NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('execution', 'plan', 'legacy')),
  entity_type TEXT NOT NULL DEFAULT '',
  entity_id TEXT NOT NULL DEFAULT '',
  version INT NOT NULL DEFAULT 1,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'changes_requested', 'revoked')),
  snapshot_json JSONB,
  digest TEXT NOT NULL DEFAULT '',
  previous_digest TEXT NOT NULL DEFAULT '',
  changed_fields JSONB NOT NULL DEFAULT '[]'::jsonb,
  approved_by_id TEXT NOT NULL DEFAULT '',
  approved_by_name TEXT NOT NULL DEFAULT '',
  approved_at TIMESTAMPTZ,
  revoked_by_id TEXT NOT NULL DEFAULT '',
  revoked_by_name TEXT NOT NULL DEFAULT '',
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_approval_exec_snap_lookup
  ON public.approval_execution_snapshots (company_id, entity_type, entity_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_approval_exec_snap_digest
  ON public.approval_execution_snapshots (company_id, digest)
  WHERE digest <> '';

-- Structured task output_mode support (R03 / D01)
ALTER TABLE public.tasks
  ADD COLUMN IF NOT EXISTS output_mode TEXT NOT NULL DEFAULT '';

-- Immutable task-bound execution manifest (D01): deleting a post/target after approval CANNOT shrink required targets!
CREATE TABLE IF NOT EXISTS public.task_execution_manifests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL,
  task_id UUID NOT NULL,
  approval_id UUID NOT NULL REFERENCES public.approvals(id) ON DELETE CASCADE,
  output_mode TEXT NOT NULL DEFAULT 'publish_real',
  task_output_hash TEXT NOT NULL DEFAULT '',
  manifest_json JSONB NOT NULL,
  manifest_digest TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (company_id, task_id, approval_id)
);

CREATE INDEX IF NOT EXISTS idx_task_exec_manifest_lookup
  ON public.task_execution_manifests (company_id, task_id, created_at DESC);

-- Immutable publish & schedule execution proof columns on social_posts (C01 / B07.4a)
ALTER TABLE public.social_posts
  ADD COLUMN IF NOT EXISTS published_digest TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS published_approval_id UUID,
  ADD COLUMN IF NOT EXISTS published_attempt INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS published_account_id UUID,
  ADD COLUMN IF NOT EXISTS published_target_id TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS scheduled_digest TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS scheduled_approval_id UUID,
  ADD COLUMN IF NOT EXISTS scheduled_account_id UUID,
  ADD COLUMN IF NOT EXISTS scheduled_target_id TEXT NOT NULL DEFAULT '';

-- Browser job state-machine & immutable proof persistence support (F02 / R06 / C01)
ALTER TABLE public.social_browser_jobs
  ADD COLUMN IF NOT EXISTS claimed_digest TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS authorized_digest TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS approval_id UUID,
  ADD COLUMN IF NOT EXISTS authorized_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS lease_state TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ;
