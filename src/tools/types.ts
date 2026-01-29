/**
 * V3 Tool Response Types
 *
 * All tool responses follow a consistent structure.
 * Aggregation tools always include confidence scores.
 */

import type { ConfidenceReport, RequiresManualReview } from '../utils/confidence.js';

// =============================================================================
// Base Response Types
// =============================================================================

/**
 * Standard tool response wrapper
 */
export interface ToolResponse<T> {
  success: boolean;
  data?: T;
  error?: string;
}

// =============================================================================
// Structural Tool Responses (No confidence needed - deterministic)
// =============================================================================

/**
 * V3 Component info response - structural metadata only
 */
export interface GetComponentResponse {
  name: string;
  file: string;
  relativePath: string;
  type: string;
  isServerComponent: boolean;
  isDefaultExport: boolean;
  lineStart: number;
  lineEnd: number;
  lineCount: number;
  propsInterface: string | null;
  hooksUsed: string[];
  componentsRendered: string[];
  importsFrom: string[];
  importedBy: string[];
}

/**
 * V3 Function info response - structural metadata only
 */
export interface GetFunctionResponse {
  name: string;
  file: string;
  relativePath: string;
  type: string;
  isExported: boolean;
  isAsync: boolean;
  parameters: Array<{
    name: string;
    type: string;
    optional: boolean;
    defaultValue?: string;
  }>;
  returnType: string | null;
  lineStart: number;
  lineEnd: number;
  lineCount: number;
  usedInFiles: string[];
  callsTo: string[];
}

/**
 * V3 File metadata response
 */
export interface GetFileMetadataResponse {
  path: string;
  relativePath: string;
  fileType: string;
  lineCount: number;
  lastIndexed: string;
  isServerComponent: boolean;
  hasUseClient: boolean;
  hasUseServer: boolean;
  componentCount: number;
  functionCount: number;
  typeCount: number;
  directImportsCount: number;
  importedByCount: number;
}

/**
 * V3 List exports response
 */
export interface ListExportsResponse {
  file: string;
  exports: Array<{
    name: string;
    type: 'component' | 'function' | 'type' | 'constant' | 'default';
    isDefault: boolean;
    lineNumber: number | null;
  }>;
  totalExports: number;
}

// =============================================================================
// Search Tool Responses
// =============================================================================

/**
 * Search result item
 */
export interface SearchResult {
  name: string;
  type: 'component' | 'function' | 'type' | 'file';
  file: string;
  relativePath: string;
  lineNumber?: number;
  relevanceScore: number;
}

/**
 * V3 Text search response
 */
export interface SearchTextResponse {
  components: Array<{
    name: string;
    type: string;
    file: string;
    line: number | null;
    relevance: number;
  }>;
  functions: Array<{
    name: string;
    type: string;
    file: string;
    line: number | null;
    relevance: number;
  }>;
  totalMatches: number;
}

/**
 * V3 Fuzzy search response
 */
export interface SearchFuzzyResponse {
  results: Array<{
    name: string;
    type: string;
    file: string;
    similarity: number;
  }>;
}

/**
 * V3 Semantic search response
 */
export interface SearchSemanticResponse {
  results: Array<{
    file: string;
    name: string;
    type: string;
    similarity: number;
  }>;
}

// =============================================================================
// Graph Tool Responses (Deterministic)
// =============================================================================

/**
 * Import chain response
 */
export interface FindImportChainResponse {
  found: boolean;
  paths: string[][];
  shortestPath: string[];
  shortestLength: number;
}

/**
 * Circular dependencies response
 */
export interface FindCircularDepsResponse {
  cycles: Array<{
    files: string[];
    length: number;
  }>;
  totalCycles: number;
  affectedFiles: string[];
}

/**
 * Render tree node
 */
export interface RenderTreeNode {
  name: string;
  file: string;
  isServerComponent: boolean;
  isConditional: boolean;
  children: RenderTreeNode[];
}

/**
 * Render tree response
 */
export interface GetRenderTreeResponse {
  tree: RenderTreeNode;
  stats: {
    totalComponents: number;
    maxDepth: number;
    serverComponents: number;
    clientComponents: number;
  };
}

/**
 * Reverse dependencies response
 */
export interface GetReverseDepsResponse {
  file: string;
  dependents: Array<{
    file: string;
    depth: number;
  }>;
  totalDependents: number;
}

// =============================================================================
// Aggregation Tool Responses (Always include confidence)
// =============================================================================

/**
 * Base aggregation response - all aggregation tools extend this
 */
export interface AggregationResponse<T> {
  data: T;
  confidence: ConfidenceReport;
  requiresManualReview: RequiresManualReview[];
  filesAnalyzed: number;
  canProceedWithoutReview: boolean;
}

/**
 * Usage pattern
 */
export interface UsagePattern {
  pattern: string;
  count: number;
  files: string[];
  exampleCode: string;
  confidence: number;
}

/**
 * Property access tracking
 */
export interface PropertyAccess {
  property: string;
  count: number;
  usageTypes: string[];
  confidence: number;
}

/**
 * Usage analysis data
 */
export interface UsageAnalysisData {
  target: string;
  targetType: string;
  totalFiles: number;
  usagePatterns: UsagePattern[];
  propertiesAccessed: PropertyAccess[];
}

/**
 * V3 analyze_usage response
 */
export type AnalyzeUsageResponse = AggregationResponse<UsageAnalysisData>;

/**
 * Impact analysis data
 */
export interface ImpactAnalysisData {
  changeType: string;
  target: string;
  affectedFiles: Array<{
    file: string;
    impactType: 'direct' | 'indirect';
    changeRequired: boolean;
    confidence: number;
  }>;
  breakingChange: boolean;
  estimatedScope: 'small' | 'medium' | 'large';
}

/**
 * V3 analyze_impact response
 */
export type AnalyzeImpactResponse = AggregationResponse<ImpactAnalysisData>;

/**
 * Consistency analysis data
 */
export interface ConsistencyAnalysisData {
  pattern: string;
  variations: Array<{
    description: string;
    count: number;
    files: string[];
    exampleCode: string;
    confidence: number;
  }>;
  mostCommonVariation: string;
  consistencyScore: number;
}

/**
 * V3 analyze_consistency response
 */
export type AnalyzeConsistencyResponse = AggregationResponse<ConsistencyAnalysisData>;

/**
 * Error analysis data
 */
export interface ErrorAnalysisData {
  errorMessage: string;
  potentialCauses: Array<{
    name: string;
    likelihood: number;
    files: string[];
    explanation: string;
    confidence: number;
  }>;
  relatedPatterns: string[];
}

/**
 * V3 analyze_error response
 */
export type AnalyzeErrorResponse = AggregationResponse<ErrorAnalysisData>;

/**
 * Codebase query data
 */
export interface QueryCodebaseData {
  question: string;
  answer: string;
  relevantFiles: Array<{
    file: string;
    relevance: number;
  }>;
  codeExamples: Array<{
    file: string;
    code: string;
    description: string;
  }>;
}

/**
 * V3 query_codebase response
 */
export type QueryCodebaseResponse = AggregationResponse<QueryCodebaseData>;

// =============================================================================
// Utility Tool Responses
// =============================================================================

/**
 * Health check response
 */
export interface HealthCheckResponse {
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

/**
 * Config response
 */
export interface GetConfigResponse {
  workspace: string;
  databaseUrl: string; // masked
  ollamaHost: string;
  embeddingModel: string;
  aggregationModel: string;
  schemaVersion: string;
}

/**
 * Index status response
 */
export interface IndexStatusResponse {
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
