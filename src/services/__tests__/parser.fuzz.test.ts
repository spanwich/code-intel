import { describe, it, expect } from 'vitest';
import { parseFile } from '../parser.js';

// ─── Random Helpers ───────────────────────────────────────────────────

function pick<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)]!;
}

function randInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function uniqueSuffix(): string {
  return String(randInt(0, 99999));
}

// ─── Dimension Values ─────────────────────────────────────────────────

const FUNCTION_FORMS = [
  'FunctionDeclaration',
  'FunctionExpression',
  'NamedFunctionExpression',
  'ArrowBlock',
  'ArrowExpression',
  'AsyncFunction',
  'AsyncArrow',
] as const;
type FunctionForm = (typeof FUNCTION_FORMS)[number];

const NAME_PATTERNS = ['PascalCase', 'useHook', 'handleHandler', 'camelCase'] as const;
type NamePattern = (typeof NAME_PATTERNS)[number];

const PARAM_SHAPES = [
  'NoParams',
  'SingleTyped',
  'SingleUntyped',
  'Destructured',
  'DestructuredTyped',
  'WithDefaults',
] as const;
type ParamShape = (typeof PARAM_SHAPES)[number];

const BODY_CONTENTS = ['JsxReturn', 'JsxConditional', 'JsxMapped', 'NoJsx'] as const;
type BodyContent = (typeof BODY_CONTENTS)[number];

const HOOK_CALL_STYLES = ['None', 'BareHooks', 'ReactPrefixedHooks'] as const;
type HookCallStyle = (typeof HOOK_CALL_STYLES)[number];

const INNER_CALL_STYLES = ['None', 'BareCalls', 'PropertyAccessCalls'] as const;
type InnerCallStyle = (typeof INNER_CALL_STYLES)[number];

const WRAPPERS = ['None', 'Memo', 'ForwardRef', 'MemoForwardRef', 'ReactMemo'] as const;
type Wrapper = (typeof WRAPPERS)[number];

const EXPORT_FORMS = ['None', 'Named', 'Default', 'DefaultAnonymous'] as const;
type ExportForm = (typeof EXPORT_FORMS)[number];

// ─── Name Pools ───────────────────────────────────────────────────────

const PASCAL_NAMES = ['MyComponent', 'UserProfile', 'DataTable', 'NavBar', 'FormField', 'CardList', 'Modal', 'Sidebar', 'Dashboard', 'Settings'];
const HOOK_NAMES = ['useAuth', 'useData', 'useForm', 'useQuery', 'useStore', 'useTheme', 'useModal', 'useApi', 'useToggle', 'useDebounce'];
const HANDLER_NAMES = ['handleClick', 'handleSubmit', 'handleChange', 'handleKeyDown', 'handleFocus', 'onPress', 'onChange', 'onSubmit'];
const CAMEL_NAMES = ['formatDate', 'parseJSON', 'validate', 'transform', 'calculate', 'merge', 'filterItems', 'process', 'convert', 'normalize'];
const CHILD_COMPONENTS = ['Header', 'Footer', 'Sidebar', 'Content', 'Button', 'Icon', 'Avatar', 'Badge', 'Tooltip', 'Spinner'];

// ─── Expected Result Types ────────────────────────────────────────────

interface GeneratedCode {
  code: string;
  name: string | null; // null for anonymous defaults
  expectComponent: boolean;
  expectFunction: boolean;
  expectedComponentType: string | null;
  expectedFunctionType: string | null;
  expectedHooks: string[];
  expectedRenders: string[];
  expectedCalls: string[];
  expectedParamCount: number;
  expectedPropsInterface: string | null;
  expectedProps: string[];
  expectedPropsRequired: Map<string, boolean>;
  isExported: boolean;
  isDefaultExport: boolean;
  form: FunctionForm;
  wrapper: Wrapper;
  bodyContent: BodyContent;
}

// ─── Generator Functions ──────────────────────────────────────────────

