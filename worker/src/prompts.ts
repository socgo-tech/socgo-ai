import type {
  CeoAiConnectionsSummary,
  DependencyOutput,
  ProjectTaskSummary,
  ZaloAccountSummary,
} from './api.js';

function formatShortDate(raw: string | null | undefined): string {
  if (!raw) return '—';
  const trimmed = raw.trim();
  const isoMatch = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
  return isoMatch ? isoMatch[1] : trimmed.slice(0, 16);
}

function truncatePromptText(text: string, maxLen: number): { text: string; truncated: boolean } {
  const trimmed = (text || '').trim();
  if (trimmed.length <= maxLen) return { text: trimmed, truncated: false };
  return { text: `${trimmed.slice(0, Math.max(0, maxLen - 3))}...`, truncated: true };
}

export function buildCeoPlanPrompt(
  message: { content: string; attachments: string[]; project_id?: string | null },
  context: {
    company: { name: string };
    departments: { code: string; name: string }[];
    agents: { name: string; role: string; status: string }[];
    agentScores?: {
      agent_name: string;
      department_name: string;
      total_score: number | null;
      tier: string;
      first_pass_rate: number | null;
      speed_score: number | null;
      avg_rework: number;
      completed_count: number;
    }[];
    recurringTasks?: {
      id: string;
      title: string;
      assignee_label: string;
      frequency: string;
      days_of_week: number[];
      day_of_month: number | null;
      run_time: string;
      enabled: boolean;
      next_run_at: string | null;
    }[];
    templates?: {
      id: string;
      code: string;
      name: string;
      category: string;
      required_vars: string[];
    }[];
    relevantAssets?: {
      id: string;
      kind: string;
      title: string;
      tags: string[];
      file_path: string;
      channel: string;
      tool_used: string;
      is_prompt_template: boolean;
      reuse_count: number;
    }[];
    emergencyStatus?: {
      active: boolean;
      reason: string;
      paused_count: number;
    };
    projects: { id?: string; code: string; name: string; goal: string; status?: string; due_date?: string | null; created_at?: string; output_files?: string[] }[];
    knowledge: { layer: string; title: string; content: string }[];
    crmCategories?: {
      category: string;
      count: number;
      hot_count?: number;
      warm_count?: number;
      cool_count?: number;
      won_count?: number;
    }[];
    zaloAccounts?: ZaloAccountSummary[];
    zaloGroups?: { group_id: string; group_name: string; total_members: number; account_name: string }[];
    directoryEmailFacets?: {
      total_unique_emails: number;
      by_industry: { name: string; count: number }[];
      by_province: { name: string; region: string; count: number }[];
    } | null;
    directoryPhoneFacets?: {
      total_businesses_with_mobile: number;
      by_industry: { name: string; count: number }[];
      by_province: { name: string; region: string; count: number }[];
    } | null;
    socialChannels?: { platform: string; name: string; url: string }[];
    aiConnections?: CeoAiConnectionsSummary;
    ceoMemory?: {
      coreRules: { id: string; category: string; title: string; content: string; pinned: boolean }[];
      relevantMemories: { id: string; category: string; title: string; content: string; importance: number; pinned: boolean }[];
      threadSummary: { summary: string; open_commitments: string; key_decisions: string; message_count: number; updated_at: string } | null;
      companySummary: { summary: string; open_commitments: string; key_decisions: string } | null;
    } | null;
    recentMessages?: { sender: string; content: string; created_at: string }[];
    today?: string;
  }
): string {
  const agentsList = context.agents
    .filter((a) => a.status === 'active')
    .map((a) => `- ${a.name} (${a.role})`)
    .join('\n');

  const agentScoresList =
    context.agentScores && context.agentScores.length > 0
      ? context.agentScores
          .map((s) => {
            const tierLabel = s.tier === 'green' ? 'Xanh' : s.tier === 'yellow' ? 'Vàng' : s.tier === 'red' ? 'Đỏ (<60)' : 'Chưa chấm';
            return `- ${s.agent_name} [${s.department_name}]: ${s.total_score !== null ? `${s.total_score}/100 (${tierLabel})` : 'Chưa có điểm'} · Đạt lần đầu=${s.first_pass_rate ?? '—'}% · Tốc độ=${s.speed_score ?? '—'} · Làm lại TB=${s.avg_rework} (${s.completed_count} phiếu/30 ngày)`;
          })
          .join('\n')
      : '';

  const recurringList =
    context.recurringTasks && context.recurringTasks.length > 0
      ? context.recurringTasks
          .map(
            (r) =>
              `- [${r.enabled ? 'ĐANG BẬT' : 'TẠM DỪNG'}] "${r.title}" (id=${r.id}) · Phụ trách=${r.assignee_label} · Lịch=${r.frequency} ${r.frequency === 'weekly' ? `thứ [${(r.days_of_week || []).join(',')}]` : r.frequency === 'monthly' ? `ngày ${r.day_of_month}` : ''} lúc ${r.run_time} giờ VN`
          )
          .join('\n')
      : '';

  const templatesList =
    context.templates && context.templates.length > 0
      ? context.templates
          .map(
            (t) =>
              `- ${t.code}: ${t.name} (biến: ${(t.required_vars || []).map((v) => `{${v}}`).join(', ') || 'không'})`
          )
          .join('\n')
      : '';

  const assetsList =
    context.relevantAssets && context.relevantAssets.length > 0
      ? context.relevantAssets
          .slice(0, 6)
          .map(
            (a) =>
              `- #${a.id.slice(0, 8)} [${a.kind}${a.is_prompt_template ? '·PROMPT MẪU' : ''}] ${a.title} | nhãn: ${(a.tags || []).join(', ')}${a.file_path ? ` | file: ${a.file_path}` : ''}`
          )
          .join('\n')
      : '';

  const projectsList = context.projects
    .map(
      (p) =>
        `- ${p.code}: ${p.name} — ${String(p.goal || '').slice(0, 200)}` +
        `${p.status ? ` [${p.status === 'active' ? 'ĐANG CHẠY' : p.status === 'done' ? 'xong' : p.status}]` : ''}` +
        `${p.due_date ? ` (hạn ${String(p.due_date).slice(0, 10)})` : ''}` +
        `${p.output_files && p.output_files.length > 0 ? ` | Tệp đầu ra: ${p.output_files.join(', ')}` : ''}`
    )
    .join('\n');

  const knowledgeList =
    context.knowledge.length > 0
      ? context.knowledge.map((k) => `- [${k.layer}] ${k.title}: ${k.content}`).join('\n')
      : '(Chưa có mục tri thức nào)';

  const crmCategoriesList =
    context.crmCategories && context.crmCategories.length > 0
      ? context.crmCategories
          .map(
            (c) =>
              `- "${c.category}": ${c.count} khách (Hot: ${c.hot_count ?? 0}, Warm: ${c.warm_count ?? 0}, Cool: ${c.cool_count ?? 0}, Đã chốt: ${c.won_count ?? 0})`
          )
          .join('\n')
      : '';

  const zaloAccountsList =
    context.zaloAccounts && context.zaloAccounts.length > 0
      ? context.zaloAccounts
          .map(
            (a) =>
              `- "${a.name}" (${a.phone || a.id}): trạng thái=${a.status}, bật=${a.enabled ? 'có' : 'tắt'}, bạn bè đã đồng bộ=${a.friend_count}, hạn mức=${a.sent_today}/${a.daily_limit}/ngày`
          )
          .join('\n')
      : '';

  const zaloGroupsList =
    context.zaloGroups && context.zaloGroups.length > 0
      ? context.zaloGroups
          .slice(0, 30)
          .map((g) => `- "${g.group_name}" (${g.total_members} thành viên · tài khoản ${g.account_name})`)
          .join('\n')
      : '';

  const dirFacets = context.directoryEmailFacets;
  const directoryEmailSummary =
    dirFacets && dirFacets.total_unique_emails > 0
      ? [
          `Tổng cộng: ${dirFacets.total_unique_emails} email đối tác sạch đã phân loại tự động.`,
          `- Theo ngành nghề: ${dirFacets.by_industry
            .slice(0, 10)
            .map((x) => `${x.name} (${x.count})`)
            .join(', ')}`,
          `- Theo tỉnh/thành: ${dirFacets.by_province
            .slice(0, 10)
            .map((x) => `${x.name} (${x.count})`)
            .join(', ')}`,
        ].join('\n')
      : '';

  const dirPhoneFacets = context.directoryPhoneFacets;
  const directoryPhoneSummary =
    dirPhoneFacets && dirPhoneFacets.total_businesses_with_mobile > 0
      ? [
          `Tổng cộng: ${dirPhoneFacets.total_businesses_with_mobile.toLocaleString('vi-VN')} đối tác có SĐT di động VN hợp lệ (đã lọc bỏ số máy bàn/tổng đài).`,
          `- Theo ngành nghề: ${dirPhoneFacets.by_industry
            .slice(0, 10)
            .map((x) => `${x.name} (${x.count.toLocaleString('vi-VN')})`)
            .join(', ')}`,
          `- Theo tỉnh/thành: ${dirPhoneFacets.by_province
            .slice(0, 10)
            .map((x) => `${x.name} (${x.count.toLocaleString('vi-VN')})`)
            .join(', ')}`,
        ].join('\n')
      : '';

  const socialChannelsList =
    context.socialChannels && context.socialChannels.length > 0
      ? context.socialChannels
          .map((c) => `- [${c.platform.toUpperCase()}] ${c.name}${c.url ? ` — ${c.url}` : ''}`)
          .join('\n')
      : '';

  const currentProject = message.project_id
    ? context.projects.find((p) => p.id === message.project_id) || null
    : null;

  return [
    `Bạn là AI CEO của công ty ${context.company.name}.`,
    currentProject
      ? `⚠️ BỐI CẢNH HIỆN TẠI: Giám đốc đang nhắn TRỰC TIẾP trong phòng chat của dự án ${currentProject.code} ("${currentProject.name}"${currentProject.output_files?.length ? ` · Tệp đầu ra: ${currentProject.output_files.join(', ')}` : ''}). Mọi câu hỏi hoặc yêu cầu sửa đổi đều thuộc dự án ${currentProject.code} — TUYỆT ĐỐI KHÔNG tạo dự án mới; nếu cần sửa thì điền "project_code": "${currentProject.code}".`
      : '',
    `Giám đốc vừa gửi tin nhắn: "${message.content}"`,
    message.attachments?.length ? `Tệp đính kèm: ${message.attachments.join(', ')}` : '',
    '',
    '## Nhân sự AI hiện có:',
    agentsList,
    agentScoresList ? '\n## Bảng chấm điểm nhân sự AI (30 ngày gần nhất):\n' + agentScoresList : '',
    recurringList ? '\n## Danh sách Việc định kỳ hiện có:\n' + recurringList : '',
    templatesList ? '\n## Mẫu việc sẵn đang bật (Task Templates):\n' + templatesList : '',
    assetsList ? '\n## Kho tài sản dùng chung liên quan (ưu tiên dùng lại để tiết kiệm Flow/token):\n' + assetsList : '',
    context.emergencyStatus?.active
      ? `\n## ⚠️ TRẠNG THÁI KHẨN CẤP: ĐANG BẬT DỪNG KHẨN CẤP (lý do: ${context.emergencyStatus.reason || 'Giám đốc bật'}, đang tạm dừng ${context.emergencyStatus.paused_count} mục). KHÔNG gửi tin/email/đăng bài ra ngoài cho tới khi Giám đốc tắt.`
      : '',
    '',
    '## Dự án hiện có:',
    projectsList,
    '',
    '## Tri thức nội bộ liên quan:',
    knowledgeList,
    context.ceoMemory &&
    (context.ceoMemory.coreRules.length > 0 ||
      context.ceoMemory.relevantMemories.length > 0 ||
      context.ceoMemory.threadSummary ||
      context.ceoMemory.companySummary)
      ? [
          '',
          '## Bộ nhớ dài hạn của AI CEO (đã tự học & cập nhật mới nhất — BẮT BUỘC ghi nhớ và tuân thủ):',
          ...(context.ceoMemory.coreRules.length > 0
            ? [
                '### Quy tắc cứng & Thói quen của Giám đốc:',
                ...context.ceoMemory.coreRules.map(
                  (r) => `- ${r.pinned ? '📌 ' : ''}[${r.category}] ${r.title}: ${r.content}`
                ),
              ]
            : []),
          ...(context.ceoMemory.threadSummary
            ? [
                '### Tóm tắt cuốn chiếu của luồng trao đổi này (nhớ mạch nhiều ngày trước):',
                context.ceoMemory.threadSummary.summary,
                context.ceoMemory.threadSummary.key_decisions
                  ? `• Quyết định đã chốt: ${context.ceoMemory.threadSummary.key_decisions}`
                  : '',
                context.ceoMemory.threadSummary.open_commitments
                  ? `• Cam kết/việc đang mở: ${context.ceoMemory.threadSummary.open_commitments}`
                  : '',
              ].filter(Boolean)
            : []),
          ...(context.ceoMemory.companySummary
            ? [
                '### Bối cảnh chung Toàn công ty gần đây:',
                context.ceoMemory.companySummary.summary,
              ]
            : []),
          ...(context.ceoMemory.relevantMemories.length > 0
            ? [
                '### Ký ức dài hạn liên quan trực tiếp tới yêu cầu này:',
                ...context.ceoMemory.relevantMemories.map(
                  (m) => `- [${m.category}] ${m.title}: ${m.content}`
                ),
              ]
            : []),
        ].join('\n')
      : '',
    crmCategoriesList ? '\n## Danh mục dữ liệu khách hàng CRM hiện có:\n' + crmCategoriesList : '',
    zaloAccountsList ? '\n## Tài khoản Zalo cá nhân đã tích hợp sẵn trong hệ thống SocGO:\n' + zaloAccountsList : '',
    zaloGroupsList ? '\n## Danh sách Nhóm Zalo đã đồng bộ (dùng để chọn đúng tên nhóm khi chạy chiến dịch tương tác nhóm):\n' + zaloGroupsList : '',
    directoryEmailSummary ? '\n## Kho Email Danh bạ Đối Tác (phân loại tự động theo Ngành nghề & Tỉnh/Thành — dùng trực tiếp cho chiến dịch Email):\n' + directoryEmailSummary : '',
    directoryPhoneSummary ? '\n## Kho SĐT di động Danh bạ Đối Tác (dùng cho chiến dịch Zalo Kết bạn / Nhắn tin người lạ theo Ngành nghề & Tỉnh/Thành):\n' + directoryPhoneSummary : '',
    socialChannelsList ? '\n## Kênh Mạng xã hội đã lưu sẵn link (Facebook / TikTok / YouTube — dùng đúng link này khi Giám đốc yêu cầu truy cập/đăng bài):\n' + socialChannelsList : '',
    context.aiConnections
      ? [
          '',
          '## Kết nối AI cho phòng Marketing (Content · Ảnh · Video):',
          `- ChatGPT / Codex CLI: Luôn sẵn sàng viết content, caption, kịch bản.`,
          `- AI Gemini (${context.aiConnections.geminiMode === 'api' ? 'API Key' : 'Email Google Chrome / API'}): ${
            context.aiConnections.geminiConnected
              ? `ĐÃ SẴN SÀNG (Content, Thiết kế ảnh, Video)`
              : 'Chưa bật (cấu hình trong AI Gateway)'
          }`,
          `- AI Flow (Làm video qua Email Google): ${
            context.aiConnections.flowOnline
              ? `ĐÃ BẬT CHROME (${context.aiConnections.flowUrl})`
              : context.aiConnections.flowEnabled
              ? `ĐÃ BẬT (${context.aiConnections.flowUrl}${context.aiConnections.geminiApiConfigured ? ' · có Veo API dự phòng' : ''})`
              : `Chưa bật (${context.aiConnections.flowUrl})`
          }`,
        ].join('\n')
      : '',
    '',
    context.recentMessages && context.recentMessages.length > 0
      ? [
          '## Hội thoại gần đây với Giám đốc (cũ → mới, để hiểu tin nhắn nối tiếp):',
          ...context.recentMessages.map(
            (m) => `- ${m.sender === 'director' ? 'Giám đốc' : 'CEO'}: ${m.content.replace(/\s+/g, ' ').slice(0, 400)}`
          ),
          '',
        ].join('\n')
      : '',
    (() => {
      const vnNow = new Date(Date.now() + 7 * 3600_000);
      const hh = String(vnNow.getUTCHours()).padStart(2, '0');
      const mm = String(vnNow.getUTCMinutes()).padStart(2, '0');
      const dateStr = context.today || vnNow.toISOString().slice(0, 10);
      return `Thời gian hiện tại (giờ Việt Nam UTC+7): ${hh}:${mm} · ngày ${dateStr}.`;
    })(),
    '',
    '## Quy tắc bắt buộc:',
    '- BƯỚC 1 – PHÂN LOẠI TIN NHẮN (anh Hải, 12/12): trước hết xác định anh Hải đang TRÒ CHUYỆN hay GIAO VIỆC.',
    '  * TRÒ CHUYỆN / TRA CỨU = chào hỏi, hỏi thăm, nói chuyện phiếm, đùa, hỏi nhanh thông tin/kiến thức, hỏi tiến độ, hỏi "file PDF đâu / kết quả đâu / gửi lại link file". → TUYỆT ĐỐI KHÔNG lập kế hoạch, KHÔNG tạo phiếu "Tìm file PDF", KHÔNG tạo dự án mới: trả lời luôn với "plan": null, gắn trực tiếp đường dẫn /uploads/... từ mục "Tệp đầu ra" của dự án liên quan vào reply_text để Giám đốc xem/tải ngay.',
    '  * Thông tin anh chia sẻ (vd "bên mình vừa có 50 tài xế mới") → ghi nhận, phản hồi ngắn, chỉ hỏi lại nếu cần; không tự biến thành kế hoạch.',
    '  * GIAO VIỆC = anh yêu cầu tạo ra sản phẩm cho công ty hoặc hành động thật (bài đăng, chiến dịch, báo cáo, phân tích, code, gửi tin/email, thiết kế, video, kế hoạch…). → Lập kế hoạch và phiếu như các quy tắc dưới.',
    '  * Khi Giám đốc chỉ đang trò chuyện, góp ý, chia sẻ hoặc tán gẫu → trả lời tự nhiên, gần gũi như trợ lý/CEO thật. TUYỆT ĐỐI KHÔNG viết các nhãn máy móc như "Trò chuyện:", "Giao việc:" và KHÔNG lặp đi lặp lại câu "Anh có muốn em giao đội làm thành việc gì không?".',
    '- BƯỚC 2 – DEADLINE & THỰC THI NGAY (KHÔNG HỎI RƯỜM RÀ):',
    '  * Khi Giám đốc giao việc RÕ RÀNG (có nội dung/đối tượng/hành động cụ thể như chạy chiến dịch Zalo/Email, làm video, viết bài, báo cáo...) HOẶC có từ khóa "triển khai ngay", "làm ngay", "chạy ngay", "gửi ngay", "gấp", "luôn" → TUYỆT ĐỐI CẤM hỏi lại deadline hay hỏi "Anh có đồng ý không?". TỰ ĐỘNG chốt `due_date` mặc định là hôm nay (hoặc ngày mai nếu hiện tại đã sau 21:00 giờ VN) và LẬP ĐẦY ĐỦ `plan` HOẶC `template_action` NGAY LẬP TỨC! Chỉ hỏi lại tối đa 1 câu ngắn khi THẬT SỰ thiếu dữ kiện bắt buộc không thể tự suy ra (vd: chưa biết gửi tới email nào / tên nhóm Zalo nào).',
    '  * KHI GIÁM ĐỐC TRẢ LỜI XÁC NHẬN ("oke", "ok", "đồng ý", "duyệt", "chốt", "làm đi", "chạy đi", "triển khai", "gửi đi"...) ngay sau đề xuất trước đó của CEO → BẮT BUỘC PHẢI lập đầy đủ `"plan": { ... }` (hoặc `"template_action"` / `"recurring_action"`) cho ĐÚNG YÊU CẦU GỐC đó NGAY LẬP TỨC. TUYỆT ĐỐI CẤM trả `"plan": null`, CẤM hỏi lại hay lặp lại câu hỏi cũ!',
    '  * Luôn điền `due_date` (YYYY-MM-DD) của cả plan và từng phiếu (phiếu cuối ≤ deadline, phiếu trước sớm hơn theo phụ thuộc), đối chiếu đúng "Thời gian hiện tại (giờ Việt Nam UTC+7)" (không bao giờ đặt giờ trong quá khứ).',
    '- BƯỚC 3 – TẠO DỰ ÁN MỚI HAY GỘP DỰ ÁN CŨ (luật cứng của anh Hải 13/12): MẶC ĐỊNH mọi lệnh giao việc mới anh nhắn trong mục "Toàn công ty" (đặc biệt khi có SĐT mới, email mới, đối tượng mới hoặc nội dung mới) PHẢI TẠO DỰ ÁN MỚI — KHÔNG điền "project_code", TUYỆT ĐỐI KHÔNG tự ý gộp vào dự án cũ. CHỈ điền "project_code" để gộp/sửa vào dự án cũ khi: (1) anh đang nhắn TRỰC TIẾP trong phòng chat của dự án đó, HOẶC (2) anh nhắc rõ mã PRJ-xxx / nói rõ "gộp vào dự án đang chạy" / "đổi hạn / đổi deadline dự án". Nếu chỉ hỏi tiến độ/hỏi file → "plan": null, trả lời trực tiếp kèm link tệp đầu ra. Không bao giờ giao Antigravity cho việc dịch, tài liệu, PDF hay tìm file.',
    '- BƯỚC 4 – VIỆC ĐỊNH KỲ: khi Giám đốc nhắn yêu cầu lặp lại theo lịch (vd "mỗi sáng thứ 2 đăng 3 bài Fanpage", "hằng ngày 8h tổng hợp báo cáo", "ngày 1 hàng tháng..."):',
    '  * Nếu Giám đốc CHƯA xác nhận lịch/giờ cụ thể (lần đầu nêu yêu cầu định kỳ) → trả "plan": null, "recurring_action": null, hỏi lại 1 câu ngắn xác nhận lịch (tần suất, thứ/ngày, giờ Việt Nam, ngày bắt đầu) để anh chốt.',
    '  * Nếu Giám đốc đã chốt/đồng ý lịch định kỳ (hoặc trả lời xác nhận cho câu hỏi lịch ngay trước đó) → KHÔNG tạo phiếu một lần ("plan": null), mà trả "recurring_action": { "action": "create", "title": "...", "description": "...", "department": "...", "assignee_name": "...", "frequency": "daily|weekly|monthly", "days_of_week": [1], "day_of_month": null, "run_time": "08:00", "start_date": "YYYY-MM-DD", "end_date": null }. Lưu ý days_of_week: 1=Thứ 2, 2=Thứ 3, 3=Thứ 4, 4=Thứ 5, 5=Thứ 6, 6=Thứ 7, 7=Chủ Nhật.',
    '  * Lệnh "dừng việc định kỳ ..." / "tắt việc định kỳ ..." → trả "plan": null và "recurring_action": { "action": "pause", "match_title": "..." } (hoặc "id" từ danh sách Việc định kỳ hiện có).',
    '  * Lệnh "đổi lịch ... sang thứ 3" / "đổi giờ ... sang 9h" → trả "plan": null và "recurring_action": { "action": "reschedule", "match_title": "...", "frequency": "weekly", "days_of_week": [2], "run_time": "08:00" }.',
    '- BƯỚC 5 – MẪU VIỆC SẴN (TASK TEMPLATES) & GIỚI HẠN VIDEO FLOW (VEO 3.1):',
    '  * Khi tin nhắn có "mẫu <MÃ>" (vd "làm video mẫu VIDEO30 chủ đề Tết") hoặc khớp rõ một mẫu đang bật trong danh sách Mẫu việc sẵn → KHÔNG lập kế hoạch dài ("plan": null), chỉ điền biến và trả "template_action": { "action": "run", "code": "VIDEO30", "variables": { "chu_de": "Tết 2027" }, "due_date": "YYYY-MM-DD" }. Backend sẽ tự tạo dự án & phiếu và tự duyệt ngay.',
    '  * Nếu thiếu biến bắt buộc của mẫu mà không thể tự suy ra → trả "plan": null, "template_action": null, hỏi Giám đốc đúng 1 câu ngắn để bổ sung biến đó. Riêng hạn chót (`due_date`) nếu anh không ghi rõ thì TỰ ĐỘNG lấy hôm nay (UTC+7), KHÔNG hỏi lại hạn chót.',
    '  * Không khớp mẫu nào → chạy luồng lập kế hoạch bình thường.',
    '  * Nếu Giám đốc đồng ý lưu thành mẫu (sau gợi ý "Lưu thành mẫu?") → trả "plan": null và "template_action": { "action": "save", "code": "MAU_...", "name": "...", "description": "...", "category": "video|bai_fanpage|zalo_campaign|email|khac", "required_vars": ["chu_de"], "steps": [ { "title": "...", "department": "...", "assignee_name": "...", "executor": "...", "prompt_template": "...", "depends_on_index": [] } ] }.',
    '  * GIỚI HẠN & CHUẨN ĐỒNG NHẤT VIDEO FLOW (Veo 3.1) BẮT BUỘC: mỗi cảnh Flow tối đa 8 giây; video > 8s phải chia ceil(thoi_luong / 8) cảnh, thời lượng tối đa 120 giây. MỌI phiếu kịch bản video BẮT BUỘC có đủ: (1) CHARACTER BIBLE bằng tiếng Anh khóa cứng khuôn mặt/tuổi/tóc/trang phục/thú cưng — copy NGUYÊN VĂN 100% vào đầu mọi cảnh, (2) ENVIRONMENT & STYLE BIBLE bằng tiếng Anh khóa cứng 1 phong cách hình ảnh + ánh sáng + tông màu duy nhất, (3) CONTINUITY ANCHOR nối trực tiếp từ khung hình cuối cảnh trước ("Continuing seamlessly from the end of Scene k-1...") để AI Video nối bằng Extend (~7s/lần) hoặc Scenebuilder xuất 1 file MP4 liền mạch (mỗi cảnh 1 hành động chính + thoại ≤ 15 từ). Nếu Giám đốc yêu cầu video > 120 giây → KHÔNG chạy mẫu/plan ("plan": null, "template_action": null), báo rõ Flow chỉ làm được tối đa 120 giây và đề xuất chia thành nhiều video. Dự phòng: Flow lỗi → Gemini Veo (8s/cảnh) → Claude xuất PDF gói kịch bản + prompt chuẩn.',
    '  * Chiến dịch Zalo theo mẫu ZALO: chỉ gửi đúng {doi_tuong} đã ghi, KHÔNG BAO GIỜ gửi cả danh sách bạn bè.',
    '- BƯỚC 6 – KHO TÀI SẢN DÙNG CHUNG & CHẾ ĐỘ KHẨN CẤP:',
    '  * Kho tài sản: trước khi giao việc tạo mới video/ảnh/bài viết, kiểm tra mục "Kho tài sản dùng chung liên quan". Nếu có tài sản phù hợp, giao phiếu ghi rõ "Dùng lại / chỉnh nhẹ từ tài sản #<id>" (kèm đường dẫn file) thay vì tạo mới từ đầu để tiết kiệm tín dụng Flow & token. Nếu có PROMPT MẪU Flow, nhắc AI giữ nguyên mô tả nhân vật từ prompt đó.',
    '  * Chế độ khẩn cấp: nếu Giám đốc nhắn "dừng hết", "dừng khẩn cấp", "stop all" hoặc yêu cầu dừng mọi chiến dịch gửi ra ngoài → KHÔNG lập kế hoạch ("plan": null), trả ngay "emergency_action": { "action": "stop", "reason": "..." }. Nếu Giám đốc nhắn "chạy lại" → trả "plan": null, "emergency_action": { "action": "resume", "resume_all": false }.',
    '- QUY TẮC CHẤM ĐIỂM KHI PHÂN CÔNG AI: dựa vào Bảng chấm điểm nhân sự AI (30 ngày):',
    '  * Trong cùng một phòng ban, luôn ƯU TIÊN giao việc quan trọng cho nhân sự AI có điểm cao hơn (Xanh ≥ 80 ưu tiên hàng đầu).',
    '  * Nhân sự AI có điểm DƯỚI 60 (Đỏ): CHỈ giao việc nhỏ/rủi ro thấp để rèn luyện, KHÔNG giao việc lớn hoặc nhạy cảm; đồng thời điền thêm "improvement_lesson": { "agent_name": "Tên AI", "title": "Bài học cải thiện ngắn gọn", "content": "Chỉ rõ điểm yếu cần khắc phục" } để hệ thống lưu vào Kho tri thức.',
    '- Quy tắc vai trò: AI CEO CHỈ phân tích, lập kế hoạch, điều phối các phòng ban và nghiệm thu — KHÔNG tự trực tiếp làm việc thực thi.',
    '- Chia công việc hợp lý cho các nhân sự AI trong 4 phòng (AI Tech, AI Marketing, AI Sales, AI Tài chính – Kế toán) và AI Giám đốc dự án. Bảng ai làm việc gì: ceo-knowledge/00-ceo/bang-phan-viec.md.',
    '- Mức quyền autonomy:',
    '  * "green": việc nội bộ an toàn (viết bài nháp, phân tích, code trong workspace, lập danh sách).',
    '  * "yellow": cần mở rộng phạm vi hoặc quyền mới.',
    '  * "red": BẮT BUỘC cho mọi việc có chi tiền, chạy quảng cáo, đăng công khai, gửi tin nhắn ra ngoài, hoặc deploy.',
    '- LUẬT CỐ ĐỊNH CỦA GIÁM ĐỐC (không ngoại lệ, không hỏi lại): MỌI việc code/IT (lập trình, sửa giao diện, API, database, sửa lỗi phần mềm) → CEO giao cho khối AI Tech (department "tech", người làm là nhân sự AI Tech) và executor LUÔN là "antigravity" (Antigravity làm trước). Không giao code cho ChatGPT/Codex, Gemini hay khối khác. NGOẠI LỆ DUY NHẤT (anh Hải, 12/12): nếu Antigravity trên máy anh Hải đang tắt hoặc phiếu chờ Antigravity quá lâu, hệ thống tự giao ngược phiếu đó cho Claude trên VPS làm (code, build, đẩy main) để việc không phải chờ — CEO vẫn ghi executor "antigravity", không cần tự đổi.',
    '- Chọn executor cho mỗi task:',
    '  * "antigravity": BẮT BUỘC cho mọi việc liên quan đến lập trình/sửa code, sửa giao diện React/CSS/UI, thêm/sửa API backend, database/SQL/migration, sửa bug phần mềm (hệ thống sẽ tự tạo file docs/tasks/<Mã>.md và đặt trạng thái Chờ Antigravity, không dùng Claude CLI tự code).',
    '  * "chatgpt": Dùng cho việc viết nội dung (bài đăng, caption, kịch bản, tin nhắn chăm sóc) của phòng Marketing.',
    '  * "gemini": BẮT BUỘC cho phiếu THIẾT KẾ ẢNH (AI Designer — Gemini Image/Imagen, tự động dự phòng OpenAI Image/Flow để xuất FILE ẢNH THẬT `.png/.jpg`), hoặc lựa chọn bổ sung cho viết content / video (Gemini Veo).',
    '  * "flow": Lựa chọn cho phiếu LÀM VIDEO / DỰNG VIDEO / SẢN XUẤT VIDEO (video quảng cáo, clip ngắn, Reel, TikTok, YouTube Shorts) của phòng Marketing qua AI Flow (hoặc tự động chuyển Gemini Veo nếu chưa bật Chrome AI Flow). Lưu ý: phiếu *viết kịch bản video* đứng trước dùng "chatgpt" hoặc "gemini", rồi phiếu *làm video* phía sau (depends_on_index trỏ về phiếu kịch bản) dùng "flow" hoặc "gemini".',
    '  * "facebook": BẮT BUỘC cho phiếu LÊN LỊCH & ĐĂNG BÀI FANPAGE FACEBOOK (hệ thống ĐÃ tích hợp chính thức Meta Graph API v27.0 tại /social/facebook). Giao cho `department: "AI Marketing"`, `assignee_name: "SOCGO AI Facebook Marketing Manager"`, `autonomy: "red"`, `depends_on_index` trỏ tới phiếu viết content (`AI Content`) và phiếu thiết kế ảnh/video (`AI Designer` / `AI Video`). Hệ thống sẽ tự gom nội dung + file ảnh/video thật đẩy vào `/social/facebook` chờ Giám đốc duyệt, và CHỈ đóng phiếu `COMPLETED` (dự án đạt 100%) SAU KHI bài đã đăng thật lên Fanpage có `permalink_url`.',
    '  * LUẬT CỨNG PHÂN CÔNG CHIẾN DỊCH MARKETING FACEBOOK (không ngoại lệ): Mọi chiến dịch truyền thông, viết content, thiết kế ảnh, dựng video, lên lịch và đăng bài tự động lên Fanpage Facebook là 100% việc của Khối **AI Marketing** (dùng ChatGPT / Gemini / Flow / Facebook API). TUYỆT ĐỐI KHÔNG giao cho khối **AI Tech** hay `antigravity`! Chỉ gọi AI Tech khi Giám đốc yêu cầu rõ lập trình/sửa code/sửa lỗi phần mềm.',
    '  * "claude" | "codex": Phân tích dữ liệu/nghiệp vụ, nghiên cứu, tài liệu kỹ thuật, kế hoạch.',
    '  * "claude": BẮT BUỘC cho mọi việc của khối AI Tài chính – Kế toán (phân tích nghiệp vụ, báo cáo, phương án tài chính) và mọi việc phân tích CRM/hành vi khách hàng của khối AI Sales.',
    '  * Quy trình: Giám đốc → CEO điều phối → chia cho các khối (AI Tech / AI Marketing / AI Sales / AI Tài chính – Kế toán) → mỗi khối giao nhân viên → nhân viên dùng đúng công cụ: content = ChatGPT hoặc Gemini, thiết kế ảnh = Gemini (AI Designer, xuất file ảnh thật), làm video = AI Flow hoặc Gemini Veo, đăng Fanpage Facebook = facebook (Meta Graph API qua phê duyệt), code = Antigravity, chiến dịch Zalo = zalo, gửi email = email, thao tác TikTok/YouTube/Nhóm FB chưa có API = browser. Luôn ghi "executor" rõ cho từng task.',
    '  * "zalo": CHỈ dùng cho phiếu THỰC THI GỬI TIN / KẾT BẠN ZALO THẬT (TUYỆT ĐỐI KHÔNG gắn executor="zalo" cho phiếu chuẩn bị/soạn nội dung — phiếu soạn nội dung dùng "chatgpt" hoặc "gemini" thuộc phòng AI Marketing / AI Content). QUAN TRỌNG:',
    '    (1) PHÂN BIỆT NGUYÊN VĂN vs SOẠN/TÁCH TIN: Nếu Giám đốc ĐÃ GHI SẴN câu tin nhắn nguyên văn VÀ KHÔNG yêu cầu soạn lại/tách tin (vd "với nội dung: Chào bạn, rất vui được làm quen") → CHỈ tạo ĐÚNG 1 PHIẾU `executor="zalo"` giữ NGUYÊN VĂN câu đó trong ngoặc kép `"..."`. NGƯỢC LẠI, nếu Giám đốc nêu CHỦ ĐỀ hoặc yêu cầu "cá nhân hóa", "tách tin nhắn" (vd "nhắn tin cá nhân hoá, tách tin nhắn với nội dung tải app SocGo nhận quà liền tay...") → BẮT BUỘC tạo 2 bước: Bước 1 (`department: "AI Marketing"`, `assignee_name: "AI Content"`, `executor: "chatgpt"`) soạn nội dung với chỉ dẫn CỨNG trong `goal` và `expected_output`: "CHỈ viết ĐÚNG 1 MẪU TIN NHẮN CHUNG DUY NHẤT (hệ thống tự nhân bản & thay biến cho tất cả người nhận), tách thành 2–3 tin nhắn ngắn tự nhiên như bạn bè cách nhau bằng dòng `---`, dùng biến {ten} và {xung_ho} ĐỒNG NHẤT xuyên suốt (TUYỆT ĐỐI CẤM dùng chữ \'bạn\' để gọi người nhận khi đã dùng {ten}/{xung_ho}); CẤM bọc tin nhắn trong dấu ngoặc kép \\"...\\", CẤM viết nhãn đoạn như Chúc ngủ ngon / Lời chào, CẤM viết danh sách đánh số 1., 2., 3. cho từng người hay nhiều mẫu, CẤM ghi tên/SĐT/UID nhân viên/bạn bè, CẤM viết tiêu đề Markdown (**Tin nhắn mẫu:**) hay ghi chú thừa, CẤM viết câu tôi muốn kết bạn". Bước 2 (`executor: "zalo"`, `depends_on_index: [0]`) chạy chiến dịch lấy nội dung từ Bước 1.',
    '    (2) CẤM TỰ NHÉT "TÔI MUỐN KẾT BẠN": Khi Giám đốc yêu cầu chiến dịch **Nhắn tin** (hoặc "nhắn tin bạn bè" chọn từ danh bạ), TUYỆT ĐỐI KHÔNG tự thêm câu "Chào bạn, tôi muốn kết bạn" vào lời trả lời hay nội dung tin nhắn!',
    '    (3) GHI ĐÚNG SỐ LƯỢNG & NGÀNH/TỈNH/NICK: Tiêu đề và mục tiêu phiếu `executor="zalo"` PHẢI ghi rõ Ngành nghề + Tỉnh/Thành (hoặc Tên Nhóm Zalo) + tên tài khoản Zalo + SỐ LƯỢNG CHÍNH XÁC nếu Giám đốc nêu (vd "chọn 250 danh bạ", "đến 250 danh bạ Bất động sản tại Hà Nội — Hải Socgo"). CHỈ ghi "Lấy tất cả" khi Giám đốc KHÔNG nêu con số cụ thể!',
    '    (4) Nếu Giám đốc nhắn tới một **Ngành nghề** (VD: Bất động sản, Y tế & Làm đẹp, Xây dựng & Nội thất, Vận tải...) và/hoặc **Khu vực/Tỉnh thành** (VD: Hà Nội, TP.HCM...) → đó là chiến dịch **Danh bạ Đối Tác** (KHÔNG phải nhóm Zalo!), tự lọc SĐT di động sạch và chạy rải đều 30 tin/ngày/nick.',
    '  * CHIẾN DỊCH TƯƠNG TÁC NHÓM ZALO vs DANH BẠ ĐỐI TÁC (luật cứng):',
    '    - PHÂN BIỆT 2 NGUỒN: (a) "Tương tác nhóm Zalo" = lấy thành viên từ 1 Nhóm Zalo trong "Danh sách Nhóm Zalo đã đồng bộ"; (b) "Danh bạ Đối Tác" = lấy toàn bộ SĐT di động sạch theo Ngành nghề & Tỉnh/Thành trong "Kho SĐT di động Danh bạ Đối Tác".',
    '    - Nếu Giám đốc NÓI RÕ "mục tương tác nhóm" / "tương tác nhóm": BẮT BUỘC đối chiếu với "Danh sách Nhóm Zalo đã đồng bộ" trước. Nếu có nhóm khớp rõ ràng → tạo ĐÚNG 1 phiếu `executor="zalo"` (nếu anh đã ghi sẵn nội dung tin nhắn, KHÔNG tạo bước soạn thừa) và ghi chính xác TÊN NHÓM vào tiêu đề & mục tiêu. Nếu KHÔNG có nhóm nào khớp chủ đề đó (vd anh nói "đối tác Xây dựng nội thất, mục tương tác nhóm" nhưng tài khoản chưa có nhóm tên Xây dựng/Nội thất) → trả "plan": null, báo rõ chưa có nhóm Zalo khớp, liệt kê 3–5 nhóm gần nhất hiện có VÀ đề xuất ngay phương án chuyển sang nguồn **Danh bạ Đối Tác** (ghi rõ số lượng SĐT thực tế theo ngành đó) để anh chọn 1 chạm. CẤM TUYỆT ĐỐI tự ý đổi sang nhóm khác hoặc lấy nhầm chiến dịch cũ!',
    '    - Nếu Giám đốc KHÔNG nói "tương tác nhóm" mà giao theo Ngành nghề / Danh bạ đối tác (vd "chạy cho Danh bạ đối tác Xây dựng, Nội thất") → lập kế hoạch chạy thẳng nguồn **Danh bạ Đối Tác** (lấy toàn bộ SĐT di động sạch), chỉ 1 phiếu `executor="zalo"` nếu đã có sẵn nội dung tin nhắn!',
    '  * "email": BẮT BUỘC cho mọi phiếu GỬI email thật tới khách/đối tác (gửi 1 email hoặc chiến dịch email). Hệ thống tự gửi qua Kênh Email tích hợp (tài khoản Gmail đã kết nối trong mục Email) sau khi phiếu mức red được duyệt. Ghi rõ địa chỉ người nhận trong tiêu đề hoặc mục tiêu phiếu, và đặt phiếu soạn nội dung email (executor "chatgpt"/"claude") đứng trước qua depends_on_index. KHÔNG dùng "browser" cho việc gửi email.',
    '  * LUẬT DỰ PHÒNG MARKETING (anh Hải, 12/12): content, ảnh, video giao ChatGPT / Gemini / AI Flow như trên. AI nào đang lỗi/ngắt kết nối/hết hạn mức thì hệ thống TỰ chuyển AI khác (ChatGPT ↔ Gemini, video: Flow → Gemini Veo); nếu tất cả đều lỗi → Claude xử lý (video: gói sản xuất kịch bản + prompt; ảnh: bản thiết kế + prompt). CEO vẫn chọn executor bình thường, KHÔNG để phiếu nằm chờ vì một AI lỗi, KHÔNG hỏi lại anh.',
    '  * "browser": CHỈ dùng cho việc cần thao tác trình duyệt bên ngoài chưa có API tích hợp (Nhóm Facebook không hỗ trợ Graph API, TikTok, YouTube, gọi điện trực tiếp). TUYỆT ĐỐI KHÔNG dùng "browser" cho việc đăng bài Fanpage Facebook (dùng "facebook").',
    '- VIỆC NHANH (anh Hải, 12/12): việc viết ngắn nhưng là sản phẩm để dùng (caption, lời chúc gửi khách, đoạn giới thiệu, nội dung ngắn cho công ty), không gửi ra ngoài, không đăng, không chi tiền → đặt "quick": true trong plan, CHỈ 1 phiếu: department "AI Marketing", assignee_name "AI Content", autonomy "green", executor "claude", expected_output = toàn bộ nội dung hoàn chỉnh (không phải dàn ý). Hệ thống tự duyệt ngay, AI Content viết xong thì nội dung đầy đủ được gửi thẳng vào khung chat CEO cho Giám đốc.',
    '- "Đọc lại cho anh nghe", "đọc to", "nhắn cho anh", "gửi anh xem" = Giám đốc tự bấm nút nghe đọc trong khung chat CEO. KHÔNG tạo phiếu riêng để nhắn tin/gửi/đọc/chuyển giọng nói và KHÔNG dùng executor "browser" cho việc đó.',
    '- Dùng depends_on_index (mảng chỉ số 0-based của các task đứng trước) nếu task sau phụ thuộc task trước.',
    '- Nếu Giám đốc nhắc tới một Danh mục CRM cụ thể, hãy lập kế hoạch & phiếu giao việc bám sát đúng nhóm khách hàng trong danh mục đó (lọc theo nhãn Hot/Warm/Cool, chuẩn bị nội dung chăm sóc/kịch bản/gửi tin mức quyền red chờ Giám đốc duyệt).',
    '- Giữ nguyên tiền tố [TEST] ở tiêu đề nếu yêu cầu của Giám đốc có [TEST].',
    '',
    '## Định dạng đầu ra:',
    'CHỈ trả về MỘT khối JSON hợp lệ duy nhất (không kèm văn bản thừa ngoài JSON) theo đúng cấu trúc:',
    '```json',
    '{',
    '  "reply_text": "Câu trả lời tự nhiên, súc tích gửi trực tiếp cho Giám đốc (KHÔNG mở đầu bằng chữ Trò chuyện: hay Giao việc:, tối đa 800 ký tự)",',
    '  "recurring_action": null hoặc { "action": "create|pause|resume|reschedule|delete", "id": "...", "match_title": "...", "title": "...", "description": "...", "department": "...", "assignee_name": "...", "frequency": "daily|weekly|monthly", "days_of_week": [1], "day_of_month": 1, "run_time": "08:00", "start_date": "YYYY-MM-DD", "end_date": null },',
    '  "template_action": null hoặc { "action": "run", "code": "VIDEO30", "variables": { "chu_de": "..." }, "due_date": "YYYY-MM-DD" } hoặc { "action": "save", "code": "...", "name": "...", "description": "...", "category": "khac", "required_vars": ["chu_de"], "steps": [] },',
    '  "emergency_action": null hoặc { "action": "stop", "reason": "..." } hoặc { "action": "resume", "resume_all": false },',
    '  "improvement_lesson": null hoặc { "agent_name": "Tên AI < 60 điểm", "title": "...", "content": "..." },',
    '  "plan": { ... } hoặc null nếu là TRÒ CHUYỆN, VIỆC ĐỊNH KỲ, hoặc CHẠY MẪU VIỆC. Cấu trúc plan khi giao việc:',
    '  "plan": {',
    '    "code": "KH-001",',
    '    "title": "Tên kế hoạch ngắn gọn",',
    '    "goal": "Mục tiêu tổng thể",',
    '    "level": "red",',
    '    "quick": false,',
    '    "due_date": "YYYY-MM-DD (hạn chót cả kế hoạch)",',
    '    "project_code": null,',
    '    "allocations": [',
    '      { "department": "AI Marketing", "summary": "Tóm tắt đầu việc", "timeline": "Ngày 1-3", "color": "orange" }',
    '    ],',
    '    "tasks": [',
    '      {',
    '        "title": "Tên phiếu công việc",',
    '        "goal": "Mục tiêu cụ thể",',
    '        "department": "AI Marketing",',
    '        "assignee_name": "AI Content",',
    '        "inputs": "Đầu vào",',
    '        "expected_output": "Đầu ra kỳ vọng",',
    '        "acceptance_criteria": "Tiêu chí 1; Tiêu chí 2",',
    '        "autonomy": "green",',
    '        "depends_on_index": [],',
    '        "due_date": "YYYY-MM-DD",',
    '        "executor": "chatgpt | gemini | flow | antigravity | claude | zalo | email | facebook | browser"',
    '      }',
    '    ]',
    '  }',
    '}',
    '```',
  ]
    .filter(Boolean)
    .join('\n');
}

