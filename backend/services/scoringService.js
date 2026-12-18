import {
  CATEGORY_LABELS,
  CATEGORY_WEIGHTS,
  JS_SEVERITY_PENALTIES,
  MODULE_KEYS,
  SEVERITY,
  VERIFICATION_STATUS,
} from '../utils/constants.js';
import { clamp } from '../utils/helpers.js';
import { toModuleEntries } from './evidenceService.js';

const COUNT_BASED_MODULES = new Set([
  MODULE_KEYS.LINKS,
  MODULE_KEYS.BUTTONS,
  MODULE_KEYS.IMAGES,
  MODULE_KEYS.FORMS,
  MODULE_KEYS.NETWORK,
  MODULE_KEYS.RESPONSIVE,
]);

const INSUFFICIENT_COVERAGE_THRESHOLD = 60;
const MIN_MEASURABLE_CATEGORIES = 4;

function pickNumericMetric(metrics, keys) {
  if (!metrics || typeof metrics !== 'object') {
    return null;
  }
  for (const key of keys) {
    const val = metrics[key];
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
      return val;
    }
  }
  return null;
}

function isModuleAvailable(mod) {
  if (!mod || typeof mod !== 'object') return false;
  if (mod.measurable !== true) return false;
  if (mod.status === 'unavailable' || mod.status === 'skipped') return false;
  return true;
}

function scoreCountBasedModule(mod) {
  if (!isModuleAvailable(mod)) {
    return {
      measurable: false,
      score: null,
      details: {
        passedChecks: 0,
        failedChecks: 0,
        conclusiveChecks: 0,
        needsReviewChecks: Number(mod?.needsReviewChecks || 0),
        skippedChecks: Number(mod?.skippedChecks || 0),
      },
    };
  }

  const passedChecks = Number.isFinite(mod.passedChecks) ? Math.max(0, mod.passedChecks) : 0;
  const failedChecks = Number.isFinite(mod.failedChecks) ? Math.max(0, mod.failedChecks) : 0;
  const needsReviewChecks = Number.isFinite(mod.needsReviewChecks) ? Math.max(0, mod.needsReviewChecks) : 0;
  const skippedChecks = Number.isFinite(mod.skippedChecks) ? Math.max(0, mod.skippedChecks) : 0;

  let conclusiveChecks = 0;
  if (Number.isFinite(mod.conclusiveChecks)) {
    conclusiveChecks = Math.max(0, mod.conclusiveChecks);
  } else if (Number.isFinite(mod.passedChecks) && Number.isFinite(mod.failedChecks)) {
    conclusiveChecks = passedChecks + failedChecks;
  } else if (Number.isFinite(mod.totalChecks)) {
    conclusiveChecks = Math.max(0, mod.totalChecks - skippedChecks - needsReviewChecks);
  }

  if (conclusiveChecks <= 0) {
    return {
      measurable: false,
      score: null,
      details: {
        passedChecks,
        failedChecks,
        conclusiveChecks: 0,
        needsReviewChecks,
        skippedChecks,
      },
    };
  }

  const score = clamp(Math.round((100 * passedChecks) / conclusiveChecks), 0, 100);
  return {
    measurable: true,
    score,
    details: {
      passedChecks,
      failedChecks,
      conclusiveChecks,
      needsReviewChecks,
      skippedChecks,
    },
  };
}

function isWarningIssue(issue) {
  const evidence = issue?.evidence;
  const level = String(evidence?.level || evidence?.consoleType || issue?.kind || '')
    .trim()
    .toLowerCase();
  return level === 'warning' || level === 'warn';
}

