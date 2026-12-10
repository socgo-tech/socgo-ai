/**
 * Cá nhân hóa xưng hô tiếng Việt bằng quy tắc đơn giản theo tên (không dùng API trả phí).
 */

const RANDOM_ICONS = ['😊', '✨', '👋', '🌟', '🤝', '🍀', '🎉', '👍', '☀️', '💪', '🚀'];

const FEMALE_TOKENS = new Set([
  'thi', 'huong', 'linh', 'lan', 'mai', 'ha', 'ngoc', 'thao', 'trang', 'phuong',
  'yen', 'hang', 'van', 'hoa', 'thu', 'nhung', 'nga', 'huyen', 'tram', 'vy',
  'quynh', 'ngan', 'duyen', 'nhi', 'han', 'chi', 'ly', 'my', 'thuy', 'trinh',
  'loan', 'diem', 'thanh', 'tuyet', 'oanh', 'hong', 'dao', 'cam', 'nhu', 'chau',
]);

const MALE_TOKENS = new Set([
  'van', 'minh', 'tuan', 'hung', 'dung', 'binh', 'nam', 'huy', 'hai', 'duc',
  'long', 'phong', 'quan', 'son', 'trung', 'hoang', 'cuong', 'dat', 'khang',
  'khoa', 'kien', 'manh', 'nghia', 'phuc', 'quang', 'tai', 'thang', 'thanh',
  'thinh', 'tien', 'toan', 'tri', 'tung', 'viet', 'vinh', 'vu', 'khanh', 'hieu',
]);

function normalizeToken(s: string): string {
  return s
    .toLocaleLowerCase('vi')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .trim();
}

export function inferVietnameseSalutation(fullName?: string | null): { pronoun: string; shortName: string } {
  const raw = (fullName || '').trim();
  if (!raw || /^\d+$/.test(raw) || raw.toLowerCase().startsWith('zalo ')) {
    return { pronoun: 'anh/chị', shortName: 'bạn' };
  }

  const lower = normalizeToken(raw);
  if (lower.startsWith('anh ')) {
    return { pronoun: 'anh', shortName: raw.slice(4).trim() || raw };
  }
  if (lower.startsWith('chi ')) {
    return { pronoun: 'chị', shortName: raw.slice(4).trim() || raw };
  }

  const parts = raw.split(/\s+/).filter(Boolean);
  const shortName = parts[parts.length - 1] || raw;
  const normParts = parts.map(normalizeToken);

  if (normParts.includes('thi')) {
    return { pronoun: 'chị', shortName };
  }
  const lastToken = normParts[normParts.length - 1] || '';
  if (FEMALE_TOKENS.has(lastToken)) {
    return { pronoun: 'chị', shortName };
  }
  if (MALE_TOKENS.has(lastToken) || normParts.includes('van')) {
    return { pronoun: 'anh', shortName };
  }

  return { pronoun: 'anh/chị', shortName };
}

export function personalizeZaloMessage(template: string, recipientName?: string | null): string {
  const { pronoun, shortName } = inferVietnameseSalutation(recipientName);
  const fullDisplay =
    shortName === 'bạn' ? 'bạn' : pronoun === 'anh/chị' ? shortName : `${pronoun} ${shortName}`;

  return template
    .replace(/\{ten\}/gi, fullDisplay)
    .replace(/\[customer_name\]/gi, fullDisplay)
    .replace(/\{xung_ho\}/gi, pronoun)
    .replace(/\[icon\]/gi, () => RANDOM_ICONS[Math.floor(Math.random() * RANDOM_ICONS.length)])
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function buildAiCskhDraftReply(peerName: string, lastIncomingMessage: string): string {
  const { pronoun, shortName } = inferVietnameseSalutation(peerName);
  const greeting =
    shortName === 'bạn' ? 'Chào anh/chị' : pronoun === 'anh/chị' ? `Chào ${shortName}` : `Chào ${pronoun} ${shortName}`;
  const lower = normalizeToken(lastIncomingMessage || '');

  if (lower.includes('7 cho') || lower.includes('4 cho') || lower.includes('xe')) {
    return `${greeting}, SocGO đang có chương trình tuyển đối tác xe 4–7 chỗ với chính sách minh bạch và hỗ trợ đăng ký nhanh. ${pronoun === 'anh/chị' ? 'Anh/chị' : pronoun.charAt(0).toUpperCase() + pronoun.slice(1)} có muốn em gửi hướng dẫn đăng ký chi tiết không ạ?`;
  }
  if (lower.includes('dang ky') || lower.includes('huong dan') || lower.includes('tham gia') || lower.includes('quan tam')) {
    return `${greeting}, em gửi ${pronoun} thông tin đăng ký đối tác tài xế SocGO nhé: chỉ cần chuẩn bị CCCD, GPLX và giấy tờ xe. ${pronoun === 'anh/chị' ? 'Anh/chị' : pronoun.charAt(0).toUpperCase() + pronoun.slice(1)} thuận tiện trao đổi vào khung giờ nào để bên em hỗ trợ trực tiếp ạ?`;
  }
  if (lower.includes('khong co nhu cau') || lower.includes('khong quan tam') || lower.includes('thoi')) {
    return `Dạ cảm ơn ${pronoun} đã phản hồi ạ. Em xin phép ghi nhận và sẽ không làm phiền thêm. Chúc ${pronoun} một ngày nhiều sức khỏe và bình an!`;
  }
  if (lower.includes('hen') || lower.includes('lich')) {
    return `Dạ em đã ghi nhận lịch trao đổi của ${pronoun} ạ. Trước giờ hẹn đội ngũ SocGO sẽ nhắc nhẹ để ${pronoun} tiện sắp xếp nhé!`;
  }

  return `${greeting}, cảm ơn ${pronoun} đã nhắn tin cho SocGO. Em đã tiếp nhận thông tin và rất sẵn lòng hỗ trợ chi tiết — ${pronoun} cần em tư vấn thêm về nội dung nào ạ?`;
}
