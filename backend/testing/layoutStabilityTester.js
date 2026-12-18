import { MODULE_KEYS, SEVERITY, VERIFICATION_STATUS } from '../utils/constants.js';
import { sleep } from '../utils/helpers.js';
import {
  BROWSER_SELECTOR_FN,
  createIssue,
  createModuleResult,
  throwIfAborted,
} from '../services/browserManager.js';

export function createLayoutStabilityTester(page, options = {}) {
  const targetUrl = options.targetUrl || '';
  let attached = false;

  async function attach() {
    if (attached || !page) return;
    attached = true;

    await page.addInitScript(
      `(function() {
        if (window.__fixpilotClsInstalled) return;
        window.__fixpilotClsInstalled = true;
        ${BROWSER_SELECTOR_FN}
        window.__fixpilotClsEntries = [];
        try {
          const observer = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              if (entry.hadRecentInput) continue;
              const sources = Array.isArray(entry.sources)
                ? entry.sources
                    .map((s) => (s && s.node ? __fixpilotGetSelector(s.node) : ''))
                    .filter(Boolean)
                : [];
              window.__fixpilotClsEntries.push({
                value: entry.value,
                startTime: Math.round(entry.startTime),
                sources,
              });
            }
          });
          observer.observe({ type: 'layout-shift', buffered: true });
        } catch (e) {
          window.__fixpilotClsUnsupported = true;
        }
      })();`
    );
  }

  async function collect({ signal, waitAfterLoadMs = 1200 } = {}) {
    throwIfAborted(signal);

    if (!page) {
      return createModuleResult({
        moduleKey: MODULE_KEYS.LAYOUT_STABILITY,
        status: 'unavailable',
        measurable: false,
        summary: 'Page instance unavailable for layout stability measurement.',
      });
    }

    // Wait briefly so post-load dynamic banners/injections (e.g. ~800-900ms) register before interactive actions
    if (waitAfterLoadMs > 0) {
      const elapsedSinceLoad = await page.evaluate(() => {
        const nav = performance.getEntriesByType('navigation')[0];
        if (!nav || !nav.loadEventEnd) return 0;
        return Math.max(0, performance.now() - nav.loadEventEnd);
      }).catch(() => 0);

      const remainingWait = Math.max(0, waitAfterLoadMs - elapsedSinceLoad);
      if (remainingWait > 0) {
        await sleep(Math.min(remainingWait, 2500), signal);
      }
    }

    throwIfAborted(signal);

    const data = await page.evaluate(() => {
      if (window.__fixpilotClsUnsupported) {
        return { supported: false, entries: [] };
      }
      return {
        supported: Boolean(window.__fixpilotClsInstalled),
        entries: Array.isArray(window.__fixpilotClsEntries) ? window.__fixpilotClsEntries : [],
      };
    });

    if (!data.supported) {
      return createModuleResult({
        moduleKey: MODULE_KEYS.LAYOUT_STABILITY,
        status: 'unavailable',
        measurable: false,
        summary: 'LayoutShift PerformanceObserver was not installed or is unsupported.',
        metrics: { isLaboratoryMeasurement: true },
        issues: [],
        screenshots: [],
      });
    }

    // Standard CLS session-window maximum (max 5s window, max 1s gap)
    const entries = [...data.entries].sort((a, b) => a.startTime - b.startTime);
    const sessionWindows = [];
    let currentWindow = null;

    for (const entry of entries) {
      if (
        !currentWindow ||
        entry.startTime - currentWindow.lastShiftTime > 1000 ||
        entry.startTime - currentWindow.startTime > 5000
      ) {
        currentWindow = {
          startTime: entry.startTime,
          lastShiftTime: entry.startTime,
          value: entry.value,
          shiftCount: 1,
        };
        sessionWindows.push(currentWindow);
      } else {
        currentWindow.lastShiftTime = entry.startTime;
        currentWindow.value += entry.value;
        currentWindow.shiftCount += 1;
      }
    }

    const clsRaw = sessionWindows.reduce((max, w) => Math.max(max, w.value), 0);
    const cls = Number(clsRaw.toFixed(4));

    const contributingSelectors = Array.from(
      new Set(entries.flatMap((e) => e.sources || []).filter(Boolean))
    );

    const issues = [];
    let passedChecks = 1;
    let failedChecks = 0;

    if (cls > 0.1) {
      passedChecks = 0;
      failedChecks = 1;
      const isPoor = cls > 0.25;
      const primarySelector = contributingSelectors[0] || 'body';

      issues.push(
        createIssue({
          moduleKey: MODULE_KEYS.LAYOUT_STABILITY,
          title: isPoor
            ? `High Cumulative Layout Shift (CLS ${cls})`
            : `Moderate Cumulative Layout Shift (CLS ${cls})`,
          severity: isPoor ? SEVERITY.HIGH : SEVERITY.MEDIUM,
          verificationStatus: VERIFICATION_STATUS.CONFIRMED,
          affectedUrl: targetUrl,
          affectedElement: primarySelector,
          expectedBehavior: 'Cumulative Layout Shift (CLS) should remain <= 0.10 during page load.',
          observedBehavior: `Laboratory CLS measured at ${cls} across ${entries.length} layout shift(s); affected elements: ${contributingSelectors.slice(0, 5).join(', ') || 'unspecified'}.`,
          evidence: {
            cls,
            shiftCount: entries.length,
            sessionWindowCount: sessionWindows.length,
            contributingSelectors,
            shifts: entries.slice(0, 15),
            isLaboratoryMeasurement: true,
          },
          dedupeKey: `${MODULE_KEYS.LAYOUT_STABILITY}::cls::${targetUrl}`,
        })
      );
    }

    return createModuleResult({
      moduleKey: MODULE_KEYS.LAYOUT_STABILITY,
      status: failedChecks > 0 ? 'issues_found' : 'passed',
      measurable: true,
      totalChecks: 1,
      passedChecks,
      failedChecks,
      needsReviewChecks: 0,
      skippedChecks: 0,
      summary:
        failedChecks > 0
          ? `Detected layout instability with laboratory CLS of ${cls} (${entries.length} shift event(s)).`
          : `Layout remained stable during load (laboratory CLS ${cls}).`,
      metrics: {
        isLaboratoryMeasurement: true,
        cls,
        shiftCount: entries.length,
        sessionWindows: sessionWindows.map((w) => ({
          startTime: w.startTime,
          lastShiftTime: w.lastShiftTime,
          value: Number(w.value.toFixed(4)),
          shiftCount: w.shiftCount,
        })),
        contributingSelectors,
        shifts: entries.slice(0, 20),
      },
      issues,
      screenshots: [],
    });
  }

  return {
    attach,
    collect,
  };
}
