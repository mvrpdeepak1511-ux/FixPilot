import { describe, expect, it } from 'vitest';
import {
  calculateHealthScore,
  classifyHealthScore,
} from '../../backend/services/scoringService.js';
import {
  CATEGORY_WEIGHTS,
  MODULE_KEYS,
  SEVERITY,
  VERIFICATION_STATUS,
} from '../../backend/utils/constants.js';

function makeCountModule(moduleKey, passedChecks, failedChecks, extra = {}) {
  return {
    moduleKey,
    status: failedChecks > 0 ? 'issues_found' : 'passed',
    measurable: true,
    totalChecks: passedChecks + failedChecks + (extra.needsReviewChecks || 0) + (extra.skippedChecks || 0),
    passedChecks,
    failedChecks,
    needsReviewChecks: extra.needsReviewChecks || 0,
    skippedChecks: extra.skippedChecks || 0,
    summary: 'Test module',
    metrics: extra.metrics || {},
    issues: extra.issues || [],
    screenshots: [],
  };
}

function makeAllHealthyModules() {
  return {
    [MODULE_KEYS.LINKS]: makeCountModule(MODULE_KEYS.LINKS, 10, 0),
    [MODULE_KEYS.BUTTONS]: makeCountModule(MODULE_KEYS.BUTTONS, 8, 0),
    [MODULE_KEYS.IMAGES]: makeCountModule(MODULE_KEYS.IMAGES, 6, 0),
    [MODULE_KEYS.FORMS]: makeCountModule(MODULE_KEYS.FORMS, 2, 0),
    [MODULE_KEYS.JAVASCRIPT]: {
      moduleKey: MODULE_KEYS.JAVASCRIPT,
      status: 'passed',
      measurable: true,
      totalChecks: 1,
      passedChecks: 1,
      failedChecks: 0,
      needsReviewChecks: 0,
      skippedChecks: 0,
      metrics: {},
      issues: [],
      screenshots: [],
    },
    [MODULE_KEYS.NETWORK]: makeCountModule(MODULE_KEYS.NETWORK, 12, 0),
    [MODULE_KEYS.RESPONSIVE]: makeCountModule(MODULE_KEYS.RESPONSIVE, 3, 0),
    [MODULE_KEYS.PERFORMANCE]: {
      moduleKey: MODULE_KEYS.PERFORMANCE,
      status: 'passed',
      measurable: true,
      totalChecks: 3,
      passedChecks: 3,
      failedChecks: 0,
      needsReviewChecks: 0,
      skippedChecks: 0,
      metrics: { lcpMs: 1200, fcpMs: 800, ttfbMs: 120 },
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
      needsReviewChecks: 0,
      skippedChecks: 0,
      metrics: { cls: 0.02 },
      issues: [],
      screenshots: [],
    },
  };
}

