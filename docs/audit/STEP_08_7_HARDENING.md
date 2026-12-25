# SOCGO AI CEO 2.0 — B08.7 BOUNDED FINAL GATE REPAIR AUDIT REPORT (`K01–K02` & `Gate H08`)

- **Ngày thực hiện:** 25/12/2026 (VN)
- **Phạm vi:** Hotfix giới hạn `B08.7/48` — đóng dứt điểm 2 phát hiện cuối cùng `K01` (cửa sổ hạn mức ngày/tháng VN chuyển qua mốc 00:00 trong lúc chờ khóa quota) và `K02` (chấm dứt sử dụng custom PostgreSQL GUC làm ranh giới cấp quyền ở trigger `execution_attempt_history` và `execution_idempotency_records`) bằng forward migration mới `075_step08_7_hardening.sql`, đồng thời kiểm chứng lại điều kiện hạ tầng `Gate H08`. **KHÔNG mở rộng module mới, KHÔNG refactor tổng thể, KHÔNG mở B09.**
- **Nhãn trạng thái chính thức:** **`B08.7 LOCAL FIX CANDIDATE / H08 BLOCKED / B09 BLOCKED / 7/48=14.58%`**
- **Nhánh:** `feature/ceo-step08-incident-control-idempotency`
- **Base `FIX_DIFF` (B08.6 Final):** `c10e11da3dd71d40e1034f7c6a632cbb174c7f73`
- **Base `FULL_DIFF` (B06 Final):** `482ff11618b9d77338e85a72218e9b8e0b8edb7c`
- **Ràng buộc cô lập:** Local only — 0 push GitHub, 0 merge `main`, 0 deploy, 0 B09, 0 Redis/BullMQ, 0 gọi provider/transport/browser thật, 0 truy cập DB production, 0 tự cài dịch vụ lên host. Bảo toàn nguyên vẹn byte-for-byte 2 file ngoài phạm vi `frontend/src/v2.css` (M) và `PROMPT_CHAY_VA_PUSH.md` (??).

---

## 1. Ma trận đối chiếu `K01–K02` (TDD Semantic RED trên `c10e11da` → GREEN trên bản sửa B08.7)

