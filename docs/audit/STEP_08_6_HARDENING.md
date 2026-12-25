# SOCGO AI CEO 2.0 — B08.6 FINAL TARGETED SAFETY REPAIR AUDIT REPORT (`J01–J04` & `Gate H08`)

- **Ngày thực hiện:** 25/12/2026 (VN)
- **Phạm vi:** Hotfix `B08.6/48` — đóng dứt điểm 3 lỗi rà soát độc lập `J01–J03` và kiểm tra tính bất biến lịch sử lượt thực thi `J04` trên forward migration mới `074_step08_6_hardening.sql`, đồng thời kiểm chứng lại điều kiện hạ tầng thực tế `Gate H08`. **Đây là hotfix mục tiêu của B08, KHÔNG mở rộng subsystem mới và KHÔNG phải milestone mới.**
- **Nhãn trạng thái chính thức:** **`B08.6 LOCAL FIX CANDIDATE / H08 BLOCKED / B09 BLOCKED / 7/48=14.58%`**
- **Nhánh:** `feature/ceo-step08-incident-control-idempotency`
- **Base `FIX_DIFF` (B08.5 Final):** `5a8250ee287882fdcce47b48d51aa12997e1d3e8`
- **Base `FULL_DIFF` (B06 Final):** `482ff11618b9d77338e85a72218e9b8e0b8edb7c`
- **Ràng buộc cô lập:** Local only — 0 push GitHub, 0 merge `main`, 0 deploy, 0 B09, 0 Redis/BullMQ, 0 gọi provider/transport/browser thật, 0 truy cập DB production, 0 tự cài dịch vụ lên host. Bảo toàn nguyên vẹn byte-for-byte 2 file ngoài phạm vi `frontend/src/v2.css` (M) và `PROMPT_CHAY_VA_PUSH.md` (??).

---

## 1. Ma trận đối chiếu `J01–J04` (TDD Semantic RED trên `5a8250ee` → GREEN trên bản sửa B08.6)

