export const SCAN_STAGES = Object.freeze([
  { key: 'validating', label: 'Validating URL', weight: 4 },
  { key: 'launching', label: 'Launching Chromium', weight: 6 },
  { key: 'loading', label: 'Loading website', weight: 8 },
  { key: 'links', label: 'Inspecting links', weight: 8 },
  { key: 'buttons', label: 'Testing interactions', weight: 10 },
  { key: 'images', label: 'Checking images', weight: 8 },
  { key: 'forms', label: 'Inspecting forms', weight: 8 },
  { key: 'javascript', label: 'Monitoring JavaScript', weight: 6 },
  { key: 'network', label: 'Analyzing network requests', weight: 8 },
  { key: 'responsive', label: 'Testing responsive layouts', weight: 10 },
  { key: 'performance', label: 'Measuring performance', weight: 6 },
  { key: 'cls', label: 'Checking layout stability', weight: 6 },
  { key: 'scoring', label: 'Calculating health score', weight: 4 },
  { key: 'ai', label: 'Generating AI diagnosis', weight: 5 },
  { key: 'report', label: 'Preparing report', weight: 3 },
]);

export const MODULE_KEYS = Object.freeze({
  LINKS: 'brokenLinks',
  BUTTONS: 'buttonFunctionality',
  IMAGES: 'imageIntegrity',
  FORMS: 'formFunctionality',
  JAVASCRIPT: 'javascriptStability',
  NETWORK: 'apiReliability',
  RESPONSIVE: 'mobileResponsiveness',
  PERFORMANCE: 'loadingPerformance',
  LAYOUT_STABILITY: 'layoutStability',
});

export const CATEGORY_LABELS = Object.freeze({
  [MODULE_KEYS.LINKS]: 'Broken Links',
  [MODULE_KEYS.BUTTONS]: 'Button Functionality',
  [MODULE_KEYS.IMAGES]: 'Image Integrity',
  [MODULE_KEYS.FORMS]: 'Form Functionality',
  [MODULE_KEYS.JAVASCRIPT]: 'JavaScript Stability',
  [MODULE_KEYS.NETWORK]: 'API Reliability',
  [MODULE_KEYS.RESPONSIVE]: 'Mobile Responsiveness',
  [MODULE_KEYS.PERFORMANCE]: 'Loading Performance',
  [MODULE_KEYS.LAYOUT_STABILITY]: 'Layout Stability',
});

export const HISTORY_STORAGE_KEY = 'fixpilot_scan_history';
export const MAX_HISTORY_ITEMS = 10;

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function getQueryParam(name) {
  const params = new URLSearchParams(window.location.search);
  return params.get(name) || '';
}

export function normalizeUrlInput(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed)) return trimmed;
  if (/^(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  return `https://${trimmed}`;
}

export function isValidHttpUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    if (!host) return false;
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return true;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
      return host.split('.').every((part) => Number(part) >= 0 && Number(part) <= 255);
    }
    return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,63}$/.test(host);
  } catch {
    return false;
  }
}

export function formatDuration(ms) {
  const num = Number(ms);
  if (!Number.isFinite(num) || num < 0) return '—';
  if (num < 1000) return `${Math.round(num)}ms`;
  const totalSeconds = Math.floor(num / 1000);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  if (mins === 0) {
    return num < 10000 ? `${(num / 1000).toFixed(1)}s` : `${secs}s`;
  }
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

export function formatDateTime(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatBytes(bytes) {
  const num = Number(bytes);
  if (!Number.isFinite(num) || num < 0) return '—';
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  return `${(num / (1024 * 1024)).toFixed(2)} MB`;
}

export function getScoreClassification(score) {
  if (score === null || score === undefined || Number.isNaN(Number(score))) {
    return { label: 'Insufficient Data', badgeClass: 'badge--warning', color: '#FBBF24' };
  }
  const n = Number(score);
  if (n >= 90) return { label: 'Excellent', badgeClass: 'badge--success', color: '#34D399' };
  if (n >= 75) return { label: 'Good', badgeClass: 'badge--cyan', color: '#45D8FF' };
  if (n >= 50) return { label: 'Needs Improvement', badgeClass: 'badge--warning', color: '#FBBF24' };
  return { label: 'Poor', badgeClass: 'badge--danger', color: '#FB7185' };
}

export function getSeverityMeta(severity) {
  const key = String(severity || 'medium').toLowerCase();
  switch (key) {
    case 'critical':
      return { label: 'Critical', badgeClass: 'badge--danger', color: '#FB7185', rank: 4 };
    case 'high':
      return { label: 'High', badgeClass: 'badge--high', color: '#FB923C', rank: 3 };
    case 'medium':
      return { label: 'Medium', badgeClass: 'badge--warning', color: '#FBBF24', rank: 2 };
    default:
      return { label: 'Low', badgeClass: 'badge--info', color: '#60A5FA', rank: 1 };
  }
}

export function getVerificationMeta(status) {
  const key = String(status || 'needs_review').toLowerCase();
  switch (key) {
    case 'confirmed':
      return { label: 'Confirmed', badgeClass: 'badge--success' };
    case 'unavailable':
      return { label: 'Unavailable', badgeClass: 'badge--neutral' };
    default:
      return { label: 'Needs Review', badgeClass: 'badge--warning' };
  }
}

export function storeSessionToken(scanId, token) {
  if (!scanId || !token) return;
  try {
    sessionStorage.setItem(`fixpilot_token_${scanId}`, token);
  } catch {
    // Ignore storage quota errors
  }
}

export function getSessionToken(scanId) {
  if (!scanId) return '';
  const queryToken = getQueryParam('token');
  if (queryToken) {
    storeSessionToken(scanId, queryToken);
    return queryToken;
  }
  try {
    return sessionStorage.getItem(`fixpilot_token_${scanId}`) || '';
  } catch {
    return '';
  }
}

export function getScanHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveScanHistoryItem(summaryItem) {
  if (!summaryItem || !summaryItem.scanId) return;
  try {
    const sanitized = {
      scanId: String(summaryItem.scanId),
      targetUrl: String(summaryItem.targetUrl || ''),
      status: String(summaryItem.status || 'COMPLETED'),
      mode: String(summaryItem.mode || 'analyze'),
      createdAt: summaryItem.createdAt || new Date().toISOString(),
      overallScore:
        summaryItem.overallScore === null || summaryItem.overallScore === undefined
          ? null
          : Number(summaryItem.overallScore),
      classification: String(summaryItem.classification || 'Insufficient Data'),
      insufficientData: Boolean(summaryItem.insufficientData),
      totalIssues: Number(summaryItem.totalIssues || 0),
      criticalIssues: Number(summaryItem.criticalIssues || 0),
      failedRequests: Number(summaryItem.failedRequests || 0),
      pageLoadTimeMs:
        summaryItem.pageLoadTimeMs === null || summaryItem.pageLoadTimeMs === undefined
          ? null
          : Number(summaryItem.pageLoadTimeMs),
      isDemoTarget: Boolean(summaryItem.isDemoTarget),
    };

    const existing = getScanHistory().filter((item) => item.scanId !== sanitized.scanId);
    const updated = [sanitized, ...existing].slice(0, MAX_HISTORY_ITEMS);
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(updated));
  } catch {
    // Ignore localStorage failures
  }
}

export function clearScanHistory() {
  try {
    localStorage.removeItem(HISTORY_STORAGE_KEY);
  } catch {
    // Ignore localStorage failures
  }
}

export function initLucideIcons(root = document) {
  try {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons({ root });
    }
  } catch {
    // Clean fallback: inline SVGs remain intact
  }
}
