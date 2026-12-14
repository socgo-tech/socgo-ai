import { getPool } from '../db/pgClient.js';
import { config } from '../config.js';
import { repo } from '../db/index.js';
import { resolveGeminiApiKey, resolveOpenAiApiKey } from '../routes/settings.js';
import { logInfo, logWarn } from '../utils/logger.js';

export type CeoMemoryCategory =
  | 'hard_rule'
  | 'director_preference'
  | 'entity_fact'
  | 'decision_log'
  | 'lesson_learned';

export type CeoMemoryStatus = 'active' | 'superseded' | 'archived';

export interface CeoMemory {
  id: string;
  company_id: string;
  project_id: string | null;
  category: CeoMemoryCategory;
  title: string;
  content: string;
  tags: string[];
  importance: number;
  pinned: boolean;
  status: CeoMemoryStatus;
  superseded_by: string | null;
  source_message_id: string | null;
  hit_count: number;
  last_used_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CeoMemorySummary {
  id: string;
  company_id: string;
  thread_key: string;
  project_id: string | null;
  summary: string;
  open_commitments: string;
  key_decisions: string;
  message_count: number;
  last_message_id: string | null;
  last_message_at: string | null;
  updated_at: string;
}

export interface CeoMemoryContextPayload {
  coreRules: Array<{ id: string; category: CeoMemoryCategory; title: string; content: string; pinned: boolean }>;
  relevantMemories: Array<{
    id: string;
    category: CeoMemoryCategory;
    title: string;
    content: string;
    importance: number;
    pinned: boolean;
  }>;
  threadSummary: {
    summary: string;
    open_commitments: string;
    key_decisions: string;
    message_count: number;
    updated_at: string;
  } | null;
  companySummary: {
    summary: string;
    open_commitments: string;
    key_decisions: string;
  } | null;
}

const VALID_CATEGORIES = new Set<CeoMemoryCategory>([
  'hard_rule',
  'director_preference',
  'entity_fact',
  'decision_log',
  'lesson_learned',
]);

const DEFAULT_COMPANY_ID = config.defaultCompanyId;

const STOPWORDS = new Set([
  'cua', 'cho', 'voi', 'trong', 'nhung', 'cac', 'nay', 'kia', 'mot', 'hai', 'ba',
  'anh', 'em', 'toi', 'minh', 'ban', 'giam', 'doc', 'ceo', 'socgo', 'khong', 'duoc',
  'phai', 'can', 'lam', 'viec', 'khi', 'neu', 'thi', 'van', 'dang', 'hay', 'nhe',
  'nha', 'nua', 'roi', 'xong', 'vao', 'len', 'ra', 'di', 've', 'den', 'tai', 'theo',
]);

export function normalizeVi(text: string): string {
  return (text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(text: string): string[] {
  return normalizeVi(text)
    .split(' ')
    .filter((w) => w.length >= 2 && !STOPWORDS.has(w));
}

function jaccardSimilarity(a: string, b: string): number {
  const sa = new Set(tokenize(a));
  const sb = new Set(tokenize(b));
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const t of sa) if (sb.has(t)) inter++;
  const union = sa.size + sb.size - inter;
  return union > 0 ? inter / union : 0;
}

export function isSystemMonitorNoise(content: string): boolean {
  const s = (content || '').trim();
  return (
    s.startsWith('⚠️ **[Giám sát CEO]**') ||
    s.startsWith('⚠️ [Giám sát CEO]') ||
    s.startsWith('[Giám sát CEO]')
  );
}

/** Gọi LLM nhanh (Gemini hoặc OpenAI) trả về chuỗi JSON */
async function callFastJsonLlm(systemPrompt: string, userPrompt: string): Promise<string | null> {
  try {
    const settings = await repo.getSettings();
    const geminiKey = resolveGeminiApiKey(settings);
    const openaiKey = resolveOpenAiApiKey(settings);

    if (geminiKey) {
      const model = settings.gemini_text_model || 'gemini-2.5-flash';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(geminiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: {
            temperature: 0.15,
            responseMimeType: 'application/json',
            maxOutputTokens: 1400,
          },
        }),
        signal: AbortSignal.timeout(25_000),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const text = json.candidates?.[0]?.content?.parts?.[0]?.text;
        if (text && text.trim()) return text.trim();
      }
    }

    if (openaiKey) {
      const baseUrl = (settings.openai_base_url || 'https://api.openai.com/v1').replace(/\/+$/, '');
      const model = settings.openai_model || 'gpt-4o-mini';
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${openaiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.15,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          max_tokens: 1400,
        }),
        signal: AbortSignal.timeout(25_000),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const text = json.choices?.[0]?.message?.content;
        if (text && text.trim()) return text.trim();
      }
    }
  } catch (err) {
    logWarn('callFastJsonLlm lỗi nhẹ (bỏ qua không chặn luồng chính)', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return null;
}

function safeParseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    return JSON.parse(cleaned) as T;
  } catch {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(raw.slice(start, end + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

export async function listCeoMemories(opts: {
  companyId?: string;
  category?: string;
  status?: CeoMemoryStatus | 'all';
  search?: string;
  projectId?: string;
  limit?: number;
} = {}): Promise<CeoMemory[]> {
  const companyId = opts.companyId || DEFAULT_COMPANY_ID;
  const conditions: string[] = ['company_id = $1'];
  const params: unknown[] = [companyId];
  let idx = 2;

  if (opts.status && opts.status !== 'all') {
    conditions.push(`status = $${idx++}`);
    params.push(opts.status);
  } else if (!opts.status) {
    conditions.push(`status = 'active'`);
  }

  if (opts.category && VALID_CATEGORIES.has(opts.category as CeoMemoryCategory)) {
    conditions.push(`category = $${idx++}`);
    params.push(opts.category);
  }

  if (opts.projectId) {
    conditions.push(`(project_id = $${idx++} OR project_id IS NULL)`);
    params.push(opts.projectId);
  }

  if (opts.search && opts.search.trim()) {
    conditions.push(`(title ILIKE $${idx} OR content ILIKE $${idx})`);
    params.push(`%${opts.search.trim()}%`);
    idx++;
  }

  const limit = Math.min(Math.max(Number(opts.limit) || 100, 1), 300);
  params.push(limit);

  const res = await getPool()
    .query<CeoMemory>(
      `SELECT *
         FROM public.ceo_memories
        WHERE ${conditions.join(' AND ')}
        ORDER BY pinned DESC, importance DESC, hit_count DESC, updated_at DESC
        LIMIT $${idx}`,
      params
    )
    .catch(() => ({ rows: [] as CeoMemory[] }));
  return res.rows;
}

export async function listCeoMemorySummaries(companyId = DEFAULT_COMPANY_ID): Promise<CeoMemorySummary[]> {
  const res = await getPool()
    .query<CeoMemorySummary>(
      `SELECT *
         FROM public.ceo_memory_summaries
        WHERE company_id = $1
        ORDER BY (thread_key = 'company') DESC, updated_at DESC
        LIMIT 30`,
      [companyId]
    )
    .catch(() => ({ rows: [] as CeoMemorySummary[] }));
  return res.rows;
}

export async function createOrUpsertCeoMemory(input: {
  companyId?: string;
  projectId?: string | null;
  category: CeoMemoryCategory;
  title: string;
  content: string;
  tags?: string[];
  importance?: number;
  pinned?: boolean;
  sourceMessageId?: string | null;
  supersedesIds?: string[];
}): Promise<{ memory: CeoMemory; supersededCount: number }> {
  const companyId = input.companyId || DEFAULT_COMPANY_ID;
  const title = input.title.trim().slice(0, 160);
  const content = input.content.trim().slice(0, 1200);
  const importance = Math.min(5, Math.max(1, Math.round(Number(input.importance) || 3)));
  const tags = Array.isArray(input.tags)
    ? Array.from(new Set(input.tags.map((t) => t.trim()).filter(Boolean))).slice(0, 8)
    : [];

  // Tìm các ký ức trùng hoặc gần trùng trong cùng danh mục để tự ghi đè (superseded)
  const existing = await getPool()
    .query<CeoMemory>(
      `SELECT * FROM public.ceo_memories
        WHERE company_id = $1 AND status = 'active' AND category = $2
        ORDER BY updated_at DESC
        LIMIT 60`,
      [companyId, input.category]
    )
    .then((r) => r.rows)
    .catch(() => [] as CeoMemory[]);

  const toSupersede = new Set<string>(
    (input.supersedesIds || []).filter((id) => typeof id === 'string' && id.length >= 32)
  );
  let inheritPinned = Boolean(input.pinned);
  const normNewTitle = normalizeVi(title);
  const newFull = `${title} ${content}`;

  for (const old of existing) {
    const normOldTitle = normalizeVi(old.title);
    const sim = jaccardSimilarity(newFull, `${old.title} ${old.content}`);
    if (normOldTitle === normNewTitle || sim >= 0.62) {
      // Nếu nội dung gần như giống hệt → chỉ cập nhật updated_at & importance thay vì nhân bản
      if (sim >= 0.85 && normalizeVi(old.content) === normalizeVi(content)) {
        const bumped = await getPool().query<CeoMemory>(
          `UPDATE public.ceo_memories
              SET importance = GREATEST(importance, $2),
                  pinned = pinned OR $3,
                  updated_at = NOW()
            WHERE id = $1
            RETURNING *`,
          [old.id, importance, inheritPinned]
        );
        return { memory: bumped.rows[0], supersededCount: 0 };
      }
      toSupersede.add(old.id);
      if (old.pinned) inheritPinned = true;
    }
  }

  const inserted = await getPool().query<CeoMemory>(
    `INSERT INTO public.ceo_memories (
       company_id, project_id, category, title, content, tags,
       importance, pinned, status, source_message_id
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'active', $9)
     RETURNING *`,
    [
      companyId,
      input.projectId ?? null,
      input.category,
      title,
      content,
      tags,
      importance,
      inheritPinned,
      input.sourceMessageId ?? null,
    ]
  );

  const created = inserted.rows[0];
  let supersededCount = 0;
  if (toSupersede.size > 0) {
    const ids = Array.from(toSupersede);
    const res = await getPool()
      .query(
        `UPDATE public.ceo_memories
            SET status = 'superseded',
                superseded_by = $2,
                updated_at = NOW()
          WHERE company_id = $1 AND id = ANY($3::uuid[]) AND status = 'active' AND id <> $2`,
        [companyId, created.id, ids]
      )
      .catch(() => ({ rowCount: 0 }));
    supersededCount = res.rowCount || 0;
  }

  return { memory: created, supersededCount };
}

export async function updateCeoMemory(
  id: string,
  patch: {
    title?: string;
    content?: string;
    category?: CeoMemoryCategory;
    importance?: number;
    pinned?: boolean;
    status?: CeoMemoryStatus;
    tags?: string[];
  },
  companyId = DEFAULT_COMPANY_ID
): Promise<CeoMemory | null> {
  const sets: string[] = [];
  const params: unknown[] = [companyId, id];
  let idx = 3;

  if (patch.title !== undefined) {
    sets.push(`title = $${idx++}`);
    params.push(patch.title.trim().slice(0, 160));
  }
  if (patch.content !== undefined) {
    sets.push(`content = $${idx++}`);
    params.push(patch.content.trim().slice(0, 1200));
  }
  if (patch.category !== undefined && VALID_CATEGORIES.has(patch.category)) {
    sets.push(`category = $${idx++}`);
    params.push(patch.category);
  }
  if (patch.importance !== undefined) {
    sets.push(`importance = $${idx++}`);
    params.push(Math.min(5, Math.max(1, Math.round(patch.importance))));
  }
  if (patch.pinned !== undefined) {
    sets.push(`pinned = $${idx++}`);
    params.push(Boolean(patch.pinned));
  }
  if (patch.status !== undefined) {
    sets.push(`status = $${idx++}`);
    params.push(patch.status);
  }
  if (patch.tags !== undefined) {
    sets.push(`tags = $${idx++}`);
    params.push(patch.tags.map((t) => t.trim()).filter(Boolean).slice(0, 8));
  }
  if (sets.length === 0) return null;
  sets.push('updated_at = NOW()');

  const res = await getPool().query<CeoMemory>(
    `UPDATE public.ceo_memories
        SET ${sets.join(', ')}
      WHERE company_id = $1 AND id = $2
      RETURNING *`,
    params
  );
  return res.rows[0] || null;
}

export async function deleteCeoMemory(id: string, companyId = DEFAULT_COMPANY_ID): Promise<boolean> {
  const res = await getPool().query(
    `DELETE FROM public.ceo_memories WHERE company_id = $1 AND id = $2`,
    [companyId, id]
  );
  return (res.rowCount || 0) > 0;
}

/**
 * Lắp ghép Bộ não 4 tầng cho AI CEO khi nhận 1 tin nhắn mới:
 * - Core Rules & Preferences (luôn nạp: pinned hoặc hard_rule/director_preference quan trọng >= 4)
 * - Rolling Summary (tóm tắt cuốn chiếu của luồng hiện tại + toàn công ty)
 * - Top 8 ký ức dài hạn truy xuất động theo độ liên quan + độ mới + mức quan trọng + củng cố hit_count
 */
export async function buildCeoMemoryContext(opts: {
  companyId?: string;
  projectId?: string | null;
  queryText: string;
}): Promise<CeoMemoryContextPayload> {
  const companyId = opts.companyId || DEFAULT_COMPANY_ID;
  const threadKey = opts.projectId ? opts.projectId : 'company';

  const [allActive, summaries] = await Promise.all([
    getPool()
      .query<CeoMemory>(
        `SELECT *
           FROM public.ceo_memories
          WHERE company_id = $1 AND status = 'active'
          ORDER BY pinned DESC, importance DESC, updated_at DESC
          LIMIT 250`,
        [companyId]
      )
      .then((r) => r.rows)
      .catch(() => [] as CeoMemory[]),
    getPool()
      .query<CeoMemorySummary>(
        `SELECT *
           FROM public.ceo_memory_summaries
          WHERE company_id = $1 AND thread_key = ANY($2::text[])`,
        [companyId, threadKey === 'company' ? ['company'] : [threadKey, 'company']]
      )
      .then((r) => r.rows)
      .catch(() => [] as CeoMemorySummary[]),
  ]);

  const coreRules = allActive
    .filter(
      (m) =>
        m.pinned ||
        ((m.category === 'hard_rule' || m.category === 'director_preference') && m.importance >= 4)
    )
    .slice(0, 12);

  const coreIds = new Set(coreRules.map((m) => m.id));
  const queryNorm = normalizeVi(opts.queryText || '');
  const queryTokens = tokenize(opts.queryText || '');
  const nowMs = Date.now();

  const scored = allActive
    .filter((m) => !coreIds.has(m.id))
    .map((m) => {
      const hay = normalizeVi(`${m.title} ${m.content} ${(m.tags || []).join(' ')}`);
      let score = m.importance * 8;
      if (opts.projectId && m.project_id === opts.projectId) score += 45;
      if (queryNorm.length >= 6 && hay.includes(queryNorm)) score += 60;
      let tokenHits = 0;
      for (const tok of queryTokens) {
        if (hay.includes(tok)) tokenHits++;
      }
      score += tokenHits * 25;
      const ageDays = Math.max(0, (nowMs - new Date(m.updated_at).getTime()) / 86_400_000);
      score += Math.max(0, 20 - ageDays * 0.6);
      score += Math.min(15, (m.hit_count || 0) * 2);
      return { m, score, tokenHits };
    })
    .filter((x) => x.tokenHits > 0 || x.m.importance >= 4 || (opts.projectId && x.m.project_id === opts.projectId))
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map((x) => x.m);

  // Tăng hit_count nền để củng cố ký ức hay dùng
  const usedIds = [...coreRules.map((m) => m.id), ...scored.map((m) => m.id)];
  if (usedIds.length > 0) {
    getPool()
      .query(
        `UPDATE public.ceo_memories
            SET hit_count = hit_count + 1, last_used_at = NOW()
          WHERE id = ANY($1::uuid[])`,
        [usedIds]
      )
      .catch(() => {});
  }

  const curSummaryRow = summaries.find((s) => s.thread_key === threadKey) || null;
  const compSummaryRow =
    threadKey !== 'company' ? summaries.find((s) => s.thread_key === 'company') || null : null;

  return {
    coreRules: coreRules.map((m) => ({
      id: m.id,
      category: m.category,
      title: m.title,
      content: m.content,
      pinned: m.pinned,
    })),
    relevantMemories: scored.map((m) => ({
      id: m.id,
      category: m.category,
      title: m.title,
      content: m.content,
      importance: m.importance,
      pinned: m.pinned,
    })),
    threadSummary: curSummaryRow && curSummaryRow.summary
      ? {
          summary: curSummaryRow.summary,
          open_commitments: curSummaryRow.open_commitments || '',
          key_decisions: curSummaryRow.key_decisions || '',
          message_count: curSummaryRow.message_count || 0,
          updated_at: curSummaryRow.updated_at,
        }
      : null,
    companySummary: compSummaryRow && compSummaryRow.summary
      ? {
          summary: compSummaryRow.summary,
          open_commitments: compSummaryRow.open_commitments || '',
          key_decisions: compSummaryRow.key_decisions || '',
        }
      : null,
  };
}

const LEARNING_SIGNAL_RE =
  /(nho|tu nay|luon|khong duoc|dung co|cam|yeu cau|nguyen tac|thich|muon|sai roi|sua lai|uu tien|mac dinh|tai khoan|kenh|giong|bao cao|gop|duyet|chan|quy trinh|chi dao|chot|khong bao gio|bat buoc)/i;

/**
 * Tự học tức thì từ tin nhắn của Giám đốc (chạy nền, không làm chậm phản hồi chat).
 */
export async function learnFromDirectorMessage(opts: {
  companyId?: string;
  projectId?: string | null;
  messageId: string;
  content: string;
}): Promise<{ created: number; superseded: number }> {
  const companyId = opts.companyId || DEFAULT_COMPANY_ID;
  const text = (opts.content || '').trim();
  if (text.length < 18) return { created: 0, superseded: 0 };

  const norm = normalizeVi(text);
  if (!LEARNING_SIGNAL_RE.test(norm) && text.length < 90) {
    return { created: 0, superseded: 0 };
  }

  const existing = await listCeoMemories({ companyId, status: 'active', limit: 40 });
  const existingBrief = existing
    .map((m) => `- [${m.id}] (${m.category}) ${m.title}: ${m.content.slice(0, 140)}`)
    .join('\n');

  const sysPrompt = `Bạn là bộ trích xuất ký ức dài hạn cho AI CEO của SocGO.
Nhiệm vụ: Đọc tin nhắn của Giám đốc và CHỈ trích xuất những ký ức có giá trị lâu dài (quy tắc vận hành, sở thích/thói quen của Giám đốc, sự thật về tài khoản/kênh/đối tác, quyết định quan trọng, hoặc bài học từ việc Giám đốc nhắc lỗi).
KHÔNG trích xuất câu chào hỏi, câu lệnh nhất thời không có tính lặp lại (như "gửi đi", "ok", "xem giúp anh").
Nếu tin nhắn mới thay đổi/phủ định ký ức cũ trong danh sách hiện có, ghi id ký ức cũ đó vào supersedes_ids.
Trả về đúng JSON:
{
  "memories": [
    {
      "category": "hard_rule" | "director_preference" | "entity_fact" | "decision_log" | "lesson_learned",
      "title": "Tiêu đề ngắn gọn <= 90 ký tự",
      "content": "Nội dung rõ ràng, cụ thể, dễ áp dụng lại <= 300 ký tự",
      "importance": 1..5,
      "tags": ["tag1", "tag2"],
      "supersedes_ids": []
    }
  ]
}
Nếu không có ký ức dài hạn nào đáng lưu, trả về {"memories": []}.`;

  const userPrompt = `TIN NHẮN GIÁM ĐỐC:
"""
${text.slice(0, 1500)}
"""

KÝ ỨC HIỆN CÓ (để tránh trùng hoặc phát hiện mâu thuẫn cần ghi đè):
${existingBrief || '(Chưa có)'}`;

  const raw = await callFastJsonLlm(sysPrompt, userPrompt);
  const parsed = safeParseJson<{
    memories?: Array<{
      category?: string;
      title?: string;
      content?: string;
      importance?: number;
      tags?: string[];
      supersedes_ids?: string[];
    }>;
  }>(raw);

  let created = 0;
  let superseded = 0;

  if (parsed && Array.isArray(parsed.memories)) {
    for (const item of parsed.memories.slice(0, 3)) {
      const cat = (item.category || '').trim() as CeoMemoryCategory;
      if (!VALID_CATEGORIES.has(cat)) continue;
      if (!item.title?.trim() || !item.content?.trim()) continue;
      const res = await createOrUpsertCeoMemory({
        companyId,
        projectId: cat === 'decision_log' ? opts.projectId ?? null : null,
        category: cat,
        title: item.title,
        content: item.content,
        tags: item.tags || [],
        importance: item.importance ?? (cat === 'hard_rule' ? 5 : 4),
        pinned: cat === 'hard_rule' && (item.importance ?? 4) >= 5,
        sourceMessageId: opts.messageId,
        supersedesIds: item.supersedes_ids || [],
      });
      created++;
      superseded += res.supersededCount;
    }
  } else if (!raw && /(khong duoc|tu nay|nguyen tac|bat buoc|luon nho|cam)/i.test(norm)) {
    // Fallback nhẹ khi chưa cấu hình API key: vẫn giữ lại quy tắc rõ ràng của Giám đốc
    const res = await createOrUpsertCeoMemory({
      companyId,
      projectId: null,
      category: 'hard_rule',
      title: text.slice(0, 90),
      content: text.slice(0, 400),
      importance: 4,
      sourceMessageId: opts.messageId,
    });
    created++;
    superseded += res.supersededCount;
  }

  return { created, superseded };
}

/**
 * Nén tóm tắt cuốn chiếu cho 1 luồng (Toàn công ty hoặc 1 project_id).
 */
export async function refreshThreadSummaryIfNeeded(opts: {
  companyId?: string;
  projectId?: string | null;
  force?: boolean;
}): Promise<boolean> {
  const companyId = opts.companyId || DEFAULT_COMPANY_ID;
  const projectId = opts.projectId ?? null;
  const threadKey = projectId || 'company';

  const existing = await getPool()
    .query<CeoMemorySummary>(
      `SELECT * FROM public.ceo_memory_summaries WHERE company_id = $1 AND thread_key = $2 LIMIT 1`,
      [companyId, threadKey]
    )
    .then((r) => r.rows[0] || null)
    .catch(() => null);

  const msgs = await getPool()
    .query<{ id: string; sender: string; content: string; created_at: string }>(
      projectId
        ? `SELECT id, sender, LEFT(content, 600) AS content, created_at
             FROM public.ceo_messages
            WHERE company_id = $1 AND project_id = $2
              AND ($3::timestamptz IS NULL OR created_at > $3::timestamptz)
            ORDER BY created_at ASC
            LIMIT 80`
        : `SELECT id, sender, LEFT(content, 600) AS content, created_at
             FROM public.ceo_messages
            WHERE company_id = $1 AND project_id IS NULL
              AND ($2::timestamptz IS NULL OR created_at > $2::timestamptz)
            ORDER BY created_at ASC
            LIMIT 80`,
      projectId ? [companyId, projectId, existing?.last_message_at || null] : [companyId, existing?.last_message_at || null]
    )
    .then((r) => r.rows.filter((m) => !isSystemMonitorNoise(m.content)))
    .catch(() => [] as Array<{ id: string; sender: string; content: string; created_at: string }>);

  if (!opts.force && msgs.length < 10) return false;
  if (msgs.length === 0) return false;

  const transcript = msgs
    .map((m) => `[${m.created_at.slice(0, 16)}] ${m.sender === 'director' ? 'Giám đốc' : 'AI CEO'}: ${m.content}`)
    .join('\n');

  const sysPrompt = `Bạn là bộ nén trí nhớ hội thoại cuốn chiếu cho AI CEO SocGO.
Hãy kết hợp BẢN TÓM TẮT CŨ (nếu có) với CÁC TIN NHẮN MỚI thành 1 bản tóm tắt ngắn gọn, chính xác, giữ trọn thông tin quan trọng để AI CEO nhớ lâu nhiều tuần.
Trả về đúng JSON:
{
  "summary": "Tóm tắt mạch trao đổi chính (<= 700 ký tự, gạch đầu dòng rõ ràng)",
  "key_decisions": "Các quyết định/quy tắc Giám đốc đã chốt (<= 400 ký tự)",
  "open_commitments": "Các việc/cam kết đang mở hoặc chờ hoàn thành (<= 400 ký tự)"
}`;

  const userPrompt = `BẢN TÓM TẮT CŨ:
${existing?.summary ? `${existing.summary}\nQuyết định cũ: ${existing.key_decisions}\nĐang mở cũ: ${existing.open_commitments}` : '(Chưa có)'}

TIN NHẮN MỚI (${msgs.length} tin):
${transcript.slice(0, 14000)}`;

  const raw = await callFastJsonLlm(sysPrompt, userPrompt);
  const parsed = safeParseJson<{ summary?: string; key_decisions?: string; open_commitments?: string }>(raw);

  const summaryText =
    parsed?.summary?.trim() ||
    [
      existing?.summary || '',
      ...msgs
        .filter((m) => m.sender === 'director')
        .slice(-6)
        .map((m) => `• [${m.created_at.slice(0, 10)}] GĐ: ${m.content.slice(0, 140)}`),
    ]
      .filter(Boolean)
      .join('\n')
      .slice(-900);

  const keyDecisions = parsed?.key_decisions?.trim() ?? existing?.key_decisions ?? '';
  const openCommitments = parsed?.open_commitments?.trim() ?? existing?.open_commitments ?? '';
  const lastMsg = msgs[msgs.length - 1];
  const totalCount = (existing?.message_count || 0) + msgs.length;

  await getPool().query(
    `INSERT INTO public.ceo_memory_summaries (
       company_id, thread_key, project_id, summary, open_commitments, key_decisions,
       message_count, last_message_id, last_message_at, updated_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
     ON CONFLICT (company_id, thread_key) DO UPDATE SET
       summary = EXCLUDED.summary,
       open_commitments = EXCLUDED.open_commitments,
       key_decisions = EXCLUDED.key_decisions,
       message_count = EXCLUDED.message_count,
       last_message_id = EXCLUDED.last_message_id,
       last_message_at = EXCLUDED.last_message_at,
       updated_at = NOW()`,
    [
      companyId,
      threadKey,
      projectId,
      summaryText,
      openCommitments,
      keyDecisions,
      totalCount,
      lastMsg.id,
      lastMsg.created_at,
    ]
  );

  return true;
}

/**
 * Ôn lại toàn bộ lịch sử chat cũ để trích xuất sẵn ký ức nền + tóm tắt cuốn chiếu cho CEO.
 */
export async function backfillMemoriesFromHistory(companyId = DEFAULT_COMPANY_ID): Promise<{
  scanned_messages: number;
  created_memories: number;
  superseded_memories: number;
  updated_summaries: number;
}> {
  const directorMsgs = await getPool()
    .query<{ id: string; project_id: string | null; content: string; created_at: string }>(
      `SELECT id, project_id, LEFT(content, 800) AS content, created_at
         FROM public.ceo_messages
        WHERE company_id = $1 AND sender = 'director'
        ORDER BY created_at DESC
        LIMIT 120`,
      [companyId]
    )
    .then((r) => r.rows.reverse())
    .catch(() => [] as Array<{ id: string; project_id: string | null; content: string; created_at: string }>);

  let createdMemories = 0;
  let supersededMemories = 0;

  // Nhóm từng đợt 25 tin nhắn của Giám đốc để trích xuất ký ức tổng hợp nhanh & tiết kiệm token
  const existing = await listCeoMemories({ companyId, status: 'active', limit: 60 });
  const existingTitles = existing.map((m) => `- [${m.id}] (${m.category}) ${m.title}`).join('\n');

  for (let i = 0; i < directorMsgs.length; i += 25) {
    const batch = directorMsgs.slice(i, i + 25);
    const block = batch
      .map((m) => `[${m.created_at.slice(0, 16)}] ${m.content}`)
      .join('\n');

    const sysPrompt = `Bạn là bộ ôn tập lịch sử hội thoại cho AI CEO SocGO.
Đọc loạt tin nhắn lịch sử của Giám đốc dưới đây và trích xuất tối đa 6 ký ức dài hạn QUAN TRỌNG NHẤT (quy tắc cứng, sở thích phong cách làm việc, sự thật về tài khoản Zalo/Email/Kênh, quyết định cốt lõi, bài học từ lỗi).
Bỏ qua các câu chat ngắn nhất thời. Nếu có ký ức mới thay thế ký ức cũ, ghi id cũ vào supersedes_ids.
Trả về JSON: {"memories": [{"category": "hard_rule"|"director_preference"|"entity_fact"|"decision_log"|"lesson_learned", "title": "...", "content": "...", "importance": 3..5, "tags": [], "supersedes_ids": []}]}`;

    const raw = await callFastJsonLlm(
      sysPrompt,
      `KÝ ỨC ĐÃ CÓ:\n${existingTitles || '(Chưa có)'}\n\nLỊCH SỬ CHỈ ĐẠO CỦA GIÁM ĐỐC:\n${block.slice(0, 14000)}`
    );
    const parsed = safeParseJson<{
      memories?: Array<{
        category?: string;
        title?: string;
        content?: string;
        importance?: number;
        tags?: string[];
        supersedes_ids?: string[];
      }>;
    }>(raw);

    if (parsed && Array.isArray(parsed.memories)) {
      for (const item of parsed.memories.slice(0, 6)) {
        const cat = (item.category || '').trim() as CeoMemoryCategory;
        if (!VALID_CATEGORIES.has(cat) || !item.title?.trim() || !item.content?.trim()) continue;
        const res = await createOrUpsertCeoMemory({
          companyId,
          projectId: null,
          category: cat,
          title: item.title,
          content: item.content,
          tags: item.tags || [],
          importance: item.importance ?? 4,
          pinned: cat === 'hard_rule' && (item.importance ?? 4) >= 5,
          sourceMessageId: batch[batch.length - 1]?.id || null,
          supersedesIds: item.supersedes_ids || [],
        });
        createdMemories++;
        supersededMemories += res.supersededCount;
      }
    }
  }

  // Cập nhật tóm tắt cuốn chiếu cho Toàn công ty + tối đa 8 dự án có chat gần nhất
  let updatedSummaries = 0;
  if (await refreshThreadSummaryIfNeeded({ companyId, projectId: null, force: true })) {
    updatedSummaries++;
  }

  const recentProjectIds = await getPool()
    .query<{ project_id: string }>(
      `SELECT project_id
         FROM public.ceo_messages
        WHERE company_id = $1 AND project_id IS NOT NULL
        GROUP BY project_id
        ORDER BY MAX(created_at) DESC
        LIMIT 8`,
      [companyId]
    )
    .then((r) => r.rows.map((r) => r.project_id))
    .catch(() => [] as string[]);

  for (const pid of recentProjectIds) {
    if (await refreshThreadSummaryIfNeeded({ companyId, projectId: pid, force: true })) {
      updatedSummaries++;
    }
  }

  return {
    scanned_messages: directorMsgs.length,
    created_memories: createdMemories,
    superseded_memories: supersededMemories,
    updated_summaries: updatedSummaries,
  };
}

let memorySchedulerStarted = false;
export function startCeoMemoryScheduler() {
  if (memorySchedulerStarted) return;
  memorySchedulerStarted = true;

  // Mỗi 2 giờ kiểm tra nhẹ để nén tóm tắt cuốn chiếu các luồng có >= 10 tin mới
  setInterval(async () => {
    try {
      await refreshThreadSummaryIfNeeded({ projectId: null, force: false });
      const activeThreads = await getPool()
        .query<{ project_id: string }>(
          `SELECT DISTINCT project_id
             FROM public.ceo_messages
            WHERE project_id IS NOT NULL AND created_at > NOW() - INTERVAL '48 hours'
            LIMIT 10`
        )
        .then((r) => r.rows.map((r) => r.project_id))
        .catch(() => [] as string[]);
      for (const pid of activeThreads) {
        await refreshThreadSummaryIfNeeded({ projectId: pid, force: false });
      }
    } catch (err) {
      logWarn('CEO Memory Scheduler lỗi nhẹ', { error: err instanceof Error ? err.message : String(err) });
    }
  }, 2 * 60 * 60_000);

  logInfo('Đã bật bộ nén trí nhớ cuốn chiếu AI CEO (2 giờ/lần)');
}
