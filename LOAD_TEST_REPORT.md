# Báo cáo Thử tải 30 việc nhỏ cùng lúc (SocGO AI)

## Kết quả Thử tải — Pha `before` (10:58:13 13/12/2026)
- **Mục tiêu:** 30 phiếu nhỏ đồng thời (6 phòng: Marketing, CSKH, Sales, Tech, Tìm khách, Báo cáo) · DRY_RUN an toàn
- **Thời gian tạo đồng loạt 30 phiếu:** `2827 ms` (lỗi trùng mã khi tạo đồng loạt: `16`)
- **Tổng thời gian hoàn tất:** **302 giây** (5.0 phút)
- **Thời gian chờ trung bình trước khi nhận:** `79 giây` (P95: `140 giây`)
- **Thời gian xử lý trung bình mỗi phiếu:** `14 giây` (P95: `28 giây`)
- **Số việc chạy song song tối đa ghi nhận:** `6`
- **Kết quả phiếu:** Đạt `25/30` · Lỗi/Chặn `2` · Treo/Chưa xong `3` · Làm lại `3`
- **Phân bổ lượt chạy AI:** claude: +28 lượt · codex: +0 lượt · gemini: +0 lượt · flow: +0 lượt · happywan: +0 lượt · antigravity: +0 lượt
- **Độ trễ API trong lúc tải:** TB `164 ms` · P95 `560 ms` · Lỗi 5xx/502: `16` (500 POST /api/tasks (235ms); 500 POST /api/tasks (241ms); 500 POST /api/tasks (267ms))

## Kết quả Thử tải — Pha `after` (11:07:16 13/12/2026)
- **Mục tiêu:** 30 phiếu nhỏ đồng thời (6 phòng: Marketing, CSKH, Sales, Tech, Tìm khách, Báo cáo) · DRY_RUN an toàn
- **Thời gian tạo đồng loạt 30 phiếu:** `706 ms` (lỗi trùng mã khi tạo đồng loạt: `0`)
- **Tổng thời gian hoàn tất:** **302 giây** (5.0 phút)
- **Thời gian chờ trung bình trước khi nhận:** `59 giây` (P95: `100 giây`)
- **Thời gian xử lý trung bình mỗi phiếu:** `14 giây` (P95: `25 giây`)
- **Số việc chạy song song tối đa ghi nhận:** `5`
- **Kết quả phiếu:** Đạt `26/30` · Lỗi/Chặn `2` · Treo/Chưa xong `2` · Làm lại `2`
- **Phân bổ lượt chạy AI:** claude: +28 lượt · codex: +0 lượt · gemini: +0 lượt · flow: +0 lượt · happywan: +0 lượt · antigravity: +0 lượt
- **Độ trễ API trong lúc tải:** TB `179 ms` · P95 `626 ms` · Lỗi 5xx/502: `0`

## Kết quả Thử tải — Pha `buoc-a-b` (11:33:25 13/12/2026)
- **Mục tiêu:** 30 phiếu nhỏ đồng thời (6 phòng: Marketing, CSKH, Sales, Tech, Tìm khách, Báo cáo) · DRY_RUN an toàn
- **Thời gian tạo đồng loạt 30 phiếu:** `805 ms` (lỗi trùng mã khi tạo đồng loạt: `0`)
- **Tổng thời gian hoàn tất:** **241 giây** (4.0 phút)
- **Thời gian chờ trung bình trước khi nhận:** `27 giây` (P95: `39 giây`)
- **Thời gian xử lý trung bình mỗi phiếu:** `4 giây` (P95: `9 giây`)
- **Số việc chạy song song tối đa ghi nhận:** `9`
- **Kết quả phiếu:** Đạt `1/30` · Lỗi/Chặn `27` · Treo/Chưa xong `2` · Làm lại `2`
- **Phân bổ lượt chạy AI:** claude: +27 lượt · codex: +0 lượt · gemini: +3 lượt · flow: +0 lượt · happywan: +0 lượt · antigravity: +0 lượt
- **Độ trễ API trong lúc tải:** TB `239 ms` · P95 `772 ms` · Lỗi 5xx/502: `0`

## Kết quả Thử tải — Pha `with-openai-paid` (11:43:20 13/12/2026)
- **Mục tiêu:** 30 phiếu nhỏ đồng thời (6 phòng: Marketing, CSKH, Sales, Tech, Tìm khách, Báo cáo) · DRY_RUN an toàn
- **Thời gian tạo đồng loạt 30 phiếu:** `629 ms` (lỗi trùng mã khi tạo đồng loạt: `0`)
- **Tổng thời gian hoàn tất:** **39 giây** (0.7 phút)
- **Thời gian chờ trung bình trước khi nhận:** `27 giây` (P95: `39 giây`)
- **Thời gian xử lý trung bình mỗi phiếu:** `4 giây` (P95: `19 giây`)
- **Số việc chạy song song tối đa ghi nhận:** `8`
- **Kết quả phiếu:** Đạt `1/30` · Lỗi/Chặn `29` · Treo/Chưa xong `0` · Làm lại `0`
- **Phân bổ lượt chạy AI:** claude: +25 lượt · codex: +0 lượt · gemini: +3 lượt · flow: +0 lượt · happywan: +0 lượt · antigravity: +0 lượt
- **Độ trễ API trong lúc tải:** TB `339 ms` · P95 `594 ms` · Lỗi 5xx/502: `0`
