# Vận hành đa AI, chịu tải cao và chuẩn xuất tệp/PDF ra khung chat

Tài liệu đúc kết từ đợt kiểm thử chịu tải 30–100 phiếu và xử lý triệt để dự án `PRJ-017` (`SG-057`, `SG-058`, `SG-060`) ngày 13/12/2026 để AI CEO và tất cả các phòng ban **không lặp lại lỗi cũ**.

---

## 1. Thứ tự ưu tiên AI & chống nghẽn hàng đợi (CEO & Worker)

- **Thứ tự dự phòng chuẩn:** `Claude (VPS)` → `ChatGPT (OpenAI API)` → `Gemini (tự dò model mới nhất: Gemini 4 / 3.8 Flash / 3.5 Flash Lite)`.
- **Không đánh `BLOCKED` oan khi chạm hạn mức tạm thời:** Nếu Claude hết hạn tuần hoặc Gemini chạm 429 RPM, Worker tự giữ phiếu ở `QUEUED` và giãn nhịp chạy tiếp — tuyệt đối không chặn phiếu.
- **Tránh nghẽn đầu hàng đợi (Head-of-line blocking):** Khi Claude trên VPS đang hết hạn tuần và máy PC Antigravity đang tắt, Worker **tự bỏ qua phiếu `code` (`codeFallback = false`)** để nhường đường cho ChatGPT và Gemini xử lý hết các phiếu Marketing, CSKH, Sales, Tìm khách, Báo cáo.
- **Phân loại phiếu Tech không sửa code:** Khi AI CEO tạo phiếu cho phòng Tech chỉ để rà soát / lập checklist dạng văn bản (không đụng mã nguồn), **không ghi cụm từ `"sửa code"`** vào tiêu đề/mục tiêu để tránh bị hệ thống phân loại nhầm sang `WAITING_ANTIGRAVITY`.
- **Phân biệt Gói Web và API Billing:** Gói thuê bao web (`ChatGPT Plus`, `Google AI Ultra`) **không dùng chung hạn mức với API Key**. Khi báo lỗi hết credit hoặc `Free tier`, cần nhắc Giám đốc kiểm tra Billing của OpenAI Platform / Google AI Studio (và đặt giới hạn chi tiêu tháng, tắt `Auto-reload` không giới hạn).

---

## 2. Chuẩn tải file & xuất PDF / tài liệu ra khung chat CEO (`PRJ-017`)

- **Dung lượng & tên file tiếng Việt:** API tải lên (`/api/uploads`) hỗ trợ tối đa **50MB/tệp** (tối đa 10 tệp/lần), tự động chuẩn hóa tên file UTF-8 tiếng Việt (tránh vỡ dấu `latin1`), và trả thông báo tiếng Việt rõ ràng khi vượt giới hạn.
- **Luôn lưu và trả đầy đủ URL `/uploads/...`:**
  - Khi Giám đốc gửi tệp hoặc nhân sự AI nộp kết quả (PDF, Word, Excel, ảnh, video), **bắt buộc lưu đường dẫn đầy đủ `/uploads/<companyId>/...`** vào `output_files` và `attachments`, không chỉ ghi tên file dạng chữ.
  - Khi AI CEO trả lời hoặc gửi báo cáo nghiệm thu (`ceo/reply`, `ceo/review-batch`), hệ thống tự động thu thập mọi đường dẫn `/uploads/...` và tệp đầu ra của dự án liên quan để đính kèm ngay vào tin nhắn.
- **Hiển thị trực tiếp trên khung chat (`OutputMedia`):** Mọi tệp `.pdf`, `.docx`, `.xlsx`, `.pptx`, `.csv`, `.zip` đều tự động hiện **thẻ tài liệu có 2 nút `Xem` và `Tải về`** ngay trên màn hình chat CEO.

---

## 3. Quy chuẩn kỹ thuật chống lặp lỗi (Phòng Tech / Frontend / BA)

- **Chống lỗi HTTP 500 trùng mã `SG-xxx` khi tạo hàng loạt:** Sinh mã phiếu trong PostgreSQL luôn dùng khóa tuần tự `pg_advisory_xact_lock(hashtext('tasks_code_' || company_id))` trong transaction (đã kiểm chứng tạo 100 phiếu đồng loạt trong 1,5 giây · 0 lỗi).
- **Không chặn oan phiếu `code` mức Đỏ đã duyệt:** Trong `classifyNonWorkerTask`, phiếu `task_category = 'code'` được miễn `manual-guard` vì đã có cổng duyệt ở bước `claimTask` trước khi thực thi.
- **Chống treo mồ côi `IN_PROGRESS`:** Nếu vòng lặp nhận việc bỏ qua phiếu vừa trả về hàng đợi (trong cửa sổ 15 giây), **bắt buộc gọi `releaseTask`** để trả trạng thái DB về `QUEUED` ngay lập tức.

---

## 4. Chuẩn nghiệp vụ hoàn thành dự án chiến dịch Zalo / Email (Lệnh Giám đốc 13/12/2026)

