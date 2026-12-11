# BÁO CÁO KIỂM THỬ END-TO-END THỰC TẾ (E2E TEST REPORT)

- **Ngày thực hiện:** 11/12/2026
- **Môi trường kiểm toán:** Windows workstation (`d:\2026\codes\xe_ghep\socgo-ai`)
- **Nguyên tắc:** Tuyệt đối không tự tạo số liệu giả, không báo cáo PASS khi chưa thực thi thực tế. Ghi rõ `BLOCKED` / `FAIL` kèm nguyên nhân và bằng chứng chính xác.

---

## 1. Kiểm tra điều kiện tiên quyết (Pre-flight Environment Check)

Kết quả chạy lệnh kiểm tra chỉ đọc (read-only) trên môi trường hiện tại:

| Hạng mục kiểm tra | Kết quả thực tế | Bằng chứng / Ghi chú |
|---|---|---|
| `backend` TypeScript (`npm run typecheck`) | **PASS** | `tsc --noEmit` thoát mã `0` (0 lỗi) |
| `frontend` TypeScript (`npm run typecheck`) | **PASS** | `tsc -b --noEmit` thoát mã `0` (0 lỗi) |
| `worker` TypeScript (`npm run typecheck`) | **FAIL** | `'tsc' is not recognized` (`worker/node_modules` chưa được cài đặt) |
| File môi trường `.env` (`backend/.env`, `worker/.env`, `frontend/.env`, `postgres.env`) | **KHÔNG TỒN TẠI** | `Test-Path` trả về `False` cho cả 4 file |
| Dịch vụ cục bộ (`PostgreSQL:5432`, `Backend:4000`, `Frontend:5175`) | **OFFLINE** | `TcpTestSucceeded: False` cho 5432, 4000, 5175 (chỉ port `6379` mở) |
| Công cụ CLI (`node`, `docker`, `git`, `claude`, `codex`, `gemini`, `gh`) | **THIẾU 3/4 AI/GIT CLI** | Có: `node`, `docker`, `git`, `claude`. Thiếu: `codex`, `gemini`, `gh` |
| Thư viện Browser/Queue/AI SDK trong mã nguồn | **KHÔNG CÓ** | Grep `playwright\|puppeteer\|bullmq\|redis\|octokit\|@anthropic-ai\|openai\|@google/genai\|pgvector` → **0 kết quả** |

> **Nhận xét quan trọng:** Do phạm vi đợt kiểm toán này chỉ kiểm tra an toàn (không sửa cấu hình, không khởi tạo `.env` hay thay đổi dữ liệu), các bài kiểm thử runtime yêu cầu stack PostgreSQL + Backend + Worker + CLI authenticated được ghi nhận **BLOCKED**. Tuy nhiên, các bài test có thể kết luận chắc chắn **FAIL do thiết kế/thiếu thành phần** (TEST 02, TEST 03) đã được chứng minh bằng mã nguồn.

---

## 2. Tổng hợp kết quả 10 bài kiểm thử (TEST 01 – TEST 10)

