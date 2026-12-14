/**
 * Tiện ích frontend xem trước cá nhân hóa {ten}, {xung_ho}, {ten_don_vi}
 * và tách 1 tin dài thành 2–5 tin ngắn (đồng bộ quy tắc với backend/src/zalo/personalize.ts).
 */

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

export function isOrganizationNamePreview(fullName?: string | null): boolean {
  const raw = (fullName || '').trim();
  if (!raw) return false;
  const stripped = raw.replace(/^(mr|ms|mrs|dr|ths|ts|ks)\.\s+/i, '').trim();
  if (/[-–—|/()[\]&+@]|\.(com|vn|net|org|io)\b/i.test(stripped)) return true;
  if (/\d/.test(stripped)) return true;
  const norm = normalizeToken(stripped).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!norm) return false;
  const padded = ` ${norm} `;
  for (const phrase of ORG_PHRASES) {
    if (padded.includes(` ${phrase} `)) return true;
  }
  const words = norm.split(' ').filter(Boolean);
  if (words.length >= 5) return true;
  for (const w of words) {
    if (ORG_SINGLE_WORDS.has(w) || /[fjwz]/.test(w)) return true;
  }
  const rawWords = stripped.split(/\s+/).filter(Boolean);
  if (rawWords.length >= 2) {
    const hasAcronym = rawWords.some((w) => {
      const clean = w.replace(/[^A-Za-zÀ-ỹ]/g, '');
      return clean.length >= 2 && clean === clean.toUpperCase() && clean !== clean.toLowerCase();
    });
    const allUpper = rawWords.every((w) => w === w.toUpperCase());
    if (hasAcronym && !allUpper) return true;
  }
  return false;
}