function generateName(pattern: NamePattern): string {
  switch (pattern) {
    case 'PascalCase': return pick(PASCAL_NAMES) + uniqueSuffix();
    case 'useHook': return pick(HOOK_NAMES) + uniqueSuffix();
    case 'handleHandler': return pick(HANDLER_NAMES) + uniqueSuffix();
    case 'camelCase': return pick(CAMEL_NAMES) + uniqueSuffix();
  }
}

interface ParamResult {
  paramString: string;
  paramCount: number;
  propsInterface: string | null;
  propNames: string[];
  propsRequired: Map<string, boolean>;
}

function generateParamShape(shape: ParamShape, isComponent: boolean): ParamResult {
  switch (shape) {
    case 'NoParams':
      return { paramString: '', paramCount: 0, propsInterface: null, propNames: [], propsRequired: new Map() };
    case 'SingleTyped': {
      const typeName = isComponent ? 'MyCompProps' : 'string';
      const paramStr = isComponent ? `props: ${typeName}` : `val: ${typeName}`;
      return {
        paramString: paramStr,
        paramCount: 1,
        propsInterface: isComponent ? typeName : null,
        propNames: [],
        propsRequired: new Map(),
      };
    }
    case 'SingleUntyped':
      return {
        paramString: isComponent ? 'props' : 'val',
        paramCount: 1,
        propsInterface: null,
        propNames: [],
        propsRequired: new Map(),
      };
    case 'Destructured': {
      const names = ['alpha', 'beta', 'gamma'];
      const req = new Map<string, boolean>();
      names.forEach(n => req.set(n, true));
      return {
        paramString: `{ ${names.join(', ')} }`,
        paramCount: 1,
        propsInterface: null,
        propNames: names,
        propsRequired: req,
      };
    }
    case 'DestructuredTyped': {
      const names = ['foo', 'bar'];
      const typeName = 'ItemProps';
      const req = new Map<string, boolean>();
      names.forEach(n => req.set(n, true));
      return {
        paramString: `{ ${names.join(', ')} }: ${typeName}`,
        paramCount: 1,
        propsInterface: isComponent ? typeName : null,
        propNames: names,
        propsRequired: req,
      };
    }
    case 'WithDefaults': {
      const names = ['x', 'y'];
      const req = new Map<string, boolean>();
      req.set('x', true);
      req.set('y', false);
      return {
        paramString: '{ x, y = 5 }',
        paramCount: 1,
        propsInterface: null,
        propNames: names,
        propsRequired: req,
      };
    }
  }
}

interface BodyResult {
  bodyLines: string[];
  hooks: string[];
  renders: string[];
  calls: string[];
  hasJsx: boolean;
  /** For ArrowExpression — expression form (no braces) */
  expressionBody: string | null;
}

function generateBody(
  content: BodyContent,
  hookStyle: HookCallStyle,
  callStyle: InnerCallStyle,
): BodyResult {
  const lines: string[] = [];
  const hooks: string[] = [];
  const renders: string[] = [];
  const calls: string[] = [];
  let hasJsx = false;

  // Hook calls
  if (hookStyle === 'BareHooks') {
    lines.push('  const [st, setSt] = useState(0);');
    hooks.push('useState');
    lines.push('  const ref = useRef(null);');
    hooks.push('useRef');
  } else if (hookStyle === 'ReactPrefixedHooks') {
    lines.push('  const [st, setSt] = React.useState(0);');
    hooks.push('useState');
    lines.push('  const memo = React.useMemo(() => st, [st]);');
    hooks.push('useMemo');
  }

  // Inner calls
  if (callStyle === 'BareCalls') {
    const callName = 'validate' + uniqueSuffix();
    lines.push(`  ${callName}();`);
    calls.push(callName);
  } else if (callStyle === 'PropertyAccessCalls') {
    const objName = 'api' + uniqueSuffix();
    lines.push(`  ${objName}.fetch();`);
    calls.push(`${objName}.fetch`);
  }

  // Body content / JSX
  let expressionBody: string | null = null;
  switch (content) {
    case 'JsxReturn': {
      const child = pick(CHILD_COMPONENTS) + uniqueSuffix();
      renders.push(child);
      lines.push(`  return <div><${child} /></div>;`);
      expressionBody = `<div><${child} /></div>`;
      hasJsx = true;
      break;
    }
    case 'JsxConditional': {
      const child = pick(CHILD_COMPONENTS) + uniqueSuffix();
      renders.push(child);
      lines.push(`  return <div>{true && <${child} />}</div>;`);
      expressionBody = `<div>{true && <${child} />}</div>`;
      hasJsx = true;
      break;
    }
    case 'JsxMapped': {
      const child = pick(CHILD_COMPONENTS) + uniqueSuffix();
      renders.push(child);
      lines.push(`  return <div>{[1].map(i => <${child} key={i} />)}</div>;`);
      expressionBody = `<div>{[1].map(i => <${child} key={i} />)}</div>`;
      hasJsx = true;
      break;
    }
    case 'NoJsx':
      lines.push('  return 42;');
      expressionBody = '42';
      break;
  }

  return { bodyLines: lines, hooks, renders, calls, hasJsx, expressionBody };
}

