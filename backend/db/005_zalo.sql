-- =============================================================================
-- SocGO AI Official — Giai đoạn 3: Kênh Zalo đa tài khoản
-- Chuyển đổi từ Zalo/database/zalo_complete_schema.sql sang PostgreSQL (Supabase)
-- Thay shop_id / agency_id bằng company_id, bật RLS & GRANT cho authenticated, service_role
-- =============================================================================

-- Bổ sung cờ tạm dừng toàn bộ Kênh Zalo vào company_settings
ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS zalo_global_paused BOOLEAN NOT NULL DEFAULT false;

-- 1. Tài khoản Zalo kết nối (đa tài khoản, session_data mã hóa AES-256-GCM)
CREATE TABLE IF NOT EXISTS public.zalo_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT 'Tài khoản Zalo mới',
  phone TEXT NOT NULL DEFAULT '',
  avatar TEXT,
  status TEXT NOT NULL DEFAULT 'disconnected'
    CHECK (status IN ('active', 'disconnected', 'restricted', 'QR_WAITING', 'EXPIRED')),
  enabled BOOLEAN NOT NULL DEFAULT true,
  is_default BOOLEAN NOT NULL DEFAULT false,
  account_group TEXT NOT NULL DEFAULT 'Tuyển dụng',
  health_score INTEGER NOT NULL DEFAULT 95 CHECK (health_score BETWEEN 0 AND 100),
  daily_friend_limit INTEGER NOT NULL DEFAULT 20 CHECK (daily_friend_limit BETWEEN 0 AND 200),
  daily_stranger_limit INTEGER NOT NULL DEFAULT 30 CHECK (daily_stranger_limit BETWEEN 0 AND 200),
  daily_group_post_limit INTEGER NOT NULL DEFAULT 10 CHECK (daily_group_post_limit BETWEEN 0 AND 100),
  sent_today INTEGER NOT NULL DEFAULT 0,
  friends_sent_today INTEGER NOT NULL DEFAULT 0,
  posts_sent_today INTEGER NOT NULL DEFAULT 0,
  last_sent_date DATE,
  groups_count INTEGER NOT NULL DEFAULT 0,
  friends_count INTEGER NOT NULL DEFAULT 0,
  zalo_id TEXT,
  qr_code_data TEXT,
  qr_expires_at TIMESTAMPTZ,
  session_data TEXT,
  restricted_reason TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_zalo_accounts_company ON public.zalo_accounts(company_id, status);
CREATE INDEX IF NOT EXISTS idx_zalo_accounts_zalo_id ON public.zalo_accounts(zalo_id);

-- 2. Hội thoại Zalo hợp nhất (1-1 & Nhóm)
CREATE TABLE IF NOT EXISTS public.zalo_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES public.zalo_accounts(id) ON DELETE CASCADE,
  campaign_id UUID,
  peer_id TEXT NOT NULL,
  peer_name TEXT NOT NULL DEFAULT 'Khách hàng Zalo',
  peer_avatar TEXT,
  peer_phone TEXT,
  conversation_type TEXT NOT NULL DEFAULT 'DIRECT' CHECK (conversation_type IN ('DIRECT', 'GROUP', 'SELF')),
  members_count INTEGER NOT NULL DEFAULT 1,
  lead_label TEXT NOT NULL DEFAULT '',
  contact_basis TEXT NOT NULL DEFAULT '',
  pipeline_stage SMALLINT NOT NULL DEFAULT 1,
  pinned_message TEXT,
  last_message TEXT NOT NULL DEFAULT '',
  last_message_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  unread_count INTEGER NOT NULL DEFAULT 0,
  is_pinned BOOLEAN NOT NULL DEFAULT false,
  is_muted BOOLEAN NOT NULL DEFAULT false,
  ai_suggested_reply TEXT NOT NULL DEFAULT '',
  ai_reply_status TEXT NOT NULL DEFAULT '',
  ai_reply_approval_id UUID REFERENCES public.approvals(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, peer_id)
);

CREATE INDEX IF NOT EXISTS idx_zalo_conv_company ON public.zalo_conversations(company_id, last_message_at DESC);
CREATE INDEX IF NOT EXISTS idx_zalo_conv_account ON public.zalo_conversations(account_id, is_pinned DESC, last_message_at DESC);
CREATE INDEX IF NOT EXISTS idx_zalo_conv_approval ON public.zalo_conversations(ai_reply_approval_id);

