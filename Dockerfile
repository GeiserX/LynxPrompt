# syntax=docker/dockerfile:1
# =============================================================================
# LynxPrompt Dockerfile
# Multi-stage build for production (optimized with BuildKit)
# =============================================================================
# Build with: docker buildx build --platform linux/amd64,linux/arm64 -t <tag> .
# (Releases build each platform natively; see .github/workflows/docker-publish.yml.)
# Requires: DOCKER_BUILDKIT=1 (default in modern Docker)
# =============================================================================

# -----------------------------------------------------------------------------
# Base stage - shared dependencies
# -----------------------------------------------------------------------------
FROM node:26-alpine AS base

# Install dependencies for Prisma and other native modules. The base image's CA
# bundle predates the eMudhra distrust (2026-10-20), so upgrade it.
RUN apk upgrade --no-cache ca-certificates-bundle \
 && apk add --no-cache libc6-compat openssl

WORKDIR /app

# -----------------------------------------------------------------------------
# Dependencies stage - install dependencies with npm ci (faster, deterministic)
# -----------------------------------------------------------------------------
FROM base AS deps

# Copy package files
COPY package.json package-lock.json* ./

# npm ci installs exactly what package-lock.json pins.
# Cache keyed by TARGETPLATFORM to avoid ETXTBSY on QEMU cross-compilation
ARG TARGETPLATFORM
RUN --mount=type=cache,target=/root/.npm,id=npm-${TARGETPLATFORM} \
    npm ci

# -----------------------------------------------------------------------------
# Builder stage - build the application
# -----------------------------------------------------------------------------
FROM base AS builder

WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY . .

# The client of version 5, and the four of 4.x for the pages that still import them
RUN npx prisma generate --config=prisma/prisma.config.ts && \
    npx prisma generate --config=prisma/prisma.config-app.ts & \
    npx prisma generate --config=prisma/prisma.config-users.ts & \
    npx prisma generate --config=prisma/prisma.config-blog.ts & \
    npx prisma generate --config=prisma/prisma.config-support.ts & \
    wait

# Build the application with Next.js build cache.
# No NEXT_PUBLIC_* build args: Next would inline them into the server code too,
# and every self-hosted container would get the values of this build. The
# Turnstile site key and Umami ID are read from the container's env instead.
ARG APP_REVISION
ENV APP_REVISION=${APP_REVISION}
ENV NEXT_TELEMETRY_DISABLED=1
RUN --mount=type=cache,target=/app/.next/cache \
    npm run build

# The commands of the operator in one file, with everything they need
RUN npm run build:instance

# -----------------------------------------------------------------------------
# Production stage - minimal runtime image
# -----------------------------------------------------------------------------
FROM base AS production

WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
# Trust the system CA bundle instead of Node's built-in roots, which still trust
# the compromised eMudhra intermediates.
ENV NODE_OPTIONS=--use-openssl-ca
ARG APP_REVISION
ENV APP_REVISION=${APP_REVISION}

# Create non-root user for security
RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 nextjs

COPY --from=builder /app/public ./public

# The commands of the operator: `node instance.cjs fresh`, and the others in
# docs/configuration.md. They are one file and the SQL of the tables, so no build
# tool and no Prisma command line is in here. The server never runs them.
COPY --from=builder /app/.next/instance.cjs ./
COPY --from=builder /app/prisma/migrations ./prisma/migrations

# Set correct permissions for prerender cache
RUN mkdir .next
RUN chown nextjs:nodejs .next

# Large exports wait in /data/tmp, and an import writes to /data/export. Both
# belong to the user of the server, so a new volume mounted there is writable.
RUN mkdir -p /data/tmp /data/export && chown -R nextjs:nodejs /data
ENV TMPDIR=/data/tmp

# Copy standalone build
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

USER nextjs

EXPOSE 3000

ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

CMD ["node", "server.js"]
