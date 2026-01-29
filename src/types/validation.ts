/**
 * V4 Validation Types
 *
 * Types for the tiered validation system that validates qwen extractions
 * against AST ground truth and Claude API.
 */

// =============================================================================
// CHECK RESULT TYPES
// =============================================================================

/**
 * Severity levels for validation issues
 */
export type CheckSeverity = 'critical' | 'major' | 'minor';

/**
 * A specific check failure
 */
export interface CheckFailure {
  type: string;
  severity: CheckSeverity;
  message: string;
  expected?: unknown;
  actual?: unknown;
  details?: Record<string, unknown>;
}

/**
 * A warning that doesn't block validation
 */
export interface CheckWarning {
  type: string;
  severity: 'major' | 'minor';
  message: string;
  details?: Record<string, unknown>;
}

/**
 * Result of automated checks (Tier 1)
 */
export interface AutomatedCheckResult {
  passedAll: boolean;
  criticalFailures: number;
  majorFailures: number;
  failures: CheckFailure[];
  warnings: CheckWarning[];
  checksRun: string[];
  duration_ms: number;
}

// =============================================================================
// VALIDATION RESULT TYPES
// =============================================================================

/**
 * Methods used to validate an extraction
 */
export type ValidationMethod =
  | 'automated'           // All automated checks passed
  | 'automated-with-warnings'  // Automated passed with warnings
  | 'claude-approved'     // Claude validated qwen's extraction
  | 'claude-corrected'    // Claude corrected qwen's extraction
  | 'needs-human-review'; // Neither automated nor Claude could validate

/**
 * Overall validation result for a file
 */
export interface ValidationResult {
  valid: boolean;
  confidence: number;  // 0.0-1.0
  method: ValidationMethod;

  // Original extraction (may be replaced by correction)
  extraction: SemanticExtraction;

  // Issues and warnings
  warnings?: CheckWarning[];
  originalIssues?: ClaudeValidationIssue[];

  // Timing
  validated_at: Date;
  duration_ms: number;
}

// =============================================================================
// SEMANTIC EXTRACTION TYPES
// =============================================================================

/**
 * Semantic chunk extracted by qwen
 */
export interface SemanticChunk {
  chunkType: 'component' | 'function' | 'hook' | 'type' | 'imports' | 'constants';
  name: string | null;
  startLine: number;
  endLine: number;
  summary: string;
  dependencies: string[];
  confidence: number;
}

/**
 * State usage extracted by qwen
 */
export interface StateUsage {
  hookType: 'useState' | 'useReducer' | 'useContext' | 'useRef' | 'custom';
  stateName: string;
  setterName: string | null;
  initialValue: string | null;
  stateShape: Record<string, unknown> | null;
  flowsTo: StateFlowTarget[];
  accessPatterns: string[];
  line: number;
  confidence: number;
}

/**
 * Target of state flow
 */
export interface StateFlowTarget {
  component: string;
  prop: string;
  file: string | undefined;
}

/**
 * Effect usage extracted by qwen
 */
export interface EffectUsage {
  effectType: 'useEffect' | 'useLayoutEffect' | 'useMemo' | 'useCallback';
  dependencies: string[] | null;
  hasEmptyDeps: boolean;
  hasNoDeps: boolean;
  hasCleanup: boolean;
  readsState: string[];
  writesState: string[];
  triggers: string[];
  sideEffects: string[];
  potentialIssues: string[];
  startLine: number;
  endLine: number;
  confidence: number;
}

/**
 * Render relationship extracted by qwen
 */
export interface RenderRelationship {
  childComponent: string;
  propsPassedRaw: Record<string, string>;
  statePropsMapping: Record<string, string>;
  isConditional: boolean;
  condition: string | null;
  line: number;
  confidence: number;
}

/**
 * Function/hook call extracted by qwen
 */
export interface CallUsage {
  callee: string;
  isHook: boolean;
  isAsync: boolean;
  arguments: string[];
  line: number;
  confidence: number;
}

/**
 * Uncertainty reported by qwen
 */
export interface Uncertainty {
  item: string;
  reason: string;
  suggestedAction: 'needs_claude_review' | 'needs_human_review';
}

/**
 * Complete semantic extraction from qwen
 */
export interface SemanticExtraction {
  summary: string;
  summaryConfidence: number;
  chunks: SemanticChunk[];
  stateUsage: StateUsage[];
  effects: EffectUsage[];
  renders: RenderRelationship[];
  calls: CallUsage[];
  uncertainties: Uncertainty[];

  // Metadata
  qwenModel: string;
  promptVersion: string;
  extractedAt: Date;
}

// =============================================================================
// CLAUDE VALIDATION TYPES
// =============================================================================

/**
 * Issue found by Claude during validation
 */
export interface ClaudeValidationIssue {
  type:
    | 'missed_component'
    | 'wrong_relationship'
    | 'bad_state_shape'
    | 'missed_state_flow'
    | 'false_positive_issue'
    | 'missed_issue'
    | 'wrong_confidence'
    | 'bad_chunk_boundary';
  location: string;  // Component/function name or line number
  description: string;
  severity: CheckSeverity;
  correction?: string;
}

/**
 * Claude's validation response
 */
export interface ClaudeValidationResponse {
  isValid: boolean;
  completenessScore: number;  // 0-100
  accuracyScore: number;      // 0-100
  issues: ClaudeValidationIssue[];
  correctedExtraction: SemanticExtraction | null;
  reasoning: string | undefined;
}

// =============================================================================
// AST GROUND TRUTH TYPES
// =============================================================================

/**
 * AST data used as ground truth for validation
 */
