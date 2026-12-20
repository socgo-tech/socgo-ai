import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { repo } from '../db/index.js';
import { getPool } from '../db/pgClient.js';
import type { Project, Task } from '../types.js';
import { resolveGeminiApiKey } from '../routes/settings.js';
import { uploadRefToPath } from '../utils/uploadRefs.js';
import { resolveTaskOutputMode, verifyTaskCompletionEvidence } from '../policy/taskVerification.js';
import {
  loadTaskChannelEvidencesForGate,
  resolveLatestTaskRunBinding,
} from '../policy/taskEvidenceLoader.js';

export type AssetKind = 'video' | 'anh' | 'bai_viet' | 'kich_ban' | 'prompt';

export interface AssetRecord {
  id: string;
  company_id: string;
  kind: AssetKind;
  title: string;
  description: string;
  file_path: string;
  content_text: string;
  duration_sec: number | null;
  size_bytes: number | null;
  channel: string;
  tags: string[];
  source_task_id: string | null;
  source_project_id: string | null;
  source_task_code?: string | null;
  source_project_code?: string | null;
  source_project_name?: string | null;
  created_by_agent: string;
  tool_used: string;
  approved: boolean;
  is_prompt_template: boolean;
  reuse_count: number;
  content_hash: string;
  created_at: string;
  updated_at: string;
}

export interface AssetFilter {
  kind?: AssetKind | '';
  tag?: string;
  channel?: string;
  q?: string;
  date_from?: string;
  date_to?: string;
  prompt_only?: boolean;
  limit?: number;
}

