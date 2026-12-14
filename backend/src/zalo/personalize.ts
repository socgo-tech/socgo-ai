/**
 * Cá nhân hóa xưng hô tiếng Việt & tách tin nhắn ngắn tự nhiên cho chiến dịch Zalo
 * (chạy thuần quy tắc nội bộ, không dùng API trả phí).
 */

const RANDOM_ICONS = ['😊', '✨', '👋', '🌟', '🤝', '🍀', '🎉', '👍', '☀️', '💪', '🚀'];

const FEMALE_TOKENS = new Set([
  'thi', 'huong', 'linh', 'lan', 'mai', 'ha', 'ngoc', 'thao', 'trang', 'phuong',
  'yen', 'hang', 'hoa', 'thu', 'nhung', 'nga', 'huyen', 'tram', 'vy',
  'quynh', 'ngan', 'duyen', 'nhi', 'han', 'chi', 'ly', 'my', 'thuy', 'trinh',
  'loan', 'diem', 'tuyet', 'oanh', 'hong', 'dao', 'cam', 'nhu', 'chau',
  'hue', 'hanh', 'phung', 'nguyet', 'suong', 'truc', 'uyen', 'xuan', 'diep',
]);

const MALE_TOKENS = new Set([
  'minh', 'tuan', 'hung', 'dung', 'binh', 'nam', 'huy', 'hai', 'duc',
  'long', 'phong', 'quan', 'son', 'trung', 'hoang', 'cuong', 'dat', 'khang',
  'khoa', 'kien', 'manh', 'nghia', 'phuc', 'quang', 'tai', 'thang',
  'thinh', 'tien', 'toan', 'tri', 'tung', 'viet', 'vinh', 'vu', 'hieu',
  'duy', 'kiet', 'lam', 'loc', 'nhan', 'phat', 'quy', 'sang', 'tan', 'thai',
  'thien', 'trong', 'truong', 'tu', 'tuyen', 'vuong', 'ba', 'bac', 'chung', 'cong',
]);

/**
 * Các cụm từ / từ khóa đặc trưng của tên doanh nghiệp, dự án, khu công nghiệp, tổ chức.
 * Dùng trên chuỗi đã bỏ dấu, viết thường.
 */
const ORG_PHRASES = [
  'cong ty', 'cty', 'tnhh', 'co phan', 'tap doan', 'doanh nghiep', 'hop tac xa', 'htx',
  'chi nhanh', 'van phong', 'trung tam', 'hoc vien', 'tong cong ty', 'lien hiep', 'hiep hoi',
  'ban quan ly', 'bql', 'chu dau tu', 'cdt', 'ubnd',
  'khu cong nghiep', 'kcn', 'cum cong nghiep', 'ccn', 'khu do thi', 'kdt',
  'can ho', 'chung cu', 'toa nha', 'du an', 'bat dong san', 'bds', 'nha dat', 'dia oc',
  'san giao dich', 'khu du lich', 'khu nghi duong', 'ben xe', 'san bay', 'nha may',
  'nha sach', 'cua hang', 'sieu thi', 'nha hang', 'khach san', 'nha nghi', 'phong kham',
  'benh vien', 'nha thuoc', 'tham my', 'dai ly', 'nha phan phoi', 'npp',
  'mam non', 'tieu hoc', 'thcs', 'thpt', 'dai hoc', 'cao dang', 'trung cap',
  'ngan hang', 'bao hiem', 'viet nam', 'vietnam',
];

const ORG_SINGLE_WORDS = new Set([
  'cty', 'tnhh', 'jsc', 'ltd', 'llc', 'inc', 'corp', 'corporation', 'company',
  'group', 'holdings', 'holding', 'homes', 'home', 'land', 'realty', 'property', 'properties',
  'complex', 'tower', 'plaza', 'center', 'centre', 'online', 'shop', 'store', 'mart', 'mall',
  'hotel', 'resort', 'villa', 'garden', 'park', 'city', 'house', 'studio', 'agency', 'media',
  'tech', 'digital', 'solutions', 'solution', 'service', 'services', 'logistics', 'express',
  'travel', 'tour', 'tours', 'academy', 'school', 'clinic', 'hospital', 'bank', 'capital',
  'invest', 'investment', 'trading', 'import', 'export', 'auto', 'motor', 'car', 'cars',
  'food', 'foods', 'coffee', 'cafe', 'restaurant', 'fashion', 'beauty', 'design', 'decor',
  'interior', 'construction', 'engineering', 'industrial', 'independent', 'showroom',
  'spa', 'salon', 'gara', 'garage', 'bds', 'kcn', 'ccn', 'kdt', 'bql', 'cdt', 'htx', 'npp',
  'xuong', 'truong', 'bookland', 'global', 'international',
]);

