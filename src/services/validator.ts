/**
 * V4 Validation Service
 *
 * Implements tiered validation for qwen extractions:
 * - Tier 1: Automated checks against AST ground truth
 * - Tier 2: Claude API validation for critical failures
 *
 * Design principle: ACCURACY over speed. Better to flag for review
 * than to accept incorrect data.
 */

import { createLogger } from '../utils/logger.js';
import { query } from '../db/client.js';
import type { ParsedFile } from './parser.js';
import {
  DEFAULT_VALIDATION_CONFIG,
  type AutomatedCheckResult,
  type CheckFailure,
  type CheckWarning,
  type ValidationResult,
  type ValidationMethod,
  type SemanticExtraction,
  type AstGroundTruth,
  type AstComponent,
  type AstStateHook,
  type AstEffectHook,
  type ValidationConfig,
} from '../types/validation.js';
import { validateWithClaude } from './claude-client.js';

const logger = createLogger('validator');

// =============================================================================
// MAIN VALIDATION FUNCTION
// =============================================================================

/**
 * Validate a semantic extraction against AST ground truth
 *
 * This is the main entry point for validation. It implements the tiered
 * validation strategy:
 * 1. Run automated checks (Tier 1)
 * 2. If critical failures, optionally run Claude validation (Tier 2)
 * 3. Return validation result with confidence score
 */
export async function validateExtraction(
  fileId: number,
  filePath: string,
  content: string,
  ast: ParsedFile,
  semantic: SemanticExtraction,
  config: ValidationConfig = DEFAULT_VALIDATION_CONFIG
): Promise<ValidationResult> {
  const startTime = Date.now();

  // Convert AST to ground truth format
  const groundTruth = buildGroundTruth(ast, content);

  // TIER 1: Automated checks
  const autoChecks = runAutomatedChecks(groundTruth, semantic, config);

  // Log the automated check results
  await logValidation(fileId, 'automated', autoChecks);

  // Determine validation result based on automated checks
  if (autoChecks.passedAll) {
    return {
      valid: true,
      confidence: config.confidence.automatedPassThreshold,
      method: 'automated',
      extraction: semantic,
      validated_at: new Date(),
      duration_ms: Date.now() - startTime,
    };
  }

  if (autoChecks.criticalFailures === 0) {
    return {
      valid: true,
      confidence: config.confidence.automatedWarningThreshold,
      method: 'automated-with-warnings',
      extraction: semantic,
      warnings: autoChecks.warnings,
      validated_at: new Date(),
      duration_ms: Date.now() - startTime,
    };
  }

  // TIER 2: Claude validation for critical failures
  if (config.claudeValidation.enabled && config.claudeValidation.triggerOnCriticalFailure) {
    try {
      logger.info({ fileId, filePath, criticalFailures: autoChecks.criticalFailures },
        'Running Claude validation due to critical failures');

      const claudeResult = await validateWithClaude(content, semantic, {
        model: config.claudeValidation.model,
        maxTokens: config.claudeValidation.maxTokens,
        timeoutMs: config.claudeValidation.timeoutMs,
      });

      // Log Claude validation
      await logValidation(fileId, 'claude', {
        isValid: claudeResult.isValid,
        completenessScore: claudeResult.completenessScore,
        accuracyScore: claudeResult.accuracyScore,
        issueCount: claudeResult.issues.length,
      });

      if (claudeResult.isValid) {
        return {
          valid: true,
          confidence: config.confidence.claudeApprovedThreshold,
          method: 'claude-approved',
          extraction: semantic,
          validated_at: new Date(),
          duration_ms: Date.now() - startTime,
        };
      }

      if (claudeResult.correctedExtraction) {
        return {
          valid: true,
          confidence: config.confidence.claudeCorrectedThreshold,
          method: 'claude-corrected',
          extraction: claudeResult.correctedExtraction,
          originalIssues: claudeResult.issues,
          validated_at: new Date(),
          duration_ms: Date.now() - startTime,
        };
      }

      // Claude couldn't validate or correct
      logger.warn({ fileId, filePath, issues: claudeResult.issues },
        'Claude could not validate extraction');

      return {
        valid: false,
        confidence: config.confidence.humanReviewThreshold,
        method: 'needs-human-review',
        extraction: semantic,
        originalIssues: claudeResult.issues,
        validated_at: new Date(),
        duration_ms: Date.now() - startTime,
      };
    } catch (error) {
      logger.error({ fileId, filePath, error }, 'Claude validation failed');
      // Fall through to needs-human-review
    }
  }

  // Critical failures without Claude validation
  return {
    valid: false,
    confidence: config.confidence.humanReviewThreshold,
    method: 'needs-human-review',
    extraction: semantic,
    warnings: autoChecks.warnings,
    validated_at: new Date(),
    duration_ms: Date.now() - startTime,
  };
}

