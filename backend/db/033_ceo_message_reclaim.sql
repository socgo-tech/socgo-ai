-- Migration 033: AI CEO không "nuốt" tin nhắn của Giám đốc nữa.
-- Trước đây Worker đánh dấu tin nhắn 'read' ngay khi nhận; nếu Worker bị khởi động lại (mỗi lần deploy)
-- hoặc AI hết hạn mức giữa chừng thì tin nhắn bị mất, CEO im lặng.
-- Nay: ghi thời điểm nhận + số lần thử; tin nhắn 'read' quá 20 phút mà chưa xong sẽ được nhận lại (tối đa 3 lần).
ALTER TABLE public.ceo_messages
  ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS claim_attempts INTEGER NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION public.claim_next_ceo_message(p_company_id UUID)
RETURNS SETOF public.ceo_messages
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_auto_ceo BOOLEAN;
  v_worker_enabled BOOLEAN;
  v_msg_id UUID;
BEGIN
  SELECT auto_ceo, worker_enabled INTO v_auto_ceo, v_worker_enabled
  FROM public.company_settings
  WHERE company_id = p_company_id
  LIMIT 1;

  IF COALESCE(v_auto_ceo, true) = false OR COALESCE(v_worker_enabled, true) = false THEN
    RETURN;
  END IF;

  SELECT m.id INTO v_msg_id
  FROM public.ceo_messages m
  WHERE m.company_id = p_company_id
    AND m.sender = 'director'
    AND (
      m.status = 'new'
      OR (
        m.status = 'read'
        AND m.claimed_at IS NOT NULL
        AND m.claimed_at < now() - interval '20 minutes'
        AND m.claim_attempts < 3
      )
    )
  ORDER BY m.created_at ASC
  FOR UPDATE SKIP LOCKED
  LIMIT 1;

  IF v_msg_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  UPDATE public.ceo_messages
  SET status = 'read', claimed_at = now(), claim_attempts = claim_attempts + 1
  WHERE id = v_msg_id
  RETURNING *;
END;
$$;

-- Một lần: đưa lại vào hàng chờ các tin nhắn Giám đốc trong 24 giờ qua bị mất (đã 'read' nhưng CEO chưa trả lời sau đó)
UPDATE public.ceo_messages m
SET status = 'new', claim_attempts = 0, claimed_at = NULL
WHERE m.sender = 'director'
  AND m.status = 'read'
  AND m.created_at > now() - interval '24 hours'
  AND NOT EXISTS (
    SELECT 1 FROM public.ceo_messages r
    WHERE r.company_id = m.company_id
      AND r.sender = 'ceo'
      AND r.created_at > m.created_at
      AND r.content NOT LIKE '%[Giám sát CEO]%'
  );

-- Một lần: phiếu bị chặn chỉ vì AI hết hạn mức (vd SG-038) -> đưa lại hàng chờ
WITH last_run AS (
  SELECT DISTINCT ON (r.task_id) r.task_id, r.error, r.output
  FROM public.task_runs r
  ORDER BY r.task_id, r.started_at DESC
)
UPDATE public.tasks t
SET status = 'QUEUED', updated_at = now()
FROM last_run lr
WHERE lr.task_id = t.id
  AND t.status IN ('BLOCKED', 'FAILED')
  AND lr.error ~* '(usage limit|limit reached|hit your (usage )?limit|weekly limit|5-hour limit|session limit|out of extra usage|hạn mức)';
