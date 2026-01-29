# Dockerfile
# Next.js Code Intelligence MCP Server

# ============================================================================
# Build Stage
# ============================================================================
FROM node:20-slim AS builder

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install all dependencies (including dev)
# --ignore-scripts prevents prepare/postinstall from running before source files are copied
RUN npm ci --ignore-scripts

# Copy source code
COPY tsconfig.json ./
COPY src/ ./src/

# Build TypeScript
RUN npm run build

# Prune dev dependencies
RUN npm prune --production

# ============================================================================
# Production Stage
# ============================================================================
FROM node:20-slim AS runner

WORKDIR /app

# Install PostgreSQL client for debugging and health checks
RUN apt-get update && \
    apt-get install -y --no-install-recommends \
    postgresql-client \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Create non-root user for security
RUN groupadd --gid 1001 nodejs && \
    useradd --uid 1001 --gid nodejs --shell /bin/bash --create-home codeint

# Copy built application
COPY --from=builder --chown=codeint:nodejs /app/dist ./dist
COPY --from=builder --chown=codeint:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=codeint:nodejs /app/package.json ./

# Set environment
ENV NODE_ENV=production
ENV LOG_LEVEL=info

# Switch to non-root user
USER codeint

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
    CMD node -e "console.log('healthy')" || exit 1

# Entry point - supports both MCP server mode and CLI commands
ENTRYPOINT ["node", "dist/index.js"]

# Default command is to start the MCP server
CMD ["server"]
