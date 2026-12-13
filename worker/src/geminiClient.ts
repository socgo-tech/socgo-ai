import fs from 'node:fs';
import path from 'node:path';

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';

function geminiGenerateUrl(model: string, apiKey: string): string {
  const m = encodeURIComponent(model);
  const k = encodeURIComponent(apiKey);
  if (apiKey.trim().startsWith('AQ.')) {
    return `https://aiplatform.googleapis.com/v1/publishers/google/models/${m}:generateContent?key=${k}`;
  }
  return `${GEMINI_BASE}/models/${m}:generateContent?key=${k}`;
}

export async function generateGeminiText(params: {
  apiKey: string;
  model: string;
  prompt: string;
}): Promise<{ ok: boolean; text: string; error?: string }> {
  const model = (params.model || 'gemini-2.5-pro').trim();
  try {
    const res = await fetch(geminiGenerateUrl(model, params.apiKey), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: params.prompt }] }],
      }),
      signal: AbortSignal.timeout(180_000),
    });
    const json = (await res.json().catch(() => ({}))) as {
      candidates?: { content?: { parts?: { text?: string }[] } }[];
      error?: { message?: string };
    };
    if (!res.ok) {
      return { ok: false, text: '', error: json?.error?.message || `Gemini HTTP ${res.status}` };
    }
    const text = (json.candidates?.[0]?.content?.parts || [])
      .map((p) => p.text || '')
      .join('\n')
      .trim();
    if (!text) return { ok: false, text: '', error: 'Gemini trả về nội dung rỗng.' };
    return { ok: true, text };
  } catch (err) {
    return { ok: false, text: '', error: err instanceof Error ? err.message : String(err) };
  }
}

export async function generateGeminiImage(params: {
  apiKey: string;
  model: string;
  prompt: string;
  outDir: string;
  filePrefix: string;
}): Promise<{ ok: boolean; files: string[]; text: string; error?: string }> {
  fs.mkdirSync(params.outDir, { recursive: true });
  const primaryModel = (params.model || 'gemini-2.5-flash-image').trim();
  const files: string[] = [];

  // 1) Nếu model là Imagen 3/4, dùng endpoint :predict
  if (primaryModel.toLowerCase().includes('imagen')) {
    return generateWithImagenPredict({ ...params, model: primaryModel });
  }

  // 2) Gemini native image generation (:generateContent with responseModalities IMAGE + TEXT)
  try {
    const res = await fetch(
      `${GEMINI_BASE}/models/${encodeURIComponent(primaryModel)}:generateContent?key=${encodeURIComponent(params.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: params.prompt }] }],
          generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
        }),
        signal: AbortSignal.timeout(180_000),
      }
    );
    const json = (await res.json().catch(() => ({}))) as {
      candidates?: {
        content?: {
          parts?: {
            text?: string;
            inlineData?: { mimeType?: string; data?: string };
          }[];
        };
      }[];
      error?: { message?: string };
    };

    if (res.ok) {
      const parts = json.candidates?.[0]?.content?.parts || [];
      let textNotes = '';
      let idx = 1;
      for (const p of parts) {
        if (p.text) textNotes += `${p.text}\n`;
        if (p.inlineData?.data) {
          const ext = (p.inlineData.mimeType || '').includes('jpeg') ? 'jpg' : 'png';
          const outPath = path.join(params.outDir, `${params.filePrefix}-design-${idx}.${ext}`);
          fs.writeFileSync(outPath, Buffer.from(p.inlineData.data, 'base64'));
          files.push(outPath);
          idx += 1;
        }
      }
      if (files.length > 0) {
        return { ok: true, files, text: textNotes.trim() };
      }
    }

    // Fallback sang Imagen 3 nếu Gemini flash-image không trả ảnh trực tiếp
    const fallback = await generateWithImagenPredict({
      ...params,
      model: 'imagen-3.0-generate-002',
    });
    if (fallback.ok) return fallback;

    return {
      ok: false,
      files: [],
      text: '',
      error: json?.error?.message || fallback.error || 'Gemini chưa trả về ảnh nào.',
    };
  } catch (err) {
    return { ok: false, text: '', files: [], error: err instanceof Error ? err.message : String(err) };
  }
}

async function generateWithImagenPredict(params: {
  apiKey: string;
  model: string;
  prompt: string;
  outDir: string;
  filePrefix: string;
}): Promise<{ ok: boolean; files: string[]; text: string; error?: string }> {
  try {
    const res = await fetch(
      `${GEMINI_BASE}/models/${encodeURIComponent(params.model)}:predict?key=${encodeURIComponent(params.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instances: [{ prompt: params.prompt }],
          parameters: { sampleCount: 1 },
        }),
        signal: AbortSignal.timeout(180_000),
      }
    );
    const json = (await res.json().catch(() => ({}))) as {
      predictions?: { bytesBase64Encoded?: string; mimeType?: string }[];
      error?: { message?: string };
    };
    if (!res.ok) {
      return { ok: false, files: [], text: '', error: json?.error?.message || `Imagen HTTP ${res.status}` };
    }
    const files: string[] = [];
    let idx = 1;
    for (const pred of json.predictions || []) {
      if (!pred.bytesBase64Encoded) continue;
      const ext = (pred.mimeType || '').includes('jpeg') ? 'jpg' : 'png';
      const outPath = path.join(params.outDir, `${params.filePrefix}-design-${idx}.${ext}`);
      fs.writeFileSync(outPath, Buffer.from(pred.bytesBase64Encoded, 'base64'));
      files.push(outPath);
      idx += 1;
    }
    if (files.length === 0) {
      return { ok: false, files: [], text: '', error: 'Imagen không trả về ảnh.' };
    }
    return { ok: true, files, text: `Đã tạo ${files.length} ảnh bằng ${params.model}.` };
  } catch (err) {
    return { ok: false, files: [], text: '', error: err instanceof Error ? err.message : String(err) };
  }
}