describe('scoringService', () => {
  it('sums CATEGORY_WEIGHTS to exactly 100', () => {
    const sum = Object.values(CATEGORY_WEIGHTS).reduce((acc, w) => acc + w, 0);
    expect(sum).toBe(100);
  });

  it('computes 100 Excellent when all 9 modules pass cleanly', () => {
    const modules = makeAllHealthyModules();
    const health = calculateHealthScore(modules, []);

    expect(health.overallScore).toBe(100);
    expect(health.classification).toBe('Excellent');
    expect(health.insufficientData).toBe(false);
    expect(health.measurableCoverage).toBe(100);
    expect(health.measurableCategoriesCount).toBe(9);
    expect(health.criticalWarnings).toEqual([]);
  });

  it('excludes needs_review and skipped checks from count-based category denominators', () => {
    const modules = makeAllHealthyModules();
    modules[MODULE_KEYS.LINKS] = makeCountModule(MODULE_KEYS.LINKS, 3, 1, {
      needsReviewChecks: 4,
      skippedChecks: 2,
    });

    const health = calculateHealthScore(modules, []);
    // 3 / (3 + 1) = 75
    expect(health.categoryScores[MODULE_KEYS.LINKS]).toBe(75);
  });

  it('applies JS stability penalties per unique confirmed error and ignores warnings & needs_review', () => {
    const modules = makeAllHealthyModules();
    const issues = [
      {
        id: 'iss_1',
        moduleKey: MODULE_KEYS.JAVASCRIPT,
        title: 'Critical ReferenceError',
        severity: SEVERITY.CRITICAL,
        verificationStatus: VERIFICATION_STATUS.CONFIRMED,
        dedupeKey: 'js::ref-err',
      },
      {
        // Duplicate dedupeKey should only be penalized once
        id: 'iss_1_dup',
        moduleKey: MODULE_KEYS.JAVASCRIPT,
        title: 'Critical ReferenceError',
        severity: SEVERITY.CRITICAL,
        verificationStatus: VERIFICATION_STATUS.CONFIRMED,
        dedupeKey: 'js::ref-err',
      },
      {
        id: 'iss_2',
        moduleKey: MODULE_KEYS.JAVASCRIPT,
        title: 'Medium error',
        severity: SEVERITY.MEDIUM,
        verificationStatus: VERIFICATION_STATUS.CONFIRMED,
        dedupeKey: 'js::med-err',
      },
      {
        // Console warning should not incur deduction
        id: 'iss_warn',
        moduleKey: MODULE_KEYS.JAVASCRIPT,
        title: 'Deprecation warning',
        severity: SEVERITY.LOW,
        verificationStatus: VERIFICATION_STATUS.CONFIRMED,
        evidence: { level: 'warning' },
        dedupeKey: 'js::warn',
      },
      {
        // needs_review should not incur deduction
        id: 'iss_review',
        moduleKey: MODULE_KEYS.JAVASCRIPT,
        title: 'Unverified script note',
        severity: SEVERITY.HIGH,
        verificationStatus: VERIFICATION_STATUS.NEEDS_REVIEW,
        dedupeKey: 'js::review',
      },
    ];

    const health = calculateHealthScore(modules, issues);
    // 100 - 40 (critical) - 10 (medium) = 50
    expect(health.categoryScores[MODULE_KEYS.JAVASCRIPT]).toBe(50);
    expect(health.categories[MODULE_KEYS.JAVASCRIPT].details.confirmedErrorCount).toBe(2);
  });

  it('clamps JS stability score at 0 when deductions exceed 100', () => {
    const modules = makeAllHealthyModules();
    const issues = [
      { id: '1', moduleKey: MODULE_KEYS.JAVASCRIPT, severity: SEVERITY.CRITICAL, verificationStatus: VERIFICATION_STATUS.CONFIRMED, dedupeKey: 'k1' },
      { id: '2', moduleKey: MODULE_KEYS.JAVASCRIPT, severity: SEVERITY.CRITICAL, verificationStatus: VERIFICATION_STATUS.CONFIRMED, dedupeKey: 'k2' },
      { id: '3', moduleKey: MODULE_KEYS.JAVASCRIPT, severity: SEVERITY.HIGH, verificationStatus: VERIFICATION_STATUS.CONFIRMED, dedupeKey: 'k3' },
    ];
    const health = calculateHealthScore(modules, issues);
    expect(health.categoryScores[MODULE_KEYS.JAVASCRIPT]).toBe(0);
  });

  it('scores loadingPerformance using LCP, FCP, and TTFB threshold bands', () => {
    const modules = makeAllHealthyModules();
    // LCP=3000 (60), FCP=3500 (25), TTFB=500 (100) => avg = 185/3 = 61.67 => 62
    modules[MODULE_KEYS.PERFORMANCE].metrics = { lcpMs: 3000, fcpMs: 3500, ttfbMs: 500 };
    const health = calculateHealthScore(modules, []);
    expect(health.categoryScores[MODULE_KEYS.PERFORMANCE]).toBe(62);

    // Missing all numeric metrics => unmeasurable
    modules[MODULE_KEYS.PERFORMANCE].metrics = {};
    const unmeasurableHealth = calculateHealthScore(modules, []);
    expect(unmeasurableHealth.categories[MODULE_KEYS.PERFORMANCE].measurable).toBe(false);
    expect(unmeasurableHealth.categoryScores[MODULE_KEYS.PERFORMANCE]).toBeNull();
  });

  it('scores layoutStability CLS thresholds accurately', () => {
    const modules = makeAllHealthyModules();

    modules[MODULE_KEYS.LAYOUT_STABILITY].metrics = { cls: 0.1 };
    expect(calculateHealthScore(modules, []).categoryScores[MODULE_KEYS.LAYOUT_STABILITY]).toBe(100);

    modules[MODULE_KEYS.LAYOUT_STABILITY].metrics = { cls: 0.18 };
    expect(calculateHealthScore(modules, []).categoryScores[MODULE_KEYS.LAYOUT_STABILITY]).toBe(60);

    modules[MODULE_KEYS.LAYOUT_STABILITY].metrics = { cls: 0.31 };
    expect(calculateHealthScore(modules, []).categoryScores[MODULE_KEYS.LAYOUT_STABILITY]).toBe(25);
  });

  it('enforces insufficient data rule when coverage < 60% or categories < 4 or navigationFailed', () => {
    const modules = makeAllHealthyModules();
    // Disable enough categories to drop weight coverage below 60%
    // Keep only links(10) + buttons(15) + images(10) + forms(15) = 50% (< 60%) across 4 categories
    for (const key of [
      MODULE_KEYS.JAVASCRIPT,
      MODULE_KEYS.NETWORK,
      MODULE_KEYS.RESPONSIVE,
      MODULE_KEYS.PERFORMANCE,
      MODULE_KEYS.LAYOUT_STABILITY,
    ]) {
      modules[key].measurable = false;
      modules[key].status = 'unavailable';
    }

    const lowCoverage = calculateHealthScore(modules, []);
    expect(lowCoverage.measurableCoverage).toBe(50);
    expect(lowCoverage.measurableCategoriesCount).toBe(4);
    expect(lowCoverage.insufficientData).toBe(true);
    expect(lowCoverage.overallScore).toBeNull();
    expect(lowCoverage.classification).toBe('Insufficient Data');

    // High weight coverage (60%) but only 3 categories (< 4):
    // buttons(15) + forms(15) + js(15) = 45, plus wait: max 3 categories = 15+15+15=45 anyway.
    // Let's verify navigationFailed forces insufficientData even with 100% modules + preserves criticalWarnings
    const fullModules = makeAllHealthyModules();
    const criticalIssue = {
      id: 'iss_crit',
      moduleKey: MODULE_KEYS.NETWORK,
      category: 'API Reliability',
      title: 'Root document returned 500',
      severity: SEVERITY.CRITICAL,
      verificationStatus: VERIFICATION_STATUS.CONFIRMED,
      affectedUrl: 'https://example.com',
      affectedElement: null,
      observedBehavior: 'HTTP 500',
    };
    const navFailed = calculateHealthScore(fullModules, [criticalIssue], { navigationFailed: true });
    expect(navFailed.insufficientData).toBe(true);
    expect(navFailed.overallScore).toBeNull();
    expect(navFailed.classification).toBe('Insufficient Data');
    expect(navFailed.criticalWarnings).toHaveLength(1);
    expect(navFailed.criticalWarnings[0].id).toBe('iss_crit');
  });

  it('classifies score bands accurately', () => {
    expect(classifyHealthScore(95, false)).toBe('Excellent');
    expect(classifyHealthScore(90, false)).toBe('Excellent');
    expect(classifyHealthScore(89, false)).toBe('Good');
    expect(classifyHealthScore(75, false)).toBe('Good');
    expect(classifyHealthScore(74, false)).toBe('Needs Improvement');
    expect(classifyHealthScore(50, false)).toBe('Needs Improvement');
    expect(classifyHealthScore(49, false)).toBe('Poor');
    expect(classifyHealthScore(0, false)).toBe('Poor');
    expect(classifyHealthScore(null, true)).toBe('Insufficient Data');
  });
});
