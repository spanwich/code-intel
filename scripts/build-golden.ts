#!/usr/bin/env npx tsx
/**
 * Golden Dataset Builder - Interactive CLI
 *
 * This script helps build the golden dataset by:
 * 1. Finding candidate files from the indexed codebase
 * 2. Running qwen extraction on selected files
 * 3. Optionally running Claude validation
 * 4. Allowing human review and approval
 *
 * Usage:
 *   npx tsx scripts/build-golden.ts [command] [options]
 *
 * Commands:
 *   find     - Find candidate files for the golden dataset
 *   add      - Add a file to the golden dataset
 *   list     - List current golden dataset entries
 *   review   - Review and approve pending entries
 *   stats    - Show golden dataset statistics
 */

import { createInterface } from 'readline';
import { readFile } from 'fs/promises';
import { resolve } from 'path';
import 'dotenv/config';

import {
  findCandidateFiles,
  addToGoldenDataset,
  getGoldenDataset,
  getGoldenEntry,
  approveGoldenEntry,
  processFileForGolden,
  getGoldenStats,
  removeFromGoldenDataset,
} from '../src/services/golden-dataset.js';
import { ensureOllamaReady } from '../src/services/ollama.js';
import { checkClaudeAvailability } from '../src/services/claude-client.js';
import { PROMPT_VERSION } from '../src/prompts/semantic-extraction.js';
import type { SemanticExtraction } from '../src/types/validation.js';

// =============================================================================
// CLI HELPERS
// =============================================================================

const rl = createInterface({
  input: process.stdin,
  output: process.stdout,
});

function prompt(question: string): Promise<string> {
  return new Promise((resolve) => {
    rl.question(question, resolve);
  });
}

async function confirm(question: string): Promise<boolean> {
  const answer = await prompt(`${question} (y/n): `);
  return answer.toLowerCase() === 'y' || answer.toLowerCase() === 'yes';
}

function printHeader(text: string): void {
  console.log('\n' + '='.repeat(60));
  console.log(text);
  console.log('='.repeat(60) + '\n');
}

function printTable(headers: string[], rows: string[][]): void {
  // Calculate column widths
  const widths = headers.map((h, i) => {
    const maxDataWidth = Math.max(...rows.map(r => (r[i] ?? '').length));
    return Math.max(h.length, maxDataWidth);
  });

  // Print header
  console.log(headers.map((h, i) => h.padEnd(widths[i]!)).join(' | '));
  console.log(widths.map(w => '-'.repeat(w)).join('-+-'));

  // Print rows
  for (const row of rows) {
    console.log(row.map((c, i) => (c ?? '').padEnd(widths[i]!)).join(' | '));
  }
}

// =============================================================================
// COMMANDS
// =============================================================================

async function commandFind(): Promise<void> {
  printHeader('Finding Candidate Files');

  console.log('Searching for files with complex patterns...\n');

  // Find files with different criteria
  const stateHeavy = await findCandidateFiles(process.cwd(), {
    minStateHooks: 2,
    maxLineCount: 500,
  });

  const effectHeavy = await findCandidateFiles(process.cwd(), {
    minEffectHooks: 2,
    maxLineCount: 500,
  });

  const componentHeavy = await findCandidateFiles(process.cwd(), {
    minComponents: 2,
    maxLineCount: 500,
  });

  // Combine and deduplicate
  const allCandidates = new Map<string, typeof stateHeavy[0]>();
  for (const file of [...stateHeavy, ...effectHeavy, ...componentHeavy]) {
    if (!allCandidates.has(file.path) || allCandidates.get(file.path)!.score < file.score) {
      allCandidates.set(file.path, file);
    }
  }

  // Sort by score and take top 50
  const sorted = [...allCandidates.values()].sort((a, b) => b.score - a.score).slice(0, 50);

  console.log(`Found ${sorted.length} candidate files:\n`);

  printTable(
    ['#', 'Path', 'LOC', 'Comp', 'State', 'Effect', 'Score'],
    sorted.map((f, i) => [
      String(i + 1),
      f.relativePath.slice(0, 50),
      String(f.loc),
      String(f.components),
      String(f.stateHooks),
      String(f.effectHooks),
      f.score.toFixed(1),
    ])
  );

  console.log('\nTo add a file to the golden dataset:');
  console.log('  npx tsx scripts/build-golden.ts add <path>\n');
}

