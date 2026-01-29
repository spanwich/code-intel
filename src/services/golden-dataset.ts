/**
 * Golden Dataset Service
 *
 * Manages the golden dataset used to benchmark qwen extraction accuracy.
 *
 * Workflow:
 * 1. Select representative files from codebase
 * 2. Run qwen extraction on each file
 * 3. Have Claude validate and correct extractions
 * 4. Human reviews and approves as ground truth
 * 5. Run benchmarks to measure accuracy
 *
 * Target: >90% accuracy before production use
 */

import { createHash } from 'crypto';
import { readFile } from 'fs/promises';
import { query } from '../db/client.js';
import { createLogger } from '../utils/logger.js';
import { parseFile } from './parser.js';
import { getOllamaService } from './ollama.js';
import { validateWithClaude } from './claude-client.js';
import {
  extractSemanticData,
  PROMPT_VERSION,
} from '../prompts/semantic-extraction.js';
import type {
  SemanticExtraction,
  GoldenDatasetEntry,
  BenchmarkRunResult,
  BenchmarkFailure,
  ClaudeValidationResponse,
} from '../types/validation.js';

const logger = createLogger('golden-dataset');

// =============================================================================
// FILE SELECTION CRITERIA
// =============================================================================

/**
 * Criteria for selecting representative files
 */
export interface FileSelectionCriteria {
  minStateHooks?: number;      // Files with >= N state hooks
  minEffectHooks?: number;     // Files with >= N effect hooks
  minComponents?: number;      // Files with >= N components
  hasComplexHierarchy?: boolean; // Files that render multiple components
  minLineCount?: number;       // Files with >= N lines
  maxLineCount?: number;       // Files with <= N lines
  fileTypes?: string[];        // Specific file types (component, hook, etc.)
  pathPatterns?: string[];     // Glob patterns to match
  excludePatterns?: string[];  // Patterns to exclude
}

/**
 * Find files matching selection criteria
 */
export async function findCandidateFiles(
  _workspacePath: string,
  criteria: FileSelectionCriteria = {}
): Promise<Array<{
  path: string;
  relativePath: string;
  stateHooks: number;
  effectHooks: number;
  components: number;
  loc: number;
  score: number;
}>> {
  // Query indexed files from database
  const result = await query<{
    id: number;
    path: string;
    relative_path: string;
    file_type: string;
    loc: number;
  }>(`
    SELECT f.id, f.path, f.relative_path, f.file_type, f.loc
    FROM files f
    WHERE f.path NOT LIKE '%node_modules%'
      AND f.path NOT LIKE '%.d.ts'
      AND f.path NOT LIKE '%/__tests__%'
      AND f.path NOT LIKE '%/test/%'
      AND f.path NOT LIKE '%.test.%'
      AND f.path NOT LIKE '%.spec.%'
      ${criteria.minLineCount ? `AND f.loc >= ${criteria.minLineCount}` : ''}
      ${criteria.maxLineCount ? `AND f.loc <= ${criteria.maxLineCount}` : ''}
      ${criteria.fileTypes?.length ? `AND f.file_type = ANY($1)` : ''}
    ORDER BY f.loc DESC
    LIMIT 500
  `, criteria.fileTypes?.length ? [criteria.fileTypes] : []);

  // Enrich with component and hook counts
  const candidates = await Promise.all(
    result.rows.map(async (row) => {
      // Get component count
      const compResult = await query<{ count: string }>(`
        SELECT COUNT(*) as count FROM components WHERE file_id = $1
      `, [row.id]);

      // Get hook counts from components
      const hooksResult = await query<{ ast_data: { hooks?: Array<{ name: string }> } }>(`
        SELECT ast_data FROM components WHERE file_id = $1
      `, [row.id]);

      let stateHooks = 0;
      let effectHooks = 0;
      for (const comp of hooksResult.rows) {
        const hooks = comp.ast_data?.hooks ?? [];
        for (const hook of hooks) {
          if (['useState', 'useReducer'].includes(hook.name)) stateHooks++;
          if (['useEffect', 'useLayoutEffect', 'useMemo', 'useCallback'].includes(hook.name)) effectHooks++;
        }
      }

      const components = parseInt(compResult.rows[0]?.count ?? '0', 10);

      // Calculate a score based on complexity
      const score = (
        stateHooks * 3 +
        effectHooks * 2 +
        components * 2 +
        Math.min(row.loc / 100, 5)
      );

      return {
        path: row.path,
        relativePath: row.relative_path,
        stateHooks,
        effectHooks,
        components,
        loc: row.loc,
        score,
      };
    })
  );

  // Apply criteria filters
  let filtered = candidates;

  if (criteria.minStateHooks !== undefined) {
    filtered = filtered.filter(f => f.stateHooks >= criteria.minStateHooks!);
  }
  if (criteria.minEffectHooks !== undefined) {
    filtered = filtered.filter(f => f.effectHooks >= criteria.minEffectHooks!);
  }
  if (criteria.minComponents !== undefined) {
    filtered = filtered.filter(f => f.components >= criteria.minComponents!);
  }
  if (criteria.excludePatterns?.length) {
    filtered = filtered.filter(f =>
      !criteria.excludePatterns!.some(p => f.path.includes(p))
    );
  }

  // Sort by score descending
  filtered.sort((a, b) => b.score - a.score);

  return filtered;
}

