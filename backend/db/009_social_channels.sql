-- =============================================================================
-- SocGO AI Official — Quản lý đa kênh Mạng xã hội: Facebook, TikTok, YouTube
-- Lưu trữ tài khoản/kênh, nhóm/playlist đích, kho bài đăng & lịch xuất bản
-- =============================================================================

-- 1. Tài khoản / Kênh Mạng xã hội (Facebook, TikTok, YouTube)
CREATE TABLE IF NOT EXISTS public.social_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (platform IN ('facebook', 'tiktok', 'youtube')),
  account_type TEXT NOT NULL DEFAULT 'page'
    CHECK (account_type IN ('page', 'profile', 'group', 'channel')),
  name TEXT NOT NULL,
  handle TEXT NOT NULL DEFAULT '',
  profile_url TEXT NOT NULL DEFAULT '',
  platform_account_id TEXT NOT NULL DEFAULT '',
  avatar TEXT,
  followers_count INTEGER NOT NULL DEFAULT 0,
  connection_mode TEXT NOT NULL DEFAULT 'browser_ready'
    CHECK (connection_mode IN ('api_token', 'browser_ready', 'manual')),
  encrypted_credentials TEXT,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'disconnected', 'restricted', 'needs_auth')),
  enabled BOOLEAN NOT NULL DEFAULT true,
  daily_post_limit INTEGER NOT NULL DEFAULT 5 CHECK (daily_post_limit BETWEEN 1 AND 100),
  posted_today INTEGER NOT NULL DEFAULT 0,
  last_posted_date DATE,
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_social_accounts_company ON public.social_accounts(company_id, platform);

-- 2. Nhóm Facebook / Playlist YouTube / Bộ Hashtag mục tiêu
CREATE TABLE IF NOT EXISTS public.social_targets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  account_id UUID REFERENCES public.social_accounts(id) ON DELETE SET NULL,
  platform TEXT NOT NULL CHECK (platform IN ('facebook', 'tiktok', 'youtube')),
  target_type TEXT NOT NULL DEFAULT 'group'
    CHECK (target_type IN ('group', 'playlist', 'hashtag_set')),
  name TEXT NOT NULL,
  external_id TEXT NOT NULL DEFAULT '',
  target_url TEXT NOT NULL DEFAULT '',
  members_count INTEGER NOT NULL DEFAULT 0,
  post_permission TEXT NOT NULL DEFAULT 'confirm'
    CHECK (post_permission IN ('allowed', 'confirm', 'readonly')),
  notes TEXT NOT NULL DEFAULT '',
  last_posted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_social_targets_company ON public.social_targets(company_id, platform);

-- 3. Bài đăng & Lịch xuất bản đa kênh
CREATE TABLE IF NOT EXISTS public.social_posts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('facebook', 'tiktok', 'youtube')),
  account_id UUID REFERENCES public.social_accounts(id) ON DELETE SET NULL,
  target_ids UUID[] NOT NULL DEFAULT '{}',
  content_type TEXT NOT NULL DEFAULT 'post'
    CHECK (content_type IN ('post', 'reel', 'short', 'video', 'carousel')),
  title TEXT NOT NULL,
  caption TEXT NOT NULL DEFAULT '',
  hashtags TEXT[] NOT NULL DEFAULT '{}',
  media_urls TEXT[] NOT NULL DEFAULT '{}',
  privacy TEXT NOT NULL DEFAULT 'public' CHECK (privacy IN ('public', 'unlisted', 'private')),
  scheduled_at TIMESTAMPTZ,
  published_at TIMESTAMPTZ,
  published_url TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (
      status IN (
        'draft',
        'pending_approval',
        'scheduled',
        'publishing',
        'published',
        'failed',
        'rejected'
      )
    ),
  approval_id UUID REFERENCES public.approvals(id) ON DELETE SET NULL,
  source_task_id UUID REFERENCES public.tasks(id) ON DELETE SET NULL,
  views_count INTEGER NOT NULL DEFAULT 0,
  likes_count INTEGER NOT NULL DEFAULT 0,
  comments_count INTEGER NOT NULL DEFAULT 0,
  shares_count INTEGER NOT NULL DEFAULT 0,
  error_msg TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT 'director',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_social_posts_company ON public.social_posts(company_id, platform, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_social_posts_approval ON public.social_posts(approval_id);

-- RLS & GRANT
DO $$
DECLARE
  tbl TEXT;
  tables TEXT[] := ARRAY['social_accounts', 'social_targets', 'social_posts'];
BEGIN
  FOREACH tbl IN ARRAY tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS "authenticated_all_%I" ON public.%I;', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY "authenticated_all_%I" ON public.%I FOR ALL TO authenticated USING (true) WITH CHECK (true);',
      tbl, tbl
    );
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated, service_role;', tbl);
  END LOOP;
END $$;

-- Realtime publication
DO $$
DECLARE
  tbl TEXT;
  rt_tables TEXT[] := ARRAY['social_accounts', 'social_targets', 'social_posts'];
BEGIN
  FOREACH tbl IN ARRAY rt_tables LOOP
    BEGIN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I;', tbl);
    EXCEPTION WHEN duplicate_object THEN
      NULL;
    END;
  END LOOP;
END $$;
