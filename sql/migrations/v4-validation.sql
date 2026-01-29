-- =============================================================================
-- V4 Validation Infrastructure Migration
-- =============================================================================
-- This migration adds tables and functions for the tiered validation system
-- that validates qwen extractions against AST ground truth and Claude API.
-- =============================================================================

-- =============================================================================
-- VALIDATION TABLES
-- =============================================================================

-- Extraction results with validation metadata
CREATE TABLE IF NOT EXISTS extraction_results (
    id SERIAL PRIMARY KEY,
    file_id INTEGER UNIQUE REFERENCES files(id) ON DELETE CASCADE,

    -- Extraction metadata
    qwen_model TEXT NOT NULL,
    prompt_version TEXT NOT NULL,
    extracted_at TIMESTAMPTZ DEFAULT NOW(),

    -- Validation results
    validation_method TEXT NOT NULL,  -- 'automated', 'automated-with-warnings', 'claude-approved', 'claude-corrected', 'needs-human-review'
    validation_confidence FLOAT NOT NULL,  -- 0.0-1.0
    validated_at TIMESTAMPTZ,

    -- Issues found during validation
    automated_check_results JSONB DEFAULT '{}',  -- Results from Tier 1 automated checks
    claude_validation_results JSONB,  -- Results from Tier 2 Claude validation

    -- Status flags
    is_valid BOOLEAN DEFAULT TRUE,
    needs_review BOOLEAN DEFAULT FALSE,
    reviewed_at TIMESTAMPTZ,
    reviewed_by TEXT
);

