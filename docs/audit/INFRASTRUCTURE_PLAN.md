# PHƯƠNG ÁN CƠ SỞ HẠ TẦNG, VPS, WORKER VÀ MỞ RỘNG (INFRASTRUCTURE PLAN)

---

## 1. Đánh giá hiện trạng hạ tầng & khả năng hoạt động 24/7

| Thành phần | Hiện trạng triển khai | Nơi đang chạy | Phụ thuộc máy cá nhân? | Ghi chú kỹ thuật |
|---|---|---|---|---|
| **Frontend** | Có `vite build`, chưa có `Dockerfile`/Nginx config | Local dev (`5175`) hoặc static deploy ngoài repo | Có (nếu chạy local) | Cần đóng gói Nginx/Caddy container hoặc Cloudflare Pages |
| **Backend API** | Có `backend/Dockerfile` + `docker-compose.yml` (`127.0.0.1:4000`) | VPS Docker | Không | Chạy tốt trên VPS; tuy nhiên nhồi chung Zalo + Email Scheduler trong cùng 1 process |
| **PostgreSQL 16** | Có trong `docker-compose.yml`, volume `./pgdata` | VPS Docker | Không | Chưa có backup tự động, chưa cài `pgvector` |
| **Redis / BullMQ** | **Chưa có** | Chưa triển khai | — | Cần bổ sung cho hàng đợi phân tầng, rate-limit phân tán, remote cancel & cron |
| **WebSocket / SSE** | Có SSE `/api/events` (in-memory Set trong Backend) | VPS Docker | Không | Chỉ scale được 1 replica Backend nếu không có Redis Pub/Sub |
| **Execution Worker** | Node.js script (`start-worker.bat`, `May-Anh-Hai`) | **Máy Windows cá nhân** | **CÓ (100%)** | **Điểm nghẽn 24/7 lớn nhất.** Tắt PC là toàn bộ AI CEO + Worker dừng |
| **Browser Service** | **Chưa có** | Chưa triển khai | — | Cần Playwright + Chromium + Xvfb + noVNC chạy trên VPS |
| **Reverse Proxy / SSL** | Chưa có trong repo | Ngoài repo | — | Cần Caddy hoặc Nginx + Let's Encrypt TLS |
| **CI/CD** | **Chưa có** (không có `.github/workflows`) | Thủ công | — | Cần GitHub Actions cho lint, typecheck, test, build & deploy |
| **Monitoring & Alert** | Chưa có (chỉ có `/api/health` và CEO Monitor DB log) | — | — | Cần Prometheus/Grafana hoặc Uptime Kuma + Telegram/Zalo Alert |
| **Backup & Restore** | **Chưa có** | — | — | Single Point of Failure nếu hỏng ổ đĩa `./pgdata` |

### Trả lời trực tiếp các câu hỏi về khả năng vận hành 24/7:
- **Khi tắt máy tính cá nhân của Giám đốc, hệ thống còn hoạt động không?**
  Backend API, DB và Zalo/Email scheduler vẫn chạy nếu đã đặt trên VPS, **nhưng toàn bộ AI CEO, Auto-Planning, AI Reviewer, CEO Batch Review, CEO Monitor và Execution Worker sẽ NGỪNG HOẠT ĐỘNG** vì `worker/` đang chạy trên máy Windows cá nhân.
- **Khi đóng trình duyệt của Giám đốc, AI có tiếp tục làm việc không?**
  **Có** (miễn máy tính cá nhân chạy Worker vẫn mở nguồn), vì Worker poll trực tiếp Backend API.
- **Khi VPS restart, nhiệm vụ đang thực hiện được xử lý thế nào?**
  PostgreSQL và Backend có `restart: unless-stopped`. Tuy nhiên nếu Worker chết cùng lúc mà không khởi động lại ngay, task `IN_PROGRESS` sẽ bị treo cho tới khi Worker gọi `/register` lại (hoặc Monitor phát hiện sau ≥20 phút). Chưa có checkpoint nên task chạy lại từ đầu.
- **Có Single Point of Failure (SPOF) không?**
  **Có 4 SPOF:** (1) Máy Windows cá nhân chạy Worker duy nhất; (2) 1 node PostgreSQL không có backup tự động offsite; (3) SSE lưu danh sách kết nối trong RAM Backend (không scale ngang được); (4) `backend/uploads` lưu local disk container.

---

## 2. Phân tách tải thực tế theo loại tác vụ

Khi tính cấu hình VPS, **không tính theo số "nhân sự AI được khai báo" trong DB** (14 hay 100 bản ghi trong bảng `agents` gần như không tốn RAM/CPU khi rảnh), mà phải tính theo **4 chỉ số tải đồng thời thực tế**:

1. **Số nhân sự AI khai báo (`agents`):** Chỉ tốn vài KB trong PostgreSQL.
2. **Số tác vụ LLM/API đồng thời (General/CEO/Review):** Nhẹ CPU/RAM (~80–150 MB RAM/worker process), chủ yếu chờ I/O mạng tới API nhà cung cấp AI.
3. **Số tiến trình Coding Sandbox đồng thời:** Nặng CPU/RAM/Disk (~1–2 vCPU, 1.5–2 GB RAM mỗi container khi chạy `npm install`, `tsc`, `vite build`, test suite).
4. **Số phiên Browser Worker (Chromium + Playwright + noVNC) đồng thời:** Rất nặng RAM (~0.8–1.5 GB RAM + 0.5–1 vCPU mỗi phiên trình duyệt).

---

