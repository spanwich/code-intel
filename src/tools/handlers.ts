/**
 * MCP Tool Handlers
 *
 * Implementation of all MCP tool handlers.
 */

import { access, readdir } from 'fs/promises';
import path from 'path';
import { createLogger } from '../utils/logger.js';
import { checkConnection, getDatabaseStats, query } from '../db/client.js';
import {
  getIndexStats,
  getMetadata,
  getComponentWithFile,
  getFileByPath,
  getImportsByFileId,
  getDependents,
} from '../db/queries/files.js';
import { indexFiles, indexDirectory, indexProject } from '../services/indexer.js';

const logger = createLogger('tools');

// Configuration
const WORKSPACE = process.env['WORKSPACE'] || '/workspace';
const OLLAMA_HOST = process.env['OLLAMA_HOST'] || 'http://localhost:11434';

/**
 * Tool result type
 */
export interface ToolResult {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

/**
 * Create a successful tool result
 */
function success(data: unknown): ToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
  };
}

/**
 * Create an error tool result
 */
function error(message: string): ToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify({ error: message }, null, 2) }],
    isError: true,
  };
}

// ============================================================================
// health_check
// ============================================================================

interface HealthCheckResult {
  postgresql: {
    status: 'ok' | 'error';
    latency_ms: number;
    version?: string;
    error?: string;
  };
  ollama: {
    status: 'ok' | 'error' | 'not_configured';
    models?: string[];
    error?: string;
  };
  workspace: {
    status: 'ok' | 'error';
    path: string;
    files_count?: number;
    error?: string;
  };
}

export async function handleHealthCheck(): Promise<ToolResult> {
  const result: HealthCheckResult = {
    postgresql: { status: 'error', latency_ms: 0 },
    ollama: { status: 'not_configured' },
    workspace: { status: 'error', path: WORKSPACE },
  };

  // Check PostgreSQL
  const dbCheck = await checkConnection();
  result.postgresql = {
    status: dbCheck.connected ? 'ok' : 'error',
    latency_ms: dbCheck.latency_ms,
  };
  if (dbCheck.version) {
    result.postgresql.version = dbCheck.version;
  }
  if (dbCheck.error) {
    result.postgresql.error = dbCheck.error;
  }

  // Check Ollama
  try {
    const response = await fetch(`${OLLAMA_HOST}/api/tags`, {
      method: 'GET',
      signal: AbortSignal.timeout(5000),
    });

    if (response.ok) {
      const data = await response.json() as { models?: Array<{ name: string }> };
      result.ollama = {
        status: 'ok',
        models: data.models?.map(m => m.name) ?? [],
      };
    } else {
      result.ollama = {
        status: 'error',
        error: `HTTP ${response.status}`,
      };
    }
  } catch (err) {
    result.ollama = {
      status: 'error',
      error: err instanceof Error ? err.message : 'Connection failed',
    };
  }

  // Check workspace
  try {
    await access(WORKSPACE);
    const entries = await readdir(WORKSPACE);
    result.workspace = {
      status: 'ok',
      path: WORKSPACE,
      files_count: entries.length,
    };
  } catch (err) {
    result.workspace = {
      status: 'error',
      path: WORKSPACE,
      error: err instanceof Error ? err.message : 'Access failed',
    };
  }

  return success(result);
}

// ============================================================================
// index_status
// ============================================================================

interface IndexStatusResult {
  database: {
    connected: boolean;
    size_mb: number;
    extensions: string[];
  };
  index: {
    total_files: number;
    total_components: number;
    total_functions: number;
    total_types: number;
    total_imports: number;
    total_embeddings: number;
    last_full_index: string | null;
    server_components: number;
    client_components: number;
  };
  issues: {
    total: number;
    errors: number;
    warnings: number;
  };
}

export async function handleIndexStatus(): Promise<ToolResult> {
  try {
    // Check database connection
    const dbCheck = await checkConnection();
    if (!dbCheck.connected) {
      return error(`Database not connected: ${dbCheck.error}`);
    }

    // Get database stats
    const dbStats = await getDatabaseStats();

    // Get index stats
    const indexStats = await getIndexStats();

    // Get last full index time
    const lastFullIndex = await getMetadata('last_full_index');

    // Get issue counts
    const issueResult = await query<{ severity: string; count: string }>(`
      SELECT severity, COUNT(*)::text as count
      FROM issues
      GROUP BY severity
    `);

    const issueCounts = {
      total: 0,
      errors: 0,
      warnings: 0,
    };

    for (const row of issueResult.rows) {
      const count = parseInt(row.count, 10);
      issueCounts.total += count;
      if (row.severity === 'error') issueCounts.errors = count;
      if (row.severity === 'warning') issueCounts.warnings = count;
    }

    const result: IndexStatusResult = {
      database: {
        connected: true,
        size_mb: dbStats.size_mb,
        extensions: dbStats.extensions,
      },
      index: {
        total_files: Number(indexStats.total_files),
        total_components: Number(indexStats.total_components),
        total_functions: Number(indexStats.total_functions),
        total_types: Number(indexStats.total_types),
        total_imports: Number(indexStats.total_imports),
        total_embeddings: Number(indexStats.total_embeddings),
        last_full_index: lastFullIndex,
        server_components: Number(indexStats.server_components),
        client_components: Number(indexStats.client_components),
      },
      issues: issueCounts,
    };

    return success(result);
  } catch (err) {
    logger.error({ err }, 'Failed to get index status');
    return error(err instanceof Error ? err.message : 'Unknown error');
  }
}