export interface AstGroundTruth {
  lineCount: number;
  components: AstComponent[];
  functions: AstFunction[];
  exports: AstExport[];
  imports: AstImport[];
  stateHooks: AstStateHook[];
  effectHooks: AstEffectHook[];
}

/**
 * Component from AST
 */
export interface AstComponent {
  name: string;
  lineStart: number;
  lineEnd: number;
  propsInterface: string | null;
  hooksUsed: string[];
  renders: string[];  // PascalCase component names rendered
}

/**
 * Function from AST
 */
export interface AstFunction {
  name: string;
  lineStart: number;
  lineEnd: number;
  isExported: boolean;
  isAsync: boolean;
  parameters: string[];
}

/**
 * Export from AST
 */
export interface AstExport {
  name: string;
  isExported: boolean;
  exportType: 'default' | 'named' | 're-export';
}

/**
 * Import from AST
 */
export interface AstImport {
  targetPath: string;
  importedNames: string[];
  isTypeOnly: boolean;
}

/**
 * State hook from AST
 */
export interface AstStateHook {
  hookName: string;  // useState, useReducer, etc.
  stateName: string;
  setterName: string | null;
  line: number;
}

/**
 * Effect hook from AST
 */
export interface AstEffectHook {
  hookName: string;  // useEffect, useMemo, etc.
  line: number;
}

// =============================================================================
// VALIDATION LOG TYPES
// =============================================================================

/**
 * Entry in the validation log
 */
export interface ValidationLogEntry {
  id?: number;
  fileId: number;
  validationType: 'automated' | 'claude' | 'human';
  result: 'passed' | 'failed' | 'corrected' | 'skipped';
  checkName?: string;
  expectedValue?: unknown;
  actualValue?: unknown;
  confidence?: number;
  details?: Record<string, unknown>;
  errorMessage?: string;
  createdAt?: Date;
}

// =============================================================================
// GOLDEN DATASET TYPES
// =============================================================================

/**
 * Entry in the golden dataset
 */
export interface GoldenDatasetEntry {
  id: number | undefined;
  filePath: string;
  fileContent: string;
  fileHash: string;

  // qwen's extraction
  qwenExtraction: SemanticExtraction;
  qwenModel: string;
  qwenPromptVersion: string;

  // Claude's validation
  claudeValidation: ClaudeValidationResponse | undefined;
  claudeCorrections: SemanticExtraction | undefined;
  claudeModel: string | undefined;

  // Ground truth
  groundTruth: SemanticExtraction;
  humanApproved: boolean;
  humanNotes: string | undefined;
  approvedAt: Date | undefined;
  approvedBy: string | undefined;
}

/**
 * Benchmark run results
 */
export interface BenchmarkRunResult {
  id?: number;
  runAt: Date;
  qwenModel: string;
  promptVersion: string;

  // Results
  filesTested: number;
  accuracyScore: number;  // 0-100
  completenessScore: number;  // 0-100

  // Per-category scores
  componentAccuracy: number;
  stateAccuracy: number;
  effectAccuracy: number;
  relationshipAccuracy: number;

  // Details
  failures: BenchmarkFailure[];
  passed: boolean;
}

/**
 * A specific failure in the benchmark
 */
export interface BenchmarkFailure {
  file: string;
  issue: string;
  expected: unknown;
  actual: unknown;
  category: 'component' | 'state' | 'effect' | 'relationship';
}

// =============================================================================
// CONFIGURATION TYPES
// =============================================================================

/**
 * Validation configuration
 */
export interface ValidationConfig {
  // Tier 1: Automated checks
  automatedChecks: {
    enabled: boolean;
    componentCountTolerance: number;  // Allow N difference before warning
    exportCoverageTreshold: number;   // Minimum % of exports that must be captured
    lineCoverageThreshold: number;    // Minimum % of lines covered by chunks
    lowConfidenceThreshold: number;   // Items below this trigger warnings
  };

  // Tier 2: Claude validation
  claudeValidation: {
    enabled: boolean;
    triggerOnCriticalFailure: boolean;
    randomSampleRate: number;  // % of files to validate randomly
    model: string;             // claude-sonnet-4-20250514, etc.
    maxTokens: number;
    timeoutMs: number;
  };

  // Confidence thresholds
  confidence: {
    automatedPassThreshold: number;     // Confidence when all automated checks pass
    automatedWarningThreshold: number;  // Confidence when automated has warnings
    claudeApprovedThreshold: number;    // Confidence when Claude approves
    claudeCorrectedThreshold: number;   // Confidence when Claude corrects
    humanReviewThreshold: number;       // Confidence when flagged for human review
  };

  // Prompt versions for tracking
  qwenModel: string;
  promptVersion: string;
}

/**
 * Default validation configuration
 */
export const DEFAULT_VALIDATION_CONFIG: ValidationConfig = {
  automatedChecks: {
    enabled: true,
    componentCountTolerance: 1,
    exportCoverageTreshold: 0.8,
    lineCoverageThreshold: 0.5,
    lowConfidenceThreshold: 0.6,
  },

  claudeValidation: {
    enabled: true,
    triggerOnCriticalFailure: true,
    randomSampleRate: 0.05,  // 5%
    model: 'claude-sonnet-4-20250514',
    maxTokens: 8000,
    timeoutMs: 60000,
  },

  confidence: {
    automatedPassThreshold: 0.85,
    automatedWarningThreshold: 0.6,
    claudeApprovedThreshold: 0.95,
    claudeCorrectedThreshold: 0.9,
    humanReviewThreshold: 0.4,
  },

  qwenModel: 'qwen2.5-coder:7b',
  promptVersion: '1.0.0',
};
