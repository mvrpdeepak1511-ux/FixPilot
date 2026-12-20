import { animateStaggerCards } from './animations.js';
import {
  applyRepairPatches,
  applyRepoRepairs,
  createRepoPullRequest,
  createScan,
  disconnectGithub,
  downloadRepairPatch,
  downloadScanReport,
  generateRepairPlan,
  getGithubStatus,
  getScanReport,
  listGithubBranches,
  listGithubRepos,
  proposeRepoRepairs,
  resolveScreenshotUrl,
  retryAiDiagnosis,
  startGithubConnect,
} from './api.js';
import { getCurrentAuthState, initAuthUi, openAuthModal } from './auth.js';
import { renderCategoryChart, renderHealthRing, renderSeverityChart } from './charts.js';
import { initDashboardNavigation } from './navigation.js';
import { showCompletionPopup, showToast } from './notifications.js';
import {
  CATEGORY_LABELS,
  escapeHtml,
  formatBytes,
  formatDateTime,
  formatDuration,
  getQueryParam,
  getScanHistory,
  getScoreClassification,
  getSeverityMeta,
  getVerificationMeta,
  initLucideIcons,
  MODULE_KEYS,
  saveScanHistoryItem,
} from './utilities.js';

const FUNCTIONALITY_MODULES = new Set([
  MODULE_KEYS.LINKS,
  MODULE_KEYS.BUTTONS,
  MODULE_KEYS.IMAGES,
  MODULE_KEYS.FORMS,
  MODULE_KEYS.JAVASCRIPT,
]);

const NETWORK_MODULES = new Set([MODULE_KEYS.NETWORK]);

const dashState = {
  scanId: '',
  report: null,
  issues: [],
  activeDrawerIssueId: null,
  filters: {
    search: '',
    severity: 'all',
    category: 'all',
    verification: 'all',
    group: 'all',
    sort: 'severity',
  },
  page: 1,
  pageSize: 10,
};

function getSeverityIconSvg(severity) {
  const key = String(severity || 'medium').toLowerCase();
  if (key === 'critical') {
    return '<svg class="pill-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><polygon points="7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86 7.86 2"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>';
  }
  if (key === 'high') {
    return '<svg class="pill-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';
  }
  if (key === 'medium') {
    return '<svg class="pill-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>';
  }
  return '<svg class="pill-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>';
}

function getVerificationIconSvg(status) {
  const key = String(status || 'needs_review').toLowerCase();
  if (key === 'confirmed') {
    return '<svg class="pill-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';
  }
  if (key === 'unavailable') {
    return '<svg class="pill-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/></svg>';
  }
  return '<svg class="pill-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
}

function getVerificationBadgeClass(status, fallbackClass) {
  const key = String(status || 'needs_review').toLowerCase();
  if (key === 'needs_review') return 'badge--review';
  return fallbackClass;
}

function getDeviceIconSvg(name) {
  if (name === 'mobile') {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><rect x="6" y="2" width="12" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>';
  }
  if (name === 'tablet') {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><rect x="4" y="2" width="16" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>';
  }
  return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>';
}

function normalizeReport(raw) {
  const report = raw?.report && typeof raw.report === 'object' ? raw.report : raw;
  const summary = report.summary || {};
  const health = report.health || {};
  const moduleResults = report.moduleResults || {};
  const issues = Array.isArray(report.issues) ? report.issues : [];

  const overallScore =
    summary.healthScore ?? summary.overallScore ?? health.overallScore ?? null;
  const insufficientData = Boolean(
    summary.insufficientData ?? health.insufficientData ?? overallScore === null
  );
  const classification =
    summary.classification ||
    health.classification ||
    getScoreClassification(insufficientData ? null : overallScore).label;

  const categoryScores =
    summary.categoryScores ||
    health.categoryScores ||
    health.categories ||
    {};

  const criticalWarnings =
    summary.criticalWarnings ||
    health.criticalWarnings ||
    issues.filter((i) => i.severity === 'critical' && i.verificationStatus === 'confirmed');

  const sevFromSummary = summary.severityCounts || {};
  const severityCounts = {
    critical:
      summary.criticalIssues ??
      sevFromSummary.critical ??
      issues.filter((i) => String(i.severity).toLowerCase() === 'critical').length,
    high:
      summary.highIssues ??
      sevFromSummary.high ??
      issues.filter((i) => String(i.severity).toLowerCase() === 'high').length,
    medium:
      summary.mediumIssues ??
      sevFromSummary.medium ??
      issues.filter((i) => String(i.severity).toLowerCase() === 'medium').length,
    low:
      summary.lowIssues ??
      sevFromSummary.low ??
      issues.filter((i) => String(i.severity).toLowerCase() === 'low').length,
  };

  const measurableCoverage =
    summary.measurableCoverage ?? health.measurableCoverage ?? 0;
  const measurableCategoriesCount =
    summary.measurableCategoriesCount ??
    health.measurableCategoriesCount ??
    Object.values(moduleResults).filter((m) => m && m.measurable).length;

  const perf = report.performance || {};
  const nestedPerf = perf.metrics || {};
  const perfMetrics = moduleResults[MODULE_KEYS.PERFORMANCE]?.metrics || {};
  const clsMetrics = moduleResults[MODULE_KEYS.LAYOUT_STABILITY]?.metrics || {};

  const slowResources = Array.isArray(perf.slowResources)
    ? perf.slowResources
    : Array.isArray(perfMetrics.slowResources)
      ? perfMetrics.slowResources
      : [];
  const failedResources = Array.isArray(perf.failedResources)
    ? perf.failedResources
    : Array.isArray(perfMetrics.failedResources)
      ? perfMetrics.failedResources
      : [];

  const performance = {
    isLaboratoryMeasurement: perf.isLaboratoryMeasurement !== false,
    ttfbMs: nestedPerf.ttfbMs ?? perf.ttfbMs ?? perfMetrics.ttfbMs ?? null,
    fcpMs: nestedPerf.fcpMs ?? perf.fcpMs ?? perfMetrics.fcpMs ?? null,
    lcpMs: nestedPerf.lcpMs ?? perf.lcpMs ?? perfMetrics.lcpMs ?? null,
    domContentLoadedMs:
      nestedPerf.domContentLoadedMs ?? perf.domContentLoadedMs ?? perfMetrics.domContentLoadedMs ?? null,
    loadEventMs:
      nestedPerf.loadEventEndMs ??
      perf.loadEventMs ??
      perfMetrics.loadEventEndMs ??
      summary.pageLoadTimeMs ??
      null,
    cls: nestedPerf.cls ?? perf.cls ?? clsMetrics.cls ?? null,
    totalTransferBytes:
      nestedPerf.totalTransferSizeBytes ??
      perf.totalTransferBytes ??
      perfMetrics.totalTransferSizeBytes ??
      null,
    slowResourcesCount:
      nestedPerf.slowResourcesCount ?? slowResources.length,
    failedResourcesCount:
      nestedPerf.failedResourcesCount ?? failedResources.length,
    slowResources,
    failedResources,
  };

  const failedRequests =
    summary.failedRequests ??
    moduleResults[MODULE_KEYS.NETWORK]?.failedChecks ??
    performance.failedResources.length ??
    0;

  return {
    ...report,
    scanId: report.scanId || dashState.scanId,
    targetUrl: report.targetUrl || '',
    status: String(report.status || 'COMPLETED').toUpperCase(),
    mode: report.mode || 'analyze',
    createdAt: report.createdAt || report.completedAt || new Date().toISOString(),
    isDemoTarget: Boolean(report.isDemoTarget),
    summary: {
      ...summary,
      overallScore,
      insufficientData,
      insufficientDataReason:
        summary.insufficientDataReason ||
        health.insufficientDataReason ||
        'Target site did not yield enough measurable telemetry (>= 60% weight coverage and >= 4 modules required).',
      classification,
      totalIssues: summary.totalIssues ?? issues.length,
      criticalIssues: severityCounts.critical,
      severityCounts,
      failedRequests,
      pageLoadTimeMs: summary.pageLoadTimeMs ?? performance.loadEventMs ?? performance.lcpMs ?? null,
      measurableCoverage,
      measurableCategoriesCount,
      categoryScores,
      criticalWarnings,
    },
    performance,
    moduleResults,
    issues,
    responsiveness: report.responsiveness || moduleResults[MODULE_KEYS.RESPONSIVE]?.metrics || {},
    screenshots: Array.isArray(report.screenshots) ? report.screenshots : [],
    aiDiagnosis: report.aiDiagnosis || null,
  };
}

function renderTopBar(report) {
  const urlEl = document.getElementById('dash-target-url');
  const timeEl = document.getElementById('dash-scan-time');
  const modeEl = document.getElementById('dash-mode-badge');
  const statusEl = document.getElementById('dash-status-badge');

  if (urlEl) {
    urlEl.textContent = report.targetUrl || 'Unknown Target';
    urlEl.title = report.targetUrl || 'Unknown Target';
  }
  if (timeEl) timeEl.textContent = formatDateTime(report.createdAt);
  if (modeEl) {
    modeEl.textContent = report.mode === 'repair' ? 'Repair Mode' : 'Analyze Mode';
  }
  if (statusEl) {
    const st = String(report.status || 'COMPLETED').toUpperCase();
    statusEl.textContent = st;
    statusEl.className =
      st === 'COMPLETED'
        ? 'badge badge--success'
        : st === 'PARTIAL'
          ? 'badge badge--warning'
          : 'badge badge--neutral';
  }
}

function renderBanners(report) {
  const insuffBanner = document.getElementById('insufficient-data-banner');
  const insuffReason = document.getElementById('insufficient-data-reason');
  const critBanner = document.getElementById('critical-warnings-banner');
  const critList = document.getElementById('critical-warnings-list');

  if (insuffBanner) {
    insuffBanner.hidden = !report.summary.insufficientData;
    if (insuffReason && report.summary.insufficientData) {
      insuffReason.textContent = report.summary.insufficientDataReason;
    }
  }

  const warnings = Array.isArray(report.summary.criticalWarnings)
    ? report.summary.criticalWarnings
    : [];
  if (critBanner) {
    critBanner.hidden = warnings.length === 0;
    if (critList && warnings.length > 0) {
      critList.innerHTML = warnings
        .slice(0, 4)
        .map((w) => `<div>• ${escapeHtml(w.title || w)}</div>`)
        .join('');
    }
  }
}

