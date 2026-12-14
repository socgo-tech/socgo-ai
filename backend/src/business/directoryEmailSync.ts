import { config } from '../config.js';
import { getPool } from '../db/pgClient.js';
import { emailRepo } from '../email/emailRepo.js';
import { normalizeViText } from '../utils/orchestration.js';

export const INDUSTRY_GROUPS = [
  'Du lịch & Khách sạn',
  'Bất động sản',
  'Vận tải & Logistics',
  'Nhà hàng & F&B',
  'Xây dựng & Nội thất',
  'Y tế & Làm đẹp',
  'Giáo dục & Đào tạo',
  'Sản xuất & Công nghiệp',
  'Thương mại & Bán lẻ',
  'Công nghệ & Marketing',
  'Tài chính, Kế toán & Luật',
  'Dịch vụ & Khác',
] as const;

export type IndustryGroup = (typeof INDUSTRY_GROUPS)[number];
export type VietnamRegion = 'Miền Bắc' | 'Miền Trung' | 'Miền Nam' | 'Khác';

const INDUSTRY_RULES: { group: IndustryGroup; keywords: string[] }[] = [
  {
    group: 'Du lịch & Khách sạn',
    keywords: [
      'khach san', 'hotel', 'resort', 'homestay', 'lu hanh', 'du lich', 'tour', 'travel',
      'villa', 'nha nghi', 'luu tru', 've may bay', 'booking', 'hostel', 'motel',
    ],
  },
  {
    group: 'Bất động sản',
    keywords: [
      'bat dong san', 'bds', 'nha dat', 'dia oc', 'real estate', 'moi gioi', 'chung cu',
      'can ho', 'cho thue van phong', 'san giao dich', 'land', 'property', 'homes',
    ],
  },
  {
    group: 'Vận tải & Logistics',
    keywords: [
      'van tai', 'logistics', 'giao nhan', 'chuyen phat', 'kho bai', 'xe khach', 'taxi',
      'thue xe', 'o to', 'oto', 'van chuyen', 'xuat nhap khau', 'forwarding', 'shipping',
      'container', 'bus', 'limousine', 'express', 'gara', 'garage',
    ],
  },
  {
    group: 'Nhà hàng & F&B',
    keywords: [
      'nha hang', 'quan an', 'cafe', 'ca phe', 'coffee', 'tra sua', 'am thuc', 'thuc pham',
      'do uong', 'banh ngot', 'bakery', 'restaurant', 'bistro', 'bar', 'pub', 'catering',
      'hai san', 'lau nuong', 'com tam', 'pho', 'bun', 'food', 'beverage',
    ],
  },
  {
    group: 'Xây dựng & Nội thất',
    keywords: [
      'xay dung', 'kien truc', 'noi that', 'vat lieu xay dung', 'co khi', 'nhom kinh',
      'dien nuoc', 'thi cong', 'thiet ke nha', 'decor', 'furniture', 'construction',
      'son nuoc', 'sat thep', 'gach op lat', 'thang may', 'pccc',
    ],
  },
  {
    group: 'Y tế & Làm đẹp',
    keywords: [
      'y te', 'phong kham', 'benh vien', 'nha khoa', 'dental', 'clinic', 'hospital',
      'duoc pham', 'nha thuoc', 'spa', 'tham my', 'lam dep', 'salon', 'toc', 'nail',
      'gym', 'fitness', 'yoga', 'my pham', 'cosmetic', 'beauty', 'massage',
    ],
  },
  {
    group: 'Giáo dục & Đào tạo',
    keywords: [
      'giao duc', 'dao tao', 'truong hoc', 'anh ngu', 'ngoai ngu', 'tieng anh', 'gia su',
      'mam non', 'dai hoc', 'hoc vien', 'academy', 'education', 'school', 'training',
      'du hoc', 'khoa hoc', 'ielts', 'toeic',
    ],
  },
  {
    group: 'Sản xuất & Công nghiệp',
    keywords: [
      'san xuat', 'nha may', 'xuong', 'gia cong', 'may mac', 'det may', 'bao bi',
      'nhua', 'che bien', 'nong san', 'cong nghiep', 'thiet bi cong nghiep', 'factory',
      'manufacturing', 'go my nghe', 'thuy san', 'hoa chat',
    ],
  },
  {
    group: 'Công nghệ & Marketing',
    keywords: [
      'cong nghe', 'phan mem', 'software', 'website', 'marketing', 'truyen thong',
      'quang cao', 'agency', 'media', 'thiet ke do hoa', 'in an', 'digital', 'seo',
      'tech', 'camera', 'vien thong', 'may tinh', 'thiet bi van phong',
    ],
  },
  {
    group: 'Tài chính, Kế toán & Luật',
    keywords: [
      'tai chinh', 'ngan hang', 'bao hiem', 'ke toan', 'kiem toan', 'luat', 'phap ly',
      'tu van doanh nghiep', 'chung khoan', 'thue', 'cong chung', 'finance', 'accounting',
      'law', 'insurance', 'bank',
    ],
  },
  {
    group: 'Thương mại & Bán lẻ',
    keywords: [
      'thuong mai', 'ban le', 'sieu thi', 'cua hang', 'shop', 'thoi trang', 'dien may',
      'gia dung', 'phan phoi', 'dai ly', 'tap hoa', 'store', 'mart', 'trading',
      'dien thoai', 'laptop', 'phu kien', 'me va be', 'trang suc', 'dong ho', 'kinh mat',
    ],
  },
];

