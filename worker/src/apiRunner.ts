/**
 * Bước A: Gọi trực tiếp HTTP API của OpenAI (GPT-4o-mini / 4.1) và Gemini (2.5 Flash / Pro)
 * cho các phiếu nội dung / CSKH / Sales / Báo cáo / Tìm khách mà không cần spawn CLI nặng RAM.
 * Tốc độ thực thi trung bình: 2–6 giây/phiếu, hỗ trợ chạy song song 10+ luồng nhẹ nhàng.
 */

export interface DirectApiResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  rateLimited: boolean;
  modelUsed: string;
}

export async function runOpenAiDirect(
  prompt: string,
  opts: { api_key: string; model: string; base_url: string; timeoutMs?: number; fast?: boolean }
): Promise<DirectApiResult> {
  const baseUrl = (opts.base_url || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = opts.fast ? 'gpt-4o-mini' : opts.model || 'gpt-4o-mini';
  const timeoutMs = opts.timeoutMs || 60_000;

  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${opts.api_key}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: 'system',
            content:
              'Bạn là nhân sự AI chuyên nghiệp của SocGO AI. Trả lời bằng tiếng Việt rõ ràng, súc tích, đúng yêu cầu đầu ra. Không bịa số liệu.',
          },
          { role: 'user', content: prompt },
        ],
        temperature: 0.4,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    const json = (await res.json().catch(() => ({}))) as {
      choices?: Array<{ message?: { content?: string } }>;
      error?: { message?: string; code?: string };
    };

    if (!res.ok) {
      const msg = json?.error?.message || `OpenAI HTTP ${res.status}`;
      const rateLimited = res.status === 429 || /rate.?limit|quota|insufficient/i.test(msg);
      return { ok: false, stdout: '', stderr: msg, timedOut: false, rateLimited, modelUsed: model };
    }

    const text = (json.choices?.[0]?.message?.content || '').trim();
    if (!text) {
      return { ok: false, stdout: '', stderr: 'OpenAI trả về nội dung rỗng.', timedOut: false, rateLimited: false, modelUsed: model };
    }
    return { ok: true, stdout: text, stderr: '', timedOut: false, rateLimited: false, modelUsed: model };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const timedOut = /timeout|abort/i.test(msg);
    return { ok: false, stdout: '', stderr: msg, timedOut, rateLimited: false, modelUsed: model };
  }
}

let nextGeminiSlotMs = 0;
let geminiPaceMs = 1_500; // nhịp khởi đầu 1.5s/request, tự giãn khi gặp 429 và tự tăng tốc lại khi mượt

function onGeminiSuccessPace(): void {
  geminiPaceMs = Math.max(1_200, geminiPaceMs - 150);
}

function onGeminiRateLimitPace(): void {
  geminiPaceMs = Math.min(4_500, geminiPaceMs + 1_000);
}

async function waitGeminiPacingSlot(): Promise<void> {
  const now = Date.now();
  const waitMs = Math.max(0, nextGeminiSlotMs - now);
  nextGeminiSlotMs = Math.max(now, nextGeminiSlotMs) + geminiPaceMs;
  if (waitMs > 0) {
    await new Promise((r) => setTimeout(r, Math.min(waitMs, 20_000)));
  }
}

function buildGeminiGenerateUrls(model: string, apiKey: string): string[] {
  const m = encodeURIComponent(model);
  const k = encodeURIComponent(apiKey);
  const aiStudio = `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${k}`;
  const vertexExpress = `https://aiplatform.googleapis.com/v1/publishers/google/models/${m}:generateContent?key=${k}`;
  // Ưu tiên Google AI Studio (đã kiểm chứng hoạt động nhanh với cả AIza... và AQ....), dự phòng Vertex Express nếu AI Studio từ chối
  return apiKey.trim().startsWith('AQ.') ? [aiStudio, vertexExpress] : [aiStudio];
}

interface DiscoveredGeminiModels {
  fetchedAt: number;
  smart: string[];
  fast: string[];
}

const geminiDiscoveryCache = new Map<string, DiscoveredGeminiModels>();
// Cache model đã chạy thành công gần nhất theo (apiKey, fast) để các phiếu sau gọi trúng ngay 2 giây
const geminiWorkingModelCache = new Map<string, { model: string; at: number }>();

