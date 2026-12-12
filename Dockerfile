FROM node:22-bookworm-slim AS frontend
WORKDIR /build/web
ENV COREPACK_NPM_REGISTRY=https://registry.npmmirror.com \
    pnpm_config_registry=https://registry.npmmirror.com
COPY web/package.json web/pnpm-lock.yaml ./
RUN --mount=type=cache,target=/pnpm/store \
    corepack pnpm install --frozen-lockfile --store-dir=/pnpm/store
COPY LICENSE /build/LICENSE
COPY web/index.html web/tsconfig.json web/vite.config.ts ./
COPY web/src ./src
COPY web/scripts/build-version.mjs web/scripts/write-licenses.mjs ./scripts/
ARG ASHBOARD_GIT_COMMIT
RUN corepack pnpm build

FROM ghcr.io/astral-sh/uv:python3.12-bookworm-slim
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-dev --no-install-project
COPY LICENSE ./
COPY backend ./backend
RUN uv sync --locked --no-dev --no-editable
COPY --from=frontend /build/web/dist ./web/dist
ENV ASHBOARD_WEB_DIST=/app/web/dist \
    ASHBOARD_CACHE_DIR=/data/ashboard-cache
VOLUME /data
EXPOSE 8000
CMD ["/app/.venv/bin/uvicorn", "ashboard.app:app", "--host", "0.0.0.0", "--port", "8000"]
