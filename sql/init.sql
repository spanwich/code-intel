-- =============================================================================
-- Next.js Code Intelligence - PostgreSQL Schema
-- =============================================================================
-- This script initializes the database with all required extensions, tables,
-- indexes, and functions for the code intelligence system.
-- =============================================================================

-- Enable extensions
CREATE EXTENSION IF NOT EXISTS vector;      -- pgvector for embeddings
CREATE EXTENSION IF NOT EXISTS pg_trgm;     -- Trigram for fuzzy search

-- =============================================================================
-- RELATIONAL TABLES (Core Metadata)
-- =============================================================================

-- Indexed files
CREATE TABLE IF NOT EXISTS files (
    id SERIAL PRIMARY KEY,
    path TEXT UNIQUE NOT NULL,
    relative_path TEXT NOT NULL,
    hash TEXT NOT NULL,
    file_type TEXT NOT NULL,  -- 'page', 'component', 'hook', 'util', 'api', 'type', 'config', 'layout', 'route'
    is_server_component BOOLEAN DEFAULT FALSE,
    has_use_client BOOLEAN DEFAULT FALSE,
    has_use_server BOOLEAN DEFAULT FALSE,
    loc INTEGER DEFAULT 0,
    last_indexed TIMESTAMPTZ DEFAULT NOW(),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    
    -- Full-text search vector
    search_vector TSVECTOR GENERATED ALWAYS AS (
        setweight(to_tsvector('english', coalesce(relative_path, '')), 'A') ||
        setweight(to_tsvector('english', coalesce(file_type, '')), 'B')
    ) STORED
);

-- React components
-- V3: No AI summaries - structural metadata only
CREATE TABLE IF NOT EXISTS components (
    id SERIAL PRIMARY KEY,
    file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    component_type TEXT NOT NULL,  -- 'functional', 'forwardRef', 'memo', 'class', 'arrow'
    is_default_export BOOLEAN DEFAULT FALSE,
    is_server_component BOOLEAN DEFAULT FALSE,
    props_interface TEXT,
    line_start INTEGER,
    line_end INTEGER,

    -- AST data for structural queries (hooks, props, jsx children, etc.)
    ast_data JSONB DEFAULT '{}',

    -- Full-text search (V3: no summary weighting)
    search_vector TSVECTOR GENERATED ALWAYS AS (
        setweight(to_tsvector('english', coalesce(name, '')), 'A') ||
        setweight(to_tsvector('english', coalesce(props_interface, '')), 'B')
    ) STORED,

    UNIQUE(file_id, name)
);

-- Functions and hooks
-- V3: No AI summaries - structural metadata only
CREATE TABLE IF NOT EXISTS functions (
    id SERIAL PRIMARY KEY,
    file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    function_type TEXT NOT NULL,  -- 'hook', 'utility', 'handler', 'serverAction', 'arrow', 'generator', 'async'
    is_exported BOOLEAN DEFAULT FALSE,
    is_async BOOLEAN DEFAULT FALSE,
    parameters JSONB DEFAULT '[]',  -- [{name, type, optional, defaultValue}]
    return_type TEXT,
    line_start INTEGER,
    line_end INTEGER,

    -- AST data
    ast_data JSONB DEFAULT '{}',

    -- Full-text search (V3: no summary weighting)
    search_vector TSVECTOR GENERATED ALWAYS AS (
        to_tsvector('english', coalesce(name, ''))
    ) STORED,

    UNIQUE(file_id, name)
);

-- Type definitions
CREATE TABLE IF NOT EXISTS types (
    id SERIAL PRIMARY KEY,
    file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,  -- 'interface', 'type', 'enum', 'class'
    definition TEXT,
    is_exported BOOLEAN DEFAULT FALSE,
    properties JSONB DEFAULT '[]',  -- Parsed properties for interfaces
    
    search_vector TSVECTOR GENERATED ALWAYS AS (
        setweight(to_tsvector('english', coalesce(name, '')), 'A') ||
        setweight(to_tsvector('english', coalesce(definition, '')), 'B')
    ) STORED,
    
    UNIQUE(file_id, name)
);

