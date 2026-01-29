-- =============================================================================
-- V4 Semantic Extraction Migration
-- =============================================================================
-- This migration adds functions and views for the semantic extraction system.
-- Depends on: v4-validation.sql (which creates the core tables)
-- =============================================================================

-- =============================================================================
-- HELPER FUNCTIONS FOR SEMANTIC DATA STORAGE
-- =============================================================================

-- Upsert file semantic data
CREATE OR REPLACE FUNCTION upsert_file_semantic(
    p_file_id INTEGER,
    p_summary TEXT,
    p_primary_purpose TEXT,
    p_complexity_score FLOAT,
    p_extraction_confidence FLOAT,
    p_uncertainties JSONB,
    p_qwen_model TEXT,
    p_prompt_version TEXT
) RETURNS INTEGER AS $$
DECLARE
    v_id INTEGER;
BEGIN
    INSERT INTO file_semantic (
        file_id, summary, primary_purpose, complexity_score,
        extraction_confidence, uncertainties, qwen_model, prompt_version
    ) VALUES (
        p_file_id, p_summary, p_primary_purpose, p_complexity_score,
        p_extraction_confidence, p_uncertainties, p_qwen_model, p_prompt_version
    )
    ON CONFLICT (file_id) DO UPDATE SET
        summary = EXCLUDED.summary,
        primary_purpose = EXCLUDED.primary_purpose,
        complexity_score = EXCLUDED.complexity_score,
        extraction_confidence = EXCLUDED.extraction_confidence,
        uncertainties = EXCLUDED.uncertainties,
        qwen_model = EXCLUDED.qwen_model,
        prompt_version = EXCLUDED.prompt_version,
        extracted_at = NOW()
    RETURNING id INTO v_id;

    RETURN v_id;
END;
$$ LANGUAGE plpgsql;

-- Upsert a chunk (with optional embedding)
CREATE OR REPLACE FUNCTION upsert_chunk(
    p_file_id INTEGER,
    p_chunk_index INTEGER,
    p_chunk_type TEXT,
    p_name TEXT,
    p_start_line INTEGER,
    p_end_line INTEGER,
    p_content TEXT,
    p_summary TEXT,
    p_dependencies JSONB,
    p_extraction_confidence FLOAT,
    p_embedding vector(768) DEFAULT NULL
) RETURNS INTEGER AS $$
DECLARE
    v_id INTEGER;
BEGIN
    INSERT INTO chunks (
        file_id, chunk_index, chunk_type, name, start_line, end_line,
        content, summary, dependencies, extraction_confidence, embedding
    ) VALUES (
        p_file_id, p_chunk_index, p_chunk_type, p_name, p_start_line, p_end_line,
        p_content, p_summary, p_dependencies, p_extraction_confidence, p_embedding
    )
    ON CONFLICT (file_id, chunk_index) DO UPDATE SET
        chunk_type = EXCLUDED.chunk_type,
        name = EXCLUDED.name,
        start_line = EXCLUDED.start_line,
        end_line = EXCLUDED.end_line,
        content = EXCLUDED.content,
        summary = EXCLUDED.summary,
        dependencies = EXCLUDED.dependencies,
        extraction_confidence = EXCLUDED.extraction_confidence,
        embedding = COALESCE(EXCLUDED.embedding, chunks.embedding)
    RETURNING id INTO v_id;

    RETURN v_id;
END;
$$ LANGUAGE plpgsql;

-- Update chunk embedding separately (for async embedding generation)
CREATE OR REPLACE FUNCTION update_chunk_embedding(
    p_chunk_id INTEGER,
    p_embedding vector(768)
) RETURNS BOOLEAN AS $$
BEGIN
    UPDATE chunks SET embedding = p_embedding WHERE id = p_chunk_id;
    RETURN FOUND;
END;
$$ LANGUAGE plpgsql;

-- Batch update chunk embeddings
CREATE OR REPLACE FUNCTION batch_update_chunk_embeddings(
    p_chunk_ids INTEGER[],
    p_embeddings vector(768)[]
) RETURNS INTEGER AS $$
DECLARE
    v_count INTEGER := 0;
    i INTEGER;