function renderKpis(report) {
  const s = report.summary;
  renderHealthRing(s.overallScore, s.insufficientData);

  document.getElementById('kpi-total-issues').textContent = String(s.totalIssues);
  const confirmedCount = report.issues.filter(
    (i) => String(i.verificationStatus).toLowerCase() === 'confirmed'
  ).length;
  const reviewCount = report.issues.filter(
    (i) => String(i.verificationStatus).toLowerCase() === 'needs_review'
  ).length;
  const issuesSubEl = document.getElementById('kpi-issues-sub');
  if (issuesSubEl) {
    issuesSubEl.textContent =
      report.issues.length > 0
        ? `${confirmedCount} confirmed • ${reviewCount} needs review`
        : 'Confirmed & needs review';
  }

  document.getElementById('kpi-critical-issues').textContent = String(s.criticalIssues);
  document.getElementById('kpi-load-time').textContent = formatDuration(s.pageLoadTimeMs);
  document.getElementById('kpi-failed-requests').textContent = String(s.failedRequests);
  document.getElementById('kpi-coverage').textContent = `${Math.round(s.measurableCoverage || 0)}%`;
  document.getElementById('kpi-coverage-sub').textContent = `${s.measurableCategoriesCount || 0} / 9 measurable modules`;

  const navAll = document.getElementById('nav-count-all');
  const navFunc = document.getElementById('nav-count-functionality');
  const navNet = document.getElementById('nav-count-network');
  const navShots = document.getElementById('nav-count-screenshots');

  if (navAll) navAll.textContent = String(report.issues.length);
  if (navFunc) {
    navFunc.textContent = String(
      report.issues.filter((i) => FUNCTIONALITY_MODULES.has(i.moduleKey)).length
    );
  }
  if (navNet) {
    navNet.textContent = String(
      report.issues.filter((i) => NETWORK_MODULES.has(i.moduleKey)).length
    );
  }
  if (navShots) navShots.textContent = String(report.screenshots.length);

  renderSeverityChart(s.severityCounts);
  renderCategoryChart(s.categoryScores);
  animateStaggerCards('#section-overview .kpi-card', { y: 12, duration: 0.38, stagger: 0.045 });
}

function getMetricStatus(value, goodThreshold, warnThreshold) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return { label: 'Unavailable', color: '#768092', width: 0, badge: 'badge--neutral' };
  }
  const v = Number(value);
  if (v <= goodThreshold) {
    return { label: 'Good', color: '#34D399', width: Math.max(18, Math.min(100, (v / warnThreshold) * 55)), badge: 'badge--success' };
  }
  if (v <= warnThreshold) {
    return { label: 'Needs Improvement', color: '#FBBF24', width: 72, badge: 'badge--warning' };
  }
  return { label: 'Poor', color: '#FB7185', width: 96, badge: 'badge--danger' };
}

function renderPerformance(report) {
  const grid = document.getElementById('perf-metrics-grid');
  const resSummary = document.getElementById('perf-resources-summary');
  if (!grid) return;

  const p = report.performance;
  const cards = [
    {
      name: 'TTFB (Time to First Byte)',
      value: p.ttfbMs !== null ? formatDuration(p.ttfbMs) : 'N/A',
      hint: 'Target <= 800ms',
      status: getMetricStatus(p.ttfbMs, 800, 1800),
    },
    {
      name: 'FCP (First Contentful Paint)',
      value: p.fcpMs !== null ? formatDuration(p.fcpMs) : 'N/A',
      hint: 'Target <= 1.8s',
      status: getMetricStatus(p.fcpMs, 1800, 3000),
    },
    {
      name: 'LCP (Largest Contentful Paint)',
      value: p.lcpMs !== null ? formatDuration(p.lcpMs) : 'N/A',
      hint: 'Target <= 2.5s',
      status: getMetricStatus(p.lcpMs, 2500, 4000),
    },
    {
      name: 'CLS (Layout Stability)',
      value: p.cls !== null && p.cls !== undefined ? Number(p.cls).toFixed(3) : 'N/A',
      hint: 'Target <= 0.100',
      status: getMetricStatus(p.cls, 0.1, 0.25),
    },
  ];

  grid.innerHTML = cards
    .map(
      (c) => `
      <div class="perf-card">
        <div class="perf-card__top">
          <span class="perf-card__name">${escapeHtml(c.name)}</span>
          <span class="badge ${c.status.badge}">${escapeHtml(c.status.label)}</span>
        </div>
        <div class="perf-card__value tabular-nums">${escapeHtml(c.value)}</div>
        <div class="perf-bar-track">
          <div class="perf-bar-fill" style="width:${c.status.width}%;background:${c.status.color};"></div>
        </div>
        <div class="perf-card__hint">${escapeHtml(c.hint)} • Laboratory Measurement</div>
      </div>`
    )
    .join('');

  if (resSummary) {
    const slowCount = p.slowResourcesCount ?? (Array.isArray(p.slowResources) ? p.slowResources.length : 0);
    const failedCount = p.failedResourcesCount ?? (Array.isArray(p.failedResources) ? p.failedResources.length : 0);
    resSummary.innerHTML = `
      <div class="perf-summary-strip">
        <div class="perf-summary-stat"><span class="text-muted">DOM Content Loaded</span> <strong class="mono tabular-nums">${escapeHtml(formatDuration(p.domContentLoadedMs))}</strong></div>
        <div class="perf-summary-stat"><span class="text-muted">Full Load Event</span> <strong class="mono tabular-nums">${escapeHtml(formatDuration(p.loadEventMs))}</strong></div>
        <div class="perf-summary-stat"><span class="text-muted">Transfer Size</span> <strong class="mono tabular-nums">${escapeHtml(formatBytes(p.totalTransferBytes))}</strong></div>
        <div class="perf-summary-stat"><span class="text-muted">Slow Resources (&gt;1s)</span> <strong class="mono tabular-nums text-warning">${slowCount}</strong></div>
        <div class="perf-summary-stat"><span class="text-muted">Failed Resources</span> <strong class="mono tabular-nums text-danger">${failedCount}</strong></div>
      </div>
    `;
  }
}

function renderResponsiveness(report) {
  const grid = document.getElementById('device-previews-grid');
  if (!grid) return;

  const defaultViewports = [
    { name: 'mobile', label: 'Mobile', width: 390, height: 844 },
    { name: 'tablet', label: 'Tablet', width: 768, height: 1024 },
    { name: 'desktop', label: 'Desktop', width: 1440, height: 900 },
  ];

  const reported = Array.isArray(report.responsiveness?.viewports)
    ? report.responsiveness.viewports
    : [];

  const viewports = defaultViewports.map((dv) => {
    const found = reported.find((v) => v.name === dv.name || v.width === dv.width) || {};
    const shotMatch =
      found.screenshotFilename ||
      found.screenshotUrl ||
      report.screenshots.find((s) => s.viewport === dv.name || String(s.filename || '').includes(dv.name));

    const shotUrl = shotMatch
      ? typeof shotMatch === 'string'
        ? resolveScreenshotUrl(report.scanId, shotMatch, shotMatch.startsWith('/') ? shotMatch : '')
        : resolveScreenshotUrl(report.scanId, shotMatch.filename, shotMatch.url)
      : '';

    return { ...dv, ...found, resolvedShotUrl: shotUrl };
  });

  grid.innerHTML = viewports
    .map((vp) => {
      const hasOverflow = Boolean(vp.overflowDetected ?? vp.horizontalOverflow ?? vp.hasHorizontalOverflow);
      const clippedCount = vp.clippedElementsCount ?? vp.clippedElements ?? 0;
      const smallTargetsCount = vp.smallTargetsCount ?? vp.smallTargets ?? 0;
      const smallTextCount = vp.smallTextCount ?? vp.smallText ?? 0;
      const badge = hasOverflow
        ? '<span class="badge badge--danger">Overflow Detected</span>'
        : '<span class="badge badge--success">No Overflow</span>';

      return `
        <article class="device-card" data-device="${escapeHtml(vp.name)}">
          <div class="device-card__head">
            <div class="device-card__title-wrap">
              <span class="device-card__icon">${getDeviceIconSvg(vp.name)}</span>
              <div>
                <h3 class="card__title">${escapeHtml(vp.label || vp.name)}</h3>
                <div class="device-card__viewport tabular-nums">${vp.width} × ${vp.height}</div>
              </div>
            </div>
            ${badge}
          </div>
          <div class="device-card__bezel">
            <div class="device-card__bezel-bar">
              <span class="device-card__dots" aria-hidden="true"><i></i><i></i><i></i></span>
              <span class="device-card__bezel-size mono tabular-nums">${vp.width}×${vp.height}</span>
            </div>
            <div class="device-card__frame ${vp.resolvedShotUrl ? 'js-open-lightbox' : ''}"
                 data-src="${escapeHtml(vp.resolvedShotUrl)}"
                 data-caption="${escapeHtml(`${vp.label} (${vp.width}×${vp.height})`)}">
              ${
                vp.resolvedShotUrl
                  ? `<img src="${escapeHtml(vp.resolvedShotUrl)}" alt="${escapeHtml(vp.label)} viewport screenshot" loading="lazy"><span class="device-card__zoom">Inspect</span>`
                  : '<span class="text-xs text-muted">Screenshot unavailable</span>'
              }
            </div>
          </div>
          <div class="device-card__stats tabular-nums">
            <span>Clipped <strong class="mono">${clippedCount}</strong></span>
            <span>Small targets <strong class="mono">${smallTargetsCount}</strong></span>
            <span>Small text <strong class="mono">${smallTextCount}</strong></span>
          </div>
        </article>
      `;
    })
    .join('');
}

