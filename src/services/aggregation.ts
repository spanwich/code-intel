/**
 * Aggregation Service
 *
 * V3 Role: Use qwen to read many files and report patterns.
 * All methods return confidence scores.
 * qwen NEVER analyzes - only aggregates facts.
 *
 * CRITICAL V3 PHILOSOPHY:
 * - qwen reads files and reports what it sees
 * - qwen provides confidence scores for its observations
 * - qwen flags files it's unsure about for Claude to read directly
 * - Claude makes all judgments about code quality and decisions
 */

import { readFile } from 'fs/promises';
import path from 'path';
import { createLogger } from '../utils/logger.js';
import { OllamaService, getOllamaService } from './ollama.js';
import { query } from '../db/client.js';
import {
  categorizeConfidence,
  canProceedWithoutReview,
  type ConfidenceReport,
  type RequiresManualReview,
  type FileConfidence,
} from '../utils/confidence.js';
import { findMatchingPatterns, getSearchTermsForError } from './error-patterns.js';

const logger = createLogger('aggregation');

const WORKSPACE = process.env['WORKSPACE'] || '/workspace';

// =============================================================================
// Types
// =============================================================================

export interface UsagePattern {
  pattern: string;
  count: number;
  files: string[];
  exampleCode: string;
  confidence: number;
}

export interface PropertyAccess {
  property: string;
  count: number;
  usageTypes: string[];
  confidence: number;
}

export interface UsageAnalysisResult {
  target: string;
  targetType: string;
  totalFiles: number;
  usagePatterns: UsagePattern[];
  propertiesAccessed: PropertyAccess[];
  requiresManualReview: RequiresManualReview[];
  confidence: ConfidenceReport;
  canProceedWithoutReview: boolean;
}

export interface ImpactedFile {
  file: string;
  impactType: 'direct' | 'indirect';
  changeRequired: boolean;
  confidence: number;
}

export interface ImpactAnalysisResult {
  changeType: string;
  target: string;
  affectedFiles: ImpactedFile[];
  breakingChange: boolean;
  estimatedScope: 'small' | 'medium' | 'large';
  requiresManualReview: RequiresManualReview[];
  confidence: ConfidenceReport;
  canProceedWithoutReview: boolean;
}

export interface ConsistencyVariation {
  description: string;
  count: number;
  files: string[];
  exampleCode: string;
  confidence: number;
}

export interface ConsistencyAnalysisResult {
  pattern: string;
  variations: ConsistencyVariation[];
  mostCommonVariation: string;
  consistencyScore: number;
  requiresManualReview: RequiresManualReview[];
  confidence: ConfidenceReport;
  canProceedWithoutReview: boolean;
}

export interface PotentialCause {
  name: string;
  likelihood: number;
  files: string[];
  explanation: string;
  confidence: number;
}

export interface ErrorAnalysisResult {
  errorMessage: string;
  potentialCauses: PotentialCause[];
  relatedPatterns: string[];
  requiresManualReview: RequiresManualReview[];
  confidence: ConfidenceReport;
  canProceedWithoutReview: boolean;
}

export interface CodeExample {
  file: string;
  code: string;
  description: string;
}

export interface QueryCodebaseResult {
  question: string;
  answer: string;
  relevantFiles: Array<{ file: string; relevance: number }>;
  codeExamples: CodeExample[];
  requiresManualReview: RequiresManualReview[];
  confidence: ConfidenceReport;
  canProceedWithoutReview: boolean;
}

// =============================================================================
// Aggregation Service
// =============================================================================

export class AggregationService {
  private ollama: OllamaService;

  constructor(ollama?: OllamaService) {
    this.ollama = ollama ?? getOllamaService();
  }

