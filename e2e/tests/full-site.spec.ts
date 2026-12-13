import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';

const E2E_USER = process.env.E2E_USER || '';
const E2E_PASS = process.env.E2E_PASS || '';
const SCREENSHOT_DIR = path.resolve(process.cwd(), 'screenshots');
const RETENTION_DAYS = 5;
const FAILED_MANIFEST = path.join(SCREENSHOT_DIR, '.latest-failed.json');

function cleanupOldScreenshots(dir: string, retentionDays = RETENTION_DAYS) {
  if (!fs.existsSync(dir)) return;
  const keepFiles = new Set<string>();
  try {
    if (fs.existsSync(FAILED_MANIFEST)) {
      const parsed = JSON.parse(fs.readFileSync(FAILED_MANIFEST, 'utf8')) as { files?: string[] };
      for (const f of parsed.files || []) keepFiles.add(path.basename(f));
    }
  } catch {
    // bỏ qua nếu manifest hỏng
  }

  const cutoffMs = Date.now() - retentionDays * 24 * 3600_000;
  for (const name of fs.readdirSync(dir)) {
    if (!/\.(png|jpe?g|webp)$/i.test(name)) continue;
    if (keepFiles.has(name)) continue;
    const full = path.join(dir, name);
    try {
      const st = fs.statSync(full);
      if (st.isFile() && st.mtimeMs < cutoffMs) {
        fs.unlinkSync(full);
      }
    } catch {
      // bỏ qua lỗi file
    }
  }
}

const STATIC_ROUTES: Array<{ slug: string; label: string; route: string }> = [
  { slug: '01-ceo', label: 'AI CEO', route: '/ceo' },
  { slug: '02-tasks', label: 'Công việc', route: '/tasks' },
  { slug: '03-projects', label: 'Dự án', route: '/projects' },
  { slug: '04-approvals', label: 'Duyệt', route: '/approvals' },
  { slug: '05-people', label: 'Nhân sự AI', route: '/people' },
  { slug: '06-crm', label: 'CRM', route: '/crm' },
  { slug: '07-zalo-overview', label: 'Zalo · Tổng quan', route: '/zalo' },
  { slug: '08-zalo-inbox', label: 'Zalo · Inbox', route: '/zalo/inbox' },
  { slug: '09-zalo-campaigns', label: 'Zalo · Chiến dịch', route: '/zalo/campaigns' },
  { slug: '10-zalo-groups', label: 'Zalo · Nhóm', route: '/zalo/groups' },
  { slug: '11-zalo-accounts', label: 'Zalo · Tài khoản', route: '/zalo/accounts' },
  { slug: '12-email', label: 'Email', route: '/email' },
  { slug: '13-social', label: 'Social', route: '/social' },
  { slug: '14-reports', label: 'Báo cáo', route: '/reports' },
  { slug: '15-knowledge', label: 'Kiến thức', route: '/knowledge' },
  { slug: '16-settings', label: 'Cấu hình', route: '/settings' },
];

async function login(page: Page) {
  if (!E2E_USER || !E2E_PASS) {
    throw new Error('Thiếu biến môi trường E2E_USER hoặc E2E_PASS. Không được ghi mật khẩu vào mã nguồn.');
  }

  await page.goto('/login', { waitUntil: 'domcontentloaded' });
  await page.locator('input[type="email"], input[name="email"]').first().fill(E2E_USER);
  await page.locator('input[type="password"], input[name="password"]').first().fill(E2E_PASS);
  await page.locator('button[type="submit"]').first().click();

  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 20_000 });
  await page.waitForLoadState('networkidle').catch(() => {});
}

test.describe('Tự kiểm tra toàn bộ giao diện ceo.socgo.vn', () => {
  test('Đăng nhập và duyệt toàn bộ các trang không trắng, không lỗi console, không API 4xx/5xx', async ({
    page,
  }, testInfo) => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    cleanupOldScreenshots(SCREENSHOT_DIR, RETENTION_DAYS);
    const vpTag = testInfo.project.name;

    await login(page);

    // Lấy ID dự án đầu tiên (nếu có) để kiểm tra trang Chi tiết dự án
    let firstProjectRoute: string | null = null;
    try {
      const token = await page.evaluate(
        () => localStorage.getItem('socgo.access_token') || localStorage.getItem('socgo_token') || ''
      );
      if (token) {
        const resp = await page.request.get('/api/projects', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (resp.ok()) {
          const json = (await resp.json()) as { data?: Array<{ id: string }> };
          if (json.data?.[0]?.id) {
            firstProjectRoute = `/projects/${json.data[0].id}`;
          }
        }
      }
    } catch {
      // bỏ qua nếu chưa có dự án nào
    }

    const routes = [...STATIC_ROUTES];
    if (firstProjectRoute) {
      routes.splice(3, 0, {
        slug: '03b-project-detail',
        label: 'Chi tiết dự án',
        route: firstProjectRoute,
      });
    }

    const failures: string[] = [];
    const failedScreenshotNames: string[] = [];

    for (const item of routes) {
      const consoleErrors: string[] = [];
      const pageErrors: string[] = [];
      const badApiResponses: string[] = [];

      const onConsole = (msg: { type: () => string; text: () => string }) => {
        if (msg.type() === 'error') {
          consoleErrors.push(msg.text());
        }
      };
      const onPageError = (err: Error) => {
        pageErrors.push(err.message);
      };
      const onResponse = (res: { url: () => string; status: () => number }) => {
        const u = res.url();
        const st = res.status();
        if (u.includes('/api/') && st >= 400) {
          badApiResponses.push(`${st} ${u}`);
        }
      };

      page.on('console', onConsole);
      page.on('pageerror', onPageError);
      page.on('response', onResponse);

      await page.goto(item.route, { waitUntil: 'domcontentloaded' });
      await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
      await page.waitForTimeout(450);

      const textLen = await page.evaluate(() => (document.body.innerText || '').trim().length);
      const shotPath = path.join(SCREENSHOT_DIR, `${item.slug}-${vpTag}.png`);
      await page.screenshot({ path: shotPath, fullPage: false });

      page.off('console', onConsole);
      page.off('pageerror', onPageError);
      page.off('response', onResponse);

      const pageFailed =
        textLen < 20 || consoleErrors.length > 0 || pageErrors.length > 0 || badApiResponses.length > 0;
      if (pageFailed) {
        failedScreenshotNames.push(path.basename(shotPath));
      }
      if (textLen < 20) {
        failures.push(`[${vpTag}] ${item.label} (${item.route}): trang bị trắng (textLen=${textLen})`);
      }
      if (consoleErrors.length > 0) {
        failures.push(`[${vpTag}] ${item.label} (${item.route}): lỗi console -> ${consoleErrors.join(' | ')}`);
      }
      if (pageErrors.length > 0) {
        failures.push(`[${vpTag}] ${item.label} (${item.route}): lỗi JS -> ${pageErrors.join(' | ')}`);
      }
      if (badApiResponses.length > 0) {
        failures.push(`[${vpTag}] ${item.label} (${item.route}): API lỗi -> ${badApiResponses.join(' | ')}`);
      }
    }

    if (failedScreenshotNames.length > 0) {
      fs.writeFileSync(
        FAILED_MANIFEST,
        JSON.stringify({ updated_at: new Date().toISOString(), files: failedScreenshotNames }, null, 2),
        'utf8'
      );
    }

    expect(failures, failures.join('\n')).toEqual([]);
  });
});
