-- 047: Kho tài sản dùng chung (Asset Library) + Chế độ khẩn cấp (Emergency Stop)

CREATE TABLE IF NOT EXISTS public.assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('video', 'anh', 'bai_viet', 'kich_ban', 'prompt')),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  file_path TEXT NOT NULL DEFAULT '',
  content_text TEXT NOT NULL DEFAULT '',
  duration_sec INT,
  size_bytes BIGINT,
  channel TEXT NOT NULL DEFAULT '',
  tags TEXT[] NOT NULL DEFAULT '{}',
  source_task_id UUID REFERENCES public.tasks(id) ON DELETE SET NULL,
  source_project_id UUID REFERENCES public.projects(id) ON DELETE SET NULL,
  created_by_agent TEXT NOT NULL DEFAULT '',
  tool_used TEXT NOT NULL DEFAULT '',
  approved BOOLEAN NOT NULL DEFAULT true,
  is_prompt_template BOOLEAN NOT NULL DEFAULT false,
  reuse_count INT NOT NULL DEFAULT 0,
  content_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_assets_company_hash
  ON public.assets(company_id, content_hash);

CREATE INDEX IF NOT EXISTS idx_assets_company_kind_created
  ON public.assets(company_id, kind, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_assets_tags_gin
  ON public.assets USING GIN(tags);

-- Chế độ khẩn cấp (Emergency Stop) trên company_settings
ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS emergency_stop BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS emergency_stopped_by TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS emergency_stopped_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS emergency_reason TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS emergency_paused_items JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS public.emergency_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('stop', 'resume')),
  actor TEXT NOT NULL DEFAULT 'Giám đốc',
  reason TEXT NOT NULL DEFAULT '',
  affected_items JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_emergency_logs_company_created
  ON public.emergency_logs(company_id, created_at DESC);
