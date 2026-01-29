/**
 * Ollama Service
 *
 * V3 Role: Aggregation ONLY
 * - Generate embeddings for semantic search
 * - Read multiple files and report patterns with confidence scores
 * - NEVER analyze, judge, or recommend
 *
 * CRITICAL V3 RULES:
 * - Report FACTS only (counts, patterns, locations)
 * - Include CONFIDENCE for each finding
 * - Flag files that need manual review
 * - NEVER say if code is good/bad
 * - NEVER recommend fixes
 */

import { createLogger } from '../utils/logger.js';

const logger = createLogger('ollama');

export interface OllamaConfig {
  host: string;
  embeddingModel: string;
  aggregationModel: string;
}

const DEFAULT_CONFIG: OllamaConfig = {
  host: process.env['OLLAMA_HOST'] || 'http://localhost:11434',
  embeddingModel: process.env['EMBEDDING_MODEL'] || 'nomic-embed-text',
  aggregationModel: process.env['AGGREGATION_MODEL'] || 'qwen2.5-coder:7b',
};

export interface OllamaHealthStatus {
  available: boolean;
  models: string[];
  missingModels: string[];
  requiredModelsReady: boolean;
  error?: string;
}

export interface AggregationResult<T> {
  result: T;
  confidence: number;
  rawResponse?: string;
}

/**
 * Ollama Service for V3 Code Intelligence
 */
export class OllamaService {
  private config: OllamaConfig;
  private isAvailable: boolean = false;

  constructor(config: Partial<OllamaConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  /**
   * Check Ollama availability and list models
   */
  async checkHealth(): Promise<OllamaHealthStatus> {
    try {
      const response = await fetch(`${this.config.host}/api/tags`, {
        method: 'GET',
        signal: AbortSignal.timeout(5000),
      });

      if (!response.ok) {
        this.isAvailable = false;
        return {
          available: false,
          models: [],
          missingModels: [this.config.embeddingModel, this.config.aggregationModel],
          requiredModelsReady: false,
          error: `HTTP ${response.status}`,
        };
      }

      const data = await response.json() as { models?: Array<{ name: string }> };
      const models = data.models?.map(m => m.name) ?? [];
      this.isAvailable = true;

      // Check if required models are available
      const requiredModels = [this.config.embeddingModel, this.config.aggregationModel];
      const missingModels = requiredModels.filter(required =>
        !models.some(m => this.modelMatches(m, required))
      );
      const requiredModelsReady = missingModels.length === 0;

      return { available: true, models, missingModels, requiredModelsReady };
    } catch (err) {
      this.isAvailable = false;
      return {
        available: false,
        models: [],
        missingModels: [this.config.embeddingModel, this.config.aggregationModel],
        requiredModelsReady: false,
        error: err instanceof Error ? err.message : 'Connection failed',
      };
    }
  }

  /**
   * Check if a model name matches the required model
   * Handles cases like "qwen2.5-coder:7b" matching "qwen2.5-coder:7b-instruct-q4_0"
   */
  private modelMatches(available: string, required: string): boolean {
    // Exact match
    if (available === required) return true;

    // Check if available model starts with required (handles version tags)
    if (available.startsWith(required)) return true;

    // Handle case where required has tag but available is same base
    const [requiredBase] = required.split(':');
    const [availableBase] = available.split(':');
    if (requiredBase && availableBase && availableBase === requiredBase) {
      // Same base model, check if tags are compatible
      return true;
    }

    return false;
  }

  /**
   * Pull a model from Ollama registry
   */
  async pullModel(modelName: string): Promise<boolean> {
    logger.info({ model: modelName }, 'Pulling model from Ollama...');

    try {
      const response = await fetch(`${this.config.host}/api/pull`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: modelName, stream: false }),
        signal: AbortSignal.timeout(600000), // 10 minute timeout for large models
      });

      if (!response.ok) {
        logger.error({ model: modelName, status: response.status }, 'Failed to pull model');
        return false;
      }

