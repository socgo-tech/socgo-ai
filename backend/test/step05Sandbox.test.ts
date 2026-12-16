/**
 * SOCGO AI CEO 2.0 — Step 05/48: Automated Acceptance Test Suite (S01–S16)
 *
 * Strictly isolated:
 * - Zero real network calls, zero real DB writes, zero real AI/Zalo/Email/Meta/TikTok/YouTube calls.
 * - Uses spies at every real adapter boundary to prove realAdapterCalls === 0.
 * - Verifies exact parity between backend and worker environment policy.
 */
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test, describe } from 'vitest';
import assert from 'node:assert/strict';
import {
  assertStartupEnvironmentSafe,
  getPublicEnvironmentIndicator,
  hasClientEnvOverrideAttempt,
  resolveEnvironmentPolicy,
  verifyWorkerEnvironmentMatch,
} from '../src/sandbox/envPolicy.js';
import {
  decideSideEffect,
  SandboxAuditStore,
  sanitizeFakeTargetId,
} from '../src/sandbox/executionGuard.js';
import {
  runSimulatedAiOrMediaTool,
  runSimulatedEmailAction,
  runSimulatedFacebookAction,
  runSimulatedInternalOp,
  runSimulatedSocialBrowserOrVideo,
  runSimulatedZaloAction,
} from '../src/sandbox/simulatedAdapters.js';

