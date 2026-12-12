-- 035_zalo_join_group.sql
-- Mở rộng loại chiến dịch Zalo hỗ trợ 'join_group' (Tham gia nhóm Zalo qua liên kết).

DO $$
DECLARE
  v_conname TEXT;
BEGIN
  SELECT conname
    INTO v_conname
    FROM pg_constraint
   WHERE conrelid = 'public.zalo_campaigns'::regclass
     AND contype = 'c'
     AND pg_get_constraintdef(oid) ILIKE '%task_type%'
   LIMIT 1;

  IF v_conname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.zalo_campaigns DROP CONSTRAINT %I', v_conname);
  END IF;
END $$;

ALTER TABLE public.zalo_campaigns
  ADD CONSTRAINT zalo_campaigns_task_type_check
  CHECK (task_type IN ('friend', 'message', 'group', 'post', 'join_group'));
