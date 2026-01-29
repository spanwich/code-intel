/**
 * TypeScript AST Parser Service
 *
 * Grammar-based extraction using single-pass walker with isFunctionLike,
 * isClassLike, etc. Shared sub-extractors operate on any Node.
 */

import { Project, SourceFile, Node, SyntaxKind, type FunctionExpression, type ArrowFunction, type FunctionDeclaration, type InterfaceDeclaration, type ExportAssignment, type ParameterDeclaration, type CallExpression } from 'ts-morph';
import { createLogger } from '../utils/logger.js';
import type {
  FileType,
  ComponentType,
  FunctionType,
  TypeKind,
  ImportType,
  ExportType,
  ComponentAstData,
  FunctionAstData,
  PropInfo,
  HookUsage,
  ParameterInfo,
  TypeProperty,
} from '../db/types.js';

const logger = createLogger('parser');

// Create a ts-morph project for parsing
const project = new Project({
  compilerOptions: {
    allowJs: true,
    jsx: 4, // JsxEmit.ReactJSX
  },
  useInMemoryFileSystem: true,
});

/**
 * Parsed file result
 */
export interface ParsedFile {
  fileType: FileType;
  isServerComponent: boolean;
  hasUseClient: boolean;
  hasUseServer: boolean;
  loc: number;
  components: ParsedComponent[];
  functions: ParsedFunction[];
  types: ParsedType[];
  imports: ParsedImport[];
  exports: ParsedExport[];
}

/**
 * Parsed component
 */
export interface ParsedComponent {
  name: string;
  componentType: ComponentType;
  isDefaultExport: boolean;
  isServerComponent: boolean;
  propsInterface: string | null;
  lineStart: number;
  lineEnd: number;
  astData: ComponentAstData;
}

/**
 * Parsed function
 */
export interface ParsedFunction {
  name: string;
  functionType: FunctionType;
  isExported: boolean;
  isAsync: boolean;
  parameters: ParameterInfo[];
  returnType: string | null;
  lineStart: number;
  lineEnd: number;
  astData: FunctionAstData;
}

/**
 * Parsed type definition
 */
export interface ParsedType {
  name: string;
  kind: TypeKind;
  definition: string;
  isExported: boolean;
  properties: TypeProperty[];
}

/**
 * Parsed import
 */
export interface ParsedImport {
  targetPath: string;
  importType: ImportType;
  importedNames: string[];
  isTypeOnly: boolean;
  lineNumber: number;
}

/**
 * Parsed export
 */
export interface ParsedExport {
  name: string;
  exportType: ExportType;
  localName: string | null;
  sourcePath: string | null;
  lineNumber: number;
}

// Hook names that indicate client-only code
const CLIENT_HOOKS = new Set([
  'useState',
  'useEffect',
  'useLayoutEffect',
  'useReducer',
  'useCallback',
  'useMemo',
  'useRef',
  'useImperativeHandle',
  'useDebugValue',
  'useDeferredValue',
  'useTransition',
  'useId',
  'useSyncExternalStore',
  'useInsertionEffect',
]);

// ─── Shared Sub-Extractors ────────────────────────────────────────────

/**
 * Extract all hook calls from a node (CallExpression matching /^use[A-Z]/)
 */
function extractHooksFromNode(node: Node): HookUsage[] {
  const hooks: HookUsage[] = [];
  node.forEachDescendant(child => {
    if (Node.isCallExpression(child)) {
      const expr = child.getExpression();
      let name: string | null = null;

      if (Node.isIdentifier(expr)) {
        name = expr.getText();
      } else if (Node.isPropertyAccessExpression(expr)) {
        // React.useState → useState
        const propName = expr.getName();
        if (/^use[A-Z]/.test(propName)) {
          name = propName;
        }
      }

      if (name && /^use[A-Z]/.test(name)) {
        hooks.push({ name, line: child.getStartLineNumber() });
      }
    }
  });
  return hooks;
}

