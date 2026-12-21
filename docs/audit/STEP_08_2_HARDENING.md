# SOCGO AI CEO 2.0 — B08.2 FINAL HARDENING AUDIT REPORT

- **Bước:** B08.2/48 — Hotfix Đóng Toàn Bộ Gate B08 (`F01–F09` từ Review Độc Lập B08.1)
- **Nhánh:** `feature/ceo-step08-incident-control-idempotency`
- **Base Commit (B08.1):** `104c926d6b2138afaa6b64cea654b450375861bb`
- **Cumulative Base (B06 Final):** `482ff11618b9d77338e85a72218e9b8e0b8edb7c`
- **Nguyên tắc cô lập:** Chỉ chạy local với dữ liệu tổng hợp, PGlite WASM SQL và mock transport; 0 tác động ra bên ngoài, không thêm Redis/BullMQ, không push/merge/deploy, chưa triển khai B09, bảo toàn nguyên vẹn `frontend/src/v2.css` và `PROMPT_CHAY_VA_PUSH.md`.

---

## 1. Xử lý toàn bộ Findings `F01–F09` (TDD RED → GREEN)

Trước khi sửa production code, bộ kiểm thử `backend/test/step08_2Hardening.test.ts` chạy trực tiếp trên commit mốc B08.1 (`104c926d`) ghi nhận **11/11 FAILED (100% RED)**. Sau khi hoàn thiện bản sửa B08.2 (kèm 2 ca mở rộng `F06-2` và `F07-2`), toàn bộ **13/13 ca trong `step08_2Hardening.test.ts` đều chuyển GREEN**, và toàn bộ hồi quy B05–B08.2 đạt **14/14 files PASS (191 passed | 6 skipped | 0 failed)**.

