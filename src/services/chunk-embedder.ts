/**
 * Chunk Embedder Service
 *
 * V4 Pass 2: Generate and manage embeddings for semantic chunks
 *
 * Features:
 * - Batch embedding generation with Ollama
 * - Automatic retry and rate limiting
 * - Async embedding generation (separate from extraction)
 * - Embedding quality monitoring
 */

import { readFile } from 'fs/promises';

import { query } from '../db/client.js';
import { getOllamaService } from './ollama.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('chunk-embedder');

// =============================================================================
// CONFIGURATION
// =============================================================================

export interface ChunkEmbedderConfig {
  batchSize: number;
  maxRetries: number;
  retryDelayMs: number;
  maxConcurrentEmbeddings: number;
  minContentLength: number;
  maxContentLength: number;
}

const DEFAULT_CONFIG: ChunkEmbedderConfig = {
  batchSize: 10,
  maxRetries: 3,
  retryDelayMs: 1000,
  maxConcurrentEmbeddings: 5,
  minContentLength: 10,
  maxContentLength: 8000,
};

// =============================================================================
// TYPES
// =============================================================================

export interface ChunkForEmbedding {
  id: number;
  fileId: number;
  filePath: string;
  chunkType: string;
  name: string | null;
  startLine: number;
  endLine: number;
  summary: string;
}

export interface EmbeddingResult {
  chunkId: number;
  success: boolean;
  error: string | undefined;
}

export interface BatchEmbeddingResult {
  total: number;
  successful: number;
  failed: number;
  results: EmbeddingResult[];
  duration_ms: number;
}

export interface EmbeddingStats {
  totalChunks: number;
  chunksWithEmbeddings: number;
  chunksMissingEmbeddings: number;
  embeddingCoveragePercent: number;
}

// =============================================================================
// CHUNK EMBEDDER SERVICE
// =============================================================================

export class ChunkEmbedder {
  private config: ChunkEmbedderConfig;
  private ollama = getOllamaService();

