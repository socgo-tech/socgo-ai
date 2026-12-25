/**
 * SOCGO AI CEO 2.0 — Step 08.5/48 FINAL BOUNDED SAFETY CLOSURE REGRESSION SUITE (I01–I05)
 *
 * Authentic semantic TDD RED -> GREEN suite (every test reproduces an ACTUAL runtime/SQL bug on
 * base commit `6230bb8ff57d0a7e68ee36fca0834e6a05015529`, NOT merely checking for missing files!):
 * - I01-1: Real v4-only collision branch during 071->072->073 migration (two distinct v3 keys
 *          colliding under v4 target normalization), collision audit, quarantine, rerun safety.
 * - I01-2: Canonical codec Unicode code-point parity (raw supplementary emoji vs UTF-8 %F0%9F%9A%80),
 *          strict UTF-8/percent/NUL fail-closed rejection (no %FF/%FE collapse), required inputs.
 * - I01-3: Memory quarantine parity for B08.1 query-stripped URL rows under sender/digest/case drift.
 * - I01-4: Strict fail-closed execution_schema_guard (missing table 42P01 or missing singleton row
 *          MUST fail closed, never ok=true in production or tests).
 * - I02-1: Tightened mode provenance (no blind trust of 071-inferred simulated/empty external_id or
 *          URL-only real rows), explicit execution_mode on simulated aliases/counters/reservations,
 *          provider adapter runtime block when PROVIDER_API_VERIFICATION_AVAILABLE=false, and
 *          mandatory append-only evidence table (missing table fails closed + TRUNCATE blocked).
 * - I03-1: Exact per-attempt binding on safe re-attempt after failed_no_side_effect (sender/digest
 *          drift updates current attempt & incident while preserving immutable Attempt 1 history) +
 *          zero orphaned quota reservation when grant expires during quota lock wait.
 * - I04-1: Stage fence order — Emergency Stop OR stale lease sweep DURING second reverifyBeforeSend
 *          callback MUST block dispatch with 0 mock adapter calls.
 * - I04-2: Atomic refund ordering — waiting on reservation lock across lease expiry MUST transition
 *          to unknown_result + open incident AND RETAIN quota (0 premature refund!).
 * - I05-1: Dynamic quota admission when NEW limit is introduced mid-flight (undefined -> 1 at used=1
 *          blocks with 0 calls; undefined -> 2 at used=1 atomically reserves +1) + VN midnight
 *          window rollover pre-send block (0 uncounted sends on Day D+1).
 *
 * Layer: PGlite WASM SQL + Memory + Simulated Lock-Wait PG Client + Mock Transports (0 real outbound).
 * Real PG16 TCP multi-OS-process & Docker/Playwright gates are tracked separately under I06/H08.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import { config } from '../src/config.js';
import * as pgClient from '../src/db/pgClient.js';
import * as emergencyService from '../src/emergency/emergencyService.js';
import {
  approvalSnapshotStore,
  buildExecutionSnapshot,
  computeExecutionSnapshotDigest,
  type StoredApprovalRecord,
} from '../src/policy/approvalBinding.js';
import {
  acquireExecutionSlot,
  assertRollbackKillSwitchInactiveWithClient,
  buildCanonicalOccurrenceKey,
  completeExecutionSlot,
  getExecutionIdempotencyRecord,
  getQuotaCounterSnapshot,
  listExecutionAttemptHistory,
  memoryExecutionControlStore,
  normalizeTargetIdForKey,
  recheckLiveQuotaLimits,
  runControlledExternalExecution,
  verifyExecutionSchemaReadiness,
  vnDayWindowKey,
} from '../src/execution/idempotencyEngine.js';
import {
  authorizeIncidentRetry,
  getIncidentDetail,
  PROVIDER_API_VERIFICATION_AVAILABLE,
  reconcileIncident,
  reconcileIncidentWithProviderAdapter,
} from '../src/execution/incidentService.js';
import { clearInMemoryBrowserLeasesForTest } from '../src/social/browserJobs.js';
import { resumeFacebookWorker } from '../src/social/facebookPublisher.js';

const MIGRATION_067_PATH = path.resolve(__dirname, '../db/067_approval_execution_snapshots.sql');
const MIGRATION_068_PATH = path.resolve(__dirname, '../db/068_idempotency_quota_incidents.sql');
const MIGRATION_069_PATH = path.resolve(__dirname, '../db/069_step08_1_hardening.sql');
const MIGRATION_070_PATH = path.resolve(__dirname, '../db/070_step08_2_hardening.sql');
const MIGRATION_071_PATH = path.resolve(__dirname, '../db/071_step08_3_hardening.sql');
const MIGRATION_072_PATH = path.resolve(__dirname, '../db/072_step08_4_hardening.sql');
const MIGRATION_073_PATH = path.resolve(__dirname, '../db/073_step08_5_hardening.sql');
const MIGRATION_074_PATH = path.resolve(__dirname, '../db/074_step08_6_hardening.sql');
const MIGRATION_075_PATH = path.resolve(__dirname, '../db/075_step08_7_hardening.sql');

async function createPgliteHarness(
  pgDir: string,
  opts?: { stopAfterMigration?: '069' | '070' | '071' | '072' | '073' },
) {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite(pgDir);

  await pg.exec(`
    CREATE TABLE IF NOT EXISTS public.company_settings (
      company_id UUID PRIMARY KEY,
      email_global_paused BOOLEAN NOT NULL DEFAULT FALSE,
      email_tracking_base_url TEXT NOT NULL DEFAULT '',
      zalo_global_paused BOOLEAN NOT NULL DEFAULT FALSE,
      emergency_stop BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS public.approvals (
      id UUID PRIMARY KEY,
      company_id UUID NOT NULL,
      project_id UUID,
      task_id UUID,
      title TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL DEFAULT '',
      plan_version INT NOT NULL DEFAULT 1,
      level TEXT NOT NULL DEFAULT 'red',
      status TEXT NOT NULL DEFAULT 'pending',
      director_note TEXT NOT NULL DEFAULT '',
      decided_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS public.tasks (
      id UUID PRIMARY KEY,
      company_id UUID NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      output_mode TEXT NOT NULL DEFAULT 'draft_only'
    );
    CREATE TABLE IF NOT EXISTS public.social_posts (
      id UUID PRIMARY KEY,
      company_id UUID NOT NULL,
      code TEXT NOT NULL DEFAULT 'MXH-001',
      platform TEXT NOT NULL,
      account_id UUID,
      target_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
      content_type TEXT NOT NULL DEFAULT 'post',
      title TEXT NOT NULL DEFAULT '',
      caption TEXT NOT NULL DEFAULT '',
      hashtags JSONB NOT NULL DEFAULT '[]'::jsonb,
      media_urls JSONB NOT NULL DEFAULT '[]'::jsonb,
      privacy TEXT NOT NULL DEFAULT 'public',
      scheduled_at TIMESTAMPTZ,
      published_at TIMESTAMPTZ,
      published_url TEXT NOT NULL DEFAULT '',
      permalink_url TEXT NOT NULL DEFAULT '',
      visibility_verified BOOLEAN NOT NULL DEFAULT FALSE,
      external_id TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft',
      content_version INT NOT NULL DEFAULT 1,
      approval_id UUID,
      source_task_id UUID,
      attempt_count INT NOT NULL DEFAULT 0,
      error_msg TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS public.social_browser_jobs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id UUID NOT NULL,
      post_id UUID NOT NULL,
      account_id UUID,
      target_id TEXT,
      target_name TEXT NOT NULL DEFAULT '',
      target_url TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'queued',
      attempts INT NOT NULL DEFAULT 0,
      claimed_by TEXT NOT NULL DEFAULT '',
      claimed_digest TEXT NOT NULL DEFAULT '',
      authorized_digest TEXT NOT NULL DEFAULT '',
      approval_id UUID,
      lease_state TEXT NOT NULL DEFAULT '',
      lease_expires_at TIMESTAMPTZ,
      authorized_at TIMESTAMPTZ,
      result_url TEXT NOT NULL DEFAULT '',
      screenshot_url TEXT NOT NULL DEFAULT '',
      error_msg TEXT NOT NULL DEFAULT '',
      started_at TIMESTAMPTZ,
      finished_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pg.exec(fs.readFileSync(MIGRATION_067_PATH, 'utf8'));
  await pg.exec(fs.readFileSync(MIGRATION_068_PATH, 'utf8'));
  await pg.exec(fs.readFileSync(MIGRATION_069_PATH, 'utf8'));
  if (opts?.stopAfterMigration !== '069') {
    await pg.exec(fs.readFileSync(MIGRATION_070_PATH, 'utf8'));
    if (opts?.stopAfterMigration !== '070') {
      await pg.exec(fs.readFileSync(MIGRATION_071_PATH, 'utf8'));
      if (opts?.stopAfterMigration !== '071') {
        await pg.exec(fs.readFileSync(MIGRATION_072_PATH, 'utf8'));
        if (opts?.stopAfterMigration !== '072' && fs.existsSync(MIGRATION_073_PATH)) {
          await pg.exec(fs.readFileSync(MIGRATION_073_PATH, 'utf8'));
          if (opts?.stopAfterMigration !== '073' && fs.existsSync(MIGRATION_074_PATH)) {
            await pg.exec(fs.readFileSync(MIGRATION_074_PATH, 'utf8'));
            if (fs.existsSync(MIGRATION_075_PATH)) {
              await pg.exec(fs.readFileSync(MIGRATION_075_PATH, 'utf8'));
            }
          }
        }
      }
    }
  }
  await pg.query(
    `INSERT INTO public.company_settings (company_id, email_global_paused, zalo_global_paused, emergency_stop)
     VALUES ($1, FALSE, FALSE, FALSE) ON CONFLICT (company_id) DO NOTHING`,
    [config.defaultCompanyId],
  );

  const execQuery = async (sql: string, params?: unknown[]) => {
    const res = await pg.query(sql, params as unknown[] | undefined);
    return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
  };
  const pool = {
    query: (sql: string, params?: unknown[]) => execQuery(sql, params),
    connect: async () =>
      ({
        query: (sql: string, params?: unknown[]) => execQuery(sql, params),
        release: () => undefined,
      }) as unknown as PoolClient,
  };
  return { pg, pool };
}

describe('Step 08.5/48 Final Bounded Safety Closure Suite (I01–I05)', () => {
  let tmpDir: string;
  let activePg: { close: () => Promise<void> } | null = null;
  let savedDatabaseUrl: string;
  let savedSocgoEnv: string | undefined;
  let savedDryRun: string | undefined;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socgo-b085-'));
    savedDatabaseUrl = config.databaseUrl;
    savedSocgoEnv = process.env.SOCGO_ENV;
    savedDryRun = process.env.DRY_RUN;
    process.env.SOCGO_ENV = 'production';
    process.env.DRY_RUN = 'false';
    memoryExecutionControlStore.clear();
    approvalSnapshotStore.clear();
    clearInMemoryBrowserLeasesForTest();
    resumeFacebookWorker();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    (config as { databaseUrl: string }).databaseUrl = savedDatabaseUrl;
    if (savedSocgoEnv === undefined) delete process.env.SOCGO_ENV;
    else process.env.SOCGO_ENV = savedSocgoEnv;
    if (savedDryRun === undefined) delete process.env.DRY_RUN;
    else process.env.DRY_RUN = savedDryRun;
    if (activePg) {
      await activePg.close().catch(() => undefined);
      activePg = null;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // ===========================================================================
  // I01-1: Real v4-only collision branch (071 -> 072 -> 073) without schema crash!
  // ===========================================================================
  it('I01-1: Two distinct clean v3 rows collapsing to the SAME v4 key migrate cleanly across 071->072->073 (collision logged, loser quarantined, rerun safe, pinned loser blocked)', async () => {
    const { pg, pool } = await createPgliteHarness(path.join(tmpDir, 'pg-i01-1'), {
      stopAfterMigration: '071',
    });
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    const companyId = config.defaultCompanyId;
    const loserId = crypto.randomUUID();
    const winnerId = crypto.randomUUID();
    const runKey = 'browser:v4-only-collision';
    // Under 071 (v3 SQL), these TWO verified-real rows have DIFFERENT canonical_occurrence_key because
    // 071 kept fbclid/utm/order/#frag. Under 072 (v4 SQL), BOTH normalize to
    // `https://www.facebook.com/groups/777?a=1&z=2` -> triggers real v4-only collision INSERT branch!
    const urlA = 'https://m.facebook.com/groups/777/?fbclid=AAA&z=2&a=1#top';
    const urlB = 'https://www.facebook.com/groups/777?a=1&z=2&utm_source=ig';
    await pg.query(
      `INSERT INTO public.execution_idempotency_records
        (id, company_id, idempotency_key, action, channel, sender_account_id, target_id,
         approval_digest, business_run_key, logical_occurrence_key, canonical_occurrence_key,
         schema_compat_version, status, execution_mode, external_id, worker_id, attempt_no)
       VALUES
        ($1,$3,'idem_i01_loser','facebook.browser_post','browser','acc-1',$4,'d1',$6,$6,$7,3,'unknown_result','real','fb_real_pending_777','w1',1),
        ($2,$3,'idem_i01_winner','facebook.browser_post','browser','acc-2',$5,'d2',$6,$6,$8,3,'succeeded','real','fb_real_777','w2',1)`,
      [
        loserId,
        winnerId,
        companyId,
        urlA,
        urlB,
        runKey,
        `canon:v3:browser:facebook.browser_post:${runKey}:${urlA}`,
        `canon:v3:browser:facebook.browser_post:${runKey}:${urlB}`,
      ],
    );

    // Apply 072 (MUST NOT crash with missing column on execution_migration_collisions!) + 073 + rerun
    await pg.exec(fs.readFileSync(MIGRATION_072_PATH, 'utf8'));
    if (fs.existsSync(MIGRATION_073_PATH)) {
      await pg.exec(fs.readFileSync(MIGRATION_073_PATH, 'utf8'));
      await pg.exec(fs.readFileSync(MIGRATION_073_PATH, 'utf8'));
    }

    const coll = await pg.query<{
      winning_record_id: string;
      colliding_record_id: string;
      colliding_idempotency_key: string;
      colliding_status: string;
      resolution_action: string;
    }>(
      `SELECT winning_record_id, colliding_record_id, colliding_idempotency_key, colliding_status, resolution_action
         FROM public.execution_migration_collisions WHERE company_id=$1`,
      [companyId],
    );
    expect(coll.rows.length).toBe(1);
    expect(coll.rows[0]?.winning_record_id).toBe(winnerId);
    expect(coll.rows[0]?.colliding_record_id).toBe(loserId);
    expect(coll.rows[0]?.colliding_idempotency_key).toBe('idem_i01_loser');
    expect(coll.rows[0]?.colliding_status).toBe('unknown_result');
    expect(coll.rows[0]?.resolution_action).toBe('quarantined_v4');

    // Pinned loser MUST be blocked fail-closed (0 quota, 0 dispatch)
    const pinLoser = await acquireExecutionSlot({
      companyId,
      action: 'facebook.browser_post',
      channel: 'browser',
      senderAccountId: 'acc-1',
      targetId: urlA,
      approvalDigest: 'd1',
      businessRunKey: runKey,
      workerId: 'w-pin',
      expectedIdempotencyId: loserId,
    });
    expect(pinLoser.acquired).toBe(false);
    if (!pinLoser.acquired) expect(pinLoser.reason_code).toMatch(/QUARANTINED/i);

    // Normal acquire hits SUCCEEDED winner (0 duplicate!)
    const norm = await acquireExecutionSlot({
      companyId,
      action: 'facebook.browser_post',
      channel: 'browser',
      senderAccountId: 'acc-3',
      targetId: urlA,
      approvalDigest: 'd3',
      businessRunKey: runKey,
      workerId: 'w-norm',
    });
    expect(norm.acquired).toBe(false);
    if (!norm.acquired) expect(norm.outcome).toBe('DUPLICATE_SUCCEEDED');
  });

  // ===========================================================================
  // I01-2: Unicode supplementary code-point parity + strict UTF-8 / malformed percent / NUL rejection
  // ===========================================================================
  it('I01-2: Canonical codec handles raw vs UTF-8 percent-encoded supplementary Unicode (🚀) identically in TS & SQL and rejects malformed %FF/%FE/%00/NUL/empty inputs fail-closed', async () => {
    const { pg } = await createPgliteHarness(path.join(tmpDir, 'pg-i01-2'));
    activePg = pg;
    const companyId = config.defaultCompanyId;

    // 1) Raw supplementary emoji U+1F680 (🚀) vs UTF-8 %F0%9F%9A%80 MUST produce the EXACT same key in TS AND SQL!
    const rawEmojiUrl = 'https://www.facebook.com/permalink.php?id=103234&q=🚀';
    const encEmojiUrl = 'https://www.facebook.com/permalink.php?id=103234&q=%F0%9F%9A%80';
    const tsRaw = buildCanonicalOccurrenceKey({
      companyId,
      channel: 'facebook',
      action: 'facebook.publish_page',
      senderAccountId: 'p1',
      targetId: rawEmojiUrl,
      businessRunKey: 'run:emoji:1',
    });
    const tsEnc = buildCanonicalOccurrenceKey({
      companyId,
      channel: 'facebook',
      action: 'facebook.publish_page',
      senderAccountId: 'p1',
      targetId: encEmojiUrl,
      businessRunKey: 'run:emoji:1',
    });
    expect(tsRaw).toBe(tsEnc);
    expect(normalizeTargetIdForKey('facebook', rawEmojiUrl, 'facebook.publish_page')).toContain('%F0%9F%9A%80');
    expect(tsRaw).toContain('%25F0%259F%259A%2580');

    const sqlRaw = await pg.query<{ k: string }>(
      `SELECT public.socgo_compute_canonical_occurrence_key_v4('facebook','facebook.publish_page','run:emoji:1',$1) AS k`,
      [rawEmojiUrl],
    );
    const sqlEnc = await pg.query<{ k: string }>(
      `SELECT public.socgo_compute_canonical_occurrence_key_v4('facebook','facebook.publish_page','run:emoji:1',$1) AS k`,
      [encEmojiUrl],
    );
    expect(sqlRaw.rows[0]?.k).toBe(tsRaw);
    expect(sqlEnc.rows[0]?.k).toBe(tsEnc);

    // 2) Malformed UTF-8 bytes %FF & %FE MUST NOT collapse to the same key — BOTH TS & SQL MUST reject fail-closed!
    const badFF = 'https://www.facebook.com/permalink.php?id=1&q=%FF';
    const badFE = 'https://www.facebook.com/permalink.php?id=1&q=%FE';
    const badNul = 'https://www.facebook.com/permalink.php?id=1&q=%00';
    const badTrunc = 'https://www.facebook.com/permalink.php?id=1&q=%2';

    for (const badUrl of [badFF, badFE, badNul, badTrunc]) {
      expect(() =>
        buildCanonicalOccurrenceKey({
          companyId,
          channel: 'facebook',
          action: 'facebook.publish_page',
          senderAccountId: 'p1',
          targetId: badUrl,
          businessRunKey: 'run:bad:1',
        }),
      ).toThrow(/INVALID_EXECUTION_IDENTITY|không hợp lệ/i);

      await expect(
        pg.query(
          `SELECT public.socgo_compute_canonical_occurrence_key_v4('facebook','facebook.publish_page','run:bad:1',$1)`,
          [badUrl],
        ),
      ).rejects.toThrow(/INVALID_EXECUTION_IDENTITY/i);
    }

    // 3) Empty businessRunKey or empty targetId MUST reject fail-closed!
    expect(() =>
      buildCanonicalOccurrenceKey({
        companyId,
        channel: 'facebook',
        action: 'facebook.publish_page',
        senderAccountId: 'p1',
        targetId: '103234',
        businessRunKey: '   ',
      }),
    ).toThrow(/INVALID_EXECUTION_IDENTITY/i);
    expect(() =>
      buildCanonicalOccurrenceKey({
        companyId,
        channel: 'facebook',
        action: 'facebook.publish_page',
        senderAccountId: 'p1',
        targetId: '  ',
        businessRunKey: 'run:ok',
      }),
    ).toThrow(/INVALID_EXECUTION_IDENTITY/i);
  });

  // ===========================================================================
  // I01-3: Memory quarantine parity for B08.1 query-stripped URL under sender/digest/case drift
  // ===========================================================================
  it('I01-3: Memory path blocks B08.1 query-stripped quarantined URL row even when sender/digest/casing drift (100% parity with PG)', async () => {
    (config as { databaseUrl: string }).databaseUrl = '';
    process.env.SOCGO_ENV = 'sandbox';
    const companyId = config.defaultCompanyId;
    const runKey = 'social_post:yt:mem-b081-url-loss';

    memoryExecutionControlStore.records.set(memoryExecutionControlStore.recordKey(companyId, 'idem_mem_b081_loss'), {
      id: crypto.randomUUID(),
      company_id: companyId,
      idempotency_key: 'idem_mem_b081_loss',
      action: 'youtube.upload_video',
      channel: 'youtube',
      sender_account_id: 'yt-old',
      target_id: 'https://youtube.com/watch',
      task_id: null,
      approval_id: null,
      approval_digest: 'snap_old',
      entity_type: 'social_post',
      entity_id: 'yt-1',
      business_run_key: runKey,
      logical_occurrence_key: runKey,
      canonical_occurrence_key: buildCanonicalOccurrenceKey({
        companyId,
        action: 'youtube.upload_video',
        channel: 'youtube',
        senderAccountId: 'yt-old',
        targetId: 'https://youtube.com/watch',
        businessRunKey: runKey,
      }),
      legacy_quarantine_reason: 'AMBIGUOUS_LEGACY_TARGET_QUARANTINED',
      schema_compat_version: 5,
      status: 'succeeded',
      execution_mode: 'real',
      execution_token: '',
      execution_token_hash: '',
      execution_generation: 1,
      is_cancelled: false,
      worker_id: 'w-old',
      attempt_no: 1,
      quota_charged: false,
      quota_window_key: '',
      quota_cost_vnd: 0,
      external_id: 'yt_real_1',
      result_url: '',
      result_payload: {},
      evidence_json: {},
      retry_context_json: {},
      error_code: '',
      error_message: '',
      started_at: new Date().toISOString(),
      finished_at: new Date().toISOString(),
      lease_expires_at: null,
      reconciled_status: '',
      reconciled_by_id: '',
      reconciled_by_name: '',
      reconciled_at: null,
      reconciled_note: '',
      retry_authorized_by_id: '',
      retry_authorized_by_name: '',
      retry_authorized_at: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    const res = await acquireExecutionSlot({
      companyId,
      action: 'YOUTUBE.UPLOAD_VIDEO',
      channel: 'youtube',
      senderAccountId: 'yt-new',
      targetId: 'https://youtube.com/watch?v=VIDEO_A',
      approvalDigest: 'snap_new',
      businessRunKey: runKey.toUpperCase(),
      workerId: 'w-new',
      executionModeOverride: 'real',
    });
    expect(res.acquired).toBe(false);
    if (!res.acquired) {
      expect(res.outcome).toBe('RECONCILIATION_REQUIRED');
      expect(res.reason_code).toMatch(/QUARANTINED/i);
    }
  });

  // ===========================================================================
  // I01-4: Strict fail-closed execution_schema_guard (missing table OR missing singleton row!)
  // ===========================================================================
  it('I01-4: assertRollbackKillSwitchInactiveWithClient FAILS CLOSED when execution_schema_guard table is missing (42P01) OR singleton row is absent', async () => {
    // 1) Missing singleton row (0 rows returned) -> MUST fail closed!
    const emptyGuardClient = {
      query: async () => ({ rows: [], rowCount: 0 }),
    } as unknown as Pick<PoolClient, 'query'>;
    const resEmpty = await assertRollbackKillSwitchInactiveWithClient(emptyGuardClient);
    expect(resEmpty.ok).toBe(false);
    if (!resEmpty.ok) expect(resEmpty.reason_code).toBe('EXECUTION_SCHEMA_GUARD_MISSING');

    // 2) Missing table SQLSTATE 42P01 -> MUST fail closed (NO fail-open bypass!)
    const missingTableClient = {
      query: async () => {
        const err = Object.assign(new Error('relation "public.execution_schema_guard" does not exist'), { code: '42P01' });
        throw err;
      },
    } as unknown as Pick<PoolClient, 'query'>;
    const resMissing = await assertRollbackKillSwitchInactiveWithClient(missingTableClient);
    expect(resMissing.ok).toBe(false);
    if (!resMissing.ok) expect(resMissing.reason_code).toBe('EXECUTION_SCHEMA_GUARD_MISSING');

    // 3) Startup preflight verifyExecutionSchemaReadiness(): PASS on valid 073 schema, FAIL CLOSED when guard row deleted or version incompatible!
    const { pg, pool } = await createPgliteHarness(path.join(tmpDir, 'pg-i01-4-preflight'));
    activePg = pg;
    const ready = await verifyExecutionSchemaReadiness(pool as unknown as Pick<PoolClient, 'query'>);
    expect(ready.ok).toBe(true);
    expect(ready.minCompatibleEngineVersion).toBe(7);

    await pg.query(`DELETE FROM public.execution_schema_guard WHERE singleton_id = 1`);
    await expect(verifyExecutionSchemaReadiness(pool as unknown as Pick<PoolClient, 'query'>)).rejects.toMatchObject({
      code: 'EXECUTION_SCHEMA_GUARD_MISSING',
    });

    await pg.query(
      `INSERT INTO public.execution_schema_guard (singleton_id, min_compatible_engine_version, rollback_kill_switch, reason)
       VALUES (1, 99, FALSE, 'future schema')`,
    );
    await expect(verifyExecutionSchemaReadiness(pool as unknown as Pick<PoolClient, 'query'>)).rejects.toMatchObject({
      code: 'EXECUTION_SCHEMA_INCOMPATIBLE_ROLLBACK',
    });
  });

  // ===========================================================================
  // I02-1: Tight mode provenance + explicit execution_mode on sim rows + strict evidence table & adapter capability
  // ===========================================================================
  it('I02-1: Simulated writes stamp explicit execution_mode="simulated" on aliases/counters/reservations; runtime adapter injection blocked; missing evidence table fails closed; TRUNCATE blocked', async () => {
    const { pg, pool } = await createPgliteHarness(path.join(tmpDir, 'pg-i02-1'));
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    const companyId = config.defaultCompanyId;
    const directorActor = { id: 'dir-i02', name: 'Director I02', role: 'director', companyId };

    // 1) Simulated acquire with quota -> aliases, counters & reservations MUST explicitly persist execution_mode='simulated'!
    const simSlot = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'page-sim-i02',
      targetId: '103234235617073',
      approvalDigest: 'snap_sim_i02',
      businessRunKey: 'social_post:fb:i02-sim-meta',
      workerId: 'w-sim',
      executionModeOverride: 'simulated',
      quota: { accountDailyLimit: 5 },
    });
    expect(simSlot.acquired).toBe(true);
    if (!simSlot.acquired) return;

    const aliasModes = await pg.query<{ execution_mode: string }>(
      `SELECT execution_mode FROM public.execution_idempotency_aliases WHERE primary_record_id=$1`,
      [simSlot.record.id],
    );
    expect(aliasModes.rows.length).toBeGreaterThan(0);
    expect(aliasModes.rows.every((r) => r.execution_mode === 'simulated')).toBe(true);

    const counterModes = await pg.query<{ execution_mode: string }>(
      `SELECT execution_mode FROM public.execution_quota_counters WHERE company_id=$1 AND scope_key LIKE 'sim::%'`,
      [companyId],
    );
    expect(counterModes.rows.length).toBeGreaterThan(0);
    expect(counterModes.rows.every((r) => r.execution_mode === 'simulated')).toBe(true);

    const resModes = await pg.query<{ execution_mode: string }>(
      `SELECT execution_mode FROM public.execution_quota_reservations WHERE idempotency_id=$1`,
      [simSlot.record.id],
    );
    expect(resModes.rows.length).toBeGreaterThan(0);
    expect(resModes.rows.every((r) => r.execution_mode === 'simulated')).toBe(true);

    // 2) reconcileIncidentWithProviderAdapter MUST block injected adapter when PROVIDER_API_VERIFICATION_AVAILABLE=false
    //    unless explicitly flagged as isolated test mock!
    expect(PROVIDER_API_VERIFICATION_AVAILABLE).toBe(false);
    const rSlot = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'page-real-i02',
      targetId: '103234235617073',
      approvalDigest: 'snap_real_i02',
      businessRunKey: 'social_post:fb:i02-real-ev',
      workerId: 'w-real',
    });
    expect(rSlot.acquired).toBe(true);
    if (!rSlot.acquired) return;
    const rComp = await completeExecutionSlot({
      companyId,
      idempotencyKey: rSlot.record.idempotency_key,
      executionToken: rSlot.executionToken,
      executionGeneration: rSlot.record.execution_generation,
      workerId: 'w-real',
      status: 'unknown_result',
      errorCode: 'NET_TIMEOUT',
    });

    await expect(
      reconcileIncidentWithProviderAdapter({
        companyId,
        incidentId: rComp.incidentId!,
        actor: directorActor,
        decision: 'confirmed_not_sent',
        note: 'Arbitrary adapter injection without explicit mock opt-in',
        adapter: {
          name: 'injected-arbitrary',
          channel: 'facebook',
          lookupExecution: async () => ({
            evidence_type: 'provider_api_404',
            provider_check_ref: 'ref-injected-01',
            checked_at: new Date(Date.now() + 2000).toISOString(),
            provider_status: 'not_found',
          }),
        },
      }),
    ).rejects.toMatchObject({ code: 'PROVIDER_VERIFICATION_NOT_AVAILABLE' });

    // 3) TRUNCATE on execution_reconciliation_evidences MUST be blocked by DB trigger!
    await expect(pg.query(`TRUNCATE TABLE public.execution_reconciliation_evidences`)).rejects.toThrow(
      /RECONCILIATION_EVIDENCE_IMMUTABLE/i,
    );

    // 4) Dropping execution_reconciliation_evidences -> reconcileIncident MUST FAIL CLOSED (NEVER silently skip!)
    await pg.query(`DROP TABLE public.execution_reconciliation_evidences`);
    await expect(
      reconcileIncident({
        companyId,
        incidentId: rComp.incidentId!,
        actor: directorActor,
        decision: 'confirmed_not_sent',
        note: 'Reconcile when evidence table missing',
        evidence: {
          evidence_type: 'provider_dashboard_check',
          provider_check_ref: 'meta-i02-missing-table',
          checked_at: new Date(Date.now() + 2000).toISOString(),
          provider_status: 'not_found',
        },
      }),
    ).rejects.toThrow(/execution_reconciliation_evidences|EXECUTION_SCHEMA_GUARD_MISSING|does not exist/i);
  });

  it('I02-2: Tightened mode provenance quarantines ambiguous pre-072 simulated(empty extId) and real(URL-only / failed_safe empty extId) rows to legacy_unknown across 071->072->073', async () => {
    const { pg, pool } = await createPgliteHarness(path.join(tmpDir, 'pg-i02-2'), {
      stopAfterMigration: '071',
    });
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    const companyId = config.defaultCompanyId;
    const ambSimId = crypto.randomUUID();
    const ambUrlRealId = crypto.randomUUID();
    const ambFailSafeId = crypto.randomUUID();
    await pg.query(
      `INSERT INTO public.execution_idempotency_records
        (id, company_id, idempotency_key, action, channel, sender_account_id, target_id,
         approval_digest, business_run_key, logical_occurrence_key, canonical_occurrence_key,
         schema_compat_version, status, execution_mode, external_id, result_url, result_payload, worker_id, attempt_no)
       VALUES
        ($1,$4,'idem_i02_amb_sim','facebook.publish_page','facebook','p1','103234','d1','run:amb:sim','run:amb:sim','canon:v3:facebook:facebook.publish_page:run:amb:sim:103234',3,'succeeded','simulated','','','{}'::jsonb,'w1',1),
        ($2,$4,'idem_i02_amb_url','facebook.publish_page','facebook','p1','103234','d2','run:amb:url','run:amb:url','canon:v3:facebook:facebook.publish_page:run:amb:url:103234',3,'succeeded','real','','https://example.test/post/1','{}'::jsonb,'w1',1),
        ($3,$4,'idem_i02_amb_fs','facebook.publish_page','facebook','p1','103234','d3','run:amb:fs','run:amb:fs','canon:v3:facebook:facebook.publish_page:run:amb:fs:103234',3,'failed_no_side_effect','real','','','{}'::jsonb,'w1',1)`,
      [ambSimId, ambUrlRealId, ambFailSafeId, companyId],
    );

    await pg.exec(fs.readFileSync(MIGRATION_072_PATH, 'utf8'));
    await pg.exec(fs.readFileSync(MIGRATION_073_PATH, 'utf8'));

    const res = await pg.query<{ id: string; execution_mode: string; legacy_quarantine_reason: string }>(
      `SELECT id, execution_mode, legacy_quarantine_reason FROM public.execution_idempotency_records WHERE id = ANY($1::uuid[])`,
      [[ambSimId, ambUrlRealId, ambFailSafeId]],
    );
    expect(res.rows.length).toBe(3);
    for (const row of res.rows) {
      expect(row.execution_mode).toBe('legacy_unknown');
      expect(row.legacy_quarantine_reason).toMatch(/LEGACY_MODE_AMBIGUOUS_QUARANTINED/);
    }

    // Real execution against ANY of these ambiguous rows MUST be quarantined (0 duplicate dispatch!)
    const acq = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'p1',
      targetId: '103234',
      approvalDigest: 'd1',
      businessRunKey: 'run:amb:sim',
      workerId: 'w-real',
    });
    expect(acq.acquired).toBe(false);
    if (!acq.acquired) expect(acq.reason_code).toBe('LEGACY_MODE_AMBIGUOUS_QUARANTINED');
  });

  // ===========================================================================
  // I03-1: Exact per-attempt binding on safe re-attempt + zero orphaned quota on post-reserve CAS fail
  // ===========================================================================
  it('I03-1: Safe re-attempt with changed sender/digest updates ledger & incident accurately while preserving Attempt 1 history; grant expiry during quota lock wait commits ZERO orphaned reservations', async () => {
    const { pg, pool } = await createPgliteHarness(path.join(tmpDir, 'pg-i03-1'));
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    const companyId = config.defaultCompanyId;
    const runKey = 'social_post:fb:i03-safe-rebind';

    // Part A (PG): Attempt 1 (acc-1, dig-1) -> failed_no_side_effect; Attempt 2 (acc-2, dig-2) -> unknown_result!
    const a1 = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-1',
      targetId: '103234235617073',
      approvalDigest: 'dig-1',
      businessRunKey: runKey,
      workerId: 'w-1',
      quota: { accountDailyLimit: 5 },
    });
    expect(a1.acquired).toBe(true);
    if (!a1.acquired) return;
    await completeExecutionSlot({
      companyId,
      idempotencyKey: a1.record.idempotency_key,
      executionToken: a1.executionToken,
      executionGeneration: a1.record.execution_generation,
      workerId: 'w-1',
      status: 'failed_no_side_effect',
      errorCode: 'PRE_SEND_ERR',
    });

    const a2 = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-2',
      targetId: '103234235617073',
      approvalDigest: 'dig-2',
      businessRunKey: runKey,
      workerId: 'w-2',
      quota: { accountDailyLimit: 5 },
    });
    expect(a2.acquired).toBe(true);
    if (!a2.acquired) return;
    expect(a2.record.sender_account_id).toBe('acc-2');
    expect(a2.record.approval_digest).toBe('dig-2');

    const comp2 = await completeExecutionSlot({
      companyId,
      idempotencyKey: a2.record.idempotency_key,
      executionToken: a2.executionToken,
      executionGeneration: a2.record.execution_generation,
      workerId: 'w-2',
      status: 'unknown_result',
      errorCode: 'NET_TIMEOUT',
    });
    const inc2 = await getIncidentDetail(companyId, comp2.incidentId!);
    expect(inc2.incident.sender_account_id).toBe('acc-2');
    expect(inc2.incident.source_approval_digest).toBe('dig-2');

    // Immutable attempt history MUST preserve BOTH Attempt 1 (acc-1/dig-1) AND Attempt 2 (acc-2/dig-2)!
    const hist = await listExecutionAttemptHistory(companyId, a2.record.id);
    expect(hist.length).toBe(2);
    expect(hist[0]?.attempt_no).toBe(1);
    expect(hist[0]?.sender_account_id).toBe('acc-1');
    expect(hist[0]?.approval_digest).toBe('dig-1');
    expect(hist[0]?.status).toBe('failed_no_side_effect');
    expect(hist[1]?.attempt_no).toBe(2);
    expect(hist[1]?.sender_account_id).toBe('acc-2');
    expect(hist[1]?.approval_digest).toBe('dig-2');
    expect(hist[1]?.status).toBe('unknown_result');

    // Part B: Grant expires DURING quota lock wait -> CAS returns 0 rows -> MUST roll back quota (0 orphaned reservation!)
    const directorActor = { id: 'dir-i03', name: 'Director I03', role: 'director', companyId };
    const apprId = crypto.randomUUID();
    const snap = buildExecutionSnapshot({
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-2',
      targetIds: ['103234235617073'],
      contentText: 'ok i03',
    });
    const apprRec: StoredApprovalRecord = {
      approval_id: apprId,
      company_id: companyId,
      status: 'approved',
      entity_type: 'social_post',
      entity_id: 'post-i03',
      snapshot_version: 1,
      snapshot: snap,
      digest: computeExecutionSnapshotDigest(snap),
      approved_by: 'dir-i03',
      approved_at: new Date().toISOString(),
    };
    const rSlot = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-i03-leak',
      targetId: '103234235617073',
      approvalId: apprId,
      approvalDigest: apprRec.digest,
      entityType: 'social_post',
      entityId: 'post-i03',
      businessRunKey: 'social_post:fb:i03-tx-leak',
      workerId: 'w-leak-1',
    });
    expect(rSlot.acquired).toBe(true);
    if (!rSlot.acquired) return;
    const rComp = await completeExecutionSlot({
      companyId,
      idempotencyKey: rSlot.record.idempotency_key,
      executionToken: rSlot.executionToken,
      executionGeneration: rSlot.record.execution_generation,
      workerId: 'w-leak-1',
      status: 'unknown_result',
      errorCode: 'NET_TIMEOUT',
    });
    await reconcileIncident({
      companyId,
      incidentId: rComp.incidentId!,
      actor: directorActor,
      decision: 'confirmed_not_sent',
      note: 'Absent',
      evidence: {
        evidence_type: 'provider_dashboard_check',
        provider_check_ref: 'meta-i03-leak',
        checked_at: new Date(Date.now() + 2000).toISOString(),
        provider_status: 'not_found',
      },
    });
    const auth = await authorizeIncidentRetry({
      companyId,
      incidentId: rComp.incidentId!,
      actor: directorActor,
      approvedRecordOverride: apprRec,
      currentSnapshotOverride: snap,
    });

    // Simulate grant expiring AFTER reserveQuotaInPgTx succeeds and RIGHT BEFORE grant consume CAS!
    const leakPool = {
      query: (sql: string, params?: unknown[]) => pool.query(sql, params),
      connect: async () => {
        const realClient = await pool.connect();
        return {
          query: async (sql: string, params?: unknown[]) => {
            if (/UPDATE\s+public\.execution_retry_grants[\s\S]*SET\s+status='consumed'/i.test(sql)) {
              // Simulate grant expired right during quota lock wait -> CAS returns 0 rows!
              return { rows: [], rowCount: 0 };
            }
            return realClient.query(sql, params);
          },
          release: () => realClient.release(),
        } as unknown as PoolClient;
      },
    };
    vi.spyOn(pgClient, 'getPool').mockReturnValue(leakPool as unknown as ReturnType<typeof pgClient.getPool>);

    const retryLeak = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-i03-leak',
      targetId: '103234235617073',
      approvalId: apprId,
      approvalDigest: apprRec.digest,
      businessRunKey: 'social_post:fb:i03-tx-leak',
      workerId: 'w-leak-2',
      retryGrantId: auth.retry_grant_id,
      quota: { accountDailyLimit: 5 },
    });
    expect(retryLeak.acquired).toBe(false);

    // Restore real pool and assert ZERO orphaned quota counters & ZERO orphaned reservations!
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);
    const qAfterLeak = await getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: 'facebook:acc-i03-leak',
    });
    expect(qAfterLeak.used_count).toBe(0);
    const orphanRes = await pg.query<{ id: string }>(
      `SELECT id FROM public.execution_quota_reservations WHERE idempotency_id=$1 AND attempt_no=2`,
      [rSlot.record.id],
    );
    expect(orphanRes.rows.length).toBe(0);
  });

  // ===========================================================================
  // I04-1: Stage fence order — Emergency Stop OR lease sweep DURING second reverifyBeforeSend -> 0 calls!
  // ===========================================================================
  it('I04-1: Emergency Stop toggled OR stale lease swept DURING the second stage reverifyBeforeSend callback blocks dispatch with 0 mock calls', async () => {
    (config as { databaseUrl: string }).databaseUrl = '';
    process.env.SOCGO_ENV = 'sandbox';
    const companyId = config.defaultCompanyId;

    // Case A: Emergency Stop toggled during 2nd reverifyBeforeSend -> MUST block with 0 mock calls & failed_no_side_effect!
    let emergencyState: 'inactive' | 'active' = 'inactive';
    vi.spyOn(emergencyService, 'readEmergencyStopState').mockImplementation(async () => ({ state: emergencyState }));
    let revCountA = 0;
    const mockDispatchA = vi.fn().mockResolvedValue({ id: 'should_not_send_a' });
    let keyA = '';
    await expect(
      runControlledExternalExecution({
        companyId,
        action: 'youtube.upload_video',
        channel: 'youtube',
        senderAccountId: 'yt-i04-a',
        targetId: 'ch-a',
        approvalDigest: 'dig-i04-a',
        businessRunKey: 'social_post:yt:i04-stage2-stop',
        workerId: 'w-i04-a',
        executionModeOverride: 'real',
        reverifyBeforeSend: async (rec) => {
          keyA = rec?.idempotency_key || keyA;
          revCountA += 1;
          if (revCountA === 2) {
            // Emergency Stop turns ON while awaiting second reverify!
            emergencyState = 'active';
          }
          return { ok: true };
        },
        fromCachedResult: () => ({ id: 'cached' }),
        toSuccessMeta: (r) => ({ externalId: r.id, payload: r }),
        execute: async ({ verifyDispatchFence }) => {
          await verifyDispatchFence();
          return mockDispatchA();
        },
      }),
    ).rejects.toThrow(/EMERGENCY_STOP_ACTIVE|Dừng khẩn cấp/i);
    expect(mockDispatchA).toHaveBeenCalledTimes(0);
    const recA = await getExecutionIdempotencyRecord(companyId, keyA);
    expect(recA?.status).toBe('failed_no_side_effect');

    // Case B: Lease recovered/swept during 2nd reverifyBeforeSend -> MUST block with 0 mock calls & unknown_result!
    emergencyState = 'inactive';
    let revCountB = 0;
    const mockDispatchB = vi.fn().mockResolvedValue({ id: 'should_not_send_b' });
    let keyB = '';
    await expect(
      runControlledExternalExecution({
        companyId,
        action: 'youtube.upload_video',
        channel: 'youtube',
        senderAccountId: 'yt-i04-b',
        targetId: 'ch-b',
        approvalDigest: 'dig-i04-b',
        businessRunKey: 'social_post:yt:i04-stage2-sweep',
        workerId: 'w-i04-b',
        executionModeOverride: 'real',
        reverifyBeforeSend: async (rec) => {
          keyB = rec?.idempotency_key || keyB;
          revCountB += 1;
          if (revCountB === 2 && rec) {
            // Sweeper expires & transitions ledger to unknown_result DURING 2nd reverify!
            const live = memoryExecutionControlStore.records.get(
              memoryExecutionControlStore.recordKey(companyId, rec.idempotency_key),
            );
            if (live) live.status = 'unknown_result';
          }
          return { ok: true };
        },
        fromCachedResult: () => ({ id: 'cached' }),
        toSuccessMeta: (r) => ({ externalId: r.id, payload: r }),
        execute: async ({ verifyDispatchFence }) => {
          await verifyDispatchFence();
          return mockDispatchB();
        },
      }),
    ).rejects.toThrow(/EXECUTION_LEASE_INVALID_OR_EXPIRED|Lease/i);
    expect(mockDispatchB).toHaveBeenCalledTimes(0);
    const recB = await getExecutionIdempotencyRecord(companyId, keyB);
    expect(recB?.status).toBe('unknown_result');
  });

  // ===========================================================================
  // I04-2: Atomic refund ordering — lock wait on reservation crossing lease expiry MUST NOT refund!
  // ===========================================================================
  it('I04-2: completeExecutionSlot(failed_no_side_effect) waiting on reservation lock across lease expiry transitions to unknown_result + incident AND RETAINS quota (0 refund)', async () => {
    const { pg, pool } = await createPgliteHarness(path.join(tmpDir, 'pg-i04-2'));
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);

    const companyId = config.defaultCompanyId;
    const slot = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-i04-refund',
      targetId: '103234235617073',
      approvalDigest: 'dig-i04-ref',
      businessRunKey: 'social_post:fb:i04-refund-cas',
      workerId: 'w-ref',
      leaseTtlMs: 5_000,
      quota: { accountDailyLimit: 5 },
    });
    expect(slot.acquired).toBe(true);
    if (!slot.acquired) return;

    // Simulate lock-wait on execution_quota_reservations crossing lease_expires_at!
    const refRacePool = {
      query: (sql: string, params?: unknown[]) => pool.query(sql, params),
      connect: async () => {
        const realClient = await pool.connect();
        return {
          query: async (sql: string, params?: unknown[]) => {
            if (/FROM\s+public\.execution_quota_reservations[\s\S]*FOR\s+UPDATE/i.test(sql)) {
              const out = await realClient.query(sql, params);
              // While holding/waiting on reservation lock, lease expires past clock_timestamp()!
              await realClient.query(
                `UPDATE public.execution_idempotency_records SET lease_expires_at = clock_timestamp() - INTERVAL '5 seconds' WHERE id=$1`,
                [slot.record.id],
              );
              return out;
            }
            return realClient.query(sql, params);
          },
          release: () => realClient.release(),
        } as unknown as PoolClient;
      },
    };
    vi.spyOn(pgClient, 'getPool').mockReturnValue(refRacePool as unknown as ReturnType<typeof pgClient.getPool>);

    const comp = await completeExecutionSlot({
      companyId,
      idempotencyKey: slot.record.idempotency_key,
      executionToken: slot.executionToken,
      executionGeneration: slot.record.execution_generation,
      workerId: 'w-ref',
      status: 'failed_no_side_effect',
      errorCode: 'PRE_SEND_ABORT',
    });

    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);
    expect(comp.applied).toBe(false);
    expect(comp.incidentId).toBeTruthy();
    const recAfter = await getExecutionIdempotencyRecord(companyId, slot.record.idempotency_key);
    expect(recAfter?.status).toBe('unknown_result');

    // CRITICAL: Quota MUST BE RETAINED (used_count=1, reservation still 'reserved' — ZERO premature refund!)
    const qAfter = await getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: 'facebook:acc-i04-refund',
    });
    expect(qAfter.used_count).toBe(1);
    const resRow = await pg.query<{ status: string }>(
      `SELECT status FROM public.execution_quota_reservations WHERE idempotency_id=$1 AND attempt_no=1`,
      [slot.record.id],
    );
    expect(resRow.rows[0]?.status).toBe('reserved');
  });

  // ===========================================================================
  // I05-1: Dynamic quota admission (new limit undefined -> 1 at used=1 blocks + reserves on new scope + midnight rollover)
  // ===========================================================================
  it('I05-1: Newly introduced mid-flight account limit (undefined->1 at used=1) blocks with 0 calls; undefined->2 at used=1 reserves +1; VN midnight rollover blocks uncounted send', async () => {
    (config as { databaseUrl: string }).databaseUrl = '';
    process.env.SOCGO_ENV = 'sandbox';
    vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });
    const companyId = config.defaultCompanyId;
    const day1Ms = new Date('2026-12-25T16:59:50.000Z').getTime(); // 23:59:50 VN 2026-12-25
    const day2Ms = new Date('2026-12-25T17:00:10.000Z').getTime(); // 00:00:10 VN 2026-12-26
    const day1Win = vnDayWindowKey(day1Ms);

    // 1) Occurrence 1 fills account limit=1 -> used_count = 1
    const s1 = await acquireExecutionSlot({
      companyId,
      action: 'email.manual_send',
      channel: 'email',
      senderAccountId: 'acc-i05',
      targetId: 'a@example.test',
      approvalDigest: 'd1',
      businessRunKey: 'i05:1',
      workerId: 'w1',
      executionModeOverride: 'real',
      quota: { accountDailyLimit: 1, nowMs: day1Ms },
    });
    expect(s1.acquired).toBe(true);

    // 2) Occurrence 2 acquired with NO quota rule (undefined!) -> NO account reservation for Attempt 2!
    const mockSend2 = vi.fn().mockResolvedValue({ ok: true });
    await expect(
      runControlledExternalExecution({
        companyId,
        action: 'email.manual_send',
        channel: 'email',
        senderAccountId: 'acc-i05',
        targetId: 'b@example.test',
        approvalDigest: 'd2',
        businessRunKey: 'i05:2',
        workerId: 'w2',
        executionModeOverride: 'real',
        quota: { nowMs: day1Ms },
        reverifyBeforeSend: async (slotRec, slotAuth) =>
          recheckLiveQuotaLimits({
            companyId,
            channel: 'email',
            senderAccountId: 'acc-i05',
            executionMode: 'real',
            liveQuota: { accountDailyLimit: 1, nowMs: day1Ms },
            idempotencyId: slotAuth?.idempotencyId ?? slotRec?.id,
            idempotencyKey: slotAuth?.idempotencyKey ?? slotRec?.idempotency_key,
            attemptNo: slotAuth?.attemptNo ?? slotRec?.attempt_no,
            executionGeneration: slotAuth?.executionGeneration ?? slotRec?.execution_generation,
            executionToken: slotAuth?.executionToken,
            workerId: slotAuth?.workerId ?? slotRec?.worker_id,
            dayWindowOverride: slotRec?.quota_window_key || undefined,
            nowMs: day1Ms,
          }),
        fromCachedResult: () => ({ ok: true }),
        toSuccessMeta: () => ({ externalId: 'm2', payload: { ok: true } }),
        execute: async () => mockSend2(),
      }),
    ).rejects.toMatchObject({ code: 'ACCOUNT_DAILY_QUOTA_EXCEEDED' });
    expect(mockSend2).toHaveBeenCalledTimes(0);

    // 3) Newly introduced limit=2 when used=1 -> atomically admits AND reserves +1 (used_count becomes 2!)
    const mockSend3 = vi.fn().mockResolvedValue({ ok: true });
    await runControlledExternalExecution({
      companyId,
      action: 'email.manual_send',
      channel: 'email',
      senderAccountId: 'acc-i05',
      targetId: 'c@example.test',
      approvalDigest: 'd3',
      businessRunKey: 'i05:3',
      workerId: 'w3',
      executionModeOverride: 'real',
      quota: { nowMs: day1Ms },
      reverifyBeforeSend: async (slotRec, slotAuth) =>
        recheckLiveQuotaLimits({
          companyId,
          channel: 'email',
          senderAccountId: 'acc-i05',
          executionMode: 'real',
          liveQuota: { accountDailyLimit: 2, nowMs: day1Ms },
          idempotencyId: slotAuth?.idempotencyId ?? slotRec?.id,
          idempotencyKey: slotAuth?.idempotencyKey ?? slotRec?.idempotency_key,
          attemptNo: slotAuth?.attemptNo ?? slotRec?.attempt_no,
          executionGeneration: slotAuth?.executionGeneration ?? slotRec?.execution_generation,
          executionToken: slotAuth?.executionToken,
          workerId: slotAuth?.workerId ?? slotRec?.worker_id,
          dayWindowOverride: slotRec?.quota_window_key || undefined,
          nowMs: day1Ms,
        }),
      fromCachedResult: () => ({ ok: true }),
      toSuccessMeta: () => ({ externalId: 'm3', payload: { ok: true } }),
      execute: async () => mockSend3(),
    });
    expect(mockSend3).toHaveBeenCalledTimes(1);
    const qAfter3 = await getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: 'email:acc-i05',
      windowKey: day1Win,
      executionMode: 'real',
    });
    expect(qAfter3.used_count).toBe(2);

    // 4) VN midnight rollover between acquire (Day 1) and reverify (Day 2) -> blocks uncounted send on Day 2!
    const mockSendRoll = vi.fn().mockResolvedValue({ ok: true });
    await expect(
      runControlledExternalExecution({
        companyId,
        action: 'email.manual_send',
        channel: 'email',
        senderAccountId: 'acc-i05-roll',
        targetId: 'roll@example.test',
        approvalDigest: 'droll',
        businessRunKey: 'i05:roll',
        workerId: 'w-roll',
        executionModeOverride: 'real',
        quota: { accountDailyLimit: 5, nowMs: day1Ms },
        reverifyBeforeSend: async (slotRec, slotAuth) =>
          recheckLiveQuotaLimits({
            companyId,
            channel: 'email',
            senderAccountId: 'acc-i05-roll',
            executionMode: 'real',
            liveQuota: { accountDailyLimit: 5, nowMs: day2Ms },
            idempotencyId: slotAuth?.idempotencyId ?? slotRec?.id,
            idempotencyKey: slotAuth?.idempotencyKey ?? slotRec?.idempotency_key,
            attemptNo: slotAuth?.attemptNo ?? slotRec?.attempt_no,
            executionGeneration: slotAuth?.executionGeneration ?? slotRec?.execution_generation,
            executionToken: slotAuth?.executionToken,
            workerId: slotAuth?.workerId ?? slotRec?.worker_id,
            dayWindowOverride: slotRec?.quota_window_key || undefined,
            nowMs: day2Ms,
          }),
        fromCachedResult: () => ({ ok: true }),
        toSuccessMeta: () => ({ externalId: 'mroll', payload: { ok: true } }),
        execute: async () => mockSendRoll(),
      }),
    ).rejects.toMatchObject({ code: 'QUOTA_WINDOW_ROLLED_OVER' });
    expect(mockSendRoll).toHaveBeenCalledTimes(0);
  });

  it('I05-2: PostgreSQL dynamic quota admission reserves newly introduced scopes atomically, enforces cooldown increase & midnight rollover, and refunds cleanly on pre-send abort', async () => {
    const { pg, pool } = await createPgliteHarness(path.join(tmpDir, 'pg-i05-2'));
    activePg = pg;
    (config as { databaseUrl: string }).databaseUrl = 'postgres://pglite:isolated@127.0.0.1:5432/socgo_test';
    vi.spyOn(pgClient, 'getPool').mockReturnValue(pool as unknown as ReturnType<typeof pgClient.getPool>);
    vi.spyOn(emergencyService, 'readEmergencyStopState').mockResolvedValue({ state: 'inactive' });

    const companyId = config.defaultCompanyId;
    const day1Ms = new Date('2026-12-25T16:59:20.000Z').getTime(); // 23:59:20 VN 2026-12-25 (+10s/+15s stay in Day 1!)
    const day2Ms = new Date('2026-12-25T17:00:10.000Z').getTime(); // 00:00:10 VN 2026-12-26
    const day1Win = vnDayWindowKey(day1Ms);

    // 1) Fill account=1 and cooldown timestamp at day1Ms
    const s1 = await acquireExecutionSlot({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-pg-i05',
      targetId: '103234235617073',
      approvalDigest: 'd1',
      businessRunKey: 'pg-i05:1',
      workerId: 'w1',
      quota: { accountDailyLimit: 1, accountCooldownSec: 5, nowMs: day1Ms },
    });
    expect(s1.acquired).toBe(true);

    // 2) New account limit (undefined -> 1 at used=1) MUST block with 0 calls in PG!
    const mock2 = vi.fn().mockResolvedValue({ ok: true });
    await expect(
      runControlledExternalExecution({
        companyId,
        action: 'facebook.publish_page',
        channel: 'facebook',
        senderAccountId: 'acc-pg-i05',
        targetId: '103234235617073',
        approvalDigest: 'd2',
        businessRunKey: 'pg-i05:2',
        workerId: 'w2',
        quota: { nowMs: day1Ms },
        reverifyBeforeSend: async (slotRec, slotAuth) =>
          recheckLiveQuotaLimits({
            companyId,
            channel: 'facebook',
            senderAccountId: 'acc-pg-i05',
            executionMode: 'real',
            liveQuota: { accountDailyLimit: 1, nowMs: day1Ms + 10_000 },
            idempotencyId: slotAuth?.idempotencyId ?? slotRec?.id,
            idempotencyKey: slotAuth?.idempotencyKey ?? slotRec?.idempotency_key,
            attemptNo: slotAuth?.attemptNo ?? slotRec?.attempt_no,
            executionGeneration: slotAuth?.executionGeneration ?? slotRec?.execution_generation,
            executionToken: slotAuth?.executionToken,
            workerId: slotAuth?.workerId ?? slotRec?.worker_id,
            startedAtIso: slotRec?.started_at || undefined,
            dayWindowOverride: slotRec?.quota_window_key || undefined,
            nowMs: day1Ms + 10_000,
          }),
        fromCachedResult: () => ({ ok: true }),
        toSuccessMeta: () => ({ externalId: 'fb2', payload: { ok: true } }),
        execute: async () => mock2(),
      }),
    ).rejects.toMatchObject({ code: 'ACCOUNT_DAILY_QUOTA_EXCEEDED' });
    expect(mock2).toHaveBeenCalledTimes(0);

    // 3) New account limit (undefined -> 2) + newly introduced campaign limit=2 atomically reserves BOTH (+1) in PG!
    const mock3 = vi.fn().mockResolvedValue({ ok: true });
    await runControlledExternalExecution({
      companyId,
      action: 'facebook.publish_page',
      channel: 'facebook',
      senderAccountId: 'acc-pg-i05',
      targetId: '103234235617073',
      approvalDigest: 'd3',
      businessRunKey: 'pg-i05:3',
      workerId: 'w3',
      quota: { nowMs: day1Ms },
      reverifyBeforeSend: async (slotRec, slotAuth) =>
        recheckLiveQuotaLimits({
          companyId,
          channel: 'facebook',
          senderAccountId: 'acc-pg-i05',
          executionMode: 'real',
          liveQuota: { accountDailyLimit: 2, campaignId: 'camp-i05', campaignDailyLimit: 2, nowMs: day1Ms + 10_000 },
          idempotencyId: slotAuth?.idempotencyId ?? slotRec?.id,
          idempotencyKey: slotAuth?.idempotencyKey ?? slotRec?.idempotency_key,
          attemptNo: slotAuth?.attemptNo ?? slotRec?.attempt_no,
          executionGeneration: slotAuth?.executionGeneration ?? slotRec?.execution_generation,
          executionToken: slotAuth?.executionToken,
          workerId: slotAuth?.workerId ?? slotRec?.worker_id,
          startedAtIso: slotRec?.started_at || undefined,
          dayWindowOverride: slotRec?.quota_window_key || undefined,
          nowMs: day1Ms + 10_000,
        }),
      fromCachedResult: () => ({ ok: true }),
      toSuccessMeta: () => ({ externalId: 'fb3', payload: { ok: true } }),
      execute: async () => mock3(),
    });
    expect(mock3).toHaveBeenCalledTimes(1);
    const accSnap = await getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: 'facebook:acc-pg-i05',
      windowKey: day1Win,
    });
    const campSnap = await getQuotaCounterSnapshot({
      companyId,
      scopeType: 'campaign',
      scopeKey: 'facebook:camp-i05',
      windowKey: day1Win,
    });
    expect(accSnap.used_count).toBe(2);
    expect(campSnap.used_count).toBe(1);

    // 4) Newly increased cooldown (5s -> 60s) at +10s after last send -> blocked with ACCOUNT_COOLDOWN_ACTIVE!
    const mockCd = vi.fn().mockResolvedValue({ ok: true });
    await expect(
      runControlledExternalExecution({
        companyId,
        action: 'facebook.publish_page',
        channel: 'facebook',
        senderAccountId: 'acc-pg-i05',
        targetId: '103234235617073',
        approvalDigest: 'dcd',
        businessRunKey: 'pg-i05:cd',
        workerId: 'wcd',
        quota: { nowMs: day1Ms },
        reverifyBeforeSend: async (slotRec, slotAuth) =>
          recheckLiveQuotaLimits({
            companyId,
            channel: 'facebook',
            senderAccountId: 'acc-pg-i05',
            executionMode: 'real',
            liveQuota: { accountDailyLimit: 10, accountCooldownSec: 60, nowMs: day1Ms + 15_000 },
            idempotencyId: slotAuth?.idempotencyId ?? slotRec?.id,
            idempotencyKey: slotAuth?.idempotencyKey ?? slotRec?.idempotency_key,
            attemptNo: slotAuth?.attemptNo ?? slotRec?.attempt_no,
            executionGeneration: slotAuth?.executionGeneration ?? slotRec?.execution_generation,
            executionToken: slotAuth?.executionToken,
            workerId: slotAuth?.workerId ?? slotRec?.worker_id,
            startedAtIso: slotRec?.started_at || undefined,
            dayWindowOverride: slotRec?.quota_window_key || undefined,
            nowMs: day1Ms + 15_000,
          }),
        fromCachedResult: () => ({ ok: true }),
        toSuccessMeta: () => ({ externalId: 'fbcd', payload: { ok: true } }),
        execute: async () => mockCd(),
      }),
    ).rejects.toMatchObject({ code: 'ACCOUNT_COOLDOWN_ACTIVE' });
    expect(mockCd).toHaveBeenCalledTimes(0);

    // 5) VN midnight rollover in PG -> QUOTA_WINDOW_ROLLED_OVER (0 calls, exact refund of Day 1 reservation!)
    const mockRoll = vi.fn().mockResolvedValue({ ok: true });
    await expect(
      runControlledExternalExecution({
        companyId,
        action: 'facebook.publish_page',
        channel: 'facebook',
        senderAccountId: 'acc-pg-i05-roll',
        targetId: '103234235617073',
        approvalDigest: 'droll',
        businessRunKey: 'pg-i05:roll',
        workerId: 'wroll',
        quota: { accountDailyLimit: 5, nowMs: day1Ms },
        reverifyBeforeSend: async (slotRec, slotAuth) =>
          recheckLiveQuotaLimits({
            companyId,
            channel: 'facebook',
            senderAccountId: 'acc-pg-i05-roll',
            executionMode: 'real',
            liveQuota: { accountDailyLimit: 5, nowMs: day2Ms },
            idempotencyId: slotAuth?.idempotencyId ?? slotRec?.id,
            idempotencyKey: slotAuth?.idempotencyKey ?? slotRec?.idempotency_key,
            attemptNo: slotAuth?.attemptNo ?? slotRec?.attempt_no,
            executionGeneration: slotAuth?.executionGeneration ?? slotRec?.execution_generation,
            executionToken: slotAuth?.executionToken,
            workerId: slotAuth?.workerId ?? slotRec?.worker_id,
            startedAtIso: slotRec?.started_at || undefined,
            dayWindowOverride: slotRec?.quota_window_key || undefined,
            nowMs: day2Ms,
          }),
        fromCachedResult: () => ({ ok: true }),
        toSuccessMeta: () => ({ externalId: 'fbroll', payload: { ok: true } }),
        execute: async () => mockRoll(),
      }),
    ).rejects.toMatchObject({ code: 'QUOTA_WINDOW_ROLLED_OVER' });
    expect(mockRoll).toHaveBeenCalledTimes(0);
    const rollSnap = await getQuotaCounterSnapshot({
      companyId,
      scopeType: 'account',
      scopeKey: 'facebook:acc-pg-i05-roll',
      windowKey: day1Win,
    });
    expect(rollSnap.used_count).toBe(0);
  });
});
