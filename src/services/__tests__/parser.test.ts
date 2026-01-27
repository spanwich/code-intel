import { describe, it, expect } from 'vitest';
import { parseFile } from '../parser.js';

function parse(code: string, filePath = 'test.tsx') {
  return parseFile(filePath, code);
}

describe('parseFile - Components', () => {
  it('extracts FunctionDeclaration component', () => {
    const result = parse(`
      function MyComponent() {
        return <div>Hello</div>;
      }
    `);
    expect(result.components).toHaveLength(1);
    expect(result.components[0]!.name).toBe('MyComponent');
    expect(result.components[0]!.componentType).toBe('functional');
  });

  it('extracts FunctionExpression component', () => {
    const result = parse(`
      const MyComponent = function MyComponent() {
        return <div>Hello</div>;
      }
    `);
    expect(result.components).toHaveLength(1);
    expect(result.components[0]!.name).toBe('MyComponent');
    expect(result.components[0]!.componentType).toBe('functional');
  });

  it('extracts ArrowFunction component', () => {
    const result = parse(`
      const MyComponent = () => {
        return <div>Hello</div>;
      }
    `);
    expect(result.components).toHaveLength(1);
    expect(result.components[0]!.name).toBe('MyComponent');
    expect(result.components[0]!.componentType).toBe('arrow');
  });

  it('extracts memo() wrapped component', () => {
    const result = parse(`
      const MyComponent = memo(() => {
        return <div>Hello</div>;
      });
    `);
    expect(result.components).toHaveLength(1);
    expect(result.components[0]!.name).toBe('MyComponent');
    expect(result.components[0]!.componentType).toBe('memo');
  });

  it('extracts forwardRef() wrapped component', () => {
    const result = parse(`
      const MyComponent = forwardRef((props, ref) => {
        return <div ref={ref}>Hello</div>;
      });
    `);
    expect(result.components).toHaveLength(1);
    expect(result.components[0]!.name).toBe('MyComponent');
    expect(result.components[0]!.componentType).toBe('forwardRef');
  });

  it('extracts memo(forwardRef()) wrapped component', () => {
    const result = parse(`
      const MyComponent = memo(forwardRef((props, ref) => {
        return <div ref={ref}>Hello</div>;
      }));
    `);
    expect(result.components).toHaveLength(1);
    expect(result.components[0]!.name).toBe('MyComponent');
    expect(result.components[0]!.componentType).toBe('forwardRef');
  });

  it('extracts class component', () => {
    const result = parse(`
      class MyComponent extends Component {
        render() {
          return <div><ChildComp /></div>;
        }
      }
    `);
    expect(result.components).toHaveLength(1);
    expect(result.components[0]!.name).toBe('MyComponent');
    expect(result.components[0]!.componentType).toBe('class');
    expect(result.components[0]!.astData.renders).toContain('ChildComp');
  });

  it('extracts class component extending PureComponent', () => {
    const result = parse(`
      class MyComponent extends React.PureComponent {
        render() {
          return <div>Pure</div>;
        }
      }
    `);
    expect(result.components).toHaveLength(1);
    expect(result.components[0]!.componentType).toBe('class');
  });

  it('extracts hooks from component body', () => {
    const result = parse(`
      function MyComponent() {
        const [count, setCount] = useState(0);
        const ref = useRef(null);
        useEffect(() => {}, []);
        return <div>{count}</div>;
      }
    `);
    const hooks = result.components[0]!.astData.hooks!;
    expect(hooks.map(h => h.name)).toEqual(
      expect.arrayContaining(['useState', 'useRef', 'useEffect'])
    );
  });

  it('extracts React.useState (PropertyAccessExpression hook)', () => {
    const result = parse(`
      function MyComponent() {
        const [val, setVal] = React.useState(0);
        return <div>{val}</div>;
      }
    `);
    const hooks = result.components[0]!.astData.hooks!;
    expect(hooks.some(h => h.name === 'useState')).toBe(true);
  });

  it('extracts rendered PascalCase JSX children', () => {
    const result = parse(`
      function MyComponent() {
        return (
          <div>
            <Header />
            <Content />
            <Footer />
          </div>
        );
      }
    `);
    const renders = result.components[0]!.astData.renders!;
    expect(renders).toEqual(expect.arrayContaining(['Header', 'Content', 'Footer']));
  });

  it('extracts destructured props', () => {
    const result = parse(`
      function MyComponent({ name, age, onClick }) {
        return <div>{name}</div>;
      }
    `);
    const props = result.components[0]!.astData.props!;
    expect(props.map(p => p.name)).toEqual(expect.arrayContaining(['name', 'age', 'onClick']));
  });

  it('extracts typed props interface', () => {
    const result = parse(`
      function MyComponent(props: MyComponentProps) {
        return <div>{props.name}</div>;
      }
    `);
    expect(result.components[0]!.propsInterface).toBe('MyComponentProps');
  });

  it('extracts destructured props with type annotation', () => {
    const result = parse(`
      function MyComponent({ name, age }: MyProps) {
        return <div>{name}</div>;
      }
    `);
    expect(result.components[0]!.propsInterface).toBe('MyProps');
    expect(result.components[0]!.astData.props!.map(p => p.name)).toEqual(
      expect.arrayContaining(['name', 'age'])
    );
  });

  it('handles component with no props', () => {
    const result = parse(`
      function MyComponent() {
        return <div>Hello</div>;
      }
    `);
    expect(result.components[0]!.propsInterface).toBeNull();
    expect(result.components[0]!.astData.props).toEqual([]);
  });
});