| ID | Mức độ | Lỗi thực tế tái hiện (Semantic RED trên `5a8250ee`) | Khắc phục triển khai tại B08.6 | Test chứng minh & Tầng kiểm chứng | Kết quả thực tế |
|---|---|---|---|---|---|
| **J01** | **P0** | Trong `backend/db/073_step08_5_hardening.sql:155–174`, `jsonb_typeof(result_payload->'simulated')` trả về SQL `NULL` khi khóa `'simulated'` vắng mặt (VD `result_payload = '{}'`). Vì SQL 3-valued logic, `NOT (FALSE OR FALSE OR NULL)` ra `NULL`, làm `UPDATE` bỏ qua hoàn toàn các bản ghi `migration_072_verified_simulated` từ `072` cũ! Khi chạy chuỗi thực tế `071 → git show 6230bb8f:072 → git show 5a8250ee:073`, hàng `result_payload='{}'` giữ nguyên `execution_mode='simulated'` -> `RED`: `expected 'simulated' to be 'legacy_unknown'`. | Tạo forward migration mới hoàn toàn `backend/db/074_step08_6_hardening.sql` (idempotent, chạy trong transaction, **không sửa ngầm `073` cũ**) dùng predicate tường minh `(...) IS NOT TRUE` kết hợp `COALESCE(...)`: tách rõ chứng cứ cấu trúc (`sim_...` / `<sim_...@sandbox.local>` hoặc boolean JSON `result_payload->'simulated' = true` không có `result_url`/real `external_id`) với chứng cứ mâu thuẫn (`sim` có `result_url` hoặc `real` có `simulated=true`). Cách ly toàn bộ hàng mơ hồ/mâu thuẫn sang `legacy_unknown` (`LEGACY_MODE_AMBIGUOUS_QUARANTINED`), đồng bộ `aliases`/`incidents`, thu hồi `retry_grants` cũ, bảo toàn hàng `simulated`/`real` hợp lệ và bảo toàn conservative quota counters. Nâng `execution_schema_guard.min_compatible_engine_version = 6` và `ENGINE_SCHEMA_COMPAT_VERSION = 6`. | `J01-1` (`step08_6Hardening.test.ts`) — PGlite SQL thực thi đúng chuỗi `071 → git show 6230bb8f:072 → git show 5a8250ee:073 → 074 → rerun 074`, phủ cả `{}` / missing key / JSON `null` / `false` / `"true"` / conflicting / known-good / grant revoke / real acquire DENIED & pinned DENIED | **RED → GREEN** (PASS local; PG16 TCP xem `Gate H08`) |
| **J02** | **P1** | `recheckLiveQuotaLimits` chỉ kiểm tra `Boolean(id, key, attempt)` mà không xác minh trạng thái `executing`, `execution_generation`, `execution_token`, `worker_id`, `sender_account_id`, `execution_mode` hay hạn `lease_expires_at`; trên PG còn đọc reservation trước khóa, tăng counter trước `INSERT ON CONFLICT DO NOTHING` (race double-charge) và cập nhật ledger không CAS/rowCount. Trên `5a8250ee` -> `RED`: (1) `J02-1`: gọi recheck bằng metadata Attempt 1 cũ sau khi Attempt 2 đã acquire vẫn trả `ok=true` và tăng `acc-1` `used_count=1` thay vì `[false, 0]`; (2) `J02-2`: lease hết hạn trong lúc chờ khóa counter vẫn commit `ok=true` tạo orphan quota! | Siết chặt `recheckLiveQuotaLimits` (cả PG lẫn Memory) đòi hỏi đủ `ExecutionSlotLeaseBinding` (`idempotencyId`, `idempotencyKey`, `attemptNo`, `executionGeneration`, `executionToken`/`Hash`, `workerId`, `senderAccountId`, `channel`, `executionMode`, `companyId`), fail-closed `EXECUTION_SLOT_BINDING_MISSING` nếu thiếu. Trên PG dùng thứ tự khóa chuẩn hóa (`ledger FOR UPDATE` → `reservations FOR UPDATE` → `quota counters FOR UPDATE`) kèm retry deadlock `40P01` có giới hạn (tối đa 3 lần), kiểm tra đầy đủ trạng thái `executing`/hạn lease sau khóa, thực hiện **`INSERT ... ON CONFLICT DO NOTHING RETURNING id` TRƯỚC** rồi mới `UPDATE used_count` khi `rowCount === 1`, cuối cùng chạy **conditional ledger CAS** kiểm tra lại `status='executing' AND attempt_no AND generation AND token AND lease_expires_at > clock_timestamp()` — nếu CAS trả 0 dòng thì **`ROLLBACK` toàn bộ TX** (0 orphan quota!). Truyền đầy đủ `(slotRec, slotAuth)` tại toàn bộ 4 adapter (`emailService`, `facebookPublisher`, `videoPublishers`, `zaloPersonalService`). | `J02-1`, `J02-2` (`step08_6Hardening.test.ts`) — Memory + PGlite SQL + Simulated Lock-Wait PG Client + Mock Adapter Transport (stale A1 after A2, expired/wrong company/mode/sender/token, concurrent same-attempt `+1` exact, 2 distinct attempts at limit=1 -> 1 winner / 1 denial, lock-wait expiry rollback -> 0 orphan quota, adapter pre-send abort on lease loss -> 0 calls) | **RED → GREEN** (PASS local; PG16 đa OS process xem `Gate H08`) |
| **J03** | **P1** | Cooldown của chính lượt đang chạy bị suy đoán bằng ngưỡng `±100ms` so với `started_at`. Khi cooldown mới được thêm giữa chừng, lượt recheck lần 1 ghi `last_executed_at = now`, đến lần recheck thứ 2 của **cùng attempt** sau `>100ms` (nhưng `<cooldown`) lại bị nhận nhầm là attempt khác và chặn oan (`ACCOUNT_COOLDOWN_ACTIVE`)! Trên `5a8250ee` -> `RED`: `J03-1` lần recheck thứ 2 sau `+1200ms` trả `ok=false` thay vì `true`. | Bổ sung 3 cột định danh sở hữu chính xác do máy chủ ghi (`last_owner_idempotency_id`, `last_owner_attempt_no`, `last_owner_generation`) vào `public.execution_quota_counters` trong `074_step08_6_hardening.sql` (và `MemoryQuotaEntry` trong `idempotencyEngine.ts`), bỏ hoàn toàn suy đoán `±100ms`. Cả `reserveQuotaInPgTx`/`InMemory` và `recheckLiveQuotaLimits` ghi & so khớp chính xác `(id, attempt_no, execution_generation)`: cùng attempt đang sống có thể recheck lặp lại (`>100ms` & `<cooldown`) không tự chặn, trong khi mọi attempt khác (kể cả **cùng 1 millisecond**), hoặc timestamp cũ có owner `NULL` mơ hồ đều bị fail-closed (`ACCOUNT_COOLDOWN_ACTIVE`), giữ nguyên hành vi cooldown xuyên qua 00:00 VN và cách ly `real`/`simulated`. | `J03-1` (`step08_6Hardening.test.ts`) — Memory + PGlite SQL (2 rechecks cùng attempt cách `+1200ms` đều `ok=true`; attempt khác cùng millisecond bị chặn; legacy `NULL`-owner timestamp bị chặn fail-closed; tăng cooldown giữa chừng & xuyên 00:00 VN) | **RED → GREEN** (PASS local; PG16 xem `Gate H08`) |
| **J04** | **Audit Integrity (Bounded)** | `073` gọi `execution_attempt_history` là bất biến nhưng FK dùng `ON DELETE CASCADE`, không có trigger DB chặn `UPDATE` định danh / ghi đè dòng terminal / `DELETE` / `TRUNCATE`, và helper `updateAttemptHistoryOutcome*` cho phép ghi đè cả dòng đã kết thúc. Trên `5a8250ee` -> `RED`: `UPDATE public.execution_attempt_history SET sender_account_id='tampered-acc'` thành công (`affectedRows: 1`) thay vì bị chặn! | Trong `074_step08_6_hardening.sql`: đổi FK `execution_attempt_history.idempotency_id` từ `ON DELETE CASCADE` sang `ON DELETE RESTRICT`; thêm trigger `BEFORE UPDATE OR DELETE` (`trg_exec_attempt_history_immutable`) chặn vĩnh viễn mọi `DELETE` (`ATTEMPT_HISTORY_DELETE_FORBIDDEN`), mọi thay đổi cột định danh (`ATTEMPT_HISTORY_IDENTITY_IMMUTABLE`), mọi ghi đè dòng đã ở trạng thái kết thúc (`ATTEMPT_HISTORY_FINALIZED_IMMUTABLE`), chỉ cho phép chuyển trạng thái vòng đời hợp lệ từ `executing` sang terminal; thêm trigger `BEFORE TRUNCATE` (`trg_exec_attempt_history_no_truncate`). Trong `idempotencyEngine.ts`: giới hạn `updateAttemptHistoryOutcomeInPgTx` / `InMemory` chỉ cập nhật dòng `status='executing'` và bổ sung cập nhật history trong `recoverStaleExecutingSlots`. **Ranh giới minh bạch:** bảo vệ đường ứng dụng thông thường (non-superuser role), **KHÔNG tuyên bố chống được PostgreSQL superuser (`rolsuper=true`)**. | `J04-1` (`step08_6Hardening.test.ts`) — PGlite SQL + Memory (chặn UPDATE identity, chặn ghi đè terminal row, chặn DELETE, chặn parent DELETE cascade, chặn TRUNCATE; vẫn cho phép `completeExecutionSlot` và `recoverStaleExecutingSlots` cập nhật `executing → terminal` bình thường) | **RED → GREEN** (PASS local; least-privilege PG16 role xem `Gate H08`) |