function normalizeVi(s: string): string {
  return (s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .trim();
}

function sha256(input: Buffer | string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function detectChannel(text: string): string {
  const n = normalizeVi(text);
  if (n.includes('fanpage') || n.includes('facebook')) return 'fanpage';
  if (n.includes('zalo')) return 'zalo';
  if (n.includes('tiktok')) return 'tiktok';
  if (n.includes('youtube') || n.includes('shorts')) return 'youtube';
  if (n.includes('email') || n.includes('gmail')) return 'email';
  return 'general';
}

function detectTool(executor: string | null | undefined, text: string): string {
  const ex = (executor || '').toLowerCase();
  const n = normalizeVi(text);
  if (ex === 'flow' || n.includes('veo 3') || n.includes('ai flow') || n.includes('scenebuilder')) return 'Flow';
  if (ex === 'gemini' || n.includes('gemini')) return 'Gemini';
  if (ex === 'chatgpt' || ex === 'codex') return 'ChatGPT';
  if (ex === 'zalo') return 'Zalo';
  if (ex === 'email') return 'Email';
  return 'Claude';
}

function fallbackTagsAndTitle(rawTitle: string, text: string, kind: AssetKind, channel: string): { title: string; tags: string[] } {
  const cleanTitle = (rawTitle || 'Tài sản SocGO').replace(/^\[.*?\]\s*/, '').trim().slice(0, 120);
  const n = normalizeVi(`${rawTitle} ${text.slice(0, 800)}`);
  const tags = new Set<string>();
  if (channel && channel !== 'general') tags.add(channel);
  if (kind === 'video') tags.add('video');
  if (kind === 'anh') tags.add('hinh-anh');
  if (kind === 'kich_ban') tags.add('kich-ban');
  if (kind === 'prompt') tags.add('prompt-mau');
  if (kind === 'bai_viet') tags.add('noi-dung');

  const dict: [string, string][] = [
    ['tet', 'tet'],
    ['giang sinh', 'giang-sinh'],
    ['noel', 'giang-sinh'],
    ['tai xe', 'tai-xe'],
    ['hanh khach', 'hanh-khach'],
    ['doi tac', 'doi-tac'],
    ['khuyen mai', 'khuyen-mai'],
    ['dat xe', 'dat-xe'],
    ['socgo', 'socgo'],
    ['nhan vat', 'nhan-vat'],
    ['flow', 'flow-veo'],
    ['veo', 'flow-veo'],
    ['tuyen dung', 'tuyen-dung'],
    ['taxi', 'taxi-htx'],
  ];
  for (const [needle, tag] of dict) {
    if (n.includes(needle)) tags.add(tag);
    if (tags.size >= 6) break;
  }
  while (tags.size < 3) {
    if (!tags.has('socgo')) tags.add('socgo');
    else if (!tags.has('marketing')) tags.add('marketing');
    else tags.add(kind);
  }
  return { title: cleanTitle, tags: Array.from(tags).slice(0, 6) };
}

/**
 * Dùng model rẻ (Gemini 2.0 Flash) tự đặt tiêu đề gọn & 3–6 nhãn; fallback tức thì nếu chưa cấu hình API key.
 */
async function autoTitleAndTag(
  rawTitle: string,
  snippet: string,
  kind: AssetKind,
  channel: string
): Promise<{ title: string; tags: string[]; description: string }> {
  const fb = fallbackTagsAndTitle(rawTitle, snippet, kind, channel);
  const descFallback = snippet.replace(/\s+/g, ' ').trim().slice(0, 180);
  try {
    const settings = await repo.getSettings().catch(() => null);
    const apiKey = settings ? resolveGeminiApiKey(settings) : '';
    if (!apiKey) return { ...fb, description: descFallback };

    const prompt = [
      'Hãy đặt tiêu đề tiếng Việt thật gọn (<= 75 ký tự), mô tả ngắn (<= 140 ký tự) và 3 đến 6 nhãn (tags dạng slug không dấu hoặc từ ngắn: chủ đề, kênh, chiến dịch, nhân vật) cho tài sản sau.',
      `Loại: ${kind} | Kênh: ${channel}`,
      `Tiêu đề gốc: ${rawTitle}`,
      `Nội dung tóm tắt: ${snippet.slice(0, 900)}`,
      'Chỉ trả về JSON: {"title":"...","description":"...","tags":["tag1","tag2","tag3"]}',
    ].join('\n');

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash-lite:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.2, maxOutputTokens: 220 },
        }),
        signal: ctrl.signal,
      }
    ).finally(() => clearTimeout(timer));

    if (!resp.ok) return { ...fb, description: descFallback };
    const data = (await resp.json()) as {
      candidates?: { content?: { parts?: { text?: string }[] } }[];
    };
    const raw = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const m = /\{[\s\S]*\}/.exec(raw);
    if (!m) return { ...fb, description: descFallback };
    const parsed = JSON.parse(m[0]) as { title?: string; description?: string; tags?: string[] };
    const cleanTags = Array.isArray(parsed.tags)
      ? parsed.tags
          .map((t) => String(t || '').trim().toLowerCase().slice(0, 32))
          .filter(Boolean)
          .slice(0, 6)
      : fb.tags;
    return {
      title: (parsed.title || fb.title).trim().slice(0, 120),
      description: (parsed.description || descFallback).trim().slice(0, 200),
      tags: cleanTags.length >= 3 ? cleanTags : fb.tags,
    };
  } catch {
    return { ...fb, description: descFallback };
  }
}

