# ─── Build Stage ───────────────────────────────────────
# Bun-native build: bun:sqlite replaces better-sqlite3, so there is no native
# compile step at all — no python3/make/g++, no node-gyp, no musl prebuilds.
FROM oven/bun:1-alpine AS builder

WORKDIR /app

COPY package.json bun.lock ./
# --frozen-lockfile = the lockfile is the build input (CD-6): no silent drift
# between what CI tested and what ships.
RUN bun install --frozen-lockfile

COPY . .

# Demo env vars — passed as build args so next.config.ts can evaluate them
# at build time (Next.js bakes config into the standalone output).
# For non-demo builds, omit these args (defaults to secure mode).
ARG DEMO_MODE=false
ARG DEMO_AUTO_LOGIN=false
ARG DEMO_FRAME_ORIGIN=""
ARG NEXT_PUBLIC_DEMO_MODE=false
ENV DEMO_MODE=${DEMO_MODE}
ENV DEMO_AUTO_LOGIN=${DEMO_AUTO_LOGIN}
ENV DEMO_FRAME_ORIGIN=${DEMO_FRAME_ORIGIN}
ENV NEXT_PUBLIC_DEMO_MODE=${NEXT_PUBLIC_DEMO_MODE}
# Dummy DB path for build-time — the real path is set at runtime via volumes
ENV DATABASE_PATH=/tmp/build-dummy.db

RUN bun --bun next build

# Build stage leftovers stop here: the runner copies ONLY the traced
# standalone output (same shape as the node Dockerfile in ../app-elements).
# The standalone tree is Node-shaped (server.js + traced node_modules) but
# boots fine under plain `bun` — verified locally: /api/health, /login,
# setup, /go 404, static chunks, migrations, 360 concurrent requests all
# clean under Bun 1.4.5.

# ─── Runner Stage ──────────────────────────────────────
FROM oven/bun:1-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
ENV DATABASE_PATH=/app/data/linkbreeze.db

# Create data directory as root BEFORE switching to the non-root user
RUN mkdir -p /app/data && chown -R 1000:1000 /app/data

# Copy the traced standalone server (server.js + traced node_modules), then
# the client assets the tracer leaves out of the bundle, exactly like the
# node image does.
COPY --from=builder --chown=1000:1000 /app/.next/standalone ./
COPY --from=builder --chown=1000:1000 /app/.next/static ./.next/static
COPY --from=builder --chown=1000:1000 /app/public ./public

USER bun

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget --spider -q http://127.0.0.1:3000/api/health || exit 1

CMD ["bun", "server.js"]
