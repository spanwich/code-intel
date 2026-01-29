/**
 * Indexing Orchestration Service
 *
 * V4 Multi-Pass Indexing:
 * - Pass 1: AST Parsing (structural metadata)
 * - Pass 2: Semantic Extraction (qwen-powered)
 * - Pass 3: Validation (automated + Claude)
 * - Pass 4: Relationship Building (cross-file resolution)
 *
 * Features:
 * - Checkpoint/resume for long runs
 * - Incremental reindexing
 * - Progress reporting
 * - Fallback modes (--skip-semantic, --skip-claude-validation)
 */

import { readFile, stat, writeFile, unlink, access } from 'fs/promises';
import { createHash } from 'crypto';
import { glob } from 'glob';
import path from 'path';
import { createLogger } from '../utils/logger.js';
import { parseFile } from './parser.js';
import {
  upsertFile,
  upsertComponent,
  upsertFunction,
  upsertType,
  insertImport,
  insertExport,
  getFileByPath,
  needsReindex,
  clearFileData,
  setMetadata,
  upsertEmbedding,
  hasEmbedding,
  insertRenderEdge,
  getComponentIdByName,
} from '../db/queries/files.js';
import { getOllamaService } from './ollama.js';
import type {
  ComponentInsert,
  FunctionInsert,
  ImportInsert,
  ExportInsert,
} from '../db/types.js';

const logger = createLogger('indexer');

// Configuration from environment
const WORKSPACE = process.env['WORKSPACE'] || '/workspace';
const MAX_FILE_SIZE_KB = parseInt(process.env['MAX_FILE_SIZE_KB'] || '500', 10);
const INDEX_EXTENSIONS = (process.env['INDEX_EXTENSIONS'] || '.ts,.tsx,.js,.jsx,.mjs,.cjs').split(',');
const IGNORE_PATTERNS = (process.env['IGNORE_PATTERNS'] || 'node_modules,.next,dist,build,.git,coverage,*.min.js,*.bundle.js').split(',');
const GENERATE_EMBEDDINGS = process.env['GENERATE_EMBEDDINGS'] !== 'false';
const CHECKPOINT_FILE = '.code-intel-checkpoint.json';
const CHECKPOINT_INTERVAL = 10; // Save checkpoint every N files

// =============================================================================
// TYPES
// =============================================================================

/**
 * Indexing phase
 */
export type IndexPhase = 'ast' | 'semantic' | 'validation' | 'relationships' | 'complete';

/**
 * Checkpoint for resume support
 */
export interface IndexingCheckpoint {
  phase: IndexPhase;
  completedFiles: string[];
  currentFile: string | null;
  startedAt: string;
  lastUpdated: string;
  errors: Array<{ file: string; error: string }>;
  options: IndexOptions;
  stats: {
    totalFiles: number;
    astCompleted: number;
    semanticCompleted: number;
    validationCompleted: number;
  };
}

/**
 * Indexing options
 */
export interface IndexOptions {
  force?: boolean;
  skipSemantic?: boolean;
  skipClaudeValidation?: boolean;
  skipRelationships?: boolean;
  singleFile?: string;
  concurrency?: number;
  onProgress?: (progress: IndexProgress) => void;
}

/**
 * Progress report
 */
export interface IndexProgress {
  phase: IndexPhase;
  current: number;
  total: number;
  currentFile: string;
  percentComplete: number;
  estimatedRemainingMs: number | null;
  errors: number;
}

/**
 * Result of indexing operation
 */
export interface IndexResult {
  indexed: number;
  skipped: number;
  components_found: number;
  functions_found: number;
  types_found: number;
  imports_found: number;
  semantic_extracted: number;
  validated: number;
  relationships_built: boolean;
  errors: Array<{ path: string; error: string }>;
  duration_ms: number;
  phases: {
    ast_ms: number;
    semantic_ms: number;
    validation_ms: number;
    relationships_ms: number;
  };
}

