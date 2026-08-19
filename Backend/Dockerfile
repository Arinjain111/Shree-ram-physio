# Multi-stage Dockerfile for Backend (Prisma v7)
# ─────────────────────────────────────────────
# Stage 1: Builder — install all deps, generate Prisma client, compile TS
# Stage 2: Production — only production deps + compiled output
# ─────────────────────────────────────────────

# ── Stage 1: Builder ──────────────────────────────────────────────────────────
FROM node:22-alpine AS builder

WORKDIR /app

# Copy manifest files first (cached unless package*.json changes)
COPY package*.json ./

# Install ALL dependencies with BuildKit npm cache mount
RUN --mount=type=cache,target=/root/.npm npm ci

# Copy configs and schema (changing schema won't re-run npm ci)
COPY tsconfig.json prisma.config.ts ./
COPY prisma ./prisma/
COPY src ./src/

# Generate Prisma Client & compile TypeScript
ENV DATABASE_URL="postgresql://dummy:dummy@localhost:5432/dummy"
ENV DIRECT_URL="postgresql://dummy:dummy@localhost:5432/dummy"
RUN npx prisma generate && npx tsc && node -e "require('fs').cpSync('src/generated', 'dist/generated', {recursive:true})"


# ── Stage 2: Production ───────────────────────────────────────────────────────
FROM node:22-alpine AS production

WORKDIR /app

# Install production dependencies only with BuildKit npm cache mount
COPY package*.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --prefer-offline

# Copy Prisma config and runtime files
COPY prisma.config.ts ./
COPY prisma ./prisma/

# Copy compiled application (includes dist/generated/prisma from builder stage)
COPY --from=builder /app/dist ./dist

# Expose API port
EXPOSE 3000

# Health check — waits for the /health endpoint to respond 200
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "require('http').get('http://localhost:3000/health', (r) => {process.exit(r.statusCode === 200 ? 0 : 1)})"

# Start command (db push is handled by docker-compose command override)
CMD ["node", "dist/server.js"]