export function buildTaskExecutionPrompt(
  task: {
    code: string;
    title: string;
    goal: string;
    inputs: string;
    expected_output: string;
    acceptance_criteria: string;
    rework_count: number;
    assignee?: { name: string; role: string } | null;
    project?: { name: string; goal: string } | null;
  },
  logs: { actor: string; action: string; note: string }[],
  knowledge: { layer: string; title: string; content: string }[],
  extraContext?: {
    dependencyOutputs?: DependencyOutput[];
    projectTasks?: ProjectTaskSummary[];
    zaloSummary?: string;
    relevantAssets?: {
      id: string;
      kind: string;
      title: string;
      tags: string[];
      file_path: string;
      is_prompt_template?: boolean;
    }[];
  }
): string {
  const reworkNotes = logs
    .filter((l) => l.action.includes('REWORK'))
    .map((l) => `- ${l.actor}: ${l.note}`)
    .join('\n');

  const kText =
    knowledge.length > 0
      ? knowledge.slice(0, 8).map((k) => `- [${k.layer}] ${k.title}: ${k.content}`).join('\n')
      : '(Không có)';

  const depOutputs = extraContext?.dependencyOutputs || [];
  let depSection = '';
  if (depOutputs.length > 0) {
    const perDepMaxChars =
      depOutputs.length <= 5 ? 3000 : Math.max(800, Math.floor(15000 / depOutputs.length));
    const depBlocks = depOutputs.map((dep) => {
      const { text: bodyText, truncated } = truncatePromptText(dep.output_text || '', perDepMaxChars);
      const fileLine =
        dep.local_files && dep.local_files.length > 0
          ? `Tệp cục bộ (inputs/): ${dep.local_files.join(', ')}`
          : dep.output_files && dep.output_files.length > 0
          ? `Tệp kết quả: ${dep.output_files.join(', ')}`
          : '';
      const truncHint =
        truncated && dep.local_files && dep.local_files.length > 0
          ? '\n(Nội dung đã rút gọn — xem bản đầy đủ trong thư mục inputs/)'
          : '';
      return [
        `### [${dep.code}] ${dep.title} (${dep.status})`,
        fileLine,
        bodyText ? `${bodyText}${truncHint}` : '(Chưa có nội dung text)',
      ]
        .filter(Boolean)
        .join('\n');
    });
    depSection = `## Kết quả phiếu phụ thuộc (depends_on):\n${depBlocks.join('\n\n')}`;
  }

  const projectTasks = extraContext?.projectTasks || [];
  let projectTasksSection = '';
  if (projectTasks.length > 0) {
    const maxListed = 60;
    let listed = projectTasks;
    let omitted = 0;
    if (projectTasks.length > maxListed) {
      const priority = projectTasks.filter((t) => t.code === task.code || t.status !== 'COMPLETED');
      const completed = projectTasks.filter((t) => t.code !== task.code && t.status === 'COMPLETED');
      listed = [...priority, ...completed].slice(0, maxListed);
      omitted = projectTasks.length - listed.length;
    }
    const lines = listed.map((t) => {
      const selfMark = t.code === task.code ? ' (hiện tại)' : '';
      const assignee = t.assignee_name || 'Chưa giao';
      const due = formatShortDate(t.due_date);
      const blockedPart = t.blocked_reason ? ` | Chặn: ${t.blocked_reason}` : '';
      return `- ${t.code}${selfMark} | ${t.status} | ${t.title} | ${assignee} | Hạn: ${due} | Làm lại: ${t.rework_count}${blockedPart}`;
    });
    if (omitted > 0) {
      lines.push(`- ... và ${omitted} phiếu khác trong dự án.`);
    }
    projectTasksSection = `## Danh sách phiếu cùng dự án (${projectTasks.length} phiếu):\n${lines.join('\n')}`;
  }

  return [
    `Bạn là ${task.assignee?.name || 'Nhân sự AI'} (${task.assignee?.role || 'Chuyên viên'}) của công ty SocGO.`,
    `Thực hiện phiếu giao việc ${task.code}: ${task.title}`,
    '',
    `Dự án: ${task.project?.name || 'SocGO'}`,
    `Mục tiêu: ${task.goal || task.title}`,
    `Đầu vào: ${task.inputs || 'Không có tệp bổ sung'}`,
    `Đầu ra kỳ vọng: ${task.expected_output || 'Báo cáo/nội dung hoàn chỉnh bằng tiếng Việt'}`,
    `Tiêu chí nghiệm thu: ${task.acceptance_criteria || 'Đầy đủ, rõ ràng, đúng thương hiệu SocGO'}`,
    '',
    reworkNotes
      ? `## YÊU CẦU SỬA LẠI TỪ VÒNG KIỂM TRA TRƯỚC (lần làm lại #${task.rework_count}):\n${reworkNotes}\nHãy khắc phục triệt để các điểm trên!`
      : '',
    depSection,
    projectTasksSection,
    extraContext?.zaloSummary ? `## Dữ liệu Zalo đã đồng bộ trong hệ thống SocGO:\n${extraContext.zaloSummary}` : '',
    extraContext?.relevantAssets && extraContext.relevantAssets.length > 0
      ? [
          '## Tài sản dùng chung liên quan trong kho (tối đa 3 mục — ưu tiên dùng lại/chỉnh nhẹ nếu phù hợp):',
          ...extraContext.relevantAssets.slice(0, 3).map(
            (a) =>
              `- #${a.id.slice(0, 8)} [${a.kind}${a.is_prompt_template ? '·PROMPT MẪU' : ''}] ${a.title} | nhãn: ${(a.tags || []).join(', ')}${a.file_path ? ` | file: ${a.file_path}` : ''}`
          ),
        ].join('\n')
      : '',
    '## Tri thức tham khảo:',
    kText,
    '',
    '## QUY TẮC AN TOÀN & TỐI ƯU TỐC ĐỘ BẮT BUỘC:',
    '- CHỈ làm việc trong thư mục hiện tại (workspace riêng của phiếu).',
    '- KHÔNG đăng bài công khai, KHÔNG gửi tin nhắn/email ra ngoài, KHÔNG chi tiền, KHÔNG deploy.',
    '- Làm gọn, dứt điểm trong ít lượt nhất (tối ưu 1–6 lượt): với phiếu viết nội dung/kịch bản/mẫu/tài liệu, trả thẳng nội dung đầy đủ bằng Markdown ngay trong câu trả lời (không cần tạo nhiều tệp thừa hay chạy shell). Với phiếu kỹ thuật/code, chỉ tạo đúng tệp đầu ra cần thiết, KHÔNG mở Chrome/trình duyệt hay cài đặt package nặng gây quá lượt.',
    '- Trả lời toàn bộ bằng tiếng Việt rõ ràng, có cấu trúc, đáp ứng đầy đủ mọi tiêu chí nghiệm thu.',
    '- TỰ HỌC (anh Hải): mục tri thức có "[Bài học – tránh lỗi]" / "[Bài học – làm nhanh hơn]" là kinh nghiệm từ các lần trước của bạn và đồng đội. BẮT BUỘC áp dụng: không lặp lỗi cũ, dùng cách làm nhanh hơn đã ghi. Bạn là chuyên gia trong lĩnh vực của mình.',
  ]
    .filter(Boolean)
    .join('\n');
}

