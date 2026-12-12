-- 036_zalo_radar_hunter.sql
-- Hệ thống Rada đi săn Zalo (Auto Hunter): lưu phiên quét nhóm theo từ khóa & danh sách mục tiêu phát hiện.

CREATE TABLE IF NOT EXISTS public.zalo_radar_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  account_id UUID REFERENCES public.zalo_accounts(id) ON DELETE SET NULL,
  group_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  keywords JSONB NOT NULL DEFAULT '[]'::jsonb,
  time_search TEXT NOT NULL DEFAULT '0',
  auto_connect BOOLEAN NOT NULL DEFAULT false,
  auto_message BOOLEAN NOT NULL DEFAULT false,
  auto_reply BOOLEAN NOT NULL DEFAULT false,
  script_connect TEXT NOT NULL DEFAULT '',
  script_message TEXT NOT NULL DEFAULT '',
  script_reply TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'stopped')),
  leads_count INT NOT NULL DEFAULT 0,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  stopped_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_zalo_radar_sessions_company
  ON public.zalo_radar_sessions(company_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_zalo_radar_sessions_running
  ON public.zalo_radar_sessions(account_id, status) WHERE status = 'running';

CREATE TABLE IF NOT EXISTS public.zalo_radar_leads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  session_id UUID NOT NULL REFERENCES public.zalo_radar_sessions(id) ON DELETE CASCADE,
  account_id UUID REFERENCES public.zalo_accounts(id) ON DELETE SET NULL,
  group_id TEXT NOT NULL DEFAULT '',
  group_name TEXT NOT NULL DEFAULT '',
  sender_uid TEXT NOT NULL DEFAULT '',
  sender_name TEXT NOT NULL DEFAULT '',
  sender_avatar TEXT,
  message_text TEXT NOT NULL DEFAULT '',
  matched_keywords JSONB NOT NULL DEFAULT '[]'::jsonb,
  msg_timestamp TIMESTAMPTZ NOT NULL DEFAULT now(),
  friend_sent BOOLEAN NOT NULL DEFAULT false,
  message_sent BOOLEAN NOT NULL DEFAULT false,
  saved_crm BOOLEAN NOT NULL DEFAULT false,
  action_note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_zalo_radar_leads_session
  ON public.zalo_radar_leads(session_id, msg_timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_zalo_radar_leads_company
  ON public.zalo_radar_leads(company_id, created_at DESC);