// =============================================================================
// GOLDEN DATASET CRUD
// =============================================================================

/**
 * Add a file to the golden dataset
 */
export async function addToGoldenDataset(
  filePath: string,
  content: string,
  qwenExtraction: SemanticExtraction,
  groundTruth: SemanticExtraction,
  options: {
    claudeValidation?: ClaudeValidationResponse;
    claudeCorrections?: SemanticExtraction;
    claudeModel?: string;
    humanNotes?: string;
    approvedBy?: string;
  } = {}
): Promise<number> {
  const fileHash = createHash('sha256').update(content).digest('hex');

  const result = await query<{ id: number }>(`
    INSERT INTO golden_dataset (
      file_path, file_content, file_hash,
      qwen_extraction, qwen_model, qwen_prompt_version,
      claude_validation, claude_corrections, claude_model,
      ground_truth, human_approved, human_notes, approved_by, approved_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
    ON CONFLICT (file_path, qwen_prompt_version) DO UPDATE SET
      file_content = EXCLUDED.file_content,
      file_hash = EXCLUDED.file_hash,
      qwen_extraction = EXCLUDED.qwen_extraction,
      claude_validation = EXCLUDED.claude_validation,
      claude_corrections = EXCLUDED.claude_corrections,
      claude_model = EXCLUDED.claude_model,
      ground_truth = EXCLUDED.ground_truth,
      human_approved = EXCLUDED.human_approved,
      human_notes = EXCLUDED.human_notes,
      approved_by = EXCLUDED.approved_by,
      approved_at = EXCLUDED.approved_at,
      updated_at = NOW()
    RETURNING id
  `, [
    filePath,
    content,
    fileHash,
    JSON.stringify(qwenExtraction),
    qwenExtraction.qwenModel,
    qwenExtraction.promptVersion,
    options.claudeValidation ? JSON.stringify(options.claudeValidation) : null,
    options.claudeCorrections ? JSON.stringify(options.claudeCorrections) : null,
    options.claudeModel ?? null,
    JSON.stringify(groundTruth),
    !!options.approvedBy,
    options.humanNotes ?? null,
    options.approvedBy ?? null,
    options.approvedBy ? new Date() : null,
  ]);

  return result.rows[0]!.id;
}

/**
 * Get all entries in the golden dataset
 */
