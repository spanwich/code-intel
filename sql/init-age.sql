-- =============================================================================
-- Next.js Code Intelligence - Apache AGE Graph Setup
-- =============================================================================
-- This script initializes the Apache AGE graph database for code relationships.
-- 
-- NOTE: Apache AGE extension may not be included in pgvector/pgvector image.
-- If AGE is not available, graph queries will fall back to recursive CTEs
-- on the relational tables (imports, render_edges, etc.)
-- =============================================================================

-- Check if AGE extension is available and install it
DO $$
BEGIN
    -- Try to create the AGE extension
    CREATE EXTENSION IF NOT EXISTS age;
    RAISE NOTICE 'Apache AGE extension installed successfully';
EXCEPTION
    WHEN OTHERS THEN
        RAISE NOTICE 'Apache AGE extension not available: %. Graph features will use relational fallback.', SQLERRM;
END;
$$;

-- Only proceed with graph setup if AGE is available
DO $$
BEGIN
    -- Check if AGE is installed
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'age') THEN
        -- Load AGE
        LOAD 'age';
        
        -- Set search path to include ag_catalog
        SET search_path = ag_catalog, "$user", public;
        
        -- Create the graph if it doesn't exist
        IF NOT EXISTS (SELECT 1 FROM ag_catalog.ag_graph WHERE name = 'code_graph') THEN
            PERFORM create_graph('code_graph');
            RAISE NOTICE 'Created code_graph graph';
        END IF;
        
        RAISE NOTICE 'Apache AGE graph setup complete';
    ELSE
        RAISE NOTICE 'Skipping AGE graph setup - extension not available';
    END IF;
END;
$$;

-- =============================================================================
-- Graph Schema Documentation
-- =============================================================================
-- When AGE is available, the following vertex and edge labels are used:
--
-- VERTICES (Nodes)
-- ================
-- file_node:
--   - path: TEXT (unique identifier)
--   - name: TEXT (file name)
--   - file_type: TEXT
--   - is_server: BOOLEAN
--
-- component_node:
--   - name: TEXT
--   - file_path: TEXT (reference to file)
--   - is_server: BOOLEAN
--   - component_type: TEXT
--
-- function_node:
--   - name: TEXT
--   - file_path: TEXT
--   - function_type: TEXT
--   - is_async: BOOLEAN
--
-- state_node:
--   - name: TEXT
--   - component_path: TEXT
--   - state_type: TEXT
--
-- EDGES (Relationships)
-- =====================
-- imports: file_node -> file_node
--   - names: TEXT[] (imported names)
--   - is_type_only: BOOLEAN
--   - line: INTEGER
--
-- contains: file_node -> component_node | function_node
--   - line_start: INTEGER
--   - line_end: INTEGER
--
-- renders: component_node -> component_node
--   - props_passed: TEXT[]
--   - is_conditional: BOOLEAN
--
-- uses_hook: component_node -> function_node
--   - line: INTEGER
--
-- manages_state: component_node -> state_node
--   - setter_name: TEXT
--
-- reads_state: component_node -> state_node
--   - lines: INTEGER[]
--
-- writes_state: component_node -> state_node
--   - lines: INTEGER[]
--
-- passes_state: component_node -> component_node
--   - state_name: TEXT
--   - prop_name: TEXT
--
-- =============================================================================
-- Example Cypher Queries (for reference)
-- =============================================================================
--
-- Find circular imports:
-- SELECT * FROM cypher('code_graph', $$
--     MATCH path = (f:file_node)-[:imports*2..6]->(f)
--     RETURN [n IN nodes(path) | n.path] AS cycle
--     LIMIT 10
-- $$) AS (cycle agtype);
--
-- Find all components rendered by a specific component:
-- SELECT * FROM cypher('code_graph', $$
--     MATCH (parent:component_node {name: 'UserProfile'})-[:renders*1..3]->(child:component_node)
--     RETURN child.name AS component, child.file_path AS file
-- $$) AS (component agtype, file agtype);
--
-- Trace state flow:
-- SELECT * FROM cypher('code_graph', $$
--     MATCH (origin:component_node)-[:manages_state]->(s:state_node {name: 'userData'})
--     MATCH path = (origin)-[:passes_state*1..5]->(consumer:component_node)
--     RETURN origin.name AS origin,
--            [n IN nodes(path) | n.name] AS flow_path,
--            consumer.name AS consumer
-- $$) AS (origin agtype, flow_path agtype, consumer agtype);
--
-- Find shortest path between files:
-- SELECT * FROM cypher('code_graph', $$
--     MATCH (a:file_node {path: 'src/components/A.tsx'}),
--           (b:file_node {path: 'src/components/B.tsx'}),
--           path = shortestPath((a)-[:imports*..10]->(b))
--     RETURN [n IN nodes(path) | n.path] AS path
-- $$) AS (path agtype);
--
-- =============================================================================

-- =============================================================================
-- Fallback: Relational Graph Queries
-- =============================================================================
-- When AGE is not available, use these functions with recursive CTEs