| Finding | Lỗ hổng B08.1 đã tái hiện | Khắc phục triển khai ở B08.2 | Kiểm chứng & Bằng chứng |
|---|---|---|---|
| **F01 (P0) — Completion sau lease expiry trước sweep** | `completeExecutionSlot` chỉ kiểm `status='executing'`, token, generation; không kiểm `lease_expires_at > NOW()`, `is_cancelled`, hay `worker_id` nên Worker quá hạn trước lúc sweep vẫn ghi được `succeeded`. | Trong `completeExecutionSlotInPgTx` và nhánh memory: khóa hàng `FOR UPDATE`, đối chiếu `lease_expires_at` với đồng hồ DB (`NOW()`), kiểm `is_cancelled=FALSE`, `execution_token_hash`, `execution_generation`, `worker_id`. Nếu đã quá hạn lease: **từ chối (`applied=false, staleWorkerRejected=true`)** và trong **cùng transaction** chuyển sang `unknown_result` + mở incident. Thêm điều kiện `AND lease_expires_at > $nowIso` trực tiếp trên `UPDATE ... WHERE`. | `F01` (RED → **GREEN**) |
| **F02 (P0) — Fencing race trong `reverifyBeforeSend` & captured emergency override** | `runControlledExternalExecution` kiểm lease *trước* `await reverifyBeforeSend()` nên sweep hoặc Emergency Stop xảy ra trong callback vẫn cho gọi adapter 1 lần; `facebookPublisher.ts` truyền snapshot `emergencyRes.state` cũ vào runner làm bỏ qua đọc live. | Bỏ hoàn toàn `emergencyStopStateOverride: emergencyRes.state` ở `facebookPublisher.ts`; chỉ cho phép override trong `NODE_ENV==='test'`/`VITEST`. Chuyển **FINAL DISPATCH GUARD** xuống *sau* toàn bộ `await reverifyBeforeSend()` và ngay trước `opts.execute` (đọc lại live `readEmergencyStopState()` + `verifyActiveExecutionLease()` theo DB clock), đồng thời truyền `verifyDispatchFence()` vào multi-stage adapter (`zaloPersonalService.sendVideoFile` gọi lại ngay trước `sendVideo`). | `F02-1 & F02-2`, `F02-3` (RED → **GREEN**, 0 adapter calls) |
| **F03 (P0) — Retry grant trên key chưa tồn tại rơi vào nhánh INSERT mới** | `acquireExecutionSlot({ retryGrantId: 'invalid...', newKey })` thấy `!existing` nên rơi thẳng vào nhánh `INSERT` khởi tạo slot mới (`acquired=true`). | Trong `acquireExecutionSlotInPgTx` và nhánh memory: bất kỳ yêu cầu nào có `retryGrantId` / `retryGrantToken` / `allowAuthorizedRetry` **tuyệt đối không được vào nhánh INSERT** (`RETRY_LEDGER_NOT_FOUND` nếu chưa có ledger). Pin chính xác `expectedIdempotencyId`, `expectedIdempotencyKey`, `expectedSourceAttemptNo`, `approval_digest`, kiểm tra grant `status='active'` + `expires_at > NOW()`; sau dispatch xác minh từ DB `grant.status === 'consumed'` và `updatedLedger.status === 'succeeded'`. | `F03`, `F07`, `F07-2` (RED → **GREEN**) |
| **F04 (P0) — Migration key B08.0/B08.1, sender swap digest drift & target normalization** | Đổi version key `2026.08.1 → 2026.08.2` không backfill/dual-lookup làm mất chống trùng với dữ liệu B08.0; đổi `senderAccountId` làm đổi `approvalDigest` thực (vì `approvalBinding` gồm sender) mở khóa `UNKNOWN`/`SUCCEEDED`; chuẩn hóa URL cắt query làm gộp nhầm `watch?v=A` vs `v=B`, Zalo cắt prefix `group_`/`friend_` làm mất namespace. | Tách độc lập **Logical Occurrence Identity** (`logical_occurrence_key` & primary key `v:2026.08.3` KHÔNG chứa `senderAccountId`, `approvalId`, `approvalDigest`) khỏi **Immutable Approved Payload Binding** (lưu & kiểm riêng). Migration `070` backfill `logical_occurrence_key` (`occ:v1:...`) + tạo bảng `public.execution_idempotency_aliases`; `acquireExecutionSlotInPgTx` dual-lookup theo primary key, legacy B08.0 (`2026.08.1`), legacy B08.1 (`2026.08.2`), aliases và `logical_occurrence_key`. Sửa `normalizeTargetIdForKey`: giữ & sort query param định danh (`v`, `id`, `fbid`...), chỉ bỏ tracking (`utm_*`, `fbclid`, `si`...); giữ namespace Zalo (`group:` vs `user:`). | `F04-1`, `F04-2` (RED → **GREEN**) |
| **F05 (P0) — Pause DB read fail-open & thiếu live revalidation sau acquire** | `emailRepo.getEmailSettings`, `zaloRepo.getGlobalPaused`, `emailService`, `zaloPersonalService`, `incidentService` dùng `.catch(() => null/false)` khiến lỗi DB bị hiểu là không pause; `videoPublishers` thiếu `reverifyBeforeSend`; FB/Email/Zalo chưa reload live entity/account/approval sau acquire. | Xóa toàn bộ fail-open catch ở `emailRepo`, `zaloRepo`, `emailService`, `zaloPersonalService`, `incidentService` — lỗi đọc DB ném `503 PAUSE_STATE_UNVERIFIED` (0 calls); nối thẳng `getPool()` tại `getEmailSettings` & `getGlobalPaused`. Bổ sung full live `reverifyBeforeSend` trên cả 6 kênh: kiểm tra live pause, live account active/enabled, live post/entity rebuild snapshot khớp `executedDigest`, và live `resolveStoredApprovalRecord` vẫn `approved`. | `F05` (RED → **GREEN**, 0 calls khi DB lỗi / sửa post / tắt kênh) |
| **F06 (P0) — Browser job/ledger tách transaction, không kiểm `comp.applied`, lưu raw `execution_token` & deadlock pool** | `authorizeBrowserJob` và `finishBrowserJob` cập nhật ledger và `social_browser_jobs` tách rời nhau; `finishBrowserJob` cập nhật `done` trước và không kiểm `comp.applied`; `social_browser_jobs.execution_token` lưu token thô; `claimBrowserJob` stale sweep nuốt lỗi incident bằng `.catch(() => undefined)`; gọi `denyLease` trước `txClient.release()` gây deadlock khi pool bão hòa. | Thực thi `acquireExecutionSlotInPgTx` + `UPDATE social_browser_jobs ... lease_state='AUTHORIZED'` trong **1 PG transaction duy nhất** (lỗi ghi -> `ROLLBACK` sạch cả ledger & quota, 0 orphan); lưu chỉ SHA-256 `execution_token_hash` (tuyệt đối không ghi raw `execution_token`). Thực thi `completeExecutionSlotInPgTx` **trước** trong cùng PG transaction với `UPDATE social_browser_jobs` ở `finishBrowserJob` & `dbLeaseExpired`; nếu `!comp.applied` -> từ chối `409`, KHÔNG mark `done`, KHÔNG refresh post. Giải phóng `txClient.release()` trong `finally` trước khi gọi `denyLease()`. Liên kết recovery định kỳ cập nhật `social_browser_jobs` khi ledger `browser` quá hạn. | `F06`, `F06-2` (RED → **GREEN**) |
| **F07 (P0) — Retry đa kênh chưa đầy đủ & simulation lẫn real ledger/grant** | `executeAuthorizedIncidentRetry` chỉ hỗ trợ `social_post`; không có `retryContext` thực; `authorizeIncidentRetry` fallback `approvedRec.snapshot`; chạy trong Sandbox vẫn consume grant & resolve incident với `sim_fb_post_...`. | Bổ sung `execution_mode ('real' | 'simulated')` trên ledger, grant, incident: **cấm tuyệt đối** môi trường `simulated` (Sandbox/`DRY_RUN`) tiêu thụ grant `'real'` hoặc đóng incident `'real'` (`409 SIMULATION_CANNOT_RESOLVE_REAL_INCIDENT`). Bỏ hoàn toàn fallback `approvedRec.snapshot` trong `authorizeIncidentRetry`. Hoàn thiện dispatcher server-side + lưu `retryContext` (đã redact) cho **đủ 6 kênh** (`facebook`, `youtube`, `tiktok`, `email`, `zalo`, `browser` requeue gắn `pending_retry_grant_id`), kèm xác minh hậu kiểm grant `'consumed'` + ledger `'succeeded'`. | `F07`, `F07-2` (RED → **GREEN**) |
| **F08 (P0/P1) — Caller override quota, `daily_limit=0` & Zalo per-action scope** | `emailScheduler` dùng `account.daily_limit || 50` (biến `0` thành `50`); `emailService`/`zaloPersonalService`/`facebookPublisher`/`videoPublishers` merge `{ ...derived, ...caller }` cho phép caller nâng limit; Zalo dùng chung 1 scope `account` cho 3 loại giới hạn (`stranger`/`friend`/`group`). | Xây dựng `validateQuotaRules` (âm/`NaN` -> `400 INVALID_QUOTA_CONFIG`) và `mergeStrictQuotaRules` (`Math.min` cho limit, `Math.max` cho cooldown — caller chỉ được siết chặt, không bao giờ nâng được giới hạn server kể cả `0`). Sửa `emailScheduler` giữ đúng `0`. Tách scope `account_action` (`zalo:<accId>:stranger`, `friend`, `group`) trong migration `070` và `idempotencyEngine`. Ghi rõ đơn giá VNĐ từng lượt gửi/đăng cho 6 kênh là **NOT APPLICABLE** (chưa có bảng giá). | `F08` (RED → **GREEN**) |
| **F09 (P0/P1) — Evidence mới kiểm shape & redaction sót DSN password / JSON error / DTO PII** | `redactSensitiveString` giữ nguyên password trong `postgres://user:pass@host/db` và JSON error; `PublicIdempotencyDto`/`PublicIncidentDto` trả nguyên `target_id`, `business_run_key`, `result_payload`; đối soát chưa kiểm `checked_at >= incident.created_at`, chưa kiểm mâu thuẫn `provider_status`, chưa tách `manual_director_attestation` vs `provider_api_verified`. | Nâng cấp `redaction.ts`: che userinfo mọi scheme (`://user:pass@`), che JSON secret keys, thêm `maskSensitiveTargetForDto`, `maskBusinessRunKeyForDto`, `whitelistPublicResultPayload`. `validateReconciliationEvidence` kiểm chặt causal freshness (`checked_at >= incident.created_at - 5s` và `<= now + 5m`), chặn ref chung chung (`ok`, `123`, `checked`), chặn `provider_status` mâu thuẫn quyết định, và lưu minh bạch `verification_source`. | `F09` (RED → **GREEN**) |