async function commandAdd(filePath: string): Promise<void> {
  printHeader(`Adding File to Golden Dataset`);

  const fullPath = resolve(filePath);
  console.log(`File: ${fullPath}\n`);

  // Check Ollama
  console.log('Checking Ollama availability...');
  const ollamaStatus = await ensureOllamaReady({ pullMissingModels: false });
  if (!ollamaStatus.available || !ollamaStatus.requiredModelsReady) {
    console.error('ERROR: Ollama is not ready. Make sure Ollama is running and models are pulled.');
    console.error(`Missing models: ${ollamaStatus.missingModels.join(', ')}`);
    process.exit(1);
  }
  console.log('Ollama: OK\n');

  // Check Claude (optional)
  const claudeAvailable = await checkClaudeAvailability();
  if (claudeAvailable.available) {
    console.log('Claude API: Available (will run validation)\n');
  } else {
    console.log(`Claude API: Not available (${claudeAvailable.error})`);
    console.log('Continuing without Claude validation...\n');
  }

  // Read file
  let content: string;
  try {
    content = await readFile(fullPath, 'utf-8');
  } catch (error) {
    console.error(`ERROR: Could not read file: ${fullPath}`);
    process.exit(1);
  }

  console.log(`File size: ${content.length} bytes`);
  console.log(`Lines: ${content.split('\n').length}\n`);

  // Run extraction
  console.log('Running qwen extraction...');
  const result = await processFileForGolden(fullPath, {
    runClaudeValidation: claudeAvailable.available,
  });

  if (!result.success || !result.extraction) {
    console.error(`\nERROR: Extraction failed: ${result.error}`);
    process.exit(1);
  }

  console.log('Extraction complete!\n');

  // Show extraction summary
  const ext = result.extraction;
  console.log('Extraction Summary:');
  console.log(`  Summary: ${ext.summary}`);
  console.log(`  Chunks: ${ext.chunks.length}`);
  console.log(`  State hooks: ${ext.stateUsage.length}`);
  console.log(`  Effects: ${ext.effects.length}`);
  console.log(`  Renders: ${ext.renders.length}`);
  console.log(`  Calls: ${ext.calls.length}`);
  console.log(`  Uncertainties: ${ext.uncertainties.length}`);

  // Show Claude validation if available
  if (result.claudeValidation) {
    console.log('\nClaude Validation:');
    console.log(`  Valid: ${result.claudeValidation.isValid}`);
    console.log(`  Completeness: ${result.claudeValidation.completenessScore}%`);
    console.log(`  Accuracy: ${result.claudeValidation.accuracyScore}%`);
    console.log(`  Issues: ${result.claudeValidation.issues.length}`);

    if (result.claudeValidation.issues.length > 0) {
      console.log('\n  Issues found:');
      for (const issue of result.claudeValidation.issues.slice(0, 5)) {
        console.log(`    - [${issue.severity}] ${issue.type}: ${issue.description}`);
      }
    }
  }

  // Confirm adding to dataset
  const shouldAdd = await confirm('\nAdd this extraction to the golden dataset?');
  if (!shouldAdd) {
    console.log('Cancelled.');
    process.exit(0);
  }

  // Determine ground truth
  let groundTruth: SemanticExtraction;
  if (result.claudeValidation?.correctedExtraction) {
    const useCorrected = await confirm('Use Claude\'s corrected extraction as ground truth?');
    groundTruth = useCorrected ? result.claudeValidation.correctedExtraction : ext;
  } else {
    groundTruth = ext;
  }

  // Add to dataset
  const id = await addToGoldenDataset(fullPath, content, ext, groundTruth, {
    claudeValidation: result.claudeValidation,
    claudeCorrections: result.claudeValidation?.correctedExtraction ?? undefined,
    claudeModel: 'claude-sonnet-4-20250514',
  });

  console.log(`\nAdded to golden dataset with ID: ${id}`);
  console.log('Note: Entry is NOT yet approved. Run "review" command to approve.');
}

async function commandList(): Promise<void> {
  printHeader('Golden Dataset Entries');

  const entries = await getGoldenDataset();

  if (entries.length === 0) {
    console.log('No entries in golden dataset yet.');
    console.log('Use "add" command to add files.\n');
    return;
  }

  printTable(
    ['ID', 'Path', 'Approved', 'Prompt Ver', 'Chunks', 'State', 'Effects'],
    entries.map(e => [
      String(e.id),
      e.filePath.split('/').slice(-2).join('/'),
      e.humanApproved ? 'YES' : 'no',
      e.qwenPromptVersion,
      String(e.groundTruth.chunks.length),
      String(e.groundTruth.stateUsage.length),
      String(e.groundTruth.effects.length),
    ])
  );

  console.log(`\nTotal: ${entries.length} entries`);
  console.log(`Approved: ${entries.filter(e => e.humanApproved).length}`);
  console.log(`Pending: ${entries.filter(e => !e.humanApproved).length}\n`);
}