-- 3. Tin nhắn hội thoại Zalo
CREATE TABLE IF NOT EXISTS public.zalo_chat_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES public.zalo_conversations(id) ON DELETE CASCADE,
  msg_id TEXT,
  cli_msg_id TEXT,
  sender_id TEXT,
  sender_type TEXT NOT NULL DEFAULT 'customer',
  sender_name TEXT,
  sender_avatar TEXT,
  is_self BOOLEAN NOT NULL DEFAULT false,
  message_type TEXT NOT NULL DEFAULT 'text',
  content TEXT NOT NULL DEFAULT '',
  attachment_name TEXT,
  attachment_url TEXT,
  attachment_size TEXT,
  quote JSONB,
  reactions JSONB,
  is_recalled BOOLEAN NOT NULL DEFAULT false,
  recalled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_zalo_chat_conv_msg
  ON public.zalo_chat_messages(conversation_id, msg_id)
  WHERE msg_id IS NOT NULL AND msg_id <> '';
CREATE INDEX IF NOT EXISTS idx_zalo_chat_conv_time ON public.zalo_chat_messages(conversation_id, created_at ASC);

-- 4. Bạn bè Zalo (đồng bộ từ từng tài khoản)
CREATE TABLE IF NOT EXISTS public.zalo_friends (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES public.zalo_accounts(id) ON DELETE CASCADE,
  zalo_user_id TEXT NOT NULL,
  display_name TEXT,
  zalo_name TEXT,
  avatar TEXT,
  phone_number TEXT,
  gender SMALLINT NOT NULL DEFAULT 2,
  lead_label TEXT NOT NULL DEFAULT '',
  contact_basis TEXT NOT NULL DEFAULT 'Bạn bè Zalo',
  raw_data JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, zalo_user_id)
);

CREATE INDEX IF NOT EXISTS idx_zalo_friends_company ON public.zalo_friends(company_id, account_id);

-- 5. Nhóm Zalo & thành viên nhóm
CREATE TABLE IF NOT EXISTS public.zalo_groups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES public.zalo_accounts(id) ON DELETE CASCADE,
  group_id TEXT NOT NULL,
  group_name TEXT NOT NULL,
  avatar TEXT,
  total_members INTEGER NOT NULL DEFAULT 0,
  creator_id TEXT,
  is_joined BOOLEAN NOT NULL DEFAULT true,
  post_permission TEXT NOT NULL DEFAULT 'confirm' CHECK (post_permission IN ('allowed', 'confirm', 'readonly')),
  last_posted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, group_id)
);

CREATE INDEX IF NOT EXISTS idx_zalo_groups_company ON public.zalo_groups(company_id, account_id);

CREATE TABLE IF NOT EXISTS public.zalo_group_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  group_id TEXT NOT NULL,
  account_id UUID REFERENCES public.zalo_accounts(id) ON DELETE SET NULL,
  member_id TEXT NOT NULL,
  member_name TEXT,
  member_avatar TEXT,
  member_role TEXT NOT NULL DEFAULT 'MEMBER',
  is_friend BOOLEAN NOT NULL DEFAULT false,
  phone TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, group_id, member_id)
);

CREATE INDEX IF NOT EXISTS idx_zalo_gm_group ON public.zalo_group_members(company_id, group_id);