  /**
   * Analyze how a specific export is used across the codebase
   */
  async analyzeUsage(
    target: string,
    targetType: 'hook' | 'component' | 'function' | 'type' | 'constant',
    scope?: string
  ): Promise<UsageAnalysisResult> {
    logger.info({ target, targetType, scope }, 'Analyzing usage');

    // 1. Find files that import this target
    const importingFiles = await this.findFilesImporting(target, scope);

    if (importingFiles.length === 0) {
      return {
        target,
        targetType,
        totalFiles: 0,
        usagePatterns: [],
        propertiesAccessed: [],
        requiresManualReview: [],
        confidence: { overall: 1, highConfidenceCount: 0, mediumConfidenceCount: 0, lowConfidenceCount: 0 },
        canProceedWithoutReview: true,
      };
    }

    // 2. Read file contents
    const fileContents = await this.readFiles(importingFiles.slice(0, 20)); // Limit to 20 files

    // 3. Have qwen aggregate usage patterns
    const schema = {
      usagePatterns: [{
        pattern: 'string - description of usage pattern',
        count: 'number - how many times this pattern appears',
        files: ['string - file paths'],
        exampleCode: 'string - short code snippet',
        confidence: 'number (0.0-1.0)',
      }],
      propertiesAccessed: [{
        property: 'string - property name',
        count: 'number',
        usageTypes: ['string - read, write, passed, etc'],
        confidence: 'number (0.0-1.0)',
      }],
      requiresManualReview: [{
        file: 'string',
        reason: 'string',
        suggestedFocus: 'string',
        confidence: 'number (0.0-1.0)',
      }],
      confidence: 'number (0.0-1.0) - overall confidence',
    };

    const prompt = `Report how "${target}" (a ${targetType}) is used in these files.

For each usage pattern found, report:
- pattern: description of how it's used (e.g., "destructured from hook", "passed as prop")
- count: how many times this pattern appears
- files: which files use this pattern
- exampleCode: a short code snippet (2-3 lines max)
- confidence: your confidence (0.0-1.0)

For properties/methods accessed on ${target}, report:
- property: the property name
- count: how many times accessed
- usageTypes: how it's used (read, write, passed, etc.)
- confidence: your confidence (0.0-1.0)

Flag any files where usage is unclear or complex.

DO NOT say if the usage is good or bad. Only report what you observe.`;

    const { result, confidence: overallConfidence } = await this.ollama.aggregateFiles<{
      usagePatterns: UsagePattern[];
      propertiesAccessed: PropertyAccess[];
      requiresManualReview: RequiresManualReview[];
      confidence: number;
    }>(prompt, fileContents, schema);

    // 4. Calculate confidence metrics
    const fileConfidences: FileConfidence[] = fileContents.map(f => ({
      file: f.path,
      confidence: this.estimateFileConfidence(f.content, target),
      reason: 'Estimated from code patterns',
    }));

    const confidenceReport = categorizeConfidence(fileConfidences);

    // Use the higher of our estimate and qwen's reported confidence
    confidenceReport.overall = Math.max(confidenceReport.overall, overallConfidence);

    return {
      target,
      targetType,
      totalFiles: importingFiles.length,
      usagePatterns: result.usagePatterns ?? [],
      propertiesAccessed: result.propertiesAccessed ?? [],
      requiresManualReview: result.requiresManualReview ?? [],
      confidence: confidenceReport,
      canProceedWithoutReview: canProceedWithoutReview(confidenceReport),
    };
  }

  /**
   * Analyze impact of a proposed change
   */
  async analyzeImpact(change: {
    type: 'rename' | 'modify_signature' | 'change_type' | 'remove';
    target: string;
    from?: string;
    to?: string;
    description?: string;
  }): Promise<ImpactAnalysisResult> {
    logger.info({ change }, 'Analyzing impact');

    // Find files using the target
    const usingFiles = await this.findFilesImporting(change.target);
    const fileContents = await this.readFiles(usingFiles.slice(0, 20));

    const schema = {
      affectedFiles: [{
        file: 'string',
        impactType: '"direct" or "indirect"',
        changeRequired: 'boolean',
        confidence: 'number (0.0-1.0)',
      }],
      breakingChange: 'boolean',
      estimatedScope: '"small", "medium", or "large"',
      requiresManualReview: [{
        file: 'string',
        reason: 'string',
        suggestedFocus: 'string',
        confidence: 'number (0.0-1.0)',
      }],
      confidence: 'number (0.0-1.0)',
    };

    const prompt = `Analyze the impact of this proposed change:

Change Type: ${change.type}
Target: ${change.target}
${change.from ? `From: ${change.from}` : ''}
${change.to ? `To: ${change.to}` : ''}
${change.description ? `Description: ${change.description}` : ''}

For each file, report:
- impactType: "direct" if it uses ${change.target} directly, "indirect" if through another module
- changeRequired: true if code in this file needs to change
- confidence: your confidence (0.0-1.0)

Determine:
- breakingChange: true if this would break existing functionality without changes
- estimatedScope: "small" (1-5 files), "medium" (6-20 files), "large" (20+ files)

Flag any files where impact is unclear.

DO NOT recommend how to fix the code. Only report what would be affected.`;

    const { result, confidence: overallConfidence } = await this.ollama.aggregateFiles<{
      affectedFiles: ImpactedFile[];
      breakingChange: boolean;
      estimatedScope: 'small' | 'medium' | 'large';
      requiresManualReview: RequiresManualReview[];
      confidence: number;
    }>(prompt, fileContents, schema);

    const fileConfidences: FileConfidence[] = (result.affectedFiles ?? []).map(f => ({
      file: f.file,
      confidence: f.confidence,
      reason: f.impactType,
    }));

    const confidenceReport = categorizeConfidence(fileConfidences);
    confidenceReport.overall = Math.max(confidenceReport.overall, overallConfidence);

    return {
      changeType: change.type,
      target: change.target,
      affectedFiles: result.affectedFiles ?? [],
      breakingChange: result.breakingChange ?? false,
      estimatedScope: result.estimatedScope ?? 'small',
      requiresManualReview: result.requiresManualReview ?? [],
      confidence: confidenceReport,
      canProceedWithoutReview: canProceedWithoutReview(confidenceReport),
    };
  }

