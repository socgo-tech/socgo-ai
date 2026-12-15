-- =============================================================================
-- SocGO AI Official — Migration 065: Facebook Marketing Manager V1.0
-- - Mở rộng social_accounts (connection_status, Meta App ID, Graph API version,
--   token/data_access metadata, verification_flags, auto_publish_enabled=false,
--   require_approval=true, daily_post_limit default 3, timezone Asia/Ho_Chi_Minh)
-- - Mở rộng social_posts (approved, cancelled, unknown_result, job lock,
--   idempotency_key, content_version, edit_history, fbtrace_id, sync dedup)
-- - Tạo bảng social_publish_attempts, social_audit_logs, social_brand_profiles
-- - Nạp nhân sự AI chuyên trách: SOCGO AI Facebook Marketing Manager
-- =============================================================================

-- 1. Mở rộng social_accounts (bảo toàn 100% dữ liệu kênh cũ)
ALTER TABLE public.social_accounts
  ADD COLUMN IF NOT EXISTS connection_status TEXT NOT NULL DEFAULT 'DISCONNECTED',
  ADD COLUMN IF NOT EXISTS meta_app_id TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS graph_api_version TEXT NOT NULL DEFAULT 'v27.0',
  ADD COLUMN IF NOT EXISTS timezone TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  ADD COLUMN IF NOT EXISTS auto_publish_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS require_approval BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS granted_scopes TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS token_type TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS token_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS data_access_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_synced_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_error_code TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS last_error_subcode TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS last_error_message TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS last_fbtrace_id TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS verification_flags JSONB NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'social_accounts_connection_status_check'
  ) THEN
    ALTER TABLE public.social_accounts
      ADD CONSTRAINT social_accounts_connection_status_check CHECK (
        connection_status IN (
          'DISCONNECTED',
          'CONNECTED',
          'TOKEN_INVALID',
          'TOKEN_EXPIRED',
          'PERMISSION_MISSING',
          'RATE_LIMITED',
          'CONNECTION_ERROR',
          'PAUSED'
        )
      );
  END IF;
END $$;

-- Đồng bộ trạng thái kết nối an toàn cho các kênh cũ (kênh chỉ có URL chưa có Token -> DISCONNECTED)
UPDATE public.social_accounts
   SET connection_status = CASE
         WHEN connection_mode = 'api_token' AND encrypted_credentials IS NOT NULL AND status = 'active' THEN 'CONNECTED'
         WHEN connection_mode = 'api_token' AND encrypted_credentials IS NOT NULL AND status = 'needs_auth' THEN 'TOKEN_INVALID'
         WHEN enabled = false THEN 'PAUSED'
         ELSE 'DISCONNECTED'
       END
 WHERE connection_status = 'DISCONNECTED'
   AND connection_mode = 'api_token'
   AND encrypted_credentials IS NOT NULL;

-- 2. Mở rộng social_posts (luồng trạng thái đầy đủ, job locking, idempotency, version)
DO $$
DECLARE
  c_name TEXT;
BEGIN
  SELECT con.conname INTO c_name
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
   WHERE nsp.nspname = 'public'
     AND rel.relname = 'social_posts'
     AND con.contype = 'c'
     AND pg_get_constraintdef(con.oid) ILIKE '%status%';

  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.social_posts DROP CONSTRAINT %I;', c_name);
  END IF;
END $$;

ALTER TABLE public.social_posts
  ADD CONSTRAINT social_posts_status_check CHECK (
    status IN (
      'draft',
      'pending_approval',
      'approved',
      'scheduled',
      'publishing',
      'published',
      'failed',
      'rejected',
      'cancelled',
      'unknown_result'
    )
  );

ALTER TABLE public.social_posts
  ADD COLUMN IF NOT EXISTS content_version INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS approved_by TEXT,
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS permalink_url TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS visibility_verified BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS publish_lock_token TEXT,
  ADD COLUMN IF NOT EXISTS publish_locked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS attempt_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_error_code TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS last_error_subcode TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS last_fbtrace_id TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS is_synced_from_facebook BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS edit_history JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Chống trùng khi đồng bộ bài viết từ Facebook & chống trùng job đăng
