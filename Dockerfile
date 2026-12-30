FROM node:26-bookworm-slim AS frontend
WORKDIR /build/web
ARG COREPACK_NPM_REGISTRY
ARG pnpm_config_registry
COPY web/package.json web/pnpm-lock.yaml web/pnpm-workspace.yaml ./
RUN --mount=type=cache,target=/pnpm/store \
    --mount=type=cache,target=/root/.cache/node/corepack \
    corepack pnpm install --frozen-lockfile --store-dir=/pnpm/store
COPY LICENSE /build/LICENSE
COPY web/index.html web/tsconfig.json web/vite.config.ts ./
COPY web/src ./src
COPY web/scripts/build-version.mjs web/scripts/write-licenses.mjs ./scripts/
ARG ASHBOARD_GIT_COMMIT
RUN --mount=type=cache,target=/root/.cache/node/corepack \
    corepack pnpm build

FROM python:3.15-slim-bookworm AS python-base

FROM python-base AS backend-build
COPY --from=ghcr.io/astral-sh/uv:0.14.0 /uv /usr/local/bin/uv
ENV UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never
ARG UV_PROXY_INDEX
ARG UV_PROXY_INDEX_MIRROR_PROXY_FOR
ARG UV_PROXY_INDEX_MIRROR_ARTIFACT_BASE_URL
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev --no-install-project
COPY LICENSE ./
COPY backend ./backend
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev --no-editable --refresh-package ashboard

FROM python-base AS runtime
WORKDIR /app
COPY --from=backend-build /app/.venv ./.venv
COPY --from=frontend /build/web/dist ./web/dist
ENV ASHBOARD_WEB_DIST=/app/web/dist \
    ASHBOARD_CACHE_DIR=/data/ashboard-cache \
    ASHBOARD_ANALYSIS_DIR=/data/ashboard-analysis \
    ASHBOARD_HISTORY_DIR=/data/ashboard-history \
    ELTDX_DATA_DIR=/data/eltdx \
    TZ=Asia/Shanghai
VOLUME /data
EXPOSE 8000
CMD ["/app/.venv/bin/uvicorn", "ashboard.app:app", "--host", "0.0.0.0", "--port", "8000", "--timeout-graceful-shutdown", "2"]