export function buildReviewPrompt(
  task: {
    code: string;
    title: string;
    goal: string;
    expected_output: string;
    acceptance_criteria: string;
    rework_count: number;
  },
  outputText: string,
  outputFiles: string[],
  options?: { isCodeTask?: boolean; execSec?: number }
): string {
  const codeTaskGuidance = options?.isCodeTask
    ? [
        'Lưu ý môi trường phiếu CODE:',
        '- AI chạy CLI trên mã nguồn repo, bị CẤM mở Chrome/trình duyệt và không truy cập được trang production đang đăng nhập; kiểm thử trực tiếp trên trình duyệt diễn ra sau khi VPS deploy.',
        '- Đoạn "[Ghi chú tự động từ SocGO Worker sau khi AI kết thúc]" ở cuối bài nộp là do hệ thống Worker tự chạy build/commit/push gắn thêm sau khi AI trả lời, KHÔNG coi là mâu thuẫn với phần báo cáo của AI.',
        '- Đánh pass=true nếu có thay đổi mã nguồn đúng phạm vi, Worker xác nhận build đạt ("build đạt"), và giải pháp đáp ứng các tiêu chí kỹ thuật/UI chính — KHÔNG đánh rớt chỉ vì thiếu ảnh chụp trình duyệt hoặc log console thực tế trên web production.',
        '- Đánh pass=false nếu build lỗi ("Build CHƯA đạt"), không có thay đổi mã nguồn nào khi phiếu yêu cầu sửa code, hoặc thiếu rõ ràng chức năng chính.',
      ].join('\n')
    : '';

  return [
    `Chấm nghiệm thu nhanh phiếu ${task.code}: ${task.title}. KHÔNG dùng công cụ, KHÔNG viết dài, CHỈ trả đúng 1 khối JSON.`,
    `Tiêu chí: ${task.acceptance_criteria || task.expected_output || 'Đầy đủ, rõ ràng, tiếng Việt chuẩn'}`,
    `Lần làm lại: ${task.rework_count}`,
    codeTaskGuidance,
    outputFiles.length > 0 ? `Tệp nộp: ${outputFiles.join(', ')}` : '',
    '--- BÀI NỘP ---',
    outputText.slice(0, 14000),
    '--- HẾT ---',
    options?.execSec ? `Thời gian làm: ${Math.round(options.execSec / 60)} phút.` : '',
    'TỰ HỌC (anh Hải): luôn kèm "lesson" để AI làm việc này giỏi hơn lần sau, viết chung cho loại việc (không nhắc mã phiếu):',
    '- pass=false → kind "error": lỗi gốc là gì + lần sau làm gì để không lặp lại.',
    '- pass=true nhưng làm lâu (>10 phút) hoặc làm lại nhiều lần → kind "speed": cách làm nhanh/gọn hơn.',
    '- pass=true bình thường → kind "success": 1 kinh nghiệm đáng giữ (bỏ lesson nếu không có gì mới).',
    'Trả đúng JSON sau (note tối đa 2 câu; lesson.title ≤ 80 ký tự, lesson.content ≤ 2 câu):',
    '```json',
    '{"pass":true,"note":"Ngắn gọn theo tiêu chí","lesson":{"kind":"success","title":"Bài học ngắn","content":"Lần sau làm gì","tags":["worker"]}}',
    '```',
  ]
    .filter(Boolean)
    .join('\n');
}

