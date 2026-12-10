-- =============================================================================
-- SocGO AI Official — Migration 001: Core Database Schema (Supabase / PostgreSQL)
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Companies (Multi-tenant ready via company_id)
CREATE TABLE IF NOT EXISTS public.companies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. Departments (tech / marketing / sales)
CREATE TABLE IF NOT EXISTS public.departments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  code TEXT NOT NULL CHECK (code IN ('tech', 'marketing', 'sales')),
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, code)
);

-- 3. Agents (Nhân sự AI)
CREATE TABLE IF NOT EXISTS public.agents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  department_id UUID REFERENCES public.departments(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  skills TEXT[] NOT NULL DEFAULT '{}',
  tools TEXT[] NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused')),
  manager_agent_id UUID REFERENCES public.agents(id) ON DELETE SET NULL,
  created_by TEXT NOT NULL DEFAULT 'director' CHECK (created_by IN ('ceo', 'director')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 4. Projects (Dự án)
CREATE TABLE IF NOT EXISTS public.projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  goal TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'done')),
  pm_agent_id UUID REFERENCES public.agents(id) ON DELETE SET NULL,
  start_date DATE,
  due_date DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, code)
);

-- 5. Tasks (Phiếu giao việc)
CREATE TABLE IF NOT EXISTS public.tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  parent_task_id UUID REFERENCES public.tasks(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  goal TEXT NOT NULL DEFAULT '',
  assignee_agent_id UUID REFERENCES public.agents(id) ON DELETE SET NULL,
  inputs TEXT NOT NULL DEFAULT '',
  expected_output TEXT NOT NULL DEFAULT '',
  acceptance_criteria TEXT NOT NULL DEFAULT '',
  tools TEXT[] NOT NULL DEFAULT '{}',
  due_date DATE,
  autonomy TEXT NOT NULL DEFAULT 'green' CHECK (autonomy IN ('green', 'yellow', 'red')),
  depends_on UUID[] NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'NEW' CHECK (
    status IN (
      'NEW',
      'PLANNING',
      'PENDING_APPROVAL',
      'QUEUED',
      'IN_PROGRESS',
      'REVIEWING',
      'REWORK',
      'COMPLETED',
      'BLOCKED',
      'FAILED'
    )
  ),
  rework_count INTEGER NOT NULL DEFAULT 0 CHECK (rework_count >= 0),
  output_text TEXT NOT NULL DEFAULT '',
  output_files TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, code)
);

-- 6. Task Logs (Lịch sử thực thi & nghiệm thu)
CREATE TABLE IF NOT EXISTS public.task_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  task_id UUID NOT NULL REFERENCES public.tasks(id) ON DELETE CASCADE,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 7. Approvals (Trung tâm phê duyệt)
CREATE TABLE IF NOT EXISTS public.approvals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  project_id UUID REFERENCES public.projects(id) ON DELETE SET NULL,
  task_id UUID REFERENCES public.tasks(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  plan_version INTEGER NOT NULL DEFAULT 1,
  level TEXT NOT NULL DEFAULT 'yellow' CHECK (level IN ('yellow', 'red')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'approved', 'rejected', 'changes_requested')
  ),
  director_note TEXT NOT NULL DEFAULT '',
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 8. CEO Messages (Khung chat Giám đốc <-> AI CEO)
CREATE TABLE IF NOT EXISTS public.ceo_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  project_id UUID REFERENCES public.projects(id) ON DELETE SET NULL,
  sender TEXT NOT NULL CHECK (sender IN ('director', 'ceo')),
  content TEXT NOT NULL,
  attachments TEXT[] NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'read', 'done')),
  plan_data JSONB,
  approval_id UUID REFERENCES public.approvals(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 9. Knowledge (Kho tri thức theo tầng bộ nhớ)
CREATE TABLE IF NOT EXISTS public.knowledge (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  project_id UUID REFERENCES public.projects(id) ON DELETE SET NULL,
  layer TEXT NOT NULL CHECK (layer IN ('ceo', 'company', 'project', 'agent', 'task', 'shared')),
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  tags TEXT[] NOT NULL DEFAULT '{}',
  version INTEGER NOT NULL DEFAULT 1,
  verified BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 10. Skills (Kho kỹ năng dùng lại)
CREATE TABLE IF NOT EXISTS public.skills (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  steps TEXT NOT NULL DEFAULT '',
  tools TEXT[] NOT NULL DEFAULT '{}',
  quality_standard TEXT NOT NULL DEFAULT '',
  output_template TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  department_code TEXT CHECK (department_code IN ('tech', 'marketing', 'sales')),
  usage_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 11. Company Settings (Cấu hình doanh nghiệp & lịch vận hành - chỉ lưu, chưa tự chạy)
CREATE TABLE IF NOT EXISTS public.company_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL UNIQUE REFERENCES public.companies(id) ON DELETE CASCADE,
  workspace_name TEXT NOT NULL DEFAULT 'SocGO AI Official',
  timezone TEXT NOT NULL DEFAULT 'Asia/Bangkok (UTC+7)',
  language TEXT NOT NULL DEFAULT 'Tiếng Việt',
  allow_ceo_hire BOOLEAN NOT NULL DEFAULT true,
  auto_learning BOOLEAN NOT NULL DEFAULT true,
  monthly_budget BIGINT NOT NULL DEFAULT 5000000,
  alert_threshold INTEGER NOT NULL DEFAULT 80,
  schedules JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Indexes for query performance
CREATE INDEX IF NOT EXISTS idx_departments_company ON public.departments(company_id);
CREATE INDEX IF NOT EXISTS idx_agents_company_dept ON public.agents(company_id, department_id);
CREATE INDEX IF NOT EXISTS idx_projects_company ON public.projects(company_id);
CREATE INDEX IF NOT EXISTS idx_tasks_company_project ON public.tasks(company_id, project_id);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON public.tasks(status);
CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON public.tasks(assignee_agent_id);
CREATE INDEX IF NOT EXISTS idx_task_logs_task ON public.task_logs(task_id);
CREATE INDEX IF NOT EXISTS idx_approvals_company_status ON public.approvals(company_id, status);
CREATE INDEX IF NOT EXISTS idx_ceo_messages_company_status ON public.ceo_messages(company_id, status);
CREATE INDEX IF NOT EXISTS idx_knowledge_company_layer ON public.knowledge(company_id, layer);
CREATE INDEX IF NOT EXISTS idx_skills_company ON public.skills(company_id);

-- Auto-update updated_at trigger
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_tasks_updated_at ON public.tasks;
CREATE TRIGGER trg_tasks_updated_at
  BEFORE UPDATE ON public.tasks
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_knowledge_updated_at ON public.knowledge;
CREATE TRIGGER trg_knowledge_updated_at
  BEFORE UPDATE ON public.knowledge
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_settings_updated_at ON public.company_settings;
CREATE TRIGGER trg_settings_updated_at
  BEFORE UPDATE ON public.company_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Enable Supabase Realtime publication for live Kanban, Chat & Approvals
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.tasks;
    ALTER PUBLICATION supabase_realtime ADD TABLE public.approvals;
    ALTER PUBLICATION supabase_realtime ADD TABLE public.ceo_messages;
    ALTER PUBLICATION supabase_realtime ADD TABLE public.projects;
    ALTER PUBLICATION supabase_realtime ADD TABLE public.agents;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Storage bucket for task outputs and chat attachments
INSERT INTO storage.buckets (id, name, public)
VALUES ('socgo-files', 'socgo-files', false)
ON CONFLICT (id) DO NOTHING;