BEGIN
    FOR i IN 1..array_length(p_chunk_ids, 1) LOOP
        UPDATE chunks SET embedding = p_embeddings[i] WHERE id = p_chunk_ids[i];
        IF FOUND THEN
            v_count := v_count + 1;
        END IF;
    END LOOP;
    RETURN v_count;
END;
$$ LANGUAGE plpgsql;

-- Delete all semantic data for a file (before re-extraction)
CREATE OR REPLACE FUNCTION clear_file_semantic_data(p_file_id INTEGER) RETURNS VOID AS $$
BEGIN
    DELETE FROM file_semantic WHERE file_id = p_file_id;
    DELETE FROM chunks WHERE file_id = p_file_id;
    DELETE FROM state_usage_v4 WHERE file_id = p_file_id;
    DELETE FROM effects_v4 WHERE file_id = p_file_id;
    DELETE FROM render_edges_v4 WHERE parent_file_id = p_file_id;
    DELETE FROM call_graph WHERE caller_file_id = p_file_id;
END;
$$ LANGUAGE plpgsql;

-- =============================================================================
-- SEMANTIC SEARCH FUNCTIONS
-- =============================================================================

-- Search chunks by semantic similarity
CREATE OR REPLACE FUNCTION search_chunks_semantic(
    p_query_embedding vector(768),
    p_limit INTEGER DEFAULT 10,
    p_min_similarity FLOAT DEFAULT 0.5,
    p_chunk_types TEXT[] DEFAULT NULL,
    p_file_ids INTEGER[] DEFAULT NULL
) RETURNS TABLE (
    chunk_id INTEGER,
    file_id INTEGER,
    file_path TEXT,
    chunk_type TEXT,
    name TEXT,
    summary TEXT,
    start_line INTEGER,
    end_line INTEGER,
    similarity FLOAT,
    extraction_confidence FLOAT
) AS $$
BEGIN
    RETURN QUERY
    SELECT
        c.id as chunk_id,
        c.file_id,
        f.relative_path as file_path,
        c.chunk_type,
        c.name,
        c.summary,
        c.start_line,
        c.end_line,
        (1 - (c.embedding <=> p_query_embedding))::FLOAT as similarity,
        c.extraction_confidence
    FROM chunks c
    JOIN files f ON c.file_id = f.id
    WHERE c.embedding IS NOT NULL
      AND (p_chunk_types IS NULL OR c.chunk_type = ANY(p_chunk_types))
      AND (p_file_ids IS NULL OR c.file_id = ANY(p_file_ids))
      AND (1 - (c.embedding <=> p_query_embedding)) >= p_min_similarity
    ORDER BY c.embedding <=> p_query_embedding
    LIMIT p_limit;
END;
$$ LANGUAGE plpgsql;

-- =============================================================================
-- STATE FLOW ANALYSIS FUNCTIONS
-- =============================================================================

-- Find all state that flows to a given component
CREATE OR REPLACE FUNCTION find_state_flowing_to_component(
    p_component_name TEXT
) RETURNS TABLE (
    state_name TEXT,
    source_file TEXT,
    source_component TEXT,
    state_shape JSONB,
    received_as TEXT,
    access_patterns JSONB,
    confidence FLOAT
) AS $$
BEGIN
    RETURN QUERY
    SELECT
        s.state_name,
        f.relative_path as source_file,
        c.name as source_component,
        s.state_shape,
        -- Find prop name from flows_to
        (SELECT ft->>'prop'
         FROM jsonb_array_elements(s.flows_to) ft
         WHERE ft->>'component' = p_component_name
         LIMIT 1) as received_as,
        s.access_patterns,
        s.extraction_confidence as confidence
    FROM state_usage_v4 s
    JOIN files f ON s.file_id = f.id
    LEFT JOIN components c ON s.component_id = c.id
    WHERE s.flows_to @> jsonb_build_array(jsonb_build_object('component', p_component_name));
END;
$$ LANGUAGE plpgsql;