const PROVINCE_CATALOG: { canonical: string; region: VietnamRegion; aliases: string[] }[] = [
  // Miền Bắc
  { canonical: 'Hà Nội', region: 'Miền Bắc', aliases: ['ha noi', 'hanoi', 'tp ha noi', 'hn'] },
  { canonical: 'Hải Phòng', region: 'Miền Bắc', aliases: ['hai phong', 'haiphong', 'tp hai phong'] },
  { canonical: 'Quảng Ninh', region: 'Miền Bắc', aliases: ['quang ninh', 'ha long', 'mong cai', 'cam pha'] },
  { canonical: 'Bắc Ninh', region: 'Miền Bắc', aliases: ['bac ninh'] },
  { canonical: 'Bắc Giang', region: 'Miền Bắc', aliases: ['bac giang'] },
  { canonical: 'Hải Dương', region: 'Miền Bắc', aliases: ['hai duong'] },
  { canonical: 'Hưng Yên', region: 'Miền Bắc', aliases: ['hung yen'] },
  { canonical: 'Vĩnh Phúc', region: 'Miền Bắc', aliases: ['vinh phuc'] },
  { canonical: 'Thái Nguyên', region: 'Miền Bắc', aliases: ['thai nguyen'] },
  { canonical: 'Phú Thọ', region: 'Miền Bắc', aliases: ['phu tho', 'viet tri'] },
  { canonical: 'Nam Định', region: 'Miền Bắc', aliases: ['nam dinh'] },
  { canonical: 'Thái Bình', region: 'Miền Bắc', aliases: ['thai binh'] },
  { canonical: 'Ninh Bình', region: 'Miền Bắc', aliases: ['ninh binh'] },
  { canonical: 'Hà Nam', region: 'Miền Bắc', aliases: ['ha nam', 'phu ly'] },
  { canonical: 'Hòa Bình', region: 'Miền Bắc', aliases: ['hoa binh'] },
  { canonical: 'Lào Cai', region: 'Miền Bắc', aliases: ['lao cai', 'sa pa', 'sapa'] },
  { canonical: 'Lạng Sơn', region: 'Miền Bắc', aliases: ['lang son'] },
  { canonical: 'Tuyên Quang', region: 'Miền Bắc', aliases: ['tuyen quang'] },
  { canonical: 'Yên Bái', region: 'Miền Bắc', aliases: ['yen bai'] },
  { canonical: 'Hà Giang', region: 'Miền Bắc', aliases: ['ha giang'] },
  { canonical: 'Cao Bằng', region: 'Miền Bắc', aliases: ['cao bang'] },
  { canonical: 'Bắc Kạn', region: 'Miền Bắc', aliases: ['bac kan'] },
  { canonical: 'Sơn La', region: 'Miền Bắc', aliases: ['son la'] },
  { canonical: 'Điện Biên', region: 'Miền Bắc', aliases: ['dien bien'] },
  { canonical: 'Lai Châu', region: 'Miền Bắc', aliases: ['lai chau'] },
  // Miền Trung
  { canonical: 'Đà Nẵng', region: 'Miền Trung', aliases: ['da nang', 'danang', 'tp da nang'] },
  { canonical: 'Thanh Hóa', region: 'Miền Trung', aliases: ['thanh hoa'] },
  { canonical: 'Nghệ An', region: 'Miền Trung', aliases: ['nghe an', 'tp vinh'] },
  { canonical: 'Hà Tĩnh', region: 'Miền Trung', aliases: ['ha tinh'] },
  { canonical: 'Quảng Bình', region: 'Miền Trung', aliases: ['quang binh', 'dong hoi'] },
  { canonical: 'Quảng Trị', region: 'Miền Trung', aliases: ['quang tri'] },
  { canonical: 'Thừa Thiên Huế', region: 'Miền Trung', aliases: ['thua thien hue', 'tp hue', 'hue'] },
  { canonical: 'Quảng Nam', region: 'Miền Trung', aliases: ['quang nam', 'hoi an', 'tam ky'] },
  { canonical: 'Quảng Ngãi', region: 'Miền Trung', aliases: ['quang ngai'] },
  { canonical: 'Bình Định', region: 'Miền Trung', aliases: ['binh dinh', 'quy nhon'] },
  { canonical: 'Phú Yên', region: 'Miền Trung', aliases: ['phu yen', 'tuy hoa'] },
  { canonical: 'Khánh Hòa', region: 'Miền Trung', aliases: ['khanh hoa', 'nha trang', 'cam ranh'] },
  { canonical: 'Ninh Thuận', region: 'Miền Trung', aliases: ['ninh thuan', 'phan rang'] },
  { canonical: 'Bình Thuận', region: 'Miền Trung', aliases: ['binh thuan', 'phan thiet', 'mui ne'] },
  { canonical: 'Kon Tum', region: 'Miền Trung', aliases: ['kon tum'] },
  { canonical: 'Gia Lai', region: 'Miền Trung', aliases: ['gia lai', 'pleiku'] },
  { canonical: 'Đắk Lắk', region: 'Miền Trung', aliases: ['dak lak', 'buon ma thuot'] },
  { canonical: 'Đắk Nông', region: 'Miền Trung', aliases: ['dak nong'] },
  { canonical: 'Lâm Đồng', region: 'Miền Trung', aliases: ['lam dong', 'da lat', 'dalat', 'bao loc'] },
  // Miền Nam
  {
    canonical: 'TP. Hồ Chí Minh',
    region: 'Miền Nam',
    aliases: ['ho chi minh', 'tp hcm', 'tphcm', 'hcm', 'sai gon', 'saigon', 'ho chi minh city'],
  },
  { canonical: 'Bình Dương', region: 'Miền Nam', aliases: ['binh duong', 'thu dau mot', 'di an', 'thuan an'] },
  { canonical: 'Đồng Nai', region: 'Miền Nam', aliases: ['dong nai', 'bien hoa', 'long thanh'] },
  { canonical: 'Bà Rịa - Vũng Tàu', region: 'Miền Nam', aliases: ['ba ria', 'vung tau', 'ba ria vung tau'] },
  { canonical: 'Cần Thơ', region: 'Miền Nam', aliases: ['can tho', 'tp can tho'] },
  { canonical: 'Long An', region: 'Miền Nam', aliases: ['long an', 'tan an'] },
  { canonical: 'Tây Ninh', region: 'Miền Nam', aliases: ['tay ninh'] },
  { canonical: 'Bình Phước', region: 'Miền Nam', aliases: ['binh phuoc'] },
  { canonical: 'Tiền Giang', region: 'Miền Nam', aliases: ['tien giang', 'my tho'] },
  { canonical: 'Bến Tre', region: 'Miền Nam', aliases: ['ben tre'] },
  { canonical: 'Vĩnh Long', region: 'Miền Nam', aliases: ['vinh long'] },
  { canonical: 'Trà Vinh', region: 'Miền Nam', aliases: ['tra vinh'] },
  { canonical: 'Đồng Tháp', region: 'Miền Nam', aliases: ['dong thap', 'cao lanh'] },
  { canonical: 'An Giang', region: 'Miền Nam', aliases: ['an giang', 'long xuyen'] },
  { canonical: 'Kiên Giang', region: 'Miền Nam', aliases: ['kien giang', 'phu quoc', 'rach gia'] },
  { canonical: 'Hậu Giang', region: 'Miền Nam', aliases: ['hau giang'] },
  { canonical: 'Sóc Trăng', region: 'Miền Nam', aliases: ['soc trang'] },
  { canonical: 'Bạc Liêu', region: 'Miền Nam', aliases: ['bac lieu'] },
  { canonical: 'Cà Mau', region: 'Miền Nam', aliases: ['ca mau'] },
];