CREATE UNIQUE INDEX IF NOT EXISTS idx_social_posts_fb_external_unique
  ON public.social_posts (company_id, account_id, external_id)
  WHERE platform = 'facebook' AND external_id IS NOT NULL AND external_id <> '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_social_posts_idempotency_unique
  ON public.social_posts (company_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND idempotency_key <> '';

-- 3. Nhật ký các lần thử đăng bài (Publishing Attempts — không lưu token)
CREATE TABLE IF NOT EXISTS public.social_publish_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  post_id UUID NOT NULL REFERENCES public.social_posts(id) ON DELETE CASCADE,
  account_id UUID REFERENCES public.social_accounts(id) ON DELETE SET NULL,
  attempt_no INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL CHECK (status IN ('started', 'published', 'failed', 'rate_limited', 'unknown_result')),
  request_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  response_post_id TEXT NOT NULL DEFAULT '',
  permalink_url TEXT NOT NULL DEFAULT '',
  error_code TEXT NOT NULL DEFAULT '',
  error_subcode TEXT NOT NULL DEFAULT '',
  error_message TEXT NOT NULL DEFAULT '',
  fbtrace_id TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_social_publish_attempts_post
  ON public.social_publish_attempts (post_id, created_at DESC);

-- 4. Nhật ký kiểm toán bảo mật (Audit Logs — tuyệt đối không lưu token thô)
CREATE TABLE IF NOT EXISTS public.social_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL DEFAULT '',
  actor_name TEXT NOT NULL DEFAULT '',
  actor_role TEXT NOT NULL DEFAULT 'director',
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_social_audit_logs_company
  ON public.social_audit_logs (company_id, created_at DESC);

-- 5. Hồ sơ thương hiệu chỉnh sửa được (Brand Profile SOCGO)
CREATE TABLE IF NOT EXISTS public.social_brand_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  brand_name TEXT NOT NULL DEFAULT 'SOCGO',
  slogan TEXT NOT NULL DEFAULT 'Hẹn giờ đi – Chọn giá tốt',
  primary_colors TEXT[] NOT NULL DEFAULT ARRAY['Xanh dương (#0056E0)', 'Cam (#F9A10B)', 'Trắng (#FFFFFF)'],
  industry TEXT NOT NULL DEFAULT 'Nền tảng kết nối đặt xe và tài xế',
  customer_website TEXT NOT NULL DEFAULT 'https://socgo.socdo.vn/',
  driver_website TEXT NOT NULL DEFAULT 'https://igo.socdo.vn/',
  fanpage_url TEXT NOT NULL DEFAULT 'https://www.facebook.com/socgo.official/',
  primary_language TEXT NOT NULL DEFAULT 'Tiếng Việt',
  tone_of_voice TEXT NOT NULL DEFAULT 'Hiện đại, chuyên nghiệp, thân thiện, dễ hiểu',
  content_pillars TEXT[] NOT NULL DEFAULT ARRAY[
    'Giới thiệu thương hiệu',
    'Hướng dẫn đặt xe',
    'Tuyển dụng tài xế',
    'Tuyển đối tác vận tải',
    'Giới thiệu ứng dụng',
    'Truyền thông tuyến đường',
    'Chương trình ưu đãi đã được xác nhận',
    'Chăm sóc khách hàng',
    'Truyền thông ngày lễ',
    'Câu chuyện tài xế và khách hàng có nguồn xác thực',
    'An toàn giao thông',
    'Nội dung video và Reels'
  ],
  hard_rules TEXT NOT NULL DEFAULT 'Không tự bịa giá cước, chương trình khuyến mãi, chính sách, số liệu kinh doanh hoặc cam kết dịch vụ. Chỉ dùng logo và tài nguyên thương hiệu đã được phê duyệt.',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id)
);

INSERT INTO public.social_brand_profiles (company_id)
VALUES ('11111111-1111-4111-8111-111111111111')
ON CONFLICT (company_id) DO NOTHING;

-- 6. Bổ sung nhân sự AI chuyên trách: SOCGO AI Facebook Marketing Manager (thuộc Phòng Marketing)
INSERT INTO public.agents (
  id, company_id, department_id, name, role, skills, tools, status, manager_agent_id, created_by
)
SELECT
  '33333333-3333-4333-8333-000000000018'::uuid,
  '11111111-1111-4111-8111-111111111111'::uuid,
  d.id,
  'SOCGO AI Facebook Marketing Manager',
  'Quản trị Fanpage Facebook SOCGO: lập kế hoạch nội dung ngày/tuần/tháng theo Brand Profile SOCGO, điều phối AI Content & AI Designer, đề xuất lịch đăng Asia/Ho_Chi_Minh và tổng hợp báo cáo dữ liệu thật (không tự duyệt, không tự đăng).',
  ARRAY[
    'Lập kế hoạch nội dung Facebook theo 12 nhóm chủ đề SOCGO',
    'Soạn thảo bài viết Fanpage bám Brand Profile SOCGO',
    'Điều phối AI Content, AI Designer và AI Video',
    'Đề xuất lịch đăng tối ưu múi giờ Asia/Ho_Chi_Minh',
    'Phân tích dữ liệu thật và tổng hợp báo cáo tuần/tháng',
    'Tuân thủ kiểm duyệt mức đỏ và phòng chống prompt injection'
  ],
  ARRAY['social_facebook', 'social_brand_profile', 'content_library', 'approval_gate'],
  'active',
  '33333333-3333-4333-8333-000000000008'::uuid,
  'director'
FROM public.departments d
WHERE d.company_id = '11111111-1111-4111-8111-111111111111'::uuid
  AND d.code = 'marketing'
ON CONFLICT (id) DO UPDATE
  SET name = EXCLUDED.name,
      role = EXCLUDED.role,
      skills = EXCLUDED.skills,
      tools = EXCLUDED.tools,
      status = 'active';