function generateFullCode(
  form: FunctionForm,
  namePattern: NamePattern,
  paramShape: ParamShape,
  bodyContent: BodyContent,
  hookStyle: HookCallStyle,
  callStyle: InnerCallStyle,
  wrapper: Wrapper,
  exportForm: ExportForm,
): GeneratedCode {
  const name = generateName(namePattern);
  const isPascal = namePattern === 'PascalCase';
  const paramResult = generateParamShape(paramShape, isPascal);
  const bodyResult = generateBody(bodyContent, hookStyle, callStyle);

  // Determine if this will be a component
  const willBeComponent = isPascal && bodyResult.hasJsx;

  // For non-components, param shape affects function param count differently
  let effectiveParamCount: number;
  if (willBeComponent) {
    effectiveParamCount = paramResult.paramCount;
  } else {
    // For functions, destructured params still count as 1 parameter
    effectiveParamCount = paramResult.paramCount;
  }

  // Build inner function code
  const params = paramResult.paramString;
  let innerBody: string;

  // ArrowExpression uses expression body (no braces) — only if body allows it
  const useExpressionBody = form === 'ArrowExpression' && bodyResult.expressionBody !== null;

  if (useExpressionBody) {
    // Need to prepend hook/call lines if any — if there are lines besides the return,
    // we can't use expression body. Fall back to block.
    const nonReturnLines = bodyResult.bodyLines.filter(l => !l.trimStart().startsWith('return '));
    if (nonReturnLines.length > 0) {
      // Fall back to block body
      innerBody = `{\n${bodyResult.bodyLines.join('\n')}\n}`;
    } else {
      innerBody = bodyResult.expressionBody!;
    }
  } else {
    innerBody = `{\n${bodyResult.bodyLines.join('\n')}\n}`;
  }

  // Generate function code based on form
  let code: string;
  const isAsync = form === 'AsyncFunction' || form === 'AsyncArrow';
  const asyncPrefix = isAsync ? 'async ' : '';

  // Wrappers force variable declaration form
  if (wrapper !== 'None') {
    // Build inner function
    let innerFn: string;
    if (form === 'ArrowBlock' || form === 'ArrowExpression' || form === 'AsyncArrow') {
      innerFn = `${asyncPrefix}(${params}) => ${innerBody}`;
    } else {
      innerFn = `${asyncPrefix}function(${params}) ${innerBody.startsWith('{') ? innerBody : `{ return ${innerBody}; }`}`;
    }

    let wrapped: string;
    switch (wrapper) {
      case 'Memo': wrapped = `memo(${innerFn})`; break;
      case 'ForwardRef': wrapped = `forwardRef(${innerFn})`; break;
      case 'MemoForwardRef': wrapped = `memo(forwardRef(${innerFn}))`; break;
      case 'ReactMemo': wrapped = `React.memo(${innerFn})`; break;
      default: wrapped = innerFn;
    }

    code = `const ${name} = ${wrapped};`;
  } else {
    switch (form) {
      case 'FunctionDeclaration':
        code = `function ${name}(${params}) ${innerBody.startsWith('{') ? innerBody : `{ return ${innerBody}; }`}`;
        break;
      case 'FunctionExpression':
        code = `const ${name} = function(${params}) ${innerBody.startsWith('{') ? innerBody : `{ return ${innerBody}; }`};`;
        break;
      case 'NamedFunctionExpression':
        code = `const ${name} = function ${name}(${params}) ${innerBody.startsWith('{') ? innerBody : `{ return ${innerBody}; }`};`;
        break;
      case 'ArrowBlock':
        code = `const ${name} = (${params}) => ${innerBody.startsWith('{') ? innerBody : `{ return ${innerBody}; }`};`;
        break;
      case 'ArrowExpression':
        code = `const ${name} = (${params}) => ${innerBody};`;
        break;
      case 'AsyncFunction':
        code = `async function ${name}(${params}) ${innerBody.startsWith('{') ? innerBody : `{ return ${innerBody}; }`}`;
        break;
      case 'AsyncArrow':
        code = `const ${name} = async (${params}) => ${innerBody.startsWith('{') ? innerBody : `{ return ${innerBody}; }`};`;
        break;
    }
  }

  // Export
  let isExported = false;
  let isDefaultExport = false;
  switch (exportForm) {
    case 'Named':
      code = `export ${code}`;
      isExported = true;
      break;
    case 'Default':
      if (form === 'FunctionDeclaration' || form === 'AsyncFunction') {
        code = `export default ${code}`;
      } else {
        code = `export ${code}`;
      }
      isExported = true;
      isDefaultExport = exportForm === 'Default';
      break;
    case 'DefaultAnonymous':
      // Anonymous default — parser won't extract (no name), skip assertion
      // We still generate it but mark name as null
      return {
        code: `export default function() ${innerBody.startsWith('{') ? innerBody : `{ return ${innerBody}; }`}`,
        name: null,
        expectComponent: false,
        expectFunction: false,
        expectedComponentType: null,
        expectedFunctionType: null,
        expectedHooks: [],
        expectedRenders: [],
        expectedCalls: [],
        expectedParamCount: 0,
        expectedPropsInterface: null,
        expectedProps: [],
        expectedPropsRequired: new Map(),
        isExported: true,
        isDefaultExport: true,
        form,
        wrapper,
        bodyContent,
      };
    case 'None':
      break;
  }

  // Determine expected component type
  let expectedComponentType: string | null = null;
  if (willBeComponent) {
    if (wrapper === 'Memo' || wrapper === 'ReactMemo') {
      expectedComponentType = 'memo';
    } else if (wrapper === 'ForwardRef') {
      expectedComponentType = 'forwardRef';
    } else if (wrapper === 'MemoForwardRef') {
      expectedComponentType = 'forwardRef'; // forwardRef takes precedence
    } else if (form === 'ArrowBlock' || form === 'ArrowExpression' || form === 'AsyncArrow') {
      expectedComponentType = 'arrow';
    } else {
      expectedComponentType = 'functional';
    }
  }

  // Determine expected function type
  let expectedFunctionType: string | null = null;
  if (!willBeComponent) {
    if (namePattern === 'useHook') {
      expectedFunctionType = 'hook';
    } else if (namePattern === 'handleHandler') {
      expectedFunctionType = 'handler';
    } else if (isAsync) {
      expectedFunctionType = 'async';
    } else if (form === 'ArrowBlock' || form === 'ArrowExpression') {
      expectedFunctionType = 'arrow';
    } else {
      expectedFunctionType = 'utility';
    }
  }

  // Expected hooks: components get hooks in astData.hooks (stripped to bare name),
  // functions get them in astData.calls (as full call expression)
  const expectedHooks = willBeComponent ? bodyResult.hooks : [];
  let fnHookCalls: string[];
  if (!willBeComponent) {
    // For functions, extractCallsFromNode captures the full expression
    if (hookStyle === 'BareHooks') {
      fnHookCalls = ['useState', 'useRef'];
    } else if (hookStyle === 'ReactPrefixedHooks') {
      fnHookCalls = ['React.useState', 'React.useMemo'];
    } else {
      fnHookCalls = [];
    }
  } else {
    fnHookCalls = [];
  }
  const expectedCalls = willBeComponent ? bodyResult.calls : [...fnHookCalls, ...bodyResult.calls];

  return {
    code,
    name,
    expectComponent: willBeComponent,
    expectFunction: !willBeComponent,
    expectedComponentType,
    expectedFunctionType,
    expectedHooks,
    expectedRenders: bodyResult.renders,
    expectedCalls,
    expectedParamCount: effectiveParamCount,
    expectedPropsInterface: willBeComponent ? paramResult.propsInterface : null,
    expectedProps: willBeComponent ? paramResult.propNames : [],
    expectedPropsRequired: willBeComponent ? paramResult.propsRequired : new Map(),
    isExported,
    isDefaultExport,
    form,
    wrapper,
    bodyContent,
  };
}

