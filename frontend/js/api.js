import { getSessionToken, storeSessionToken } from './utilities.js';

export const PRODUCTION_API_BASE = 'https://fixpilot-jmhu.onrender.com';
const API_BASE_STORAGE_KEY = 'fixpilot_api_base';
const AUTH_TOKEN_STORAGE_KEY = 'fixpilot_auth_token';
const GUEST_MODE_STORAGE_KEY = 'fixpilot_guest_mode';
const DEFAULT_WAKE_TIMEOUT_MS = 90000;
const HEALTH_ATTEMPT_TIMEOUT_MS = 10000;
const WAKE_RETRY_DELAY_MS = 2500;
const TRANSIENT_STATUS_CODES = new Set([502, 503, 504]);

let wakePromise = null;
let backendReady = false;
let activeCreateScanPromise = null;
const statusListeners = new Set();

function isLocalHostname(hostname) {
  const host = String(hostname || '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

function normalizeBaseUrl(raw) {
  if (typeof raw !== 'string') return '';
  let trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (!isLocalHostname(parsed.hostname) && parsed.protocol === 'http:') {
      parsed.protocol = 'https:';
      trimmed = parsed.toString().replace(/\/+$/, '');
    }
  } catch {
    // Keep as-is if relative
  }
  return trimmed;
}

/**
 * Resolves the centralized backend API base URL.
 * Priority:
 *  1. window.FIXPILOT_API_BASE
 *  2. <meta name="fixpilot-api-base">
 *  3. localStorage.getItem('fixpilot_api_base')
 *  4. Same-origin ('') in local development or on the Render backend host itself
 *  5. PRODUCTION_API_BASE ('https://fixpilot-jmhu.onrender.com') for separate production frontends (e.g. Cloudflare Pages)
 */
export function getApiBaseUrl() {
  if (typeof window !== 'undefined') {
    if (typeof window.FIXPILOT_API_BASE === 'string' && window.FIXPILOT_API_BASE.trim()) {
      return normalizeBaseUrl(window.FIXPILOT_API_BASE);
    }
    if (typeof document !== 'undefined') {
      const meta = document.querySelector('meta[name="fixpilot-api-base"]');
      const metaVal = meta?.getAttribute('content');
      if (metaVal && metaVal.trim()) {
        return normalizeBaseUrl(metaVal);
      }
    }
    try {
      const stored = window.localStorage?.getItem(API_BASE_STORAGE_KEY);
      if (stored && stored.trim()) {
        return normalizeBaseUrl(stored);
      }
    } catch {
      // Ignore storage access errors
    }
    if (isLocalHostname(window.location.hostname) || window.location.origin === PRODUCTION_API_BASE) {
      return '';
    }
    return PRODUCTION_API_BASE;
  }
  return PRODUCTION_API_BASE;
}

export function setApiBaseUrl(url) {
  const normalized = normalizeBaseUrl(url);
  if (typeof window === 'undefined') return normalized;
  try {
    if (normalized) {
      window.localStorage?.setItem(API_BASE_STORAGE_KEY, normalized);
    } else {
      window.localStorage?.removeItem(API_BASE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage access errors
  }
  return normalized;
}

export function buildApiUrl(pathOrUrl) {
  if (!pathOrUrl) return '';
  if (/^https?:\/\//i.test(pathOrUrl)) {
    return normalizeBaseUrl(pathOrUrl);
  }
  const base = getApiBaseUrl();
  if (!base) return pathOrUrl;
  return `${base}${pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`}`;
}

function isCrossOriginApi() {
  const base = getApiBaseUrl();
  if (!base || typeof window === 'undefined') return false;
  try {
    return new URL(base, window.location.origin).origin !== window.location.origin;
  } catch {
    return false;
  }
}

function getCredentialsMode() {
  return isCrossOriginApi() ? 'include' : 'same-origin';
}

function buildHeaders(scanId, extra = {}) {
  const headers = {
    Accept: 'application/json',
    ...extra,
  };
  const token = scanId ? getSessionToken(scanId) : '';
  if (token) {
    headers['X-FixPilot-Token'] = token;
  }
  const authToken = getStoredAuthToken();
  if (authToken && !headers.Authorization) {
    headers.Authorization = `Bearer ${authToken}`;
  }
  return headers;
}

export function getStoredAuthToken() {
  try {
    return window.localStorage?.getItem(AUTH_TOKEN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function setStoredAuthToken(token) {
  try {
    if (token) {
      window.localStorage?.setItem(AUTH_TOKEN_STORAGE_KEY, token);
    } else {
      window.localStorage?.removeItem(AUTH_TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export function isGuestModeChosen() {
  try {
    return window.localStorage?.getItem(GUEST_MODE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setGuestModeChosen(enabled) {
  try {
    if (enabled) {
      window.localStorage?.setItem(GUEST_MODE_STORAGE_KEY, '1');
    } else {
      window.localStorage?.removeItem(GUEST_MODE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

function notifyBackendStatus(detail) {
  for (const listener of statusListeners) {
    try {
      listener(detail);
    } catch {
      // Ignore listener errors
    }
  }
}

export function onBackendStatus(listener) {
  if (typeof listener !== 'function') return () => {};
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

export function isBackendReady() {
  return backendReady;
}

export function isTransientBackendError(err) {
  if (!err) return false;
  if (err.isNetworkError || err.status === 0) return true;
  return TRANSIENT_STATUS_CODES.has(Number(err.status));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithTimeout(url, options = {}, timeoutMs = HEALTH_ATTEMPT_TIMEOUT_MS) {
  const controller = new AbortController();
  const externalSignal = options.signal;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

async function parseErrorResponse(response) {
  let payload = null;
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    payload = await response.json().catch(() => null);
  } else {
    const text = await response.text().catch(() => '');
    payload = text ? { message: text } : null;
  }

  const message =
    payload?.error?.message ||
    payload?.message ||
    (typeof payload?.error === 'string' ? payload.error : '') ||
    `Request failed with status ${response.status}`;
  const err = new Error(message);
  err.status = response.status;
  err.code = payload?.error?.code || payload?.code || '';
  err.payload = payload;
  return err;
}

async function performFetchOnce(pathOrUrl, options = {}, { timeoutMs = 20000 } = {}) {
  const resolvedUrl = buildApiUrl(pathOrUrl);
  const authToken = getStoredAuthToken();
  const mergedHeaders = {
    ...(options.headers || {}),
  };
  if (authToken && !mergedHeaders.Authorization) {
    mergedHeaders.Authorization = `Bearer ${authToken}`;
  }
  let response;
  try {
    response = await fetchWithTimeout(
      resolvedUrl,
      {
        credentials: getCredentialsMode(),
        ...options,
        headers: mergedHeaders,
      },
      timeoutMs
    );
  } catch (networkErr) {
    const err = new Error(
      'Unable to reach the FixPilot analysis engine. The backend may still be starting up.'
    );
    err.status = 0;
    err.code = networkErr?.name === 'AbortError' ? 'REQUEST_TIMEOUT' : 'NETWORK_ERROR';
    err.isNetworkError = true;
    err.cause = networkErr;
    throw err;
  }

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  backendReady = true;
  return response;
}

/**
 * Wakes up the Render backend by polling /api/health for up to 90 seconds,
 * handling cold-start 502/503 responses and network timeouts gracefully.
 */
export async function wakeBackend({ maxWaitMs = DEFAULT_WAKE_TIMEOUT_MS, onStatus } = {}) {
  if (wakePromise) {
    if (typeof onStatus === 'function') {
      const unsub = onBackendStatus(onStatus);
      return wakePromise.finally(unsub);
    }
    return wakePromise;
  }

  const emit = (detail) => {
    notifyBackendStatus(detail);
    if (typeof onStatus === 'function') {
      try {
        onStatus(detail);
      } catch {
        // Ignore callback error
      }
    }
  };

  wakePromise = (async () => {
    const startedAt = Date.now();
    let attempt = 0;
    let lastError = null;

    while (Date.now() - startedAt < maxWaitMs) {
      attempt += 1;
      const elapsedMs = Date.now() - startedAt;

      if (attempt > 1) {
        emit({
          state: 'waking',
          attempt,
          elapsedMs,
          message: 'Starting analysis engine...',
        });
      }

      try {
        const res = await performFetchOnce('/api/health', {}, { timeoutMs: HEALTH_ATTEMPT_TIMEOUT_MS });
        const data = await res.json().catch(() => ({ status: 'ok' }));
        backendReady = true;
        emit({
          state: 'ready',
          attempt,
          elapsedMs: Date.now() - startedAt,
          data,
          message: 'Analysis engine ready.',
        });
        return data;
      } catch (err) {
        lastError = err;
        backendReady = false;
        if (!isTransientBackendError(err)) {
          emit({
            state: 'failed',
            attempt,
            elapsedMs: Date.now() - startedAt,
            error: err,
            message: err.message,
          });
          throw err;
        }

        const remainingMs = maxWaitMs - (Date.now() - startedAt);
        if (remainingMs <= 0) break;

        emit({
          state: 'waking',
          attempt,
          elapsedMs: Date.now() - startedAt,
          error: err,
          message: 'Starting analysis engine...',
        });

        await sleep(Math.min(WAKE_RETRY_DELAY_MS, remainingMs));
      }
    }

    const timeoutErr = new Error(
      lastError?.message ||
        'The analysis engine did not respond within 90 seconds. Please retry.'
    );
    timeoutErr.status = lastError?.status ?? 503;
    timeoutErr.code = 'BACKEND_WAKE_TIMEOUT';
    timeoutErr.isNetworkError = Boolean(lastError?.isNetworkError);
    emit({
      state: 'failed',
      attempt,
      elapsedMs: Date.now() - startedAt,
      error: timeoutErr,
      message: timeoutErr.message,
    });
    throw timeoutErr;
  })().finally(() => {
    wakePromise = null;
  });

  return wakePromise;
}

async function requestJson(pathOrUrl, options = {}, { retryOnColdStart = false } = {}) {
  try {
    const response = await performFetchOnce(pathOrUrl, options);
    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      return response.json().catch(() => null);
    }
    const text = await response.text().catch(() => '');
    return text ? { message: text } : null;
  } catch (err) {
    if (retryOnColdStart && isTransientBackendError(err)) {
      await wakeBackend({ maxWaitMs: DEFAULT_WAKE_TIMEOUT_MS });
      const retryResp = await performFetchOnce(pathOrUrl, options);
      const contentType = retryResp.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        return retryResp.json().catch(() => null);
      }
      const text = await retryResp.text().catch(() => '');
      return text ? { message: text } : null;
    }
    throw err;
  }
}

export async function getHealth() {
  return requestJson('/api/health');
}

export async function listScans() {
  return requestJson('/api/scans', {}, { retryOnColdStart: true });
}

export async function createScan({ url, authorized = true, mode = 'analyze', useDemo = false, onWakeStatus } = {}) {
  if (activeCreateScanPromise) {
    return activeCreateScanPromise;
  }

  activeCreateScanPromise = (async () => {
    if (!backendReady) {
      await wakeBackend({ maxWaitMs: DEFAULT_WAKE_TIMEOUT_MS, onStatus: onWakeStatus });
    }

    const postOptions = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ url, authorized, mode, useDemo }),
    };

    let data;
    try {
      const response = await performFetchOnce('/api/scans', postOptions, { timeoutMs: 25000 });
      data = await response.json().catch(() => null);
    } catch (err) {
      if (isTransientBackendError(err)) {
        backendReady = false;
        await wakeBackend({ maxWaitMs: DEFAULT_WAKE_TIMEOUT_MS, onStatus: onWakeStatus });
        const retryResponse = await performFetchOnce('/api/scans', postOptions, { timeoutMs: 25000 });
        data = await retryResponse.json().catch(() => null);
      } else {
        throw err;
      }
    }

    if (data?.scanId && data?.sessionToken) {
      storeSessionToken(data.scanId, data.sessionToken);
    }
    return data;
  })().finally(() => {
    activeCreateScanPromise = null;
  });

  return activeCreateScanPromise;
}

export async function getScanStatus(scanId) {
  return requestJson(
    `/api/scans/${encodeURIComponent(scanId)}`,
    {
      headers: buildHeaders(scanId),
    },
    { retryOnColdStart: true }
  );
}

export async function cancelScan(scanId) {
  return requestJson(`/api/scans/${encodeURIComponent(scanId)}/cancel`, {
    method: 'POST',
    headers: buildHeaders(scanId, { 'Content-Type': 'application/json' }),
  });
}

export async function getScanReport(scanId) {
  return requestJson(
    `/api/scans/${encodeURIComponent(scanId)}/report`,
    {
      headers: buildHeaders(scanId),
    },
    { retryOnColdStart: true }
  );
}

export async function downloadScanReport(scanId) {
  const url = getReportDownloadUrl(scanId);
  try {
    const response = await performFetchOnce(url, { headers: buildHeaders(scanId) }, { timeoutMs: 25000 });
    return response.blob();
  } catch (err) {
    if (isTransientBackendError(err)) {
      await wakeBackend({ maxWaitMs: DEFAULT_WAKE_TIMEOUT_MS });
      const retryResp = await performFetchOnce(url, { headers: buildHeaders(scanId) }, { timeoutMs: 25000 });
      return retryResp.blob();
    }
    throw err;
  }
}

export async function retryAiDiagnosis(scanId) {
  return requestJson(
    `/api/scans/${encodeURIComponent(scanId)}/diagnosis`,
    {
      method: 'POST',
      headers: buildHeaders(scanId, { 'Content-Type': 'application/json' }),
    },
    { retryOnColdStart: true }
  );
}

export async function generateRepairPlan(scanId, { issueId = null } = {}) {
  return requestJson(
    `/api/scans/${encodeURIComponent(scanId)}/repair`,
    {
      method: 'POST',
      headers: buildHeaders(scanId, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(issueId ? { issueId } : {}),
    },
    { retryOnColdStart: true }
  );
}

export async function applyRepairPatches(scanId) {
  return requestJson(
    `/api/scans/${encodeURIComponent(scanId)}/repair/apply`,
    {
      method: 'POST',
      headers: buildHeaders(scanId, { 'Content-Type': 'application/json' }),
    },
    { retryOnColdStart: true }
  );
}

export async function getRepairPlan(scanId) {
  return requestJson(
    `/api/scans/${encodeURIComponent(scanId)}/repair`,
    {
      headers: buildHeaders(scanId),
    },
    { retryOnColdStart: true }
  );
}

export function getRepairDownloadUrl(scanId, format = 'patch') {
  const token = getSessionToken(scanId);
  const base = `/api/scans/${encodeURIComponent(scanId)}/repair/download?format=${encodeURIComponent(format)}`;
  return buildApiUrl(token ? `${base}&token=${encodeURIComponent(token)}` : base);
}

export async function downloadRepairPatch(scanId, format = 'patch') {
  const url = getRepairDownloadUrl(scanId, format);
  try {
    const response = await performFetchOnce(url, { headers: buildHeaders(scanId) }, { timeoutMs: 25000 });
    return response.blob();
  } catch (err) {
    if (isTransientBackendError(err)) {
      await wakeBackend({ maxWaitMs: DEFAULT_WAKE_TIMEOUT_MS });
      const retryResp = await performFetchOnce(url, { headers: buildHeaders(scanId) }, { timeoutMs: 25000 });
      return retryResp.blob();
    }
    throw err;
  }
}

export function getReportDownloadUrl(scanId) {
  const token = getSessionToken(scanId);
  const base = `/api/scans/${encodeURIComponent(scanId)}/report?download=true`;
  return buildApiUrl(token ? `${base}&token=${encodeURIComponent(token)}` : base);
}

export function openScanEvents(scanId) {
  const token = getSessionToken(scanId);
  const base = `/api/scans/${encodeURIComponent(scanId)}/events`;
  const url = buildApiUrl(token ? `${base}?token=${encodeURIComponent(token)}` : base);
  return isCrossOriginApi() ? new EventSource(url, { withCredentials: true }) : new EventSource(url);
}

export function resolveScreenshotUrl(scanId, filename, providedUrl = '') {
  const token = getSessionToken(scanId);
  if (providedUrl) {
    const withToken =
      !token || providedUrl.includes('token=')
        ? providedUrl
        : `${providedUrl}${providedUrl.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
    return buildApiUrl(withToken);
  }
  if (!scanId || !filename) return '';
  const base = `/api/scans/${encodeURIComponent(scanId)}/screenshots/${encodeURIComponent(filename)}`;
  return buildApiUrl(token ? `${base}?token=${encodeURIComponent(token)}` : base);
}


/* ==========================================================================
   Authentication & GitHub Integration API
   ========================================================================== */

export async function getAuthStatus() {
  return requestJson('/api/auth/me', {}, { retryOnColdStart: true });
}

export async function registerUser({ email, password }) {
  return requestJson('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ email, password }),
  });
}

export async function loginUser({ email, password }) {
  const data = await requestJson('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (data?.authToken) {
    setStoredAuthToken(data.authToken);
    setGuestModeChosen(false);
  }
  return data;
}

export async function resendVerificationEmail({ email, password, pendingToken } = {}) {
  return requestJson('/api/auth/resend-verification', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ email, password, pendingToken }),
  });
}