| ID | Mức độ | Lỗi thực tế tái hiện (Semantic RED trên `c10e11da`) | Khắc phục triển khai tại B08.7 | Test chứng minh & Tầng kiểm chứng | Kết quả thực tế |
|---|---|---|---|---|---|
| **K01** | **P1** | Trong `backend/src/execution/idempotencyEngine.ts`, `recheckLiveQuotaLimits` tính `liveDayWindow`/`liveMonthWindow` từ đồng hồ DB **trước** khi khóa `execution_quota_counters FOR UPDATE`; sau khi giữ khóa có gọi lại `resolvePgNowMs` nhưng chỉ lấy `postLocksIso` mà không đối chiếu lại ngày/tháng VN trước khi `INSERT` reservation & `COMMIT`, và câu CAS cuối cũng không kiểm mốc ngày/tháng. Khi chờ khóa xuyên qua `23:59:59 → 00:00:01 VN` (lease vẫn còn hạn +58s): `RED` trên `c10e11da` trả `dayRes.ok === true` và commit reservation theo cửa sổ ngày cũ `2026-12-25` dù đồng hồ DB đã sang `2026-12-26`! | (1) Trong `recheckLiveQuotaLimits` (PG): ngay sau khi giữ đủ khóa và trước mọi `INSERT`/`UPDATE`, đọc lại đồng hồ DB có thẩm quyền (`postLocksMs`/`postLocksIso`), kiểm tra tường minh `hasDailyWindowConstraint` (`postLocksDayWindow !== liveDayWindow`) và `hasMonthlyWindowConstraint` (`postLocksMonthWindow !== liveMonthWindow`) -> `ROLLBACK` nguyên TX và trả `409 QUOTA_WINDOW_ROLLED_OVER` (0 reservation, 0 counter delta, 0 commit, 0 gửi; riêng scope cooldown-only `window_key='global'` không có hạn mức/reservation ngày/tháng vẫn giữ đúng hành vi vượt 00:00). (2) Bổ sung điều kiện SQL kiểm ngày/tháng VN (`to_char(clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh', ...)`) ngay trong câu **final conditional ledger CAS** -> nếu chuyển mốc ngay lúc CAS cũng `ROLLBACK` toàn bộ TX và trả `QUOTA_WINDOW_ROLLED_OVER` (và chỉ ghi `quota_window_key` khi thực sự có daily reservation). (3) Bổ sung kiểm `window_valid` trong câu query đơn của `verifyActiveExecutionLease` (PG & Memory) và `abortPreSend('QUOTA_WINDOW_ROLLED_OVER', 409)` ở `verifyDispatchFenceInternal` trước outbound (còn sau outbound giữ `unknown_result` + giữ nguyên quota đã trừ + mở incident, 0 gửi bước 2). | `K01-1` (`step08_7Hardening.test.ts`) — Synthetic PG client (`dbNowHits >= 2`, clock chuyển `23:59:59 → 00:00:01 VN` & `31/12 23:59:59 → 01/01 00:00:01 VN`) + PGlite SQL + Mock transport (daily rollover, monthly budget rollover, active reservation crossing midnight, same-window positive control + repeated recheck, cooldown-only crossing midnight, expired lease negative control, multi-stage after-outbound unknown retaining quota, final `verifyActiveExecutionLease` rollover block) | **RED → GREEN** (PASS local; PG16 TCP xem `Gate H08`) |
| **K02** | **P1 Audit Control** | Trong `backend/db/074_step08_6_hardening.sql:65–77`, trigger `enforce_execution_attempt_history_immutable` chứa nhánh ngoại lệ `IF COALESCE(current_setting('socgo.migration_074_active', true), '') = 'true' THEN RETURN OLD; END IF;` cho phép bất kỳ phiên nào (kể cả role non-superuser có quyền `DELETE`) đặt custom GUC để xóa dòng lịch sử (`RED`: `DELETE` trả `affectedRows: 1`!). Tương tự, `enforce_execution_idempotency_compat_guard` tin tưởng hoàn toàn custom GUC `socgo.migration_072/073/074_active` mà không kiểm tra role chủ bảng hay kill switch. Ngoài ra khi kiểm tra thực tế role tối thiểu `socgo_app_runtime`, `recoverStaleExecutingSlots` nuốt lỗi truy vấn `execution_incident_outbox` không dùng `SAVEPOINT` khiến TX PG bị `25P02` âm thầm rollback khi `COMMIT`. | Tạo forward migration mới hoàn toàn `backend/db/075_step08_7_hardening.sql` (idempotent, **không sửa ngầm `074` đã apply**): (1) **Xóa bỏ hoàn toàn nhánh ngoại lệ `DELETE` bằng GUC** khỏi `enforce_execution_attempt_history_immutable()` — lịch sử là strictly append-only; bảo toàn FK `ON DELETE RESTRICT`, identity immutable, finalized terminal immutable, `TRUNCATE` block, và `REVOKE DELETE, TRUNCATE ... FROM PUBLIC` trên `execution_attempt_history`, `execution_reconciliation_evidences`, `execution_incident_audit_logs`. (2) Sửa `enforce_execution_idempotency_compat_guard()`: kiểm tra `rollback_kill_switch` **luôn chặn** `NEW.status = 'executing'` bất kể GUC hay role; chỉ cho phép migration phase backfill khi PostgreSQL xác minh độc lập **CẢ `current_user` LẪN `session_user`** là thành viên của `pg_class.relowner` (`pg_has_role(..., v_table_owner, 'MEMBER')`) — role runtime non-superuser non-owner đặt bất kỳ `socgo.migration_*_active` nào vẫn bị chặn cứng! Nâng `min_compatible_engine_version = 7` & `ENGINE_SCHEMA_COMPAT_VERSION = 7`. (3) Bọc truy vấn `execution_incident_outbox` trong `recoverStaleExecutingSlots` bằng `SAVEPOINT sp_recovery_outbox`. **Ranh giới minh bạch:** bảo vệ trước role ứng dụng non-superuser non-owner; không tuyên bố chống được PostgreSQL superuser (`rolsuper=true`). | `K02-1` (`step08_7Hardening.test.ts`) — PGlite SQL chạy 2 role `NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT` tách biệt (`socgo_excess_dml_probe` chứng minh trigger đã đóng lỗ hổng GUC `DELETE` & parent `DELETE`, và `socgo_app_runtime` chuyển hẳn bằng `SET SESSION AUTHORIZATION` xác minh `session_user = current_user = socgo_app_runtime`, `rolsuper = false`, `is_owner = false`, `DELETE/TRUNCATE = false`, column-level `UPDATE` chỉ trên cột kết quả, chặn GUC bypass compat/kill-switch, chặn sửa identity/terminal, nhưng positive control `acquire`/`recheck`/`complete`/`reconcile`/`recoverStaleExecutingSlots` đều PASS); kèm kiểm chứng nâng cấp đầy đủ `071 → git show 6230bb8f:072 → git show 5a8250ee:073 → 074 → 075 → rerun 075` | **RED → GREEN** (PASS local; PG16 TCP least-privilege role xem `Gate H08`) |