- **Tuyệt đối KHÔNG báo dự án `100% · Xong` khi chiến dịch mới khởi tạo hoặc đang gửi dở** (vd mới gửi `1/15` bạn bè Zalo).
- **Điều kiện hoàn thành thật:**
  1. Phiếu chạy chiến dịch Zalo / Email giữ nguyên trạng thái **`IN_PROGRESS` (Đang chạy)** trong suốt thời gian hệ thống đang giãn nhịp gửi tin.
  2. Chỉ khi chiến dịch đã gửi **ĐỦ toàn bộ danh sách người nhận** (vd `15/15` = 100%, `status = completed`), hệ thống mới tự động chốt phiếu → `COMPLETED`, chốt dự án → `done`, và gửi **Báo cáo số liệu thực tế** vào khung chat AI CEO:
     - Tài khoản thực hiện (đúng tài khoản Giám đốc chỉ định, vd `Hải Socgo`).
     - Tổng số người nhận đã gửi (`15/15`).
     - Số người **gửi thành công** & số lượt **lỗi / không gửi được**.
     - Số người **đã phản hồi** (và số người **đã mở email** đối với chiến dịch Email).

---

## 5. Quy tắc vàng điều phối của AI CEO (13/12/2026)

- **Chính xác thời gian thực (Giờ Việt Nam UTC+7 `HH:mm`):** Luôn đối chiếu đúng giờ:phút hiện tại trước khi đề xuất deadline. **Tuyệt đối không đề xuất mốc giờ đã trôi qua** (vd đang 20:20 không được đề xuất *"trước 17h hôm nay"* — sau 17h phải đề xuất +1–2 tiếng tối nay hoặc sáng/chiều ngày mai).
- **Mặc định TẠO DỰ ÁN MỚI khi nhận lệnh ở "Toàn công ty":** Mọi yêu cầu mới (SĐT mới, email mới, đối tượng mới, nội dung mới) phải tạo dự án mới riêng biệt. **Chỉ gộp vào dự án cũ** khi: (1) Giám đốc nhắn trực tiếp trong phòng chat của dự án đó, (2) nhắc rõ mã `PRJ-xxx`, hoặc (3) nói rõ ý định gộp/sửa dự án/đổi deadline. Khi gộp, tuyệt đối không bỏ qua phiếu mới chỉ vì có phiếu cũ đã `COMPLETED` trùng tên.
- **Hỏi file / hỏi kết quả / hỏi tiến độ = TRA CỨU (`plan: null`):** Khi Giám đốc hỏi *"file PDF đâu"*, *"kết quả đâu"*, *"tiến độ sao rồi"* → trả lời trực tiếp kèm link `/uploads/...` từ tệp đầu ra của dự án, **không tạo phiếu "Tìm file PDF"**, không giao Antigravity cho việc dịch thuật, tài liệu, PDF hay tìm file.
- **Chiến dịch Tương tác nhóm Zalo phải minh bạch tên nhóm & đúng số lượng:**
  - Nếu Giám đốc chưa nêu rõ tên nhóm Zalo cụ thể → **liệt kê 5–8 nhóm phù hợp nhất** (kèm tên tài khoản & số thành viên từ `zalo_groups`) để anh chọn đúng nhóm, không được ghi chung chung *"một nhóm bạn bè đã chỉ định"*.
  - Chọn **đúng tài khoản Zalo** anh chỉ định (vd `Hải Socgo`), ưu tiên tài khoản còn hạn mức ngày nếu không chỉ định; tôn trọng đúng giới hạn số lượng người nhận (vd *"10 người"*); báo cáo hoàn thành luôn ghi rõ tên tài khoản + tên nhóm Zalo mục tiêu.

---

## 6. Chuẩn kỹ thuật & vận hành chống lỗi lặp lại cho toàn đội AI (13/12/2026)

- **Phê duyệt đồng nhất — không chặn cứng, không treo im lặng:** Mọi phiếu mức Đỏ (kể cả từ Mẫu việc) đều tạo bản ghi trong `approvals` để đi qua đúng cấu hình Giám đốc chọn (*Popup + hẹn giờ tự duyệt*, *Tự duyệt toàn bộ*, hoặc *Thủ công*), có bộ tự vá mỗi 10 giây cho phiếu mức đỏ bị thiếu bản ghi duyệt.
- **Tự hồi phục phiếu `REWORK` & tin nhắn `read`:** Bấm *Yêu cầu làm lại* hoặc *Tiếp tục dự án* tự động đẩy phiếu về `QUEUED` (Worker nhận cả `QUEUED` và `REWORK`); tin nhắn Giám đốc bị kẹt `read` quá 90 giây (do deploy/restart) tự hồi phục về `new` để AI CEO trả lời không sót tin.
- **Trích xuất Email / Zalo đa AI + dự phòng không phụ thuộc LLM:** Chạy theo chuỗi `Claude → ChatGPT → Gemini` và có bộ tách trực tiếp `Chủ đề / Nội dung` 0ms cho Email để không bao giờ kẹt `BLOCKED` khi Claude chạm hạn mức.
- **Realtime & trải nghiệm người dùng:** Luồng SSE `/api/events` bật `X-Accel-Buffering: no`, khung chat tự cuộn theo `lastMessageId` (không kẹt ở giới hạn 250 tin), nút *Nghe* dùng giọng nữ tiếng Việt `/api/ceo/tts` tách câu ngắn + tải trước song song, và 2 trang **Dự án ↔ Công việc** liên thông 2 chiều qua `TaskDetailDrawer` dùng chung.

