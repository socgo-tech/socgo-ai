-- 054_ceo_long_term_memory.sql
-- Kiến trúc Bộ não 4 tầng cho AI CEO:
-- 1) ceo_memories: Trí nhớ dài hạn có cấu trúc (quy tắc cứng, sở thích Giám đốc, sự thật vận hành, quyết định, bài học)
--    hỗ trợ tự học tức thì, tự ghi đè mâu thuẫn (superseded), ghim vĩnh viễn và củng cố theo tần suất dùng lại.
-- 2) ceo_memory_summaries: Trí nhớ tóm tắt cuốn chiếu theo từng luồng (Toàn công ty & từng dự án).
-- 3) Index phân trang nhanh cho ceo_messages.

CREATE TABLE IF NOT EXISTS public.ceo_memories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL DEFAULT '11111111-1111-4111-8111-000000000001',
  project_id UUID NULL,
  category TEXT NOT NULL CHECK (category IN (
    'hard_rule',
    'director_preference',
    'entity_fact',
    'decision_log',
    'lesson_learned'
  )),
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  tags TEXT[] NOT NULL DEFAULT '{}',
  importance SMALLINT NOT NULL DEFAULT 3 CHECK (importance BETWEEN 1 AND 5),
  pinned BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded', 'archived')),
  superseded_by UUID NULL,
  source_message_id UUID NULL,
  hit_count INT NOT NULL DEFAULT 0,
  last_used_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ceo_memories_active_rank
  ON public.ceo_memories (company_id, status, pinned DESC, importance DESC, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_ceo_memories_project
  ON public.ceo_memories (company_id, project_id, status);

CREATE TABLE IF NOT EXISTS public.ceo_memory_summaries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL DEFAULT '11111111-1111-4111-8111-000000000001',
  thread_key TEXT NOT NULL,
  project_id UUID NULL,
  summary TEXT NOT NULL DEFAULT '',
  open_commitments TEXT NOT NULL DEFAULT '',
  key_decisions TEXT NOT NULL DEFAULT '',
  message_count INT NOT NULL DEFAULT 0,
  last_message_id UUID NULL,
  last_message_at TIMESTAMPTZ NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (company_id, thread_key)
);

CREATE INDEX IF NOT EXISTS idx_ceo_messages_thread_created
  ON public.ceo_messages (company_id, project_id, created_at DESC, id DESC);