export async function getGoldenDataset(
  options: {
    approvedOnly?: boolean;
    promptVersion?: string;
    limit?: number;
  } = {}
): Promise<GoldenDatasetEntry[]> {
  const result = await query<{
    id: number;
    file_path: string;
    file_content: string;
    file_hash: string;
    qwen_extraction: SemanticExtraction;
    qwen_model: string;
    qwen_prompt_version: string;
    claude_validation: ClaudeValidationResponse | null;
    claude_corrections: SemanticExtraction | null;
    claude_model: string | null;
    ground_truth: SemanticExtraction;
    human_approved: boolean;
    human_notes: string | null;
    approved_at: Date | null;
    approved_by: string | null;
  }>(`
    SELECT * FROM golden_dataset
    WHERE 1=1
      ${options.approvedOnly ? 'AND human_approved = TRUE' : ''}
      ${options.promptVersion ? `AND qwen_prompt_version = $1` : ''}
    ORDER BY file_path
    ${options.limit ? `LIMIT ${options.limit}` : ''}
  `, options.promptVersion ? [options.promptVersion] : []);

  return result.rows.map(row => ({
    id: row.id,
    filePath: row.file_path,
    fileContent: row.file_content,
    fileHash: row.file_hash,
    qwenExtraction: row.qwen_extraction,
    qwenModel: row.qwen_model,
    qwenPromptVersion: row.qwen_prompt_version,
    claudeValidation: row.claude_validation ?? undefined,
    claudeCorrections: row.claude_corrections ?? undefined,
    claudeModel: row.claude_model ?? undefined,
    groundTruth: row.ground_truth,
    humanApproved: row.human_approved,
    humanNotes: row.human_notes ?? undefined,
    approvedAt: row.approved_at ?? undefined,
    approvedBy: row.approved_by ?? undefined,
  }));
}

/**
 * Get a single golden dataset entry
 */
export async function getGoldenEntry(id: number): Promise<GoldenDatasetEntry | null> {
  // Query specific entry by ID
  const result = await query<{
    id: number;
    file_path: string;
    file_content: string;
    file_hash: string;
    qwen_extraction: SemanticExtraction;
    qwen_model: string;
    qwen_prompt_version: string;
    claude_validation: ClaudeValidationResponse | null;
    claude_corrections: SemanticExtraction | null;
    claude_model: string | null;
    ground_truth: SemanticExtraction;
    human_approved: boolean;
    human_notes: string | null;
    approved_at: Date | null;
    approved_by: string | null;
  }>(`SELECT * FROM golden_dataset WHERE id = $1`, [id]);

  const row = result.rows[0];
  if (!row) return null;

  return {
    id: row.id,
    filePath: row.file_path,
    fileContent: row.file_content,
    fileHash: row.file_hash,
    qwenExtraction: row.qwen_extraction,
    qwenModel: row.qwen_model,
    qwenPromptVersion: row.qwen_prompt_version,
    claudeValidation: row.claude_validation ?? undefined,
    claudeCorrections: row.claude_corrections ?? undefined,
    claudeModel: row.claude_model ?? undefined,
    groundTruth: row.ground_truth,
    humanApproved: row.human_approved,
    humanNotes: row.human_notes ?? undefined,
    approvedAt: row.approved_at ?? undefined,
    approvedBy: row.approved_by ?? undefined,
  };
}

/**
 * Approve a golden dataset entry
 */
export async function approveGoldenEntry(
  id: number,
  groundTruth: SemanticExtraction,
  approvedBy: string,
  notes?: string
): Promise<void> {
  await query(`
    UPDATE golden_dataset SET
      ground_truth = $1,
      human_approved = TRUE,
      approved_by = $2,
      approved_at = NOW(),
      human_notes = $3,
      updated_at = NOW()
    WHERE id = $4
  `, [JSON.stringify(groundTruth), approvedBy, notes ?? null, id]);
}

/**
 * Remove an entry from the golden dataset
 */
export async function removeFromGoldenDataset(id: number): Promise<boolean> {
  const result = await query(`DELETE FROM golden_dataset WHERE id = $1`, [id]);
  return (result.rowCount ?? 0) > 0;
}

// =============================================================================
// EXTRACTION PIPELINE
// =============================================================================

/**
 * Run the full extraction and validation pipeline for a file
 */