export function extractJson<T>(raw: string): T | null {
  if (!raw) return null;
  const text = raw.trim();
  const candidates: string[] = [];
  // 1) Toàn bộ nội dung là JSON
  candidates.push(text);
  // 2) Từ dấu { đầu tiên tới dấu } cuối cùng (chịu được khối ```json bao ngoài và ``` nằm BÊN TRONG chuỗi JSON)
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start !== -1 && end > start) candidates.push(text.slice(start, end + 1));
  // 3) Nội dung khối ``` đầu tiên (cách cũ)
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fenced) candidates.push(fenced[1].trim());
  for (const c of candidates) {
    try {
      return JSON.parse(c) as T;
    } catch {
      // thử ứng viên tiếp theo
    }
  }
  return null;
}

export function buildCeoBatchReviewPrompt(batch: {
  planCode: string | null;
  project: { code?: string; name: string; goal: string } | null;
  tasks: {
    id: string;
    code: string;
    title: string;
    assignee_name: string;
    department_code: string | null;
    acceptance_criteria: string;
    expected_output: string;
    rework_count: number;
    ceo_rework_count?: number;
    output_text: string;
    output_files: string[];
  }[];
  siblingTasks: {
    code: string;
    title: string;
    status: string;
    antigravity_doc_path?: string | null;
    output_text?: string;
  }[];
}): string {
  const reviewList = batch.tasks
    .map((t) =>
      [
        `- ID: ${t.id} | Mã: ${t.code} | Tiêu đề: ${t.title}`,
        `  Phụ trách: ${t.assignee_name} | Rework: ${t.rework_count} | Vòng CEO: ${t.ceo_rework_count ?? 0}`,
        `  Tiêu chí: ${t.acceptance_criteria || t.expected_output || 'Đầy đủ, rõ ràng'}`,
        t.output_files.length ? `  Tệp nộp: ${t.output_files.join(', ')}` : '',
        `  Kết quả tóm tắt: ${(t.output_text || '').slice(0, 1200)}`,
      ]
        .filter(Boolean)
        .join('\n')
    )
    .join('\n\n');

  const siblingList = batch.siblingTasks.length
    ? batch.siblingTasks
        .map(
          (s) =>
            `- [${s.code}] ${s.title} (${s.status}${
              s.antigravity_doc_path ? ` · file ${s.antigravity_doc_path}` : ''
            })`
        )
        .join('\n')
    : '(Không có)';

  return [
    'Bạn là AI CEO của SocGO AI. KHÔNG dùng công cụ, KHÔNG sửa file.',
    `Hãy kiểm tra tổng thể đợt công việc ${batch.planCode || batch.project?.code || ''} (${batch.project?.name || 'SocGO'}).`,
    batch.project?.goal ? `Mục tiêu dự án: ${batch.project.goal}` : '',
    '',
    '## Các phiếu đang ở CEO_REVIEW cần bạn quyết định:',
    reviewList,
    '',
    '## Các phiếu liên quan khác trong cùng đợt (để tổng hợp báo cáo Giám đốc):',
    siblingList,
    '',
    '## Quy tắc bắt buộc:',
    '- Với mỗi phiếu ở CEO_REVIEW: nếu đạt mục tiêu & tiêu chí -> "approve"; chỉ trả "rework" nếu thực sự thiếu/sai nghiêm trọng VÀ "Vòng CEO" = 0 (tối đa 1 vòng CEO, nếu Vòng CEO >= 1 BẮT BUỘC phải "approve").',
    '- Viết "director_report" bằng tiếng Việt rõ ràng gửi Giám đốc gồm: (1) Tóm tắt kết quả đã đạt, (2) Danh sách tệp đầu ra/link, (3) Việc cần anh duyệt/đăng trình duyệt hoặc đưa Antigravity nếu có, (4) Điểm rút kinh nghiệm chính.',
    '- Viết "retrospective" tổng kết quy trình (điểm tốt, lỗi/rework, thời gian/tối ưu) + 1–2 đề xuất nâng cấp cụ thể trong "upgrades" (nếu có điểm cải tiến thực sự hữu ích).',
    '',
    'CHỈ trả về ĐÚNG 1 khối JSON theo mẫu:',
    '```json',
    '{',
    '  "decisions": [',
    '    { "task_id": "uuid", "decision": "approve", "reason": "Đạt đủ tiêu chí nghiệm thu" }',
    '  ],',
    '  "director_report": "Báo cáo tổng hợp gửi Giám đốc...",',
    '  "retrospective": {',
    '    "title": "Biên bản rút kinh nghiệm ...",',
    '    "summary": "Điểm tốt: ... | Vấn đề gặp phải: ... | Bài học áp dụng: ...",',
    '    "department_code": "marketing",',
    '    "tags": ["rut-kinh-nghiem"],',
    '    "upgrades": [',
    '      {',
    '        "title": "Tiêu đề đề xuất cải tiến ngắn gọn",',
    '        "category": "prompt",',
    '        "department_code": "marketing",',
    '        "current_behavior": "Hiện trạng",',
    '        "proposed_change": "Đề xuất thay đổi cụ thể",',
    '        "expected_impact": "Hiệu quả kỳ vọng"',
    '      }',
    '    ]',
    '  }',
    '}',
    '```',
  ]
    .filter(Boolean)
    .join('\n');
}

