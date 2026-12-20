export type ZaloAccountStatus = 'active' | 'disconnected' | 'restricted' | 'QR_WAITING' | 'EXPIRED';
export type ZaloTaskType = 'friend' | 'message' | 'group' | 'post' | 'join_group';
export type ZaloCampaignStatus =
  | 'draft'
  | 'pending_approval'
  | 'running'
  | 'paused'
  | 'completed'
  | 'rejected';
export type ZaloGroupPermission = 'allowed' | 'confirm' | 'readonly';

export interface ZaloAccount {
  id: string;
  company_id: string;
  name: string;
  phone: string;
  avatar: string | null;
  status: ZaloAccountStatus;
  enabled: boolean;
  is_default: boolean;
  account_group: string;
  health_score: number;
  daily_friend_limit: number;
  daily_stranger_limit: number;
  daily_group_post_limit: number;
  sent_today: number;
  friends_sent_today: number;
  posts_sent_today: number;
  last_sent_date: string | null;
  groups_count: number;
  friends_count: number;
  zalo_id: string | null;
  qr_code_data?: string | null;
  qr_expires_at?: string | null;
  session_data?: string | null;
  restricted_reason: string;
  created_at: string;
  updated_at: string;
}

export type PublicZaloAccount = Omit<ZaloAccount, 'session_data' | 'qr_code_data'> & {
  has_session: boolean;
};

export interface ZaloConversation {
  id: string;
  company_id: string;
  account_id: string;
  campaign_id: string | null;
  peer_id: string;
  peer_name: string;
  peer_avatar: string | null;
  peer_phone: string | null;
  conversation_type: 'DIRECT' | 'GROUP' | 'SELF';
  members_count: number;
  lead_label: string;
  contact_basis: string;
  pipeline_stage: number;
  pinned_message: string | null;
  last_message: string;
  last_message_at: string;
  unread_count: number;
  is_pinned: boolean;
  is_muted: boolean;
  ai_suggested_reply: string;
  ai_reply_status: string;
  ai_reply_approval_id: string | null;
  created_at: string;
  updated_at: string;
  account_name?: string;
  campaign_title?: string | null;
}

export interface ZaloChatMessage {
  id: string;
  company_id: string;
  conversation_id: string;
  msg_id: string | null;
  cli_msg_id: string | null;
  sender_id: string | null;
  sender_type: string;
  sender_name: string | null;
  sender_avatar: string | null;
  is_self: boolean;
  message_type: string;
  content: string;
  attachment_name: string | null;
  attachment_url: string | null;
  attachment_size: string | null;
  quote: unknown;
  reactions: unknown;
  is_recalled: boolean;
  recalled_at: string | null;
  created_at: string;
}

export interface ZaloFriend {
  id: string;
  company_id: string;
  account_id: string;
  zalo_user_id: string;
  display_name: string | null;
  zalo_name: string | null;
  avatar: string | null;
  phone_number: string | null;
  gender: number;
  lead_label: string;
  contact_basis: string;
  created_at: string;
  updated_at: string;
  account_name?: string;
}

export interface ZaloGroup {
  id: string;
  company_id: string;
  account_id: string;
  group_id: string;
  group_name: string;
  avatar: string | null;
  total_members: number;
  creator_id: string | null;
  is_joined: boolean;
  post_permission: ZaloGroupPermission;
  last_posted_at: string | null;
  created_at: string;
  updated_at: string;
  account_name?: string;
}

export interface ZaloCampaignTarget {
  id?: string;
  phone?: string;
  uid?: string;
  group_id?: string;
  /** Liên kết mời tham gia nhóm Zalo (https://zalo.me/g/...) */
  group_link?: string;
  /** Khi chế độ "tất cả tài khoản cùng vào": chỉ định rõ tài khoản thực thi lượt này */
  account_id?: string;
  name?: string;
  gender?: number | null;
  basis?: string;
  is_self?: boolean;
  /** Chiến dịch Tương tác nhóm: việc làm với thành viên nhóm (nhắn tin hoặc kết bạn) */
  action?: 'message' | 'friend';
}

export interface ZaloCampaign {
  id: string;
  company_id: string;
  code: string;
  title: string;
  task_type: ZaloTaskType;
  status: ZaloCampaignStatus;
  approval_id: string | null;
  source_task_id: string | null;
  content_task_id: string | null;
  account_ids: string[];
  target_source: string;
  targets: ZaloCampaignTarget[];
  message_content: string;
  variant_content: string;
  attachments: string[];
  start_time: string;
  end_time: string;
  daily_limit: number;
  min_delay_sec: number;
  max_delay_sec: number;
  distribution_mode: string;
  target_count: number;
  sent_count: number;
  success_count: number;
  error_count: number;
  reply_count: number;
  sent_today: number;
  last_run_at: string | null;
  last_run_date: string | null;
  run_started_at?: string | null;
  approved_version: number;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface ZaloCampaignLog {
  id: string;
  company_id: string;
  campaign_id: string;
  account_id: string | null;
  sender_name: string | null;
  sender_phone: string | null;
  recipient_phone: string | null;
  recipient_zalo_id: string | null;
  recipient_name: string | null;
  recipient_avatar: string | null;
  status: 'success' | 'error' | 'blocked' | 'already_friends' | 'pending';
  error_msg: string;
  sent_at: string;
  has_replied: boolean;
  replied_at: string | null;
  message_content: string;
}
