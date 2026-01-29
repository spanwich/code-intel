/**
 * Impact Analysis Tool Schema
 *
 * V4 Flagship Tool: analyze_change_impact
 *
 * When Claude Code changes File X, show ALL downstream effects.
 * This tool finds direct dependents, transitive dependents, and state flow impact.
 */

import type { Tool } from '@modelcontextprotocol/sdk/types.js';

// =============================================================================
// INPUT TYPES
// =============================================================================

/**
 * Types of changes that can be analyzed
 */
export type ChangeType =
  | 'modify_signature'      // Changing function/hook parameters or return type
  | 'rename'                // Renaming an export
  | 'change_return_type'    // Changing what a function/hook returns
  | 'change_state_shape'    // Changing the shape of state (e.g., user.role → user.roles[])
  | 'add_prop'              // Adding required prop to component
  | 'remove_prop'           // Removing prop from component
  | 'add_parameter'         // Adding required parameter to function
  | 'remove_export'         // Removing an export entirely
  | 'change_async';         // Making sync function async or vice versa

/**
 * Details about the proposed change
 */
export interface ChangeDetails {
  from: string | undefined;  // Current signature/shape
  to: string | undefined;    // Proposed signature/shape
}

/**
 * Input parameters for analyze_change_impact
 */
export interface AnalyzeChangeImpactInput {
  target_file: string;       // File being changed
  change_type: ChangeType;   // Type of change
  target_export: string;     // Specific export being changed
  change_details: ChangeDetails | undefined;
}

// =============================================================================
// OUTPUT TYPES
// =============================================================================

/**
 * Impact level for a change
 */
export type ImpactLevel = 'breaking' | 'warning' | 'safe';

/**
 * Relationship type between components
 */
export type RelationshipType =
  | 'imports'
  | 'renders'
  | 'receives_props'
  | 'calls'
  | 'reads_state';

/**
 * A direct dependent of the changed export
 */
export interface DirectDependent {
  file: string;
  component: string | null;
  relationship: RelationshipType;
  specificUsage: string;      // e.g., "calls useAuth().user.role"
  lineNumber: number | null;
  impactLevel: ImpactLevel;
  requiredChange: string;     // e.g., "Change user.role to user.roles[0]"
  confidence: number;
}

/**
 * A transitive dependent (depends on something that depends on the change)
 */
export interface TransitiveDependent {
  file: string;
  component: string | null;
  pathFromTarget: string[];   // ["AuthProvider", "Dashboard", "UserStats"]
  impactLevel: ImpactLevel;
  reason: string;
  confidence: number;
}

/**
 * State origin info
 */
export interface StateOrigin {
  file: string;
  component: string | null;
  stateName: string;
}

/**
 * Impact on state flow when state shape changes
 */
export interface StateFlowImpact {
  stateOrigin: StateOrigin;
  affectedPath: string[];
  accessPatternsBroken: string[];  // ["user.role", "data.role"]
  componentsAffected: string[];
}

/**
 * Item that needs manual review due to low confidence
 */
export interface LowConfidenceItem {
  file: string;
  reason: string;
  suggestedAction: 'read_file' | 'manual_review';
}

/**
 * Summary of the impact analysis
 */
export interface ImpactSummary {
  totalFilesAffected: number;
  breakingChanges: number;
  warnings: number;
  safeChanges: number;
  overallConfidence: number;
}

/**
 * Complete response from analyze_change_impact
 */
export interface AnalyzeChangeImpactResult {
  summary: ImpactSummary;
  directDependents: DirectDependent[];
  transitiveDependents: TransitiveDependent[];
  stateFlowImpact: StateFlowImpact[];
  lowConfidenceItems: LowConfidenceItem[];
}

// =============================================================================
// MCP TOOL DEFINITION
// =============================================================================

/**
 * MCP Tool definition for analyze_change_impact
 */
export const analyzeChangeImpactTool: Tool = {
  name: 'analyze_change_impact',
  description: `Analyze the complete impact of a proposed change across the codebase.

USE THIS BEFORE making changes to widely-used code.
Returns ALL files that would be affected, with specific details.

Examples:
- Before changing useAuth() return type: shows all components using user.role
- Before renaming a component: shows all files that render it
- Before adding required prop: shows all render sites that need updating

The tool provides:
- Direct dependents (files that directly use the export)
- Transitive dependents (files that depend on dependents)
- State flow impact (for state shape changes)
- Required changes for each affected location
- Confidence scores to flag uncertain results`,
  inputSchema: {
    type: 'object',
    properties: {
      target_file: {
        type: 'string',
        description: 'File being changed (relative path)',
      },
      change_type: {
        type: 'string',
        enum: [
          'modify_signature',
          'rename',
          'change_return_type',
          'change_state_shape',
          'add_prop',
          'remove_prop',
          'add_parameter',
          'remove_export',
          'change_async',
        ],
        description: 'Type of change being made',
      },
      target_export: {
        type: 'string',
        description: 'Specific export being changed (component/function/hook name)',
      },
      change_details: {
        type: 'object',
        properties: {
          from: {
            type: 'string',
            description: 'Current signature/shape (optional)',
          },
          to: {
            type: 'string',
            description: 'Proposed signature/shape (optional)',
          },
        },
        description: 'Details about the from/to change for more accurate impact analysis',
      },
    },
    required: ['target_file', 'change_type', 'target_export'],
  },
};