function normalizeToken(s: string): string {
  return s
    .toLocaleLowerCase('vi')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .trim();
}

/**
 * Kiểm tra xem chuỗi tên đối tượng có phải là tên doanh nghiệp / dự án / tổ chức thay vì tên cá nhân hay không.
 */
export function isOrganizationName(fullName?: string | null): boolean {
  const raw = (fullName || '').trim();
  if (!raw) return false;

  // Bỏ qua tiền tố danh xưng cá nhân phổ biến trước khi xét ký tự dấu chấm
  const strippedHonorific = raw.replace(/^(mr|ms|mrs|dr|ths|ts|ks)\.\s+/i, '').trim();

  // Có ký tự đặc thù của tên doanh nghiệp / dự án / website
  if (/[-–—|/()\[\]&+@]|\.(com|vn|net|org|io)\b/i.test(strippedHonorific)) {
    return true;
  }

  // Chứa chữ số (VD: "BĐS 24h", "Gara 365", "Công ty 123")
  if (/\d/.test(strippedHonorific)) {
    return true;
  }

  const norm = normalizeToken(strippedHonorific).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!norm) return false;

  // Khớp cụm từ tổ chức / dự án
  const padded = ` ${norm} `;
  for (const phrase of ORG_PHRASES) {
    if (padded.includes(` ${phrase} `)) return true;
  }

  const words = norm.split(' ').filter(Boolean);
  // Tên người Việt thông thường 1–4 từ; từ 5 từ trở lên hầu hết là tên tổ chức/dự án
  if (words.length >= 5) {
    return true;
  }

  // Khớp từ đơn đặc trưng doanh nghiệp / thương hiệu tiếng Anh
  for (const w of words) {
    if (ORG_SINGLE_WORDS.has(w)) return true;
    // Chứa chữ cái không có trong bảng chữ cái tiếng Việt chuẩn (f, j, w, z)
    if (/[fjwz]/.test(w)) return true;
  }

  // Chứa từ viết tắt IN HOA >= 2 ký tự trong chuỗi nhiều từ (VD: "IPS", "CP", "VP", "CN")
  const rawWords = strippedHonorific.split(/\s+/).filter(Boolean);
  if (rawWords.length >= 2) {
    const hasAcronym = rawWords.some((w) => {
      const clean = w.replace(/[^A-Za-zÀ-ỹ]/g, '');
      return clean.length >= 2 && clean === clean.toUpperCase() && clean !== clean.toLowerCase();
    });
    // Chỉ coi là tổ chức nếu không phải toàn bộ tên viết hoa (VD: "NGUYEN VAN AN" là tên người viết hoa hết)
    const allUpper = rawWords.every((w) => w === w.toUpperCase());
    if (hasAcronym && !allUpper) return true;
  }

  return false;
}

export interface VietnameseSalutation {
  pronoun: string;
  shortName: string;
  isOrganization: boolean;
  organizationName?: string;
}

export interface PersonalizeOptions {
  /** Giới tính từ hồ sơ Zalo thật: 0 = Nam, 1 = Nữ, 2 = Không xác định */
  gender?: number | null;
  /** Tên công ty/đơn vị gốc (dùng cho biến {ten_don_vi} khi đã ưu tiên tên Zalo cá nhân) */
  organizationName?: string | null;
}

const STRICT_SURNAMES = new Set([
  'nguyen', 'tran', 'le', 'pham', 'hoang', 'huynh', 'phan', 'vu', 'vo',
  'dang', 'bui', 'do', 'ho', 'duong', 'ly', 'truong', 'dinh', 'doan',
  'lam', 'trinh', 'dao', 'luong', 'ta', 'cao', 'chu', 'thai', 'to',
  'vuong', 'kieu', 'phung', 'quach', 'trieu', 'ton', 'tang', 'mac', 'nghiem',
]);

const FEMALE_ANH_MIDDLE = new Set([
  'ngoc', 'ngo', 'phuong', 'lan', 'thu', 'thao', 'quynh', 'mai', 'hong',
  'kim', 'bich', 'my', 'tram', 'van', 'kieu', 'truc', 'diep', 'huyen',
  'thuy', 'nguyet', 'nhu', 'linh', 'yen', 'trang', 'ha', 'chau', 'chi',
]);