function renderModuleSummary(report) {
  const grid = document.getElementById('module-summary-grid');
  if (!grid) return;

  grid.innerHTML = Object.keys(CATEGORY_LABELS)
    .map((key) => {
      const mod = report.moduleResults[key];
      const label = CATEGORY_LABELS[key];
      if (!mod) {
        return `
          <div class="card module-card">
            <div class="card__header" style="margin-bottom:8px;">
              <span class="card__title">${escapeHtml(label)}</span>
              <span class="badge badge--neutral">Unavailable</span>
            </div>
            <p class="text-xs text-muted">No module telemetry recorded.</p>
          </div>
        `;
      }
      const badgeClass =
        mod.status === 'passed'
          ? 'badge--success'
          : mod.status === 'issues_found'
            ? 'badge--warning'
            : 'badge--neutral';

      return `
        <div class="card module-card">
          <div class="card__header" style="margin-bottom:8px;">
            <span class="card__title">${escapeHtml(label)}</span>
            <span class="badge ${badgeClass}">${escapeHtml(String(mod.status || 'unknown').replace('_', ' '))}</span>
          </div>
          <p class="text-xs text-secondary module-card__summary">${escapeHtml(mod.summary || '')}</p>
          <div class="module-card__meta text-xs text-muted mono tabular-nums">
            <span>Passed: <strong>${mod.passedChecks ?? 0} / ${mod.totalChecks ?? 0}</strong></span>
            <span>Failed: <strong>${mod.failedChecks ?? 0}</strong></span>
          </div>
        </div>
      `;
    })
    .join('');
}

function populateCategoryFilter(issues) {
  const select = document.getElementById('filter-category');
  if (!select) return;
  const seen = new Map();
  Object.entries(CATEGORY_LABELS).forEach(([key, label]) => seen.set(key, label));
  issues.forEach((i) => {
    if (i.moduleKey && !seen.has(i.moduleKey)) {
      seen.set(i.moduleKey, i.category || i.moduleKey);
    }
  });

  select.innerHTML = '<option value="all">All Categories</option>';
  seen.forEach((label, key) => {
    const opt = document.createElement('option');
    opt.value = key;
    opt.textContent = label;
    select.appendChild(opt);
  });
}

function getFilteredIssues() {
  const { search, severity, category, verification, group, sort } = dashState.filters;
  const q = search.trim().toLowerCase();

  const filtered = dashState.issues.filter((issue) => {
    if (group === 'functionality' && !FUNCTIONALITY_MODULES.has(issue.moduleKey)) return false;
    if (group === 'network' && !NETWORK_MODULES.has(issue.moduleKey)) return false;
    if (severity !== 'all' && String(issue.severity).toLowerCase() !== severity) return false;
    if (category !== 'all' && issue.moduleKey !== category) return false;
    if (verification !== 'all' && String(issue.verificationStatus).toLowerCase() !== verification) {
      return false;
    }
    if (q) {
      const hay = `${issue.title || ''} ${issue.category || ''} ${issue.affectedElement || ''} ${issue.affectedUrl || ''} ${issue.observedBehavior || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    if (sort === 'category') {
      return String(a.category || a.moduleKey || '').localeCompare(String(b.category || b.moduleKey || ''));
    }
    if (sort === 'verification') {
      return String(a.verificationStatus || '').localeCompare(String(b.verificationStatus || ''));
    }
    return getSeverityMeta(b.severity).rank - getSeverityMeta(a.severity).rank;
  });

  return filtered;
}

function renderIssuesTable() {
  const tbody = document.getElementById('issues-table-body');
  const pagination = document.getElementById('issues-pagination');
  const countLabel = document.getElementById('issues-count-label');
  if (!tbody) return;

  const filtered = getFilteredIssues();
  const totalPages = Math.max(1, Math.ceil(filtered.length / dashState.pageSize));
  if (dashState.page > totalPages) dashState.page = totalPages;

  const startIdx = (dashState.page - 1) * dashState.pageSize;
  const slice = filtered.slice(startIdx, startIdx + dashState.pageSize);

  if (countLabel) {
    countLabel.textContent = `Showing ${slice.length} of ${filtered.length} matching issues (${dashState.issues.length} total)`;
  }

  if (slice.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="5" class="issues-empty-cell">
          No issues match your current filters.
        </td>
      </tr>
    `;
  } else {
    tbody.innerHTML = slice
      .map((issue) => {
        const sev = getSeverityMeta(issue.severity);
        const ver = getVerificationMeta(issue.verificationStatus);
        const verBadgeClass = getVerificationBadgeClass(issue.verificationStatus, ver.badgeClass);
        const catLabel = issue.category || CATEGORY_LABELS[issue.moduleKey] || issue.moduleKey || 'General';
        return `
          <tr>
            <td>
              <div class="issue-title-cell">${escapeHtml(issue.title || 'Untitled Issue')}</div>
              <div class="issue-element-cell">${escapeHtml(issue.affectedElement || issue.affectedUrl || '—')}</div>
            </td>
            <td><span class="badge badge--neutral">${escapeHtml(catLabel)}</span></td>
            <td>
              <span class="badge ${sev.badgeClass}">
                ${getSeverityIconSvg(issue.severity)}
                <span>${escapeHtml(sev.label)}</span>
              </span>
            </td>
            <td>
              <span class="badge ${verBadgeClass}">
                ${getVerificationIconSvg(issue.verificationStatus)}
                <span>${escapeHtml(ver.label)}</span>
              </span>
            </td>
            <td>
              <button type="button" class="btn btn--secondary btn--sm js-view-issue" data-issue-id="${escapeHtml(issue.id)}">
                <span>View Details</span>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>
              </button>
            </td>
          </tr>
        `;
      })
      .join('');

    tbody.querySelectorAll('.js-view-issue').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-issue-id');
        const issue = dashState.issues.find((item) => item.id === id);
        if (issue) openIssueDrawer(issue);
      });
    });
  }

  if (pagination) {
    pagination.innerHTML = `
      <span class="tabular-nums">Page ${dashState.page} of ${totalPages}</span>
      <div class="pagination-bar__controls">
        <button type="button" class="btn btn--secondary btn--sm" id="page-prev-btn" ${dashState.page <= 1 ? 'disabled' : ''}>Previous</button>
        <button type="button" class="btn btn--secondary btn--sm" id="page-next-btn" ${dashState.page >= totalPages ? 'disabled' : ''}>Next</button>
      </div>
    `;
    document.getElementById('page-prev-btn')?.addEventListener('click', () => {
      if (dashState.page > 1) {
        dashState.page -= 1;
        renderIssuesTable();
      }
    });
    document.getElementById('page-next-btn')?.addEventListener('click', () => {
      if (dashState.page < totalPages) {
        dashState.page += 1;
        renderIssuesTable();
      }
    });
  }
}

