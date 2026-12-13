# SocGO AI Worker — chạy AI CEO + nhân sự AI 24/7 trên VPS (thay cho máy anh Hải)
FROM node:22-bookworm-slim AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    WORKSPACE_DIR=/workspace \
    DISABLE_AUTOUPDATER=1
RUN apt-get update -qq \
 && apt-get install -y -qq --no-install-recommends git ca-certificates curl fonts-dejavu-core \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g @anthropic-ai/claude-code @openai/codex \
 && npm cache clean --force
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=builder /app/dist ./dist
# Claude Code không cho bỏ qua quyền khi chạy bằng root -> chạy bằng user "node".
# /home/node giữ phiên đăng nhập CLI (claude, codex), /workspace chứa file các phiếu việc.
RUN mkdir -p /workspace && chown -R node:node /workspace /home/node
USER node
CMD ["node", "dist/index.js"]
