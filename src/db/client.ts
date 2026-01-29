/**
 * PostgreSQL Database Client
 *
 * Connection pool management for PostgreSQL with pgvector support.
 */

import pg from 'pg';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('db');

// Database configuration from environment
const DATABASE_URL = process.env['DATABASE_URL'] || 'postgresql://code_intel:localdev@localhost:5432/code_intel';

// Connection pool configuration
const poolConfig: pg.PoolConfig = {
  connectionString: DATABASE_URL,
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
};

// Create the pool
const pool = new pg.Pool(poolConfig);

// Log pool events
pool.on('connect', () => {
  logger.debug('New client connected to PostgreSQL');
});

pool.on('error', (err) => {
  logger.error({ err }, 'Unexpected error on idle PostgreSQL client');
});

/**
 * Execute a query with optional parameters
 */
export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params?: unknown[]
): Promise<pg.QueryResult<T>> {
  const start = Date.now();
  try {
    const result = await pool.query<T>(text, params);
    const duration = Date.now() - start;
    logger.debug({ query: text.slice(0, 100), duration, rows: result.rowCount }, 'Query executed');
    return result;
  } catch (error) {
    logger.error({ query: text.slice(0, 100), error }, 'Query failed');
    throw error;
  }
}

/**
 * Get a client from the pool for transactions
 */
export async function getClient(): Promise<pg.PoolClient> {
  const client = await pool.connect();
  return client;
}

/**
 * Execute a function within a transaction
 */
export async function transaction<T>(
  fn: (client: pg.PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Check database connectivity
 */
export async function checkConnection(): Promise<{
  connected: boolean;
  latency_ms: number;
  version?: string;
  error?: string;
}> {
  const start = Date.now();
  try {
    const result = await pool.query<{ version: string }>('SELECT version()');
    const version = result.rows[0]?.version ?? 'unknown';
    return {
      connected: true,
      latency_ms: Date.now() - start,
      version,
    };
  } catch (error) {
    return {
      connected: false,
      latency_ms: Date.now() - start,
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

/**
 * Get database statistics
 */
export async function getDatabaseStats(): Promise<{
  size_mb: number;
  extensions: string[];
}> {
  try {
    // Get database size
    const sizeResult = await pool.query<{ size: string }>(`
      SELECT pg_size_pretty(pg_database_size(current_database())) as size
    `);
    const sizeStr = sizeResult.rows[0]?.size ?? '0 MB';
    const sizeMatch = sizeStr.match(/(\d+(?:\.\d+)?)/);
    const sizeMb = sizeMatch?.[1] ? parseFloat(sizeMatch[1]) : 0;

    // Get installed extensions
    const extResult = await pool.query<{ extname: string }>(`
      SELECT extname FROM pg_extension WHERE extname IN ('vector', 'pg_trgm', 'age')
    `);
    const extensions = extResult.rows.map(r => r.extname);

    return { size_mb: sizeMb, extensions };
  } catch (error) {
    logger.error({ error }, 'Failed to get database stats');
    return { size_mb: 0, extensions: [] };
  }
}

/**
 * Close the connection pool
 */
export async function closePool(): Promise<void> {
  await pool.end();
  logger.info('PostgreSQL connection pool closed');
}

// Export the pool for direct access if needed
export { pool };
