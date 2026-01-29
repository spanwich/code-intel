/**
 * MCP Server Implementation
 *
 * This module implements the Model Context Protocol server that communicates
 * with Claude Code via stdio.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { createLogger } from './utils/logger.js';
import { allTools, handleTool } from './tools/index.js';
import { checkConnection } from './db/client.js';
import { tryStartOllama, ensureOllamaReady, type EnsureOllamaReadyResult } from './services/ollama.js';

const logger = createLogger('server');

export interface StartupOptions {
  /** Whether to attempt auto-starting Ollama if not available (default: true) */
  autoStartOllama?: boolean;
  /** Maximum retries when waiting for Ollama (default: 5) */
  ollamaRetries?: number;
  /** Delay between Ollama retries in ms (default: 2000) */
  ollamaRetryDelayMs?: number;
  /** Whether Ollama is required - if true, server won't start without it (default: false) */
  requireOllama?: boolean;
  /** Whether to pull missing Ollama models automatically (default: true) */
  pullMissingModels?: boolean;
  /** Whether all required models must be present (default: false, but logs warning) */
  requireAllModels?: boolean;
}

/**
 * Perform startup health checks
 *
 * Checks:
 * 1. Database connectivity (required)
 * 2. Ollama availability (optional, with retry/auto-start)
 * 3. Required models availability (optional, can auto-pull)
 *
 * @returns Object with health check results
 */
async function performStartupChecks(options: StartupOptions = {}): Promise<{
  database: { connected: boolean; version?: string; error?: string };
  ollama: EnsureOllamaReadyResult;
}> {
  const {
    autoStartOllama = true,
    ollamaRetries = 5,
    ollamaRetryDelayMs = 2000,
    requireOllama = false,
    pullMissingModels = true,
    requireAllModels = false,
  } = options;

  logger.info('Performing startup health checks...');

  // Check database connectivity (required)
  logger.info('Checking database connection...');
  const dbHealth = await checkConnection();

  if (!dbHealth.connected) {
    logger.error({ error: dbHealth.error }, 'Database connection failed');
    throw new Error(`Database connection failed: ${dbHealth.error}`);
  }

  logger.info(
    { latency: dbHealth.latency_ms, version: dbHealth.version?.split(' ')[0] },
    'Database connected'
  );

  // Check Ollama availability (optional)
  logger.info('Checking Ollama availability...');
  let ollamaResult = await ensureOllamaReady({
    maxRetries: ollamaRetries,
    retryDelayMs: ollamaRetryDelayMs,
    pullMissingModels: false, // First check without pulling
  });

  // Try auto-starting Ollama if not available and option is enabled
  if (!ollamaResult.available && autoStartOllama) {
    logger.info('Attempting to auto-start Ollama...');
    const started = await tryStartOllama();

    if (started) {
      // Re-check after starting
      ollamaResult = await ensureOllamaReady({
        maxRetries: 3,
        retryDelayMs: 1000,
        pullMissingModels: false,
      });
    }
  }

  // Handle Ollama not available
  if (!ollamaResult.available) {
    if (requireOllama) {
      logger.error({ error: ollamaResult.error }, 'Ollama is required but not available');
      throw new Error(`Ollama is required but not available: ${ollamaResult.error}`);
    }

    logger.warn(
      { error: ollamaResult.error },
      'Ollama not available - semantic search and aggregation features will be disabled'
    );

    return {
      database: {
        connected: dbHealth.connected,
        ...(dbHealth.version && { version: dbHealth.version }),
        ...(dbHealth.error && { error: dbHealth.error }),
      },
      ollama: ollamaResult,
    };
  }

  // Ollama is available, check models
  logger.info({ models: ollamaResult.models }, 'Ollama available');

  if (!ollamaResult.requiredModelsReady) {
    logger.warn(
      { missingModels: ollamaResult.missingModels },
      'Some required models are not available'
    );

    if (pullMissingModels) {
      logger.info({ models: ollamaResult.missingModels }, 'Pulling missing models...');
      ollamaResult = await ensureOllamaReady({
        maxRetries: 1,
        retryDelayMs: 1000,
        pullMissingModels: true,
      });

      if (ollamaResult.pulledModels.length > 0) {
        logger.info({ pulledModels: ollamaResult.pulledModels }, 'Successfully pulled models');
      }

      if (ollamaResult.failedModels.length > 0) {
        logger.error({ failedModels: ollamaResult.failedModels }, 'Failed to pull some models');
      }
    }
  }

  // Final check on required models
  if (!ollamaResult.requiredModelsReady) {
    if (requireAllModels) {
      logger.error(
        { missingModels: ollamaResult.missingModels },
        'All models are required but some are missing'
      );
      throw new Error(`Required models not available: ${ollamaResult.missingModels.join(', ')}`);
    }

    logger.warn(
      { missingModels: ollamaResult.missingModels },
      'Some models are missing - certain features may not work. Run "ollama pull <model>" to install them.'
    );
  } else {
    logger.info({ models: ollamaResult.models }, 'All required models are ready');
  }

  return {
    database: {
      connected: dbHealth.connected,
      ...(dbHealth.version && { version: dbHealth.version }),
      ...(dbHealth.error && { error: dbHealth.error }),
    },
    ollama: ollamaResult,
  };
}

/**
 * Start the MCP server
 */
export async function startServer(options: StartupOptions = {}): Promise<void> {
  logger.info('Starting MCP server...');

  // Perform startup health checks
  const healthStatus = await performStartupChecks(options);

  logger.info(
    {
      database: healthStatus.database.connected ? 'connected' : 'disconnected',
      ollama: healthStatus.ollama.available ? 'available' : 'unavailable',
      modelsReady: healthStatus.ollama.requiredModelsReady,
      models: healthStatus.ollama.models,
      missingModels: healthStatus.ollama.missingModels.length > 0
        ? healthStatus.ollama.missingModels
        : undefined,
    },
    'Startup checks complete'
  );

  const server = new Server(
    {
      name: 'nextjs-code-intel',
      version: '2.0.0',
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  // Register tool listing handler
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    logger.debug({ toolCount: allTools.length }, 'Listing tools');
    return { tools: allTools };
  });

  // Register tool execution handler
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;

    logger.info({ tool: name, args }, 'Tool called');

    try {
      const result = await handleTool(name, args ?? {});
      return {
        content: result.content,
        isError: result.isError,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      logger.error({ tool: name, error: message }, 'Tool execution failed');
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify({ error: message }),
          },
        ],
        isError: true,
      };
    }
  });

  // Connect via stdio
  const transport = new StdioServerTransport();
  await server.connect(transport);

  logger.info('MCP server started and connected via stdio');
}