export async function generateGeminiVideo(params: {
  apiKey: string;
  model: string;
  prompt: string;
  outDir: string;
  filePrefix: string;
}): Promise<{ ok: boolean; files: string[]; text: string; error?: string }> {
  fs.mkdirSync(params.outDir, { recursive: true });
  const model = (params.model || 'veo-2.0-generate-001').trim();
  try {
    const startRes = await fetch(
      `${GEMINI_BASE}/models/${encodeURIComponent(model)}:predictLongRunning?key=${encodeURIComponent(params.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instances: [{ prompt: params.prompt }],
          parameters: {
            aspectRatio: '16:9',
            personGeneration: 'allow_adult',
          },
        }),
        signal: AbortSignal.timeout(60_000),
      }
    );
    const startJson = (await startRes.json().catch(() => ({}))) as {
      name?: string;
      error?: { message?: string };
    };
    if (!startRes.ok || !startJson.name) {
      return {
        ok: false,
        files: [],
        text: '',
        error: startJson?.error?.message || `Veo API lỗi HTTP ${startRes.status}`,
      };
    }

    const opName = startJson.name;
    const deadline = Date.now() + 6 * 60_000;
    let videoUri = '';
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10_000));
      const pollRes = await fetch(`${GEMINI_BASE}/${opName}?key=${encodeURIComponent(params.apiKey)}`, {
        signal: AbortSignal.timeout(30_000),
      });
      const pollJson = (await pollRes.json().catch(() => ({}))) as {
        done?: boolean;
        error?: { message?: string };
        response?: {
          generateVideoResponse?: {
            generatedSamples?: { video?: { uri?: string } }[];
          };
        };
      };
      if (pollJson.error?.message) {
        return { ok: false, files: [], text: '', error: pollJson.error.message };
      }
      if (pollJson.done) {
        videoUri = pollJson.response?.generateVideoResponse?.generatedSamples?.[0]?.video?.uri || '';
        break;
      }
    }

    if (!videoUri) {
      return {
        ok: false,
        files: [],
        text: '',
        error: 'Quá thời gian chờ render video trên Gemini Veo hoặc không nhận được URL video.',
      };
    }

    const sep = videoUri.includes('?') ? '&' : '?';
    const dlRes = await fetch(`${videoUri}${sep}key=${encodeURIComponent(params.apiKey)}`, {
      signal: AbortSignal.timeout(180_000),
    });
    if (!dlRes.ok) {
      return { ok: false, files: [], text: '', error: `Tải file video từ Veo lỗi HTTP ${dlRes.status}` };
    }
    const buf = Buffer.from(await dlRes.arrayBuffer());
    const outPath = path.join(params.outDir, `${params.filePrefix}-veo.mp4`);
    fs.writeFileSync(outPath, buf);
    return {
      ok: true,
      files: [outPath],
      text: `Đã dựng xong video MP4 (${(buf.byteLength / (1024 * 1024)).toFixed(2)} MB) bằng Gemini ${model}.`,
    };
  } catch (err) {
    return { ok: false, files: [], text: '', error: err instanceof Error ? err.message : String(err) };
  }
}
