/**
 * Database Entity Types
 *
 * TypeScript types matching the PostgreSQL schema.
 */

// File types
export type FileType = 'page' | 'component' | 'hook' | 'util' | 'api' | 'type' | 'config' | 'layout' | 'route';

// Component types
export type ComponentType = 'functional' | 'forwardRef' | 'memo' | 'class' | 'arrow';

// Function types
export type FunctionType = 'hook' | 'utility' | 'handler' | 'serverAction' | 'arrow' | 'generator' | 'async';

// Type definition kinds
export type TypeKind = 'interface' | 'type' | 'enum' | 'class';

// Import types
export type ImportType = 'default' | 'named' | 'namespace' | 'side-effect' | 'dynamic';

// Export types
export type ExportType = 'default' | 'named' | 're-export';

// State types
export type StateType = 'useState' | 'useReducer' | 'context' | 'zustand' | 'redux' | 'jotai' | 'recoil';

// Effect types
export type EffectType = 'useEffect' | 'useLayoutEffect' | 'useMemo' | 'useCallback' | 'useInsertionEffect';

// Issue severity
export type IssueSeverity = 'error' | 'warning' | 'info' | 'hint';

// Issue types
export type IssueType =
  | 'circular_import'
  | 'server_client_violation'
  | 'infinite_loop_risk'
  | 'missing_deps'
  | 'unused_import'
  | 'unstable_deps'
  | 'object_in_deps';

/**
 * File record from the database
 */
export interface FileRecord {
  id: number;
  path: string;
  relative_path: string;
  hash: string;
  file_type: FileType;
  is_server_component: boolean;
  has_use_client: boolean;
  has_use_server: boolean;
  loc: number;
  last_indexed: Date;
  created_at: Date;
}

/**
 * Component record from the database
 * V3: No AI summaries - structural metadata only
 */
export interface ComponentRecord {
  id: number;
  file_id: number;
  name: string;
  component_type: ComponentType;
  is_default_export: boolean;
  is_server_component: boolean;
  props_interface: string | null;
  line_start: number | null;
  line_end: number | null;
  ast_data: ComponentAstData;
}

/**
 * AST data stored for components
 */
export interface ComponentAstData {
  props?: PropInfo[];
  hooks?: HookUsage[];
  jsx_children?: string[];
  renders?: string[];
}

/**
 * Prop information
 */
export interface PropInfo {
  name: string;
  type: string;
  required: boolean;
  defaultValue?: string;
}

/**
 * Hook usage in a component
 */
export interface HookUsage {
  name: string;
  line: number;
  args?: string[];
}

/**
 * Function record from the database
 * V3: No AI summaries - structural metadata only
 */
export interface FunctionRecord {
  id: number;
  file_id: number;
  name: string;
  function_type: FunctionType;
  is_exported: boolean;
  is_async: boolean;
  parameters: ParameterInfo[];
  return_type: string | null;
  line_start: number | null;
  line_end: number | null;
  ast_data: FunctionAstData;
}

/**
 * Parameter information
 */
export interface ParameterInfo {
  name: string;
  type: string;
  optional: boolean;
  defaultValue?: string;
}

/**
 * AST data stored for functions
 */
export interface FunctionAstData {
  calls?: string[];
  returns_jsx?: boolean;
}

/**
 * Type record from the database
 */
export interface TypeRecord {
  id: number;
  file_id: number;
  name: string;
  kind: TypeKind;
  definition: string | null;
  is_exported: boolean;
  properties: TypeProperty[];
}

/**
 * Type property information
 */
export interface TypeProperty {
  name: string;
  type: string;
  optional: boolean;
}

/**
 * Import record from the database
 */
export interface ImportRecord {
  id: number;
  source_file_id: number;
  target_file_id: number | null;
  target_path: string;
  import_type: ImportType;
  imported_names: string[];
  is_type_only: boolean;
  line_number: number | null;
}

/**
 * Export record from the database
 */
export interface ExportRecord {
  id: number;
  file_id: number;
  name: string;
  export_type: ExportType;
  local_name: string | null;
  source_path: string | null;
  line_number: number | null;
}

/**
 * State usage record from the database
 */
export interface StateUsageRecord {
  id: number;
  file_id: number;
  component_id: number | null;
  state_type: StateType;
  state_name: string;
  setter_name: string | null;
  initial_value: string | null;
  type_annotation: string | null;
  line_number: number | null;
}

