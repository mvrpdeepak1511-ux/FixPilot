import { env } from '../config/environment.js';

function formatMessage(level, scope, message, meta) {
  const ts = new Date().toISOString();
  const base = `[${ts}] [${level}] [${scope}] ${message}`;
  if (!meta || Object.keys(meta).length === 0) {
    return base;
  }
  return `${base} ${JSON.stringify(meta)}`;
}

export function createLogger(scope) {
  return {
    info(message, meta) {
      if (env.NODE_ENV !== 'test') {
        console.log(formatMessage('INFO', scope, message, meta));
      }
    },
    warn(message, meta) {
      if (env.NODE_ENV !== 'test') {
        console.warn(formatMessage('WARN', scope, message, meta));
      }
    },
    error(message, meta) {
      console.error(formatMessage('ERROR', scope, message, meta));
    },
    debug(message, meta) {
      if (env.NODE_ENV === 'development') {
        console.debug(formatMessage('DEBUG', scope, message, meta));
      }
    },
  };
}
