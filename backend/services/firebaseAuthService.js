import crypto from 'node:crypto';
import { env } from '../config/environment.js';
import { AppError } from '../middleware/errorHandler.js';

const IDENTITY_TOOLKIT_BASE = 'https://identitytoolkit.googleapis.com/v1';
const SECURE_TOKEN_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

let cachedCerts = null;
let cachedCertsExpiresAt = 0;

function ensureFirebaseConfigured() {
  if (!env.FIREBASE_PROJECT_ID || !env.FIREBASE_WEB_API_KEY) {
    throw new AppError(
      'Firebase Authentication is not configured on the server. Set FIREBASE_PROJECT_ID and FIREBASE_WEB_API_KEY.',
      503,
      'FIREBASE_NOT_CONFIGURED'
    );
  }
}

function mapFirebaseError(firebaseMsg) {
  const code = String(firebaseMsg || '').trim();
  if (code.includes('EMAIL_EXISTS')) {
    return new AppError('An account with this email already exists.', 409, 'EMAIL_EXISTS');
  }
  if (code.includes('INVALID_LOGIN_CREDENTIALS') || code.includes('INVALID_PASSWORD') || code.includes('EMAIL_NOT_FOUND')) {
    return new AppError('Invalid email or password.', 401, 'INVALID_CREDENTIALS');
  }
  if (code.includes('USER_DISABLED')) {
    return new AppError('This account has been disabled.', 403, 'USER_DISABLED');
  }
  if (code.includes('WEAK_PASSWORD')) {
    return new AppError('Password should be at least 6 characters.', 400, 'WEAK_PASSWORD');
  }
  if (code.includes('TOO_MANY_ATTEMPTS_TRY_LATER')) {
    return new AppError('Too many attempts. Please wait a moment and try again.', 429, 'RATE_LIMITED');
  }
  if (code.includes('INVALID_ID_TOKEN') || code.includes('TOKEN_EXPIRED')) {
    return new AppError('Your session has expired. Please sign in again.', 401, 'TOKEN_EXPIRED');
  }
  if (code.includes('API_KEY_INVALID') || code.includes('API key not valid')) {
    return new AppError('Server Firebase Web API key is invalid. Check FIREBASE_WEB_API_KEY in Render (remove quotes/spaces).', 503, 'FIREBASE_API_KEY_INVALID');
  }
  if (code.includes('OPERATION_NOT_ALLOWED')) {
    return new AppError('Email/Password sign-in is disabled in Firebase Authentication.', 503, 'EMAIL_PASSWORD_DISABLED');
  }
  if (code.includes('CONFIGURATION_NOT_FOUND')) {
    return new AppError('Firebase Authentication is not initialized for this project.', 503, 'FIREBASE_NOT_INITIALIZED');
  }
  if (code.includes('INVALID_EMAIL')) {
    return new AppError('Please enter a valid email address.', 400, 'INVALID_EMAIL');
  }
  return new AppError('Authentication request failed.', 400, 'AUTH_ERROR');
}