/**
 * Effect record from the database
 */
export interface EffectRecord {
  id: number;
  file_id: number;
  component_id: number | null;
  effect_type: EffectType;
  dependencies: string[] | null;
  has_empty_deps: boolean;
  has_no_deps: boolean;
  has_cleanup: boolean;
  reads_state: string[];
  writes_state: string[];
  line_start: number | null;
  line_end: number | null;
  dependency_analysis: DependencyAnalysis;
}

/**
 * Dependency analysis result
 */
export interface DependencyAnalysis {
  stable: string[];
  unstable: string[];
  missing: string[];
  unnecessary: string[];
}

/**
 * Issue record from the database
 */
export interface IssueRecord {
  id: number;
  file_id: number;
  component_id: number | null;
  function_id: number | null;
  issue_type: IssueType;
  severity: IssueSeverity;
  message: string;
  line_number: number | null;
  column_number: number | null;
  end_line: number | null;
  end_column: number | null;
  suggestion: string | null;
  auto_fixable: boolean;
  fix_description: string | null;
  detected_at: Date;
}

/**
 * Index statistics from get_index_stats()
 */
export interface IndexStats {
  total_files: number;
  total_components: number;
  total_functions: number;
  total_types: number;
  total_imports: number;
  total_embeddings: number;
  total_issues: number;
  server_components: number;
  client_components: number;
}

/**
 * Render edge record
 */
export interface RenderEdgeRecord {
  id: number;
  parent_component_id: number;
  child_component_id: number;
  props_passed: string[];
  is_conditional: boolean;
  line_number: number | null;
}

/**
 * Input types for insert operations
 */
export interface FileInsert {
  path: string;
  relative_path: string;
  hash: string;
  file_type: FileType;
  is_server_component?: boolean;
  has_use_client?: boolean;
  has_use_server?: boolean;
  loc?: number;
}

export interface ComponentInsert {
  file_id: number;
  name: string;
  component_type: ComponentType;
  is_default_export?: boolean;
  is_server_component?: boolean;
  props_interface?: string;
  line_start?: number;
  line_end?: number;
  ast_data?: ComponentAstData;
}

export interface FunctionInsert {
  file_id: number;
  name: string;
  function_type: FunctionType;
  is_exported?: boolean;
  is_async?: boolean;
  parameters?: ParameterInfo[];
  return_type?: string;
  line_start?: number;
  line_end?: number;
  ast_data?: FunctionAstData;
}

export interface TypeInsert {
  file_id: number;
  name: string;
  kind: TypeKind;
  definition?: string;
  is_exported?: boolean;
  properties?: TypeProperty[];
}

export interface ImportInsert {
  source_file_id: number;
  target_file_id?: number;
  target_path: string;
  import_type: ImportType;
  imported_names?: string[];
  is_type_only?: boolean;
  line_number?: number;
}

export interface ExportInsert {
  file_id: number;
  name: string;
  export_type: ExportType;
  local_name?: string;
  source_path?: string;
  line_number?: number;
}

export interface IssueInsert {
  file_id: number;
  component_id?: number;
  function_id?: number;
  issue_type: IssueType;
  severity: IssueSeverity;
  message: string;
  line_number?: number;
  column_number?: number;
  end_line?: number;
  end_column?: number;
  suggestion?: string;
  auto_fixable?: boolean;
  fix_description?: string;
}

// Embedding types
export type EmbeddingEntityType = 'component' | 'function' | 'file' | 'type';
export type EmbeddingChunkType = 'summary' | 'signature' | 'full';

/**
 * Embedding record from the database
 */
export interface EmbeddingRecord {
  id: number;
  entity_type: EmbeddingEntityType;
  entity_id: number;
  chunk_type: EmbeddingChunkType;
  embedding: number[];
  content_hash: string | null;
  created_at: Date;
}

export interface EmbeddingInsert {
  entity_type: EmbeddingEntityType;
  entity_id: number;
  chunk_type: EmbeddingChunkType;
  embedding: number[];
  content_hash?: string;
}

export interface RenderEdgeInsert {
  parent_component_id: number;
  child_component_id: number;
  props_passed?: string[];
  is_conditional?: boolean;
  line_number?: number;
}