// =============================================================================
// TIER 1: AUTOMATED CHECKS
// =============================================================================

/**
 * Run all automated checks comparing semantic extraction to AST ground truth
 *
 * These checks are fast, deterministic, and catch obvious qwen mistakes:
 * - Component count mismatch
 * - Missing exports
 * - Missing state hooks
 * - Missing effect hooks
 * - Low line coverage
 * - Low qwen confidence
 */
export function runAutomatedChecks(
  ast: AstGroundTruth,
  semantic: SemanticExtraction,
  config: ValidationConfig = DEFAULT_VALIDATION_CONFIG
): AutomatedCheckResult {
  const startTime = Date.now();
  const failures: CheckFailure[] = [];
  const warnings: CheckWarning[] = [];
  const checksRun: string[] = [];

  // Check 1: Component count
  checksRun.push('component_count');
  const componentResult = checkComponentCount(ast, semantic, config);
  if (componentResult.failure) failures.push(componentResult.failure);
  if (componentResult.warning) warnings.push(componentResult.warning);

  // Check 2: Export coverage
  checksRun.push('export_coverage');
  const exportResult = checkExportCoverage(ast, semantic, config);
  if (exportResult.failure) failures.push(exportResult.failure);
  if (exportResult.warning) warnings.push(exportResult.warning);

  // Check 3: State hooks
  checksRun.push('state_hooks');
  const stateResult = checkStateHooks(ast, semantic);
  if (stateResult.failure) failures.push(stateResult.failure);
  if (stateResult.warning) warnings.push(stateResult.warning);

  // Check 4: Effect hooks
  checksRun.push('effect_hooks');
  const effectResult = checkEffectHooks(ast, semantic);
  if (effectResult.failure) failures.push(effectResult.failure);
  if (effectResult.warning) warnings.push(effectResult.warning);

  // Check 5: Line coverage
  checksRun.push('line_coverage');
  const coverageResult = checkLineCoverage(ast, semantic, config);
  if (coverageResult.failure) failures.push(coverageResult.failure);
  if (coverageResult.warning) warnings.push(coverageResult.warning);

  // Check 6: qwen confidence
  checksRun.push('qwen_confidence');
  const confidenceResult = checkQwenConfidence(semantic, config);
  if (confidenceResult.failure) failures.push(confidenceResult.failure);
  if (confidenceResult.warning) warnings.push(confidenceResult.warning);

  // Check 7: Render relationships
  checksRun.push('render_relationships');
  const renderResult = checkRenderRelationships(ast, semantic);
  if (renderResult.failure) failures.push(renderResult.failure);
  if (renderResult.warning) warnings.push(renderResult.warning);

  const criticalFailures = failures.filter(f => f.severity === 'critical').length;
  const majorFailures = failures.filter(f => f.severity === 'major').length;
  const passedAll = failures.length === 0 &&
    warnings.filter(w => w.severity === 'major').length === 0;

  return {
    passedAll,
    criticalFailures,
    majorFailures,
    failures,
    warnings,
    checksRun,
    duration_ms: Date.now() - startTime,
  };
}

// =============================================================================
// INDIVIDUAL CHECKS
// =============================================================================

