/**
 * Impact Analysis Tool Implementation
 *
 * V4 Flagship Tool: analyze_change_impact
 *
 * This tool answers: "When I change File X, show ALL downstream effects."
 */

import { query } from '../db/client.js';
import { createLogger } from '../utils/logger.js';
import type {
  AnalyzeChangeImpactInput,
  AnalyzeChangeImpactResult,
  ChangeType,
  ChangeDetails,
  DirectDependent,
  TransitiveDependent,
  StateFlowImpact,
  LowConfidenceItem,
  ImpactLevel,
  RelationshipType,
} from './schema/impact-analysis.js';

const logger = createLogger('impact-analysis');

// =============================================================================
// MAIN ENTRY POINT
// =============================================================================

/**
 * Analyze the impact of a proposed change
 */
export async function analyzeChangeImpact(
  params: AnalyzeChangeImpactInput
): Promise<AnalyzeChangeImpactResult> {
  const { target_file, change_type, target_export, change_details } = params;

  logger.info({ target_file, change_type, target_export }, 'Analyzing change impact');

  // 1. Get direct dependents
  const directDependents = await getDirectDependents(target_file, target_export, change_type, change_details);

  // 2. Get transitive dependents
  const transitiveDependents = await getTransitiveDependents(target_export, change_type);

  // 3. Get state flow impact (for state shape changes)
  let stateFlowImpact: StateFlowImpact[] = [];
  if (change_type === 'change_state_shape' || change_type === 'change_return_type') {
    stateFlowImpact = await getStateFlowImpact(target_file, target_export, change_details);
  }

  // 4. Get low confidence items
  const lowConfidenceItems = getLowConfidenceItems(directDependents, transitiveDependents);

  // 5. Calculate summary
  const allFiles = new Set([
    ...directDependents.map(d => d.file),
    ...transitiveDependents.map(d => d.file),
  ]);

  const summary = {
    totalFilesAffected: allFiles.size,
    breakingChanges: directDependents.filter(d => d.impactLevel === 'breaking').length,
    warnings: directDependents.filter(d => d.impactLevel === 'warning').length,
    safeChanges: directDependents.filter(d => d.impactLevel === 'safe').length,
    overallConfidence: calculateOverallConfidence(directDependents, transitiveDependents),
  };

  logger.info({ summary }, 'Impact analysis complete');

  return {
    summary,
    directDependents,
    transitiveDependents,
    stateFlowImpact,
    lowConfidenceItems,
  };
}

// =============================================================================
// DIRECT DEPENDENTS
// =============================================================================

/**
 * Get all files that directly depend on the target export
 */
