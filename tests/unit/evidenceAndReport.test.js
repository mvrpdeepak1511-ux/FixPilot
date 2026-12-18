import { describe, expect, it } from 'vitest';
import {
  buildDeterministicIssueId,
  buildScreenshotUrl,
  normalizeAndDeduplicateIssues,
} from '../../backend/services/evidenceService.js';
import {
  buildReport,
  serializeReportJson,
} from '../../backend/services/reportService.js';
import { calculateHealthScore } from '../../backend/services/scoringService.js';
import { MODULE_KEYS, SEVERITY, VERIFICATION_STATUS } from '../../backend/utils/constants.js';

describe('evidenceService & reportService', () => {
  it('generates deterministic issue IDs and authenticated screenshot URLs', () => {
    const idA = buildDeterministicIssueId('brokenLinks::/missing::404');
    const idB = buildDeterministicIssueId('brokenLinks::/missing::404');
    const idC = buildDeterministicIssueId('brokenLinks::/other::404');

    expect(idA).toBe(idB);
    expect(idA).toMatch(/^iss_[a-f0-9]{12}$/);
    expect(idA).not.toBe(idC);

    const url = buildScreenshotUrl('scan_123', '../unsafe/shot.png', 'tok_abc');
    expect(url).toBe('/api/scans/scan_123/screenshots/shot.png?token=tok_abc');
    expect(buildScreenshotUrl('scan_123', '', 'tok_abc')).toBeNull();
  });

  it('deduplicates issues by dedupeKey, merges occurrenceCount, prefers stronger severity/verification, and sorts deterministically', () => {
    const moduleResults = {
      [MODULE_KEYS.LINKS]: {
        moduleKey: MODULE_KEYS.LINKS,
        status: 'issues_found',
        measurable: true,
        totalChecks: 5,
        passedChecks: 4,
        failedChecks: 1,
        issues: [
          {
            title: 'Broken link /deals',
            severity: SEVERITY.HIGH,
            verificationStatus: VERIFICATION_STATUS.CONFIRMED,
            affectedUrl: 'http://localhost:4000/deals',
            affectedElement: 'a[href="/deals"]',
            expectedBehavior: 'HTTP 200',
            observedBehavior: 'HTTP 404',
            dedupeKey: 'links::/deals::404',
          },
          {
            title: 'Broken link /deals',
            severity: SEVERITY.MEDIUM,
            verificationStatus: VERIFICATION_STATUS.NEEDS_REVIEW,
            affectedUrl: 'http://localhost:4000/deals',
            screenshotFilename: 'broken-link.png',
            dedupeKey: 'links::/deals::404',
          },
        ],
      },
      [MODULE_KEYS.JAVASCRIPT]: {
        moduleKey: MODULE_KEYS.JAVASCRIPT,
        status: 'issues_found',
        measurable: true,
        totalChecks: 1,
        passedChecks: 0,
        failedChecks: 1,
        issues: [
          {
            title: 'Uncaught ReferenceError',
            severity: SEVERITY.CRITICAL,
            verificationStatus: VERIFICATION_STATUS.CONFIRMED,
            affectedUrl: 'http://localhost:4000/',
            affectedElement: '#checkout-btn',
            expectedBehavior: 'Checkout proceeds',
            observedBehavior: 'ReferenceError',
            dedupeKey: 'js::checkout-ref-err',
          },
          {
            title: 'Possible console warning',
            severity: SEVERITY.HIGH,
            verificationStatus: VERIFICATION_STATUS.NEEDS_REVIEW,
            affectedUrl: 'http://localhost:4000/',
            dedupeKey: 'js::review-item',
          },
        ],
      },
    };

    const issues = normalizeAndDeduplicateIssues(moduleResults, 'scan_01', 'secret_tok');
    expect(issues).toHaveLength(3);

    // Order: critical confirmed -> high confirmed -> high needs_review
    expect(issues[0].severity).toBe(SEVERITY.CRITICAL);
    expect(issues[0].dedupeKey).toBe('js::checkout-ref-err');

    expect(issues[1].severity).toBe(SEVERITY.HIGH);
    expect(issues[1].verificationStatus).toBe(VERIFICATION_STATUS.CONFIRMED);
    expect(issues[1].occurrenceCount).toBe(2);
    expect(issues[1].screenshotUrl).toBe('/api/scans/scan_01/screenshots/broken-link.png?token=secret_tok');

    expect(issues[2].verificationStatus).toBe(VERIFICATION_STATUS.NEEDS_REVIEW);
  });

  it('builds and serializes a complete report matching ARCHITECTURE.md schema', () => {
    const moduleResults = {
      [MODULE_KEYS.LINKS]: {
        moduleKey: MODULE_KEYS.LINKS,
        status: 'passed',
        measurable: true,
        totalChecks: 5,
        passedChecks: 5,
        failedChecks: 0,
        issues: [],
        screenshots: [],
      },
      [MODULE_KEYS.BUTTONS]: {
        moduleKey: MODULE_KEYS.BUTTONS,
        status: 'passed',
        measurable: true,
        totalChecks: 4,
        passedChecks: 4,
        failedChecks: 0,
        issues: [],
        screenshots: [],
      },
      [MODULE_KEYS.IMAGES]: {
        moduleKey: MODULE_KEYS.IMAGES,
        status: 'passed',
        measurable: true,
        totalChecks: 3,
        passedChecks: 3,
        failedChecks: 0,
        issues: [],
        screenshots: [],
      },
      [MODULE_KEYS.FORMS]: {
        moduleKey: MODULE_KEYS.FORMS,
        status: 'passed',
        measurable: true,
        totalChecks: 2,
        passedChecks: 2,
        failedChecks: 0,
        issues: [],
        screenshots: [],
      },
      [MODULE_KEYS.PERFORMANCE]: {
        moduleKey: MODULE_KEYS.PERFORMANCE,
        status: 'passed',
        measurable: true,
        totalChecks: 3,
        passedChecks: 3,
        failedChecks: 0,
        metrics: { ttfbMs: 90, fcpMs: 650, lcpMs: 1200, loadEventEndMs: 1400, slowResources: [] },
        issues: [],
        screenshots: [],
      },
      [MODULE_KEYS.LAYOUT_STABILITY]: {
        moduleKey: MODULE_KEYS.LAYOUT_STABILITY,
        status: 'passed',
        measurable: true,
        totalChecks: 1,
        passedChecks: 1,
        failedChecks: 0,
        metrics: { cls: 0.01, shifts: [] },
        issues: [],
        screenshots: [],
      },
      [MODULE_KEYS.RESPONSIVE]: {
        moduleKey: MODULE_KEYS.RESPONSIVE,
        status: 'passed',
        measurable: true,
        totalChecks: 3,
        passedChecks: 3,
        failedChecks: 0,
        metrics: {
          hasViewportMeta: true,
          viewports: [
            { name: 'mobile', width: 390, height: 844, overflowDetected: false, screenshotFilename: 'mobile.png' },
            { name: 'tablet', width: 768, height: 1024, overflowDetected: false, screenshotFilename: 'tablet.png' },
            { name: 'desktop', width: 1440, height: 900, overflowDetected: false, screenshotFilename: 'desktop.png' },
          ],
        },
        issues: [],
        screenshots: [
          { filename: 'mobile.png', viewport: 'mobile', label: 'Mobile (390x844)' },
          { filename: 'tablet.png', viewport: 'tablet', label: 'Tablet (768x1024)' },
          { filename: 'desktop.png', viewport: 'desktop', label: 'Desktop (1440x900)' },
        ],
      },
    };

    const issues = normalizeAndDeduplicateIssues(moduleResults, 'scan_r1', 'tok_r1');
    const health = calculateHealthScore(moduleResults, issues);
    const report = buildReport({
      scan: {
        scanId: 'scan_r1',
        sessionToken: 'tok_r1',
        targetUrl: 'http://localhost:4000/',
        mode: 'analyze',
        status: 'COMPLETED',
        isDemoTarget: true,
        isPassiveExternal: false,
        startedAt: '2026-01-01T00:00:00.000Z',
        completedAt: '2026-01-01T00:00:05.000Z',
      },
      moduleResults,
      issues,
      health,
      aiDiagnosis: null,
    });

    expect(report.reportVersion).toBe('1.0');
    expect(report.scanId).toBe('scan_r1');
    expect(report.durationMs).toBe(5000);
    expect(report.performance.isLaboratoryMeasurement).toBe(true);
    expect(report.performance.metrics.lcpMs).toBe(1200);
    expect(report.responsiveness.viewports).toHaveLength(3);
    expect(report.responsiveness.viewports[0].screenshotUrl).toBe(
      '/api/scans/scan_r1/screenshots/mobile.png?token=tok_r1'
    );
    expect(report.screenshots).toHaveLength(3);
    expect(report.moduleResults[MODULE_KEYS.JAVASCRIPT].status).toBe('unavailable');
    expect(report.aiDiagnosis.status).toBe('unavailable');
    expect(report.phase2Handoff.supported).toBe(false);
    expect(report.phase2Handoff.status).toBe('coming_soon');

    const json = serializeReportJson(report);
    expect(json).toContain('\n  "reportVersion": "1.0"');
    const parsed = JSON.parse(json);
    expect(parsed.scanId).toBe('scan_r1');
  });
});
