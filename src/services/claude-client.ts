/**
 * Claude API Client for V4 Validation
 *
 * Implements Tier 2 validation by calling Claude API to:
 * - Validate qwen's semantic extractions
 * - Identify issues and inaccuracies
 * - Provide corrected extractions when needed
 *
 * Uses the LLM-as-Judge pattern: Claude reviews qwen's work
 * against the source code (ground truth).
 */

import Anthropic from '@anthropic-ai/sdk';
import { createLogger } from '../utils/logger.js';
import type {
  SemanticExtraction,
  ClaudeValidationResponse,
  ClaudeValidationIssue,
} from '../types/validation.js';

const logger = createLogger('claude-client');

// =============================================================================
// CONFIGURATION
// =============================================================================

export interface ClaudeClientConfig {
  model: string;
  maxTokens: number;
  timeoutMs: number;
}

const DEFAULT_CONFIG: ClaudeClientConfig = {
  model: 'claude-sonnet-4-20250514',
  maxTokens: 8000,
  timeoutMs: 60000,
};

// Initialize Anthropic client
// API key should be set via ANTHROPIC_API_KEY environment variable
let anthropicClient: Anthropic | null = null;

function getClient(): Anthropic {
  if (!anthropicClient) {
    const apiKey = process.env['ANTHROPIC_API_KEY'];
    if (!apiKey) {
      throw new Error('ANTHROPIC_API_KEY environment variable is not set');
    }
    anthropicClient = new Anthropic({ apiKey });
  }
  return anthropicClient;
}

// =============================================================================
// VALIDATION PROMPT
// =============================================================================

/**
 * Build the validation prompt for Claude
 *
 * This prompt asks Claude to:
 * 1. Verify completeness - did qwen find everything?
 * 2. Verify accuracy - are the relationships correct?
 * 3. Check state shapes - do they match the code?
 * 4. Review effects - are dependencies and issues correct?
 * 5. Validate chunk boundaries
 */
function buildValidationPrompt(
  fileContent: string,
  qwenExtraction: SemanticExtraction
): string {
  return `You are validating a code extraction performed by qwen2.5-coder:7b.
Your job is to verify ACCURACY. Check the extraction against the source code.

## Original File:
\`\`\`typescript
${fileContent}
\`\`\`

## qwen's Extraction:
\`\`\`json
${JSON.stringify(qwenExtraction, null, 2)}
\`\`\`

## Your Task:

Verify the extraction is ACCURATE. Check:

1. **Completeness**: Did qwen identify ALL components, hooks, and state variables?
   - List any MISSED items with line numbers

2. **Accuracy**: Are the relationships correct?
   - For each render: Does component X actually render Y with those props?
   - For each state flow: Does state Z actually flow to the listed components?
   - List any INCORRECT relationships

3. **State Shapes**: Are stateShape objects accurate?
   - Do they reflect the actual TypeScript types or inferred shapes?
   - Check initial values and type annotations

4. **Effect Analysis**:
   - Are dependencies correctly listed?
   - Are the potentialIssues valid?
   - Any issues qwen missed?

5. **Chunk Boundaries**: Are they semantically logical?
   - Does each chunk represent a cohesive unit?
   - Are line ranges accurate?

## Response Format:

Return ONLY valid JSON with this exact structure:

{
  "isValid": boolean,
  "completenessScore": number (0-100),
  "accuracyScore": number (0-100),
  "issues": [
    {
      "type": "missed_component" | "wrong_relationship" | "bad_state_shape" | "missed_state_flow" | "false_positive_issue" | "missed_issue" | "wrong_confidence" | "bad_chunk_boundary",
      "location": "component/function name or line number",
      "description": "what's wrong",
      "severity": "critical" | "major" | "minor",
      "correction": "what it should be (optional)"
    }
  ],
  "correctedExtraction": null or { ... full corrected extraction if issues found ... },
  "reasoning": "Brief explanation of your assessment"
}

Important:
- isValid should be true ONLY if completenessScore >= 90 AND accuracyScore >= 90
- If you find critical issues, provide a correctedExtraction
- For correctedExtraction, use the same structure as qwen's extraction
- Be thorough but concise in your reasoning`;
}

