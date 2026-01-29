/**
 * Semantic Extraction Prompt for qwen
 *
 * V4 Role: Extract semantic understanding from TypeScript/React files
 * - File summaries and purpose
 * - Semantic code chunks with boundaries
 * - State usage with shapes and flow
 * - Effect hooks with triggers and side effects
 * - Component render relationships
 * - Function/hook call graphs
 *
 * CRITICAL: qwen must report confidence for EVERYTHING.
 * Low confidence items get flagged for Claude validation.
 */

import type { SemanticExtraction } from '../types/validation.js';
import type { ParsedFile } from '../services/parser.js';

// =============================================================================
// PROMPT VERSION - Update this when making significant prompt changes
// =============================================================================

export const PROMPT_VERSION = '1.0.0';

// =============================================================================
// PROMPT TEMPLATES
// =============================================================================

/**
 * System prompt that sets up qwen's role and rules
 */
export const SYSTEM_PROMPT = `You are a code intelligence assistant extracting semantic metadata from TypeScript/React files.

CRITICAL RULES:
1. ACCURACY is your primary goal. If you're unsure, say so with low confidence.
2. Include a confidence score (0.0-1.0) for EVERY extracted item.
3. Confidence levels:
   - 0.9-1.0: Direct, clear, obvious patterns
   - 0.7-0.9: Reasonably clear with minor ambiguity
   - 0.5-0.7: Some uncertainty, complex patterns
   - 0.0-0.5: Significant uncertainty, flag for review
4. When uncertain, add an entry to "uncertainties" explaining why.
5. Return ONLY valid JSON - no markdown, no explanations, no code blocks.
6. Line numbers must be accurate - verify against the source.

Your output is used for:
- Impact analysis when code changes
- Tracking state flow through components
- Identifying what files are affected by changes
- Understanding component render hierarchies

Precision matters more than completeness. Missing an item is better than incorrectly describing one.`;

/**
 * Build the extraction prompt with file content and AST metadata
 */
