import { MODULE_KEYS, SEVERITY, VERIFICATION_STATUS } from '../utils/constants.js';
import {
  createIssue,
  createModuleResult,
  sanitizeErrorText,
  sanitizeUrlForEvidence,
  throwIfAborted,
} from '../services/browserManager.js';

const BROWSER_RESOURCE_CONSOLE_RE =
  /^Failed to load resource:\s*the server responded with a status of\s+(\d{3})/i;

function classifyErrorSeverity(message, isPageError) {
  const text = String(message || '');
  if (isPageError) {
    if (/(ReferenceError|TypeError|SyntaxError|RangeError|URIError|EvalError|Cannot read propert|is not defined|is not a function)/i.test(text)) {
      return SEVERITY.HIGH;
    }
    return SEVERITY.HIGH;
  }
  return SEVERITY.MEDIUM;
}

function normalizeStackHead(stack) {
  if (!stack) return '';
  const lines = String(stack)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 4);
  return sanitizeErrorText(lines.join(' | '), 400);
}

export function createJavascriptMonitor(page, options = {}) {
  const targetUrl = options.targetUrl || '';
  const rawEvents = [];
  let activeInteraction = null;
  let attached = false;
  let pageErrorHandler = null;
  let consoleHandler = null;

  function setInteraction(label) {
    activeInteraction = label ? String(label) : null;
  }

  function clearInteraction() {
    activeInteraction = null;
  }

  async function attach() {
    if (attached || !page) return;
    attached = true;

    await page.addInitScript(() => {
      window.__fixpilotJsMonitorInstalled = true;
    });

    pageErrorHandler = (err) => {
      const message = sanitizeErrorText(err?.message || String(err || 'Uncaught JavaScript error'), 400);
      const stack = normalizeStackHead(err?.stack || '');
      const currentUrl = page.url() || targetUrl;
      rawEvents.push({
        kind: 'pageerror',
        level: 'error',
        message,
        stack,
        sourceUrl: sanitizeUrlForEvidence(currentUrl),
        interactionLabel: activeInteraction,
        timestamp: new Date().toISOString(),
      });
    };

    consoleHandler = (msg) => {
      const type = msg.type();
      if (type !== 'error' && type !== 'warning') return;
      const text = sanitizeErrorText(msg.text() || '', 400);
      const loc = msg.location ? msg.location() : {};
      const sourceUrl = sanitizeUrlForEvidence(loc?.url || page.url() || targetUrl);

      rawEvents.push({
        kind: 'console',
        level: type,
        message: text,
        stack: loc?.url ? `${sourceUrl}:${loc.lineNumber ?? 0}:${loc.columnNumber ?? 0}` : '',
        sourceUrl,
        interactionLabel: activeInteraction,
        timestamp: new Date().toISOString(),
      });
    };

    page.on('pageerror', pageErrorHandler);
    page.on('console', consoleHandler);
  }

  function detach() {
    if (!attached || !page) return;
    if (pageErrorHandler) page.off('pageerror', pageErrorHandler);
    if (consoleHandler) page.off('console', consoleHandler);
    attached = false;
  }

  function getEventsSince(index = 0) {
    return rawEvents.slice(index);
  }

  function getEventCount() {
    return rawEvents.length;
  }

  async function collect({ signal } = {}) {
    throwIfAborted(signal);

    if (!attached) {
      return createModuleResult({
        moduleKey: MODULE_KEYS.JAVASCRIPT,
        status: 'unavailable',
        measurable: false,
        totalChecks: 0,
        passedChecks: 0,
        failedChecks: 0,
        needsReviewChecks: 0,
        skippedChecks: 1,
        summary: 'JavaScript monitor was not attached before navigation.',
        metrics: {},
        issues: [],
        screenshots: [],
      });
    }

    const groupedErrors = new Map();
    const warnings = [];
    const resourceConsoleErrors = [];

    for (const ev of rawEvents) {
      if (ev.level === 'warning') {
        warnings.push(ev);
        continue;
      }

      if (ev.kind === 'console' && BROWSER_RESOURCE_CONSOLE_RE.test(ev.message)) {
        resourceConsoleErrors.push(ev);
        continue;
      }

      const key = `${ev.kind}::${ev.message}::${ev.interactionLabel || 'page_load'}`;
      const existing = groupedErrors.get(key);
      if (existing) {
        existing.occurrenceCount += 1;
        existing.timestamps.push(ev.timestamp);
      } else {
        groupedErrors.set(key, {
          ...ev,
          occurrenceCount: 1,
          timestamps: [ev.timestamp],
          dedupeKey: `${MODULE_KEYS.JAVASCRIPT}::${key}`,
        });
      }
    }

    const issues = [];
    for (const errGroup of groupedErrors.values()) {
      const isPageError = errGroup.kind === 'pageerror';
      const severity = classifyErrorSeverity(errGroup.message, isPageError);
      const contextLabel = errGroup.interactionLabel
        ? `during "${errGroup.interactionLabel}"`
        : 'during page execution';

      issues.push(
        createIssue({
          moduleKey: MODULE_KEYS.JAVASCRIPT,
          title: isPageError
            ? `Uncaught JavaScript exception ${contextLabel}`
            : `Console error logged ${contextLabel}`,
          severity,
          verificationStatus: VERIFICATION_STATUS.CONFIRMED,
          affectedUrl: errGroup.sourceUrl || targetUrl,
          affectedElement: errGroup.interactionLabel || 'window',
          expectedBehavior: 'Scripts should execute without uncaught exceptions or runtime console errors.',
          observedBehavior: `${errGroup.message}${errGroup.occurrenceCount > 1 ? ` (occurred ${errGroup.occurrenceCount} times)` : ''}`,
          evidence: {
            kind: errGroup.kind,
            message: errGroup.message,
            stack: errGroup.stack,
            interactionLabel: errGroup.interactionLabel,
            occurrenceCount: errGroup.occurrenceCount,
            timestamps: errGroup.timestamps.slice(0, 5),
          },
          dedupeKey: errGroup.dedupeKey,
          occurrenceCount: errGroup.occurrenceCount,
        })
      );
    }

    const failedChecks = issues.length;
    const totalChecks = Math.max(1, 1 + failedChecks);
    const passedChecks = failedChecks === 0 ? 1 : 0;

    return createModuleResult({
      moduleKey: MODULE_KEYS.JAVASCRIPT,
      status: failedChecks > 0 ? 'issues_found' : 'passed',
      measurable: true,
      totalChecks,
      passedChecks,
      failedChecks,
      needsReviewChecks: 0,
      skippedChecks: 0,
      summary:
        failedChecks > 0
          ? `Detected ${failedChecks} unique JavaScript runtime error(s) and ${warnings.length} console warning(s).`
          : `No uncaught JavaScript exceptions or script console errors detected (${warnings.length} warning(s)).`,
      metrics: {
        uncaughtExceptionCount: Array.from(groupedErrors.values()).filter((e) => e.kind === 'pageerror').length,
        consoleErrorCount: Array.from(groupedErrors.values()).filter((e) => e.kind === 'console').length,
        consoleWarningCount: warnings.length,
        browserResourceConsoleErrorsCount: resourceConsoleErrors.length,
        warnings: warnings.slice(0, 20),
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
    getEventsSince,
    getEventCount,
    collect,
  };
}
