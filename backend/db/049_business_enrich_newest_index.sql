-- 049: Tối ưu truy vấn quét bổ sung Website từ dữ liệu mới thêm gần nhất trước (created_at DESC)

CREATE INDEX IF NOT EXISTS idx_biz_pending_newest
  ON public.business_directory (company_id, created_at DESC, id DESC)
  WHERE COALESCE(TRIM(website), '') <> '' AND COALESCE(enrich_status, 'pending') = 'pending';
