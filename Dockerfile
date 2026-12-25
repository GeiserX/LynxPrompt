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
# APP_URL only adds its host to next/image's remote patterns (next.config.ts).
ARG APP_URL
ARG APP_REVISION
ENV APP_URL=${APP_URL}
ENV APP_REVISION=${APP_REVISION}
ENV NEXT_TELEMETRY_DISABLED=1
ENV TSC_COMPILE_ON_ERROR=true
RUN --mount=type=cache,target=/app/.next/cache \
    npm run build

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

# The server and nothing else. The tables are made before it starts, by the
# commands in src/server/README.md, so no migration or build tool is in here.
COPY --from=builder /app/public ./public

# Set correct permissions for prerender cache
RUN mkdir .next
RUN chown nextjs:nodejs .next

# Avatars, team logos and blog images are written under /data/uploads. Create it
# for the app user, so a fresh named volume mounted there starts writable.
RUN mkdir -p /data/uploads/blog && chown -R nextjs:nodejs /data

# Copy standalone build
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

USER nextjs

EXPOSE 3000

ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

CMD ["node", "server.js"]