  /**
   * Check if a pattern is applied consistently
   */
  async analyzeConsistency(
    pattern: string,
    scope?: string,
    exampleCode?: string
  ): Promise<ConsistencyAnalysisResult> {
    logger.info({ pattern, scope }, 'Analyzing consistency');

    // Find relevant files based on pattern description
    const relevantFiles = await this.findRelevantFiles(pattern, scope);
    const fileContents = await this.readFiles(relevantFiles.slice(0, 20));

    const schema = {
      variations: [{
        description: 'string - what makes this variation different',
        count: 'number',
        files: ['string'],
        exampleCode: 'string',
        confidence: 'number (0.0-1.0)',
      }],
      mostCommonVariation: 'string',
      consistencyScore: 'number (0.0-1.0) - 1.0 = perfectly consistent',
      requiresManualReview: [{
        file: 'string',
        reason: 'string',
        suggestedFocus: 'string',
        confidence: 'number (0.0-1.0)',
      }],
      confidence: 'number (0.0-1.0)',
    };

    const prompt = `Check how consistently this pattern is applied:

Pattern: ${pattern}
${exampleCode ? `Expected Example:\n${exampleCode}` : ''}

Report each variation of this pattern you find:
- description: what makes this variation different
- count: how many files use this variation
- files: which files
- exampleCode: short snippet
- confidence: your confidence (0.0-1.0)

Calculate:
- consistencyScore: 1.0 if all files follow the same pattern, lower if there are variations

DO NOT say which variation is better. Only report what you observe.`;

    const { result, confidence: overallConfidence } = await this.ollama.aggregateFiles<{
      variations: ConsistencyVariation[];
      mostCommonVariation: string;
      consistencyScore: number;
      requiresManualReview: RequiresManualReview[];
      confidence: number;
    }>(prompt, fileContents, schema);

    const fileConfidences: FileConfidence[] = fileContents.map(f => ({
      file: f.path,
      confidence: 0.7, // Default confidence for consistency checks
      reason: 'Pattern analysis',
    }));

    const confidenceReport = categorizeConfidence(fileConfidences);
    confidenceReport.overall = Math.max(confidenceReport.overall, overallConfidence);

    return {
      pattern,
      variations: result.variations ?? [],
      mostCommonVariation: result.mostCommonVariation ?? '',
      consistencyScore: result.consistencyScore ?? 0,
      requiresManualReview: result.requiresManualReview ?? [],
      confidence: confidenceReport,
      canProceedWithoutReview: canProceedWithoutReview(confidenceReport),
    };
  }

