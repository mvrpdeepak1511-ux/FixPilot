import os from 'node:os';
import { chromium } from 'playwright';
import dns from 'node:dns/promises';
import net from 'node:net';
import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from '../config/environment.js';
import { CATEGORY_LABELS, SEVERITY, VERIFICATION_STATUS } from '../utils/constants.js';
import { sanitizeFilename, truncateString, safeUrlOrigin } from '../utils/helpers.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('browserManager');

const SENSITIVE_QUERY_KEYS = new Set([
  'token',
  'access_token',
  'refresh_token',
  'auth',
  'authorization',
  'key',
  'api_key',
  'apikey',
  'secret',
  'password',
  'passwd',
  'session',
  'sessionid',
  'sid',
  'code',
  'jwt',
]);

export function throwIfAborted(signal) {
  if (signal?.aborted) {
    const err = new Error('Operation cancelled');
    err.name = 'AbortError';
    err.code = 'SCAN_CANCELLED';
    throw err;
  }
}

export function sanitizeUrlForEvidence(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return '';
  try {
    const parsed = new URL(rawUrl);
    for (const [k] of parsed.searchParams.entries()) {
      if (SENSITIVE_QUERY_KEYS.has(k.toLowerCase())) {
        parsed.searchParams.set(k, '[REDACTED]');
      }
    }
    if (parsed.password) parsed.password = '[REDACTED]';
    if (parsed.username) parsed.username = '[REDACTED]';
    return parsed.toString();
  } catch {
    return truncateString(rawUrl, 300);
  }
}

export function sanitizeErrorText(text, maxLength = 800) {
  if (typeof text !== 'string') return '';
  let cleaned = text
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/Basic\s+[A-Za-z0-9+/=]+/gi, 'Basic [REDACTED]')
    .replace(/([?&](?:token|access_token|api_key|apikey|secret|password|auth|session)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/(cookie|set-cookie|authorization)\s*[:=]\s*[^\r\n;]+/gi, '$1: [REDACTED]');
  return truncateString(cleaned, maxLength);
}

function ipv4ToInt(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

export function isPrivateOrInternalIp(ip) {
  if (!ip) return true;
  let normalized = ip.trim().toLowerCase();
  const zoneIndex = normalized.indexOf('%');
  if (zoneIndex !== -1) normalized = normalized.slice(0, zoneIndex);

  if (normalized.startsWith('::ffff:')) {
    normalized = normalized.slice(7);
  }

  const version = net.isIP(normalized);
  if (version === 4) {
    const num = ipv4ToInt(normalized);
    if (num === null) return true;
    const inRange = (start, end) => num >= ipv4ToInt(start) && num <= ipv4ToInt(end);
    return (
      inRange('0.0.0.0', '0.255.255.255') ||
      inRange('10.0.0.0', '10.255.255.255') ||
      inRange('100.64.0.0', '100.127.255.255') ||
      inRange('127.0.0.0', '127.255.255.255') ||
      inRange('169.254.0.0', '169.254.255.255') ||
      inRange('172.16.0.0', '172.31.255.255') ||
      inRange('192.168.0.0', '192.168.255.255') ||
      inRange('224.0.0.0', '255.255.255.255')
    );
  }

  if (version === 6) {
    if (normalized === '::' || normalized === '::1') return true;
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
    if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) {
      return true;
    }
    return false;
  }

  return true;
}

function isAllowedDemoOrigin(parsedUrl, allowedOrigin) {
  if (!env.ALLOW_LOCAL_DEMO) return false;
  const origin = parsedUrl.origin.toLowerCase();
  const demoOrigin = safeUrlOrigin(env.DEMO_STORE_URL).toLowerCase();
  const ownPort = String(env.PORT);
  const port = parsedUrl.port || (parsedUrl.protocol === 'https:' ? '443' : '80');

  if (port === ownPort && (parsedUrl.hostname === 'localhost' || parsedUrl.hostname === '127.0.0.1' || parsedUrl.hostname === '::1')) {
    return false;
  }

  if (allowedOrigin && origin === allowedOrigin.toLowerCase()) {
    return true;
  }
  if (demoOrigin && origin === demoOrigin) {
    return true;
  }
  return false;
}

