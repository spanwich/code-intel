-- =============================================================================
-- V4 Relationship Building Migration
-- =============================================================================
-- This migration adds functions for cross-file relationship resolution.
-- Depends on: v4-validation.sql (which creates the relationship tables)
-- =============================================================================

-- =============================================================================
-- COMPONENT RESOLUTION FUNCTIONS
-- =============================================================================

-- Find components by name with ambiguity detection
CREATE OR REPLACE FUNCTION find_component_by_name(
    p_component_name TEXT
) RETURNS TABLE (
    component_id INTEGER,
    file_id INTEGER,
    file_path TEXT,
    is_ambiguous BOOLEAN,
    match_count INTEGER
) AS $$
DECLARE
    v_count INTEGER;
BEGIN
    SELECT COUNT(*) INTO v_count
    FROM components c
    WHERE c.name = p_component_name;

    RETURN QUERY
    SELECT
        c.id as component_id,
        c.file_id,
        f.relative_path as file_path,
        (v_count > 1) as is_ambiguous,
        v_count as match_count
    FROM components c
    JOIN files f ON c.file_id = f.id
    WHERE c.name = p_component_name;
END;
$$ LANGUAGE plpgsql;

-- Resolve component using import path from a specific file
CREATE OR REPLACE FUNCTION resolve_component_by_import(
    p_from_file_id INTEGER,
    p_component_name TEXT
) RETURNS TABLE (
    component_id INTEGER,
    file_id INTEGER,
    file_path TEXT,
    resolution_method TEXT,
    confidence FLOAT
) AS $$
BEGIN
    -- First, try direct import resolution
    RETURN QUERY
    SELECT
        c.id as component_id,
        c.file_id,
        f.relative_path as file_path,
        'import_path' as resolution_method,
        0.95::FLOAT as confidence
    FROM imports i
    JOIN files target_f ON (
        -- Handle relative imports
        i.resolved_path = target_f.relative_path
        OR i.resolved_path = target_f.path
        OR target_f.relative_path LIKE '%' || i.target_path || '%'
    )
    JOIN components c ON c.file_id = target_f.id AND c.name = p_component_name
    JOIN files f ON c.file_id = f.id
    WHERE i.file_id = p_from_file_id
      AND p_component_name = ANY(i.imported_names);

    -- If no direct import found, return empty (don't guess)
END;
$$ LANGUAGE plpgsql;

-- Find all components that might match (for ambiguity report)
CREATE OR REPLACE FUNCTION list_component_matches(
    p_component_name TEXT,
    p_from_file_id INTEGER DEFAULT NULL
) RETURNS TABLE (
    component_id INTEGER,
    file_id INTEGER,
    file_path TEXT,
    is_imported BOOLEAN,
    import_path TEXT
) AS $$
BEGIN
    RETURN QUERY
    SELECT
        c.id as component_id,
        c.file_id,
        f.relative_path as file_path,
        EXISTS (
            SELECT 1 FROM imports i
            WHERE i.file_id = p_from_file_id
              AND p_component_name = ANY(i.imported_names)
              AND (i.resolved_path = f.relative_path OR f.relative_path LIKE '%' || i.target_path || '%')
        ) as is_imported,
        (
            SELECT i.target_path FROM imports i
            WHERE i.file_id = p_from_file_id
              AND p_component_name = ANY(i.imported_names)
            LIMIT 1
        ) as import_path
    FROM components c
    JOIN files f ON c.file_id = f.id
    WHERE c.name = p_component_name;
END;
$$ LANGUAGE plpgsql;

-- =============================================================================
-- RENDER EDGE RESOLUTION FUNCTIONS
-- =============================================================================

-- Resolve all unresolved render edges
CREATE OR REPLACE FUNCTION resolve_render_edges()
RETURNS TABLE (
    resolved_count INTEGER,
    ambiguous_count INTEGER,
    external_count INTEGER,
    unresolved_count INTEGER
) AS $$
DECLARE
    v_resolved INTEGER := 0;
    v_ambiguous INTEGER := 0;
    v_external INTEGER := 0;
    v_unresolved INTEGER := 0;
    v_render RECORD;
    v_match RECORD;
    v_match_count INTEGER;
BEGIN
    FOR v_render IN
        SELECT r.id, r.parent_file_id, r.child_component_name
        FROM render_edges_v4 r
        WHERE r.resolved = FALSE AND r.is_external = FALSE
    LOOP
        -- Count matches for this component name
        SELECT COUNT(*) INTO v_match_count
        FROM components c
        WHERE c.name = v_render.child_component_name;

        IF v_match_count = 0 THEN
            -- No match - mark as external
            UPDATE render_edges_v4
            SET is_external = true,
                resolved = true,
                resolution_confidence = 1.0,
                resolution_notes = 'No internal component found with this name'
            WHERE id = v_render.id;
            v_external := v_external + 1;

        ELSIF v_match_count = 1 THEN
            -- Unique match - resolve directly
            SELECT c.id, c.file_id INTO v_match
            FROM components c
            WHERE c.name = v_render.child_component_name
            LIMIT 1;

            UPDATE render_edges_v4
            SET child_component_id = v_match.id,
                child_file_id = v_match.file_id,
                resolved = true,
                resolution_confidence = 0.95,
                resolution_notes = 'Unique component match'
            WHERE id = v_render.id;
            v_resolved := v_resolved + 1;

        ELSE
            -- Multiple matches - try import resolution
            SELECT * INTO v_match
            FROM resolve_component_by_import(v_render.parent_file_id, v_render.child_component_name)
            LIMIT 1;

            IF v_match.component_id IS NOT NULL THEN
                UPDATE render_edges_v4
                SET child_component_id = v_match.component_id,
                    child_file_id = v_match.file_id,
                    resolved = true,
                    resolution_confidence = v_match.confidence,
                    resolution_notes = 'Resolved via import path'
                WHERE id = v_render.id;
                v_resolved := v_resolved + 1;
            ELSE
                -- Can't resolve - mark as ambiguous
                UPDATE render_edges_v4
                SET resolved = false,
                    resolution_confidence = 0.3,
                    resolution_notes = format('Ambiguous: %s components found with this name', v_match_count)
                WHERE id = v_render.id;
                v_ambiguous := v_ambiguous + 1;
            END IF;
        END IF;
    END LOOP;

    -- Count remaining unresolved
    SELECT COUNT(*) INTO v_unresolved
    FROM render_edges_v4
    WHERE resolved = FALSE AND is_external = FALSE;

    RETURN QUERY SELECT v_resolved, v_ambiguous, v_external, v_unresolved;
END;
$$ LANGUAGE plpgsql;

-- Get unresolved render edges with context
CREATE OR REPLACE FUNCTION get_unresolved_render_edges()
RETURNS TABLE (
    edge_id INTEGER,
    parent_file TEXT,
    parent_component TEXT,
    child_name TEXT,
    possible_matches INTEGER,
    resolution_notes TEXT,
    confidence FLOAT
) AS $$
BEGIN
    RETURN QUERY
    SELECT
        r.id as edge_id,
        f.relative_path as parent_file,
        pc.name as parent_component,
        r.child_component_name as child_name,
        (SELECT COUNT(*)::INTEGER FROM components c WHERE c.name = r.child_component_name) as possible_matches,
        r.resolution_notes,
        r.resolution_confidence as confidence
    FROM render_edges_v4 r
    JOIN files f ON r.parent_file_id = f.id
    LEFT JOIN components pc ON r.parent_component_id = pc.id
    WHERE r.resolved = FALSE AND r.is_external = FALSE
    ORDER BY r.resolution_confidence NULLS FIRST;
END;
$$ LANGUAGE plpgsql;

-- =============================================================================
-- STATE FLOW CHAIN FUNCTIONS
-- =============================================================================

-- Build state flow chains from state_usage_v4 data
CREATE OR REPLACE FUNCTION build_state_flow_chains()
RETURNS TABLE (
    chains_created INTEGER,
    steps_created INTEGER,
    unresolved_flows INTEGER
) AS $$
DECLARE
    v_chains_created INTEGER := 0;
    v_steps_created INTEGER := 0;
    v_unresolved INTEGER := 0;
    v_state RECORD;
    v_chain_id UUID;
    v_step_order INTEGER;
    v_flow RECORD;
    v_target_component RECORD;
BEGIN
    -- Clear existing chains (will rebuild)
    DELETE FROM state_flow_chains;

    -- Process each state usage that flows to other components
    FOR v_state IN
        SELECT
            s.id,
            s.file_id,
            s.component_id,
            s.state_name,
            s.state_shape,
            s.flows_to,
            s.access_patterns,
            s.extraction_confidence,
            f.relative_path as file_path,
            c.name as component_name
        FROM state_usage_v4 s
        JOIN files f ON s.file_id = f.id
        LEFT JOIN components c ON s.component_id = c.id
        WHERE jsonb_array_length(s.flows_to) > 0
    LOOP
        -- Create a new chain for this state origin
        v_chain_id := gen_random_uuid();
        v_step_order := 0;
        v_chains_created := v_chains_created + 1;

        -- Insert origin step
        INSERT INTO state_flow_chains (
            chain_id, origin_file_id, origin_component_id, origin_state_name,
            state_shape, step_order, component_file_id, component_id, component_name,
            received_as, access_pattern, confidence
        ) VALUES (
            v_chain_id, v_state.file_id, v_state.component_id, v_state.state_name,
            v_state.state_shape, v_step_order, v_state.file_id, v_state.component_id,
            v_state.component_name, NULL, NULL, v_state.extraction_confidence
        );
        v_steps_created := v_steps_created + 1;

        -- Process each flow target
        FOR v_flow IN SELECT * FROM jsonb_array_elements(v_state.flows_to) AS flow
        LOOP
            v_step_order := v_step_order + 1;

            -- Try to resolve the target component
            SELECT c.id, c.file_id, c.name INTO v_target_component
            FROM components c
            WHERE c.name = v_flow->>'component'
            LIMIT 1;  -- Take first match for now

            IF v_target_component.id IS NOT NULL THEN
                -- Resolved - create chain step
                INSERT INTO state_flow_chains (
                    chain_id, origin_file_id, origin_component_id, origin_state_name,
                    state_shape, step_order, component_file_id, component_id, component_name,
                    received_as, access_pattern, passes_to, confidence
                ) VALUES (
                    v_chain_id, v_state.file_id, v_state.component_id, v_state.state_name,
                    v_state.state_shape, v_step_order, v_target_component.file_id,
                    v_target_component.id, v_target_component.name,
                    v_flow->>'prop',
                    COALESCE((v_state.access_patterns->0)::TEXT, v_state.state_name),
                    '[]'::JSONB,
                    v_state.extraction_confidence * 0.9  -- Slight confidence degradation
                );
                v_steps_created := v_steps_created + 1;
            ELSE
                -- Could not resolve - mark as unresolved
                INSERT INTO state_flow_chains (
                    chain_id, origin_file_id, origin_component_id, origin_state_name,
                    state_shape, step_order, component_file_id, component_id, component_name,
                    received_as, access_pattern, passes_to, confidence
                ) VALUES (
                    v_chain_id, v_state.file_id, v_state.component_id, v_state.state_name,
                    v_state.state_shape, v_step_order, NULL, NULL, v_flow->>'component',
                    v_flow->>'prop', NULL, '[]'::JSONB, 0.3  -- Low confidence for unresolved
                );
                v_steps_created := v_steps_created + 1;
                v_unresolved := v_unresolved + 1;
            END IF;
        END LOOP;
    END LOOP;

    RETURN QUERY SELECT v_chains_created, v_steps_created, v_unresolved;
END;
$$ LANGUAGE plpgsql;

-- Get state flow chain for a specific state
CREATE OR REPLACE FUNCTION get_state_flow_chain(
    p_file_path TEXT,
    p_state_name TEXT
) RETURNS TABLE (
    chain_id UUID,
    step_order INTEGER,
    component_name TEXT,
    component_file TEXT,
    received_as TEXT,
    access_pattern TEXT,
    is_resolved BOOLEAN,
    confidence FLOAT
) AS $$
BEGIN
    RETURN QUERY
    SELECT
        sfc.chain_id,
        sfc.step_order,
        sfc.component_name,
        f.relative_path as component_file,
        sfc.received_as,
        sfc.access_pattern,
        (sfc.component_id IS NOT NULL) as is_resolved,
        sfc.confidence
    FROM state_flow_chains sfc
    LEFT JOIN files f ON sfc.component_file_id = f.id
    WHERE sfc.origin_state_name = p_state_name
      AND sfc.origin_file_id = (SELECT id FROM files WHERE relative_path = p_file_path LIMIT 1)
    ORDER BY sfc.chain_id, sfc.step_order;
END;
$$ LANGUAGE plpgsql;

-- Find all consumers of a state by access pattern
CREATE OR REPLACE FUNCTION find_state_consumers_by_pattern(
    p_access_pattern TEXT
) RETURNS TABLE (
    chain_id UUID,
    origin_state TEXT,
    origin_file TEXT,
    consumer_component TEXT,
    consumer_file TEXT,
    access_pattern TEXT,
    confidence FLOAT
) AS $$
BEGIN
    RETURN QUERY
    SELECT
        sfc.chain_id,
        sfc.origin_state_name as origin_state,
        of.relative_path as origin_file,
        sfc.component_name as consumer_component,
        cf.relative_path as consumer_file,
        sfc.access_pattern,
        sfc.confidence
    FROM state_flow_chains sfc
    JOIN files of ON sfc.origin_file_id = of.id
    LEFT JOIN files cf ON sfc.component_file_id = cf.id
    WHERE sfc.access_pattern LIKE p_access_pattern || '%'
       OR sfc.access_pattern = p_access_pattern
    ORDER BY sfc.confidence DESC;
END;
$$ LANGUAGE plpgsql;

-- =============================================================================
-- CALL GRAPH RESOLUTION FUNCTIONS
-- =============================================================================

-- Resolve call graph entries
CREATE OR REPLACE FUNCTION resolve_call_graph()
RETURNS TABLE (
    resolved_count INTEGER,
    external_count INTEGER,
    unresolved_count INTEGER
) AS $$
DECLARE
    v_resolved INTEGER := 0;
    v_external INTEGER := 0;
    v_unresolved INTEGER := 0;
    v_call RECORD;
    v_match RECORD;
BEGIN
    FOR v_call IN
        SELECT cg.id, cg.caller_file_id, cg.callee_name, cg.is_hook
        FROM call_graph cg
        WHERE cg.resolved = FALSE
    LOOP
        -- Try to find the callee function or hook
        SELECT f.id as file_id,
               COALESCE(fn.id, c.id) as entity_id,
               CASE WHEN fn.id IS NOT NULL THEN 'function' ELSE 'component' END as entity_type
        INTO v_match
        FROM functions fn
        FULL OUTER JOIN components c ON c.name = v_call.callee_name
        JOIN files f ON f.id = COALESCE(fn.file_id, c.file_id)
        WHERE fn.name = v_call.callee_name OR c.name = v_call.callee_name
        LIMIT 1;

        IF v_match.file_id IS NOT NULL THEN
            UPDATE call_graph
            SET callee_file_id = v_match.file_id,
                callee_entity_id = v_match.entity_id,
                resolved = true
            WHERE id = v_call.id;
            v_resolved := v_resolved + 1;
        ELSE
            -- Check if it's a known external (React hooks, etc.)
            IF v_call.callee_name LIKE 'use%' OR
               v_call.callee_name IN ('useState', 'useEffect', 'useContext', 'useRef',
                                       'useMemo', 'useCallback', 'useReducer', 'useLayoutEffect',
                                       'React.useState', 'React.useEffect') THEN
                UPDATE call_graph
                SET is_external = true, resolved = true
                WHERE id = v_call.id;
                v_external := v_external + 1;
            ELSE
                v_unresolved := v_unresolved + 1;
            END IF;
        END IF;
    END LOOP;

    RETURN QUERY SELECT v_resolved, v_external, v_unresolved;
END;
$$ LANGUAGE plpgsql;

-- =============================================================================
-- COMPLETENESS METRICS
-- =============================================================================

-- Get relationship completeness metrics
CREATE OR REPLACE FUNCTION get_relationship_metrics()
RETURNS TABLE (
    metric_name TEXT,
    total_count BIGINT,
    resolved_count BIGINT,
    unresolved_count BIGINT,
    external_count BIGINT,
    resolution_rate FLOAT,
    avg_confidence FLOAT
) AS $$
BEGIN
    -- Render edges metrics
    RETURN QUERY
    SELECT
        'render_edges'::TEXT as metric_name,
        COUNT(*)::BIGINT as total_count,
        COUNT(*) FILTER (WHERE resolved AND NOT is_external)::BIGINT as resolved_count,
        COUNT(*) FILTER (WHERE NOT resolved AND NOT is_external)::BIGINT as unresolved_count,
        COUNT(*) FILTER (WHERE is_external)::BIGINT as external_count,
        (COUNT(*) FILTER (WHERE resolved)::FLOAT / NULLIF(COUNT(*), 0))::FLOAT as resolution_rate,
        AVG(resolution_confidence)::FLOAT as avg_confidence
    FROM render_edges_v4;

    -- Call graph metrics
    RETURN QUERY
    SELECT
        'call_graph'::TEXT as metric_name,
        COUNT(*)::BIGINT as total_count,
        COUNT(*) FILTER (WHERE resolved AND NOT is_external)::BIGINT as resolved_count,
        COUNT(*) FILTER (WHERE NOT resolved)::BIGINT as unresolved_count,
        COUNT(*) FILTER (WHERE is_external)::BIGINT as external_count,
        (COUNT(*) FILTER (WHERE resolved)::FLOAT / NULLIF(COUNT(*), 0))::FLOAT as resolution_rate,
        AVG(extraction_confidence)::FLOAT as avg_confidence
    FROM call_graph;

    -- State flow chain metrics
    RETURN QUERY
    SELECT
        'state_flow_chains'::TEXT as metric_name,
        COUNT(*)::BIGINT as total_count,
        COUNT(*) FILTER (WHERE component_id IS NOT NULL)::BIGINT as resolved_count,
        COUNT(*) FILTER (WHERE component_id IS NULL AND step_order > 0)::BIGINT as unresolved_count,
        0::BIGINT as external_count,
        (COUNT(*) FILTER (WHERE component_id IS NOT NULL)::FLOAT / NULLIF(COUNT(*), 0))::FLOAT as resolution_rate,
        AVG(confidence)::FLOAT as avg_confidence
    FROM state_flow_chains;
END;
$$ LANGUAGE plpgsql;

-- Get detailed unresolved relationships report
CREATE OR REPLACE FUNCTION get_unresolved_relationships_report()
RETURNS TABLE (
    relationship_type TEXT,
    source_file TEXT,
    source_entity TEXT,
    target_name TEXT,
    possible_matches INTEGER,
    notes TEXT
) AS $$
BEGIN
    -- Unresolved render edges
    RETURN QUERY
    SELECT
        'render'::TEXT as relationship_type,
        f.relative_path as source_file,
        c.name as source_entity,
        r.child_component_name as target_name,
        (SELECT COUNT(*)::INTEGER FROM components comp WHERE comp.name = r.child_component_name),
        r.resolution_notes as notes
    FROM render_edges_v4 r
    JOIN files f ON r.parent_file_id = f.id
    LEFT JOIN components c ON r.parent_component_id = c.id
    WHERE r.resolved = FALSE AND r.is_external = FALSE;

    -- Unresolved call graph entries
    RETURN QUERY
    SELECT
        'call'::TEXT as relationship_type,
        f.relative_path as source_file,
        cg.caller_entity_name as source_entity,
        cg.callee_name as target_name,
        (SELECT COUNT(*)::INTEGER FROM functions fn WHERE fn.name = cg.callee_name),
        NULL::TEXT as notes
    FROM call_graph cg
    JOIN files f ON cg.caller_file_id = f.id
    WHERE cg.resolved = FALSE AND cg.is_external = FALSE;

    -- Unresolved state flow steps
    RETURN QUERY
    SELECT
        'state_flow'::TEXT as relationship_type,
        of.relative_path as source_file,
        sfc.origin_state_name as source_entity,
        sfc.component_name as target_name,
        (SELECT COUNT(*)::INTEGER FROM components comp WHERE comp.name = sfc.component_name),
        format('Step %s in chain', sfc.step_order)::TEXT as notes
    FROM state_flow_chains sfc
    JOIN files of ON sfc.origin_file_id = of.id
    WHERE sfc.component_id IS NULL AND sfc.step_order > 0;
END;
$$ LANGUAGE plpgsql;

-- =============================================================================
-- ACCESS PATTERN ANALYSIS
-- =============================================================================

-- Extract unique access patterns from state usage
CREATE OR REPLACE FUNCTION get_all_access_patterns()
RETURNS TABLE (
    pattern TEXT,
    usage_count BIGINT,
    files_count BIGINT,
    example_state TEXT,
    example_file TEXT
) AS $$
BEGIN
    RETURN QUERY
    WITH patterns AS (
        SELECT
            jsonb_array_elements_text(s.access_patterns) as pattern,
            s.state_name,
            f.relative_path as file_path
        FROM state_usage_v4 s
        JOIN files f ON s.file_id = f.id
    )
    SELECT
        p.pattern,
        COUNT(*) as usage_count,
        COUNT(DISTINCT p.file_path) as files_count,
        MIN(p.state_name) as example_state,
        MIN(p.file_path) as example_file
    FROM patterns p
    GROUP BY p.pattern
    ORDER BY usage_count DESC;
END;
$$ LANGUAGE plpgsql;

-- Find all usages of a specific access pattern
CREATE OR REPLACE FUNCTION find_access_pattern_usages(
    p_pattern TEXT
) RETURNS TABLE (
    file_path TEXT,
    component_name TEXT,
    state_name TEXT,
    hook_type TEXT,
    line_number INTEGER,
    confidence FLOAT
) AS $$
BEGIN
    RETURN QUERY
    SELECT
        f.relative_path as file_path,
        c.name as component_name,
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
       )
    ORDER BY s.extraction_confidence DESC;
END;
$$ LANGUAGE plpgsql;

-- =============================================================================
-- INDEXES FOR RELATIONSHIP QUERIES
-- =============================================================================

CREATE INDEX IF NOT EXISTS idx_render_v4_child_name ON render_edges_v4(child_component_name);
CREATE INDEX IF NOT EXISTS idx_render_v4_parent_child ON render_edges_v4(parent_file_id, child_component_name);

CREATE INDEX IF NOT EXISTS idx_state_flow_component ON state_flow_chains(component_name);
CREATE INDEX IF NOT EXISTS idx_state_flow_resolved ON state_flow_chains(component_id) WHERE component_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_call_graph_callee_resolved ON call_graph(callee_name, resolved);

-- Partial index for unresolved items (efficient for completeness queries)
CREATE INDEX IF NOT EXISTS idx_render_unresolved ON render_edges_v4(id)
    WHERE resolved = FALSE AND is_external = FALSE;
CREATE INDEX IF NOT EXISTS idx_call_unresolved ON call_graph(id)
    WHERE resolved = FALSE AND is_external = FALSE;
