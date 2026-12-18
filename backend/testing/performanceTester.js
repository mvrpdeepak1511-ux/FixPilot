import { MODULE_KEYS, SEVERITY, VERIFICATION_STATUS } from '../utils/constants.js';
import {
  createIssue,
  createModuleResult,
  sanitizeUrlForEvidence,
  throwIfAborted,
} from '../services/browserManager.js';

const SLOW_RESOURCE_THRESHOLD_MS = 1000;

export function createPerformanceTester(page, options = {}) {
  const targetUrl = options.targetUrl || '';
  let attached = false;

  async function attach() {
    if (attached || !page) return;
    attached = true;

    await page.addInitScript(() => {
      if (window.__fixpilotPerfInstalled) return;
      window.__fixpilotPerfInstalled = true;
      window.__fixpilotPerfData = {
        lcpMs: null,
        fcpMs: null,
        lcpElement: null,
      };

      try {
        const paintObserver = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            if (entry.name === 'first-contentful-paint') {
              window.__fixpilotPerfData.fcpMs = Math.round(entry.startTime);
            }
          }
        });
        paintObserver.observe({ type: 'paint', buffered: true });
      } catch {
        // Paint observer unsupported
      }

      try {
        const lcpObserver = new PerformanceObserver((list) => {
          const entries = list.getEntries();
          const last = entries[entries.length - 1];
          if (last) {
            window.__fixpilotPerfData.lcpMs = Math.round(last.startTime);
            window.__fixpilotPerfData.lcpElement = last.element ? last.element.tagName.toLowerCase() : null;
          }
        });
        lcpObserver.observe({ type: 'largest-contentful-paint', buffered: true });
      } catch {
        // LCP observer unsupported
      }
    });
  }

  async function collect({ signal, networkMonitor = null } = {}) {
    throwIfAborted(signal);

    if (!page) {
      return createModuleResult({
        moduleKey: MODULE_KEYS.PERFORMANCE,
        status: 'unavailable',
        measurable: false,
        summary: 'Page instance unavailable for performance measurement.',
      });
    }

    // Wait for compositor paint & LCP emission after load (up to ~800ms)
    const deadline = Date.now() + 800;
    while (Date.now() < deadline) {
      throwIfAborted(signal);
      const ready = await page
        .evaluate(() => {
          const d = window.__fixpilotPerfData || {};
          const fcp = d.fcpMs ?? performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null;
          return fcp !== null && d.lcpMs !== null;
        })
        .catch(() => true);
      if (ready) break;
      await page.waitForTimeout(120).catch(() => {});
    }
    throwIfAborted(signal);

    const raw = await page.evaluate(() => {
      const perfData = window.__fixpilotPerfData || {};
      const navEntries = performance.getEntriesByType('navigation');
      const nav = navEntries && navEntries[0];

      let fcpMs = perfData.fcpMs;
      if (fcpMs === null || fcpMs === undefined) {
        const fcpEntry = performance.getEntriesByName('first-contentful-paint')[0];
        if (fcpEntry) fcpMs = Math.round(fcpEntry.startTime);
      }

      const lcpMs = perfData.lcpMs ?? null;
      const ttfbMs = nav ? Math.max(0, Math.round(nav.responseStart - nav.requestStart)) : null;
      const domContentLoadedMs = nav && nav.domContentLoadedEventEnd > 0
        ? Math.round(nav.domContentLoadedEventEnd - nav.startTime)
        : null;
      const loadEventEndMs = nav && nav.loadEventEnd > 0
        ? Math.round(nav.loadEventEnd - nav.startTime)
        : null;

      const resources = performance.getEntriesByType('resource').map((r) => ({
        name: r.name,
        initiatorType: r.initiatorType,
        durationMs: Math.round(r.duration),
        transferSize: typeof r.transferSize === 'number' ? r.transferSize : 0,
        encodedBodySize: typeof r.encodedBodySize === 'number' ? r.encodedBodySize : 0,
        responseStatus: typeof r.responseStatus === 'number' ? r.responseStatus : null,
      }));

      return {
        fcpMs,
        lcpMs,
        lcpElement: perfData.lcpElement || null,
        ttfbMs,
        domContentLoadedMs,
        loadEventEndMs,
        resources,
      };
    });

    const sanitizedResources = raw.resources.map((r) => ({
      ...r,
      url: sanitizeUrlForEvidence(r.name),
    }));

    const totalTransferBytes = sanitizedResources.reduce((sum, r) => sum + (r.transferSize || 0), 0);
    const slowResources = sanitizedResources
      .filter((r) => r.durationMs > SLOW_RESOURCE_THRESHOLD_MS)
      .sort((a, b) => b.durationMs - a.durationMs);

    const networkFailed = networkMonitor
      ? networkMonitor
          .getAllRecords()
          .filter((r) => !r.ok && !r.blockedByPolicy && !r.abortedByNavigation)
          .map((r) => ({ url: r.url, status: r.status, resourceType: r.resourceType, durationMs: r.durationMs }))
      : sanitizedResources
          .filter((r) => r.responseStatus !== null && r.responseStatus >= 400)
          .map((r) => ({ url: r.url, status: r.responseStatus, resourceType: r.initiatorType, durationMs: r.durationMs }));

    const issues = [];
    let passedChecks = 0;
    let failedChecks = 0;

    if (raw.lcpMs !== null) {
      if (raw.lcpMs <= 2500) {
        passedChecks += 1;
      } else {
        failedChecks += 1;
        issues.push(
          createIssue({
            moduleKey: MODULE_KEYS.PERFORMANCE,
            title: raw.lcpMs > 4000 ? 'Slow Largest Contentful Paint (LCP)' : 'Moderate Largest Contentful Paint (LCP)',
            severity: raw.lcpMs > 4000 ? SEVERITY.HIGH : SEVERITY.MEDIUM,
            verificationStatus: VERIFICATION_STATUS.CONFIRMED,
            affectedUrl: targetUrl,
            affectedElement: raw.lcpElement || 'document',
            expectedBehavior: 'Largest Contentful Paint should occur within 2,500ms in laboratory testing.',
            observedBehavior: `Laboratory LCP measured at ${raw.lcpMs}ms.`,
            evidence: { lcpMs: raw.lcpMs, lcpElement: raw.lcpElement, isLaboratoryMeasurement: true },
            dedupeKey: `${MODULE_KEYS.PERFORMANCE}::lcp::${targetUrl}`,
          })
        );
      }
    }

    if (raw.fcpMs !== null) {
      if (raw.fcpMs <= 1800) {
        passedChecks += 1;
      } else {
        failedChecks += 1;
        issues.push(
          createIssue({
            moduleKey: MODULE_KEYS.PERFORMANCE,
            title: raw.fcpMs > 3000 ? 'Slow First Contentful Paint (FCP)' : 'Moderate First Contentful Paint (FCP)',
            severity: raw.fcpMs > 3000 ? SEVERITY.HIGH : SEVERITY.MEDIUM,
            verificationStatus: VERIFICATION_STATUS.CONFIRMED,
            affectedUrl: targetUrl,
            affectedElement: 'document',
            expectedBehavior: 'First Contentful Paint should occur within 1,800ms in laboratory testing.',
            observedBehavior: `Laboratory FCP measured at ${raw.fcpMs}ms.`,
            evidence: { fcpMs: raw.fcpMs, isLaboratoryMeasurement: true },
            dedupeKey: `${MODULE_KEYS.PERFORMANCE}::fcp::${targetUrl}`,
          })
        );
      }
    }

    if (raw.ttfbMs !== null) {
      if (raw.ttfbMs <= 800) {
        passedChecks += 1;
      } else {
        failedChecks += 1;
        issues.push(
          createIssue({
            moduleKey: MODULE_KEYS.PERFORMANCE,
            title: 'Elevated Time to First Byte (TTFB)',
            severity: raw.ttfbMs > 1800 ? SEVERITY.HIGH : SEVERITY.MEDIUM,
            verificationStatus: VERIFICATION_STATUS.CONFIRMED,
            affectedUrl: targetUrl,
            affectedElement: 'document',
            expectedBehavior: 'Server response TTFB should be 800ms or less.',
            observedBehavior: `Laboratory TTFB measured at ${raw.ttfbMs}ms.`,
            evidence: { ttfbMs: raw.ttfbMs, isLaboratoryMeasurement: true },
            dedupeKey: `${MODULE_KEYS.PERFORMANCE}::ttfb::${targetUrl}`,
          })
        );
      }
    }

    for (const slow of slowResources.slice(0, 10)) {
      failedChecks += 1;
      issues.push(
        createIssue({
          moduleKey: MODULE_KEYS.PERFORMANCE,
          title: `Slow resource load (${slow.durationMs}ms)`,
          severity: slow.durationMs > 2500 ? SEVERITY.HIGH : SEVERITY.MEDIUM,
          verificationStatus: VERIFICATION_STATUS.CONFIRMED,
          affectedUrl: slow.url,
          affectedElement: `${slow.initiatorType}: ${slow.url}`,
          expectedBehavior: `Resources should finish loading within ${SLOW_RESOURCE_THRESHOLD_MS}ms.`,
          observedBehavior: `Resource (${slow.initiatorType}) took ${slow.durationMs}ms to load.`,
          evidence: {
            url: slow.url,
            initiatorType: slow.initiatorType,
            durationMs: slow.durationMs,
            transferSize: slow.transferSize,
            isLaboratoryMeasurement: true,
          },
          dedupeKey: `${MODULE_KEYS.PERFORMANCE}::slow_resource::${slow.url}`,
        })
      );
    }

    if (slowResources.length === 0) {
      passedChecks += 1;
    }

    const totalChecks = passedChecks + failedChecks;
    const measurable = raw.lcpMs !== null || raw.fcpMs !== null || raw.ttfbMs !== null;

    return createModuleResult({
      moduleKey: MODULE_KEYS.PERFORMANCE,
      status: !measurable ? 'unavailable' : failedChecks > 0 ? 'issues_found' : 'passed',
      measurable,
      totalChecks,
      passedChecks,
      failedChecks,
      needsReviewChecks: 0,
      skippedChecks: 0,
      summary: measurable
        ? `Laboratory timing: TTFB ${raw.ttfbMs ?? 'n/a'}ms, FCP ${raw.fcpMs ?? 'n/a'}ms, LCP ${raw.lcpMs ?? 'n/a'}ms; ${slowResources.length} slow resource(s).`
        : 'Performance timing metrics unavailable.',
      metrics: {
        isLaboratoryMeasurement: true,
        measurementNote: 'Laboratory metrics measured in headless Chromium before interactive actions.',
        ttfbMs: raw.ttfbMs,
        fcpMs: raw.fcpMs,
        lcpMs: raw.lcpMs,
        domContentLoadedMs: raw.domContentLoadedMs,
        loadEventEndMs: raw.loadEventEndMs,
        lcpElement: raw.lcpElement,
        totalTransferBytes,
        totalTransferSizeBytes: totalTransferBytes,
        resourceCount: sanitizedResources.length,
        slowResourceCount: slowResources.length,
        slowResourcesCount: slowResources.length,
        slowResources: slowResources.slice(0, 15).map((r) => ({
          url: r.url,
          initiatorType: r.initiatorType,
          durationMs: r.durationMs,
          transferSize: r.transferSize,
        })),
        failedResourceCount: networkFailed.length,
        failedResourcesCount: networkFailed.length,
        failedResources: networkFailed.slice(0, 15),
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
