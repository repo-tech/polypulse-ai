FROM rust:1.85-slim-bookworm AS rust-builder
WORKDIR /workspace
RUN apt-get update \
    && apt-get install -y --no-install-recommends build-essential \
    && rm -rf /var/lib/apt/lists/*
COPY apps/rust-analyzer/Cargo.toml apps/rust-analyzer/Cargo.lock ./apps/rust-analyzer/
COPY apps/rust-analyzer/src ./apps/rust-analyzer/src
RUN cargo build --locked --release --manifest-path apps/rust-analyzer/Cargo.toml

FROM node:22-bookworm-slim AS dependencies
WORKDIR /app
COPY apps/api-gateway/package.json apps/api-gateway/package-lock.json ./
RUN npm ci

FROM node:22-bookworm-slim AS builder
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY apps/api-gateway/ ./
RUN npm run build

FROM node:22-bookworm-slim AS production-dependencies
WORKDIR /app
COPY apps/api-gateway/package.json apps/api-gateway/package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=4000 \
    RUST_ANALYZER_PATH=/app/bin/rust-analyzer
WORKDIR /app
COPY --from=production-dependencies --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=rust-builder --chown=node:node /workspace/apps/rust-analyzer/target/release/rust-analyzer ./bin/rust-analyzer
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:4000/health').then(r => { if (!r.ok) process.exit(1); }).catch(() => process.exit(1))"]
CMD ["node", "dist/index.js"]
