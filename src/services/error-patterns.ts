/**
 * Known Error Pattern Library
 *
 * Maps common error messages to likely code patterns.
 * Used by analyze_error to focus search.
 *
 * V3: This is pattern matching for AGGREGATION, not bug detection.
 * Claude will analyze the results and determine if there's actually a bug.
 */

export interface ErrorPattern {
  name: string;
  patterns: string[];  // Code patterns to look for
  filePatterns?: string[];  // File path patterns
  confidence: number;  // Base confidence when pattern matches
  searchTerms: string[];  // Terms to search for in codebase
}

/**
 * Common React/Next.js error patterns
 */
export const ERROR_PATTERNS: Record<string, ErrorPattern[]> = {
  // Stack overflow / infinite loops
  'Maximum call stack size exceeded': [
    {
      name: 'useEffect infinite loop',
      patterns: ['useEffect', 'setState', 'set'],
      searchTerms: ['useEffect', 'useState'],
      confidence: 0.9,
    },
    {
      name: 'Component renders itself',
      patterns: ['return', '<'],
      searchTerms: ['render', 'return'],
      confidence: 0.95,
    },
    {
      name: 'setState during render',
      patterns: ['useState', 'return', 'set'],
      searchTerms: ['useState', 'set'],
      confidence: 0.88,
    },
    {
      name: 'Unbounded recursion',
      patterns: ['function', 'call'],
      searchTerms: ['recursive', 'function'],
      confidence: 0.7,
    },
  ],

  // Re-render issues
  'Too many re-renders': [
    {
      name: 'Object in dependency array',
      patterns: ['useEffect', 'useMemo', 'useCallback', '[{'],
      searchTerms: ['useEffect', 'useMemo', 'useCallback'],
      confidence: 0.85,
    },
    {
      name: 'Missing useCallback/useMemo',
      patterns: ['onClick', '=>', 'props'],
      searchTerms: ['onClick', 'onChange', 'handler'],
      confidence: 0.75,
    },
    {
      name: 'Context value not memoized',
      patterns: ['Provider', 'value={', 'useMemo'],
      searchTerms: ['Provider', 'Context', 'value'],
      confidence: 0.8,
    },
    {
      name: 'State update in render',
      patterns: ['setState', 'return', 'JSX'],
      searchTerms: ['useState', 'setState'],
      confidence: 0.85,
    },
  ],

  // Undefined/null errors
  'Cannot read property': [
    {
      name: 'Missing optional chaining',
      patterns: ['.', 'undefined', 'null'],
      searchTerms: ['?.', 'undefined', 'null'],
      confidence: 0.9,
    },
    {
      name: 'Async data not loaded',
      patterns: ['useEffect', 'fetch', 'await', 'loading'],
      searchTerms: ['useEffect', 'fetch', 'loading', 'async'],
      confidence: 0.85,
    },
    {
      name: 'Missing null check',
      patterns: ['if', 'return', 'null'],
      searchTerms: ['null', 'undefined', 'check'],
      confidence: 0.8,
    },
  ],

  "Cannot read properties of undefined": [
    {
      name: 'Missing optional chaining',
      patterns: ['.', 'undefined'],
      searchTerms: ['?.', 'undefined'],
      confidence: 0.9,
    },
    {
      name: 'Uninitialized state access',
      patterns: ['useState', 'null', 'undefined'],
      searchTerms: ['useState', 'initial'],
      confidence: 0.85,
    },
  ],

  // Hydration errors
  'Hydration': [
    {
      name: 'Server/client mismatch',
      patterns: ['useEffect', 'window', 'document', 'localStorage'],
      searchTerms: ['window', 'document', 'localStorage', 'useEffect'],
      confidence: 0.9,
    },
    {
      name: 'Date/time rendering',
      patterns: ['new Date', 'toLocaleString', 'format'],
      searchTerms: ['Date', 'toLocale', 'format'],
      confidence: 0.85,
    },
    {
      name: 'Random values in render',
      patterns: ['Math.random', 'uuid', 'nanoid'],
      searchTerms: ['random', 'uuid', 'nanoid'],
      confidence: 0.8,
    },
    {
      name: 'Conditional server/client rendering',
      patterns: ['typeof window', 'isClient', 'isBrowser'],
      searchTerms: ['typeof window', 'isClient', 'mounted'],
      confidence: 0.85,
    },
  ],

  'Text content does not match': [
    {
      name: 'Hydration mismatch',
      patterns: ['useEffect', 'useState', 'window'],
      searchTerms: ['useEffect', 'useState', 'window'],
      confidence: 0.9,
    },
  ],

  // Server/client boundary errors
  'use client': [
    {
      name: 'Missing use client directive',
      patterns: ['useState', 'useEffect', 'onClick'],
      filePatterns: ['app/', 'pages/'],
      searchTerms: ['use client', 'useState', 'useEffect'],
      confidence: 0.9,
    },
  ],

  'use server': [
    {
      name: 'Server action in client component',
      patterns: ['use server', 'async function'],
      searchTerms: ['use server', 'server action'],
      confidence: 0.85,
    },
  ],

  // Import errors
  'Module not found': [
    {
      name: 'Missing dependency',
      patterns: ['import', 'from', 'require'],
      searchTerms: ['import', 'require'],
      confidence: 0.8,
    },
    {
      name: 'Wrong import path',
      patterns: ['import', '../', './'],
      searchTerms: ['import', 'from'],
      confidence: 0.75,
    },
  ],

  // Type errors
  'is not a function': [
    {
      name: 'Wrong import',
      patterns: ['import', 'export default'],
      searchTerms: ['import', 'export'],
      confidence: 0.8,
    },
    {
      name: 'Undefined callback',
      patterns: ['props', 'on', 'handler'],
      searchTerms: ['props', 'callback', 'handler'],
      confidence: 0.75,
    },
  ],
};

/**
 * Find matching error patterns for an error message
 */
export function findMatchingPatterns(errorMessage: string): ErrorPattern[] {
  const lowerError = errorMessage.toLowerCase();

  for (const [errorType, patterns] of Object.entries(ERROR_PATTERNS)) {
    if (lowerError.includes(errorType.toLowerCase())) {
      return patterns;
    }
  }

  return [];
}

/**
 * Get all search terms for matching patterns
 */
export function getSearchTermsForError(errorMessage: string): string[] {
  const patterns = findMatchingPatterns(errorMessage);
  const terms = new Set<string>();

  for (const pattern of patterns) {
    for (const term of pattern.searchTerms) {
      terms.add(term);
    }
  }

  return Array.from(terms);
}

/**
 * Calculate combined confidence for multiple pattern matches
 */
export function calculatePatternConfidence(
  matchedPatterns: Array<{ pattern: ErrorPattern; matchCount: number }>
): number {
  if (matchedPatterns.length === 0) return 0;

  // Weight by both base confidence and match count
  const totalWeight = matchedPatterns.reduce((sum, m) => sum + m.matchCount, 0);
  const weightedConfidence = matchedPatterns.reduce(
    (sum, m) => sum + m.pattern.confidence * m.matchCount,
    0
  );

  return weightedConfidence / totalWeight;
}