describe('parseFile - Functions', () => {
  it('classifies use* as hook', () => {
    const result = parse(`
      function useMyHook(initial: number) {
        const [val, setVal] = useState(initial);
        return val;
      }
    `, 'test.ts');
    expect(result.functions).toHaveLength(1);
    expect(result.functions[0]!.name).toBe('useMyHook');
    expect(result.functions[0]!.functionType).toBe('hook');
  });

  it('classifies handle* as handler', () => {
    const result = parse(`
      function handleClick(e: Event) {}
    `, 'test.ts');
    expect(result.functions[0]!.functionType).toBe('handler');
  });

  it('classifies on* as handler', () => {
    const result = parse(`
      function onChange(e: Event) {}
    `, 'test.ts');
    expect(result.functions[0]!.functionType).toBe('handler');
  });

  it('classifies regular function as utility', () => {
    const result = parse(`
      function formatDate(d: Date) { return d.toISOString(); }
    `, 'test.ts');
    expect(result.functions[0]!.functionType).toBe('utility');
  });

  it('classifies arrow function as arrow', () => {
    const result = parse(`
      const formatDate = (d: Date) => d.toISOString();
    `, 'test.ts');
    expect(result.functions[0]!.functionType).toBe('arrow');
  });

  it('extracts function parameters', () => {
    const result = parse(`
      function greet(name: string, age?: number) {}
    `, 'test.ts');
    const params = result.functions[0]!.parameters;
    expect(params).toHaveLength(2);
    expect(params[0]!.name).toBe('name');
    expect(params[0]!.type).toBe('string');
    expect(params[1]!.name).toBe('age');
    expect(params[1]!.optional).toBe(true);
  });

  it('extracts calls from function body', () => {
    const result = parse(`
      function process() {
        validate();
        transform();
        console.log("done");
      }
    `, 'test.ts');
    const calls = result.functions[0]!.astData.calls!;
    expect(calls).toContain('validate');
    expect(calls).toContain('transform');
    expect(calls).toContain('console.log');
  });

  it('extracts obj.method() calls', () => {
    const result = parse(`
      function doWork() {
        api.fetch();
        db.query();
      }
    `, 'test.ts');
    const calls = result.functions[0]!.astData.calls!;
    expect(calls).toContain('api.fetch');
    expect(calls).toContain('db.query');
  });

  it('does not include PascalCase+JSX functions in functions list', () => {
    const result = parse(`
      function MyComponent() {
        return <div>Hello</div>;
      }
      function helper() {}
    `);
    expect(result.functions.map(f => f.name)).toEqual(['helper']);
    expect(result.components.map(c => c.name)).toEqual(['MyComponent']);
  });
});

describe('parseFile - Props parameter shapes', () => {
  it('shape 1: typed identifier (props: Props)', () => {
    const result = parse(`
      function Comp(props: CompProps) {
        return <div>{props.name}</div>;
      }
    `);
    expect(result.components[0]!.propsInterface).toBe('CompProps');
  });

  it('shape 2: destructured with type ({ a, b }: Props)', () => {
    const result = parse(`
      function Comp({ a, b }: CompProps) {
        return <div>{a}{b}</div>;
      }
    `);
    expect(result.components[0]!.propsInterface).toBe('CompProps');
    expect(result.components[0]!.astData.props!).toHaveLength(2);
  });

  it('shape 3: destructured without type ({ a, b })', () => {
    const result = parse(`
      function Comp({ a, b }) {
        return <div>{a}{b}</div>;
      }
    `);
    expect(result.components[0]!.propsInterface).toBeNull();
    expect(result.components[0]!.astData.props!).toHaveLength(2);
  });

  it('shape 4: untyped identifier (props)', () => {
    const result = parse(`
      function Comp(props) {
        return <div>{props.name}</div>;
      }
    `);
    expect(result.components[0]!.propsInterface).toBeNull();
    expect(result.components[0]!.astData.props).toEqual([]);
  });

  it('shape 5: no params ()', () => {
    const result = parse(`
      function Comp() {
        return <div>Hello</div>;
      }
    `);
    expect(result.components[0]!.propsInterface).toBeNull();
    expect(result.components[0]!.astData.props).toEqual([]);
  });
});

// ─── New Deterministic Tests (Spec Coverage) ──────────────────────────

