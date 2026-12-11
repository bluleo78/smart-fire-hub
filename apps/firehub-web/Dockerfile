# === Stage 1: Build ===
FROM --platform=$BUILDPLATFORM node:22-alpine AS build

RUN corepack enable && corepack prepare pnpm@10.11.0 --activate

WORKDIR /app

# Copy workspace config, lockfile, and npmrc (shamefully-hoist=true)
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
# WD-1427: pnpm-workspace.yaml 의 patchedDependencies — frozen install 이 lockfile 의 patch 해시를 patch 파일로 검증하므로 patches/ 가 필요하다
COPY patches ./patches
COPY apps/firehub-web/package.json ./apps/firehub-web/

# Install dependencies
RUN pnpm install --frozen-lockfile --filter @smart-fire-hub/firehub-web...

# Copy source
COPY apps/firehub-web/ ./apps/firehub-web/

# Build
RUN pnpm --filter @smart-fire-hub/firehub-web build

# === Stage 2: Nginx ===
FROM nginx:alpine

# 베이스 태그 뒤에 나온 alpine 보안 수정을 받는다(WD-794). OS_PATCH_DATE 는 이 층의 캐시 무효화 키 — 이유는 scripts/deploy.sh 머리 주석.
ARG OS_PATCH_DATE=static
RUN echo "os patch date: ${OS_PATCH_DATE}" && apk upgrade --no-cache

# Copy built static files
COPY --from=build /app/apps/firehub-web/dist /usr/share/nginx/html

# Copy nginx config
COPY apps/firehub-web/nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]
