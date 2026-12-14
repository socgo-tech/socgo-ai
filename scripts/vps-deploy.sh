#!/usr/bin/env bash
# =============================================================================
# SocGO AI (ceo.socgo.vn) — Auto CI/CD Deploy trực tiếp trên VPS aaPanel
# Không phụ thuộc hạn mức phút GitHub Actions.
#
# Cách dùng:
#   /opt/socgo-ai-repo/scripts/vps-deploy.sh          # Chỉ deploy khi có commit mới trên main
#   /opt/socgo-ai-repo/scripts/vps-deploy.sh --force  # Ép build & deploy lại ngay
# =============================================================================
set -euo pipefail

REPO_DIR="${REPO_DIR:-/opt/socgo-ai-repo}"
APP_ROOT="${APP_ROOT:-/opt/socgo-ai}"
WEB_ROOT="${WEB_ROOT:-/www/wwwroot/ceo.socgo.vn}"
BRANCH="${BRANCH:-main}"
LOCK_FILE="/tmp/socgo-ai-deploy.lock"
LOG_FILE="/var/log/socgo-ai-deploy.log"
STATE_FILE="$APP_ROOT/.last_deployed_sha"
FORCE=0

if [ "${1:-}" = "--force" ] || [ "${1:-}" = "-f" ]; then
  FORCE=1
fi

log() {
  printf '[%s] [SOCGO-CICD] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
}

# Xoay log nếu > 5MB
if [ -f "$LOG_FILE" ] && [ "$(stat -c%s "$LOG_FILE" 2>/dev/null || echo 0)" -gt 5242880 ]; then
  mv -f "$LOG_FILE" "${LOG_FILE}.1" || true
fi

# Khóa chống chạy chồng khi cron gọi mỗi phút
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  exit 0
fi

if [ "${SKIP_GIT_SYNC:-0}" = "1" ]; then
  cd "$REPO_DIR"
  REMOTE_SHA="${GITHUB_SHA:-$(git rev-parse HEAD)}"
  LAST_SHA="$(cat "$STATE_FILE" 2>/dev/null || true)"
else
  if [ ! -d "$REPO_DIR/.git" ]; then
    log "LỖI: Chưa tìm thấy git repo tại $REPO_DIR. Hãy chạy scripts/vps-setup-cicd.sh trước."
    exit 1
  fi

  cd "$REPO_DIR"
  git fetch -q origin "$BRANCH"

  REMOTE_SHA="$(git rev-parse "origin/$BRANCH")"
  LAST_SHA="$(cat "$STATE_FILE" 2>/dev/null || true)"

  if [ "$FORCE" -ne 1 ] && [ "$REMOTE_SHA" = "$LAST_SHA" ]; then
    exit 0
  fi
fi

# Ghi toàn bộ output vào log (và ra màn hình nếu chạy tay trên terminal / GitHub Actions)
if [ -t 1 ] || [ -n "${GITHUB_ACTIONS:-}" ]; then
  exec > >(tee -a "$LOG_FILE") 2>&1
else
  exec >>"$LOG_FILE" 2>&1
fi

log "============================================================"
log "Phát hiện bản cập nhật mới ($BRANCH): ${LAST_SHA:-none} -> ${REMOTE_SHA:0:7} (force=$FORCE, skip_git_sync=${SKIP_GIT_SYNC:-0})"

if [ "${SKIP_GIT_SYNC:-0}" != "1" ]; then
  git checkout -q "$BRANCH"
  git reset --hard -q "origin/$BRANCH"
fi

# 1. Build Frontend (dùng Node >= 20 nếu có sẵn trên VPS, không thì dùng Docker node:22-alpine)
log "==> [1/4] Build Frontend (VITE_API_URL=/api)..."
USE_HOST_NODE=0
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  if [ "$NODE_MAJOR" -ge 20 ]; then
    USE_HOST_NODE=1
  fi
fi

if [ "$USE_HOST_NODE" -eq 1 ]; then
  (
    cd "$REPO_DIR/frontend"
    VITE_API_URL="/api" npm ci --no-audit --no-fund
    VITE_API_URL="/api" npm run build
  )
