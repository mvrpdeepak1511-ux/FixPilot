import { getSessionToken, storeSessionToken } from './utilities.js';

const API_BASE_STORAGE_KEY = 'fixpilot_api_base';

function normalizeBaseUrl(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/\/+$/, '');
}

/**
 * Resolves the configured backend API base URL.
 * Priority: window.FIXPILOT_API_BASE -> <meta name="fixpilot-api-base"> -> localStorage -> same-origin ('').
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
  }
  return '';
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
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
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
  return headers;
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

async function requestJson(pathOrUrl, options = {}) {
  const resolvedUrl = buildApiUrl(pathOrUrl);
  let response;
  try {
    response = await fetch(resolvedUrl, {
      credentials: getCredentialsMode(),
      ...options,
    });
  } catch (networkErr) {
    const err = new Error(
      'Unable to reach the FixPilot backend server. Verify the server is running and CORS/API base URL settings match.'
    );
    err.status = 0;
    err.code = 'NETWORK_ERROR';
    err.isNetworkError = true;
    err.cause = networkErr;
    throw err;
  }

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return response.json().catch(() => null);
  }
  const text = await response.text().catch(() => '');
  return text ? { message: text } : null;
}

export async function getHealth() {
  return requestJson('/api/health');
}

export async function listScans() {
  return requestJson('/api/scans');
}

export async function createScan({ url, authorized = true, mode = 'analyze', useDemo = false }) {
  const data = await requestJson('/api/scans', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ url, authorized, mode, useDemo }),
  });

  if (data?.scanId && data?.sessionToken) {
    storeSessionToken(data.scanId, data.sessionToken);
  }
  return data;
}

export async function getScanStatus(scanId) {
  return requestJson(`/api/scans/${encodeURIComponent(scanId)}`, {
    headers: buildHeaders(scanId),
  });
}

export async function cancelScan(scanId) {
  return requestJson(`/api/scans/${encodeURIComponent(scanId)}/cancel`, {
    method: 'POST',
    headers: buildHeaders(scanId, { 'Content-Type': 'application/json' }),
  });
}

export async function getScanReport(scanId) {
  return requestJson(`/api/scans/${encodeURIComponent(scanId)}/report`, {
    headers: buildHeaders(scanId),
  });
}

export async function downloadScanReport(scanId) {
  const url = getReportDownloadUrl(scanId);
  let response;
  try {
    response = await fetch(url, {
      credentials: getCredentialsMode(),
      headers: buildHeaders(scanId),
    });
  } catch (networkErr) {
    const err = new Error('Unable to reach backend to export report.');
    err.status = 0;
    err.code = 'NETWORK_ERROR';
    err.isNetworkError = true;
    err.cause = networkErr;
    throw err;
  }

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }
  return response.blob();
}

export async function retryAiDiagnosis(scanId) {
  return requestJson(`/api/scans/${encodeURIComponent(scanId)}/diagnosis`, {
    method: 'POST',
    headers: buildHeaders(scanId, { 'Content-Type': 'application/json' }),
  });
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
