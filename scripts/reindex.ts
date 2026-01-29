#!/usr/bin/env npx tsx
/**
 * V4 Reindex CLI
 *
 * Multi-pass indexing with checkpoint/resume support.
 *
 * Usage:
 *   npx tsx scripts/reindex.ts [options]
 *
 * Options:
 *   --file <path>              Index a single file only
 *   --force                    Force reindex even if files unchanged
 *   --skip-semantic            Skip semantic extraction (Pass 2)
 *   --skip-claude-validation   Skip Claude validation (Pass 3)
 *   --skip-relationships       Skip relationship building (Pass 4)
 *   --resume                   Resume from existing checkpoint
 *   --clear-checkpoint         Clear existing checkpoint and start fresh
 *   --status                   Show checkpoint status
 *   --help                     Show this help message
 */

import { access, readFile, unlink } from 'fs/promises';
import 'dotenv/config';

import {
  indexProjectV4,
  type IndexOptions,
  type IndexProgress,
  type IndexResult,
  type IndexingCheckpoint,
} from '../src/services/indexer.js';

// =============================================================================
// CLI HELPERS
// =============================================================================

const CHECKPOINT_FILE = '.code-intel-checkpoint.json';

function printHeader(text: string): void {
  console.log('\n' + '='.repeat(60));
  console.log(text);
  console.log('='.repeat(60) + '\n');
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60000);
  const seconds = Math.floor((ms % 60000) / 1000);
  return `${minutes}m ${seconds}s`;
}

function formatPhase(phase: string): string {
  switch (phase) {
    case 'ast': return 'Pass 1: AST Parsing';
    case 'semantic': return 'Pass 2: Semantic Extraction';
    case 'validation': return 'Pass 3: Claude Validation';
    case 'relationships': return 'Pass 4: Relationship Building';
    case 'complete': return 'Complete';
    default: return phase;
  }
}

function printProgress(progress: IndexProgress): void {
  const bar = createProgressBar(progress.percentComplete, 30);
  const phase = formatPhase(progress.phase);
  const fileName = progress.currentFile.split('/').slice(-2).join('/');

  // Use carriage return to overwrite line
  process.stdout.write(`\r${phase}: ${bar} ${progress.percentComplete.toFixed(1)}% [${progress.current}/${progress.total}] ${fileName.padEnd(40).slice(0, 40)}`);
}

function createProgressBar(percent: number, width: number): string {
  const filled = Math.floor((percent / 100) * width);
  const empty = width - filled;
  return '[' + '#'.repeat(filled) + '.'.repeat(empty) + ']';
}

async function loadCheckpoint(): Promise<IndexingCheckpoint | null> {
  try {
    await access(CHECKPOINT_FILE);
    const content = await readFile(CHECKPOINT_FILE, 'utf-8');
    return JSON.parse(content) as IndexingCheckpoint;
  } catch {
    return null;
  }
}

async function clearCheckpoint(): Promise<void> {
  try {
    await unlink(CHECKPOINT_FILE);
    console.log('Checkpoint cleared.');
  } catch {
    console.log('No checkpoint to clear.');
  }
}

// =============================================================================
// COMMANDS
// =============================================================================

