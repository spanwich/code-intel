/**
 * Relationship Builder Service
 *
 * V4 Pass 4: Build cross-file relationships after semantic extraction
 *
 * Features:
 * - Resolve component names to IDs with ambiguity handling
 * - Build state flow chains from origin to all consumers
 * - Track access patterns (user.role, user.permissions[0])
 * - Handle unresolved relationships gracefully (don't guess)
 * - Report completeness metrics
 */

import { query } from '../db/client.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('relationship-builder');

// =============================================================================
// TYPES
// =============================================================================

export interface ComponentMatch {
  componentId: number;
  fileId: number;
  filePath: string;
  isAmbiguous: boolean;
  matchCount: number;
}

export interface RenderEdgeResolution {
  resolvedCount: number;
  ambiguousCount: number;
  externalCount: number;
  unresolvedCount: number;
}

export interface StateFlowChainResult {
  chainsCreated: number;
  stepsCreated: number;
  unresolvedFlows: number;
}

export interface CallGraphResolution {
  resolvedCount: number;
  externalCount: number;
  unresolvedCount: number;
}

export interface RelationshipMetrics {
  metricName: string;
  totalCount: number;
  resolvedCount: number;
  unresolvedCount: number;
  externalCount: number;
  resolutionRate: number;
  avgConfidence: number;
}

export interface UnresolvedRelationship {
  relationshipType: 'render' | 'call' | 'state_flow';
  sourceFile: string;
  sourceEntity: string | null;
  targetName: string;
  possibleMatches: number;
  notes: string | null;
}

export interface AccessPatternUsage {
  pattern: string;
  usageCount: number;
  filesCount: number;
  exampleState: string;
  exampleFile: string;
}

export interface StateFlowStep {
  chainId: string;
  stepOrder: number;
  componentName: string | null;
  componentFile: string | null;
  receivedAs: string | null;
  accessPattern: string | null;
  isResolved: boolean;
  confidence: number;
}

export interface BuildResult {
  renderEdges: RenderEdgeResolution;
  stateFlowChains: StateFlowChainResult;
  callGraph: CallGraphResolution;
  metrics: RelationshipMetrics[];
  unresolvedCount: number;
  duration_ms: number;
}

// =============================================================================
// RELATIONSHIP BUILDER SERVICE
// =============================================================================

export class RelationshipBuilder {
  /**
   * Build all cross-file relationships
   * This is the main entry point for Pass 4 of the indexing pipeline
   */
  async buildAll(): Promise<BuildResult> {
    const startTime = Date.now();

    logger.info('Starting relationship building (Pass 4)');

    // 1. Resolve render edges
    logger.info('Resolving render edges...');
    const renderEdges = await this.resolveRenderEdges();
    logger.info({ ...renderEdges }, 'Render edges resolved');

    // 2. Build state flow chains
    logger.info('Building state flow chains...');
    const stateFlowChains = await this.buildStateFlowChains();
    logger.info({ ...stateFlowChains }, 'State flow chains built');

    // 3. Resolve call graph
    logger.info('Resolving call graph...');
    const callGraph = await this.resolveCallGraph();
    logger.info({ ...callGraph }, 'Call graph resolved');

    // 4. Get completeness metrics
    const metrics = await this.getMetrics();

    // 5. Count total unresolved
    const unresolvedCount = await this.countUnresolved();

    const duration_ms = Date.now() - startTime;
    logger.info({ duration_ms, unresolvedCount }, 'Relationship building complete');

    return {
      renderEdges,
      stateFlowChains,
      callGraph,
      metrics,
      unresolvedCount,
      duration_ms,
    };
  }

  // ===========================================================================
  // COMPONENT RESOLUTION
  // ===========================================================================

  /**
   * Find components by name, detecting ambiguity
   */
  async findComponentByName(componentName: string): Promise<ComponentMatch[]> {
    const result = await query<{
      component_id: number;
      file_id: number;
      file_path: string;
      is_ambiguous: boolean;
      match_count: number;
    }>('SELECT * FROM find_component_by_name($1)', [componentName]);

    return result.rows.map(r => ({
      componentId: r.component_id,
      fileId: r.file_id,
      filePath: r.file_path,
      isAmbiguous: r.is_ambiguous,
      matchCount: r.match_count,
    }));
  }