      logger.info({ model: modelName }, 'Model pulled successfully');
      return true;
    } catch (err) {
      logger.error({ model: modelName, err }, 'Error pulling model');
      return false;
    }
  }

  /**
   * Ensure all required models are available, pulling if necessary
   */
  async ensureModelsReady(): Promise<{ ready: boolean; pulled: string[]; failed: string[] }> {
    const health = await this.checkHealth();

    if (!health.available) {
      return { ready: false, pulled: [], failed: health.missingModels };
    }

    if (health.requiredModelsReady) {
      logger.info('All required models are already available');
      return { ready: true, pulled: [], failed: [] };
    }

    const pulled: string[] = [];
    const failed: string[] = [];

    for (const model of health.missingModels) {
      logger.info({ model }, `Model not found, attempting to pull...`);
      const success = await this.pullModel(model);

      if (success) {
        pulled.push(model);
      } else {
        failed.push(model);
      }
    }

    return {
      ready: failed.length === 0,
      pulled,
      failed
    };
  }

  /**
   * Generate embedding for text
   */
  async generateEmbedding(text: string): Promise<number[]> {
    if (!this.isAvailable) {
      const health = await this.checkHealth();
      if (!health.available) {
        throw new Error(`Ollama not available: ${health.error}`);
      }
    }

    try {
      // Truncate text to avoid token limits
      const truncatedText = text.slice(0, 8000);

      const response = await fetch(`${this.config.host}/api/embeddings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: this.config.embeddingModel,
          prompt: truncatedText,
        }),
        signal: AbortSignal.timeout(30000),
      });

      if (!response.ok) {
        throw new Error(`Embedding generation failed: HTTP ${response.status}`);
      }

      const data = await response.json() as { embedding: number[] };
      return data.embedding;
    } catch (err) {
      logger.error({ err }, 'Failed to generate embedding');
      throw err;
    }
  }

  /**
   * Generate text with qwen model
   *
   * V3 RULES: This is for aggregation only - reporting patterns, not analyzing.
   */
  async generate(prompt: string, system?: string): Promise<string> {
    if (!this.isAvailable) {
      const health = await this.checkHealth();
      if (!health.available) {
        throw new Error(`Ollama not available: ${health.error}`);
      }
    }

    try {
      const response = await fetch(`${this.config.host}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: this.config.aggregationModel,
          prompt,
          system,
          stream: false,
          options: {
            temperature: 0.1, // Low temperature for factual reporting
            num_predict: 4000,
          },
        }),
        signal: AbortSignal.timeout(120000), // 2 minute timeout for complex queries
      });

      if (!response.ok) {
        throw new Error(`Generation failed: HTTP ${response.status}`);
      }

      const data = await response.json() as { response: string };
      return data.response;
    } catch (err) {
      logger.error({ err }, 'Failed to generate text');
      throw err;
    }
  }

  /**
   * Aggregate information across multiple files
   *
   * CRITICAL V3 RULES:
   * - Report FACTS only (counts, patterns, locations)
   * - Include CONFIDENCE for each finding
   * - Flag files that need manual review
   * - NEVER say if code is good/bad
   * - NEVER recommend fixes
   */
  async aggregateFiles<T>(
    prompt: string,
    files: Array<{ path: string; content: string }>,
    outputSchema: Record<string, unknown>
  ): Promise<AggregationResult<T>> {
    const systemPrompt = `You are a code aggregation assistant. Your role is to READ and REPORT, never to ANALYZE or JUDGE.

RULES:
1. Report FACTS: counts, patterns, locations, code snippets
2. Include CONFIDENCE (0.0-1.0) for each finding:
   - 0.9+ = Direct, clear pattern
   - 0.6-0.9 = Some ambiguity
   - <0.6 = Complex/dynamic patterns, unclear
3. Flag files you're unsure about for manual review with reason
4. NEVER say if code is good, bad, buggy, or needs fixing
5. NEVER recommend solutions or improvements
6. If asked to analyze or judge, instead report what you observe

Your output must be valid JSON matching this schema:
${JSON.stringify(outputSchema, null, 2)}

IMPORTANT: Always include a top-level "confidence" field (0.0-1.0) for your overall confidence in the response.`;

    // Build file context
    const filesContext = files
      .map(f => `=== ${f.path} ===\n${f.content.slice(0, 3000)}`) // Truncate each file
      .join('\n\n');

    const fullPrompt = `${prompt}\n\nFiles to examine (${files.length} files):\n${filesContext}`;

    try {
      const response = await this.generate(fullPrompt, systemPrompt);

      // Try to parse JSON response
      try {
        // Find JSON in response (may be wrapped in markdown code blocks)
        let jsonStr = response;
        const jsonMatch = response.match(/```(?:json)?\s*([\s\S]*?)```/);
        if (jsonMatch) {
          jsonStr = jsonMatch[1]!.trim();
        }

        const result = JSON.parse(jsonStr) as T & { confidence?: number };
        const confidence = (result as { confidence?: number }).confidence ?? 0.7;

        return {
          result,
          confidence,
          rawResponse: response,
        };
      } catch {
        logger.warn({ response }, 'Failed to parse aggregation response as JSON');
        return {
          result: { error: 'Failed to parse response', rawResponse: response } as T,
          confidence: 0,
          rawResponse: response,
        };
      }
    } catch (err) {
      logger.error({ err }, 'Aggregation failed');
      throw err;
    }
  }

  /**
   * Get current configuration
   */
  getConfig(): OllamaConfig {
    return { ...this.config };
  }

  /**
   * Check if service is available
   */
  isServiceAvailable(): boolean {
    return this.isAvailable;
  }
}