async function showStatus(): Promise<void> {
  printHeader('Checkpoint Status');

  const checkpoint = await loadCheckpoint();

  if (!checkpoint) {
    console.log('No checkpoint found. No indexing in progress.\n');
    return;
  }

  console.log('Checkpoint Details:');
  console.log(`  Phase: ${formatPhase(checkpoint.phase)}`);
  console.log(`  Started: ${checkpoint.startedAt}`);
  console.log(`  Last Updated: ${checkpoint.lastUpdated}`);
  console.log(`  Current File: ${checkpoint.currentFile ?? '(none)'}`);
  console.log('');
  console.log('Progress:');
  console.log(`  Total Files: ${checkpoint.stats.totalFiles}`);
  console.log(`  AST Completed: ${checkpoint.stats.astCompleted}`);
  console.log(`  Semantic Completed: ${checkpoint.stats.semanticCompleted}`);
  console.log(`  Validation Completed: ${checkpoint.stats.validationCompleted}`);
  console.log(`  Completed Files: ${checkpoint.completedFiles.length}`);
  console.log('');
  console.log('Options:');
  console.log(`  Skip Semantic: ${checkpoint.options.skipSemantic ?? false}`);
  console.log(`  Skip Claude Validation: ${checkpoint.options.skipClaudeValidation ?? false}`);
  console.log(`  Skip Relationships: ${checkpoint.options.skipRelationships ?? false}`);
  console.log(`  Force: ${checkpoint.options.force ?? false}`);

  if (checkpoint.errors.length > 0) {
    console.log('');
    console.log(`Errors (${checkpoint.errors.length}):`);
    for (const err of checkpoint.errors.slice(0, 10)) {
      console.log(`  - ${err.file}: ${err.error}`);
    }
    if (checkpoint.errors.length > 10) {
      console.log(`  ... and ${checkpoint.errors.length - 10} more`);
    }
  }

  console.log('');
  console.log('To resume: npx tsx scripts/reindex.ts --resume');
  console.log('To start fresh: npx tsx scripts/reindex.ts --clear-checkpoint');
  console.log('');
}

async function runIndex(options: IndexOptions): Promise<void> {
  printHeader('V4 Multi-Pass Indexing');

  console.log('Options:');
  console.log(`  Force: ${options.force ?? false}`);
  console.log(`  Skip Semantic: ${options.skipSemantic ?? false}`);
  console.log(`  Skip Claude Validation: ${options.skipClaudeValidation ?? false}`);
  console.log(`  Skip Relationships: ${options.skipRelationships ?? false}`);
  if (options.singleFile) {
    console.log(`  Single File: ${options.singleFile}`);
  }
  console.log('');

  // Check for existing checkpoint
  const existingCheckpoint = await loadCheckpoint();
  if (existingCheckpoint && !options.singleFile) {
    console.log('Found existing checkpoint.');
    console.log(`  Phase: ${formatPhase(existingCheckpoint.phase)}`);
    console.log(`  Progress: ${existingCheckpoint.completedFiles.length}/${existingCheckpoint.stats.totalFiles} files`);
    console.log('');
    console.log('Resuming from checkpoint...');
  }

  let lastPhase: string | null = null;
  const startTime = Date.now();

  try {
    const result = await indexProjectV4({
      ...options,
      onProgress: (progress) => {
        // Print new phase header
        if (progress.phase !== lastPhase) {
          if (lastPhase !== null) {
            console.log(''); // New line after previous phase
          }
          console.log('');
          console.log(formatPhase(progress.phase) + ':');
          lastPhase = progress.phase;
        }

        printProgress(progress);
      },
    });

    console.log('\n'); // Final newline after progress

    printResults(result);
  } catch (error) {
    console.log('\n');
    console.error('Indexing failed:', error instanceof Error ? error.message : error);
    console.log('');
    console.log('Checkpoint saved. Run with --resume to continue.');
    process.exit(1);
  }
}

function printResults(result: IndexResult): void {
  printHeader('Indexing Results');

  console.log('Summary:');
  console.log(`  Files Indexed: ${result.indexed}`);
  console.log(`  Files Skipped: ${result.skipped}`);
  console.log(`  Components Found: ${result.components_found}`);
  console.log(`  Functions Found: ${result.functions_found}`);
  console.log(`  Types Found: ${result.types_found}`);
  console.log(`  Imports Found: ${result.imports_found}`);
  console.log('');
  console.log('V4 Passes:');
  console.log(`  Semantic Extracted: ${result.semantic_extracted}`);
  console.log(`  Validated: ${result.validated}`);
  console.log(`  Relationships Built: ${result.relationships_built}`);
  console.log('');
  console.log('Timing:');
  console.log(`  Total Duration: ${formatDuration(result.duration_ms)}`);
  console.log(`  AST Pass: ${formatDuration(result.phases.ast_ms)}`);
  console.log(`  Semantic Pass: ${formatDuration(result.phases.semantic_ms)}`);
  console.log(`  Validation Pass: ${formatDuration(result.phases.validation_ms)}`);
  console.log(`  Relationships Pass: ${formatDuration(result.phases.relationships_ms)}`);

  if (result.errors.length > 0) {
    console.log('');
    console.log(`Errors (${result.errors.length}):`);
    for (const err of result.errors.slice(0, 10)) {
      console.log(`  - ${err.path}: ${err.error}`);
    }
    if (result.errors.length > 10) {
      console.log(`  ... and ${result.errors.length - 10} more`);
    }
  }

  console.log('');
}

