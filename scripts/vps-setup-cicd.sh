#!/usr/bin/env bash
# =============================================================================
# Cài đặt CI/CD tự động trực tiếp trên VPS aaPanel cho SocGO AI (ceo.socgo.vn)
# Chạy 1 lần duy nhất trong Terminal aaPanel (root):
#   bash /opt/socgo-ai-repo/scripts/vps-setup-cicd.sh
# =============================================================================
set -euo pipefail

REPO_DIR="${REPO_DIR:-/opt/socgo-ai-repo}"
CRON_FILE="/etc/cron.d/socgo-ai-cicd"

echo "==> Chuẩn hóa quyền thực thi script deploy..."
sed -i 's/\r$//' "$REPO_DIR/scripts/vps-deploy.sh" "$REPO_DIR/scripts/vps-setup-cicd.sh"
chmod +x "$REPO_DIR/scripts/vps-deploy.sh" "$REPO_DIR/scripts/vps-setup-cicd.sh"

echo "==> Cài đặt cron tự động kiểm tra commit mới trên main mỗi phút..."
cat > "$CRON_FILE" <<EOF
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
* * * * * root $REPO_DIR/scripts/vps-deploy.sh >/dev/null 2>&1
EOF
chmod 644 "$CRON_FILE"

if command -v systemctl >/dev/null 2>&1; then
  systemctl restart cron 2>/dev/null || systemctl restart crond 2>/dev/null || true
fi

echo "==> Chạy deploy lần đầu ngay lập tức..."
"$REPO_DIR/scripts/vps-deploy.sh" --force

echo ""
echo "================================================================="
echo "  ĐÃ BẬT CI/CD TỰ ĐỘNG TRỰC TIẾP TRÊN VPS AAPANEL!"
echo "  - Tự động pull + build + deploy trong vòng <= 60s sau mỗi git push main"
echo "  - Xem log deploy: tail -f /var/log/socgo-ai-deploy.log"
echo "  - Ép deploy tay:  $REPO_DIR/scripts/vps-deploy.sh --force"
echo "================================================================="
