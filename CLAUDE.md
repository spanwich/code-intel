# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**Next.js Code Intelligence MCP Server (V3)** - An MCP (Model Context Protocol) server that provides intelligent code context for large Next.js projects, enabling Claude Code to understand codebases without overwhelming the context window.

**V3 Philosophy:**
- **qwen ONLY aggregates** - reads many files, reports patterns with confidence scores
- **qwen NEVER analyzes** - no judgments, no recommendations, no bug detection
- **Claude does ALL analysis** - bug detection, code quality, decisions
- **No AI summaries** - only structural metadata from AST parsing
- **Confidence scores everywhere** - all aggregation tools report confidence
- **Fallback system** - low confidence = Claude reads files directly

**Key Stack**: Node.js 20+, TypeScript 5.7+ (strict mode), PostgreSQL 16 (pgvector + Apache AGE extensions), ts-morph for AST parsing, Ollama for embeddings/aggregation.

## Common Commands

```bash
# Development
npm run build              # Compile TypeScript → dist/
npm run dev                # Development mode with tsx watch
npm run typecheck          # Type checking without emit
npm run lint               # Run ESLint on src/
npm run lint:fix           # Run ESLint with --fix flag

# Testing
npm test                   # Run Vitest in watch mode
npm run test:run           # Run Vitest once (CI mode)
npm run test:integration   # Run integration tests

# Docker
npm run docker:up          # Start all containers
npm run docker:down        # Stop containers
npm run docker:logs        # View logs
npm run db:reset           # Reset database (destroys data)
npm run db:shell           # Connect to PostgreSQL shell

# Production
npm run start              # Run from dist/index.js
npm run start:server       # Run MCP server mode
```

## Architecture

### Source Structure (`src/`)

- **`index.ts`** - CLI entry point
- **`server.ts`** - MCP server implementation (stdio transport)
- **`services/`** - Core business logic
  - `indexer.ts` - Main indexing orchestration
  - `parser.ts` - TypeScript AST parsing via ts-morph
  - `ollama.ts` - Ollama API client for embeddings/aggregation (V3)
  - `aggregation.ts` - Multi-file aggregation service (V3)
  - `error-patterns.ts` - Known error pattern library (V3)
- **`db/`** - Database layer
  - `client.ts` - PostgreSQL connection pool
  - `types.ts` - TypeScript types matching schema
  - `queries/files.ts` - CRUD operations
- **`tools/`** - MCP tool implementations (24 tools total)
  - `definitions.ts` - Tool JSON schemas
  - `handlers.ts` - Tool implementations
  - `types.ts` - Response types with confidence
- **`utils/`** - Utilities
  - `logger.ts` - Pino logging
  - `confidence.ts` - V3 confidence scoring system

### TypeScript Path Aliases

```typescript
@/*         → src/*
@db/*       → src/db/*
@services/* → src/services/*
@tools/*    → src/tools/*
@utils/*    → src/utils/*
```

### Database Schema (PostgreSQL 16)

V3 Schema - no AI summaries, structural metadata only:

- **files** - Indexed source files with Next.js markers (is_server_component, has_use_client)
- **components** - React components with AST data (JSONB) - NO summary column
- **functions** - Functions/hooks with parameters (JSONB) - NO summary column
- **types** - TypeScript interfaces, types, enums
- **imports/exports** - Module relationships
- **state_usage** - State management tracking
- **effects** - Hook dependency tracking
- **render_edges** - Component hierarchy
- **embeddings** - Vector embeddings with `vector(768)` type
- **issues** - Detected problems (populated by Claude, not qwen)
- **circular_deps_cache** - Cached cycle detection results
- **index_metadata** - Index health tracking

Key DB functions: `search_similar()`, `find_import_path()`, `find_circular_deps()`, `get_render_tree()`, `find_dependents()`

### Docker Setup

- **PostgreSQL**: pgvector/pgvector:pg16 image with 12GB memory, AGE extension
- **code-intel**: Multi-stage Node.js build, connects to host Ollama
- Projects mounted read-only at `/workspace` from `$PROJECTS_DIR`

## MCP Tools (24 Total)

### Utility Tools (2)
- `health_check` - Check all services (database, Ollama, workspace)
- `get_config` - Get current server configuration

