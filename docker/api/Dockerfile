# API and migration images. Build context: the repository root (see docker-compose.yml).
#
# Targets:
#   runtime  - production API: compiled JavaScript, production dependencies only, non-root.
#   migrate  - one-shot job: `prisma migrate deploy`, then the idempotent seed. Non-root.
#
# The base image is pinned to an exact Node 22 release. For fully reproducible builds, pin it
# by digest as well (node:22.23.5-alpine@sha256:...) once the digest has been verified.
ARG NODE_IMAGE=node:22.23.5-alpine

# ---------------------------------------------------------------------------------------------
# install: every workspace dependency, exactly as locked in package-lock.json
# ---------------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS install
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/contracts/package.json packages/contracts/package.json
# Install scripts stay enabled: Prisma downloads the schema engine used by `migrate deploy`.
RUN npm ci --no-audit --no-fund

# ---------------------------------------------------------------------------------------------
# build: shared contracts and the API, compiled to JavaScript
# ---------------------------------------------------------------------------------------------
FROM install AS build
COPY tsconfig.base.json ./
COPY packages/contracts packages/contracts
COPY apps/api apps/api
RUN npm run build -w @rapid-dispatch/contracts \
 && npm run build -w @rapid-dispatch/api

# ---------------------------------------------------------------------------------------------
# migrate: applies committed migrations and seeds the demo fleet, then exits
# ---------------------------------------------------------------------------------------------
FROM build AS migrate
ENV NODE_ENV=production \
    CHECKPOINT_DISABLE=1 \
    PRISMA_HIDE_UPDATE_MESSAGE=1
WORKDIR /app/apps/api
USER node
# Exits non-zero if either step fails, so dependent services never start on a failed migration.
ENTRYPOINT ["/bin/sh", "-ec", "/app/node_modules/.bin/prisma migrate deploy && exec /app/node_modules/.bin/tsx --conditions=source prisma/seed.ts"]

# ---------------------------------------------------------------------------------------------
# runtime-deps: production dependencies only
# ---------------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime-deps
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/contracts/package.json packages/contracts/package.json
# --omit=optional leaves out the Prisma CLI, which @prisma/client lists as an optional peer;
# the API only needs the generated client, the pg driver adapter and pg itself.
RUN npm ci --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund \
 && npm cache clean --force

# ---------------------------------------------------------------------------------------------
# runtime: the API
# ---------------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=runtime-deps /app/package.json ./package.json
COPY --from=runtime-deps /app/node_modules ./node_modules
COPY packages/contracts/package.json packages/contracts/package.json
COPY --from=build /app/packages/contracts/dist packages/contracts/dist
COPY apps/api/package.json apps/api/package.json
COPY --from=build /app/apps/api/dist apps/api/dist
USER node
EXPOSE 3000
STOPSIGNAL SIGTERM
# Exec form: Node is PID 1 and receives SIGTERM directly, so the graceful shutdown in
# src/server.ts (stop HTTP, drain the queue, disconnect Prisma) runs.
ENTRYPOINT ["node", "apps/api/dist/server.js"]