export const assetRepo = {
  async list(filter: AssetFilter = {}): Promise<AssetRecord[]> {
    const conds: string[] = ['a.company_id = $1'];
    const params: unknown[] = [config.defaultCompanyId];
    let idx = 2;

    if (filter.kind) {
      conds.push(`a.kind = $${idx++}`);
      params.push(filter.kind);
    }
    if (filter.channel) {
      conds.push(`a.channel = $${idx++}`);
      params.push(filter.channel);
    }
    if (filter.tag) {
      conds.push(`$${idx++} = ANY(a.tags)`);
      params.push(filter.tag.toLowerCase());
    }
    if (filter.prompt_only) {
      conds.push(`(a.kind = 'prompt' OR a.is_prompt_template = true)`);
    }
    if (filter.date_from) {
      conds.push(`a.created_at >= $${idx++}::date`);
      params.push(filter.date_from);
    }
    if (filter.date_to) {
      conds.push(`a.created_at < ($${idx++}::date + interval '1 day')`);
      params.push(filter.date_to);
    }
    if (filter.q && filter.q.trim()) {
      const pattern = `%${filter.q.trim()}%`;
      conds.push(
        `(a.title ILIKE $${idx} OR a.description ILIKE $${idx} OR a.content_text ILIKE $${idx} OR array_to_string(a.tags, ' ') ILIKE $${idx})`
      );
      params.push(pattern);
      idx += 1;
    }

    const lim = Math.min(200, Math.max(1, Number(filter.limit) || 100));
    params.push(lim);

    const { rows } = await getPool().query<AssetRecord>(
      `SELECT a.*,
              t.code AS source_task_code,
              p.code AS source_project_code,
              p.name AS source_project_name
         FROM public.assets a
         LEFT JOIN public.tasks t ON t.id = a.source_task_id
         LEFT JOIN public.projects p ON p.id = a.source_project_id
        WHERE ${conds.join(' AND ')}
        ORDER BY a.created_at DESC
        LIMIT $${idx}`,
      params
    );
    return rows;
  },

  async getById(id: string): Promise<AssetRecord | null> {
    const { rows } = await getPool().query<AssetRecord>(
      `SELECT a.*,
              t.code AS source_task_code,
              p.code AS source_project_code,
              p.name AS source_project_name
         FROM public.assets a
         LEFT JOIN public.tasks t ON t.id = a.source_task_id
         LEFT JOIN public.projects p ON p.id = a.source_project_id
        WHERE a.company_id = $1 AND a.id = $2`,
      [config.defaultCompanyId, id]
    );
    return rows[0] || null;
  },

  async create(input: {
    kind: AssetKind;
    title: string;
    description?: string;
    file_path?: string;
    content_text?: string;
    duration_sec?: number | null;
    size_bytes?: number | null;
    channel?: string;
    tags?: string[];
    source_task_id?: string | null;
    source_project_id?: string | null;
    created_by_agent?: string;
    tool_used?: string;
    approved?: boolean;
    is_prompt_template?: boolean;
    content_hash: string;
  }): Promise<AssetRecord | null> {
    const cleanTags = Array.from(
      new Set((input.tags || []).map((t) => t.trim().toLowerCase()).filter(Boolean))
    ).slice(0, 12);
    const { rows } = await getPool().query<AssetRecord>(
      `INSERT INTO public.assets (
         company_id, kind, title, description, file_path, content_text,
         duration_sec, size_bytes, channel, tags, source_task_id, source_project_id,
         created_by_agent, tool_used, approved, is_prompt_template, content_hash
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
       ON CONFLICT (company_id, content_hash) DO NOTHING
       RETURNING *`,
      [
        config.defaultCompanyId,
        input.kind,
        input.title.slice(0, 180),
        (input.description || '').slice(0, 400),
        input.file_path || '',
        input.content_text || '',
        input.duration_sec ?? null,
        input.size_bytes ?? null,
        input.channel || 'general',
        cleanTags,
        input.source_task_id ?? null,
        input.source_project_id ?? null,
        input.created_by_agent || '',
        input.tool_used || '',
        input.approved ?? true,
        input.is_prompt_template ?? false,
        input.content_hash,
      ]
    );
    return rows[0] || null;
  },

  async update(
    id: string,
    patch: Partial<{
      title: string;
      description: string;
      tags: string[];
      channel: string;
      approved: boolean;
      is_prompt_template: boolean;
    }>
  ): Promise<AssetRecord | null> {
    const sets: string[] = [];
    const params: unknown[] = [];
    let idx = 1;
    if (patch.title !== undefined) {
      sets.push(`title = $${idx++}`);
      params.push(patch.title.trim().slice(0, 180));
    }
    if (patch.description !== undefined) {
      sets.push(`description = $${idx++}`);
      params.push(patch.description.trim().slice(0, 400));
    }
    if (patch.tags !== undefined) {
      const clean = Array.from(new Set(patch.tags.map((t) => t.trim().toLowerCase()).filter(Boolean))).slice(0, 12);
      sets.push(`tags = $${idx++}`);
      params.push(clean);
    }
    if (patch.channel !== undefined) {
      sets.push(`channel = $${idx++}`);
      params.push(patch.channel.trim() || 'general');
    }
    if (patch.approved !== undefined) {
      sets.push(`approved = $${idx++}`);
      params.push(Boolean(patch.approved));
    }
    if (patch.is_prompt_template !== undefined) {
      sets.push(`is_prompt_template = $${idx++}`);
      params.push(Boolean(patch.is_prompt_template));
    }
    if (sets.length === 0) return this.getById(id);

    sets.push('updated_at = now()');
    params.push(config.defaultCompanyId, id);
    const { rows } = await getPool().query<AssetRecord>(
      `UPDATE public.assets
          SET ${sets.join(', ')}
        WHERE company_id = $${idx++} AND id = $${idx}
        RETURNING *`,
      params
    );
    return rows[0] || null;
  },

  async remove(id: string): Promise<boolean> {
    const { rowCount } = await getPool().query(
      `DELETE FROM public.assets WHERE company_id = $1 AND id = $2`,
      [config.defaultCompanyId, id]
    );
    return (rowCount || 0) > 0;
  },

  async incrementReuse(id: string): Promise<AssetRecord | null> {
    const { rows } = await getPool().query<AssetRecord>(
      `UPDATE public.assets
          SET reuse_count = reuse_count + 1, updated_at = now()
        WHERE company_id = $1 AND id = $2
        RETURNING *`,
      [config.defaultCompanyId, id]
    );
    return rows[0] || null;
  },

  /**
   * Tìm tối đa `limit` tài sản liên quan nhất cho prompt CEO hoặc nhân viên AI (gọn nhẹ, không đưa nội dung dài).
   */
  async findRelevant(queryText: string, limit = 3): Promise<
    {
      id: string;
      kind: AssetKind;
      title: string;
      tags: string[];
      file_path: string;
      channel: string;
      tool_used: string;
      is_prompt_template: boolean;
      reuse_count: number;
    }[]
  > {
    const all = await this.list({ limit: 80 });
    if (all.length === 0) return [];
    const tokens = normalizeVi(queryText)
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2);

    const scored = all
      .filter((a) => a.approved)
      .map((a) => {
        const hay = normalizeVi(`${a.title} ${a.description} ${(a.tags || []).join(' ')} ${a.channel} ${a.kind}`);
        let score = 0;
        for (const tk of tokens) {
          if (hay.includes(tk)) score += 2;
        }
        if (a.is_prompt_template && (hay.includes('video') || tokens.includes('video') || tokens.includes('flow'))) {
          score += 3;
        }
        return { asset: a, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || b.asset.reuse_count - a.asset.reuse_count)
      .slice(0, limit);

    return scored.map(({ asset }) => ({
      id: asset.id,
      kind: asset.kind,
      title: asset.title,
      tags: asset.tags,
      file_path: asset.file_path,
      channel: asset.channel,
      tool_used: asset.tool_used,
      is_prompt_template: asset.is_prompt_template,
      reuse_count: asset.reuse_count,
    }));
  },

  /**
   * Tự lưu mọi file (video/ảnh) và nội dung đầu ra khi phiếu được nghiệm thu Đạt. Không lưu trùng nhờ SHA-256.
   */
  async saveFromApprovedTask(task: Task, project: Project | null, agentName: string): Promise<AssetRecord[]> {
    // Step 07.1 & Hotfix 07.4a (F03, F04, H02, H04): Never save uncompleted, unverified-run, or evidence-failed outputs to Asset Library
    if (task.status !== 'COMPLETED') return [];
    const runBinding = await resolveLatestTaskRunBinding(task.id);
    if (!runBinding.ok) return [];
    const outputMode = resolveTaskOutputMode(task);
    const channelCheck = await loadTaskChannelEvidencesForGate(task.id, outputMode);
    const evidence = verifyTaskCompletionEvidence(task, {
      channelEvidences: channelCheck.evidences,
      expectedTargets: channelCheck.expectedTargets,
      expectedTargetCount: channelCheck.expectedTargetCount,
      evidenceLookupError: channelCheck.lookupError,
      missingApprovalManifest: channelCheck.missingApprovalManifest,
      manifestOutputMode: channelCheck.manifestOutputMode,
    });
    if (!evidence.passed) return [];

    const saved: AssetRecord[] = [];
    const combinedContext = `${task.title} ${task.goal || ''} ${project?.name || ''}`;
    const channel = detectChannel(combinedContext);
    const toolUsed = detectTool(task.executor, `${task.title} ${task.output_text || ''}`);

    // 1. Lưu các file media (video / ảnh)
    const files = Array.isArray(task.output_files) ? task.output_files : [];
    for (const f of files) {
      if (!f || typeof f !== 'string') continue;
      const lower = f.toLowerCase();
      const isVideo = /\.(mp4|mov|webm|m4v)(\?|$)/.test(lower);
      const isImage = /\.(png|jpe?g|webp|gif)(\?|$)/.test(lower);
      if (!isVideo && !isImage) continue;

      const kind: AssetKind = isVideo ? 'video' : 'anh';
      let sizeBytes: number | null = null;
      let hashInput: Buffer | string = `${kind}:${f}`;
      try {
        const localPath = uploadRefToPath(f);
        if (localPath && fs.existsSync(localPath)) {
          const stat = fs.statSync(localPath);
          sizeBytes = stat.size;
          if (stat.size <= 35 * 1024 * 1024) {
            hashInput = fs.readFileSync(localPath);
          } else {
            hashInput = `${kind}:${path.basename(localPath)}:${stat.size}`;
          }
        }
      } catch {
        // keep path hash fallback
      }

      const contentHash = sha256(hashInput);
      const meta = await autoTitleAndTag(
        task.title,
        `${task.goal || ''} ${(task.output_text || '').slice(0, 400)}`,
        kind,
        channel
      );
      const durMatch = /(\d{1,3})\s*(?:giây|giay|s\b)/i.exec(`${task.title} ${task.goal || ''}`);
      const durationSec = isVideo && durMatch ? Math.min(300, Number(durMatch[1])) : null;

      const created = await this.create({
        kind,
        title: meta.title,
        description: meta.description,
        file_path: f,
        content_text: '',
        duration_sec: durationSec,
        size_bytes: sizeBytes,
        channel,
        tags: meta.tags,
        source_task_id: task.id,
        source_project_id: task.project_id ?? null,
        created_by_agent: agentName,
        tool_used: toolUsed,
        approved: true,
        is_prompt_template: false,
        content_hash: contentHash,
      });
      if (created) saved.push(created);
    }

    // 2. Lưu nội dung chữ (bài viết / kịch bản / prompt mẫu Flow) nếu đủ dài và có giá trị dùng lại
    const outText = (task.output_text || '').trim();
    if (outText.length >= 80) {
      const normTitle = normalizeVi(`${task.title} ${task.goal || ''}`);
      const normOut = normalizeVi(outText.slice(0, 1200));
      const isFlowPrompt =
        (normTitle.includes('prompt') || normOut.includes('prompt') || normOut.includes('veo 3') || normOut.includes('canh 1')) &&
        (normTitle.includes('video') || normTitle.includes('flow') || normOut.includes('flow') || normOut.includes('veo'));
      const isScript = !isFlowPrompt && (normTitle.includes('kich ban') || normOut.includes('canh 1'));
      const isArticle =
        !isFlowPrompt &&
        !isScript &&
        (normTitle.includes('bai') ||
          normTitle.includes('fanpage') ||
          normTitle.includes('caption') ||
          normTitle.includes('content') ||
          normTitle.includes('tin nhan') ||
          normTitle.includes('email') ||
          normTitle.includes('viet'));

      if (isFlowPrompt || isScript || isArticle) {
        const kind: AssetKind = isFlowPrompt ? 'prompt' : isScript ? 'kich_ban' : 'bai_viet';
        const contentHash = sha256(`${kind}:${outText.replace(/\s+/g, ' ').trim()}`);
        const meta = await autoTitleAndTag(task.title, outText, kind, channel);
        const created = await this.create({
          kind,
          title: meta.title,
          description: meta.description,
          file_path: '',
          content_text: outText.slice(0, 20000),
          duration_sec: null,
          size_bytes: Buffer.byteLength(outText, 'utf8'),
          channel,
          tags: isFlowPrompt ? Array.from(new Set([...meta.tags, 'prompt-mau', 'flow-veo'])) : meta.tags,
          source_task_id: task.id,
          source_project_id: task.project_id ?? null,
          created_by_agent: agentName,
          tool_used: toolUsed,
          approved: true,
          is_prompt_template: isFlowPrompt,
          content_hash: contentHash,
        });
        if (created) saved.push(created);
      }
    }

    return saved;
  },
};