-- Find all components that use a specific state access pattern
CREATE OR REPLACE FUNCTION find_components_using_access_pattern(
    p_pattern TEXT
) RETURNS TABLE (
    component_name TEXT,
    file_path TEXT,
    state_name TEXT,
    hook_type TEXT,
    line_number INTEGER,
    confidence FLOAT
) AS $$
BEGIN
    RETURN QUERY
    SELECT
        c.name as component_name,
        f.relative_path as file_path,
        s.state_name,
        s.hook_type,
        s.line_number,
        s.extraction_confidence as confidence
    FROM state_usage_v4 s
    JOIN files f ON s.file_id = f.id
    LEFT JOIN components c ON s.component_id = c.id
    WHERE s.access_patterns ? p_pattern
       OR EXISTS (
           SELECT 1 FROM jsonb_array_elements_text(s.access_patterns) ap
           WHERE ap LIKE p_pattern || '%'
       );
END;
$$ LANGUAGE plpgsql;

-- =============================================================================
-- EFFECT ANALYSIS FUNCTIONS
-- =============================================================================

-- Find effects with potential issues
CREATE OR REPLACE FUNCTION find_effects_with_issues(
    p_issue_types TEXT[] DEFAULT NULL,
    p_min_confidence FLOAT DEFAULT 0.0
) RETURNS TABLE (
    effect_id INTEGER,
    file_path TEXT,
    component_name TEXT,
    effect_type TEXT,
    dependencies JSONB,
    potential_issues JSONB,
    start_line INTEGER,
    confidence FLOAT
) AS $$
BEGIN
    RETURN QUERY
    SELECT
        e.id as effect_id,
        f.relative_path as file_path,
        c.name as component_name,
        e.effect_type,
        e.dependencies,
        e.potential_issues,
        e.start_line,
        e.extraction_confidence as confidence
    FROM effects_v4 e
    JOIN files f ON e.file_id = f.id
    LEFT JOIN components c ON e.component_id = c.id
    WHERE jsonb_array_length(e.potential_issues) > 0
      AND e.extraction_confidence >= p_min_confidence
      AND (p_issue_types IS NULL OR EXISTS (
          SELECT 1 FROM jsonb_array_elements_text(e.potential_issues) pi
          WHERE pi = ANY(p_issue_types)
      ))
    ORDER BY e.extraction_confidence DESC, jsonb_array_length(e.potential_issues) DESC;
END;
$$ LANGUAGE plpgsql;

-- =============================================================================
-- EXTRACTION STATISTICS
-- =============================================================================

-- Get semantic extraction statistics
CREATE OR REPLACE FUNCTION get_semantic_extraction_stats()
RETURNS TABLE (
    total_files BIGINT,
    files_with_semantic BIGINT,
    total_chunks BIGINT,
    chunks_with_embeddings BIGINT,
    total_state_usage BIGINT,
    total_effects BIGINT,
    total_render_edges BIGINT,
    total_call_graph_entries BIGINT,
    avg_extraction_confidence FLOAT,
    low_confidence_files BIGINT
) AS $$
BEGIN
    RETURN QUERY
    SELECT
        (SELECT COUNT(*) FROM files)::BIGINT,
        (SELECT COUNT(*) FROM file_semantic)::BIGINT,
        (SELECT COUNT(*) FROM chunks)::BIGINT,
        (SELECT COUNT(*) FROM chunks WHERE embedding IS NOT NULL)::BIGINT,
        (SELECT COUNT(*) FROM state_usage_v4)::BIGINT,
        (SELECT COUNT(*) FROM effects_v4)::BIGINT,
        (SELECT COUNT(*) FROM render_edges_v4)::BIGINT,
        (SELECT COUNT(*) FROM call_graph)::BIGINT,
        (SELECT AVG(extraction_confidence) FROM file_semantic)::FLOAT,
        (SELECT COUNT(*) FROM file_semantic WHERE extraction_confidence < 0.6)::BIGINT;
END;
$$ LANGUAGE plpgsql;