// ============================================================================
// reindex_files
// ============================================================================

interface ReindexFilesArgs {
  paths: string[];
  force?: boolean;
}

export async function handleReindexFiles(args: ReindexFilesArgs): Promise<ToolResult> {
  if (!args.paths || !Array.isArray(args.paths) || args.paths.length === 0) {
    return error('paths is required and must be a non-empty array');
  }

  try {
    const force = args.force === true;
    const result = await indexFiles(args.paths, { force });

    return success({
      indexed: result.indexed,
      skipped: result.skipped,
      components_found: result.components_found,
      functions_found: result.functions_found,
      types_found: result.types_found,
      imports_found: result.imports_found,
      errors: result.errors,
      duration_ms: result.duration_ms,
    });
  } catch (err) {
    logger.error({ err, paths: args.paths }, 'Failed to reindex files');
    return error(err instanceof Error ? err.message : 'Unknown error');
  }
}

// ============================================================================
// reindex_directory
// ============================================================================

interface ReindexDirectoryArgs {
  path: string;
  recursive?: boolean;
  force?: boolean;
}

export async function handleReindexDirectory(args: ReindexDirectoryArgs): Promise<ToolResult> {
  if (!args.path) {
    return error('path is required');
  }

  try {
    const result = await indexDirectory(args.path, {
      recursive: args.recursive ?? true,
      force: args.force ?? false,
    });

    return success({
      indexed: result.indexed,
      skipped: result.skipped,
      components_found: result.components_found,
      functions_found: result.functions_found,
      errors: result.errors,
      duration_ms: result.duration_ms,
    });
  } catch (err) {
    logger.error({ err, path: args.path }, 'Failed to reindex directory');
    return error(err instanceof Error ? err.message : 'Unknown error');
  }
}

// ============================================================================
// reindex_project
// ============================================================================

interface ReindexProjectArgs {
  force?: boolean;
}

export async function handleReindexProject(args: ReindexProjectArgs): Promise<ToolResult> {
  try {
    const result = await indexProject({ force: args.force ?? false });

    return success({
      indexed: result.indexed,
      skipped: result.skipped,
      components_found: result.components_found,
      functions_found: result.functions_found,
      errors: result.errors,
      duration_ms: result.duration_ms,
    });
  } catch (err) {
    logger.error({ err }, 'Failed to reindex project');
    return error(err instanceof Error ? err.message : 'Unknown error');
  }
}

// ============================================================================
// get_component
// ============================================================================

interface GetComponentArgs {
  name: string;
  file_path?: string;
}

/**
 * V3: Component info - structural metadata only, no AI summaries
 */
interface ComponentInfo {
  name: string;
  file: string;
  relative_path: string;
  type: string;
  isServerComponent: boolean;
  isDefaultExport: boolean;
  lineStart: number | null;
  lineEnd: number | null;
  lineCount: number;
  propsInterface: string | null;
  hooksUsed: string[];
  componentsRendered: string[];
}

export async function handleGetComponent(args: GetComponentArgs): Promise<ToolResult> {
  if (!args.name) {
    return error('name is required');
  }

  try {
    const component = await getComponentWithFile(args.name, args.file_path);

    if (!component) {
      return error(`Component "${args.name}" not found`);
    }

    // Parse AST data
    const astData = typeof component.ast_data === 'string'
      ? JSON.parse(component.ast_data)
      : component.ast_data;

    // Calculate line count
    const lineCount = (component.line_start && component.line_end)
      ? component.line_end - component.line_start + 1
      : 0;

    // V3: Structural metadata only, no AI summaries
    const result: ComponentInfo = {
      name: component.name,
      file: component.file_path,
      relative_path: component.relative_path,
      type: component.component_type,
      isServerComponent: component.is_server_component,
      isDefaultExport: component.is_default_export,
      lineStart: component.line_start,
      lineEnd: component.line_end,
      lineCount,
      propsInterface: component.props_interface,
      hooksUsed: (astData?.hooks ?? []).map((h: { name: string }) => h.name),
      componentsRendered: astData?.renders ?? [],
    };

    return success(result);
  } catch (err) {
    logger.error({ err, name: args.name }, 'Failed to get component');
    return error(err instanceof Error ? err.message : 'Unknown error');
  }
}

// ============================================================================
// search_text (V3: renamed from search_code, no AI summaries)
// ============================================================================

interface SearchTextArgs {
  query: string;
  limit?: number;
  file_types?: string[];
}