---

## 2. Chiến lược Migration 070, Backfill, Xử lý Xung đột & Rollback

### 2.1 Migration `backend/db/070_step08_2_hardening.sql` (Additive & Idempotent)
1. **Backfill B08.0/B08.1 an toàn không downtime:**
   - Thêm cột `execution_token_hash`, `execution_mode` (`DEFAULT 'real'`) trên `execution_idempotency_records`.
   - Backfill toàn bộ bản ghi B08.0 có `logical_occurrence_key = ''` bằng biểu thức SQL xác định `occ:v1:<channel>:<action>:<business_run_key>:<target>`.
   - Tạo bảng `public.execution_idempotency_aliases` và backfill toàn bộ `idempotency_key` hiện có (`ON CONFLICT DO NOTHING`) để dual-lookup tìm thấy cả key B08.0 (`2026.08.1`), B08.1 (`2026.08.2`) lẫn B08.2 (`2026.08.3`).
   - Mở rộng `CHECK` constraint cho `scope_type` thêm `'account_action'` trên `execution_quota_counters` & `execution_quota_reservations` (không mất counter hiện hữu).
   - Thêm `execution_token_hash` & `pending_retry_grant_id` trên `social_browser_jobs`, đồng thời xóa sạch `execution_token` thô trên các job đã đóng (`done`/`failed`/`pending_review`).
