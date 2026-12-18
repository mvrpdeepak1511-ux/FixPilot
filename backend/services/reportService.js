import path from 'node:path';
import {
  CATEGORY_LABELS,
  MODES,
  MODULE_KEYS,
  SEVERITY,
  VERIFICATION_STATUS,
  VIEWPORTS,
} from '../utils/constants.js';
import { sanitizeFilename } from '../utils/helpers.js';
import { buildScreenshotUrl, toModuleEntries } from './evidenceService.js';

function pickNumber(obj, keys) {
  if (!obj || typeof obj !== 'object') return null;
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      return val;
    }
  }
  return null;
}

function normalizeModuleMap(moduleResults) {
  const entries = toModuleEntries(moduleResults);
  const incomingMap = new Map(entries);
  const normalized = {};

  for (const moduleKey of Object.values(MODULE_KEYS)) {
    const mod = incomingMap.get(moduleKey);
    if (mod) {
      normalized[moduleKey] = {
        ...mod,
        moduleKey,
        label: mod.label || CATEGORY_LABELS[moduleKey] || moduleKey,
      };
    } else {
      normalized[moduleKey] = {
        moduleKey,
        label: CATEGORY_LABELS[moduleKey] || moduleKey,
        status: 'unavailable',
        measurable: false,
        totalChecks: 0,
        passedChecks: 0,
        failedChecks: 0,
        needsReviewChecks: 0,
        skippedChecks: 0,
        summary: 'Module did not run or returned no data.',
        metrics: {},
        issues: [],
        screenshots: [],
      };
    }
  }

  return normalized;
}

function buildSummary({ normalizedModules, issues, health }) {
  const severityCounts = {
    [SEVERITY.CRITICAL]: 0,
    [SEVERITY.HIGH]: 0,
    [SEVERITY.MEDIUM]: 0,
    [SEVERITY.LOW]: 0,
  };

  const verificationCounts = {
    [VERIFICATION_STATUS.CONFIRMED]: 0,
    [VERIFICATION_STATUS.NEEDS_REVIEW]: 0,
    [VERIFICATION_STATUS.UNAVAILABLE]: 0,
  };

  const categoryCounts = {};
  for (const key of Object.values(MODULE_KEYS)) {
    categoryCounts[key] = 0;
  }

  let confirmedCriticalIssues = 0;
  for (const issue of issues) {
    if (issue.severity in severityCounts) {
      severityCounts[issue.severity] += 1;
    }
    if (issue.verificationStatus in verificationCounts) {
      verificationCounts[issue.verificationStatus] += 1;
    }
    if (issue.moduleKey) {
      categoryCounts[issue.moduleKey] = (categoryCounts[issue.moduleKey] || 0) + 1;
    }
    if (
      issue.severity === SEVERITY.CRITICAL &&
      issue.verificationStatus === VERIFICATION_STATUS.CONFIRMED
    ) {
      confirmedCriticalIssues += 1;
    }
  }

  let totalChecks = 0;
  let passedChecks = 0;
  let failedChecks = 0;
  let needsReviewChecks = 0;
  let skippedChecks = 0;

  for (const mod of Object.values(normalizedModules)) {
    totalChecks += Number(mod.totalChecks || 0);
    passedChecks += Number(mod.passedChecks || 0);
    failedChecks += Number(mod.failedChecks || 0);
    needsReviewChecks += Number(mod.needsReviewChecks || 0);
    skippedChecks += Number(mod.skippedChecks || 0);
  }

  const networkMod = normalizedModules[MODULE_KEYS.NETWORK];
  const perfMod = normalizedModules[MODULE_KEYS.PERFORMANCE];

  const failedRequestsFromMetrics = pickNumber(networkMod?.metrics, [
    'failedRequestsCount',
    'failedCount',
    'failedRequests',
  ]);
  const failedRequests =
    failedRequestsFromMetrics !== null
      ? failedRequestsFromMetrics
      : Number(networkMod?.failedChecks || 0);

  const pageLoadTimeMs = pickNumber(perfMod?.metrics, [
    'loadEventEndMs',
    'loadTimeMs',
    'loadEventEnd',
    'lcpMs',
    'lcp',
  ]);

  return {
    healthScore: health?.overallScore ?? null,
    classification: health?.classification || 'Insufficient Data',
    insufficientData: Boolean(health?.insufficientData),
    measurableCoverage: health?.measurableCoverage ?? 0,
    measurableCategoriesCount: health?.measurableCategoriesCount ?? 0,
    totalIssues: issues.length,
    confirmedIssues: verificationCounts[VERIFICATION_STATUS.CONFIRMED],
    needsReviewIssues: verificationCounts[VERIFICATION_STATUS.NEEDS_REVIEW],
    criticalIssues: severityCounts[SEVERITY.CRITICAL],
    confirmedCriticalIssues,
    severityCounts,
    verificationCounts,
    categoryCounts,
    totalChecks,
    passedChecks,
    failedChecks,
    needsReviewChecks,
    skippedChecks,
    failedRequests,
    pageLoadTimeMs,
  };
}