function openIssueDrawer(issue) {
  const backdrop = document.getElementById('issue-drawer-backdrop');
  const titleEl = document.getElementById('drawer-issue-title');
  const badgesEl = document.getElementById('drawer-issue-badges');
  const bodyEl = document.getElementById('issue-drawer-body');
  if (!backdrop || !bodyEl) return;

  dashState.activeDrawerIssueId = issue.id || null;
  const existingPatch = (dashState.report?.repairPlan?.patches || []).find(
    (p) => p.issueId === issue.id
  );

  const sev = getSeverityMeta(issue.severity);
  const ver = getVerificationMeta(issue.verificationStatus);
  const verBadgeClass = getVerificationBadgeClass(issue.verificationStatus, ver.badgeClass);
  const catLabel = issue.category || CATEGORY_LABELS[issue.moduleKey] || issue.moduleKey || 'Diagnostic';

  if (titleEl) titleEl.textContent = issue.title || 'Issue Details';
  if (badgesEl) {
    badgesEl.innerHTML = `
      <span class="badge ${sev.badgeClass}">${getSeverityIconSvg(issue.severity)}<span>${escapeHtml(sev.label)}</span></span>
      <span class="badge ${verBadgeClass}">${getVerificationIconSvg(issue.verificationStatus)}<span>${escapeHtml(ver.label)}</span></span>
      <span class="badge badge--neutral">${escapeHtml(catLabel)}</span>
      ${issue.occurrenceCount > 1 ? `<span class="badge badge--primary">${issue.occurrenceCount}× occurrences</span>` : ''}
    `;
  }

  const aiExpMap = dashState.report?.aiDiagnosis?.issueExplanations || {};
  const aiExp = aiExpMap[issue.id] || {};
  const shotUrl = issue.screenshotUrl || issue.screenshotFilename
    ? resolveScreenshotUrl(dashState.scanId, issue.screenshotFilename, issue.screenshotUrl)
    : '';
  const evidenceText =
    typeof issue.evidence === 'string'
      ? issue.evidence
      : JSON.stringify(issue.evidence || {}, null, 2);

  const steps = Array.isArray(aiExp.troubleshootingSteps) ? aiExp.troubleshootingSteps : [];

  bodyEl.innerHTML = `
    <section class="drawer-section">
      <div class="drawer-section__title">Overview</div>
      <div class="detail-block">
        <div class="detail-block__label">Affected URL</div>
        <div class="detail-code">${escapeHtml(issue.affectedUrl || dashState.report?.targetUrl || '—')}</div>
      </div>

      <div class="detail-block">
        <div class="detail-block__label">Affected Element / Selector</div>
        <div class="detail-code">${escapeHtml(issue.affectedElement || 'Not specific to a single element')}</div>
      </div>
    </section>

    <section class="drawer-section">
      <div class="drawer-section__title">Expected vs Observed</div>
      <div class="drawer-compare-grid">
        <div class="drawer-compare-card drawer-compare-card--expected">
          <div class="detail-block__label">Expected Behavior</div>
          <div class="detail-block__value">${escapeHtml(issue.expectedBehavior || '—')}</div>
        </div>
        <div class="drawer-compare-card drawer-compare-card--observed">
          <div class="detail-block__label">Observed Behavior</div>
          <div class="detail-block__value">${escapeHtml(issue.observedBehavior || '—')}</div>
        </div>
      </div>
    </section>

    ${
      shotUrl
        ? `
      <section class="drawer-section">
        <div class="drawer-section__title">Screenshot Preview</div>
        <div class="drawer-shot-wrap js-open-lightbox" data-src="${escapeHtml(shotUrl)}" data-caption="${escapeHtml(issue.title || 'Evidence')}">
          <img src="${escapeHtml(shotUrl)}" alt="Issue evidence screenshot">
          <span class="drawer-shot-hint">Click to inspect full resolution</span>
        </div>
      </section>`
        : ''
    }

    <section class="drawer-section">
      <div class="drawer-section__title">Technical Evidence</div>
      <pre class="detail-code">${escapeHtml(evidenceText)}</pre>
    </section>

    <section class="drawer-ai-card">
      <div class="drawer-ai-card__header">
        <span class="ai-sparkle-mark ai-sparkle-mark--sm" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M12 3l1.9 5.3L19.2 10l-5.3 1.9L12 17.2l-1.9-5.3L4.8 10l5.3-1.7L12 3z"/></svg>
        </span>
        <span class="detail-block__label" style="color:var(--accent-violet);">Gemini Explanation &amp; Troubleshooting Steps</span>
      </div>
      <div class="detail-block">
        <div class="detail-block__label">Simple Explanation</div>
        <div class="detail-block__value">${escapeHtml(aiExp.simpleExplanation || 'Run AI Diagnosis to generate a plain-language summary for this finding.')}</div>
      </div>
      <div class="detail-block">
        <div class="detail-block__label">Technical Explanation</div>
        <div class="detail-block__value">${escapeHtml(aiExp.technicalExplanation || issue.observedBehavior || '—')}</div>
      </div>
      <div class="detail-block">
        <div class="detail-block__label">Possible Root Cause</div>
        <div class="detail-block__value">${escapeHtml(aiExp.possibleRootCause || 'Inspect the affected selector, network endpoint, or event handler above.')}</div>
      </div>
      <div class="detail-block">
        <div class="detail-block__label">Suggested Solution</div>
        <div class="detail-block__value">${escapeHtml(aiExp.suggestedSolution || 'Verify the failing resource or runtime error and re-run FixPilot after deploying the fix.')}</div>
      </div>
      ${
        steps.length > 0
          ? `
        <div class="detail-block">
          <div class="detail-block__label">Troubleshooting Steps</div>
          <ol class="detail-steps">
            ${steps.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}
          </ol>
        </div>`
          : ''
      }
    </section>

    <section id="drawer-repair-section" class="drawer-section" ${existingPatch ? '' : 'hidden'}>
      <div class="drawer-section__title">Generated Repair Patch</div>
      <div id="drawer-repair-content">
        ${existingPatch ? renderSinglePatchCardHtml(existingPatch) : ''}
      </div>
    </section>
  `;

  const drawerRepairBtn = document.getElementById('drawer-repair-btn');
  const drawerRepairStatus = document.getElementById('drawer-repair-status');
  if (drawerRepairBtn) {
    drawerRepairBtn.disabled = false;
    drawerRepairBtn.textContent = existingPatch ? 'Regenerate Patch' : 'Repair This Issue';
  }
  if (drawerRepairStatus) {
    drawerRepairStatus.textContent = existingPatch
      ? `Patch ready (${existingPatch.fileHint})`
      : 'Generate an automated code patch for this issue';
  }

  backdrop.hidden = false;
  bindLightboxTriggers(bodyEl);
  bindPatchCopyButtons(bodyEl);
}

function renderSinglePatchCardHtml(patch) {
  const sev = getSeverityMeta(patch.severity);
  const steps = Array.isArray(patch.verificationSteps) ? patch.verificationSteps : [];
  return `
    <article class="card repair-patch-card">
      <div class="repair-patch-card__head">
        <div>
          <div class="repair-patch-card__title">${escapeHtml(patch.title || 'Automated Fix')}</div>
          <div class="repair-patch-card__meta mono text-xs text-muted">
            ${escapeHtml(patch.fileHint || 'source')} • ${escapeHtml(patch.language || 'code')}
            ${patch.affectedElement ? ` • ${escapeHtml(patch.affectedElement)}` : ''}
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="badge ${sev.badgeClass}">${escapeHtml(sev.label)}</span>
          <span class="badge ${patch.status === 'applied' ? 'badge--success' : 'badge--cyan'}">${patch.status === 'applied' ? 'Repaired & Verified' : 'Patch Ready'}</span>
          <button type="button" class="btn btn--secondary btn--sm js-copy-patch" data-patch-code="${escapeHtml(patch.afterCode || '')}">
            Copy Fix
          </button>
        </div>
      </div>

      <p class="text-xs text-secondary" style="margin-bottom:12px;">${escapeHtml(patch.summary || '')}</p>

      <div class="repair-diff-grid">
        <div class="repair-diff-box repair-diff-box--before">
          <div class="repair-diff-box__label">Before (Current Defect)</div>
          <pre class="detail-code">${escapeHtml(patch.beforeCode || '')}</pre>
        </div>
        <div class="repair-diff-box repair-diff-box--after">
          <div class="repair-diff-box__label">After (Repaired Code)</div>
          <pre class="detail-code">${escapeHtml(patch.afterCode || '')}</pre>
        </div>
      </div>

      ${
        steps.length > 0
          ? `<ol class="detail-steps" style="margin-top:12px;">${steps.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ol>`
          : ''
      }
    </article>
  `;
}

function bindPatchCopyButtons(root = document) {
  root.querySelectorAll('.js-copy-patch').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const code = btn.getAttribute('data-patch-code') || '';
      try {
        await navigator.clipboard.writeText(code);
        showToast({ type: 'success', title: 'Copied fix', message: 'Repaired code copied to clipboard.' });
      } catch {
        showToast({ type: 'warning', title: 'Copy unavailable', message: 'Select and copy the code manually.' });
      }
    });
  });
}

function renderRepairSection(report) {
  const container = document.getElementById('repair-patches-container');
  const subtitle = document.getElementById('repair-status-subtitle');
  const downloadBtn = document.getElementById('download-patch-btn');
  const navCount = document.getElementById('nav-count-repair');
  const genBtn = document.getElementById('generate-repairs-btn');
  const topBtn = document.getElementById('auto-repair-btn');
  if (!container) return;

  const plan = report?.repairPlan || null;
  const patches = Array.isArray(plan?.patches) ? plan.patches : [];
  const totalIssues = Array.isArray(report?.issues) ? report.issues.length : 0;

  if (navCount) {
    navCount.textContent = String(patches.length || totalIssues);
  }
  if (downloadBtn) {
    downloadBtn.hidden = patches.length === 0;
  }

  if (totalIssues === 0) {
    if (subtitle) subtitle.textContent = 'No defects were detected in this scan.';
    if (genBtn) genBtn.disabled = true;
    if (topBtn) topBtn.disabled = true;
    container.innerHTML = '<div class="card text-sm text-muted">Zero issues found — no repair patches needed.</div>';
    return;
  }

  if (genBtn) genBtn.disabled = false;
  if (topBtn) topBtn.disabled = false;

  if (patches.length === 0) {
    if (subtitle) {
      subtitle.textContent = `${totalIssues} ${totalIssues === 1 ? 'issue' : 'issues'} ready for automated patch generation`;
    }
    container.innerHTML = `
      <div class="card repair-empty-card">
        <div class="text-sm text-secondary">
          Click <strong>Generate Repair Patches</strong> (or <strong>Repair Mode</strong> above) to automatically build code fixes and a downloadable <code>.patch</code> file for all ${totalIssues} discovered issues.
        </div>
      </div>
    `;
    return;
  }

  if (subtitle) {
    const srcLabel = plan.source === 'gemini' ? `Gemini AI (${plan.model || 'Gemini'})` : 'Deterministic Repair Engine';
    subtitle.textContent = plan.verified
      ? `${plan.repairedCount ?? patches.length} / ${patches.length} issues repaired & verified via ${srcLabel}`
      : `${patches.length} ${patches.length === 1 ? 'patch' : 'patches'} generated via ${srcLabel}`;
  }

  let summaryBannerHtml = '';
  if (plan.verified) {
    const shotUrl = plan.repairedScreenshotUrl
      ? resolveScreenshotUrl(report.scanId, 'repaired_preview.png', plan.repairedScreenshotUrl)
      : '';
    const scoreDelta =
      plan.beforeScore !== null && plan.afterScore !== null
        ? `Health Score: ${plan.beforeScore} → ${plan.afterScore} / 100`
        : `${plan.repairedCount} issues repaired`;
    summaryBannerHtml = `
      <div class="card" style="border-color: rgba(52, 211, 153, 0.35);">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;">
          <div>
            <span class="badge badge--success" style="margin-bottom:8px;">Repairs Applied &amp; Verified in Chromium</span>
            <div style="font-size:16px;font-weight:700;color:var(--text-primary);">${escapeHtml(scoreDelta)}</div>
            <div class="text-xs text-secondary" style="margin-top:4px;">
              ${escapeHtml(String(plan.repairedCount ?? patches.length))} of ${escapeHtml(String(patches.length))} patches applied live •
              Horizontal overflow: ${plan.overflowAfter ? 'Detected' : 'Resolved (0)'} •
              Broken images: ${escapeHtml(String(plan.brokenImagesAfter ?? 0))}
            </div>
          </div>
          ${
            shotUrl
              ? `<button type="button" class="btn btn--secondary btn--sm js-open-lightbox" data-src="${escapeHtml(shotUrl)}" data-caption="Repaired Live Preview">View Repaired Preview</button>`
              : ''
          }
        </div>
      </div>
    `;
  }

  container.innerHTML = summaryBannerHtml + patches.map(renderSinglePatchCardHtml).join('');
  bindPatchCopyButtons(container);
  bindLightboxTriggers(container);
}