2. **Xử lý xung đột khóa (Collision Strategy):**
   - Dùng non-unique index `idx_exec_idem_company_logical_occ` kết hợp `ORDER BY CASE status WHEN 'succeeded' THEN 1 WHEN 'executing' THEN 2 WHEN 'unknown_result' THEN 3 WHEN 'pending_reconciliation' THEN 4 ELSE 5 END, created_at ASC LIMIT 1 FOR UPDATE` — bảo đảm migration **không bao giờ fail** nếu DB cũ từng tồn tại 2 dòng cùng occurrence, đồng thời luôn ưu tiên khớp trạng thái bảo vệ cao nhất (`succeeded` / `executing` / `unknown_result`) để fail-closed chặn gửi trùng.
3. **Chiến lược Rollback an toàn (KHÔNG mở khóa trùng lặp):**
   - Toàn bộ thay đổi trong `070` là **additive** (không drop cột hay xóa dữ liệu `idempotency_key` cũ; vẫn lưu alias).
   - Nếu cần rollback ứng dụng về commit B08.1 (`104c926d`), **KHÔNG chạy `DROP COLUMN`/`DROP TABLE`** trên bảng ledger đang có dữ liệu; các dòng cũ vẫn giữ nguyên `idempotency_key`, `status`, `is_cancelled` nên không mở lại trạng thái gửi trùng. Trước khi chạy trên staging/production, thực hiện `pg_dump --schema-only` + snapshot backup và chạy dry-run trong transaction `BEGIN; \i 070_step08_2_hardening.sql; ROLLBACK;` để kiểm tra.

---

## 3. Ánh xạ Chính xác Test-to-Gate (Không cộng dồn, không gắn nhầm nhãn)