### Indexing Tools (4)
- `reindex_files` - Reindex specific files after editing
- `reindex_directory` - Reindex all files in a directory
- `reindex_project` - Full project reindex
- `index_status` - Get index statistics and health

### Structural Tools (6)
- `get_component` - Get component metadata (NO AI summary)
- `get_function` - Get function/hook metadata
- `get_imports` - Get what a file imports
- `get_dependents` - Get what imports a file
- `get_file_metadata` - Get file metadata without content
- `list_exports` - List all exports from a file

### Graph Tools (4)
- `find_import_chain` - Find import path between files
- `find_circular_deps` - Detect circular dependencies
- `get_render_tree` - Get component render hierarchy
- `get_reverse_deps` - Get all dependents (transitive)

### Search Tools (3)
- `search_text` - Full-text search by name
- `search_fuzzy` - Fuzzy search with typo tolerance
- `search_semantic` - Semantic search using embeddings (requires Ollama)

### Aggregation Tools (5) - V3 Core
All aggregation tools return confidence scores and flag low-confidence items for Claude to read directly.

- `analyze_usage` - Analyze how an export is used across codebase
- `analyze_impact` - Analyze impact of proposed changes
- `analyze_consistency` - Check pattern consistency
- `analyze_error` - Find potential causes for runtime errors
- `query_codebase` - Answer natural language questions about code

## V3 Confidence System

All aggregation tools return:
```typescript
{
  data: T,                           // The aggregated results
  confidence: {
    overall: number,                 // 0.0-1.0
    highConfidenceCount: number,     // Files with confidence >= 0.9
    mediumConfidenceCount: number,   // Files with 0.6-0.9
    lowConfidenceCount: number       // Files with < 0.6
  },
  requiresManualReview: [{           // Files Claude should read directly
    file: string,
    reason: string,
    suggestedFocus: string,
    confidence: number
  }],
  canProceedWithoutReview: boolean   // True if high overall confidence
}
```

**Confidence Levels:**
- **HIGH (0.9+)**: Direct, clear usage - trust fully
- **MEDIUM (0.6-0.9)**: Some ambiguity - trust for overview
- **LOW (<0.6)**: Complex/dynamic patterns - Claude MUST read file

## Next.js Detection Rules

- **Server Components**: "use server" directive OR app/* router patterns
- **Client Components**: "use client" directive OR client-only hooks (useState, useEffect, etc.)
- **Boundary Violations**: Server component importing/using client-only APIs

## Core Ideas

### Dual Graph Architecture

The system requires **two separate graphs** for complete bug detection:

1. **Source Graph** (TypeScript/TSX) — parsed from developer-written source code
   - Contains types, generics, interfaces — represents developer intent
   - Used for: semantic bugs, logic errors, code understanding
   - Parser: ts-morph (provides type resolution for data flow analysis)

2. **Compiled Graph** (JavaScript) — parsed from compiler output
   - All imports resolved, types stripped, JSX transformed, modules bundled
   - Represents what actually executes at runtime
   - Used for: runtime bugs (hydration errors, maximum-call-stack-exceeded, CSS mismatches, infinite re-renders)
   - Parser: any JS parser (SWC/OXC/acorn) — plain JS, no TypeScript ambiguity, grammar-complete extraction is trivial

**Why both graphs are needed:**
- Source graph alone requires simulating the compiler to predict runtime behavior
- Compiled graph shows runtime bugs directly (cycles in call graph = stack overflow, server/client render diff = hydration error)
- Claude receives both graphs and traces compiled-code bugs back to source locations
- The compiled code IS the ground truth of runtime behavior — parse it directly instead of predicting

**Architecture:**
```
Source (.ts/.tsx) ──→ ts-morph ──→ Source Graph ──┐
                                                  ├──→ Claude
Compiled (.js) ──→ SWC/OXC/acorn ──→ Compiled Graph ──┘
```

## Environment Variables

Key variables from `.env.example`:
- `DATABASE_URL` - PostgreSQL connection string
- `OLLAMA_HOST` - Ollama API endpoint (default: http://host.docker.internal:11434)
- `EMBEDDING_MODEL` - nomic-embed-text (768 dimensions)
- `AGGREGATION_MODEL` - qwen2.5-coder:7b (for aggregation, NOT analysis)
- `WORKSPACE` - Path to indexed project (default: /workspace)