export function splitZaloMessageParts(text: string, maxParts = 4): string[] {
  const normalized = (text || '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  if (/\n[ \t]*-{3,}[ \t]*\n/.test(normalized)) {
    const explicitParts = normalized
      .split(/\n[ \t]*-{3,}[ \t]*\n/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (explicitParts.length <= maxParts) return explicitParts;
    return [...explicitParts.slice(0, maxParts - 1), explicitParts.slice(maxParts - 1).join('\n')];
  }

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

const NAME_PLACEHOLDER_RE =
  /\{ten\}|\[customer_name\]|\[(?:tên|ten)(?:\s+(?:doanh\s+nghiệp|doanh\s+nghiep|công\s+ty|cong\s+ty|khách\s+hàng|khach\s+hang|khách|khach|đối\s+tác|doi\s+tac|người\s+nhận|nguoi\s+nhan|riêng|rieng))?(?:\s+[A-Z0-9]{1,3})?\]|\[name\]/gi;

const PRONOUN_PLACEHOLDER_RE = /\{xung_ho\}|\[anh\/ch[ịi]\]|\[xưng\s*hô\]|\[xung\s*ho\]/gi;

/**
 * Khi chọn "Lấy từ kết quả AI", tự động bóc tách nếu AI viết nhiều mẫu đánh số (1. Doanh nghiệp A, 2. Doanh nghiệp B...)
 * -> chỉ lấy Mẫu #1 sạch vào Nội dung chính (tách bằng --- nếu có 2-3 đoạn ngắn) và Mẫu #2 vào Biến thể.
 */
export function extractTemplatesFromAiOutput(raw: string): {
  primary: string;
  variant: string;
  totalFound: number;
} {
  const text = (raw || '').replace(/\r\n/g, '\n').trim();
  if (!text) return { primary: '', variant: '', totalFound: 0 };

  const cleanOne = (block: string) => {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter((l, idx) => {
        if (!l) return true;
        if (idx === 0 && /^(?:\d+\.\s*)?(?:doanh\s*nghi[ệe]p|m[ẫa]u|k[ịi]ch\s*b[ảa]n|phi[êe]n\s*b[ảa]n|kh[áa]ch\s*h[àa]ng)\b/i.test(l.replace(/[*#]/g, '').trim())) {
          return false;
        }
        return true;
      });
    const normalized = lines
      .join('\n')
      .replace(NAME_PLACEHOLDER_RE, '{ten}')
      .replace(PRONOUN_PLACEHOLDER_RE, '{xung_ho}')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    const paras = normalized
      .split(/\n[ \t]*\n+/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (paras.length >= 2 && paras.length <= 3 && paras.every((p) => p.length <= 280)) {
      return paras.join('\n---\n');
    }
    return normalized;
  };

  // Kiểm tra danh sách nhiều mẫu đánh số: "1. Doanh nghiệp A ... 2. Doanh nghiệp B ..." hoặc "Mẫu 1: ... Mẫu 2: ..."
  const multiSplitRe =
    /(?:^|\n)(?=(?:\*{0,2}(?:m[ẫa]u|k[ịi]ch\s*b[ảa]n|phi[êe]n\s*b[ảa]n)\s*\d+\b|\d+\.\s*(?:\*{0,2})(?:doanh\s*nghi[ệe]p|m[ẫa]u|k[ịi]ch\s*b[ảa]n|kh[áa]ch\s*h[àa]ng|c[ôo]ng\s*ty)\b))/i;
  const blocks = text
    .split(multiSplitRe)
    .map((b) => b.trim())
    .filter((b) => b.length > 10);

  if (blocks.length >= 2) {
    return {
      primary: cleanOne(blocks[0]),
      variant: cleanOne(blocks[1]),
      totalFound: blocks.length,
    };
  }

  return {
    primary: cleanOne(text),
    variant: '',
    totalFound: 1,
  };
}

export function previewPersonalizedMessage(template: string, sampleName?: string | null): string {
  const raw = (sampleName || '').trim();
  let pronoun = 'anh/chị';
  let shortName = 'anh/chị';
  let isOrg = false;

  if (raw && !/^\d+$/.test(raw) && !raw.toLowerCase().startsWith('zalo ')) {
    const lower = normalizeToken(raw);
    if (/^(anh|mr\.?)\s+/.test(lower)) {
      const rest = raw.replace(/^(anh|mr\.?)\s+/i, '').trim();
      if (!isOrganizationNamePreview(rest)) {
        pronoun = 'anh';
        shortName = rest.split(/\s+/).filter(Boolean).pop() || rest;
      } else {
        isOrg = true;
      }
    } else if (/^(chi|ms\.?|mrs\.?)\s+/.test(lower)) {
      const rest = raw.replace(/^(chị|chi|ms\.?|mrs\.?)\s+/i, '').trim();
      if (!isOrganizationNamePreview(rest)) {
        pronoun = 'chị';
        shortName = rest.split(/\s+/).filter(Boolean).pop() || rest;
      } else {
        isOrg = true;
      }
    } else if (isOrganizationNamePreview(raw)) {
      isOrg = true;
    } else {
      const strictSurnames = new Set([
        'nguyen', 'tran', 'le', 'pham', 'hoang', 'huynh', 'phan', 'vu', 'vo',
        'dang', 'bui', 'do', 'ho', 'duong', 'ly', 'truong', 'dinh', 'doan',
        'lam', 'trinh', 'dao', 'luong', 'ta', 'cao', 'chu', 'thai', 'to',
        'vuong', 'kieu', 'phung', 'quach', 'trieu', 'ton', 'tang',
      ]);
      const parts = raw.split(/\s+/).filter(Boolean);
      const normParts = parts.map(normalizeToken);
      const viLowerParts = parts.map((p) => p.toLocaleLowerCase('vi'));
      const firstNorm = normParts[0] || '';
      const lastNorm = normParts[normParts.length - 1] || '';
      const prevNorm = normParts.length >= 2 ? normParts[normParts.length - 2] : '';

      if (parts.length === 2 && strictSurnames.has(lastNorm) && !strictSurnames.has(firstNorm)) {
        shortName = parts[0];
      } else if (parts.length === 2 && lastNorm === 'anh' && !strictSurnames.has(firstNorm)) {
        shortName = `${parts[0]} ${parts[1]}`;
      } else if (parts.length >= 3 && lastNorm === 'anh' && prevNorm !== 'thi' && prevNorm !== 'van' && !strictSurnames.has(prevNorm)) {
        shortName = `${parts[parts.length - 2]} ${parts[parts.length - 1]}`;
      } else {
        shortName = parts[parts.length - 1] || raw;
      }

      const lastVi = viLowerParts[viLowerParts.length - 1] || '';
      const checkToken = parts.length === 2 && strictSurnames.has(lastNorm) ? firstNorm : lastNorm;
      if (
        normParts.includes('thi') ||
        lastVi === 'vân' ||
        FEMALE_TOKENS.has(checkToken) ||
        (lastNorm === 'anh' && ['ngoc', 'ngo', 'phuong', 'lan', 'thu', 'thao', 'quynh', 'mai', 'hong'].includes(prevNorm))
      ) {
        pronoun = 'chị';
      } else if (viLowerParts.slice(0, -1).includes('văn') || MALE_TOKENS.has(checkToken)) {
        pronoun = 'anh';
      }
    }
  }

  const fullDisplay =
    isOrg || shortName === 'anh/chị'
      ? shortName
      : pronoun === 'anh/chị'
        ? `anh/chị ${shortName}`
        : `${pronoun} ${shortName}`;
  const orgDisplay = raw || 'đơn vị';

  const protectedPhrases: string[] = [];
  let replaced = (template || '')
    .replace(/\r\n/g, '\n')
    .replace(/^["“]([\s\S]+)["”]$/, '$1')
    .replace(/\{ten_don_vi\}/gi, orgDisplay)
    .replace(NAME_PLACEHOLDER_RE, fullDisplay)
    .replace(PRONOUN_PLACEHOLDER_RE, pronoun)
    .replace(/\[icon\]/gi, '😊');

  if (pronoun && pronoun !== 'bạn') {
    const capPronoun = pronoun === 'anh/chị' ? 'Anh/chị' : pronoun.charAt(0).toUpperCase() + pronoun.slice(1);
    replaced = replaced.replace(
      /(^|[\s,(«“"])(bạn\s+bè|kết\s+bạn|tình\s+bạn|người\s+bạn|làm\s+bạn|đôi\s+bạn)(?=$|[\s,.!?…:;)"”»])/gi,
      (_m, pre: string, phrase: string) => {
        const idx = protectedPhrases.push(phrase) - 1;
        return `${pre}__ZALO_KEEP_${idx}__`;
      }
    );
    replaced = replaced.replace(/(^|[.!?…\n]\s*)Bạn(?=\s|[,.!?…:;]|$)/g, `$1${capPronoun}`);
    replaced = replaced.replace(/(^|[\s,(«“"])bạn(?=\s|[,.!?…:;)"”»]|$)/g, `$1${pronoun}`);
    replaced = replaced.replace(/__ZALO_KEEP_(\d+)__/g, (_m, i) => protectedPhrases[Number(i)] || '');
  }

  return replaced
    .split('\n')
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').trimEnd())
    .join('\n')
    .trim();
}