-- Find import chain between two files (relational fallback)
CREATE OR REPLACE FUNCTION find_import_path(
    source_path TEXT,
    target_path TEXT,
    max_depth INTEGER DEFAULT 10
)
RETURNS TABLE (
    path TEXT[],
    depth INTEGER
) AS $$
WITH RECURSIVE import_chain AS (
    -- Base case: start from source file
    SELECT 
        f.id,
        f.path,
        ARRAY[f.path] AS path,
        1 AS depth
    FROM files f
    WHERE f.path = source_path
    
    UNION ALL
    
    -- Recursive case: follow imports
    SELECT 
        tf.id,
        tf.path,
        ic.path || tf.path,
        ic.depth + 1
    FROM import_chain ic
    JOIN imports i ON i.source_file_id = (SELECT id FROM files WHERE path = ic.path)
    JOIN files tf ON tf.id = i.target_file_id
    WHERE ic.depth < max_depth
      AND NOT (tf.path = ANY(ic.path))  -- Prevent cycles
)
SELECT 
    ic.path,
    ic.depth
FROM import_chain ic
WHERE ic.path[array_length(ic.path, 1)] = target_path
ORDER BY ic.depth
LIMIT 5;
$$ LANGUAGE SQL;

-- Find circular dependencies (relational fallback)
CREATE OR REPLACE FUNCTION find_circular_deps(
    max_depth INTEGER DEFAULT 6
)
RETURNS TABLE (
    cycle TEXT[],
    length INTEGER
) AS $$
WITH RECURSIVE import_chain AS (
    -- Start from each file
    SELECT 
        f.id AS start_id,
        f.id AS current_id,
        f.path AS start_path,
        f.path AS current_path,
        ARRAY[f.path] AS path,
        1 AS depth
    FROM files f
    
    UNION ALL
    
    -- Follow imports
    SELECT 
        ic.start_id,
        tf.id,
        ic.start_path,
        tf.path,
        ic.path || tf.path,
        ic.depth + 1
    FROM import_chain ic
    JOIN imports i ON i.source_file_id = ic.current_id
    JOIN files tf ON tf.id = i.target_file_id
    WHERE ic.depth < max_depth
)
SELECT DISTINCT
    ic.path AS cycle,
    ic.depth AS length
FROM import_chain ic
WHERE ic.current_path = ic.start_path
  AND ic.depth > 1
ORDER BY ic.depth
LIMIT 50;
$$ LANGUAGE SQL;

-- Find all dependents of a file (what imports this file)
CREATE OR REPLACE FUNCTION find_dependents(
    file_path TEXT,
    max_depth INTEGER DEFAULT 3
)
RETURNS TABLE (
    dependent_path TEXT,
    depth INTEGER
) AS $$
WITH RECURSIVE dependent_chain AS (
    -- Base case: files that directly import the target
    SELECT 
        sf.path AS dependent_path,
        1 AS depth
    FROM imports i
    JOIN files tf ON tf.id = i.target_file_id AND tf.path = file_path
    JOIN files sf ON sf.id = i.source_file_id
    
    UNION
    
    -- Recursive case: files that import the dependents
    SELECT 
        sf.path,
        dc.depth + 1
    FROM dependent_chain dc
    JOIN files df ON df.path = dc.dependent_path
    JOIN imports i ON i.target_file_id = df.id
    JOIN files sf ON sf.id = i.source_file_id
    WHERE dc.depth < max_depth
)
SELECT DISTINCT dependent_path, MIN(depth) AS depth
FROM dependent_chain
GROUP BY dependent_path
ORDER BY depth;
$$ LANGUAGE SQL;

-- Find all dependencies of a file (what this file imports)
CREATE OR REPLACE FUNCTION find_dependencies(
    file_path TEXT,
    max_depth INTEGER DEFAULT 3
)
RETURNS TABLE (
    dependency_path TEXT,
    depth INTEGER
) AS $$
WITH RECURSIVE dependency_chain AS (
    -- Base case: files that the source directly imports
    SELECT 
        tf.path AS dependency_path,
        1 AS depth
    FROM imports i
    JOIN files sf ON sf.id = i.source_file_id AND sf.path = file_path
    JOIN files tf ON tf.id = i.target_file_id
    
    UNION
    
    -- Recursive case: files that the dependencies import
    SELECT 
        tf.path,
        dc.depth + 1
    FROM dependency_chain dc
    JOIN files sf ON sf.path = dc.dependency_path
    JOIN imports i ON i.source_file_id = sf.id
    JOIN files tf ON tf.id = i.target_file_id
    WHERE dc.depth < max_depth
)
SELECT DISTINCT dependency_path, MIN(depth) AS depth
FROM dependency_chain
GROUP BY dependency_path
ORDER BY depth;
$$ LANGUAGE SQL;

-- Get component render tree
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
WITH RECURSIVE render_tree AS (
    -- Base case: root component
    SELECT 
        c.name AS component_name,
        f.path AS file_path,
        NULL::TEXT AS parent_name,
        0 AS depth,
        FALSE AS is_conditional
    FROM components c
    JOIN files f ON f.id = c.file_id
    WHERE c.name = root_component_name
    
    UNION ALL
    
    -- Recursive case: rendered children
    SELECT 
        child.name,
        cf.path,
        rt.component_name,
        rt.depth + 1,
        re.is_conditional
    FROM render_tree rt
    JOIN components parent ON parent.name = rt.component_name
    JOIN render_edges re ON re.parent_component_id = parent.id
    JOIN components child ON child.id = re.child_component_id
    JOIN files cf ON cf.id = child.file_id
    WHERE rt.depth < max_depth
)
SELECT DISTINCT ON (component_name)
    component_name,
    file_path,
    parent_name,
    depth,
    is_conditional
FROM render_tree
ORDER BY component_name, depth;
$$ LANGUAGE SQL;

-- =============================================================================
-- Notify completion
-- =============================================================================
DO $$
BEGIN
    RAISE NOTICE 'Graph initialization complete. Relational fallback functions are always available.';
END;
$$;
