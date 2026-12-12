export type BusinessEnrichStatus = 'pending' | 'enriched' | 'no_data' | 'error';

export interface BusinessRecord {
  id: string;
  company_id: string;
  source_crawl_id: number | null;
  place_id: string;
  business_name: string;
  industry: string;
  category: string;
  address: string;
  province: string;
  district: string;
  ward: string;
  phone: string;
  email: string;
  website: string;
  facebook_url: string;
  zalo_url: string;
  instagram_url: string;
  tiktok_url: string;
  youtube_url: string;
  google_maps_url: string;
  rating: number;
  total_reviews: number;
  source: string;
  enrich_status: BusinessEnrichStatus;
  enriched_at: string | null;
  enrich_note: string;
  is_imported_to_crm: boolean;
  imported_crm_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface WebsiteEnrichResult {
  phone: string;
  email: string;
  facebook_url: string;
  zalo_url: string;
  instagram_url: string;
  tiktok_url: string;
  youtube_url: string;
  pages_scanned: number;
  found_any: boolean;
}