const JUNK_LOCAL_PARTS = /^(no-?reply|donotreply|mailer-daemon|postmaster|bounce|unsubscribe|sentry|privacy|abuse|spam|example|test|user|email|yourname|name|abc|xyz)$/i;
const JUNK_DOMAINS = /(example\.com|domain\.com|yourdomain\.com|email\.com|wixpress\.com|sentry\.io|sentry-next\.wixpress\.com|googleapis\.com|w3\.org|schema\.org|facebook\.com|google\.com|apple\.com|microsoft\.com)$/i;
const ASSET_EXT_RE = /\.(png|jpe?g|gif|webp|svg|ico|css|js|woff2?|ttf|eot|pdf|mp4|zip)$/i;

export function extractCleanEmails(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const parts = String(raw)
    .split(/[,;\s\n\r|/]+/)
    .map((s) => s.replace(/^mailto:/i, '').replace(/^[<("']+|[>)"'.,;:]+$/g, '').trim().toLowerCase())
    .filter(Boolean);
  const out = new Set<string>();
  for (const em of parts) {
    if (em.length < 6 || em.length > 120) continue;
    if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,10}$/.test(em)) continue;
    if (ASSET_EXT_RE.test(em)) continue;
    const [local, domain] = em.split('@');
    if (!local || !domain) continue;
    if (JUNK_LOCAL_PARTS.test(local)) continue;
    if (JUNK_DOMAINS.test(domain)) continue;
    out.add(em);
  }
  return Array.from(out);
}

export function normalizeProvinceAndRegion(
  province?: string | null,
  address?: string | null
): { province: string; region: VietnamRegion } {
  const candidates = [province || '', address || ''].filter(Boolean);
  for (const raw of candidates) {
    const norm = normalizeViText(raw).replace(/\s+/g, ' ').trim();
    if (!norm) continue;
    for (const item of PROVINCE_CATALOG) {
      for (const alias of item.aliases) {
        if (alias.length <= 2) {
          if (new RegExp(`\\b${alias}\\b`, 'i').test(norm)) {
            return { province: item.canonical, region: item.region };
          }
        } else if (norm.includes(alias)) {
          return { province: item.canonical, region: item.region };
        }
      }
    }
  }
  const cleanRaw = (province || '').trim();
  return { province: cleanRaw || 'Chưa xác định', region: 'Khác' };
}

/**
 * Nhận diện tên Tỉnh/Thành phố từ câu lệnh tự do (VD: "tại Hà Nội", "TP.HCM", "Đà Nẵng").
 * Khác với normalizeProvinceAndRegion:
 * - Chỉ trả về tỉnh khi THẬT SỰ khớp danh mục 63 tỉnh thành Việt Nam.
 * - KHÔNG BAO GIỜ trả ngược lại nguyên đoạn mô tả công việc làm tên tỉnh (tránh lỗi lọc 0 kết quả khi chạy Toàn quốc).
 */
export function detectProvinceFromText(
  text?: string | null
): { province: string; region: VietnamRegion } | null {
  const norm = normalizeViText(text || '').replace(/\s+/g, ' ').trim();
  if (!norm) return null;
  if (/\b(toan quoc|ca nuoc|tat ca tinh|moi tinh)\b/.test(norm)) {
    return null;
  }

  for (const item of PROVINCE_CATALOG) {
    for (const alias of item.aliases) {
      if (alias.length <= 2) {
        // Chỉ nhận mã viết tắt 2 ký tự (hn, hp, sg, dn...) khi đi kèm giới từ địa danh rõ ràng
        if (new RegExp(`\\b(?:o|tai|khu vuc|tinh|tp)\\s+${alias}\\b`, 'i').test(norm)) {
          return { province: item.canonical, region: item.region };
        }
      } else if (alias.length <= 4) {
        if (new RegExp(`\\b${alias}\\b`, 'i').test(norm)) {
          return { province: item.canonical, region: item.region };
        }
      } else if (norm.includes(alias)) {
        return { province: item.canonical, region: item.region };
      }
    }
  }
  return null;
}

export function classifyIndustryGroup(
  industry?: string | null,
  category?: string | null,
  businessName?: string | null
): IndustryGroup {
  const hay = normalizeViText(`${industry || ''} ${category || ''} ${businessName || ''}`)
    .replace(/\s+/g, ' ')
    .trim();
  if (!hay) return 'Dịch vụ & Khác';
  for (const rule of INDUSTRY_RULES) {
    for (const kw of rule.keywords) {
      if (kw.length <= 3) {
        if (new RegExp(`\\b${kw}\\b`, 'i').test(hay)) return rule.group;
      } else if (hay.includes(kw)) {
        return rule.group;
      }
    }
  }
  return 'Dịch vụ & Khác';
}

export interface DirectoryBusinessEmailRow {
  id: string;
  business_name: string;
  industry: string | null;
  category: string | null;
  province: string | null;
  district: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
}

export interface DirectoryEmailTarget {
  email: string;
  name: string;
  company: string;
  phone: string;
  industry_group: IndustryGroup;
  raw_industry: string;
  province: string;
  region: VietnamRegion;
}

export interface DirectoryEmailFacets {
  total_businesses_with_email: number;
  total_unique_emails: number;
  by_industry: { name: string; count: number }[];
  by_province: { name: string; region: VietnamRegion; count: number }[];
  by_region: { name: VietnamRegion; count: number }[];
}

export interface DirectoryEmailQuery {
  industry?: string;
  province?: string;
  region?: string;
  search?: string;
  limit?: number;
  excludeRecentDays?: number;
}

async function fetchDirectoryRowsWithEmail(): Promise<DirectoryBusinessEmailRow[]> {
  const pool = getPool();
  const res = await pool.query<DirectoryBusinessEmailRow>(
    `SELECT id, business_name, industry, category, province, district, address, phone, email
       FROM public.business_directory
      WHERE company_id = $1
        AND email IS NOT NULL
        AND btrim(email) <> ''
      ORDER BY updated_at DESC`,
    [config.defaultCompanyId]
  );
  return res.rows;
}

function buildDirectoryTargetsFromRows(rows: DirectoryBusinessEmailRow[]): DirectoryEmailTarget[] {
  const seen = new Set<string>();
  const out: DirectoryEmailTarget[] = [];
  for (const r of rows) {
    const emails = extractCleanEmails(r.email);
    if (emails.length === 0) continue;
    const { province, region } = normalizeProvinceAndRegion(r.province, r.address);
    const industryGroup = classifyIndustryGroup(r.industry, r.category, r.business_name);
    const rawIndustry = (r.industry || r.category || '').trim();
    const company = (r.business_name || '').trim();
    const phone = (r.phone || '').split(/[,;]/)[0]?.trim() || '';
    for (const email of emails) {
      if (seen.has(email)) continue;
      seen.add(email);
      out.push({
        email,
        name: company || email.split('@')[0],
        company,
        phone,
        industry_group: industryGroup,
        raw_industry: rawIndustry,
        province,
        region,
      });
    }
  }
  return out;
}

export async function getDirectoryEmailFacets(): Promise<DirectoryEmailFacets> {
  const rows = await fetchDirectoryRowsWithEmail();
  const targets = buildDirectoryTargetsFromRows(rows);

  const indMap = new Map<string, number>();
  const provMap = new Map<string, { region: VietnamRegion; count: number }>();
  const regMap = new Map<VietnamRegion, number>();

  for (const t of targets) {
    indMap.set(t.industry_group, (indMap.get(t.industry_group) || 0) + 1);
    const prevP = provMap.get(t.province);
    provMap.set(t.province, { region: t.region, count: (prevP?.count || 0) + 1 });
    regMap.set(t.region, (regMap.get(t.region) || 0) + 1);
  }

  return {
    total_businesses_with_email: rows.length,
    total_unique_emails: targets.length,
    by_industry: Array.from(indMap.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count),
    by_province: Array.from(provMap.entries())
      .map(([name, v]) => ({ name, region: v.region, count: v.count }))
      .sort((a, b) => b.count - a.count),
    by_region: Array.from(regMap.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count),
  };
}

export async function queryDirectoryEmailTargets(
  query: DirectoryEmailQuery = {}
): Promise<{ total_matched: number; targets: DirectoryEmailTarget[] }> {
  const rows = await fetchDirectoryRowsWithEmail();
  let targets = buildDirectoryTargetsFromRows(rows);

  const indFilter = normalizeViText(query.industry || '').trim();
  const provFilter = normalizeViText(query.province || '').trim();
  const regFilter = normalizeViText(query.region || '').trim();
  const searchFilter = normalizeViText(query.search || '').trim();

  if (indFilter) {
    targets = targets.filter((t) => {
      const g = normalizeViText(t.industry_group);
      const raw = normalizeViText(t.raw_industry);
      return g.includes(indFilter) || indFilter.includes(g) || raw.includes(indFilter);
    });
  }
  if (provFilter) {
    const normProv = normalizeProvinceAndRegion(query.province, null).province;
    const normProvKey = normalizeViText(normProv);
    targets = targets.filter((t) => {
      const p = normalizeViText(t.province);
      return p === normProvKey || p.includes(provFilter) || provFilter.includes(p);
    });
  }
  if (regFilter) {
    targets = targets.filter((t) => normalizeViText(t.region).includes(regFilter));
  }
  if (searchFilter) {
    targets = targets.filter((t) =>
      normalizeViText(`${t.company} ${t.email} ${t.raw_industry} ${t.industry_group} ${t.province}`).includes(
        searchFilter
      )
    );
  }

  // Loại các email đã hủy đăng ký / bounce trong email_contacts
  const existingContacts = await emailRepo.listContacts().catch(() => []);
  const blockedEmails = new Set(
    existingContacts
      .filter((c) => c.is_unsubscribed || c.bounce_status !== 'valid')
      .map((c) => c.email.trim().toLowerCase())
  );
  if (blockedEmails.size > 0) {
    targets = targets.filter((t) => !blockedEmails.has(t.email));
  }

  // Loại các email đã gửi trong N ngày gần nhất (tránh spam trùng)
  const recentDays = Number(query.excludeRecentDays || 0);
  if (recentDays > 0) {
    const recentRes = await getPool()
      .query<{ recipient_email: string }>(
        `SELECT DISTINCT lower(recipient_email) AS recipient_email
           FROM public.email_send_logs
          WHERE company_id = $1
            AND status <> 'failed'
            AND sent_at >= now() - ($2::int * interval '1 day')`,
        [config.defaultCompanyId, recentDays]
      )
      .catch(() => ({ rows: [] as { recipient_email: string }[] }));
    const recentSet = new Set(recentRes.rows.map((r) => r.recipient_email));
    if (recentSet.size > 0) {
      targets = targets.filter((t) => !recentSet.has(t.email));
    }
  }

  const totalMatched = targets.length;
  // limit === 0 nghĩa là "Lấy tất cả" (tối đa 25.000 email/chiến dịch để chạy dần mỗi ngày cho tới khi xong)
  const MAX_EMAIL_TARGETS = 25_000;
  const limit =
    query.limit === 0
      ? Math.min(MAX_EMAIL_TARGETS, totalMatched)
      : query.limit && query.limit > 0
      ? Math.min(MAX_EMAIL_TARGETS, Math.floor(query.limit))
      : Math.min(MAX_EMAIL_TARGETS, totalMatched);
  return {
    total_matched: totalMatched,
    targets: targets.slice(0, limit),
  };
}

export async function syncDirectoryEmailsToContacts(
  query: Pick<DirectoryEmailQuery, 'industry' | 'province' | 'region'> = {}
): Promise<{
  scanned_businesses: number;
  synced_emails: number;
  by_industry: { name: string; count: number }[];
  by_province: { name: string; count: number }[];
}> {
  const rows = await fetchDirectoryRowsWithEmail();
  let targets = buildDirectoryTargetsFromRows(rows);

  const indFilter = normalizeViText(query.industry || '').trim();
  const provFilter = normalizeViText(query.province || '').trim();
  const regFilter = normalizeViText(query.region || '').trim();

  if (indFilter) {
    targets = targets.filter((t) => {
      const g = normalizeViText(t.industry_group);
      return g.includes(indFilter) || indFilter.includes(g) || normalizeViText(t.raw_industry).includes(indFilter);
    });
  }
  if (provFilter) {
    const normProvKey = normalizeViText(normalizeProvinceAndRegion(query.province, null).province);
    targets = targets.filter((t) => normalizeViText(t.province) === normProvKey || normalizeViText(t.province).includes(provFilter));
  }
  if (regFilter) {
    targets = targets.filter((t) => normalizeViText(t.region).includes(regFilter));
  }

  const batchSize = 400;
  let synced = 0;
  for (let i = 0; i < targets.length; i += batchSize) {
    const chunk = targets.slice(i, i + batchSize).map((t) => ({
      email: t.email,
      full_name: t.name,
      company_name: t.company,
      phone: t.phone,
      source: 'business_directory',
      tags: [
        'Đối tác',
        `Ngành: ${t.industry_group}`,
        `Tỉnh: ${t.province}`,
        ...(t.region !== 'Khác' ? [t.region] : []),
      ],
      custom_vars: {
        nganh_nghe: t.industry_group,
        nganh_chi_tiet: t.raw_industry,
        tinh_thanh: t.province,
        khu_vuc: t.region,
      },
    }));
    const saved = await emailRepo.upsertContacts(chunk);
    synced += saved.length;
  }

  const indMap = new Map<string, number>();
  const provMap = new Map<string, number>();
  for (const t of targets) {
    indMap.set(t.industry_group, (indMap.get(t.industry_group) || 0) + 1);
    provMap.set(t.province, (provMap.get(t.province) || 0) + 1);
  }

  return {
    scanned_businesses: rows.length,
    synced_emails: synced,
    by_industry: Array.from(indMap.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count),
    by_province: Array.from(provMap.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count),
  };
}

/** Đồng bộ ngầm nhanh các bản ghi đối tác vừa thêm / vừa enrich website sang Danh bạ Email. */
export async function autoSyncBusinessRowsToEmail(
  rows: {
    business_name?: string | null;
    industry?: string | null;
    category?: string | null;
    province?: string | null;
    address?: string | null;
    phone?: string | null;
    email?: string | null;
  }[]
): Promise<number> {
  const normalized: DirectoryBusinessEmailRow[] = rows
    .filter((r) => Boolean(r.email && String(r.email).trim()))
    .map((r, idx) => ({
      id: String(idx),
      business_name: r.business_name || '',
      industry: r.industry || null,
      category: r.category || null,
      province: r.province || null,
      district: null,
      address: r.address || null,
      phone: r.phone || null,
      email: r.email || null,
    }));
  if (normalized.length === 0) return 0;

  const targets = buildDirectoryTargetsFromRows(normalized);
  if (targets.length === 0) return 0;

  let synced = 0;
  for (let i = 0; i < targets.length; i += 400) {
    const chunk = targets.slice(i, i + 400).map((t) => ({
      email: t.email,
      full_name: t.name,
      company_name: t.company,
      phone: t.phone,
      source: 'business_directory',
      tags: [
        'Đối tác',
        `Ngành: ${t.industry_group}`,
        `Tỉnh: ${t.province}`,
        ...(t.region !== 'Khác' ? [t.region] : []),
      ],
      custom_vars: {
        nganh_nghe: t.industry_group,
        nganh_chi_tiet: t.raw_industry,
        tinh_thanh: t.province,
        khu_vuc: t.region,
      },
    }));
    const saved = await emailRepo.upsertContacts(chunk);
    synced += saved.length;
  }
  return synced;
}
