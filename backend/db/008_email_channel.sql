-- =============================================================================
-- SocGO AI Official — Kênh Email đa tài khoản (Gmail SMTP + IMAP + Tracking + AI Auto-Reply)
-- =============================================================================

ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS email_global_paused BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS email_tracking_base_url TEXT NOT NULL DEFAULT '';

-- 1. Tài khoản Email (Gmail App Password hoặc SMTP/IMAP tùy chỉnh)
CREATE TABLE IF NOT EXISTS public.email_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT 'SocGO AI',
  provider TEXT NOT NULL DEFAULT 'gmail' CHECK (provider IN ('gmail', 'smtp')),
  smtp_host TEXT NOT NULL DEFAULT 'smtp.gmail.com',
  smtp_port INTEGER NOT NULL DEFAULT 465,
  smtp_secure BOOLEAN NOT NULL DEFAULT true,
  imap_host TEXT NOT NULL DEFAULT 'imap.gmail.com',
  imap_port INTEGER NOT NULL DEFAULT 993,
  imap_secure BOOLEAN NOT NULL DEFAULT true,
  encrypted_credentials TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disconnected', 'restricted', 'error')),
  enabled BOOLEAN NOT NULL DEFAULT true,
  is_default BOOLEAN NOT NULL DEFAULT false,
  health_score INTEGER NOT NULL DEFAULT 100 CHECK (health_score BETWEEN 0 AND 100),
  daily_limit INTEGER NOT NULL DEFAULT 80 CHECK (daily_limit BETWEEN 1 AND 500),
  sent_today INTEGER NOT NULL DEFAULT 0,
  last_sent_date DATE,
  last_imap_uid BIGINT NOT NULL DEFAULT 0,
  last_synced_at TIMESTAMPTZ,
  signature_html TEXT NOT NULL DEFAULT '',
  auto_reply_enabled BOOLEAN NOT NULL DEFAULT true,
  last_error TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, email)
);

CREATE INDEX IF NOT EXISTS idx_email_accounts_company ON public.email_accounts(company_id, status);

-- 2. Danh bạ Email (Leads)
CREATE TABLE IF NOT EXISTS public.email_contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  full_name TEXT NOT NULL DEFAULT '',
  company_name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  tags TEXT[] NOT NULL DEFAULT '{}',
  custom_vars JSONB NOT NULL DEFAULT '{}'::jsonb,
  source TEXT NOT NULL DEFAULT 'manual',
  is_unsubscribed BOOLEAN NOT NULL DEFAULT false,
  unsubscribed_at TIMESTAMPTZ,
  bounce_status TEXT NOT NULL DEFAULT 'valid' CHECK (bounce_status IN ('valid', 'bounced', 'complained')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, email)
);

CREATE INDEX IF NOT EXISTS idx_email_contacts_company ON public.email_contacts(company_id, is_unsubscribed);

-- 3. Chiến dịch nhiều Email (Multi-Step Drip Campaign)
CREATE TABLE IF NOT EXISTS public.email_campaigns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending_approval'
    CHECK (status IN ('draft', 'pending_approval', 'running', 'paused', 'completed', 'rejected')),
  approval_id UUID REFERENCES public.approvals(id) ON DELETE SET NULL,
  account_ids UUID[] NOT NULL DEFAULT '{}',
  targets JSONB NOT NULL DEFAULT '[]'::jsonb,
  stop_on_reply BOOLEAN NOT NULL DEFAULT true,
  track_opens BOOLEAN NOT NULL DEFAULT true,
  track_clicks BOOLEAN NOT NULL DEFAULT true,
  auto_reply_enabled BOOLEAN NOT NULL DEFAULT true,
  auto_reply_instructions TEXT NOT NULL DEFAULT '',
  start_time TEXT NOT NULL DEFAULT '07:00',
  end_time TEXT NOT NULL DEFAULT '21:00',
  daily_limit INTEGER NOT NULL DEFAULT 80 CHECK (daily_limit BETWEEN 1 AND 500),
  min_delay_sec INTEGER NOT NULL DEFAULT 30,
  max_delay_sec INTEGER NOT NULL DEFAULT 75,
  target_count INTEGER NOT NULL DEFAULT 0,
  sent_count INTEGER NOT NULL DEFAULT 0,
  open_count INTEGER NOT NULL DEFAULT 0,
  click_count INTEGER NOT NULL DEFAULT 0,
  reply_count INTEGER NOT NULL DEFAULT 0,
  bounce_count INTEGER NOT NULL DEFAULT 0,
  sent_today INTEGER NOT NULL DEFAULT 0,
  last_run_at TIMESTAMPTZ,
  last_run_date DATE,
  created_by TEXT NOT NULL DEFAULT 'director',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_email_campaigns_company ON public.email_campaigns(company_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_campaigns_approval ON public.email_campaigns(approval_id);

-- 4. Các bước trong chuỗi chiến dịch (Step 1, 2, 3...)
CREATE TABLE IF NOT EXISTS public.email_campaign_steps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  campaign_id UUID NOT NULL REFERENCES public.email_campaigns(id) ON DELETE CASCADE,
  step_order INTEGER NOT NULL DEFAULT 1,
  delay_days INTEGER NOT NULL DEFAULT 0 CHECK (delay_days >= 0),
  delay_hours INTEGER NOT NULL DEFAULT 0 CHECK (delay_hours >= 0),
  condition TEXT NOT NULL DEFAULT 'if_not_replied'
    CHECK (condition IN ('all', 'if_not_replied', 'if_not_opened', 'if_opened_not_replied')),
  subject TEXT NOT NULL DEFAULT '',
  variant_subject TEXT NOT NULL DEFAULT '',
  body_html TEXT NOT NULL DEFAULT '',
  attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (campaign_id, step_order)
);

