/**
 * Lightweight Firebase Firestore REST Client (zero external dependencies)
 * Uses a Firebase Service Account (RS256 OAuth2 JWT) when configured,
 * and gracefully returns null / no-ops when Firestore env vars are absent.
 */

import crypto from 'node:crypto';
import { env } from '../config/environment.js';

const TOKEN_AUDIENCE = 'https://oauth2.googleapis.com/token';
const FIRESTORE_SCOPE = 'https://www.googleapis.com/auth/datastore';

let cachedAccessToken = '';
let cachedAccessTokenExpiresAt = 0;

function parseServiceAccount() {
  if (env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    try {
      const parsed = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);
      return {
        projectId: String(parsed.project_id || env.FIREBASE_PROJECT_ID || '').trim(),
        clientEmail: String(parsed.client_email || '').trim(),
        privateKey: String(parsed.private_key || '').replace(/\\n/g, '\n'),
      };
    } catch {
      return null;
    }
  }

  if (env.FIREBASE_PROJECT_ID && env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY) {
    return {
      projectId: String(env.FIREBASE_PROJECT_ID).trim(),
      clientEmail: String(env.FIREBASE_CLIENT_EMAIL).trim(),
      privateKey: String(env.FIREBASE_PRIVATE_KEY).replace(/\\n/g, '\n'),
    };
  }

  return null;
}

export function isFirestoreConfigured() {
  const sa = parseServiceAccount();
  return Boolean(sa?.projectId && sa?.clientEmail && sa?.privateKey);
}

async function getAccessToken() {
  if (cachedAccessToken && Date.now() < cachedAccessTokenExpiresAt - 120_000) {
    return { token: cachedAccessToken, projectId: parseServiceAccount()?.projectId };
  }

  const sa = parseServiceAccount();
  if (!sa?.projectId || !sa?.clientEmail || !sa?.privateKey) {
    return null;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const claim = Buffer.from(
    JSON.stringify({
      iss: sa.clientEmail,
      scope: FIRESTORE_SCOPE,
      aud: TOKEN_AUDIENCE,
      iat: nowSec,
      exp: nowSec + 3600,
    })
  ).toString('base64url');

  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${claim}`);
  const signature = signer.sign(sa.privateKey).toString('base64url');
  const assertion = `${header}.${claim}.${signature}`;

  const res = await fetch(TOKEN_AUDIENCE, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }).toString(),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `Google OAuth token failed (${res.status})`);
  }

  cachedAccessToken = data.access_token;
  cachedAccessTokenExpiresAt = Date.now() + Number(data.expires_in || 3600) * 1000;
  return { token: cachedAccessToken, projectId: sa.projectId };
}

function encodeValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((item) => encodeValue(item)) } };
  }
  if (typeof val === 'object') {
    const fields = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) fields[k] = encodeValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function decodeValue(wrapped) {
  if (!wrapped || typeof wrapped !== 'object') return null;
  if ('nullValue' in wrapped) return null;
  if ('booleanValue' in wrapped) return Boolean(wrapped.booleanValue);
  if ('integerValue' in wrapped) return Number(wrapped.integerValue);
  if ('doubleValue' in wrapped) return Number(wrapped.doubleValue);
  if ('stringValue' in wrapped) return String(wrapped.stringValue);
  if ('timestampValue' in wrapped) return String(wrapped.timestampValue);
  if ('arrayValue' in wrapped) {
    const values = wrapped.arrayValue?.values;
    return Array.isArray(values) ? values.map((v) => decodeValue(v)) : [];
  }
  if ('mapValue' in wrapped) {
    const out = {};
    const fields = wrapped.mapValue?.fields || {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = decodeValue(v);
    }
    return out;
  }
  return null;
}

function encodeDoc(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v !== undefined) fields[k] = encodeValue(v);
  }
  return { fields };
}

function decodeDoc(doc) {
  if (!doc || !doc.fields) return null;
  const out = {};
  for (const [k, v] of Object.entries(doc.fields)) {
    out[k] = decodeValue(v);
  }
  return out;
}

function docUrl(projectId, collectionPath, docId = '') {
  const cleanCol = String(collectionPath).replace(/^\/+|\/+$/g, '');
  const base = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${cleanCol}`;
  return docId ? `${base}/${encodeURIComponent(docId)}` : base;
}

export async function getFirestoreDoc(collectionPath, docId) {
  const auth = await getAccessToken();
  if (!auth) return null;
  const res = await fetch(docUrl(auth.projectId, collectionPath, docId), {
    headers: { Authorization: `Bearer ${auth.token}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || `Firestore GET failed (${res.status})`);
  }
  const data = await res.json();
  return decodeDoc(data);
}

export async function setFirestoreDoc(collectionPath, docId, payload) {
  const auth = await getAccessToken();
  if (!auth) return false;
  const res = await fetch(docUrl(auth.projectId, collectionPath, docId), {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${auth.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(encodeDoc(payload)),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || `Firestore PATCH failed (${res.status})`);
  }
  return true;
}

export async function deleteFirestoreDoc(collectionPath, docId) {
  const auth = await getAccessToken();
  if (!auth) return false;
  const res = await fetch(docUrl(auth.projectId, collectionPath, docId), {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${auth.token}` },
  });
  if (res.status === 404) return true;
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || `Firestore DELETE failed (${res.status})`);
  }
  return true;
}

export async function listFirestoreCollection(collectionPath, { pageSize = 30 } = {}) {
  const auth = await getAccessToken();
  if (!auth) return [];
  const res = await fetch(`${docUrl(auth.projectId, collectionPath)}?pageSize=${pageSize}`, {
    headers: { Authorization: `Bearer ${auth.token}` },
  });
  if (res.status === 404) return [];
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || `Firestore LIST failed (${res.status})`);
  }
  const data = await res.json();
  const docs = Array.isArray(data.documents) ? data.documents : [];
  return docs.map((d) => decodeDoc(d)).filter(Boolean);
}