interface CheckResult {
  failure?: CheckFailure;
  warning?: CheckWarning;
}

/**
 * Check 1: Component count should roughly match AST
 */
function checkComponentCount(
  ast: AstGroundTruth,
  semantic: SemanticExtraction,
  config: ValidationConfig
): CheckResult {
  const astCount = ast.components.length;
  const semCount = semantic.chunks.filter(c => c.chunkType === 'component').length;

  // Critical: AST found components but qwen found none
  if (astCount > 0 && semCount === 0) {
    return {
      failure: {
        type: 'component_count_mismatch',
        severity: 'critical',
        message: `AST found ${astCount} component(s), qwen found 0`,
        expected: astCount,
        actual: semCount,
      },
    };
  }

  // Check within tolerance
  const diff = Math.abs(astCount - semCount);
  if (diff > config.automatedChecks.componentCountTolerance) {
    // Major if significant difference
    if (diff > 2 || (astCount > 0 && semCount / astCount < 0.5)) {
      return {
        failure: {
          type: 'component_count_mismatch',
          severity: 'major',
          message: `Component count differs significantly: AST=${astCount}, qwen=${semCount}`,
          expected: astCount,
          actual: semCount,
        },
      };
    }
    // Warning for minor differences
    return {
      warning: {
        type: 'component_count_mismatch',
        severity: 'minor',
        message: `Component count differs: AST=${astCount}, qwen=${semCount}`,
      },
    };
  }

  return {};
}

/**
 * Check 2: All exports should be accounted for in chunks
 */
function checkExportCoverage(
  ast: AstGroundTruth,
  semantic: SemanticExtraction,
  config: ValidationConfig
): CheckResult {
  const astExports = new Set(
    ast.exports.filter(e => e.isExported && e.name !== 'default').map(e => e.name)
  );

  if (astExports.size === 0) {
    return {}; // No exports to check
  }

  const semEntities = new Set(
    semantic.chunks.map(c => c.name).filter((n): n is string => n !== null)
  );

  const missedExports = [...astExports].filter(e => !semEntities.has(e));
  const coverage = (astExports.size - missedExports.length) / astExports.size;

  if (missedExports.length > 0) {
    if (coverage < config.automatedChecks.exportCoverageTreshold) {
      return {
        failure: {
          type: 'missed_exports',
          severity: missedExports.length > 2 ? 'critical' : 'major',
          message: `Exports not captured (${(coverage * 100).toFixed(0)}% coverage): ${missedExports.join(', ')}`,
          expected: [...astExports],
          actual: [...semEntities],
          details: { missedExports, coverage },
        },
      };
    }
    return {
      warning: {
        type: 'missed_exports',
        severity: 'minor',
        message: `Some exports not captured: ${missedExports.join(', ')}`,
        details: { missedExports, coverage },
      },
    };
  }

  return {};
}

/**
 * Check 3: State hooks from AST should be captured in semantic extraction
 */
function checkStateHooks(
  ast: AstGroundTruth,
  semantic: SemanticExtraction
): CheckResult {
  const astStateCount = ast.stateHooks.length;
  const semStateCount = semantic.stateUsage.length;

  // Critical: AST found state hooks but qwen found none
  if (astStateCount > 0 && semStateCount === 0) {
    return {
      failure: {
        type: 'missed_state_hooks',
        severity: 'critical',
        message: `AST detected ${astStateCount} state hook(s), qwen found 0`,
        expected: astStateCount,
        actual: semStateCount,
        details: {
          astHooks: ast.stateHooks.map(h => h.hookName),
        },
      },
    };
  }

  // Major: Significant mismatch in count
  if (astStateCount > 0 && semStateCount < astStateCount * 0.5) {
    return {
      failure: {
        type: 'missed_state_hooks',
        severity: 'major',
        message: `State hook count mismatch: AST=${astStateCount}, qwen=${semStateCount}`,
        expected: astStateCount,
        actual: semStateCount,
      },
    };
  }

  // Warning: Minor mismatch
  if (Math.abs(astStateCount - semStateCount) > 1) {
    return {
      warning: {
        type: 'state_hook_count_mismatch',
        severity: 'minor',
        message: `State hook count differs: AST=${astStateCount}, qwen=${semStateCount}`,
      },
    };
  }

  return {};
}

