-- =============================================================================
-- SocGO AI Official — Migration 005: Parallel Worker Concurrency & Metrics
-- =============================================================================

ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS max_concurrency INTEGER NOT NULL DEFAULT 3;

ALTER TABLE public.workers
  ADD COLUMN IF NOT EXISTS current_task_ids UUID[] NOT NULL DEFAULT '{}';

-- Update atomic claim_next_task to track multiple concurrent task IDs per worker
CREATE OR REPLACE FUNCTION public.claim_next_task(p_company_id UUID, p_worker_id UUID)
RETURNS SETOF public.tasks
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_worker_enabled BOOLEAN;
  v_task_id UUID;
BEGIN
  SELECT worker_enabled INTO v_worker_enabled
  FROM public.company_settings
  WHERE company_id = p_company_id
  LIMIT 1;

  IF COALESCE(v_worker_enabled, true) = false THEN
    RETURN;
  END IF;

  SELECT t.id INTO v_task_id
  FROM public.tasks t
  WHERE t.company_id = p_company_id
    AND t.status = 'QUEUED'
    AND NOT EXISTS (
      SELECT 1
      FROM unnest(t.depends_on) AS dep_id
      LEFT JOIN public.tasks dep ON dep.id = dep_id
      WHERE dep.id IS NULL OR dep.status <> 'COMPLETED'
    )
    AND (
      t.autonomy <> 'red'
      OR EXISTS (
        SELECT 1
        FROM public.approvals a
        WHERE a.task_id = t.id AND a.status = 'approved'
      )
    )
  ORDER BY t.created_at ASC
  FOR UPDATE SKIP LOCKED
  LIMIT 1;

  IF v_task_id IS NULL THEN
    RETURN;
  END IF;

  UPDATE public.workers
  SET current_task_id = v_task_id,
      current_task_ids = CASE
        WHEN v_task_id = ANY(COALESCE(current_task_ids, '{}')) THEN COALESCE(current_task_ids, '{}')
        ELSE array_append(COALESCE(current_task_ids, '{}'), v_task_id)
      END,
      last_seen_at = now(),
      status = 'online'
  WHERE id = p_worker_id;

  RETURN QUERY
  UPDATE public.tasks
  SET status = 'IN_PROGRESS', updated_at = now()
  WHERE id = v_task_id AND status = 'QUEUED'
  RETURNING *;
END;
$$;

GRANT EXECUTE ON FUNCTION public.claim_next_task(UUID, UUID) TO authenticated, service_role;
