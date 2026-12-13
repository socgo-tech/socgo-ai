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

async function waitGeminiPacingSlot(): Promise<void> {
  const now = Date.now();
  const waitMs = Math.max(0, nextGeminiSlotMs - now);
  nextGeminiSlotMs = Math.max(now, nextGeminiSlotMs) + 800; // giãn nhịp 0.8s giữa các lượt Gemini để tránh 429 RPM
  if (waitMs > 0) {
    await new Promise((r) => setTimeout(r, Math.min(waitMs, 15_000)));
  }
}

function buildGeminiGenerateUrls(model: string, apiKey: string): string[] {
  const m = encodeURIComponent(model);
  const k = encodeURIComponent(apiKey);
  const aiStudio = `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${k}`;
  const vertexExpress = `https://aiplatform.googleapis.com/v1/publishers/google/models/${m}:generateContent?key=${k}`;
  // Key bắt đầu bằng AQ. là Vertex AI Express Mode -> ưu tiên endpoint aiplatform.googleapis.com
  return apiKey.trim().startsWith('AQ.') ? [vertexExpress, aiStudio] : [aiStudio];
}

export async function runGeminiDirect(
  prompt: string,
  opts: { api_key: string; model: string; timeoutMs?: number; fast?: boolean }
): Promise<DirectApiResult> {
  // Gói Ultra/Pro: KHÔNG bao giờ hạ xuống flash-lite.
  // - Việc sâu / CEO / phân tích (!fast): ưu tiên gemini-2.5-pro (thông minh nhất), dự phòng gemini-2.5-flash.
  // - Việc nhỏ nhanh (fast): dùng gemini-2.5-flash (thông minh + nhanh), dự phòng gemini-2.5-pro.
  const configured = (opts.model || '').trim();
  const smartModel =
    configured && !/lite|2\.0-flash/i.test(configured) && /pro|3\./i.test(configured)
      ? configured
      : 'gemini-2.5-pro';
  const primaryModel = opts.fast ? 'gemini-2.5-flash' : smartModel;
  const fallbackModel = primaryModel === 'gemini-2.5-pro' ? 'gemini-2.5-flash' : 'gemini-2.5-pro';
  const modelsToTry = [primaryModel, fallbackModel];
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
            if (attempt < modelsToTry.length - 1) {
              await new Promise((r) => setTimeout(r, 4_000));
              break; // nhảy sang model dự phòng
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
        return { ok: true, stdout: text, stderr: '', timedOut: false, rateLimited: false, modelUsed: model };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const timedOut = /timeout|abort/i.test(msg);
        lastErr = msg;
        if (uIdx < urls.length - 1) continue;
        return { ok: false, stdout: '', stderr: msg, timedOut, rateLimited: false, modelUsed: model };
      }
    }
  }

  return { ok: false, stdout: '', stderr: lastErr || 'Gemini không phản hồi.', timedOut: false, rateLimited: sawRateLimit, modelUsed: primaryModel };
}