function renderAiInsights(report) {
  const ai = report.aiDiagnosis || {};
  const badge = document.getElementById('ai-source-badge');
  const modelLabel = document.getElementById('ai-model-label');
  const summaryEl = document.getElementById('ai-executive-summary');
  const priorityEl = document.getElementById('ai-priority-list');
  const orderEl = document.getElementById('ai-repair-order');
  const causesEl = document.getElementById('ai-root-causes');
  const recsEl = document.getElementById('ai-recommendations');

  const isGemini = ai.source === 'gemini' || ai.status === 'gemini';
  if (badge) {
    badge.className = isGemini ? 'badge badge--primary' : 'badge badge--warning';
    badge.textContent = isGemini ? 'Gemini AI' : 'Rule-Based Fallback';
  }
  if (modelLabel) {
    modelLabel.textContent = isGemini
      ? `Generated by ${ai.model || 'Gemini'} • Grounded on verified findings`
      : 'Generated by deterministic Rule-Based Fallback engine';
  }
  if (summaryEl) {
    summaryEl.textContent =
      ai.executiveSummary || 'No AI diagnosis summary is available for this scan.';
  }

  const renderList = (el, items, emptyMsg, mapper) => {
    if (!el) return;
    if (!Array.isArray(items) || items.length === 0) {
      el.innerHTML = `<div class="ai-list__empty">${escapeHtml(emptyMsg)}</div>`;
      return;
    }
    el.innerHTML = items.map(mapper).join('');
  };

  renderList(
    priorityEl,
    ai.highestPriorityProblems,
    'No high-priority problems flagged.',
    (item, idx) => {
      if (typeof item === 'string') {
        return `<div class="ai-list__item"><span class="ai-step-pill mono">P${idx + 1}</span><div>${escapeHtml(item)}</div></div>`;
      }
      return `
        <div class="ai-list__item">
          <span class="ai-step-pill mono">P${idx + 1}</span>
          <div class="ai-list__content">
            <strong>${escapeHtml(item.title || item.issueId || 'Priority Issue')}</strong>
            <span>${escapeHtml(item.reason || item.impact || '')}</span>
          </div>
        </div>`;
    }
  );

  renderList(
    orderEl,
    ai.recommendedRepairOrder,
    'No repair sequence required.',
    (item, idx) => {
      const stepNum = String(idx + 1).padStart(2, '0');
      if (typeof item === 'string') {
        return `
          <div class="ai-list__item">
            <span class="ai-step-pill ai-step-pill--accent mono">${stepNum}</span>
            <div class="ai-list__content"><strong>Step ${idx + 1}</strong><span>${escapeHtml(item)}</span></div>
          </div>`;
      }
      return `
        <div class="ai-list__item">
          <span class="ai-step-pill ai-step-pill--accent mono">${stepNum}</span>
          <div class="ai-list__content">
            <strong>${escapeHtml(item.title || item.step || item.issueId || `Step ${idx + 1}`)}</strong>
            <span>${escapeHtml(item.rationale || item.action || '')}</span>
          </div>
        </div>`;
    }
  );

  renderList(
    causesEl,
    ai.possibleRootCauses,
    'No root causes inferred.',
    (item) => `
      <div class="ai-list__item">
        <span class="ai-bullet-dot" aria-hidden="true"></span>
        <div class="ai-list__content">${escapeHtml(typeof item === 'string' ? item : item.cause || JSON.stringify(item))}</div>
      </div>`
  );

  renderList(
    recsEl,
    ai.improvementRecommendations,
    'No additional recommendations.',
    (item) => `
      <div class="ai-list__item">
        <span class="ai-bullet-dot ai-bullet-dot--cyan" aria-hidden="true"></span>
        <div class="ai-list__content">${escapeHtml(typeof item === 'string' ? item : item.recommendation || item.title || JSON.stringify(item))}</div>
      </div>`
  );
}

function renderScreenshots(report) {
  const gallery = document.getElementById('screenshots-gallery');
  if (!gallery) return;

  const shots = report.screenshots || [];
  if (shots.length === 0) {
    gallery.innerHTML = '<div class="text-sm text-muted">No screenshots were captured during this scan.</div>';
    return;
  }

  gallery.innerHTML = shots
    .map((shot) => {
      const url = resolveScreenshotUrl(report.scanId, shot.filename, shot.url);
      const label = shot.label || shot.viewport || shot.filename || 'Evidence capture';
      return `
        <article class="screenshot-tile js-open-lightbox" data-src="${escapeHtml(url)}" data-caption="${escapeHtml(label)}">
          <div class="screenshot-tile__img-wrap">
            <img src="${escapeHtml(url)}" alt="${escapeHtml(label)}" loading="lazy">
            <span class="screenshot-tile__overlay" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>
            </span>
          </div>
          <div class="screenshot-tile__caption">
            <span class="screenshot-tile__label">${escapeHtml(label)}</span>
            <span class="badge badge--neutral">${escapeHtml(shot.viewport || shot.moduleKey || 'PNG')}</span>
          </div>
        </article>
      `;
    })
    .join('');

  bindLightboxTriggers(document);
}

function bindLightboxTriggers(root = document) {
  const modal = document.getElementById('lightbox-modal');
  const img = document.getElementById('lightbox-image');
  const caption = document.getElementById('lightbox-caption');

  root.querySelectorAll('.js-open-lightbox').forEach((el) => {
    el.addEventListener('click', () => {
      const src = el.getAttribute('data-src');
      const cap = el.getAttribute('data-caption') || 'Screenshot Evidence';
      if (!src || !modal || !img) return;
      img.src = src;
      if (caption) caption.textContent = cap;
      modal.hidden = false;
    });
  });
}

