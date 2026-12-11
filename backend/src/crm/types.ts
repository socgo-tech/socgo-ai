export type CrmCustomerType = 'driver' | 'passenger' | 'partner' | 'enterprise' | 'lead';
export type CrmSourceChannel = 'zalo' | 'email' | 'facebook' | 'tiktok' | 'youtube' | 'manual';
export type CrmCustomerStatus = 'active' | 'won' | 'lost';
export type CrmActivityType = 'stage_change' | 'call' | 'zalo' | 'email' | 'social' | 'note' | 'task';

export interface CrmPipelineStage {
  id: string;
  company_id: string;
  stage_number: number;
  name: string;
  short_name: string | null;
  color: string;
  sort_order: number;
}

export interface CrmCustomer {
  id: string;
  company_id: string;
  code: string;
  full_name: string;
  phone: string;
  email: string;
  company_name: string;
  customer_type: CrmCustomerType;
  source_channel: CrmSourceChannel;
  stage_number: number;
  assigned_agent_id: string | null;
  zalo_uid: string;
  social_url: string;
  estimated_value: number;
  tags: string[];
  category: string;
  address?: string;
  industry?: string;
  notes: string;
  status: CrmCustomerStatus;
  last_contacted_at: string | null;
  next_follow_up_at: string | null;
  created_at: string;
  updated_at: string;
  assigned_agent_name?: string;
  avatar_url?: string | null;
}

export interface CrmActivity {
  id: string;
  company_id: string;
  customer_id: string;
  activity_type: CrmActivityType;
  channel: string;
  title: string;
  content: string;
  actor: string;
  from_stage: number | null;
  to_stage: number | null;
  created_at: string;
}
