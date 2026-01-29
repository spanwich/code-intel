# Code-Intel Design Blueprint V4

## LLM-Powered Indexing with Validation Architecture

---

## Changelog from V3

| Aspect | V3 | V4 |
|--------|----|----|
| Indexing | AST-only (ts-morph) | **AST + qwen semantic pass** |
| Metadata extraction | Deterministic parsing | **LLM understands intent** |
| Chunking | Fixed char limits | **LLM decides semantic boundaries** |
| Graph building | SQL CTEs from import table | **LLM identifies relationships** |
| Summaries | None (structural only) | **LLM generates per entity** |
| qwen role | Query-time aggregation only | **Indexing + query-time** |
| Index speed | Fast (~1s per file) | **Slower (~5-10s per file)** |
| Validation | None | **Tiered: Automated + Claude** |
| Accuracy target | Best effort | **>90% validated accuracy** |
| Flagship tool | Generic analysis | **analyze_change_impact** |

---

## 1. Core Philosophy V4

### Primary Goal

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                         V4 Primary Goal                                      │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│   "When Claude Code changes File X, show ALL downstream effects"            │
│                                                                             │
│   This requires:                                                            │
│   ─────────────────                                                         │
│   1. Complete import chain resolution (not just direct imports)             │
│   2. Component render hierarchy (who renders whom, with what props)         │
│   3. State flow chains (where state originates, where it's consumed)        │
│   4. Effect dependency tracking (what triggers re-renders)                  │
│   5. Confidence scoring (when qwen is uncertain, flag for Claude)           │
│                                                                             │
│   This does NOT require:                                                    │
│   ────────────────────────                                                  │
│   • Fast indexing (correctness over speed)                                  │
│   • Minimal storage (300GB budget)                                          │
│   • Pretty progress bars                                                    │
│   • General-purpose use (specific to this codebase)                         │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

### Design Principles

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                         V4 Design Principles                                 │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│   1. ACCURACY OVER SPEED                                                    │
│      • 90 minutes for correct data beats 2 minutes for useless data        │
│      • V3 found 2 components from 891 files = "uselessly fast"             │
│      • Every relationship must be verified or flagged                       │
│                                                                             │
│   2. QWEN EXTRACTS, CLAUDE VALIDATES, CLAUDE CODE DECIDES                   │
│      • qwen: Reads files, extracts structured data                          │
│      • Claude API: Validates qwen output (during development/edge cases)    │
│      • Claude Code: Makes final decisions using validated data              │
│                                                                             │
│   3. CONFIDENCE EVERYWHERE                                                  │
│      • Every extraction has a confidence score                              │
│      • Low confidence = flagged for validation                              │
│      • Claude Code sees confidence and can request file read                │
│                                                                             │
│   4. FAIL LOUDLY                                                            │
│      • Better to say "I'm not sure" than to give wrong data                 │
│      • Unresolved relationships stored as unresolved, not guessed           │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

### Workflow Model

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                         V4 Workflow Model                                    │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│   INDEXING PHASE (qwen reads each file):                                    │
│   ──────────────────────────────────────                                    │
│   • qwen sees full file (up to 128K chars)                                  │
│   • qwen extracts structured metadata                                       │
│   • qwen decides semantic chunk boundaries                                  │
│   • qwen identifies relationships (calls, state flow, renders)              │
│   • qwen generates summaries for search                                     │
│   • Automated checks validate against AST                                   │
│   • Claude validates edge cases and failures                                │
│                                                                             │
│   QUERY PHASE (qwen aggregates from DB):                                    │
│   ────────────────────────────────────                                      │
│   • qwen queries pre-computed metadata (no file I/O)                        │
│   • qwen retrieves relevant chunks via embeddings                           │
│   • qwen aggregates patterns with confidence scores                         │
│   • Claude Code receives rich, validated context                            │
│   • Claude Code makes final decisions                                       │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Architecture Overview

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                         V4 System Architecture                               │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│                              INDEXING FLOW                                  │
│   ┌─────────────────────────────────────────────────────────────────────┐  │
│   │                                                                      │  │
│   │  Source File ──┬──► ts-morph AST ──► Structural Data (fast, exact)  │  │
│   │                │                                                     │  │
│   │                └──► qwen (full file) ──► Semantic Data (slow, rich) │  │
│   │                          │                                           │  │
│   │                          ├──► Metadata (intent, purpose)             │  │
│   │                          ├──► Chunks (semantic boundaries)           │  │
│   │                          ├──► Summaries (searchable descriptions)    │  │
│   │                          ├──► Relationships (calls, renders, state)  │  │
│   │                          └──► Embeddings (per chunk)                 │  │
│   │                          │                                           │  │
│   │                          ▼                                           │  │
│   │                    VALIDATION LAYER                                  │  │
│   │                          │                                           │  │
│   │                ┌─────────┴─────────┐                                 │  │
│   │                ▼                   ▼                                 │  │
│   │         Automated Checks     Claude Validation                       │  │
│   │         (AST comparison)     (edge cases)                            │  │
│   │                │                   │                                 │  │
│   │                └─────────┬─────────┘                                 │  │
│   │                          ▼                                           │  │
│   │                  Validated Data + Confidence Scores                  │  │
│   │                                                                      │  │
│   └─────────────────────────────────────────────────────────────────────┘  │
│                                      │                                      │
│                                      ▼                                      │
│   ┌─────────────────────────────────────────────────────────────────────┐  │
│   │                         PostgreSQL                                   │  │
│   │                                                                      │  │
│   │  Relational Tables     Vector Tables       Graph Tables              │  │
│   │  ──────────────────    ─────────────       ────────────              │  │
│   │  files                 chunk_embeddings    call_graph                │  │
│   │  components            entity_embeddings   state_flow                │  │
│   │  functions                                 render_tree               │  │
│   │  chunks                Validation Tables   data_dependencies         │  │
│   │  extraction_results    ─────────────────                             │  │
│   │                        golden_dataset                                │  │
│   │                        validation_log                                │  │
│   │                                                                      │  │
│   └─────────────────────────────────────────────────────────────────────┘  │
│                                      │                                      │
│                              QUERY FLOW                                     │
│   ┌─────────────────────────────────────────────────────────────────────┐  │
│   │                                                                      │  │
│   │  User Query ──► Embedding ──► Similar Chunks ──► qwen Aggregation   │  │
│   │                     │                                │               │  │
│   │                     └──► Graph Traversal ────────────┘               │  │
│   │                                                      │               │  │
│   │                                                      ▼               │  │
│   │                              Claude Code (with confidence scores)    │  │
│   │                                       │                              │  │
│   │                          Low confidence? Read file directly          │  │
│   │                                                                      │  │
│   └─────────────────────────────────────────────────────────────────────┘  │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## 3. Validation Architecture

### Validation Philosophy

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                    Why Validate qwen with Claude?                            │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│   qwen2.5-coder:7b is capable but imperfect:                               │
│   • May hallucinate relationships that don't exist                          │
│   • May miss obvious state flows                                            │
│   • May generate inconsistent chunk boundaries                              │
│   • Quirky behavior on edge cases                                           │
│                                                                             │
│   Claude as validator works because:                                        │
│   • VERIFICATION is easier than GENERATION                                  │
│   • The answer is in the code (ground truth exists)                         │
│   • Claude just needs to read and confirm                                   │
│   • LLM-as-Judge is a well-established pattern                              │
│   • Strong models reliably evaluate weaker models                           │
│                                                                             │
│   This is like:                                                             │
│   • Student (qwen) takes a test                                             │
│   • Teacher (Claude) grades it with answer key (source code)                │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

### Tiered Validation Strategy

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                    Tiered Validation Strategy                                │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│   TIER 1: Automated Checks (Always Run)                                     │
│   ─────────────────────────────────────                                     │
│   • Compare qwen extraction against AST ground truth                        │
│   • Check: Component count matches?                                         │
│   • Check: All exports accounted for?                                       │
│   • Check: State hook count matches?                                        │
│   • Check: Import count matches?                                            │
│   • Fast, deterministic, catches obvious errors                             │
│   • Cost: ~0ms (local computation)                                          │
│                                                                             │
│   TIER 2: Claude Validation (Conditional)                                   │
│   ───────────────────────────────────────                                   │
│   • Run when automated checks fail critically                               │
│   • Run on 5% random sample for quality monitoring                          │
│   • Run during prompt development (all files)                               │
│   • Claude reviews qwen output, identifies issues                           │
│   • Claude provides corrected extraction if needed                          │
│   • Cost: ~$0.05-0.10 per file (Sonnet)                                    │
│                                                                             │
│   TIER 3: Human Review (Rare)                                               │
│   ───────────────────────────                                               │
│   • When Claude and qwen disagree significantly                             │
│   • For golden dataset approval                                             │
│   • For prompt iteration decisions                                          │
│   • You review in Claude Code                                               │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

### Validation Flow

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                    Validation Decision Flow                                  │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│   qwen extracts semantic data                                               │
│         │                                                                   │
│         ▼                                                                   │
│   ┌─────────────────────────────────────────────┐                          │
│   │  TIER 1: Automated Checks                   │                          │
│   │  • Component count match?                   │                          │
│   │  • Export coverage?                         │                          │
│   │  • State hook detection?                    │                          │
│   │  • Line coverage?                           │                          │
│   └─────────────────────────────────────────────┘                          │
│         │                                                                   │
│         ├── All passed ──► confidence = 0.85 ──► STORE                     │
│         │                                                                   │
│         ├── Minor issues ──► confidence = 0.6 ──► STORE with warnings      │
│         │                                                                   │
│         └── Critical failures ──► TIER 2                                   │
│                   │                                                         │
│                   ▼                                                         │
│   ┌─────────────────────────────────────────────┐                          │
│   │  TIER 2: Claude Validation                  │                          │
│   │  • Reviews qwen extraction                  │                          │
│   │  • Checks against source code               │                          │
│   │  • Provides corrections if needed           │                          │
│   └─────────────────────────────────────────────┘                          │
│         │                                                                   │
│         ├── Claude approves ──► confidence = 0.95 ──► STORE                │
│         │                                                                   │
│         ├── Claude corrects ──► use correction ──► STORE                   │
│         │                                                                   │
│         └── Claude uncertain ──► confidence = 0.4 ──► FLAG for review      │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## 4. Golden Dataset

### Purpose

The golden dataset is a set of validated extractions used to:
1. Benchmark qwen extraction quality
2. Detect prompt regressions
3. Guide prompt improvements
4. Provide ground truth for automated tests

### Building Process

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                    Golden Dataset Building Process                           │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│   STEP 1: Select Representative Files (20-30 files)                         │
│   ─────────────────────────────────────────────────                         │
│   • Files with multiple state hooks                                         │
│   • Files with complex component hierarchies                                │
│   • Files with effects and dependencies                                     │
│   • Files with cross-file imports                                           │
│   • Edge cases: very large, very small, unusual patterns                    │
│                                                                             │
│   STEP 2: qwen Extraction                                                   │
│   ──────────────────────                                                    │
│   • Run current extraction prompt on each file                              │
│   • Store raw qwen output                                                   │
│                                                                             │
│   STEP 3: Claude Validation                                                 │
│   ─────────────────────────                                                 │
│   • Claude reviews each extraction                                          │
│   • Claude provides corrections                                             │
│   • Claude assigns accuracy scores                                          │
│                                                                             │
│   STEP 4: Human Approval                                                    │
│   ──────────────────────                                                    │
│   • You review Claude's assessment in Claude Code                           │
│   • Approve or adjust corrections                                           │
│   • Mark as "golden" (ground truth)                                         │
│                                                                             │
│   STEP 5: Benchmark                                                         │
│   ──────────────────                                                        │
│   • Run qwen on golden files                                                │
│   • Compare to ground truth                                                 │
│   • Calculate accuracy metrics                                              │
│   • Target: >90% accuracy before production use                             │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

### Golden Dataset Schema

```sql
CREATE TABLE golden_dataset (
    id SERIAL PRIMARY KEY,
    file_path TEXT NOT NULL,
    file_content TEXT NOT NULL,
    file_hash TEXT NOT NULL,
    
    -- qwen's extraction
    qwen_extraction JSONB NOT NULL,
    qwen_model TEXT NOT NULL,
    qwen_prompt_version TEXT NOT NULL,
    
    -- Claude's validation
    claude_validation JSONB,  -- { isValid, completenessScore, accuracyScore, issues }
    claude_corrections JSONB, -- Corrected extraction if needed
    claude_model TEXT,
    
    -- Ground truth (human approved)
    ground_truth JSONB NOT NULL,
    human_approved BOOLEAN DEFAULT FALSE,
    human_notes TEXT,
    approved_at TIMESTAMPTZ,
    approved_by TEXT,
    
    -- Metadata
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    
    UNIQUE(file_path, qwen_prompt_version)
);

CREATE TABLE golden_benchmark_runs (
    id SERIAL PRIMARY KEY,
    run_at TIMESTAMPTZ DEFAULT NOW(),
    qwen_model TEXT NOT NULL,
    prompt_version TEXT NOT NULL,
    
    -- Results
    files_tested INTEGER,
    accuracy_score FLOAT,  -- 0-100
    completeness_score FLOAT,  -- 0-100
    
    -- Per-category scores
    component_accuracy FLOAT,
    state_accuracy FLOAT,
    effect_accuracy FLOAT,
    relationship_accuracy FLOAT,
    
    -- Details
    failures JSONB,  -- [{ file, issue, expected, actual }]
    
    passed BOOLEAN GENERATED ALWAYS AS (accuracy_score >= 90) STORED
);
```

---

## 5. Indexing Pipeline (Four Passes)

### Pass 1: AST Extraction (Fast, Deterministic)

**Purpose**: Extract structural data that doesn't need LLM understanding.

```typescript
// Uses existing ts-morph parser
const parsed = parseFile(filePath, content);

// Extracts:
{
  components: [{ name, type, lineStart, lineEnd, propsInterface, hooksUsed }],
  functions: [{ name, type, parameters, returnType, isAsync, isExported }],
  imports: [{ targetPath, importedNames, isTypeOnly, line }],
  exports: [{ name, exportType }],
  types: [{ name, kind, definition, properties }]
}
```

**Stored in**: `files`, `components`, `functions`, `imports`, `exports`, `types`

**Time**: ~50ms per file

---

### Pass 2: LLM Semantic Analysis (Slow, Rich)

**Purpose**: qwen reads full file to extract semantic understanding.

```typescript
const semanticData = await qwen.analyzeFile(content, {
  filePath,
  astMetadata: parsed
});
```

**qwen Prompt**:
```
You are analyzing a TypeScript/React file for code intelligence indexing.
Your goal is ACCURACY. If you're unsure about something, say so.

File: ${filePath}
AST Summary: ${JSON.stringify(astMetadata)}

Full file content:
\`\`\`typescript
${content}
\`\`\`

Extract the following as JSON. For each item, include a confidence score (0.0-1.0).

1. **summary**: 1-2 sentence description of what this file does
   - confidence: how confident are you in this summary

2. **chunks**: Array of semantic code chunks, each with:
   - chunkType: "component" | "function" | "hook" | "type" | "imports" | "constants"
   - name: identifier name
   - startLine: number
   - endLine: number
   - summary: 1 sentence description
   - dependencies: [names of other entities this chunk uses]
   - confidence: 0.0-1.0

3. **stateUsage**: Array of state declarations:
   - hookType: "useState" | "useReducer" | "useContext" | "useRef" | "custom"
   - stateName: variable name
   - setterName: setter function name (if applicable)
   - initialValue: string representation
   - stateShape: object describing the shape (e.g., { "user": { "role": "string" } })
   - flowsTo: [component/function names that receive this state as props]
   - accessPatterns: [how this state is accessed, e.g., "user.role", "user.permissions[0]"]
   - line: number
   - confidence: 0.0-1.0

4. **effects**: Array of effect hooks:
   - effectType: "useEffect" | "useLayoutEffect" | "useMemo" | "useCallback"
   - dependencies: [exact dependency array contents]
   - hasEmptyDeps: boolean
   - hasNoDeps: boolean (missing array entirely)
   - hasCleanup: boolean
   - readsState: [state variables read inside]
   - writesState: [state variables written inside]
   - triggers: [what causes this effect to run]
   - sideEffects: [what this effect does: "api_call", "state_update", "subscription"]
   - potentialIssues: [any concerns like "object_in_deps", "missing_dependency"]
   - startLine: number
   - endLine: number
   - confidence: 0.0-1.0

5. **renders**: Array of component render relationships:
   - childComponent: name of rendered component
   - propsPassedRaw: { propName: "expression as written" }
   - statePropsMapping: { propName: "stateName it came from" }
   - isConditional: boolean
   - condition: the condition if conditional
   - line: number
   - confidence: 0.0-1.0

6. **calls**: Array of function/hook calls:
   - callee: function name
   - isHook: boolean
   - isAsync: boolean
   - arguments: [argument expressions]
   - line: number
   - confidence: 0.0-1.0

7. **uncertainties**: Array of things you couldn't determine with confidence:
   - item: what you're uncertain about
   - reason: why
   - suggestedAction: "needs_claude_review" | "needs_human_review"

Return valid JSON only.
```

**Stored in**: `file_semantic`, `chunks`, `state_usage_v4`, `effects_v4`, `render_edges`, `call_graph`

**Time**: ~5-10s per file

---

### Pass 3: Validation (Tiered)

**Purpose**: Verify qwen's extraction is accurate.

```typescript
async function validateExtraction(
  fileId: number,
  filePath: string,
  content: string,
  ast: AstData,
  semantic: SemanticExtraction
): Promise<ValidationResult> {
  
  // TIER 1: Automated checks
  const autoChecks = runAutomatedChecks(ast, semantic);
  
  if (autoChecks.passedAll) {
    return { 
      valid: true, 
      confidence: 0.85, 
      method: 'automated',
      extraction: semantic
    };
  }
  
  if (autoChecks.criticalFailures === 0) {
    return { 
      valid: true, 
      confidence: 0.6, 
      method: 'automated-with-warnings',
      warnings: autoChecks.warnings,
      extraction: semantic
    };
  }
  
  // TIER 2: Claude validation for critical failures
  const claudeResult = await validateWithClaude(content, semantic);
  
  if (claudeResult.isValid) {
    return {
      valid: true,
      confidence: 0.95,
      method: 'claude-approved',
      extraction: semantic
    };
  }
  
  if (claudeResult.correctedExtraction) {
    return {
      valid: true,
      confidence: 0.9,
      method: 'claude-corrected',
      extraction: claudeResult.correctedExtraction,
      originalIssues: claudeResult.issues
    };
  }
  
  // Claude couldn't fix it
  return {
    valid: false,
    confidence: 0.4,
    method: 'needs-human-review',
    issues: claudeResult.issues,
    extraction: semantic
  };
}
```

**Automated Checks Implementation**:

```typescript
function runAutomatedChecks(ast: AstData, semantic: SemanticExtraction): AutoCheckResult {
  const failures: CheckFailure[] = [];
  const warnings: CheckWarning[] = [];
  
  // Check 1: Component count
  const astComponentCount = ast.components.length;
  const semComponentCount = semantic.chunks.filter(c => c.chunkType === 'component').length;
  if (astComponentCount > 0 && semComponentCount === 0) {
    failures.push({ 
      type: 'component_count_mismatch',
      severity: 'critical',
      message: `AST found ${astComponentCount} components, qwen found 0`,
      expected: astComponentCount,
      actual: semComponentCount
    });
  } else if (Math.abs(astComponentCount - semComponentCount) > 1) {
    warnings.push({
      type: 'component_count_mismatch',
      severity: 'major',
      message: `Component count differs: AST=${astComponentCount}, qwen=${semComponentCount}`,
    });
  }
  
  // Check 2: All exports accounted for
  const astExports = new Set(ast.exports.filter(e => e.isExported).map(e => e.name));
  const semEntities = new Set(semantic.chunks.map(c => c.name).filter(Boolean));
  const missedExports = [...astExports].filter(e => !semEntities.has(e));
  if (missedExports.length > 0) {
    failures.push({
      type: 'missed_exports',
      severity: missedExports.length > 2 ? 'critical' : 'major',
      message: `Exports not captured: ${missedExports.join(', ')}`,
      missed: missedExports
    });
  }
  
  // Check 3: State hooks detected
  const astStateHooks = ast.components.flatMap(c => 
    (c.hooksUsed || []).filter(h => ['useState', 'useReducer'].includes(h))
  ).length;
  const semStateCount = semantic.stateUsage?.length || 0;
  if (astStateHooks > 0 && semStateCount === 0) {
    failures.push({
      type: 'missed_state_hooks',
      severity: 'critical',
      message: `AST detected ${astStateHooks} state hooks, qwen found 0`,
      expected: astStateHooks,
      actual: semStateCount
    });
  }
  
  // Check 4: Effect hooks detected
  const astEffectHooks = ast.components.flatMap(c =>
    (c.hooksUsed || []).filter(h => ['useEffect', 'useLayoutEffect', 'useMemo', 'useCallback'].includes(h))
  ).length;
  const semEffectCount = semantic.effects?.length || 0;
  if (astEffectHooks > 0 && semEffectCount === 0) {
    warnings.push({
      type: 'missed_effect_hooks',
      severity: 'major',
      message: `AST detected ${astEffectHooks} effect hooks, qwen found 0`,
    });
  }
  
  // Check 5: Line coverage (chunks should cover most of the file)
  const totalLines = ast.lineCount;
  const coveredLines = new Set<number>();
  for (const chunk of semantic.chunks) {
    for (let i = chunk.startLine; i <= chunk.endLine; i++) {
      coveredLines.add(i);
    }
  }
  const coverage = coveredLines.size / totalLines;
  if (coverage < 0.5) {
    warnings.push({
      type: 'low_line_coverage',
      severity: 'major',
      message: `Only ${(coverage * 100).toFixed(0)}% of lines covered by chunks`,
    });
  }
  
  // Check 6: qwen's own confidence
  const lowConfidenceItems = [
    ...semantic.chunks.filter(c => c.confidence < 0.6),
    ...semantic.stateUsage?.filter(s => s.confidence < 0.6) || [],
    ...semantic.effects?.filter(e => e.confidence < 0.6) || [],
  ];
  if (lowConfidenceItems.length > 3) {
    warnings.push({
      type: 'low_qwen_confidence',
      severity: 'major',
      message: `${lowConfidenceItems.length} items have confidence < 0.6`,
    });
  }
  
  return {
    passedAll: failures.length === 0 && warnings.filter(w => w.severity === 'major').length === 0,
    criticalFailures: failures.filter(f => f.severity === 'critical').length,
    failures,
    warnings
  };
}
```

**Claude Validation Implementation**:

```typescript
async function validateWithClaude(
  fileContent: string,
  qwenExtraction: SemanticExtraction
): Promise<ClaudeValidationResult> {
  
  const prompt = `You are validating a code extraction performed by qwen2.5-coder:7b.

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
   - Do they reflect the actual TypeScript types?

4. **Effect Analysis**: 
   - Are dependencies correctly listed?
   - Are the potentialIssues valid?
   - Any issues qwen missed?

5. **Chunk Boundaries**: Are they semantically logical?

Return JSON:
{
  "isValid": boolean,
  "completenessScore": 0-100,
  "accuracyScore": 0-100,
  "issues": [
    {
      "type": "missed_component" | "wrong_relationship" | "bad_state_shape" | "missed_state_flow" | "false_positive_issue" | "missed_issue",
      "location": "component/function name or line number",
      "description": "what's wrong",
      "severity": "critical" | "major" | "minor",
      "correction": "what it should be"
    }
  ],
  "correctedExtraction": { ... } // Full corrected extraction if issues found, null if valid
}`;

  const response = await anthropic.messages.create({
    model: "claude-sonnet-4-20250514",
    max_tokens: 8000,
    messages: [{ role: "user", content: prompt }]
  });
  
  return JSON.parse(response.content[0].text);
}
```

**Stored in**: `validation_log`, `extraction_results`

**Time**: ~0ms (automated) or ~3-5s (Claude) per file

---

### Pass 4: Cross-File Relationship Building

**Purpose**: After all files indexed, resolve cross-file relationships.

```typescript
async function buildCrossFileRelationships(): Promise<void> {
  // 1. Resolve component render edges
  const unresolvedRenders = await query(`
    SELECT r.*, f.relative_path
    FROM render_edges r
    JOIN files f ON r.parent_file_id = f.id
    WHERE r.child_component_id IS NULL
  `);
  
  for (const render of unresolvedRenders) {
    // Find component by name
    const match = await query(`
      SELECT c.id, c.file_id, f.relative_path
      FROM components c
      JOIN files f ON c.file_id = f.id
      WHERE c.name = $1
    `, [render.child_component_name]);
    
    if (match.length === 1) {
      await query(`
        UPDATE render_edges 
        SET child_component_id = $1, resolved = true, confidence = 0.95
        WHERE id = $2
      `, [match[0].id, render.id]);
    } else if (match.length > 1) {
      // Ambiguous - use import path to disambiguate
      const imported = await resolveByImportPath(render.parent_file_id, render.child_component_name);
      if (imported) {
        await query(`
          UPDATE render_edges 
          SET child_component_id = $1, resolved = true, confidence = 0.85
          WHERE id = $2
        `, [imported.id, render.id]);
      } else {
        // Can't resolve - mark for review
        await query(`
          UPDATE render_edges 
          SET resolved = false, confidence = 0.3, 
              resolution_notes = 'Ambiguous: ${match.length} matches found'
          WHERE id = $1
        `, [render.id]);
      }
    } else {
      // External component
      await query(`
        UPDATE render_edges 
        SET is_external = true, resolved = true, confidence = 1.0
        WHERE id = $1
      `, [render.id]);
    }
  }
  
  // 2. Build state flow chains
  await buildStateFlowChains();
  
  // 3. Detect circular dependencies
  await detectCircularDependencies();
  
  // 4. Verify completeness
  const report = await verifyRelationshipCompleteness();
  logger.info({ report }, 'Relationship building complete');
}
```

**Stored in**: `render_edges` (resolved), `state_flow_chains`, `circular_deps_cache`

**Time**: ~30-60s for entire codebase

---

## 6. Database Schema V4

### Core Tables (Enhanced)

```sql
-- ============================================================================
-- VALIDATION TABLES
-- ============================================================================

CREATE TABLE extraction_results (
    id SERIAL PRIMARY KEY,
    file_id INTEGER UNIQUE REFERENCES files(id) ON DELETE CASCADE,
    
    -- Extraction metadata
    qwen_model TEXT NOT NULL,
    prompt_version TEXT NOT NULL,
    extracted_at TIMESTAMPTZ DEFAULT NOW(),
    
    -- Validation results
    validation_method TEXT NOT NULL,  -- 'automated', 'automated-with-warnings', 'claude-approved', 'claude-corrected', 'needs-human-review'
    validation_confidence FLOAT NOT NULL,  -- 0.0-1.0
    validated_at TIMESTAMPTZ,
    
    -- Issues found
    automated_check_results JSONB,
    claude_validation_results JSONB,
    
    -- Status
    is_valid BOOLEAN DEFAULT TRUE,
    needs_review BOOLEAN DEFAULT FALSE,
    reviewed_at TIMESTAMPTZ,
    reviewed_by TEXT
);

CREATE TABLE validation_log (
    id SERIAL PRIMARY KEY,
    file_id INTEGER REFERENCES files(id) ON DELETE CASCADE,
    validation_type TEXT NOT NULL,  -- 'automated', 'claude', 'human'
    result TEXT NOT NULL,  -- 'passed', 'failed', 'corrected'
    details JSONB,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================================
-- SEMANTIC EXTRACTION TABLES (Enhanced)
-- ============================================================================

CREATE TABLE file_semantic (
    id SERIAL PRIMARY KEY,
    file_id INTEGER UNIQUE REFERENCES files(id) ON DELETE CASCADE,
    summary TEXT,
    primary_purpose TEXT,
    complexity_score FLOAT,
    
    -- qwen's self-reported confidence
    extraction_confidence FLOAT,
    uncertainties JSONB DEFAULT '[]',  -- Things qwen couldn't determine
    
    -- Validation
    validation_confidence FLOAT,
    
    -- Versioning
    qwen_model TEXT,
    prompt_version TEXT,
    extracted_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE chunks (
    id SERIAL PRIMARY KEY,
    file_id INTEGER REFERENCES files(id) ON DELETE CASCADE,
    chunk_index INTEGER,
    chunk_type TEXT NOT NULL,
    name TEXT,
    start_line INTEGER NOT NULL,
    end_line INTEGER NOT NULL,
    content TEXT NOT NULL,
    summary TEXT,
    
    -- Dependencies
    dependencies JSONB DEFAULT '[]',
    
    -- Confidence
    extraction_confidence FLOAT DEFAULT 1.0,
    validation_confidence FLOAT,
    
    -- Embedding
    embedding vector(768),
    
    UNIQUE(file_id, chunk_index)
);

-- Enhanced state tracking with shapes and access patterns
CREATE TABLE state_usage_v4 (
    id SERIAL PRIMARY KEY,
    file_id INTEGER REFERENCES files(id) ON DELETE CASCADE,
    component_id INTEGER REFERENCES components(id) ON DELETE CASCADE,
    
    hook_type TEXT NOT NULL,
    state_name TEXT NOT NULL,
    setter_name TEXT,
    initial_value TEXT,
    type_annotation TEXT,
    
    -- Shape tracking (critical for impact analysis)
    state_shape JSONB,  -- { "user": { "role": "string", "permissions": "string[]" } }
    
    -- Flow tracking
    flows_to JSONB DEFAULT '[]',  -- [{ component: "...", prop: "...", file: "..." }]
    access_patterns JSONB DEFAULT '[]',  -- ["user.role", "user.permissions[0]"]
    
    line_number INTEGER,
    
    -- Confidence
    extraction_confidence FLOAT DEFAULT 1.0,
    validation_confidence FLOAT,
    
    UNIQUE(file_id, state_name)
);

-- Enhanced effects with triggers and side effects
CREATE TABLE effects_v4 (
    id SERIAL PRIMARY KEY,
    file_id INTEGER REFERENCES files(id) ON DELETE CASCADE,
    component_id INTEGER REFERENCES components(id) ON DELETE CASCADE,
    
    effect_type TEXT NOT NULL,
    dependencies JSONB,
    has_empty_deps BOOLEAN DEFAULT FALSE,
    has_no_deps BOOLEAN DEFAULT FALSE,
    has_cleanup BOOLEAN DEFAULT FALSE,
    
    -- What's read/written
    reads_state JSONB DEFAULT '[]',
    writes_state JSONB DEFAULT '[]',
    
    -- Triggers and effects
    triggers JSONB DEFAULT '[]',  -- What causes this effect to run
    side_effects JSONB DEFAULT '[]',  -- What this effect does
    
    -- Issues
    potential_issues JSONB DEFAULT '[]',
    
    start_line INTEGER,
    end_line INTEGER,
    
    -- Confidence
    extraction_confidence FLOAT DEFAULT 1.0,
    validation_confidence FLOAT
);

-- ============================================================================
-- GRAPH TABLES (Enhanced)
-- ============================================================================

CREATE TABLE render_edges (
    id SERIAL PRIMARY KEY,
    parent_file_id INTEGER REFERENCES files(id) ON DELETE CASCADE,
    parent_component_id INTEGER REFERENCES components(id) ON DELETE CASCADE,
    
    child_component_name TEXT NOT NULL,  -- As written in code
    child_component_id INTEGER REFERENCES components(id) ON DELETE SET NULL,
    child_file_id INTEGER REFERENCES files(id) ON DELETE SET NULL,
    
    -- Props analysis
    props_passed JSONB DEFAULT '{}',  -- { propName: "expression" }
    state_props_mapping JSONB DEFAULT '{}',  -- { propName: "stateName" }
    
    is_conditional BOOLEAN DEFAULT FALSE,
    condition_expression TEXT,
    line_number INTEGER,
    
    -- Resolution status
    resolved BOOLEAN DEFAULT FALSE,
    is_external BOOLEAN DEFAULT FALSE,  -- React, third-party components
    resolution_notes TEXT,
    
    -- Confidence
    extraction_confidence FLOAT DEFAULT 1.0,
    resolution_confidence FLOAT
);

CREATE TABLE state_flow_chains (
    id SERIAL PRIMARY KEY,
    chain_id UUID NOT NULL,
    
    -- Origin
    origin_file_id INTEGER REFERENCES files(id),
    origin_component_id INTEGER REFERENCES components(id),
    origin_state_name TEXT,
    state_shape JSONB,
    
    -- This step
    step_order INTEGER,
    component_file_id INTEGER REFERENCES files(id),
    component_id INTEGER REFERENCES components(id),
    component_name TEXT,
    
    -- How state is received/used
    received_as TEXT,  -- Prop name
    access_pattern TEXT,  -- e.g., "user.role"
    transforms_state BOOLEAN DEFAULT FALSE,
    transformation_description TEXT,
    
    -- Next step
    passes_to JSONB DEFAULT '[]',  -- [{ component, prop, file }]
    
    -- Confidence
    confidence FLOAT DEFAULT 1.0
);

CREATE TABLE call_graph (
    id SERIAL PRIMARY KEY,
    caller_file_id INTEGER REFERENCES files(id) ON DELETE CASCADE,
    caller_entity_type TEXT,
    caller_entity_id INTEGER,
    caller_entity_name TEXT,
    
    callee_name TEXT NOT NULL,
    callee_file_id INTEGER REFERENCES files(id) ON DELETE SET NULL,
    callee_entity_id INTEGER,
    
    is_hook BOOLEAN DEFAULT FALSE,
    is_async BOOLEAN DEFAULT FALSE,
    arguments JSONB DEFAULT '[]',
    line_number INTEGER,
    
    -- Resolution
    resolved BOOLEAN DEFAULT FALSE,
    is_external BOOLEAN DEFAULT FALSE,
    
    -- Confidence
    extraction_confidence FLOAT DEFAULT 1.0
);

-- ============================================================================
-- INDEXES
-- ============================================================================

-- Validation indexes
CREATE INDEX idx_extraction_results_valid ON extraction_results(is_valid);
CREATE INDEX idx_extraction_results_review ON extraction_results(needs_review);
CREATE INDEX idx_validation_log_file ON validation_log(file_id);

-- Chunk indexes
CREATE INDEX idx_chunks_file ON chunks(file_id);
CREATE INDEX idx_chunks_type ON chunks(chunk_type);
CREATE INDEX idx_chunks_name ON chunks(name);
CREATE INDEX idx_chunks_embedding ON chunks USING hnsw (embedding vector_cosine_ops);

-- State indexes
CREATE INDEX idx_state_v4_file ON state_usage_v4(file_id);
CREATE INDEX idx_state_v4_name ON state_usage_v4(state_name);
CREATE INDEX idx_state_v4_shape ON state_usage_v4 USING GIN(state_shape);
CREATE INDEX idx_state_v4_access ON state_usage_v4 USING GIN(access_patterns);

-- Effect indexes
CREATE INDEX idx_effects_v4_file ON effects_v4(file_id);
CREATE INDEX idx_effects_v4_issues ON effects_v4 USING GIN(potential_issues);

-- Graph indexes
CREATE INDEX idx_render_edges_parent ON render_edges(parent_file_id);
CREATE INDEX idx_render_edges_child ON render_edges(child_component_id);
CREATE INDEX idx_render_edges_resolved ON render_edges(resolved);

CREATE INDEX idx_state_flow_chain ON state_flow_chains(chain_id);
CREATE INDEX idx_state_flow_origin ON state_flow_chains(origin_file_id, origin_state_name);
CREATE INDEX idx_state_flow_access ON state_flow_chains(access_pattern);

CREATE INDEX idx_call_graph_caller ON call_graph(caller_file_id);
CREATE INDEX idx_call_graph_callee ON call_graph(callee_name);
CREATE INDEX idx_call_graph_resolved ON call_graph(resolved);
```

---

## 7. MCP Tools (Flagship: analyze_change_impact)

### Primary Tool: analyze_change_impact

This is the core tool that solves the stated problem: "When Claude Code changes File X, show ALL downstream effects."

```typescript
{
  name: "analyze_change_impact",
  description: `Analyze the complete impact of a proposed change across the codebase.
                
                USE THIS BEFORE making changes to widely-used code.
                Returns ALL files that would be affected, with specific details.`,
  
  inputSchema: {
    type: "object",
    properties: {
      target_file: { 
        type: "string",
        description: "File being changed"
      },
      change_type: { 
        type: "string", 
        enum: [
          "modify_signature",      // Changing function/hook parameters or return type
          "rename",                // Renaming an export
          "change_return_type",    // Changing what a function/hook returns
          "change_state_shape",    // Changing the shape of state (e.g., user.role → user.roles[])
          "add_prop",              // Adding required prop to component
          "remove_prop",           // Removing prop from component
          "add_parameter",         // Adding required parameter to function
          "remove_export",         // Removing an export entirely
          "change_async"           // Making sync function async or vice versa
        ]
      },
      target_export: {
        type: "string",
        description: "Specific export being changed (component/function/hook name)"
      },
      change_details: {
        type: "object",
        properties: {
          from: { type: "string", description: "Current signature/shape" },
          to: { type: "string", description: "Proposed signature/shape" }
        }
      }
    },
    required: ["target_file", "change_type", "target_export"]
  },
  
  returns: {
    summary: {
      totalFilesAffected: number,
      breakingChanges: number,
      warnings: number,
      safeChanges: number,
      overallConfidence: number
    },
    
    directDependents: Array<{
      file: string,
      component: string,
      relationship: "imports" | "renders" | "receives_props" | "calls" | "reads_state",
      specificUsage: string,      // e.g., "calls useAuth().user.role"
      lineNumber: number,
      impactLevel: "breaking" | "warning" | "safe",
      requiredChange: string,     // e.g., "Change user.role to user.roles[0]"
      confidence: number
    }>,
    
    transitiveDependents: Array<{
      file: string,
      component: string,
      pathFromTarget: string[],   // ["AuthProvider", "Dashboard", "UserStats"]
      impactLevel: "breaking" | "warning" | "safe",
      reason: string,
      confidence: number
    }>,
    
    stateFlowImpact: Array<{
      stateOrigin: { file: string, component: string, stateName: string },
      affectedPath: string[],
      accessPatternsBroken: string[],  // ["user.role", "data.role"]
      componentsAffected: string[]
    }>,
    
    lowConfidenceItems: Array<{
      file: string,
      reason: string,
      suggestedAction: "read_file" | "manual_review"
    }>
  }
}
```

### Implementation

```typescript
async function analyzeChangeImpact(params: ChangeImpactParams): Promise<ChangeImpactResult> {
  const { target_file, change_type, target_export, change_details } = params;
  
  // 1. Get direct dependents from indexed data
  const directDependents = await query(`
    SELECT 
      f.relative_path as file,
      c.name as component,
      cg.line_number,
      'calls' as relationship,
      cg.extraction_confidence
    FROM call_graph cg
    JOIN files f ON cg.caller_file_id = f.id
    LEFT JOIN components c ON cg.caller_entity_id = c.id AND cg.caller_entity_type = 'component'
    WHERE cg.callee_name = $1
    
    UNION ALL
    
    SELECT 
      f.relative_path as file,
      c.name as component,
      re.line_number,
      'renders' as relationship,
      re.extraction_confidence
    FROM render_edges re
    JOIN files f ON re.parent_file_id = f.id
    JOIN components c ON re.parent_component_id = c.id
    WHERE re.child_component_name = $1
  `, [target_export]);
  
  // 2. If changing state shape, find all state flow consumers
  let stateFlowImpact = [];
  if (change_type === 'change_state_shape') {
    stateFlowImpact = await query(`
      SELECT 
        sfc.*,
        f.relative_path as file
      FROM state_flow_chains sfc
      JOIN files f ON sfc.component_file_id = f.id
      WHERE sfc.origin_state_name = $1
        AND sfc.origin_file_id = (SELECT id FROM files WHERE relative_path = $2)
      ORDER BY sfc.chain_id, sfc.step_order
    `, [target_export, target_file]);
    
    // Find broken access patterns
    if (change_details?.from && change_details?.to) {
      const brokenPatterns = await findBrokenAccessPatterns(
        target_export, 
        change_details.from, 
        change_details.to
      );
      stateFlowImpact = enrichWithBrokenPatterns(stateFlowImpact, brokenPatterns);
    }
  }
  
  // 3. Get transitive dependents (components that render affected components)
  const transitiveDependents = await query(`
    WITH RECURSIVE dep_chain AS (
      -- Base: direct dependents
      SELECT 
        re.parent_file_id as file_id,
        re.parent_component_id as component_id,
        ARRAY[re.child_component_name] as path,
        1 as depth
      FROM render_edges re
      JOIN components c ON re.child_component_id = c.id
      WHERE c.name = $1
      
      UNION ALL
      
      -- Recursive: who renders the dependents
      SELECT 
        re.parent_file_id,
        re.parent_component_id,
        dc.path || re.child_component_name,
        dc.depth + 1
      FROM dep_chain dc
      JOIN components c ON dc.component_id = c.id
      JOIN render_edges re ON re.child_component_id = c.id
      WHERE dc.depth < 10
        AND NOT re.parent_component_id = ANY(
          SELECT component_id FROM dep_chain WHERE component_id IS NOT NULL
        )
    )
    SELECT DISTINCT
      f.relative_path as file,
      c.name as component,
      dc.path as path_from_target,
      dc.depth
    FROM dep_chain dc
    JOIN files f ON dc.file_id = f.id
    JOIN components c ON dc.component_id = c.id
    WHERE dc.depth > 1
    ORDER BY dc.depth
  `, [target_export]);
  
  // 4. Identify low-confidence items
  const lowConfidenceItems = [
    ...directDependents.filter(d => d.extraction_confidence < 0.6),
    // Add any unresolved relationships
    ...(await getUnresolvedRelationships(target_export))
  ].map(item => ({
    file: item.file,
    reason: item.extraction_confidence < 0.6 
      ? 'Low extraction confidence' 
      : 'Unresolved relationship',
    suggestedAction: 'read_file'
  }));
  
  // 5. Calculate impact levels
  const enrichedDirect = directDependents.map(dep => ({
    ...dep,
    impactLevel: calculateImpactLevel(change_type, dep.relationship),
    requiredChange: generateRequiredChange(change_type, change_details, dep)
  }));
  
  return {
    summary: {
      totalFilesAffected: new Set([
        ...directDependents.map(d => d.file),
        ...transitiveDependents.map(d => d.file)
      ]).size,
      breakingChanges: enrichedDirect.filter(d => d.impactLevel === 'breaking').length,
      warnings: enrichedDirect.filter(d => d.impactLevel === 'warning').length,
      safeChanges: enrichedDirect.filter(d => d.impactLevel === 'safe').length,
      overallConfidence: calculateOverallConfidence(enrichedDirect)
    },
    directDependents: enrichedDirect,
    transitiveDependents,
    stateFlowImpact,
    lowConfidenceItems
  };
}
```

### Other Tools (Updated for V4)

All tools now read from pre-indexed data with confidence scores:

```typescript
// get_component - Enhanced with validation status
{
  name: "get_component",
  returns: {
    // ... existing fields ...
    extractionConfidence: number,
    validationMethod: string,
    lastValidated: string,
    warnings: string[]
  }
}

// analyze_usage - Now instant (reads from DB)
{
  name: "analyze_usage",
  description: "Analyze how an export is used across the codebase. Now instant - uses pre-indexed data.",
  returns: {
    // ... existing fields ...
    dataSource: "indexed",  // vs "live" in V3
    indexedAt: string,
    confidence: number
  }
}

// search_semantic - Now searches chunks
{
  name: "search_semantic",
  description: "Semantic search across code chunks with summaries",
  returns: {
    results: Array<{
      file: string,
      chunkName: string,
      chunkType: string,
      summary: string,  // qwen-generated, validated
      similarity: number,
      confidence: number
    }>
  }
}
```

---

## 8. Performance Characteristics

### Indexing Time (891 files)

| Pass | Time | Notes |
|------|------|-------|
| Pass 1 (AST) | ~45 seconds | 50ms per file |
| Pass 2 (Semantic) | ~90-150 minutes | 6-10s per file |
| Pass 3 (Validation) | ~10-30 minutes | Depends on failure rate |
| Pass 4 (Relations) | ~2-3 minutes | Batch processing |
| **Total** | **~2-3 hours** | First-time index |

### Incremental Reindex

| Scenario | Time |
|----------|------|
| 1 file changed | ~15-20 seconds |
| 10 files changed | ~2-3 minutes |
| New directory (50 files) | ~10-15 minutes |

### Query Time

| Query Type | V3 (file reading) | V4 (indexed) |
|------------|-------------------|--------------|
| analyze_change_impact | N/A | **<3s** |
| analyze_usage | 10-30s | **<2s** |
| get_render_tree | Empty/broken | **<500ms** |
| search_semantic | <500ms | **<200ms** |
| state flow query | N/A | **<1s** |

### Validation Cost (Claude API)

| Scenario | Files | Cost |
|----------|-------|------|
| Development (all files) | 891 | ~$45-90 |
| Production (failures only, ~5%) | ~45 | ~$2.25-4.50 |
| Production (5% sample) | ~45 | ~$2.25-4.50 |
| Incremental (1 file) | 1 | ~$0.05-0.10 |

---

## 9. Implementation Plan

### Phase 1: Validation Infrastructure (3-4 days)

**Files to create/modify**:
- `sql/init-v4.sql` - Validation tables
- `src/services/validator.ts` - Validation orchestration
- `src/services/automated-checks.ts` - Tier 1 checks
- `src/services/claude-validator.ts` - Tier 2 Claude integration

**Tasks**:
1. Create validation schema
2. Implement automated checks
3. Implement Claude validation client
4. Create validation logging

### Phase 2: Golden Dataset & Prompt Tuning (4-5 days)

**Files to create**:
- `src/services/golden-dataset.ts`
- `src/prompts/semantic-extraction.ts`
- `tests/golden/` - Golden test files

**Tasks**:
1. Select 25-30 representative files from codebase
2. Run initial qwen extraction
3. Have Claude validate each
4. Review and approve ground truth
5. Iterate on prompt until >90% accuracy
6. Create benchmark runner

### Phase 3: Enhanced Semantic Extractor (3-4 days)

**Files to create/modify**:
- `src/services/semantic-extractor.ts` - Enhanced with confidence
- `src/prompts/semantic-extraction.ts` - Final tuned prompt

**Tasks**:
1. Implement extraction with confidence scores
2. Add state shape extraction
3. Add access pattern detection
4. Add effect trigger/side-effect detection
5. Test against golden dataset

### Phase 4: Relationship Builder (3-4 days)

**Files to create**:
- `src/services/relationship-builder.ts`

**Tasks**:
1. Implement component resolution with ambiguity handling
2. Build state flow chains
3. Build call graph
4. Handle unresolved relationships gracefully
5. Verify completeness

### Phase 5: Impact Analysis Tool (2-3 days)

**Files to create/modify**:
- `src/tools/impact-analysis.ts`
- `src/tools/handlers.ts`

**Tasks**:
1. Implement analyze_change_impact
2. Add state flow impact detection
3. Add transitive dependency detection
4. Add required change generation
5. Integration testing

### Phase 6: Full Indexing & Polish (3-4 days)

**Tasks**:
1. Run full index on codebase
2. Monitor validation failures
3. Fix prompt issues
4. Performance optimization
5. Error handling
6. Documentation

**Total Estimated Time**: 18-24 days

---

## 10. Verification Plan

### Test Validation Pipeline

```bash
# Run automated checks on sample file
npm run validate -- --file src/components/UserProfile.tsx --tier 1

# Run Claude validation
npm run validate -- --file src/components/UserProfile.tsx --tier 2

# Run full validation on file
npm run validate -- --file src/components/UserProfile.tsx --full
```

### Test Golden Dataset

```bash
# Build golden dataset (interactive)
npm run golden:build

# Run benchmark
npm run golden:benchmark

# Expected output:
# Golden Dataset Benchmark
# ========================
# Files tested: 25
# Accuracy: 92.3%
# Completeness: 94.1%
# 
# By category:
#   Components: 95%
#   State: 89%
#   Effects: 88%
#   Relationships: 91%
# 
# ✓ PASSED (threshold: 90%)
```

### Test Impact Analysis

```bash
# Test impact analysis
npm run test:impact -- \
  --file src/hooks/useAuth.ts \
  --export useAuth \
  --change change_return_type \
  --from "{ user: { role: string } }" \
  --to "{ user: { roles: string[] } }"

# Expected: List of all files using user.role
```

### Test Full Index

```bash
# Full reindex with validation
npm run reindex -- --force --validate

# Check statistics
docker exec code-intel-db psql -U code_intel -c "
  SELECT 
    'files' as table_name, count(*) as count FROM files
  UNION ALL SELECT 'chunks', count(*) FROM chunks
  UNION ALL SELECT 'state_usage_v4', count(*) FROM state_usage_v4
  UNION ALL SELECT 'effects_v4', count(*) FROM effects_v4
  UNION ALL SELECT 'render_edges', count(*) FROM render_edges
  UNION ALL SELECT 'call_graph', count(*) FROM call_graph
  UNION ALL SELECT 'state_flow_chains', count(*) FROM state_flow_chains
  UNION ALL SELECT 'validation passed', count(*) FROM extraction_results WHERE is_valid = true
  UNION ALL SELECT 'needs review', count(*) FROM extraction_results WHERE needs_review = true
"
```

---

## 11. Rollback & Recovery

### Checkpoint/Resume for Long Indexing

```typescript
interface IndexingCheckpoint {
  phase: 'ast' | 'semantic' | 'validation' | 'relationships';
  completedFiles: string[];
  currentFile: string;
  startedAt: Date;
  lastUpdated: Date;
  errors: Array<{ file: string, error: string }>;
}

// Save checkpoint every 10 files
async function saveCheckpoint(checkpoint: IndexingCheckpoint): Promise<void> {
  await fs.writeFile(
    '.code-intel-checkpoint.json',
    JSON.stringify(checkpoint, null, 2)
  );
}

// Resume from checkpoint
async function resumeIndexing(): Promise<void> {
  const checkpoint = await loadCheckpoint();
  if (!checkpoint) {
    return startFreshIndex();
  }
  
  logger.info({ 
    phase: checkpoint.phase,
    completed: checkpoint.completedFiles.length 
  }, 'Resuming from checkpoint');
  
  // Skip completed files
  const remainingFiles = allFiles.filter(f => !checkpoint.completedFiles.includes(f));
  // Continue from current phase
  // ...
}
```

### Fallback Modes

```bash
# Skip semantic extraction (AST only, like V3)
npm run reindex -- --skip-semantic

# Skip Claude validation (automated checks only)
npm run reindex -- --skip-claude-validation

# Re-extract single file
npm run reindex -- --file src/components/Problem.tsx --force

# Re-validate without re-extracting
npm run validate -- --file src/components/Problem.tsx --revalidate
```

---

## 12. Summary

| Aspect | V3 | V4 |
|--------|----|----|
| Index time (891 files) | ~3 minutes | ~2-3 hours |
| Query time (impact analysis) | N/A | <3 seconds |
| Metadata quality | Structural only | Semantic + validated |
| Accuracy guarantee | None | >90% validated |
| State flow tracking | Not working | Complete chains |
| Effect analysis | Not working | With issue detection |
| Validation | None | Tiered: Automated + Claude |
| Confidence scoring | None | On every extraction |
| Golden dataset | None | 25-30 validated files |

**V4 trades indexing time for accuracy and usefulness.**

The goal is: When you change `useAuth` to return `roles[]` instead of `role`, Claude Code instantly sees all 47 files that access `user.role` and knows exactly what needs to change.