export function buildExtractionPrompt(
  filePath: string,
  content: string,
  astMetadata: AstMetadataSummary
): string {
  return `Analyze this TypeScript/React file and extract semantic metadata.

File: ${filePath}
Lines: ${astMetadata.lineCount}

AST Summary (verified facts from parser):
- Components found: ${astMetadata.componentNames.join(', ') || 'none'}
- Functions found: ${astMetadata.functionNames.join(', ') || 'none'}
- Exports: ${astMetadata.exportNames.join(', ') || 'none'}
- State hooks detected: ${astMetadata.stateHookCount}
- Effect hooks detected: ${astMetadata.effectHookCount}
- Has 'use client': ${astMetadata.hasUseClient}
- Has 'use server': ${astMetadata.hasUseServer}

Full file content:
\`\`\`typescript
${content}
\`\`\`

Extract the following as JSON. Include confidence (0.0-1.0) for EACH item.

{
  "summary": "1-2 sentence description of what this file does",
  "summaryConfidence": 0.0-1.0,

  "chunks": [
    {
      "chunkType": "component" | "function" | "hook" | "type" | "imports" | "constants",
      "name": "identifier name or null for imports/constants blocks",
      "startLine": number,
      "endLine": number,
      "summary": "1 sentence description",
      "dependencies": ["names of entities this chunk uses from this file"],
      "confidence": 0.0-1.0
    }
  ],

  "stateUsage": [
    {
      "hookType": "useState" | "useReducer" | "useContext" | "useRef" | "custom",
      "stateName": "variable name (e.g., 'user' from const [user, setUser])",
      "setterName": "setter function name or null",
      "initialValue": "string representation of initial value",
      "stateShape": { "nested": { "structure": "type" } } or null if primitive,
      "flowsTo": [{ "component": "name", "prop": "propName", "file": "if external" }],
      "accessPatterns": ["user.role", "user.permissions[0]"],
      "line": number,
      "confidence": 0.0-1.0
    }
  ],

  "effects": [
    {
      "effectType": "useEffect" | "useLayoutEffect" | "useMemo" | "useCallback",
      "dependencies": ["exact", "contents", "of", "array"] or null if no array,
      "hasEmptyDeps": true if [],
      "hasNoDeps": true if no dependency array at all,
      "hasCleanup": true if returns cleanup function,
      "readsState": ["state variables read inside effect"],
      "writesState": ["state variables written via setters"],
      "triggers": ["what causes this effect to run - e.g., 'userId changes'"],
      "sideEffects": ["api_call", "state_update", "subscription", "dom_mutation"],
      "potentialIssues": ["object_in_deps", "missing_dependency", "stale_closure"],
      "startLine": number,
      "endLine": number,
      "confidence": 0.0-1.0
    }
  ],

  "renders": [
    {
      "childComponent": "ComponentName being rendered",
      "propsPassedRaw": { "propName": "expression as written in code" },
      "statePropsMapping": { "propName": "stateName it originated from" },
      "isConditional": true if inside condition/ternary/&&,
      "condition": "the condition expression or null",
      "line": number,
      "confidence": 0.0-1.0
    }
  ],

  "calls": [
    {
      "callee": "function or hook name",
      "isHook": true if starts with 'use',
      "isAsync": true if awaited or returns promise,
      "arguments": ["arg expressions as written"],
      "line": number,
      "confidence": 0.0-1.0
    }
  ],

  "uncertainties": [
    {
      "item": "what you're uncertain about",
      "reason": "why you're uncertain",
      "suggestedAction": "needs_claude_review" | "needs_human_review"
    }
  ]
}

IMPORTANT:
- Line numbers must match the actual file content
- Every component from AST Summary should appear in chunks
- Every export should be captured
- State hooks count should roughly match stateUsage length
- If you can't determine something confidently, use low confidence and add to uncertainties`;
}

// =============================================================================
// AST METADATA SUMMARY
// =============================================================================

/**
 * Summary of AST data to provide context to qwen
 */
export interface AstMetadataSummary {
  lineCount: number;
  componentNames: string[];
  functionNames: string[];
  exportNames: string[];
  stateHookCount: number;
  effectHookCount: number;
  hasUseClient: boolean;
  hasUseServer: boolean;
}

/**
 * Build AST metadata summary from parsed file
 */
export function buildAstMetadataSummary(parsed: ParsedFile, content: string): AstMetadataSummary {
  const stateHooks = ['useState', 'useReducer'];
  const effectHooks = ['useEffect', 'useLayoutEffect', 'useMemo', 'useCallback'];

  let stateHookCount = 0;
  let effectHookCount = 0;

  for (const comp of parsed.components) {
    const hooks = comp.astData.hooks || [];
    for (const hook of hooks) {
      if (stateHooks.includes(hook.name)) stateHookCount++;
      if (effectHooks.includes(hook.name)) effectHookCount++;
    }
  }

  return {
    lineCount: content.split('\n').length,
    componentNames: parsed.components.map(c => c.name),
    functionNames: parsed.functions.map(f => f.name),
    exportNames: parsed.exports.map(e => e.name),
    stateHookCount,
    effectHookCount,
    hasUseClient: parsed.hasUseClient,
    hasUseServer: parsed.hasUseServer,
  };
}

// =============================================================================
// RESPONSE PARSING
// =============================================================================

/**
 * Parse qwen's JSON response into SemanticExtraction
 */