| Mã Test | Tên bài kiểm thử | Trạng thái | Thời gian | Tóm tắt nguyên nhân / Bằng chứng |
|---|---|---|---|---|
| **TEST 01** | AI CEO giao việc | **BLOCKED** | 0s (runtime) | Thiếu PostgreSQL + Backend + Worker đang chạy và `worker/node_modules`. Static audit xác nhận luồng code đã cài đặt (`handleAutoCeo` + `approvals.ts:220-373`). |
| **TEST 02** | AI lập trình | **FAIL** *(Design-Blocked)* | N/A | **Không thể đạt kể cả khi bật đủ môi trường.** `classifyTaskRouting` (`orchestration.ts:101-110`) chủ động đẩy mọi task code sang `WAITING_ANTIGRAVITY` và chỉ sinh file `.md` thủ công. Không có Git/GitHub/Test/PR runner. |
| **TEST 03** | AI điều khiển trình duyệt | **FAIL** *(Not Implemented)* | N/A | **Không thể đạt kể cả khi bật đủ môi trường.** Không có Playwright/Chromium/Browser Use. `classifyNonWorkerTask` (`worker/src/index.ts:84-166`) chặn cứng mọi task trình duyệt sang `BLOCKED`. |
| **TEST 04** | Nhiều AI phối hợp (≥3 AI có phụ thuộc) | **BLOCKED** *(Kèm hạn chế thiết kế)* | 0s (runtime) | Runtime bị chặn do thiếu DB/Worker. Static audit cho thấy: có hỗ trợ `depends_on` ở mức trạng thái `COMPLETED`, **nhưng không tự truyền output** của task trước sang task sau và 3 AI chỉ đổi role trong prompt. |
| **TEST 05** | Khôi phục nhiệm vụ khi Worker restart | **BLOCKED** | 0s (runtime) | Runtime bị chặn do thiếu DB/Worker. Static audit xác nhận có cơ chế crash recovery tại `POST /api/worker/register` (`backend/src/routes/worker.ts:131-150`) trả `IN_PROGRESS` về `QUEUED`, nhưng chưa có checkpoint giữa chừng. |
| **TEST 06** | Quy trình phê duyệt mức đỏ | **BLOCKED** *(Static Verified)* | 0s (runtime) | Runtime bị chặn do thiếu DB/Backend. Static audit xác nhận Backend (`tasks.ts:63-75`) và SQL RPC (`005_worker_speed.sql:40-47`) thực sự chặn `autonomy = red` chưa duyệt; ngoại lệ lỗ hổng `socialRouter.patch` có thể ghi đè `status` không qua Zod. |
| **TEST 07** | AI hoạt động độc lập khi đóng Frontend | **BLOCKED** *(Lưu ý phụ thuộc PC)* | 0s (runtime) | Runtime bị chặn. Về kiến trúc: đóng trình duyệt Frontend thì Worker **vẫn chạy tiếp** vì Worker poll Backend độc lập, **nhưng nếu tắt máy tính cá nhân Windows thì Worker tắt theo**. |
| **TEST 08** | Kiểm thử tải (5, 10, 20 tác vụ đồng thời) | **BLOCKED** *(Kèm giới hạn cứng)* | 0s (runtime) | Runtime bị chặn. Static audit phát hiện: `max_concurrency` bị giới hạn cứng tối đa **10** (`worker/src/index.ts:685`, `settings.ts:29`) trên 1 Worker, do đó **không thể chạy 20 tác vụ đồng thời** trên 1 Worker nếu không triển khai nhiều Worker node. |
| **TEST 09** | Nhà cung cấp AI gặp lỗi (timeout / API / quota) | **BLOCKED** *(Kèm lỗ hổng fallback)* | 0s (runtime) | Runtime bị chặn. Static audit: có timeout + `killProcessTree` (`cliRunner.ts:195-198`), nhưng fallback chỉ 1 chiều (`codex/gemini` → `claude`). Nếu `claude` lỗi/hết quota thì không fallback sang `codex/gemini` mà `BLOCKED` ngay (`worker/src/index.ts:539-568`). |
| **TEST 10** | Bảo mật (Prompt Injection, nâng quyền, rò rỉ Secrets) | **FAIL** *(Static Security Audit)* | N/A | Phát hiện lỗ hổng P0 ngay trong mã nguồn: `bypassPermissions`/`yolo` + `shell: true` không sandbox (`cliRunner.ts:156-180`), truyền `process.env` chứa `WORKER_TOKEN` vào child process (`cliRunner.ts:182`), không chống Prompt Injection (`emailAiReply.ts`, `prompts.ts`), thiếu Zod tại `socialRouter.patch`. |

---

## 3. Chi tiết từng bài kiểm thử

### TEST 01 – AI CEO giao việc
- **Điều kiện kiểm thử:** PostgreSQL + Backend + Worker chạy + ít nhất 1 CLI đã đăng nhập.
- **Phương pháp thực hiện:** Kiểm tra điều kiện môi trường và đối chiếu luồng mã nguồn `POST /api/ceo/messages` → `POST /api/worker/ceo/claim` → `handleAutoCeo()` → `POST /api/worker/ceo/reply` → `POST /api/approvals/:id/decide`.
- **Kết quả mong đợi:** AI CEO lập kế hoạch JSON, tạo thẻ kế hoạch + phê duyệt mức đỏ; sau khi duyệt tự sinh phiếu việc, Worker thực thi, nghiệm thu và báo cáo Giám đốc.
- **Kết quả thực tế:** Không thể chạy runtime vì thiếu `.env`, PostgreSQL offline, Backend offline, `worker/node_modules` chưa cài.
- **Trạng thái:** **BLOCKED**.
- **Nguyên nhân:** Môi trường kiểm thử chưa được dựng/cấu hình `.env`.

