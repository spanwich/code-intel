/**
 * Semantic Extractor Service
 *
 * V4 Pass 2: Production semantic extraction with confidence scoring
 *
 * Features:
 * - Tuned qwen extraction with validated prompt
 * - Confidence scores on every extracted item
 * - Retry handling for qwen failures
 * - State shape and access pattern storage
 * - Coordinates with chunk embedder for vector generation
 */

import { readFile } from 'fs/promises';
import { relative } from 'path';

import { query, transaction } from '../db/client.js';
import { parseFile, type ParsedFile } from './parser.js';
import { getOllamaService } from './ollama.js';
import { validateExtraction } from './validator.js';
import {
  extractSemanticData,
  PROMPT_VERSION,
} from '../prompts/semantic-extraction.js';
import { createLogger } from '../utils/logger.js';
import type {
  SemanticExtraction,
  ValidationResult,
  SemanticChunk,
  StateUsage,
  EffectUsage,
  RenderRelationship,
  CallUsage,
} from '../types/validation.js';
import type pg from 'pg';

const logger = createLogger('semantic-extractor');

// =============================================================================
// CONFIGURATION
// =============================================================================

export interface SemanticExtractorConfig {
  maxRetries: number;
  retryDelayMs: number;
  minConfidenceForStorage: number;
  validateExtractions: boolean;
  generateEmbeddings: boolean;
  workspacePath: string;
}

const DEFAULT_CONFIG: SemanticExtractorConfig = {
  maxRetries: 3,
  retryDelayMs: 1000,
  minConfidenceForStorage: 0.3, // Store even low confidence for review
  validateExtractions: true,
  generateEmbeddings: true,
  workspacePath: process.env['WORKSPACE'] || '/workspace',
};

// =============================================================================
// EXTRACTION RESULT TYPES
// =============================================================================

export interface ExtractionResult {
  success: boolean;
  fileId: number;
  filePath: string;
  extraction: SemanticExtraction | undefined;
  validation: ValidationResult | undefined;
  error: string | undefined;
  retryCount: number;
  duration_ms: number;
  stored: boolean;
  embeddingsGenerated: number;
}

export interface BatchExtractionResult {
  total: number;
  successful: number;
  failed: number;
  results: ExtractionResult[];
  duration_ms: number;
}

// =============================================================================
// SEMANTIC EXTRACTOR SERVICE
// =============================================================================

export class SemanticExtractor {
  private config: SemanticExtractorConfig;
  private ollama = getOllamaService();

