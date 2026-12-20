import { parseCookies } from '../services/scanManager.js';
import { verifyFirebaseIdToken } from '../services/firebaseAuthService.js';
import { AppError } from './errorHandler.js';

export const AUTH_COOKIE_NAME = 'fixpilot_auth';

export function extractAuthToken(req) {
  const authHeader =
    typeof req?.get === 'function' ? req.get('Authorization') : req?.headers?.authorization;
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }

  const queryAuth = req?.query?.auth;
  if (typeof queryAuth === 'string' && queryAuth.trim()) {
    return queryAuth.trim();
  }

  const cookies = parseCookies(req?.headers?.cookie);
  if (typeof cookies[AUTH_COOKIE_NAME] === 'string' && cookies[AUTH_COOKIE_NAME].trim()) {
    return cookies[AUTH_COOKIE_NAME].trim();
  }

  return '';
}

export async function attachAuthUser(req, res, next) {
  const token = extractAuthToken(req);
  if (!token) {
    req.user = null;
    req.authToken = '';
    return next();
  }

  try {
    req.user = await verifyFirebaseIdToken(token);
    req.authToken = token;
  } catch {
    req.user = null;
    req.authToken = '';
  }
  return next();
}

export async function requireAuth(req, res, next) {
  await attachAuthUser(req, res, () => {
    if (!req.user) {
      return next(new AppError('Please sign in to continue.', 401, 'AUTH_REQUIRED'));
    }
    return next();
  });
}

export async function requireVerifiedAuth(req, res, next) {
  await attachAuthUser(req, res, () => {
    if (!req.user) {
      return next(new AppError('Sign in with a verified account to use this feature.', 401, 'AUTH_REQUIRED'));
    }
    if (!req.user.emailVerified) {
      return next(
        new AppError(
          'Please verify your email address before accessing signed-in features.',
          403,
          'EMAIL_NOT_VERIFIED'
        )
      );
    }
    return next();
  });
}