  /**
   * Resolve component by import path from a specific file
   */
  async resolveComponentByImport(
    fromFileId: number,
    componentName: string
  ): Promise<ComponentMatch | null> {
    const result = await query<{
      component_id: number;
      file_id: number;
      file_path: string;
      resolution_method: string;
      confidence: number;
    }>('SELECT * FROM resolve_component_by_import($1, $2)', [fromFileId, componentName]);

    if (result.rows.length === 0) {
      return null;
    }

    const r = result.rows[0]!;
    return {
      componentId: r.component_id,
      fileId: r.file_id,
      filePath: r.file_path,
      isAmbiguous: false,
      matchCount: 1,
    };
  }

  /**
   * List all possible matches for a component (for debugging/reporting)
   */
  async listComponentMatches(
    componentName: string,
    fromFileId?: number
  ): Promise<Array<{
    componentId: number;
    fileId: number;
    filePath: string;
    isImported: boolean;
    importPath: string | null;
  }>> {
    const result = await query<{
      component_id: number;
      file_id: number;
      file_path: string;
      is_imported: boolean;
      import_path: string | null;
    }>('SELECT * FROM list_component_matches($1, $2)', [componentName, fromFileId ?? null]);

    return result.rows.map(r => ({
      componentId: r.component_id,
      fileId: r.file_id,
      filePath: r.file_path,
      isImported: r.is_imported,
      importPath: r.import_path,
    }));
  }

  // ===========================================================================
  // RENDER EDGE RESOLUTION
  // ===========================================================================

  /**
   * Resolve all unresolved render edges
   */
  async resolveRenderEdges(): Promise<RenderEdgeResolution> {
    const result = await query<{
      resolved_count: number;
      ambiguous_count: number;
      external_count: number;
      unresolved_count: number;
    }>('SELECT * FROM resolve_render_edges()');

    const r = result.rows[0];
    if (!r) {
      return {
        resolvedCount: 0,
        ambiguousCount: 0,
        externalCount: 0,
        unresolvedCount: 0,
      };
    }

    return {
      resolvedCount: r.resolved_count,
      ambiguousCount: r.ambiguous_count,
      externalCount: r.external_count,
      unresolvedCount: r.unresolved_count,
    };
  }

  /**
   * Get unresolved render edges with context
   */
  async getUnresolvedRenderEdges(): Promise<Array<{
    edgeId: number;
    parentFile: string;
    parentComponent: string | null;
    childName: string;
    possibleMatches: number;
    resolutionNotes: string | null;
    confidence: number | null;
  }>> {
    const result = await query<{
      edge_id: number;
      parent_file: string;
      parent_component: string | null;
      child_name: string;
      possible_matches: number;
      resolution_notes: string | null;
      confidence: number | null;
    }>('SELECT * FROM get_unresolved_render_edges()');

    return result.rows.map(r => ({
      edgeId: r.edge_id,
      parentFile: r.parent_file,
      parentComponent: r.parent_component,
      childName: r.child_name,
      possibleMatches: r.possible_matches,
      resolutionNotes: r.resolution_notes,
      confidence: r.confidence,
    }));
  }

  // ===========================================================================
  // STATE FLOW CHAINS
  // ===========================================================================

  /**
   * Build state flow chains from state_usage_v4 data
   */
  async buildStateFlowChains(): Promise<StateFlowChainResult> {
    const result = await query<{
      chains_created: number;
      steps_created: number;
      unresolved_flows: number;
    }>('SELECT * FROM build_state_flow_chains()');

    const r = result.rows[0];
    if (!r) {
      return {
        chainsCreated: 0,
        stepsCreated: 0,
        unresolvedFlows: 0,
      };
    }

    return {
      chainsCreated: r.chains_created,
      stepsCreated: r.steps_created,
      unresolvedFlows: r.unresolved_flows,
    };
  }

  /**
   * Get state flow chain for a specific state
   */
  async getStateFlowChain(filePath: string, stateName: string): Promise<StateFlowStep[]> {
    const result = await query<{
      chain_id: string;
      step_order: number;
      component_name: string | null;
      component_file: string | null;
      received_as: string | null;
      access_pattern: string | null;
      is_resolved: boolean;
      confidence: number;
    }>('SELECT * FROM get_state_flow_chain($1, $2)', [filePath, stateName]);

    return result.rows.map(r => ({
      chainId: r.chain_id,
      stepOrder: r.step_order,
      componentName: r.component_name,
      componentFile: r.component_file,
      receivedAs: r.received_as,
      accessPattern: r.access_pattern,
      isResolved: r.is_resolved,
      confidence: r.confidence,
    }));
  }