export async function processFileForGolden(
  filePath: string,
  options: {
    runClaudeValidation?: boolean;
    claudeModel?: string;
  } = {}
): Promise<{
  success: boolean;
  extraction: SemanticExtraction | undefined;
  claudeValidation: ClaudeValidationResponse | undefined;
  error: string | undefined;
}> {
  try {
    // Read file content
    const content = await readFile(filePath, 'utf-8');

    // Parse with AST
    const parsed = parseFile(filePath, content);

    // Run qwen extraction
    const ollama = getOllamaService();
    const config = ollama.getConfig();

    const extractionResult = await extractSemanticData(
      filePath,
      content,
      parsed,
      (prompt, system) => ollama.generate(prompt, system),
      config.aggregationModel
    );

    if ('error' in extractionResult) {
      return {
        success: false,
        extraction: undefined,
        claudeValidation: undefined,
        error: extractionResult.error,
      };
    }

    // Optionally run Claude validation
    let claudeValidation: ClaudeValidationResponse | undefined;
    if (options.runClaudeValidation) {
      try {
        claudeValidation = await validateWithClaude(content, extractionResult, {
          model: options.claudeModel ?? 'claude-sonnet-4-20250514',
          maxTokens: 8000,
          timeoutMs: 60000,
        });
      } catch (error) {
        logger.warn({ error, filePath }, 'Claude validation failed');
      }
    }

    return {
      success: true,
      extraction: extractionResult,
      claudeValidation,
      error: undefined,
    };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return {
      success: false,
      extraction: undefined,
      claudeValidation: undefined,
      error: errorMessage,
    };
  }
}

// =============================================================================
// BENCHMARKING
// =============================================================================

/**
 * Compare two extractions and calculate accuracy metrics
 */
export function compareExtractions(
  actual: SemanticExtraction,
  expected: SemanticExtraction
): {
  componentAccuracy: number;
  stateAccuracy: number;
  effectAccuracy: number;
  relationshipAccuracy: number;
  overallAccuracy: number;
  failures: BenchmarkFailure[];
} {
  const failures: BenchmarkFailure[] = [];

  // Compare chunks (components)
  const expectedComponents = new Set(
    expected.chunks.filter(c => c.chunkType === 'component').map(c => c.name)
  );
  const actualComponents = new Set(
    actual.chunks.filter(c => c.chunkType === 'component').map(c => c.name)
  );

  let componentMatches = 0;
  for (const comp of expectedComponents) {
    if (actualComponents.has(comp)) {
      componentMatches++;
    } else {
      failures.push({
        file: '',
        issue: `Missing component: ${comp}`,
        expected: comp,
        actual: null,
        category: 'component',
      });
    }
  }
  // Check for extra components (false positives)
  for (const comp of actualComponents) {
    if (!expectedComponents.has(comp)) {
      failures.push({
        file: '',
        issue: `Extra component: ${comp}`,
        expected: null,
        actual: comp,
        category: 'component',
      });
    }
  }
  const componentAccuracy = expectedComponents.size > 0
    ? (componentMatches / expectedComponents.size) * 100
    : 100;

  // Compare state usage
  const expectedState = new Map(
    expected.stateUsage.map(s => [s.stateName, s])
  );
  const actualState = new Map(
    actual.stateUsage.map(s => [s.stateName, s])
  );

  let stateMatches = 0;
  for (const [name, exp] of expectedState) {
    const act = actualState.get(name);
    if (act) {
      // Check if hookType matches
      if (act.hookType === exp.hookType) {
        stateMatches++;
      } else {
        failures.push({
          file: '',
          issue: `State ${name} has wrong hookType`,
          expected: exp.hookType,
          actual: act.hookType,
          category: 'state',
        });
      }
    } else {
      failures.push({
        file: '',
        issue: `Missing state: ${name}`,
        expected: name,
        actual: null,
        category: 'state',
      });
    }
  }
  const stateAccuracy = expectedState.size > 0
    ? (stateMatches / expectedState.size) * 100
    : 100;

  // Compare effects
  let effectMatches = 0;
  const expectedEffects = expected.effects;
  const actualEffects = actual.effects;

  // Match effects by line number (approximate)
  for (const exp of expectedEffects) {
    const match = actualEffects.find(act =>
      act.effectType === exp.effectType &&
      Math.abs(act.startLine - exp.startLine) <= 2
    );
    if (match) {
      effectMatches++;
    } else {
      failures.push({
        file: '',
        issue: `Missing effect: ${exp.effectType} at line ${exp.startLine}`,
        expected: exp,
        actual: null,
        category: 'effect',
      });
    }
  }
  const effectAccuracy = expectedEffects.length > 0
    ? (effectMatches / expectedEffects.length) * 100
    : 100;

  // Compare render relationships
  const expectedRenders = new Set(
    expected.renders.map(r => r.childComponent)
  );
  const actualRenders = new Set(
    actual.renders.map(r => r.childComponent)
  );

  let relationshipMatches = 0;
  for (const comp of expectedRenders) {
    if (actualRenders.has(comp)) {
      relationshipMatches++;
    } else {
      failures.push({
        file: '',
        issue: `Missing render relationship: ${comp}`,
        expected: comp,
        actual: null,
        category: 'relationship',
      });
    }
  }
  const relationshipAccuracy = expectedRenders.size > 0
    ? (relationshipMatches / expectedRenders.size) * 100
    : 100;

  // Calculate overall accuracy (weighted average)
  const weights = {
    component: 0.3,
    state: 0.3,
    effect: 0.2,
    relationship: 0.2,
  };

  const overallAccuracy =
    componentAccuracy * weights.component +
    stateAccuracy * weights.state +
    effectAccuracy * weights.effect +
    relationshipAccuracy * weights.relationship;

  return {
    componentAccuracy,
    stateAccuracy,
    effectAccuracy,
    relationshipAccuracy,
    overallAccuracy,
    failures,
  };
}

