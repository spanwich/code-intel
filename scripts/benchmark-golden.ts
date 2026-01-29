#!/usr/bin/env npx tsx
/**
 * Golden Dataset Benchmark Runner
 *
 * Runs the qwen extraction prompt against the approved golden dataset
 * and measures accuracy against the human-approved ground truth.
 *
 * Usage:
 *   npx tsx scripts/benchmark-golden.ts [options]
 *
 * Options:
 *   --prompt-version <version>  Test a specific prompt version
 *   --verbose                   Show detailed failure information
 *   --json                      Output results as JSON
 *   --history                   Show benchmark history
 */

import 'dotenv/config';

import {
  runBenchmark,
  getBenchmarkHistory,
  getGoldenStats,
} from '../src/services/golden-dataset.js';
import { ensureOllamaReady } from '../src/services/ollama.js';
import { PROMPT_VERSION } from '../src/prompts/semantic-extraction.js';
import type { BenchmarkRunResult, BenchmarkFailure } from '../src/types/validation.js';

// =============================================================================
// CLI PARSING
// =============================================================================

interface Options {
  promptVersion?: string;
  verbose: boolean;
  json: boolean;
  history: boolean;
}

function parseArgs(): Options {
  const args = process.argv.slice(2);
  const options: Options = {
    verbose: false,
    json: false,
    history: false,
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    switch (arg) {
      case '--prompt-version':
        options.promptVersion = args[++i];
        break;
      case '--verbose':
      case '-v':
        options.verbose = true;
        break;
      case '--json':
        options.json = true;
        break;
      case '--history':
        options.history = true;
        break;
      case '--help':
      case '-h':
        printHelp();
        process.exit(0);
    }
  }

  return options;
}

function printHelp(): void {
  console.log(`
Golden Dataset Benchmark Runner

Runs qwen extraction against the approved golden dataset and measures accuracy.

Usage:
  npx tsx scripts/benchmark-golden.ts [options]

Options:
  --prompt-version <version>  Test a specific prompt version
  --verbose, -v               Show detailed failure information
  --json                      Output results as JSON
  --history                   Show benchmark history
  --help, -h                  Show this help message

Target: >= 90% accuracy

Examples:
  # Run benchmark with current prompt
  npx tsx scripts/benchmark-golden.ts

  # Show detailed failures
  npx tsx scripts/benchmark-golden.ts --verbose

  # Output as JSON for CI
  npx tsx scripts/benchmark-golden.ts --json

  # View history of benchmark runs
  npx tsx scripts/benchmark-golden.ts --history
`);
}

// =============================================================================
// OUTPUT FORMATTING
// =============================================================================

function printHeader(text: string): void {
  console.log('\n' + '='.repeat(60));
  console.log(text);
  console.log('='.repeat(60) + '\n');
}

function printProgress(bar: string, percentage: number, label: string): void {
  const filled = Math.floor(percentage / 5);
  const empty = 20 - filled;
  console.log(`${label.padEnd(15)} [${'#'.repeat(filled)}${'.'.repeat(empty)}] ${percentage.toFixed(1)}%`);
}

function formatResults(result: BenchmarkRunResult, verbose: boolean): void {
  printHeader('Golden Dataset Benchmark Results');

  // Summary
  console.log('Test Configuration:');
  console.log(`  qwen Model: ${result.qwenModel}`);
  console.log(`  Prompt Version: ${result.promptVersion}`);
  console.log(`  Files Tested: ${result.filesTested}`);
  console.log(`  Run At: ${result.runAt.toISOString()}`);

  console.log('\nAccuracy Scores:');
  printProgress('#', result.componentAccuracy, 'Components');
  printProgress('#', result.stateAccuracy, 'State');
  printProgress('#', result.effectAccuracy, 'Effects');
  printProgress('#', result.relationshipAccuracy, 'Relationships');

  console.log('\nOverall:');
  printProgress(result.passed ? '#' : '!', result.accuracyScore, 'ACCURACY');
  printProgress('#', result.completenessScore, 'Completeness');

  // Pass/Fail
  console.log('\n' + '-'.repeat(60));
  if (result.passed) {
    console.log('RESULT: PASSED (>= 90% accuracy)');
  } else {
    console.log('RESULT: FAILED (< 90% accuracy)');
    console.log(`Target: 90%, Actual: ${result.accuracyScore.toFixed(1)}%`);
  }
  console.log('-'.repeat(60));

  // Failures
  if (result.failures.length > 0) {
    console.log(`\nFailures: ${result.failures.length}`);

    if (verbose) {
      // Group failures by category
      const byCategory = new Map<string, BenchmarkFailure[]>();
      for (const f of result.failures) {
        const category = f.category;
        if (!byCategory.has(category)) {
          byCategory.set(category, []);
        }
        byCategory.get(category)!.push(f);
      }

      for (const [category, failures] of byCategory) {
        console.log(`\n  ${category.toUpperCase()} (${failures.length}):`);
        for (const f of failures.slice(0, 10)) {
          const filePart = f.file.split('/').slice(-2).join('/');
          console.log(`    - [${filePart}] ${f.issue}`);
          if (f.expected !== null) {
            console.log(`      Expected: ${JSON.stringify(f.expected)}`);
          }
          if (f.actual !== null) {
            console.log(`      Actual: ${JSON.stringify(f.actual)}`);
          }
        }
        if (failures.length > 10) {
          console.log(`    ... and ${failures.length - 10} more`);
        }
      }
    } else {
      // Just show counts by category
      const byCat: Record<string, number> = {};
      for (const f of result.failures) {
        byCat[f.category] = (byCat[f.category] ?? 0) + 1;
      }
      for (const [cat, count] of Object.entries(byCat)) {
        console.log(`  - ${cat}: ${count}`);
      }
      console.log('\n  Use --verbose to see failure details');
    }
  }

  console.log();
}

