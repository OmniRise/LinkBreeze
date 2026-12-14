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

# Strip dev dependencies and build-time bulk before the runner copies the
# tree: prod-only node_modules, no .next/cache (turbopack build cache), no
# .next/standalone (Node-shaped duplicate of the app + its own node_modules —
# dead weight under `bun --bun next start`).
RUN rm -rf node_modules bun.lockb && bun install --production --frozen-lockfile \
 && rm -rf .next/cache .next/standalone node_modules/.cache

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

# The standalone output is a Node-shaped bundle (server.js targets the Node
# HTTP server). A Bun-native image runs the Next server directly instead:
# full install + `bun --bun next start`.
COPY --from=builder --chown=1000:1000 /app ./

USER bun

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget --spider -q http://127.0.0.1:3000/api/health || exit 1

CMD ["bun", "--bun", "next", "start"]
