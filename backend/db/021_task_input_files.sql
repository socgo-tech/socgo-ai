-- Migration 021 (SG-023): tệp đầu vào của phiếu (ảnh/tệp Giám đốc đính kèm khi giao việc cho CEO)
-- Mỗi phần tử là ref "<companyId>/<ts>-<tên>" trong thư mục uploads.
ALTER TABLE public.tasks
  ADD COLUMN IF NOT EXISTS input_files JSONB NOT NULL DEFAULT '[]'::jsonb;
