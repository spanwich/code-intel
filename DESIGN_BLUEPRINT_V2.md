# Next.js Code Intelligence MCP Server
## Project Design Blueprint V2

---

## Changelog from V1

| Aspect | V1 | V2 |
|--------|----|----|
| Database | SQLite (single file) | PostgreSQL 16 with extensions |
| Vector Store | SQLite JSON blob | pgvector extension |
| Graph Store | SQLite adjacency tables | Apache AGE extension |
| Full-Text Search | Not included | PostgreSQL tsvector + pg_trgm |
| AST Storage | Not included | PostgreSQL JSONB |
| Cache Layer | Mentioned Redis | Removed (PostgreSQL sufficient) |
| Memory Config | Basic | Optimized for 12GB allocation |
| WSL Config | Not specified | 24GB of 48GB host RAM |
| Summary Model | llama3.2:3b | qwen2.5-coder:7b (better code understanding) |
| GPU VRAM | Not specified | 12GB (5GB used, 7GB headroom) |

---

## Table of Contents

1. [Executive Summary](#1-executive-summary)
2. [Problem Statement](#2-problem-statement)
3. [Solution Architecture](#3-solution-architecture)
4. [System Requirements](#4-system-requirements)
5. [Deployment Model](#5-deployment-model)
6. [Database Design](#6-database-design)
7. [MCP Tools Specification](#7-mcp-tools-specification)
8. [Ollama Integration](#8-ollama-integration)
9. [CLI Interface](#9-cli-interface)
10. [Project Structure](#10-project-structure)
11. [Implementation Phases](#11-implementation-phases)
12. [Usage Workflows](#12-usage-workflows)
13. [Performance Targets](#13-performance-targets)

---

## 1. Executive Summary

### Project Goal

Build an MCP (Model Context Protocol) server that provides intelligent code context for large Next.js projects, enabling Claude Code to understand codebases without overwhelming its context window.

### Key Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Deployment | Docker containers in WSL | Isolation, reproducibility, easy cleanup |
| Ollama | Host WSL (not containerized) | Direct GPU access without toolkit complexity |
| Database | PostgreSQL 16 + extensions | Single DB handles relational, vector, graph, full-text, AST |
| Cache | None (PostgreSQL in-memory) | 12GB RAM allocation makes separate cache unnecessary |
| Update Strategy | On-demand via MCP tools + CLI | Claude Code triggers reindex after edits |
| Embedding Model | nomic-embed-text | Fast, good quality, 768 dimensions |
| Summary Model | qwen2.5-coder:7b | Excellent code understanding, fits 12GB VRAM |

### Architecture at a Glance

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                           Windows Host (48GB RAM)                            │
│                                                                             │
│   24GB allocated to Windows                                                 │
│   24GB allocated to WSL2 ─────────────────────────────────────────────┐    │
│                                                                        │    │
│   ┌────────────────────────────────────────────────────────────────────┤    │
│   │                              WSL2                                  │    │
│   │                                                                    │    │
│   │   ┌─────────────────┐                                             │    │
│   │   │  Claude Code    │◄─── MCP (stdio) ───┐                        │    │
│   │   └─────────────────┘                    │                        │    │
│   │                                          │                        │    │
│   │   ┌─────────────────┐                    │                        │    │
│   │   │  Ollama (6GB)   │◄── HTTP ──┐        │                        │    │
│   │   │  GPU Accelerated│           │        │                        │    │
│   │   └─────────────────┘           │        │                        │    │
│   │                                 │        │                        │    │
│   │   ┌─────────────────────────────┴────────┴─────────────────────┐ │    │
│   │   │                    Docker Compose                           │ │    │
│   │   │                                                             │ │    │
│   │   │   ┌─────────────────────────────────────────────────────┐  │ │    │
│   │   │   │            code-intel (MCP Server)                   │  │ │    │
│   │   │   │                   ~1GB RAM                           │  │ │    │
│   │   │   │  ┌─────────┐ ┌─────────┐ ┌─────────┐ ┌───────────┐  │  │ │    │
│   │   │   │  │ Query   │ │ Index   │ │ Analyze │ │  Context  │  │  │ │    │
│   │   │   │  │ Tools   │ │ Tools   │ │ Tools   │ │  Tools    │  │  │ │    │
│   │   │   │  └─────────┘ └─────────┘ └─────────┘ └───────────┘  │  │ │    │
│   │   │   └─────────────────────────┬───────────────────────────┘  │ │    │
│   │   │                             │                               │ │    │
│   │   │   ┌─────────────────────────┴───────────────────────────┐  │ │    │
│   │   │   │              PostgreSQL 16 (12GB RAM)                │  │ │    │
│   │   │   │                                                      │  │ │    │
│   │   │   │  ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌────────┐  │  │ │    │
│   │   │   │  │   Core   │ │ pgvector │ │   AGE    │ │  FTS   │  │  │ │    │
│   │   │   │  │ Tables   │ │ Vectors  │ │  Graph   │ │ Search │  │  │ │    │
│   │   │   │  └──────────┘ └──────────┘ └──────────┘ └────────┘  │  │ │    │
│   │   │   │                     ┌──────────┐                     │  │ │    │
│   │   │   │                     │  JSONB   │                     │  │ │    │
│   │   │   │                     │   AST    │                     │  │ │    │
│   │   │   │                     └──────────┘                     │  │ │    │
│   │   │   └──────────────────────────────────────────────────────┘  │ │    │
│   │   │                             │                               │ │    │
│   │   │              Docker Volume (postgres_data)                  │ │    │
│   │   └─────────────────────────────────────────────────────────────┘ │    │
│   │                                                                    │    │
│   │   ~/projects ─────────────────────────────► /workspace (ro)       │    │
│   │                                                                    │    │
│   └────────────────────────────────────────────────────────────────────┘    │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Problem Statement

### The Challenge

When working with large Next.js projects (200+ files), Claude Code faces context window limitations that lead to:

1. **Circular Dependencies** - Cannot see full import graph
2. **Server/Client Confusion** - Misses 'use client' boundaries across files
3. **Infinite Re-renders** - Cannot trace state flow through component trees
4. **Repeated Context** - Loads same files multiple times, wasting tokens

### Root Cause

```
Traditional Approach:
┌─────────────────────────────────────────────────────────────────┐
│                                                                 │
│   Claude Code loads:                                            │
│   • UserProfile.tsx       (500 lines)                          │
│   • useUser.ts            (200 lines)                          │
│   • Avatar.tsx            (150 lines)                          │
│   • UserContext.tsx       (100 lines)                          │
│   • types/user.ts         (80 lines)                           │
│   • ... 10 more files     (1000+ lines)                        │
│                                                                 │
│   Total: 2000+ lines = Context overflow!                       │
│   Result: Loses track of relationships, makes mistakes         │
│                                                                 │
└─────────────────────────────────────────────────────────────────┘
```

### The Solution

```
Intelligent Context Approach:
┌─────────────────────────────────────────────────────────────────┐
│                                                                 │
│   Claude Code receives:                                         │
│   {                                                            │
│     "target": "UserProfile.tsx",                               │
│     "summary": "Client component for user display/edit",       │
│     "imports": ["useUser", "Avatar", "UserContext"],           │
│     "serverClientBoundary": "client (has 'use client')",       │
│     "stateFlow": "userData → useUser → Avatar",                │
│     "potentialIssues": [                                       │
│       "useEffect on line 45 has object in deps"                │
│     ],                                                         │
│     "relevantTypes": "interface UserData { id, name, avatar }" │
│   }                                                            │
│                                                                 │
│   Total: ~50 lines of focused context                          │
│   Result: Understands relationships, avoids bugs               │
│                                                                 │
└─────────────────────────────────────────────────────────────────┘
```

---

## 3. Solution Architecture

### Components Overview

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                            MCP Server                                        │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│  ┌─────────────────────────────────────────────────────────────────────┐   │
│  │                         Tool Layer                                   │   │
│  │  ┌──────────────┐ ┌──────────────┐ ┌──────────────┐ ┌────────────┐ │   │
│  │  │   Indexing   │ │    Query     │ │   Analysis   │ │  Context   │ │   │
│  │  │    Tools     │ │    Tools     │ │    Tools     │ │   Tools    │ │   │
│  │  └──────────────┘ └──────────────┘ └──────────────┘ └────────────┘ │   │
│  └─────────────────────────────────────────────────────────────────────┘   │
│                                      │                                      │
│                                      ▼                                      │
│  ┌─────────────────────────────────────────────────────────────────────┐   │
│  │                       Service Layer                                  │   │
│  │  ┌──────────────┐ ┌──────────────┐ ┌──────────────┐ ┌────────────┐ │   │
│  │  │    Parser    │ │   Ollama     │ │    Graph     │ │  Context   │ │   │
│  │  │   Service    │ │   Service    │ │   Analyzer   │ │ Assembler  │ │   │
│  │  └──────────────┘ └──────────────┘ └──────────────┘ └────────────┘ │   │
│  └─────────────────────────────────────────────────────────────────────┘   │
│                                      │                                      │
│                                      ▼                                      │
│  ┌─────────────────────────────────────────────────────────────────────┐   │
│  │                       Database Layer                                 │   │
│  │                                                                      │   │
│  │    PostgreSQL 16 (12GB RAM, in-memory-like performance)             │   │
│  │    ├── Core Tables (files, components, functions, imports)          │   │
│  │    ├── pgvector (semantic embeddings, similarity search)            │   │
│  │    ├── Apache AGE (graph queries, path traversal, cycles)           │   │
│  │    ├── Full-Text Search (tsvector, pg_trgm for fuzzy)              │   │
│  │    └── JSONB (AST storage, structural queries)                      │   │
│  │                                                                      │   │
│  └─────────────────────────────────────────────────────────────────────┘   │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

### Service Responsibilities

| Service | Responsibility |
|---------|---------------|
| **Parser Service** | AST parsing with ts-morph, extract components/hooks/imports |
| **Ollama Service** | Generate summaries and embeddings via local Ollama |
| **Graph Analyzer** | Traverse relationships, detect cycles, find paths using AGE |
| **Context Assembler** | Build optimized context for specific tasks |

### Why PostgreSQL with Extensions?

| Data Type | PostgreSQL Solution | Alternative Considered | Why PostgreSQL Wins |
|-----------|--------------------|-----------------------|---------------------|
| Relational | Core PostgreSQL | SQLite | ACID, concurrent access, better query planner |
| Vector | pgvector | Qdrant, Milvus | Single DB, no network hop, good enough for <100k vectors |
| Graph | Apache AGE | Neo4j | Single DB, Cypher support, no extra container |
| Full-Text | tsvector + pg_trgm | Elasticsearch | Built-in, fuzzy search, no extra service |
| AST/Document | JSONB | MongoDB | Native JSON queries, same ACID guarantees |

---

## 4. System Requirements

### Host Machine

| Component | Minimum | Recommended (Your Setup) |
|-----------|---------|--------------------------|
| RAM | 16GB | 48GB |
| CPU | 4 cores | 8+ cores |
| GPU | None (CPU Ollama) | NVIDIA (GPU Ollama) |
| Storage | 10GB free | 50GB+ SSD |
| OS | Windows 10 21H2+ | Windows 11 |

### WSL2 Configuration

Create or edit `C:\Users\<YourUsername>\.wslconfig`:

```ini
[wsl2]
memory=24GB
swap=8GB
processors=8
localhostForwarding=true
```

After editing, restart WSL:

```powershell
# In PowerShell as Admin
wsl --shutdown
wsl
```

Verify in WSL:

```bash
free -h
# Should show ~24GB total
```

### Memory Distribution

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                      48GB RAM Distribution                                   │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│   Windows Host: 24GB                                                        │
│   ├── Windows OS & Services              ~4GB                               │
│   ├── VS Code / IDE                      ~2GB                               │
│   ├── Browser                            ~4GB                               │
│   └── Headroom                           ~14GB                              │
│                                                                             │
│   WSL2: 24GB                                                                │
│   ├── WSL OS overhead                    ~1GB                               │
│   ├── Ollama (in system RAM)             ~2GB                               │
│   │   └── Models loaded in VRAM:         ~5GB (12GB GPU)                    │
│   │       ├── nomic-embed-text           ~0.3GB                             │
│   │       └── qwen2.5-coder:7b           ~4.5GB                             │
│   ├── PostgreSQL 16                      ~12GB                              │
│   │   ├── shared_buffers                 4GB                                │
│   │   ├── effective_cache_size           10GB                               │
│   │   ├── work_mem                       256MB                              │
│   │   └── maintenance_work_mem           1GB                                │
│   ├── code-intel MCP server              ~500MB                             │
│   ├── Docker overhead                    ~1GB                               │
│   └── Buffer/headroom                    ~3.5GB                             │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## 5. Deployment Model

### Docker Compose Configuration

```yaml
# docker-compose.yml
version: '3.8'

services:
  postgres:
    image: pgvector/pgvector:pg16
    container_name: code-intel-db
    environment:
      POSTGRES_DB: code_intel
      POSTGRES_USER: code_intel
      POSTGRES_PASSWORD: ${DB_PASSWORD:-localdev}
    volumes:
      - postgres_data:/var/lib/postgresql/data
      - ./init.sql:/docker-entrypoint-initdb.d/01-init.sql
      - ./init-age.sql:/docker-entrypoint-initdb.d/02-init-age.sql
    ports:
      - "5432:5432"
    shm_size: 2g
    deploy:
      resources:
        limits:
          memory: 12G
        reservations:
          memory: 8G
    command: >
      postgres
      -c shared_buffers=4GB
      -c effective_cache_size=10GB
      -c work_mem=256MB
      -c maintenance_work_mem=1GB
      -c max_worker_processes=8
      -c max_parallel_workers_per_gather=4
      -c max_parallel_workers=8
      -c synchronous_commit=off
      -c fsync=off
      -c full_page_writes=off
      -c checkpoint_timeout=30min
      -c checkpoint_completion_target=0.9
      -c max_wal_size=4GB
      -c wal_level=minimal
      -c max_wal_senders=0
      -c random_page_cost=1.1
      -c effective_io_concurrency=200
      -c huge_pages=try
      -c wal_buffers=64MB
      -c default_statistics_target=200
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U code_intel"]
      interval: 5s
      timeout: 5s
      retries: 5

  code-intel:
    build: .
    container_name: code-intel
    stdin_open: true
    tty: true
    depends_on:
      postgres:
        condition: service_healthy
    environment:
      - DATABASE_URL=postgresql://code_intel:${DB_PASSWORD:-localdev}@postgres:5432/code_intel
      - OLLAMA_HOST=http://host.docker.internal:11434
      - LOG_LEVEL=info
    volumes:
      - ${HOME}/projects:/workspace:ro
    extra_hosts:
      - "host.docker.internal:host-gateway"
    deploy:
      resources:
        limits:
          memory: 2G

volumes:
  postgres_data:
```

### Database Initialization Scripts

```sql
-- init.sql
-- Enable extensions
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Note: Apache AGE requires separate initialization (see init-age.sql)
```

```sql
-- init-age.sql
-- Apache AGE extension setup
CREATE EXTENSION IF NOT EXISTS age;
LOAD 'age';
SET search_path = ag_catalog, "$user", public;

-- Create the graph for code relationships
SELECT create_graph('code_graph');
```

### Claude Code MCP Configuration

```json
// ~/.config/claude/mcp_servers.json (or equivalent path)
{
  "mcpServers": {
    "nextjs-code-intel": {
      "command": "docker",
      "args": [
        "exec", "-i", "code-intel",
        "node", "dist/index.js", "server"
      ]
    }
  }
}
```

### Startup Workflow

```bash
# One-time setup
cd ~/code-intel
docker compose build

# Daily workflow
ollama serve &                    # Start Ollama (background)
docker compose up -d              # Start PostgreSQL + MCP server
claude                            # Launch Claude Code

# Or create an alias in ~/.bashrc:
alias code-intel-start='ollama serve & docker compose -f ~/code-intel/docker-compose.yml up -d'
```

### Dockerfile

```dockerfile
# Dockerfile
FROM node:20-slim AS builder

WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:20-slim AS runner

WORKDIR /app

# Install PostgreSQL client for healthchecks/debugging
RUN apt-get update && apt-get install -y postgresql-client && rm -rf /var/lib/apt/lists/*

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./

ENV NODE_ENV=production

ENTRYPOINT ["node", "dist/index.js"]
CMD ["server"]
```

---

## 6. Database Design

### PostgreSQL Extensions Used

| Extension | Version | Purpose |
|-----------|---------|---------|
| pgvector | 0.6+ | Vector embeddings and similarity search |
| age | 1.4+ | Graph database (Apache AGE, Cypher queries) |
| pg_trgm | (built-in) | Trigram matching for fuzzy search |

### Schema Overview

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                         PostgreSQL Schema                                    │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│   RELATIONAL TABLES                 VECTOR TABLES                           │
│   ─────────────────                 ─────────────                           │
│   files                             embeddings                              │
│   components                        (uses vector type)                      │
│   functions                                                                 │
│   types                             GRAPH (Apache AGE)                      │
│   imports                           ───────────────────                     │
│   effects                           code_graph.file_node                    │
│   state_usage                       code_graph.component_node               │
│                                     code_graph.imports_edge                 │
│   FULL-TEXT SEARCH                  code_graph.renders_edge                 │
│   ────────────────                  code_graph.uses_edge                    │
│   (tsvector columns)                                                        │
│   (GIN indexes)                     JSONB COLUMNS                           │
│                                     ─────────────                           │
│   ISSUES/ANALYSIS                   components.ast_data                     │
│   ───────────────                   functions.ast_data                      │
│   issues                            effects.dependency_analysis             │
│   circular_deps_cache                                                       │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

### Full Schema Definition

```sql
-- ============================================================================
-- RELATIONAL TABLES (Core Metadata)
-- ============================================================================

-- Indexed files
CREATE TABLE files (
    id SERIAL PRIMARY KEY,
    path TEXT UNIQUE NOT NULL,
    relative_path TEXT NOT NULL,
    hash TEXT NOT NULL,
    file_type TEXT NOT NULL,  -- 'page', 'component', 'hook', 'util', 'api', 'type', 'config'
    is_server_component BOOLEAN DEFAULT FALSE,
    has_use_client BOOLEAN DEFAULT FALSE,
    has_use_server BOOLEAN DEFAULT FALSE,
    loc INTEGER,
    last_indexed TIMESTAMPTZ DEFAULT NOW(),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    
    -- Full-text search vector
    search_vector TSVECTOR GENERATED ALWAYS AS (
        setweight(to_tsvector('english', coalesce(relative_path, '')), 'A') ||
        setweight(to_tsvector('english', coalesce(file_type, '')), 'B')
    ) STORED
);

-- React components
CREATE TABLE components (
    id SERIAL PRIMARY KEY,
    file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    component_type TEXT NOT NULL,  -- 'functional', 'forwardRef', 'memo', 'class'
    is_default_export BOOLEAN DEFAULT FALSE,
    is_server_component BOOLEAN DEFAULT FALSE,
    props_interface TEXT,
    line_start INTEGER,
    line_end INTEGER,
    summary TEXT,
    
    -- AST data for structural queries
    ast_data JSONB,
    
    -- Full-text search
    search_vector TSVECTOR GENERATED ALWAYS AS (
        setweight(to_tsvector('english', coalesce(name, '')), 'A') ||
        setweight(to_tsvector('english', coalesce(summary, '')), 'B') ||
        setweight(to_tsvector('english', coalesce(props_interface, '')), 'C')
    ) STORED,
    
    UNIQUE(file_id, name)
);

-- Functions and hooks
CREATE TABLE functions (
    id SERIAL PRIMARY KEY,
    file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    function_type TEXT NOT NULL,  -- 'hook', 'utility', 'handler', 'serverAction'
    is_exported BOOLEAN DEFAULT FALSE,
    is_async BOOLEAN DEFAULT FALSE,
    parameters JSONB,  -- [{name, type, optional, defaultValue}]
    return_type TEXT,
    line_start INTEGER,
    line_end INTEGER,
    summary TEXT,
    
    -- AST data
    ast_data JSONB,
    
    -- Full-text search
    search_vector TSVECTOR GENERATED ALWAYS AS (
        setweight(to_tsvector('english', coalesce(name, '')), 'A') ||
        setweight(to_tsvector('english', coalesce(summary, '')), 'B')
    ) STORED,
    
    UNIQUE(file_id, name)
);

-- Type definitions
CREATE TABLE types (
    id SERIAL PRIMARY KEY,
    file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,  -- 'interface', 'type', 'enum'
    definition TEXT,
    is_exported BOOLEAN DEFAULT FALSE,
    properties JSONB,  -- Parsed properties for interfaces
    
    search_vector TSVECTOR GENERATED ALWAYS AS (
        setweight(to_tsvector('english', coalesce(name, '')), 'A') ||
        setweight(to_tsvector('english', coalesce(definition, '')), 'B')
    ) STORED,
    
    UNIQUE(file_id, name)
);

-- Import relationships (relational view, also in graph)
CREATE TABLE imports (
    id SERIAL PRIMARY KEY,
    source_file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    target_file_id INTEGER REFERENCES files(id) ON DELETE CASCADE,
    target_path TEXT NOT NULL,
    import_type TEXT NOT NULL,  -- 'default', 'named', 'namespace', 'side-effect'
    imported_names JSONB,  -- ['name1', 'name2']
    is_type_only BOOLEAN DEFAULT FALSE,
    line_number INTEGER
);

-- State management tracking
CREATE TABLE state_usage (
    id SERIAL PRIMARY KEY,
    file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    component_id INTEGER NOT NULL REFERENCES components(id) ON DELETE CASCADE,
    state_type TEXT NOT NULL,  -- 'useState', 'useReducer', 'context', 'zustand', 'redux'
    state_name TEXT NOT NULL,
    setter_name TEXT,
    initial_value TEXT,
    line_number INTEGER
);

-- Effect dependencies
CREATE TABLE effects (
    id SERIAL PRIMARY KEY,
    file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    component_id INTEGER NOT NULL REFERENCES components(id) ON DELETE CASCADE,
    effect_type TEXT NOT NULL,  -- 'useEffect', 'useLayoutEffect', 'useMemo', 'useCallback'
    dependencies JSONB,  -- ['dep1', 'dep2'] or null for no deps array
    has_empty_deps BOOLEAN DEFAULT FALSE,
    has_no_deps BOOLEAN DEFAULT FALSE,
    reads_state JSONB,
    writes_state JSONB,
    line_start INTEGER,
    line_end INTEGER,
    
    -- Detailed dependency analysis
    dependency_analysis JSONB  -- {stable: [], unstable: [], missing: []}
);

-- ============================================================================
-- VECTOR TABLES (pgvector)
-- ============================================================================

CREATE TABLE embeddings (
    id SERIAL PRIMARY KEY,
    entity_type TEXT NOT NULL,  -- 'component', 'function', 'file'
    entity_id INTEGER NOT NULL,
    chunk_type TEXT NOT NULL,   -- 'full', 'summary', 'signature'
    embedding vector(768) NOT NULL,  -- nomic-embed-text dimension
    created_at TIMESTAMPTZ DEFAULT NOW(),
    
    UNIQUE(entity_type, entity_id, chunk_type)
);

-- HNSW index for fast similarity search
CREATE INDEX ON embeddings USING hnsw (embedding vector_cosine_ops);

-- ============================================================================
-- ANALYSIS TABLES
-- ============================================================================

-- Detected issues
CREATE TABLE issues (
    id SERIAL PRIMARY KEY,
    file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    component_id INTEGER REFERENCES components(id) ON DELETE CASCADE,
    issue_type TEXT NOT NULL,
    severity TEXT NOT NULL,  -- 'error', 'warning', 'info'
    message TEXT NOT NULL,
    line_number INTEGER,
    suggestion TEXT,
    auto_fixable BOOLEAN DEFAULT FALSE,
    detected_at TIMESTAMPTZ DEFAULT NOW()
);

-- Circular dependency cache
CREATE TABLE circular_deps_cache (
    id SERIAL PRIMARY KEY,
    cycle_hash TEXT UNIQUE NOT NULL,
    files JSONB NOT NULL,
    detected_at TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================================
-- INDEXES
-- ============================================================================

-- B-tree indexes
CREATE INDEX idx_files_path ON files(path);
CREATE INDEX idx_files_type ON files(file_type);
CREATE INDEX idx_files_server ON files(is_server_component);
CREATE INDEX idx_components_file ON components(file_id);
CREATE INDEX idx_components_name ON components(name);
CREATE INDEX idx_components_server ON components(is_server_component);
CREATE INDEX idx_functions_file ON functions(file_id);
CREATE INDEX idx_functions_type ON functions(function_type);
CREATE INDEX idx_imports_source ON imports(source_file_id);
CREATE INDEX idx_imports_target ON imports(target_file_id);
CREATE INDEX idx_effects_component ON effects(component_id);
CREATE INDEX idx_issues_file ON issues(file_id);
CREATE INDEX idx_issues_type ON issues(issue_type);
CREATE INDEX idx_issues_severity ON issues(severity);

-- GIN indexes for full-text search
CREATE INDEX idx_files_search ON files USING GIN(search_vector);
CREATE INDEX idx_components_search ON components USING GIN(search_vector);
CREATE INDEX idx_functions_search ON functions USING GIN(search_vector);
CREATE INDEX idx_types_search ON types USING GIN(search_vector);

-- GIN indexes for JSONB
CREATE INDEX idx_components_ast ON components USING GIN(ast_data);
CREATE INDEX idx_functions_ast ON functions USING GIN(ast_data);
CREATE INDEX idx_effects_deps ON effects USING GIN(dependencies);
CREATE INDEX idx_effects_analysis ON effects USING GIN(dependency_analysis);

-- Trigram indexes for fuzzy search
CREATE INDEX idx_components_name_trgm ON components USING GIN(name gin_trgm_ops);
CREATE INDEX idx_functions_name_trgm ON functions USING GIN(name gin_trgm_ops);
```

### Graph Schema (Apache AGE)

```sql
-- Graph is created in init-age.sql
-- These are the vertex and edge labels used

-- Vertices (Nodes)
-- -----------------
-- file_node: {path, name, file_type, is_server}
-- component_node: {name, file_path, is_server, component_type}
-- function_node: {name, file_path, function_type, is_async}
-- state_node: {name, component_path, state_type}

-- Edges (Relationships)
-- ---------------------
-- imports: file_node -> file_node {names, is_type_only, line}
-- contains: file_node -> component_node | function_node
-- renders: component_node -> component_node {props_passed, is_conditional}
-- uses_hook: component_node -> function_node {line}
-- manages_state: component_node -> state_node
-- reads_state: component_node -> state_node
-- writes_state: component_node -> state_node
-- passes_state: component_node -> component_node {state_name, prop_name}
```

### Example Queries

#### Relational Query
```sql
-- Find all client components using useState
SELECT c.name, f.relative_path, c.summary
FROM components c
JOIN files f ON c.file_id = f.id
WHERE c.is_server_component = FALSE
  AND c.ast_data @> '{"hooks": ["useState"]}'::jsonb;
```

#### Vector Similarity Query
```sql
-- Find components similar to a query embedding
SELECT 
    c.name,
    f.relative_path,
    c.summary,
    1 - (e.embedding <=> $1::vector) AS similarity
FROM embeddings e
JOIN components c ON e.entity_type = 'component' AND e.entity_id = c.id
JOIN files f ON c.file_id = f.id
WHERE e.chunk_type = 'summary'
ORDER BY e.embedding <=> $1::vector
LIMIT 10;
```

#### Full-Text Search Query
```sql
-- Search for authentication-related code
SELECT 
    c.name,
    f.relative_path,
    ts_rank(c.search_vector, query) AS rank
FROM components c
JOIN files f ON c.file_id = f.id,
     plainto_tsquery('english', 'user authentication login') AS query
WHERE c.search_vector @@ query
ORDER BY rank DESC
LIMIT 10;
```

#### Fuzzy Search Query
```sql
-- Find components with names similar to "UserProfle" (typo)
SELECT name, similarity(name, 'UserProfle') AS sim
FROM components
WHERE name % 'UserProfle'
ORDER BY sim DESC
LIMIT 5;
```

#### Graph Query (Cypher via AGE)
```sql
-- Find circular import dependencies
SELECT * FROM cypher('code_graph', $$
    MATCH path = (f:file_node)-[:imports*2..6]->(f)
    RETURN [n IN nodes(path) | n.path] AS cycle
    LIMIT 10
$$) AS (cycle agtype);

-- Find all components rendered by a specific component
SELECT * FROM cypher('code_graph', $$
    MATCH (parent:component_node {name: 'UserProfile'})-[:renders*1..3]->(child:component_node)
    RETURN child.name AS component, child.file_path AS file
$$) AS (component agtype, file agtype);

-- Trace state flow from origin to consumers
SELECT * FROM cypher('code_graph', $$
    MATCH (origin:component_node)-[:manages_state]->(s:state_node {name: 'userData'})
    MATCH path = (origin)-[:passes_state*1..5]->(consumer:component_node)
    RETURN origin.name AS origin,
           [n IN nodes(path) | n.name] AS flow_path,
           consumer.name AS consumer
$$) AS (origin agtype, flow_path agtype, consumer agtype);
```

#### AST Structural Query (JSONB)
```sql
-- Find useEffect hooks with missing dependencies
SELECT 
    c.name AS component,
    f.relative_path,
    e.line_start,
    e.dependencies,
    e.dependency_analysis->'missing' AS missing_deps
FROM effects e
JOIN components c ON e.component_id = c.id
JOIN files f ON e.file_id = f.id
WHERE e.effect_type = 'useEffect'
  AND jsonb_array_length(e.dependency_analysis->'missing') > 0;

-- Find components with more than 5 props
SELECT c.name, f.relative_path, jsonb_array_length(c.ast_data->'props') AS prop_count
FROM components c
JOIN files f ON c.file_id = f.id
WHERE jsonb_array_length(c.ast_data->'props') > 5
ORDER BY prop_count DESC;
```

---

## 7. MCP Tools Specification

### Tool Categories Overview

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                              MCP Tools                                       │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│  INDEXING (4)             QUERY (6)                ANALYSIS (4)             │
│  ────────────             ─────────                ────────────             │
│  • reindex_files          • get_component          • check_circular_deps   │
│  • reindex_directory      • search_semantic        • check_server_client   │
│  • reindex_project        • search_code            • detect_render_issues  │
│  • index_status           • search_fuzzy           • analyze_effects       │
│                           • get_imports                                     │
│                           • get_dependents                                  │
│                                                                             │
│  CONTEXT (3)              GRAPH (4)                UTILITY (2)              │
│  ───────────              ─────────                ───────────              │
│  • get_working_context    • find_path              • health_check          │
│  • explain_relationship   • get_render_tree        • get_config            │
│  • trace_state_flow       • get_import_chain                               │
│                           • find_cycles                                     │
│                                                                             │
│                           Total: 23 Tools                                   │
└─────────────────────────────────────────────────────────────────────────────┘
```

### Indexing Tools

#### `reindex_files`

```typescript
{
  name: "reindex_files",
  description: "Reindex specific files after modification. Call this after editing files.",
  inputSchema: {
    type: "object",
    properties: {
      paths: {
        type: "array",
        items: { type: "string" },
        description: "Array of file paths to reindex (relative to workspace)"
      }
    },
    required: ["paths"]
  },
  returns: {
    indexed: number,
    components_found: number,
    functions_found: number,
    issues_detected: number,
    errors: Array<{ path: string, error: string }>,
    duration_ms: number
  }
}
```

#### `reindex_directory`

```typescript
{
  name: "reindex_directory",
  description: "Reindex all files in a directory",
  inputSchema: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "Directory path (relative to workspace)"
      },
      recursive: {
        type: "boolean",
        default: true
      }
    },
    required: ["path"]
  }
}
```

#### `reindex_project`

```typescript
{
  name: "reindex_project",
  description: "Full project reindex. Use sparingly - can take several minutes for large projects.",
  inputSchema: {
    type: "object",
    properties: {
      force: {
        type: "boolean",
        default: false,
        description: "Reindex all files even if unchanged"
      }
    }
  }
}
```

#### `index_status`

```typescript
{
  name: "index_status",
  description: "Get index statistics and health information",
  inputSchema: { type: "object", properties: {} },
  returns: {
    database: {
      connected: boolean,
      size_mb: number,
      extensions: string[]
    },
    index: {
      total_files: number,
      total_components: number,
      total_functions: number,
      total_types: number,
      total_embeddings: number,
      last_full_index: string,
      files_needing_reindex: number
    },
    issues: {
      errors: number,
      warnings: number,
      by_type: Record<string, number>
    },
    ollama: {
      connected: boolean,
      models_available: string[]
    }
  }
}
```

### Query Tools

#### `get_component`

```typescript
{
  name: "get_component",
  description: "Get detailed information about a specific component",
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string" },
      file_path: { type: "string", description: "Optional, needed if name is ambiguous" }
    },
    required: ["name"]
  },
  returns: {
    name: string,
    file: string,
    type: string,
    isServerComponent: boolean,
    summary: string,
    props: Array<{ name: string, type: string, required: boolean, defaultValue?: string }>,
    hooks: Array<{ name: string, line: number }>,
    renders: Array<{ name: string, file: string, propsPasssed: string[] }>,
    renderedBy: Array<{ name: string, file: string }>,
    stateVariables: Array<{ name: string, setter: string, type: string }>,
    effects: Array<{ type: string, deps: string[], line: number, issues: string[] }>,
    issues: Array<{ type: string, severity: string, message: string, line: number }>
  }
}
```

#### `search_semantic`

```typescript
{
  name: "search_semantic",
  description: "Semantic search using natural language (uses AI embeddings)",
  inputSchema: {
    type: "object",
    properties: {
      query: { type: "string", description: "Natural language query" },
      limit: { type: "number", default: 10 },
      entity_types: { 
        type: "array", 
        items: { type: "string", enum: ["component", "function", "file"] },
        default: ["component", "function"]
      },
      min_similarity: { type: "number", default: 0.5 }
    },
    required: ["query"]
  }
}
```

#### `search_code`

```typescript
{
  name: "search_code",
  description: "Full-text search across code (faster than semantic, good for exact terms)",
  inputSchema: {
    type: "object",
    properties: {
      query: { type: "string", description: "Search terms" },
      limit: { type: "number", default: 10 },
      file_types: { type: "array", items: { type: "string" } }
    },
    required: ["query"]
  }
}
```

#### `search_fuzzy`

```typescript
{
  name: "search_fuzzy",
  description: "Fuzzy search for names (handles typos)",
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string", description: "Approximate name to find" },
      entity_type: { type: "string", enum: ["component", "function", "type", "file"] },
      limit: { type: "number", default: 5 }
    },
    required: ["name"]
  }
}
```

#### `get_imports`

```typescript
{
  name: "get_imports",
  description: "Get what a file imports (dependencies)",
  inputSchema: {
    type: "object",
    properties: {
      file_path: { type: "string" },
      depth: { type: "number", default: 1, description: "1 = direct only, 2+ = transitive" }
    },
    required: ["file_path"]
  }
}
```

#### `get_dependents`

```typescript
{
  name: "get_dependents",
  description: "Get what imports this file (reverse dependencies)",
  inputSchema: {
    type: "object",
    properties: {
      file_path: { type: "string" },
      depth: { type: "number", default: 1 }
    },
    required: ["file_path"]
  }
}
```

### Analysis Tools

#### `check_circular_deps`

```typescript
{
  name: "check_circular_deps",
  description: "Detect circular import dependencies using graph analysis",
  inputSchema: {
    type: "object",
    properties: {
      scope: { type: "string", description: "Directory to check (default: entire project)" },
      max_cycle_length: { type: "number", default: 10 },
      include_type_only: { type: "boolean", default: false }
    }
  },
  returns: {
    cycles: Array<{
      files: string[],
      length: number,
      severity: "error" | "warning",
      suggestion: string
    }>,
    total_cycles: number,
    affected_files: number
  }
}
```

#### `check_server_client`

```typescript
{
  name: "check_server_client",
  description: "Check for Next.js server/client component boundary violations",
  inputSchema: {
    type: "object",
    properties: {
      file_path: { type: "string", description: "Specific file or omit for full project" }
    }
  },
  returns: {
    violations: Array<{
      file: string,
      line: number,
      type: "hook_in_server" | "async_client" | "invalid_import" | "missing_use_client",
      message: string,
      suggestion: string
    }>,
    summary: {
      server_components: number,
      client_components: number,
      boundary_files: number,
      total_violations: number
    }
  }
}
```

#### `detect_render_issues`

```typescript
{
  name: "detect_render_issues",
  description: "Detect potential infinite re-render patterns",
  inputSchema: {
    type: "object",
    properties: {
      component: { type: "string" },
      file_path: { type: "string" }
    }
  },
  returns: {
    risks: Array<{
      component: string,
      file: string,
      type: "effect_state_loop" | "missing_deps" | "object_in_deps" | "function_in_deps" | "setState_in_render",
      severity: "error" | "warning",
      line: number,
      code_snippet: string,
      explanation: string,
      suggestion: string
    }>
  }
}
```

#### `analyze_effects`

```typescript
{
  name: "analyze_effects",
  description: "Deep analysis of useEffect/useMemo/useCallback dependencies",
  inputSchema: {
    type: "object",
    properties: {
      file_path: { type: "string" },
      component: { type: "string" }
    }
  },
  returns: {
    effects: Array<{
      type: string,
      line: number,
      dependencies: {
        declared: string[],
        stable: string[],    // Won't cause re-runs
        unstable: string[],  // May cause re-runs
        missing: string[],   // Used but not declared
        unnecessary: string[] // Declared but not used
      },
      has_cleanup: boolean,
      issues: string[],
      suggestions: string[]
    }>
  }
}
```

### Context Tools

#### `get_working_context` (Primary Tool)

```typescript
{
  name: "get_working_context",
  description: "Get optimized context for working on a specific task. PRIMARY TOOL for understanding code without loading full files.",
  inputSchema: {
    type: "object",
    properties: {
      task: {
        type: "string",
        description: "What you're trying to do"
      },
      focus_files: {
        type: "array",
        items: { type: "string" },
        description: "Primary files you're working with"
      },
      max_tokens: {
        type: "number",
        default: 4000,
        description: "Maximum context size"
      },
      include_types: {
        type: "boolean",
        default: true
      },
      include_issues: {
        type: "boolean",
        default: true
      }
    },
    required: ["task"]
  },
  returns: {
    focus_components: Array<{
      name: string,
      file: string,
      summary: string,
      isServerComponent: boolean,
      hooks: string[],
      props: string,  // TypeScript interface
      relevance_score: number
    }>,
    imports: Array<{
      file: string,
      relevance: "high" | "medium" | "low",
      summary: string,
      exports_used: string[]
    }>,
    relevant_types: Array<{
      name: string,
      file: string,
      definition: string
    }>,
    state_flow: {
      sources: Array<{ component: string, state: string, type: string }>,
      flows: Array<{ from: string, to: string, via: string }>
    },
    issues: Array<{
      file: string,
      type: string,
      severity: string,
      message: string,
      line: number
    }>,
    suggestions: string[],
    see_also: Array<{
      file: string,
      reason: string
    }>,
    meta: {
      tokens_used: number,
      files_analyzed: number,
      query_time_ms: number
    }
  }
}
```

#### `explain_relationship`

```typescript
{
  name: "explain_relationship",
  description: "Explain how two files/components are related",
  inputSchema: {
    type: "object",
    properties: {
      source: { type: "string" },
      target: { type: "string" }
    },
    required: ["source", "target"]
  },
  returns: {
    relationship_type: "imports" | "imported_by" | "renders" | "rendered_by" | "shares_state" | "no_direct_relation",
    shortest_path: string[],
    all_paths: string[][],  // Up to 5 paths
    data_flow_description: string,
    shared_dependencies: string[]
  }
}
```

#### `trace_state_flow`

```typescript
{
  name: "trace_state_flow",
  description: "Trace how state flows through the component tree",
  inputSchema: {
    type: "object",
    properties: {
      state_name: { type: "string" },
      origin_file: { type: "string" }
    },
    required: ["state_name", "origin_file"]
  },
  returns: {
    origin: {
      component: string,
      file: string,
      state_type: string,
      line: number
    },
    consumers: Array<{
      component: string,
      file: string,
      received_as: string,
      depth: number,
      transforms: string[]
    }>,
    potential_issues: Array<{
      type: string,
      description: string,
      components_affected: string[]
    }>
  }
}
```

### Graph Tools

#### `find_path`

```typescript
{
  name: "find_path",
  description: "Find shortest path between two files/components in the dependency graph",
  inputSchema: {
    type: "object",
    properties: {
      from: { type: "string" },
      to: { type: "string" },
      relationship_types: {
        type: "array",
        items: { type: "string", enum: ["imports", "renders", "uses_hook", "passes_state"] },
        default: ["imports", "renders"]
      }
    },
    required: ["from", "to"]
  }
}
```

#### `get_render_tree`

```typescript
{
  name: "get_render_tree",
  description: "Get the component render tree from an entry point",
  inputSchema: {
    type: "object",
    properties: {
      entry_point: { type: "string", description: "Page or component path" },
      max_depth: { type: "number", default: 5 }
    },
    required: ["entry_point"]
  },
  returns: {
    tree: ComponentTreeNode,  // Recursive structure
    stats: {
      total_components: number,
      server_components: number,
      client_components: number,
      max_depth_reached: number
    },
    boundaries: Array<{
      parent: string,
      child: string,
      boundary_type: "server_to_client" | "client_to_server"
    }>
  }
}
```

#### `get_import_chain`

```typescript
{
  name: "get_import_chain",
  description: "Get the full import chain between two files",
  inputSchema: {
    type: "object",
    properties: {
      from_file: { type: "string" },
      to_file: { type: "string" },
      max_depth: { type: "number", default: 10 }
    },
    required: ["from_file", "to_file"]
  },
  returns: {
    paths: string[][],
    shortest_path_length: number,
    has_circular: boolean
  }
}
```

#### `find_cycles`

```typescript
{
  name: "find_cycles",
  description: "Find all cycles involving a specific file",
  inputSchema: {
    type: "object",
    properties: {
      file_path: { type: "string" },
      max_cycle_length: { type: "number", default: 6 }
    },
    required: ["file_path"]
  },
  returns: {
    cycles: Array<{
      path: string[],
      length: number
    }>,
    is_part_of_cycle: boolean
  }
}
```

### Utility Tools

#### `health_check`

```typescript
{
  name: "health_check",
  description: "Check health of all services",
  inputSchema: { type: "object", properties: {} },
  returns: {
    postgresql: { status: "ok" | "error", latency_ms: number, version: string },
    ollama: { status: "ok" | "error" | "not_configured", models: string[] },
    workspace: { status: "ok" | "error", path: string, files_count: number }
  }
}
```

#### `get_config`

```typescript
{
  name: "get_config",
  description: "Get current server configuration",
  inputSchema: { type: "object", properties: {} },
  returns: {
    workspace_path: string,
    database_url: string,  // Masked
    ollama_host: string,
    embedding_model: string,
    summary_model: string,
    index_extensions: string[],
    ignore_patterns: string[]
  }
}
```

---

## 8. Ollama Integration

### Model Configuration

| Task | Model | VRAM | Notes |
|------|-------|------|-------|
| Embeddings | nomic-embed-text | ~0.3GB | Fast, 768 dimensions |
| Summaries | qwen2.5-coder:7b | ~4.5GB | Excellent code understanding |
| Classification | qwen2.5-coder:7b | (shared) | Component type detection |

**Total VRAM Usage**: ~5GB of 12GB (leaves 7GB headroom)

### Why qwen2.5-coder?

| Capability | llama3.2:3b | qwen2.5-coder:7b |
|------------|-------------|------------------|
| Code understanding | ⭐⭐ | ⭐⭐⭐⭐⭐ |
| React/TypeScript patterns | ⭐⭐ | ⭐⭐⭐⭐⭐ |
| JSON output reliability | ⭐⭐⭐ | ⭐⭐⭐⭐ |
| Instruction following | ⭐⭐⭐ | ⭐⭐⭐⭐ |
| Speed (12GB VRAM) | ~100 tok/s | ~60 tok/s |

### Model Setup

```bash
# Pull required models
ollama pull nomic-embed-text
ollama pull qwen2.5-coder:7b

# Verify models
ollama list

# Test embedding
curl http://localhost:11434/api/embeddings -d '{
  "model": "nomic-embed-text",
  "prompt": "React component for user authentication"
}'

# Test summary generation
curl http://localhost:11434/api/generate -d '{
  "model": "qwen2.5-coder:7b",
  "prompt": "Summarize this React component in one sentence: export function Button({ onClick, children }) { return <button onClick={onClick}>{children}</button> }",
  "stream": false
}'
```

### Upgrade Path

If you find summaries lacking detail, you can upgrade to the 14B model:

```bash
# Upgrade to larger model (still fits in 12GB VRAM)
ollama pull qwen2.5-coder:14b

# Update environment variable
SUMMARY_MODEL=qwen2.5-coder:14b
```

| Model | Quality | Speed | VRAM |
|-------|---------|-------|------|
| qwen2.5-coder:7b | Good | ~60 tok/s | ~4.5GB |
| qwen2.5-coder:14b | Excellent | ~35 tok/s | ~8.5GB |

### Ollama Service Implementation

```typescript
// src/services/ollama.ts

import { Ollama } from 'ollama';

interface OllamaConfig {
  host: string;
  embeddingModel: string;
  summaryModel: string;
}

const DEFAULT_CONFIG: OllamaConfig = {
  host: 'http://localhost:11434',
  embeddingModel: 'nomic-embed-text',
  summaryModel: 'qwen2.5-coder:7b',
};

export class OllamaService {
  private client: Ollama;
  private config: OllamaConfig;
  private isAvailable: boolean = false;

  constructor(config: Partial<OllamaConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.client = new Ollama({ host: this.config.host });
  }

  async checkHealth(): Promise<boolean> {
    try {
      const models = await this.client.list();
      const hasEmbedding = models.models.some(m => m.name.includes(this.config.embeddingModel));
      const hasSummary = models.models.some(m => m.name.includes(this.config.summaryModel));
      this.isAvailable = hasEmbedding && hasSummary;
      return this.isAvailable;
    } catch {
      this.isAvailable = false;
      return false;
    }
  }

  async generateEmbedding(text: string): Promise<number[]> {
    if (!this.isAvailable) {
      throw new Error('Ollama not available');
    }
    
    const response = await this.client.embeddings({
      model: this.config.embeddingModel,
      prompt: text.slice(0, 8000)  // Limit input size
    });
    
    return response.embedding;
  }

  async generateSummary(code: string, context: ComponentContext): Promise<string> {
    if (!this.isAvailable) {
      return this.fallbackSummary(context);
    }

    const prompt = `You are a code analyzer. Summarize this ${context.type} in 1-2 sentences. Focus on WHAT it does, not HOW. Be concise.

Name: ${context.name}
Type: ${context.componentType || 'component'}
${context.isServer ? 'Server Component' : 'Client Component'}

Code:
\`\`\`typescript
${code.slice(0, 4000)}
\`\`\`

Summary:`;

    const response = await this.client.generate({
      model: this.config.summaryModel,
      prompt,
      options: {
        temperature: 0.1,
        num_predict: 150
      }
    });

    return response.response.trim();
  }

  async analyzeEffectDependencies(effectCode: string, componentContext: string): Promise<DependencyAnalysis> {
    const prompt = `Analyze this React effect's dependencies. Return ONLY valid JSON, no explanation.

Component context:
${componentContext}

Effect code:
\`\`\`typescript
${effectCode}
\`\`\`

Return this exact JSON structure:
{
  "stable": ["dependencies that won't change between renders"],
  "unstable": ["dependencies that may change and cause re-runs"],
  "missing": ["variables used in effect but not in deps array"],
  "unnecessary": ["deps declared but not used in effect"]
}

JSON:`;

    const response = await this.client.generate({
      model: this.config.summaryModel,
      prompt,
      options: { temperature: 0 },
      format: 'json'
    });

    try {
      return JSON.parse(response.response);
    } catch {
      return { stable: [], unstable: [], missing: [], unnecessary: [] };
    }
  }

  async classifyComponent(code: string): Promise<ComponentClassification> {
    const prompt = `Analyze this React/Next.js code and return ONLY valid JSON.

Code:
\`\`\`typescript
${code.slice(0, 3000)}
\`\`\`

Return this exact JSON structure:
{
  "isServerComponent": true/false,
  "componentType": "functional" | "forwardRef" | "memo" | "class" | "hook" | "utility",
  "usesClientFeatures": ["useState", "useEffect", etc if any],
  "usesServerFeatures": ["headers", "cookies", etc if any],
  "hasAsyncOperations": true/false
}

JSON:`;

    const response = await this.client.generate({
      model: this.config.summaryModel,
      prompt,
      options: { temperature: 0 },
      format: 'json'
    });

    try {
      return JSON.parse(response.response);
    } catch {
      return this.fallbackClassification(code);
    }
  }

  private fallbackSummary(context: ComponentContext): string {
    const type = context.isServer ? 'Server' : 'Client';
    return `${type} ${context.componentType || 'component'} "${context.name}"`;
  }

  private fallbackClassification(code: string): ComponentClassification {
    return {
      isServerComponent: !code.includes("'use client'") && !code.includes('"use client"'),
      componentType: 'functional',
      usesClientFeatures: [],
      usesServerFeatures: [],
      hasAsyncOperations: code.includes('async ')
    };
  }
}
```

### Embedding Strategy

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                         What Gets Embedded                                   │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│   Entity Type      Chunk Type     Content                                   │
│   ───────────      ──────────     ───────                                   │
│   component        summary        AI-generated summary text                 │
│   component        signature      Props interface + hook list               │
│   function         summary        AI-generated summary text                 │
│   function         signature      Parameters + return type                  │
│   file             summary        Combined summary of main exports          │
│                                                                             │
│   NOT Embedded (too noisy / not useful for semantic search):               │
│   • Full file contents                                                      │
│   • Implementation details                                                  │
│   • Import statements                                                       │
│   • Comments / JSDoc (could add later)                                      │
│                                                                             │
│   Total vectors per file: ~2-5 (manageable for pgvector)                   │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

### Graceful Degradation

When Ollama is unavailable:

| Feature | Fallback Behavior |
|---------|-------------------|
| Summaries | Use component name + type as summary |
| Embeddings | Skip semantic search, use full-text only |
| Effect analysis | Use basic AST-based detection |
| Classification | Use pattern matching on code |

---

## 9. CLI Interface

### Command Structure

```
code-intel <command> [options]

Commands:
  server              Start the MCP server (stdio mode)
  reindex [paths...]  Reindex files or directories
  status              Show index status
  search <query>      Search the index
  check               Run analysis checks
  query <name>        Query a specific component/function

Global Options:
  --workspace, -w     Project root (default: /workspace)
  --db                Database URL (default: from env)
  --verbose, -v       Verbose output
  --json              JSON output format
```

### Implementation

```typescript
// src/cli.ts
import { Command } from 'commander';
import { CodeIntelService } from './services';

const program = new Command();

program
  .name('code-intel')
  .description('Next.js Code Intelligence CLI')
  .version('2.0.0');

// Server command (MCP mode)
program
  .command('server')
  .description('Start MCP server on stdio')
  .action(async () => {
    const { startMcpServer } = await import('./server');
    await startMcpServer();
  });

// Reindex command
program
  .command('reindex [paths...]')
  .description('Reindex files or directories')
  .option('-a, --all', 'Full project reindex')
  .option('-f, --force', 'Force reindex unchanged files')
  .option('--no-embeddings', 'Skip embedding generation')
  .action(async (paths, options) => {
    const service = await CodeIntelService.create();
    
    if (options.all) {
      console.log('Starting full project reindex...');
      const result = await service.reindexProject({ 
        force: options.force,
        generateEmbeddings: options.embeddings !== false
      });
      console.log(`✓ Indexed ${result.files} files (${result.components} components, ${result.functions} functions)`);
      console.log(`  Issues found: ${result.issues.errors} errors, ${result.issues.warnings} warnings`);
      console.log(`  Duration: ${result.duration_ms}ms`);
    } else if (paths.length > 0) {
      const result = await service.reindexPaths(paths);
      console.log(`✓ Indexed ${result.files} files`);
    } else {
      const result = await service.reindexChanged();
      console.log(`✓ Indexed ${result.files} changed files`);
    }
    
    await service.close();
  });

// Status command
program
  .command('status')
  .description('Show index status')
  .option('--json', 'JSON output')
  .action(async (options) => {
    const service = await CodeIntelService.create();
    const status = await service.getStatus();
    
    if (options.json) {
      console.log(JSON.stringify(status, null, 2));
    } else {
      console.log(`
╔══════════════════════════════════════════════════════════╗
║              Code Intelligence Index Status               ║
╠══════════════════════════════════════════════════════════╣
║  Database                                                 ║
║    PostgreSQL: ${status.database.connected ? '✓ Connected' : '✗ Disconnected'}                              
║    Size: ${status.database.size_mb.toFixed(2)} MB                                      
║    Extensions: ${status.database.extensions.join(', ')}   
║                                                           ║
║  Index                                                    ║
║    Files: ${status.index.total_files.toString().padEnd(10)} Components: ${status.index.total_components}
║    Functions: ${status.index.total_functions.toString().padEnd(7)} Types: ${status.index.total_types}
║    Embeddings: ${status.index.total_embeddings}                              
║    Last full index: ${status.index.last_full_index || 'Never'}
║                                                           ║
║  Issues                                                   ║
║    Errors: ${status.issues.errors.toString().padEnd(10)} Warnings: ${status.issues.warnings}
║                                                           ║
║  Ollama                                                   ║
║    Status: ${status.ollama.connected ? '✓ Connected' : '✗ Not available'}
║    Models: ${status.ollama.models_available.join(', ') || 'None'}
╚══════════════════════════════════════════════════════════╝
`);
    }
    
    await service.close();
  });

// Search command
program
  .command('search <query>')
  .description('Search the index')
  .option('-t, --type <type>', 'Entity type (component, function, file)')
  .option('-m, --mode <mode>', 'Search mode (semantic, text, fuzzy)', 'text')
  .option('-l, --limit <n>', 'Max results', '10')
  .action(async (query, options) => {
    const service = await CodeIntelService.create();
    
    let results;
    switch (options.mode) {
      case 'semantic':
        results = await service.searchSemantic(query, { 
          limit: parseInt(options.limit),
          entityTypes: options.type ? [options.type] : undefined
        });
        break;
      case 'fuzzy':
        results = await service.searchFuzzy(query, options.type, parseInt(options.limit));
        break;
      default:
        results = await service.searchCode(query, { limit: parseInt(options.limit) });
    }
    
    for (const r of results) {
      console.log(`${r.type}: ${r.name}`);
      console.log(`  File: ${r.file}`);
      console.log(`  ${r.summary || ''}`);
      if (r.similarity) console.log(`  Similarity: ${(r.similarity * 100).toFixed(1)}%`);
      console.log('');
    }
    
    await service.close();
  });

// Check command
program
  .command('check')
  .description('Run analysis checks')
  .option('-c, --circular', 'Check circular dependencies')
  .option('-s, --server-client', 'Check server/client boundaries')
  .option('-e, --effects', 'Check effect dependencies')
  .option('-a, --all', 'Run all checks')
  .option('--json', 'JSON output')
  .action(async (options) => {
    const service = await CodeIntelService.create();
    const runAll = options.all || (!options.circular && !options.serverClient && !options.effects);
    
    const results: any = {};
    
    if (runAll || options.circular) {
      console.log('\n🔍 Checking circular dependencies...');
      results.circular = await service.checkCircularDeps();
      if (results.circular.cycles.length === 0) {
        console.log('  ✓ No circular dependencies found');
      } else {
        console.log(`  ✗ Found ${results.circular.cycles.length} cycles:`);
        for (const cycle of results.circular.cycles.slice(0, 5)) {
          console.log(`    ${cycle.files.join(' → ')}`);
        }
        if (results.circular.cycles.length > 5) {
          console.log(`    ... and ${results.circular.cycles.length - 5} more`);
        }
      }
    }
    
    if (runAll || options.serverClient) {
      console.log('\n🔍 Checking server/client boundaries...');
      results.serverClient = await service.checkServerClient();
      if (results.serverClient.violations.length === 0) {
        console.log('  ✓ No boundary violations found');
      } else {
        console.log(`  ✗ Found ${results.serverClient.violations.length} violations:`);
        for (const v of results.serverClient.violations.slice(0, 5)) {
          console.log(`    ${v.file}:${v.line} - ${v.message}`);
        }
      }
    }
    
    if (runAll || options.effects) {
      console.log('\n🔍 Checking effect dependencies...');
      results.effects = await service.analyzeAllEffects();
      const issues = results.effects.filter((e: any) => e.issues.length > 0);
      if (issues.length === 0) {
        console.log('  ✓ No effect issues found');
      } else {
        console.log(`  ✗ Found issues in ${issues.length} effects:`);
        for (const e of issues.slice(0, 5)) {
          console.log(`    ${e.component}:${e.line} - ${e.issues.join(', ')}`);
        }
      }
    }
    
    if (options.json) {
      console.log('\n' + JSON.stringify(results, null, 2));
    }
    
    await service.close();
  });

// Query command
program
  .command('query <name>')
  .description('Query a specific component or function')
  .option('-t, --type <type>', 'Entity type', 'component')
  .option('--json', 'JSON output')
  .action(async (name, options) => {
    const service = await CodeIntelService.create();
    
    const result = options.type === 'component' 
      ? await service.getComponent(name)
      : await service.getFunction(name);
    
    if (!result) {
      console.log(`${options.type} "${name}" not found`);
      process.exit(1);
    }
    
    if (options.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`\n${result.name} (${result.file})`);
      console.log(`${'─'.repeat(60)}`);
      console.log(`Type: ${result.type}`);
      console.log(`Server Component: ${result.isServerComponent ? 'Yes' : 'No'}`);
      console.log(`Summary: ${result.summary || 'N/A'}`);
      if (result.hooks?.length) {
        console.log(`Hooks: ${result.hooks.map((h: any) => h.name).join(', ')}`);
      }
      if (result.issues?.length) {
        console.log(`\nIssues:`);
        for (const issue of result.issues) {
          console.log(`  [${issue.severity}] ${issue.message} (line ${issue.line})`);
        }
      }
    }
    
    await service.close();
  });

program.parse();
```

### Host Wrapper Script

```bash
#!/bin/bash
# /usr/local/bin/code-intel (installed on WSL host)

# Pass commands to Docker container
docker exec -i code-intel node dist/index.js "$@"
```

Installation:

```bash
# Make wrapper script
sudo tee /usr/local/bin/code-intel << 'EOF'
#!/bin/bash
docker exec -i code-intel node dist/index.js "$@"
EOF
sudo chmod +x /usr/local/bin/code-intel

# Now you can run from anywhere:
code-intel status
code-intel reindex --all
code-intel search "authentication"
code-intel check --all
```

---

## 10. Project Structure

```
nextjs-code-intel/
├── docker-compose.yml
├── Dockerfile
├── package.json
├── tsconfig.json
├── README.md
├── DESIGN_BLUEPRINT_V1.md
├── DESIGN_BLUEPRINT_V2.md
│
├── sql/
│   ├── init.sql                    # PostgreSQL schema + extensions
│   ├── init-age.sql                # Apache AGE graph setup
│   └── migrations/                 # Future migrations
│
├── src/
│   ├── index.ts                    # Entry point (CLI router)
│   ├── server.ts                   # MCP server implementation
│   ├── cli.ts                      # CLI commands
│   │
│   ├── db/
│   │   ├── client.ts               # PostgreSQL client (pg)
│   │   ├── queries/
│   │   │   ├── files.ts            # File CRUD
│   │   │   ├── components.ts       # Component CRUD
│   │   │   ├── functions.ts        # Function CRUD
│   │   │   ├── embeddings.ts       # Vector operations
│   │   │   ├── graph.ts            # AGE Cypher queries
│   │   │   └── search.ts           # Full-text search
│   │   └── index.ts
│   │
│   ├── services/
│   │   ├── indexer.ts              # Main indexing orchestration
│   │   ├── parser.ts               # TypeScript AST parsing (ts-morph)
│   │   ├── ollama.ts               # Ollama API client
│   │   ├── graph-analyzer.ts       # Graph traversal algorithms
│   │   ├── context-assembler.ts    # Smart context assembly
│   │   └── index.ts
│   │
│   ├── tools/
│   │   ├── index.ts                # Tool registration
│   │   ├── indexing.ts             # reindex_* tools
│   │   ├── query.ts                # get_*, search_* tools
│   │   ├── analysis.ts             # check_*, detect_*, analyze_* tools
│   │   ├── context.ts              # get_working_context, explain_*, trace_*
│   │   ├── graph.ts                # find_path, get_render_tree, etc.
│   │   └── utility.ts              # health_check, get_config
│   │
│   ├── analyzers/
│   │   ├── circular.ts             # Circular dependency detection
│   │   ├── server-client.ts        # Boundary analysis
│   │   ├── effects.ts              # Effect dependency analysis
│   │   ├── render.ts               # Render tree analysis
│   │   └── nextjs-rules.ts         # Next.js specific rules
│   │
│   └── utils/
│       ├── paths.ts                # Path normalization
│       ├── hash.ts                 # File hashing
│       ├── tokens.ts               # Token estimation
│       └── logger.ts               # Logging
│
├── tests/
│   ├── fixtures/                   # Test Next.js projects
│   │   ├── simple-app/
│   │   └── complex-app/
│   ├── unit/
│   │   ├── parser.test.ts
│   │   ├── analyzers.test.ts
│   │   └── queries.test.ts
│   └── integration/
│       ├── indexing.test.ts
│       └── tools.test.ts
│
└── scripts/
    ├── setup.sh                    # One-time setup
    ├── dev.sh                      # Development mode
    └── test-ollama.sh              # Test Ollama connection
```

### Package.json

```json
{
  "name": "nextjs-code-intel",
  "version": "2.0.0",
  "description": "Code intelligence MCP server for Next.js projects",
  "main": "dist/index.js",
  "bin": {
    "code-intel": "dist/index.js"
  },
  "scripts": {
    "build": "tsc",
    "dev": "tsx watch src/index.ts",
    "start": "node dist/index.js",
    "start:server": "node dist/index.js server",
    "test": "vitest",
    "test:integration": "vitest run --config vitest.integration.config.ts",
    "lint": "eslint src/",
    "typecheck": "tsc --noEmit",
    "docker:build": "docker compose build",
    "docker:up": "docker compose up -d",
    "docker:down": "docker compose down",
    "docker:logs": "docker compose logs -f",
    "db:migrate": "node dist/db/migrate.js",
    "db:reset": "docker compose down -v && docker compose up -d"
  },
  "dependencies": {
    "@modelcontextprotocol/sdk": "^0.5.0",
    "commander": "^12.0.0",
    "glob": "^10.3.0",
    "ollama": "^0.5.0",
    "pg": "^8.11.0",
    "pgvector": "^0.1.0",
    "ts-morph": "^22.0.0",
    "zod": "^3.22.0"
  },
  "devDependencies": {
    "@types/node": "^20.0.0",
    "@types/pg": "^8.11.0",
    "eslint": "^8.0.0",
    "tsx": "^4.0.0",
    "typescript": "^5.4.0",
    "vitest": "^1.0.0"
  },
  "engines": {
    "node": ">=20.0.0"
  }
}
```

---

## 11. Implementation Phases

### Phase 1: Core Foundation (Week 1-2)

**Goal**: Basic indexing and querying with PostgreSQL

- [ ] Project setup (TypeScript, Docker, PostgreSQL)
- [ ] Database schema implementation
- [ ] PostgreSQL client with connection pooling
- [ ] TypeScript AST parser (ts-morph)
- [ ] Basic file indexing (files, components, functions, imports)
- [ ] Relational query tools (get_component, get_imports, get_dependents)
- [ ] CLI: server, reindex, status commands
- [ ] MCP server skeleton with stdio transport

**Deliverable**: Can index a project and query components via MCP

### Phase 2: Graph Analysis (Week 3)

**Goal**: Apache AGE integration for relationship analysis

- [ ] Apache AGE setup and graph schema
- [ ] Graph sync during indexing (create nodes/edges)
- [ ] Import chain traversal queries
- [ ] Circular dependency detection (Cypher)
- [ ] Render tree queries
- [ ] Graph tools: find_path, get_render_tree, get_import_chain, find_cycles
- [ ] check_circular_deps analysis tool

**Deliverable**: Can detect circular deps and trace relationships

### Phase 3: Search Capabilities (Week 4)

**Goal**: Full-text and semantic search

- [ ] Full-text search with tsvector
- [ ] Trigram fuzzy search setup
- [ ] Ollama service implementation
- [ ] Embedding generation and storage (pgvector)
- [ ] Semantic similarity search
- [ ] search_semantic, search_code, search_fuzzy tools
- [ ] Graceful degradation when Ollama unavailable

**Deliverable**: Can search code semantically and by text

### Phase 4: Next.js Analysis (Week 5)

**Goal**: Framework-specific analysis

- [ ] Server/client boundary detection
- [ ] check_server_client tool
- [ ] Effect dependency parser
- [ ] detect_render_issues tool
- [ ] analyze_effects tool
- [ ] State flow tracking
- [ ] trace_state_flow tool
- [ ] AST storage in JSONB for structural queries

**Deliverable**: Can detect common Next.js bugs

### Phase 5: Context Assembly (Week 6)

**Goal**: Smart context tool (the killer feature)

- [ ] Context assembler service
- [ ] Relevance scoring algorithm
- [ ] Token budget management
- [ ] get_working_context tool
- [ ] explain_relationship tool
- [ ] Integration testing with real projects

**Deliverable**: Full system working end-to-end

### Phase 6: Polish & Optimization (Week 7)

- [ ] Performance optimization (query tuning, indexes)
- [ ] Error handling improvements
- [ ] Logging and observability
- [ ] CLI polish and help text
- [ ] Documentation (README, examples)
- [ ] Docker image optimization

---

## 12. Usage Workflows

### Workflow 1: Initial Setup

```bash
# 1. Configure WSL memory (one-time, in Windows)
# Edit C:\Users\<You>\.wslconfig with memory=24GB

# 2. Clone and build
git clone <repo> ~/code-intel
cd ~/code-intel
docker compose build

# 3. Start Ollama (on WSL host for GPU)
ollama pull nomic-embed-text
ollama pull qwen2.5-coder:7b
ollama serve &

# 4. Start containers
docker compose up -d

# 5. Initial index of your project
code-intel reindex --all

# 6. Configure Claude Code MCP
# Add to ~/.config/claude/mcp_servers.json

# 7. Launch Claude Code
claude
```

### Workflow 2: Daily Development

```bash
# Start everything (add to ~/.bashrc as alias)
alias start-dev='ollama serve & docker compose -f ~/code-intel/docker-compose.yml up -d'

start-dev
claude
```

### Workflow 3: Claude Code Session

```
User: "Fix the user avatar upload bug"

Claude Code:
1. get_working_context({
     task: "fix user avatar upload bug",
     focus_files: ["src/components/Avatar.tsx", "src/hooks/useUpload.ts"]
   })
   
   → Receives:
   {
     focus_components: [
       { name: "Avatar", summary: "Client component for displaying/uploading user avatars", hooks: ["useState", "useUpload"] },
       { name: "useUpload", summary: "Hook for handling file uploads to S3", isAsync: true }
     ],
     imports: [
       { file: "src/lib/s3.ts", relevance: "high", summary: "S3 upload utilities" }
     ],
     issues: [
       { file: "Avatar.tsx", line: 45, type: "object_in_deps", message: "Object literal in useEffect dependencies" }
     ],
     suggestions: [
       "Avatar.tsx has an effect issue that may cause infinite re-renders",
       "Consider using useCallback for the upload handler"
     ]
   }

2. Understands the problem from context

3. Edits Avatar.tsx to fix the dependency issue

4. reindex_files({ paths: ["src/components/Avatar.tsx"] })

5. detect_render_issues({ file_path: "src/components/Avatar.tsx" })
   → Confirms fix worked

6. Reports success with explanation
```

### Workflow 4: Investigating Unknown Code

```
User: "How does authentication work in this codebase?"

Claude Code:
1. search_semantic({ query: "user authentication login session" })
   
   → Returns: AuthProvider, LoginForm, useSession, withAuth

2. get_component({ name: "AuthProvider" })
   
   → Gets full details about auth context

3. get_render_tree({ entry_point: "src/app/layout.tsx" })
   
   → Sees AuthProvider wraps entire app

4. trace_state_flow({ state_name: "user", origin_file: "src/contexts/AuthContext.tsx" })
   
   → Maps how user state flows to components

5. Explains auth architecture comprehensively
```

### Workflow 5: Pre-PR Checks

```bash
# Run all checks before creating PR
code-intel check --all

# Output:
# 🔍 Checking circular dependencies...
#   ✓ No circular dependencies found
#
# 🔍 Checking server/client boundaries...
#   ✗ Found 1 violation:
#     src/app/dashboard/page.tsx:23 - useState in server component
#
# 🔍 Checking effect dependencies...
#   ✓ No effect issues found
```

---

## 13. Performance Targets

### Query Performance (with 12GB PostgreSQL)

| Operation | Target | Notes |
|-----------|--------|-------|
| get_component | < 5ms | Simple PK lookup |
| search_code (full-text) | < 20ms | GIN index |
| search_semantic (vector) | < 50ms | HNSW index, top 10 |
| search_fuzzy | < 30ms | pg_trgm |
| check_circular_deps | < 200ms | AGE graph query |
| get_working_context | < 500ms | Multiple queries + assembly |
| get_render_tree (depth 5) | < 100ms | AGE recursive query |

### Indexing Performance

| Project Size | Full Index | Incremental (1 file) |
|--------------|------------|---------------------|
| Small (< 100 files) | < 30s | < 1s |
| Medium (100-500) | 1-3 min | < 2s |
| Large (500-2000) | 3-10 min | < 3s |
| Very Large (2000+) | 10-30 min | < 5s |

### Resource Usage

| Component | Memory (RAM) | VRAM (GPU) | CPU (idle) | CPU (indexing) |
|-----------|--------------|------------|------------|----------------|
| PostgreSQL | 8-12 GB | - | < 1% | 20-50% |
| code-intel | 200-500 MB | - | < 1% | 10-30% |
| Ollama | ~2 GB | ~5 GB | < 1% | 10-30% (GPU: 80-100%) |

---

## Appendix A: Next.js Detection Rules

```typescript
export const NEXTJS_RULES = {
  // Explicit directives
  CLIENT_DIRECTIVE: /['"]use client['"]/,
  SERVER_DIRECTIVE: /['"]use server['"]/,
  
  // App Router patterns (server by default)
  APP_ROUTER_SERVER_FILES: /\/app\/.*\/(page|layout|loading|error|not-found|template)\.(tsx?|jsx?)$/,
  
  // Route handlers
  ROUTE_HANDLER: /\/app\/.*\/route\.(ts|js)$/,
  
  // Client-only hooks
  CLIENT_HOOKS: [
    'useState', 'useEffect', 'useReducer', 'useContext',
    'useCallback', 'useMemo', 'useRef', 'useLayoutEffect',
    'useImperativeHandle', 'useDebugValue', 'useDeferredValue',
    'useTransition', 'useId', 'useSyncExternalStore',
    'useFormStatus', 'useFormState', 'useOptimistic',
    'useRouter', 'usePathname', 'useSearchParams', 'useParams'  // next/navigation (client)
  ],
  
  // Server-only imports
  SERVER_IMPORTS: [
    'next/headers',
    'server-only'
  ],
  
  // Server-only functions
  SERVER_APIS: [
    'cookies()',
    'headers()',
    'revalidatePath',
    'revalidateTag',
    'redirect',
    'notFound',
    'generateMetadata',
    'generateStaticParams'
  ],
  
  // Client-only browser APIs
  BROWSER_APIS: [
    'window',
    'document',
    'localStorage',
    'sessionStorage',
    'navigator',
    'location',
    'history'
  ]
};
```

---

## Appendix B: Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `DATABASE_URL` | (required) | PostgreSQL connection string |
| `OLLAMA_HOST` | `http://host.docker.internal:11434` | Ollama API endpoint |
| `WORKSPACE` | `/workspace` | Mounted project root |
| `LOG_LEVEL` | `info` | Logging level (debug, info, warn, error) |
| `EMBEDDING_MODEL` | `nomic-embed-text` | Ollama embedding model |
| `SUMMARY_MODEL` | `qwen2.5-coder:7b` | Ollama summary/analysis model |
| `MAX_FILE_SIZE_KB` | `500` | Skip files larger than this |
| `IGNORE_PATTERNS` | `node_modules,.next,dist` | Comma-separated ignore patterns |

---

## Appendix C: Troubleshooting

### PostgreSQL Connection Issues

```bash
# Check if PostgreSQL is running
docker compose ps

# Check PostgreSQL logs
docker compose logs postgres

# Test connection
docker exec code-intel-db psql -U code_intel -c "SELECT 1"

# Check extensions
docker exec code-intel-db psql -U code_intel -c "\dx"
```

### Ollama Connection Issues

```bash
# Check if Ollama is running
curl http://localhost:11434/api/tags

# Check models
ollama list

# Pull missing models
ollama pull nomic-embed-text
ollama pull qwen2.5-coder:7b

# Check GPU is being used
nvidia-smi

# Test embedding generation
curl http://localhost:11434/api/embeddings -d '{
  "model": "nomic-embed-text",
  "prompt": "test"
}'
```

### Memory Issues

```bash
# Check WSL memory
free -h

# Check Docker memory
docker stats

# If PostgreSQL OOM, reduce shared_buffers in docker-compose.yml
```

---

*Document Version: 2.1*
*Last Updated: January 2025*
*Changes from V1: PostgreSQL-centric architecture, memory optimization, qwen2.5-coder:7b for better code analysis*