function scoreJavascriptStability(mod, normalizedIssues) {
  if (!isModuleAvailable(mod)) {
    return {
      measurable: false,
      score: null,
      details: {
        deduction: 0,
        confirmedErrorCount: 0,
      },
    };
  }

  const sourceIssues = Array.isArray(normalizedIssues)
    ? normalizedIssues
    : Array.isArray(mod.issues)
      ? mod.issues
      : [];

  const seenKeys = new Set();
  let deduction = 0;
  let confirmedErrorCount = 0;

  for (const issue of sourceIssues) {
    if (!issue || typeof issue !== 'object') continue;
    const modKey = issue.moduleKey || MODULE_KEYS.JAVASCRIPT;
    if (modKey !== MODULE_KEYS.JAVASCRIPT) continue;
    if (issue.verificationStatus !== VERIFICATION_STATUS.CONFIRMED) continue;
    if (isWarningIssue(issue)) continue;

    const dedupeKey = issue.dedupeKey || issue.id || `${issue.title}::${issue.observedBehavior}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const penalty = JS_SEVERITY_PENALTIES[issue.severity] ?? 0;
    deduction += penalty;
    confirmedErrorCount += 1;
  }

  const score = Math.max(0, 100 - deduction);
  return {
    measurable: true,
    score,
    details: {
      deduction,
      confirmedErrorCount,
    },
  };
}

function scoreThresholdMetric(value, goodMax, needsImprovementMax) {
  if (value <= goodMax) return 100;
  if (value <= needsImprovementMax) return 60;
  return 25;
}

function scoreLoadingPerformance(mod) {
  if (!isModuleAvailable(mod)) {
    return {
      measurable: false,
      score: null,
      details: {
        lcpMs: null,
        fcpMs: null,
        ttfbMs: null,
        metricScores: {},
      },
    };
  }

  const metrics = mod.metrics || {};
  const lcpMs = pickNumericMetric(metrics, ['lcpMs', 'lcp', 'largestContentfulPaint']);
  const fcpMs = pickNumericMetric(metrics, ['fcpMs', 'fcp', 'firstContentfulPaint']);
  const ttfbMs = pickNumericMetric(metrics, ['ttfbMs', 'ttfb', 'timeToFirstByte']);

  const metricScores = {};
  const values = [];

  if (lcpMs !== null) {
    const s = scoreThresholdMetric(lcpMs, 2500, 4000);
    metricScores.lcp = s;
    values.push(s);
  }
  if (fcpMs !== null) {
    const s = scoreThresholdMetric(fcpMs, 1800, 3000);
    metricScores.fcp = s;
    values.push(s);
  }
  if (ttfbMs !== null) {
    const s = scoreThresholdMetric(ttfbMs, 800, 1800);
    metricScores.ttfb = s;
    values.push(s);
  }

  if (values.length === 0) {
    return {
      measurable: false,
      score: null,
      details: {
        lcpMs,
        fcpMs,
        ttfbMs,
        metricScores,
      },
    };
  }

  const avg = values.reduce((acc, n) => acc + n, 0) / values.length;
  return {
    measurable: true,
    score: Math.round(avg),
    details: {
      lcpMs,
      fcpMs,
      ttfbMs,
      metricScores,
    },
  };
}

function scoreLayoutStability(mod) {
  if (!isModuleAvailable(mod)) {
    return {
      measurable: false,
      score: null,
      details: { cls: null },
    };
  }

  const metrics = mod.metrics || {};
  const cls = pickNumericMetric(metrics, ['cls', 'clsScore', 'cumulativeLayoutShift']);

  if (cls === null) {
    return {
      measurable: false,
      score: null,
      details: { cls: null },
    };
  }

  const score = scoreThresholdMetric(cls, 0.1, 0.25);
  return {
    measurable: true,
    score,
    details: { cls },
  };
}

export function classifyHealthScore(score, insufficientData = false) {
  if (insufficientData || score === null || !Number.isFinite(score)) {
    return 'Insufficient Data';
  }
  if (score >= 90) return 'Excellent';
  if (score >= 75) return 'Good';
  if (score >= 50) return 'Needs Improvement';
  return 'Poor';
}

function extractCriticalWarnings(normalizedIssues) {
  if (!Array.isArray(normalizedIssues)) return [];
  return normalizedIssues
    .filter(
      (issue) =>
        issue &&
        issue.severity === SEVERITY.CRITICAL &&
        issue.verificationStatus === VERIFICATION_STATUS.CONFIRMED
    )
    .map((issue) => ({
      id: issue.id,
      moduleKey: issue.moduleKey,
      category: issue.category,
      title: issue.title,
      severity: issue.severity,
      verificationStatus: issue.verificationStatus,
      affectedUrl: issue.affectedUrl,
      affectedElement: issue.affectedElement,
      observedBehavior: issue.observedBehavior,
      screenshotUrl: issue.screenshotUrl || null,
    }));
}

/**
 * Calculates deterministic category scores, weighted overall health score,
 * coverage metrics, insufficient-data classification, and confirmed critical warnings.
 */
export function calculateHealthScore(moduleResults, normalizedIssues = [], options = {}) {
  const moduleMap = new Map(toModuleEntries(moduleResults));
  const categories = {};
  const categoryScores = {};

  let measurableWeightSum = 0;
  let weightedScoreSum = 0;
  let measurableCategoriesCount = 0;
  let totalWeight = 0;

  for (const [moduleKey, weight] of Object.entries(CATEGORY_WEIGHTS)) {
    totalWeight += weight;
    const mod = moduleMap.get(moduleKey) || null;

    let result;
    if (COUNT_BASED_MODULES.has(moduleKey)) {
      result = scoreCountBasedModule(mod);
    } else if (moduleKey === MODULE_KEYS.JAVASCRIPT) {
      result = scoreJavascriptStability(mod, normalizedIssues);
    } else if (moduleKey === MODULE_KEYS.PERFORMANCE) {
      result = scoreLoadingPerformance(mod);
    } else if (moduleKey === MODULE_KEYS.LAYOUT_STABILITY) {
      result = scoreLayoutStability(mod);
    } else {
      result = { measurable: false, score: null, details: {} };
    }

    if (result.measurable && result.score !== null) {
      measurableWeightSum += weight;
      weightedScoreSum += result.score * weight;
      measurableCategoriesCount += 1;
    }

    categories[moduleKey] = {
      moduleKey,
      label: CATEGORY_LABELS[moduleKey] || moduleKey,
      weight,
      measurable: result.measurable,
      score: result.score,
      weightedContribution:
        result.measurable && result.score !== null
          ? Number(((result.score * weight) / 100).toFixed(2))
          : null,
      status: mod?.status || 'unavailable',
      details: result.details,
    };
    categoryScores[moduleKey] = result.score;
  }

  const navigationFailed = Boolean(
    options?.navigationFailed ||
      (moduleResults && !Array.isArray(moduleResults) && moduleResults.navigationFailed)
  );

  const measurableCoverage = measurableWeightSum;
  const insufficientData =
    navigationFailed ||
    measurableCoverage < INSUFFICIENT_COVERAGE_THRESHOLD ||
    measurableCategoriesCount < MIN_MEASURABLE_CATEGORIES ||
    measurableWeightSum <= 0;

  const overallScore = insufficientData
    ? null
    : clamp(Math.round(weightedScoreSum / measurableWeightSum), 0, 100);

  const classification = classifyHealthScore(overallScore, insufficientData);

  let insufficientDataReason = null;
  if (insufficientData) {
    if (navigationFailed) {
      insufficientDataReason = 'Target website failed to load sufficiently for reliable scoring.';
    } else {
      insufficientDataReason = `Insufficient test coverage (${measurableCoverage}% weight across ${measurableCategoriesCount} categories; minimum ${INSUFFICIENT_COVERAGE_THRESHOLD}% and ${MIN_MEASURABLE_CATEGORIES} categories required).`;
    }
  }

  const criticalWarnings = extractCriticalWarnings(normalizedIssues);

  return {
    overallScore,
    classification,
    insufficientData,
    insufficientDataReason,
    measurableCoverage,
    measurableCategoriesCount,
    totalCategoriesCount: Object.keys(CATEGORY_WEIGHTS).length,
    totalWeight,
    categories,
    categoryScores,
    criticalWarnings,
    formulaNote:
      'Overall score is the weighted average of measurable categories only. Checks marked unavailable, skipped, or needs_review are excluded from category pass ratios.',
  };
}