## 7. Nâng cấp hệ thống & quy trình mới (14/12/2026)

- **Tương tác nhóm Zalo chuẩn thành viên nhóm (`group_members`) & tách ngữ cảnh luồng:**
  - Khi Giám đốc yêu cầu *tương tác nhóm / thành viên nhóm* → `worker` & `backend` chạy đúng chiến dịch loại `group`, gọi `getAllGroupMembers()` lấy thành viên thật trong đúng nhóm Zalo đã chỉ định (hỗ trợ *Nhắn tin riêng* và *Kết bạn*). **Cấm tuyệt đối** tự đổi sang nhóm khác nếu không tìm thấy tên nhóm khớp, và **cấm tuyệt đối** tự rơi về nhắn danh sách Bạn bè Zalo.
  - Lịch sử `recentMessages` gửi cho AI CEO đã được tách biệt hoàn toàn theo từng luồng (`Toàn công ty` chỉ đọc tin `Toàn công ty`, dự án nào chỉ đọc tin dự án đó) để không bị lẫn số lượng/yêu cầu từ dự án cũ.
- **Khai thác tự động Kho Email từ Danh bạ Đối Tác (22.471+ email sạch):**
  - Tự tách nhiều email/đối tác, lọc sạch rác (`noreply@`, `wixpress@`, đuôi ảnh…), phân loại tự động theo **12 nhóm ngành chuẩn × 63 Tỉnh/Thành × 3 Miền**, tự đồng bộ ngầm sau khi thêm/quét Website và có nút đồng bộ 1 chạm.
  - AI CEO nhận sẵn bảng thống kê email theo *Ngành × Tỉnh*; khi Giám đốc gọi *"gửi email cho N đối tác ngành X tại tỉnh/miền Y"* (không cần ghi sẵn `@`), hệ thống tự bốc từ Danh bạ Đối Tác/CRM (chống gửi trùng 7 ngày) và chạy ngay (khung giờ `00:00–23:59`).
  - Giao diện *Email → Lên chiến dịch* đã thiết kế lại 2 cột gọn (PC + Mobile), hỗ trợ **Lấy tất cả** (tối đa 25.000 email/chiến dịch, mặc định bật sẵn) tự chia lịch gửi dần theo trần ngày cho tới khi hoàn thành.
- **Khai thác tự động Kho SĐT di động từ Danh bạ Đối Tác cho Zalo (185.082+ SĐT):**
  - Tự lọc chỉ giữ **SĐT di động VN 10 số** (`03/05/07/08/09`), loại toàn bộ số máy bàn (`02x`) & tổng đài (`1800/1900`), ưu tiên đối tác `Có Zalo`, tự loại bạn bè cũ (khi kết bạn người lạ) và chống spam 14 ngày.
  - Hỗ trợ **Lấy tất cả** (tối đa 10.000 SĐT/chiến dịch, mặc định bật sẵn) tự chạy dần theo trần an toàn mỗi ngày (`20 kết bạn/ngày/nick`, `30 nhắn người lạ/ngày/nick`) tới khi hoàn thành.
  - AI CEO nhận sẵn thống kê SĐT di động theo *Ngành × Tỉnh* để lập chiến dịch Kết bạn / Nhắn người lạ bằng 1 câu lệnh.
- **Mạng xã hội (Facebook · TikTok · YouTube) tối giản & Lịch đăng liên thông Việc định kỳ:**
  - 3 mục **Facebook / TikTok / YouTube** chỉ lưu **Tên kênh + Link kênh** (không cấu hình OAuth/Token phức tạp). AI CEO luôn nhận sẵn danh sách link kênh đã lưu để truy cập và đăng bài đúng kênh.
  - Tách riêng **Kho nội dung** (`/social/posts` — bấm trực tiếp vào từng bài để xem ảnh/video, chỉnh sửa, sao chép hoặc hẹn giờ đăng) và **Lịch đăng** (`/social/schedule` — gồm *Lịch đang lên* đồng bộ 2 chiều với **Việc định kỳ** `/recurring` + bài hẹn giờ 1 lần, và *Lịch sử lịch đăng*). Khi lập lịch đăng định kỳ cho Mạng xã hội, dùng tiền tố `[MXH]` kèm nền tảng + tên kênh + link kênh để hiển thị đồng bộ ở cả 2 trang.
