export type SocialPlatform = 'facebook' | 'tiktok' | 'youtube';
export type SocialAccountType = 'page' | 'profile' | 'group' | 'channel';
export type SocialConnectionMode = 'api_token' | 'browser_ready' | 'manual';
export type SocialAccountStatus = 'active' | 'disconnected' | 'restricted' | 'needs_auth';
export type SocialContentType = 'post' | 'reel' | 'short' | 'video' | 'carousel';
export type SocialPostStatus =
  | 'draft'
  | 'pending_approval'
  | 'scheduled'
  | 'publishing'
  | 'published'
  | 'failed'
  | 'rejected';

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
};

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
  status: SocialPostStatus;
  approval_id: string | null;
  source_task_id: string | null;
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
