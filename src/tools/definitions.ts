/**
 * MCP Tool Definitions
 *
 * JSON Schema definitions for all MCP tools.
 */

import type { Tool } from '@modelcontextprotocol/sdk/types.js';

// Import V4 tool definitions
export { analyzeChangeImpactTool } from './schema/impact-analysis.js';

/**
 * health_check - Check health of all services
 */
export const healthCheckTool: Tool = {
  name: 'health_check',
  description: 'Check health of all services (database, Ollama, workspace)',
  inputSchema: {
    type: 'object',
    properties: {},
    required: [],
  },
};

/**
 * index_status - Get index statistics and health
 */
export const indexStatusTool: Tool = {
  name: 'index_status',
  description: 'Get index statistics and health information',
  inputSchema: {
    type: 'object',
    properties: {},
    required: [],
  },
};

/**
 * reindex_files - Reindex specific files
 */
export const reindexFilesTool: Tool = {
  name: 'reindex_files',
  description: 'Reindex specific files after modification. Call this after editing files.',
  inputSchema: {
    type: 'object',
    properties: {
      paths: {
        type: 'array',
        items: { type: 'string' },
        description: 'Array of file paths to reindex (relative to workspace)',
      },
      force: {
        type: 'boolean',
        description: 'Force reindex even if file hash unchanged',
        default: false,
      },
    },
    required: ['paths'],
  },
};

/**
 * reindex_directory - Reindex all files in a directory
 */
export const reindexDirectoryTool: Tool = {
  name: 'reindex_directory',
  description: 'Reindex all files in a directory',
  inputSchema: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: 'Directory path (relative to workspace)',
      },
      recursive: {
        type: 'boolean',
        default: true,
        description: 'Include subdirectories',
      },
      force: {
        type: 'boolean',
        default: false,
        description: 'Force reindex even if files unchanged',
      },
    },
    required: ['path'],
  },
};

/**
 * reindex_project - Full project reindex
 */
export const reindexProjectTool: Tool = {
  name: 'reindex_project',
  description: 'Full project reindex. Use sparingly - can take several minutes for large projects.',
  inputSchema: {
    type: 'object',
    properties: {
      force: {
        type: 'boolean',
        default: false,
        description: 'Reindex all files even if unchanged',
      },
    },
  },
};

/**
 * get_component - Get detailed component information
 */
export const getComponentTool: Tool = {
  name: 'get_component',
  description: 'Get detailed information about a specific React component',
  inputSchema: {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description: 'Component name (e.g., "UserProfile")',
      },
      file_path: {
        type: 'string',
        description: 'Optional file path if name is ambiguous',
      },
    },
    required: ['name'],
  },
};

/**
 * search_text - Full-text search across code (V3: renamed from search_code)
 */
export const searchTextTool: Tool = {
  name: 'search_text',
  description: 'Full-text search across code by name (faster than semantic, good for exact terms)',
  inputSchema: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: 'Search terms',
      },
      limit: {
        type: 'number',
        default: 10,
        description: 'Maximum results',
      },
      file_types: {
        type: 'array',
        items: { type: 'string' },
        description: 'Filter by file types (page, component, hook, util, api, type, config)',
      },
    },
    required: ['query'],
  },
};

/**
 * search_fuzzy - Fuzzy search for names
 */
export const searchFuzzyTool: Tool = {
  name: 'search_fuzzy',
  description: 'Fuzzy search for names (handles typos)',
  inputSchema: {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description: 'Approximate name to find',
      },
      entity_type: {
        type: 'string',
        enum: ['component', 'function', 'type', 'file'],
        description: 'Type of entity to search for',
      },
      limit: {
        type: 'number',
        default: 5,
        description: 'Maximum results',
      },
    },
    required: ['name'],
  },
};

/**
 * get_imports - Get file imports
 */
export const getImportsTool: Tool = {
  name: 'get_imports',
  description: 'Get what a file imports (dependencies)',
  inputSchema: {
    type: 'object',
    properties: {
      file_path: {
        type: 'string',
        description: 'File path (relative to workspace)',
      },
      depth: {
        type: 'number',
        default: 1,
        description: '1 = direct only, 2+ = transitive',
      },
    },
    required: ['file_path'],
  },
};

/**
 * get_dependents - Get reverse dependencies
 */
export const getDependentsTool: Tool = {
  name: 'get_dependents',
  description: 'Get what imports this file (reverse dependencies)',
  inputSchema: {
    type: 'object',
    properties: {
      file_path: {
        type: 'string',
        description: 'File path (relative to workspace)',
      },
      depth: {
        type: 'number',
        default: 1,
        description: 'Depth of reverse dependency search',
      },
    },
    required: ['file_path'],
  },
};