/**
 * Check 4: Effect hooks from AST should be captured in semantic extraction
 */
function checkEffectHooks(
  ast: AstGroundTruth,
  semantic: SemanticExtraction
): CheckResult {
  const astEffectCount = ast.effectHooks.length;
  const semEffectCount = semantic.effects.length;

  // Critical: AST found many effects but qwen found none
  if (astEffectCount > 2 && semEffectCount === 0) {
    return {
      failure: {
        type: 'missed_effect_hooks',
        severity: 'critical',
        message: `AST detected ${astEffectCount} effect hook(s), qwen found 0`,
        expected: astEffectCount,
        actual: semEffectCount,
      },
    };
  }

  // Major: Found some effects but significant mismatch
  if (astEffectCount > 0 && semEffectCount === 0) {
    return {
      warning: {
        type: 'missed_effect_hooks',
        severity: 'major',
        message: `AST detected ${astEffectCount} effect hook(s), qwen found 0`,
      },
    };
  }

  // Warning: Minor count mismatch
  if (astEffectCount > 0 && Math.abs(astEffectCount - semEffectCount) > 2) {
    return {
      warning: {
        type: 'effect_hook_count_mismatch',
        severity: 'minor',
        message: `Effect hook count differs: AST=${astEffectCount}, qwen=${semEffectCount}`,
      },
    };
  }

  return {};
}

/**
 * Check 5: Chunks should cover most of the file's lines
 */
function checkLineCoverage(
  ast: AstGroundTruth,
  semantic: SemanticExtraction,
  config: ValidationConfig
): CheckResult {
  const totalLines = ast.lineCount;
  if (totalLines === 0) return {};

  const coveredLines = new Set<number>();
  for (const chunk of semantic.chunks) {
    for (let i = chunk.startLine; i <= chunk.endLine; i++) {
      coveredLines.add(i);
    }
  }

  const coverage = coveredLines.size / totalLines;

  if (coverage < config.automatedChecks.lineCoverageThreshold) {
    if (coverage < 0.3) {
      return {
        failure: {
          type: 'low_line_coverage',
          severity: 'major',
          message: `Only ${(coverage * 100).toFixed(0)}% of lines covered by chunks (threshold: ${config.automatedChecks.lineCoverageThreshold * 100}%)`,
          expected: config.automatedChecks.lineCoverageThreshold,
          actual: coverage,
        },
      };
    }
    return {
      warning: {
        type: 'low_line_coverage',
        severity: 'major',
        message: `Only ${(coverage * 100).toFixed(0)}% of lines covered by chunks`,
        details: { coverage, totalLines, coveredLines: coveredLines.size },
      },
    };
  }

  return {};
}

/**
 * Check 6: qwen's self-reported confidence scores
 */