export function parseExtractionResponse(
  response: string,
  qwenModel: string
): SemanticExtraction | { error: string; rawResponse: string } {
  try {
    // Clean up response - remove markdown code blocks if present
    let jsonStr = response.trim();

    // Try to extract JSON from markdown code blocks
    const jsonMatch = jsonStr.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (jsonMatch?.[1]) {
      jsonStr = jsonMatch[1].trim();
    }

    // Find JSON object boundaries
    const startBrace = jsonStr.indexOf('{');
    const endBrace = jsonStr.lastIndexOf('}');
    if (startBrace !== -1 && endBrace !== -1 && endBrace > startBrace) {
      jsonStr = jsonStr.slice(startBrace, endBrace + 1);
    }

    const parsed = JSON.parse(jsonStr) as RawQwenResponse;

    // Validate and transform to SemanticExtraction
    return transformToSemanticExtraction(parsed, qwenModel);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown parse error';
    return {
      error: `Failed to parse qwen response: ${errorMessage}`,
      rawResponse: response.slice(0, 1000),
    };
  }
}

/**
 * Raw response structure from qwen
 */
interface RawQwenResponse {
  summary?: string;
  summaryConfidence?: number;
  chunks?: Array<{
    chunkType?: string;
    name?: string | null;
    startLine?: number;
    endLine?: number;
    summary?: string;
    dependencies?: string[];
    confidence?: number;
  }>;
  stateUsage?: Array<{
    hookType?: string;
    stateName?: string;
    setterName?: string | null;
    initialValue?: string | null;
    stateShape?: Record<string, unknown> | null;
    flowsTo?: Array<{ component?: string; prop?: string; file?: string }>;
    accessPatterns?: string[];
    line?: number;
    confidence?: number;
  }>;
  effects?: Array<{
    effectType?: string;
    dependencies?: string[] | null;
    hasEmptyDeps?: boolean;
    hasNoDeps?: boolean;
    hasCleanup?: boolean;
    readsState?: string[];
    writesState?: string[];
    triggers?: string[];
    sideEffects?: string[];
    potentialIssues?: string[];
    startLine?: number;
    endLine?: number;
    confidence?: number;
  }>;
  renders?: Array<{
    childComponent?: string;
    propsPassedRaw?: Record<string, string>;
    statePropsMapping?: Record<string, string>;
    isConditional?: boolean;
    condition?: string | null;
    line?: number;
    confidence?: number;
  }>;
  calls?: Array<{
    callee?: string;
    isHook?: boolean;
    isAsync?: boolean;
    arguments?: string[];
    line?: number;
    confidence?: number;
  }>;
  uncertainties?: Array<{
    item?: string;
    reason?: string;
    suggestedAction?: string;
  }>;
}

/**
 * Transform raw qwen response to typed SemanticExtraction
 */
