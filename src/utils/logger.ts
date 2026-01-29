/**
 * Logger utility using pino
 *
 * Provides structured logging with different levels and pretty printing
 * for development.
 */

import pino from 'pino';
import type { LoggerOptions } from 'pino';

const LOG_LEVEL = process.env['LOG_LEVEL'] || 'info';
const LOG_PRETTY = process.env['LOG_PRETTY'] !== 'false' && process.env['NODE_ENV'] !== 'production';

// Build logger options conditionally
const loggerOptions: LoggerOptions = {
  level: LOG_LEVEL,
  formatters: {
    level: (label) => ({ level: label }),
  },
  base: {
    service: 'code-intel',
  },
};

// Add transport only if pretty printing is enabled
if (LOG_PRETTY) {
  loggerOptions.transport = {
    target: 'pino-pretty',
    options: {
      colorize: true,
      translateTime: 'SYS:standard',
      ignore: 'pid,hostname',
    },
  };
}

// Create base logger
const baseLogger = pino(loggerOptions);

/**
 * Create a child logger with a specific module name
 */
export function createLogger(module: string): pino.Logger {
  return baseLogger.child({ module });
}

/**
 * Default logger instance
 */
export const logger = baseLogger;

export default logger;
