import { getSessionToken, storeSessionToken } from './utilities.js';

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

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    credentials: 'same-origin',
    ...options,
  });

  let payload = null;
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    payload = await response.json().catch(() => null);
  } else {
    const text = await response.text().catch(() => '');
    payload = text ? { message: text } : null;
  }

  if (!response.ok) {
    const message =
      payload?.error?.message ||
      payload?.message ||
      payload?.error ||
      `Request failed with status ${response.status}`;
    const err = new Error(message);
    err.status = response.status;
    err.code = payload?.error?.code || payload?.code || '';
    err.payload = payload;
    throw err;
  }

  return payload;
}

export async function getHealth() {
  return requestJson('/api/health');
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

export async function retryAiDiagnosis(scanId) {
  return requestJson(`/api/scans/${encodeURIComponent(scanId)}/diagnosis`, {
    method: 'POST',
    headers: buildHeaders(scanId, { 'Content-Type': 'application/json' }),
  });
}

export function getReportDownloadUrl(scanId) {
  const token = getSessionToken(scanId);
  const base = `/api/scans/${encodeURIComponent(scanId)}/report?download=true`;
  return token ? `${base}&token=${encodeURIComponent(token)}` : base;
}

export function openScanEvents(scanId) {
  const token = getSessionToken(scanId);
  const base = `/api/scans/${encodeURIComponent(scanId)}/events`;
  const url = token ? `${base}?token=${encodeURIComponent(token)}` : base;
  return new EventSource(url);
}

export function resolveScreenshotUrl(scanId, filename, providedUrl = '') {
  const token = getSessionToken(scanId);
  if (providedUrl) {
    if (!token || providedUrl.includes('token=')) return providedUrl;
    const sep = providedUrl.includes('?') ? '&' : '?';
    return `${providedUrl}${sep}token=${encodeURIComponent(token)}`;
  }
  if (!scanId || !filename) return '';
  const base = `/api/scans/${encodeURIComponent(scanId)}/screenshots/${encodeURIComponent(filename)}`;
  return token ? `${base}?token=${encodeURIComponent(token)}` : base;
}