// ─── Assertion Helpers ────────────────────────────────────────────────

function assertComponent(gen: GeneratedCode, fileIdx: number) {
  if (!gen.name || !gen.expectComponent) return;

  const result = parseFile(`fuzz_${fileIdx}.tsx`, gen.code);
  const comp = result.components.find(c => c.name === gen.name);
  const ctx = `[iter ${fileIdx}] ${gen.name} (form=${gen.form}, wrapper=${gen.wrapper}, body=${gen.bodyContent})`;

  expect(comp, `${ctx}: should be in components`).toBeDefined();
  expect(result.functions.find(f => f.name === gen.name), `${ctx}: should NOT be in functions`).toBeUndefined();

  if (gen.expectedComponentType) {
    expect(comp!.componentType, `${ctx}: componentType`).toBe(gen.expectedComponentType);
  }

  for (const hookName of gen.expectedHooks) {
    expect(
      comp!.astData.hooks?.some(h => h.name === hookName),
      `${ctx}: hook ${hookName} should be in astData.hooks`,
    ).toBe(true);
  }

  for (const renderName of gen.expectedRenders) {
    expect(
      comp!.astData.renders?.includes(renderName),
      `${ctx}: render ${renderName} should be in astData.renders`,
    ).toBe(true);
  }

  // Props assertions
  {
    if (gen.expectedPropsInterface) {
      expect(comp!.propsInterface, `${ctx}: propsInterface`).toBe(gen.expectedPropsInterface);
    }
    if (gen.expectedProps.length > 0) {
      const propNames = comp!.astData.props?.map(p => p.name) ?? [];
      for (const propName of gen.expectedProps) {
        expect(propNames, `${ctx}: prop ${propName}`).toContain(propName);
      }
    }
    // Check required flags
    for (const [propName, required] of gen.expectedPropsRequired) {
      const prop = comp!.astData.props?.find(p => p.name === propName);
      if (prop) {
        expect(prop.required, `${ctx}: prop ${propName} required=${required}`).toBe(required);
      }
    }
  }
}