### 3.1 Bộ kiểm thử mới B08.2 (`backend/test/step08_2Hardening.test.ts` — 13/13 GREEN)
| Test ID | Gate / Finding | Trước fix (`104c926d`) | Sau fix (B08.2) | Môi trường |
|---|---|---|---|---|
| `F01` | F01 — Complete sau lease expiry trước sweep -> reject + atomic UNKNOWN + incident | **RED** | **GREEN** | PGlite WASM SQL |
| `F02-1 & F02-2` | F02 — Sweep / Emergency Stop bật trong async `reverifyBeforeSend` -> 0 adapter calls | **RED** | **GREEN** | PGlite WASM SQL + Mock |
| `F02-3` | F02 — FacebookPublisher không truyền captured `emergencyRes.state` override -> live read + 0 Graph calls | **RED** | **GREEN** | PGlite WASM SQL + Mock Graph |
| `F03` | F03 — `retryGrantId` trên key chưa tồn tại -> reject `RETRY_LEDGER_NOT_FOUND`, 0 INSERT | **RED** | **GREEN** | PGlite WASM SQL |
| `F04-1` | F04 — Migration 070 backfill + dual-lookup 4 trạng thái B08.0 (`SUCCEEDED`/`UNKNOWN`/`EXECUTING`/`CANCELLED`) | **RED** | **GREEN** | PGlite WASM SQL (069 -> 070) |
| `F04-2` | F04 — Đổi `senderAccountId` + real `buildExecutionSnapshot` digest drift không mở khóa UNKNOWN; URL query & Zalo namespace | **RED** | **GREEN** | PGlite WASM SQL |
| `F05` | F05 — DB read error pause fail-closed (`Email`/`Zalo`, 0 calls); live post mutation (`Facebook`) & disabled account (`YouTube`) sau acquire -> 0 calls | **RED** | **GREEN** | PGlite WASM SQL + Mock |
| `F06` | F06 — Browser không lưu raw `execution_token`; ledger swept/stale chặn `finishBrowserJob` (`409`, không `done`, không refresh post) | **RED** | **GREEN** | PGlite WASM SQL + Mock Repo |
| `F06-2` | F06 — Browser crash khi persist `AUTHORIZED` rollback nguyên tử ledger + quota (0 orphan); fail sau `AUTHORIZED` luôn `pending_review` | *(Bổ sung B08.2)* | **GREEN** | PGlite WASM SQL + Mock Repo |
| `F07` | F07 — Sandbox simulation không consume grant thật / đóng incident thật (`409`); retry thực tế với mock transport -> đúng 1 call, grant `consumed`, lần 2 chặn (`0` call) | **RED** | **GREEN** | PGlite WASM SQL + Mock Graph |
| `F07-2` | F07 — Server-side retry đa kênh thực tế (`Email`, `Zalo`, `Browser` requeue gắn grant) rebuild live snapshot, pin key gốc, 1 call thực | *(Bổ sung B08.2)* | **GREEN** | PGlite WASM SQL + Mock |
| `F08` | F08 — Caller không nâng được `account.daily_limit=0`; config âm -> `INVALID_QUOTA_CONFIG`; Zalo tách scope `stranger` vs `friend` | **RED** | **GREEN** | PGlite WASM SQL + Mock |
| `F09` | F09 — Redact DSN password & JSON secret; chặn `checked_at` cũ hơn sự cố & `provider_status` mâu thuẫn; tách `manual_director_attestation`; DTO che PII `target_id` | **RED** | **GREEN** | PGlite WASM SQL + Supertest |

### 3.2 Đính chính ánh xạ bộ `step08_1Hardening.test.ts` (18/18 PASS)
Để khắc phục sai lệch nhãn ở báo cáo B08.1 trước đó, dưới đây là phạm vi **thực tế** của từng ca trong `step08_1Hardening.test.ts`:
- `R01–R03`: Single-use retry grant, tranh chấp 2 Worker consume grant, incident Attempt 1 không sửa Attempt 2.
- `R04–R06`: Exact scoped quota refund (B fail không giảm channel A), cooldown xuyên 00:00 VN, đổi ngày/tháng & `limit = 0`.
- `R07–R09`: Stale Worker rejected sau sweep, strict transport classification (`HTTP 403/400/401` -> `unknown_result`), Emergency Stop sau acquire.
- `R10`: Callback `reverifyBeforeSend` trả false (kiểm tra đường abort runner; bản integration sửa post/thu hồi approval/tắt kênh thật nay được kiểm chứng ở `F05`!).
- `R11`: Tạm dừng kênh (`Email`/`Zalo`/`Facebook` pause -> 0 calls) — *(KHÔNG phải Browser; Browser ledger/CAS/rollback được kiểm chứng tại `R13 & R14`, `F06`, `F06-2`, `F07-2`!)*.
- `R12`: Production thiếu `DATABASE_URL` hoặc DB lỗi -> fail-closed (0 calls, không fallback RAM) — *(KHÔNG phải Browser!)*.
- `R13 & R14`: Browser `/result` sau hết hạn lease & lỗi đọc DB fail-closed (`503`).
- `R15–R19`: Periodic recovery sau crash trước lease expiry (`R15`), DTO redaction (`R16`), 2 occurrence hợp lệ vs đổi sender (`R17` — bản có real snapshot digest drift nằm ở `F04-2`), note-only bị chặn & `cancelled` terminal (`R18`), HTTP flow `/reconcile -> /authorize-retry -> /execute-retry` (`R19` — bản tách biệt simulation & real mock transport nằm ở `F07` & `F07-2`).