export async function handleSearchText(args: SearchTextArgs): Promise<ToolResult> {
  if (!args.query) {
    return error('query is required');
  }

  const limit = args.limit ?? 10;

  try {
    // Search components (V3: no summary field)
    let componentSql = `
      SELECT c.name, c.component_type, c.line_start, f.relative_path,
             ts_rank(c.search_vector, plainto_tsquery('english', $1)) as rank
      FROM components c
      JOIN files f ON c.file_id = f.id
      WHERE c.search_vector @@ plainto_tsquery('english', $1)
    `;
    const componentParams: unknown[] = [args.query];

    if (args.file_types && args.file_types.length > 0) {
      componentSql += ` AND f.file_type = ANY($2)`;
      componentParams.push(args.file_types);
    }

    componentSql += ` ORDER BY rank DESC LIMIT $${componentParams.length + 1}`;
    componentParams.push(limit);

    const componentResults = await query<{
      name: string;
      component_type: string;
      line_start: number | null;
      relative_path: string;
      rank: number;
    }>(componentSql, componentParams);

    // Search functions (V3: no summary field)
    let functionSql = `
      SELECT fn.name, fn.function_type, fn.line_start, f.relative_path,
             ts_rank(fn.search_vector, plainto_tsquery('english', $1)) as rank
      FROM functions fn
      JOIN files f ON fn.file_id = f.id
      WHERE fn.search_vector @@ plainto_tsquery('english', $1)
    `;
    const functionParams: unknown[] = [args.query];

    if (args.file_types && args.file_types.length > 0) {
      functionSql += ` AND f.file_type = ANY($2)`;
      functionParams.push(args.file_types);
    }

    functionSql += ` ORDER BY rank DESC LIMIT $${functionParams.length + 1}`;
    functionParams.push(limit);

    const functionResults = await query<{
      name: string;
      function_type: string;
      line_start: number | null;
      relative_path: string;
      rank: number;
    }>(functionSql, functionParams);

    return success({
      components: componentResults.rows.map(r => ({
        name: r.name,
        type: r.component_type,
        file: r.relative_path,
        line: r.line_start,
        relevance: r.rank,
      })),
      functions: functionResults.rows.map(r => ({
        name: r.name,
        type: r.function_type,
        file: r.relative_path,
        line: r.line_start,
        relevance: r.rank,
      })),
      totalMatches: componentResults.rows.length + functionResults.rows.length,
    });
  } catch (err) {
    logger.error({ err, query: args.query }, 'Failed to search text');
    return error(err instanceof Error ? err.message : 'Unknown error');
  }
}

// ============================================================================
// search_fuzzy
// ============================================================================

interface SearchFuzzyArgs {
  name: string;
  entity_type?: 'component' | 'function' | 'type' | 'file';
  limit?: number;
}

export async function handleSearchFuzzy(args: SearchFuzzyArgs): Promise<ToolResult> {
  if (!args.name) {
    return error('name is required');
  }

  const limit = args.limit ?? 5;

  try {
    const results: Array<{
      name: string;
      type: string;
      file: string;
      similarity: number;
    }> = [];

    // Search by entity type or all
    if (!args.entity_type || args.entity_type === 'component') {
      const componentResults = await query<{
        name: string;
        component_type: string;
        relative_path: string;
        sim: number;
      }>(`
        SELECT c.name, c.component_type, f.relative_path,
               similarity(c.name, $1) as sim
        FROM components c
        JOIN files f ON c.file_id = f.id
        WHERE c.name % $1
        ORDER BY sim DESC
        LIMIT $2
      `, [args.name, limit]);

      for (const r of componentResults.rows) {
        results.push({
          name: r.name,
          type: `component:${r.component_type}`,
          file: r.relative_path,
          similarity: r.sim,
        });
      }
    }

    if (!args.entity_type || args.entity_type === 'function') {
      const functionResults = await query<{
        name: string;
        function_type: string;
        relative_path: string;
        sim: number;
      }>(`
        SELECT fn.name, fn.function_type, f.relative_path,
               similarity(fn.name, $1) as sim
        FROM functions fn
        JOIN files f ON fn.file_id = f.id
        WHERE fn.name % $1
        ORDER BY sim DESC
        LIMIT $2
      `, [args.name, limit]);

      for (const r of functionResults.rows) {
        results.push({
          name: r.name,
          type: `function:${r.function_type}`,
          file: r.relative_path,
          similarity: r.sim,
        });
      }
    }

    if (!args.entity_type || args.entity_type === 'type') {
      const typeResults = await query<{
        name: string;
        kind: string;
        relative_path: string;
        sim: number;
      }>(`
        SELECT t.name, t.kind, f.relative_path,
               similarity(t.name, $1) as sim
        FROM types t
        JOIN files f ON t.file_id = f.id
        WHERE t.name % $1
        ORDER BY sim DESC
        LIMIT $2
      `, [args.name, limit]);

      for (const r of typeResults.rows) {
        results.push({
          name: r.name,
          type: `type:${r.kind}`,
          file: r.relative_path,
          similarity: r.sim,
        });
      }
    }

    if (!args.entity_type || args.entity_type === 'file') {
      const fileResults = await query<{
        relative_path: string;
        file_type: string;
        sim: number;
      }>(`
        SELECT relative_path, file_type,
               similarity(relative_path, $1) as sim
        FROM files
        WHERE relative_path % $1
        ORDER BY sim DESC
        LIMIT $2
      `, [args.name, limit]);

      for (const r of fileResults.rows) {
        results.push({
          name: r.relative_path,
          type: `file:${r.file_type}`,
          file: r.relative_path,
          similarity: r.sim,
        });
      }
    }

    // Sort by similarity and limit
    results.sort((a, b) => b.similarity - a.similarity);

    return success({
      results: results.slice(0, limit),
    });
  } catch (err) {
    logger.error({ err, name: args.name }, 'Failed to fuzzy search');
    return error(err instanceof Error ? err.message : 'Unknown error');
  }
}

