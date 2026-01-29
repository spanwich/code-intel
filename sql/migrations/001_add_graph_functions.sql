-- Migration 001: Add Graph Functions
-- Run this on existing databases to add the graph traversal functions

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

-- Update schema version
INSERT INTO index_metadata (key, value, updated_at)
VALUES ('graph_functions_version', '1.0', NOW())
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();