function renderScoreBreakdownModal(report) {
  const body = document.getElementById('score-breakdown-body');
  if (!body) return;

  const scores = report.summary.categoryScores || {};
  body.innerHTML = `
    <div class="breakdown-list">
      ${Object.entries(CATEGORY_LABELS)
        .map(([key, label]) => {
          const entry = scores[key];
          const mod = report.moduleResults[key];
          const val =
            entry && typeof entry === 'object'
              ? entry.score
              : entry ?? (mod?.measurable ? 100 : null);
          const meta = getScoreClassification(val);
          return `
            <div class="breakdown-row">
              <div>
                <strong>${escapeHtml(label)}</strong>
                <div class="text-xs text-muted">${escapeHtml(mod?.summary || '')}</div>
              </div>
              <span class="badge ${meta.badgeClass} mono tabular-nums">${val === null || val === undefined ? 'N/A' : `${Math.round(val)} / 100`}</span>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderCachedSummaryFallback(cachedItem) {
  document.getElementById('cached-notice-banner').hidden = false;
  document.getElementById('export-report-btn').disabled = true;
  document.getElementById('retry-ai-btn').disabled = true;

  const report = normalizeReport({
    scanId: cachedItem.scanId,
    targetUrl: cachedItem.targetUrl,
    status: cachedItem.status,
    mode: cachedItem.mode,
    createdAt: cachedItem.createdAt,
    isDemoTarget: cachedItem.isDemoTarget,
    summary: {
      overallScore: cachedItem.overallScore,
      classification: cachedItem.classification,
      insufficientData: cachedItem.insufficientData,
      totalIssues: cachedItem.totalIssues,
      criticalIssues: cachedItem.criticalIssues,
      failedRequests: cachedItem.failedRequests,
      pageLoadTimeMs: cachedItem.pageLoadTimeMs,
    },
    issues: [],
    screenshots: [],
    aiDiagnosis: {
      source: 'rule-based',
      executiveSummary:
        'Detailed findings and screenshots have expired from server memory. Click Rescan above to run a fresh Playwright diagnostic pass.',
    },
  });

  dashState.report = report;
  dashState.issues = [];
  renderTopBar(report);
  renderBanners(report);
  renderKpis(report);
  renderPerformance(report);
  renderResponsiveness(report);
  renderModuleSummary(report);
  renderIssuesTable();
  renderAiInsights(report);
  renderScreenshots(report);
}

function showDashboardEmptyError(title, message, { showRetry = false } = {}) {
  const empty = document.getElementById('dash-empty-state');
  const body = document.getElementById('dash-report-body');
  if (body) body.hidden = true;
  if (empty) {
    empty.hidden = false;
    empty.innerHTML = `
      <div class="empty-state__icon">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
      </div>
      <h2 class="empty-state__title">${escapeHtml(title)}</h2>
      <p class="empty-state__desc">${escapeHtml(message)}</p>
      <div style="display:flex;gap:12px;justify-content:center;flex-wrap:wrap;">
        ${showRetry ? '<button type="button" id="dash-retry-load-btn" class="btn btn--primary">Retry Connection</button>' : ''}
        <a href="/index.html" class="btn ${showRetry ? 'btn--secondary' : 'btn--primary'}">Start New Scan</a>
        <a href="/history.html" class="btn btn--secondary">Open Scan History</a>
      </div>
    `;
    if (showRetry) {
      document.getElementById('dash-retry-load-btn')?.addEventListener('click', () => {
        window.location.reload();
      });
    }
  }
}

function handleSectionSelection(sectionKey) {
  if (sectionKey === 'functionality' || sectionKey === 'network' || sectionKey === 'issues') {
    dashState.filters.group = sectionKey === 'issues' ? 'all' : sectionKey;
    dashState.page = 1;
    renderIssuesTable();
    document.getElementById('section-issues')?.scrollIntoView({ behavior: 'smooth' });
    return;
  }

  const targetMap = {
    overview: 'section-overview',
    performance: 'section-performance',
    responsiveness: 'section-responsiveness',
    'ai-insights': 'section-ai-insights',
    repair: 'section-repair',
    screenshots: 'section-screenshots',
  };
  const el = document.getElementById(targetMap[sectionKey] || 'section-overview');
  el?.scrollIntoView({ behavior: 'smooth' });
}

function bindModalsAndControls() {
  const drawerBackdrop = document.getElementById('issue-drawer-backdrop');
  const drawerClose = document.getElementById('issue-drawer-close');
  drawerClose?.addEventListener('click', () => {
    if (drawerBackdrop) drawerBackdrop.hidden = true;
  });
  drawerBackdrop?.addEventListener('click', (e) => {
    if (e.target === drawerBackdrop) drawerBackdrop.hidden = true;
  });

  const scoreModal = document.getElementById('score-breakdown-modal');
  document.getElementById('score-breakdown-btn')?.addEventListener('click', () => {
    if (dashState.report) {
      renderScoreBreakdownModal(dashState.report);
      if (scoreModal) scoreModal.hidden = false;
    }
  });
  document.getElementById('score-breakdown-close')?.addEventListener('click', () => {
    if (scoreModal) scoreModal.hidden = true;
  });
  scoreModal?.addEventListener('click', (e) => {
    if (e.target === scoreModal) scoreModal.hidden = true;
  });

  const lightboxModal = document.getElementById('lightbox-modal');
  document.getElementById('lightbox-close')?.addEventListener('click', () => {
    if (lightboxModal) lightboxModal.hidden = true;
  });
  lightboxModal?.addEventListener('click', (e) => {
    if (e.target === lightboxModal) lightboxModal.hidden = true;
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (drawerBackdrop) drawerBackdrop.hidden = true;
      if (scoreModal) scoreModal.hidden = true;
      if (lightboxModal) lightboxModal.hidden = true;
    }
  });

  document.getElementById('issue-search')?.addEventListener('input', (e) => {
    dashState.filters.search = e.target.value;
    dashState.page = 1;
    renderIssuesTable();
  });
  document.getElementById('filter-severity')?.addEventListener('change', (e) => {
    dashState.filters.severity = e.target.value;
    dashState.page = 1;
    renderIssuesTable();
  });
  document.getElementById('filter-category')?.addEventListener('change', (e) => {
    dashState.filters.category = e.target.value;
    dashState.page = 1;
    renderIssuesTable();
  });
  document.getElementById('filter-verification')?.addEventListener('change', (e) => {
    dashState.filters.verification = e.target.value;
    dashState.page = 1;
    renderIssuesTable();
  });
  document.getElementById('issue-sort')?.addEventListener('change', (e) => {
    dashState.filters.sort = e.target.value;
    dashState.page = 1;
    renderIssuesTable();
  });

  document.getElementById('rescan-btn')?.addEventListener('click', async (e) => {
    if (!dashState.report?.targetUrl && !dashState.report?.isDemoTarget) return;
    const btn = e.currentTarget;
    try {
      btn.disabled = true;
      const res = await createScan({
        url: dashState.report.targetUrl,
        authorized: true,
        mode: 'analyze',
        useDemo: Boolean(dashState.report.isDemoTarget),
      });
      window.location.href = `/scan.html?scanId=${encodeURIComponent(res.scanId)}`;
    } catch (error) {
      btn.disabled = false;
      showToast({ type: 'error', title: 'Rescan failed', message: error.message });
    }
  });

  document.getElementById('export-report-btn')?.addEventListener('click', async () => {
    if (!dashState.scanId) return;
    try {
      const blob = await downloadScanReport(dashState.scanId);
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = `fixpilot-report-${dashState.scanId}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(objectUrl);
      showToast({ type: 'success', title: 'Report exported', message: 'Downloaded JSON diagnostic report.' });
    } catch (error) {
      showToast({ type: 'error', title: 'Export failed', message: error.message });
    }
  });

  document.getElementById('retry-ai-btn')?.addEventListener('click', async (e) => {
    if (!dashState.scanId) return;
    const btn = e.currentTarget;
    const label = btn.querySelector('span');
    try {
      btn.disabled = true;
      if (label) label.textContent = 'Analyzing...';
      const updated = await retryAiDiagnosis(dashState.scanId);
      const diagnosis = updated?.aiDiagnosis || updated;
      if (updated?.report) {
        const normalized = normalizeReport(updated.report);
        dashState.report = normalized;
        dashState.issues = normalized.issues;
        renderAiInsights(dashState.report);
      } else if (dashState.report && diagnosis) {
        dashState.report.aiDiagnosis = diagnosis;
        renderAiInsights(dashState.report);
      }
      showToast({
        type: 'success',
        title: 'AI diagnosis updated',
        message: `Source: ${diagnosis?.source === 'gemini' ? 'Gemini AI' : 'Rule-Based Fallback'}`,
      });
    } catch (error) {
      showToast({ type: 'error', title: 'AI retry failed', message: error.message });
    } finally {
      btn.disabled = false;
      if (label) label.textContent = 'Retry AI Diagnosis';
    }
  });

  const runFullAutoRepair = async (triggerBtn, idleLabel) => {
    if (!dashState.scanId) return;
    const label = triggerBtn?.querySelector('span');

    const modalBackdrop = document.getElementById('repair-effect-modal');
    const modalCard = modalBackdrop?.querySelector('.repair-effect-modal');
    const badgeEl = document.getElementById('repair-effect-badge');
    const titleEl = document.getElementById('repair-effect-title');
    const subEl = document.getElementById('repair-effect-subtitle');
    const summaryEl = document.getElementById('repair-effect-summary');
    const backBtn = document.getElementById('repair-effect-back-btn');

    const setStep = (activeStep) => {
      modalBackdrop?.querySelectorAll('.repair-effect__step').forEach((el) => {
        const num = Number(el.getAttribute('data-repair-step'));
        el.classList.remove('is-active', 'is-done');
        if (num < activeStep) el.classList.add('is-done');
        else if (num === activeStep) el.classList.add('is-active');
      });
    };

    const openRepairEffect = () => {
      if (!modalBackdrop) return;
      modalCard?.classList.remove('is-complete');
      if (badgeEl) {
        badgeEl.className = 'badge badge--primary';
        badgeEl.textContent = 'Repairing Website';
      }
      if (titleEl) titleEl.textContent = 'Applying Automated Repairs...';
      if (subEl) subEl.textContent = 'Generating code patches and verifying fixes in an isolated Chromium session.';
      if (summaryEl) {
        summaryEl.hidden = true;
        summaryEl.innerHTML = '';
      }
      setStep(1);
      modalBackdrop.hidden = false;
    };

    const closeRepairEffect = () => {
      if (modalBackdrop) modalBackdrop.hidden = true;
      document.getElementById('section-repair')?.scrollIntoView({ behavior: 'smooth' });
    };

    if (backBtn && backBtn.dataset.bound !== 'true') {
      backBtn.dataset.bound = 'true';
      backBtn.addEventListener('click', closeRepairEffect);
    }

    try {
      openRepairEffect();
      if (triggerBtn) triggerBtn.disabled = true;
      if (label) label.textContent = 'Generating Patches...';
      setStep(2);

      const genData = await generateRepairPlan(dashState.scanId);
      if (genData?.repairPlan && dashState.report) {
        dashState.report.repairPlan = genData.repairPlan;
        renderRepairSection(dashState.report);
      }

      if (label) label.textContent = 'Applying Repairs...';
      setStep(3);
      if (titleEl) titleEl.textContent = 'Applying & Verifying in Chromium...';

      const appliedData = await applyRepairPatches(dashState.scanId);
      if (appliedData?.repairPlan && dashState.report) {
        dashState.report.repairPlan = appliedData.repairPlan;
        renderRepairSection(dashState.report);

        const p = appliedData.repairPlan;
        setStep(4);
        modalCard?.classList.add('is-complete');
        if (badgeEl) {
          badgeEl.className = 'badge badge--success';
          badgeEl.textContent = 'Repairs Applied';
        }
        if (titleEl) titleEl.textContent = 'Website Repaired & Verified';
        if (subEl) {
          subEl.textContent = 'All generated patches have been applied and verified. Click Back to Reports to inspect the diffs.';
        }
        if (summaryEl) {
          const scoreStr =
            p.beforeScore !== null && p.afterScore !== null
              ? `${p.beforeScore} → ${p.afterScore} / 100`
              : 'Verified';
          summaryEl.innerHTML = `
            <div>
              <div class="repair-effect__stat-label">Health Score</div>
              <div class="repair-effect__stat-val">${escapeHtml(scoreStr)}</div>
            </div>
            <div>
              <div class="repair-effect__stat-label">Issues Repaired</div>
              <div class="repair-effect__stat-val">${escapeHtml(String(p.repairedCount ?? p.totalIssuesAddressed))} / ${escapeHtml(String(p.totalIssuesAddressed))}</div>
            </div>
          `;
          summaryEl.hidden = false;
        }

        showToast({
          type: 'success',
          title: 'Website Repaired & Verified',
          message: p.verified
            ? `Applied ${p.repairedCount}/${p.totalIssuesAddressed} patches (Score: ${p.beforeScore ?? '—'} → ${p.afterScore ?? '—'}).`
            : `Generated ${p.totalIssuesAddressed} repair patches.`,
        });
      }
    } catch (error) {
      if (modalBackdrop) modalBackdrop.hidden = true;
      showToast({ type: 'error', title: 'Repair failed', message: error.message });
    } finally {
      if (triggerBtn) triggerBtn.disabled = false;
      if (label) label.textContent = idleLabel;
    }
  };

  document.getElementById('auto-repair-btn')?.addEventListener('click', (e) => {
    if (!getCurrentAuthState().emailVerified) {
      openAuthModal('signin', { message: 'Sign in with a verified email to run Repair Mode.', messageType: 'warning' });
      return;
    }
    runFullAutoRepair(e.currentTarget, 'Repair Mode');
  });

  document.getElementById('generate-repairs-btn')?.addEventListener('click', (e) => {
    if (!getCurrentAuthState().emailVerified) {
      openAuthModal('signin', { message: 'Sign in with a verified email to run Repair Mode.', messageType: 'warning' });
      return;
    }
    runFullAutoRepair(e.currentTarget, 'Run Isolated Repair Preview');
  });

  document.getElementById('download-patch-btn')?.addEventListener('click', async () => {
    if (!dashState.scanId) return;
    try {
      const blob = await downloadRepairPatch(dashState.scanId, 'patch');
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = `fixpilot-repair-${dashState.scanId}.patch`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(objectUrl);
      showToast({ type: 'success', title: 'Patch downloaded', message: 'Saved .patch file with all generated fixes.' });
    } catch (error) {
      showToast({ type: 'error', title: 'Download failed', message: error.message });
    }
  });

  document.getElementById('drawer-repair-btn')?.addEventListener('click', async (e) => {
    if (!getCurrentAuthState().emailVerified) {
      openAuthModal('signin', { message: 'Sign in with a verified email to generate repair patches.', messageType: 'warning' });
      return;
    }
    const issueId = dashState.activeDrawerIssueId;
    if (!dashState.scanId || !issueId) return;
    const btn = e.currentTarget;
    const statusEl = document.getElementById('drawer-repair-status');
    try {
      btn.disabled = true;
      btn.textContent = 'Generating Fix...';
      if (statusEl) statusEl.textContent = 'Building code patch for this issue...';
      const data = await generateRepairPlan(dashState.scanId, { issueId });
      if (data?.repairPlan && dashState.report) {
        dashState.report.repairPlan = data.repairPlan;
        renderRepairSection(dashState.report);
        const patch = data.repairPlan.patches.find((p) => p.issueId === issueId);
        const sec = document.getElementById('drawer-repair-section');
        const content = document.getElementById('drawer-repair-content');
        if (patch && sec && content) {
          sec.hidden = false;
          content.innerHTML = renderSinglePatchCardHtml(patch);
          bindPatchCopyButtons(content);
          sec.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
        if (statusEl) statusEl.textContent = patch ? `Patch ready (${patch.fileHint})` : 'Patch generated';
        btn.textContent = 'Regenerate Patch';
        showToast({ type: 'success', title: 'Issue patch ready', message: 'Code fix generated for this issue.' });
      }
    } catch (error) {
      btn.textContent = 'Repair This Issue';
      if (statusEl) statusEl.textContent = error.message || 'Repair failed';
      showToast({ type: 'error', title: 'Repair failed', message: error.message });
    } finally {
      btn.disabled = false;
    }
  });
}

const githubState = {
  connected: false,
  login: '',
  repos: [],
  branches: [],
  selectedRepo: '',
  selectedBranch: '',
  proposal: null,
  appliedResult: null,
  prResult: null,
  error: '',
};

async function loadGithubPanelData() {
  const panel = document.getElementById('github-repo-repair-panel');
  if (!panel) return;
  if (!getCurrentAuthState().emailVerified) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;

  const ghParam = getQueryParam('github');
  const ghError = getQueryParam('github_error');
  if (ghError) {
    githubState.error = `GitHub authorization failed: ${ghError}`;
  } else if (ghParam === 'connected') {
    githubState.error = '';
  }

  try {
    const status = await getGithubStatus();
    githubState.connected = Boolean(status?.connected);
    githubState.login = status?.login || status?.githubLogin || '';
    if (githubState.connected && githubState.repos.length === 0) {
      const repoRes = await listGithubRepos();
      githubState.repos = repoRes?.repositories || [];
      if (githubState.repos.length && !githubState.selectedRepo) {
        githubState.selectedRepo = githubState.repos[0].fullName;
        githubState.selectedBranch = githubState.repos[0].defaultBranch || 'main';
      }
      if (githubState.selectedRepo) {
        const [owner, repo] = githubState.selectedRepo.split('/');
        const branchRes = await listGithubBranches(owner, repo);
        githubState.branches = branchRes?.branches || [];
      }
    }
  } catch (err) {
    githubState.error = err.message || 'Could not query GitHub status.';
    if (err.code === 'GITHUB_EXPIRED' || err.status === 401) {
      githubState.connected = false;
    }
  }
  renderGithubRepoPanel();
}

function renderGithubRepoPanel() {
  const panel = document.getElementById('github-repo-repair-panel');
  if (!panel || !getCurrentAuthState().emailVerified) return;
  panel.hidden = false;

  if (!githubState.connected) {
    panel.innerHTML = `
      <div class="fp-github-panel__head">
        <div>
          <h3 class="card__title">GitHub Repository Repair (Real Source Changes)</h3>
          <p class="text-xs text-secondary">Separate from the Isolated Chromium Preview above. Connect GitHub to match issues to your real source files, review diffs, apply fixes on a new branch, and optionally open a Pull Request.</p>
        </div>
        <button type="button" class="btn btn--primary btn--sm" id="gh-connect-btn">Connect GitHub</button>
      </div>
      ${githubState.error ? `<div class="fp-auth-alert fp-auth-alert--error">${escapeHtml(githubState.error)}</div>` : ''}
    `;
    panel.querySelector('#gh-connect-btn')?.addEventListener('click', () => {
      startGithubConnect(window.location.href);
    });
    return;
  }

  const repoOptions = githubState.repos.length
    ? githubState.repos.map((r) => `<option value="${escapeHtml(r.fullName)}" ${r.fullName === githubState.selectedRepo ? 'selected' : ''}>${escapeHtml(r.fullName)}${r.private ? ' (private)' : ''}</option>`).join('')
    : '<option value="">No writable repositories found</option>';

  const branchOptions = githubState.branches.length
    ? githubState.branches.map((b) => `<option value="${escapeHtml(b.name)}" ${b.name === githubState.selectedBranch ? 'selected' : ''}>${escapeHtml(b.name)}</option>`).join('')
    : `<option value="${escapeHtml(githubState.selectedBranch || 'main')}">${escapeHtml(githubState.selectedBranch || 'main')}</option>`;

  let proposalHtml = '';
  if (githubState.proposal) {
    const allProposals = Array.isArray(githubState.proposal.proposals) ? githubState.proposal.proposals : [];
    const edits = allProposals.filter((p) => p.status === 'matched');
    const uncertain = allProposals.filter((p) => p.status === 'uncertain');
    proposalHtml = `
      <div style="margin-top:16px;">
        <h4 class="text-sm font-semibold">Proposed Source Changes (${edits.length} file${edits.length === 1 ? '' : 's'})</h4>
        <p class="text-xs text-secondary" style="margin-top:4px;">Review each diff carefully. Uncheck any file you do not want applied. Changes will only be committed to a <strong>new branch</strong>.</p>
        ${edits.length ? edits.map((edit, idx) => `
          <div class="fp-diff-card">
            <div class="fp-diff-card__head">
              <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                <input type="checkbox" class="gh-edit-checkbox" data-edit-index="${idx}" checked />
                <code>${escapeHtml(edit.filePath)}</code>
              </label>
              <span class="text-xs text-secondary">${escapeHtml(edit.summary || '')}</span>
            </div>
            <pre class="fp-diff-code">${escapeHtml(edit.unifiedDiff || '')}</pre>
          </div>
        `).join('') : '<p class="text-xs text-secondary" style="margin-top:8px;">No deterministic single-file edits matched automatically.</p>'}
        ${uncertain.length ? `
          <div class="fp-uncertain-list">
            <strong>Uncertain / Unmatched Findings (${uncertain.length}):</strong>
            <ul style="margin:6px 0 0 18px;">
              ${uncertain.map((u) => `<li><strong>${escapeHtml(u.title || u.issueTitle || 'Issue')}:</strong> ${escapeHtml(u.reason || 'Could not safely match a single source file.')}</li>`).join('')}
            </ul>
          </div>
        ` : ''}
        ${edits.length ? `
          <div style="margin-top:14px;display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
            <button type="button" class="btn btn--primary btn--sm" id="gh-apply-branch-btn">Approve &amp; Apply on New Branch</button>
          </div>
        ` : ''}
      </div>
    `;
  }

  let appliedHtml = '';
  if (githubState.appliedResult) {
    const ar = githubState.appliedResult;
    const checksList = Array.isArray(ar.checks) ? ar.checks : [];
    const checkRows = checksList.map((c) => `<li><strong>${escapeHtml(c.name)}</strong>: ${escapeHtml(c.status)}${c.detail ? ` (${escapeHtml(c.detail)})` : ''}</li>`).join('');
    appliedHtml = `
      <div class="fp-diff-card" style="margin-top:14px;border-color:rgba(34,197,94,0.45);">
        <div class="fp-diff-card__head">
          <strong>Applied to new branch: <code>${escapeHtml(ar.branchName)}</code></strong>
          <a href="${escapeHtml(ar.branchUrl || `https://github.com/${encodeURIComponent(ar.owner)}/${encodeURIComponent(ar.repo)}/tree/${encodeURIComponent(ar.branchName)}`)}" target="_blank" rel="noopener noreferrer" class="fp-auth-link">View branch on GitHub</a>
        </div>
        <p class="text-xs text-secondary">Base branch <code>${escapeHtml(ar.baseBranch)}</code> was not modified.</p>
        ${checkRows ? `<ul class="text-xs text-secondary" style="margin:6px 0 0 18px;">${checkRows}</ul>` : ''}
        <div style="margin-top:12px;">
          ${githubState.prResult
            ? `<p class="text-xs" style="color:#86efac;">Pull Request #${escapeHtml(String(githubState.prResult.prNumber ?? githubState.prResult.number ?? ''))} created (not merged): <a href="${escapeHtml(githubState.prResult.prUrl || githubState.prResult.url || '#')}" target="_blank" rel="noopener noreferrer" class="fp-auth-link">${escapeHtml(githubState.prResult.prUrl || githubState.prResult.url || '')}</a></p>`
            : `<button type="button" class="btn btn--secondary btn--sm" id="gh-create-pr-btn">Create Pull Request for Review</button>`}
        </div>
      </div>
    `;
  }

  panel.innerHTML = `
    <div class="fp-github-panel__head">
      <div>
        <h3 class="card__title">GitHub Repository Repair (Connected as @${escapeHtml(githubState.login || 'user')})</h3>
        <p class="text-xs text-secondary">Only repositories where GitHub confirms write/push access are listed. Fixes are always proposed for review first and never pushed to the default branch.</p>
      </div>
      <button type="button" class="btn btn--ghost btn--sm" id="gh-disconnect-btn">Disconnect GitHub</button>
    </div>
    ${githubState.error ? `<div class="fp-auth-alert fp-auth-alert--error">${escapeHtml(githubState.error)}</div>` : ''}
    <div class="fp-github-controls">
      <label class="fp-auth-field">
        <span>Repository</span>
        <select id="gh-repo-select" class="fp-github-select">${repoOptions}</select>
      </label>
      <label class="fp-auth-field">
        <span>Base Branch</span>
        <select id="gh-branch-select" class="fp-github-select">${branchOptions}</select>
      </label>
    </div>
    <div style="display:flex;gap:10px;flex-wrap:wrap;">
      <button type="button" class="btn btn--primary btn--sm" id="gh-propose-btn" ${!githubState.selectedRepo ? 'disabled' : ''}>Match Issues to Source Files</button>
    </div>
    ${proposalHtml}
    ${appliedHtml}
  `;

  panel.querySelector('#gh-disconnect-btn')?.addEventListener('click', async () => {
    try {
      await disconnectGithub();
      githubState.connected = false;
      githubState.repos = [];
      githubState.branches = [];
      githubState.proposal = null;
      githubState.appliedResult = null;
      githubState.prResult = null;
      renderGithubRepoPanel();
      showToast({ type: 'info', title: 'GitHub disconnected', message: 'Your server-side GitHub token has been removed.' });
    } catch (err) {
      showToast({ type: 'error', title: 'Disconnect failed', message: err.message });
    }
  });

  panel.querySelector('#gh-repo-select')?.addEventListener('change', async (e) => {
    githubState.selectedRepo = e.target.value;
    githubState.proposal = null;
    githubState.appliedResult = null;
    githubState.prResult = null;
    if (githubState.selectedRepo) {
      const [owner, repo] = githubState.selectedRepo.split('/');
      try {
        const branchRes = await listGithubBranches(owner, repo);
        githubState.branches = branchRes?.branches || [];
        githubState.selectedBranch = githubState.branches[0]?.name || 'main';
      } catch (err) {
        githubState.error = err.message;
      }
    }
    renderGithubRepoPanel();
  });

  panel.querySelector('#gh-branch-select')?.addEventListener('change', (e) => {
    githubState.selectedBranch = e.target.value;
  });

  panel.querySelector('#gh-propose-btn')?.addEventListener('click', async (e) => {
    if (!dashState.scanId || !githubState.selectedRepo) return;
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Inspecting source files...';
    githubState.error = '';
    githubState.appliedResult = null;
    githubState.prResult = null;
    try {
      const [owner, repo] = githubState.selectedRepo.split('/');
      const res = await proposeRepoRepairs(dashState.scanId, {
        owner,
        repo,
        branch: githubState.selectedBranch || 'main',
      });
      githubState.proposal = res;
      renderGithubRepoPanel();
    } catch (err) {
      githubState.error = err.message || 'Could not inspect repository files.';
      renderGithubRepoPanel();
    }
  });

  panel.querySelector('#gh-apply-branch-btn')?.addEventListener('click', async (e) => {
    if (!githubState.proposal || !githubState.selectedRepo) return;
    const matchedEdits = (githubState.proposal.proposals || []).filter((p) => p.status === 'matched');
    const checkedIndices = Array.from(panel.querySelectorAll('.gh-edit-checkbox:checked')).map((el) => Number(el.getAttribute('data-edit-index')));
    const approvedEdits = matchedEdits.filter((_, idx) => checkedIndices.includes(idx));
    if (!approvedEdits.length) {
      showToast({ type: 'warning', title: 'No files selected', message: 'Select at least one proposed file change to apply.' });
      return;
    }
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Applying to new branch...';
    try {
      const [owner, repo] = githubState.selectedRepo.split('/');
      const res = await applyRepoRepairs(dashState.scanId, {
        owner,
        repo,
        baseBranch: githubState.selectedBranch || 'main',
        approved: true,
        approvedEdits,
      });
      githubState.appliedResult = res;
      renderGithubRepoPanel();
      showToast({ type: 'success', title: 'Branch created', message: `Applied ${res.appliedFiles?.length || 0} change(s) to ${res.branchName}.` });
    } catch (err) {
      githubState.error = err.message || 'Could not apply changes to branch.';
      renderGithubRepoPanel();
    }
  });

  panel.querySelector('#gh-create-pr-btn')?.addEventListener('click', async (e) => {
    if (!githubState.appliedResult || !githubState.selectedRepo) return;
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Creating Pull Request...';
    try {
      const [owner, repo] = githubState.selectedRepo.split('/');
      const res = await createRepoPullRequest(dashState.scanId, {
        owner,
        repo,
        branchName: githubState.appliedResult.branchName,
        baseBranch: githubState.appliedResult.baseBranch,
        approvedPr: true,
      });
      githubState.prResult = res;
      renderGithubRepoPanel();
      showToast({ type: 'success', title: 'Pull Request created', message: `PR #${res.prNumber ?? res.number} opened for your review.` });
    } catch (err) {
      githubState.error = err.message || 'Could not create Pull Request.';
      renderGithubRepoPanel();
    }
  });
}

