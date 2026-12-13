-- ============================================================================
-- 052_load_capacity_and_priority.sql
-- 1) Hàng đợi ưu tiên: phiếu gấp / hạn gần (due_date ASC NULLS LAST) chạy trước
-- 2) Giới hạn số việc chạy song song cho từng AI (ai_concurrency_limits)
-- ============================================================================

ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS ai_concurrency_limits JSONB NOT NULL
    DEFAULT '{"claude":4,"codex":4,"gemini":4,"happywan":2,"flow":1,"antigravity":1}'::jsonb;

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
      FROM public.projects p
      WHERE p.id = t.project_id AND p.status = 'paused'
    )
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
  ORDER BY
    (CASE
      WHEN t.title ~* '(gấp|khẩn|urgent|ưu tiên)' THEN 0
      WHEN t.due_date IS NOT NULL AND t.due_date <= (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date THEN 1
      ELSE 2
    END) ASC,
    t.due_date ASC NULLS LAST,
    t.created_at ASC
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

CREATE OR REPLACE FUNCTION public.claim_next_task_by_status(p_company_id UUID, p_worker_id UUID, p_status TEXT)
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
    AND t.status = p_status
    AND NOT EXISTS (
      SELECT 1
      FROM public.projects p
      WHERE p.id = t.project_id AND p.status = 'paused'
    )
    AND NOT EXISTS (
      SELECT 1
      FROM unnest(t.depends_on) AS dep_id
      LEFT JOIN public.tasks dep ON dep.id = dep_id
      WHERE dep.id IS NULL OR dep.status <> 'COMPLETED'
    )
  ORDER BY
    (CASE
      WHEN t.title ~* '(gấp|khẩn|urgent|ưu tiên)' THEN 0
      WHEN t.due_date IS NOT NULL AND t.due_date <= (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date THEN 1
      ELSE 2
    END) ASC,
    t.due_date ASC NULLS LAST,
    t.created_at ASC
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
  WHERE id = v_task_id AND status = p_status
  RETURNING *;
END;
$$;
