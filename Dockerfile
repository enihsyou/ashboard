FROM node:22-bookworm-slim AS frontend
WORKDIR /build/web
COPY web/package.json web/pnpm-lock.yaml ./
RUN corepack pnpm install --frozen-lockfile
COPY web/index.html web/tsconfig.json web/vite.config.ts ./
COPY web/src ./src
RUN corepack pnpm build

FROM ghcr.io/astral-sh/uv:python3.12-bookworm-slim
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-dev --no-install-project
COPY backend ./backend
RUN uv sync --locked --no-dev --no-editable
COPY --from=frontend /build/web/dist ./web/dist
ENV ASHBOARD_WEB_DIST=/app/web/dist
EXPOSE 8000
CMD ["/app/.venv/bin/uvicorn", "ashboard.app:app", "--host", "0.0.0.0", "--port", "8000"]