const MALE_ANH_MIDDLE = new Set([
  'tuan', 'duc', 'viet', 'quoc', 'hoang', 'hung', 'duy', 'huy', 'cong',
  'manh', 'quang', 'the', 'tien', 'trung', 'hai', 'nam', 'minh', 'gia', 'bao',
]);

function extractPreferredGivenName(parts: string[], normParts: string[]): string {
  if (parts.length <= 1) return parts[0] || '';
  const firstNorm = normParts[0] || '';
  const lastNorm = normParts[normParts.length - 1] || '';
  const prevNorm = normParts[normParts.length - 2] || '';

  if (parts.length === 2) {
    // 1. Tên đảo kiểu Tây (Tên + Họ): VD "Tuyết Vũ" -> "Tuyết", "Hùng Nguyễn" -> "Hùng", "Lan Trần" -> "Lan"
    if (STRICT_SURNAMES.has(lastNorm) && !STRICT_SURNAMES.has(firstNorm)) {
      return parts[0];
    }
    // 2. Tên thuận (Họ + Tên): VD "Vũ Tuyết" -> "Tuyết", "Nguyễn Hùng" -> "Hùng"
    if (STRICT_SURNAMES.has(firstNorm) && lastNorm !== 'anh') {
      return parts[1];
    }
    // 3. Tên kép thật (VD: "Ngọc Anh", "Ngo Anh", "Tuấn Anh", "Hồng Nhung", "Thu Trang")
    if (lastNorm === 'anh' && !STRICT_SURNAMES.has(firstNorm)) {
      return `${parts[0]} ${parts[1]}`;
    }
    if (!STRICT_SURNAMES.has(firstNorm) && !STRICT_SURNAMES.has(lastNorm)) {
      return `${parts[0]} ${parts[1]}`;
    }
    return parts[1];
  }

  // Tên đầy đủ 3–4 từ: giữ 2 từ cuối nếu kết thúc bằng "Anh" (VD: "Nguyễn Thị Ngọc Anh" -> "Ngọc Anh")
  if (lastNorm === 'anh' && prevNorm !== 'thi' && prevNorm !== 'van' && !STRICT_SURNAMES.has(prevNorm)) {
    return `${parts[parts.length - 2]} ${parts[parts.length - 1]}`;
  }
  return parts[parts.length - 1];
}