  /**
   * Find all consumers of a state by access pattern
   */
  async findStateConsumersByPattern(pattern: string): Promise<Array<{
    chainId: string;
    originState: string;
    originFile: string;
    consumerComponent: string | null;
    consumerFile: string | null;
    accessPattern: string | null;
    confidence: number;
  }>> {
    const result = await query<{
      chain_id: string;
      origin_state: string;
      origin_file: string;
      consumer_component: string | null;
      consumer_file: string | null;
      access_pattern: string | null;
      confidence: number;
    }>('SELECT * FROM find_state_consumers_by_pattern($1)', [pattern]);

    return result.rows.map(r => ({
      chainId: r.chain_id,
      originState: r.origin_state,
      originFile: r.origin_file,
      consumerComponent: r.consumer_component,
      consumerFile: r.consumer_file,
      accessPattern: r.access_pattern,
      confidence: r.confidence,
    }));
  }

  // ===========================================================================
  // CALL GRAPH RESOLUTION
  // ===========================================================================

  /**
   * Resolve call graph entries
   */
  async resolveCallGraph(): Promise<CallGraphResolution> {
    const result = await query<{
      resolved_count: number;
      external_count: number;
      unresolved_count: number;
    }>('SELECT * FROM resolve_call_graph()');

    const r = result.rows[0];
    if (!r) {
      return {
        resolvedCount: 0,
        externalCount: 0,
        unresolvedCount: 0,
      };
    }

    return {
      resolvedCount: r.resolved_count,
      externalCount: r.external_count,
      unresolvedCount: r.unresolved_count,
    };
  }

  // ===========================================================================
  // COMPLETENESS METRICS
  // ===========================================================================

  /**
   * Get relationship completeness metrics
   */
  async getMetrics(): Promise<RelationshipMetrics[]> {
    const result = await query<{
      metric_name: string;
      total_count: string;
      resolved_count: string;
      unresolved_count: string;
      external_count: string;
      resolution_rate: number | null;
      avg_confidence: number | null;
    }>('SELECT * FROM get_relationship_metrics()');

    return result.rows.map(r => ({
      metricName: r.metric_name,
      totalCount: parseInt(r.total_count, 10),
      resolvedCount: parseInt(r.resolved_count, 10),
      unresolvedCount: parseInt(r.unresolved_count, 10),
      externalCount: parseInt(r.external_count, 10),
      resolutionRate: r.resolution_rate ?? 0,
      avgConfidence: r.avg_confidence ?? 0,
    }));
  }

  /**
   * Get detailed unresolved relationships report
   */
  async getUnresolvedReport(): Promise<UnresolvedRelationship[]> {
    const result = await query<{
      relationship_type: string;
      source_file: string;
      source_entity: string | null;
      target_name: string;
      possible_matches: number;
      notes: string | null;
    }>('SELECT * FROM get_unresolved_relationships_report()');

    return result.rows.map(r => ({
      relationshipType: r.relationship_type as 'render' | 'call' | 'state_flow',
      sourceFile: r.source_file,
      sourceEntity: r.source_entity,
      targetName: r.target_name,
      possibleMatches: r.possible_matches,
      notes: r.notes,
    }));
  }

  /**
   * Count total unresolved relationships
   */
  async countUnresolved(): Promise<number> {
    const result = await query<{ count: string }>(`
      SELECT (
        (SELECT COUNT(*) FROM render_edges_v4 WHERE resolved = FALSE AND is_external = FALSE) +
        (SELECT COUNT(*) FROM call_graph WHERE resolved = FALSE AND is_external = FALSE) +
        (SELECT COUNT(*) FROM state_flow_chains WHERE component_id IS NULL AND step_order > 0)
      ) as count
    `);

    return parseInt(result.rows[0]?.count ?? '0', 10);
  }

  // ===========================================================================
  // ACCESS PATTERN ANALYSIS
  // ===========================================================================