  constructor(config: Partial<SemanticExtractorConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  /**
   * Extract semantic data from a single file
   */
  async extractFile(
    filePath: string,
    options: {
      fileId?: number;
      forceReextract?: boolean;
      skipValidation?: boolean;
      skipEmbeddings?: boolean;
    } = {}
  ): Promise<ExtractionResult> {
    const startTime = Date.now();
    let retryCount = 0;

    try {
      // Read file content
      const content = await readFile(filePath, 'utf-8');
      const relativePath = relative(this.config.workspacePath, filePath);

      // Get or create file ID
      let fileId = options.fileId;
      if (!fileId) {
        const fileResult = await query<{ id: number }>(
          'SELECT id FROM files WHERE path = $1 OR relative_path = $2',
          [filePath, relativePath]
        );
        if (fileResult.rows.length === 0) {
          return {
            success: false,
            fileId: 0,
            filePath,
            extraction: undefined,
            validation: undefined,
            error: 'File not found in index. Run reindex first.',
            retryCount: 0,
            duration_ms: Date.now() - startTime,
            stored: false,
            embeddingsGenerated: 0,
          };
        }
        fileId = fileResult.rows[0]!.id;
      }

      // Check if already extracted (unless forcing)
      if (!options.forceReextract) {
        const existingResult = await query<{ id: number }>(
          'SELECT id FROM file_semantic WHERE file_id = $1',
          [fileId]
        );
        if (existingResult.rows.length > 0) {
          logger.debug({ filePath }, 'File already has semantic data, skipping');
          return {
            success: true,
            fileId,
            filePath,
            extraction: undefined,
            validation: undefined,
            error: undefined,
            retryCount: 0,
            duration_ms: Date.now() - startTime,
            stored: true,
            embeddingsGenerated: 0,
          };
        }
      }

      // Parse file with AST
      const parsed = parseFile(filePath, content);

      // Extract semantic data with retries
      let extraction: SemanticExtraction | undefined;
      let lastError: string | undefined;

      while (retryCount < this.config.maxRetries) {
        try {
          const result = await this.runExtraction(filePath, content, parsed);
          if ('error' in result) {
            lastError = result.error;
            retryCount++;
            if (retryCount < this.config.maxRetries) {
              logger.warn({ filePath, retryCount, error: lastError }, 'Extraction failed, retrying...');
              await this.delay(this.config.retryDelayMs * retryCount);
            }
          } else {
            extraction = result;
            break;
          }
        } catch (err) {
          lastError = err instanceof Error ? err.message : 'Unknown error';
          retryCount++;
          if (retryCount < this.config.maxRetries) {
            logger.warn({ filePath, retryCount, error: lastError }, 'Extraction threw error, retrying...');
            await this.delay(this.config.retryDelayMs * retryCount);
          }
        }
      }

      if (!extraction) {
        return {
          success: false,
          fileId,
          filePath,
          extraction: undefined,
          validation: undefined,
          error: lastError ?? 'Extraction failed after all retries',
          retryCount,
          duration_ms: Date.now() - startTime,
          stored: false,
          embeddingsGenerated: 0,
        };
      }

      // Validate extraction (optional)
      let validation: ValidationResult | undefined;
      if (this.config.validateExtractions && !options.skipValidation) {
        try {
          validation = await validateExtraction(fileId, filePath, content, parsed, extraction);
        } catch (err) {
          logger.warn({ filePath, err }, 'Validation failed, continuing with unvalidated extraction');
        }
      }

      // Store extraction in database
      let stored = false;
      let embeddingsGenerated = 0;

      try {
        const storeResult = await this.storeExtraction(fileId, extraction, validation);
        stored = storeResult.success;
        embeddingsGenerated = storeResult.chunksStored;
      } catch (err) {
        logger.error({ filePath, err }, 'Failed to store extraction');
      }

      return {
        success: true,
        fileId,
        filePath,
        extraction,
        validation,
        error: undefined,
        retryCount,
        duration_ms: Date.now() - startTime,
        stored,
        embeddingsGenerated,
      };
    } catch (err) {
      const error = err instanceof Error ? err.message : 'Unknown error';
      logger.error({ filePath, err }, 'Extraction failed with error');
      return {
        success: false,
        fileId: 0,
        filePath,
        extraction: undefined,
        validation: undefined,
        error,
        retryCount,
        duration_ms: Date.now() - startTime,
        stored: false,
        embeddingsGenerated: 0,
      };
    }
  }

  /**
   * Extract semantic data from multiple files
   */
  async extractBatch(
    filePaths: string[],
    options: {
      concurrency?: number;
      forceReextract?: boolean;
      skipValidation?: boolean;
      onProgress?: (completed: number, total: number, current: string) => void;
    } = {}
  ): Promise<BatchExtractionResult> {
    const startTime = Date.now();
    const concurrency = options.concurrency ?? 3;
    const results: ExtractionResult[] = [];
    let completed = 0;

    // Process in batches for controlled concurrency
    for (let i = 0; i < filePaths.length; i += concurrency) {
      const batch = filePaths.slice(i, i + concurrency);
      const batchResults = await Promise.all(
        batch.map(async (filePath) => {
          const extractOptions: {
            forceReextract?: boolean;
            skipValidation?: boolean;
          } = {};
          if (options.forceReextract !== undefined) {
            extractOptions.forceReextract = options.forceReextract;
          }
          if (options.skipValidation !== undefined) {
            extractOptions.skipValidation = options.skipValidation;
          }
          const result = await this.extractFile(filePath, extractOptions);
          completed++;
          options.onProgress?.(completed, filePaths.length, filePath);
          return result;
        })
      );
      results.push(...batchResults);
    }

    const successful = results.filter(r => r.success).length;
    const failed = results.filter(r => !r.success).length;

    return {
      total: filePaths.length,
      successful,
      failed,
      results,
      duration_ms: Date.now() - startTime,
    };
  }

  /**
   * Re-extract semantic data for files that have been modified
   */
  async reextractOutdated(): Promise<BatchExtractionResult> {
    const outdated = await query<{ file_id: number; file_path: string }>(
      'SELECT file_id, file_path FROM get_files_with_outdated_extraction()'
    );

    if (outdated.rows.length === 0) {
      return {
        total: 0,
        successful: 0,
        failed: 0,
        results: [],
        duration_ms: 0,
      };
    }

    const filePaths = outdated.rows.map(r => r.file_path);
    return this.extractBatch(filePaths, { forceReextract: true });
  }

  /**
   * Get files pending semantic extraction
   */
  async getPendingFiles(limit: number = 100): Promise<Array<{
    fileId: number;
    filePath: string;
    fileType: string;
    loc: number;
  }>> {
    const result = await query<{
      file_id: number;
      file_path: string;
      file_type: string;
      loc: number;
    }>('SELECT * FROM get_files_pending_extraction($1)', [limit]);

    return result.rows.map(r => ({
      fileId: r.file_id,
      filePath: r.file_path,
      fileType: r.file_type,
      loc: r.loc,
    }));
  }

  /**
   * Get extraction statistics
   */
  async getStats(): Promise<{
    totalFiles: number;
    filesWithSemantic: number;
    totalChunks: number;
    chunksWithEmbeddings: number;
    totalStateUsage: number;
    totalEffects: number;
    avgConfidence: number;
    lowConfidenceFiles: number;
  }> {
    const result = await query<{
      total_files: string;
      files_with_semantic: string;
      total_chunks: string;
      chunks_with_embeddings: string;
      total_state_usage: string;
      total_effects: string;
      avg_extraction_confidence: string;
      low_confidence_files: string;
    }>('SELECT * FROM get_semantic_extraction_stats()');

    const row = result.rows[0];
    if (!row) {
      return {
        totalFiles: 0,
        filesWithSemantic: 0,
        totalChunks: 0,
        chunksWithEmbeddings: 0,
        totalStateUsage: 0,
        totalEffects: 0,
        avgConfidence: 0,
        lowConfidenceFiles: 0,
      };
    }

    return {
      totalFiles: parseInt(row.total_files, 10),
      filesWithSemantic: parseInt(row.files_with_semantic, 10),
      totalChunks: parseInt(row.total_chunks, 10),
      chunksWithEmbeddings: parseInt(row.chunks_with_embeddings, 10),
      totalStateUsage: parseInt(row.total_state_usage, 10),
      totalEffects: parseInt(row.total_effects, 10),
      avgConfidence: parseFloat(row.avg_extraction_confidence) || 0,
      lowConfidenceFiles: parseInt(row.low_confidence_files, 10),
    };
  }

  // ===========================================================================
  // PRIVATE METHODS
  // ===========================================================================

  /**
   * Run qwen extraction
   */
  private async runExtraction(
    filePath: string,
    content: string,
    parsed: ParsedFile
  ): Promise<SemanticExtraction | { error: string; rawResponse: string }> {
    const ollamaConfig = this.ollama.getConfig();

    return extractSemanticData(
      filePath,
      content,
      parsed,
      (prompt, system) => this.ollama.generate(prompt, system),
      ollamaConfig.aggregationModel
    );
  }

  /**
   * Store extraction data in database
   */
  private async storeExtraction(
    fileId: number,
    extraction: SemanticExtraction,
    validation: ValidationResult | undefined
  ): Promise<{ success: boolean; chunksStored: number }> {
    let chunksStored = 0;

    await transaction(async (client) => {
      // Clear existing semantic data for this file
      await client.query('SELECT clear_file_semantic_data($1)', [fileId]);

      // Store file-level semantic data
      const confidence = validation?.confidence ?? extraction.summaryConfidence;
      await client.query(
        `SELECT upsert_file_semantic($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          fileId,
          extraction.summary,
          this.determinePrimaryPurpose(extraction),
          this.calculateComplexityScore(extraction),
          confidence,
          JSON.stringify(extraction.uncertainties),
          extraction.qwenModel,
          PROMPT_VERSION,
        ]
      );

      // Store chunks
      chunksStored = await this.storeChunks(client, fileId, extraction.chunks);

      // Store state usage
      await this.storeStateUsage(client, fileId, extraction.stateUsage);

      // Store effects
      await this.storeEffects(client, fileId, extraction.effects);

      // Store render relationships
      await this.storeRenderRelationships(client, fileId, extraction.renders);

      // Store call graph
      await this.storeCallGraph(client, fileId, extraction.calls);
    });

    return { success: true, chunksStored };
  }

  /**
   * Store chunks with embeddings
   */
  private async storeChunks(
    client: pg.PoolClient,
    fileId: number,
    chunks: SemanticChunk[]
  ): Promise<number> {
    let stored = 0;

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i]!;

      // Skip very low confidence chunks
      if (chunk.confidence < this.config.minConfidenceForStorage) {
        continue;
      }

      await client.query(
        `SELECT upsert_chunk($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          fileId,
          i, // chunk_index
          chunk.chunkType,
          chunk.name,
          chunk.startLine,
          chunk.endLine,
          '', // content - will be populated by embedder
          chunk.summary,
          JSON.stringify(chunk.dependencies),
          chunk.confidence,
        ]
      );
      stored++;
    }

    return stored;
  }

  /**
   * Store state usage data
   */
  private async storeStateUsage(
    client: pg.PoolClient,
    fileId: number,
    stateUsage: StateUsage[]
  ): Promise<void> {
    for (const state of stateUsage) {
      if (state.confidence < this.config.minConfidenceForStorage) {
        continue;
      }

      // Try to find the component this state belongs to
      let componentId: number | null = null;
      const componentResult = await client.query<{ id: number }>(
        `SELECT id FROM components WHERE file_id = $1 AND line_start <= $2 AND line_end >= $2 LIMIT 1`,
        [fileId, state.line]
      );
      if (componentResult.rows.length > 0) {
        componentId = componentResult.rows[0]!.id;
      }

      await client.query(
        `INSERT INTO state_usage_v4 (
          file_id, component_id, hook_type, state_name, setter_name,
          initial_value, state_shape, flows_to, access_patterns,
          line_number, extraction_confidence
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          fileId,
          componentId,
          state.hookType,
          state.stateName,
          state.setterName,
          state.initialValue,
          state.stateShape ? JSON.stringify(state.stateShape) : null,
          JSON.stringify(state.flowsTo),
          JSON.stringify(state.accessPatterns),
          state.line,
          state.confidence,
        ]
      );
    }
  }

  /**
   * Store effects data
   */
  private async storeEffects(
    client: pg.PoolClient,
    fileId: number,
    effects: EffectUsage[]
  ): Promise<void> {
    for (const effect of effects) {
      if (effect.confidence < this.config.minConfidenceForStorage) {
        continue;
      }

      // Try to find the component this effect belongs to
      let componentId: number | null = null;
      const componentResult = await client.query<{ id: number }>(
        `SELECT id FROM components WHERE file_id = $1 AND line_start <= $2 AND line_end >= $2 LIMIT 1`,
        [fileId, effect.startLine]
      );
      if (componentResult.rows.length > 0) {
        componentId = componentResult.rows[0]!.id;
      }

      await client.query(
        `INSERT INTO effects_v4 (
          file_id, component_id, effect_type, dependencies, has_empty_deps,
          has_no_deps, has_cleanup, reads_state, writes_state, triggers,
          side_effects, potential_issues, start_line, end_line, extraction_confidence
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [
          fileId,
          componentId,
          effect.effectType,
          effect.dependencies ? JSON.stringify(effect.dependencies) : null,
          effect.hasEmptyDeps,
          effect.hasNoDeps,
          effect.hasCleanup,
          JSON.stringify(effect.readsState),
          JSON.stringify(effect.writesState),
          JSON.stringify(effect.triggers),
          JSON.stringify(effect.sideEffects),
          JSON.stringify(effect.potentialIssues),
          effect.startLine,
          effect.endLine,
          effect.confidence,
        ]
      );
    }
  }

  /**
   * Store render relationships
   */
  private async storeRenderRelationships(
    client: pg.PoolClient,
    fileId: number,
    renders: RenderRelationship[]
  ): Promise<void> {
    for (const render of renders) {
      if (render.confidence < this.config.minConfidenceForStorage) {
        continue;
      }

      // Try to find the child component file
      let childFileId: number | null = null;
      const childResult = await client.query<{ file_id: number }>(
        `SELECT file_id FROM components WHERE name = $1 LIMIT 1`,
        [render.childComponent]
      );
      if (childResult.rows.length > 0) {
        childFileId = childResult.rows[0]!.file_id;
      }

      await client.query(
        `INSERT INTO render_edges_v4 (
          parent_file_id, child_file_id, child_component_name, props_passed_raw,
          state_props_mapping, is_conditional, condition, line_number,
          is_external, extraction_confidence
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          fileId,
          childFileId,
          render.childComponent,
          JSON.stringify(render.propsPassedRaw),
          JSON.stringify(render.statePropsMapping),
          render.isConditional,
          render.condition,
          render.line,
          childFileId === null, // is_external if we couldn't find it
          render.confidence,
        ]
      );
    }
  }

  /**
   * Store call graph edges
   */
  private async storeCallGraph(
    client: pg.PoolClient,
    fileId: number,
    calls: CallUsage[]
  ): Promise<void> {
    for (const call of calls) {
      if (call.confidence < this.config.minConfidenceForStorage) {
        continue;
      }

      // Try to find the callee file and function
      let calleeFileId: number | null = null;
      let calleeFunctionId: number | null = null;

      const calleeResult = await client.query<{ id: number; file_id: number }>(
        `SELECT id, file_id FROM functions WHERE name = $1 LIMIT 1`,
        [call.callee]
      );
      if (calleeResult.rows.length > 0) {
        calleeFunctionId = calleeResult.rows[0]!.id;
        calleeFileId = calleeResult.rows[0]!.file_id;
      }

      await client.query(
        `INSERT INTO call_graph (
          caller_file_id, callee_file_id, callee_function_id, callee_name,
          is_hook, is_async, arguments, line_number, extraction_confidence
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          fileId,
          calleeFileId,
          calleeFunctionId,
          call.callee,
          call.isHook,
          call.isAsync,
          JSON.stringify(call.arguments),
          call.line,
          call.confidence,
        ]
      );
    }
  }

  /**
   * Determine the primary purpose of a file from extraction
   */
  private determinePrimaryPurpose(extraction: SemanticExtraction): string {
    const componentCount = extraction.chunks.filter(c => c.chunkType === 'component').length;
    const hookCount = extraction.chunks.filter(c => c.chunkType === 'hook').length;
    const functionCount = extraction.chunks.filter(c => c.chunkType === 'function').length;
    const typeCount = extraction.chunks.filter(c => c.chunkType === 'type').length;

    if (componentCount > 0 && componentCount >= hookCount && componentCount >= functionCount) {
      return componentCount === 1 ? 'component' : 'components';
    }
    if (hookCount > 0 && hookCount >= functionCount) {
      return hookCount === 1 ? 'hook' : 'hooks';
    }
    if (typeCount > 0 && typeCount >= functionCount) {
      return 'types';
    }
    if (functionCount > 0) {
      return functionCount === 1 ? 'utility' : 'utilities';
    }
    return 'module';
  }

  /**
   * Calculate a complexity score for the file
   */
  private calculateComplexityScore(extraction: SemanticExtraction): number {
    let score = 0;

    // Base complexity from chunk count
    score += extraction.chunks.length * 0.1;

    // State complexity
    score += extraction.stateUsage.length * 0.2;
    for (const state of extraction.stateUsage) {
      if (state.stateShape) {
        score += Object.keys(state.stateShape).length * 0.05;
      }
      score += state.flowsTo.length * 0.1;
    }

    // Effect complexity
    score += extraction.effects.length * 0.15;
    for (const effect of extraction.effects) {
      if (effect.hasNoDeps) score += 0.2; // Suspicious pattern
      if (effect.potentialIssues.length > 0) score += 0.1;
      score += effect.sideEffects.length * 0.05;
    }

    // Render complexity
    score += extraction.renders.length * 0.1;
    for (const render of extraction.renders) {
      if (render.isConditional) score += 0.05;
    }

    // Normalize to 0-1 range
    return Math.min(1.0, score / 5.0);
  }

  /**
   * Helper to delay execution
   */
  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

// =============================================================================
// SINGLETON AND EXPORTS
// =============================================================================

let extractorInstance: SemanticExtractor | null = null;

/**
 * Get the singleton semantic extractor instance
 */
export function getSemanticExtractor(
  config?: Partial<SemanticExtractorConfig>
): SemanticExtractor {
  if (!extractorInstance || config) {
    extractorInstance = new SemanticExtractor(config);
  }
  return extractorInstance;
}

/**
 * Reset the singleton (for testing)
 */
export function resetSemanticExtractor(): void {
  extractorInstance = null;
}