function buildPerformanceSection(normalizedModules, health) {
  const perfMod = normalizedModules[MODULE_KEYS.PERFORMANCE];
  const clsMod = normalizedModules[MODULE_KEYS.LAYOUT_STABILITY];
  const perfMetrics = perfMod?.metrics || {};
  const clsMetrics = clsMod?.metrics || {};

  const slowResources = Array.isArray(perfMetrics.slowResources)
    ? perfMetrics.slowResources
    : [];
  const slowResourcesCount =
    pickNumber(perfMetrics, ['slowResourcesCount']) ?? slowResources.length;

  return {
    isLaboratoryMeasurement: true,
    measurementNote:
      'Laboratory measurements captured in headless Chromium under controlled conditions; real-user field metrics may vary.',
    measurable: Boolean(perfMod?.measurable),
    score: health?.categories?.[MODULE_KEYS.PERFORMANCE]?.score ?? null,
    layoutStabilityScore: health?.categories?.[MODULE_KEYS.LAYOUT_STABILITY]?.score ?? null,
    metrics: {
      ttfbMs: pickNumber(perfMetrics, ['ttfbMs', 'ttfb', 'timeToFirstByte']),
      fcpMs: pickNumber(perfMetrics, ['fcpMs', 'fcp', 'firstContentfulPaint']),
      lcpMs: pickNumber(perfMetrics, ['lcpMs', 'lcp', 'largestContentfulPaint']),
      domContentLoadedMs: pickNumber(perfMetrics, ['domContentLoadedMs', 'domContentLoaded']),
      loadEventEndMs: pickNumber(perfMetrics, ['loadEventEndMs', 'loadTimeMs', 'loadEventEnd']),
      cls: pickNumber(clsMetrics, ['cls', 'clsScore', 'cumulativeLayoutShift']),
      totalTransferSizeBytes: pickNumber(perfMetrics, [
        'totalTransferSizeBytes',
        'transferSizeBytes',
      ]),
      resourceCount: pickNumber(perfMetrics, ['resourceCount']),
      slowResourcesCount,
      failedResourcesCount: pickNumber(perfMetrics, ['failedResourcesCount']) ?? 0,
    },
    slowResources,
    layoutShifts: Array.isArray(clsMetrics.shifts) ? clsMetrics.shifts : [],
  };
}