-- 5. Trạng thái tiến trình từng người nhận theo chiến dịch & log từng thư gửi
CREATE TABLE IF NOT EXISTS public.email_campaign_enrollments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  campaign_id UUID NOT NULL REFERENCES public.email_campaigns(id) ON DELETE CASCADE,
  contact_email TEXT NOT NULL,
  contact_name TEXT NOT NULL DEFAULT '',
  custom_vars JSONB NOT NULL DEFAULT '{}'::jsonb,
  current_step INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'replied', 'completed', 'bounced', 'unsubscribed', 'skipped')),
  has_opened BOOLEAN NOT NULL DEFAULT false,
  has_clicked BOOLEAN NOT NULL DEFAULT false,
  has_replied BOOLEAN NOT NULL DEFAULT false,
  next_send_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (campaign_id, contact_email)
);

CREATE INDEX IF NOT EXISTS idx_email_enroll_next ON public.email_campaign_enrollments(campaign_id, status, next_send_at);

CREATE TABLE IF NOT EXISTS public.email_campaign_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  campaign_id UUID REFERENCES public.email_campaigns(id) ON DELETE SET NULL,
  step_order INTEGER NOT NULL DEFAULT 1,
  account_id UUID REFERENCES public.email_accounts(id) ON DELETE SET NULL,
  sender_email TEXT NOT NULL DEFAULT '',
  recipient_email TEXT NOT NULL,
  recipient_name TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  message_id TEXT,
  tracking_token TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'sent'
    CHECK (status IN ('queued', 'sent', 'opened', 'clicked', 'replied', 'bounced', 'failed')),
  error_msg TEXT NOT NULL DEFAULT '',
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  opened_at TIMESTAMPTZ,
  last_opened_at TIMESTAMPTZ,
  open_count INTEGER NOT NULL DEFAULT 0,
  clicked_at TIMESTAMPTZ,
  click_count INTEGER NOT NULL DEFAULT 0,
  replied_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_email_logs_campaign ON public.email_campaign_logs(campaign_id, sent_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_logs_token ON public.email_campaign_logs(tracking_token);
CREATE INDEX IF NOT EXISTS idx_email_logs_msgid ON public.email_campaign_logs(message_id);

-- 6. Hộp thư hội thoại Email (Inbound + Outbound + AI Auto-Reply)
CREATE TABLE IF NOT EXISTS public.email_threads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES public.email_accounts(id) ON DELETE CASCADE,
  campaign_id UUID REFERENCES public.email_campaigns(id) ON DELETE SET NULL,
  contact_email TEXT NOT NULL,
  contact_name TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '(Không tiêu đề)',
  last_message_id TEXT,
  last_snippet TEXT NOT NULL DEFAULT '',
  last_message_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  unread_count INTEGER NOT NULL DEFAULT 0,
  has_opened BOOLEAN NOT NULL DEFAULT false,
  open_count INTEGER NOT NULL DEFAULT 0,
  has_clicked BOOLEAN NOT NULL DEFAULT false,
  has_replied BOOLEAN NOT NULL DEFAULT false,
  ai_intent TEXT NOT NULL DEFAULT '',
  ai_auto_replied BOOLEAN NOT NULL DEFAULT false,
  ai_reply_status TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, contact_email, subject)
);

CREATE INDEX IF NOT EXISTS idx_email_threads_company ON public.email_threads(company_id, last_message_at DESC);

CREATE TABLE IF NOT EXISTS public.email_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  thread_id UUID NOT NULL REFERENCES public.email_threads(id) ON DELETE CASCADE,
  direction TEXT NOT NULL DEFAULT 'outbound' CHECK (direction IN ('outbound', 'inbound', 'ai_auto')),
  sender_email TEXT NOT NULL DEFAULT '',
  sender_name TEXT NOT NULL DEFAULT '',
  recipient_email TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  body_html TEXT NOT NULL DEFAULT '',
  body_text TEXT NOT NULL DEFAULT '',
  message_id TEXT,
  in_reply_to TEXT,
  tracking_token TEXT,
  opened_at TIMESTAMPTZ,
  open_count INTEGER NOT NULL DEFAULT 0,
  clicked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_email_msg_msgid
  ON public.email_messages(thread_id, message_id)
  WHERE message_id IS NOT NULL AND message_id <> '';
CREATE INDEX IF NOT EXISTS idx_email_messages_thread ON public.email_messages(thread_id, created_at ASC);

-- RLS & GRANT
DO $$
DECLARE
  tbl TEXT;
  tables TEXT[] := ARRAY[
    'email_accounts',
    'email_contacts',
    'email_campaigns',
    'email_campaign_steps',
    'email_campaign_enrollments',
    'email_campaign_logs',
    'email_threads',
    'email_messages'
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

-- Realtime publication
DO $$
DECLARE
  tbl TEXT;
  rt_tables TEXT[] := ARRAY[
    'email_accounts',
    'email_campaigns',
    'email_campaign_logs',
    'email_threads',
    'email_messages'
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