/**
 * Extract all rendered PascalCase JSX components from a node
 */
function extractRendersFromNode(node: Node): string[] {
  const renders: string[] = [];
  node.forEachDescendant(child => {
    if (Node.isJsxOpeningElement(child) || Node.isJsxSelfClosingElement(child)) {
      const tagName = child.getTagNameNode().getText();
      if (isPascalCase(tagName) && !renders.includes(tagName)) {
        renders.push(tagName);
      }
    }
  });
  return renders;
}

/**
 * Extract all function calls from a node
 */
function extractCallsFromNode(node: Node): string[] {
  const calls: string[] = [];
  node.forEachDescendant(child => {
    if (Node.isCallExpression(child)) {
      const expr = child.getExpression();
      let name: string | null = null;

      if (Node.isIdentifier(expr)) {
        name = expr.getText();
      } else if (Node.isPropertyAccessExpression(expr)) {
        name = `${expr.getExpression().getText()}.${expr.getName()}`;
      }

      if (name && !calls.includes(name)) {
        calls.push(name);
      }
    }
  });
  return calls;
}

/**
 * Extract props from a parameter, handling all 5 shapes:
 * 1. (props: Props) — typed identifier
 * 2. ({ a, b }: Props) — destructured with type
 * 3. ({ a, b }) — destructured without type
 * 4. (props) — untyped identifier
 * 5. () — no params
 */
function extractPropsFromParam(params: ParameterDeclaration[]): { props: PropInfo[]; propsInterface: string | null } {
  if (params.length === 0) {
    return { props: [], propsInterface: null };
  }

  const firstParam = params[0]!;
  const nameNode = firstParam.getNameNode();
  const typeNode = firstParam.getTypeNode();
  const props: PropInfo[] = [];
  let propsInterface: string | null = null;

  // Extract propsInterface from type annotation
  if (typeNode) {
    const typeText = typeNode.getText();
    if (/^[A-Z][a-zA-Z0-9]*Props?$/.test(typeText)) {
      propsInterface = typeText;
    }
  }

  // Extract individual props from destructuring
  if (Node.isObjectBindingPattern(nameNode)) {
    nameNode.getElements().forEach(element => {
      const propName = element.getName();
      const propType = element.getChildrenOfKind(SyntaxKind.TypeReference)[0]?.getText() ?? 'unknown';
      const hasDefault = element.getInitializer() !== undefined;
      props.push({
        name: propName,
        type: propType,
        required: !hasDefault && !element.getDotDotDotToken(),
      });
    });
  }

  return { props, propsInterface };
}

// ─── HOC Unwrapper ────────────────────────────────────────────────────

interface UnwrapResult {
  innerNode: Node;
  wrapperType: ComponentType;
}

/**
 * Recursively unwrap memo/forwardRef up to depth 3
 */
function unwrapHOC(callExpr: CallExpression, depth: number = 0): UnwrapResult | null {
  if (depth > 3) return null;

  const expr = callExpr.getExpression();
  const exprText = expr.getText();
  const isMemo = exprText === 'memo' || exprText === 'React.memo';
  const isForwardRef = exprText === 'forwardRef' || exprText === 'React.forwardRef';

  if (!isMemo && !isForwardRef) return null;

  const args = callExpr.getArguments();
  if (args.length === 0) return null;

  const firstArg = args[0]!;

  // If inner arg is another call expression, try unwrapping further
  if (Node.isCallExpression(firstArg)) {
    const inner = unwrapHOC(firstArg, depth + 1);
    if (inner) {
      // Outermost wrapper determines type, but memo(forwardRef(...)) → forwardRef
      if (isMemo && inner.wrapperType === 'forwardRef') {
        return inner; // forwardRef takes precedence
      }
      return { innerNode: inner.innerNode, wrapperType: isMemo ? 'memo' : 'forwardRef' };
    }
  }

  // Inner is a function
  if (Node.isArrowFunction(firstArg) || Node.isFunctionExpression(firstArg) || Node.isFunctionDeclaration(firstArg)) {
    return { innerNode: firstArg, wrapperType: isForwardRef ? 'forwardRef' : 'memo' };
  }

  return null;
}