function syncDashboardAuthState(authState) {
  const canRepair = Boolean(authState?.emailVerified);
  const autoRepairBtn = document.getElementById('auto-repair-btn');
  const drawerRepairBtn = document.getElementById('drawer-repair-btn');
  const previewActions = document.getElementById('repair-preview-actions');
  const authGate = document.getElementById('repair-auth-gate');
  const ghPanel = document.getElementById('github-repo-repair-panel');

  if (autoRepairBtn) autoRepairBtn.hidden = !canRepair;
  if (drawerRepairBtn) drawerRepairBtn.hidden = !canRepair;
  if (previewActions) previewActions.hidden = !canRepair;

  if (authGate) {
    authGate.hidden = canRepair;
    if (!canRepair) {
      authGate.innerHTML = `
        <span><strong>Guest Mode (Analyze only):</strong> Repair Mode and GitHub repository connection require a signed-in account with a verified email address.</span>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn--secondary btn--sm" id="dash-repair-signin-btn">Sign in</button>
          <button type="button" class="btn btn--primary btn--sm" id="dash-repair-signup-btn">Sign up</button>
        </div>
      `;
      authGate.querySelector('#dash-repair-signin-btn')?.addEventListener('click', () => openAuthModal('signin'));
      authGate.querySelector('#dash-repair-signup-btn')?.addEventListener('click', () => openAuthModal('signup'));
    }
  }

  if (canRepair) {
    loadGithubPanelData();
  } else if (ghPanel) {
    ghPanel.hidden = true;
  }
}