// ============================================================================
// get_imports
// ============================================================================

interface GetImportsArgs {
  file_path: string;
  depth?: number;
}

export async function handleGetImports(args: GetImportsArgs): Promise<ToolResult> {
  if (!args.file_path) {
    return error('file_path is required');
  }

  try {
    const absolutePath = path.isAbsolute(args.file_path)
      ? args.file_path
      : path.join(WORKSPACE, args.file_path);

    const file = await getFileByPath(absolutePath);
    if (!file) {
      return error(`File not found: ${args.file_path}`);
    }

    const imports = await getImportsByFileId(file.id);

    // Parse imported_names if it's a string
    const formattedImports = imports.map(imp => {
      const names = typeof imp.imported_names === 'string'
        ? JSON.parse(imp.imported_names)
        : imp.imported_names;

      return {
        path: imp.target_path,
        type: imp.import_type,
        names: names,
        isTypeOnly: imp.is_type_only,
        line: imp.line_number,
        isInternal: imp.target_file_id !== null,
      };
    });

    return success({
      file: args.file_path,
      imports: formattedImports,
    });
  } catch (err) {
    logger.error({ err, file: args.file_path }, 'Failed to get imports');
    return error(err instanceof Error ? err.message : 'Unknown error');
  }
}

// ============================================================================
// get_dependents
// ============================================================================

interface GetDependentsArgs {
  file_path: string;
  depth?: number;
}

export async function handleGetDependents(args: GetDependentsArgs): Promise<ToolResult> {
  if (!args.file_path) {
    return error('file_path is required');
  }

  try {
    const absolutePath = path.isAbsolute(args.file_path)
      ? args.file_path
      : path.join(WORKSPACE, args.file_path);

    const file = await getFileByPath(absolutePath);
    if (!file) {
      return error(`File not found: ${args.file_path}`);
    }

    const dependents = await getDependents(file.id);

    return success({
      file: args.file_path,
      dependents: dependents.map(d => ({
        path: d.relative_path,
        type: d.file_type,
        isServerComponent: d.is_server_component,
      })),
      count: dependents.length,
    });
  } catch (err) {
    logger.error({ err, file: args.file_path }, 'Failed to get dependents');
    return error(err instanceof Error ? err.message : 'Unknown error');
  }
}

// ============================================================================
// V3 Phase 2: Structural Tools
// ============================================================================

interface GetFunctionArgs {
  name: string;
  file_path?: string;
}

export async function handleGetFunction(args: GetFunctionArgs): Promise<ToolResult> {
  if (!args.name) {
    return error('name is required');
  }

  try {
    const { getFunctionWithFile } = await import('../db/queries/files.js');
    const fn = await getFunctionWithFile(args.name, args.file_path);

    if (!fn) {
      return error(`Function "${args.name}" not found`);
    }

    // Parse parameters if needed
    const parameters = typeof fn.parameters === 'string'
      ? JSON.parse(fn.parameters)
      : fn.parameters;

    // Parse AST data
    const astData = typeof fn.ast_data === 'string'
      ? JSON.parse(fn.ast_data)
      : fn.ast_data;

    // Calculate line count
    const lineCount = (fn.line_start && fn.line_end)
      ? fn.line_end - fn.line_start + 1
      : 0;

    return success({
      name: fn.name,
      file: fn.file_path,
      relativePath: fn.relative_path,
      type: fn.function_type,
      isExported: fn.is_exported,
      isAsync: fn.is_async,
      parameters: parameters ?? [],
      returnType: fn.return_type,
      lineStart: fn.line_start,
      lineEnd: fn.line_end,
      lineCount,
      callsTo: astData?.calls ?? [],
    });
  } catch (err) {
    logger.error({ err, name: args.name }, 'Failed to get function');
    return error(err instanceof Error ? err.message : 'Unknown error');
  }
}

interface GetFileMetadataArgs {
  file_path: string;
}

