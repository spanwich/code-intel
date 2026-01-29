/**
 * Database Module
 *
 * Exports database client and query functions.
 */

export {
  query,
  getClient,
  transaction,
  checkConnection,
  getDatabaseStats,
  closePool,
  pool,
} from './client.js';

export * from './types.js';

export * from './queries/files.js';