function checkQwenConfidence(
  semantic: SemanticExtraction,
  config: ValidationConfig
): CheckResult {
  const threshold = config.automatedChecks.lowConfidenceThreshold;

  // Collect all confidence scores
  const lowConfidenceItems: { type: string; name: string; confidence: number }[] = [];

  for (const chunk of semantic.chunks) {
    if (chunk.confidence < threshold) {
      lowConfidenceItems.push({
        type: 'chunk',
        name: chunk.name || `${chunk.chunkType}@${chunk.startLine}`,
        confidence: chunk.confidence,
      });
    }
  }

  for (const state of semantic.stateUsage) {
    if (state.confidence < threshold) {
      lowConfidenceItems.push({
        type: 'state',
        name: state.stateName,
        confidence: state.confidence,
      });
    }
  }

  for (const effect of semantic.effects) {
    if (effect.confidence < threshold) {
      lowConfidenceItems.push({
        type: 'effect',
        name: `${effect.effectType}@${effect.startLine}`,
        confidence: effect.confidence,
      });
    }
  }

  // Many low confidence items is concerning
  if (lowConfidenceItems.length > 5) {
    return {
      failure: {
        type: 'many_low_confidence_items',
        severity: 'major',
        message: `${lowConfidenceItems.length} items have confidence < ${threshold}`,
        details: { lowConfidenceItems },
      },
    };
  }

  if (lowConfidenceItems.length > 2) {
    return {
      warning: {
        type: 'low_qwen_confidence',
        severity: 'major',
        message: `${lowConfidenceItems.length} items have confidence < ${threshold}`,
        details: { lowConfidenceItems },
      },
    };
  }

  // Check for uncertainties flagged by qwen
  if (semantic.uncertainties.length > 0) {
    const needsClaudeReview = semantic.uncertainties.filter(
      u => u.suggestedAction === 'needs_claude_review'
    );
    if (needsClaudeReview.length > 0) {
      return {
        warning: {
          type: 'qwen_uncertainties',
          severity: 'major',
          message: `qwen flagged ${needsClaudeReview.length} item(s) for Claude review`,
          details: { uncertainties: needsClaudeReview },
        },
      };
    }
  }

  return {};
}

/**
 * Check 7: Render relationships should match components found in AST
 */
function checkRenderRelationships(
  ast: AstGroundTruth,
  semantic: SemanticExtraction
): CheckResult {
  // Get all rendered component names from AST
  const astRenders = new Set<string>();
  for (const comp of ast.components) {
    for (const render of comp.renders) {
      astRenders.add(render);
    }
  }

  if (astRenders.size === 0) {
    return {}; // No render relationships to check
  }

  // Get rendered components from semantic extraction
  const semRenders = new Set<string>();
  for (const render of semantic.renders) {
    semRenders.add(render.childComponent);
  }

  // Check for significant mismatches
  const missedRenders = [...astRenders].filter(r => !semRenders.has(r));
  const extraRenders = [...semRenders].filter(r => !astRenders.has(r));

  if (missedRenders.length > astRenders.size * 0.5) {
    return {
      failure: {
        type: 'missed_render_relationships',
        severity: 'major',
        message: `Missing ${missedRenders.length}/${astRenders.size} render relationships: ${missedRenders.slice(0, 5).join(', ')}${missedRenders.length > 5 ? '...' : ''}`,
        expected: [...astRenders],
        actual: [...semRenders],
        details: { missedRenders, extraRenders },
      },
    };
  }

  if (missedRenders.length > 0) {
    return {
      warning: {
        type: 'partial_render_relationships',
        severity: 'minor',
        message: `Some render relationships not captured: ${missedRenders.join(', ')}`,
        details: { missedRenders, extraRenders },
      },
    };
  }

  return {};
}

// =============================================================================
// HELPER FUNCTIONS
// =============================================================================

/**
 * Build AST ground truth from parsed file data
 */
export function buildGroundTruth(ast: ParsedFile, content: string): AstGroundTruth {
  const stateHooks: AstStateHook[] = [];
  const effectHooks: AstEffectHook[] = [];

  // Extract state and effect hooks from components
  for (const comp of ast.components) {
    const hooksUsed = comp.astData.hooks || [];
    for (const hook of hooksUsed) {
      if (['useState', 'useReducer'].includes(hook.name)) {
        stateHooks.push({
          hookName: hook.name,
          stateName: '', // Would need more parsing to get this
          setterName: null,
          line: hook.line,
        });
      } else if (['useEffect', 'useLayoutEffect', 'useMemo', 'useCallback'].includes(hook.name)) {
        effectHooks.push({
          hookName: hook.name,
          line: hook.line,
        });
      }
    }
  }

  return {
    lineCount: content.split('\n').length,
    components: ast.components.map((c): AstComponent => ({
      name: c.name,
      lineStart: c.lineStart,
      lineEnd: c.lineEnd,
      propsInterface: c.propsInterface,
      hooksUsed: (c.astData.hooks || []).map(h => h.name),
      renders: c.astData.renders || [],
    })),
    functions: ast.functions.map(f => ({
      name: f.name,
      lineStart: f.lineStart,
      lineEnd: f.lineEnd,
      isExported: f.isExported,
      isAsync: f.isAsync,
      parameters: f.parameters.map(p => p.name),
    })),
    exports: ast.exports.map(e => ({
      name: e.name,
      isExported: true,
      exportType: e.exportType,
    })),
    imports: ast.imports.map(i => ({
      targetPath: i.targetPath,
      importedNames: i.importedNames,
      isTypeOnly: i.isTypeOnly,
    })),
    stateHooks,
    effectHooks,
  };
}