---

## 2. Danh mục Migration (`067 → 075`) & Tính tương thích

| File Migration | Bytes | Vai trò chính |
|---|---:|---|
| `backend/db/067_approval_execution_snapshots.sql` | 3,541 | Snapshots phê duyệt ràng buộc phiên bản (B07) |
| `backend/db/068_idempotency_quota_incidents.sql` | 6,789 | Bảng nền tảng ledger, quota, incidents (B08.0) |
| `backend/db/069_step08_1_hardening.sql` | 5,474 | Retry grants 1 lần, scoped reservations, cross-midnight cooldown (B08.1) |
| `backend/db/070_step08_2_hardening.sql` | 6,363 | Hashed tokens, execution_mode segregation, alias table (B08.2) |
| `backend/db/071_step08_3_hardening.sql` | 15,209 | Canonical v3, rollback guard, collision table (B08.3) |
| `backend/db/072_step08_4_hardening.sql` | 31,807 | Canonical v4, INSERT/UPDATE rollback trigger, evidence table (B08.4) |
| `backend/db/073_step08_5_hardening.sql` | 20,914 | Collision schema fix, mode provenance v5, `execution_attempt_history` (B08.5) |
| `backend/db/074_step08_6_hardening.sql` | 17,600 | J01 NULL-safe re-audit, J03 cooldown owner, J04 attempt history triggers, v6 (B08.6) |
| **`backend/db/075_step08_7_hardening.sql`** | **10,484** | **K02 xóa bỏ GUC DELETE bypass trên `execution_attempt_history`, xác thực role chủ bảng trên compat guard, kill-switch không thể bypass, `REVOKE DELETE/TRUNCATE FROM PUBLIC`, schema guard v7 (B08.7)** |

---

## 3. Phân tách kết quả Kiểm thử, Build & Hạ tầng theo từng tầng (Trung thực)