---

## 2. Danh mục Migration (`067 → 074`) & Tính tương thích hai đường nâng cấp

| File Migration | Bytes | Vai trò chính |
|---|---:|---|
| `backend/db/067_approval_execution_snapshots.sql` | 3,541 | Snapshots phê duyệt ràng buộc phiên bản (B07) |
| `backend/db/068_idempotency_quota_incidents.sql` | 6,789 | Bảng nền tảng ledger, quota, incidents (B08.0) |
| `backend/db/069_step08_1_hardening.sql` | 5,474 | Retry grants 1 lần, scoped reservations, cross-midnight cooldown (B08.1) |
| `backend/db/070_step08_2_hardening.sql` | 6,363 | Hashed tokens, execution_mode segregation, alias table (B08.2) |
| `backend/db/071_step08_3_hardening.sql` | 15,209 | Canonical v3, rollback guard, collision table (B08.3) |
| `backend/db/072_step08_4_hardening.sql` | 31,807 | Canonical v4, INSERT/UPDATE rollback trigger, evidence table (B08.4) |
| `backend/db/073_step08_5_hardening.sql` | 20,914 | Collision schema fix, mode provenance v5, `execution_attempt_history` (B08.5) |
| **`backend/db/074_step08_6_hardening.sql`** | **17,600** | **J01 NULL-safe re-audit, J03 cooldown owner columns, J04 `ON DELETE RESTRICT` + immutability/truncate triggers, schema compat v6 (`min_compatible_engine_version=6`) (B08.6)** |