async function commandReview(): Promise<void> {
  printHeader('Review Pending Entries');

  const entries = await getGoldenDataset();
  const pending = entries.filter(e => !e.humanApproved);

  if (pending.length === 0) {
    console.log('No pending entries to review.\n');
    return;
  }

  console.log(`Found ${pending.length} pending entries.\n`);

  for (const entry of pending) {
    console.log('-'.repeat(60));
    console.log(`ID: ${entry.id}`);
    console.log(`Path: ${entry.filePath}`);
    console.log(`Prompt Version: ${entry.qwenPromptVersion}`);
    console.log('\nGround Truth Summary:');
    console.log(`  Summary: ${entry.groundTruth.summary}`);
    console.log(`  Chunks: ${entry.groundTruth.chunks.length}`);
    console.log(`  State: ${entry.groundTruth.stateUsage.length}`);
    console.log(`  Effects: ${entry.groundTruth.effects.length}`);
    console.log(`  Renders: ${entry.groundTruth.renders.length}`);

    if (entry.claudeValidation) {
      console.log('\nClaude Validation:');
      console.log(`  Valid: ${entry.claudeValidation.isValid}`);
      console.log(`  Completeness: ${entry.claudeValidation.completenessScore}%`);
      console.log(`  Accuracy: ${entry.claudeValidation.accuracyScore}%`);
    }

    console.log('\nChunks:');
    for (const chunk of entry.groundTruth.chunks.slice(0, 5)) {
      console.log(`  - [${chunk.chunkType}] ${chunk.name ?? '(anonymous)'} (lines ${chunk.startLine}-${chunk.endLine})`);
    }
    if (entry.groundTruth.chunks.length > 5) {
      console.log(`  ... and ${entry.groundTruth.chunks.length - 5} more`);
    }

    console.log('\nState Usage:');
    for (const state of entry.groundTruth.stateUsage) {
      console.log(`  - ${state.hookType}: ${state.stateName} (confidence: ${state.confidence.toFixed(2)})`);
    }

    console.log();
    const action = await prompt('Action: (a)pprove, (s)kip, (d)elete, (q)uit: ');

    switch (action.toLowerCase()) {
      case 'a':
      case 'approve':
        const notes = await prompt('Notes (optional): ');
        const approver = await prompt('Your name: ');
        await approveGoldenEntry(entry.id!, entry.groundTruth, approver || 'anonymous', notes || undefined);
        console.log('Approved!\n');
        break;

      case 'd':
      case 'delete':
        const confirmDelete = await confirm('Are you sure you want to delete this entry?');
        if (confirmDelete) {
          await removeFromGoldenDataset(entry.id!);
          console.log('Deleted.\n');
        }
        break;

      case 'q':
      case 'quit':
        console.log('Exiting review.\n');
        return;

      default:
        console.log('Skipped.\n');
    }
  }

  console.log('Review complete!\n');
}

async function commandStats(): Promise<void> {
  printHeader('Golden Dataset Statistics');

  const stats = await getGoldenStats();

  console.log('Dataset:');
  console.log(`  Total entries: ${stats.totalEntries}`);
  console.log(`  Approved: ${stats.approvedEntries}`);
  console.log(`  Pending: ${stats.pendingEntries}`);
  console.log(`  Current prompt version: ${stats.latestPromptVersion}`);

  console.log('\nLatest Benchmark:');
  if (stats.latestBenchmarkScore !== null) {
    console.log(`  Accuracy: ${stats.latestBenchmarkScore.toFixed(1)}%`);
    console.log(`  Status: ${stats.benchmarkPassed ? 'PASSED' : 'FAILED'}`);
  } else {
    console.log('  No benchmark runs yet.');
  }

  // Target
  console.log('\nTarget:');
  console.log('  Approved entries: 25-30');
  console.log('  Accuracy: >= 90%');

  const entriesProgress = Math.min(100, (stats.approvedEntries / 25) * 100);
  const accuracyProgress = stats.latestBenchmarkScore !== null
    ? Math.min(100, (stats.latestBenchmarkScore / 90) * 100)
    : 0;

  console.log(`\nProgress to targets:`);
  console.log(`  Entries: [${'#'.repeat(Math.floor(entriesProgress / 5))}${'.'.repeat(20 - Math.floor(entriesProgress / 5))}] ${entriesProgress.toFixed(0)}%`);
  console.log(`  Accuracy: [${'#'.repeat(Math.floor(accuracyProgress / 5))}${'.'.repeat(20 - Math.floor(accuracyProgress / 5))}] ${accuracyProgress.toFixed(0)}%`);

  console.log();
}

async function commandHelp(): Promise<void> {
  console.log(`
Golden Dataset Builder

Commands:
  find              Find candidate files for the golden dataset
  add <path>        Add a file to the golden dataset
  list              List current golden dataset entries
  review            Review and approve pending entries
  stats             Show golden dataset statistics
  help              Show this help message

Workflow:
  1. Run "find" to discover candidate files
  2. Run "add <path>" to extract and add files
  3. Run "review" to approve entries
  4. Run "npx tsx scripts/benchmark-golden.ts" to measure accuracy

Target: 25-30 approved entries with >90% accuracy
`);
}

// =============================================================================
// MAIN
// =============================================================================

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args[0] || 'help';

  try {
    switch (command) {
      case 'find':
        await commandFind();
        break;

      case 'add':
        if (!args[1]) {
          console.error('ERROR: Missing file path');
          console.error('Usage: npx tsx scripts/build-golden.ts add <path>');
          process.exit(1);
        }
        await commandAdd(args[1]);
        break;

      case 'list':
        await commandList();
        break;

      case 'review':
        await commandReview();
        break;

      case 'stats':
        await commandStats();
        break;

      case 'help':
      default:
        await commandHelp();
    }
  } catch (error) {
    console.error('Error:', error);
    process.exit(1);
  } finally {
    rl.close();
  }
}

main().catch(console.error);