-- Import relationships
CREATE TABLE IF NOT EXISTS imports (
    id SERIAL PRIMARY KEY,
    source_file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    target_file_id INTEGER REFERENCES files(id) ON DELETE SET NULL,  -- NULL for external packages
    target_path TEXT NOT NULL,  -- Original import path
    import_type TEXT NOT NULL,  -- 'default', 'named', 'namespace', 'side-effect', 'dynamic'
    imported_names JSONB DEFAULT '[]',  -- ['name1', 'name2']
    is_type_only BOOLEAN DEFAULT FALSE,
    line_number INTEGER,
    
    UNIQUE(source_file_id, target_path, import_type)
);

-- Export relationships
CREATE TABLE IF NOT EXISTS exports (
    id SERIAL PRIMARY KEY,
    file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    export_type TEXT NOT NULL,  -- 'default', 'named', 're-export'
    local_name TEXT,  -- The local identifier if renamed
    source_path TEXT,  -- For re-exports
    line_number INTEGER,
    
    UNIQUE(file_id, name, export_type)
);

-- State management tracking
CREATE TABLE IF NOT EXISTS state_usage (
    id SERIAL PRIMARY KEY,
    file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    component_id INTEGER REFERENCES components(id) ON DELETE CASCADE,
    state_type TEXT NOT NULL,  -- 'useState', 'useReducer', 'context', 'zustand', 'redux', 'jotai', 'recoil'
    state_name TEXT NOT NULL,
    setter_name TEXT,
    initial_value TEXT,
    type_annotation TEXT,
    line_number INTEGER
);

-- Effect dependencies
CREATE TABLE IF NOT EXISTS effects (
    id SERIAL PRIMARY KEY,
    file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    component_id INTEGER REFERENCES components(id) ON DELETE CASCADE,
    effect_type TEXT NOT NULL,  -- 'useEffect', 'useLayoutEffect', 'useMemo', 'useCallback', 'useInsertionEffect'
    dependencies JSONB,  -- ['dep1', 'dep2'] or null for no deps array
    has_empty_deps BOOLEAN DEFAULT FALSE,
    has_no_deps BOOLEAN DEFAULT FALSE,  -- Missing deps array entirely
    has_cleanup BOOLEAN DEFAULT FALSE,
    reads_state JSONB DEFAULT '[]',
    writes_state JSONB DEFAULT '[]',
    line_start INTEGER,
    line_end INTEGER,
    
    -- Detailed dependency analysis from AI
    dependency_analysis JSONB DEFAULT '{}'  -- {stable: [], unstable: [], missing: [], unnecessary: []}
);

-- Render relationships (component hierarchy)
CREATE TABLE IF NOT EXISTS render_edges (
    id SERIAL PRIMARY KEY,
    parent_component_id INTEGER NOT NULL REFERENCES components(id) ON DELETE CASCADE,
    child_component_id INTEGER NOT NULL REFERENCES components(id) ON DELETE CASCADE,
    props_passed JSONB DEFAULT '[]',  -- Props being passed
    is_conditional BOOLEAN DEFAULT FALSE,
    line_number INTEGER,
    
    UNIQUE(parent_component_id, child_component_id)
);

-- =============================================================================
-- VECTOR TABLES (pgvector)
-- =============================================================================

CREATE TABLE IF NOT EXISTS embeddings (
    id SERIAL PRIMARY KEY,
    entity_type TEXT NOT NULL,  -- 'component', 'function', 'file', 'type'
    entity_id INTEGER NOT NULL,
    chunk_type TEXT NOT NULL,   -- 'summary', 'signature', 'full'
    embedding vector(768) NOT NULL,  -- nomic-embed-text dimension
    content_hash TEXT,  -- To detect if re-embedding is needed
    created_at TIMESTAMPTZ DEFAULT NOW(),
    
    UNIQUE(entity_type, entity_id, chunk_type)
);