export async function requestPasswordReset({ email }) {
  return requestJson('/api/auth/password-reset', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ email }),
  });
}

export async function logoutUser() {
  try {
    await requestJson('/api/auth/logout', { method: 'POST' });
  } finally {
    setStoredAuthToken('');
  }
}

export async function getGithubStatus() {
  return requestJson('/api/github/status', {}, { retryOnColdStart: true });
}

export async function startGithubConnect(returnTo = window.location.href) {
  const data = await requestJson(
    `/api/github/connect?mode=json&returnTo=${encodeURIComponent(returnTo)}`
  );
  if (data?.authorizeUrl) {
    window.location.href = data.authorizeUrl;
  }
  return data;
}

export async function disconnectGithub() {
  return requestJson('/api/github/disconnect', { method: 'POST' });
}

export async function listGithubRepos() {
  return requestJson('/api/github/repos');
}

export async function listGithubBranches(owner, repo) {
  return requestJson(`/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches`);
}

export async function proposeRepoRepairs(scanId, { owner, repo, branch }) {
  return requestJson(`/api/scans/${encodeURIComponent(scanId)}/repair/propose`, {
    method: 'POST',
    headers: buildHeaders(scanId, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ owner, repo, branch }),
  });
}

export async function applyRepoRepairs(scanId, { owner, repo, baseBranch, approved, approvedEdits }) {
  return requestJson(`/api/scans/${encodeURIComponent(scanId)}/repair/apply-repo`, {
    method: 'POST',
    headers: buildHeaders(scanId, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ owner, repo, baseBranch, approved, approvedEdits }),
  });
}

export async function createRepoPullRequest(scanId, { owner, repo, branchName, baseBranch, approvedPr, title, body }) {
  return requestJson(`/api/scans/${encodeURIComponent(scanId)}/repair/pr`, {
    method: 'POST',
    headers: buildHeaders(scanId, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ owner, repo, branchName, baseBranch, approvedPr, title, body }),
  });
}
