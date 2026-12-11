import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../utils/errors.js';
import { broadcastRealtime } from '../utils/realtime.js';
import { zaloRepo } from '../zalo/zaloRepo.js';
import { crmRepo } from './crmRepo.js';

export const crmRouter = Router();

crmRouter.get('/summary', async (_req, res, next) => {
  try {
    const summary = await crmRepo.getSummary();
    res.json({ data: summary });
  } catch (err) {
    next(err);
  }
});

crmRouter.get('/stages', async (_req, res, next) => {
  try {
    const stages = await crmRepo.listStages();
    res.json({ data: stages });
  } catch (err) {
    next(err);
  }
});

crmRouter.patch('/stages/:id', async (req, res, next) => {
  try {
    const updated = await crmRepo.updateStage(req.params.id, {
      name: typeof req.body?.name === 'string' ? req.body.name.trim() : undefined,
      short_name: typeof req.body?.short_name === 'string' ? req.body.short_name.trim() : undefined,
      color: typeof req.body?.color === 'string' ? req.body.color.trim() : undefined,
    });
    broadcastRealtime('crm_customers', 'UPDATE');
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

crmRouter.get('/customers', async (_req, res, next) => {
  try {
    const [customers, stages] = await Promise.all([crmRepo.listCustomers(), crmRepo.listStages()]);
    res.json({ data: customers, stages });
  } catch (err) {
    next(err);
  }
});

const createCustomerSchema = z.object({
  full_name: z.string().trim().min(1, 'Tên khách hàng không được để trống.'),
  phone: z.string().optional().default(''),
  email: z.string().optional().default(''),
  company_name: z.string().optional().default(''),
  customer_type: z.enum(['driver', 'passenger', 'partner', 'enterprise', 'lead']).optional().default('lead'),
  source_channel: z.enum(['zalo', 'email', 'facebook', 'tiktok', 'youtube', 'manual']).optional().default('manual'),
  stage_number: z.number().int().min(1).max(10).optional().default(1),
  assigned_agent_id: z.string().uuid().nullable().optional(),
  zalo_uid: z.string().optional().default(''),
  social_url: z.string().optional().default(''),
  estimated_value: z.number().min(0).optional().default(0),
  tags: z.array(z.string()).optional().default([]),
  category: z.string().optional().default(''),
  notes: z.string().optional().default(''),
  next_follow_up_at: z.string().nullable().optional(),
});

const importCustomersSchema = z.object({
  category: z.string().trim().min(1, 'Tên danh mục dữ liệu không được để trống.'),
  customer_type: z.enum(['driver', 'passenger', 'partner', 'enterprise', 'lead']).optional().default('lead'),
  source_channel: z.enum(['zalo', 'email', 'facebook', 'tiktok', 'youtube', 'manual']).optional().default('manual'),
  stage_number: z.number().int().min(1).max(10).optional().default(1),
  default_label: z.enum(['', 'Hot', 'Warm', 'Cool']).optional().default(''),
  duplicate_mode: z.enum(['skip', 'update']).optional().default('skip'),
  assigned_agent_id: z.string().uuid().nullable().optional(),
  rows: z
    .array(
      z.object({
        full_name: z.string().trim().min(1),
        phone: z.string().optional().default(''),
        email: z.string().optional().default(''),
        company_name: z.string().optional().default(''),
        customer_type: z.enum(['driver', 'passenger', 'partner', 'enterprise', 'lead']).optional(),
        stage_number: z.number().int().min(1).max(10).optional(),
        estimated_value: z.number().min(0).optional(),
        lead_label: z.string().optional().default(''),
        tags: z.array(z.string()).optional().default([]),
        notes: z.string().optional().default(''),
        zalo_uid: z.string().optional().default(''),
        social_url: z.string().optional().default(''),
      })
    )
    .min(1, 'Danh sách import phải có ít nhất 1 khách hàng.')
    .max(2000, 'Tối đa 2000 dòng mỗi lần import.'),
});

crmRouter.post('/customers', async (req, res, next) => {
  try {
    const body = createCustomerSchema.parse(req.body);
    const created = await crmRepo.createCustomer(body);
    broadcastRealtime('crm_customers', 'INSERT', created.id);
    res.status(201).json({ data: created });
  } catch (err) {
    next(err);
  }
});

crmRouter.post('/import', async (req, res, next) => {
  try {
    const body = importCustomersSchema.parse(req.body);
    const result = await crmRepo.importCustomers(body);
    broadcastRealtime('crm_customers', 'INSERT');
    res.status(201).json({ data: result });
  } catch (err) {
    next(err);
  }
});

crmRouter.get('/customers/:id', async (req, res, next) => {
  try {
    const customer = await crmRepo.getCustomer(req.params.id);
    if (!customer) throw new AppError('Không tìm thấy khách hàng.', 404, 'NOT_FOUND');
    const [activities, stages] = await Promise.all([
      crmRepo.listActivities(customer.id),
      crmRepo.listStages(),
    ]);
    res.json({ data: { ...customer, activities, stages } });
  } catch (err) {
    next(err);
  }
});

const LEAD_TAGS = ['hot', 'warm', 'cool'];

const updateCustomerSchema = z
  .object({
    full_name: z.string().trim().min(1, 'Tên khách hàng không được để trống.').max(200),
    phone: z.string().trim().max(40),
    email: z.string().trim().max(200),
    company_name: z.string().trim().max(200),
    customer_type: z.enum(['driver', 'passenger', 'partner', 'enterprise', 'lead']),
    source_channel: z.enum(['zalo', 'email', 'facebook', 'tiktok', 'youtube', 'manual']),
    status: z.enum(['active', 'won', 'lost']),
    stage_number: z.number().int().min(1).max(10),
    assigned_agent_id: z.string().uuid().nullable(),
    zalo_uid: z.string().trim().max(100),
    social_url: z.string().trim().max(500),
    estimated_value: z.number().min(0).max(1e13),
    tags: z.array(z.string().trim().min(1).max(60)).max(50),
    category: z.string().trim().max(120),
    address: z.string().trim().max(300),
    industry: z.string().trim().max(120),
    notes: z.string().max(10000),
    next_follow_up_at: z.string().nullable(),
  })
  .partial();

async function syncZaloConversations(
  updated: { stage_number: number; tags?: string[]; zalo_uid?: string },
  tagsEdited: boolean,
  convs: Awaited<ReturnType<typeof zaloRepo.listConversations>>
): Promise<boolean> {
  if (!updated.zalo_uid) return false;
  const matches = convs.filter((c) => c.peer_id === updated.zalo_uid);
  const leadTag = (updated.tags || []).find((t) => LEAD_TAGS.includes(t.toLowerCase())) || '';
  for (const c of matches) {
    const zPatch: Record<string, unknown> = {};
    if (updated.stage_number !== c.pipeline_stage) zPatch.pipeline_stage = updated.stage_number;
    if (tagsEdited && leadTag !== (c.lead_label || '')) zPatch.lead_label = leadTag;
    if (Object.keys(zPatch).length > 0) {
      await zaloRepo.updateConversation(c.id, zPatch).catch(() => {});
    }
  }
  return matches.length > 0;
}

crmRouter.patch('/customers/:id', async (req, res, next) => {
  try {
    const patch = updateCustomerSchema.parse(req.body || {});
    const updated = await crmRepo.updateCustomer(req.params.id, patch as never, 'Giám đốc');
    if (updated.zalo_uid) {
      const convs = await zaloRepo.listConversations().catch(() => []);
      const touched = await syncZaloConversations(updated, Array.isArray(patch.tags), convs);
      if (touched) broadcastRealtime('zalo_inbox', 'UPDATE');
    }
    broadcastRealtime('crm_customers', 'UPDATE', updated.id);
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

const bulkSchema = z.object({
  ids: z.array(z.string().uuid()).min(1, 'Chưa chọn khách hàng nào.').max(500, 'Tối đa 500 khách mỗi lần.'),
  action: z.enum(['set_label', 'set_stage', 'assign', 'delete']),
  label: z.enum(['', 'Hot', 'Warm', 'Cool']).optional(),
  stage_number: z.number().int().min(1).max(10).optional(),
  assigned_agent_id: z.string().uuid().nullable().optional(),
});

crmRouter.post('/customers/bulk', async (req, res, next) => {
  try {
    const body = bulkSchema.parse(req.body);
    const ids = Array.from(new Set(body.ids));

    if (body.action === 'delete') {
      const removed = await crmRepo.deleteMany(ids);
      broadcastRealtime('crm_customers', 'DELETE');
      res.json({ data: { affected: removed, failed: ids.length - removed } });
      return;
    }
    if (body.action === 'set_label' && body.label === undefined) {
      throw new AppError('Thiếu nhãn cần gắn.', 400, 'BAD_REQUEST');
    }
    if (body.action === 'set_stage' && body.stage_number === undefined) {
      throw new AppError('Thiếu chặng hành trình.', 400, 'BAD_REQUEST');
    }
    if (body.action === 'assign' && body.assigned_agent_id === undefined) {
      throw new AppError('Thiếu AI phụ trách.', 400, 'BAD_REQUEST');
    }

    const customers = await crmRepo.listByIds(ids);
    const convs = customers.some((c) => c.zalo_uid) ? await zaloRepo.listConversations().catch(() => []) : [];
    let affected = 0;
    let failed = ids.length - customers.length;
    let zaloTouched = false;

    for (let i = 0; i < customers.length; i += 5) {
      const chunk = customers.slice(i, i + 5);
      const results = await Promise.all(
        chunk.map(async (c) => {
          try {
            let patch: Record<string, unknown> = {};
            let tagsEdited = false;
            if (body.action === 'set_label') {
              const kept = (c.tags || []).filter((t) => !LEAD_TAGS.includes(t.toLowerCase()));
              patch = { tags: body.label ? [...kept, body.label] : kept };
              tagsEdited = true;
            } else if (body.action === 'set_stage') {
              patch = { stage_number: body.stage_number };
            } else {
              patch = { assigned_agent_id: body.assigned_agent_id ?? null };
            }
            const updated = await crmRepo.updateCustomer(c.id, patch as never, 'Giám đốc (thao tác hàng loạt)');
            if (await syncZaloConversations(updated, tagsEdited, convs)) zaloTouched = true;
            return true;
          } catch {
            return false;
          }
        })
      );
      for (const ok of results) {
        if (ok) affected += 1;
        else failed += 1;
      }
    }

    if (zaloTouched) broadcastRealtime('zalo_inbox', 'UPDATE');
    broadcastRealtime('crm_customers', 'UPDATE');
    res.json({ data: { affected, failed } });
  } catch (err) {
    next(err);
  }
});

const applySuggestionsSchema = z.object({
  items: z
    .array(
      z.object({
        code: z.string().trim().min(1).max(40),
        label: z.enum(['', 'Hot', 'Warm', 'Cool']).optional(),
        stage_number: z.number().int().min(1).max(6).optional(),
        note: z.string().trim().max(500).optional(),
      })
    )
    .min(1, 'Không có đề xuất nào để áp dụng.')
    .max(200, 'Tối đa 200 đề xuất mỗi lần.'),
});

// Giám đốc duyệt đề xuất của AI => mới ghi vào hồ sơ khách (AI không tự sửa CRM)
crmRouter.post('/apply-suggestions', async (req, res, next) => {
  try {
    const body = applySuggestionsSchema.parse(req.body);
    const all = await crmRepo.listCustomers();
    const byCode = new Map(all.map((c) => [c.code.trim().toUpperCase(), c]));
    const convs = all.some((c) => c.zalo_uid) ? await zaloRepo.listConversations().catch(() => []) : [];
    let applied = 0;
    const notFound: string[] = [];
    const failed: string[] = [];
    let zaloTouched = false;

    for (const item of body.items) {
      const c = byCode.get(item.code.toUpperCase());
      if (!c) {
        notFound.push(item.code);
        continue;
      }
      try {
        const patch: Record<string, unknown> = {};
        let tagsEdited = false;
        if (item.label !== undefined) {
          const kept = (c.tags || []).filter((t) => !LEAD_TAGS.includes(t.toLowerCase()));
          patch.tags = item.label ? [...kept, item.label] : kept;
          tagsEdited = true;
        }
        if (item.stage_number !== undefined && item.stage_number !== c.stage_number) {
          patch.stage_number = item.stage_number;
        }
        let updated = c;
        if (Object.keys(patch).length > 0) {
          updated = await crmRepo.updateCustomer(c.id, patch as never, 'AI đề xuất · Giám đốc duyệt');
          if (await syncZaloConversations(updated, tagsEdited, convs)) zaloTouched = true;
        }
        if (item.note) {
          await crmRepo.addActivity({
            customer_id: c.id,
            activity_type: 'note',
            channel: 'ai',
            title: 'AI đề xuất (đã được Giám đốc duyệt)',
            content: item.note,
            actor: 'AI · Giám đốc duyệt',
          });
        }
        applied += 1;
      } catch {
        failed.push(item.code);
      }
    }
    if (zaloTouched) broadcastRealtime('zalo_inbox', 'UPDATE');
    broadcastRealtime('crm_customers', 'UPDATE');
    res.json({ data: { applied, notFound, failed } });
  } catch (err) {
    next(err);
  }
});

crmRouter.get('/duplicates', async (_req, res, next) => {
  try {
    const groups = await crmRepo.findDuplicateGroups();
    res.json({ data: groups });
  } catch (err) {
    next(err);
  }
});

const mergeSchema = z.object({
  primary_id: z.string().uuid(),
  duplicate_ids: z.array(z.string().uuid()).min(1, 'Chọn ít nhất 1 hồ sơ trùng.').max(50),
});

crmRouter.post('/customers/merge', async (req, res, next) => {
  try {
    const body = mergeSchema.parse(req.body);
    const merged = await crmRepo.mergeCustomers(body.primary_id, body.duplicate_ids, 'Giám đốc');
    broadcastRealtime('crm_customers', 'UPDATE', merged.id);
    res.json({ data: merged });
  } catch (err) {
    next(err);
  }
});

crmRouter.delete('/customers/:id', async (req, res, next) => {
  try {
    await crmRepo.deleteCustomer(req.params.id);
    broadcastRealtime('crm_customers', 'DELETE', req.params.id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

const addActivitySchema = z.object({
  activity_type: z.enum(['stage_change', 'call', 'zalo', 'email', 'social', 'note', 'task']).optional().default('note'),
  channel: z.string().optional().default(''),
  title: z.string().trim().min(1, 'Tiêu đề tương tác không được để trống.'),
  content: z.string().optional().default(''),
  actor: z.string().optional().default('Giám đốc'),
});

crmRouter.post('/customers/:id/activities', async (req, res, next) => {
  try {
    const body = addActivitySchema.parse(req.body);
    const act = await crmRepo.addActivity({ customer_id: req.params.id, ...body });
    broadcastRealtime('crm_customers', 'UPDATE', req.params.id);
    res.status(201).json({ data: act });
  } catch (err) {
    next(err);
  }
});

crmRouter.post('/sync', async (_req, res, next) => {
  try {
    const result = await crmRepo.syncFromZaloAndEmail();
    broadcastRealtime('crm_customers', 'INSERT');
    res.json({ data: result });
  } catch (err) {
    next(err);
  }
});
