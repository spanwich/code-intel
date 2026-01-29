/**
 * Services Module
 *
 * Exports all service functions.
 */

export {
  parseFile,
  hasClientOnlyCode,
  type ParsedFile,
  type ParsedComponent,
  type ParsedFunction,
  type ParsedType,
  type ParsedImport,
  type ParsedExport,
} from './parser.js';

export {
  indexFiles,
  indexDirectory,
  indexProject,
  getFilesToIndex,
  shouldIgnore,
  isIndexableFile,
  type IndexResult,
} from './indexer.js';

// V3: Ollama service for embeddings and aggregation
export {
  OllamaService,
  getOllamaService,
  resetOllamaService,
  type OllamaConfig,
  type OllamaHealthStatus,
  type AggregationResult,
} from './ollama.js';

// V3: Aggregation service for multi-file analysis
export {
  AggregationService,
  getAggregationService,
  resetAggregationService,
  type UsageAnalysisResult,
  type ImpactAnalysisResult,
  type ConsistencyAnalysisResult,
  type ErrorAnalysisResult,
  type QueryCodebaseResult,
} from './aggregation.js';

// V3: Error patterns for analyze_error
export {
  findMatchingPatterns,
  getSearchTermsForError,
  calculatePatternConfidence,
  ERROR_PATTERNS,
  type ErrorPattern,
} from './error-patterns.js';