async function callIdentityToolkit(endpoint, body) {
  ensureFirebaseConfigured();
  const url = `${IDENTITY_TOOLKIT_BASE}/${endpoint}?key=${encodeURIComponent(env.FIREBASE_WEB_API_KEY)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw mapFirebaseError(data?.error?.message || `HTTP_${res.status}`);
  }
  return data;
}

async function getGooglePublicCerts() {
  if (cachedCerts && Date.now() < cachedCertsExpiresAt) {
    return cachedCerts;
  }
  const res = await fetch(SECURE_TOKEN_CERTS_URL);
  if (!res.ok) {
    throw new AppError('Unable to fetch Firebase verification certificates.', 503, 'AUTH_CERT_UNAVAILABLE');
  }
  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeMs = maxAgeMatch ? Number(maxAgeMatch[1]) * 1000 : 3600 * 1000;
  cachedCerts = await res.json();
  cachedCertsExpiresAt = Date.now() + maxAgeMs;
  return cachedCerts;
}

function decodeJwtPart(segment) {
  return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
}

/**
 * Verifies a Firebase ID token signature (RS256 against Google's X.509 certs) and claims.
 */
export async function verifyFirebaseIdToken(idToken) {
  ensureFirebaseConfigured();
  if (typeof idToken !== 'string' || idToken.split('.').length !== 3) {
    throw new AppError('Invalid authentication token.', 401, 'INVALID_TOKEN');
  }

  const [headerB64, payloadB64, sigB64] = idToken.trim().split('.');
  let header;
  let payload;
  try {
    header = decodeJwtPart(headerB64);
    payload = decodeJwtPart(payloadB64);
  } catch {
    throw new AppError('Malformed authentication token.', 401, 'INVALID_TOKEN');
  }

  if (header.alg !== 'RS256' || !header.kid) {
    throw new AppError('Unsupported authentication token algorithm.', 401, 'INVALID_TOKEN');
  }

  const certs = await getGooglePublicCerts();
  const certPem = certs[header.kid];
  if (!certPem) {
    throw new AppError('Authentication token key ID is invalid or expired.', 401, 'INVALID_TOKEN');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  const signatureOk = verifier.verify(certPem, sigB64, 'base64url');
  if (!signatureOk) {
    throw new AppError('Invalid authentication token signature.', 401, 'INVALID_TOKEN');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const expectedIssuer = `https://securetoken.google.com/${env.FIREBASE_PROJECT_ID}`;
  if (
    payload.aud !== env.FIREBASE_PROJECT_ID ||
    payload.iss !== expectedIssuer ||
    !payload.sub ||
    typeof payload.exp !== 'number' ||
    payload.exp <= nowSec
  ) {
    throw new AppError('Authentication session expired or invalid.', 401, 'TOKEN_EXPIRED');
  }

  return {
    id: String(payload.sub),
    email: String(payload.email || ''),
    emailVerified: Boolean(payload.email_verified),
    name: String(payload.name || payload.email?.split('@')[0] || 'User'),
  };
}

export async function firebaseSignUp({ email, password }) {
  const data = await callIdentityToolkit('accounts:signUp', {
    email: String(email).trim().toLowerCase(),
    password,
    returnSecureToken: true,
  });

  await callIdentityToolkit('accounts:sendOobCode', {
    requestType: 'VERIFY_EMAIL',
    idToken: data.idToken,
  });

  return {
    idToken: data.idToken,
    refreshToken: data.refreshToken,
    user: {
      id: data.localId,
      email: data.email,
      emailVerified: false,
      name: String(data.email || '').split('@')[0],
    },
  };
}

export async function firebaseSignIn({ email, password }) {
  const data = await callIdentityToolkit('accounts:signInWithPassword', {
    email: String(email).trim().toLowerCase(),
    password,
    returnSecureToken: true,
  });

  const lookup = await firebaseLookupUser(data.idToken);
  return {
    idToken: data.idToken,
    refreshToken: data.refreshToken,
    user: lookup,
  };
}

export async function firebaseLookupUser(idToken) {
  const data = await callIdentityToolkit('accounts:lookup', { idToken });
  const rawUser = Array.isArray(data.users) ? data.users[0] : null;
  if (!rawUser) {
    throw new AppError('Account not found.', 404, 'USER_NOT_FOUND');
  }
  return {
    id: rawUser.localId,
    email: rawUser.email || '',
    emailVerified: Boolean(rawUser.emailVerified),
    name: rawUser.displayName || String(rawUser.email || '').split('@')[0],
  };
}

export async function firebaseSendVerificationEmail(idToken) {
  await callIdentityToolkit('accounts:sendOobCode', {
    requestType: 'VERIFY_EMAIL',
    idToken,
  });
}

export async function firebaseSendPasswordReset(email) {
  await callIdentityToolkit('accounts:sendOobCode', {
    requestType: 'PASSWORD_RESET',
    email: String(email).trim().toLowerCase(),
  });
}
