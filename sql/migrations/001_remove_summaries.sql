-- =============================================================================
-- Migration 001: Remove V2 AI Summary Columns
-- =============================================================================
-- V3 Philosophy: "Structural metadata only (no AI summaries)"
-- "Real code > weak model's interpretation"
--
-- IMPORTANT: This migration handles the dependency chain correctly:
-- 1. Drop indexes that depend on search_vector
-- 2. Drop search_vector (generated column that depends on summary)
-- 3. Drop summary column
-- 4. Recreate search_vector WITHOUT summary
-- 5. Recreate indexes
-- =============================================================================

BEGIN;

-- =============================================================================
-- COMPONENTS TABLE
-- =============================================================================

-- Step 1: Drop the index on search_vector
DROP INDEX IF EXISTS idx_components_search;

-- Step 2: Drop the generated search_vector column (depends on summary)
ALTER TABLE components DROP COLUMN IF EXISTS search_vector;

-- Step 3: Now we can drop the summary column
ALTER TABLE components DROP COLUMN IF EXISTS summary;

-- Step 4: Recreate search_vector WITHOUT summary (V3: structural only)
ALTER TABLE components ADD COLUMN search_vector TSVECTOR
    GENERATED ALWAYS AS (
        setweight(to_tsvector('english', coalesce(name, '')), 'A') ||
        setweight(to_tsvector('english', coalesce(props_interface, '')), 'B')
    ) STORED;

-- Step 5: Recreate the index
CREATE INDEX idx_components_search ON components USING GIN(search_vector);

-- =============================================================================
-- FUNCTIONS TABLE
-- =============================================================================

-- Step 1: Drop the index on search_vector
DROP INDEX IF EXISTS idx_functions_search;

-- Step 2: Drop the generated search_vector column (depends on summary)
ALTER TABLE functions DROP COLUMN IF EXISTS search_vector;

-- Step 3: Now we can drop the summary column
ALTER TABLE functions DROP COLUMN IF EXISTS summary;

-- Step 4: Recreate search_vector WITHOUT summary (V3: structural only)
ALTER TABLE functions ADD COLUMN search_vector TSVECTOR
    GENERATED ALWAYS AS (
        to_tsvector('english', coalesce(name, ''))
    ) STORED;

-- Step 5: Recreate the index
CREATE INDEX idx_functions_search ON functions USING GIN(search_vector);

-- =============================================================================
-- UPDATE SCHEMA VERSION
-- =============================================================================

UPDATE index_metadata
SET value = '3.0', updated_at = NOW()
WHERE key = 'schema_version';

-- Insert if not exists
INSERT INTO index_metadata (key, value)
VALUES ('schema_version', '3.0')
ON CONFLICT (key) DO UPDATE SET value = '3.0', updated_at = NOW();

COMMIT;

-- =============================================================================
-- Notify completion
-- =============================================================================
DO $$
BEGIN
    RAISE NOTICE 'Migration 001 complete: Removed AI summary columns for V3 compliance';
    RAISE NOTICE '  - Dropped components.summary and rebuilt search_vector';
    RAISE NOTICE '  - Dropped functions.summary and rebuilt search_vector';
    RAISE NOTICE '  - Schema version updated to 3.0';
END;
$$;