// =============================================================================
// MAIN VALIDATION FUNCTION
// =============================================================================

/**
 * Validate a semantic extraction using Claude API
 *
 * This is the Tier 2 validation that runs when automated checks fail.
 * Claude acts as a judge, reviewing qwen's extraction against the source code.
 */
export async function validateWithClaude(
  fileContent: string,
  qwenExtraction: SemanticExtraction,
  config: ClaudeClientConfig = DEFAULT_CONFIG
): Promise<ClaudeValidationResponse> {
  const startTime = Date.now();

  // Truncate very large files to stay within context limits
  const maxContentLength = 100000; // ~100KB
  const truncatedContent = fileContent.length > maxContentLength
    ? fileContent.slice(0, maxContentLength) + '\n\n... (file truncated for validation)'
    : fileContent;

  const prompt = buildValidationPrompt(truncatedContent, qwenExtraction);

  try {
    const client = getClient();

    logger.debug({
      model: config.model,
      contentLength: truncatedContent.length,
      extractionChunks: qwenExtraction.chunks.length,
    }, 'Calling Claude API for validation');

    const response = await client.messages.create({
      model: config.model,
      max_tokens: config.maxTokens,
      messages: [
        {
          role: 'user',
          content: prompt,
        },
      ],
    });

    const duration = Date.now() - startTime;
    logger.info({ duration, model: config.model }, 'Claude validation complete');

    // Extract text content from response
    const textContent = response.content.find(c => c.type === 'text');
    if (!textContent || textContent.type !== 'text') {
      throw new Error('No text content in Claude response');
    }

    // Parse the JSON response
    const result = parseClaudeResponse(textContent.text);

    return result;
  } catch (error) {
    const duration = Date.now() - startTime;
    logger.error({ error, duration }, 'Claude validation failed');
    throw error;
  }
}

/**
 * Parse Claude's JSON response
 *
 * Handles cases where Claude might include markdown code blocks
 * or extra text around the JSON.
 */
function parseClaudeResponse(responseText: string): ClaudeValidationResponse {
  // Try to extract JSON from the response
  let jsonStr = responseText.trim();

  // Remove markdown code blocks if present
  const jsonMatch = jsonStr.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (jsonMatch?.[1]) {
    jsonStr = jsonMatch[1].trim();
  }

  // Try to find JSON object boundaries
  const startBrace = jsonStr.indexOf('{');
  const endBrace = jsonStr.lastIndexOf('}');
  if (startBrace !== -1 && endBrace !== -1 && endBrace > startBrace) {
    jsonStr = jsonStr.slice(startBrace, endBrace + 1);
  }

  try {
    const parsed = JSON.parse(jsonStr) as {
      isValid?: boolean;
      completenessScore?: number;
      accuracyScore?: number;
      issues?: ClaudeValidationIssue[];
      correctedExtraction?: SemanticExtraction | null;
      reasoning?: string;
    };

    // Validate required fields
    if (typeof parsed.isValid !== 'boolean') {
      parsed.isValid = false;
    }
    if (typeof parsed.completenessScore !== 'number') {
      parsed.completenessScore = 0;
    }
    if (typeof parsed.accuracyScore !== 'number') {
      parsed.accuracyScore = 0;
    }
    if (!Array.isArray(parsed.issues)) {
      parsed.issues = [];
    }

    return {
      isValid: parsed.isValid,
      completenessScore: parsed.completenessScore,
      accuracyScore: parsed.accuracyScore,
      issues: parsed.issues,
      correctedExtraction: parsed.correctedExtraction || null,
      reasoning: parsed.reasoning,
    };
  } catch (parseError) {
    logger.error({ parseError, responseText: responseText.slice(0, 500) },
      'Failed to parse Claude response as JSON');

    // Return a failed validation result
    return {
      isValid: false,
      completenessScore: 0,
      accuracyScore: 0,
      issues: [{
        type: 'missed_component',
        location: 'response',
        description: 'Failed to parse Claude response',
        severity: 'critical',
      }],
      correctedExtraction: null,
      reasoning: 'Response parsing failed',
    };
  }
}