-- 6. Chiến dịch Zalo & nhật ký gửi
CREATE TABLE IF NOT EXISTS public.zalo_campaigns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  title TEXT NOT NULL,
  task_type TEXT NOT NULL DEFAULT 'message' CHECK (task_type IN ('friend', 'message', 'group', 'post')),
  status TEXT NOT NULL DEFAULT 'pending_approval'
    CHECK (status IN ('draft', 'pending_approval', 'running', 'paused', 'completed', 'rejected')),
  approval_id UUID REFERENCES public.approvals(id) ON DELETE SET NULL,
  source_task_id UUID REFERENCES public.tasks(id) ON DELETE SET NULL,
  content_task_id UUID REFERENCES public.tasks(id) ON DELETE SET NULL,
  account_ids UUID[] NOT NULL DEFAULT '{}',
  target_source TEXT NOT NULL DEFAULT '',
  targets JSONB NOT NULL DEFAULT '[]'::jsonb,
  message_content TEXT NOT NULL DEFAULT '',
  variant_content TEXT NOT NULL DEFAULT '',
  attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
  start_time TEXT NOT NULL DEFAULT '07:00',
  end_time TEXT NOT NULL DEFAULT '21:00',
  daily_limit INTEGER NOT NULL DEFAULT 30 CHECK (daily_limit BETWEEN 1 AND 200),
  min_delay_sec INTEGER NOT NULL DEFAULT 25,
  max_delay_sec INTEGER NOT NULL DEFAULT 60,
  distribution_mode TEXT NOT NULL DEFAULT 'rotate',
  target_count INTEGER NOT NULL DEFAULT 0,
  sent_count INTEGER NOT NULL DEFAULT 0,
  success_count INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  reply_count INTEGER NOT NULL DEFAULT 0,
  sent_today INTEGER NOT NULL DEFAULT 0,
  last_run_at TIMESTAMPTZ,
  last_run_date DATE,
  approved_version INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL DEFAULT 'director',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_zalo_campaigns_company ON public.zalo_campaigns(company_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_zalo_campaigns_approval ON public.zalo_campaigns(approval_id);

CREATE TABLE IF NOT EXISTS public.zalo_campaign_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  campaign_id UUID NOT NULL REFERENCES public.zalo_campaigns(id) ON DELETE CASCADE,
  account_id UUID REFERENCES public.zalo_accounts(id) ON DELETE SET NULL,
  sender_name TEXT,
  sender_phone TEXT,
  recipient_phone TEXT,
  recipient_zalo_id TEXT,
  recipient_name TEXT,
  recipient_avatar TEXT,
  status TEXT NOT NULL DEFAULT 'success' CHECK (status IN ('success', 'error', 'blocked', 'already_friends', 'pending')),
  error_msg TEXT NOT NULL DEFAULT '',
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  has_replied BOOLEAN NOT NULL DEFAULT false,
  replied_at TIMESTAMPTZ,
  message_content TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_zalo_clogs_campaign ON public.zalo_campaign_logs(campaign_id, sent_at DESC);
CREATE INDEX IF NOT EXISTS idx_zalo_clogs_company_date ON public.zalo_campaign_logs(company_id, sent_at DESC);

-- 7. Kho tài liệu mẫu Zalo
CREATE TABLE IF NOT EXISTS public.zalo_materials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  type TEXT NOT NULL DEFAULT 'MESSAGE_TEMPLATE',
  title TEXT NOT NULL,
  content TEXT,
  media_url TEXT,
  thumbnail_url TEXT,
  file_size BIGINT,
  category TEXT NOT NULL DEFAULT 'Mặc định',
  is_shared BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 8. Nhãn phân loại CRM & gắn nhãn hội thoại
CREATE TABLE IF NOT EXISTS public.crm_tags (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#2563EB',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.zalo_conversation_tags (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  conversation_id UUID REFERENCES public.zalo_conversations(id) ON DELETE CASCADE,
  peer_id TEXT NOT NULL,
  tag_id UUID NOT NULL REFERENCES public.crm_tags(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, peer_id, tag_id)
);

-- 9. Các bước phễu hành trình CRM
CREATE TABLE IF NOT EXISTS public.crm_pipeline_stages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  stage_number INTEGER NOT NULL,
  name TEXT NOT NULL,
  short_name TEXT,
  color TEXT NOT NULL DEFAULT '#2563EB',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 10. Tùy chọn hội thoại
CREATE TABLE IF NOT EXISTS public.zalo_conversation_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES public.zalo_accounts(id) ON DELETE CASCADE,
  peer_id TEXT NOT NULL,
  is_muted BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, peer_id)
);

-- =============================================================================
-- RLS & GRANT (chuẩn Supabase như 002_rls.sql và 004_workers.sql)
-- =============================================================================
DO $$
DECLARE
  tbl TEXT;
  tables TEXT[] := ARRAY[
    'zalo_accounts',
    'zalo_conversations',
    'zalo_chat_messages',
    'zalo_friends',
    'zalo_groups',
    'zalo_group_members',
    'zalo_campaigns',
    'zalo_campaign_logs',
    'zalo_materials',
    'crm_tags',
    'zalo_conversation_tags',
    'crm_pipeline_stages',
    'zalo_conversation_settings'
  ];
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

-- Đưa các bảng Zalo cốt lõi vào supabase_realtime (bỏ qua nếu đã có)
DO $$
DECLARE
  tbl TEXT;
  rt_tables TEXT[] := ARRAY[
    'zalo_accounts',
    'zalo_conversations',
    'zalo_chat_messages',
    'zalo_campaigns',
    'zalo_campaign_logs',
    'zalo_groups'
  ];
BEGIN
  FOREACH tbl IN ARRAY rt_tables LOOP
    BEGIN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I;', tbl);
    EXCEPTION WHEN duplicate_object THEN
      NULL;
    END;
  END LOOP;
END $$;