  /**
   * Analyze a runtime error by scanning for known patterns
   */
  async analyzeError(
    errorMessage: string,
    stackTrace?: string,
    context?: { route?: string; action?: string; component?: string }
  ): Promise<ErrorAnalysisResult> {
    logger.info({ errorMessage, context }, 'Analyzing error');

    // Find matching error patterns
    const matchingPatterns = findMatchingPatterns(errorMessage);
    const searchTerms = getSearchTermsForError(errorMessage);

    // Find relevant files
    let relevantFiles: string[] = [];

    // If we have a component from context, prioritize that
    if (context?.component) {
      const componentFiles = await this.findFilesWithComponent(context.component);
      relevantFiles = [...componentFiles];
    }

    // Search for files matching error patterns
    for (const term of searchTerms.slice(0, 5)) {
      const files = await this.searchFilesForTerm(term);
      relevantFiles = [...relevantFiles, ...files];
    }

    // Deduplicate
    relevantFiles = [...new Set(relevantFiles)].slice(0, 15);

    const fileContents = await this.readFiles(relevantFiles);

    const schema = {
      potentialCauses: [{
        name: 'string - name of the potential cause',
        likelihood: 'number (0.0-1.0)',
        files: ['string'],
        explanation: 'string - factual description of what was found',
        confidence: 'number (0.0-1.0)',
      }],
      relatedPatterns: ['string - patterns found in code related to the error'],
      requiresManualReview: [{
        file: 'string',
        reason: 'string',
        suggestedFocus: 'string',
        confidence: 'number (0.0-1.0)',
      }],
      confidence: 'number (0.0-1.0)',
    };

    const patternNames = matchingPatterns.map(p => p.name).join(', ');

    const prompt = `A runtime error occurred:

Error: ${errorMessage}
${stackTrace ? `Stack trace:\n${stackTrace}` : ''}
${context?.route ? `Route: ${context.route}` : ''}
${context?.component ? `Component: ${context.component}` : ''}

Known patterns that might cause this: ${patternNames || 'none identified'}

Search these files for code patterns that could cause this error.
For each potential cause found, report:
- name: what the cause is (e.g., "useEffect infinite loop")
- likelihood: how likely this is the cause (0.0-1.0)
- files: which files have this pattern
- explanation: factual description of what you found (NOT what to fix)
- confidence: your confidence in this finding (0.0-1.0)

List any related patterns you observe in the code.

DO NOT recommend fixes. Only report what patterns you find.`;

    const { result, confidence: overallConfidence } = await this.ollama.aggregateFiles<{
      potentialCauses: PotentialCause[];
      relatedPatterns: string[];
      requiresManualReview: RequiresManualReview[];
      confidence: number;
    }>(prompt, fileContents, schema);

    const fileConfidences: FileConfidence[] = (result.potentialCauses ?? []).flatMap(cause =>
      cause.files.map(f => ({
        file: f,
        confidence: cause.confidence,
        reason: cause.name,
      }))
    );

    const confidenceReport = categorizeConfidence(fileConfidences);
    confidenceReport.overall = Math.max(confidenceReport.overall, overallConfidence);

    return {
      errorMessage,
      potentialCauses: result.potentialCauses ?? [],
      relatedPatterns: result.relatedPatterns ?? [],
      requiresManualReview: result.requiresManualReview ?? [],
      confidence: confidenceReport,
      canProceedWithoutReview: canProceedWithoutReview(confidenceReport),
    };
  }

  /**
   * Generic codebase query
   */
  async queryCodebase(
    question: string,
    scope?: string,
    maxFiles: number = 20
  ): Promise<QueryCodebaseResult> {
    logger.info({ question, scope, maxFiles }, 'Querying codebase');

    // Find relevant files through text search
    const relevantFiles = await this.findRelevantFiles(question, scope);
    const fileContents = await this.readFiles(relevantFiles.slice(0, maxFiles));

    const schema = {
      answer: 'string - factual answer based on code',
      relevantFiles: [{
        file: 'string',
        relevance: 'number (0.0-1.0)',
      }],
      codeExamples: [{
        file: 'string',
        code: 'string - relevant code snippet',
        description: 'string - what this code shows',
      }],
      requiresManualReview: [{
        file: 'string',
        reason: 'string',
        suggestedFocus: 'string',
        confidence: 'number (0.0-1.0)',
      }],
      confidence: 'number (0.0-1.0)',
    };

    const prompt = `Answer this question about the codebase:

Question: ${question}

Based on the files provided:
1. Give a factual answer describing what you found
2. List the most relevant files with relevance scores
3. Include code examples that help answer the question
4. Flag any files where you're unsure

DO NOT make recommendations or judgments. Only report facts from the code.`;

    const { result, confidence: overallConfidence } = await this.ollama.aggregateFiles<{
      answer: string;
      relevantFiles: Array<{ file: string; relevance: number }>;
      codeExamples: CodeExample[];
      requiresManualReview: RequiresManualReview[];
      confidence: number;
    }>(prompt, fileContents, schema);

    const fileConfidences: FileConfidence[] = (result.relevantFiles ?? []).map(f => ({
      file: f.file,
      confidence: f.relevance,
      reason: 'Relevance to query',
    }));

    const confidenceReport = categorizeConfidence(fileConfidences);
    confidenceReport.overall = Math.max(confidenceReport.overall, overallConfidence);

    return {
      question,
      answer: result.answer ?? 'No answer could be determined from the code.',
      relevantFiles: result.relevantFiles ?? [],
      codeExamples: result.codeExamples ?? [],
      requiresManualReview: result.requiresManualReview ?? [],
      confidence: confidenceReport,
      canProceedWithoutReview: canProceedWithoutReview(confidenceReport),
    };
  }