// =============================================================================
// CHECKPOINT MANAGEMENT
// =============================================================================

/**
 * Load checkpoint from file
 */
async function loadCheckpoint(): Promise<IndexingCheckpoint | null> {
  try {
    await access(CHECKPOINT_FILE);
    const content = await readFile(CHECKPOINT_FILE, 'utf-8');
    return JSON.parse(content) as IndexingCheckpoint;
  } catch {
    return null;
  }
}

/**
 * Save checkpoint to file
 */
async function saveCheckpoint(checkpoint: IndexingCheckpoint): Promise<void> {
  checkpoint.lastUpdated = new Date().toISOString();
  await writeFile(CHECKPOINT_FILE, JSON.stringify(checkpoint, null, 2));
}

/**
 * Delete checkpoint file
 */
async function deleteCheckpoint(): Promise<void> {
  try {
    await unlink(CHECKPOINT_FILE);
  } catch {
    // Ignore if file doesn't exist
  }
}

/**
 * Create initial checkpoint
 */
function createCheckpoint(
  totalFiles: number,
  options: IndexOptions
): IndexingCheckpoint {
  return {
    phase: 'ast',
    completedFiles: [],
    currentFile: null,
    startedAt: new Date().toISOString(),
    lastUpdated: new Date().toISOString(),
    errors: [],
    options,
    stats: {
      totalFiles,
      astCompleted: 0,
      semanticCompleted: 0,
      validationCompleted: 0,
    },
  };
}

// =============================================================================
// PASS 1: AST PARSING
// =============================================================================

/**
 * Index specific files (Pass 1: AST)
 */