async function getDirectDependents(
  targetFile: string,
  targetExport: string,
  changeType: ChangeType,
  changeDetails: ChangeDetails | undefined
): Promise<DirectDependent[]> {
  const dependents: DirectDependent[] = [];

  // Get file ID
  const fileResult = await query<{ id: number }>(
    'SELECT id FROM files WHERE relative_path = $1',
    [targetFile]
  );

  if (fileResult.rows.length === 0) {
    logger.warn({ targetFile }, 'Target file not found in index');
    return [];
  }

  const fileId = fileResult.rows[0]!.id;

  // 1. Get callers from call_graph
  const callersResult = await query<{
    file: string;
    component: string | null;
    line_number: number | null;
    confidence: number;
    arguments: string;
  }>(`
    SELECT
      f.relative_path as file,
      cg.caller_entity_name as component,
      cg.line_number,
      cg.extraction_confidence as confidence,
      cg.arguments::text as arguments
    FROM call_graph cg
    JOIN files f ON cg.caller_file_id = f.id
    WHERE cg.callee_name = $1
      AND (cg.callee_file_id = $2 OR cg.callee_file_id IS NULL)
  `, [targetExport, fileId]);

  for (const row of callersResult.rows) {
    const usage = buildSpecificUsage('calls', targetExport, row.arguments);
    dependents.push({
      file: row.file,
      component: row.component,
      relationship: 'calls',
      specificUsage: usage,
      lineNumber: row.line_number,
      impactLevel: calculateImpactLevel(changeType, 'calls'),
      requiredChange: generateRequiredChange(changeType, changeDetails, 'calls', targetExport),
      confidence: row.confidence,
    });
  }

  // 2. Get render edges (components that render this component)
  const renderersResult = await query<{
    file: string;
    component: string | null;
    line_number: number | null;
    props_passed: string;
    confidence: number;
  }>(`
    SELECT
      f.relative_path as file,
      pc.name as component,
      r.line_number,
      r.props_passed::text as props_passed,
      r.extraction_confidence as confidence
    FROM render_edges_v4 r
    JOIN files f ON r.parent_file_id = f.id
    LEFT JOIN components pc ON r.parent_component_id = pc.id
    WHERE r.child_component_name = $1
      AND (r.child_file_id = $2 OR r.child_file_id IS NULL)
  `, [targetExport, fileId]);

  for (const row of renderersResult.rows) {
    const usage = buildSpecificUsage('renders', targetExport, row.props_passed);
    dependents.push({
      file: row.file,
      component: row.component,
      relationship: 'renders',
      specificUsage: usage,
      lineNumber: row.line_number,
      impactLevel: calculateImpactLevel(changeType, 'renders'),
      requiredChange: generateRequiredChange(changeType, changeDetails, 'renders', targetExport),
      confidence: row.confidence,
    });
  }

  // 3. Get imports
  const importersResult = await query<{
    file: string;
    confidence: number;
  }>(`
    SELECT DISTINCT
      f.relative_path as file,
      1.0 as confidence
    FROM imports i
    JOIN files f ON i.file_id = f.id
    WHERE $1 = ANY(i.imported_names)
      AND i.resolved_path = $2
  `, [targetExport, targetFile]);

  for (const row of importersResult.rows) {
    // Only add if not already in dependents (imports are implicit in calls/renders)
    if (!dependents.some(d => d.file === row.file)) {
      dependents.push({
        file: row.file,
        component: null,
        relationship: 'imports',
        specificUsage: `imports ${targetExport}`,
        lineNumber: null,
        impactLevel: calculateImpactLevel(changeType, 'imports'),
        requiredChange: generateRequiredChange(changeType, changeDetails, 'imports', targetExport),
        confidence: row.confidence,
      });
    }
  }

  // 4. Get state consumers (for hooks/state changes)
  if (changeType === 'change_state_shape' || changeType === 'change_return_type') {
    const stateConsumersResult = await query<{
      file: string;
      component: string | null;
      access_patterns: string;
      line_number: number | null;
      confidence: number;
    }>(`
      SELECT
        f.relative_path as file,
        c.name as component,
        s.access_patterns::text as access_patterns,
        s.line_number,
        s.extraction_confidence as confidence
      FROM state_usage_v4 s
      JOIN files f ON s.file_id = f.id
      LEFT JOIN components c ON s.component_id = c.id
      WHERE s.state_name LIKE $1 || '%'
         OR s.hook_type = 'custom'
    `, [targetExport]);

    for (const row of stateConsumersResult.rows) {
      // Only add if not already a caller
      if (!dependents.some(d => d.file === row.file && d.relationship === 'calls')) {
        const patterns = parseAccessPatterns(row.access_patterns);
        const usage = `reads state with patterns: ${patterns.join(', ')}`;
        dependents.push({
          file: row.file,
          component: row.component,
          relationship: 'reads_state',
          specificUsage: usage,
          lineNumber: row.line_number,
          impactLevel: 'breaking', // State shape changes are typically breaking
          requiredChange: generateStateShapeChange(changeDetails, patterns),
          confidence: row.confidence,
        });
      }
    }
  }

  return dependents;
}

// =============================================================================
// TRANSITIVE DEPENDENTS
// =============================================================================

/**
 * Get transitive dependents using recursive CTE
 */