function scoreGeminiModel(name: string, preferFast: boolean): number {
  const n = name.toLowerCase();
  if (/(tts|audio|image|imagen|veo|embed|aqa|bison|gecko|computer-use|robotics|live|vision)/i.test(n)) return -1;
  if (!n.startsWith('gemini-')) return -1;
  const verMatch = n.match(/gemini-(\d+)(?:\.(\d+))?/);
  const major = verMatch ? Number(verMatch[1]) : 0;
  const minor = verMatch && verMatch[2] ? Number(verMatch[2]) : 0;
  if (major < 3) return -1; // Google đã ngừng gemini-2.5 / 2.0 cho key mới
  let score = major * 1000 + minor * 100;
  const isPro = /\bpro\b|-pro|carbon/i.test(n);
  const isNeon = /neon/i.test(n);
  const isHydrogen = /hydrogen/i.test(n);
  const isLite = /lite/i.test(n);
  const isFlash = (/flash/i.test(n) && !isLite) || isHydrogen;
  const isExp = /exp|preview/i.test(n);
  if (preferFast) {
    if (isNeon) score += 90;
    else if (isFlash) score += 80;
    else if (isPro) score += 50;
    else if (isLite) score += 20;
  } else {
    if (isPro) score += 95;
    else if (isNeon) score += 88;
    else if (isFlash) score += 60;
    else if (isLite) score += 10;
  }
  if (!isExp) score += 5;
  return score;
}

