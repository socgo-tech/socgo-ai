-- Mã bài trên nền tảng (YouTube video id, TikTok publish_id...) để theo dõi trạng thái & lượt xem
ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS external_id text NOT NULL DEFAULT '';
