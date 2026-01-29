/**
 * File CRUD Operations
 *
 * Database queries for file records and related entities.
 */

import { query, transaction } from '../client.js';
import type {
  FileRecord,
  FileInsert,
  ComponentRecord,
  ComponentInsert,
  FunctionRecord,
  FunctionInsert,
  TypeRecord,
  TypeInsert,
  ImportRecord,
  ImportInsert,
  ExportRecord,
  ExportInsert,
  IndexStats,
  EmbeddingRecord,
  EmbeddingInsert,
  RenderEdgeInsert,
  RenderEdgeRecord,
} from '../types.js';

/**
 * Insert or update a file record
 */
export async function upsertFile(file: FileInsert): Promise<FileRecord> {
  const result = await query<FileRecord>(
    `INSERT INTO files (path, relative_path, hash, file_type, is_server_component, has_use_client, has_use_server, loc)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (path) DO UPDATE SET
       relative_path = EXCLUDED.relative_path,
       hash = EXCLUDED.hash,
       file_type = EXCLUDED.file_type,
       is_server_component = EXCLUDED.is_server_component,
       has_use_client = EXCLUDED.has_use_client,
       has_use_server = EXCLUDED.has_use_server,
       loc = EXCLUDED.loc,
       last_indexed = NOW()
     RETURNING *`,
    [
      file.path,
      file.relative_path,
      file.hash,
      file.file_type,
      file.is_server_component ?? false,
      file.has_use_client ?? false,
      file.has_use_server ?? false,
      file.loc ?? 0,
    ]
  );
  return result.rows[0]!;
}

/**
 * Get a file by path
 */
export async function getFileByPath(path: string): Promise<FileRecord | null> {
  const result = await query<FileRecord>(
    'SELECT * FROM files WHERE path = $1',
    [path]
  );
  return result.rows[0] ?? null;
}

/**
 * Get a file by ID
 */
export async function getFileById(id: number): Promise<FileRecord | null> {
  const result = await query<FileRecord>(
    'SELECT * FROM files WHERE id = $1',
    [id]
  );
  return result.rows[0] ?? null;
}

/**
 * Get all files with optional filtering
 */
export async function getFiles(options?: {
  fileType?: string;
  isServerComponent?: boolean;
  limit?: number;
  offset?: number;
}): Promise<FileRecord[]> {
  let sql = 'SELECT * FROM files WHERE 1=1';
  const params: unknown[] = [];
  let paramIndex = 1;

  if (options?.fileType) {
    sql += ` AND file_type = $${paramIndex++}`;
    params.push(options.fileType);
  }
  if (options?.isServerComponent !== undefined) {
    sql += ` AND is_server_component = $${paramIndex++}`;
    params.push(options.isServerComponent);
  }

  sql += ' ORDER BY relative_path';

  if (options?.limit) {
    sql += ` LIMIT $${paramIndex++}`;
    params.push(options.limit);
  }
  if (options?.offset) {
    sql += ` OFFSET $${paramIndex++}`;
    params.push(options.offset);
  }

  const result = await query<FileRecord>(sql, params);
  return result.rows;
}

/**
 * Delete a file and all related records (cascades)
 */
export async function deleteFile(path: string): Promise<boolean> {
  const result = await query('DELETE FROM files WHERE path = $1', [path]);
  return (result.rowCount ?? 0) > 0;
}

/**
 * Delete files by ID
 */
export async function deleteFileById(id: number): Promise<boolean> {
  const result = await query('DELETE FROM files WHERE id = $1', [id]);
  return (result.rowCount ?? 0) > 0;
}

/**
 * Check if a file needs reindexing based on hash
 */
export async function needsReindex(path: string, hash: string): Promise<boolean> {
  const result = await query<{ hash: string }>(
    'SELECT hash FROM files WHERE path = $1',
    [path]
  );
  if (result.rows.length === 0) return true;
  return result.rows[0]!.hash !== hash;
}

// ============================================================================
// Component Operations
// ============================================================================

/**
 * Insert or update a component
 * V3: No AI summaries - structural metadata only
 */