-- =============================================================================
-- ANALYSIS TABLES
-- =============================================================================

-- Detected issues
CREATE TABLE IF NOT EXISTS issues (
    id SERIAL PRIMARY KEY,
    file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    component_id INTEGER REFERENCES components(id) ON DELETE CASCADE,
    function_id INTEGER REFERENCES functions(id) ON DELETE CASCADE,
    issue_type TEXT NOT NULL,  -- 'circular_import', 'server_client_violation', 'infinite_loop_risk', 'missing_deps', 'unused_import', etc.
    severity TEXT NOT NULL,  -- 'error', 'warning', 'info', 'hint'
    message TEXT NOT NULL,
    line_number INTEGER,
    column_number INTEGER,
    end_line INTEGER,
    end_column INTEGER,
    suggestion TEXT,
    auto_fixable BOOLEAN DEFAULT FALSE,
    fix_description TEXT,
    detected_at TIMESTAMPTZ DEFAULT NOW()
);

-- Circular dependency cache
CREATE TABLE IF NOT EXISTS circular_deps_cache (
    id SERIAL PRIMARY KEY,
    cycle_hash TEXT UNIQUE NOT NULL,  -- Hash of sorted file paths in cycle
    files JSONB NOT NULL,  -- Array of file paths
    length INTEGER NOT NULL,
    severity TEXT NOT NULL,
    detected_at TIMESTAMPTZ DEFAULT NOW()
);

