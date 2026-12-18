import { MODULE_KEYS, SEVERITY, VERIFICATION_STATUS } from '../utils/constants.js';
import { safeUrlOrigin } from '../utils/helpers.js';
import {
  createIssue,
  createModuleResult,
  sanitizeErrorText,
  sanitizeUrlForEvidence,
  throwIfAborted,
} from '../services/browserManager.js';

const SENSITIVE_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'set-cookie2',
  'x-api-key',
  'x-auth-token',
  'x-fixpilot-token',
]);

function sanitizeHeaders(headersObj) {
  if (!headersObj || typeof headersObj !== 'object') return {};
  const safe = {};
  for (const [key, value] of Object.entries(headersObj)) {
    const lower = key.toLowerCase();
    if (SENSITIVE_HEADERS.has(lower) || lower.includes('token') || lower.includes('secret') || lower.includes('cookie')) {
      continue;
    }
    if (lower === 'content-type' || lower === 'cache-control' || lower === 'content-length') {
      safe[lower] = String(value);
    }
  }
  return safe;
}

export function createNetworkMonitor(page, options = {}) {
  const targetUrl = options.targetUrl || '';
  const targetOrigin = safeUrlOrigin(targetUrl);
  const requestsByObj = new Map();
  const completedRequests = [];
  const failedImageRequests = [];
  let attached = false;
  let activeInteraction = null;

  let onRequest;
  let onResponse;
  let onRequestFailed;

  function setInteraction(label) {
    activeInteraction = label ? String(label) : null;
  }

  function clearInteraction() {
    activeInteraction = null;
  }

  function classifyParty(url) {
    if (!targetOrigin) return true;
    const origin = safeUrlOrigin(url);
    return !origin || origin === targetOrigin;
  }

  async function attach() {
    if (attached || !page) return;
    attached = true;

    await page.addInitScript(() => {
      window.__fixpilotNetworkMonitorInstalled = true;
    });

    onRequest = (request) => {
      requestsByObj.set(request, {
        url: sanitizeUrlForEvidence(request.url()),
        method: request.method(),
        resourceType: request.resourceType(),
        isFirstParty: classifyParty(request.url()),
        startTime: Date.now(),
        interactionLabel: activeInteraction,
      });
    };

    onResponse = (response) => {
      const request = response.request();
      const meta = requestsByObj.get(request) || {
        url: sanitizeUrlForEvidence(request.url()),
        method: request.method(),
        resourceType: request.resourceType(),
        isFirstParty: classifyParty(request.url()),
        startTime: Date.now(),
        interactionLabel: activeInteraction,
      };
      requestsByObj.delete(request);

      const status = response.status();
      const durationMs = Math.max(0, Date.now() - meta.startTime);
      const record = {
        ...meta,
        status,
        statusText: response.statusText() || '',
        durationMs,
        ok: status < 400,
        headers: sanitizeHeaders(response.headers()),
      };

      completedRequests.push(record);

      if (meta.resourceType === 'image' && status >= 400) {
        failedImageRequests.push(record);
      }
    };

    onRequestFailed = (request) => {
      const meta = requestsByObj.get(request) || {
        url: sanitizeUrlForEvidence(request.url()),
        method: request.method(),
        resourceType: request.resourceType(),
        isFirstParty: classifyParty(request.url()),
        startTime: Date.now(),
        interactionLabel: activeInteraction,
      };
      requestsByObj.delete(request);

      const failureText = sanitizeErrorText(request.failure()?.errorText || 'Network request failed', 200);
      const durationMs = Math.max(0, Date.now() - meta.startTime);
      const blockedByPolicy = failureText.includes('ERR_ACCESS_DENIED') || failureText.includes('ERR_BLOCKED_BY_CLIENT');
      const abortedByNavigation = failureText.includes('ERR_ABORTED');

      const record = {
        ...meta,
        status: 0,
        statusText: failureText,
        durationMs,
        ok: false,
        failed: true,
        blockedByPolicy,
        abortedByNavigation,
        headers: {},
      };

      completedRequests.push(record);

      if (meta.resourceType === 'image' && !blockedByPolicy && !abortedByNavigation) {
        failedImageRequests.push(record);
      }
    };

    page.on('request', onRequest);
    page.on('response', onResponse);
    page.on('requestfailed', onRequestFailed);
  }

  function detach() {
    if (!attached || !page) return;
    if (onRequest) page.off('request', onRequest);
    if (onResponse) page.off('response', onResponse);
    if (onRequestFailed) page.off('requestfailed', onRequestFailed);
    attached = false;
  }

  function getFailedImages() {
    return [...failedImageRequests];
  }

  function getAllRecords() {
    return [...completedRequests];
  }

  async function collect({ signal } = {}) {
    throwIfAborted(signal);

    if (!attached) {
      return createModuleResult({
        moduleKey: MODULE_KEYS.NETWORK,
        status: 'unavailable',
        measurable: false,
        totalChecks: 0,
        passedChecks: 0,
        failedChecks: 0,
        needsReviewChecks: 0,
        skippedChecks: 1,
        summary: 'Network monitor was not attached before navigation.',
        metrics: {},
        issues: [],
        screenshots: [],
      });
    }

    const relevant = completedRequests.filter(
      (r) =>
        !r.url.startsWith('data:') &&
        !r.url.startsWith('blob:') &&
        !r.blockedByPolicy &&
        !r.abortedByNavigation
    );

    const apiAndAssetRelevant = relevant.filter((r) => r.resourceType !== 'image');
    const issues = [];
    const seenKeys = new Set();

    let passedChecks = 0;
    let failedChecks = 0;
    let needsReviewChecks = 0;

    for (const req of apiAndAssetRelevant) {
      if (req.ok) {
        passedChecks += 1;
        continue;
      }

      const key = `${req.method}::${req.url}::${req.status || req.statusText}`;
      const isAuthOrRateLimit = req.status === 401 || req.status === 403 || req.status === 429;
      const isApiCall = req.resourceType === 'xhr' || req.resourceType === 'fetch';

      if (isAuthOrRateLimit && !req.isFirstParty) {
        needsReviewChecks += 1;
      } else if (isAuthOrRateLimit) {
        needsReviewChecks += 1;
      } else {
        failedChecks += 1;
      }

      if (seenKeys.has(key)) continue;
      seenKeys.add(key);

      let severity = SEVERITY.MEDIUM;
      if (req.status >= 500 || req.failed) {
        severity = isApiCall || req.resourceType === 'document' ? SEVERITY.HIGH : SEVERITY.MEDIUM;
      } else if (req.status === 404 || req.status === 410) {
        severity = isApiCall ? SEVERITY.HIGH : SEVERITY.MEDIUM;
      } else if (isAuthOrRateLimit) {
        severity = SEVERITY.LOW;
      }

      const verificationStatus = isAuthOrRateLimit
        ? VERIFICATION_STATUS.NEEDS_REVIEW
        : VERIFICATION_STATUS.CONFIRMED;

      const label = isApiCall ? 'API request' : `${req.resourceType} request`;
      const statusLabel = req.failed ? req.statusText : `HTTP ${req.status} ${req.statusText}`.trim();

      issues.push(
        createIssue({
          moduleKey: MODULE_KEYS.NETWORK,
          title: `${req.isFirstParty ? 'First-party' : 'Third-party'} ${label} failed (${statusLabel})`,
          severity,
          verificationStatus,
          affectedUrl: req.url,
          affectedElement: `${req.method} ${req.url}`,
          expectedBehavior: `${label} should complete with HTTP 2xx/3xx status.`,
          observedBehavior: `${req.method} ${req.url} failed with ${statusLabel} in ${req.durationMs}ms${req.interactionLabel ? ` during "${req.interactionLabel}"` : ''}.`,
          evidence: {
            method: req.method,
            url: req.url,
            resourceType: req.resourceType,
            status: req.status,
            statusText: req.statusText,
            durationMs: req.durationMs,
            isFirstParty: req.isFirstParty,
            interactionLabel: req.interactionLabel,
            headers: req.headers,
          },
          dedupeKey: `${MODULE_KEYS.NETWORK}::${key}`,
        })
      );
    }

    const totalChecks = passedChecks + failedChecks + needsReviewChecks;
    const firstParty = relevant.filter((r) => r.isFirstParty);
    const thirdParty = relevant.filter((r) => !r.isFirstParty);
    const slowRequests = relevant.filter((r) => r.durationMs > 1000);
    const blockedCount = completedRequests.filter((r) => r.blockedByPolicy).length;

    return createModuleResult({
      moduleKey: MODULE_KEYS.NETWORK,
      status: failedChecks > 0 || needsReviewChecks > 0 ? 'issues_found' : 'passed',
      measurable: totalChecks > 0,
      totalChecks,
      passedChecks,
      failedChecks,
      needsReviewChecks,
      skippedChecks: 0,
      summary:
        failedChecks > 0
          ? `Monitored ${totalChecks} requests: ${failedChecks} failed, ${needsReviewChecks} need review.`
          : `All ${passedChecks} monitored requests succeeded (${needsReviewChecks} require review).`,
      metrics: {
        totalRequests: relevant.length,
        firstPartyCount: firstParty.length,
        thirdPartyCount: thirdParty.length,
        failedCount: failedChecks,
        needsReviewCount: needsReviewChecks,
        apiRequestsCount: relevant.filter((r) => r.resourceType === 'xhr' || r.resourceType === 'fetch').length,
        slowRequestsCount: slowRequests.length,
        slowRequests: slowRequests.slice(0, 15).map((r) => ({
          url: r.url,
          resourceType: r.resourceType,
          durationMs: r.durationMs,
          status: r.status,
        })),
        blockedByPolicyCount: blockedCount,
        failedImageCount: failedImageRequests.length,
      },
      issues,
      screenshots: [],
    });
  }

  return {
    attach,
    detach,
    setInteraction,
    clearInteraction,
    getFailedImages,
    getAllRecords,
    collect,
  };
}