async function getTransitiveDependents(
  targetExport: string,
  changeType: ChangeType
): Promise<TransitiveDependent[]> {
  const result = await query<{
    file: string;
    component: string | null;
    path: string[];
    depth: number;
    confidence: number;
  }>(`
    WITH RECURSIVE dep_chain AS (
      -- Base: direct dependents via render edges
      SELECT
        r.parent_file_id as file_id,
        r.parent_component_id as component_id,
        ARRAY[r.child_component_name] as path,
        1 as depth,
        r.extraction_confidence as confidence
      FROM render_edges_v4 r
      JOIN components c ON r.child_component_id = c.id
      WHERE c.name = $1

      UNION ALL

      -- Recursive: who renders the dependents
      SELECT
        r.parent_file_id,
        r.parent_component_id,
        dc.path || c.name,
        dc.depth + 1,
        LEAST(dc.confidence, r.extraction_confidence)
      FROM dep_chain dc
      JOIN components c ON dc.component_id = c.id
      JOIN render_edges_v4 r ON r.child_component_id = c.id
      WHERE dc.depth < 10
        AND r.parent_component_id IS DISTINCT FROM dc.component_id
        AND NOT (r.parent_file_id = ANY(
          SELECT file_id FROM dep_chain
        ))
    )
    SELECT DISTINCT
      f.relative_path as file,
      c.name as component,
      dc.path,
      dc.depth,
      dc.confidence
    FROM dep_chain dc
    JOIN files f ON dc.file_id = f.id
    LEFT JOIN components c ON dc.component_id = c.id
    WHERE dc.depth > 1
    ORDER BY dc.depth
    LIMIT 100
  `, [targetExport]);

  return result.rows.map(row => ({
    file: row.file,
    component: row.component,
    pathFromTarget: row.path,
    impactLevel: determineTransitiveImpact(changeType, row.depth),
    reason: `Renders ${row.path[row.path.length - 1] ?? targetExport} which uses ${targetExport}`,
    confidence: row.confidence,
  }));
}

// =============================================================================
// STATE FLOW IMPACT
// =============================================================================

/**
 * Get state flow impact for state shape changes
 */
async function getStateFlowImpact(
  targetFile: string,
  targetExport: string,
  changeDetails: ChangeDetails | undefined
): Promise<StateFlowImpact[]> {
  // Get all state flow chains originating from this file/export
  const result = await query<{
    chain_id: string;
    origin_file: string;
    origin_component: string | null;
    origin_state: string;
    component_name: string | null;
    component_file: string | null;
    access_pattern: string | null;
    confidence: number;
  }>(`
    SELECT
      sfc.chain_id::text,
      of.relative_path as origin_file,
      oc.name as origin_component,
      sfc.origin_state_name as origin_state,
      sfc.component_name,
      cf.relative_path as component_file,
      sfc.access_pattern,
      sfc.confidence
    FROM state_flow_chains sfc
    JOIN files of ON sfc.origin_file_id = of.id
    LEFT JOIN components oc ON sfc.origin_component_id = oc.id
    LEFT JOIN files cf ON sfc.component_file_id = cf.id
    WHERE of.relative_path = $1
      AND (sfc.origin_state_name = $2 OR sfc.origin_state_name LIKE $2 || '%')
    ORDER BY sfc.chain_id, sfc.step_order
  `, [targetFile, targetExport]);

  if (result.rows.length === 0) {
    return [];
  }

  // Group by chain
  const chains = new Map<string, typeof result.rows>();
  for (const row of result.rows) {
    if (!chains.has(row.chain_id)) {
      chains.set(row.chain_id, []);
    }
    chains.get(row.chain_id)!.push(row);
  }

  // Find broken access patterns
  const brokenPatterns = findBrokenAccessPatterns(changeDetails);

  // Build impact results
  const impacts: StateFlowImpact[] = [];

  for (const [_chainId, steps] of chains) {
    const origin = steps[0]!;
    const affectedPath: string[] = [];
    const componentsAffected: string[] = [];
    const accessPatternsBroken: string[] = [];

    for (const step of steps) {
      if (step.component_name) {
        affectedPath.push(step.component_name);
        componentsAffected.push(step.component_name);
      }
      if (step.access_pattern) {
        if (brokenPatterns.some(bp => step.access_pattern!.includes(bp))) {
          accessPatternsBroken.push(step.access_pattern);
        }
      }
    }

    if (componentsAffected.length > 0) {
      impacts.push({
        stateOrigin: {
          file: origin.origin_file,
          component: origin.origin_component,
          stateName: origin.origin_state,
        },
        affectedPath,
        accessPatternsBroken,
        componentsAffected: [...new Set(componentsAffected)],
      });
    }
  }

  return impacts;
}