else
  log "Host chưa có Node >= 20 -> dùng container node:22-alpine build Frontend..."
  docker run --rm \
    -v "$REPO_DIR/frontend:/app" \
    -w /app \
    -e VITE_API_URL=/api \
    node:22-alpine \
    sh -c "npm ci --no-audit --no-fund && npm run build"
fi

printf "app=socgo-ai\nbranch=%s\ncommit=%s\nbuilt_at=%s\ndeploy_mode=vps-aapanel\n" \
  "$BRANCH" "$REMOTE_SHA" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$REPO_DIR/frontend/dist/version.txt"

# 2. Đồng bộ Frontend tĩnh lên aaPanel webroot (/www/wwwroot/ceo.socgo.vn)
log "==> [2/4] Sync Frontend dist -> $WEB_ROOT..."
mkdir -p "$WEB_ROOT"
rsync -az --delay-updates --delete-after \
  --exclude=".user.ini" \
  --exclude=".htaccess" \
  --exclude=".well-known" \
  "$REPO_DIR/frontend/dist/" "$WEB_ROOT/"
chown -R www:www "$WEB_ROOT" 2>/dev/null || true
chmod -R 755 "$WEB_ROOT" 2>/dev/null || true

# 3. Đồng bộ Backend, Worker & docker-compose.yml lên /opt/socgo-ai (giữ nguyên .env, uploads, pgdata, worker-home)
log "==> [3/4] Sync Backend, Worker & docker-compose.yml -> $APP_ROOT..."
mkdir -p "$APP_ROOT/backend/uploads" "$APP_ROOT/pgdata" "$APP_ROOT/worker"

rsync -az --delete \
  --exclude="/.env" \
  --exclude="/uploads" \
  --exclude="/node_modules" \
  --exclude="/dist" \
  "$REPO_DIR/backend/" "$APP_ROOT/backend/"

rsync -az --delete \
  --exclude="/.env" \
  --exclude="/node_modules" \
  --exclude="/dist" \
  "$REPO_DIR/worker/" "$APP_ROOT/worker/"

cp -f "$REPO_DIR/docker-compose.yml" "$APP_ROOT/docker-compose.yml"

if [ ! -f "$APP_ROOT/backend/.env" ]; then
  log "LỖI: Thiếu $APP_ROOT/backend/.env trên máy chủ."
  exit 1
fi

# Đảm bảo worker/.env luôn có WORKER_TOKEN & quyền thư mục cho user node (uid 1000)
touch "$APP_ROOT/worker/.env"
chmod 600 "$APP_ROOT/worker/.env"
if ! grep -q '^WORKER_TOKEN=.' "$APP_ROOT/worker/.env"; then
  grep '^WORKER_TOKEN=' "$APP_ROOT/backend/.env" >> "$APP_ROOT/worker/.env" || true
fi
grep -q '^WORKER_NAME=' "$APP_ROOT/worker/.env" || echo 'WORKER_NAME=VPS-ceo.socgo.vn' >> "$APP_ROOT/worker/.env"
mkdir -p "$APP_ROOT/worker-home" "$APP_ROOT/worker-workspace" "$APP_ROOT/google-ai-profile"
chown -R 1000:1000 "$APP_ROOT/worker-home" "$APP_ROOT/worker-workspace" "$APP_ROOT/google-ai-profile"

# 4. Build & khởi động lại Docker containers trên VPS
log "==> [4/4] docker compose up -d --build --remove-orphans..."
cd "$APP_ROOT"
docker compose up -d --build --remove-orphans

# Chờ Backend khỏe mạnh trên cổng 4000
HEALTH_OK=0
for i in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:4000/api/health >/dev/null 2>&1; then
    HEALTH_OK=1
    break
  fi
  sleep 2
done

if [ "$HEALTH_OK" -ne 1 ]; then
  log "LỖI: Backend không phản hồi /api/health sau 60 giây! Log gần nhất:"
  docker compose logs --tail=60 backend || true
  exit 1
fi

# Dọn image lơ lửng cũ để tránh đầy ổ đĩa VPS
docker image prune -f >/dev/null 2>&1 || true

printf '%s\n' "$REMOTE_SHA" > "$STATE_FILE"
log "HOÀN TẤT DEPLOY THÀNH CÔNG commit ${REMOTE_SHA:0:7} lên https://ceo.socgo.vn !"
