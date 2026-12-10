import { spawn } from 'node:child_process';
import { repo } from '../db/index.js';
import { logWarn } from '../utils/logger.js';
import type { EmailCampaign, EmailMessage, EmailThread } from './types.js';

export interface GeneratedEmailReply {
  intent: string;
  shouldAutoReply: boolean;
  replyText: string;
  replyHtml: string;
}

function runClaudeQuick(prompt: string, timeoutMs = 45000): Promise<string | null> {
  return new Promise((resolve) => {
    const proc = spawn('claude', ['-p', '--model', 'sonnet', '--max-turns', '1'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let out = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          proc.kill();
        } catch {
          // ignore
        }
        resolve(null);
      }
    }, timeoutMs);

    proc.stdout.on('data', (d) => {
      out += d.toString('utf8');
    });
    proc.on('error', () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(null);
      }
    });
    proc.on('close', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(code === 0 && out.trim() ? out.trim() : null);
      }
    });

    proc.stdin.write(prompt);
    proc.stdin.end();
  });
}

function buildFallbackReply(params: {
  contactName: string;
  senderName: string;
  inboundText: string;
}): GeneratedEmailReply {
  const lower = params.inboundText.toLowerCase();
  const isUnsub =
    lower.includes('hủy đăng ký') ||
    lower.includes('unsubscribe') ||
    lower.includes('ngừng nhận') ||
    lower.includes('không quan tâm') ||
    lower.includes('đừng gửi');

  if (isUnsub) {
    return {
      intent: 'Từ chối / Hủy nhận tin',
      shouldAutoReply: false,
      replyText: '',
      replyHtml: '',
    };
  }

  const name = params.contactName || 'Anh/Chị';
  const text = [
    `Chào ${name},`,
    '',
    'Cảm ơn anh/chị đã phản hồi email của SocGO.',
    'Em đã ghi nhận thông tin trao đổi và xin gửi lại phản hồi chi tiết để anh/chị tiện theo dõi. Nếu cần trao đổi nhanh qua điện thoại/Zalo, anh/chị có thể liên hệ trực tiếp hotline 0898.998.138 hoặc trả lời ngay email này giúp em nhé.',
    '',
    'Trân trọng,',
    params.senderName || 'Đội ngũ SocGO',
  ].join('\n');

  const html = text
    .split('\n\n')
    .map((p) => `<p style="margin:0 0 12px 0;line-height:1.6;">${p.replace(/\n/g, '<br/>')}</p>`)
    .join('');

  return {
    intent: 'Quan tâm / Trao đổi tiếp',
    shouldAutoReply: true,
    replyText: text,
    replyHtml: html,
  };
}

export async function generateEmailAutoReply(params: {
  thread: EmailThread;
  messages: EmailMessage[];
  campaign: EmailCampaign | null;
  accountDisplayName: string;
}): Promise<GeneratedEmailReply> {
  const latestInbound = [...params.messages]
    .reverse()
    .find((m) => m.direction === 'inbound');
  const inboundText = latestInbound?.body_text || params.thread.last_snippet || '';

  // Quick guard for explicit unsubscribe requests
  const lower = inboundText.toLowerCase();
  if (
    lower.includes('unsubscribe') ||
    lower.includes('huy dang ky') ||
    lower.includes('hủy đăng ký') ||
    lower.includes('ngừng gửi') ||
    lower.includes('ngung gui')
  ) {
    return {
      intent: 'Hủy đăng ký nhận email',
      shouldAutoReply: false,
      replyText: '',
      replyHtml: '',
    };
  }

  const knowledgeList = await repo.listKnowledge().catch(() => []);
  const relevantKnowledge = knowledgeList
    .slice(0, 6)
    .map((k) => `- ${k.title}: ${k.content.slice(0, 260)}`)
    .join('\n');

  const historyText = params.messages
    .slice(-5)
    .map(
      (m) =>
        `[${m.direction === 'inbound' ? 'KHÁCH' : 'SOCGO'}] ${m.sender_name || m.sender_email}:\n${m.body_text.slice(0, 500)}`
    )
    .join('\n---\n');

  const prompt = [
    'Bạn là AI CSKH / Sales chuyên nghiệp của công ty SocGO.',
    'Nhiệm vụ: đọc email khách vừa trả lời và soạn email trả lời tự động tự nhiên, lịch sự, xưng "em" gọi "anh/chị", đi thẳng vào trọng tâm, không bịa con số chính sách chưa có.',
    params.campaign?.auto_reply_instructions
      ? `Hướng dẫn riêng của chiến dịch: ${params.campaign.auto_reply_instructions}`
      : '',
    relevantKnowledge ? `Tri thức nội bộ SocGO tham khảo:\n${relevantKnowledge}` : '',
    `Tên người gửi đại diện SocGO: ${params.accountDisplayName || 'Đội ngũ SocGO'}`,
    `Khách hàng: ${params.thread.contact_name || params.thread.contact_email}`,
    `Tiêu đề thread: ${params.thread.subject}`,
    `Lịch sử hội thoại:\n${historyText}`,
    '',
    'Hãy trả về ĐÚNG JSON hợp lệ (không markdown bao ngoài) theo mẫu:',
    '{"intent":"tóm tắt ý định ngắn gọn bằng tiếng Việt","should_reply":true,"reply_text":"nội dung email trả lời hoàn chỉnh bằng tiếng Việt, xuống dòng bằng \\n"}',
    'Nếu khách từ chối gay gắt hoặc yêu cầu ngừng gửi mail hoàn toàn thì đặt "should_reply": false.',
  ]
    .filter(Boolean)
    .join('\n');

  const raw = await runClaudeQuick(prompt);
  if (raw) {
    try {
      const jsonMatch = raw.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]) as {
          intent?: string;
          should_reply?: boolean;
          reply_text?: string;
        };
        const shouldReply = parsed.should_reply !== false;
        const replyText = (parsed.reply_text || '').trim();
        if (!shouldReply) {
          return {
            intent: parsed.intent || 'Khách từ chối / Ngừng nhận',
            shouldAutoReply: false,
            replyText: '',
            replyHtml: '',
          };
        }
        if (replyText) {
          const html = replyText
            .split(/\n{2,}/)
            .map(
              (p) =>
                `<p style="margin:0 0 12px 0;line-height:1.6;">${p
                  .replace(/&/g, '&amp;')
                  .replace(/</g, '&lt;')
                  .replace(/>/g, '&gt;')
                  .replace(/\n/g, '<br/>')}</p>`
            )
            .join('');
          return {
            intent: parsed.intent || 'Cần phản hồi',
            shouldAutoReply: true,
            replyText,
            replyHtml: html,
          };
        }
      }
    } catch (err) {
      logWarn('Không parse được JSON trả lời AI Email, dùng fallback', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return buildFallbackReply({
    contactName: params.thread.contact_name,
    senderName: params.accountDisplayName,
    inboundText,
  });
}