function assertFunction(gen: GeneratedCode, fileIdx: number) {
  if (!gen.name || !gen.expectFunction) return;

  const ext = gen.bodyContent === 'NoJsx' ? 'ts' : 'tsx';
  const result = parseFile(`fuzz_${fileIdx}.${ext}`, gen.code);
  const fn = result.functions.find(f => f.name === gen.name);
  const ctx = `[iter ${fileIdx}] ${gen.name} (form=${gen.form})`;

  expect(fn, `${ctx}: should be in functions`).toBeDefined();
  expect(result.components.find(c => c.name === gen.name), `${ctx}: should NOT be in components`).toBeUndefined();

  if (gen.expectedFunctionType) {
    expect(fn!.functionType, `${ctx}: functionType`).toBe(gen.expectedFunctionType);
  }

  expect(fn!.parameters.length, `${ctx}: paramCount`).toBe(gen.expectedParamCount);

  for (const callName of gen.expectedCalls) {
    expect(
      fn!.astData.calls?.includes(callName),
      `${ctx}: call ${callName} should be in astData.calls (got: ${JSON.stringify(fn!.astData.calls)})`,
    ).toBe(true);
  }
}

function assertGenerated(gen: GeneratedCode, fileIdx: number) {
  if (gen.name === null) return; // Anonymous, nothing to assert
  if (gen.expectComponent) assertComponent(gen, fileIdx);
  if (gen.expectFunction) assertFunction(gen, fileIdx);
}