export function inferVietnameseSalutation(
  fullName?: string | null,
  gender?: number | null
): VietnameseSalutation {
  const raw = (fullName || '').trim();
  const genderPronoun = gender === 0 ? 'anh' : gender === 1 ? 'chị' : null;

  if (!raw || /^\d+$/.test(raw) || raw.toLowerCase().startsWith('zalo ')) {
    return { pronoun: genderPronoun || 'anh/chị', shortName: genderPronoun || 'anh/chị', isOrganization: false };
  }

  const lower = normalizeToken(raw);
  if (/^(anh|mr\.?)\s+/.test(lower)) {
    const namePart = raw.replace(/^(anh|mr\.?)\s+/i, '').trim();
    if (!isOrganizationName(namePart)) {
      const np = namePart.split(/\s+/).filter(Boolean);
      const shortName = extractPreferredGivenName(np, np.map(normalizeToken)) || namePart || raw;
      return { pronoun: 'anh', shortName, isOrganization: false };
    }
  }
  if (/^(chi|ms\.?|mrs\.?)\s+/.test(lower)) {
    const namePart = raw.replace(/^(chị|chi|ms\.?|mrs\.?)\s+/i, '').trim();
    if (!isOrganizationName(namePart)) {
      const np = namePart.split(/\s+/).filter(Boolean);
      const shortName = extractPreferredGivenName(np, np.map(normalizeToken)) || namePart || raw;
      return { pronoun: 'chị', shortName, isOrganization: false };
    }
  }

  // Nếu là tên doanh nghiệp / dự án / tổ chức -> KHÔNG cắt từ cuối đoán giới tính!
  if (isOrganizationName(raw)) {
    return {
      pronoun: genderPronoun || 'anh/chị',
      shortName: genderPronoun || 'anh/chị',
      isOrganization: true,
      organizationName: raw,
    };
  }

  const parts = raw.split(/\s+/).filter(Boolean);
  const normParts = parts.map(normalizeToken);
  const viLowerParts = parts.map((p) => p.toLocaleLowerCase('vi'));
  const shortName = extractPreferredGivenName(parts, normParts) || raw;

  // Tầng 1: Ưu tiên giới tính thật từ hồ sơ Zalo (0 = Nam, 1 = Nữ)
  if (genderPronoun) {
    return { pronoun: genderPronoun, shortName, isOrganization: false };
  }

  // Tầng 2: Suy đoán thông minh theo tên đệm & tên riêng tiếng Việt
  if (normParts.includes('thi')) {
    return { pronoun: 'chị', shortName, isOrganization: false };
  }

  const lastViLower = viLowerParts[viLowerParts.length - 1] || '';
  if (lastViLower === 'vân') {
    return { pronoun: 'chị', shortName, isOrganization: false };
  }
  if (viLowerParts.slice(0, -1).includes('văn')) {
    return { pronoun: 'anh', shortName, isOrganization: false };
  }

  const lastToken = normParts[normParts.length - 1] || '';
  const prevToken = normParts.length >= 2 ? normParts[normParts.length - 2] : '';
  if (lastToken === 'anh' && prevToken) {
    if (FEMALE_ANH_MIDDLE.has(prevToken)) {
      return { pronoun: 'chị', shortName, isOrganization: false };
    }
    if (MALE_ANH_MIDDLE.has(prevToken)) {
      return { pronoun: 'anh', shortName, isOrganization: false };
    }
  }

  if (FEMALE_TOKENS.has(lastToken)) {
    return { pronoun: 'chị', shortName, isOrganization: false };
  }
  if (MALE_TOKENS.has(lastToken)) {
    return { pronoun: 'anh', shortName, isOrganization: false };
  }
  // Hỗ trợ tên đảo kiểu Tây (VD: "Tuyết Vũ" -> kiểm tra giới tính theo từ đầu "Tuyết")
  if (parts.length === 2 && STRICT_SURNAMES.has(lastToken)) {
    const firstToken = normParts[0] || '';
    if (FEMALE_TOKENS.has(firstToken)) {
      return { pronoun: 'chị', shortName, isOrganization: false };
    }
    if (MALE_TOKENS.has(firstToken)) {
      return { pronoun: 'anh', shortName, isOrganization: false };
    }
  }

  return { pronoun: 'anh/chị', shortName, isOrganization: false };
}

const NAME_PLACEHOLDER_RE =
  /\{ten\}|\[customer_name\]|\[(?:tên|ten)(?:\s+(?:doanh\s+nghiệp|doanh\s+nghiep|công\s+ty|cong\s+ty|khách\s+hàng|khach\s+hang|khách|khach|đối\s+tác|doi\s+tac|người\s+nhận|nguoi\s+nhan|riêng|rieng))?(?:\s+[A-Z0-9]{1,3})?\]|\[name\]/gi;

const PRONOUN_PLACEHOLDER_RE = /\{xung_ho\}|\[anh\/ch[ịi]\]|\[xưng\s*hô\]|\[xung\s*ho\]/gi;

/**
 * Đồng nhất đại từ "bạn" thành đúng xưng hô (`anh` / `chị` / `anh/chị`),
 * bảo vệ tuyệt đối các cụm ghép cố định như "bạn bè", "kết bạn", "tình bạn", "người bạn".
 */
