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

export function splitZaloMessageParts(text: string, maxParts = 5): string[] {
  const normalized = (text || '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];
  const rawParts = normalized
    .split(/\n[ \t]*-{3,}[ \t]*\n|\n[ \t]*\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (rawParts.length <= 1) return rawParts;
  if (rawParts.length <= maxParts) return rawParts;
  return [...rawParts.slice(0, maxParts - 1), rawParts.slice(maxParts - 1).join('\n')];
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
      const parts = raw.split(/\s+/).filter(Boolean);
      shortName = parts[parts.length - 1] || raw;
      const normParts = parts.map(normalizeToken);
      const viLowerParts = parts.map((p) => p.toLocaleLowerCase('vi'));
      const lastVi = viLowerParts[viLowerParts.length - 1] || '';
      const lastNorm = normParts[normParts.length - 1] || '';
      if (normParts.includes('thi') || lastVi === 'vân' || FEMALE_TOKENS.has(lastNorm)) {
        pronoun = 'chị';
      } else if (viLowerParts.slice(0, -1).includes('văn') || MALE_TOKENS.has(lastNorm)) {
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

  return (template || '')
    .replace(/\r\n/g, '\n')
    .replace(/\{ten_don_vi\}/gi, orgDisplay)
    .replace(/\{ten\}/gi, fullDisplay)
    .replace(/\[customer_name\]/gi, fullDisplay)
    .replace(/\{xung_ho\}/gi, pronoun)
    .replace(/\[icon\]/gi, '😊')
    .split('\n')
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').trimEnd())
    .join('\n')
    .trim();
}