describe('parseFile - Expression-body arrow component', () => {
  it('extracts arrow component with expression body', () => {
    const result = parse(`
      const Comp = () => <div>Hello</div>;
    `);
    expect(result.components).toHaveLength(1);
    expect(result.components[0]!.name).toBe('Comp');
    expect(result.components[0]!.componentType).toBe('arrow');
  });
});

describe('parseFile - Async function', () => {
  it('classifies async function as async', () => {
    const result = parse(`
      async function fetchData() { return await fetch('/api'); }
    `, 'test.ts');
    expect(result.functions[0]!.functionType).toBe('async');
    expect(result.functions[0]!.isAsync).toBe(true);
  });

  it('extracts async arrow as async type', () => {
    const result = parse(`
      const fetchData = async () => { return await fetch('/api'); };
    `, 'test.ts');
    expect(result.functions[0]!.functionType).toBe('async');
    expect(result.functions[0]!.isAsync).toBe(true);
  });
});

describe('parseFile - React.memo / React.forwardRef (prefixed)', () => {
  it('extracts React.memo wrapped component', () => {
    const result = parse(`
      const Comp = React.memo(() => {
        return <div>Hello</div>;
      });
    `);
    expect(result.components).toHaveLength(1);
    expect(result.components[0]!.name).toBe('Comp');
    expect(result.components[0]!.componentType).toBe('memo');
  });

  it('extracts React.forwardRef wrapped component', () => {
    const result = parse(`
      const Comp = React.forwardRef((props, ref) => {
        return <div ref={ref}>Hello</div>;
      });
    `);
    expect(result.components).toHaveLength(1);
    expect(result.components[0]!.name).toBe('Comp');
    expect(result.components[0]!.componentType).toBe('forwardRef');
  });
});

describe('parseFile - memo(Identifier) wraps a reference', () => {
  it('returns no component when memo wraps a reference identifier', () => {
    const result = parse(`
      const Base = () => <div>Hello</div>;
      const Wrapped = memo(Base);
    `);
    // Base should be found as component, Wrapped should not (unwrapHOC returns null for identifiers)
    expect(result.components.find(c => c.name === 'Base')).toBeDefined();
    expect(result.components.find(c => c.name === 'Wrapped')).toBeUndefined();
  });
});

describe('parseFile - Generator function', () => {
  it('classifies generator function as generator', () => {
    const result = parse(`
      function* gen() { yield 1; }
    `, 'test.ts');
    expect(result.functions).toHaveLength(1);
    expect(result.functions[0]!.functionType).toBe('generator');
  });
});

describe('parseFile - Nested function skipping', () => {
  it('skips nested functions inside other functions', () => {
    const result = parse(`
      function outer() {
        function inner() { return 1; }
        return inner();
      }
    `, 'test.ts');
    expect(result.functions.map(f => f.name)).toEqual(['outer']);
  });

  it('skips functions inside class methods', () => {
    const result = parse(`
      class MyComp extends Component {
        render() {
          function helper() { return 1; }
          return <div>{helper()}</div>;
        }
      }
    `);
    expect(result.functions.find(f => f.name === 'helper')).toBeUndefined();
    expect(result.components.find(c => c.name === 'MyComp')).toBeDefined();
  });
});

describe('parseFile - JSX fragment detection', () => {
  it('detects component returning JSX fragment', () => {
    const result = parse(`
      function Comp() {
        return <>content</>;
      }
    `);
    expect(result.components).toHaveLength(1);
    expect(result.components[0]!.name).toBe('Comp');
  });
});

describe('parseFile - Conditional JSX rendering', () => {
  it('extracts component from conditional JSX', () => {
    const result = parse(`
      function Comp() {
        return <div>{true && <Child />}</div>;
      }
    `);
    expect(result.components[0]!.astData.renders).toContain('Child');
  });

  it('extracts component from mapped JSX', () => {
    const result = parse(`
      function Comp() {
        return <div>{[1,2].map(i => <Item key={i} />)}</div>;
      }
    `);
    expect(result.components[0]!.astData.renders).toContain('Item');
  });
});

describe('parseFile - Property access calls', () => {
  it('extracts chained property access calls', () => {
    const result = parse(`
      function doWork() {
        api.v2.fetch();
      }
    `, 'test.ts');
    const calls = result.functions[0]!.astData.calls!;
    expect(calls).toContain('api.v2.fetch');
  });
});

describe('parseFile - Props with defaults', () => {
  it('marks props with defaults as not required', () => {
    const result = parse(`
      function Comp({ name, size = 'md' }) {
        return <div>{name}</div>;
      }
    `);
    const props = result.components[0]!.astData.props!;
    const nameProp = props.find(p => p.name === 'name');
    const sizeProp = props.find(p => p.name === 'size');
    expect(nameProp!.required).toBe(true);
    expect(sizeProp!.required).toBe(false);
  });
});