async function discoverGeminiModels(apiKey: string): Promise<{ smart: string[]; fast: string[] }> {
  const cacheKey = apiKey.slice(0, 12);
  const cached = geminiDiscoveryCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < 30 * 60_000) {
    return { smart: cached.smart, fast: cached.fast };
  }
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?pageSize=100&key=${encodeURIComponent(apiKey)}`,
      { signal: AbortSignal.timeout(10_000) }
    );
    if (res.ok) {
      const json = (await res.json().catch(() => ({}))) as {
        models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
      };
      const names = (json.models || [])
        .filter((m) => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent'))
        .map((m) => String(m.name || '').replace(/^models\//, ''))
        .filter(Boolean);

      const smart = [...names]
        .map((n) => ({ n, s: scoreGeminiModel(n, false) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s)
        .map((x) => x.n)
        .slice(0, 8);

      const fast = [...names]
        .map((n) => ({ n, s: scoreGeminiModel(n, true) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s)
        .map((x) => x.n)
        .slice(0, 8);

      if (smart.length > 0 || fast.length > 0) {
        geminiDiscoveryCache.set(cacheKey, { fetchedAt: Date.now(), smart, fast });
        return { smart, fast };
      }
    }
  } catch {
    // fallback danh sách mặc định bên dưới
  }
  return {
    smart: ['gemini-3.5-pro', 'gemini-3.5-flash', 'gemini-3.5-flash-lite'],
    fast: ['gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.5-pro'],
  };
}

export async function runGeminiDirect(
  prompt: string,
  opts: { api_key: string; model: string; timeoutMs?: number; fast?: boolean }
): Promise<DirectApiResult> {
  // Tự động chọn model Gemini 3.x+ mới & thông minh nhất mà API Key thực sự chạy được
  const discovered = await discoverGeminiModels(opts.api_key);
  const configured = (opts.model || '').trim();
  const baseList = opts.fast ? discovered.fast : discovered.smart;
  const modelsToTry: string[] = [];

  // Ưu tiên model đã kiểm chứng chạy thành công gần nhất trên key này (tránh thử lại các model chưa mở quota)
  const workKey = `${opts.api_key.slice(0, 12)}:${opts.fast ? 'fast' : 'smart'}`;
  const lastGood = geminiWorkingModelCache.get(workKey);
  if (lastGood && Date.now() - lastGood.at < 30 * 60_000) {
    modelsToTry.push(lastGood.model);
  }
  if (configured && configured !== 'auto' && !/^gemini-2\./i.test(configured) && !modelsToTry.includes(configured)) {
    modelsToTry.push(configured);
  }
  // Giữ danh sách thử gọn (tối đa 4 model: model tốt nhất -> dự phòng thông minh -> lưới an toàn 3.5-flash-lite) để không bị timeout khi model đầu hết quota ngày
  for (const m of baseList.slice(0, 2)) {
    if (!modelsToTry.includes(m)) modelsToTry.push(m);
  }
  for (const safe of ['gemini-3.8-flash', 'gemini-3.5-flash-lite']) {
    if (!modelsToTry.includes(safe) && modelsToTry.length < 4) modelsToTry.push(safe);
  }
  if (!modelsToTry.includes('gemini-3.5-flash-lite')) {
    modelsToTry.push('gemini-3.5-flash-lite');
  }
  const primaryModel = modelsToTry[0];
  const timeoutMs = opts.timeoutMs || (primaryModel.includes('pro') ? 90_000 : 60_000);

  let lastErr = '';
  let sawRateLimit = false;

  for (let attempt = 0; attempt < modelsToTry.length; attempt++) {
    const model = modelsToTry[attempt];
    const urls = buildGeminiGenerateUrls(model, opts.api_key);

    for (let uIdx = 0; uIdx < urls.length; uIdx++) {
      const url = urls[uIdx];
      await waitGeminiPacingSlot();

      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    text: `Bạn là nhân sự AI chuyên nghiệp của SocGO AI. Trả lời bằng tiếng Việt rõ ràng, súc tích, đúng yêu cầu đầu ra.\n\n${prompt}`,
                  },
                ],
              },
            ],
            generationConfig: { temperature: 0.4 },
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });

        const json = (await res.json().catch(() => ({}))) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          error?: { message?: string; status?: string };
        };

        if (!res.ok) {
          const msg = json?.error?.message || `Gemini HTTP ${res.status}`;
          const rateLimited = res.status === 429 || /quota|resource_exhausted|rate/i.test(msg);
          lastErr = msg;
          // Nếu lỗi endpoint (400/401/403/404) và còn endpoint dự phòng (Vertex <-> AI Studio) thì thử tiếp
          if (!rateLimited && uIdx < urls.length - 1) {
            continue;
          }
          if (rateLimited) {
            sawRateLimit = true;
            onGeminiRateLimitPace();
            if (attempt < modelsToTry.length - 1) {
              break; // nhảy ngay sang model dự phòng kế tiếp không cần chờ lâu
            }
          }
          if (attempt < modelsToTry.length - 1) {
            break;
          }
          return { ok: false, stdout: '', stderr: msg, timedOut: false, rateLimited, modelUsed: model };
        }

        const text = (json.candidates?.[0]?.content?.parts || [])
          .map((p) => p.text || '')
          .join('\n')
          .trim();

        if (!text) {
          lastErr = 'Gemini trả về nội dung rỗng.';
          break;
        }
        onGeminiSuccessPace();
        geminiWorkingModelCache.set(workKey, { model, at: Date.now() });
        return { ok: true, stdout: text, stderr: '', timedOut: false, rateLimited: false, modelUsed: model };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const timedOut = /timeout|abort/i.test(msg);
        lastErr = msg;
        if (uIdx < urls.length - 1) continue;
        if (attempt < modelsToTry.length - 1) break;
        return { ok: false, stdout: '', stderr: msg, timedOut, rateLimited: false, modelUsed: model };
      }
    }
  }

  return { ok: false, stdout: '', stderr: lastErr || 'Gemini không phản hồi.', timedOut: false, rateLimited: sawRateLimit, modelUsed: primaryModel };
}

export async function generateOpenAiImage(params: {
  apiKey: string;
  prompt: string;
  outDir: string;
  filePrefix: string;
}): Promise<{ ok: boolean; files: string[]; model?: string; error?: string }> {
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const apiKey = params.apiKey.trim();
  if (!apiKey) return { ok: false, files: [], error: 'Chưa cấu hình OpenAI API Key.' };

  await fs.mkdir(params.outDir, { recursive: true });
  const models = ['gpt-image-1', 'dall-e-3'];
  let lastError = 'OpenAI Image API không trả về ảnh.';

  for (const model of models) {
    try {
      const body: Record<string, unknown> = {
        model,
        prompt: params.prompt.slice(0, 3800),
        n: 1,
        size: '1024x1024',
      };
      if (model === 'dall-e-3') body.response_format = 'b64_json';

      const res = await fetch('https://api.openai.com/v1/images/generations', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(90_000),
      });
      const json = (await res.json().catch(() => ({}))) as {
        data?: Array<{ b64_json?: string; url?: string }>;
        error?: { message?: string };
      };
      if (!res.ok || !Array.isArray(json.data) || json.data.length === 0) {
        lastError = json.error?.message || `HTTP ${res.status} (${model})`;
        continue;
      }
      const first = json.data[0];
      let buf: Buffer | null = null;
      if (first.b64_json) {
        buf = Buffer.from(first.b64_json, 'base64');
      } else if (first.url) {
        const imgRes = await fetch(first.url, { signal: AbortSignal.timeout(30_000) });
        if (imgRes.ok) buf = Buffer.from(await imgRes.arrayBuffer());
      }
      if (!buf || buf.byteLength < 1024) {
        lastError = `Ảnh trả về từ ${model} rỗng.`;
        continue;
      }
      const safePrefix = params.filePrefix.replace(/[^a-zA-Z0-9_-]/g, '_');
      const filePath = path.join(params.outDir, `${safePrefix}-openai-${Date.now()}.png`);
      await fs.writeFile(filePath, buf);
      return { ok: true, files: [filePath], model };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }
  return { ok: false, files: [], error: lastError };
}