// =============================================================================
// V3 Phase 2: New Structural Tools
// =============================================================================

/**
 * get_function - Get detailed function/hook information
 */
export const getFunctionTool: Tool = {
  name: 'get_function',
  description: 'Get structural metadata about a function or hook (no AI interpretation)',
  inputSchema: {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description: 'Function or hook name',
      },
      file_path: {
        type: 'string',
        description: 'Optional file path if name is ambiguous',
      },
    },
    required: ['name'],
  },
};

/**
 * get_file_metadata - Get metadata about a file
 */
export const getFileMetadataTool: Tool = {
  name: 'get_file_metadata',
  description: 'Get metadata about a file without reading its contents',
  inputSchema: {
    type: 'object',
    properties: {
      file_path: {
        type: 'string',
        description: 'Path to the file (relative to workspace)',
      },
    },
    required: ['file_path'],
  },
};

/**
 * list_exports - List all exports from a file
 */
export const listExportsTool: Tool = {
  name: 'list_exports',
  description: 'List all exports from a file',
  inputSchema: {
    type: 'object',
    properties: {
      file_path: {
        type: 'string',
        description: 'Path to the file (relative to workspace)',
      },
    },
    required: ['file_path'],
  },
};

/**
 * get_config - Get current server configuration
 */
export const getConfigTool: Tool = {
  name: 'get_config',
  description: 'Get current server configuration',
  inputSchema: {
    type: 'object',
    properties: {},
    required: [],
  },
};

// =============================================================================
// V3 Phase 3: Graph Tools
// =============================================================================

/**
 * find_import_chain - Find import path between files
 */
export const findImportChainTool: Tool = {
  name: 'find_import_chain',
  description: 'Find the import chain between two files',
  inputSchema: {
    type: 'object',
    properties: {
      from_file: {
        type: 'string',
        description: 'Starting file path',
      },
      to_file: {
        type: 'string',
        description: 'Target file path',
      },
      max_depth: {
        type: 'number',
        default: 10,
        description: 'Maximum chain length to search',
      },
    },
    required: ['from_file', 'to_file'],
  },
};

/**
 * find_circular_deps - Detect circular dependencies
 */
export const findCircularDepsTool: Tool = {
  name: 'find_circular_deps',
  description: 'Find circular dependencies in the codebase',
  inputSchema: {
    type: 'object',
    properties: {
      scope: {
        type: 'string',
        description: 'Optional directory scope to limit search',
      },
      max_cycle_length: {
        type: 'number',
        default: 6,
        description: 'Maximum cycle length to detect',
      },
    },
    required: [],
  },
};

/**
 * get_render_tree - Get component render tree
 */
export const getRenderTreeTool: Tool = {
  name: 'get_render_tree',
  description: 'Get the component render tree starting from an entry point',
  inputSchema: {
    type: 'object',
    properties: {
      entry_point: {
        type: 'string',
        description: 'Entry component name',
      },
      max_depth: {
        type: 'number',
        default: 5,
        description: 'Maximum tree depth',
      },
    },
    required: ['entry_point'],
  },
};

/**
 * get_reverse_deps - Get all dependents of a file
 */
export const getReverseDeps: Tool = {
  name: 'get_reverse_deps',
  description: 'Get all files that depend on a given file (transitive)',
  inputSchema: {
    type: 'object',
    properties: {
      file_path: {
        type: 'string',
        description: 'File path to find dependents for',
      },
      depth: {
        type: 'number',
        default: 3,
        description: 'Maximum depth for transitive dependencies',
      },
    },
    required: ['file_path'],
  },
};

// =============================================================================
// V3 Phase 4: Search Tools
// =============================================================================

/**
 * search_semantic - Semantic search using embeddings
 */
export const searchSemanticTool: Tool = {
  name: 'search_semantic',
  description: 'Find files by meaning using embeddings (requires Ollama)',
  inputSchema: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: 'Natural language query',
      },
      entity_type: {
        type: 'string',
        enum: ['file', 'component', 'function'],
        description: 'Type of entity to search for',
      },
      limit: {
        type: 'number',
        default: 10,
        description: 'Maximum results',
      },
    },
    required: ['query'],
  },
};

// =============================================================================
// V3 Phase 5: Aggregation Tools (qwen-powered, confidence-scored)
// =============================================================================