export function createDefaultRequestPolicy({ allowedOrigin = '' } = {}) {
  const dnsCache = new Map();

  return async function defaultRequestPolicy(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') {
      return { allowed: false, reason: 'Empty URL' };
    }
    if (rawUrl === 'about:blank' || rawUrl.startsWith('data:') || rawUrl.startsWith('blob:')) {
      return { allowed: true };
    }

    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return { allowed: false, reason: 'Malformed URL' };
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { allowed: false, reason: `Blocked protocol ${parsed.protocol}` };
    }

    const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const ownPort = String(env.PORT);
    const targetPort = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
    if (
      targetPort === ownPort &&
      (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '0.0.0.0')
    ) {
      return { allowed: false, reason: 'Blocked FixPilot internal port' };
    }

    if (isAllowedDemoOrigin(parsed, allowedOrigin)) {
      return { allowed: true };
    }

    if (hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
      return { allowed: false, reason: `Blocked internal hostname ${hostname}` };
    }

    if (net.isIP(hostname)) {
      if (isPrivateOrInternalIp(hostname)) {
        return { allowed: false, reason: `Blocked private IP ${hostname}` };
      }
      return { allowed: true };
    }

    let records = dnsCache.get(hostname);
    if (!records) {
      try {
        records = await dns.lookup(hostname, { all: true, verbatim: true });
        dnsCache.set(hostname, records);
      } catch {
        return { allowed: false, reason: `DNS lookup failed for ${hostname}` };
      }
    }

    for (const rec of records) {
      if (isPrivateOrInternalIp(rec.address)) {
        return { allowed: false, reason: `Resolved private IP ${rec.address}` };
      }
    }

    return { allowed: true };
  };
}

async function findInstalledChromiumExecutable() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }

  const cacheRoots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'ms-playwright') : '',
    path.join(os.homedir(), '.cache', 'ms-playwright'),
  ].filter(Boolean);

  for (const root of cacheRoots) {
    try {
      const entries = await fs.readdir(root, { withFileTypes: true });
      const chromiumDirs = entries
        .filter((e) => e.isDirectory() && /^chromium-\d+$/i.test(e.name))
        .map((e) => e.name)
        .sort()
        .reverse();

      for (const dirName of chromiumDirs) {
        const candidates = [
          path.join(root, dirName, 'chrome-win64', 'chrome.exe'),
          path.join(root, dirName, 'chrome-linux', 'chrome'),
          path.join(root, dirName, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
        ];
        for (const candidate of candidates) {
          try {
            const stat = await fs.stat(candidate);
            if (stat.isFile()) return candidate;
          } catch {
            // Try next candidate
          }
        }
      }
    } catch {
      // Ignore missing cache root
    }
  }
  return null;
}

export async function launchBrowser(options = {}) {
  const { signal, ...launchOverrides } = options;
  throwIfAborted(signal);

  const envExecutable = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined;
  const baseLaunchOptions = {
    headless: true,
    ...(envExecutable ? { executablePath: envExecutable } : {}),
    ...launchOverrides,
  };

  try {
    const browser = await chromium.launch(baseLaunchOptions);
    logger.info('Launched Playwright Chromium headless browser');
    return browser;
  } catch (primaryErr) {
    const msg = String(primaryErr?.message || '');
    const shouldTryChannel =
      !baseLaunchOptions.channel &&
      !baseLaunchOptions.executablePath &&
      (msg.includes('spawn') || msg.includes('headless_shell') || msg.includes('Executable'));

    if (!shouldTryChannel) {
      throw primaryErr;
    }

    logger.warn('Default headless shell launch failed, falling back to full chromium channel', {
      error: msg,
    });
    try {
      const browser = await chromium.launch({
        ...baseLaunchOptions,
        channel: 'chromium',
      });
      logger.info('Launched Playwright Chromium via chromium channel');
      return browser;
    } catch (channelErr) {
      const localExe = await findInstalledChromiumExecutable();
      if (localExe) {
        logger.warn('Falling back to locally installed ms-playwright Chromium executable', { executablePath: localExe });
        return chromium.launch({
          ...baseLaunchOptions,
          executablePath: localExe,
        });
      }
      for (const fallbackChannel of ['chrome', 'msedge']) {
        try {
          const browser = await chromium.launch({
            ...baseLaunchOptions,
            channel: fallbackChannel,
          });
          logger.info(`Launched Playwright browser via ${fallbackChannel} channel`);
          return browser;
        } catch {
          // Try next channel
        }
      }
      throw channelErr;
    }
  }
}

