import { Router } from 'express';
import { z } from 'zod';
import { repo } from '../db/index.js';
import type { KnowledgeLayer, ProcessUpgradeStatus } from '../types.js';
import { AppError } from '../utils/errors.js';
import { broadcastRealtime } from '../utils/realtime.js';

export const knowledgeRouter = Router();

const knowledgeLayers = ['ceo', 'company', 'project', 'agent', 'task', 'shared', 'process'] as const;

const createKnowledgeSchema = z.object({
  project_id: z.string().uuid().nullable().optional(),
  projectId: z.string().uuid().nullable().optional(),
  layer: z.enum(knowledgeLayers).default('shared'),
  title: z.string().trim().min(1, 'Tiêu đề tri thức không được để trống.'),
  content: z.string().trim().min(1, 'Nội dung tri thức không được để trống.'),
  tags: z.array(z.string()).optional().default([]),
  version: z.number().int().min(1).optional().default(1),
  verified: z.boolean().optional().default(true),
  department_code: z.string().nullable().optional(),
  task_category: z.string().nullable().optional(),
  usage_score: z.number().int().min(0).optional(),
  source_plan_code: z.string().nullable().optional(),
});

const updateKnowledgeSchema = createKnowledgeSchema.partial();

const createSkillSchema = z.object({
  name: z.string().trim().min(1, 'Tên kỹ năng không được để trống.'),
  description: z.string().optional().default(''),
  steps: z.string().optional().default(''),
  tools: z.array(z.string()).optional().default([]),
  quality_standard: z.string().optional().default(''),
  qualityStandard: z.string().optional(),
  output_template: z.string().optional().default(''),
  outputTemplate: z.string().optional(),
  version: z.number().int().min(1).optional().default(1),
  department_code: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,39}$/).nullable().optional(),
  departmentCode: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,39}$/).nullable().optional(),
  usage_count: z.number().int().min(0).optional().default(0),
});

const updateSkillSchema = createSkillSchema.partial();

knowledgeRouter.get('/knowledge', async (req, res, next) => {
  try {
    const layer =
      typeof req.query.layer === 'string' && (knowledgeLayers as readonly string[]).includes(req.query.layer)
        ? (req.query.layer as KnowledgeLayer)
        : undefined;
    const projectId =
      typeof req.query.projectId === 'string' && req.query.projectId ? req.query.projectId : undefined;
    const q = typeof req.query.q === 'string' && req.query.q ? req.query.q : undefined;

    const items = await repo.listKnowledge({ layer, projectId, q });
    res.json({ data: items });
  } catch (err) {
    next(err);
  }
});

knowledgeRouter.post('/knowledge', async (req, res, next) => {
  try {
    const body = createKnowledgeSchema.parse(req.body);
    const created = await repo.createKnowledge({
      project_id: body.project_id ?? body.projectId ?? null,
      layer: body.layer,
      title: body.title,
      content: body.content,
      tags: body.tags,
      version: body.version,
      verified: body.verified,
      department_code: body.department_code ?? null,
      task_category: body.task_category ?? null,
      usage_score: body.usage_score ?? 0,
      source_plan_code: body.source_plan_code ?? null,
    });
    broadcastRealtime('knowledge', 'INSERT', created.id);
    res.status(201).json({ data: created });
  } catch (err) {
    next(err);
  }
});

