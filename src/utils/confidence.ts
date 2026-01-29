/**
 * V3 Confidence Scoring System
 *
 * All aggregation tools must return confidence scores.
 * This enables the fallback system where Claude reads files directly
 * when confidence is low.
 *
 * Confidence Levels:
 * - HIGH (0.9+):   Direct, clear usage - trust fully
 * - MEDIUM (0.6-0.9): Some ambiguity - trust for overview, verify before editing
 * - LOW (<0.6):   Complex/dynamic patterns - Claude MUST read file
 */

/**
 * Individual confidence score with reason
 */
export interface ConfidenceScore {
  score: number;
  reason: string;
}

/**
 * Aggregated confidence report for a tool response
 */
export interface ConfidenceReport {
  overall: number;
  highConfidenceCount: number;
  mediumConfidenceCount: number;
  lowConfidenceCount: number;
}

/**
 * Confidence assessment for a specific file
 */
export interface FileConfidence {
  file: string;
  confidence: number;
  reason: string;
}

/**
 * Item that requires manual review by Claude
 */
export interface RequiresManualReview {
  file: string;
  reason: string;
  suggestedFocus: string;
  confidence: number;
}

/**
 * Confidence factors for different code patterns
 * Higher values = more confidence in our understanding
 */
export const CONFIDENCE_FACTORS = {
  // High confidence patterns (0.9+)
  directUsage: 0.95,           // const { x } = useHook()
  propertyAccess: 0.9,         // obj.property
  namedImport: 0.95,           // import { specific } from 'module'
  defaultImport: 0.9,          // import Default from 'module'

  // Medium confidence patterns (0.6-0.9)
  conditionalAccess: 0.8,      // obj?.property
  spreadUsage: 0.7,            // {...obj}
  passedAsArgument: 0.7,       // fn(obj)
  computedProperty: 0.65,      // obj['key']
  insideTryCatch: 0.6,         // try { use(obj) } catch
  asyncBoundary: 0.6,          // await something; use(obj)

  // Low confidence patterns (<0.6)
  dynamicAccess: 0.4,          // obj[variable]
  reassigned: 0.5,             // let x = obj; x = other
  complexConditional: 0.5,     // if (a && b || c) { use(obj) }
  dynamicImport: 0.5,          // await import(variable)
  reflection: 0.3,             // Object.keys(obj)
  eval: 0.1,                   // eval, new Function
};

/**
 * Calculate overall confidence from multiple scores
 */
export function calculateOverallConfidence(scores: number[]): number {
  if (scores.length === 0) return 0;
  // Use weighted average, penalizing low scores more heavily
  const sum = scores.reduce((acc, s) => acc + s, 0);
  const avg = sum / scores.length;
  // Apply penalty for variance (inconsistent confidence)
  const variance = scores.reduce((acc, s) => acc + Math.pow(s - avg, 2), 0) / scores.length;
  const penalty = Math.sqrt(variance) * 0.1;
  return Math.max(0, Math.min(1, avg - penalty));
}

/**
 * Categorize confidence scores into a report
 */
export function categorizeConfidence(scores: FileConfidence[]): ConfidenceReport {
  return {
    overall: calculateOverallConfidence(scores.map(s => s.confidence)),
    highConfidenceCount: scores.filter(s => s.confidence >= 0.9).length,
    mediumConfidenceCount: scores.filter(s => s.confidence >= 0.6 && s.confidence < 0.9).length,
    lowConfidenceCount: scores.filter(s => s.confidence < 0.6).length,
  };
}

/**
 * Determine if a file should require manual review
 */
export function shouldRequireManualReview(confidence: number): boolean {
  return confidence < 0.6;
}

/**
 * Get human-readable confidence level
 */
export function getConfidenceLevel(score: number): 'high' | 'medium' | 'low' {
  if (score >= 0.9) return 'high';
  if (score >= 0.6) return 'medium';
  return 'low';
}

/**
 * Get confidence description for a level
 */
export function getConfidenceDescription(level: 'high' | 'medium' | 'low'): string {
  switch (level) {
    case 'high':
      return 'High confidence - results can be trusted';
    case 'medium':
      return 'Medium confidence - verify before making changes';
    case 'low':
      return 'Low confidence - read files directly for accuracy';
  }
}

/**
 * Estimate confidence for a code pattern based on analysis
 */
export function estimatePatternConfidence(patterns: {
  hasDynamicAccess?: boolean;
  hasConditionalLogic?: boolean;
  hasReassignment?: boolean;
  hasAsyncBoundary?: boolean;
  hasTryCatch?: boolean;
  hasSpread?: boolean;
  isDirectUsage?: boolean;
}): ConfidenceScore {
  let score = 1.0;
  const reasons: string[] = [];

  if (patterns.isDirectUsage) {
    return { score: CONFIDENCE_FACTORS.directUsage, reason: 'Direct, clear usage' };
  }

  if (patterns.hasDynamicAccess) {
    score *= CONFIDENCE_FACTORS.dynamicAccess / 0.95;
    reasons.push('dynamic property access');
  }

  if (patterns.hasConditionalLogic) {
    score *= CONFIDENCE_FACTORS.complexConditional / 0.95;
    reasons.push('complex conditional logic');
  }

  if (patterns.hasReassignment) {
    score *= CONFIDENCE_FACTORS.reassigned / 0.95;
    reasons.push('variable reassignment');
  }

  if (patterns.hasAsyncBoundary) {
    score *= CONFIDENCE_FACTORS.asyncBoundary / 0.95;
    reasons.push('async boundary');
  }

  if (patterns.hasTryCatch) {
    score *= CONFIDENCE_FACTORS.insideTryCatch / 0.95;
    reasons.push('try-catch block');
  }

  if (patterns.hasSpread) {
    score *= CONFIDENCE_FACTORS.spreadUsage / 0.95;
    reasons.push('spread operator');
  }

  score = Math.max(0, Math.min(1, score));

  return {
    score,
    reason: reasons.length > 0 ? reasons.join(', ') : 'standard usage',
  };
}

/**
 * Build a RequiresManualReview item from a low-confidence file
 */
export function buildManualReviewItem(
  file: string,
  confidence: number,
  reason: string,
  target?: string
): RequiresManualReview {
  const suggestedFocus = target
    ? `Look for usages of "${target}" in this file`
    : 'Review the file for the relevant patterns';

  return {
    file,
    confidence,
    reason,
    suggestedFocus,
  };
}

/**
 * Check if overall aggregation can proceed without manual review
 */
export function canProceedWithoutReview(report: ConfidenceReport): boolean {
  // Can proceed if overall confidence is high and no critical low-confidence items
  return report.overall >= 0.8 && report.lowConfidenceCount === 0;
}
