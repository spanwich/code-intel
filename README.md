# Next.js Code Intelligence MCP Server

An MCP (Model Context Protocol) server that provides intelligent code context for large Next.js projects, enabling Claude Code to understand codebases without overwhelming its context window.

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Start PostgreSQL
docker compose up -d postgres

# 3. Start Ollama (on host)
ollama serve &

# 4. Build and run
npm run build
npm run start:server
```

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                    Docker Compose                                │
│                                                                 │
│   ┌─────────────────┐         ┌─────────────────────────────┐  │
│   │  code-intel     │────────▶│      PostgreSQL 16          │  │
│   │  MCP Server     │         │  • pgvector (embeddings)    │  │
│   └────────┬────────┘         │  • Full-text search         │  │
│            │                  │  • Graph queries (CTEs)      │  │
│            │                  └─────────────────────────────┘  │
│            │                                                    │
│            ▼                                                    │
│   ┌─────────────────┐                                          │
│   │  Ollama (host)  │                                          │
│   │  • nomic-embed  │                                          │
│   │  • qwen2.5:7b   │                                          │
│   └─────────────────┘                                          │
└─────────────────────────────────────────────────────────────────┘
```

## Project Structure

```
src/
├── index.ts           # CLI entry point
├── server.ts          # MCP server implementation
├── db/
│   ├── client.ts      # PostgreSQL client
│   └── queries/       # SQL query modules
├── services/
│   ├── indexer.ts     # Code indexing orchestration
│   ├── parser.ts      # TypeScript AST parsing
│   ├── ollama.ts      # Ollama API client
│   └── context.ts     # Context assembly
├── tools/
│   ├── indexing.ts    # reindex_* tools
│   ├── query.ts       # get_*, search_* tools
│   ├── analysis.ts    # check_*, detect_* tools
│   └── context.ts     # get_working_context tool
├── analyzers/
│   ├── circular.ts    # Circular dependency detection
│   ├── server-client.ts
│   └── effects.ts     # Effect dependency analysis
└── utils/
    ├── logger.ts      # Logging utility
    ├── paths.ts       # Path utilities
    └── hash.ts        # File hashing
```

## MCP Tools

| Category | Tools |
|----------|-------|
| Indexing | `reindex_files`, `reindex_directory`, `reindex_project`, `index_status` |
| Query | `get_component`, `search_semantic`, `search_code`, `search_fuzzy`, `get_imports`, `get_dependents` |
| Analysis | `check_circular_deps`, `check_server_client`, `detect_render_issues`, `analyze_effects` |
| Context | `get_working_context`, `explain_relationship`, `trace_state_flow` |
| Graph | `find_path`, `get_render_tree`, `get_import_chain`, `find_cycles` |
| Utility | `health_check`, `get_config` |

## Development

```bash
# Development mode with auto-reload
npm run dev

# Type checking
npm run typecheck

# Linting
npm run lint

# Testing
npm test

# Build for production
npm run build
```

## Docker Commands

```bash
# Start all services
docker compose up -d

# View logs
docker compose logs -f

# Stop services
docker compose down

# Reset database
docker compose down -v && docker compose up -d postgres

# Access database shell
npm run db:shell
```

## Documentation

- [Design Blueprint V2](./DESIGN_BLUEPRINT_V2.md) - Full architecture and specifications
- [Setup Guide](./SETUP.md) - WSL and environment setup
- [Design Blueprint V1](./DESIGN_BLUEPRINT.md) - Original design (SQLite-based)

## Implementation Status

- [x] Project setup
- [x] Docker configuration
- [x] Database schema
- [ ] Phase 1: Core Foundation
- [ ] Phase 2: Graph Analysis
- [ ] Phase 3: Search Capabilities
- [ ] Phase 4: Next.js Analysis
- [ ] Phase 5: Context Assembly
- [ ] Phase 6: Polish & Optimization

## License

MIT