-- Get files pending semantic extraction
CREATE OR REPLACE FUNCTION get_files_pending_extraction(
    p_limit INTEGER DEFAULT 100
) RETURNS TABLE (
    file_id INTEGER,
    file_path TEXT,
    file_type TEXT,
    loc INTEGER,
    last_indexed TIMESTAMPTZ
) AS $$
BEGIN
    RETURN QUERY
    SELECT
        f.id as file_id,
        f.relative_path as file_path,
        f.file_type,
        f.loc,
        f.last_indexed
    FROM files f
    LEFT JOIN file_semantic fs ON f.id = fs.file_id
    WHERE fs.id IS NULL
      AND f.path NOT LIKE '%node_modules%'
      AND f.path NOT LIKE '%.d.ts'
    ORDER BY f.loc DESC
    LIMIT p_limit;
END;
$$ LANGUAGE plpgsql;

-- Get files with outdated extractions (file changed since extraction)
CREATE OR REPLACE FUNCTION get_files_with_outdated_extraction()
RETURNS TABLE (
    file_id INTEGER,
    file_path TEXT,
    extracted_at TIMESTAMPTZ,
    last_indexed TIMESTAMPTZ
) AS $$
BEGIN
    RETURN QUERY
    SELECT
        f.id as file_id,
        f.relative_path as file_path,
        fs.extracted_at,
        f.last_indexed
    FROM files f
    JOIN file_semantic fs ON f.id = fs.file_id
    WHERE f.last_indexed > fs.extracted_at;
END;
$$ LANGUAGE plpgsql;

-- =============================================================================
-- CHUNK CONTENT EXTRACTION VIEW
-- =============================================================================

-- View for chunks with full context
CREATE OR REPLACE VIEW chunks_with_context AS
SELECT
    c.id,
    c.file_id,
    f.relative_path as file_path,
    f.file_type,
    c.chunk_index,
    c.chunk_type,
    c.name,
    c.start_line,
    c.end_line,
    c.content,
    c.summary,
    c.dependencies,
    c.extraction_confidence,
    c.embedding IS NOT NULL as has_embedding,
    fs.summary as file_summary,
    fs.extraction_confidence as file_confidence
FROM chunks c
JOIN files f ON c.file_id = f.id
LEFT JOIN file_semantic fs ON c.file_id = fs.file_id;

-- =============================================================================
-- INDEXES FOR SEMANTIC QUERIES
-- =============================================================================

-- Additional indexes for semantic queries
CREATE INDEX IF NOT EXISTS idx_file_semantic_confidence ON file_semantic(extraction_confidence);
CREATE INDEX IF NOT EXISTS idx_file_semantic_model ON file_semantic(qwen_model, prompt_version);

CREATE INDEX IF NOT EXISTS idx_chunks_confidence ON chunks(extraction_confidence);
CREATE INDEX IF NOT EXISTS idx_chunks_lines ON chunks(file_id, start_line, end_line);

CREATE INDEX IF NOT EXISTS idx_state_v4_hook_type ON state_usage_v4(hook_type);
CREATE INDEX IF NOT EXISTS idx_state_v4_flows ON state_usage_v4 USING GIN(flows_to);

CREATE INDEX IF NOT EXISTS idx_effects_v4_type ON effects_v4(effect_type);
CREATE INDEX IF NOT EXISTS idx_effects_v4_side_effects ON effects_v4 USING GIN(side_effects);
CREATE INDEX IF NOT EXISTS idx_effects_v4_reads ON effects_v4 USING GIN(reads_state);
CREATE INDEX IF NOT EXISTS idx_effects_v4_writes ON effects_v4 USING GIN(writes_state);

CREATE INDEX IF NOT EXISTS idx_render_v4_external ON render_edges_v4(is_external);
CREATE INDEX IF NOT EXISTS idx_render_v4_conditional ON render_edges_v4(is_conditional);

CREATE INDEX IF NOT EXISTS idx_call_graph_hook ON call_graph(is_hook);
CREATE INDEX IF NOT EXISTS idx_call_graph_async ON call_graph(is_async);
