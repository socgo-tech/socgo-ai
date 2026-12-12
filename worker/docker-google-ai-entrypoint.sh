#!/bin/sh
set -eu

export DISPLAY="${DISPLAY:-:99}"
mkdir -p "${FLOW_PROFILE_DIR:-/workspace/google-ai-profile}" /workspace/google-ai-jobs

# Khởi động màn hình ảo Xvfb + Fluxbox + x11vnc + noVNC (chỉ bind localhost trong container)
rm -f /tmp/.X99-lock
Xvfb "$DISPLAY" -screen 0 1366x860x24 -ac +extension GLX +render -noreset >/tmp/xvfb.log 2>&1 &
sleep 1

fluxbox >/tmp/fluxbox.log 2>&1 &

if [ -n "${NOVNC_PASSWORD:-}" ]; then
  mkdir -p /tmp/vnc
  x11vnc -storepasswd "$NOVNC_PASSWORD" /tmp/vnc/passwd >/dev/null 2>&1
  x11vnc -display "$DISPLAY" -rfbport 5900 -forever -shared -rfbauth /tmp/vnc/passwd -localhost >/tmp/x11vnc.log 2>&1 &
else
  x11vnc -display "$DISPLAY" -rfbport 5900 -forever -shared -nopw -localhost >/tmp/x11vnc.log 2>&1 &
fi

websockify --web /usr/share/novnc 6080 127.0.0.1:5900 >/tmp/novnc.log 2>&1 &

echo "[GOOGLE-AI-VPS] Xvfb ($DISPLAY) + noVNC (127.0.0.1:6080) đã sẵn sàng."
exec node dist/flowBrowser.js
