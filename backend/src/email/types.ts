export type EmailAccountStatus = 'active' | 'disconnected' | 'restricted' | 'error';
export type EmailProvider = 'gmail' | 'smtp';
export type EmailCampaignStatus =
  | 'draft'
  | 'pending_approval'
  | 'running'
  | 'paused'
  | 'completed'
  | 'rejected';
export type EmailStepCondition =
  | 'all'
  | 'if_not_replied'
  | 'if_not_opened'
  | 'if_opened_not_replied';

export interface EmailCredentials {
  email: string;
  password: string;
}

export interface EmailAccount {
  id: string;
  company_id: string;
  email: string;
  display_name: string;
  provider: EmailProvider;
  smtp_host: string;
  smtp_port: number;
  smtp_secure: boolean;
  imap_host: string;
  imap_port: number;
  imap_secure: boolean;
  encrypted_credentials: string | null;
  status: EmailAccountStatus;
  enabled: boolean;
  is_default: boolean;
  health_score: number;
  daily_limit: number;
  sent_today: number;
  last_sent_date: string | null;
  last_imap_uid: number;
  last_synced_at: string | null;
  signature_html: string;
  auto_reply_enabled: boolean;
  last_error: string;
  created_at: string;
  updated_at: string;
}

export type PublicEmailAccount = Omit<EmailAccount, 'encrypted_credentials'> & {
  has_credentials: boolean;
};

export interface EmailContact {
  id: string;
  company_id: string;
  email: string;
  full_name: string;
  company_name: string;
  phone: string;
  tags: string[];
  custom_vars: Record<string, string>;
  source: string;
  is_unsubscribed: boolean;
  unsubscribed_at: string | null;
  bounce_status: 'valid' | 'bounced' | 'complained';
  created_at: string;
  updated_at: string;
}

export interface EmailCampaignStep {
  id: string;
  company_id: string;
  campaign_id: string;
  step_order: number;
  delay_days: number;
  delay_hours: number;
  condition: EmailStepCondition;
  subject: string;
  variant_subject: string;
  body_html: string;
  attachments: string[];
  created_at: string;
  updated_at: string;
}

export interface EmailCampaignTarget {
  email: string;
  name?: string;
  company?: string;
  phone?: string;
  custom_vars?: Record<string, string>;
}

export interface EmailCampaign {
  id: string;
  company_id: string;
  code: string;
  title: string;
  status: EmailCampaignStatus;
  approval_id: string | null;
  account_ids: string[];
  targets: EmailCampaignTarget[];
  stop_on_reply: boolean;
  track_opens: boolean;
  track_clicks: boolean;
  auto_reply_enabled: boolean;
  auto_reply_instructions: string;
  start_time: string;
  end_time: string;
  daily_limit: number;
  min_delay_sec: number;
  max_delay_sec: number;
  target_count: number;
  sent_count: number;
  open_count: number;
  click_count: number;
  reply_count: number;
  bounce_count: number;
  sent_today: number;
  last_run_at: string | null;
  last_run_date: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  steps?: EmailCampaignStep[];
}

export interface EmailCampaignEnrollment {
  id: string;
  company_id: string;
  campaign_id: string;
  contact_email: string;
  contact_name: string;
  custom_vars: Record<string, string>;
  current_step: number;
  status: 'active' | 'replied' | 'completed' | 'bounced' | 'unsubscribed' | 'skipped';
  has_opened: boolean;
  has_clicked: boolean;
  has_replied: boolean;
  next_send_at: string;
  last_sent_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface EmailCampaignLog {
  id: string;
  company_id: string;
  campaign_id: string | null;
  step_order: number;
  account_id: string | null;
  sender_email: string;
  recipient_email: string;
  recipient_name: string;
  subject: string;
  message_id: string | null;
  tracking_token: string | null;
  status: 'queued' | 'sent' | 'opened' | 'clicked' | 'replied' | 'bounced' | 'failed';
  error_msg: string;
  sent_at: string;
  opened_at: string | null;
  last_opened_at: string | null;
  open_count: number;
  clicked_at: string | null;
  click_count: number;
  replied_at: string | null;
}

export interface EmailThread {
  id: string;
  company_id: string;
  account_id: string;
  campaign_id: string | null;
  contact_email: string;
  contact_name: string;
  subject: string;
  last_message_id: string | null;
  last_snippet: string;
  last_message_at: string;
  unread_count: number;
  has_opened: boolean;
  open_count: number;
  has_clicked: boolean;
  has_replied: boolean;
  ai_intent: string;
  ai_auto_replied: boolean;
  ai_reply_status: string;
  created_at: string;
  updated_at: string;
  account_email?: string;
  account_name?: string;
  campaign_title?: string | null;
}

export interface EmailMessage {
  id: string;
  company_id: string;
  thread_id: string;
  direction: 'outbound' | 'inbound' | 'ai_auto';
  sender_email: string;
  sender_name: string;
  recipient_email: string;
  subject: string;
  body_html: string;
  body_text: string;
  message_id: string | null;
  in_reply_to: string | null;
  tracking_token: string | null;
  opened_at: string | null;
  open_count: number;
  clicked_at: string | null;
  created_at: string;
}
