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

export async function runGeminiDirect(
  prompt: string,
  opts: { api_key: string; model: string; timeoutMs?: number; fast?: boolean }
): Promise<DirectApiResult> {
  const model = opts.fast ? 'gemini-2.5-flash' : opts.model || 'gemini-2.5-flash';
  const timeoutMs = opts.timeoutMs || 60_000;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(opts.api_key)}`;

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
      return { ok: false, stdout: '', stderr: msg, timedOut: false, rateLimited, modelUsed: model };
    }

    const text = (json.candidates?.[0]?.content?.parts || [])
      .map((p) => p.text || '')
      .join('\n')
      .trim();

    if (!text) {
      return { ok: false, stdout: '', stderr: 'Gemini trả về nội dung rỗng.', timedOut: false, rateLimited: false, modelUsed: model };
    }
    return { ok: true, stdout: text, stderr: '', timedOut: false, rateLimited: false, modelUsed: model };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const timedOut = /timeout|abort/i.test(msg);
    return { ok: false, stdout: '', stderr: msg, timedOut, rateLimited: false, modelUsed: model };
  }
}