export async function indexFiles(
  filePaths: string[],
  options?: { force?: boolean }
): Promise<IndexResult> {
  const startTime = Date.now();
  const result: IndexResult = {
    indexed: 0,
    skipped: 0,
    components_found: 0,
    functions_found: 0,
    types_found: 0,
    imports_found: 0,
    semantic_extracted: 0,
    validated: 0,
    relationships_built: false,
    errors: [],
    duration_ms: 0,
    phases: { ast_ms: 0, semantic_ms: 0, validation_ms: 0, relationships_ms: 0 },
  };

  for (const filePath of filePaths) {
    try {
      const absolutePath = path.isAbsolute(filePath)
        ? filePath
        : path.join(WORKSPACE, filePath);

      const indexResult = await indexSingleFile(absolutePath, options?.force ?? false);

      if (indexResult.indexed) {
        result.indexed++;
        result.components_found += indexResult.components;
        result.functions_found += indexResult.functions;
        result.types_found += indexResult.types;
        result.imports_found += indexResult.imports;
      } else {
        result.skipped++;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      logger.error({ filePath, error: message }, 'Failed to index file');
      result.errors.push({ path: filePath, error: message });
    }
  }

  result.duration_ms = Date.now() - startTime;
  result.phases.ast_ms = result.duration_ms;
  return result;
}

/**
 * Index a single file (Pass 1: AST only)
 */
async function indexSingleFile(
  absolutePath: string,
  force: boolean
): Promise<{
  indexed: boolean;
  fileId: number | null;
  components: number;
  functions: number;
  types: number;
  imports: number;
}> {
  // Check file exists and get stats
  const stats = await stat(absolutePath);

  // Skip large files
  const fileSizeKb = stats.size / 1024;
  if (fileSizeKb > MAX_FILE_SIZE_KB) {
    logger.debug({ path: absolutePath, sizeKb: fileSizeKb }, 'Skipping large file');
    return { indexed: false, fileId: null, components: 0, functions: 0, types: 0, imports: 0 };
  }

  // Read file content
  const content = await readFile(absolutePath, 'utf-8');

  // Calculate hash
  const hash = createHash('sha256').update(content).digest('hex');

  // Check if reindex is needed
  if (!force && !(await needsReindex(absolutePath, hash))) {
    logger.debug({ path: absolutePath }, 'File unchanged, skipping');
    return { indexed: false, fileId: null, components: 0, functions: 0, types: 0, imports: 0 };
  }

  logger.info({ path: absolutePath }, 'Indexing file');

  // Parse the file
  const parsed = parseFile(absolutePath, content);

  // Calculate relative path
  const relativePath = absolutePath.startsWith(WORKSPACE)
    ? absolutePath.slice(WORKSPACE.length + 1)
    : absolutePath;

  // Upsert file record
  const fileRecord = await upsertFile({
    path: absolutePath,
    relative_path: relativePath,
    hash,
    file_type: parsed.fileType,
    is_server_component: parsed.isServerComponent,
    has_use_client: parsed.hasUseClient,
    has_use_server: parsed.hasUseServer,
    loc: parsed.loc,
  });

  // Clear existing data for this file (for clean reindex)
  await clearFileData(fileRecord.id);

  // Index components
  for (const component of parsed.components) {
    const componentInsert: ComponentInsert = {
      file_id: fileRecord.id,
      name: component.name,
      component_type: component.componentType,
      is_default_export: component.isDefaultExport,
      is_server_component: component.isServerComponent,
      line_start: component.lineStart,
      line_end: component.lineEnd,
      ast_data: component.astData,
    };
    if (component.propsInterface !== null) {
      componentInsert.props_interface = component.propsInterface;
    }
    await upsertComponent(componentInsert);
  }

  // Index functions
  for (const fn of parsed.functions) {
    const fnInsert: FunctionInsert = {
      file_id: fileRecord.id,
      name: fn.name,
      function_type: fn.functionType,
      is_exported: fn.isExported,
      is_async: fn.isAsync,
      parameters: fn.parameters,
      line_start: fn.lineStart,
      line_end: fn.lineEnd,
      ast_data: fn.astData,
    };
    if (fn.returnType !== null) {
      fnInsert.return_type = fn.returnType;
    }
    await upsertFunction(fnInsert);
  }

  // Index types
  for (const type of parsed.types) {
    await upsertType({
      file_id: fileRecord.id,
      name: type.name,
      kind: type.kind,
      definition: type.definition,
      is_exported: type.isExported,
      properties: type.properties,
    });
  }

  // Index imports
  for (const imp of parsed.imports) {
    const targetFileId = await resolveImportTarget(absolutePath, imp.targetPath);

    const importInsert: ImportInsert = {
      source_file_id: fileRecord.id,
      target_path: imp.targetPath,
      import_type: imp.importType,
      imported_names: imp.importedNames,
      is_type_only: imp.isTypeOnly,
      line_number: imp.lineNumber,
    };
    if (targetFileId !== null) {
      importInsert.target_file_id = targetFileId;
    }
    await insertImport(importInsert);
  }

  // Index exports
  for (const exp of parsed.exports) {
    const exportInsert: ExportInsert = {
      file_id: fileRecord.id,
      name: exp.name,
      export_type: exp.exportType,
      line_number: exp.lineNumber,
    };
    if (exp.localName !== null) {
      exportInsert.local_name = exp.localName;
    }
    if (exp.sourcePath !== null) {
      exportInsert.source_path = exp.sourcePath;
    }
    await insertExport(exportInsert);
  }

  // Generate embeddings if enabled
  if (GENERATE_EMBEDDINGS) {
    await generateEmbeddingsForFile(fileRecord.id, content, parsed.components);
  }

  // Populate render_edges from component AST data
  await populateRenderEdges(fileRecord.id, parsed.components);

  return {
    indexed: true,
    fileId: fileRecord.id,
    components: parsed.components.length,
    functions: parsed.functions.length,
    types: parsed.types.length,
    imports: parsed.imports.length,
  };
}

// =============================================================================
// V4 MULTI-PASS INDEXING
// =============================================================================

/**
 * Full V4 multi-pass index with checkpoint/resume support
 */
export async function indexProjectV4(options: IndexOptions = {}): Promise<IndexResult> {
  const startTime = Date.now();

  logger.info({ workspace: WORKSPACE, options }, 'Starting V4 multi-pass index');

  // Check for existing checkpoint
  let checkpoint = await loadCheckpoint();
  const isResuming = checkpoint !== null;

  if (isResuming) {
    logger.info({
      phase: checkpoint!.phase,
      completed: checkpoint!.completedFiles.length,
      total: checkpoint!.stats.totalFiles,
    }, 'Resuming from checkpoint');
  }

  // Get files to index
  const allFiles = options.singleFile
    ? [path.isAbsolute(options.singleFile) ? options.singleFile : path.join(WORKSPACE, options.singleFile)]
    : await getFilesToIndex();

  // Create or update checkpoint
  if (!checkpoint) {
    checkpoint = createCheckpoint(allFiles.length, options);
  }

  const result: IndexResult = {
    indexed: 0,
    skipped: 0,
    components_found: 0,
    functions_found: 0,
    types_found: 0,
    imports_found: 0,
    semantic_extracted: 0,
    validated: 0,
    relationships_built: false,
    errors: [],
    duration_ms: 0,
    phases: { ast_ms: 0, semantic_ms: 0, validation_ms: 0, relationships_ms: 0 },
  };

  try {
    // PASS 1: AST Parsing
    if (checkpoint.phase === 'ast') {
      const astStartTime = Date.now();
      await runAstPass(allFiles, checkpoint, result, options);
      result.phases.ast_ms = Date.now() - astStartTime;

      checkpoint.phase = options.skipSemantic ? 'relationships' : 'semantic';
      checkpoint.stats.astCompleted = result.indexed;
      await saveCheckpoint(checkpoint);
    }

    // PASS 2: Semantic Extraction
    if (checkpoint.phase === 'semantic' && !options.skipSemantic) {
      const semanticStartTime = Date.now();
      await runSemanticPass(allFiles, checkpoint, result, options);
      result.phases.semantic_ms = Date.now() - semanticStartTime;

      checkpoint.phase = options.skipClaudeValidation ? 'relationships' : 'validation';
      checkpoint.stats.semanticCompleted = result.semantic_extracted;
      await saveCheckpoint(checkpoint);
    }

    // PASS 3: Validation
    if (checkpoint.phase === 'validation' && !options.skipClaudeValidation) {
      const validationStartTime = Date.now();
      await runValidationPass(allFiles, checkpoint, result, options);
      result.phases.validation_ms = Date.now() - validationStartTime;

      checkpoint.phase = 'relationships';
      checkpoint.stats.validationCompleted = result.validated;
      await saveCheckpoint(checkpoint);
    }

    // PASS 4: Relationship Building
    if (checkpoint.phase === 'relationships' && !options.skipRelationships) {
      const relationshipsStartTime = Date.now();
      await runRelationshipsPass(result, options);
      result.phases.relationships_ms = Date.now() - relationshipsStartTime;

      checkpoint.phase = 'complete';
      await saveCheckpoint(checkpoint);
    }

    // Mark complete
    checkpoint.phase = 'complete';
    await setMetadata('last_full_index', new Date().toISOString());
    await setMetadata('last_index_version', 'v4');
    await deleteCheckpoint();

    result.duration_ms = Date.now() - startTime;

    logger.info({
      indexed: result.indexed,
      semantic_extracted: result.semantic_extracted,
      validated: result.validated,
      relationships_built: result.relationships_built,
      errors: result.errors.length,
      duration_ms: result.duration_ms,
      phases: result.phases,
    }, 'V4 index complete');

    return result;
  } catch (error) {
    // Save checkpoint on error for resume
    await saveCheckpoint(checkpoint);
    throw error;
  }
}

/**
 * Pass 1: AST Parsing
 */
async function runAstPass(
  allFiles: string[],
  checkpoint: IndexingCheckpoint,
  result: IndexResult,
  options: IndexOptions
): Promise<void> {
  logger.info({ total: allFiles.length }, 'Starting Pass 1: AST Parsing');

  const filesToProcess = allFiles.filter(f => !checkpoint.completedFiles.includes(f));
  let processedCount = checkpoint.completedFiles.length;

  for (const filePath of filesToProcess) {
    checkpoint.currentFile = filePath;

    try {
      const indexResult = await indexSingleFile(filePath, options.force ?? false);

      if (indexResult.indexed) {
        result.indexed++;
        result.components_found += indexResult.components;
        result.functions_found += indexResult.functions;
        result.types_found += indexResult.types;
        result.imports_found += indexResult.imports;
      } else {
        result.skipped++;
      }

      checkpoint.completedFiles.push(filePath);
      processedCount++;

      // Report progress
      if (options.onProgress) {
        options.onProgress({
          phase: 'ast',
          current: processedCount,
          total: allFiles.length,
          currentFile: filePath,
          percentComplete: (processedCount / allFiles.length) * 100,
          estimatedRemainingMs: null,
          errors: result.errors.length,
        });
      }

      // Save checkpoint periodically
      if (processedCount % CHECKPOINT_INTERVAL === 0) {
        await saveCheckpoint(checkpoint);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      logger.error({ filePath, error: message }, 'Failed to index file');
      result.errors.push({ path: filePath, error: message });
      checkpoint.errors.push({ file: filePath, error: message });
    }
  }

  checkpoint.currentFile = null;
  await saveCheckpoint(checkpoint);
}

/**
 * Pass 2: Semantic Extraction
 */
async function runSemanticPass(
  _allFiles: string[],
  _checkpoint: IndexingCheckpoint,
  result: IndexResult,
  options: IndexOptions
): Promise<void> {
  logger.info('Starting Pass 2: Semantic Extraction');

  try {
    const { getSemanticExtractor } = await import('./semantic-extractor.js');
    const extractor = getSemanticExtractor({ workspacePath: WORKSPACE });

    // Get files that need semantic extraction
    const pendingFiles = await extractor.getPendingFiles(1000);

    if (pendingFiles.length === 0) {
      logger.info('No files pending semantic extraction');
      return;
    }

    logger.info({ count: pendingFiles.length }, 'Files pending semantic extraction');

    // Convert relative paths to absolute paths
    const filePaths = pendingFiles.map(f => path.join(WORKSPACE, f.filePath));

    // Build batch options with exactOptionalPropertyTypes compatibility
    const batchOptions: Parameters<typeof extractor.extractBatch>[1] = {
      concurrency: options.concurrency ?? 3,
      onProgress: (completed, total, currentFile) => {
        if (options.onProgress) {
          options.onProgress({
            phase: 'semantic',
            current: completed,
            total,
            currentFile,
            percentComplete: (completed / total) * 100,
            estimatedRemainingMs: null,
            errors: 0,
          });
        }
      },
    };
    if (options.force !== undefined) {
      batchOptions.forceReextract = options.force;
    }

    const batchResult = await extractor.extractBatch(filePaths, batchOptions);

    result.semantic_extracted = batchResult.successful;

    // Add errors
    for (const r of batchResult.results) {
      if (!r.success && r.error) {
        result.errors.push({ path: r.filePath, error: r.error });
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    logger.error({ error: message }, 'Semantic extraction pass failed');
    // Continue with remaining passes
  }
}

/**
 * Pass 3: Validation
 */
async function runValidationPass(
  _allFiles: string[],
  _checkpoint: IndexingCheckpoint,
  result: IndexResult,
  options: IndexOptions
): Promise<void> {
  logger.info('Starting Pass 3: Validation');

  try {
    // Validation happens during semantic extraction
    // This pass can trigger re-validation for low-confidence items

    const { query } = await import('../db/client.js');

    // Count validated items
    const validatedResult = await query<{ count: string }>(
      'SELECT COUNT(*) as count FROM extraction_results WHERE is_valid = true'
    );
    result.validated = parseInt(validatedResult.rows[0]?.count ?? '0', 10);

    // If not skipping Claude validation, check for items needing review
    if (!options.skipClaudeValidation) {
      const needsReviewResult = await query<{ count: string }>(
        'SELECT COUNT(*) as count FROM extraction_results WHERE needs_review = true'
      );
      const needsReview = parseInt(needsReviewResult.rows[0]?.count ?? '0', 10);

      if (needsReview > 0) {
        logger.info({ count: needsReview }, 'Items flagged for Claude validation');
        // Claude validation would happen here in production
        // For now, we just report the count
      }
    }

    if (options.onProgress) {
      options.onProgress({
        phase: 'validation',
        current: result.validated,
        total: result.indexed,
        currentFile: '',
        percentComplete: 100,
        estimatedRemainingMs: null,
        errors: result.errors.length,
      });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    logger.error({ error: message }, 'Validation pass failed');
  }
}

/**
 * Pass 4: Relationship Building
 */
async function runRelationshipsPass(
  result: IndexResult,
  options: IndexOptions
): Promise<void> {
  logger.info('Starting Pass 4: Relationship Building');

  try {
    const { getRelationshipBuilder } = await import('./relationship-builder.js');
    const builder = getRelationshipBuilder();

    const buildResult = await builder.buildAll();

    result.relationships_built = true;

    logger.info({
      renderEdges: buildResult.renderEdges,
      stateFlowChains: buildResult.stateFlowChains,
      callGraph: buildResult.callGraph,
      unresolved: buildResult.unresolvedCount,
    }, 'Relationship building complete');

    if (options.onProgress) {
      options.onProgress({
        phase: 'relationships',
        current: 1,
        total: 1,
        currentFile: '',
        percentComplete: 100,
        estimatedRemainingMs: null,
        errors: result.errors.length,
      });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    logger.error({ error: message }, 'Relationship building pass failed');
    result.errors.push({ path: 'relationships', error: message });
  }
}

// =============================================================================
// HELPER FUNCTIONS
// =============================================================================

/**
 * Generate embeddings for a file and its components
 */
async function generateEmbeddingsForFile(
  fileId: number,
  content: string,
  _components: Array<{ name: string; lineStart: number; lineEnd: number }>
): Promise<void> {
  try {
    const ollama = getOllamaService();

    const health = await ollama.checkHealth();
    if (!health.available) {
      logger.debug('Ollama not available, skipping embedding generation');
      return;
    }

    const contentHash = createHash('sha256').update(content).digest('hex').slice(0, 16);
    const hasFileEmbed = await hasEmbedding('file', fileId, 'full', contentHash);

    if (!hasFileEmbed) {
      try {
        const fileEmbedding = await ollama.generateEmbedding(content.slice(0, 8000));
        await upsertEmbedding({
          entity_type: 'file',
          entity_id: fileId,
          chunk_type: 'full',
          embedding: fileEmbedding,
          content_hash: contentHash,
        });
        logger.debug({ fileId }, 'Generated file embedding');
      } catch (err) {
        logger.warn({ fileId, err }, 'Failed to generate file embedding');
      }
    }
  } catch (err) {
    logger.warn({ fileId, err }, 'Embedding generation failed');
  }
}

/**
 * Populate render_edges from component AST data
 */
async function populateRenderEdges(
  _fileId: number,
  components: Array<{
    name: string;
    astData: { renders?: string[] };
  }>
): Promise<void> {
  for (const component of components) {
    const renders = component.astData?.renders ?? [];
    if (renders.length === 0) continue;

    const parentId = await getComponentIdByName(component.name);
    if (!parentId) continue;

    for (const childName of renders) {
      const childId = await getComponentIdByName(childName);
      if (!childId) continue;

      try {
        await insertRenderEdge({
          parent_component_id: parentId,
          child_component_id: childId,
          is_conditional: false,
        });
      } catch {
        logger.debug({ parent: component.name, child: childName }, 'Could not create render edge');
      }
    }
  }
}

/**
 * Resolve an import path to a file ID
 */
async function resolveImportTarget(
  sourcePath: string,
  importPath: string
): Promise<number | null> {
  if (!importPath.startsWith('.') && !importPath.startsWith('/')) {
    return null;
  }

  const sourceDir = path.dirname(sourcePath);
  const extensions = ['', '.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx', '/index.js', '/index.jsx'];

  for (const ext of extensions) {
    const targetPath = path.resolve(sourceDir, importPath + ext);
    const file = await getFileByPath(targetPath);
    if (file) {
      return file.id;
    }
  }

  return null;
}

/**
 * Index a directory
 */
export async function indexDirectory(
  dirPath: string,
  options?: { recursive?: boolean; force?: boolean }
): Promise<IndexResult> {
  const startTime = Date.now();
  const absolutePath = path.isAbsolute(dirPath) ? dirPath : path.join(WORKSPACE, dirPath);

  logger.info({ directory: absolutePath, recursive: options?.recursive ?? true }, 'Indexing directory');

  const pattern = options?.recursive !== false
    ? `${absolutePath}/**/*{${INDEX_EXTENSIONS.join(',')}}`
    : `${absolutePath}/*{${INDEX_EXTENSIONS.join(',')}}`;

  const files = await glob(pattern, {
    ignore: IGNORE_PATTERNS.map(p => `**/${p}/**`),
    nodir: true,
    absolute: true,
  });

  logger.info({ count: files.length }, 'Found files to index');

  const force = options?.force === true;
  const result = await indexFiles(files, { force });
  result.duration_ms = Date.now() - startTime;

  return result;
}

/**
 * Index the entire project (V3 compatibility)
 */
export async function indexProject(options?: { force?: boolean }): Promise<IndexResult> {
  const startTime = Date.now();
  const force = options?.force === true;
  logger.info({ workspace: WORKSPACE, force }, 'Starting full project index');

  const result = await indexDirectory(WORKSPACE, {
    recursive: true,
    force,
  });

  await setMetadata('last_full_index', new Date().toISOString());

  result.duration_ms = Date.now() - startTime;

  logger.info({
    indexed: result.indexed,
    skipped: result.skipped,
    errors: result.errors.length,
    duration_ms: result.duration_ms,
  }, 'Project index complete');

  return result;
}

/**
 * Get list of files that would be indexed in a directory
 */
export async function getFilesToIndex(dirPath?: string): Promise<string[]> {
  const absolutePath = dirPath
    ? (path.isAbsolute(dirPath) ? dirPath : path.join(WORKSPACE, dirPath))
    : WORKSPACE;

  const pattern = `${absolutePath}/**/*{${INDEX_EXTENSIONS.join(',')}}`;

  const files = await glob(pattern, {
    ignore: IGNORE_PATTERNS.map(p => `**/${p}/**`),
    nodir: true,
    absolute: true,
  });

  return files;
}

/**
 * Check if a path matches ignore patterns
 */
export function shouldIgnore(filePath: string): boolean {
  return IGNORE_PATTERNS.some(pattern => {
    if (pattern.includes('*')) {
      const regex = new RegExp(pattern.replace(/\*/g, '.*'));
      return regex.test(filePath);
    }
    return filePath.includes(pattern);
  });
}

/**
 * Check if a file has an indexable extension
 */
export function isIndexableFile(filePath: string): boolean {
  const ext = path.extname(filePath);
  return INDEX_EXTENSIONS.includes(ext);
}

/**
 * Get checkpoint status for CLI reporting
 */
export async function getCheckpointStatus(): Promise<IndexingCheckpoint | null> {
  return loadCheckpoint();
}

/**
 * Clear checkpoint (force fresh start)
 */
export async function clearCheckpoint(): Promise<void> {
  await deleteCheckpoint();
}