// =============================================================================
// LOW CONFIDENCE ITEMS
// =============================================================================

/**
 * Identify items that need manual review
 */
function getLowConfidenceItems(
  directDependents: DirectDependent[],
  transitiveDependents: TransitiveDependent[]
): LowConfidenceItem[] {
  const items: LowConfidenceItem[] = [];
  const LOW_CONFIDENCE_THRESHOLD = 0.6;

  // Check direct dependents
  for (const dep of directDependents) {
    if (dep.confidence < LOW_CONFIDENCE_THRESHOLD) {
      items.push({
        file: dep.file,
        reason: `Low extraction confidence (${(dep.confidence * 100).toFixed(0)}%)`,
        suggestedAction: 'read_file',
      });
    }
  }

  // Check transitive dependents
  for (const dep of transitiveDependents) {
    if (dep.confidence < LOW_CONFIDENCE_THRESHOLD) {
      items.push({
        file: dep.file,
        reason: `Low extraction confidence in dependency chain (${(dep.confidence * 100).toFixed(0)}%)`,
        suggestedAction: 'read_file',
      });
    }
  }

  // Deduplicate
  const seen = new Set<string>();
  return items.filter(item => {
    if (seen.has(item.file)) return false;
    seen.add(item.file);
    return true;
  });
}

// =============================================================================
// HELPER FUNCTIONS
// =============================================================================

/**
 * Calculate impact level based on change type and relationship
 */
function calculateImpactLevel(changeType: ChangeType, relationship: RelationshipType): ImpactLevel {
  // Breaking changes
  if (changeType === 'remove_export') return 'breaking';
  if (changeType === 'change_state_shape' && relationship === 'reads_state') return 'breaking';
  if (changeType === 'add_parameter' && relationship === 'calls') return 'breaking';
  if (changeType === 'add_prop' && relationship === 'renders') return 'breaking';

  // Warnings
  if (changeType === 'modify_signature') return 'warning';
  if (changeType === 'change_return_type') return 'warning';
  if (changeType === 'rename') return 'warning';
  if (changeType === 'change_async') return 'warning';
  if (changeType === 'remove_prop') return 'warning';

  // Safe
  return 'safe';
}

/**
 * Determine impact level for transitive dependents
 */
function determineTransitiveImpact(changeType: ChangeType, depth: number): ImpactLevel {
  // Transitive impact is usually less severe
  if (changeType === 'remove_export') return depth <= 2 ? 'warning' : 'safe';
  if (changeType === 'change_state_shape') return depth <= 3 ? 'warning' : 'safe';
  return 'safe';
}

/**
 * Generate a required change description
 */