/**
 * analyze_usage - Analyze how an export is used
 */
export const analyzeUsageTool: Tool = {
  name: 'analyze_usage',
  description: 'Analyze how a specific export is used across the codebase. Returns patterns with confidence scores.',
  inputSchema: {
    type: 'object',
    properties: {
      target: {
        type: 'string',
        description: 'Name of the export to analyze (hook, component, function, etc.)',
      },
      target_type: {
        type: 'string',
        enum: ['hook', 'component', 'function', 'type', 'constant'],
        description: 'Type of the target',
      },
      scope: {
        type: 'string',
        description: 'Optional directory scope to limit search',
      },
    },
    required: ['target', 'target_type'],
  },
};

/**
 * analyze_impact - Analyze impact of proposed changes
 */
export const analyzeImpactTool: Tool = {
  name: 'analyze_impact',
  description: 'Analyze the impact of a proposed change. Returns affected files with confidence scores.',
  inputSchema: {
    type: 'object',
    properties: {
      change_type: {
        type: 'string',
        enum: ['rename', 'modify_signature', 'change_type', 'remove'],
        description: 'Type of change',
      },
      target: {
        type: 'string',
        description: 'Name of the target being changed',
      },
      from: {
        type: 'string',
        description: 'Original value (for renames)',
      },
      to: {
        type: 'string',
        description: 'New value (for renames)',
      },
      description: {
        type: 'string',
        description: 'Description of the change',
      },
    },
    required: ['change_type', 'target'],
  },
};

/**
 * analyze_consistency - Check pattern consistency
 */
export const analyzeConsistencyTool: Tool = {
  name: 'analyze_consistency',
  description: 'Check if a pattern is applied consistently across the codebase. Returns variations with confidence scores.',
  inputSchema: {
    type: 'object',
    properties: {
      pattern: {
        type: 'string',
        description: 'Description of the pattern to check',
      },
      scope: {
        type: 'string',
        description: 'Optional directory scope',
      },
      example_code: {
        type: 'string',
        description: 'Optional example code showing the expected pattern',
      },
    },
    required: ['pattern'],
  },
};

/**
 * analyze_error - Analyze runtime error
 */
export const analyzeErrorTool: Tool = {
  name: 'analyze_error',
  description: 'Analyze a runtime error to find potential causes. Returns likely causes with confidence scores.',
  inputSchema: {
    type: 'object',
    properties: {
      error: {
        type: 'string',
        description: 'Error message',
      },
      stack_trace: {
        type: 'string',
        description: 'Optional stack trace',
      },
      context: {
        type: 'object',
        properties: {
          route: { type: 'string' },
          action: { type: 'string' },
          component: { type: 'string' },
        },
        description: 'Optional context about where the error occurred',
      },
    },
    required: ['error'],
  },
};

/**
 * query_codebase - Natural language codebase query
 */
export const queryCodebaseTool: Tool = {
  name: 'query_codebase',
  description: 'Answer questions about the codebase using semantic search and aggregation. Returns answer with confidence.',
  inputSchema: {
    type: 'object',
    properties: {
      question: {
        type: 'string',
        description: 'Natural language question about the codebase',
      },
      scope: {
        type: 'string',
        description: 'Optional directory scope',
      },
      max_files: {
        type: 'number',
        default: 20,
        description: 'Maximum files to analyze',
      },
    },
    required: ['question'],
  },
};

// Import for allTools array
import { analyzeChangeImpactTool } from './schema/impact-analysis.js';

/**
 * All tools exported as array
 * V4: 25 tools total (added analyze_change_impact)
 */
export const allTools: Tool[] = [
  // Utility tools (2)
  healthCheckTool,
  getConfigTool,

  // Indexing tools (4)
  indexStatusTool,
  reindexFilesTool,
  reindexDirectoryTool,
  reindexProjectTool,

  // Structural tools (6)
  getComponentTool,
  getFunctionTool,
  getImportsTool,
  getDependentsTool,
  getFileMetadataTool,
  listExportsTool,

  // Graph tools (4)
  findImportChainTool,
  findCircularDepsTool,
  getRenderTreeTool,
  getReverseDeps,

  // Search tools (3)
  searchTextTool,
  searchFuzzyTool,
  searchSemanticTool,

  // Aggregation tools (5)
  analyzeUsageTool,
  analyzeImpactTool,
  analyzeConsistencyTool,
  analyzeErrorTool,
  queryCodebaseTool,

  // V4 Impact Analysis (Flagship tool)
  analyzeChangeImpactTool,
];