export async function createScanContext(browser, options = {}) {
  const {
    targetUrl = '',
    requestPolicy,
    allowedOrigin = safeUrlOrigin(targetUrl),
    viewport = { width: 1440, height: 900 },
    userAgent,
    onBlockedRequest,
    signal,
  } = options;

  throwIfAborted(signal);

  const context = await browser.newContext({
    viewport,
    ignoreHTTPSErrors: false,
    ...(userAgent ? { userAgent } : {}),
  });

  const policyFn =
    typeof requestPolicy === 'function'
      ? requestPolicy
      : createDefaultRequestPolicy({ allowedOrigin });

  const blockedRequests = [];

  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = request.url();

    if (signal?.aborted) {
      try {
        await route.abort('aborted');
      } catch {
        // ignore abort errors during teardown
      }
      return;
    }

    if (url === 'about:blank' || url.startsWith('data:') || url.startsWith('blob:')) {
      await route.continue();
      return;
    }

    let decision;
    try {
      decision = await policyFn(url, {
        resourceType: request.resourceType(),
        isNavigationRequest: request.isNavigationRequest(),
        method: request.method(),
      });
    } catch (err) {
      decision = { allowed: false, reason: err?.message || 'Policy check failed' };
    }

    const allowed = typeof decision === 'boolean' ? decision : Boolean(decision?.allowed);
    if (!allowed) {
      const reason = typeof decision === 'object' ? decision?.reason || 'Blocked by outbound request policy' : 'Blocked';
      const entry = {
        url: sanitizeUrlForEvidence(url),
        resourceType: request.resourceType(),
        reason,
        timestamp: new Date().toISOString(),
      };
      blockedRequests.push(entry);
      if (typeof onBlockedRequest === 'function') {
        try {
          onBlockedRequest(entry);
        } catch {
          // ignore callback errors
        }
      }
      try {
        await route.abort('accessdenied');
      } catch {
        // ignore if context closed
      }
      return;
    }

    try {
      await route.continue();
    } catch {
      // ignore if request already finished or context closed
    }
  });

  return { context, blockedRequests, policyFn };
}

export async function closeContext(context) {
  if (!context) return;
  try {
    if (typeof context.unrouteAll === 'function') {
      await context.unrouteAll({ behavior: 'ignoreErrors' });
    }
  } catch {
    // ignore unroute errors
  }
  try {
    await context.close();
  } catch {
    // ignore close errors
  }
}

export async function closeBrowser(browser) {
  if (!browser) return;
  try {
    await browser.close();
  } catch {
    // ignore close errors
  }
}

export function createModuleResult({
  moduleKey,
  status = 'passed',
  measurable = true,
  totalChecks = 0,
  passedChecks = 0,
  failedChecks = 0,
  needsReviewChecks = 0,
  skippedChecks = 0,
  summary = '',
  metrics = {},
  issues = [],
  screenshots = [],
}) {
  return {
    moduleKey,
    status,
    measurable,
    totalChecks,
    passedChecks,
    failedChecks,
    needsReviewChecks,
    skippedChecks,
    summary,
    metrics,
    issues,
    screenshots,
  };
}