export async function upsertComponent(component: ComponentInsert): Promise<ComponentRecord> {
  const result = await query<ComponentRecord>(
    `INSERT INTO components (file_id, name, component_type, is_default_export, is_server_component, props_interface, line_start, line_end, ast_data)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (file_id, name) DO UPDATE SET
       component_type = EXCLUDED.component_type,
       is_default_export = EXCLUDED.is_default_export,
       is_server_component = EXCLUDED.is_server_component,
       props_interface = EXCLUDED.props_interface,
       line_start = EXCLUDED.line_start,
       line_end = EXCLUDED.line_end,
       ast_data = EXCLUDED.ast_data
     RETURNING *`,
    [
      component.file_id,
      component.name,
      component.component_type,
      component.is_default_export ?? false,
      component.is_server_component ?? false,
      component.props_interface ?? null,
      component.line_start ?? null,
      component.line_end ?? null,
      JSON.stringify(component.ast_data ?? {}),
    ]
  );
  return result.rows[0]!;
}

/**
 * Get a component by name, optionally filtered by file path
 */
export async function getComponentByName(
  name: string,
  filePath?: string
): Promise<ComponentRecord | null> {
  let sql = `
    SELECT c.* FROM components c
    JOIN files f ON c.file_id = f.id
    WHERE c.name = $1
  `;
  const params: unknown[] = [name];

  if (filePath) {
    sql += ' AND f.path = $2';
    params.push(filePath);
  }

  sql += ' LIMIT 1';

  const result = await query<ComponentRecord>(sql, params);
  return result.rows[0] ?? null;
}

/**
 * Get all components for a file
 */
export async function getComponentsByFileId(fileId: number): Promise<ComponentRecord[]> {
  const result = await query<ComponentRecord>(
    'SELECT * FROM components WHERE file_id = $1 ORDER BY line_start',
    [fileId]
  );
  return result.rows;
}

/**
 * Get component with file information
 */
export async function getComponentWithFile(name: string, filePath?: string): Promise<(ComponentRecord & { file_path: string; relative_path: string }) | null> {
  let sql = `
    SELECT c.*, f.path as file_path, f.relative_path
    FROM components c
    JOIN files f ON c.file_id = f.id
    WHERE c.name = $1
  `;
  const params: unknown[] = [name];

  if (filePath) {
    sql += ' AND f.path = $2';
    params.push(filePath);
  }

  sql += ' LIMIT 1';

  const result = await query<ComponentRecord & { file_path: string; relative_path: string }>(sql, params);
  return result.rows[0] ?? null;
}

/**
 * Delete all components for a file
 */
export async function deleteComponentsByFileId(fileId: number): Promise<number> {
  const result = await query('DELETE FROM components WHERE file_id = $1', [fileId]);
  return result.rowCount ?? 0;
}

// ============================================================================
// Function Operations
// ============================================================================

/**
 * Insert or update a function
 * V3: No AI summaries - structural metadata only
 */
export async function upsertFunction(fn: FunctionInsert): Promise<FunctionRecord> {
  const result = await query<FunctionRecord>(
    `INSERT INTO functions (file_id, name, function_type, is_exported, is_async, parameters, return_type, line_start, line_end, ast_data)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (file_id, name) DO UPDATE SET
       function_type = EXCLUDED.function_type,
       is_exported = EXCLUDED.is_exported,
       is_async = EXCLUDED.is_async,
       parameters = EXCLUDED.parameters,
       return_type = EXCLUDED.return_type,
       line_start = EXCLUDED.line_start,
       line_end = EXCLUDED.line_end,
       ast_data = EXCLUDED.ast_data
     RETURNING *`,
    [
      fn.file_id,
      fn.name,
      fn.function_type,
      fn.is_exported ?? false,
      fn.is_async ?? false,
      JSON.stringify(fn.parameters ?? []),
      fn.return_type ?? null,
      fn.line_start ?? null,
      fn.line_end ?? null,
      JSON.stringify(fn.ast_data ?? {}),
    ]
  );
  return result.rows[0]!;
}

/**
 * Get functions by file ID
 */
export async function getFunctionsByFileId(fileId: number): Promise<FunctionRecord[]> {
  const result = await query<FunctionRecord>(
    'SELECT * FROM functions WHERE file_id = $1 ORDER BY line_start',
    [fileId]
  );
  return result.rows;
}

/**
 * Delete all functions for a file
 */
export async function deleteFunctionsByFileId(fileId: number): Promise<number> {
  const result = await query('DELETE FROM functions WHERE file_id = $1', [fileId]);
  return result.rowCount ?? 0;
}

// ============================================================================
// Type Operations
// ============================================================================

/**
 * Insert or update a type definition
 */