## 3. Đề xuất cấu hình VPS theo 4 mức quy mô (5 / 10 / 20 / 50 nhân sự AI hoạt động đồng thời)

### Mức 1: 5 nhân sự AI hoạt động đồng thời (Giai đoạn MVP Production 24/7)
- **Phân bổ tải thực tế:** 5 tác vụ đồng thời = 3 General/API + 1 Coding Sandbox + 1 Browser Playwright/noVNC.
- **Kiến trúc:** 1 VPS duy nhất (All-in-one Docker Compose).
- **Cấu hình đề xuất:** **4 vCPU | 8 GB RAM | 80–100 GB NVMe SSD** (Ubuntu 24.04 LTS).
- **Chi phí tham khảo:** ~\$20 – \$35/tháng (Hetzner CPX31 / Vultr / DigitalOcean / VPS VN tương đương).
- **Phân bổ RAM:** Postgres + Redis (1.5 GB), Backend + Frontend + Proxy (1 GB), 1 Coding Container (2 GB), 1 Browser Container (1.5 GB), General Worker + OS buffer (2 GB).

### Mức 2: 10 nhân sự AI hoạt động đồng thời (Doanh nghiệp vận hành ổn định)
- **Phân bổ tải thực tế:** 10 tác vụ đồng thời = 5 General/API + 3 Coding Sandbox + 2 Browser Playwright/noVNC.
- **Kiến trúc:** 1 VPS lớn hoặc tách 2 VPS (Core + Worker). Khuyến nghị **2 VPS** để cách ly Sandbox khỏi DB.
- **Cấu hình đề xuất:**
  - **Node 1 (Core — Control Plane):** 4 vCPU | 8 GB RAM | 100 GB NVMe (Nginx/Caddy, Frontend, Backend, PostgreSQL + pgvector, Redis, Monitoring).
  - **Node 2 (Worker Node):** 8 vCPU | 16 GB RAM | 160 GB NVMe (Coding Sandbox x3, Browser x2, General Worker x5).
- **Chi phí tham khảo:** ~\$60 – \$95/tháng.

### Mức 3: 20 nhân sự AI hoạt động đồng thời (Quy mô mở rộng)
- **Phân bổ tải thực tế:** 20 tác vụ đồng thời = 10 General/API + 6 Coding Sandbox + 4 Browser Playwright/noVNC.
- **Kiến trúc:** Tách hẳn Control Plane, Coding Fleet và Browser Fleet (3 VPS kết nối qua mạng riêng WireGuard/Private VLAN).
- **Cấu hình đề xuất:**
  - **Node 1 (Control Plane + DB + Redis):** 4–8 vCPU | 16 GB RAM | 200 GB NVMe.
  - **Node 2 (Coding Worker Node):** 12–16 vCPU | 32 GB RAM | 250 GB NVMe.
  - **Node 3 (Browser + General Worker Node):** 8 vCPU | 16 GB RAM | 120 GB NVMe.
- **Chi phí tham khảo:** ~\$140 – \$220/tháng.

### Mức 4: 50 nhân sự AI hoạt động đồng thời (Enterprise Multi-Node)
- **Phân bổ tải thực tế:** 50 tác vụ đồng thời = 25 General/API + 15 Coding Sandbox + 10 Browser Playwright/noVNC.
- **Kiến trúc:** Cluster nhiều node (Docker Swarm hoặc Kubernetes nhẹ k3s) + Managed PostgreSQL (hoặc Primary-Replica) + Object Storage (S3/R2 cho `uploads` và artifacts) + Redis Cluster/Sentinel.
- **Cấu hình đề xuất:**
  - **Control Plane (2 node HA + Load Balancer):** 2 × (4 vCPU | 8 GB RAM).
  - **Database + Redis (Dedicated):** 8 vCPU | 32 GB RAM | 500 GB NVMe (RAID/Replication + PITR Backup).
  - **Coding Worker Pool (3 node):** 3 × (16 vCPU | 32 GB RAM | 300 GB NVMe) — mỗi node chạy tối đa 5 Coding Sandbox.
  - **Browser Worker Pool (2 node):** 2 × (8 vCPU | 24 GB RAM | 150 GB NVMe) — mỗi node chạy tối đa 5 phiên Playwright/noVNC.
  - **General + Channel Worker Node:** 4 vCPU | 8 GB RAM.
- **Chi phí tham khảo:** ~\$450 – \$750/tháng (chưa tính chi phí token API LLM).

---

## 4. Yêu cầu bắt buộc về vận hành, Backup & Khôi phục

1. **Backup PostgreSQL tự động:** `pg_dump` nén mỗi ngày (và WAL archiving cho mức 20–50 AI) đẩy lên Object Storage ngoài VPS (Cloudflare R2 / AWS S3), kiểm thử restore định kỳ mỗi tháng.
2. **Object Storage thay cho Local Disk:** Chuyển `backend/uploads` sang S3/R2-compatible storage (MinIO/R2) để tránh mất file khi đổi server và cho phép nhiều Worker truy cập tệp đính kèm.
3. **Monitoring & Alerting:** Thiết lập cảnh báo tức thời qua Telegram/Zalo cho Giám đốc khi: Backend/DB/Redis down, Worker node mất heartbeat > 2 phút, ổ đĩa > 80%, RAM > 85%, hoặc chi phí AI chạm ngưỡng 80%/100%.
4. **Cập nhật không gián đoạn (Zero-downtime):** Dùng GitHub Actions build Docker image → chạy migration an toàn → rolling restart Backend/Worker (Worker nhận `SIGTERM`, hoàn tất hoặc trả task về queue trước khi thoát).