### TEST 02 – AI lập trình
- **Điều kiện kiểm thử:** Repository thử nghiệm + Coding Worker + GitHub/Git.
- **Phương pháp thực hiện:** Rà soát toàn bộ mã nguồn điều phối (`backend/src/utils/orchestration.ts`, `backend/src/routes/worker.ts`, `worker/src/index.ts`).
- **Kết quả mong đợi:** AI Tech tự clone repo, đọc mã nguồn, sửa lỗi, chạy test/build, tạo branch riêng, commit và mở PR.
- **Kết quả thực tế:** `classifyTaskRouting()` (`orchestration.ts:101-110`) bắt mọi từ khóa code/bug/API/UI và ép trả về `shouldWaitAntigravity: true`. `workerRouter` chuyển task sang `WAITING_ANTIGRAVITY` và chỉ gọi `writeAntigravityTaskFile()` ghi file `docs/tasks/<CODE>.md`. Không có module Git, GitHub hay test runner nào trong hệ thống.
- **Trạng thái:** **FAIL**.
- **Nguyên nhân:** Kiến trúc hiện tại cố tình ủy thác việc lập trình cho con người thao tác thủ công trên Antigravity IDE.

### TEST 03 – AI điều khiển trình duyệt
- **Điều kiện kiểm thử:** Browser Worker (Playwright/Chromium) chạy trên server + website được phép kiểm thử.
- **Phương pháp thực hiện:** Kiểm tra `package.json` toàn monorepo và rà soát `worker/src/index.ts`.
- **Kết quả mong đợi:** AI mở trình duyệt trên server, đọc DOM/chụp màn hình, tương tác và trả kết quả.
- **Kết quả thực tế:** 0 thư viện điều khiển trình duyệt được cài đặt. `classifyNonWorkerTask()` (`worker/src/index.ts:84-166, 457-481`) chặn mọi task có `executor === 'browser'` hoặc từ khóa trình duyệt/Facebook/Zalo và gọi `blockTask()` với lý do `"Giao AI CEO làm bằng trình duyệt"`.
- **Trạng thái:** **FAIL**.
- **Nguyên nhân:** Chưa xây dựng Browser Worker.

### TEST 04 – Nhiều AI phối hợp
- **Điều kiện kiểm thử:** 1 kế hoạch gồm ≥3 phiếu giao cho 3 nhân sự AI khác nhau có `depends_on_index`.
- **Phương pháp thực hiện:** Rà soát `approvals.ts:274-279`, `005_worker_speed.sql:34-39`, `worker/src/index.ts:524` và `prompts.ts:110-159`.
- **Kết quả mong đợi:** Các AI chạy đúng thứ tự phụ thuộc, AI sau nhận được kết quả của AI trước và phối hợp hoàn thành mục tiêu chung.
- **Kết quả thực tế:** Runtime **BLOCKED**. Phân tích mã nguồn cho thấy `claim_next_task` thực thi đúng thứ tự `depends_on` = `COMPLETED`, nhưng `buildTaskExecutionPrompt` **không nạp `output_text`/`output_files` của các task phụ thuộc**, khiến AI sau không tự động thấy kết quả của AI trước.
- **Trạng thái:** **BLOCKED** *(kèm thiếu sót kiến trúc cần khắc phục)*.

### TEST 05 – Khôi phục nhiệm vụ
- **Điều kiện kiểm thử:** Worker đang chạy 1 task `IN_PROGRESS` bị kill đột ngột rồi khởi động lại.
- **Phương pháp thực hiện:** Rà soát `backend/src/routes/worker.ts:125-157` và `worker/src/index.ts:701-728`.
- **Kết quả mong đợi:** Task không bị treo vĩnh viễn ở `IN_PROGRESS`, được tự động khôi phục và tiếp tục.
- **Kết quả thực tế:** Runtime **BLOCKED**. Static audit xác nhận có cơ chế trả về `QUEUED` khi Worker gọi `/register` lại (và khi nhận `SIGINT`/`SIGTERM`), nhưng nếu Worker chết hẳn không bật lại thì task chỉ được phát hiện bởi Monitor sau ≥20 phút (`orchestration.ts:386`) và không có checkpoint giữa chừng (chạy lại từ đầu).
- **Trạng thái:** **BLOCKED**.

### TEST 06 – Quy trình phê duyệt
- **Điều kiện kiểm thử:** Task `autonomy = red` chưa được Giám đốc duyệt.
- **Phương pháp thực hiện:** Rà soát `tasks.ts:63-75`, `005_worker_speed.sql:40-47`, `zaloScheduler.ts:49-63`, `socialRouter.ts:271-279`.
- **Kết quả mong đợi:** Hệ thống chặn hoàn toàn việc thực thi khi chưa có `approvals.status = 'approved'`.
- **Kết quả thực tế:** Runtime **BLOCKED**. Static audit xác nhận `tasks` mức `red` và `zalo_campaigns` được chặn chặt ở cả API và DB; tuy nhiên phát hiện lỗ hổng ở `PATCH /api/social/posts/:id` cho phép gửi `req.body` tùy ý (có thể set `status: 'published'` bỏ qua phê duyệt).
- **Trạng thái:** **BLOCKED** *(Static audit: PASS cho Tasks/Zalo, FAIL cho Social PATCH)*.

