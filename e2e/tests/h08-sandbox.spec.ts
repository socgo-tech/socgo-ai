import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';

const BACKEND_URL = process.env.E2E_BACKEND_URL || 'http://127.0.0.1:4100';
const SANDBOX_EMAIL = process.env.E2E_USER || 'director@sandbox.local';
const SANDBOX_PASS = process.env.E2E_PASS || 'sandbox-only-password';
const WORKER_TOKEN = process.env.E2E_WORKER_TOKEN || 'sandbox_only_worker_token_0000000000000000';
const SCREENSHOT_DIR = path.resolve(process.cwd(), 'screenshots-h08');

test.describe('SOCGO AI CEO 2.0 — Gate H08 Isolated Docker Sandbox & Playwright E2E', () => {
  test('Verify Sandbox isolation, UI login & routes, Emergency Stop gate, Incident DTO redaction, and Browser Worker /authorize fail-closed', async ({
    page,
    request,
  }) => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

    // 1) Backend Health & Sandbox status on loopback 127.0.0.1:4100 (NEVER production!)
    const healthRes = await request.get(`${BACKEND_URL}/api/health`);
    expect(healthRes.status()).toBe(200);
    const healthJson = await healthRes.json();
    expect(healthJson.ok).toBe(true);

    // 2) Login via real UI at http://127.0.0.1:5185 (connected to sandbox-backend 127.0.0.1:4100)
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(String(err)));

    await page.goto('/login', { waitUntil: 'domcontentloaded' });
    await page.locator('input[type="email"], input[name="email"]').first().fill(SANDBOX_EMAIL);
    await page.locator('input[type="password"], input[name="password"]').first().fill(SANDBOX_PASS);
    await page.locator('button[type="submit"]').first().click();
    await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 20_000 });
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '01-logged-in-home.png'), fullPage: true });

    const token = await page.evaluate(
      () => localStorage.getItem('socgo.access_token') || localStorage.getItem('socgo_token') || '',
    );
    expect(token.length).toBeGreaterThan(20);
    const authHeaders = { Authorization: `Bearer ${token}` };

    // 3) Verify Policy Engine & Sandbox mode active on real Docker backend
    const polRes = await request.get(`${BACKEND_URL}/api/policy/status`, { headers: authHeaders });
    expect(polRes.status()).toBe(200);
    const polJson = await polRes.json();
    const envObj = polJson.data?.environment || {};
    expect(envObj.socgo_env || envObj.env || envObj.mode).toBe('sandbox');
    expect(Boolean(envObj.is_dry_run ?? envObj.dry_run ?? envObj.dryRun)).toBe(true);
    expect(envObj.allow_real_side_effects).toBe(false);

    // 4) Navigate core protected screens (Approvals, Tasks, Settings) and verify clean render
    for (const [slug, route] of [
      ['02-approvals', '/approvals'],
      ['03-tasks', '/tasks'],
      ['04-settings', '/settings'],
    ] as const) {
      await page.goto(route, { waitUntil: 'domcontentloaded' });
      await page.waitForLoadState('networkidle').catch(() => {});
      const bodyLen = await page.evaluate(() => (document.body.innerText || '').trim().length);
      expect(bodyLen, `Route ${route} must render non-empty UI`).toBeGreaterThan(10);
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, `${slug}.png`), fullPage: true });
    }

    // 5) Emergency Stop live toggle test (ON -> verify active -> OFF restored)
    const emOn = await request.post(`${BACKEND_URL}/api/emergency/stop`, {
      headers: authHeaders,
      data: { reason: 'H08 Sandbox E2E verification' },
    });
    expect(emOn.status()).toBe(200);
    const emStateOn = await request.get(`${BACKEND_URL}/api/emergency/status`, { headers: authHeaders });
    expect(emStateOn.status()).toBe(200);
    const emOnJson = await emStateOn.json();
    expect(Boolean(emOnJson.data?.active)).toBe(true);

    const emOff = await request.post(`${BACKEND_URL}/api/emergency/resume`, {
      headers: authHeaders,
      data: { resume_all: true },
    });
    expect(emOff.status()).toBe(200);
    const emStateOff = await request.get(`${BACKEND_URL}/api/emergency/status`, { headers: authHeaders });
    expect(emStateOff.status()).toBe(200);
    const emOffJson = await emStateOff.json();
    expect(Boolean(emOffJson.data?.active)).toBe(false);

    // 6) Incident Center API loads cleanly and never exposes secret token fields
    const incRes = await request.get(`${BACKEND_URL}/api/incidents`, { headers: authHeaders });
    expect(incRes.status()).toBe(200);
    const incText = await incRes.text();
    expect(incText).not.toMatch(/execution_token|claim_token_hash|sandbox_only_worker_token/i);

    // 7) Browser Worker /authorize fail-closed gate:
    //    (a) Missing/wrong worker token -> 401/403
    const badWorkerAuth = await request.post(
      `${BACKEND_URL}/api/worker/social/browser/jobs/00000000-0000-4000-8000-000000000099/authorize`,
      {
        headers: { 'x-worker-token': 'invalid-token' },
        data: { claim_token: 'fake', payload_digest: 'fake' },
      },
    );
    expect([401, 403]).toContain(badWorkerAuth.status());

    //    (b) Valid WORKER_TOKEN on unclaimed/non-existent job -> fail-closed deny (allowed !== true)
    const validWorkerDeny = await request.post(
      `${BACKEND_URL}/api/worker/social/browser/jobs/00000000-0000-4000-8000-000000000099/authorize`,
      {
        headers: { 'x-worker-token': WORKER_TOKEN },
        data: { claim_token: 'unclaimed-tok', payload_digest: 'sha256:0000' },
      },
    );
    expect([403, 404, 409, 200]).toContain(validWorkerDeny.status());
    const denyBody = await validWorkerDeny.json().catch(() => ({}));
    expect(denyBody.allowed).not.toBe(true);
    expect(denyBody.data?.allowed).not.toBe(true);

    // Verify ZERO uncaught page errors
    expect(pageErrors, `Uncaught page errors: ${pageErrors.join('; ')}`).toEqual([]);
  });
});