function resolveViewportList(respMetrics, respScreenshots, scanId, sessionToken) {
  const rawViewports = respMetrics?.viewports;
  const screenshotByViewport = new Map();

  for (const item of respScreenshots) {
    const vpName = String(item?.viewport || '').trim().toLowerCase();
    const fname = item?.filename || (typeof item === 'string' ? item : '');
    if (vpName && fname) {
      screenshotByViewport.set(vpName, fname);
    } else if (typeof item === 'string') {
      const lower = item.toLowerCase();
      for (const vp of VIEWPORTS) {
        if (lower.includes(vp.name)) {
          screenshotByViewport.set(vp.name, item);
        }
      }
    }
  }

  return VIEWPORTS.map((vp) => {
    let entry = null;
    if (Array.isArray(rawViewports)) {
      entry =
        rawViewports.find(
          (v) =>
            String(v?.name || v?.viewport || '').toLowerCase() === vp.name ||
            (v?.width === vp.width && v?.height === vp.height)
        ) || null;
    } else if (rawViewports && typeof rawViewports === 'object') {
      entry = rawViewports[vp.name] || null;
    }

    const rawFilename =
      entry?.screenshotFilename || screenshotByViewport.get(vp.name) || null;
    const screenshotFilename = rawFilename
      ? sanitizeFilename(path.basename(String(rawFilename)))
      : null;

    return {
      name: vp.name,
      label: entry?.label || vp.label,
      width: entry?.width ?? vp.width,
      height: entry?.height ?? vp.height,
      overflowDetected: Boolean(entry?.overflowDetected ?? entry?.hasHorizontalOverflow),
      scrollWidth: entry?.scrollWidth ?? null,
      innerWidth: entry?.innerWidth ?? vp.width,
      clippedElementsCount: entry?.clippedElementsCount ?? 0,
      smallTargetsCount: entry?.smallTargetsCount ?? 0,
      smallTextCount: entry?.smallTextCount ?? 0,
      screenshotFilename,
      screenshotUrl:
        entry?.screenshotUrl ||
        buildScreenshotUrl(scanId, screenshotFilename, sessionToken),
    };
  });
}

function buildResponsivenessSection(normalizedModules, health, scanId, sessionToken) {
  const respMod = normalizedModules[MODULE_KEYS.RESPONSIVE];
  const respMetrics = respMod?.metrics || {};
  const respScreenshots = Array.isArray(respMod?.screenshots) ? respMod.screenshots : [];

  return {
    measurable: Boolean(respMod?.measurable),
    score: health?.categories?.[MODULE_KEYS.RESPONSIVE]?.score ?? null,
    hasViewportMeta:
      typeof respMetrics.hasViewportMeta === 'boolean'
        ? respMetrics.hasViewportMeta
        : null,
    viewports: resolveViewportList(respMetrics, respScreenshots, scanId, sessionToken),
    summary: respMod?.summary || '',
  };
}

function collectScreenshots(normalizedModules, issues, scanId, sessionToken) {
  const byFilename = new Map();

  const register = (rawFilename, meta = {}) => {
    if (!rawFilename) return;
    const filename = sanitizeFilename(path.basename(String(rawFilename).trim()));
    if (!filename) return;
    const url = buildScreenshotUrl(scanId, filename, sessionToken);
    const existing = byFilename.get(filename);
    if (existing) {
      byFilename.set(filename, {
        ...existing,
        label: existing.label || meta.label || filename,
        viewport: existing.viewport || meta.viewport || null,
        moduleKey: existing.moduleKey || meta.moduleKey || null,
      });
    } else {
      byFilename.set(filename, {
        filename,
        url,
        label: meta.label || filename,
        viewport: meta.viewport || null,
        moduleKey: meta.moduleKey || null,
      });
    }
  };

  for (const [moduleKey, mod] of Object.entries(normalizedModules)) {
    const list = Array.isArray(mod?.screenshots) ? mod.screenshots : [];
    for (const entry of list) {
      if (typeof entry === 'string') {
        register(entry, { moduleKey });
      } else if (entry && typeof entry === 'object') {
        register(entry.filename || entry.screenshotFilename, {
          label: entry.label || entry.title,
          viewport: entry.viewport || entry.viewportName,
          moduleKey: entry.moduleKey || moduleKey,
        });
      }
    }
  }

  for (const issue of issues) {
    if (issue.screenshotFilename) {
      register(issue.screenshotFilename, {
        label: issue.title,
        moduleKey: issue.moduleKey,
      });
    }
  }

  return Array.from(byFilename.values());
}

