# Next.js Code Intelligence MCP Server
## Project Design Blueprint

---

## Table of Contents

1. [Executive Summary](#1-executive-summary)
2. [Problem Statement](#2-problem-statement)
3. [Solution Architecture](#3-solution-architecture)
4. [Deployment Model](#4-deployment-model)
5. [Database Design](#5-database-design)
6. [MCP Tools Specification](#6-mcp-tools-specification)
7. [Ollama Integration](#7-ollama-integration)
8. [CLI Interface](#8-cli-interface)
9. [Project Structure](#9-project-structure)
10. [Implementation Phases](#10-implementation-phases)
11. [Usage Workflows](#11-usage-workflows)

---

## 1. Executive Summary

### Project Goal

Build an MCP (Model Context Protocol) server that provides intelligent code context for large Next.js projects, enabling Claude Code to understand codebases without overwhelming its context window.

### Key Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Deployment | Docker container in WSL | Isolation, reproducibility, easy cleanup |
| Ollama | Host WSL (not containerized) | Direct GPU access without toolkit complexity |
| Database | SQLite (single file) | Simple, portable, no separate service |
| Update Strategy | On-demand via MCP tools + CLI | Claude Code triggers reindex after edits |
| Embedding Model | nomic-embed-text | Good balance of quality and speed |
| Summary Model | llama3.2:3b | Fast, capable, low resource usage |

### Architecture at a Glance

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                                  WSL2                                        │
│                                                                             │
│   ┌─────────────────┐          ┌─────────────────────────────────────────┐ │
│   │   Claude Code   │◄── MCP ─►│         Docker Container                │ │
│   │                 │  (stdio) │  ┌─────────────────────────────────┐   │ │
│   └─────────────────┘          │  │      MCP Server (Node.js)       │   │ │
│                                │  │                                  │   │ │
│   ┌─────────────────┐          │  │  • Query Tools                   │   │ │
│   │  Ollama (GPU)   │◄── HTTP ─│  │  • Indexing Tools                │   │ │
│   │  localhost:11434│          │  │  • Analysis Tools                │   │ │
│   └─────────────────┘          │  └─────────────────────────────────┘   │ │
│          ▲                     │                   │                     │ │
│          │                     │                   ▼                     │ │
│      GPU Access                │  ┌─────────────────────────────────┐   │ │
│                                │  │         SQLite Database          │   │ │
│                                │  │  • Metadata  • Vectors  • Graph  │   │ │
│                                │  └─────────────────────────────────┘   │ │
│                                └─────────────────────────────────────────┘ │
│                                           │                                 │
│   Volume Mounts:                          │                                 │
│   ├─ ~/projects ──────────────────────────┼─► /workspace                   │
│   └─ ~/.code-intel ───────────────────────┴─► /data                        │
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
│  │    SQLite Database (single file: /data/code-intel.db)               │   │
│  │    ├── Metadata Tables (files, components, functions, imports)      │   │
│  │    ├── Vector Tables (embeddings stored as JSON blobs)              │   │
│  │    └── Graph Tables (edges for relationships)                       │   │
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
| **Graph Analyzer** | Traverse relationships, detect cycles, find paths |
| **Context Assembler** | Build optimized context for specific tasks |

---

## 4. Deployment Model

### Container Architecture

```dockerfile
# Dockerfile
FROM node:20-slim

WORKDIR /app

# Install dependencies
COPY package*.json ./
RUN npm ci --only=production

# Copy application
COPY dist/ ./dist/

# Create data directory
RUN mkdir -p /data

# Environment
ENV NODE_ENV=production
ENV DB_PATH=/data/code-intel.db
ENV OLLAMA_HOST=http://host.docker.internal:11434

# Entry point supports both MCP server and CLI
ENTRYPOINT ["node", "dist/index.js"]
```

### Docker Compose Setup

```yaml
# docker-compose.yml
version: '3.8'

services:
  code-intel:
    build: .
    container_name: code-intel
    stdin_open: true           # Required for MCP stdio
    tty: true
    environment:
      - OLLAMA_HOST=http://host.docker.internal:11434
      - DB_PATH=/data/code-intel.db
      - LOG_LEVEL=info
    volumes:
      # Mount your projects directory (read-only for safety)
      - ${HOME}/projects:/workspace:ro
      # Persistent database storage
      - ${HOME}/.code-intel:/data
    extra_hosts:
      - "host.docker.internal:host-gateway"
    
    # Resource limits (optional)
    deploy:
      resources:
        limits:
          memory: 2G
```

### Claude Code MCP Configuration

```json
// ~/.config/claude/claude_desktop_config.json (or equivalent)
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
# Terminal 1: Start Ollama (if not already running)
ollama serve

# Terminal 2: Start code-intel container
docker compose up -d

# Terminal 3: Launch Claude Code
claude

# Daily workflow after initial setup:
docker start code-intel && claude
```

---

## 5. Database Design

### Why Single SQLite Database?

| Consideration | Decision |
|---------------|----------|
| Simplicity | One file, no external services |
| Portability | Easy backup, move between machines |
| Performance | Good enough for codebases up to 10k files |
| Vector Search | JSON blob with application-level cosine similarity |
| Graph Queries | Adjacency list with recursive CTEs |

### Schema

```sql
-- ============================================================================
-- METADATA TABLES
-- ============================================================================

-- Indexed files
CREATE TABLE files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    path TEXT UNIQUE NOT NULL,
    relative_path TEXT NOT NULL,
    hash TEXT NOT NULL,                    -- For change detection
    file_type TEXT NOT NULL,               -- 'page', 'component', 'hook', 'util', 'api', 'type', 'config'
    is_server_component BOOLEAN DEFAULT 0,
    has_use_client BOOLEAN DEFAULT 0,
    has_use_server BOOLEAN DEFAULT 0,
    loc INTEGER,                           -- Lines of code
    last_indexed TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- React components
CREATE TABLE components (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    component_type TEXT NOT NULL,          -- 'functional', 'forwardRef', 'memo', 'class'
    is_default_export BOOLEAN DEFAULT 0,
    is_server_component BOOLEAN DEFAULT 0,
    props_interface TEXT,                  -- TypeScript interface name
    line_start INTEGER,
    line_end INTEGER,
    summary TEXT,                          -- AI-generated summary
    UNIQUE(file_id, name)
);

-- Functions and hooks
CREATE TABLE functions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    function_type TEXT NOT NULL,           -- 'hook', 'utility', 'handler', 'serverAction'
    is_exported BOOLEAN DEFAULT 0,
    is_async BOOLEAN DEFAULT 0,
    parameters TEXT,                       -- JSON: [{name, type, optional}]
    return_type TEXT,
    line_start INTEGER,
    line_end INTEGER,
    summary TEXT,
    UNIQUE(file_id, name)
);

-- Type definitions
CREATE TABLE types (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,                    -- 'interface', 'type', 'enum'
    definition TEXT,                       -- Full TypeScript definition
    is_exported BOOLEAN DEFAULT 0,
    UNIQUE(file_id, name)
);

-- ============================================================================
-- GRAPH TABLES (Relationships)
-- ============================================================================

-- Import/export edges
CREATE TABLE edges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    target_file_id INTEGER REFERENCES files(id) ON DELETE CASCADE,  -- NULL for external packages
    target_path TEXT NOT NULL,             -- Original import path
    edge_type TEXT NOT NULL,               -- 'imports', 'exports', 'renders', 'calls'
    names TEXT,                            -- JSON: imported/exported names
    is_type_only BOOLEAN DEFAULT 0,
    line_number INTEGER
);

-- Component render relationships
CREATE TABLE render_edges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    parent_component_id INTEGER NOT NULL REFERENCES components(id) ON DELETE CASCADE,
    child_component_id INTEGER NOT NULL REFERENCES components(id) ON DELETE CASCADE,
    props_passed TEXT,                     -- JSON: props being passed
    is_conditional BOOLEAN DEFAULT 0,
    line_number INTEGER
);

-- State flow tracking
CREATE TABLE state_flow (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    component_id INTEGER NOT NULL REFERENCES components(id) ON DELETE CASCADE,
    state_name TEXT NOT NULL,
    state_type TEXT NOT NULL,              -- 'useState', 'useReducer', 'context', 'prop'
    setter_name TEXT,
    initial_value TEXT,
    passed_to TEXT,                        -- JSON: components receiving this state
    line_number INTEGER
);

-- Effect dependencies (for infinite loop detection)
CREATE TABLE effects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    component_id INTEGER NOT NULL REFERENCES components(id) ON DELETE CASCADE,
    effect_type TEXT NOT NULL,             -- 'useEffect', 'useLayoutEffect', 'useMemo', 'useCallback'
    dependencies TEXT,                     -- JSON: dependency array contents
    deps_line INTEGER,                     -- Line of dependency array
    has_empty_deps BOOLEAN DEFAULT 0,
    has_no_deps BOOLEAN DEFAULT 0,         -- Missing deps array entirely
    reads_state TEXT,                      -- JSON: state variables read
    writes_state TEXT,                     -- JSON: state variables written
    line_start INTEGER,
    line_end INTEGER
);

-- ============================================================================
-- VECTOR TABLES (Embeddings)
-- ============================================================================

-- Code embeddings for semantic search
CREATE TABLE embeddings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_type TEXT NOT NULL,             -- 'component', 'function', 'file'
    entity_id INTEGER NOT NULL,            -- References components.id or functions.id or files.id
    chunk_type TEXT NOT NULL,              -- 'full', 'summary', 'signature'
    embedding TEXT NOT NULL,               -- JSON array of floats (768 dimensions)
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(entity_type, entity_id, chunk_type)
);

-- ============================================================================
-- ANALYSIS TABLES (Cached Results)
-- ============================================================================

-- Detected issues
CREATE TABLE issues (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    component_id INTEGER REFERENCES components(id) ON DELETE CASCADE,
    issue_type TEXT NOT NULL,              -- 'circular_import', 'server_client_violation', 'infinite_loop_risk', 'missing_deps'
    severity TEXT NOT NULL,                -- 'error', 'warning', 'info'
    message TEXT NOT NULL,
    line_number INTEGER,
    suggestion TEXT,
    detected_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Circular dependency cache
CREATE TABLE circular_deps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cycle_hash TEXT UNIQUE NOT NULL,       -- Hash of sorted file paths in cycle
    files TEXT NOT NULL,                   -- JSON: array of file paths
    detected_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================================
-- INDEXES
-- ============================================================================

CREATE INDEX idx_files_path ON files(path);
CREATE INDEX idx_files_type ON files(file_type);
CREATE INDEX idx_components_file ON components(file_id);
CREATE INDEX idx_components_name ON components(name);
CREATE INDEX idx_functions_file ON functions(file_id);
CREATE INDEX idx_functions_type ON functions(function_type);
CREATE INDEX idx_edges_source ON edges(source_file_id);
CREATE INDEX idx_edges_target ON edges(target_file_id);
CREATE INDEX idx_edges_type ON edges(edge_type);
CREATE INDEX idx_render_parent ON render_edges(parent_component_id);
CREATE INDEX idx_render_child ON render_edges(child_component_id);
CREATE INDEX idx_embeddings_entity ON embeddings(entity_type, entity_id);
CREATE INDEX idx_issues_file ON issues(file_id);
CREATE INDEX idx_issues_type ON issues(issue_type);
```

### Vector Search Implementation

```typescript
// Application-level cosine similarity (no vector DB needed)
function cosineSimilarity(a: number[], b: number[]): number {
  let dotProduct = 0;
  let normA = 0;
  let normB = 0;
  
  for (let i = 0; i < a.length; i++) {
    dotProduct += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  
  return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
}

// Search for similar code
async function semanticSearch(query: string, limit: number = 10): Promise<SearchResult[]> {
  // 1. Get query embedding from Ollama
  const queryEmbedding = await ollama.embed(query);
  
  // 2. Load all embeddings (cached in memory for performance)
  const embeddings = await db.all('SELECT * FROM embeddings WHERE chunk_type = ?', ['summary']);
  
  // 3. Compute similarities
  const results = embeddings.map(row => ({
    ...row,
    embedding: JSON.parse(row.embedding),
    similarity: cosineSimilarity(queryEmbedding, JSON.parse(row.embedding))
  }));
  
  // 4. Sort and return top results
  return results
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, limit);
}
```

---

## 6. MCP Tools Specification

### Tool Categories Overview

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                              MCP Tools                                       │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│  INDEXING                 QUERY                  ANALYSIS                   │
│  ─────────                ─────                  ────────                   │
│  • reindex_files          • get_component        • check_circular_deps     │
│  • reindex_directory      • search_semantic      • check_server_client     │
│  • reindex_project        • search_code          • detect_render_issues    │
│  • index_status           • get_imports          • analyze_effects         │
│                           • get_dependents                                  │
│                                                                             │
│  CONTEXT                  UTILITY                                           │
│  ───────                  ───────                                           │
│  • get_working_context    • get_file_summary                               │
│  • explain_relationship   • list_components                                │
│  • trace_state_flow       • health_check                                   │
│                                                                             │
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
        default: true,
        description: "Include subdirectories"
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
  description: "Full project reindex. Use sparingly - this can take several minutes.",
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
  description: "Get index statistics and freshness information",
  inputSchema: {
    type: "object",
    properties: {}
  },
  returns: {
    total_files: number,
    total_components: number,
    total_functions: number,
    last_full_index: string,      // ISO timestamp
    files_needing_reindex: number,
    database_size_mb: number,
    issues_detected: {
      errors: number,
      warnings: number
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
      name: {
        type: "string",
        description: "Component name"
      },
      file_path: {
        type: "string",
        description: "File path (optional, needed if name is ambiguous)"
      }
    },
    required: ["name"]
  },
  returns: {
    name: string,
    file: string,
    type: string,                  // 'functional', 'memo', etc.
    isServerComponent: boolean,
    summary: string,
    props: Array<{ name: string, type: string, required: boolean }>,
    hooks: string[],
    renders: string[],             // Child components
    renderedBy: string[],          // Parent components
    stateVariables: Array<{ name: string, setter: string }>,
    effects: Array<{ type: string, deps: string[] }>,
    issues: Array<{ type: string, message: string, line: number }>
  }
}
```

#### `search_semantic`

```typescript
{
  name: "search_semantic",
  description: "Semantic search for related code using natural language",
  inputSchema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "Natural language query (e.g., 'user authentication logic')"
      },
      limit: {
        type: "number",
        default: 10,
        description: "Maximum results"
      },
      filter: {
        type: "object",
        properties: {
          file_types: { type: "array", items: { type: "string" } },
          server_only: { type: "boolean" },
          client_only: { type: "boolean" }
        }
      }
    },
    required: ["query"]
  },
  returns: {
    results: Array<{
      file: string,
      name: string,
      type: string,
      summary: string,
      similarity: number,
      line_range: [number, number]
    }>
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
      depth: { 
        type: "number", 
        default: 1,
        description: "How deep to traverse (1 = direct imports only)"
      }
    },
    required: ["file_path"]
  },
  returns: {
    direct: Array<{ path: string, names: string[], isTypeOnly: boolean }>,
    transitive: Array<{ path: string, via: string[] }>,  // Only if depth > 1
    external: Array<{ package: string, names: string[] }>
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
  },
  returns: {
    direct: Array<{ path: string, imports: string[] }>,
    transitive: Array<{ path: string, via: string[] }>
  }
}
```

### Analysis Tools

#### `check_circular_deps`

```typescript
{
  name: "check_circular_deps",
  description: "Detect circular import dependencies",
  inputSchema: {
    type: "object",
    properties: {
      scope: {
        type: "string",
        description: "Directory to check (default: entire project)"
      },
      include_type_only: {
        type: "boolean",
        default: false,
        description: "Include type-only imports in analysis"
      }
    }
  },
  returns: {
    cycles: Array<{
      files: string[],
      severity: "error" | "warning",
      suggestion: string
    }>,
    total_cycles: number
  }
}
```

#### `check_server_client`

```typescript
{
  name: "check_server_client",
  description: "Check for server/client component boundary violations",
  inputSchema: {
    type: "object",
    properties: {
      file_path: {
        type: "string",
        description: "Specific file to check (omit for full project)"
      }
    }
  },
  returns: {
    violations: Array<{
      file: string,
      line: number,
      type: "hook_in_server" | "async_client" | "invalid_import",
      message: string,
      suggestion: string
    }>,
    boundary_map: {
      server_components: string[],
      client_components: string[],
      boundary_files: string[]    // Files with 'use client'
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
      type: "effect_state_loop" | "missing_deps" | "object_in_deps" | "setState_in_render",
      severity: "error" | "warning",
      location: { line: number, code: string },
      explanation: string,
      suggestion: string
    }>
  }
}
```

### Context Tools

#### `get_working_context` (Primary Tool)

```typescript
{
  name: "get_working_context",
  description: "Get optimized context for working on a specific task. This is the primary tool for understanding code context without loading full files.",
  inputSchema: {
    type: "object",
    properties: {
      task: {
        type: "string",
        description: "What you're trying to do (e.g., 'fix the user avatar upload bug')"
      },
      focus_files: {
        type: "array",
        items: { type: "string" },
        description: "Primary files you're working with"
      },
      max_tokens: {
        type: "number",
        default: 4000,
        description: "Maximum context size in approximate tokens"
      }
    },
    required: ["task"]
  },
  returns: {
    // Core context (always included)
    focus_components: Array<{
      name: string,
      file: string,
      summary: string,
      isServerComponent: boolean,
      hooks: string[],
      props: string           // TypeScript interface
    }>,
    
    // Relationship context
    imports: Array<{
      file: string,
      relevance: "high" | "medium" | "low",
      summary: string,
      exports_used: string[]
    }>,
    
    // Type context
    relevant_types: Array<{
      name: string,
      definition: string
    }>,
    
    // Issues in focus area
    issues: Array<{
      file: string,
      type: string,
      message: string,
      line: number
    }>,
    
    // Suggestions based on task
    suggestions: string[],
    
    // Files that might be relevant but excluded for token budget
    see_also: Array<{
      file: string,
      reason: string
    }>,
    
    // Meta
    tokens_used: number,
    files_analyzed: number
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
    relationship: "imports" | "imported_by" | "renders" | "rendered_by" | "shared_state" | "no_direct_relation",
    path: string[],             // Shortest path between them
    data_flow: string,          // Description of how data flows
    shared_dependencies: string[]
  }
}
```

#### `trace_state_flow`

```typescript
{
  name: "trace_state_flow",
  description: "Trace how state flows through components",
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
      file: string,
      component: string,
      type: "useState" | "useReducer" | "context",
      line: number
    },
    flows_to: Array<{
      component: string,
      file: string,
      received_as: string,      // Prop name
      transformed: boolean,
      line: number
    }>,
    potential_issues: string[]
  }
}
```

---

## 7. Ollama Integration

### Model Selection

| Task | Model | Why |
|------|-------|-----|
| Embeddings | `nomic-embed-text` | Fast, good quality, 768 dimensions |
| Summaries | `llama3.2:3b` | Fast, follows instructions well |
| Analysis | `llama3.2:3b` | Can explain code relationships |

### Ollama Service Implementation

```typescript
// src/services/ollama.ts

import Ollama from 'ollama';

export class OllamaService {
  private client: Ollama;
  private embeddingModel = 'nomic-embed-text';
  private summaryModel = 'llama3.2:3b';
  
  constructor(host: string = 'http://localhost:11434') {
    this.client = new Ollama({ host });
  }

  async checkHealth(): Promise<boolean> {
    try {
      await this.client.list();
      return true;
    } catch {
      return false;
    }
  }

  async generateEmbedding(text: string): Promise<number[]> {
    const response = await this.client.embeddings({
      model: this.embeddingModel,
      prompt: text
    });
    return response.embedding;
  }

  async generateSummary(code: string, context: string): Promise<string> {
    const response = await this.client.generate({
      model: this.summaryModel,
      prompt: `Summarize this ${context} in 1-2 sentences. Focus on what it does, not how.

Code:
\`\`\`typescript
${code}
\`\`\`

Summary:`,
      options: {
        temperature: 0.1,
        num_predict: 100
      }
    });
    return response.response.trim();
  }

  async classifyComponent(code: string): Promise<{
    isServerComponent: boolean;
    usesClientFeatures: string[];
    usesServerFeatures: string[];
  }> {
    const response = await this.client.generate({
      model: this.summaryModel,
      prompt: `Analyze this React component and return JSON:
{
  "isServerComponent": boolean,
  "usesClientFeatures": ["useState", "useEffect", etc],
  "usesServerFeatures": ["async", "headers", "cookies", etc]
}

Code:
\`\`\`typescript
${code}
\`\`\`

JSON:`,
      options: {
        temperature: 0,
        num_predict: 200
      },
      format: 'json'
    });
    return JSON.parse(response.response);
  }

  async explainRelationship(
    source: { name: string; summary: string },
    target: { name: string; summary: string },
    relationship: string
  ): Promise<string> {
    const response = await this.client.generate({
      model: this.summaryModel,
      prompt: `Explain the relationship between these components in one sentence.

Source: ${source.name} - ${source.summary}
Target: ${target.name} - ${target.summary}
Relationship: ${relationship}

Explanation:`,
      options: {
        temperature: 0.3,
        num_predict: 100
      }
    });
    return response.response.trim();
  }
}
```

### Embedding Strategy

```
┌─────────────────────────────────────────────────────────────────┐
│                    What Gets Embedded                            │
├─────────────────────────────────────────────────────────────────┤
│                                                                 │
│  Component → Summary embedding (for semantic search)            │
│           → Signature embedding (for API matching)              │
│                                                                 │
│  Function  → Summary embedding                                  │
│           → Signature embedding                                 │
│                                                                 │
│  File      → Combined summary of all exports                    │
│                                                                 │
│  NOT embedded (too noisy):                                      │
│  - Full file contents                                          │
│  - Implementation details                                       │
│  - Comments/JSDoc                                              │
│                                                                 │
└─────────────────────────────────────────────────────────────────┘
```

---

## 8. CLI Interface

### Command Structure

```
code-intel <command> [options]

Commands:
  server          Start the MCP server
  reindex         Reindex files/directories
  status          Show index status
  query           Query the index
  check           Run analysis checks

Global Options:
  --workspace     Project root (default: current directory)
  --db            Database path (default: ~/.code-intel/code-intel.db)
  --verbose       Verbose output
  --json          JSON output
```

### CLI Implementation

```typescript
// src/cli.ts

import { Command } from 'commander';
import { CodeIntelServer } from './server';
import { CodeIndexer } from './indexer';

const program = new Command();

program
  .name('code-intel')
  .description('Next.js Code Intelligence')
  .version('1.0.0');

// Server command
program
  .command('server')
  .description('Start MCP server')
  .action(async () => {
    const server = new CodeIntelServer();
    await server.start();  // Runs on stdio
  });

// Reindex command
program
  .command('reindex [paths...]')
  .description('Reindex files or directories')
  .option('-a, --all', 'Full project reindex')
  .option('-f, --force', 'Force reindex even if unchanged')
  .action(async (paths, options) => {
    const indexer = new CodeIndexer();
    
    if (options.all) {
      console.log('Starting full project reindex...');
      const result = await indexer.reindexProject({ force: options.force });
      console.log(`Indexed ${result.files} files in ${result.duration}ms`);
    } else if (paths.length > 0) {
      console.log(`Reindexing ${paths.length} paths...`);
      const result = await indexer.reindexPaths(paths);
      console.log(`Indexed ${result.files} files`);
    } else {
      console.log('Reindexing changed files...');
      const result = await indexer.reindexChanged();
      console.log(`Indexed ${result.files} changed files`);
    }
  });

// Status command
program
  .command('status')
  .description('Show index status')
  .option('--json', 'JSON output')
  .action(async (options) => {
    const indexer = new CodeIndexer();
    const status = await indexer.getStatus();
    
    if (options.json) {
      console.log(JSON.stringify(status, null, 2));
    } else {
      console.log(`
Code Intelligence Index Status
==============================
Files indexed:     ${status.total_files}
Components:        ${status.total_components}
Functions:         ${status.total_functions}
Last full index:   ${status.last_full_index}
Database size:     ${status.database_size_mb.toFixed(2)} MB

Issues Detected:
  Errors:          ${status.issues.errors}
  Warnings:        ${status.issues.warnings}
`);
    }
  });

// Query command
program
  .command('query <search>')
  .description('Search the index')
  .option('-t, --type <type>', 'Filter by type (component, function, hook)')
  .option('-l, --limit <n>', 'Max results', '10')
  .action(async (search, options) => {
    const indexer = new CodeIndexer();
    const results = await indexer.search(search, {
      type: options.type,
      limit: parseInt(options.limit)
    });
    
    for (const result of results) {
      console.log(`${result.type}: ${result.name} (${result.file})`);
      console.log(`  ${result.summary}`);
      console.log('');
    }
  });

// Check command
program
  .command('check')
  .description('Run analysis checks')
  .option('-c, --circular', 'Check circular dependencies')
  .option('-s, --server-client', 'Check server/client boundaries')
  .option('-e, --effects', 'Check effect dependencies')
  .option('-a, --all', 'Run all checks')
  .action(async (options) => {
    const indexer = new CodeIndexer();
    
    const runAll = options.all || (!options.circular && !options.serverClient && !options.effects);
    
    if (runAll || options.circular) {
      console.log('\nChecking circular dependencies...');
      const cycles = await indexer.checkCircularDeps();
      if (cycles.length === 0) {
        console.log('  ✓ No circular dependencies found');
      } else {
        console.log(`  ✗ Found ${cycles.length} cycles:`);
        cycles.forEach(c => console.log(`    ${c.files.join(' → ')}`));
      }
    }
    
    if (runAll || options.serverClient) {
      console.log('\nChecking server/client boundaries...');
      const violations = await indexer.checkServerClient();
      if (violations.length === 0) {
        console.log('  ✓ No boundary violations found');
      } else {
        console.log(`  ✗ Found ${violations.length} violations:`);
        violations.forEach(v => console.log(`    ${v.file}:${v.line} - ${v.message}`));
      }
    }
    
    if (runAll || options.effects) {
      console.log('\nChecking effect dependencies...');
      const issues = await indexer.checkEffects();
      if (issues.length === 0) {
        console.log('  ✓ No effect issues found');
      } else {
        console.log(`  ✗ Found ${issues.length} issues:`);
        issues.forEach(i => console.log(`    ${i.component}:${i.line} - ${i.message}`));
      }
    }
  });

program.parse();
```

### Wrapper Script for Docker

```bash
#!/bin/bash
# /usr/local/bin/code-intel (on WSL host)

# Pass through to Docker container
docker exec -i code-intel node dist/cli.js "$@"
```

---

## 9. Project Structure

```
nextjs-code-intel/
├── Dockerfile
├── docker-compose.yml
├── package.json
├── tsconfig.json
├── README.md
│
├── src/
│   ├── index.ts                 # Entry point (detects CLI vs server mode)
│   ├── server.ts                # MCP server implementation
│   ├── cli.ts                   # CLI commands
│   │
│   ├── services/
│   │   ├── indexer.ts           # Main indexing orchestration
│   │   ├── parser.ts            # TypeScript AST parsing
│   │   ├── ollama.ts            # Ollama API client
│   │   ├── graph.ts             # Graph traversal algorithms
│   │   └── context.ts           # Context assembly logic
│   │
│   ├── db/
│   │   ├── schema.ts            # Database schema
│   │   ├── queries.ts           # SQL queries
│   │   └── migrations.ts        # Schema migrations
│   │
│   ├── tools/
│   │   ├── index.ts             # Tool registration
│   │   ├── indexing.ts          # Indexing tools
│   │   ├── query.ts             # Query tools
│   │   ├── analysis.ts          # Analysis tools
│   │   └── context.ts           # Context tools
│   │
│   ├── analyzers/
│   │   ├── circular.ts          # Circular dependency detection
│   │   ├── server-client.ts     # Server/client boundary analysis
│   │   ├── effects.ts           # Effect dependency analysis
│   │   └── render.ts            # Render tree analysis
│   │
│   └── utils/
│       ├── paths.ts             # Path utilities
│       ├── hash.ts              # File hashing
│       └── tokens.ts            # Token estimation
│
├── tests/
│   ├── fixtures/                # Test Next.js projects
│   ├── services/
│   ├── tools/
│   └── analyzers/
│
└── scripts/
    ├── setup.sh                 # Initial setup
    └── code-intel               # Wrapper script for host
```

### Package.json

```json
{
  "name": "nextjs-code-intel",
  "version": "1.0.0",
  "description": "Code intelligence MCP server for Next.js projects",
  "main": "dist/index.js",
  "bin": {
    "code-intel": "dist/cli.js"
  },
  "scripts": {
    "build": "tsc",
    "dev": "tsx watch src/index.ts",
    "start": "node dist/index.js",
    "start:server": "node dist/index.js server",
    "test": "vitest",
    "lint": "eslint src/",
    "docker:build": "docker build -t code-intel .",
    "docker:up": "docker compose up -d",
    "docker:down": "docker compose down"
  },
  "dependencies": {
    "@modelcontextprotocol/sdk": "^0.5.0",
    "better-sqlite3": "^9.4.0",
    "commander": "^12.0.0",
    "glob": "^10.3.0",
    "ollama": "^0.5.0",
    "ts-morph": "^22.0.0"
  },
  "devDependencies": {
    "@types/better-sqlite3": "^7.6.0",
    "@types/node": "^20.0.0",
    "eslint": "^8.0.0",
    "tsx": "^4.0.0",
    "typescript": "^5.4.0",
    "vitest": "^1.0.0"
  }
}
```

---

## 10. Implementation Phases

### Phase 1: Core Foundation (Week 1)

**Goal**: Basic indexing and querying working

- [ ] Project setup (TypeScript, Docker, etc.)
- [ ] SQLite database schema and migrations
- [ ] TypeScript AST parser (ts-morph)
- [ ] Basic file indexing (components, functions, imports)
- [ ] Simple query tools (get_component, get_imports)
- [ ] CLI: reindex, status commands
- [ ] MCP server skeleton

**Deliverable**: Can index a project and query components

### Phase 2: Graph Analysis (Week 2)

**Goal**: Relationship analysis working

- [ ] Edge tables and graph queries
- [ ] Import chain traversal
- [ ] Circular dependency detection
- [ ] get_dependents tool
- [ ] check_circular_deps tool
- [ ] Render tree tracking
- [ ] explain_relationship tool

**Deliverable**: Can detect circular deps and explain relationships

### Phase 3: Ollama Integration (Week 3)

**Goal**: AI-powered summaries and search

- [ ] Ollama service implementation
- [ ] Summary generation for components/functions
- [ ] Embedding generation and storage
- [ ] Semantic search implementation
- [ ] search_semantic tool
- [ ] Health check and fallback for Ollama

**Deliverable**: Can search code semantically

### Phase 4: Advanced Analysis (Week 4)

**Goal**: Next.js specific analysis working

- [ ] Server/client boundary detection
- [ ] check_server_client tool
- [ ] Effect dependency analysis
- [ ] detect_render_issues tool
- [ ] State flow tracking
- [ ] trace_state_flow tool

**Deliverable**: Can detect common Next.js bugs

### Phase 5: Context Assembly (Week 5)

**Goal**: Smart context tool working

- [ ] Context assembler service
- [ ] Token budget management
- [ ] Relevance scoring
- [ ] get_working_context tool
- [ ] Testing with real projects
- [ ] Performance optimization

**Deliverable**: Full system working end-to-end

### Phase 6: Polish & Documentation (Week 6)

- [ ] Error handling improvements
- [ ] Logging and debugging
- [ ] Performance tuning
- [ ] Documentation
- [ ] Example workflows
- [ ] Docker optimization

---

## 11. Usage Workflows

### Workflow 1: Initial Project Setup

```bash
# 1. Start Ollama (once per session)
ollama serve &

# 2. Start code-intel container
docker compose up -d

# 3. Initial full index
docker exec code-intel code-intel reindex --all

# 4. Launch Claude Code
claude
```

### Workflow 2: Daily Development with Claude Code

```
User: "Fix the bug where user avatars aren't updating"

Claude Code:
1. get_working_context({
     task: "fix user avatar update bug",
     focus_files: ["src/components/UserAvatar.tsx"]
   })
   
   → Receives focused context about UserAvatar, its dependencies,
     related state management, and any detected issues

2. Identifies the issue (e.g., stale closure in useEffect)

3. Edits the file

4. reindex_files({
     paths: ["src/components/UserAvatar.tsx"]
   })
   
   → Index updated with changes

5. detect_render_issues({
     file_path: "src/components/UserAvatar.tsx"
   })
   
   → Verifies no new issues introduced

6. Reports fix to user
```

### Workflow 3: Investigating Unknown Code

```
User: "How does authentication work in this codebase?"

Claude Code:
1. search_semantic({
     query: "user authentication login session"
   })
   
   → Returns relevant components: AuthProvider, LoginForm, 
     useSession, withAuth HOC

2. get_component({ name: "AuthProvider" })
   
   → Gets detailed info about the main auth component

3. trace_state_flow({
     state_name: "user",
     origin_file: "src/contexts/AuthContext.tsx"
   })
   
   → Shows how user state flows through the app

4. Explains authentication architecture to user
```

### Workflow 4: Refactoring with Safety

```
User: "Refactor UserProfile to split into smaller components"

Claude Code:
1. get_component({ name: "UserProfile" })
   
   → Gets current structure

2. get_dependents({ file_path: "src/components/UserProfile.tsx" })
   
   → Sees what depends on UserProfile (7 files)

3. check_server_client({ file_path: "src/components/UserProfile.tsx" })
   
   → Confirms it's a client component, safe to split

4. Performs refactoring, creating UserProfileHeader, UserProfileStats, etc.

5. reindex_files({
     paths: [
       "src/components/UserProfile.tsx",
       "src/components/UserProfileHeader.tsx",
       "src/components/UserProfileStats.tsx"
     ]
   })

6. check_circular_deps()
   
   → Ensures no circular dependencies introduced

7. Reports completion with confidence
```

### Workflow 5: Manual CLI Check

```bash
# Developer runs manual check before PR
$ code-intel check --all

Checking circular dependencies...
  ✓ No circular dependencies found

Checking server/client boundaries...
  ✗ Found 1 violation:
    src/app/users/page.tsx:15 - useState used in server component

Checking effect dependencies...
  ✓ No effect issues found
```

---

## Appendix A: Next.js Detection Rules

```typescript
// Rules for server/client classification

const NEXTJS_RULES = {
  // Markers
  CLIENT_DIRECTIVE: /['"]use client['"]/,
  SERVER_DIRECTIVE: /['"]use server['"]/,
  
  // App Router patterns (default server)
  APP_ROUTER_FILES: /\/app\/.*\/(page|layout|loading|error|not-found)\.(tsx?|jsx?)$/,
  
  // Client-only hooks (cannot be in server components)
  CLIENT_HOOKS: [
    'useState', 'useEffect', 'useReducer', 'useContext',
    'useCallback', 'useMemo', 'useRef', 'useLayoutEffect',
    'useImperativeHandle', 'useDebugValue', 'useDeferredValue',
    'useTransition', 'useId', 'useSyncExternalStore',
    'useFormStatus', 'useFormState', 'useOptimistic'
  ],
  
  // Client-only APIs
  CLIENT_APIS: [
    'window', 'document', 'localStorage', 'sessionStorage',
    'navigator', 'location', 'history', 'alert', 'confirm'
  ],
  
  // Server-only imports
  SERVER_IMPORTS: [
    'next/headers',
    'next/cookies', 
    'server-only'
  ],
  
  // Server-only functions
  SERVER_FUNCTIONS: [
    'cookies()', 'headers()', 
    'revalidatePath', 'revalidateTag',
    'redirect', 'notFound'
  ]
};
```

---

## Appendix B: Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `OLLAMA_HOST` | `http://host.docker.internal:11434` | Ollama API endpoint |
| `DB_PATH` | `/data/code-intel.db` | SQLite database path |
| `WORKSPACE` | `/workspace` | Project root in container |
| `LOG_LEVEL` | `info` | Logging verbosity |
| `EMBEDDING_MODEL` | `nomic-embed-text` | Ollama model for embeddings |
| `SUMMARY_MODEL` | `llama3.2:3b` | Ollama model for summaries |

---

## Appendix C: Performance Targets

| Metric | Target |
|--------|--------|
| Full index (500 files) | < 5 minutes |
| Incremental reindex (1 file) | < 2 seconds |
| get_component query | < 100ms |
| search_semantic query | < 500ms |
| get_working_context | < 2 seconds |
| check_circular_deps | < 1 second |
| Database size (500 files) | < 50 MB |

---

*Document Version: 1.0*
*Last Updated: January 2025*