export async function handleGetFileMetadata(args: GetFileMetadataArgs): Promise<ToolResult> {
  if (!args.file_path) {
    return error('file_path is required');
  }

  try {
    const absolutePath = path.isAbsolute(args.file_path)
      ? args.file_path
      : path.join(WORKSPACE, args.file_path);

    const { getFileMetadata } = await import('../db/queries/files.js');
    const metadata = await getFileMetadata(absolutePath);

    if (!metadata) {
      return error(`File not found: ${args.file_path}`);
    }

    return success({
      path: metadata.file.path,
      relativePath: metadata.file.relative_path,
      fileType: metadata.file.file_type,
      lineCount: metadata.file.loc,
      lastIndexed: metadata.file.last_indexed.toISOString(),
      isServerComponent: metadata.file.is_server_component,
      hasUseClient: metadata.file.has_use_client,
      hasUseServer: metadata.file.has_use_server,
      componentCount: metadata.componentCount,
      functionCount: metadata.functionCount,
      typeCount: metadata.typeCount,
      directImportsCount: metadata.directImportsCount,
      importedByCount: metadata.importedByCount,
    });
  } catch (err) {
    logger.error({ err, file: args.file_path }, 'Failed to get file metadata');
    return error(err instanceof Error ? err.message : 'Unknown error');
  }
}

interface ListExportsArgs {
  file_path: string;
}

export async function handleListExports(args: ListExportsArgs): Promise<ToolResult> {
  if (!args.file_path) {
    return error('file_path is required');
  }

  try {
    const absolutePath = path.isAbsolute(args.file_path)
      ? args.file_path
      : path.join(WORKSPACE, args.file_path);

    const file = await getFileByPath(absolutePath);
    if (!file) {
      return error(`File not found: ${args.file_path}`);
    }

    const { getExportsWithTypes } = await import('../db/queries/files.js');
    const exports = await getExportsWithTypes(file.id);

    return success({
      file: args.file_path,
      exports: exports.map(exp => ({
        name: exp.name,
        type: exp.entity_type,
        isDefault: exp.export_type === 'default',
        lineNumber: exp.line_number,
      })),
      totalExports: exports.length,
    });
  } catch (err) {
    logger.error({ err, file: args.file_path }, 'Failed to list exports');
    return error(err instanceof Error ? err.message : 'Unknown error');
  }
}

export async function handleGetConfig(): Promise<ToolResult> {
  try {
    const { getMetadata } = await import('../db/queries/files.js');
    const schemaVersion = await getMetadata('schema_version');

    // Mask the database password
    const dbUrl = process.env['DATABASE_URL'] || '';
    const maskedDbUrl = dbUrl.replace(/:[^:@]+@/, ':****@');

    return success({
      workspace: WORKSPACE,
      databaseUrl: maskedDbUrl,
      ollamaHost: OLLAMA_HOST,
      embeddingModel: process.env['EMBEDDING_MODEL'] || 'nomic-embed-text',
      aggregationModel: process.env['AGGREGATION_MODEL'] || 'qwen2.5-coder:7b',
      schemaVersion: schemaVersion ?? '3.0',
    });
  } catch (err) {
    logger.error({ err }, 'Failed to get config');
    return error(err instanceof Error ? err.message : 'Unknown error');
  }
}

// ============================================================================
// V3 Phase 3: Graph Tools
// ============================================================================

interface FindImportChainArgs {
  from_file: string;
  to_file: string;
  max_depth?: number;
}

export async function handleFindImportChain(args: FindImportChainArgs): Promise<ToolResult> {
  if (!args.from_file || !args.to_file) {
    return error('from_file and to_file are required');
  }

  try {
    const fromPath = path.isAbsolute(args.from_file)
      ? args.from_file
      : path.join(WORKSPACE, args.from_file);
    const toPath = path.isAbsolute(args.to_file)
      ? args.to_file
      : path.join(WORKSPACE, args.to_file);

    const { findImportPath } = await import('../db/queries/files.js');
    const paths = await findImportPath(fromPath, toPath, args.max_depth ?? 10);

    if (paths.length === 0) {
      return success({
        found: false,
        paths: [],
        shortestPath: [],
        shortestLength: 0,
      });
    }

    // Paths are already sorted by depth from SQL
    const shortestPath = paths[0]?.path ?? [];

    return success({
      found: true,
      paths: paths.map(p => p.path),
      shortestPath,
      shortestLength: paths[0]?.depth ?? 0,
    });
  } catch (err) {
    logger.error({ err }, 'Failed to find import chain');
    return error(err instanceof Error ? err.message : 'Unknown error');
  }
}

interface FindCircularDepsArgs {
  scope?: string;
  max_cycle_length?: number;
}

