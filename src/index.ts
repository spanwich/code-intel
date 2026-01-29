#!/usr/bin/env node
/**
 * Next.js Code Intelligence MCP Server
 * 
 * Entry point that handles both CLI commands and MCP server mode.
 * 
 * Usage:
 *   code-intel server        # Start MCP server (stdio mode)
 *   code-intel reindex       # Reindex files
 *   code-intel status        # Show index status
 *   code-intel search <q>    # Search the index
 *   code-intel check         # Run analysis checks
 */

import { Command } from 'commander';
import { config } from 'dotenv';

// Load environment variables
config();

const program = new Command();

program
  .name('code-intel')
  .description('Next.js Code Intelligence MCP Server')
  .version('2.0.0');

// Server command - Start MCP server
program
  .command('server')
  .description('Start the MCP server in stdio mode')
  .action(async () => {
    // TODO: Implement in Phase 1
    const { startServer } = await import('./server.js');
    await startServer();
  });

// Reindex command
program
  .command('reindex [paths...]')
  .description('Reindex files or directories')
  .option('-a, --all', 'Full project reindex')
  .option('-f, --force', 'Force reindex even if unchanged')
  .option('--no-embeddings', 'Skip embedding generation')
  .action(async (paths: string[], options) => {
    const { indexProject, indexDirectory, indexFiles } = await import('./services/indexer.js');

    if (options.noEmbeddings) {
      process.env['GENERATE_EMBEDDINGS'] = 'false';
    }

    let result;

    if (options.all || paths.length === 0) {
      console.log('Starting full project reindex...');
      result = await indexProject({ force: options.force });
    } else if (paths.length === 1) {
      const path = paths[0]!;
      // Check if it's a file or directory
      const { stat } = await import('fs/promises');
      try {
        const stats = await stat(path);
        if (stats.isDirectory()) {
          console.log(`Reindexing directory: ${path}`);
          result = await indexDirectory(path, { force: options.force });
        } else {
          console.log(`Reindexing file: ${path}`);
          result = await indexFiles([path], { force: options.force });
        }
      } catch {
        // Assume it's a relative path
        console.log(`Reindexing: ${path}`);
        result = await indexFiles([path], { force: options.force });
      }
    } else {
      console.log(`Reindexing ${paths.length} files...`);
      result = await indexFiles(paths, { force: options.force });
    }

    console.log('\nReindex complete:');
    console.log(`  Indexed: ${result.indexed}`);
    console.log(`  Skipped: ${result.skipped}`);
    console.log(`  Components: ${result.components_found}`);
    console.log(`  Functions: ${result.functions_found}`);
    console.log(`  Types: ${result.types_found}`);
    console.log(`  Imports: ${result.imports_found}`);
    console.log(`  Duration: ${result.duration_ms}ms`);

    if (result.errors.length > 0) {
      console.log(`  Errors: ${result.errors.length}`);
      for (const err of result.errors.slice(0, 5)) {
        console.log(`    - ${err.path}: ${err.error}`);
      }
      if (result.errors.length > 5) {
        console.log(`    ... and ${result.errors.length - 5} more`);
      }
    }

    process.exit(0);
  });

// Status command
program
  .command('status')
  .description('Show index status')
  .option('--json', 'Output as JSON')
  .action(async (options) => {
    const { getIndexStats, getMetadata } = await import('./db/queries/files.js');
    const { getOllamaService } = await import('./services/ollama.js');

    try {
      const stats = await getIndexStats();
      const lastFullIndex = await getMetadata('last_full_index');
      const schemaVersion = await getMetadata('schema_version');

      // Check Ollama status
      const ollama = getOllamaService();
      const ollamaHealth = await ollama.checkHealth();

      if (options.json) {
        console.log(JSON.stringify({
          stats,
          lastFullIndex,
          schemaVersion,
          ollama: {
            available: ollamaHealth.available,
            models: ollamaHealth.models,
            error: ollamaHealth.error,
          },
          workspace: process.env['WORKSPACE'] || '/workspace',
        }, null, 2));
      } else {
        console.log('Code Intelligence Index Status');
        console.log('==============================\n');

        console.log('Database Statistics:');
        console.log(`  Files:       ${stats.total_files.toLocaleString()}`);
        console.log(`  Components:  ${stats.total_components.toLocaleString()} (${stats.server_components} server, ${stats.client_components} client)`);
        console.log(`  Functions:   ${stats.total_functions.toLocaleString()}`);
        console.log(`  Types:       ${stats.total_types.toLocaleString()}`);
        console.log(`  Imports:     ${stats.total_imports.toLocaleString()}`);
        console.log(`  Embeddings:  ${stats.total_embeddings.toLocaleString()}`);
        console.log(`  Issues:      ${stats.total_issues.toLocaleString()}`);

        console.log('\nMetadata:');
        console.log(`  Schema Version:  ${schemaVersion || 'unknown'}`);
        console.log(`  Last Full Index: ${lastFullIndex || 'never'}`);
        console.log(`  Workspace:       ${process.env['WORKSPACE'] || '/workspace'}`);

        console.log('\nOllama Status:');
        console.log(`  Available: ${ollamaHealth.available ? 'Yes' : 'No'}`);
        if (ollamaHealth.available) {
          console.log(`  Models:    ${ollamaHealth.models.join(', ')}`);
        } else {
          console.log(`  Error:     ${ollamaHealth.error}`);
        }
      }

      process.exit(0);
    } catch (err) {
      console.error('Failed to get status:', err instanceof Error ? err.message : err);
      process.exit(1);
    }
  });

// Search command
program
  .command('search <query>')
  .description('Search the index')
  .option('-t, --type <type>', 'Entity type (component, function, file)')
  .option('-m, --mode <mode>', 'Search mode (semantic, text, fuzzy)', 'text')
  .option('-l, --limit <n>', 'Max results', '10')
  .action(async (query: string, options) => {
    // TODO: Implement in Phase 3
    console.log('Search command - not yet implemented');
    console.log('Query:', query);
    console.log('Options:', options);
  });

// Check command
program
  .command('check')
  .description('Run analysis checks')
  .option('-c, --circular', 'Check circular dependencies')
  .option('-s, --server-client', 'Check server/client boundaries')
  .option('-e, --effects', 'Check effect dependencies')
  .option('-a, --all', 'Run all checks')
  .option('--json', 'Output as JSON')
  .action(async (options) => {
    // TODO: Implement in Phase 4
    console.log('Check command - not yet implemented');
    console.log('Options:', options);
  });

// Query command
program
  .command('query <name>')
  .description('Query a specific component or function')
  .option('-t, --type <type>', 'Entity type', 'component')
  .option('--json', 'Output as JSON')
  .action(async (name: string, options) => {
    // TODO: Implement in Phase 1
    console.log('Query command - not yet implemented');
    console.log('Name:', name);
    console.log('Options:', options);
  });

// Parse and execute
program.parse();