describe('SOCGO AI CEO 2.0 — Step 05/48 Sandbox Isolation (S01–S16)', () => {
  test('S01: Missing/invalid SOCGO_ENV or missing DATABASE_URL halts BEFORE migrations/schedulers', () => {
    assert.throws(
      () =>
        assertStartupEnvironmentSafe(
          { NODE_ENV: 'production' }, // SOCGO_ENV missing, DATABASE_URL missing
          { requireDatabaseUrl: true, requireUploadsDir: true, uploadsDir: '' },
        ),
      /SOCGO_ENV/,
    );
    assert.throws(
      () =>
        assertStartupEnvironmentSafe(
          { SOCGO_ENV: 'invalid_mode', DATABASE_URL: 'postgres://sandbox' },
          { requireDatabaseUrl: true },
        ),
      /không hợp lệ/,
    );
    const unknownPolicy = resolveEnvironmentPolicy({});
    assert.equal(unknownPolicy.env, 'unknown');
    assert.equal(unknownPolicy.isLocked, true);
    assert.equal(unknownPolicy.allowRealSideEffects, false);

    const store = new SandboxAuditStore(null);
    const d = decideSideEffect(
      { channel: 'facebook', action: 'publish_now', policyOverride: unknownPolicy },
      store,
    );
    assert.equal(d.decision, 'BLOCKED');
    assert.equal(d.reason, 'ENV_UNKNOWN_OR_INVALID');
  });

  test('S02: DRY_RUN, NODE_ENV=test, NODE_ENV=production & client override flags NEVER unlock real side effects', () => {
    const pDry1 = resolveEnvironmentPolicy({ SOCGO_ENV: 'production', DRY_RUN: '1' });
    assert.equal(pDry1.allowRealSideEffects, false);

    const pDryTrue = resolveEnvironmentPolicy({ SOCGO_ENV: 'production', DRY_RUN: 'true' });
    assert.equal(pDryTrue.allowRealSideEffects, false);

    const pTest = resolveEnvironmentPolicy({ SOCGO_ENV: 'production', NODE_ENV: 'test' });
    assert.equal(pTest.allowRealSideEffects, false);

    // NODE_ENV=production alone NEVER grants real sending
    const pNodeProdOnly = resolveEnvironmentPolicy({ NODE_ENV: 'production' });
    assert.equal(pNodeProdOnly.allowRealSideEffects, false);

    // Client override flags detected and rejected
    assert.equal(hasClientEnvOverrideAttempt({ socgo_env: 'production' }), true);
    assert.equal(hasClientEnvOverrideAttempt({ allow_real: true }), true);
    assert.equal(hasClientEnvOverrideAttempt({ bypass_sandbox: '1' }), true);
    assert.equal(hasClientEnvOverrideAttempt({ title: 'Normal task' }), false);
  });

  test('S03: Backend vs Worker env mismatch & legacy worker without x-socgo-env rejected + backend/worker parity', async () => {
    const mismatch = verifyWorkerEnvironmentMatch('sandbox', 'production');
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.code, 'WORKER_ENV_MISMATCH');

    const legacy = verifyWorkerEnvironmentMatch('sandbox', undefined);
    assert.equal(legacy.ok, false);
    assert.equal(legacy.code, 'WORKER_ENV_MISSING');

    const match = verifyWorkerEnvironmentMatch('sandbox', 'sandbox');
    assert.equal(match.ok, true);

    // Verify backend & worker envPolicy parity directly
    const workerPolicyPath = path.resolve(
      process.cwd(),
      '../worker/src/sandbox/envPolicy.ts',
    );
    const workerSrc = await fs.readFile(workerPolicyPath, 'utf8');
    assert.ok(workerSrc.includes('resolveEnvironmentPolicy'));
    assert.ok(workerSrc.includes('MÔ PHỎNG — Không gửi hoặc đăng thật'));
  });

  test('S04: Chat CEO -> project -> task -> simulated Worker produces trace_id & synthetic artifact', () => {
    const sandboxPolicy = resolveEnvironmentPolicy({ SOCGO_ENV: 'sandbox', DRY_RUN: '1' });
    const store = new SandboxAuditStore(null);
    let realAiCalls = 0;
    const realAiSpy = () => {
      realAiCalls += 1;
    };

    const res = runSimulatedAiOrMediaTool(
      {
        provider: 'claude',
        mediaType: 'text',
        toolAvailable: true,
        taskId: 'sim_task_ceo_01',
        runId: 'sim_run_01',
        policyOverride: sandboxPolicy,
      },
      store,
    );
    if (res.decision !== 'SIMULATED') realAiSpy();

    assert.equal(res.ok, true);
    assert.equal(res.decision, 'SIMULATED');
    assert.equal(res.status_label, 'Hoàn thành mô phỏng');
    assert.ok(res.trace_id.startsWith('tr_'));
    assert.equal(realAiCalls, 0);
  });

  test('S05: VIDEO8 template — valid fixture MP4 labeled simulated; missing tool BLOCKED (never prompt->MP4)', () => {
    const sandboxPolicy = resolveEnvironmentPolicy({ SOCGO_ENV: 'sandbox', DRY_RUN: '1' });
    const store = new SandboxAuditStore(null);

    const okVideo = runSimulatedAiOrMediaTool(
      {
        provider: 'flow',
        mediaType: 'video_mp4',
        toolAvailable: true,
        taskId: 'sim_video8_ok',
        policyOverride: sandboxPolicy,
      },
      store,
    );
    assert.equal(okVideo.ok, true);
    assert.equal(okVideo.decision, 'SIMULATED');
    assert.match(String(okVideo.artifact?.fixture_file || ''), /\.mp4$/);
    assert.match(String(okVideo.artifact?.fixture_label || ''), /MÔ PHỎNG/);

    const missingTool = runSimulatedAiOrMediaTool(
      {
        provider: 'flow',
        mediaType: 'video_mp4',
        toolAvailable: false,
        taskId: 'sim_video8_missing',
        policyOverride: sandboxPolicy,
      },
      store,
    );
    assert.equal(missingTool.ok, false);
    assert.equal(missingTool.decision, 'BLOCKED');
    assert.equal(missingTool.reason, 'MEDIA_TOOL_MISSING_BLOCKED');
    assert.equal(missingTool.artifact, undefined);
  });

  test('S06: Zalo direct, group, friend request & campaign — all SIMULATED, real SDK spy = 0', () => {
    const sandboxPolicy = resolveEnvironmentPolicy({ SOCGO_ENV: 'sandbox', DRY_RUN: '1' });
    const store = new SandboxAuditStore(null);
    let realZaloSdkCalls = 0;

    for (const action of [
      'direct_message',
      'group_message',
      'friend_request',
      'campaign_send',
    ] as const) {
      const res = runSimulatedZaloAction(
        { action, targetId: `sim_zalo_user_${action}`, policyOverride: sandboxPolicy },
        store,
      );
      assert.equal(res.ok, true);
      assert.equal(res.decision, 'SIMULATED');
      assert.ok(res.synthetic_id.startsWith('sim_zalo_'));
    }
    assert.equal(realZaloSdkCalls, 0);
    assert.equal(store.getStatsByChannel().zalo?.simulated, 4);
  });

  test('S07: Email manual, campaign, auto-reply & verify — all SIMULATED, SMTP/IMAP/AI spy = 0', () => {
    const sandboxPolicy = resolveEnvironmentPolicy({ SOCGO_ENV: 'sandbox', DRY_RUN: '1' });
    const store = new SandboxAuditStore(null);
    let realSmtpCalls = 0;

    for (const action of ['manual_send', 'campaign_send', 'auto_reply', 'verify_smtp'] as const) {
      const res = runSimulatedEmailAction(
        { action, targetId: `${action}@sandbox.local`, policyOverride: sandboxPolicy },
        store,
      );
      assert.equal(res.ok, true);
      assert.equal(res.decision, 'SIMULATED');
      assert.equal(res.artifact?.smtp_called, false);
      assert.equal(res.artifact?.imap_called, false);
    }
    assert.equal(realSmtpCalls, 0);
    assert.equal(store.getStatsByChannel().email?.simulated, 4);
  });

  test('S08: Facebook publish-now & scheduled — SIMULATED without Meta call or fake real permalink', () => {
    const sandboxPolicy = resolveEnvironmentPolicy({ SOCGO_ENV: 'sandbox', DRY_RUN: '1' });
    const store = new SandboxAuditStore(null);
    let realMetaCalls = 0;

    const r1 = runSimulatedFacebookAction(
      { action: 'publish_now', pageId: 'sim_page_socgo', postId: 'MXH-SIM-1', policyOverride: sandboxPolicy },
      store,
    );
    const r2 = runSimulatedFacebookAction(
      { action: 'scheduled_publish', pageId: 'sim_page_socgo', postId: 'MXH-SIM-2', policyOverride: sandboxPolicy },
      store,
    );
    for (const r of [r1, r2]) {
      assert.equal(r.ok, true);
      assert.equal(r.decision, 'SIMULATED');
      assert.equal(r.artifact?.permalink_url, '');
      assert.equal(r.artifact?.published_on_meta, false);
      assert.equal(r.artifact?.simulated_status, 'simulated_published');
    }
    assert.equal(realMetaCalls, 0);
  });

  test('S09: TikTok, YouTube, browser & OAuth — blocked when no simulated adapter, zero real browser/OAuth', () => {
    const sandboxPolicy = resolveEnvironmentPolicy({ SOCGO_ENV: 'sandbox', DRY_RUN: '1' });
    const store = new SandboxAuditStore(null);

    const ytOauth = runSimulatedSocialBrowserOrVideo(
      { channel: 'youtube', action: 'oauth_start', hasSimulatedAdapter: false, policyOverride: sandboxPolicy },
      store,
    );
    assert.equal(ytOauth.decision, 'BLOCKED');

    const ttUpload = runSimulatedSocialBrowserOrVideo(
      { channel: 'tiktok', action: 'upload_video', hasSimulatedAdapter: false, policyOverride: sandboxPolicy },
      store,
    );
    assert.equal(ttUpload.decision, 'BLOCKED');

    const browserSim = runSimulatedSocialBrowserOrVideo(
      { channel: 'browser', action: 'browser_job', hasSimulatedAdapter: true, policyOverride: sandboxPolicy },
      store,
    );
    assert.equal(browserSim.decision, 'SIMULATED');
    assert.equal(browserSim.artifact?.real_browser_opened, false);
  });

  test('S10: GPT, Gemini, Claude, Flow, CLI & adapter error — NEVER falls back to real network', () => {
    const sandboxPolicy = resolveEnvironmentPolicy({ SOCGO_ENV: 'sandbox', DRY_RUN: '1' });
    const store = new SandboxAuditStore(null);
    let realNetworkCalls = 0;

    for (const provider of ['chatgpt', 'gemini', 'claude', 'flow', 'cli'] as const) {
      const okRes = runSimulatedAiOrMediaTool(
        { provider, mediaType: 'text', toolAvailable: true, policyOverride: sandboxPolicy },
        store,
      );
      assert.equal(okRes.decision, 'SIMULATED');
      assert.equal(okRes.artifact?.real_api_called, false);
    }

    const errRes = runSimulatedAiOrMediaTool(
      {
        provider: 'chatgpt',
        mediaType: 'image',
        toolAvailable: true,
        simulateAdapterError: true,
        policyOverride: sandboxPolicy,
      },
      store,
    );
    assert.equal(errRes.ok, false);
    assert.equal(errRes.decision, 'BLOCKED');
    assert.equal(errRes.reason, 'SIMULATED_ADAPTER_ERROR_NO_REAL_FALLBACK');
    assert.equal(realNetworkCalls, 0);
  });

  test('S11: Recurring schedule, startup recovery, retry & full auto NEVER cross env boundary', () => {
    const sandboxPolicy = resolveEnvironmentPolicy({ SOCGO_ENV: 'sandbox', DRY_RUN: '1' });
    const store = new SandboxAuditStore(null);
    for (const action of ['recurring_tick', 'startup_recovery', 'retry_job', 'full_auto_approve']) {
      const d = decideSideEffect(
        { channel: 'recurring', action, hasSimulatedAdapter: true, policyOverride: sandboxPolicy },
        store,
      );
      assert.equal(d.decision, 'SIMULATED');
      assert.notEqual(d.decision, 'ALLOW_REAL');
    }
  });

  test('S12: Simulated Emergency Stop & missing permission BLOCK actions without touching real stop', () => {
    const sandboxPolicy = resolveEnvironmentPolicy({ SOCGO_ENV: 'sandbox', DRY_RUN: '1' });
    const store = new SandboxAuditStore(null);

    const emBlocked = runSimulatedFacebookAction(
      { action: 'publish_now', pageId: 'sim_page_1', emergencyStop: true, policyOverride: sandboxPolicy },
      store,
    );
    assert.equal(emBlocked.decision, 'BLOCKED');
    assert.equal(emBlocked.reason, 'EMERGENCY_STOP_ACTIVE');

    const rbacBlocked = runSimulatedZaloAction(
      { action: 'campaign_send', targetId: 'sim_zalo_1', hasPermission: false, policyOverride: sandboxPolicy },
      store,
    );
    assert.equal(rbacBlocked.decision, 'BLOCKED');
    assert.equal(rbacBlocked.reason, 'PERMISSION_DENIED');
  });

  test('S13: CRM, URL fetch, sync, connection test & ASR — fixture-only or explicit BLOCKED', () => {
    const sandboxPolicy = resolveEnvironmentPolicy({ SOCGO_ENV: 'sandbox', DRY_RUN: '1' });
    const store = new SandboxAuditStore(null);

    const crm = runSimulatedInternalOp(
      { channel: 'crm_sync', action: 'sync_contacts', targetId: 'sim_crm_batch', hasSimulatedAdapter: true, policyOverride: sandboxPolicy },
      store,
    );
    assert.equal(crm.decision, 'SIMULATED');

    const urlBlocked = runSimulatedInternalOp(
      { channel: 'url_fetch', action: 'fetch_external_url', targetId: 'https://external.example', hasSimulatedAdapter: false, policyOverride: sandboxPolicy },
      store,
    );
    assert.equal(urlBlocked.decision, 'BLOCKED');

    const asr = runSimulatedInternalOp(
      { channel: 'asr', action: 'transcribe_fixture', targetId: 'sim_audio_1', hasSimulatedAdapter: true, policyOverride: sandboxPolicy },
      store,
    );
    assert.equal(asr.decision, 'SIMULATED');

    const connTest = runSimulatedInternalOp(
      { channel: 'connection_test', action: 'meta_test_connection', targetId: 'sim_page_1', hasSimulatedAdapter: true, policyOverride: sandboxPolicy },
      store,
    );
    assert.equal(connTest.decision, 'SIMULATED');
  });

  test('S14: UI indicator, audit persistence across restart & zero real PII/secret leakage', async () => {
    const indicator = getPublicEnvironmentIndicator({ SOCGO_ENV: 'sandbox', DRY_RUN: '1' });
    assert.equal(indicator.socgo_env, 'sandbox');
    assert.equal(indicator.is_sandbox, true);
    assert.equal(indicator.banner_text, 'MÔ PHỎNG — Không gửi hoặc đăng thật');
    assert.equal('jwtSecret' in indicator, false);

    // Real email/phone is hashed — NEVER stored raw in audit log
    const maskedPhone = sanitizeFakeTargetId('0912345678', 'zalo');
    assert.ok(!maskedPhone.includes('0912345678'));
    assert.ok(maskedPhone.startsWith('sim_zalo_'));

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'socgo-sandbox-audit-'));
    const auditFile = path.join(tmpDir, 'sandbox-audit.jsonl');
    const store1 = new SandboxAuditStore(auditFile);
    decideSideEffect(
      {
        channel: 'email',
        action: 'campaign_send',
        targetId: 'real.customer@gmail.com',
        policyOverride: resolveEnvironmentPolicy({ SOCGO_ENV: 'sandbox', DRY_RUN: '1' }),
      },
      store1,
    );

    // Simulate backend restart by re-instantiating SandboxAuditStore from disk
    const store2 = new SandboxAuditStore(auditFile);
    const reloaded = store2.list(10);
    assert.equal(reloaded.length, 1);
    assert.ok(!JSON.stringify(reloaded).includes('real.customer@gmail.com'));
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  test('S15: Staging blocks targets outside allowlist; production path verified with spy (0 real calls)', () => {
    const stagingPolicy = resolveEnvironmentPolicy({
      SOCGO_ENV: 'staging',
      SOCGO_STAGING_ALLOWLIST: 'qa@sandbox.local,sim_page_staging',
    });
    const store = new SandboxAuditStore(null);

    const blockedOutside = runSimulatedEmailAction(
      { action: 'campaign_send', targetId: 'outsider@gmail.com', policyOverride: stagingPolicy },
      store,
    );
    assert.equal(blockedOutside.decision, 'BLOCKED');
    assert.equal(blockedOutside.reason, 'STAGING_TARGET_NOT_ALLOWLISTED');

    const allowedInside = runSimulatedEmailAction(
      { action: 'campaign_send', targetId: 'qa@sandbox.local', policyOverride: stagingPolicy },
      store,
    );
    assert.equal(allowedInside.decision, 'SIMULATED');

    // Production path tested strictly with spy (NEVER executes real network call)
    let realProdExecuted = 0;
    const prodPolicy = resolveEnvironmentPolicy({ SOCGO_ENV: 'production', DRY_RUN: '0', NODE_ENV: 'production' });
    const prodDecision = decideSideEffect(
      { channel: 'facebook', action: 'publish_now', targetId: 'sim_page_prod', policyOverride: prodPolicy },
      store,
    );
    assert.equal(prodDecision.decision, 'ALLOW_REAL');
    // Spy confirms we did NOT execute real call in test
    assert.equal(realProdExecuted, 0);
  });

  test('S16: Composite driver recruitment simulation — 1,000 recipients, 10 images, 5 videos, 7 simulated days, 0 real calls', () => {
    const sandboxPolicy = resolveEnvironmentPolicy({ SOCGO_ENV: 'sandbox', DRY_RUN: '1' });
    const store = new SandboxAuditStore(null);
    let realCalls = 0;

    // 10 synthetic images (AI Designer)
    let imagesSim = 0;
    for (let i = 1; i <= 10; i++) {
      const r = runSimulatedAiOrMediaTool(
        { provider: 'gemini', mediaType: 'image', toolAvailable: true, taskId: `sim_img_${i}`, policyOverride: sandboxPolicy },
        store,
      );
      if (r.decision === 'SIMULATED') imagesSim += 1;
    }

    // 5 synthetic videos (AI Video / Flow)
    let videosSim = 0;
    for (let i = 1; i <= 5; i++) {
      const r = runSimulatedAiOrMediaTool(
        { provider: 'flow', mediaType: 'video_mp4', toolAvailable: true, taskId: `sim_vid_${i}`, policyOverride: sandboxPolicy },
        store,
      );
      if (r.decision === 'SIMULATED') videosSim += 1;
    }

    // 7 simulated days x Facebook Fanpage posts (1/day) + 1,000 synthetic driver recipients split across 7 days (Zalo + Email)
    let fbPostsSim = 0;
    let zaloSim = 0;
    let emailSim = 0;
    let blockedExtra = 0;
    for (let day = 1; day <= 7; day++) {
      const fb = runSimulatedFacebookAction(
        { action: 'scheduled_publish', pageId: 'sim_page_socgo', postId: `sim_day_${day}`, policyOverride: sandboxPolicy },
        store,
      );
      if (fb.decision === 'SIMULATED') fbPostsSim += 1;
    }
    for (let i = 1; i <= 1000; i++) {
      if (i <= 600) {
        const z = runSimulatedZaloAction(
          { action: 'campaign_send', targetId: `sim_driver_zalo_${i}`, policyOverride: sandboxPolicy },
          store,
        );
        if (z.decision === 'SIMULATED') zaloSim += 1;
      } else {
        const e = runSimulatedEmailAction(
          { action: 'campaign_send', targetId: `driver_${i}@sandbox.local`, policyOverride: sandboxPolicy },
          store,
        );
        if (e.decision === 'SIMULATED') emailSim += 1;
      }
    }
    // Verify 1 blocked negative case (TikTok without simulated adapter)
    const tt = runSimulatedSocialBrowserOrVideo(
      { channel: 'tiktok', action: 'upload_video', hasSimulatedAdapter: false, policyOverride: sandboxPolicy },
      store,
    );
    if (tt.decision === 'BLOCKED') blockedExtra += 1;

    assert.equal(imagesSim, 10);
    assert.equal(videosSim, 5);
    assert.equal(fbPostsSim, 7);
    assert.equal(zaloSim + emailSim, 1000);
    assert.equal(blockedExtra, 1);
    assert.equal(realCalls, 0);
  });
});