export async function upsertType(type: TypeInsert): Promise<TypeRecord> {
  const result = await query<TypeRecord>(
    `INSERT INTO types (file_id, name, kind, definition, is_exported, properties)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (file_id, name) DO UPDATE SET
       kind = EXCLUDED.kind,
       definition = EXCLUDED.definition,
       is_exported = EXCLUDED.is_exported,
       properties = EXCLUDED.properties
     RETURNING *`,
    [
      type.file_id,
      type.name,
      type.kind,
      type.definition ?? null,
      type.is_exported ?? false,
      JSON.stringify(type.properties ?? []),
    ]
  );
  return result.rows[0]!;
}

/**
 * Get types by file ID
 */
export async function getTypesByFileId(fileId: number): Promise<TypeRecord[]> {
  const result = await query<TypeRecord>(
    'SELECT * FROM types WHERE file_id = $1 ORDER BY name',
    [fileId]
  );
  return result.rows;
}

/**
 * Delete all types for a file
 */
export async function deleteTypesByFileId(fileId: number): Promise<number> {
  const result = await query('DELETE FROM types WHERE file_id = $1', [fileId]);
  return result.rowCount ?? 0;
}

// ============================================================================
// Import Operations
// ============================================================================

/**
 * Insert an import record
 */
export async function insertImport(imp: ImportInsert): Promise<ImportRecord> {
  const result = await query<ImportRecord>(
    `INSERT INTO imports (source_file_id, target_file_id, target_path, import_type, imported_names, is_type_only, line_number)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (source_file_id, target_path, import_type) DO UPDATE SET
       target_file_id = EXCLUDED.target_file_id,
       imported_names = EXCLUDED.imported_names,
       is_type_only = EXCLUDED.is_type_only,
       line_number = EXCLUDED.line_number
     RETURNING *`,
    [
      imp.source_file_id,
      imp.target_file_id ?? null,
      imp.target_path,
      imp.import_type,
      JSON.stringify(imp.imported_names ?? []),
      imp.is_type_only ?? false,
      imp.line_number ?? null,
    ]
  );
  return result.rows[0]!;
}

/**
 * Get imports by source file ID
 */
export async function getImportsByFileId(fileId: number): Promise<ImportRecord[]> {
  const result = await query<ImportRecord>(
    'SELECT * FROM imports WHERE source_file_id = $1 ORDER BY line_number',
    [fileId]
  );
  return result.rows;
}

/**
 * Get files that import a specific file (reverse dependencies)
 */
export async function getDependents(fileId: number): Promise<FileRecord[]> {
  const result = await query<FileRecord>(
    `SELECT f.* FROM files f
     JOIN imports i ON i.source_file_id = f.id
     WHERE i.target_file_id = $1
     ORDER BY f.relative_path`,
    [fileId]
  );
  return result.rows;
}

/**
 * Delete all imports for a file
 */
export async function deleteImportsByFileId(fileId: number): Promise<number> {
  const result = await query('DELETE FROM imports WHERE source_file_id = $1', [fileId]);
  return result.rowCount ?? 0;
}

// ============================================================================
// Export Operations
// ============================================================================

/**
 * Insert an export record
 */
export async function insertExport(exp: ExportInsert): Promise<ExportRecord> {
  const result = await query<ExportRecord>(
    `INSERT INTO exports (file_id, name, export_type, local_name, source_path, line_number)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (file_id, name, export_type) DO UPDATE SET
       local_name = EXCLUDED.local_name,
       source_path = EXCLUDED.source_path,
       line_number = EXCLUDED.line_number
     RETURNING *`,
    [
      exp.file_id,
      exp.name,
      exp.export_type,
      exp.local_name ?? null,
      exp.source_path ?? null,
      exp.line_number ?? null,
    ]
  );
  return result.rows[0]!;
}

/**
 * Get exports by file ID
 */
export async function getExportsByFileId(fileId: number): Promise<ExportRecord[]> {
  const result = await query<ExportRecord>(
    'SELECT * FROM exports WHERE file_id = $1 ORDER BY name',
    [fileId]
  );
  return result.rows;
}

/**
 * Delete all exports for a file
 */
export async function deleteExportsByFileId(fileId: number): Promise<number> {
  const result = await query('DELETE FROM exports WHERE file_id = $1', [fileId]);
  return result.rowCount ?? 0;
}

// ============================================================================
// Statistics and Metadata
// ============================================================================

/**
 * Get index statistics
 */