function transformToSemanticExtraction(
  raw: RawQwenResponse,
  qwenModel: string
): SemanticExtraction {
  return {
    summary: raw.summary ?? 'No summary provided',
    summaryConfidence: raw.summaryConfidence ?? 0.5,

    chunks: (raw.chunks ?? []).map(c => ({
      chunkType: validateChunkType(c.chunkType),
      name: c.name ?? null,
      startLine: c.startLine ?? 1,
      endLine: c.endLine ?? 1,
      summary: c.summary ?? '',
      dependencies: c.dependencies ?? [],
      confidence: c.confidence ?? 0.5,
    })),

    stateUsage: (raw.stateUsage ?? []).map(s => ({
      hookType: validateHookType(s.hookType),
      stateName: s.stateName ?? 'unknown',
      setterName: s.setterName ?? null,
      initialValue: s.initialValue ?? null,
      stateShape: s.stateShape ?? null,
      flowsTo: (s.flowsTo ?? []).map(f => ({
        component: f.component ?? '',
        prop: f.prop ?? '',
        file: f.file,
      })),
      accessPatterns: s.accessPatterns ?? [],
      line: s.line ?? 1,
      confidence: s.confidence ?? 0.5,
    })),

    effects: (raw.effects ?? []).map(e => ({
      effectType: validateEffectType(e.effectType),
      dependencies: e.dependencies ?? null,
      hasEmptyDeps: e.hasEmptyDeps ?? false,
      hasNoDeps: e.hasNoDeps ?? false,
      hasCleanup: e.hasCleanup ?? false,
      readsState: e.readsState ?? [],
      writesState: e.writesState ?? [],
      triggers: e.triggers ?? [],
      sideEffects: e.sideEffects ?? [],
      potentialIssues: e.potentialIssues ?? [],
      startLine: e.startLine ?? 1,
      endLine: e.endLine ?? 1,
      confidence: e.confidence ?? 0.5,
    })),

    renders: (raw.renders ?? []).map(r => ({
      childComponent: r.childComponent ?? 'Unknown',
      propsPassedRaw: r.propsPassedRaw ?? {},
      statePropsMapping: r.statePropsMapping ?? {},
      isConditional: r.isConditional ?? false,
      condition: r.condition ?? null,
      line: r.line ?? 1,
      confidence: r.confidence ?? 0.5,
    })),

    calls: (raw.calls ?? []).map(c => ({
      callee: c.callee ?? 'unknown',
      isHook: c.isHook ?? false,
      isAsync: c.isAsync ?? false,
      arguments: c.arguments ?? [],
      line: c.line ?? 1,
      confidence: c.confidence ?? 0.5,
    })),

    uncertainties: (raw.uncertainties ?? []).map(u => ({
      item: u.item ?? 'unknown',
      reason: u.reason ?? 'no reason provided',
      suggestedAction: validateSuggestedAction(u.suggestedAction),
    })),

    qwenModel,
    promptVersion: PROMPT_VERSION,
    extractedAt: new Date(),
  };
}

// =============================================================================
// VALIDATION HELPERS
// =============================================================================

type ChunkType = 'component' | 'function' | 'hook' | 'type' | 'imports' | 'constants';
type HookType = 'useState' | 'useReducer' | 'useContext' | 'useRef' | 'custom';
type EffectType = 'useEffect' | 'useLayoutEffect' | 'useMemo' | 'useCallback';
type SuggestedAction = 'needs_claude_review' | 'needs_human_review';

function validateChunkType(value: string | undefined): ChunkType {
  const valid: ChunkType[] = ['component', 'function', 'hook', 'type', 'imports', 'constants'];
  if (value && valid.includes(value as ChunkType)) {
    return value as ChunkType;
  }
  return 'function'; // Default fallback
}

function validateHookType(value: string | undefined): HookType {
  const valid: HookType[] = ['useState', 'useReducer', 'useContext', 'useRef', 'custom'];
  if (value && valid.includes(value as HookType)) {
    return value as HookType;
  }
  return 'custom';
}

function validateEffectType(value: string | undefined): EffectType {
  const valid: EffectType[] = ['useEffect', 'useLayoutEffect', 'useMemo', 'useCallback'];
  if (value && valid.includes(value as EffectType)) {
    return value as EffectType;
  }
  return 'useEffect';
}

function validateSuggestedAction(value: string | undefined): SuggestedAction {
  if (value === 'needs_human_review') return 'needs_human_review';
  return 'needs_claude_review';
}

// =============================================================================
// EXTRACTION FUNCTION
// =============================================================================

/**
 * Extract semantic data from a file using qwen
 */
export async function extractSemanticData(
  filePath: string,
  content: string,
  parsed: ParsedFile,
  ollamaGenerate: (prompt: string, system?: string) => Promise<string>,
  qwenModel: string
): Promise<SemanticExtraction | { error: string; rawResponse: string }> {
  const astMetadata = buildAstMetadataSummary(parsed, content);
  const prompt = buildExtractionPrompt(filePath, content, astMetadata);

  try {
    const response = await ollamaGenerate(prompt, SYSTEM_PROMPT);
    return parseExtractionResponse(response, qwenModel);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return {
      error: `qwen extraction failed: ${errorMessage}`,
      rawResponse: '',
    };
  }
}