  // ===========================================================================
  // Helper Methods
  // ===========================================================================

  /**
   * Find files that import a specific target
   */
  private async findFilesImporting(target: string, scope?: string): Promise<string[]> {
    let sql = `
      SELECT DISTINCT f.path
      FROM files f
      JOIN imports i ON i.source_file_id = f.id
      WHERE i.imported_names::text LIKE $1
         OR i.target_path LIKE $2
    `;
    const params: unknown[] = [`%${target}%`, `%${target}%`];

    if (scope) {
      sql += ` AND f.path LIKE $3`;
      params.push(`${scope}%`);
    }

    sql += ' ORDER BY f.path LIMIT 100';

    const result = await query<{ path: string }>(sql, params);
    return result.rows.map(r => r.path);
  }

  /**
   * Find files containing a component
   */
  private async findFilesWithComponent(componentName: string): Promise<string[]> {
    const result = await query<{ path: string }>(`
      SELECT f.path
      FROM files f
      JOIN components c ON c.file_id = f.id
      WHERE c.name = $1
      LIMIT 10
    `, [componentName]);
    return result.rows.map(r => r.path);
  }

  /**
   * Search for files containing a term
   */
  private async searchFilesForTerm(term: string): Promise<string[]> {
    const result = await query<{ path: string }>(`
      SELECT DISTINCT f.path
      FROM files f
      LEFT JOIN components c ON c.file_id = f.id
      LEFT JOIN functions fn ON fn.file_id = f.id
      WHERE c.name ILIKE $1
         OR fn.name ILIKE $1
         OR f.relative_path ILIKE $1
      LIMIT 20
    `, [`%${term}%`]);
    return result.rows.map(r => r.path);
  }

  /**
   * Find relevant files based on a query
   */
  private async findRelevantFiles(queryStr: string, scope?: string): Promise<string[]> {
    // Extract potential search terms
    const terms = queryStr
      .split(/\s+/)
      .filter(t => t.length > 2)
      .slice(0, 5);

    const files = new Set<string>();

    for (const term of terms) {
      const termFiles = await this.searchFilesForTerm(term);
      for (const f of termFiles) {
        if (!scope || f.includes(scope)) {
          files.add(f);
        }
      }
    }

    return Array.from(files);
  }

  /**
   * Read file contents
   */
  private async readFiles(paths: string[]): Promise<Array<{ path: string; content: string }>> {
    const results: Array<{ path: string; content: string }> = [];

    for (const filePath of paths) {
      try {
        const fullPath = path.isAbsolute(filePath) ? filePath : path.join(WORKSPACE, filePath);
        const content = await readFile(fullPath, 'utf-8');
        results.push({ path: filePath, content });
      } catch (err) {
        logger.warn({ err, path: filePath }, 'Failed to read file');
      }
    }

    return results;
  }

  /**
   * Estimate confidence for a file based on code patterns
   */
  private estimateFileConfidence(content: string, target: string): number {
    let confidence = 0.9;

    // Lower confidence for dynamic patterns
    if (content.includes(`[${target}]`) || content.includes(`['${target}']`)) {
      confidence -= 0.3; // Dynamic access
    }

    // Lower confidence for spread usage
    if (content.includes(`...${target}`)) {
      confidence -= 0.15;
    }

    // Lower confidence for complex conditionals
    const conditionalMatches = content.match(/if\s*\([^)]*&&[^)]*\|\|/g);
    if (conditionalMatches && conditionalMatches.length > 0) {
      confidence -= 0.1;
    }

    // Lower confidence for try-catch blocks containing target
    if (content.includes('try') && content.includes('catch')) {
      confidence -= 0.1;
    }

    return Math.max(0.3, Math.min(0.95, confidence));
  }
}

// Singleton instance
let aggregationInstance: AggregationService | null = null;

/**
 * Get the singleton aggregation service
 */
export function getAggregationService(): AggregationService {
  if (!aggregationInstance) {
    aggregationInstance = new AggregationService();
  }
  return aggregationInstance;
}

/**
 * Reset singleton (for testing)
 */
export function resetAggregationService(): void {
  aggregationInstance = null;
}