- **Đường nâng cấp DB đã apply `072`/`073` cũ:** Kiểm chứng trực tiếp trong `J01-1` bằng nguyên bản git blob (`071 → git show 6230bb8f:072 → git show 5a8250ee:073 → 074 → rerun 074`).
- **Đường cài mới (Fresh chain `067 → 074`):** Kiểm chứng toàn diện trên toàn bộ các harness mặc định `step08IncidentControl` .. `step08_6Hardening` (và được cập nhật trong `pg16_multiprocess_contention.mjs` T5).

---

## 3. Phân tách kết quả Kiểm thử, Build & Hạ tầng theo từng tầng (Trung thực)

### 3.1 Anti Local Automated Suite (`cd d:\SocgoAI\socgo-ai\backend; npm test`)
- **Kết quả chạy 1 lượt sạch cuối cùng:** **Test Files: `18 passed (18)` | Tests: `231 passed | 6 skipped (237)` | `0 failed`** (`Duration: 945.06s`).
  - `test/step08_6Hardening.test.ts` (B08.6 mới): **5 passed** (`J01-1`, `J02-1`, `J02-2`, `J03-1`, `J04-1`)
  - `test/step08_5Hardening.test.ts`: **11 passed**
  - `test/step08_4Hardening.test.ts`: **12 passed**
  - `test/step08_3Hardening.test.ts`: **12 passed**
  - `test/step08_2Hardening.test.ts`: **13 passed**
  - `test/step08_1Hardening.test.ts`: **18 passed**
  - `test/step08IncidentControl.test.ts`: **10 passed**
  - `test/step07_4Hardening.test.ts`: **15 passed**
  - `test/step07_4aHotfix.test.ts`: **7 passed**
  - `test/step07_3Hardening.test.ts`: **15 passed**
  - `test/step07_2IntegrationAndVerification.test.ts`: **8 passed**
  - `test/step07_1ReviewFixes.test.ts`: **20 passed**
  - `test/step07ApprovalAndVerification.test.ts`: **7 passed**
  - `test/step06PolicyEngine.test.ts`: **21 passed**
  - `test/step05Sandbox.test.ts`: **16 passed**
  - `test/facebookMarketingManager.test.ts`: **25 passed**
  - `test/zaloPersonalize.test.ts`: **12 passed**
  - `test/api.test.ts`: **4 passed | 6 skipped** (`describe.skipIf(!hasDb)` — 6 ca HTTP yêu cầu PostgreSQL thật)