### 3.1 Anti Local Automated Suite (`cd d:\SocgoAI\socgo-ai\backend; npm test`)
- **Kết quả chạy 1 lượt sạch cuối cùng:** **Test Files: `19 passed (19)` | Tests: `233 passed | 6 skipped (239)` | `0 failed`** (`Duration: 970.22s`).
  - `test/step08_7Hardening.test.ts` (B08.7 mới): **2 passed** (`K01-1`, `K02-1`) — `17.05s`
  - `test/step08_6Hardening.test.ts`: **5 passed** — `38.18s`
  - `test/step08_5Hardening.test.ts`: **11 passed** — `93.38s`
  - `test/step08_4Hardening.test.ts`: **12 passed** — `109.86s`
  - `test/step08_3Hardening.test.ts`: **12 passed** — `100.77s`
  - `test/step08_2Hardening.test.ts`: **13 passed** — `84.64s`
  - `test/step08_1Hardening.test.ts`: **18 passed** — `312.60s`
  - `test/step08IncidentControl.test.ts`: **10 passed** — `83.05s`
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
- **Tầng thực thi:** PGlite WASM (`@electric-sql/pglite`), Memory store, Synthetic PG lock-wait client và Mock outbound transports — **0 tác động bên ngoài, KHÔNG thay thế PG16 TCP đa OS process**.
- **Chỉnh sửa fixture cũ (0 assertion bị hạ):** Nối `075_step08_7_hardening.sql` vào các harness mặc định B08 và `pg16_multiprocess_contention.mjs`; nâng hằng số mong đợi schema guard `min_compatible_engine_version` từ `6 → 7` khớp `075` ở 3 fixture (`D02-6`, `G02-2`, `I01-4`).

### 3.2 Build & Typecheck cả 3 khối (ALL EXIT 0)
- `backend`: `npx tsc --noEmit` (exit 0) + `npm run build` (exit 0)
- `worker`: `npx tsc --noEmit` (exit 0) + `npm run build` (exit 0)
- `frontend`: `npx tsc --noEmit` (exit 0) + `npm run build` (exit 0, 1806 modules built in 20.19s)

### 3.3 Gate H08 — Hạ tầng thực tế (`BLOCKED` trên host Windows local)
- **Kiểm tra máy host:** `psql=MISSING`, `postgres=MISSING`, `pg_ctl=MISSING`, `docker=MISSING`, `podman=MISSING`.
- **PG16 TCP Multi-OS-Process (`backend/test/pg16_multiprocess_contention.mjs`):** Đã nâng cấp đủ `T1–T9` (thêm `075`, `T8` J02/J03 dynamic quota 2-OS-process race, `T9` J04/K02 non-superuser runtime role GUC-bypass & history immutability). Xác minh preflight local fail-closed `exit 2` (`0 queries, 0 writes`). Thực thi PG16 TCP = **BLOCKED**.
- **Docker Sandbox + Playwright E2E (`127.0.0.1:4100`):** **BLOCKED**.
- **API DB tests (`api.test.ts` 6 ca skipped):** **BLOCKED** (chờ chạy trên PG16 ephemeral độc lập).

---

## 4. Kết luận
- Hai mục tiêu kỹ thuật giới hạn `K01` và `K02` đã có bằng chứng TDD Semantic RED → GREEN, 19/19 file test (`233 PASS | 6 SKIPPED | 0 FAIL`) và build/typecheck cả 3 khối exit 0.
- **Chưa đóng B08, chưa mở B09:** **`B08.7 LOCAL FIX CANDIDATE / H08 BLOCKED / B09 BLOCKED / 7/48=14.58%`**.

---

## 5. Bổ sung Kiểm chứng B08.7b (`K01-2` CAS-to-COMMIT + `useTestNow` SQL Parity & `K02-2` Direct Grants / `076`)

Sau phiên review mã nguồn B08.7 trên `85194648`, em đã thực hiện kiểm chứng tái hiện thực tế 5 yêu cầu P1:

1. **K01 (`K01-2`) — Khe giữa final CAS và `COMMIT` & nhánh SQL production (`!useTestNow`):**
   - **Tái hiện RED trên `85194648`:**
     - Phần A (rollover *sau `postLocks`* ngay tại câu SQL final CAS production): `85194648` **đã chặn đúng** (`casRes.rowCount === 0`, `QUOTA_WINDOW_ROLLED_OVER`, `0` reservation, `0` counter).
     - Phần B (rollover ngày VN `2026-12-25 23:59:59 → 2026-12-26 00:00:01` xảy ra **sau khi final CAS trả 1 dòng nhưng trước `COMMIT`**): tái hiện **RED thật** (`postCasDayRes.ok === true`, `committedCount === 1`, lưu nhầm reservation `2026-12-25` & `used_count = 1`).
   - **Khắc phục & GREEN:**
     - Đồng bộ SQL predicate ngày/tháng VN (`to_char($11::timestamptz AT TIME ZONE 'Asia/Ho_Chi_Minh', ...)`) cho nhánh `useTestNow` trong final CAS để đạt 100% test/production SQL parity.
     - Bổ sung bước kiểm tra lại đồng hồ DB có thẩm quyền (`resolvePgNowMs`) ngay sau final CAS trước `COMMIT` -> khi phát hiện chuyển ngày/tháng VN giữa CAS và `COMMIT`, lập tức **`ROLLBACK`** và trả `409 QUOTA_WINDOW_ROLLED_OVER` (`committedCount === 0`, `reservations === 0`, `used_count(Day1) === 0`, `used_count(Day2) === 0` — phủ cả mốc ngày lẫn mốc tháng `31/12 → 01/01`).
     - Bổ sung kiểm chứng phần D (rollover xảy ra *sau `COMMIT`*, ngay trước gọi transport ngoài): **Step 4c (`verifyActiveExecutionLease`)** bắt `QUOTA_WINDOW_ROLLED_OVER`, `abortPreSend` hoàn sạch reservation `2026-12-25` về `used_count = 0`, `0` mock transport calls (đồng thời khẳng định minh bạch: DB `COMMIT` và external provider HTTP dispatch không thể atomic).
2. **K02 (`K02-2`) — Direct `DELETE`/`TRUNCATE` grants, `execution_incident_audit_logs` & `SET ROLE`:**
   - **Tái hiện RED trên `85194648` (`075`):** Quyền `DELETE`/`TRUNCATE` cấp trực tiếp cho role non-superuser non-owner vẫn giữ nguyên `true` sau `075` (vì `075` mới chạy `REVOKE ... FROM PUBLIC`), và `execution_incident_audit_logs` chưa có trigger bất biến riêng.
   - **Khắc phục & GREEN (`backend/db/076_step08_7b_commit_and_grants.sql` — strictly additive, idempotent, không sửa `075`):**
     - Lắp trigger `BEFORE UPDATE OR DELETE` + `BEFORE TRUNCATE` (`INCIDENT_AUDIT_IMMUTABLE`) trên `public.execution_incident_audit_logs`.
     - Chạy khối `DO $$` thu hồi trực tiếp `DELETE, TRUNCATE` trên cả 3 bảng append-only (`execution_attempt_history`, `execution_reconciliation_evidences`, `execution_incident_audit_logs`) khỏi `PUBLIC` và **mọi role non-superuser không phải chủ bảng**.
     - `K02-2` xác nhận `has_table_privilege = false` toàn bộ 6 cờ `DELETE`/`TRUNCATE`, chặn `UPDATE`/`DELETE`/`TRUNCATE` ngay cả khi cấp lại quyền, và chặn leo thang `SET ROLE postgres` (`permission denied`).
3. **Kết quả Regression & Build sau B08.7b (local, 0 push/merge/deploy):**
   - **Full Vitest (`cd backend; npm test`):** **19/19 file PASS — 235 passed | 6 skipped (241) | 0 failed** (`Duration: 984.71s`; 0 assertion bị hạ).
   - **Build & Typecheck 3 khối:** `backend_tsc=0 backend_build=0 worker_tsc=0 worker_build=0 frontend_tsc=0 frontend_build=0`.
   - **PostgreSQL 16 TCP thật (Yêu cầu 5 / Gate H08):** **BLOCKED** trên host Windows local (`psql`/`postgres`/`pg_ctl`/`docker`/`podman` MISSING; harness `pg16_multiprocess_contention.mjs` đã nối `076`, preflight fail-closed `exit 2`, 0 writes). Giữ nguyên trạng thái **`B08.7 LOCAL FIX CANDIDATE / H08 BLOCKED / B09 BLOCKED / 7/48=14.58%`**.