function buildDefaultAiDiagnosis() {
  return {
    status: 'unavailable',
    source: 'none',
    executiveSummary: '',
    highestPriorityProblems: [],
    recommendedRepairOrder: [],
    possibleRootCauses: [],
    improvementRecommendations: [],
    issueExplanations: {},
  };
}

function buildPhase2Handoff(scan, issues, aiDiagnosis) {
  return {
    supported: false,
    targetMode: MODES.REPAIR,
    currentMode: scan?.mode || MODES.ANALYZE,
    status: 'coming_soon',
    readyForPatchMapping: issues.length > 0,
    issueCount: issues.length,
    mappableIssues: issues.map((issue) => ({
      issueId: issue.id,
      moduleKey: issue.moduleKey,
      severity: issue.severity,
      verificationStatus: issue.verificationStatus,
      affectedUrl: issue.affectedUrl,
      affectedElement: issue.affectedElement,
      dedupeKey: issue.dedupeKey,
      hasAiExplanation: Boolean(aiDiagnosis?.issueExplanations?.[issue.id]),
    })),
    plannedCapabilities: [
      'github_repository_connection',
      'ast_source_mapping',
      'ai_patch_generation',
      'human_approval_gate',
      'post_patch_verification_scan',
    ],
  };
}

/**
 * Builds the complete structured diagnostic report matching ARCHITECTURE.md.
 */
export function buildReport({
  scan = {},
  moduleResults = {},
  issues = [],
  health = {},
  aiDiagnosis = null,
}) {
  const scanId = scan?.scanId || scan?.id || '';
  const sessionToken = scan?.sessionToken || '';
  const normalizedModules = normalizeModuleMap(moduleResults);
  const normalizedIssues = Array.isArray(issues) ? issues : [];

  const startedAt = scan?.startedAt || null;
  const completedAt = scan?.completedAt || new Date().toISOString();
  let durationMs = typeof scan?.durationMs === 'number' ? scan.durationMs : null;
  if (durationMs === null && startedAt && completedAt) {
    const diff = Date.parse(completedAt) - Date.parse(startedAt);
    if (Number.isFinite(diff) && diff >= 0) {
      durationMs = diff;
    }
  }

  const summary = buildSummary({
    normalizedModules,
    issues: normalizedIssues,
    health,
  });

  const performance = buildPerformanceSection(normalizedModules, health);
  const responsiveness = buildResponsivenessSection(
    normalizedModules,
    health,
    scanId,
    sessionToken
  );
  const screenshots = collectScreenshots(
    normalizedModules,
    normalizedIssues,
    scanId,
    sessionToken
  );
  const resolvedAiDiagnosis = aiDiagnosis || buildDefaultAiDiagnosis();
  const phase2Handoff = buildPhase2Handoff(scan, normalizedIssues, resolvedAiDiagnosis);

  return {
    reportVersion: '1.0',
    scanId,
    targetUrl: scan?.targetUrl || scan?.url || '',
    mode: scan?.mode || MODES.ANALYZE,
    status: scan?.status || 'COMPLETED',
    isDemoTarget: Boolean(scan?.isDemoTarget),
    isPassiveExternal: Boolean(scan?.isPassiveExternal),
    createdAt: scan?.createdAt || completedAt,
    startedAt,
    completedAt,
    durationMs,
    generatedAt: new Date().toISOString(),
    summary,
    health,
    performance,
    responsiveness,
    screenshots,
    moduleResults: normalizedModules,
    issues: normalizedIssues,
    aiDiagnosis: resolvedAiDiagnosis,
    phase2Handoff,
  };
}

/**
 * Serializes a structured report to pretty-printed JSON for download/export.
 */
export function serializeReportJson(report) {
  return JSON.stringify(report, null, 2);
}