// ─── Node Type Helpers ────────────────────────────────────────────────

type FunctionLikeNode = FunctionDeclaration | FunctionExpression | ArrowFunction;

function isFunctionLike(node: Node): node is FunctionLikeNode {
  return Node.isFunctionDeclaration(node) || Node.isFunctionExpression(node) || Node.isArrowFunction(node);
}

function hasJsxDescendant(node: Node): boolean {
  let found = false;
  node.forEachDescendant(child => {
    if (found) return;
    if (Node.isJsxElement(child) || Node.isJsxSelfClosingElement(child) || Node.isJsxFragment(child)) {
      found = true;
    }
  });
  return found;
}

function getFunctionName(node: FunctionLikeNode): string | null {
  if (Node.isFunctionDeclaration(node) || Node.isFunctionExpression(node)) {
    return node.getName() ?? null;
  }
  // Arrow functions get name from variable declaration parent
  return null;
}

function getComponentType(node: FunctionLikeNode): ComponentType {
  if (Node.isArrowFunction(node)) return 'arrow';
  return 'functional';
}

function isAsync(node: FunctionLikeNode): boolean {
  return node.isAsync();
}

function getReturnTypeText(node: FunctionLikeNode): string | null {
  return node.getReturnTypeNode()?.getText() ?? null;
}

// ─── Name Helpers ─────────────────────────────────────────────────────

function isPascalCase(name: string): boolean {
  return /^[A-Z][a-zA-Z0-9]*$/.test(name);
}

// ─── Export Helpers ───────────────────────────────────────────────────

function getExportedNames(sourceFile: SourceFile): Set<string> {
  const names = new Set<string>();
  sourceFile.getExportDeclarations().forEach(exp => {
    exp.getNamedExports().forEach(named => {
      names.add(named.getName());
    });
  });
  sourceFile.getExportedDeclarations().forEach((_decls, name) => {
    names.add(name);
  });
  return names;
}

function getDefaultExportName(sourceFile: SourceFile): string | null {
  const defaultExport = sourceFile.getDefaultExportSymbol();
  if (defaultExport) {
    return defaultExport.getName();
  }
  const exportAssignments = sourceFile.getStatements().filter(
    s => Node.isExportAssignment(s)
  ) as ExportAssignment[];
  for (const exp of exportAssignments) {
    const expr = exp.getExpression();
    if (Node.isIdentifier(expr)) {
      return expr.getText();
    }
  }
  return null;
}

// ─── Parse File ───────────────────────────────────────────────────────

/**
 * Parse a TypeScript/TSX file
 */
export function parseFile(filePath: string, content: string): ParsedFile {
  logger.debug({ filePath }, 'Parsing file');

  const sourceFile = project.createSourceFile(filePath, content, { overwrite: true });

  try {
    const hasUseClient = content.includes("'use client'") || content.includes('"use client"');
    const hasUseServer = content.includes("'use server'") || content.includes('"use server"');
    const fileType = detectFileType(filePath, content);
    const components = parseComponents(sourceFile, hasUseClient, hasUseServer);
    const functions = parseFunctions(sourceFile, components);
    const types = parseTypes(sourceFile);
    const imports = parseImports(sourceFile);
    const exports = parseExports(sourceFile);

    const isServerComponent = !hasUseClient && (
      fileType === 'page' ||
      fileType === 'layout' ||
      filePath.includes('/app/')
    );

    const loc = content.split('\n').length;

    return {
      fileType,
      isServerComponent,
      hasUseClient,
      hasUseServer,
      loc,
      components,
      functions,
      types,
      imports,
      exports,
    };
  } finally {
    project.removeSourceFile(sourceFile);
  }
}