/**
 * Log validation result to database
 */
async function logValidation(
  fileId: number,
  validationType: 'automated' | 'claude' | 'human',
  details: AutomatedCheckResult | { isValid: boolean; completenessScore: number; accuracyScore: number; issueCount: number }
): Promise<void> {
  try {
    const passed = 'passedAll' in details ? details.passedAll : details.isValid;
    await query(
      `INSERT INTO validation_log (file_id, validation_type, result, details)
       VALUES ($1, $2, $3, $4)`,
      [
        fileId,
        validationType,
        passed ? 'passed' : 'failed',
        JSON.stringify(details),
      ]
    );
  } catch (error) {
    logger.error({ fileId, validationType, error }, 'Failed to log validation');
    // Don't throw - logging failure shouldn't break validation
  }
}

/**
 * Store extraction result in database
 */
export async function storeExtractionResult(
  fileId: number,
  result: ValidationResult,
  config: ValidationConfig
): Promise<void> {
  await query(
    `INSERT INTO extraction_results (
       file_id, qwen_model, prompt_version, validation_method,
       validation_confidence, validated_at, is_valid, needs_review,
       automated_check_results
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (file_id) DO UPDATE SET
       qwen_model = EXCLUDED.qwen_model,
       prompt_version = EXCLUDED.prompt_version,
       validation_method = EXCLUDED.validation_method,
       validation_confidence = EXCLUDED.validation_confidence,
       validated_at = EXCLUDED.validated_at,
       is_valid = EXCLUDED.is_valid,
       needs_review = EXCLUDED.needs_review,
       automated_check_results = EXCLUDED.automated_check_results`,
    [
      fileId,
      config.qwenModel,
      config.promptVersion,
      result.method,
      result.confidence,
      result.validated_at,
      result.valid,
      result.method === 'needs-human-review',
      JSON.stringify({
        warnings: result.warnings,
        issues: result.originalIssues,
      }),
    ]
  );
}

/**
 * Get validation statistics from the database
 */
export async function getValidationStats(): Promise<{
  totalFiles: number;
  validatedFiles: number;
  byMethod: Record<ValidationMethod, number>;
  avgConfidence: number;
  needsReview: number;
}> {
  const result = await query<{
    total_files: string;
    validated_files: string;
    automated: string;
    automated_warnings: string;
    claude_approved: string;
    claude_corrected: string;
    needs_review: string;
    avg_confidence: number;
  }>(`SELECT * FROM get_validation_stats()`);

  const row = result.rows[0];
  if (!row) {
    return {
      totalFiles: 0,
      validatedFiles: 0,
      byMethod: {
        'automated': 0,
        'automated-with-warnings': 0,
        'claude-approved': 0,
        'claude-corrected': 0,
        'needs-human-review': 0,
      },
      avgConfidence: 0,
      needsReview: 0,
    };
  }

  return {
    totalFiles: parseInt(row.total_files, 10),
    validatedFiles: parseInt(row.validated_files, 10),
    byMethod: {
      'automated': parseInt(row.automated, 10),
      'automated-with-warnings': parseInt(row.automated_warnings, 10),
      'claude-approved': parseInt(row.claude_approved, 10),
      'claude-corrected': parseInt(row.claude_corrected, 10),
      'needs-human-review': parseInt(row.needs_review, 10),
    },
    avgConfidence: row.avg_confidence || 0,
    needsReview: parseInt(row.needs_review, 10),
  };
}