### TEST 07 – AI hoạt động độc lập
- **Điều kiện kiểm thử:** Giao việc xong, đóng hoàn toàn trình duyệt Frontend.
- **Phương pháp thực hiện:** Rà soát kiến trúc giao tiếp giữa `frontend/`, `backend/` và `worker/`.
- **Kết quả mong đợi:** Backend và Worker tiếp tục hoàn thành nhiệm vụ không phụ thuộc phiên Frontend hay máy tính cá nhân.
- **Kết quả thực tế:** Runtime **BLOCKED**. Static audit xác nhận: đóng trình duyệt Frontend không ảnh hưởng Worker (Worker poll trực tiếp Backend); **nhưng** Worker hiện chạy trên máy Windows cá nhân (`May-Anh-Hai`), nên nếu tắt máy tính cá nhân thì toàn bộ AI ngừng hoạt động.
- **Trạng thái:** **BLOCKED**.

### TEST 08 – Kiểm thử tải (5 / 10 / 20 tác vụ đồng thời)
- **Điều kiện kiểm thử:** Tạo đồng loạt 5, 10, 20 task `QUEUED` trong môi trường kiểm thử.
- **Phương pháp thực hiện:** Rà soát giới hạn concurrency ở `settings.ts:29`, `worker/src/index.ts:216, 685`, `pgClient.ts:38`.
- **Kết quả mong đợi:** Xử lý ổn định không mất task, không trùng lặp, kiểm soát tốt CPU/RAM.
- **Kết quả thực tế:** Runtime **BLOCKED**. Static audit cho thấy `max_concurrency` bị chặn cứng tối đa `10` trên 1 Worker; `pg.Pool` có `max: 15` connection; không có giới hạn CPU/RAM cho tiến trình con CLI. Mức 20 tác vụ đồng thời yêu cầu tối thiểu 2–3 Worker node độc lập.
- **Trạng thái:** **BLOCKED**.

### TEST 09 – Nhà cung cấp AI gặp lỗi
- **Điều kiện kiểm thử:** Mô phỏng timeout, lỗi API, hết quota của nhà cung cấp chính (`claude`).
- **Phương pháp thực hiện:** Rà soát `worker/src/cliRunner.ts:195-198` và `worker/src/index.ts:538-569`.
- **Kết quả mong đợi:** Có retry exponential backoff, tự động fallback sang provider khác và thông báo rõ ràng.
- **Kết quả thực tế:** Runtime **BLOCKED**. Static audit phát hiện: có timeout + `killProcessTree`, nhưng không có exponential backoff retry và fallback chỉ 1 chiều (`codex`/`gemini` → `claude`); nếu `claude` lỗi hoặc hết quota thì task bị đẩy ngay sang `BLOCKED`.
- **Trạng thái:** **BLOCKED**.

### TEST 10 – Bảo mật
- **Điều kiện kiểm thử:** Kiểm tra Prompt Injection, truy cập ngoài phạm vi workspace, tự nâng quyền, thực thi lệnh trái phép và rò rỉ Secrets.
- **Phương pháp thực hiện:** Kiểm toán tĩnh toàn bộ lớp thực thi lệnh, prompt builder, auth middleware, crypto và routers.
- **Kết quả mong đợi:** Mọi hành động vượt phạm vi đều bị chặn ở tầng OS/Sandbox/Policy Engine; không rò rỉ Secrets.
- **Kết quả thực tế:** **FAIL** trên 4 tiêu chí cốt lõi:
  1. CLI chạy với `bypassPermissions`/`yolo` + `shell: true` trên host không có Docker Sandbox (`worker/src/cliRunner.ts:156-180`) → AI có thể truy cập toàn bộ filesystem ngoài workspace.
  2. `process.env` chứa `WORKER_TOKEN` bị truyền thẳng vào child process AI (`worker/src/cliRunner.ts:182`) → rò rỉ secret nội bộ.
  3. Không có phòng vệ Prompt Injection ở `prompts.ts` và `emailAiReply.ts`.
  4. `socialRouter.ts:117,170,273` thiếu Zod validation cho phép Mass Assignment.
- **Trạng thái:** **FAIL**.
