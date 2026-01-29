# DESIGN_BLUEPRINT_V5: Grammar-Based Extractor + Dual Graph Architecture

## Core Idea: Dual Graph Architecture

The system requires **two separate graphs** for complete bug detection:

1. **Source Graph** (TypeScript/TSX) — parsed from developer-written source code
   - Contains types, generics, interfaces — represents developer intent
   - Used for: semantic bugs, logic errors, code understanding
   - Parser: ts-morph (provides type resolution for data flow analysis)

2. **Compiled Graph** (JavaScript) — parsed from compiler output
   - All imports resolved, types stripped, JSX transformed, modules bundled
   - Represents what actually executes at runtime
   - Used for: runtime bugs (hydration errors, maximum-call-stack-exceeded, CSS mismatches, infinite re-renders)
   - Parser: any JS parser (SWC/OXC/acorn) — plain JS, no TypeScript ambiguity, grammar-complete extraction is trivial

### Why both graphs are needed

- Source graph alone requires simulating the compiler to predict runtime behavior
- Compiled graph shows runtime bugs directly (cycles in call graph = stack overflow, server/client render diff = hydration error)
- Claude receives both graphs and traces compiled-code bugs back to source locations
- The compiled code IS the ground truth of runtime behavior — parse it directly instead of predicting

### Architecture

```
Source (.ts/.tsx) ──→ ts-morph ──→ Source Graph ──┐
                                                  ├──→ Claude
Compiled (.js) ──→ SWC/OXC/acorn ──→ Compiled Graph ──┘
```

---

## The Problem with Pattern Matching

Our current extractor enumerates specific AST patterns:

```typescript
sourceFile.getFunctions().forEach(...)        // only FunctionDeclaration
sourceFile.getVariableDeclarations().forEach(...)  // then check for ArrowFunction
// miss FunctionExpression, miss anonymous defaults, miss nested HOCs...
```

This is **inherently incomplete**. Every new pattern requires a new branch. We're playing whack-a-mole against a grammar that already has a finite, known set of productions.

## The Grammar-Based Alternative

TypeScript's compiler defines categorical type guards that **are** the grammar:

```typescript
ts.isFunctionLike(node)  // matches ALL 7 function-like forms, by construction
// FunctionDeclaration | MethodDeclaration | GetAccessor | SetAccessor |
// ConstructorDeclaration | FunctionExpression | ArrowFunction
```

All 7 forms share `SignatureDeclarationBase`:

```typescript
interface SignatureDeclarationBase {
  readonly parameters: NodeArray<ParameterDeclaration>;
  readonly type?: TypeNode;           // return type annotation
  readonly typeParameters?: NodeArray<TypeParameterDeclaration>;
  readonly name?: PropertyName;
}
```

**Key insight**: If we extract from `SignatureDeclarationBase`, we get parameters, return types, and type parameters for FREE — for every function-like form, including ones we haven't thought of.

## Architecture: Single-Pass Grammar Walker

Instead of multiple `sourceFile.getFoo().forEach(...)` loops, do ONE walk:

```typescript
sourceFile.forEachDescendant(node => {
  if (ts.isFunctionLike(node))     → extractFunction(node)
  if (ts.isClassLike(node))        → extractClass(node)
  if (isTypeDeclaration(node))     → extractType(node)
  // imports/exports stay as-is (already comprehensive)
})
```

### Why this is complete by construction

| Grammar Category | Type Guard | Shared Interface | What we get for free |
|-----------------|------------|------------------|---------------------|
| All function-likes | `isFunctionLike` | `SignatureDeclarationBase` | parameters, return type, type params |
| All classes | `isClassLike` | `ClassLikeDeclarationBase` | heritage, members, decorators |
| All type declarations | `isInterfaceDeclaration \| isTypeAliasDeclaration \| isEnumDeclaration` | `DeclarationStatement` | name, modifiers, export status |
| All call-like expressions | `isCallLikeExpression` | — | call targets for call graph |
| All JSX elements | `isJsxOpeningLikeElement` | `JsxOpeningLikeElement` | tag name, attributes |

---

## Extraction Rules (Attribute Grammar)

### Rule 1: Function-Like Extraction

**Input**: Any node where `isFunctionLike(node) === true`

**Classification** (applied in order):
1. Is it inside a class? → Skip (handled by class extraction)
2. Does it have a PascalCase name AND return JSX? → Component
3. Does its name match `/^use[A-Z]/`? → Hook
4. Does it have `'use server'` directive? → Server Action
5. Does its name match `/^(handle|on)[A-Z]/`? → Handler
6. Otherwise → Utility function

**Name resolution** (for all forms uniformly):
- `FunctionDeclaration` with name → use name
- `FunctionDeclaration` without name + default export → synthesize from filename
- Variable-assigned (`ArrowFunction`/`FunctionExpression`) → use variable name
- `ExportAssignment` with inline function → synthesize from filename
- Method in object literal → use property name
- Anonymous, not exported → skip (implementation detail)

**Attribute extraction** (uniform for all forms via `SignatureDeclarationBase`):
- `node.parameters` → extract name, type, optional, default for each
- `node.type` → return type annotation
- `node.typeParameters` → generic type parameters
- `node.modifiers` → async, export, default
- `node.body` → walk for calls, JSX, hooks (using sub-extractors)

### Rule 2: Component Classification

A function-like node is a component if:
1. PascalCase name AND contains JSX descendants, OR
2. Wrapped in `memo()`/`forwardRef()` call expression (any nesting depth), OR
3. Class extending `Component`/`PureComponent`