function showHelp(): void {
  console.log(`
V4 Reindex CLI - Multi-pass indexing with checkpoint/resume

Usage:
  npx tsx scripts/reindex.ts [options]

Options:
  --file <path>              Index a single file only
  --force                    Force reindex even if files unchanged
  --skip-semantic            Skip Pass 2: Semantic Extraction (qwen)
  --skip-claude-validation   Skip Pass 3: Claude API Validation
  --skip-relationships       Skip Pass 4: Relationship Building
  --resume                   Resume from existing checkpoint
  --clear-checkpoint         Clear existing checkpoint and start fresh
  --status                   Show checkpoint status
  --help                     Show this help message

Examples:
  # Full V4 index
  npx tsx scripts/reindex.ts

  # Quick index (AST only)
  npx tsx scripts/reindex.ts --skip-semantic --skip-relationships

  # Index without Claude API (saves cost)
  npx tsx scripts/reindex.ts --skip-claude-validation

  # Force full reindex
  npx tsx scripts/reindex.ts --force

  # Index single file
  npx tsx scripts/reindex.ts --file src/components/UserProfile.tsx

  # Resume interrupted index
  npx tsx scripts/reindex.ts --resume

  # Check current progress
  npx tsx scripts/reindex.ts --status

Passes:
  Pass 1 (AST):           Structural metadata extraction via ts-morph
  Pass 2 (Semantic):      AI-powered semantic extraction via qwen
  Pass 3 (Validation):    Accuracy validation via Claude API
  Pass 4 (Relationships): Cross-file relationship resolution

Checkpoint:
  Progress is saved every 10 files to ${CHECKPOINT_FILE}
  If interrupted, run with --resume to continue from last checkpoint
`);
}

// =============================================================================
// MAIN
// =============================================================================

async function main(): Promise<void> {
  const args = process.argv.slice(2);

  // Parse arguments
  const options: IndexOptions = {};
  let showHelpFlag = false;
  let showStatusFlag = false;
  let clearCheckpointFlag = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];

    switch (arg) {
      case '--help':
      case '-h':
        showHelpFlag = true;
        break;

      case '--status':
        showStatusFlag = true;
        break;

      case '--clear-checkpoint':
        clearCheckpointFlag = true;
        break;

      case '--file':
        options.singleFile = args[++i];
        break;

      case '--force':
        options.force = true;
        break;

      case '--skip-semantic':
        options.skipSemantic = true;
        break;

      case '--skip-claude-validation':
        options.skipClaudeValidation = true;
        break;

      case '--skip-relationships':
        options.skipRelationships = true;
        break;

      case '--resume':
        // Resume is the default behavior when checkpoint exists
        // This flag is just for explicitness
        break;

      default:
        if (arg.startsWith('-')) {
          console.error(`Unknown option: ${arg}`);
          showHelp();
          process.exit(1);
        }
    }
  }

  // Handle commands
  if (showHelpFlag) {
    showHelp();
    return;
  }

  if (clearCheckpointFlag) {
    await clearCheckpoint();
    return;
  }

  if (showStatusFlag) {
    await showStatus();
    return;
  }

  // Run index
  await runIndex(options);
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});