function formatHistory(runs: BenchmarkRunResult[]): void {
  printHeader('Benchmark History');

  if (runs.length === 0) {
    console.log('No benchmark runs yet.\n');
    return;
  }

  console.log('Last 10 benchmark runs:\n');

  // Table header
  console.log(
    'Date'.padEnd(12) +
    'Prompt'.padEnd(10) +
    'Files'.padEnd(7) +
    'Accuracy'.padEnd(10) +
    'Status'
  );
  console.log('-'.repeat(50));

  for (const run of runs) {
    const date = run.runAt.toISOString().split('T')[0];
    const version = run.promptVersion.slice(0, 8);
    const files = String(run.filesTested);
    const accuracy = `${run.accuracyScore.toFixed(1)}%`;
    const status = run.passed ? 'PASS' : 'FAIL';

    console.log(
      date!.padEnd(12) +
      version.padEnd(10) +
      files.padEnd(7) +
      accuracy.padEnd(10) +
      status
    );
  }

  // Trend
  if (runs.length >= 2) {
    const latest = runs[0]!.accuracyScore;
    const previous = runs[1]!.accuracyScore;
    const diff = latest - previous;
    const trend = diff > 0 ? `+${diff.toFixed(1)}%` : `${diff.toFixed(1)}%`;
    console.log(`\nTrend: ${trend} from previous run`);
  }

  console.log();
}

function formatJson(result: BenchmarkRunResult): void {
  console.log(JSON.stringify(result, null, 2));
}

// =============================================================================
// MAIN
// =============================================================================

async function main(): Promise<void> {
  const options = parseArgs();

  // Handle history command
  if (options.history) {
    const history = await getBenchmarkHistory(10);
    if (options.json) {
      console.log(JSON.stringify(history, null, 2));
    } else {
      formatHistory(history);
    }
    return;
  }

  // Check prerequisites
  if (!options.json) {
    printHeader('Golden Dataset Benchmark');
    console.log('Checking prerequisites...\n');
  }

  // Check Ollama
  const ollamaStatus = await ensureOllamaReady({ pullMissingModels: false });
  if (!ollamaStatus.available || !ollamaStatus.requiredModelsReady) {
    if (options.json) {
      console.log(JSON.stringify({
        error: 'Ollama not ready',
        missingModels: ollamaStatus.missingModels,
      }));
    } else {
      console.error('ERROR: Ollama is not ready.');
      console.error(`Missing models: ${ollamaStatus.missingModels.join(', ')}`);
    }
    process.exit(1);
  }
  if (!options.json) {
    console.log('Ollama: OK');
  }

  // Check golden dataset
  const stats = await getGoldenStats();
  if (stats.approvedEntries === 0) {
    if (options.json) {
      console.log(JSON.stringify({
        error: 'No approved entries in golden dataset',
        totalEntries: stats.totalEntries,
        approvedEntries: stats.approvedEntries,
      }));
    } else {
      console.error('ERROR: No approved entries in golden dataset.');
      console.error('Run "npx tsx scripts/build-golden.ts add <path>" to add files.');
      console.error('Run "npx tsx scripts/build-golden.ts review" to approve entries.');
    }
    process.exit(1);
  }
  if (!options.json) {
    console.log(`Golden Dataset: ${stats.approvedEntries} approved entries`);
    console.log(`Prompt Version: ${options.promptVersion ?? PROMPT_VERSION}`);
    console.log('\nRunning benchmark...\n');
  }

  // Run benchmark
  const result = await runBenchmark({
    promptVersion: options.promptVersion,
    approvedOnly: true,
  });

  // Output results
  if (options.json) {
    formatJson(result);
  } else {
    formatResults(result, options.verbose);
  }

  // Exit with appropriate code
  process.exit(result.passed ? 0 : 1);
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});
