import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '../..');

dotenv.config({ path: path.join(ROOT_DIR, '.env') });

function parseBoolean(val, fallback) {
  if (val === undefined || val === '') return fallback;
  return String(val).toLowerCase() === 'true';
}

function parseIntEnv(val, fallback) {
  const n = Number.parseInt(val, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const authorizedDomainsRaw = process.env.AUTHORIZED_DOMAINS || 'localhost,127.0.0.1';
const corsOriginsRaw =
  process.env.CORS_ORIGINS ||
  'https://fixpilot-web.pages.dev,http://localhost:3000,http://127.0.0.1:3000,http://localhost:5500,http://127.0.0.1:5500,http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173';

export const env = {
  NODE_ENV: process.env.NODE_ENV || 'development',
  PORT: parseIntEnv(process.env.PORT, 3000),
  DEMO_PORT: parseIntEnv(process.env.DEMO_PORT, 4000),
  HOST: process.env.RENDER === 'true' ? '0.0.0.0' : process.env.HOST || '127.0.0.1',

  CORS_ORIGINS: corsOriginsRaw
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean),
  AUTHORIZED_DOMAINS: authorizedDomainsRaw
    .split(',')
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean),
  DEMO_STORE_URL: process.env.DEMO_STORE_URL || 'http://localhost:4000',
  ALLOW_LOCAL_DEMO: parseBoolean(process.env.ALLOW_LOCAL_DEMO, true),
  PASSIVE_EXTERNAL_MODE: parseBoolean(process.env.PASSIVE_EXTERNAL_MODE, true),

  GEMINI_API_KEY: process.env.GEMINI_API_KEY || '',
  GEMINI_MODEL: process.env.GEMINI_MODEL || 'gemini-3.8-flash',
  AI_ENABLED: parseBoolean(process.env.AI_ENABLED, true),
  AI_TIMEOUT_MS: parseIntEnv(process.env.AI_TIMEOUT_MS, 25000),
  AI_MAX_RETRIES: parseIntEnv(process.env.AI_MAX_RETRIES, 2),

  FRONTEND_DIR: path.join(ROOT_DIR, 'frontend'),
  STORAGE_DIR: path.join(ROOT_DIR, 'storage'),
  SCREENSHOTS_DIR: path.join(ROOT_DIR, 'storage', 'screenshots'),
  REPORTS_DIR: path.join(ROOT_DIR, 'storage', 'reports'),
  GITHUB_TOKENS_FILE: path.join(ROOT_DIR, 'storage', 'github_tokens.json'),
  AUTH_SECRET: process.env.AUTH_SECRET || 'fixpilot-dev-auth-secret-change-in-prod',
  AUTH_TOKEN_TTL_MS: parseIntEnv(process.env.AUTH_TOKEN_TTL_MS, 7 * 24 * 60 * 60 * 1000),
  FIREBASE_PROJECT_ID: process.env.FIREBASE_PROJECT_ID || '',
  FIREBASE_WEB_API_KEY: process.env.FIREBASE_WEB_API_KEY || '',
  FIREBASE_CLIENT_EMAIL: process.env.FIREBASE_CLIENT_EMAIL || '',
  FIREBASE_PRIVATE_KEY: process.env.FIREBASE_PRIVATE_KEY || '',
  FIREBASE_SERVICE_ACCOUNT_JSON: process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '',
  GITHUB_CLIENT_ID: process.env.GITHUB_CLIENT_ID || '',
  GITHUB_CLIENT_SECRET: process.env.GITHUB_CLIENT_SECRET || '',
  GITHUB_CALLBACK_URL: process.env.GITHUB_CALLBACK_URL || '',
  GITHUB_OAUTH_SCOPE: process.env.GITHUB_OAUTH_SCOPE || 'public_repo',
  FRONTEND_ORIGIN: process.env.FRONTEND_ORIGIN || 'https://fixpilot-web.pages.dev',
  DEMO_STORE_DIR: path.join(ROOT_DIR, 'demo-store'),
};