function harmonizeVietnamesePronoun(text: string, pronoun: string): string {
  if (!text || !pronoun || pronoun === 'bạn') return text;
  const capPronoun = pronoun === 'anh/chị' ? 'Anh/chị' : pronoun.charAt(0).toUpperCase() + pronoun.slice(1);
  // Đánh dấu tạm các cụm ghép cố định không phải đại từ gọi người nhận (dùng boundary hỗ trợ tiếng Việt có dấu)
  const protectedPhrases: string[] = [];
  let safe = text.replace(
    /(^|[\s,(«“"])(bạn\s+bè|kết\s+bạn|tình\s+bạn|người\s+bạn|làm\s+bạn|đôi\s+bạn)(?=$|[\s,.!?…:;)"”»])/gi,
    (_m, pre: string, phrase: string) => {
      const idx = protectedPhrases.push(phrase) - 1;
      return `${pre}__ZALO_KEEP_${idx}__`;
    }
  );

  // Thay chữ "Bạn" viết hoa đầu câu / sau dấu chấm
  safe = safe.replace(/(^|[.!?…\n]\s*)Bạn(?=\s|[,.!?…:;]|$)/g, `$1${capPronoun}`);
  // Thay chữ "bạn" viết thường làm đại từ xưng hô
  safe = safe.replace(/(^|[\s,(«“"])bạn(?=\s|[,.!?…:;)"”»]|$)/g, `$1${pronoun}`);

  // Khôi phục cụm ghép cố định
  safe = safe.replace(/__ZALO_KEEP_(\d+)__/g, (_m, i) => protectedPhrases[Number(i)] || '');
  return safe;
}

/** Bóc dấu ngoặc kép thừa bọc quanh từng tin nhắn và bỏ dòng nhãn ngắn thừa đứng ngay trên tin bọc ngoặc kép. */
function cleanQuoteAndLabelNoise(text: string): string {
  const blocks = text.split(/\n[ \t]*-{3,}[ \t]*\n/);
  const cleanedBlocks = blocks.map((block) => {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter((l, i, arr) => {
        if (!l) return true;
        // Bỏ dòng nhãn ngắn kiểu "Chúc ngủ ngon", "Lời chào" đứng ngay trước dòng bọc dấu ngoặc kép
        if (
          i === 0 &&
          arr.length >= 2 &&
          l.length <= 35 &&
          !/[.!?…]$/.test(l) &&
          /^["“«]/.test(arr[1] || '')
        ) {
          return false;
        }
        return true;
      });
    const joined = lines.join('\n').trim();
    // Bỏ dấu ngoặc kép bọc ngoài toàn bộ tin nhắn
    if (
      (joined.startsWith('"') && joined.endsWith('"')) ||
      (joined.startsWith('“') && joined.endsWith('”'))
    ) {
      return joined.slice(1, -1).trim();
    }
    return joined;
  });
  return cleanedBlocks.join('\n---\n');
}

export function personalizeZaloMessage(
  template: string,
  recipientName?: string | null,
  options?: PersonalizeOptions
): string {
  const { pronoun, shortName, isOrganization, organizationName } = inferVietnameseSalutation(
    recipientName,
    options?.gender
  );
  const fullDisplay =
    isOrganization || shortName === 'anh/chị' || shortName === 'anh' || shortName === 'chị' || shortName === 'bạn'
      ? shortName
      : pronoun === 'anh/chị'
        ? `anh/chị ${shortName}`
        : `${pronoun} ${shortName}`;
  const orgDisplay =
    (options?.organizationName || '').trim() || organizationName || (recipientName || '').trim() || 'đơn vị';

  const replaced = cleanQuoteAndLabelNoise(template.replace(/\r\n/g, '\n'))
    .replace(/\{ten_don_vi\}/gi, orgDisplay)
    .replace(NAME_PLACEHOLDER_RE, fullDisplay)
    .replace(PRONOUN_PLACEHOLDER_RE, pronoun)
    .replace(/\[icon\]/gi, () => RANDOM_ICONS[Math.floor(Math.random() * RANDOM_ICONS.length)]);

  const harmonized = harmonizeVietnamesePronoun(replaced, pronoun);

  return harmonized
    .split('\n')
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').trimEnd())
    .join('\n')
    .trim();
}

/**
 * Tách 1 nội dung chung thành 2–4 tin nhắn ngắn nối tiếp (cách nhau 2–5 giây như người bạn đang nhắn).
 * - Ưu tiên tách TƯỜNG MINH theo dòng phân cách `---` (giữ nguyên mọi dấu xuống dòng bên trong từng tin).
 * - Tương thích ngược với bản soạn AI có 2–3 đoạn ngắn ngăn bằng dòng trống `\n\n` (chỉ tách khi <= 3 đoạn ngắn,
 *   mỗi đoạn <= 280 ký tự và KHÔNG phải danh sách đánh số 1. ... 2. ...).
 */
export function splitZaloMessageParts(text: string, maxParts = 4): string[] {
  const normalized = (text || '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  // 1. Phân tách tường minh bằng dòng `---`
  if (/\n[ \t]*-{3,}[ \t]*\n/.test(normalized)) {
    const explicitParts = normalized
      .split(/\n[ \t]*-{3,}[ \t]*\n/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (explicitParts.length <= maxParts) return explicitParts;
    return [...explicitParts.slice(0, maxParts - 1), explicitParts.slice(maxParts - 1).join('\n')];
  }

  // 2. Chỉ tách tự động theo dòng trống khi là 2–3 đoạn ngắn gọn, không phải danh sách đánh số nhiều mẫu
  const isNumberedList = /(?:^|\n)\s*1\.\s+/.test(normalized) && /(?:^|\n)\s*2\.\s+/.test(normalized);
  if (!isNumberedList) {
    const paraParts = normalized
      .split(/\n[ \t]*\n+/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (paraParts.length >= 2 && paraParts.length <= 3 && paraParts.every((p) => p.length <= 280)) {
      return paraParts;
    }
  }

  return [normalized];
}

const INVALID_HEADER_RE =
  /^(tin\s*nhan(\s*mau|\s*gui|\s*zalo)?|noi\s*dung(\s*tin\s*nhan|\s*gui|\s*zalo|\s*mau)?|mau\s*tin(\s*nhan)?|kich\s*ban(\s*tin\s*nhan|\s*zalo)?|loi\s*nhan|ban\s*mau|phien\s*ban(\s*\d+)?|tin\s*\d+|doan\s*\d+|buoc\s*\d+|luu\s*y|ghi\s*chu|giai\s*thich)\s*[:\-–]?$/i;

const DRAFT_INTRO_LINE_RE =
  /^(duoi\s*day\s*la|sau\s*day\s*la|day\s*la|em\s*gui|minh\s*gui|goi\s*y|tin\s*nhan\s*mau|noi\s*dung\s*tin\s*nhan|noi\s*dung\s*gui|mau\s*tin\s*nhan|kich\s*ban\s*tin\s*nhan|kich\s*ban\s*zalo|phien\s*ban\s*\d+|mau\s*\d+)\b.*[:：]?$/i;

const DRAFT_OUTRO_LINE_RE =
  /^(luu\s*y|ghi\s*chu|giai\s*thich|huong\s*dan|meo|ly\s*do|muc\s*tieu|tong\s*ket|cach\s*gui|de\s*xuat)\s*[:：\-–]/i;

/**
 * Kiểm tra chuỗi có phải là tiêu đề Markdown / nhãn rỗng (VD: "**Tin nhắn mẫu:**")
 * thay vì nội dung tin nhắn thật hay không.
 */
export function isInvalidZaloCampaignMessage(text?: string | null): boolean {
  const raw = (text || '').trim();
  if (!raw) return true;
  const stripped = raw
    .replace(/[*_`~#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (stripped.length < 4) return true;

  const norm = normalizeToken(stripped);
  if (INVALID_HEADER_RE.test(norm)) return true;

  // Một dòng duy nhất kết thúc bằng dấu ":" và ngắn (< 60 ký tự) thường là tiêu đề mục
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 1 && /[:：]\s*$/.test(stripped) && stripped.length <= 60) {
    return true;
  }

  // Chặn nội dung bị AI Content viết thành danh sách nhiều người kèm SĐT / UID (VD: "1. **Nguyễn Tú Anh (+84...)**", "UID: 6373...")
  if (/\bUID\s*:\s*\d{6,}/i.test(raw)) {
    return true;
  }
  const phoneMatches = raw.match(/(?:\+84|84|0)(?:3|5|7|8|9)\d{8}\b/g) || [];
  const hasNumberedPeople = /(?:^|\n)\s*1\.\s*\*{0,2}[^\n]+(?:\+84|84|0\d{9}|UID)/i.test(raw) &&
    /(?:^|\n)\s*2\.\s*\*{0,2}[^\n]+/i.test(raw);
  const hasMultiTemplateList =
    /(?:^|\n)\s*1\.\s*(?:doanh\s*nghi[ệe]p|m[ẫa]u|k[ịi]ch\s*b[ảa]n|kh[áa]ch\s*h[àa]ng|c[ôo]ng\s*ty)\b/i.test(raw) &&
    /(?:^|\n)\s*2\.\s*(?:doanh\s*nghi[ệe]p|m[ẫa]u|k[ịi]ch\s*b[ảa]n|kh[áa]ch\s*h[àa]ng|c[ôo]ng\s*ty)\b/i.test(raw);
  const hasMultiSampleHeaders =
    /(?:^|\n)\s*\*{0,2}(?:m[ẫa]u|k[ịi]ch\s*b[ảa]n|phi[êe]n\s*b[ảa]n)\s*1\b/i.test(raw) &&
    /(?:^|\n)\s*\*{0,2}(?:m[ẫa]u|k[ịi]ch\s*b[ảa]n|phi[êe]n\s*b[ảa]n)\s*2\b/i.test(raw);
  if (phoneMatches.length >= 2 || hasNumberedPeople || hasMultiTemplateList || hasMultiSampleHeaders) {
    return true;
  }
  return false;
}

/**
 * Trích xuất nội dung tin nhắn Zalo sạch từ bản nháp Markdown của AI Content.
 * - Loại bỏ các dòng tiêu đề ("**Tin nhắn mẫu:**", "### ...", "Dưới đây là...") và ghi chú cuối ("Lưu ý:...").
 * - Giữ nguyên cấu trúc tách 2–5 tin nhắn ngắn (ngăn cách bằng dòng trống \n\n).
 */
export function extractCleanZaloMessageFromDraft(rawOutput?: string | null): string {
  let text = (rawOutput || '').replace(/\r\n/g, '\n').trim();
  if (!text) return '';

  // Nếu AI bọc trong code fence (```text ... ```), ưu tiên lấy nội dung bên trong
  const fenced = /```(?:text|txt|markdown|md)?\s*\n([\s\S]*?)```/i.exec(text);
  if (fenced && fenced[1]?.trim()) {
    text = fenced[1].trim();
  }

  const lines = text.split('\n');
  const kept: string[] = [];
  let started = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const plain = trimmed
      .replace(/^#+\s*/, '')
      .replace(/^\*{1,3}([^*]+?)\*{1,3}/, '$1')
      .replace(/^_{1,2}([^_]+?)_{1,2}/, '$1')
      .replace(/^>\s*/, '')
      .trim();
    const normPlain = normalizeToken(plain);

    if (!trimmed) {
      if (started) kept.push('');
      continue;
    }

    // Dừng lại nếu gặp phần Lưu ý / Ghi chú / Giải thích sau khi đã có nội dung
    if (started && DRAFT_OUTRO_LINE_RE.test(normPlain)) {
      break;
    }

    // Bỏ qua các dòng tiêu đề Markdown / dòng mở đầu trước khi vào nội dung chính
    if (!started) {
      if (
        trimmed.startsWith('#') ||
        /^[-=*_]{3,}$/.test(trimmed) ||
        INVALID_HEADER_RE.test(normPlain) ||
        DRAFT_INTRO_LINE_RE.test(normPlain) ||
        (/[:：]\s*$/.test(plain) && plain.length <= 60)
      ) {
        continue;
      }
      started = true;
    } else if (INVALID_HEADER_RE.test(normPlain)) {
      // Bỏ nhãn "Tin 1:", "Tin 2:" đứng riêng 1 dòng nếu AI viết nhãn cho từng tin
      continue;
    }

    // Bỏ tiền tố "Tin 1: ", "**Tin 1:** " ở đầu dòng nếu AI tự đánh số tin ngắn
    const cleanedLine = plain.replace(/^(?:tin(?:\s*nhắn)?|đoạn)\s*\d+\s*[:\-–]\s*/i, '').trim();
    if (cleanedLine) {
      kept.push(cleanedLine);
    }
  }

  const joined = cleanQuoteAndLabelNoise(
    kept
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  );

  if (!joined || isInvalidZaloCampaignMessage(joined)) {
    return '';
  }
  return joined;
}

/**
 * Đọc giới hạn số lượng đối tượng từ câu lệnh Danh bạ Đối Tác (VD: "chọn 250 danh bạ", "đến 250 công ty", "chỉ 50 người").
 * Trả về 0 nếu không giới hạn (hoặc Giám đốc yêu cầu "tất cả" / "toàn bộ").
 */
export function parseDirectoryTargetCap(normalizedText: string): number {
  const text = (normalizedText || '').trim();
  if (!text) return 0;
  if (/\b(tat ca|toan bo|gui het|lay het)\b/.test(text)) {
    return 0;
  }
  const m =
    /(?:chi|toi da|cho|toi|den|gui|nhan|ket ban|voi|chon|lay)\s+(\d{1,5})\s+(?:nguoi|doi tac|doanh nghiep|khach|so|sdt|danh ba|cong ty|cty|lien he|don vi)\b/i.exec(
      text
    );
  if (!m) return 0;
  return Math.max(1, Math.min(10000, Number(m[1])));
}

/**
 * Đọc khung giờ bắt đầu / kết thúc từ câu lệnh của Giám đốc (VD: "hạn 23h hôm nay",
 * "chạy đến 22h30", "từ 6h đến 23h", "khung giờ 08:00-23:30", "11h tối").
 * Nếu câu lệnh không nêu giờ ngoài khung mặc định thì giữ nguyên 07:00–21:00.
 */
export function parseZaloScheduleWindow(
  rawText?: string | null,
  defaultStart = '07:00',
  defaultEnd = '21:00'
): { startTime: string; endTime: string } {
  const norm = normalizeToken(rawText || '').replace(/\s+/g, ' ').trim();
  if (!norm) return { startTime: defaultStart, endTime: defaultEnd };

  const fmt = (h: number, m: number) => {
    if (h === 24 && m === 0) return '23:59';
    const ch = Math.max(0, Math.min(23, h));
    const cm = Math.max(0, Math.min(59, m));
    return `${String(ch).padStart(2, '0')}:${String(cm).padStart(2, '0')}`;
  };
  const to24h = (h: number, period?: string) => {
    if (!period) return h;
    if (/^(toi|dem|chieu|pm)$/.test(period) && h >= 1 && h <= 11) return h + 12;
    return h;
  };

  let startTime = defaultStart;
  let endTime = defaultEnd;

  // 1. Dạng khoảng rõ ràng: "từ 6h đến 23h", "06:30 - 23:30", "8h–22h30"
  const rangeRe =
    /(?:tu|khung\s*gio)?\s*(\d{1,2})\s*(?:h|:|gio)\s*(\d{2})?\s*(sang|chieu|toi|dem|am|pm)?\s*(?:den|toi|[-–—])\s*(\d{1,2})\s*(?:h|:|gio)\s*(\d{2})?\s*(sang|chieu|toi|dem|am|pm)?\b/i;
  const rm = rangeRe.exec(norm);
  if (rm) {
    const sh = to24h(Number(rm[1]), rm[3]);
    const sm = rm[2] ? Number(rm[2]) : 0;
    const eh = to24h(Number(rm[4]), rm[6]);
    const em = rm[5] ? Number(rm[5]) : 0;
    if (sh >= 0 && sh <= 23 && eh >= 0 && eh <= 24) {
      return { startTime: fmt(sh, sm), endTime: fmt(eh, em) };
    }
  }

  // 2. Giờ kết thúc / hạn chót: "hạn 23h", "đến 23h", "tới 22h30", "trước 23:00", "23h hôm nay", "11h tối"
  const endRe =
    /(?:han(?:\s*chot)?|den|toi|truoc|ket\s*thuc|chay\s*den|chay\s*toi)\s*(\d{1,2})\s*(?:h|:|gio)\s*(\d{2})?\s*(sang|chieu|toi|dem|am|pm)?\b|\b(\d{1,2})\s*(?:h|:|gio)\s*(\d{2})?\s*(toi|dem|pm)\b/i;
  const emMatch = endRe.exec(norm);
  if (emMatch) {
    const rawH = Number(emMatch[1] ?? emMatch[4]);
    const rawM = Number(emMatch[2] ?? emMatch[5] ?? 0);
    const period = emMatch[3] ?? emMatch[6];
    const eh = to24h(rawH, period);
    if (eh >= 1 && eh <= 24) {
      endTime = fmt(eh, rawM);
    }
  }

  // 3. Giờ bắt đầu riêng lẻ: "bắt đầu 6h", "từ 05:30"
  const startRe = /(?:bat\s*dau|tu)\s*(\d{1,2})\s*(?:h|:|gio)\s*(\d{2})?\s*(sang|am)?\b/i;
  const smMatch = startRe.exec(norm);
  if (smMatch) {
    const sh = Number(smMatch[1]);
    const sm = smMatch[2] ? Number(smMatch[2]) : 0;
    if (sh >= 0 && sh <= 23) {
      startTime = fmt(sh, sm);
    }
  }

  return { startTime, endTime };
}

export function buildAiCskhDraftReply(peerName: string, lastIncomingMessage: string): string {
  const { pronoun, shortName, isOrganization } = inferVietnameseSalutation(peerName);
  const greeting =
    isOrganization || shortName === 'anh/chị' || shortName === 'bạn'
      ? 'Chào anh/chị'
      : pronoun === 'anh/chị'
        ? `Chào anh/chị ${shortName}`
        : `Chào ${pronoun} ${shortName}`;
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