export async function handleFindCircularDeps(args: FindCircularDepsArgs): Promise<ToolResult> {
  try {
    const { findCircularDeps } = await import('../db/queries/files.js');
    const cycles = await findCircularDeps(args.max_cycle_length ?? 6);

    // Get unique affected files
    const affectedFiles = new Set<string>();
    for (const cycle of cycles) {
      for (const file of cycle.cycle) {
        affectedFiles.add(file);
      }
    }

    // Filter by scope if provided
    let filteredCycles = cycles;
    if (args.scope) {
      const scopePath = path.isAbsolute(args.scope)
        ? args.scope
        : path.join(WORKSPACE, args.scope);
      filteredCycles = cycles.filter(c =>
        c.cycle.some(f => f.startsWith(scopePath))
      );
    }

    return success({
      cycles: filteredCycles.map(c => ({
        files: c.cycle,
        length: c.length,
      })),
      totalCycles: filteredCycles.length,
      affectedFiles: Array.from(affectedFiles),
    });
  } catch (err) {
    logger.error({ err }, 'Failed to find circular dependencies');
    return error(err instanceof Error ? err.message : 'Unknown error');
  }
}

interface GetRenderTreeArgs {
  entry_point: string;
  max_depth?: number;
}

export async function handleGetRenderTree(args: GetRenderTreeArgs): Promise<ToolResult> {
  if (!args.entry_point) {
    return error('entry_point is required');
  }

  try {
    const { getRenderTree } = await import('../db/queries/files.js');
    const rows = await getRenderTree(args.entry_point, args.max_depth ?? 5);

    if (rows.length === 0) {
      return error(`Component "${args.entry_point}" not found or has no render tree`);
    }

    // Build tree structure from flat rows
    interface TreeNode {
      name: string;
      file: string;
      isConditional: boolean;
      children: TreeNode[];
    }

    const nodeMap = new Map<string, TreeNode>();
    let root: TreeNode | null = null;

    // First pass: create all nodes
    for (const row of rows) {
      nodeMap.set(row.component_name, {
        name: row.component_name,
        file: row.file_path,
        isConditional: row.is_conditional,
        children: [],
      });
    }

    // Second pass: build tree
    for (const row of rows) {
      const node = nodeMap.get(row.component_name)!;
      if (row.parent_name === null) {
        root = node;
      } else {
        const parent = nodeMap.get(row.parent_name);
        if (parent) {
          parent.children.push(node);
        }
      }
    }

    // Calculate stats
    const stats = {
      totalComponents: rows.length,
      maxDepth: Math.max(...rows.map(r => r.depth)),
      serverComponents: 0, // Would need to join with components table
      clientComponents: 0,
    };

    return success({
      tree: root,
      stats,
    });
  } catch (err) {
    logger.error({ err }, 'Failed to get render tree');
    return error(err instanceof Error ? err.message : 'Unknown error');
  }
}

interface GetReverseDepsArgs {
  file_path: string;
  depth?: number;
}

export async function handleGetReverseDeps(args: GetReverseDepsArgs): Promise<ToolResult> {
  if (!args.file_path) {
    return error('file_path is required');
  }

  try {
    const absolutePath = path.isAbsolute(args.file_path)
      ? args.file_path
      : path.join(WORKSPACE, args.file_path);

    const { findDependentsRecursive } = await import('../db/queries/files.js');
    const dependents = await findDependentsRecursive(absolutePath, args.depth ?? 3);

    return success({
      file: args.file_path,
      dependents: dependents.map(d => ({
        file: d.dependent_path,
        depth: d.depth,
      })),
      totalDependents: dependents.length,
    });
  } catch (err) {
    logger.error({ err }, 'Failed to get reverse dependencies');
    return error(err instanceof Error ? err.message : 'Unknown error');
  }
}

// ============================================================================
// V3 Phase 4: Semantic Search
// ============================================================================

interface SearchSemanticArgs {
  query: string;
  entity_type?: 'file' | 'component' | 'function';
  limit?: number;
}

export async function handleSearchSemantic(args: SearchSemanticArgs): Promise<ToolResult> {
  if (!args.query) {
    return error('query is required');
  }

  try {
    const { getOllamaService } = await import('../services/ollama.js');
    const ollama = getOllamaService();

    // Check if Ollama is available
    const health = await ollama.checkHealth();
    if (!health.available) {
      return error(`Ollama not available: ${health.error}. Semantic search requires Ollama.`);
    }

    // Generate embedding for query
    const queryEmbedding = await ollama.generateEmbedding(args.query);

    // Search using SQL function
    const result = await query<{
      entity_type: string;
      entity_id: number;
      chunk_type: string;
      similarity: number;
    }>(`
      SELECT * FROM search_similar($1, $2, $3, 0.5)
    `, [
      `[${queryEmbedding.join(',')}]`,
      args.entity_type ?? null,
      args.limit ?? 10,
    ]);

    // Fetch entity details
    const results: Array<{
      name: string;
      type: string;
      file: string;
      similarity: number;
    }> = [];

    for (const row of result.rows) {
      if (row.entity_type === 'file') {
        const file = await query<{ relative_path: string }>(
          'SELECT relative_path FROM files WHERE id = $1',
          [row.entity_id]
        );
        if (file.rows[0]) {
          results.push({
            name: file.rows[0].relative_path,
            type: 'file',
            file: file.rows[0].relative_path,
            similarity: row.similarity,
          });
        }
      } else if (row.entity_type === 'component') {
        const comp = await query<{ name: string; relative_path: string }>(
          `SELECT c.name, f.relative_path FROM components c
           JOIN files f ON c.file_id = f.id WHERE c.id = $1`,
          [row.entity_id]
        );
        if (comp.rows[0]) {
          results.push({
            name: comp.rows[0].name,
            type: 'component',
            file: comp.rows[0].relative_path,
            similarity: row.similarity,
          });
        }
      } else if (row.entity_type === 'function') {
        const fn = await query<{ name: string; relative_path: string }>(
          `SELECT fn.name, f.relative_path FROM functions fn
           JOIN files f ON fn.file_id = f.id WHERE fn.id = $1`,
          [row.entity_id]
        );
        if (fn.rows[0]) {
          results.push({
            name: fn.rows[0].name,
            type: 'function',
            file: fn.rows[0].relative_path,
            similarity: row.similarity,
          });
        }
      }
    }

    return success({ results });
  } catch (err) {
    logger.error({ err }, 'Failed to perform semantic search');
    return error(err instanceof Error ? err.message : 'Unknown error');
  }
}