knowledgeRouter.patch('/knowledge/:id', async (req, res, next) => {
  try {
    const body = updateKnowledgeSchema.parse(req.body);
    const patch: Record<string, unknown> = {};
    if (body.layer !== undefined) patch.layer = body.layer;
    if (body.title !== undefined) patch.title = body.title;
    if (body.content !== undefined) patch.content = body.content;
    if (body.tags !== undefined) patch.tags = body.tags;
    if (body.version !== undefined) patch.version = body.version;
    if (body.verified !== undefined) patch.verified = body.verified;
    if (body.project_id !== undefined || body.projectId !== undefined) {
      patch.project_id = body.project_id ?? body.projectId ?? null;
    }

    const updated = await repo.updateKnowledge(req.params.id, patch);
    broadcastRealtime('knowledge', 'UPDATE', updated.id);
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

knowledgeRouter.get('/skills', async (_req, res, next) => {
  try {
    const items = await repo.listSkills();
    res.json({ data: items });
  } catch (err) {
    next(err);
  }
});

knowledgeRouter.post('/skills', async (req, res, next) => {
  try {
    const body = createSkillSchema.parse(req.body);
    const created = await repo.createSkill({
      name: body.name,
      description: body.description,
      steps: body.steps,
      tools: body.tools,
      quality_standard: body.qualityStandard ?? body.quality_standard,
      output_template: body.outputTemplate ?? body.output_template,
      version: body.version,
      department_code: body.departmentCode ?? body.department_code ?? null,
      usage_count: body.usage_count,
    });
    broadcastRealtime('skills', 'INSERT', created.id);
    res.status(201).json({ data: created });
  } catch (err) {
    next(err);
  }
});

knowledgeRouter.patch('/skills/:id', async (req, res, next) => {
  try {
    const body = updateSkillSchema.parse(req.body);
    const patch: Record<string, unknown> = {};
    if (body.name !== undefined) patch.name = body.name;
    if (body.description !== undefined) patch.description = body.description;
    if (body.steps !== undefined) patch.steps = body.steps;
    if (body.tools !== undefined) patch.tools = body.tools;
    if (body.quality_standard !== undefined || body.qualityStandard !== undefined) {
      patch.quality_standard = body.qualityStandard ?? body.quality_standard;
    }
    if (body.output_template !== undefined || body.outputTemplate !== undefined) {
      patch.output_template = body.outputTemplate ?? body.output_template;
    }
    if (body.version !== undefined) patch.version = body.version;
    if (body.department_code !== undefined || body.departmentCode !== undefined) {
      patch.department_code = body.departmentCode ?? body.department_code ?? null;
    }
    const updated = await repo.updateSkill(req.params.id, patch);
    broadcastRealtime('skills', 'UPDATE', updated.id);
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

// Process Upgrade Proposals (continuous learning loop)
knowledgeRouter.get('/upgrades', async (req, res, next) => {
  try {
    const status =
      typeof req.query.status === 'string' && ['pending', 'approved', 'rejected'].includes(req.query.status)
        ? (req.query.status as ProcessUpgradeStatus)
        : undefined;
    const items = await repo.listProcessUpgrades(status);
    res.json({ data: items });
  } catch (err) {
    next(err);
  }
});

const decideUpgradeSchema = z.object({
  status: z.enum(['approved', 'rejected']),
  director_note: z.string().optional().default(''),
});

knowledgeRouter.post('/upgrades/:id/decide', async (req, res, next) => {
  try {
    const existing = await repo.getProcessUpgrade(req.params.id);
    if (!existing) throw new AppError('Không tìm thấy đề xuất nâng cấp quy trình.', 404, 'NOT_FOUND');
    const body = decideUpgradeSchema.parse(req.body);
    const updated = await repo.updateProcessUpgrade(existing.id, {
      status: body.status,
      director_note: body.director_note,
      decided_at: new Date().toISOString(),
    });

    if (body.status === 'approved' && existing.knowledge_id) {
      const list = await repo.listKnowledge({ layer: 'process' });
      const linked = list.find((k) => k.id === existing.knowledge_id);
      if (linked) {
        await repo.updateKnowledge(linked.id, {
          verified: true,
          usage_score: (linked.usage_score || 0) + 5,
        });
        broadcastRealtime('knowledge', 'UPDATE', linked.id);
      }
    }

    broadcastRealtime('process_upgrades', 'UPDATE', updated.id);
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});