- **Tầng thực thi của 231 test PASS:** PGlite WASM (`@electric-sql/pglite`), Memory store, Simulated PG lock-wait client và Mock outbound transports — **0 tác động bên ngoài, KHÔNG thay thế PG16 TCP đa OS process**.

### 3.2 Giải trình minh bạch các chỉnh sửa nhỏ ở fixture/config test cũ (KHÔNG hạ bất kỳ assertion nào)
1. `backend/vitest.config.ts`: nâng `testTimeout: 30_000 -> 90_000` và `hookTimeout: 30_000 -> 60_000` vì chuỗi 8 migration (`067→074`) trong PGlite WASM trên Windows vượt nhẹ 30s ở 4 bài nặng (`R01`, `R03`, `R04`, `F05`).
2. Nâng schema guard `min_compatible_engine_version` từ `5` lên `6` (khớp `074_step08_6_hardening.sql`) ở 3 fixture cũ: `step07_4Hardening.test.ts` (`D02-6` mock stub), `step08_3Hardening.test.ts` (`G02-2` raw SQL seed), `step08_5Hardening.test.ts` (`I01-4` assertion).
3. `step08_5Hardening.test.ts` (`I05-1`, `I05-2`): truyền đủ `slotAuth` vào `recheckLiveQuotaLimits` theo hợp đồng J02 bắt buộc, và truyền `quota: { nowMs: day1Ms }` (0 limit, giữ nguyên kịch bản acquire không giữ chỗ) ở các bước nhảy đồng hồ giả sang `23:59:20 VN` để khớp đồng hồ kiểm tra `lease_expires_at` mới thêm ở J02.
4. Các harness mặc định của `step08IncidentControl` .. `step08_5Hardening` và `pg16_multiprocess_contention.mjs` được nối thêm `074_step08_6_hardening.sql`.

### 3.3 Build & Typecheck cả 3 khối
- `backend`: `npx tsc --noEmit` (exit 0) + `npm run build` (exit 0)
- `worker`: `npx tsc --noEmit` (exit 0) + `npm run build` (exit 0)
- `frontend`: `npx tsc --noEmit` (exit 0) + `npm run build` (exit 0)

### 3.4 Gate H08 — Hạ tầng thực tế (`BLOCKED`)
- **Kiểm tra máy Windows local:** `psql=MISSING`, `postgres=MISSING`, `pg_ctl=MISSING`, `docker=MISSING`, `podman=MISSING`.
- **PG16 TCP Multi-OS-Process (`backend/test/pg16_multiprocess_contention.mjs`):** đã xác minh preflight fail-closed `exit 2` (`0 queries, 0 writes`); **T1–T7 thực thi PG16 TCP = BLOCKED**.
- **Docker Sandbox + Playwright E2E (`127.0.0.1:4100`):** **BLOCKED** (không có Docker/Podman trên host; không tự cài đặt dịch vụ nếu chưa có phê duyệt hạ tầng của chủ dự án).
- **Yêu cầu mở khóa Gate H08:** Chủ dự án cung cấp host staging/CI độc lập có sẵn PostgreSQL 16 TCP ephemeral (role non-superuser + bảng marker) và Docker/Playwright để chạy T1–T7 + J01–J04 đa tiến trình OS thật trước khi xem xét đóng B08 hoặc mở B09.

---

## 4. Kết luận
- Toàn bộ mục tiêu kỹ thuật local `J01–J04` đã có bằng chứng TDD Semantic RED → GREEN, 18/18 file test (231 PASS, 6 SKIPPED, 0 FAIL) và build/typecheck 3 khối đều exit 0.
- **Chưa đóng B08, chưa mở B09:** **`B08.6 LOCAL FIX CANDIDATE / H08 BLOCKED / B09 BLOCKED / 7/48=14.58%`**.