-- Index metadata (for tracking index health)
CREATE TABLE IF NOT EXISTS index_metadata (
    id SERIAL PRIMARY KEY,
    key TEXT UNIQUE NOT NULL,
    value TEXT,
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- =============================================================================
-- INDEXES
-- =============================================================================

-- B-tree indexes for lookups
CREATE INDEX IF NOT EXISTS idx_files_path ON files(path);
CREATE INDEX IF NOT EXISTS idx_files_relative_path ON files(relative_path);
CREATE INDEX IF NOT EXISTS idx_files_type ON files(file_type);
CREATE INDEX IF NOT EXISTS idx_files_server ON files(is_server_component);
CREATE INDEX IF NOT EXISTS idx_files_hash ON files(hash);

CREATE INDEX IF NOT EXISTS idx_components_file ON components(file_id);
CREATE INDEX IF NOT EXISTS idx_components_name ON components(name);
CREATE INDEX IF NOT EXISTS idx_components_type ON components(component_type);
CREATE INDEX IF NOT EXISTS idx_components_server ON components(is_server_component);

CREATE INDEX IF NOT EXISTS idx_functions_file ON functions(file_id);
CREATE INDEX IF NOT EXISTS idx_functions_name ON functions(name);
CREATE INDEX IF NOT EXISTS idx_functions_type ON functions(function_type);

CREATE INDEX IF NOT EXISTS idx_types_file ON types(file_id);
CREATE INDEX IF NOT EXISTS idx_types_name ON types(name);
CREATE INDEX IF NOT EXISTS idx_types_kind ON types(kind);

CREATE INDEX IF NOT EXISTS idx_imports_source ON imports(source_file_id);
CREATE INDEX IF NOT EXISTS idx_imports_target ON imports(target_file_id);
CREATE INDEX IF NOT EXISTS idx_imports_path ON imports(target_path);

CREATE INDEX IF NOT EXISTS idx_exports_file ON exports(file_id);
CREATE INDEX IF NOT EXISTS idx_exports_name ON exports(name);

CREATE INDEX IF NOT EXISTS idx_state_file ON state_usage(file_id);
CREATE INDEX IF NOT EXISTS idx_state_component ON state_usage(component_id);
CREATE INDEX IF NOT EXISTS idx_state_type ON state_usage(state_type);

CREATE INDEX IF NOT EXISTS idx_effects_file ON effects(file_id);
CREATE INDEX IF NOT EXISTS idx_effects_component ON effects(component_id);
CREATE INDEX IF NOT EXISTS idx_effects_type ON effects(effect_type);

CREATE INDEX IF NOT EXISTS idx_render_parent ON render_edges(parent_component_id);
CREATE INDEX IF NOT EXISTS idx_render_child ON render_edges(child_component_id);

CREATE INDEX IF NOT EXISTS idx_issues_file ON issues(file_id);
CREATE INDEX IF NOT EXISTS idx_issues_component ON issues(component_id);
CREATE INDEX IF NOT EXISTS idx_issues_type ON issues(issue_type);
CREATE INDEX IF NOT EXISTS idx_issues_severity ON issues(severity);

CREATE INDEX IF NOT EXISTS idx_embeddings_entity ON embeddings(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_embeddings_type ON embeddings(chunk_type);

-- GIN indexes for full-text search
CREATE INDEX IF NOT EXISTS idx_files_search ON files USING GIN(search_vector);
CREATE INDEX IF NOT EXISTS idx_components_search ON components USING GIN(search_vector);
CREATE INDEX IF NOT EXISTS idx_functions_search ON functions USING GIN(search_vector);
CREATE INDEX IF NOT EXISTS idx_types_search ON types USING GIN(search_vector);

-- GIN indexes for JSONB queries
CREATE INDEX IF NOT EXISTS idx_components_ast ON components USING GIN(ast_data);
CREATE INDEX IF NOT EXISTS idx_functions_ast ON functions USING GIN(ast_data);
CREATE INDEX IF NOT EXISTS idx_functions_params ON functions USING GIN(parameters);
CREATE INDEX IF NOT EXISTS idx_effects_deps ON effects USING GIN(dependencies);
CREATE INDEX IF NOT EXISTS idx_effects_analysis ON effects USING GIN(dependency_analysis);
CREATE INDEX IF NOT EXISTS idx_imports_names ON imports USING GIN(imported_names);
CREATE INDEX IF NOT EXISTS idx_state_reads ON effects USING GIN(reads_state);
CREATE INDEX IF NOT EXISTS idx_state_writes ON effects USING GIN(writes_state);

-- Trigram indexes for fuzzy search
CREATE INDEX IF NOT EXISTS idx_components_name_trgm ON components USING GIN(name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_functions_name_trgm ON functions USING GIN(name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_types_name_trgm ON types USING GIN(name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_files_path_trgm ON files USING GIN(relative_path gin_trgm_ops);

-- HNSW index for vector similarity search (faster than IVFFlat for our scale)
CREATE INDEX IF NOT EXISTS idx_embeddings_hnsw ON embeddings USING hnsw (embedding vector_cosine_ops);

-- =============================================================================
-- FUNCTIONS
-- =============================================================================

-- Function to update search vectors after text changes
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.last_indexed = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Trigger to auto-update last_indexed on files
DROP TRIGGER IF EXISTS files_updated_at ON files;
CREATE TRIGGER files_updated_at
    BEFORE UPDATE ON files
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at();

-- Function to get file stats
CREATE OR REPLACE FUNCTION get_index_stats()
RETURNS TABLE (
    total_files BIGINT,
    total_components BIGINT,
    total_functions BIGINT,
    total_types BIGINT,
    total_imports BIGINT,
    total_embeddings BIGINT,
    total_issues BIGINT,
    server_components BIGINT,
    client_components BIGINT
) AS $$
BEGIN
    RETURN QUERY
    SELECT
        (SELECT COUNT(*) FROM files)::BIGINT,
        (SELECT COUNT(*) FROM components)::BIGINT,
        (SELECT COUNT(*) FROM functions)::BIGINT,
        (SELECT COUNT(*) FROM types)::BIGINT,
        (SELECT COUNT(*) FROM imports)::BIGINT,
        (SELECT COUNT(*) FROM embeddings)::BIGINT,
        (SELECT COUNT(*) FROM issues)::BIGINT,
        (SELECT COUNT(*) FROM components WHERE is_server_component = TRUE)::BIGINT,
        (SELECT COUNT(*) FROM components WHERE is_server_component = FALSE)::BIGINT;
END;
$$ LANGUAGE plpgsql;

-- Function for semantic similarity search
CREATE OR REPLACE FUNCTION search_similar(
    query_embedding vector(768),
    entity_type_filter TEXT DEFAULT NULL,
    limit_count INTEGER DEFAULT 10,
    min_similarity FLOAT DEFAULT 0.5
)
RETURNS TABLE (
    entity_type TEXT,
    entity_id INTEGER,
    chunk_type TEXT,
    similarity FLOAT
) AS $$
BEGIN
    RETURN QUERY
    SELECT 
        e.entity_type,
        e.entity_id,
        e.chunk_type,
        (1 - (e.embedding <=> query_embedding))::FLOAT AS similarity
    FROM embeddings e
    WHERE (entity_type_filter IS NULL OR e.entity_type = entity_type_filter)
      AND (1 - (e.embedding <=> query_embedding)) >= min_similarity
    ORDER BY e.embedding <=> query_embedding
    LIMIT limit_count;
END;
$$ LANGUAGE plpgsql;

-- =============================================================================
-- GRAPH TRAVERSAL FUNCTIONS
-- =============================================================================

-- Find import path between two files (BFS using recursive CTE)
CREATE OR REPLACE FUNCTION find_import_path(
    source_path TEXT,
    target_path TEXT,
    max_depth INTEGER DEFAULT 10
)
RETURNS TABLE (
    path TEXT[],
    depth INTEGER
) AS $$
BEGIN
    RETURN QUERY
    WITH RECURSIVE import_chain AS (
        -- Base case: start from source file
        SELECT
            f.id as file_id,
            f.path as file_path,
            ARRAY[f.path] as chain,
            1 as depth
        FROM files f
        WHERE f.path = source_path OR f.relative_path = source_path

        UNION ALL

        -- Recursive case: follow imports
        SELECT
            target_f.id,
            target_f.path,
            ic.chain || target_f.path,
            ic.depth + 1
        FROM import_chain ic
        JOIN imports i ON i.source_file_id = ic.file_id
        JOIN files target_f ON i.target_file_id = target_f.id
        WHERE ic.depth < max_depth
          AND NOT target_f.path = ANY(ic.chain)  -- Prevent cycles
    )
    SELECT
        ic.chain as path,
        ic.depth
    FROM import_chain ic
    WHERE ic.file_path = target_path OR ic.file_path LIKE '%' || target_path
    ORDER BY ic.depth
    LIMIT 10;
END;
$$ LANGUAGE plpgsql;

-- Find circular dependencies in the codebase
CREATE OR REPLACE FUNCTION find_circular_deps(
    max_depth INTEGER DEFAULT 6
)
RETURNS TABLE (
    cycle TEXT[],
    length INTEGER
) AS $$
BEGIN
    RETURN QUERY
    WITH RECURSIVE dep_chain AS (
        -- Base case: start from each file
        SELECT
            f.id as start_id,
            f.id as current_id,
            f.path as file_path,
            ARRAY[f.path] as chain,
            1 as depth
        FROM files f
        WHERE f.file_type IN ('component', 'page', 'hook', 'util')
          AND f.path NOT LIKE '%node_modules%'

        UNION ALL

        -- Recursive case: follow imports
        SELECT
            dc.start_id,
            target_f.id,
            target_f.path,
            dc.chain || target_f.path,
            dc.depth + 1
        FROM dep_chain dc
        JOIN imports i ON i.source_file_id = dc.current_id
        JOIN files target_f ON i.target_file_id = target_f.id
        WHERE dc.depth < max_depth
          AND target_f.path NOT LIKE '%node_modules%'
          AND (
              -- Either continue chain or detect cycle back to start
              NOT target_f.path = ANY(dc.chain)
              OR target_f.id = dc.start_id
          )
    )
    SELECT DISTINCT ON (
        -- Normalize cycle representation for deduplication
        (SELECT array_agg(p ORDER BY p) FROM unnest(dc.chain || dc.file_path) p)
    )
        dc.chain || dc.file_path as cycle,
        dc.depth + 1 as length
    FROM dep_chain dc
    JOIN files target_f ON target_f.path = dc.file_path
    WHERE target_f.id = dc.start_id
      AND dc.depth > 1
    ORDER BY
        (SELECT array_agg(p ORDER BY p) FROM unnest(dc.chain || dc.file_path) p),
        dc.depth
    LIMIT 100;
END;
$$ LANGUAGE plpgsql;

-- Find all files that depend on a given file (reverse dependency search)
CREATE OR REPLACE FUNCTION find_dependents(
    file_path_input TEXT,
    max_depth INTEGER DEFAULT 3
)
RETURNS TABLE (
    dependent_path TEXT,
    depth INTEGER
) AS $$
BEGIN
    RETURN QUERY
    WITH RECURSIVE reverse_deps AS (
        -- Base case: find the target file
        SELECT
            f.id as file_id,
            f.path as file_path,
            0 as depth
        FROM files f
        WHERE f.path = file_path_input OR f.relative_path = file_path_input

        UNION ALL

        -- Recursive case: find files that import this one
        SELECT
            source_f.id,
            source_f.path,
            rd.depth + 1
        FROM reverse_deps rd
        JOIN imports i ON i.target_file_id = rd.file_id
        JOIN files source_f ON i.source_file_id = source_f.id
        WHERE rd.depth < max_depth
          AND source_f.path NOT LIKE '%node_modules%'
    )
    SELECT DISTINCT
        rd.file_path as dependent_path,
        rd.depth
    FROM reverse_deps rd
    WHERE rd.depth > 0  -- Exclude the original file
    ORDER BY rd.depth, rd.file_path;
END;
$$ LANGUAGE plpgsql;

-- Get component render tree starting from a root component
CREATE OR REPLACE FUNCTION get_render_tree(
    root_component_name TEXT,
    max_depth INTEGER DEFAULT 5
)
RETURNS TABLE (
    component_name TEXT,
    file_path TEXT,
    parent_name TEXT,
    depth INTEGER,
    is_conditional BOOLEAN
) AS $$
BEGIN
    RETURN QUERY
    WITH RECURSIVE render_tree AS (
        -- Base case: start from root component
        SELECT
            c.id as component_id,
            c.name as comp_name,
            f.path as comp_file_path,
            NULL::TEXT as parent,
            0 as depth,
            FALSE as conditional
        FROM components c
        JOIN files f ON c.file_id = f.id
        WHERE c.name = root_component_name

        UNION ALL

        -- Recursive case: follow render edges
        SELECT
            child_c.id,
            child_c.name,
            child_f.path,
            rt.comp_name,
            rt.depth + 1,
            re.is_conditional
        FROM render_tree rt
        JOIN render_edges re ON re.parent_component_id = rt.component_id
        JOIN components child_c ON re.child_component_id = child_c.id
        JOIN files child_f ON child_c.file_id = child_f.id
        WHERE rt.depth < max_depth
    )
    SELECT
        rt.comp_name as component_name,
        rt.comp_file_path as file_path,
        rt.parent as parent_name,
        rt.depth,
        rt.conditional as is_conditional
    FROM render_tree rt
    ORDER BY rt.depth, rt.comp_name;
END;
$$ LANGUAGE plpgsql;

-- =============================================================================
-- INITIAL DATA
-- =============================================================================

-- Insert initial metadata
INSERT INTO index_metadata (key, value) VALUES
    ('schema_version', '3.0'),
    ('created_at', NOW()::TEXT),
    ('last_full_index', NULL)
ON CONFLICT (key) DO NOTHING;

-- =============================================================================
-- GRANTS (for potential future multi-user scenarios)
-- =============================================================================
-- GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO code_intel;
-- GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO code_intel;
-- GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO code_intel;