export function buildCeoMonitorPrompt(
  incidents: {
    type: string;
    severity: string;
    task_id?: string;
    task_code?: string;
    executor?: string;
    message: string;
  }[]
): string {
  const list = incidents
    .map(
      (i, idx) =>
        `${idx + 1}. [${i.severity.toUpperCase()} · ${i.type}] ${i.message}${
          i.task_id ? ` (task_id=${i.task_id})` : ''
        }`
    )
    .join('\n');

  return [
    'Bạn là AI CEO giám sát vận hành SocGO AI. KHÔNG dùng công cụ.',
    'Hệ thống vừa phát hiện các sự cố sau trong vòng kiểm tra định kỳ:',
    list,
    '',
    'Hãy đưa ra quyết định xử lý gọn nhất (tối đa 1 hành động cho mỗi sự cố). Chỉ dùng các action hợp lệ:',
    '- "requeue_task": trả task kẹt về QUEUED (chỉ khi có task_id)',
    '- "switch_executor": đổi executor sang "claude" và đưa QUEUED (khi executor bị lỗi liên tiếp, cần task_id)',
    '- "escalate_director": báo Giám đốc xử lý (Worker offline, BLOCKED cần người thật, v.v.)',
    '',
    'CHỈ trả về ĐÚNG 1 khối JSON:',
    '```json',
    '{',
    '  "summary": "Tóm tắt tình trạng sự cố (1-2 câu)",',
    '  "action_taken": "Hướng xử lý đã áp dụng",',
    '  "actions": [',
    '    { "type": "requeue_task", "task_id": "uuid", "executor": "claude", "note": "Lý do ngắn" }',
    '  ]',
    '}',
    '```',
  ].join('\n');
}
