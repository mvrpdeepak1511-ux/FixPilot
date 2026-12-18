import { ZodError } from 'zod';
import { env } from '../config/environment.js';
import { sanitizeStackTrace, sanitizeText } from '../security/dataSanitizer.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('ErrorHandler');

export class AppError extends Error {
  /**
   * @param {string} message
   * @param {number} [statusCode=500]
   * @param {string} [code='INTERNAL_ERROR']
   * @param {unknown} [details]
   */
  constructor(message, statusCode = 500, code = 'INTERNAL_ERROR', details = undefined) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.isOperational = true;
  }
}

export function notFoundHandler(req, res) {
  res.status(404).json({
    error: {
      code: 'NOT_FOUND',
      message: `API endpoint ${req.method} ${req.originalUrl} not found.`,
    },
  });
}

export function errorHandler(err, req, res, next) {
  if (res.headersSent) {
    return next(err);
  }

  if (err instanceof ZodError) {
    const details = err.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
    }));
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: details[0]?.message || 'Request validation failed.',
        details,
      },
    });
  }

  if (err?.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400)) {
    return res.status(400).json({
      error: {
        code: 'INVALID_JSON',
        message: 'Malformed JSON request body.',
      },
    });
  }

  const statusCode = Number.isInteger(err?.statusCode)
    ? err.statusCode
    : Number.isInteger(err?.status)
      ? err.status
      : 500;

  const code = err?.code && typeof err.code === 'string' ? err.code : 'INTERNAL_ERROR';
  const safeMessage =
    statusCode >= 500 && env.NODE_ENV === 'production'
      ? 'An unexpected internal error occurred.'
      : sanitizeText(err?.message || 'An unexpected error occurred.');

  if (statusCode >= 500) {
    logger.error('Unhandled request error', {
      method: req.method,
      path: sanitizeText(req.originalUrl || req.url),
      code,
      message: safeMessage,
      stack: sanitizeStackTrace(err?.stack || ''),
    });
  } else {
    logger.warn('Request error', {
      method: req.method,
      path: sanitizeText(req.originalUrl || req.url),
      statusCode,
      code,
      message: safeMessage,
    });
  }

  const payload = {
    error: {
      code,
      message: safeMessage,
    },
  };

  if (err?.details !== undefined) {
    payload.error.details = err.details;
  }

  return res.status(statusCode).json(payload);
}
