# Next.js Code Intelligence MCP Server
## Project Design Blueprint V3

---

## Changelog from V2

| Aspect | V2 | V3 |
|--------|----|----|
| qwen Role | AI summaries, bug detection, context assembly | **Multi-file aggregation with confidence reporting** |
| Analysis | qwen detects bugs | **Claude does all analysis** |
| Summaries | AI-generated for each component | **Structural metadata only (no AI summaries)** |
| Phase 4 (V2) | Next.js bug detection by qwen | **Removed - Claude does this** |
| Phase 5 (V2) | AI context assembly | **Removed - Claude decides what to read** |
| New Tools | - | **analyze_usage, analyze_impact, analyze_error** |
| Fallback | Not specified | **Confidence-based fallback to file reading** |
| Core Philosophy | qwen thinks for Claude | **qwen retrieves, Claude thinks** |

---

## Table of Contents

1. [Executive Summary](#1-executive-summary)
2. [Problem Statement](#2-problem-statement)
3. [Solution Architecture](#3-solution-architecture)
4. [Core Philosophy](#4-core-philosophy)
5. [System Requirements](#5-system-requirements)
6. [Deployment Model](#6-deployment-model)
7. [Database Design](#7-database-design)
8. [MCP Tools Specification](#8-mcp-tools-specification)
9. [Ollama Integration](#9-ollama-integration)
10. [Confidence & Fallback System](#10-confidence--fallback-system)
11. [CLI Interface](#11-cli-interface)
12. [Project Structure](#12-project-structure)
13. [Implementation Phases](#13-implementation-phases)
14. [Usage Workflows](#14-usage-workflows)
15. [Performance Targets](#15-performance-targets)

---

## 1. Executive Summary

### Project Goal

Build an MCP server that gives Claude Code **visibility across large codebases** without loading all files into context. Claude remains the decision-maker; the MCP server provides retrieval, aggregation, and structural information.

### Core Insight

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                                                                             │
│   Claude's Limitation:     Cannot read 500 files simultaneously             │
│                                                                             │
│   Claude's Strength:       Superior code understanding and analysis         │
│                                                                             │
│   Solution:                Give Claude tools to SEE across many files       │
│                            Let Claude THINK about what it sees              │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

### Key Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Deployment | Docker containers in WSL | Isolation, reproducibility, easy cleanup |
| Ollama | Host WSL (not containerized) | Direct GPU access without toolkit complexity |
| Database | PostgreSQL 16 + extensions | Single DB handles relational, vector, graph, full-text |
| qwen Role | Aggregation & retrieval only | Claude analyzes better than 7B model |
| Summaries | Structural metadata, not AI summaries | Real code > weak model's interpretation |
| Bug Detection | Claude reads flagged files | Claude's judgment is superior |
| Confidence Reporting | Always included | Claude decides when to trust vs verify |
| Fallback Strategy | Read files when confidence low | Safety net for qwen's limitations |

### Architecture at a Glance

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                           System Architecture V3                             │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│   ┌─────────────────────────────────────────────────────────────────────┐  │
│   │                         Claude Code                                  │  │
│   │                        (Controller)                                  │  │
│   │                                                                      │  │
│   │  • Understands user intent                                           │  │
│   │  • Decides what information to gather                                │  │
│   │  • Analyzes code (reads files when needed)                           │  │
│   │  • Makes decisions and writes fixes                                  │  │
│   │                                                                      │  │
│   └───────────────────────────────┬─────────────────────────────────────┘  │
│                                   │                                        │
│                            MCP Protocol                                    │
│                                   │                                        │
│   ┌───────────────────────────────▼─────────────────────────────────────┐  │
│   │                         MCP Server                                   │  │
│   │                                                                      │  │
│   │   STRUCTURAL TOOLS            AGGREGATION TOOLS                     │  │
│   │   (No LLM needed)             (qwen-powered)                        │  │
│   │   ────────────────            ─────────────────                     │  │
│   │   • get_component             • analyze_usage                       │  │
│   │   • get_imports               • analyze_impact                      │  │
│   │   • get_dependents            • analyze_consistency                 │  │
│   │   • find_circular_deps        • analyze_error                       │  │
│   │   • search_text               • query_codebase                      │  │
│   │   • search_fuzzy                                                    │  │
│   │                                                                      │  │
│   │   All tools return CONFIDENCE SCORES                                │  │
│   │   Low confidence → Claude reads files directly                      │  │
│   │                                                                      │  │
│   └───────────────────────────────┬─────────────────────────────────────┘  │
│                                   │                                        │
│              ┌────────────────────┼────────────────────┐                   │
│              │                    │                    │                   │
│              ▼                    ▼                    ▼                   │
│   ┌──────────────────┐ ┌──────────────────┐ ┌──────────────────┐          │
│   │   PostgreSQL     │ │   qwen2.5-coder  │ │   File System    │          │
│   │   (Index/Graph)  │ │   (Aggregation)  │ │   (Fallback)     │          │
│   └──────────────────┘ └──────────────────┘ └──────────────────┘          │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Problem Statement

### The Challenge

When working with large Next.js projects (200+ files), Claude Code faces context window limitations:

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                                                                             │
│   User: "I want to change useAuth to return roles array instead of         │
│          single role string. What will break?"                              │
│                                                                             │
│   Reality:                                                                  │
│   ─────────                                                                 │
│   • useAuth is imported in 47 files                                         │
│   • Average file: 150 lines                                                 │
│   • Total: 7,050 lines = ~28,000 tokens                                     │
│   • Claude's working context: ~8,000 tokens for code                        │
│                                                                             │
│   Claude CANNOT read all 47 files.                                          │
│   Claude CANNOT know the full impact.                                       │
│   Claude will MISS breaking changes.                                        │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

### What Claude Code CAN Already Do

| Capability | Native Approach |
|------------|-----------------|
| Find files | `find src -name "*.tsx"` |
| Search text | `grep -r "useAuth" src/` |
| Read a file | `cat src/components/File.tsx` |
| List directory | `ls -la src/components/` |

### What Claude Code CANNOT Do

| Capability | Why Not |
|------------|---------|
| Read 50 files at once | Context window limit |
| Detect circular imports | Requires graph traversal |
| Find all usage patterns | Would need to read hundreds of files |
| Understand full impact of changes | Can't see all affected files |
| Find root cause of vague errors | Can't scan entire codebase |

### The Solution

Give Claude tools that **aggregate information across many files** so Claude can make informed decisions without reading every file.

---

## 3. Solution Architecture

### Layer Overview

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                              Layer Architecture                              │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│   LAYER 1: Structural Index (Phase 1) - NO LLM                              │
│   ─────────────────────────────────────────────                             │
│   • Files, components, functions, types                                     │
│   • Import/export relationships                                             │
│   • Metadata: line counts, hooks, server/client flags                       │
│   • All deterministic, from AST parsing                                     │
│                                                                             │
│   LAYER 2: Graph Relationships (Phase 2) - NO LLM                           │
│   ─────────────────────────────────────────────                             │
│   • Import chains (A → B → C → D)                                           │
│   • Circular dependency detection                                           │
│   • Reverse lookups (what imports X?)                                       │
│   • Component render trees                                                  │
│                                                                             │
│   LAYER 3: Search & Retrieval (Phase 3) - EMBEDDINGS ONLY                   │
│   ─────────────────────────────────────────────────────────                 │
│   • Full-text search (no LLM)                                               │
│   • Fuzzy name matching (no LLM)                                            │
│   • Semantic similarity (embeddings for retrieval, not understanding)       │
│                                                                             │
│   LAYER 4: Multi-File Aggregation (Phase 4) - QWEN FOR READING              │
│   ─────────────────────────────────────────────────────────────             │
│   • qwen reads many files, reports patterns                                 │
│   • Usage analysis across codebase                                          │
│   • Impact analysis for proposed changes                                    │
│   • Error root cause analysis                                               │
│   • Always with confidence scores                                           │
│                                                                             │
│   LAYER 5: Claude's Analysis - CLAUDE READS FILES                           │
│   ───────────────────────────────────────────────                           │
│   • Claude receives aggregated reports                                      │
│   • Claude reads files flagged as low-confidence                            │
│   • Claude makes decisions and writes code                                  │
│   • Claude does all actual analysis                                         │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

### Service Responsibilities

| Service | Responsibility | Uses LLM? |
|---------|---------------|-----------|
| **Parser Service** | AST parsing, extract components/hooks/imports | No |
| **Graph Service** | Traverse relationships, detect cycles | No |
| **Search Service** | Full-text, fuzzy, semantic search | Embeddings only |
| **Aggregation Service** | Multi-file analysis with qwen | Yes (qwen) |
| **Claude** | All decision-making and code analysis | N/A (external) |

---

## 4. Core Philosophy

### What qwen Does vs What Claude Does

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                                                                             │
│   QWEN DOES (Aggregation):              CLAUDE DOES (Analysis):             │
│   ────────────────────────              ───────────────────────             │
│   "47 files use useAuth"                "This change will break auth"       │
│   "23 use user.role directly"           "Here's how to migrate safely"      │
│   "Pattern: equality checks"            "This pattern is problematic"       │
│   "Confidence: 0.85"                    "I should check the low-conf files" │
│                                                                             │
│   QWEN: Reads many files, reports facts                                     │
│   CLAUDE: Understands, decides, acts                                        │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

### Why Not Have qwen Analyze?

| qwen Analysis | Problem |
|---------------|---------|
| "This useEffect has a bug" | Claude's judgment is better |
| "You should refactor this way" | Claude understands context better |
| "This is a security issue" | Risk of wrong assessment |
| "Summary: handles user auth" | Loses nuance, Claude reading real code is better |

### The Right Division of Labor

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                                                                             │
│   Task                          Who Does It        Why                      │
│   ────                          ────────────       ───                      │
│                                                                             │
│   Count usages across files     qwen               Scale (can read 500)     │
│   Categorize usage patterns     qwen               Pattern matching         │
│   Report confidence             qwen               Knows its limitations    │
│   Find potential error sources  qwen               Can scan all files       │
│                                                                             │
│   Decide if code is buggy       Claude             Superior judgment        │
│   Decide how to fix             Claude             Understands context      │
│   Write the actual fix          Claude             Better code generation   │
│   Verify low-confidence cases   Claude             Can read nuanced code    │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## 5. System Requirements

### Host Machine

| Component | Minimum | Recommended |
|-----------|---------|-------------|
| RAM | 16GB | 48GB |
| CPU | 4 cores | 8+ cores |
| GPU | None | NVIDIA 12GB VRAM |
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
│   ├── Ollama (system RAM)                ~2GB                               │
│   │   └── Models in VRAM:                ~5GB (of 12GB GPU)                 │
│   │       ├── nomic-embed-text           ~0.3GB                             │
│   │       └── qwen2.5-coder:7b           ~4.5GB                             │
│   ├── PostgreSQL 16                      ~12GB                              │
│   │   ├── shared_buffers                 4GB                                │
│   │   ├── effective_cache_size           10GB                               │
│   │   ├── work_mem                       256MB                              │
│   │   └── maintenance_work_mem           1GB                                │
│   ├── code-intel MCP server              ~500MB                             │
│   ├── Docker overhead                    ~1GB                               │
│   └── Buffer/headroom                    ~7.5GB                             │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## 6. Deployment Model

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
      - ./sql/init.sql:/docker-entrypoint-initdb.d/01-init.sql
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
      -c random_page_cost=1.1
      -c effective_io_concurrency=200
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

### Claude Code MCP Configuration

```json
// ~/.config/claude/mcp_servers.json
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

### Dockerfile

```dockerfile
FROM node:20-slim AS builder

WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:20-slim AS runner

WORKDIR /app

RUN apt-get update && apt-get install -y postgresql-client && rm -rf /var/lib/apt/lists/*

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./

ENV NODE_ENV=production

ENTRYPOINT ["node", "dist/index.js"]
CMD ["server"]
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

---

## 7. Database Design

### Schema Overview

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                         PostgreSQL Schema                                    │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│   RELATIONAL TABLES                 VECTOR TABLES                           │
│   ─────────────────                 ─────────────                           │
│   files                             embeddings (for semantic search)        │
│   components                                                                │
│   functions                         GRAPH (Recursive CTEs)                  │
│   types                             ─────────────────────                   │
│   imports                           Import chains                           │
│   hooks_usage                       Circular dependencies                   │
│   state_usage                       Render trees                            │
│                                                                             │
│   FULL-TEXT SEARCH                  JSONB COLUMNS                           │
│   ────────────────                  ─────────────                           │
│   tsvector columns                  components.metadata                     │
│   GIN indexes                       functions.parameters                    │
│   pg_trgm for fuzzy                                                         │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

### Core Tables

```sql
-- ============================================================================
-- CORE TABLES
-- ============================================================================

-- Indexed files
CREATE TABLE files (
    id SERIAL PRIMARY KEY,
    path TEXT UNIQUE NOT NULL,
    relative_path TEXT NOT NULL,
    hash TEXT NOT NULL,
    file_type TEXT NOT NULL,  -- 'page', 'component', 'hook', 'util', 'api', 'type'
    is_server_component BOOLEAN DEFAULT FALSE,
    has_use_client BOOLEAN DEFAULT FALSE,
    has_use_server BOOLEAN DEFAULT FALSE,
    line_count INTEGER,
    last_indexed TIMESTAMPTZ DEFAULT NOW(),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    
    -- Full-text search vector
    search_vector TSVECTOR GENERATED ALWAYS AS (
        setweight(to_tsvector('english', coalesce(relative_path, '')), 'A') ||
        setweight(to_tsvector('english', coalesce(file_type, '')), 'B')
    ) STORED
);

-- Components
CREATE TABLE components (
    id SERIAL PRIMARY KEY,
    file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    component_type TEXT NOT NULL,  -- 'functional', 'forwardRef', 'memo'
    is_default_export BOOLEAN DEFAULT FALSE,
    is_server_component BOOLEAN DEFAULT FALSE,
    line_start INTEGER,
    line_end INTEGER,
    props_interface TEXT,  -- Raw TypeScript interface
    
    -- Structural metadata (NOT AI-generated)
    hooks_used TEXT[],  -- ['useState', 'useEffect', 'useAuth']
    components_rendered TEXT[],  -- ['Avatar', 'Button']
    
    -- Full-text search
    search_vector TSVECTOR GENERATED ALWAYS AS (
        setweight(to_tsvector('english', coalesce(name, '')), 'A') ||
        setweight(to_tsvector('english', coalesce(props_interface, '')), 'B')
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
    parameters JSONB,  -- [{name, type, optional}]
    return_type TEXT,
    line_start INTEGER,
    line_end INTEGER,
    
    -- Full-text search
    search_vector TSVECTOR GENERATED ALWAYS AS (
        to_tsvector('english', coalesce(name, ''))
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
    properties JSONB,
    
    UNIQUE(file_id, name)
);

-- Import relationships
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

-- ============================================================================
-- VECTOR TABLE (for semantic search only)
-- ============================================================================

CREATE TABLE embeddings (
    id SERIAL PRIMARY KEY,
    entity_type TEXT NOT NULL,  -- 'file', 'component', 'function'
    entity_id INTEGER NOT NULL,
    content_hash TEXT NOT NULL,  -- To know when to re-embed
    embedding vector(768) NOT NULL,  -- nomic-embed-text dimension
    created_at TIMESTAMPTZ DEFAULT NOW(),
    
    UNIQUE(entity_type, entity_id)
);

CREATE INDEX ON embeddings USING hnsw (embedding vector_cosine_ops);

-- ============================================================================
-- INDEXES
-- ============================================================================

-- B-tree indexes
CREATE INDEX idx_files_path ON files(path);
CREATE INDEX idx_files_type ON files(file_type);
CREATE INDEX idx_files_server ON files(is_server_component);
CREATE INDEX idx_components_file ON components(file_id);
CREATE INDEX idx_components_name ON components(name);
CREATE INDEX idx_functions_file ON functions(file_id);
CREATE INDEX idx_functions_type ON functions(function_type);
CREATE INDEX idx_imports_source ON imports(source_file_id);
CREATE INDEX idx_imports_target ON imports(target_file_id);

-- GIN indexes for full-text search
CREATE INDEX idx_files_search ON files USING GIN(search_vector);
CREATE INDEX idx_components_search ON components USING GIN(search_vector);
CREATE INDEX idx_functions_search ON functions USING GIN(search_vector);

-- Trigram indexes for fuzzy search
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX idx_components_name_trgm ON components USING GIN(name gin_trgm_ops);
CREATE INDEX idx_functions_name_trgm ON functions USING GIN(name gin_trgm_ops);
```

### Graph Queries (Recursive CTEs)

```sql
-- Find import chain from file A to file B
WITH RECURSIVE import_chain AS (
    -- Base case: direct imports from source
    SELECT 
        source_file_id,
        target_file_id,
        ARRAY[source_file_id, target_file_id] AS path,
        1 AS depth
    FROM imports
    WHERE source_file_id = $1  -- Starting file
    
    UNION ALL
    
    -- Recursive case: follow imports
    SELECT 
        ic.source_file_id,
        i.target_file_id,
        ic.path || i.target_file_id,
        ic.depth + 1
    FROM import_chain ic
    JOIN imports i ON i.source_file_id = ic.target_file_id
    WHERE ic.depth < 10
      AND NOT i.target_file_id = ANY(ic.path)  -- Prevent cycles
)
SELECT * FROM import_chain WHERE target_file_id = $2;

-- Find circular dependencies
WITH RECURSIVE import_chain AS (
    SELECT 
        source_file_id,
        target_file_id,
        ARRAY[source_file_id] AS path,
        false AS is_cycle
    FROM imports
    
    UNION ALL
    
    SELECT 
        ic.source_file_id,
        i.target_file_id,
        ic.path || i.source_file_id,
        i.target_file_id = ANY(ic.path)
    FROM import_chain ic
    JOIN imports i ON i.source_file_id = ic.target_file_id
    WHERE NOT ic.is_cycle
      AND array_length(ic.path, 1) < 10
)
SELECT DISTINCT path || target_file_id AS cycle
FROM import_chain
WHERE is_cycle;
```

---

## 8. MCP Tools Specification

### Tool Categories

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                              MCP Tools V3                                    │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│   INDEXING (4)              STRUCTURAL QUERY (6)     SEARCH (3)             │
│   ────────────              ──────────────────       ─────────              │
│   • reindex_files           • get_component          • search_text          │
│   • reindex_directory       • get_function           • search_fuzzy         │
│   • reindex_project         • get_imports            • search_semantic      │
│   • index_status            • get_dependents                                │
│                             • get_file_metadata                             │
│                             • list_exports                                  │
│                                                                             │
│   GRAPH (4)                 AGGREGATION (5)          UTILITY (2)            │
│   ─────────                 ───────────────          ───────────            │
│   • find_import_chain       • analyze_usage          • health_check         │
│   • find_circular_deps      • analyze_impact         • get_config           │
│   • get_render_tree         • analyze_consistency                           │
│   • get_reverse_deps        • analyze_error                                 │
│                             • query_codebase                                │
│                                                                             │
│   Total: 24 Tools                                                           │
│                                                                             │
│   Note: All aggregation tools return CONFIDENCE SCORES                      │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

### Indexing Tools

#### `reindex_files`

```typescript
{
  name: "reindex_files",
  description: "Reindex specific files after modification",
  inputSchema: {
    type: "object",
    properties: {
      paths: {
        type: "array",
        items: { type: "string" },
        description: "Array of file paths to reindex"
      }
    },
    required: ["paths"]
  }
}
```

#### `reindex_project`

```typescript
{
  name: "reindex_project",
  description: "Full project reindex. Use sparingly.",
  inputSchema: {
    type: "object",
    properties: {
      force: { type: "boolean", default: false }
    }
  }
}
```

#### `index_status`

```typescript
{
  name: "index_status",
  description: "Get index statistics",
  inputSchema: { type: "object", properties: {} },
  returns: {
    totalFiles: number,
    totalComponents: number,
    totalFunctions: number,
    lastIndexed: string,
    databaseSize: string
  }
}
```

### Structural Query Tools (No LLM)

#### `get_component`

```typescript
{
  name: "get_component",
  description: "Get structural metadata about a component (no AI interpretation)",
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string" },
      file_path: { type: "string", description: "Optional, if name is ambiguous" }
    },
    required: ["name"]
  },
  returns: {
    name: string,
    file: string,
    type: string,
    isServerComponent: boolean,
    lineStart: number,
    lineEnd: number,
    lineCount: number,
    propsInterface: string | null,
    hooksUsed: string[],
    componentsRendered: string[],
    importsFrom: string[],
    importedBy: string[]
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
      depth: { type: "number", default: 1 }
    },
    required: ["file_path"]
  },
  returns: {
    file: string,
    direct: Array<{ file: string, names: string[], isTypeOnly: boolean }>,
    transitive: Array<{ file: string, depth: number }>
  }
}
```

#### `get_dependents`

```typescript
{
  name: "get_dependents",
  description: "Get what files import this file (reverse dependencies)",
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

### Graph Tools (No LLM)

#### `find_import_chain`

```typescript
{
  name: "find_import_chain",
  description: "Find the import path between two files",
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
    found: boolean,
    paths: string[][],
    shortestPath: string[],
    shortestLength: number
  }
}
```

#### `find_circular_deps`

```typescript
{
  name: "find_circular_deps",
  description: "Detect circular import dependencies",
  inputSchema: {
    type: "object",
    properties: {
      scope: { type: "string", description: "Directory to check (optional)" },
      max_cycle_length: { type: "number", default: 10 }
    }
  },
  returns: {
    cycles: Array<{ files: string[], length: number }>,
    totalCycles: number,
    affectedFiles: string[]
  }
}
```

#### `get_render_tree`

```typescript
{
  name: "get_render_tree",
  description: "Get component hierarchy from an entry point",
  inputSchema: {
    type: "object",
    properties: {
      entry_point: { type: "string" },
      max_depth: { type: "number", default: 5 }
    },
    required: ["entry_point"]
  },
  returns: {
    tree: ComponentTreeNode,
    stats: {
      totalComponents: number,
      maxDepth: number,
      serverComponents: number,
      clientComponents: number
    }
  }
}
```

### Search Tools

#### `search_text`

```typescript
{
  name: "search_text",
  description: "Full-text search across code (no AI)",
  inputSchema: {
    type: "object",
    properties: {
      query: { type: "string" },
      scope: { type: "string" },
      limit: { type: "number", default: 20 }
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
      name: { type: "string" },
      entity_type: { type: "string", enum: ["component", "function", "type", "file"] },
      limit: { type: "number", default: 5 }
    },
    required: ["name"]
  }
}
```

#### `search_semantic`

```typescript
{
  name: "search_semantic",
  description: "Find files by meaning (embeddings for RETRIEVAL only)",
  inputSchema: {
    type: "object",
    properties: {
      query: { type: "string" },
      entity_type: { type: "string", enum: ["file", "component", "function"] },
      limit: { type: "number", default: 10 }
    },
    required: ["query"]
  },
  returns: {
    // Returns FILE POINTERS, not summaries
    results: Array<{
      file: string,
      name: string,
      type: string,
      similarity: number
    }>
  }
}
```

### Aggregation Tools (qwen-Powered)

These are the key tools that enable Claude to see across the entire codebase.

#### `analyze_usage`

```typescript
{
  name: "analyze_usage",
  description: `Analyze how a specific export is used across the codebase.

USE THIS WHEN:
- Planning to modify a widely-used function/component/hook
- Need to understand usage patterns before refactoring
- Want to know the impact scope of a change

qwen reads all files that use the target and reports patterns.
For low-confidence results, Claude should read those files directly.`,

  inputSchema: {
    type: "object",
    properties: {
      target: { type: "string", description: "Name of function/component/hook" },
      target_type: { type: "string", enum: ["hook", "component", "function", "type", "constant"] },
      scope: { type: "string", description: "Directory to limit search" },
      analysis_depth: { type: "string", enum: ["shallow", "deep"], default: "shallow" }
    },
    required: ["target"]
  },
  
  returns: {
    target: string,
    totalFiles: number,
    
    usagePatterns: Array<{
      pattern: string,
      count: number,
      files: string[],
      exampleCode: string,
      confidence: number
    }>,
    
    propertiesAccessed: Array<{
      property: string,
      count: number,
      usageTypes: string[],
      confidence: number
    }>,
    
    anomalies: Array<{
      file: string,
      description: string,
      confidence: number
    }>,
    
    requiresManualReview: Array<{
      file: string,
      reason: string,
      suggestedFocus: string,
      confidence: number
    }>,
    
    confidence: {
      overall: number,
      highConfidenceFiles: number,
      lowConfidenceFiles: number
    }
  }
}
```

#### `analyze_impact`

```typescript
{
  name: "analyze_impact",
  description: `Analyze the impact of a proposed code change.

USE THIS WHEN:
- Renaming a function/property/component
- Changing a function signature
- Modifying return types
- Removing an export`,

  inputSchema: {
    type: "object",
    properties: {
      change: {
        type: "object",
        properties: {
          type: { type: "string", enum: ["rename", "modify_signature", "change_type", "remove"] },
          target: { type: "string" },
          from: { type: "string" },
          to: { type: "string" },
          description: { type: "string" }
        },
        required: ["type", "target"]
      }
    },
    required: ["change"]
  },
  
  returns: {
    proposedChange: string,
    
    impactedFiles: Array<{
      file: string,
      usages: Array<{ line: number, code: string, changeRequired: string }>,
      estimatedChanges: number,
      confidence: number
    }>,
    
    summary: {
      totalFiles: number,
      totalUsages: number,
      estimatedLineChanges: number,
      highConfidence: number,
      lowConfidence: number
    },
    
    complexCases: Array<{
      file: string,
      reason: string,
      confidence: number
    }>,
    
    canProceedWithoutReview: boolean,
    overallConfidence: number
  }
}
```

#### `analyze_consistency`

```typescript
{
  name: "analyze_consistency",
  description: `Check if a pattern is applied consistently across the codebase.

USE THIS WHEN:
- Verifying coding standards
- Finding inconsistent error handling
- Checking naming conventions`,

  inputSchema: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "What to check" },
      scope: { type: "string" },
      example_code: { type: "string", description: "Example of correct implementation" }
    },
    required: ["pattern"]
  },
  
  returns: {
    query: string,
    totalFilesScanned: number,
    
    patterns: Array<{
      name: string,
      count: number,
      files: string[],
      exampleCode: string,
      confidence: number
    }>,
    
    inconsistencies: Array<{
      file: string,
      issue: string,
      currentCode: string,
      confidence: number
    }>,
    
    overallConfidence: number
  }
}
```

#### `analyze_error`

```typescript
{
  name: "analyze_error",
  description: `Analyze runtime errors by scanning related files for common bug patterns.

USE THIS WHEN:
- User reports a runtime error (stack overflow, undefined, re-renders)
- Error message is vague or stack trace points to framework code
- Bug could be in multiple files

DO NOT USE WHEN:
- Error location is already clear
- It's a syntax/compile error`,

  inputSchema: {
    type: "object",
    properties: {
      error: { type: "string", description: "Error message" },
      stack_trace: { type: "string" },
      context: {
        type: "object",
        properties: {
          route: { type: "string" },
          action: { type: "string" },
          component: { type: "string" }
        }
      },
      scope: { type: "string" }
    },
    required: ["error"]
  },
  
  returns: {
    error: string,
    
    mostLikelyCause: {
      file: string,
      line: number,
      pattern: string,
      code: string,
      explanation: string,
      confidence: number,
      suggestedFix: string
    } | null,
    
    otherPossibilities: Array<{
      file: string,
      line: number,
      pattern: string,
      code: string,
      confidence: number
    }>,
    
    clearedFiles: Array<{
      file: string,
      checkedPatterns: string[]
    }>,
    
    requiresManualReview: Array<{
      file: string,
      reason: string,
      suggestedFocus: string,
      confidence: number
    }>,
    
    overallConfidence: number,
    filesAnalyzed: number
  }
}
```

#### `query_codebase`

```typescript
{
  name: "query_codebase",
  description: `Generic natural language query across the codebase.

USE THIS WHEN:
- The specific analyze_* tools don't fit
- Need exploratory analysis`,

  inputSchema: {
    type: "object",
    properties: {
      question: { type: "string" },
      scope: { type: "string" },
      max_files: { type: "number", default: 50 }
    },
    required: ["question"]
  },
  
  returns: {
    question: string,
    answer: string,
    supportingEvidence: Array<{
      file: string,
      relevantCode: string,
      confidence: number
    }>,
    filesAnalyzed: number,
    confidence: number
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
    postgresql: { status: string, latency_ms: number },
    ollama: { status: string, models: string[] },
    workspace: { status: string, path: string }
  }
}
```

---

## 9. Ollama Integration

### Model Roles

| Model | Role | VRAM |
|-------|------|------|
| nomic-embed-text | Embeddings for semantic search | ~0.3GB |
| qwen2.5-coder:7b | Multi-file aggregation | ~4.5GB |

### What qwen Does

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                         qwen's Responsibilities                              │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│   ✅ DOES:                                                                  │
│   • Read many files sequentially                                            │
│   • Count occurrences of patterns                                           │
│   • Categorize similar code                                                 │
│   • Extract relevant code snippets                                          │
│   • Report confidence levels                                                │
│   • Identify files needing manual review                                    │
│   • Match known error patterns                                              │
│                                                                             │
│   ❌ DOES NOT:                                                              │
│   • Decide if code is good/bad                                              │
│   • Recommend solutions                                                     │
│   • Generate fixes                                                          │
│   • Make architectural decisions                                            │
│   • Judge code quality                                                      │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

### Model Setup

```bash
# Pull required models
ollama pull nomic-embed-text
ollama pull qwen2.5-coder:7b

# Verify models
ollama list

# Test aggregation model
ollama run qwen2.5-coder:7b "Count how many times useState is called in this code: [code]"
```

### Error Pattern Library

qwen uses a library of known error patterns:

```typescript
const ERROR_PATTERNS = {
  "Maximum call stack size exceeded": [
    { name: "useEffect infinite loop", confidence: 0.9 },
    { name: "Component renders itself", confidence: 0.95 },
    { name: "setState during render", confidence: 0.88 },
    { name: "Unbounded recursion", confidence: 0.7 }
  ],
  
  "Too many re-renders": [
    { name: "Object in dependency array", confidence: 0.85 },
    { name: "Missing useCallback/useMemo", confidence: 0.75 },
    { name: "Context value not memoized", confidence: 0.8 }
  ],
  
  "Cannot read property of undefined": [
    { name: "Missing optional chaining", confidence: 0.9 },
    { name: "Async data not loaded", confidence: 0.85 }
  ]
};
```

---

## 10. Confidence & Fallback System

### Confidence Levels

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                         Confidence Levels                                    │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│   HIGH (0.9+)                                                               │
│   • Direct, clear usage: const { user } = useAuth()                         │
│   • Obvious pattern: user.role === 'admin'                                  │
│   • qwen is certain                                                         │
│   → Claude trusts fully                                                     │
│                                                                             │
│   MEDIUM (0.6-0.9)                                                          │
│   • Indirect usage: const auth = useAuth(); doSomething(auth)               │
│   • Conditional patterns: user && user.role && ...                          │
│   • Some ambiguity                                                          │
│   → Claude trusts for overview, verifies before editing                     │
│                                                                             │
│   LOW (< 0.6)                                                               │
│   • Dynamic property access: user[roleField]                                │
│   • Passed through multiple functions                                       │
│   • Complex conditional logic                                               │
│   • qwen is unsure                                                          │
│   → Claude MUST read file before any decision                               │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

### Fallback Flow

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                         Fallback Decision Flow                               │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│   qwen returns aggregation report                                           │
│         │                                                                   │
│         ▼                                                                   │
│   ┌─────────────────────────────────────────┐                              │
│   │  Separate results by confidence         │                              │
│   └─────────────────────────────────────────┘                              │
│         │                                                                   │
│         ├───────────────┬───────────────┐                                  │
│         ▼               ▼               ▼                                  │
│   ┌──────────┐    ┌──────────┐    ┌──────────┐                             │
│   │   HIGH   │    │  MEDIUM  │    │   LOW    │                             │
│   │   0.9+   │    │  0.6-0.9 │    │   <0.6   │                             │
│   └────┬─────┘    └────┬─────┘    └────┬─────┘                             │
│        │               │               │                                    │
│        ▼               ▼               ▼                                    │
│   Trust fully     Trust for       MUST READ                                │
│   Use in plan     overview,       before any                               │
│                   read before     decision                                 │
│                   editing                                                  │
│        │               │               │                                    │
│        └───────────────┴───────────────┘                                   │
│                        │                                                    │
│                        ▼                                                    │
│   Claude has complete picture for decision                                  │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

### Token Savings Example

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                         Token Savings Example                                │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│   Scenario: Analyze useAuth usage (47 files)                                │
│                                                                             │
│   WITHOUT AGGREGATION:                                                      │
│   Claude reads 47 files × 150 lines = 7,050 lines = ~28,000 tokens         │
│   Result: Impossible, exceeds context                                       │
│                                                                             │
│   WITH AGGREGATION:                                                         │
│   qwen reads all 47 files, returns report = ~800 tokens                    │
│   Report shows: 42 high-conf, 3 medium-conf, 2 low-conf                    │
│   Claude reads 2 low-conf files = 300 lines = ~1,200 tokens                │
│                                                                             │
│   Total: 2,000 tokens instead of 28,000                                    │
│   Claude has COMPLETE picture                                               │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## 11. CLI Interface

### Command Structure

```
code-intel <command> [options]

Commands:
  server              Start the MCP server (stdio mode)
  reindex [paths...]  Reindex files or directories
  status              Show index status
  search <query>      Search the index
  analyze <target>    Run aggregation analysis (for testing)
  graph <command>     Graph operations

Global Options:
  --workspace, -w     Project root (default: /workspace)
  --verbose, -v       Verbose output
  --json              JSON output format
```

### Example Commands

```bash
# Start MCP server
code-intel server

# Reindex entire project
code-intel reindex --all

# Check index status
code-intel status

# Search for components
code-intel search "authentication"

# Test aggregation (for development)
code-intel analyze useAuth --type hook

# Find circular dependencies
code-intel graph cycles
```

---

## 12. Project Structure

```
nextjs-code-intel/
├── docker-compose.yml
├── Dockerfile
├── package.json
├── tsconfig.json
├── README.md
├── DESIGN_BLUEPRINT_V3.md
│
├── sql/
│   └── init.sql                    # PostgreSQL schema
│
├── src/
│   ├── index.ts                    # Entry point (CLI router)
│   ├── server.ts                   # MCP server implementation
│   ├── cli.ts                      # CLI commands
│   │
│   ├── db/
│   │   ├── client.ts               # PostgreSQL client
│   │   └── queries/
│   │       ├── files.ts            # File CRUD
│   │       ├── components.ts       # Component CRUD
│   │       ├── imports.ts          # Import relationships
│   │       ├── graph.ts            # Recursive CTEs
│   │       ├── search.ts           # Full-text search
│   │       └── embeddings.ts       # Vector operations
│   │
│   ├── services/
│   │   ├── indexer.ts              # Indexing orchestration
│   │   ├── parser.ts               # AST parsing (ts-morph)
│   │   ├── graph.ts                # Graph traversal
│   │   ├── search.ts               # Search service
│   │   ├── aggregation.ts          # qwen-powered aggregation
│   │   ├── ollama.ts               # Ollama client
│   │   └── error-patterns.ts       # Known error patterns
│   │
│   ├── tools/
│   │   ├── index.ts                # Tool registration
│   │   ├── indexing.ts             # reindex_* tools
│   │   ├── structural.ts           # get_* tools
│   │   ├── graph.ts                # find_*, get_render_tree
│   │   ├── search.ts               # search_* tools
│   │   ├── aggregation.ts          # analyze_* tools
│   │   └── utility.ts              # health_check, config
│   │
│   └── utils/
│       ├── paths.ts
│       ├── hash.ts
│       ├── confidence.ts           # Confidence calculations
│       └── logger.ts
│
└── tests/
    ├── fixtures/
    │   ├── simple-app/
    │   └── complex-app/
    └── unit/
        ├── parser.test.ts
        ├── graph.test.ts
        └── aggregation.test.ts
```

---

## 13. Implementation Phases

### Phase Overview

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                         Implementation Phases V3                             │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│   Phase 1: Core Foundation            ██████████████████████████████ 100%   │
│   (Index, basic queries)                                                    │
│                                                                             │
│   Phase 2: Graph Analysis             ░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░   0%   │
│   (Import chains, cycles, trees)                                            │
│                                                                             │
│   Phase 3: Search                     ░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░   0%   │
│   (Text, fuzzy, semantic)                                                   │
│                                                                             │
│   Phase 4: Aggregation                ░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░   0%   │
│   (analyze_usage, analyze_impact, analyze_error)                            │
│                                                                             │
│   Phase 5: Polish                     ░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░   0%   │
│   (Performance, error handling, docs)                                       │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

### Phase 1: Core Foundation ✅ COMPLETE

- [x] PostgreSQL setup with schema
- [x] TypeScript AST parser (ts-morph)
- [x] File/component/function indexing
- [x] Import/export tracking
- [x] Basic MCP tools
- [x] CLI interface

### Phase 2: Graph Analysis

**Goal**: Enable traversal of relationships

- [ ] Recursive CTE queries for import chains
- [ ] Circular dependency detection
- [ ] Render tree construction
- [ ] Reverse dependency lookup

**Tools**: `find_import_chain`, `find_circular_deps`, `get_render_tree`, `get_reverse_deps`

### Phase 3: Search

**Goal**: Multiple ways to find code

- [ ] Full-text search with tsvector
- [ ] Fuzzy name matching with pg_trgm
- [ ] Semantic search with embeddings (retrieval only)
- [ ] Embedding generation pipeline

**Tools**: `search_text`, `search_fuzzy`, `search_semantic`

### Phase 4: Aggregation

**Goal**: qwen-powered multi-file analysis

- [ ] Ollama service for qwen
- [ ] Usage pattern aggregation
- [ ] Impact analysis
- [ ] Consistency checking
- [ ] Error root cause analysis
- [ ] Confidence scoring system

**Tools**: `analyze_usage`, `analyze_impact`, `analyze_consistency`, `analyze_error`, `query_codebase`

### Phase 5: Polish

- [ ] Performance optimization
- [ ] Error handling
- [ ] Logging
- [ ] Documentation

---

## 14. Usage Workflows

### Workflow 1: Impact Analysis Before Refactoring

```
User: "I want to change useAuth to return roles array instead of role string"

Claude calls: analyze_impact({
  change: {
    type: "change_type",
    target: "useAuth",
    from: "user.role: string",
    to: "user.roles: string[]"
  }
})

qwen reads 47 files, returns:
{
  impactedFiles: [...],
  summary: { totalFiles: 47, highConfidence: 42, lowConfidence: 2 },
  requiresManualReview: [
    { file: "PermissionEngine.tsx", reason: "Dynamic role lookup" }
  ]
}

Claude: "I've analyzed the impact. 47 files use useAuth.
Let me read PermissionEngine.tsx first..."

Claude reads low-confidence file, then proceeds with complete knowledge.
```

### Workflow 2: Debugging Vague Error

```
User: "I'm getting 'Maximum call stack size exceeded' on the dashboard"

Claude calls: analyze_error({
  error: "Maximum call stack size exceeded",
  context: { route: "/dashboard" }
})

qwen scans 23 files for known patterns, returns:
{
  mostLikelyCause: {
    file: "UserStats.tsx",
    line: 28,
    pattern: "useEffect infinite loop",
    code: "useEffect(() => { setUser({...user}) }, [user])",
    confidence: 0.92
  }
}

Claude: "Found the likely cause! In UserStats.tsx line 28..."
```

### Workflow 3: Consistency Check

```
User: "Check if all API calls have proper error handling"

Claude calls: analyze_consistency({
  pattern: "error handling in API calls",
  example_code: "try { await api.call() } catch (e) { toast.error(e.message) }"
})

qwen returns:
{
  patterns: [
    { name: "try-catch with toast", count: 24 },
    { name: "no error handling", count: 3, files: ["QuickAction.tsx", ...] }
  ]
}

Claude: "Found 3 files without error handling: ..."
```

---

## 15. Performance Targets

### Query Performance

| Operation | Target | Notes |
|-----------|--------|-------|
| get_component | < 5ms | Simple lookup |
| search_text | < 20ms | GIN index |
| search_semantic | < 50ms | HNSW index |
| find_circular_deps | < 200ms | Recursive CTE |
| analyze_usage (50 files) | < 10s | qwen processing |
| analyze_error (30 files) | < 15s | Pattern matching |

### Aggregation Performance

| Files | analyze_usage | analyze_error |
|-------|---------------|---------------|
| 10 | ~2s | ~3s |
| 50 | ~10s | ~15s |
| 100 | ~20s | ~30s |
| 200 | ~40s | ~60s |

### Resource Usage

| Component | Memory (RAM) | VRAM (GPU) |
|-----------|--------------|------------|
| PostgreSQL | 8-12 GB | - |
| code-intel | 200-500 MB | - |
| Ollama | ~2 GB | ~5 GB |

---

## Appendix A: Tool Selection Guide for Claude

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                     When to Use Which Tool                                   │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│   USER WANTS                              TOOL TO USE                       │
│   ──────────                              ───────────                       │
│                                                                             │
│   Info about one component                get_component                     │
│   What a file imports                     get_imports                       │
│   What imports a file                     get_dependents                    │
│   Find path between files                 find_import_chain                 │
│   Find circular dependencies              find_circular_deps                │
│   Component hierarchy                     get_render_tree                   │
│                                                                             │
│   Find by exact text                      search_text                       │
│   Find with typo/partial name             search_fuzzy                      │
│   Find by concept/meaning                 search_semantic                   │
│                                                                             │
│   Understand usage across codebase        analyze_usage                     │
│   Impact of proposed change               analyze_impact                    │
│   Check coding pattern consistency        analyze_consistency               │
│   Debug vague runtime error               analyze_error                     │
│   General codebase question               query_codebase                    │
│                                                                             │
│   ALWAYS: Check confidence scores                                           │
│   IF LOW: Read the flagged files directly                                   │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## Appendix B: Confidence Score Interpretation

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                     Confidence Score Interpretation                          │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│   Score         Meaning                 Claude's Action                     │
│   ─────         ───────                 ───────────────                     │
│                                                                             │
│   0.95+         Certain                 Trust completely                    │
│   0.85-0.94     Very confident          Trust, verify if critical           │
│   0.70-0.84     Confident               Trust for overview                  │
│   0.60-0.69     Moderate                Verify before editing               │
│   0.40-0.59     Low                     Must read file                      │
│   < 0.40        Very low                Must read, qwen may have failed     │
│                                                                             │
│   Overall < 0.5 means qwen struggled with the query.                        │
│   Consider rephrasing or narrowing scope.                                   │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## Appendix C: Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `DATABASE_URL` | (required) | PostgreSQL connection string |
| `OLLAMA_HOST` | `http://host.docker.internal:11434` | Ollama API endpoint |
| `WORKSPACE` | `/workspace` | Mounted project root |
| `LOG_LEVEL` | `info` | Logging level |
| `EMBEDDING_MODEL` | `nomic-embed-text` | For semantic search |
| `AGGREGATION_MODEL` | `qwen2.5-coder:7b` | For multi-file analysis |
| `MAX_FILE_SIZE_KB` | `500` | Skip files larger than this |
| `IGNORE_PATTERNS` | `node_modules,.next,dist` | Ignore patterns |

---

## Appendix D: Troubleshooting

### PostgreSQL Issues

```bash
# Check if running
docker compose ps

# Check logs
docker compose logs postgres

# Test connection
docker exec code-intel-db psql -U code_intel -c "SELECT 1"
```

### Ollama Issues

```bash
# Check if running
curl http://localhost:11434/api/tags

# Check models
ollama list

# Pull models
ollama pull nomic-embed-text
ollama pull qwen2.5-coder:7b

# Check GPU
nvidia-smi
```

### Aggregation Issues

```bash
# If qwen responses are slow
# Check GPU is being used
nvidia-smi

# If confidence is always low
# Check qwen model is responding correctly
ollama run qwen2.5-coder:7b "Return JSON: {\"test\": true}"
```

---

*Document Version: 3.0*
*Last Updated: January 2025*
*Key Change: qwen for aggregation only, Claude does all analysis*