// ─── File Type Detection ──────────────────────────────────────────────

function detectFileType(filePath: string, content: string): FileType {
  const lowerPath = filePath.toLowerCase();

  if (/\/app\/.*\/page\.(tsx?|jsx?)$/.test(lowerPath)) return 'page';
  if (/\/app\/.*\/layout\.(tsx?|jsx?)$/.test(lowerPath)) return 'layout';
  if (/\/app\/.*\/route\.(tsx?|jsx?)$/.test(lowerPath)) return 'route';
  if (/\/app\/.*\/loading\.(tsx?|jsx?)$/.test(lowerPath)) return 'page';
  if (/\/app\/.*\/error\.(tsx?|jsx?)$/.test(lowerPath)) return 'page';
  if (/\/app\/.*\/not-found\.(tsx?|jsx?)$/.test(lowerPath)) return 'page';

  if (/\/pages\/.*\.(tsx?|jsx?)$/.test(lowerPath)) return 'page';
  if (/\/api\//.test(lowerPath)) return 'api';
  if (/\/hooks?\//.test(lowerPath) || /use[A-Z]/.test(filePath)) return 'hook';
  if (/\.d\.ts$/.test(lowerPath) || /\/types?\//.test(lowerPath)) return 'type';
  if (/\.(config|rc)\.(tsx?|jsx?|mjs|cjs)$/.test(lowerPath)) return 'config';
  if (/\/(utils?|lib|helpers?)\//.test(lowerPath)) return 'util';

  if (content.includes('export default function') || content.includes('export function')) {
    if (content.includes('return') && (content.includes('<') || content.includes('jsx'))) {
      return 'component';
    }
  }

  if (/\.(tsx|jsx)$/.test(lowerPath)) return 'component';

  return 'util';
}

// ─── Component Parsing (Grammar-Based) ────────────────────────────────

function parseComponents(
  sourceFile: SourceFile,
  hasUseClient: boolean,
  hasUseServer: boolean
): ParsedComponent[] {
  const components: ParsedComponent[] = [];
  const defaultExportName = getDefaultExportName(sourceFile);
  const isServerComponent = !hasUseClient && hasUseServer;
  // Track names we've already added to avoid duplicates
  const componentNames = new Set<string>();

  // Single-pass walk: find all function-like nodes and class declarations
  sourceFile.forEachDescendant(node => {
    // ── Function-like nodes (FunctionDeclaration, FunctionExpression, ArrowFunction) ──
    if (isFunctionLike(node)) {
      let name = getFunctionName(node);
      let lineStart = node.getStartLineNumber();
      let lineEnd = node.getEndLineNumber();

      // Arrow/FunctionExpression: get name from parent VariableDeclaration
      if (!name) {
        const parent = node.getParent();
        if (parent && Node.isVariableDeclaration(parent)) {
          name = parent.getName();
          lineStart = parent.getStartLineNumber();
          lineEnd = parent.getEndLineNumber();
        }
      }

      if (!name || !isPascalCase(name) || !hasJsxDescendant(node)) return;
      if (componentNames.has(name)) return;

      // Skip if this is inside an HOC call (will be handled via variable decl)
      const parent = node.getParent();
      if (parent && Node.isCallExpression(parent)) {
        const callExpr = parent.getExpression();
        const callText = callExpr.getText();
        if (callText.includes('memo') || callText.includes('forwardRef')) {
          return; // Will be handled below
        }
      }

      componentNames.add(name);
      const params = node.getParameters();
      const { props, propsInterface } = extractPropsFromParam(params);

      components.push({
        name,
        componentType: getComponentType(node),
        isDefaultExport: name === defaultExportName || (Node.isFunctionDeclaration(node) && node.isDefaultExport()),
        isServerComponent,
        propsInterface,
        lineStart,
        lineEnd,
        astData: {
          props,
          hooks: extractHooksFromNode(node),
          renders: extractRendersFromNode(node),
        },
      });
    }

    // ── Class components ──
    if (Node.isClassDeclaration(node)) {
      const name = node.getName();
      if (!name) return;
      if (componentNames.has(name)) return;

      const extendsExpr = node.getExtends();
      if (!extendsExpr) return;
      const extendsText = extendsExpr.getText();
      if (!extendsText.includes('Component') && !extendsText.includes('PureComponent')) return;

      componentNames.add(name);

      // Extract renders from the render() method
      const renderMethod = node.getMethod('render');
      const renders = renderMethod ? extractRendersFromNode(renderMethod) : [];

      components.push({
        name,
        componentType: 'class',
        isDefaultExport: name === defaultExportName || node.isDefaultExport(),
        isServerComponent,
        propsInterface: extendsExpr.getTypeArguments()[0]?.getText() ?? null,
        lineStart: node.getStartLineNumber(),
        lineEnd: node.getEndLineNumber(),
        astData: {
          props: [],
          hooks: (node.getMethods() ?? [])
            .map(m => m.getName())
            .filter(n => ['componentDidMount', 'componentDidUpdate', 'componentWillUnmount', 'shouldComponentUpdate', 'getSnapshotBeforeUpdate', 'componentDidCatch'].includes(n))
            .map(n => ({ name: n, args: [] })),
          renders,
        },
      });
    }
  });

  // ── Variable declarations with HOC wrappers ──
  sourceFile.getVariableDeclarations().forEach(decl => {
    const name = decl.getName();
    if (!isPascalCase(name) || componentNames.has(name)) return;

    const initializer = decl.getInitializer();
    if (!initializer || !Node.isCallExpression(initializer)) return;

    const unwrapped = unwrapHOC(initializer);
    if (!unwrapped) return;

    componentNames.add(name);
    const innerNode = unwrapped.innerNode;
    const params = isFunctionLike(innerNode) ? innerNode.getParameters() : [];
    const { props, propsInterface } = extractPropsFromParam(params);

    components.push({
      name,
      componentType: unwrapped.wrapperType,
      isDefaultExport: name === defaultExportName,
      isServerComponent,
      propsInterface,
      lineStart: decl.getStartLineNumber(),
      lineEnd: decl.getEndLineNumber(),
      astData: {
        props,
        hooks: extractHooksFromNode(innerNode),
        renders: extractRendersFromNode(innerNode),
      },
    });
  });

  return components;
}

// ─── Function Parsing (Grammar-Based) ─────────────────────────────────

function parseFunctions(
  sourceFile: SourceFile,
  components: ParsedComponent[]
): ParsedFunction[] {
  const functions: ParsedFunction[] = [];
  const componentNameSet = new Set(components.map(c => c.name));
  const exportedNames = getExportedNames(sourceFile);
  const functionNames = new Set<string>();

  sourceFile.forEachDescendant(node => {
    if (!isFunctionLike(node)) return;

    // Skip class members
    const parent = node.getParent();
    if (parent && (Node.isMethodDeclaration(parent) || Node.isPropertyDeclaration(parent) || Node.isConstructorDeclaration(parent))) return;
    // Skip if inside a class
    let ancestor: Node | undefined = node.getParent();
    while (ancestor) {
      if (Node.isClassDeclaration(ancestor)) return;
      ancestor = ancestor.getParent();
    }

    let name = getFunctionName(node);
    let lineStart = node.getStartLineNumber();
    let lineEnd = node.getEndLineNumber();
    let isExported = false;

    if (Node.isFunctionDeclaration(node)) {
      isExported = node.isExported() || (name !== null && exportedNames.has(name));
    }

    // Arrow/FunctionExpression: get name from parent VariableDeclaration
    if (!name && parent && Node.isVariableDeclaration(parent)) {
      name = parent.getName();
      lineStart = parent.getStartLineNumber();
      lineEnd = parent.getEndLineNumber();
      const stmt = parent.getVariableStatement();
      isExported = stmt?.isExported() ?? exportedNames.has(name);
    }

    if (!name) return;
    if (componentNameSet.has(name)) return;
    if (functionNames.has(name)) return;

    // Skip inner function-like nodes inside HOC wrappers that are components
    if (parent && Node.isCallExpression(parent)) {
      const callText = parent.getExpression().getText();
      if (callText.includes('memo') || callText.includes('forwardRef')) return;
    }

    // Skip nested functions (only process top-level)
    let isNested = false;
    let anc: Node | undefined = node.getParent();
    while (anc) {
      if (isFunctionLike(anc)) {
        isNested = true;
        break;
      }
      anc = anc.getParent();
    }
    if (isNested) return;

    functionNames.add(name);
    const params = node.getParameters();
    const calls = extractCallsFromNode(node);
    const returnsJsx = hasJsxDescendant(node);

    if (!isExported) {
      isExported = exportedNames.has(name);
    }

    functions.push({
      name,
      functionType: classifyFunction(name, node),
      isExported,
      isAsync: isAsync(node),
      parameters: params.map(p => extractParamInfo(p)),
      returnType: getReturnTypeText(node),
      lineStart,
      lineEnd,
      astData: { calls, returns_jsx: returnsJsx },
    });
  });

  return functions;
}

function classifyFunction(name: string, node: FunctionLikeNode): FunctionType {
  if (/^use[A-Z]/.test(name)) return 'hook';

  const text = node.getText();
  if (text.includes("'use server'") || text.includes('"use server"')) return 'serverAction';

  if (/^(handle|on)[A-Z]/.test(name)) return 'handler';

  if (node.isAsync()) return 'async';

  if (Node.isFunctionDeclaration(node) && node.isGenerator()) return 'generator';

  if (Node.isArrowFunction(node)) return 'arrow';

  return 'utility';
}

function extractParamInfo(param: ParameterDeclaration): ParameterInfo {
  const result: ParameterInfo = {
    name: param.getName(),
    type: param.getTypeNode()?.getText() ?? 'any',
    optional: param.isOptional(),
  };
  const defaultVal = param.getInitializer()?.getText();
  if (defaultVal) {
    result.defaultValue = defaultVal;
  }
  return result;
}

// ─── Type Parsing (unchanged) ─────────────────────────────────────────

function parseTypes(sourceFile: SourceFile): ParsedType[] {
  const types: ParsedType[] = [];
  const exportedNames = getExportedNames(sourceFile);

  sourceFile.getInterfaces().forEach(iface => {
    const name = iface.getName();
    types.push({
      name,
      kind: 'interface',
      definition: iface.getText(),
      isExported: iface.isExported() || exportedNames.has(name),
      properties: extractInterfaceProperties(iface),
    });
  });

  sourceFile.getTypeAliases().forEach(alias => {
    const name = alias.getName();
    types.push({
      name,
      kind: 'type',
      definition: alias.getText(),
      isExported: alias.isExported() || exportedNames.has(name),
      properties: [],
    });
  });

  sourceFile.getEnums().forEach(enumDecl => {
    const name = enumDecl.getName();
    types.push({
      name,
      kind: 'enum',
      definition: enumDecl.getText(),
      isExported: enumDecl.isExported() || exportedNames.has(name),
      properties: enumDecl.getMembers().map(m => ({
        name: m.getName(),
        type: 'string',
        optional: false,
      })),
    });
  });

  return types;
}

function extractInterfaceProperties(iface: InterfaceDeclaration): TypeProperty[] {
  return iface.getProperties().map(prop => ({
    name: prop.getName(),
    type: prop.getTypeNode()?.getText() ?? 'any',
    optional: prop.hasQuestionToken(),
  }));
}

// ─── Import Parsing (unchanged) ───────────────────────────────────────

function parseImports(sourceFile: SourceFile): ParsedImport[] {
  const imports: ParsedImport[] = [];

  sourceFile.getImportDeclarations().forEach(imp => {
    const moduleSpecifier = imp.getModuleSpecifierValue();
    const isTypeOnly = imp.isTypeOnly();
    const lineNumber = imp.getStartLineNumber();

    const defaultImport = imp.getDefaultImport();
    if (defaultImport) {
      imports.push({
        targetPath: moduleSpecifier,
        importType: 'default',
        importedNames: [defaultImport.getText()],
        isTypeOnly,
        lineNumber,
      });
    }

    const namedImports = imp.getNamedImports();
    if (namedImports.length > 0) {
      imports.push({
        targetPath: moduleSpecifier,
        importType: 'named',
        importedNames: namedImports.map(n => n.getName()),
        isTypeOnly,
        lineNumber,
      });
    }

    const namespaceImport = imp.getNamespaceImport();
    if (namespaceImport) {
      imports.push({
        targetPath: moduleSpecifier,
        importType: 'namespace',
        importedNames: [namespaceImport.getText()],
        isTypeOnly,
        lineNumber,
      });
    }

    if (!defaultImport && namedImports.length === 0 && !namespaceImport) {
      imports.push({
        targetPath: moduleSpecifier,
        importType: 'side-effect',
        importedNames: [],
        isTypeOnly: false,
        lineNumber,
      });
    }
  });

  sourceFile.forEachDescendant(node => {
    if (Node.isCallExpression(node)) {
      const expr = node.getExpression();
      if (expr.getText() === 'import') {
        const args = node.getArguments();
        if (args.length > 0) {
          const firstArg = args[0]!;
          if (Node.isStringLiteral(firstArg)) {
            imports.push({
              targetPath: firstArg.getLiteralValue(),
              importType: 'dynamic',
              importedNames: [],
              isTypeOnly: false,
              lineNumber: node.getStartLineNumber(),
            });
          }
        }
      }
    }
  });

  return imports;
}

// ─── Export Parsing (unchanged) ───────────────────────────────────────

function parseExports(sourceFile: SourceFile): ParsedExport[] {
  const exports: ParsedExport[] = [];

  sourceFile.getExportDeclarations().forEach(exp => {
    const moduleSpecifier = exp.getModuleSpecifierValue();
    exp.getNamedExports().forEach(named => {
      exports.push({
        name: named.getName(),
        exportType: moduleSpecifier ? 're-export' : 'named',
        localName: named.getAliasNode()?.getText() ?? null,
        sourcePath: moduleSpecifier ?? null,
        lineNumber: exp.getStartLineNumber(),
      });
    });
  });

  const defaultExportSymbol = sourceFile.getDefaultExportSymbol();
  if (defaultExportSymbol) {
    const declarations = defaultExportSymbol.getDeclarations();
    const firstDecl = declarations[0];
    exports.push({
      name: 'default',
      exportType: 'default',
      localName: defaultExportSymbol.getName() !== 'default' ? defaultExportSymbol.getName() : null,
      sourcePath: null,
      lineNumber: firstDecl?.getStartLineNumber() ?? 1,
    });
  }

  sourceFile.getExportedDeclarations().forEach((decls, name) => {
    if (name === 'default') return;
    const firstDecl = decls[0];
    if (firstDecl) {
      exports.push({
        name,
        exportType: 'named',
        localName: null,
        sourcePath: null,
        lineNumber: firstDecl.getStartLineNumber(),
      });
    }
  });

  return exports;
}

// ─── Client-Only Detection ────────────────────────────────────────────

/**
 * Check if a file contains client-only code (hooks that require client runtime)
 */
export function hasClientOnlyCode(content: string): boolean {
  for (const hook of CLIENT_HOOKS) {
    if (content.includes(hook)) {
      return true;
    }
  }
  return false;
}