export function createIssue({
  moduleKey,
  title,
  severity = SEVERITY.MEDIUM,
  verificationStatus = VERIFICATION_STATUS.CONFIRMED,
  affectedUrl = '',
  affectedElement = '',
  expectedBehavior = '',
  observedBehavior = '',
  evidence = {},
  screenshotFilename = null,
  dedupeKey,
  occurrenceCount = 1,
}) {
  return {
    moduleKey,
    category: CATEGORY_LABELS[moduleKey] || moduleKey,
    title,
    severity,
    verificationStatus,
    affectedUrl: sanitizeUrlForEvidence(affectedUrl),
    affectedElement: truncateString(String(affectedElement || ''), 240),
    expectedBehavior,
    observedBehavior,
    evidence,
    screenshotFilename: screenshotFilename || null,
    dedupeKey: dedupeKey || `${moduleKey}::${title}::${affectedElement || affectedUrl}`,
    occurrenceCount,
  };
}

export async function captureEvidenceScreenshot({
  page,
  locator = null,
  scanId = 'scan',
  label = 'capture',
  viewport = 'desktop',
  fullPage = false,
  captureScreenshot = null,
  screenshotsDir = env.SCREENSHOTS_DIR,
}) {
  if (!page) return null;

  try {
    if (typeof captureScreenshot === 'function') {
      const res = await captureScreenshot({ page, locator, label, viewport, fullPage });
      if (!res) return null;
      if (typeof res === 'string') {
        return {
          filename: res,
          label,
          viewport,
          capturedAt: new Date().toISOString(),
        };
      }
      return {
        filename: res.filename,
        label: res.label || label,
        viewport: res.viewport || viewport,
        capturedAt: res.capturedAt || new Date().toISOString(),
      };
    }

    const dir = screenshotsDir || env.SCREENSHOTS_DIR;
    await fs.mkdir(dir, { recursive: true });
    const filename = `${sanitizeFilename(scanId)}_${sanitizeFilename(label)}_${Date.now()}.png`;
    const filePath = path.join(dir, filename);

    if (locator) {
      try {
        await locator.scrollIntoViewIfNeeded({ timeout: 2000 });
        await locator.screenshot({ path: filePath, timeout: 4000 });
        return { filename, label, viewport, capturedAt: new Date().toISOString() };
      } catch {
        // Fallback to page screenshot if element cannot be screenshotted directly
      }
    }

    await page.screenshot({ path: filePath, fullPage, timeout: 6000 });
    return { filename, label, viewport, capturedAt: new Date().toISOString() };
  } catch (err) {
    logger.warn('Failed to capture screenshot', { label, error: err?.message });
    return null;
  }
}

export const BROWSER_SELECTOR_FN = `function __fixpilotGetSelector(el) {
  if (!el || el.nodeType !== 1) return '';
  if (el.id) return '#' + CSS.escape(el.id);
  const testId = el.getAttribute && (el.getAttribute('data-testid') || el.getAttribute('data-test'));
  if (testId) return '[data-testid="' + testId.replace(/"/g, '\\"') + '"]';
  const parts = [];
  let cur = el;
  while (cur && cur.nodeType === 1 && parts.length < 4) {
    let seg = cur.tagName.toLowerCase();
    if (cur.id) {
      seg = '#' + CSS.escape(cur.id);
      parts.unshift(seg);
      break;
    }
    const cls = typeof cur.className === 'string'
      ? cur.className.trim().split(/\\s+/).filter(Boolean).slice(0, 2)
      : [];
    if (cls.length) {
      seg += '.' + cls.map((c) => CSS.escape(c)).join('.');
    } else if (cur.parentElement) {
      const siblings = Array.from(cur.parentElement.children).filter((s) => s.tagName === cur.tagName);
      if (siblings.length > 1) {
        seg += ':nth-of-type(' + (siblings.indexOf(cur) + 1) + ')';
      }
    }
    parts.unshift(seg);
    cur = cur.parentElement;
  }
  return parts.join(' > ');
}`;