export async function getIndexStats(): Promise<IndexStats> {
  const result = await query<IndexStats>('SELECT * FROM get_index_stats()');
  return result.rows[0] ?? {
    total_files: 0,
    total_components: 0,
    total_functions: 0,
    total_types: 0,
    total_imports: 0,
    total_embeddings: 0,
    total_issues: 0,
    server_components: 0,
    client_components: 0,
  };
}

/**
 * Get index metadata value
 */
export async function getMetadata(key: string): Promise<string | null> {
  const result = await query<{ value: string | null }>(
    'SELECT value FROM index_metadata WHERE key = $1',
    [key]
  );
  return result.rows[0]?.value ?? null;
}

/**
 * Set index metadata value
 */
export async function setMetadata(key: string, value: string): Promise<void> {
  await query(
    `INSERT INTO index_metadata (key, value, updated_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, value]
  );
}

/**
 * Clear all data from a file (for reindexing)
 */
export async function clearFileData(fileId: number): Promise<void> {
  await transaction(async (client) => {
    await client.query('DELETE FROM components WHERE file_id = $1', [fileId]);
    await client.query('DELETE FROM functions WHERE file_id = $1', [fileId]);
    await client.query('DELETE FROM types WHERE file_id = $1', [fileId]);
    await client.query('DELETE FROM imports WHERE source_file_id = $1', [fileId]);
    await client.query('DELETE FROM exports WHERE file_id = $1', [fileId]);
    await client.query('DELETE FROM state_usage WHERE file_id = $1', [fileId]);
    await client.query('DELETE FROM effects WHERE file_id = $1', [fileId]);
    await client.query('DELETE FROM issues WHERE file_id = $1', [fileId]);
  });
}

// ============================================================================
// V3: Additional Query Functions
// ============================================================================

/**
 * Get function by name with file info
 */
export async function getFunctionWithFile(
  name: string,
  filePath?: string
): Promise<(FunctionRecord & { file_path: string; relative_path: string }) | null> {
  let sql = `
    SELECT fn.*, f.path as file_path, f.relative_path
    FROM functions fn
    JOIN files f ON fn.file_id = f.id
    WHERE fn.name = $1
  `;
  const params: unknown[] = [name];

  if (filePath) {
    sql += ' AND f.path = $2';
    params.push(filePath);
  }

  sql += ' LIMIT 1';

  const result = await query<FunctionRecord & { file_path: string; relative_path: string }>(sql, params);
  return result.rows[0] ?? null;
}

/**
 * Get file metadata with counts
 */
export async function getFileMetadata(filePath: string): Promise<{
  file: FileRecord;
  componentCount: number;
  functionCount: number;
  typeCount: number;
  directImportsCount: number;
  importedByCount: number;
} | null> {
  const file = await getFileByPath(filePath);
  if (!file) return null;

  const counts = await query<{
    component_count: string;
    function_count: string;
    type_count: string;
    import_count: string;
    imported_by_count: string;
  }>(`
    SELECT
      (SELECT COUNT(*) FROM components WHERE file_id = $1)::text as component_count,
      (SELECT COUNT(*) FROM functions WHERE file_id = $1)::text as function_count,
      (SELECT COUNT(*) FROM types WHERE file_id = $1)::text as type_count,
      (SELECT COUNT(*) FROM imports WHERE source_file_id = $1)::text as import_count,
      (SELECT COUNT(*) FROM imports WHERE target_file_id = $1)::text as imported_by_count
  `, [file.id]);

  const row = counts.rows[0]!;

  return {
    file,
    componentCount: parseInt(row.component_count, 10),
    functionCount: parseInt(row.function_count, 10),
    typeCount: parseInt(row.type_count, 10),
    directImportsCount: parseInt(row.import_count, 10),
    importedByCount: parseInt(row.imported_by_count, 10),
  };
}

/**
 * Get all exports for a file with entity type info
 */
export async function getExportsWithTypes(fileId: number): Promise<Array<{
  name: string;
  export_type: string;
  entity_type: 'component' | 'function' | 'type' | 'constant' | 'default';
  line_number: number | null;
}>> {
  // Get exports from exports table
  const exportsResult = await query<ExportRecord>(
    'SELECT * FROM exports WHERE file_id = $1 ORDER BY line_number',
    [fileId]
  );

  // Get component and function names for type detection
  const components = await query<{ name: string }>(
    'SELECT name FROM components WHERE file_id = $1',
    [fileId]
  );
  const functions = await query<{ name: string }>(
    'SELECT name FROM functions WHERE file_id = $1',
    [fileId]
  );
  const types = await query<{ name: string }>(
    'SELECT name FROM types WHERE file_id = $1',
    [fileId]
  );

  const componentNames = new Set(components.rows.map(c => c.name));
  const functionNames = new Set(functions.rows.map(f => f.name));
  const typeNames = new Set(types.rows.map(t => t.name));

  return exportsResult.rows.map(exp => {
    let entityType: 'component' | 'function' | 'type' | 'constant' | 'default' = 'constant';

    if (exp.export_type === 'default') {
      entityType = 'default';
    } else if (componentNames.has(exp.name)) {
      entityType = 'component';
    } else if (functionNames.has(exp.name)) {
      entityType = 'function';
    } else if (typeNames.has(exp.name)) {
      entityType = 'type';
    }

    return {
      name: exp.name,
      export_type: exp.export_type,
      entity_type: entityType,
      line_number: exp.line_number,
    };
  });
}

/**
 * Find import chain using SQL function
 */
export async function findImportPath(
  sourcePath: string,
  targetPath: string,
  maxDepth: number = 10
): Promise<Array<{ path: string[]; depth: number }>> {
  try {
    const result = await query<{ path: string[]; depth: number }>(
      'SELECT * FROM find_import_path($1, $2, $3)',
      [sourcePath, targetPath, maxDepth]
    );
    return result.rows;
  } catch (err) {
    // Check if function doesn't exist
    if (err instanceof Error && err.message.includes('does not exist')) {
      throw new Error(
        'The find_import_path SQL function is not installed. ' +
        'Please run the database migration or recreate the database with the latest schema.'
      );
    }
    throw err;
  }
}

/**
 * Find circular dependencies using SQL function
 */
export async function findCircularDeps(
  maxDepth: number = 6
): Promise<Array<{ cycle: string[]; length: number }>> {
  try {
    const result = await query<{ cycle: string[]; length: number }>(
      'SELECT * FROM find_circular_deps($1)',
      [maxDepth]
    );
    return result.rows;
  } catch (err) {
    if (err instanceof Error && err.message.includes('does not exist')) {
      throw new Error(
        'The find_circular_deps SQL function is not installed. ' +
        'Please run the database migration or recreate the database with the latest schema.'
      );
    }
    throw err;
  }
}

/**
 * Get render tree using SQL function
 */
export async function getRenderTree(
  rootComponentName: string,
  maxDepth: number = 5
): Promise<Array<{
  component_name: string;
  file_path: string;
  parent_name: string | null;
  depth: number;
  is_conditional: boolean;
}>> {
  try {
    const result = await query<{
      component_name: string;
      file_path: string;
      parent_name: string | null;
      depth: number;
      is_conditional: boolean;
    }>(
      'SELECT * FROM get_render_tree($1, $2)',
      [rootComponentName, maxDepth]
    );
    return result.rows;
  } catch (err) {
    if (err instanceof Error && err.message.includes('does not exist')) {
      throw new Error(
        'The get_render_tree SQL function is not installed. ' +
        'Please run the database migration or recreate the database with the latest schema.'
      );
    }
    throw err;
  }
}

/**
 * Find dependents using SQL function
 */
export async function findDependentsRecursive(
  filePath: string,
  maxDepth: number = 3
): Promise<Array<{ dependent_path: string; depth: number }>> {
  try {
    const result = await query<{ dependent_path: string; depth: number }>(
      'SELECT * FROM find_dependents($1, $2)',
      [filePath, maxDepth]
    );
    return result.rows;
  } catch (err) {
    if (err instanceof Error && err.message.includes('does not exist')) {
      throw new Error(
        'The find_dependents SQL function is not installed. ' +
        'Please run the database migration or recreate the database with the latest schema.'
      );
    }
    throw err;
  }
}

// ============================================================================
// Embedding Operations
// ============================================================================

/**
 * Insert or update an embedding
 */
export async function upsertEmbedding(embedding: EmbeddingInsert): Promise<EmbeddingRecord> {
  // Convert number array to PostgreSQL vector format
  const vectorStr = `[${embedding.embedding.join(',')}]`;

  const result = await query<EmbeddingRecord>(
    `INSERT INTO embeddings (entity_type, entity_id, chunk_type, embedding, content_hash)
     VALUES ($1, $2, $3, $4::vector, $5)
     ON CONFLICT (entity_type, entity_id, chunk_type) DO UPDATE SET
       embedding = EXCLUDED.embedding,
       content_hash = EXCLUDED.content_hash,
       created_at = NOW()
     RETURNING id, entity_type, entity_id, chunk_type, content_hash, created_at`,
    [
      embedding.entity_type,
      embedding.entity_id,
      embedding.chunk_type,
      vectorStr,
      embedding.content_hash ?? null,
    ]
  );
  return result.rows[0]!;
}

/**
 * Check if embedding exists with matching content hash
 */
export async function hasEmbedding(
  entityType: string,
  entityId: number,
  chunkType: string,
  contentHash?: string
): Promise<boolean> {
  const result = await query<{ exists: boolean }>(
    `SELECT EXISTS(
      SELECT 1 FROM embeddings
      WHERE entity_type = $1 AND entity_id = $2 AND chunk_type = $3
        AND ($4::text IS NULL OR content_hash = $4)
    ) as exists`,
    [entityType, entityId, chunkType, contentHash ?? null]
  );
  return result.rows[0]?.exists ?? false;
}

/**
 * Search for similar embeddings using vector similarity
 */
export async function searchSimilar(
  queryEmbedding: number[],
  options?: {
    entityType?: string;
    limit?: number;
    minSimilarity?: number;
  }
): Promise<Array<{
  entity_type: string;
  entity_id: number;
  chunk_type: string;
  similarity: number;
}>> {
  const vectorStr = `[${queryEmbedding.join(',')}]`;

  const result = await query<{
    entity_type: string;
    entity_id: number;
    chunk_type: string;
    similarity: number;
  }>(
    'SELECT * FROM search_similar($1::vector, $2, $3, $4)',
    [
      vectorStr,
      options?.entityType ?? null,
      options?.limit ?? 10,
      options?.minSimilarity ?? 0.5,
    ]
  );
  return result.rows;
}

/**
 * Delete embeddings for an entity
 */
export async function deleteEmbeddings(entityType: string, entityId: number): Promise<number> {
  const result = await query(
    'DELETE FROM embeddings WHERE entity_type = $1 AND entity_id = $2',
    [entityType, entityId]
  );
  return result.rowCount ?? 0;
}

// ============================================================================
// Render Edge Operations
// ============================================================================

/**
 * Insert a render edge (component hierarchy relationship)
 */
export async function insertRenderEdge(edge: RenderEdgeInsert): Promise<RenderEdgeRecord> {
  const result = await query<RenderEdgeRecord>(
    `INSERT INTO render_edges (parent_component_id, child_component_id, props_passed, is_conditional, line_number)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (parent_component_id, child_component_id) DO UPDATE SET
       props_passed = EXCLUDED.props_passed,
       is_conditional = EXCLUDED.is_conditional,
       line_number = EXCLUDED.line_number
     RETURNING *`,
    [
      edge.parent_component_id,
      edge.child_component_id,
      JSON.stringify(edge.props_passed ?? []),
      edge.is_conditional ?? false,
      edge.line_number ?? null,
    ]
  );
  return result.rows[0]!;
}

/**
 * Get render edges for a parent component
 */
export async function getRenderEdgesByParent(parentComponentId: number): Promise<RenderEdgeRecord[]> {
  const result = await query<RenderEdgeRecord>(
    'SELECT * FROM render_edges WHERE parent_component_id = $1',
    [parentComponentId]
  );
  return result.rows;
}

/**
 * Delete render edges for a component
 */
export async function deleteRenderEdgesByParent(parentComponentId: number): Promise<number> {
  const result = await query(
    'DELETE FROM render_edges WHERE parent_component_id = $1',
    [parentComponentId]
  );
  return result.rowCount ?? 0;
}

/**
 * Get component ID by name and file ID
 */
export async function getComponentId(name: string, fileId: number): Promise<number | null> {
  const result = await query<{ id: number }>(
    'SELECT id FROM components WHERE name = $1 AND file_id = $2',
    [name, fileId]
  );
  return result.rows[0]?.id ?? null;
}

/**
 * Get component ID by name only (may match multiple - returns first)
 */
export async function getComponentIdByName(name: string): Promise<number | null> {
  const result = await query<{ id: number }>(
    'SELECT id FROM components WHERE name = $1 LIMIT 1',
    [name]
  );
  return result.rows[0]?.id ?? null;
}