**Component attribute extraction**:
- Props: from first parameter (destructured, typed, or inline — see Rule 4)
- Hooks: from all `CallExpression` descendants matching hook pattern (see Rule 5)
- Renders: from all `JsxOpeningLikeElement` descendants with PascalCase tag
- Component type: `functional | arrow | memo | forwardRef | class`

### Rule 3: Call Graph Extraction

**Input**: Any `CallExpression` descendant within a function-like body

**Target resolution** (using `isCallLikeExpression` categorical guard):

| Callee Node Type | Extract As | Example |
|-----------------|-----------|---------|
| `Identifier` | bare name | `fetchData()` → `"fetchData"` |
| `PropertyAccessExpression` | `object.method` | `router.push()` → `"router.push"` |
| `CallExpression` (chained) | root call only | `fetch().then()` → `"fetch"` |
| `TaggedTemplateExpression` | tag text | `` styled.div`...` `` → `"styled.div"` |

### Rule 4: Props Extraction (uniform for all function-likes)

**Input**: First `ParameterDeclaration` of any component function-like

| Parameter Shape | Name Node | Type Node | Extract |
|----------------|-----------|-----------|---------|
| `(props: Props)` | `Identifier` | `TypeReference` | propsInterface = type name (strip generics) |
| `({ a, b }: Props)` | `ObjectBindingPattern` | `TypeReference` | propsInterface + destructured names |
| `({ a, b }: { a: string })` | `ObjectBindingPattern` | `TypeLiteral` | inline props with types |
| `({ a, b })` | `ObjectBindingPattern` | none | destructured names, type = unknown |
| `(props)` | `Identifier` | none | no extraction |

All cases handled uniformly by checking `isObjectBindingPattern(param.name)` and `param.type` kind.

### Rule 5: Hook Detection

**Input**: Any `CallExpression` descendant

| Callee Shape | Check | Example |
|-------------|-------|---------|
| `Identifier` | `/^use[A-Z]/` | `useState()` |
| `PropertyAccessExpression` | `.getName()` matches `/^use[A-Z]/` | `React.useState()` |

### Rule 6: HOC Unwrapping

**Input**: `VariableDeclaration` with `CallExpression` initializer

```
unwrapHOC(callExpr, depth=0):
  if depth > 3: return null
  callee = callExpr.expression
  if callee matches memo/forwardRef:
    arg = callExpr.arguments[0]
    if isFunctionLike(arg): return arg          // found the inner function
    if isCallExpression(arg): return unwrapHOC(arg, depth+1)  // recurse
    if isIdentifier(arg): return null           // named ref, can't inline-extract
  return null
```

Note: `isFunctionLike(arg)` catches ArrowFunction, FunctionExpression, and any future function-like form automatically.

### Rule 7: Class Component Extraction

**Input**: Any node where `isClassLike(node)` and heritage includes `Component`/`PureComponent`

- Find `render()` method → extract JSX renders from its body
- Extract props from heritage type argument: `extends Component<Props>` → `Props`
- Scan members for lifecycle methods → record in hooks array

---

## Files to Modify

- `src/services/parser.ts` — rewrite extraction core using grammar-based walker

## Implementation Steps

### Step 1: Add shared sub-extractors

4 functions that operate on `Node` (grammar-agnostic):

```typescript
extractHooksFromNode(node: Node): HookUsage[]
extractRendersFromNode(node: Node): string[]
extractCallsFromNode(node: Node): string[]
extractPropsFromParam(param: ParameterDeclaration): { props: PropInfo[], propsInterface: string | null }
```

### Step 2: Replace function extraction with grammar-based approach

Replace `parseFunctions()`:
- Walk all descendants with `isFunctionLike`
- Skip class members (handled separately)
- Classify using Rule 1
- Extract attributes from `SignatureDeclarationBase` interface
- Use `extractCallsFromNode` + `extractHooksFromNode` for body analysis

### Step 3: Replace component extraction with grammar-based approach

Replace `parseComponents()`:
- Same walk, but filter for component classification (Rule 2)
- Use `unwrapHOC` for memo/forwardRef (Rule 6)
- Use `extractPropsFromParam` for all forms uniformly (Rule 4)
- Use `extractRendersFromNode` for JSX children

### Step 4: Add class component body extraction

In `parseComponents()` class handling:
- Extract renders from `render()` method body
- Extract props from heritage type arguments
- Record lifecycle methods

### Step 5: Refactor existing code

- Remove `extractComponentAstData` and `extractComponentAstDataFromArrow` (replaced by shared sub-extractors)
- Remove `extractFunctionAstData` (replaced by shared sub-extractors)
- Remove `extractPropsInterface` and `extractPropsInterfaceFromArrow` (replaced by `extractPropsFromParam`)
- Keep import/export extraction as-is (already comprehensive)

---

## What This Design Guarantees

1. **Completeness by construction**: `isFunctionLike` matches every function-like form in the grammar. If TypeScript adds a new form, it's automatically included.
2. **No duplicated logic**: One code path for parameter extraction, hook detection, call graph, etc. — regardless of whether the node is FunctionDeclaration, ArrowFunction, or FunctionExpression.
3. **Uniform attribute access**: `SignatureDeclarationBase` provides `.parameters`, `.type`, `.typeParameters` for all forms.
4. **HOC unwrapping terminates**: Max depth 3, uses `isFunctionLike` to catch any inner function form.

## Verification

1. `npm run build` — must compile
2. `npm run typecheck` — strict mode pass
3. `npm run test:run` — existing tests pass
4. Create test file with all patterns (FunctionDeclaration, FunctionExpression, ArrowFunction, memo, forwardRef, memo(forwardRef(...)), anonymous default exports, React.useState, obj.method calls, class components) and verify complete extraction