// ─── Suite 1: Function Form Coverage ──────────────────────────────────

describe('parser fuzz - function form coverage', { timeout: 30000 }, () => {
  for (const form of FUNCTION_FORMS) {
    it(`correctly handles ${form} (50 iterations)`, () => {
      for (let i = 0; i < 50; i++) {
        const namePattern = pick(NAME_PATTERNS);
        const paramShape = pick(PARAM_SHAPES);
        const bodyContent = pick(BODY_CONTENTS);
        const hookStyle = pick(HOOK_CALL_STYLES);
        const callStyle = pick(INNER_CALL_STYLES);
        const wrapper: Wrapper = 'None'; // Test form directly
        const exportForm = pick(EXPORT_FORMS);

        const gen = generateFullCode(form, namePattern, paramShape, bodyContent, hookStyle, callStyle, wrapper, exportForm);
        assertGenerated(gen, i);
      }
    });
  }
});

// ─── Suite 2: Parameter Shape Coverage ────────────────────────────────

describe('parser fuzz - parameter shape coverage', { timeout: 30000 }, () => {
  for (const paramShape of PARAM_SHAPES) {
    it(`correctly handles ${paramShape} (50 iterations)`, () => {
      for (let i = 0; i < 50; i++) {
        const form = pick(FUNCTION_FORMS);
        const namePattern = pick(NAME_PATTERNS);
        const bodyContent = pick(BODY_CONTENTS);
        const hookStyle = pick(HOOK_CALL_STYLES);
        const callStyle = pick(INNER_CALL_STYLES);
        const wrapper: Wrapper = 'None';
        const exportForm = pick(EXPORT_FORMS);

        const gen = generateFullCode(form, namePattern, paramShape, bodyContent, hookStyle, callStyle, wrapper, exportForm);
        assertGenerated(gen, i);
      }
    });
  }
});

// ─── Suite 3: Body Content Extraction ─────────────────────────────────

describe('parser fuzz - body content extraction', { timeout: 30000 }, () => {
  for (const bodyContent of BODY_CONTENTS) {
    for (const hookStyle of HOOK_CALL_STYLES) {
      for (const callStyle of INNER_CALL_STYLES) {
        it(`correctly handles body=${bodyContent} hooks=${hookStyle} calls=${callStyle} (10 iterations)`, () => {
          for (let i = 0; i < 10; i++) {
            const form = pick(FUNCTION_FORMS);
            const namePattern = pick(NAME_PATTERNS);
            const paramShape = pick(PARAM_SHAPES);
            const wrapper: Wrapper = 'None';
            const exportForm = pick(EXPORT_FORMS);

            const gen = generateFullCode(form, namePattern, paramShape, bodyContent, hookStyle, callStyle, wrapper, exportForm);
            assertGenerated(gen, i);
          }
        });
      }
    }
  }
});

// ─── Suite 4: HOC Wrapper Coverage ────────────────────────────────────

