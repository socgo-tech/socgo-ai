-- Migration 029: hàng đợi đăng bài Facebook qua trình duyệt trên máy Giám đốc (nhóm, trang cá nhân)
CREATE TABLE IF NOT EXISTS public.social_browser_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  post_id UUID NOT NULL REFERENCES public.social_posts(id) ON DELETE CASCADE,
  account_id UUID REFERENCES public.social_accounts(id) ON DELETE SET NULL,
  target_id UUID REFERENCES public.social_targets(id) ON DELETE SET NULL,
  target_name TEXT NOT NULL DEFAULT '',
  target_url TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'queued', -- queued | running | done | failed | pending_review
  result_url TEXT NOT NULL DEFAULT '',
  screenshot_url TEXT NOT NULL DEFAULT '',
  error_msg TEXT NOT NULL DEFAULT '',
  attempts INT NOT NULL DEFAULT 0,
  claimed_by TEXT NOT NULL DEFAULT '',
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_social_browser_jobs_status ON public.social_browser_jobs(company_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_social_browser_jobs_post ON public.social_browser_jobs(post_id);