  constructor(config: Partial<ChunkEmbedderConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  /**
   * Generate embeddings for chunks that don't have them yet
   */
  async embedPendingChunks(
    options: {
      limit?: number;
      fileId?: number;
      onProgress?: (completed: number, total: number) => void;
    } = {}
  ): Promise<BatchEmbeddingResult> {
    const startTime = Date.now();

    // Get chunks needing embeddings
    const chunks = await this.getChunksNeedingEmbeddings(options.limit ?? 100, options.fileId);

    if (chunks.length === 0) {
      return {
        total: 0,
        successful: 0,
        failed: 0,
        results: [],
        duration_ms: Date.now() - startTime,
      };
    }

    logger.info({ count: chunks.length }, 'Processing chunks for embedding');

    const results: EmbeddingResult[] = [];
    let completed = 0;

    // Process in batches
    for (let i = 0; i < chunks.length; i += this.config.batchSize) {
      const batch = chunks.slice(i, i + this.config.batchSize);
      const batchResults = await this.processBatch(batch);
      results.push(...batchResults);
      completed += batch.length;
      options.onProgress?.(completed, chunks.length);
    }

    const successful = results.filter(r => r.success).length;
    const failed = results.filter(r => !r.success).length;

    logger.info({ successful, failed, duration_ms: Date.now() - startTime }, 'Embedding batch complete');

    return {
      total: chunks.length,
      successful,
      failed,
      results,
      duration_ms: Date.now() - startTime,
    };
  }

  /**
   * Generate embedding for a single chunk
   */
  async embedChunk(chunkId: number): Promise<EmbeddingResult> {
    try {
      // Get chunk details
      const chunkResult = await query<{
        id: number;
        file_id: number;
        chunk_type: string;
        name: string | null;
        start_line: number;
        end_line: number;
        summary: string;
        content: string;
      }>(
        `SELECT c.*, f.path as file_path
         FROM chunks c
         JOIN files f ON c.file_id = f.id
         WHERE c.id = $1`,
        [chunkId]
      );

      if (chunkResult.rows.length === 0) {
        return {
          chunkId,
          success: false,
          error: 'Chunk not found',
        };
      }

      const chunk = chunkResult.rows[0]!;

      // Get content to embed
      const textToEmbed = await this.buildEmbeddingText(chunk);

      if (textToEmbed.length < this.config.minContentLength) {
        return {
          chunkId,
          success: false,
          error: 'Content too short for meaningful embedding',
        };
      }

      // Generate embedding with retries
      let embedding: number[] | undefined;
      let lastError: string | undefined;

      for (let retry = 0; retry < this.config.maxRetries; retry++) {
        try {
          embedding = await this.ollama.generateEmbedding(textToEmbed);
          break;
        } catch (err) {
          lastError = err instanceof Error ? err.message : 'Unknown error';
          if (retry < this.config.maxRetries - 1) {
            await this.delay(this.config.retryDelayMs * (retry + 1));
          }
        }
      }

      if (!embedding) {
        return {
          chunkId,
          success: false,
          error: lastError ?? 'Failed to generate embedding',
        };
      }

      // Store embedding
      await this.storeEmbedding(chunkId, embedding);

      return {
        chunkId,
        success: true,
        error: undefined,
      };
    } catch (err) {
      const error = err instanceof Error ? err.message : 'Unknown error';
      logger.error({ chunkId, err }, 'Failed to embed chunk');
      return {
        chunkId,
        success: false,
        error,
      };
    }
  }

  /**
   * Re-embed chunks for a file (after content changes)
   */
  async reembedFile(fileId: number): Promise<BatchEmbeddingResult> {
    const startTime = Date.now();

    // Clear existing embeddings for this file
    await query(
      `UPDATE chunks SET embedding = NULL WHERE file_id = $1`,
      [fileId]
    );

    // Get all chunks for this file
    const chunks = await this.getChunksNeedingEmbeddings(1000, fileId);

    if (chunks.length === 0) {
      return {
        total: 0,
        successful: 0,
        failed: 0,
        results: [],
        duration_ms: Date.now() - startTime,
      };
    }

    const results = await this.processBatch(chunks);
    const successful = results.filter(r => r.success).length;
    const failed = results.filter(r => !r.success).length;

    return {
      total: chunks.length,
      successful,
      failed,
      results,
      duration_ms: Date.now() - startTime,
    };
  }

  /**
   * Get embedding statistics
   */
  async getStats(): Promise<EmbeddingStats> {
    const result = await query<{
      total: string;
      with_embeddings: string;
    }>(`
      SELECT
        COUNT(*) as total,
        COUNT(*) FILTER (WHERE embedding IS NOT NULL) as with_embeddings
      FROM chunks
    `);

    const row = result.rows[0];
    if (!row) {
      return {
        totalChunks: 0,
        chunksWithEmbeddings: 0,
        chunksMissingEmbeddings: 0,
        embeddingCoveragePercent: 0,
      };
    }

    const total = parseInt(row.total, 10);
    const withEmbeddings = parseInt(row.with_embeddings, 10);

    return {
      totalChunks: total,
      chunksWithEmbeddings: withEmbeddings,
      chunksMissingEmbeddings: total - withEmbeddings,
      embeddingCoveragePercent: total > 0 ? (withEmbeddings / total) * 100 : 0,
    };
  }

  /**
   * Search for chunks by semantic similarity
   */
  async searchSimilar(
    queryText: string,
    options: {
      limit?: number;
      minSimilarity?: number;
      chunkTypes?: string[];
      fileIds?: number[];
    } = {}
  ): Promise<Array<{
    chunkId: number;
    fileId: number;
    filePath: string;
    chunkType: string;
    name: string | null;
    summary: string;
    startLine: number;
    endLine: number;
    similarity: number;
    confidence: number;
  }>> {
    // Generate embedding for query
    const queryEmbedding = await this.ollama.generateEmbedding(queryText);

    // Format embedding as PostgreSQL vector literal
    const embeddingStr = `[${queryEmbedding.join(',')}]`;

    const result = await query<{
      chunk_id: number;
      file_id: number;
      file_path: string;
      chunk_type: string;
      name: string | null;
      summary: string;
      start_line: number;
      end_line: number;
      similarity: number;
      extraction_confidence: number;
    }>(
      `SELECT * FROM search_chunks_semantic($1::vector, $2, $3, $4, $5)`,
      [
        embeddingStr,
        options.limit ?? 10,
        options.minSimilarity ?? 0.5,
        options.chunkTypes ?? null,
        options.fileIds ?? null,
      ]
    );

    return result.rows.map(r => ({
      chunkId: r.chunk_id,
      fileId: r.file_id,
      filePath: r.file_path,
      chunkType: r.chunk_type,
      name: r.name,
      summary: r.summary,
      startLine: r.start_line,
      endLine: r.end_line,
      similarity: r.similarity,
      confidence: r.extraction_confidence,
    }));
  }

  // ===========================================================================
  // PRIVATE METHODS
  // ===========================================================================

  /**
   * Get chunks that need embeddings
   */
  private async getChunksNeedingEmbeddings(
    limit: number,
    fileId?: number
  ): Promise<ChunkForEmbedding[]> {
    let sql = `
      SELECT
        c.id,
        c.file_id as "fileId",
        f.path as "filePath",
        c.chunk_type as "chunkType",
        c.name,
        c.start_line as "startLine",
        c.end_line as "endLine",
        c.summary
      FROM chunks c
      JOIN files f ON c.file_id = f.id
      WHERE c.embedding IS NULL
    `;

    const params: unknown[] = [];

    if (fileId !== undefined) {
      params.push(fileId);
      sql += ` AND c.file_id = $${params.length}`;
    }

    params.push(limit);
    sql += ` ORDER BY c.extraction_confidence DESC LIMIT $${params.length}`;

    const result = await query<ChunkForEmbedding>(sql, params);
    return result.rows;
  }

  /**
   * Process a batch of chunks for embedding
   */
  private async processBatch(chunks: ChunkForEmbedding[]): Promise<EmbeddingResult[]> {
    const results: EmbeddingResult[] = [];

    // Process with controlled concurrency
    for (let i = 0; i < chunks.length; i += this.config.maxConcurrentEmbeddings) {
      const batch = chunks.slice(i, i + this.config.maxConcurrentEmbeddings);
      const batchResults = await Promise.all(
        batch.map(chunk => this.embedSingleChunk(chunk))
      );
      results.push(...batchResults);
    }

    return results;
  }

  /**
   * Embed a single chunk from the batch
   */
  private async embedSingleChunk(chunk: ChunkForEmbedding): Promise<EmbeddingResult> {
    try {
      // Build text to embed
      const textToEmbed = await this.buildEmbeddingTextForChunk(chunk);

      if (textToEmbed.length < this.config.minContentLength) {
        logger.debug({ chunkId: chunk.id }, 'Skipping chunk with insufficient content');
        return {
          chunkId: chunk.id,
          success: false,
          error: 'Content too short',
        };
      }

      // Generate embedding with retries
      let embedding: number[] | undefined;
      let lastError: string | undefined;

      for (let retry = 0; retry < this.config.maxRetries; retry++) {
        try {
          embedding = await this.ollama.generateEmbedding(textToEmbed);
          break;
        } catch (err) {
          lastError = err instanceof Error ? err.message : 'Unknown error';
          if (retry < this.config.maxRetries - 1) {
            logger.debug({ chunkId: chunk.id, retry, error: lastError }, 'Embedding failed, retrying');
            await this.delay(this.config.retryDelayMs * (retry + 1));
          }
        }
      }

      if (!embedding) {
        return {
          chunkId: chunk.id,
          success: false,
          error: lastError ?? 'Failed to generate embedding',
        };
      }

      // Store embedding
      await this.storeEmbedding(chunk.id, embedding);

      return {
        chunkId: chunk.id,
        success: true,
        error: undefined,
      };
    } catch (err) {
      const error = err instanceof Error ? err.message : 'Unknown error';
      return {
        chunkId: chunk.id,
        success: false,
        error,
      };
    }
  }

  /**
   * Build text to embed from chunk data
   */
  private async buildEmbeddingText(chunk: {
    file_id: number;
    chunk_type: string;
    name: string | null;
    start_line: number;
    end_line: number;
    summary: string;
    content: string;
  } & { file_path?: string }): Promise<string> {
    const parts: string[] = [];

    // Add type and name context
    if (chunk.name) {
      parts.push(`${chunk.chunk_type}: ${chunk.name}`);
    } else {
      parts.push(`${chunk.chunk_type} block`);
    }

    // Add summary
    if (chunk.summary) {
      parts.push(chunk.summary);
    }

    // Add actual content if available
    if (chunk.content && chunk.content.length > 0) {
      const truncatedContent = chunk.content.slice(0, this.config.maxContentLength);
      parts.push(truncatedContent);
    } else if (chunk.file_path) {
      // Try to read content from file
      try {
        const fileContent = await readFile(chunk.file_path, 'utf-8');
        const lines = fileContent.split('\n');
        const chunkLines = lines.slice(chunk.start_line - 1, chunk.end_line);
        const content = chunkLines.join('\n').slice(0, this.config.maxContentLength);
        parts.push(content);
      } catch {
        // File not readable, use summary only
        logger.debug({ filePath: chunk.file_path }, 'Could not read file for embedding');
      }
    }

    return parts.join('\n\n');
  }

  /**
   * Build embedding text for a ChunkForEmbedding
   */
  private async buildEmbeddingTextForChunk(chunk: ChunkForEmbedding): Promise<string> {
    const parts: string[] = [];

    // Add type and name context
    if (chunk.name) {
      parts.push(`${chunk.chunkType}: ${chunk.name}`);
    } else {
      parts.push(`${chunk.chunkType} block`);
    }

    // Add summary
    if (chunk.summary) {
      parts.push(chunk.summary);
    }

    // Try to read content from file
    try {
      const fileContent = await readFile(chunk.filePath, 'utf-8');
      const lines = fileContent.split('\n');
      const chunkLines = lines.slice(chunk.startLine - 1, chunk.endLine);
      const content = chunkLines.join('\n').slice(0, this.config.maxContentLength);
      if (content.length >= this.config.minContentLength) {
        parts.push(content);
      }
    } catch {
      // File not readable, use summary only
      logger.debug({ filePath: chunk.filePath }, 'Could not read file for embedding');
    }

    return parts.join('\n\n');
  }

  /**
   * Store embedding in database
   */
  private async storeEmbedding(chunkId: number, embedding: number[]): Promise<void> {
    // Format embedding as PostgreSQL vector literal
    const embeddingStr = `[${embedding.join(',')}]`;

    await query(
      `SELECT update_chunk_embedding($1, $2::vector)`,
      [chunkId, embeddingStr]
    );
  }

  /**
   * Store embeddings in batch
   */
  async storeEmbeddingsBatch(
    chunkEmbeddings: Array<{ chunkId: number; embedding: number[] }>
  ): Promise<number> {
    if (chunkEmbeddings.length === 0) return 0;

    const chunkIds = chunkEmbeddings.map(ce => ce.chunkId);
    const embeddings = chunkEmbeddings.map(ce => `[${ce.embedding.join(',')}]`);

    const result = await query<{ batch_update_chunk_embeddings: number }>(
      `SELECT batch_update_chunk_embeddings($1::integer[], $2::vector[])`,
      [chunkIds, embeddings]
    );

    return result.rows[0]?.batch_update_chunk_embeddings ?? 0;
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

let embedderInstance: ChunkEmbedder | null = null;

/**
 * Get the singleton chunk embedder instance
 */
export function getChunkEmbedder(config?: Partial<ChunkEmbedderConfig>): ChunkEmbedder {
  if (!embedderInstance || config) {
    embedderInstance = new ChunkEmbedder(config);
  }
  return embedderInstance;
}

/**
 * Reset the singleton (for testing)
 */
export function resetChunkEmbedder(): void {
  embedderInstance = null;
}