/**
 * Run benchmark against the golden dataset
 */
export async function runBenchmark(
  options: {
    promptVersion?: string;
    approvedOnly?: boolean;
  } = {}
): Promise<BenchmarkRunResult> {
  const ollama = getOllamaService();
  const config = ollama.getConfig();

  // Get golden dataset entries
  const getOptions: { approvedOnly?: boolean; promptVersion?: string; limit?: number } = {
    approvedOnly: options.approvedOnly ?? true,
  };
  if (options.promptVersion !== undefined) {
    getOptions.promptVersion = options.promptVersion;
  }
  const entries = await getGoldenDataset(getOptions);

  if (entries.length === 0) {
    return {
      runAt: new Date(),
      qwenModel: config.aggregationModel,
      promptVersion: options.promptVersion ?? PROMPT_VERSION,
      filesTested: 0,
      accuracyScore: 0,
      completenessScore: 0,
      componentAccuracy: 0,
      stateAccuracy: 0,
      effectAccuracy: 0,
      relationshipAccuracy: 0,
      failures: [],
      passed: false,
    };
  }

  const allFailures: BenchmarkFailure[] = [];
  let totalComponent = 0;
  let totalState = 0;
  let totalEffect = 0;
  let totalRelationship = 0;

  for (const entry of entries) {
    // Run fresh extraction
    const result = await processFileForGolden(entry.filePath);

    if (!result.success || !result.extraction) {
      allFailures.push({
        file: entry.filePath,
        issue: `Extraction failed: ${result.error}`,
        expected: 'successful extraction',
        actual: result.error,
        category: 'component',
      });
      continue;
    }

    // Compare against ground truth
    const comparison = compareExtractions(result.extraction, entry.groundTruth);

    // Add file path to failures
    for (const failure of comparison.failures) {
      allFailures.push({
        ...failure,
        file: entry.filePath,
      });
    }

    totalComponent += comparison.componentAccuracy;
    totalState += comparison.stateAccuracy;
    totalEffect += comparison.effectAccuracy;
    totalRelationship += comparison.relationshipAccuracy;
  }

  const filesTested = entries.length;
  const componentAccuracy = totalComponent / filesTested;
  const stateAccuracy = totalState / filesTested;
  const effectAccuracy = totalEffect / filesTested;
  const relationshipAccuracy = totalRelationship / filesTested;

  const overallAccuracy =
    componentAccuracy * 0.3 +
    stateAccuracy * 0.3 +
    effectAccuracy * 0.2 +
    relationshipAccuracy * 0.2;

  // Completeness is based on how many items were found vs expected
  const completenessScore = overallAccuracy; // Simplified for now

  const benchmarkResult: BenchmarkRunResult = {
    runAt: new Date(),
    qwenModel: config.aggregationModel,
    promptVersion: options.promptVersion ?? PROMPT_VERSION,
    filesTested,
    accuracyScore: overallAccuracy,
    completenessScore,
    componentAccuracy,
    stateAccuracy,
    effectAccuracy,
    relationshipAccuracy,
    failures: allFailures,
    passed: overallAccuracy >= 90,
  };

  // Store benchmark run
  await query(`
    INSERT INTO golden_benchmark_runs (
      qwen_model, prompt_version, files_tested,
      accuracy_score, completeness_score,
      component_accuracy, state_accuracy, effect_accuracy, relationship_accuracy,
      failures
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
  `, [
    benchmarkResult.qwenModel,
    benchmarkResult.promptVersion,
    benchmarkResult.filesTested,
    benchmarkResult.accuracyScore,
    benchmarkResult.completenessScore,
    benchmarkResult.componentAccuracy,
    benchmarkResult.stateAccuracy,
    benchmarkResult.effectAccuracy,
    benchmarkResult.relationshipAccuracy,
    JSON.stringify(benchmarkResult.failures),
  ]);

  return benchmarkResult;
}