---

## 4. Kết quả Build, Typecheck & Full Regression (B05–B08.2)

### Build & Typecheck (3 khối)
- `backend`: `npm run typecheck` **PASS (exit 0)** | `npm run build` **PASS (exit 0)**
- `worker`: `npm run typecheck` **PASS (exit 0)** | `npm run build` **PASS (exit 0)**
- `frontend`: `npm run typecheck` **PASS (exit 0)** | `npm run build` **PASS (1806 modules, exit 0)**

### Full Backend Vitest (`npm test` — 14/14 files PASS)
- **Tổng:** `191 passed | 6 skipped | 0 failed (197 total)`
  1. `test/step08_2Hardening.test.ts` — **13 passed**
  2. `test/step08_1Hardening.test.ts` — **18 passed**
  3. `test/step08IncidentControl.test.ts` — **10 passed**
  4. `test/step07_4aHotfix.test.ts` — **7 passed**
  5. `test/step07_4Hardening.test.ts` — **15 passed**
  6. `test/step07_3Hardening.test.ts` — **15 passed**
  7. `test/step07_2IntegrationAndVerification.test.ts` — **8 passed**
  8. `test/step07_1ReviewFixes.test.ts` — **20 passed**
  9. `test/step07ApprovalAndVerification.test.ts` — **7 passed**
  10. `test/step06PolicyEngine.test.ts` — **21 passed**
  11. `test/facebookMarketingManager.test.ts` — **25 passed**
  12. `test/step05Sandbox.test.ts` — **16 passed**
  13. `test/zaloPersonalize.test.ts` — **12 passed**
  14. `test/api.test.ts` — **4 passed | 6 skipped**

### Phân loại trung thực PASS / MOCK / SKIPPED / BLOCKED / NOT APPLICABLE
- **PASS:** 191 ca tự động trên local (PGlite WASM PostgreSQL SQL + Express Supertest + mock adapters) và build/typecheck 3 khối.
- **MOCK:** Toàn bộ transport ngoài (SMTP, Zalo zca-js, Meta Graph API, YouTube, TikTok, Browser CLI) chạy cô lập bằng mock/override — **0 gói tin gửi ra ngoài**.
- **SKIPPED:** 6 ca yêu cầu PostgreSQL ngoài có sẵn từ trước trong `backend/test/api.test.ts`.
- **BLOCKED:**
  1. **PostgreSQL 16 TCP thật đa tiến trình (multi-process row-lock contention):** Máy Windows local không cài `psql`/`postgres`. PGlite WASM chỉ chạy nối tiếp 1 tiến trình, **KHÔNG tương đương** kiểm thử cạnh tranh nhiều OS process trên PG16 TCP thật.
  2. **Docker Sandbox & Playwright E2E (`127.0.0.1:4100`):** Máy Windows local không cài Docker Engine.
- **NOT APPLICABLE:**
  - **Tính đơn giá VNĐ cho từng lượt gửi/đăng của 6 kênh:** Cơ chế trừ/hoàn `monthlyBudgetVnd` + `estimatedCostVnd` đã được bảo vệ nguyên tử khi cấu hình có sẵn, nhưng dự án chưa có bảng đơn giá VNĐ theo từng tin nhắn/bài đăng của 6 kênh (không bịa đơn giá).

---

## 5. Giới hạn & Rủi ro còn tồn tại
1. **Không tuyên bố provider-side exactly-once:** Với các nhà cung cấp không hỗ trợ idempotency key (SMTP, Zalo, Meta Graph, YouTube, TikTok, Browser), lỗi mạng/timeout sau khi request đã rời tiến trình chỉ được chuyển `unknown_result` + giữ reservation + cấm tự retry mù; xác minh thực tế phụ thuộc bằng chứng đối soát.
2. **Xác minh thực tế trên PG16 TCP đa tiến trình & Docker/Playwright:** Vẫn ở trạng thái **BLOCKED** trên máy local, cần chạy trên staging trước khi đóng gate production.
3. **Chưa tự đóng gate B08:** Toàn bộ hồ sơ dừng lại ở commit local chờ review độc lập trước khi quyết định mở B09.
