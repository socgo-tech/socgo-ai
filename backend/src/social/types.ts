export type SocialPlatform = 'facebook' | 'tiktok' | 'youtube';
export type SocialAccountType = 'page' | 'profile' | 'group' | 'channel';
export type SocialConnectionMode = 'api_token' | 'browser_ready' | 'manual';
export type SocialAccountStatus = 'active' | 'disconnected' | 'restricted' | 'needs_auth';
export type FacebookConnectionStatus =
  | 'DISCONNECTED'
  | 'CONNECTED'
  | 'TOKEN_INVALID'
  | 'TOKEN_EXPIRED'
  | 'PERMISSION_MISSING'
  | 'RATE_LIMITED'
  | 'CONNECTION_ERROR'
  | 'PAUSED';

export type SocialContentType = 'post' | 'reel' | 'short' | 'video' | 'carousel';
export type SocialPostStatus =
  | 'draft'
  | 'pending_approval'
  | 'approved'
  | 'scheduled'
  | 'publishing'
  | 'published'
  | 'failed'
  | 'rejected'
  | 'cancelled'
  | 'unknown_result';

export interface SocialAccount {
  id: string;
  company_id: string;
  platform: SocialPlatform;
  account_type: SocialAccountType;
  name: string;
  handle: string;
  profile_url: string;
  platform_account_id: string;
  avatar: string | null;
  followers_count: number;
  connection_mode: SocialConnectionMode;
  encrypted_credentials: string | null;
  status: SocialAccountStatus;
  connection_status?: FacebookConnectionStatus;
  meta_app_id?: string;
  graph_api_version?: string;
  timezone?: string;
  auto_publish_enabled?: boolean;
  require_approval?: boolean;
  granted_scopes?: string[];
  token_type?: string;
  token_expires_at?: string | null;
  data_access_expires_at?: string | null;
  last_verified_at?: string | null;
  last_synced_at?: string | null;
  last_error_code?: string;
  last_error_subcode?: string;
  last_error_message?: string;
  last_fbtrace_id?: string;
  verification_flags?: Record<string, unknown>;
  enabled: boolean;
  daily_post_limit: number;
  posted_today: number;
  last_posted_date: string | null;
  notes: string;
  created_at: string;
  updated_at: string;
}

export type PublicSocialAccount = Omit<SocialAccount, 'encrypted_credentials'> & {
  has_credentials: boolean;
  has_app_secret?: boolean;
  expiry_warnings?: string[];
  capabilities?: FacebookCapabilities;
};

export interface FacebookCapabilityItem {
  enabled: boolean;
  required_scopes: string[];
  missing_scopes: string[];
  status_label: string;
}

export interface FacebookCapabilities {
  publishing: FacebookCapabilityItem;
  post_sync: FacebookCapabilityItem;
  comments_moderation: FacebookCapabilityItem;
  messenger: FacebookCapabilityItem;
  insights: FacebookCapabilityItem;
  webhook: FacebookCapabilityItem;
}

export interface SocialTarget {
  id: string;
  company_id: string;
  account_id: string | null;
  platform: SocialPlatform;
  target_type: 'group' | 'playlist' | 'hashtag_set';
  name: string;
  external_id: string;
  target_url: string;
  members_count: number;
  post_permission: 'allowed' | 'confirm' | 'readonly';
  notes: string;
  last_posted_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SocialPostEditEntry {
  at: string;
  by: string;
  from_version: number;
  to_version: number;
  previous_status: SocialPostStatus;
  new_status: SocialPostStatus;
  reason?: string;
}

export interface SocialPost {
  id: string;
  company_id: string;
  code: string;
  platform: SocialPlatform;
  account_id: string | null;
  target_ids: string[];
  content_type: SocialContentType;
  title: string;
  caption: string;
  hashtags: string[];
  media_urls: string[];
  privacy: 'public' | 'unlisted' | 'private';
  scheduled_at: string | null;
  published_at: string | null;
  published_url: string;
  permalink_url?: string;
  visibility_verified?: boolean;
  published_digest?: string;
  published_approval_id?: string | null;
  published_attempt?: number;
  published_account_id?: string | null;
  published_target_id?: string;
  scheduled_digest?: string;
  scheduled_approval_id?: string | null;
  scheduled_account_id?: string | null;
  scheduled_target_id?: string;
  status: SocialPostStatus;
  content_version?: number;
  approval_id: string | null;
  approved_by?: string | null;
  approved_at?: string | null;
  source_task_id: string | null;
  publish_lock_token?: string | null;
  publish_locked_at?: string | null;
  idempotency_key?: string | null;
  attempt_count?: number;
  last_error_code?: string;
  last_error_subcode?: string;
  last_fbtrace_id?: string;
  is_synced_from_facebook?: boolean;
  edit_history?: SocialPostEditEntry[];
  views_count: number;
  likes_count: number;
  comments_count: number;
  shares_count: number;
  error_msg: string;
  external_id?: string;
  created_by: string;
  created_at: string;
  updated_at: string;
  account_name?: string;
}

export interface SocialPublishAttempt {
  id: string;
  company_id: string;
  post_id: string;
  account_id: string | null;
  attempt_no: number;
  status: 'started' | 'published' | 'failed' | 'rate_limited' | 'unknown_result';
  request_summary: Record<string, unknown>;
  response_post_id: string;
  permalink_url: string;
  error_code: string;
  error_subcode: string;
  error_message: string;
  fbtrace_id: string;
  duration_ms: number;
  created_at: string;
}

export interface SocialAuditLog {
  id: string;
  company_id: string;
  actor_id: string;
  actor_name: string;
  actor_role: string;
  action: string;
  resource_type: string;
  resource_id: string;
  summary: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface SocialBrandProfile {
  id: string;
  company_id: string;
  brand_name: string;
  slogan: string;
  primary_colors: string[];
  industry: string;
  customer_website: string;
  driver_website: string;
  fanpage_url: string;
  primary_language: string;
  tone_of_voice: string;
  content_pillars: string[];
  hard_rules: string;
  updated_at: string;
}
