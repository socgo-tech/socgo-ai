/**
 * Direct MCP Browser Agent cho Google Flow / Gemini Web:
 * Kết nối thẳng tới `@playwright/mcp@latest` qua stdio JSON-RPC 2.0 và điều khiển bằng OpenAI API (GPT-4o / 4o-mini),
 * KHÔNG phụ thuộc Claude Code CLI và KHÔNG bị chặn bởi hạn mức tuần của Claude!
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { CliRunResult } from './cliRunner.js';

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number;
  result?: unknown;
  error?: { code?: number; message?: string };
}

interface McpToolDef {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

class StdioMcpClient {
  private child: ChildProcessWithoutNullStreams;
  private buffer = '';
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  public stderrLog = '';

  constructor(command: string, args: string[], cwd: string) {
    this.child = spawn(command, args, {
      cwd,
      shell: process.platform === 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk: string) => {
      this.buffer += chunk;
      let idx = this.buffer.indexOf('\n');
      while (idx !== -1) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (line.startsWith('{')) {
          try {
            const msg = JSON.parse(line) as JsonRpcResponse;
            if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
              const p = this.pending.get(msg.id)!;
              this.pending.delete(msg.id);
              clearTimeout(p.timer);
              if (msg.error) p.reject(new Error(msg.error.message || `MCP error ${msg.error.code}`));
              else p.resolve(msg.result);
            }
          } catch {
            // bỏ qua dòng log không phải JSON-RPC
          }
        }
        idx = this.buffer.indexOf('\n');
      }
    });

    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (chunk: string) => {
      if (this.stderrLog.length < 4000) this.stderrLog += chunk;
    });

    this.child.on('exit', (code) => {
      for (const [id, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error(`Playwright MCP thoát sớm (code ${code}): ${this.stderrLog.slice(-300)}`));
        this.pending.delete(id);
      }
    });
  }

  request(method: string, params: Record<string, unknown> = {}, timeoutMs = 90_000): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP ${method} quá thời gian (${Math.round(timeoutMs / 1000)}s)`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
      this.child.stdin.write(payload);
    });
  }

  notify(method: string, params: Record<string, unknown> = {}): void {
    const payload = JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n';
    this.child.stdin.write(payload);
  }

  async init(): Promise<McpToolDef[]> {
    await this.request(
      'initialize',
      {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'socgo-flow-direct-agent', version: '1.0.0' },
      },
      120_000
    );
    this.notify('notifications/initialized', {});
    const listed = (await this.request('tools/list', {}, 30_000)) as { tools?: McpToolDef[] };
    return listed?.tools || [];
  }

  async callTool(name: string, args: Record<string, unknown>, timeoutMs = 120_000): Promise<string> {
    const res = (await this.request('tools/call', { name, arguments: args }, timeoutMs)) as {
      content?: Array<{ type?: string; text?: string }>;
      isError?: boolean;
    };
    const text = (res?.content || [])
      .map((c) => (c.type === 'text' ? c.text || '' : `[${c.type || 'data'}]`))
      .join('\n')
      .trim();
    return text || (res?.isError ? 'Tool returned an error.' : 'OK');
  }

  close(): void {
    try {
      this.child.kill('SIGTERM');
    } catch {
      // ignore
    }
    setTimeout(() => {
      try {
        this.child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }, 1500).unref();
  }
}

interface OpenAiMsg {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content?: string | null;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

function trimToolResult(text: string, maxChars = 16_000): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n... [đã rút gọn ${text.length - maxChars} ký tự]`;
}

export async function runFlowDirectMcpAgent(params: {
  prompt: string;
  mcpCommand: string;
  mcpArgs: string[];
  cwd: string;
  openaiApiKey: string;
  openaiBaseUrl: string;
  model?: string;
  timeoutMs: number;
  maxTurns?: number;
  onLog?: (msg: string) => void;
}): Promise<CliRunResult> {
  const startedAt = Date.now();
  const maxTurns = params.maxTurns || 48;
  const baseUrl = (params.openaiBaseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = params.model || 'gpt-4o';
  const mcp = new StdioMcpClient(params.mcpCommand, params.mcpArgs, params.cwd);

  try {
    params.onLog?.(`Khởi động Playwright MCP trực tiếp (không cần Claude CLI, dùng ${model})...`);
    const mcpTools = await mcp.init();
    if (mcpTools.length === 0) {
      return {
        ok: false,
        stdout: '',
        stderr: 'Playwright MCP không trả về công cụ nào.',
        exitCode: 1,
        timedOut: false,
      };
    }

    const openAiTools = mcpTools.map((t) => ({
      type: 'function' as const,
      function: {
        name: t.name,
        description: (t.description || '').slice(0, 500),
        parameters: t.inputSchema || { type: 'object', properties: {} },
      },
    }));

    const messages: OpenAiMsg[] = [
      {
        role: 'system',
        content:
          'Bạn là trợ lý tự động điều khiển trình duyệt Chrome thông qua các công cụ Playwright MCP để tạo video trên Google Flow hoặc tạo ảnh/nội dung trên Gemini Web. ' +
          'Luôn kiểm tra snapshot trang trước khi bấm nút. Khi hoàn tất hoặc gặp lỗi không thể tiếp tục (ví dụ yêu cầu đăng nhập), BẮT BUỘC kết thúc bằng dòng cuối cùng đúng chuẩn KET_QUA: {"ok": ..., "need_login": ..., "summary": "...", "error": "..."}.',
      },
      { role: 'user', content: params.prompt },
    ];

    let finalText = '';
    for (let turn = 0; turn < maxTurns; turn++) {
      if (Date.now() - startedAt > params.timeoutMs) {
        return {
          ok: false,
          stdout: finalText,
          stderr: `Quá thời gian tối đa (${Math.round(params.timeoutMs / 60_000)} phút).`,
          exitCode: 124,
          timedOut: true,
        };
      }

      // Gọn lịch sử để tránh phình token (giữ system + user gốc + 20 tin gần nhất)
      const windowMsgs: OpenAiMsg[] =
        messages.length <= 22 ? messages : [messages[0], messages[1], ...messages.slice(-20)];

      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${params.openaiApiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: windowMsgs,
          tools: openAiTools,
          tool_choice: 'auto',
          temperature: 0.2,
        }),
        signal: AbortSignal.timeout(90_000),
      });

      const json = (await res.json().catch(() => ({}))) as {
        choices?: Array<{
          message?: {
            content?: string | null;
            tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
          };
        }>;
        error?: { message?: string };
      };

      if (!res.ok) {
        const msg = json?.error?.message || `OpenAI HTTP ${res.status}`;
        return {
          ok: false,
          stdout: finalText,
          stderr: `OpenAI MCP Agent lỗi: ${msg}`,
          exitCode: 1,
          timedOut: false,
          limited: res.status === 429 || /quota|rate.?limit/i.test(msg),
        };
      }

      const assistantMsg = json.choices?.[0]?.message;
      if (!assistantMsg) break;

      const textContent = (assistantMsg.content || '').trim();
      if (textContent) finalText = textContent;

      const toolCalls = assistantMsg.tool_calls || [];
      messages.push({
        role: 'assistant',
        content: assistantMsg.content ?? null,
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      });

      if (toolCalls.length === 0) {
        break;
      }

      for (const tc of toolCalls) {
        let parsedArgs: Record<string, unknown> = {};
        try {
          parsedArgs = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>;
        } catch {
          parsedArgs = {};
        }
        let toolOut = '';
        try {
          toolOut = await mcp.callTool(tc.function.name, parsedArgs, 120_000);
        } catch (err) {
          toolOut = `ERROR: ${err instanceof Error ? err.message : String(err)}`;
        }
        messages.push({
          role: 'tool',
          tool_call_id: tc.id,
          content: trimToolResult(toolOut),
        });
      }
    }

    return {
      ok: Boolean(finalText),
      stdout: finalText,
      stderr: mcp.stderrLog.slice(-600),
      exitCode: finalText ? 0 : 1,
      timedOut: false,
    };
  } catch (err) {
    return {
      ok: false,
      stdout: '',
      stderr: err instanceof Error ? err.message : String(err),
      exitCode: 1,
      timedOut: false,
    };
  } finally {
    mcp.close();
  }
}