// Singleton instance
let ollamaInstance: OllamaService | null = null;

/**
 * Get the singleton Ollama service instance
 */
export function getOllamaService(): OllamaService {
  if (!ollamaInstance) {
    ollamaInstance = new OllamaService();
  }
  return ollamaInstance;
}

/**
 * Reset the singleton (for testing)
 */
export function resetOllamaService(): void {
  ollamaInstance = null;
}

/**
 * Wait for Ollama to become available with retries
 *
 * @param maxRetries - Maximum number of retry attempts (default: 5)
 * @param retryDelayMs - Delay between retries in milliseconds (default: 2000)
 * @returns Health status after connection or max retries
 */
export async function waitForOllama(
  maxRetries: number = 5,
  retryDelayMs: number = 2000
): Promise<OllamaHealthStatus> {
  const ollama = getOllamaService();

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    logger.info({ attempt, maxRetries }, 'Checking Ollama availability...');

    const health = await ollama.checkHealth();

    if (health.available) {
      logger.info({ models: health.models }, 'Ollama is available');
      return health;
    }

    if (attempt < maxRetries) {
      logger.warn(
        { error: health.error, nextRetryIn: retryDelayMs },
        `Ollama not available, retrying in ${retryDelayMs}ms...`
      );
      await new Promise(resolve => setTimeout(resolve, retryDelayMs));
    }
  }

  const finalHealth = await ollama.checkHealth();
  logger.warn(
    { error: finalHealth.error },
    'Ollama not available after all retries - semantic features will be disabled'
  );
  return finalHealth;
}

export interface EnsureOllamaReadyResult {
  available: boolean;
  requiredModelsReady: boolean;
  models: string[];
  missingModels: string[];
  pulledModels: string[];
  failedModels: string[];
  error?: string;
}

/**
 * Ensure Ollama is running and all required models are available
 *
 * This function:
 * 1. Waits for Ollama to be available (with retries)
 * 2. Checks if required models are present
 * 3. Optionally pulls missing models
 *
 * @param options - Configuration options
 * @returns Result with status of Ollama and models
 */