/**
 * Get benchmark history
 */
export async function getBenchmarkHistory(
  limit: number = 10
): Promise<BenchmarkRunResult[]> {
  const result = await query<{
    id: number;
    run_at: Date;
    qwen_model: string;
    prompt_version: string;
    files_tested: number;
    accuracy_score: number;
    completeness_score: number;
    component_accuracy: number;
    state_accuracy: number;
    effect_accuracy: number;
    relationship_accuracy: number;
    failures: BenchmarkFailure[];
    passed: boolean;
  }>(`
    SELECT * FROM golden_benchmark_runs
    ORDER BY run_at DESC
    LIMIT $1
  `, [limit]);

  return result.rows.map(row => ({
    id: row.id,
    runAt: row.run_at,
    qwenModel: row.qwen_model,
    promptVersion: row.prompt_version,
    filesTested: row.files_tested,
    accuracyScore: row.accuracy_score,
    completenessScore: row.completeness_score,
    componentAccuracy: row.component_accuracy,
    stateAccuracy: row.state_accuracy,
    effectAccuracy: row.effect_accuracy,
    relationshipAccuracy: row.relationship_accuracy,
    failures: row.failures,
    passed: row.passed,
  }));
}

// =============================================================================
// STATISTICS
// =============================================================================

/**
 * Get golden dataset statistics
 */
export async function getGoldenStats(): Promise<{
  totalEntries: number;
  approvedEntries: number;
  pendingEntries: number;
  latestPromptVersion: string;
  latestBenchmarkScore: number | null;
  benchmarkPassed: boolean | null;
}> {
  const countResult = await query<{
    total: string;
    approved: string;
    pending: string;
  }>(`
    SELECT
      COUNT(*) as total,
      COUNT(*) FILTER (WHERE human_approved = TRUE) as approved,
      COUNT(*) FILTER (WHERE human_approved = FALSE) as pending
    FROM golden_dataset
  `);

  const latestBenchmark = await query<{
    accuracy_score: number;
    passed: boolean;
    prompt_version: string;
  }>(`
    SELECT accuracy_score, passed, prompt_version
    FROM golden_benchmark_runs
    ORDER BY run_at DESC
    LIMIT 1
  `);

  const row = countResult.rows[0]!;
  const benchmark = latestBenchmark.rows[0];

  return {
    totalEntries: parseInt(row.total, 10),
    approvedEntries: parseInt(row.approved, 10),
    pendingEntries: parseInt(row.pending, 10),
    latestPromptVersion: benchmark?.prompt_version ?? PROMPT_VERSION,
    latestBenchmarkScore: benchmark?.accuracy_score ?? null,
    benchmarkPassed: benchmark?.passed ?? null,
  };
}
