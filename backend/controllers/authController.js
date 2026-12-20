import { z } from 'zod';
import { env } from '../config/environment.js';
import { AUTH_COOKIE_NAME, extractAuthToken } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import {
  firebaseLookupUser,
  firebaseSendPasswordReset,
  firebaseSendVerificationEmail,
  firebaseSignIn,
  firebaseSignUp,
} from '../services/firebaseAuthService.js';

const authCredentialsSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address.').max(160),
  password: z.string().min(6, 'Password must be at least 6 characters.').max(128),
});

const resetSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address.').max(160),
});

const resendSchema = z.object({
  email: z.string().trim().email().max(160).optional(),
  password: z.string().min(1).max(128).optional(),
});

function buildCookieOptions(req) {
  const originHeader = req.headers.origin || '';
  const hostHeader = req.get('host') || '';
  const isCrossSiteHttps =
    Boolean(req.secure || req.get('x-forwarded-proto') === 'https') &&
    Boolean(originHeader) &&
    !originHeader.includes(hostHeader);

  return {
    httpOnly: true,
    sameSite: isCrossSiteHttps ? 'none' : 'lax',
    secure: isCrossSiteHttps || (env.NODE_ENV === 'production' && Boolean(req.secure)),
    maxAge: 3600 * 1000,
    path: '/',
  };
}

export async function register(req, res) {
  const parsed = authCredentialsSchema.parse(req.body || {});
  const result = await firebaseSignUp(parsed);

  // Do NOT grant a verified session cookie until email is verified; return token only for resend-verification
  return res.status(201).json({
    authenticated: false,
    emailVerified: false,
    verificationSent: true,
    user: result.user,
    pendingToken: result.idToken,
    message: 'Account created. Check your inbox and verify your email before signing in.',
  });
}

export async function login(req, res) {
  const parsed = authCredentialsSchema.parse(req.body || {});
  const result = await firebaseSignIn(parsed);

  if (!result.user.emailVerified) {
    return res.status(403).json({
      authenticated: false,
      emailVerified: false,
      user: result.user,
      pendingToken: result.idToken,
      error: {
        code: 'EMAIL_NOT_VERIFIED',
        message: 'Please verify your email address before signing in. Check your inbox or resend the verification email.',
      },
    });
  }

  res.cookie(AUTH_COOKIE_NAME, result.idToken, buildCookieOptions(req));
  return res.json({
    authenticated: true,
    emailVerified: true,
    user: result.user,
    authToken: result.idToken,
  });
}

export async function resendVerification(req, res) {
  const parsed = resendSchema.parse(req.body || {});
  let idToken = extractAuthToken(req) || (typeof req.body?.pendingToken === 'string' ? req.body.pendingToken.trim() : '');

  if (!idToken && parsed.email && parsed.password) {
    const signInRes = await firebaseSignIn({ email: parsed.email, password: parsed.password });
    if (signInRes.user.emailVerified) {
      return res.json({
        alreadyVerified: true,
        message: 'Your email is already verified. You can sign in now.',
      });
    }
    idToken = signInRes.idToken;
  }

  if (!idToken) {
    throw new AppError(
      'Enter your email and password or sign up again to resend the verification email.',
      400,
      'VERIFICATION_TOKEN_REQUIRED'
    );
  }

  await firebaseSendVerificationEmail(idToken);
  return res.json({
    ok: true,
    message: 'Verification email sent. Please check your inbox.',
  });
}

export async function forgotPassword(req, res) {
  const parsed = resetSchema.parse(req.body || {});
  try {
    await firebaseSendPasswordReset(parsed.email);
  } catch (err) {
    if (err?.code === 'FIREBASE_NOT_CONFIGURED' || err?.code === 'RATE_LIMITED') {
      throw err;
    }
    // Avoid leaking whether an email exists
  }
  return res.json({
    ok: true,
    message: 'If an account exists for that email, a password reset link has been sent.',
  });
}

export async function logout(req, res) {
  const opts = buildCookieOptions(req);
  delete opts.maxAge;
  res.clearCookie(AUTH_COOKIE_NAME, opts);
  return res.json({ ok: true });
}

export async function getMe(req, res) {
  const token = extractAuthToken(req);
  if (!token) {
    return res.json({
      mode: 'guest',
      authenticated: false,
      emailVerified: false,
      user: null,
      firebaseConfigured: Boolean(env.FIREBASE_PROJECT_ID && env.FIREBASE_WEB_API_KEY),
    });
  }

  try {
    const freshUser = await firebaseLookupUser(token);
    if (!freshUser.emailVerified) {
      return res.json({
        mode: 'guest',
        authenticated: false,
        emailVerified: false,
        user: freshUser,
        firebaseConfigured: Boolean(env.FIREBASE_PROJECT_ID && env.FIREBASE_WEB_API_KEY),
      });
    }
    return res.json({
      mode: 'authenticated',
      authenticated: true,
      emailVerified: true,
      user: freshUser,
      firebaseConfigured: Boolean(env.FIREBASE_PROJECT_ID && env.FIREBASE_WEB_API_KEY),
    });
  } catch {
    return res.json({
      mode: 'guest',
      authenticated: false,
      emailVerified: false,
      user: null,
      firebaseConfigured: Boolean(env.FIREBASE_PROJECT_ID && env.FIREBASE_WEB_API_KEY),
    });
  }
}