-- Validation log for audit trail
CREATE TABLE IF NOT EXISTS validation_log (
    id SERIAL PRIMARY KEY,
    file_id INTEGER REFERENCES files(id) ON DELETE CASCADE,
    validation_type TEXT NOT NULL,  -- 'automated', 'claude', 'human'
    result TEXT NOT NULL,  -- 'passed', 'failed', 'corrected', 'skipped'

    -- Details
    check_name TEXT,  -- Specific check that ran (e.g., 'component_count', 'export_coverage')
    expected_value JSONB,
    actual_value JSONB,
    confidence FLOAT,

    -- Additional context
    details JSONB DEFAULT '{}',
    error_message TEXT,

    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- =============================================================================
-- GOLDEN DATASET TABLES
-- =============================================================================

-- Golden dataset for benchmarking qwen accuracy
CREATE TABLE IF NOT EXISTS golden_dataset (
    id SERIAL PRIMARY KEY,
    file_path TEXT NOT NULL,
    file_content TEXT NOT NULL,
    file_hash TEXT NOT NULL,

    -- qwen's extraction
    qwen_extraction JSONB NOT NULL,
    qwen_model TEXT NOT NULL,
    qwen_prompt_version TEXT NOT NULL,

    -- Claude's validation
    claude_validation JSONB,  -- { isValid, completenessScore, accuracyScore, issues }
    claude_corrections JSONB,  -- Corrected extraction if needed
    claude_model TEXT,

    -- Ground truth (human approved)
    ground_truth JSONB NOT NULL,
    human_approved BOOLEAN DEFAULT FALSE,
    human_notes TEXT,
    approved_at TIMESTAMPTZ,
    approved_by TEXT,

    -- Metadata
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW(),

    UNIQUE(file_path, qwen_prompt_version)
);

-- Benchmark run results
CREATE TABLE IF NOT EXISTS golden_benchmark_runs (
    id SERIAL PRIMARY KEY,
    run_at TIMESTAMPTZ DEFAULT NOW(),
    qwen_model TEXT NOT NULL,
    prompt_version TEXT NOT NULL,

    -- Results
    files_tested INTEGER,
    accuracy_score FLOAT,  -- 0-100
    completeness_score FLOAT,  -- 0-100

    -- Per-category scores
    component_accuracy FLOAT,
    state_accuracy FLOAT,
    effect_accuracy FLOAT,
    relationship_accuracy FLOAT,

    -- Details
    failures JSONB DEFAULT '[]',  -- [{ file, issue, expected, actual }]

    -- Computed pass/fail
    passed BOOLEAN GENERATED ALWAYS AS (accuracy_score >= 90) STORED
);

-- =============================================================================
-- SEMANTIC EXTRACTION TABLES (V4 Enhanced)
-- =============================================================================

-- File-level semantic data from qwen
CREATE TABLE IF NOT EXISTS file_semantic (
    id SERIAL PRIMARY KEY,
    file_id INTEGER UNIQUE REFERENCES files(id) ON DELETE CASCADE,
    summary TEXT,
    primary_purpose TEXT,
    complexity_score FLOAT,

    -- qwen's self-reported confidence
    extraction_confidence FLOAT,
    uncertainties JSONB DEFAULT '[]',  -- Things qwen couldn't determine

    -- Validation
    validation_confidence FLOAT,

    -- Versioning
    qwen_model TEXT,
    prompt_version TEXT,
    extracted_at TIMESTAMPTZ DEFAULT NOW()
);

-- Semantic code chunks
CREATE TABLE IF NOT EXISTS chunks (
    id SERIAL PRIMARY KEY,
    file_id INTEGER REFERENCES files(id) ON DELETE CASCADE,
    chunk_index INTEGER,
    chunk_type TEXT NOT NULL,  -- 'component', 'function', 'hook', 'type', 'imports', 'constants'
    name TEXT,
    start_line INTEGER NOT NULL,
    end_line INTEGER NOT NULL,
    content TEXT NOT NULL,
    summary TEXT,

    -- Dependencies
    dependencies JSONB DEFAULT '[]',

    -- Confidence
    extraction_confidence FLOAT DEFAULT 1.0,
    validation_confidence FLOAT,

    -- Embedding (will be populated later)
    embedding vector(768),

    UNIQUE(file_id, chunk_index)
);

-- Enhanced state tracking with shapes and access patterns
CREATE TABLE IF NOT EXISTS state_usage_v4 (
    id SERIAL PRIMARY KEY,
    file_id INTEGER REFERENCES files(id) ON DELETE CASCADE,
    component_id INTEGER REFERENCES components(id) ON DELETE CASCADE,

    hook_type TEXT NOT NULL,  -- 'useState', 'useReducer', 'useContext', 'useRef', 'custom'
    state_name TEXT NOT NULL,
    setter_name TEXT,
    initial_value TEXT,
    type_annotation TEXT,

    -- Shape tracking (critical for impact analysis)
    state_shape JSONB,  -- { "user": { "role": "string", "permissions": "string[]" } }

    -- Flow tracking
    flows_to JSONB DEFAULT '[]',  -- [{ component: "...", prop: "...", file: "..." }]
    access_patterns JSONB DEFAULT '[]',  -- ["user.role", "user.permissions[0]"]

    line_number INTEGER,

    -- Confidence
    extraction_confidence FLOAT DEFAULT 1.0,
    validation_confidence FLOAT,

    UNIQUE(file_id, state_name)
);

-- Enhanced effects with triggers and side effects
CREATE TABLE IF NOT EXISTS effects_v4 (
    id SERIAL PRIMARY KEY,
    file_id INTEGER REFERENCES files(id) ON DELETE CASCADE,
    component_id INTEGER REFERENCES components(id) ON DELETE CASCADE,

    effect_type TEXT NOT NULL,  -- 'useEffect', 'useLayoutEffect', 'useMemo', 'useCallback'
    dependencies JSONB,
    has_empty_deps BOOLEAN DEFAULT FALSE,
    has_no_deps BOOLEAN DEFAULT FALSE,
    has_cleanup BOOLEAN DEFAULT FALSE,

    -- What's read/written
    reads_state JSONB DEFAULT '[]',
    writes_state JSONB DEFAULT '[]',

    -- Triggers and effects
    triggers JSONB DEFAULT '[]',  -- What causes this effect to run
    side_effects JSONB DEFAULT '[]',  -- What this effect does: "api_call", "state_update", "subscription"

    -- Issues detected by qwen
    potential_issues JSONB DEFAULT '[]',

    start_line INTEGER,
    end_line INTEGER,

    -- Confidence
    extraction_confidence FLOAT DEFAULT 1.0,
    validation_confidence FLOAT
);

-- =============================================================================
-- GRAPH TABLES (V4 Enhanced)
-- =============================================================================

-- Enhanced render edges with resolution tracking
CREATE TABLE IF NOT EXISTS render_edges_v4 (
    id SERIAL PRIMARY KEY,
    parent_file_id INTEGER REFERENCES files(id) ON DELETE CASCADE,
    parent_component_id INTEGER REFERENCES components(id) ON DELETE CASCADE,

    child_component_name TEXT NOT NULL,  -- As written in code
    child_component_id INTEGER REFERENCES components(id) ON DELETE SET NULL,
    child_file_id INTEGER REFERENCES files(id) ON DELETE SET NULL,

    -- Props analysis
    props_passed JSONB DEFAULT '{}',  -- { propName: "expression" }
    state_props_mapping JSONB DEFAULT '{}',  -- { propName: "stateName" }

    is_conditional BOOLEAN DEFAULT FALSE,
    condition_expression TEXT,
    line_number INTEGER,

    -- Resolution status
    resolved BOOLEAN DEFAULT FALSE,
    is_external BOOLEAN DEFAULT FALSE,  -- React, third-party components
    resolution_notes TEXT,

    -- Confidence
    extraction_confidence FLOAT DEFAULT 1.0,
    resolution_confidence FLOAT
);

-- State flow chains for tracking state propagation
CREATE TABLE IF NOT EXISTS state_flow_chains (
    id SERIAL PRIMARY KEY,
    chain_id UUID NOT NULL,

    -- Origin
    origin_file_id INTEGER REFERENCES files(id),
    origin_component_id INTEGER REFERENCES components(id),
    origin_state_name TEXT,
    state_shape JSONB,

    -- This step
    step_order INTEGER,
    component_file_id INTEGER REFERENCES files(id),
    component_id INTEGER REFERENCES components(id),
    component_name TEXT,

    -- How state is received/used
    received_as TEXT,  -- Prop name
    access_pattern TEXT,  -- e.g., "user.role"
    transforms_state BOOLEAN DEFAULT FALSE,
    transformation_description TEXT,

    -- Next step
    passes_to JSONB DEFAULT '[]',  -- [{ component, prop, file }]

    -- Confidence
    confidence FLOAT DEFAULT 1.0
);

-- Call graph for function invocations
CREATE TABLE IF NOT EXISTS call_graph (
    id SERIAL PRIMARY KEY,
    caller_file_id INTEGER REFERENCES files(id) ON DELETE CASCADE,
    caller_entity_type TEXT,  -- 'component', 'function', 'hook'
    caller_entity_id INTEGER,
    caller_entity_name TEXT,

    callee_name TEXT NOT NULL,
    callee_file_id INTEGER REFERENCES files(id) ON DELETE SET NULL,
    callee_entity_id INTEGER,

    is_hook BOOLEAN DEFAULT FALSE,
    is_async BOOLEAN DEFAULT FALSE,
    arguments JSONB DEFAULT '[]',
    line_number INTEGER,

    -- Resolution
    resolved BOOLEAN DEFAULT FALSE,
    is_external BOOLEAN DEFAULT FALSE,

    -- Confidence
    extraction_confidence FLOAT DEFAULT 1.0
);

-- =============================================================================
-- INDEXES
-- =============================================================================

-- Validation indexes
CREATE INDEX IF NOT EXISTS idx_extraction_results_valid ON extraction_results(is_valid);
CREATE INDEX IF NOT EXISTS idx_extraction_results_review ON extraction_results(needs_review);
CREATE INDEX IF NOT EXISTS idx_extraction_results_method ON extraction_results(validation_method);
CREATE INDEX IF NOT EXISTS idx_extraction_results_confidence ON extraction_results(validation_confidence);

CREATE INDEX IF NOT EXISTS idx_validation_log_file ON validation_log(file_id);
CREATE INDEX IF NOT EXISTS idx_validation_log_type ON validation_log(validation_type);
CREATE INDEX IF NOT EXISTS idx_validation_log_result ON validation_log(result);
CREATE INDEX IF NOT EXISTS idx_validation_log_created ON validation_log(created_at);

-- Golden dataset indexes
CREATE INDEX IF NOT EXISTS idx_golden_dataset_file ON golden_dataset(file_path);
CREATE INDEX IF NOT EXISTS idx_golden_dataset_approved ON golden_dataset(human_approved);
CREATE INDEX IF NOT EXISTS idx_golden_benchmark_passed ON golden_benchmark_runs(passed);

-- Semantic tables indexes
CREATE INDEX IF NOT EXISTS idx_file_semantic_file ON file_semantic(file_id);
CREATE INDEX IF NOT EXISTS idx_file_semantic_confidence ON file_semantic(validation_confidence);

CREATE INDEX IF NOT EXISTS idx_chunks_file ON chunks(file_id);
CREATE INDEX IF NOT EXISTS idx_chunks_type ON chunks(chunk_type);
CREATE INDEX IF NOT EXISTS idx_chunks_name ON chunks(name);
CREATE INDEX IF NOT EXISTS idx_chunks_embedding ON chunks USING hnsw (embedding vector_cosine_ops) WHERE embedding IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_state_v4_file ON state_usage_v4(file_id);
CREATE INDEX IF NOT EXISTS idx_state_v4_component ON state_usage_v4(component_id);
CREATE INDEX IF NOT EXISTS idx_state_v4_name ON state_usage_v4(state_name);
CREATE INDEX IF NOT EXISTS idx_state_v4_shape ON state_usage_v4 USING GIN(state_shape);
CREATE INDEX IF NOT EXISTS idx_state_v4_access ON state_usage_v4 USING GIN(access_patterns);

CREATE INDEX IF NOT EXISTS idx_effects_v4_file ON effects_v4(file_id);
CREATE INDEX IF NOT EXISTS idx_effects_v4_component ON effects_v4(component_id);
CREATE INDEX IF NOT EXISTS idx_effects_v4_issues ON effects_v4 USING GIN(potential_issues);
CREATE INDEX IF NOT EXISTS idx_effects_v4_triggers ON effects_v4 USING GIN(triggers);

-- Graph indexes
CREATE INDEX IF NOT EXISTS idx_render_v4_parent_file ON render_edges_v4(parent_file_id);
CREATE INDEX IF NOT EXISTS idx_render_v4_parent_comp ON render_edges_v4(parent_component_id);
CREATE INDEX IF NOT EXISTS idx_render_v4_child_comp ON render_edges_v4(child_component_id);
CREATE INDEX IF NOT EXISTS idx_render_v4_child_name ON render_edges_v4(child_component_name);
CREATE INDEX IF NOT EXISTS idx_render_v4_resolved ON render_edges_v4(resolved);

CREATE INDEX IF NOT EXISTS idx_state_flow_chain ON state_flow_chains(chain_id);
CREATE INDEX IF NOT EXISTS idx_state_flow_origin ON state_flow_chains(origin_file_id, origin_state_name);
CREATE INDEX IF NOT EXISTS idx_state_flow_component ON state_flow_chains(component_file_id);
CREATE INDEX IF NOT EXISTS idx_state_flow_access ON state_flow_chains(access_pattern);

CREATE INDEX IF NOT EXISTS idx_call_graph_caller ON call_graph(caller_file_id);
CREATE INDEX IF NOT EXISTS idx_call_graph_callee ON call_graph(callee_name);
CREATE INDEX IF NOT EXISTS idx_call_graph_resolved ON call_graph(resolved);

-- =============================================================================
-- FUNCTIONS
-- =============================================================================

-- Function to get validation statistics
CREATE OR REPLACE FUNCTION get_validation_stats()
RETURNS TABLE (
    total_files BIGINT,
    validated_files BIGINT,
    automated_passed BIGINT,
    automated_with_warnings BIGINT,
    claude_approved BIGINT,
    claude_corrected BIGINT,
    needs_review BIGINT,
    avg_confidence FLOAT
) AS $$
BEGIN
    RETURN QUERY
    SELECT
        (SELECT COUNT(*) FROM files)::BIGINT,
        (SELECT COUNT(*) FROM extraction_results)::BIGINT,
        (SELECT COUNT(*) FROM extraction_results WHERE validation_method = 'automated')::BIGINT,
        (SELECT COUNT(*) FROM extraction_results WHERE validation_method = 'automated-with-warnings')::BIGINT,
        (SELECT COUNT(*) FROM extraction_results WHERE validation_method = 'claude-approved')::BIGINT,
        (SELECT COUNT(*) FROM extraction_results WHERE validation_method = 'claude-corrected')::BIGINT,
        (SELECT COUNT(*) FROM extraction_results WHERE needs_review = TRUE)::BIGINT,
        (SELECT AVG(validation_confidence) FROM extraction_results)::FLOAT;
END;
$$ LANGUAGE plpgsql;

-- Function to get files needing review
CREATE OR REPLACE FUNCTION get_files_needing_review(
    limit_count INTEGER DEFAULT 50
)
RETURNS TABLE (
    file_id INTEGER,
    file_path TEXT,
    validation_method TEXT,
    confidence FLOAT,
    issues JSONB
) AS $$
BEGIN
    RETURN QUERY
    SELECT
        er.file_id,
        f.relative_path,
        er.validation_method,
        er.validation_confidence,
        er.automated_check_results
    FROM extraction_results er
    JOIN files f ON er.file_id = f.id
    WHERE er.needs_review = TRUE
    ORDER BY er.validation_confidence ASC
    LIMIT limit_count;
END;
$$ LANGUAGE plpgsql;

-- Update schema version
INSERT INTO index_metadata (key, value)
VALUES ('schema_version', '4.0')
ON CONFLICT (key) DO UPDATE SET value = '4.0', updated_at = NOW();
