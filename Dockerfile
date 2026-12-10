# syntax=docker/dockerfile:1

# The relay serves the built PWA and the API from one process, so a single
# image contains both the Fastify server and apps/web/dist.
FROM node:24-bookworm-slim AS runtime

WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DB_PATH=/data/tetractoe.db \
    WEB_DIST=/app/apps/web/dist

# Copy only the manifests first so dependency installation is cached when
# source files change.
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/web/package.json ./apps/web/package.json
COPY apps/server/package.json ./apps/server/package.json
COPY packages/crypto/package.json ./packages/crypto/package.json
COPY packages/pow/package.json ./packages/pow/package.json
COPY packages/rules/package.json ./packages/rules/package.json
RUN npm ci

COPY apps ./apps
COPY packages ./packages

# Build the PWA, then remove dev-only tooling (Vite, TypeScript, Playwright,
# and friends) from the shipped image. The relay's runtime dependencies,
# including tsx, remain because apps/server declares them.
RUN npm run build \
    && npm prune --omit=dev \
    && npm cache clean --force

# The SQLite database lives on a volume. Create a writable directory for the
# unprivileged runtime user before switching to it.
RUN mkdir -p /data && chown -R node:node /data
USER node

EXPOSE 3000
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["npm", "--workspace", "apps/server", "run", "start"]