describe('parser fuzz - HOC wrapper coverage', { timeout: 30000 }, () => {
  for (const wrapper of WRAPPERS) {
    it(`correctly handles wrapper=${wrapper} (50 iterations)`, () => {
      for (let i = 0; i < 50; i++) {
        // Wrappers only make sense for PascalCase + JSX
        const form = pick(FUNCTION_FORMS);
        const namePattern: NamePattern = 'PascalCase';
        const paramShape = pick(PARAM_SHAPES);
        const bodyContent: BodyContent = pick(['JsxReturn', 'JsxConditional', 'JsxMapped']);
        const hookStyle = pick(HOOK_CALL_STYLES);
        const callStyle = pick(INNER_CALL_STYLES);
        const exportForm = pick(EXPORT_FORMS);

        const gen = generateFullCode(form, namePattern, paramShape, bodyContent, hookStyle, callStyle, wrapper, exportForm);
        assertGenerated(gen, i);
      }
    });
  }
});

// ─── Suite 5: Class Components ────────────────────────────────────────

describe('parser fuzz - class components', { timeout: 30000 }, () => {
  const HERITAGE = ['Component', 'PureComponent', 'React.Component', 'React.PureComponent'] as const;

  it('extracts randomized class components (100 iterations)', () => {
    for (let i = 0; i < 100; i++) {
      const name = pick(PASCAL_NAMES) + uniqueSuffix();
      const heritage = pick(HERITAGE);
      const renderCount = randInt(0, 3);
      const renders = Array.from({ length: renderCount }, () => pick(CHILD_COMPONENTS) + uniqueSuffix());
      const uniqueRenders = [...new Set(renders)];
      const jsxChildren = uniqueRenders.map(r => `<${r} />`).join('\n        ');

      const code = `
class ${name} extends ${heritage} {
  render() {
    return (
      <div>
        ${jsxChildren || 'Hello'}
      </div>
    );
  }
}`;
      const result = parseFile(`fuzz_class_${i}.tsx`, code);
      const comp = result.components.find(c => c.name === name);
      expect(comp, `Class ${name} should be found (iter ${i})`).toBeDefined();
      expect(comp!.componentType).toBe('class');

      for (const renderName of uniqueRenders) {
        expect(
          comp!.astData.renders?.includes(renderName),
          `Render ${renderName} in class ${name} (iter ${i})`,
        ).toBe(true);
      }
    }
  });
});

// ─── Suite 6: Structural Scenarios ────────────────────────────────────

describe('parser fuzz - structural scenarios', { timeout: 30000 }, () => {
  it('nested functions inside functions are skipped (50 iterations)', () => {
    for (let i = 0; i < 50; i++) {
      const outerName = 'outer' + uniqueSuffix();
      const innerName = 'inner' + uniqueSuffix();
      const code = `
function ${outerName}() {
  function ${innerName}() {
    return 1;
  }
  return ${innerName}();
}`;
      const result = parseFile(`fuzz_nested_${i}.ts`, code);
      const fnNames = result.functions.map(f => f.name);
      expect(fnNames).toContain(outerName);
      expect(fnNames, `inner ${innerName} should be skipped`).not.toContain(innerName);
    }
  });

  it('functions inside class methods are skipped (50 iterations)', () => {
    for (let i = 0; i < 50; i++) {
      const className = pick(PASCAL_NAMES) + uniqueSuffix();
      const helperName = 'helper' + uniqueSuffix();
      const code = `
class ${className} extends Component {
  render() {
    function ${helperName}() { return 1; }
    return <div>{${helperName}()}</div>;
  }
}`;
      const result = parseFile(`fuzz_classmethod_${i}.tsx`, code);
      expect(result.functions.find(f => f.name === helperName), `${helperName} should be skipped`).toBeUndefined();
    }
  });

  it('multiple components + functions in one file (50 iterations)', () => {
    for (let i = 0; i < 50; i++) {
      const compName = pick(PASCAL_NAMES) + uniqueSuffix();
      const fnName = pick(CAMEL_NAMES) + uniqueSuffix();
      const child = pick(CHILD_COMPONENTS) + uniqueSuffix();

      const code = `
function ${compName}() {
  return <div><${child} /></div>;
}

function ${fnName}() {
  return 42;
}`;
      const result = parseFile(`fuzz_multi_${i}.tsx`, code);

      expect(result.components.find(c => c.name === compName), `comp ${compName}`).toBeDefined();
      expect(result.functions.find(f => f.name === fnName), `fn ${fnName}`).toBeDefined();

      // No cross-contamination
      expect(result.functions.find(f => f.name === compName)).toBeUndefined();
      expect(result.components.find(c => c.name === fnName)).toBeUndefined();
    }
  });
});