export async function ensureOllamaReady(options: {
  maxRetries?: number;
  retryDelayMs?: number;
  pullMissingModels?: boolean;
} = {}): Promise<EnsureOllamaReadyResult> {
  const {
    maxRetries = 5,
    retryDelayMs = 2000,
    pullMissingModels = true,
  } = options;

  const ollama = getOllamaService();
  const config = ollama.getConfig();

  // First, wait for Ollama to be available
  const health = await waitForOllama(maxRetries, retryDelayMs);

  if (!health.available) {
    return {
      available: false,
      requiredModelsReady: false,
      models: [],
      missingModels: [config.embeddingModel, config.aggregationModel],
      pulledModels: [],
      failedModels: [],
      ...(health.error && { error: health.error }),
    };
  }

  // Check required models
  logger.info(
    { required: [config.embeddingModel, config.aggregationModel], available: health.models },
    'Checking required models...'
  );

  if (health.requiredModelsReady) {
    logger.info('All required models are available');
    return {
      available: true,
      requiredModelsReady: true,
      models: health.models,
      missingModels: [],
      pulledModels: [],
      failedModels: [],
    };
  }

  // Some models are missing
  logger.warn({ missingModels: health.missingModels }, 'Some required models are missing');

  if (!pullMissingModels) {
    return {
      available: true,
      requiredModelsReady: false,
      models: health.models,
      missingModels: health.missingModels,
      pulledModels: [],
      failedModels: health.missingModels,
      error: `Missing required models: ${health.missingModels.join(', ')}`,
    };
  }

  // Pull missing models
  logger.info({ models: health.missingModels }, 'Pulling missing models...');
  const pullResult = await ollama.ensureModelsReady();

  // Re-check health after pulling
  const finalHealth = await ollama.checkHealth();

  return {
    available: true,
    requiredModelsReady: pullResult.ready,
    models: finalHealth.models,
    missingModels: pullResult.failed,
    pulledModels: pullResult.pulled,
    failedModels: pullResult.failed,
    ...(pullResult.failed.length > 0 && {
      error: `Failed to pull models: ${pullResult.failed.join(', ')}`,
    }),
  };
}

/**
 * Try to start Ollama service (Linux/macOS only)
 *
 * Attempts to start Ollama using common methods:
 * 1. systemctl (Linux with systemd)
 * 2. ollama serve (direct command)
 *
 * @returns true if Ollama was started or is already running
 */
export async function tryStartOllama(): Promise<boolean> {
  const ollama = getOllamaService();

  // First check if already running
  const health = await ollama.checkHealth();
  if (health.available) {
    logger.info('Ollama is already running');
    return true;
  }

  logger.info('Attempting to start Ollama...');

  const { spawn } = await import('child_process');
  const { platform } = await import('os');

  // Try systemctl on Linux
  if (platform() === 'linux') {
    try {
      const result = await new Promise<boolean>((resolve) => {
        const proc = spawn('systemctl', ['start', 'ollama'], {
          stdio: 'ignore',
          detached: true,
        });
        proc.on('error', () => resolve(false));
        proc.on('close', (code) => resolve(code === 0));
        proc.unref();
      });

      if (result) {
        logger.info('Started Ollama via systemctl');
        // Wait a moment for it to start
        await new Promise(resolve => setTimeout(resolve, 2000));
        return (await ollama.checkHealth()).available;
      }
    } catch {
      // systemctl failed, try direct command
    }
  }

  // Try starting ollama serve directly (works on macOS and Linux)
  try {
    const proc = spawn('ollama', ['serve'], {
      stdio: 'ignore',
      detached: true,
    });

    proc.on('error', (err) => {
      logger.debug({ err }, 'Failed to spawn ollama serve');
    });

    proc.unref();

    // Wait for Ollama to start
    logger.info('Started ollama serve, waiting for it to initialize...');
    await new Promise(resolve => setTimeout(resolve, 3000));

    const finalHealth = await ollama.checkHealth();
    if (finalHealth.available) {
      logger.info('Ollama started successfully');
      return true;
    }
  } catch (err) {
    logger.debug({ err }, 'Failed to start ollama serve');
  }

  logger.warn('Could not start Ollama automatically');
  return false;
}