function generateRequiredChange(
  changeType: ChangeType,
  changeDetails: ChangeDetails | undefined,
  relationship: RelationshipType,
  targetExport: string
): string {
  const from = changeDetails?.from ?? 'current';
  const to = changeDetails?.to ?? 'new';

  switch (changeType) {
    case 'rename':
      return `Update import/usage from '${from}' to '${to}'`;

    case 'change_state_shape':
      if (relationship === 'reads_state' || relationship === 'calls') {
        return `Update property access from '${from}' to '${to}'`;
      }
      return 'Verify prop types match new state shape';

    case 'add_prop':
      return `Add required prop '${to}' to <${targetExport} /> usage`;

    case 'remove_prop':
      return `Remove prop '${from}' from <${targetExport} /> (no longer accepted)`;

    case 'add_parameter':
      return `Add required parameter '${to}' to ${targetExport}() call`;

    case 'modify_signature':
      return `Update call signature from ${from} to ${to}`;

    case 'change_return_type':
      return `Update handling of return value (now returns ${to} instead of ${from})`;

    case 'remove_export':
      return `Find alternative for removed export '${targetExport}'`;

    case 'change_async':
      if (to === 'async') {
        return `Add await to ${targetExport}() calls or handle Promise`;
      }
      return `Remove await from ${targetExport}() calls (no longer async)`;

    default:
      return `Review usage of ${targetExport}`;
  }
}

/**
 * Generate change description for state shape changes
 */
function generateStateShapeChange(
  changeDetails: ChangeDetails | undefined,
  accessPatterns: string[]
): string {
  if (!changeDetails?.from || !changeDetails?.to) {
    return `Update state access patterns: ${accessPatterns.join(', ')}`;
  }

  return `Change access from '${changeDetails.from}' to '${changeDetails.to}'`;
}

/**
 * Build specific usage string
 */
function buildSpecificUsage(
  relationship: RelationshipType,
  targetExport: string,
  contextJson: string
): string {
  switch (relationship) {
    case 'calls':
      try {
        const args = JSON.parse(contextJson || '[]') as string[];
        if (args.length > 0) {
          return `calls ${targetExport}(${args.slice(0, 3).join(', ')}${args.length > 3 ? ', ...' : ''})`;
        }
      } catch {
        // Invalid JSON
      }
      return `calls ${targetExport}()`;

    case 'renders':
      try {
        const props = JSON.parse(contextJson || '{}') as Record<string, string>;
        const propNames = Object.keys(props);
        if (propNames.length > 0) {
          return `renders <${targetExport} ${propNames.slice(0, 3).join(' ')}${propNames.length > 3 ? ' ...' : ''} />`;
        }
      } catch {
        // Invalid JSON
      }
      return `renders <${targetExport} />`;

    default:
      return `uses ${targetExport}`;
  }
}

/**
 * Parse access patterns from JSON string
 */
function parseAccessPatterns(json: string): string[] {
  try {
    const patterns = JSON.parse(json || '[]') as string[];
    return Array.isArray(patterns) ? patterns : [];
  } catch {
    return [];
  }
}

/**
 * Find broken access patterns based on change details
 */
function findBrokenAccessPatterns(changeDetails: ChangeDetails | undefined): string[] {
  if (!changeDetails?.from) return [];

  // Extract property names from the "from" shape
  // e.g., "user.role" → ["role"]
  // e.g., "{role: string}" → ["role"]

  const from = changeDetails.from;
  const patterns: string[] = [];

  // Try to extract property names
  const propMatch = from.match(/\.(\w+)/g);
  if (propMatch) {
    patterns.push(...propMatch.map(m => m.slice(1)));
  }

  // Try to extract from object notation
  const objMatch = from.match(/(\w+)\s*:/g);
  if (objMatch) {
    patterns.push(...objMatch.map(m => m.replace(/\s*:/, '')));
  }

  return patterns;
}

/**
 * Calculate overall confidence score
 */
function calculateOverallConfidence(
  directDependents: DirectDependent[],
  transitiveDependents: TransitiveDependent[]
): number {
  const allConfidences = [
    ...directDependents.map(d => d.confidence),
    ...transitiveDependents.map(d => d.confidence),
  ];

  if (allConfidences.length === 0) return 1.0;

  // Use minimum confidence as a conservative estimate
  const minConfidence = Math.min(...allConfidences);

  // Weight by count - more items means lower confidence in completeness
  const countPenalty = Math.max(0, 1 - allConfidences.length * 0.01);

  return Math.min(minConfidence, countPenalty);
}