// ============================================================================
// V3 Phase 5: Aggregation Tools
// ============================================================================

interface AnalyzeUsageArgs {
  target: string;
  target_type: 'hook' | 'component' | 'function' | 'type' | 'constant';
  scope?: string;
}

export async function handleAnalyzeUsage(args: AnalyzeUsageArgs): Promise<ToolResult> {
  if (!args.target || !args.target_type) {
    return error('target and target_type are required');
  }

  try {
    const { getOllamaService } = await import('../services/ollama.js');
    const ollama = getOllamaService();

    // Check if Ollama is available
    const health = await ollama.checkHealth();
    if (!health.available) {
      return error(`Ollama not available: ${health.error}. Aggregation tools require Ollama.`);
    }

    const { getAggregationService } = await import('../services/aggregation.js');
    const aggregation = getAggregationService();

    const result = await aggregation.analyzeUsage(args.target, args.target_type, args.scope);

    return success(result);
  } catch (err) {
    logger.error({ err }, 'Failed to analyze usage');
    return error(err instanceof Error ? err.message : 'Unknown error');
  }
}

interface AnalyzeImpactArgs {
  change_type: 'rename' | 'modify_signature' | 'change_type' | 'remove';
  target: string;
  from?: string;
  to?: string;
  description?: string;
}

export async function handleAnalyzeImpact(args: AnalyzeImpactArgs): Promise<ToolResult> {
  if (!args.change_type || !args.target) {
    return error('change_type and target are required');
  }

  try {
    const { getOllamaService } = await import('../services/ollama.js');
    const ollama = getOllamaService();

    const health = await ollama.checkHealth();
    if (!health.available) {
      return error(`Ollama not available: ${health.error}. Aggregation tools require Ollama.`);
    }

    const { getAggregationService } = await import('../services/aggregation.js');
    const aggregation = getAggregationService();

    const change: {
      type: 'rename' | 'modify_signature' | 'remove' | 'change_type';
      target: string;
      from?: string;
      to?: string;
      description?: string;
    } = {
      type: args.change_type,
      target: args.target,
    };
    if (args.from !== undefined) change.from = args.from;
    if (args.to !== undefined) change.to = args.to;
    if (args.description !== undefined) change.description = args.description;

    const result = await aggregation.analyzeImpact(change);

    return success(result);
  } catch (err) {
    logger.error({ err }, 'Failed to analyze impact');
    return error(err instanceof Error ? err.message : 'Unknown error');
  }
}

interface AnalyzeConsistencyArgs {
  pattern: string;
  scope?: string;
  example_code?: string;
}

export async function handleAnalyzeConsistency(args: AnalyzeConsistencyArgs): Promise<ToolResult> {
  if (!args.pattern) {
    return error('pattern is required');
  }

  try {
    const { getOllamaService } = await import('../services/ollama.js');
    const ollama = getOllamaService();

    const health = await ollama.checkHealth();
    if (!health.available) {
      return error(`Ollama not available: ${health.error}. Aggregation tools require Ollama.`);
    }

    const { getAggregationService } = await import('../services/aggregation.js');
    const aggregation = getAggregationService();

    const result = await aggregation.analyzeConsistency(
      args.pattern,
      args.scope,
      args.example_code
    );

    return success(result);
  } catch (err) {
    logger.error({ err }, 'Failed to analyze consistency');
    return error(err instanceof Error ? err.message : 'Unknown error');
  }
}

interface AnalyzeErrorArgs {
  error: string;
  stack_trace?: string;
  context?: {
    route?: string;
    action?: string;
    component?: string;
  };
}

export async function handleAnalyzeError(args: AnalyzeErrorArgs): Promise<ToolResult> {
  if (!args.error) {
    return error('error message is required');
  }

  try {
    const { getOllamaService } = await import('../services/ollama.js');
    const ollama = getOllamaService();

    const health = await ollama.checkHealth();
    if (!health.available) {
      return error(`Ollama not available: ${health.error}. Aggregation tools require Ollama.`);
    }

    const { getAggregationService } = await import('../services/aggregation.js');
    const aggregation = getAggregationService();

    const result = await aggregation.analyzeError(
      args.error,
      args.stack_trace,
      args.context
    );

    return success(result);
  } catch (err) {
    logger.error({ err }, 'Failed to analyze error');
    return error(err instanceof Error ? err.message : 'Unknown error');
  }
}

