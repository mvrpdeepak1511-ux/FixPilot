import { env } from '../config/environment.js';

const LOCAL_ORIGIN_REGEX = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

/**
 * Checks whether a request Origin header is permitted by CORS policy.
 * @param {string | undefined} origin
 * @returns {boolean}
 */
export function isAllowedCorsOrigin(origin) {
  if (!origin || typeof origin !== 'string') {
    return false;
  }
  const normalized = origin.trim().replace(/\/+$/, '');
  if (env.CORS_ORIGINS.includes('*') || env.CORS_ORIGINS.includes(normalized)) {
    return true;
  }
  if (env.NODE_ENV !== 'production' && LOCAL_ORIGIN_REGEX.test(normalized)) {
    return true;
  }
  return false;
}

/**
 * Express CORS middleware supporting credentials, custom FixPilot headers, and preflight OPTIONS.
 */
export function corsMiddleware(req, res, next) {
  const origin = req.headers.origin;
  if (origin && isAllowedCorsOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Accept, X-FixPilot-Token, Last-Event-ID, Authorization'
    );
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
    res.setHeader('Access-Control-Max-Age', '86400');
  }

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  return next();
}