  /**
   * Get all unique access patterns
   */
  async getAllAccessPatterns(): Promise<AccessPatternUsage[]> {
    const result = await query<{
      pattern: string;
      usage_count: string;
      files_count: string;
      example_state: string;
      example_file: string;
    }>('SELECT * FROM get_all_access_patterns()');

    return result.rows.map(r => ({
      pattern: r.pattern,
      usageCount: parseInt(r.usage_count, 10),
      filesCount: parseInt(r.files_count, 10),
      exampleState: r.example_state,
      exampleFile: r.example_file,
    }));
  }

  /**
   * Find all usages of a specific access pattern
   */
  async findAccessPatternUsages(pattern: string): Promise<Array<{
    filePath: string;
    componentName: string | null;
    stateName: string;
    hookType: string;
    lineNumber: number;
    confidence: number;
  }>> {
    const result = await query<{
      file_path: string;
      component_name: string | null;
      state_name: string;
      hook_type: string;
      line_number: number;
      confidence: number;
    }>('SELECT * FROM find_access_pattern_usages($1)', [pattern]);

    return result.rows.map(r => ({
      filePath: r.file_path,
      componentName: r.component_name,
      stateName: r.state_name,
      hookType: r.hook_type,
      lineNumber: r.line_number,
      confidence: r.confidence,
    }));
  }

  // ===========================================================================
  // UTILITY METHODS
  // ===========================================================================

  /**
   * Verify relationship completeness and return report
   */
  async verifyCompleteness(): Promise<{
    isComplete: boolean;
    metrics: RelationshipMetrics[];
    unresolvedCount: number;
    unresolvedSample: UnresolvedRelationship[];
    suggestions: string[];
  }> {
    const metrics = await this.getMetrics();
    const unresolvedCount = await this.countUnresolved();
    const unresolvedSample = (await this.getUnresolvedReport()).slice(0, 10);

    const suggestions: string[] = [];

    // Analyze metrics and generate suggestions
    for (const metric of metrics) {
      if (metric.resolutionRate < 0.8 && metric.unresolvedCount > 0) {
        suggestions.push(
          `${metric.metricName}: Only ${(metric.resolutionRate * 100).toFixed(1)}% resolved. ` +
          `${metric.unresolvedCount} items need attention.`
        );
      }
      if (metric.avgConfidence < 0.7) {
        suggestions.push(
          `${metric.metricName}: Average confidence is low (${(metric.avgConfidence * 100).toFixed(1)}%). ` +
          `Consider re-extracting low-confidence items.`
        );
      }
    }

    // Check for specific patterns in unresolved
    const renderUnresolved = unresolvedSample.filter(u => u.relationshipType === 'render');
    const callUnresolved = unresolvedSample.filter(u => u.relationshipType === 'call');

    if (renderUnresolved.some(u => u.possibleMatches > 1)) {
      suggestions.push(
        'Some render edges have multiple possible matches. ' +
        'Check import statements to disambiguate.'
      );
    }

    if (callUnresolved.length > 0) {
      const externalCalls = callUnresolved.filter(u => u.possibleMatches === 0);
      if (externalCalls.length > 0) {
        suggestions.push(
          `${externalCalls.length} call graph entries reference functions not in the codebase. ` +
          'These may be external library functions.'
        );
      }
    }

    const isComplete = unresolvedCount === 0;

    return {
      isComplete,
      metrics,
      unresolvedCount,
      unresolvedSample,
      suggestions,
    };
  }

  /**
   * Rebuild all relationships (clears and rebuilds)
   */
  async rebuild(): Promise<BuildResult> {
    logger.info('Rebuilding all relationships...');

    // Clear existing state flow chains (render edges are updated in place)
    await query('DELETE FROM state_flow_chains');

    // Reset resolution status
    await query(`
      UPDATE render_edges_v4 SET resolved = FALSE, resolution_confidence = NULL, resolution_notes = NULL
      WHERE is_external = FALSE
    `);
    await query('UPDATE call_graph SET resolved = FALSE WHERE is_external = FALSE');

    // Rebuild
    return this.buildAll();
  }
}

// =============================================================================
// SINGLETON AND EXPORTS
// =============================================================================

let builderInstance: RelationshipBuilder | null = null;

/**
 * Get the singleton relationship builder instance
 */
export function getRelationshipBuilder(): RelationshipBuilder {
  if (!builderInstance) {
    builderInstance = new RelationshipBuilder();
  }
  return builderInstance;
}

/**
 * Reset the singleton (for testing)
 */
export function resetRelationshipBuilder(): void {
  builderInstance = null;
}