// ─── Suite 7: Export Form Coverage ────────────────────────────────────

describe('parser fuzz - export form coverage', { timeout: 30000 }, () => {
  it('named export is detected', () => {
    for (let i = 0; i < 50; i++) {
      const name = pick(CAMEL_NAMES) + uniqueSuffix();
      const code = `export function ${name}() { return 1; }`;
      const result = parseFile(`fuzz_export_named_${i}.ts`, code);
      const fn = result.functions.find(f => f.name === name);
      expect(fn, `${name} should exist`).toBeDefined();
      expect(fn!.isExported, `${name} should be exported`).toBe(true);
    }
  });

  it('default export function declaration is detected', () => {
    for (let i = 0; i < 50; i++) {
      const name = pick(PASCAL_NAMES) + uniqueSuffix();
      const child = pick(CHILD_COMPONENTS) + uniqueSuffix();
      const code = `export default function ${name}() { return <div><${child} /></div>; }`;
      const result = parseFile(`fuzz_export_default_${i}.tsx`, code);
      const comp = result.components.find(c => c.name === name);
      expect(comp, `${name} should exist`).toBeDefined();
      expect(comp!.isDefaultExport, `${name} should be default export`).toBe(true);
    }
  });

  it('non-exported functions are detected as not exported', () => {
    for (let i = 0; i < 50; i++) {
      const name = pick(CAMEL_NAMES) + uniqueSuffix();
      const code = `function ${name}() { return 1; }`;
      const result = parseFile(`fuzz_export_none_${i}.ts`, code);
      const fn = result.functions.find(f => f.name === name);
      expect(fn, `${name} should exist`).toBeDefined();
      expect(fn!.isExported, `${name} should NOT be exported`).toBe(false);
    }
  });
});

// ─── Suite: Mixed Components and Functions ────────────────────────────

describe('parser fuzz - mixed components and functions', { timeout: 30000 }, () => {
  it('correctly separates components from functions (100 iterations)', () => {
    for (let i = 0; i < 100; i++) {
      const compCount = randInt(1, 3);
      const fnCount = randInt(1, 3);
      const usedNames = new Set<string>();
      const pieces: string[] = [];
      const compNames: string[] = [];
      const fnNames: string[] = [];

      for (let j = 0; j < compCount; j++) {
        let name: string;
        do { name = pick(PASCAL_NAMES) + uniqueSuffix(); } while (usedNames.has(name));
        usedNames.add(name);
        compNames.push(name);
        const child = pick(CHILD_COMPONENTS) + uniqueSuffix();
        pieces.push(`function ${name}() { return <div><${child} /></div>; }`);
      }

      for (let j = 0; j < fnCount; j++) {
        let name: string;
        do { name = pick(CAMEL_NAMES) + uniqueSuffix(); } while (usedNames.has(name));
        usedNames.add(name);
        fnNames.push(name);
        pieces.push(`function ${name}() { return ${randInt(0, 100)}; }`);
      }

      const code = pieces.join('\n\n');
      const result = parseFile(`fuzz_mixed_${i}.tsx`, code);

      for (const cn of compNames) {
        expect(result.components.find(c => c.name === cn), `comp ${cn} iter ${i}`).toBeDefined();
      }
      for (const fn of fnNames) {
        expect(result.functions.find(f => f.name === fn), `fn ${fn} iter ${i}`).toBeDefined();
      }

      // No overlap
      const resultCompNames = new Set(result.components.map(c => c.name));
      for (const f of result.functions) {
        expect(resultCompNames.has(f.name)).toBe(false);
      }
    }
  });
});