interface QueryCodebaseArgs {
  question: string;
  scope?: string;
  max_files?: number;
}

export async function handleQueryCodebase(args: QueryCodebaseArgs): Promise<ToolResult> {
  if (!args.question) {
    return error('question is required');
  }

  try {
    const { getOllamaService } = await import('../services/ollama.js');
    const ollama = getOllamaService();

    const health = await ollama.checkHealth();
    if (!health.available) {
      return error(`Ollama not available: ${health.error}. Aggregation tools require Ollama.`);
    }

    const { getAggregationService } = await import('../services/aggregation.js');
    const aggregation = getAggregationService();

    const result = await aggregation.queryCodebase(
      args.question,
      args.scope,
      args.max_files
    );

    return success(result);
  } catch (err) {
    logger.error({ err }, 'Failed to query codebase');
    return error(err instanceof Error ? err.message : 'Unknown error');
  }
}

// ============================================================================
// analyze_change_impact (V4 Flagship Tool)
// ============================================================================

interface AnalyzeChangeImpactArgs {
  target_file: string;
  change_type: string;
  target_export: string;
  change_details?: {
    from?: string;
    to?: string;
  };
}

export async function handleAnalyzeChangeImpact(args: AnalyzeChangeImpactArgs): Promise<ToolResult> {
  if (!args.target_file || !args.change_type || !args.target_export) {
    return error('target_file, change_type, and target_export are required');
  }

  try {
    const { analyzeChangeImpact } = await import('./impact-analysis.js');

    const changeDetails = args.change_details ? {
      from: args.change_details.from,
      to: args.change_details.to,
    } : undefined;

    const result = await analyzeChangeImpact({
      target_file: args.target_file,
      change_type: args.change_type as import('./schema/impact-analysis.js').ChangeType,
      target_export: args.target_export,
      change_details: changeDetails,
    });

    return success(result);
  } catch (err) {
    logger.error({ err }, 'Failed to analyze change impact');
    return error(err instanceof Error ? err.message : 'Unknown error');
  }
}

/**
 * Tool handler dispatch
 * V4: 25 tools total
 */
export async function handleTool(name: string, args: unknown): Promise<ToolResult> {
  switch (name) {
    // Utility tools
    case 'health_check':
      return handleHealthCheck();
    case 'get_config':
      return handleGetConfig();

    // Indexing tools
    case 'index_status':
      return handleIndexStatus();
    case 'reindex_files':
      return handleReindexFiles(args as ReindexFilesArgs);
    case 'reindex_directory':
      return handleReindexDirectory(args as ReindexDirectoryArgs);
    case 'reindex_project':
      return handleReindexProject(args as ReindexProjectArgs);

    // Structural tools
    case 'get_component':
      return handleGetComponent(args as GetComponentArgs);
    case 'get_function':
      return handleGetFunction(args as GetFunctionArgs);
    case 'get_imports':
      return handleGetImports(args as GetImportsArgs);
    case 'get_dependents':
      return handleGetDependents(args as GetDependentsArgs);
    case 'get_file_metadata':
      return handleGetFileMetadata(args as GetFileMetadataArgs);
    case 'list_exports':
      return handleListExports(args as ListExportsArgs);

    // Graph tools
    case 'find_import_chain':
      return handleFindImportChain(args as FindImportChainArgs);
    case 'find_circular_deps':
      return handleFindCircularDeps(args as FindCircularDepsArgs);
    case 'get_render_tree':
      return handleGetRenderTree(args as GetRenderTreeArgs);
    case 'get_reverse_deps':
      return handleGetReverseDeps(args as GetReverseDepsArgs);

    // Search tools
    case 'search_text':
      return handleSearchText(args as SearchTextArgs);
    case 'search_fuzzy':
      return handleSearchFuzzy(args as SearchFuzzyArgs);
    case 'search_semantic':
      return handleSearchSemantic(args as SearchSemanticArgs);

    // Aggregation tools (require Ollama)
    case 'analyze_usage':
      return handleAnalyzeUsage(args as AnalyzeUsageArgs);
    case 'analyze_impact':
      return handleAnalyzeImpact(args as AnalyzeImpactArgs);
    case 'analyze_consistency':
      return handleAnalyzeConsistency(args as AnalyzeConsistencyArgs);
    case 'analyze_error':
      return handleAnalyzeError(args as AnalyzeErrorArgs);
    case 'query_codebase':
      return handleQueryCodebase(args as QueryCodebaseArgs);

    // V4 Impact Analysis (Flagship tool)
    case 'analyze_change_impact':
      return handleAnalyzeChangeImpact(args as AnalyzeChangeImpactArgs);

    default:
      return error(`Unknown tool: ${name}`);
  }
}