async function initDashboard() {
  initLucideIcons();
  initDashboardNavigation({ onSectionSelect: handleSectionSelection });
  bindModalsAndControls();
  await initAuthUi({ onAuthResolved: syncDashboardAuthState });

  const scanId = getQueryParam('scanId');
  if (!scanId) {
    showDashboardEmptyError(
      'No Scan Selected',
      'Provide a scanId in the URL or pick a completed diagnostic run from Scan History.'
    );
    return;
  }

  dashState.scanId = scanId;

  try {
    const rawReport = await getScanReport(scanId);
    const report = normalizeReport(rawReport);
    dashState.report = report;
    dashState.issues = report.issues;

    saveScanHistoryItem({
      scanId: report.scanId,
      targetUrl: report.targetUrl,
      status: report.status,
      mode: report.mode,
      createdAt: report.createdAt,
      overallScore: report.summary.overallScore,
      classification: report.summary.classification,
      insufficientData: report.summary.insufficientData,
      totalIssues: report.summary.totalIssues,
      criticalIssues: report.summary.criticalIssues,
      failedRequests: report.summary.failedRequests,
      pageLoadTimeMs: report.summary.pageLoadTimeMs,
      isDemoTarget: report.isDemoTarget,
    });

    populateCategoryFilter(report.issues);
    renderTopBar(report);
    renderBanners(report);
    renderKpis(report);
    renderPerformance(report);
    renderResponsiveness(report);
    renderModuleSummary(report);
    renderIssuesTable();
    renderAiInsights(report);
    renderRepairSection(report);
    renderScreenshots(report);

    try {
      const flagKey = `fixpilot_just_completed_${report.scanId}`;
      if (sessionStorage.getItem(flagKey) === '1') {
        sessionStorage.removeItem(flagKey);
        showCompletionPopup({
          targetUrl: report.targetUrl,
          overallScore: report.summary.overallScore,
          totalIssues: report.summary.totalIssues,
          status: report.status,
        });
      }
    } catch {
      // Ignore storage errors
    }
  } catch (error) {
    const cached = getScanHistory().find((item) => item.scanId === scanId);
    if (cached && (error.status === 404 || error.status === 410)) {
      renderCachedSummaryFallback(cached);
      return;
    }
    if (error.status === 409 && error.code === 'SCAN_IN_PROGRESS') {
      window.location.href = `/scan.html?scanId=${encodeURIComponent(scanId)}`;
      return;
    }
    showDashboardEmptyError(
      error.status === 404 || error.status === 410
        ? 'Report Expired or Not Found'
        : error.status === 403
          ? 'Unauthorized Report Access'
          : error.isNetworkError || error.status === 502 || error.status === 503
            ? 'Analysis Engine Unavailable'
            : 'Unable to Load Report',
      error.message || 'This scan report could not be retrieved from the server.',
      { showRetry: Boolean(error.isNetworkError || error.status === 502 || error.status === 503 || error.code === 'BACKEND_WAKE_TIMEOUT') }
    );
  }
}

document.addEventListener('DOMContentLoaded', initDashboard);