// =============================================================================
// BATCH VALIDATION
// =============================================================================

/**
 * Validate multiple extractions in sequence
 *
 * Used for golden dataset validation or bulk re-validation.
 * Includes rate limiting to avoid API throttling.
 */
export async function validateBatch(
  items: Array<{
    fileId: number;
    filePath: string;
    content: string;
    extraction: SemanticExtraction;
  }>,
  config: ClaudeClientConfig = DEFAULT_CONFIG,
  options: {
    delayBetweenCalls?: number;
    onProgress?: (completed: number, total: number) => void;
    onError?: (fileId: number, error: Error) => void;
  } = {}
): Promise<Map<number, ClaudeValidationResponse>> {
  const results = new Map<number, ClaudeValidationResponse>();
  const delayMs = options.delayBetweenCalls ?? 1000; // 1 second default

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;

    try {
      const result = await validateWithClaude(item.content, item.extraction, config);
      results.set(item.fileId, result);
    } catch (error) {
      logger.error({ fileId: item.fileId, filePath: item.filePath, error },
        'Batch validation failed for file');
      if (options.onError) {
        options.onError(item.fileId, error instanceof Error ? error : new Error(String(error)));
      }
    }

    // Report progress
    if (options.onProgress) {
      options.onProgress(i + 1, items.length);
    }

    // Rate limiting delay (skip on last item)
    if (i < items.length - 1) {
      await sleep(delayMs);
    }
  }

  return results;
}

/**
 * Estimate the cost of validating files with Claude
 *
 * Based on current Claude Sonnet pricing:
 * - Input: $3 per million tokens
 * - Output: $15 per million tokens
 */
export function estimateValidationCost(
  files: Array<{ contentLength: number; extractionSize: number }>,
  _config: ClaudeClientConfig = DEFAULT_CONFIG
): {
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  estimatedCostUSD: number;
} {
  // Rough token estimation: ~4 chars per token
  const CHARS_PER_TOKEN = 4;
  const INPUT_COST_PER_MILLION = 3;
  const OUTPUT_COST_PER_MILLION = 15;

  let totalInputTokens = 0;
  let totalOutputTokens = 0;

  for (const file of files) {
    // Input: prompt template + file content + extraction JSON
    const promptOverhead = 2000; // Approximate prompt template size
    const inputChars = promptOverhead + file.contentLength + file.extractionSize;
    const inputTokens = Math.ceil(inputChars / CHARS_PER_TOKEN);
    totalInputTokens += inputTokens;

    // Output: ~2000-4000 tokens for validation response
    // More if correctedExtraction is provided
    const outputTokens = 3000;
    totalOutputTokens += outputTokens;
  }

  const inputCost = (totalInputTokens / 1_000_000) * INPUT_COST_PER_MILLION;
  const outputCost = (totalOutputTokens / 1_000_000) * OUTPUT_COST_PER_MILLION;

  return {
    estimatedInputTokens: totalInputTokens,
    estimatedOutputTokens: totalOutputTokens,
    estimatedCostUSD: inputCost + outputCost,
  };
}

// =============================================================================
// UTILITY FUNCTIONS
// =============================================================================

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Check if Claude API is configured and accessible
 */
export async function checkClaudeAvailability(): Promise<{
  available: boolean;
  error?: string;
}> {
  try {
    const apiKey = process.env['ANTHROPIC_API_KEY'];
    if (!apiKey) {
      return { available: false, error: 'ANTHROPIC_API_KEY not set' };
    }

    // Try a minimal API call to verify connectivity
    const client = getClient();
    await client.messages.create({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 10,
      messages: [{ role: 'user', content: 'Hi' }],
    });

    return { available: true };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return { available: false, error: errorMessage };
  }
}
