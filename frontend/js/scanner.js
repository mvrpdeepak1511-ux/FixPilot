import { prefersReducedMotion } from './animations.js';
import { cancelScan, getScanStatus, isTransientBackendError, openScanEvents } from './api.js';
import { initAuthUi } from './auth.js';
import { initHeaderNavigation } from './navigation.js';
import { notifyScanComplete, notifyScanFailed, showNotificationPermissionPrompt, showToast } from './notifications.js';
import {
  escapeHtml,
  formatDuration,
  getQueryParam,
  getSeverityMeta,
  initLucideIcons,
  SCAN_STAGES,
} from './utilities.js';

const TERMINAL_STATES = new Set(['COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED', 'EXPIRED']);

const state = {
  scanId: '',
  targetUrl: '',
  status: 'QUEUED',
  mode: 'analyze',
  isDemoTarget: false,
  createdAtMs: Date.now(),
  elapsedMs: 0,
  progressPercent: 0,
  currentStageKey: 'validating',
  completedStages: new Set(),
  failedStages: new Set(),
  issuesCount: 0,
  completedChecks: 0,
  remainingChecks: SCAN_STAGES.length,
  liveIssues: [],
  seenIssueKeys: new Set(),
  eventSource: null,
  elapsedTimer: null,
  pollTimer: null,
  redirected: false,
  completionNotified: false,
};

function getIssueKey(issue, index) {
  if (!issue || typeof issue !== 'object') return `issue-${index}`;
  if (issue.id) return String(issue.id);
  if (issue.dedupeKey) return String(issue.dedupeKey);
  return `${issue.moduleKey || issue.category || 'diag'}:${issue.title || ''}:${issue.affectedElement || ''}:${issue.affectedUrl || ''}`;
}

function setScanningState(isScanning) {
  const value = isScanning ? 'true' : 'false';
  document.getElementById('scanner-workspace')?.setAttribute('data-scanning', value);
  document.getElementById('target-preview-frame')?.setAttribute('data-scanning', value);

  const liveDot = document.getElementById('preview-live-dot');
  if (liveDot) {
    liveDot.classList.toggle('is-pulsing', isScanning);
  }
}

function renderStageChecklist() {
  const listEl = document.getElementById('stages-checklist');
  if (!listEl) return;

  listEl.innerHTML = SCAN_STAGES.map((stage, idx) => {
    const isCompleted = state.completedStages.has(stage.key);
    const isFailed = state.failedStages.has(stage.key);
    const isActive = !isCompleted && !isFailed && state.currentStageKey === stage.key && !TERMINAL_STATES.has(state.status);

    let cls = 'stage-item';
    let icon = String(idx + 1);
    if (isCompleted) {
      cls += ' is-completed';
      icon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';
    } else if (isFailed) {
      cls += ' is-failed';
      icon = '!';
    } else if (isActive) {
      cls += ' is-active';
      icon = '<span class="spinner" style="width:11px;height:11px;border-width:1.5px;"></span>';
    }

    return `
      <li class="${cls}" data-stage-key="${escapeHtml(stage.key)}">
        <div class="stage-item__left">
          <span class="stage-item__icon">${icon}</span>
          <span class="stage-item__label">${escapeHtml(stage.label)}</span>
        </div>
        <span class="stage-item__weight tabular-nums">${stage.weight}%</span>
      </li>
    `;
  }).join('');

  const badge = document.getElementById('stages-progress-badge');
  if (badge) {
    badge.textContent = `${state.completedStages.size} / ${SCAN_STAGES.length}`;
  }
}

function updateStatusBadge(status) {
  const badge = document.getElementById('scan-status-badge');
  if (!badge) return;
  const upper = String(status || 'QUEUED').toUpperCase();

  let badgeClass = 'badge badge--cyan';
  let pulse = true;
  if (upper === 'COMPLETED') {
    badgeClass = 'badge badge--success';
    pulse = false;
  } else if (upper === 'PARTIAL') {
    badgeClass = 'badge badge--warning';
    pulse = false;
  } else if (upper === 'FAILED' || upper === 'CANCELLED' || upper === 'EXPIRED') {
    badgeClass = 'badge badge--danger';
    pulse = false;
  }

  badge.className = badgeClass;
  badge.innerHTML = `
    <span class="status-dot ${pulse ? 'is-pulsing' : ''}"></span>
    <span>${escapeHtml(upper)}</span>
  `;
}

function renderLiveIssues() {
  const feedEl = document.getElementById('live-issues-feed');
  const countBadge = document.getElementById('live-feed-count');
  if (!feedEl) return;

  if (countBadge) {
    countBadge.textContent = `${state.liveIssues.length} ${state.liveIssues.length === 1 ? 'event' : 'events'}`;
  }

  if (state.liveIssues.length === 0) {
    feedEl.innerHTML = `
      <div class="live-feed__empty" id="live-feed-empty">
        <span class="live-feed__empty-dot" aria-hidden="true"></span>
        <span>Listening for findings from Playwright testing modules...</span>
      </div>
    `;
    return;
  }

  const reducedMotion = prefersReducedMotion();
  const visibleIssues = state.liveIssues.slice(0, 20);
  const newlyAddedKeys = new Set();

  visibleIssues.forEach((issue, idx) => {
    const key = getIssueKey(issue, idx);
    if (!state.seenIssueKeys.has(key)) {
      state.seenIssueKeys.add(key);
      newlyAddedKeys.add(key);
    }
  });

  feedEl.innerHTML = visibleIssues
    .map((issue, idx) => {
      const key = getIssueKey(issue, idx);
      const isNew = newlyAddedKeys.has(key);
      const sev = getSeverityMeta(issue.severity);
      const sevClass = `live-feed__item--${String(issue.severity || 'medium').toLowerCase()}`;
      const animClass = isNew && !window.gsap && !reducedMotion ? 'is-new' : '';

      return `
        <div class="live-feed__item ${sevClass} ${animClass}" ${isNew ? 'data-issue-new="true"' : ''}>
          <div class="live-feed__content">
            <div class="live-feed__title">${escapeHtml(issue.title || 'Detected issue')}</div>
            <div class="live-feed__meta">${escapeHtml(issue.category || issue.moduleKey || 'Diagnostic')} ${issue.affectedElement ? `• ${escapeHtml(issue.affectedElement)}` : ''}</div>
          </div>
          <span class="badge ${sev.badgeClass}">${escapeHtml(sev.label)}</span>
        </div>
      `;
    })
    .join('');

  if (newlyAddedKeys.size > 0 && window.gsap && !reducedMotion) {
    const newItems = feedEl.querySelectorAll('[data-issue-new="true"]');
    if (newItems.length > 0) {
      try {
        window.gsap.fromTo(
          newItems,
          { y: -10, opacity: 0 },
          {
            y: 0,
            opacity: 1,
            duration: 0.3,
            stagger: 0.04,
            ease: 'power2.out',
            clearProps: 'transform,opacity',
          }
        );
      } catch {
        // Fallback: elements stay visible
      }
    }
  }
}

function renderUi() {
  const targetEl = document.getElementById('scan-target-url');
  const scanIdEl = document.getElementById('scan-id-label');
  const previewUrlEl = document.getElementById('target-preview-url');
  const previewStageEl = document.getElementById('target-preview-stage');
  const previewDetailEl = document.getElementById('target-preview-detail');
  const modeBadgeEl = document.getElementById('target-mode-badge');
  const stageLabelEl = document.getElementById('current-stage-label');
  const progressPercentEl = document.getElementById('progress-percent');
  const progressFillEl = document.getElementById('progress-fill');
  const progressTrackEl = document.getElementById('progress-track');
  const progressRingEl = document.getElementById('scanner-ring-progress');
  const metricElapsedEl = document.getElementById('metric-elapsed');
  const metricIssuesEl = document.getElementById('metric-issues');
  const metricCompletedEl = document.getElementById('metric-completed');
  const metricRemainingEl = document.getElementById('metric-remaining');
  const cancelBtn = document.getElementById('cancel-scan-btn');
  const viewReportBtn = document.getElementById('view-report-btn');

  if (targetEl) targetEl.textContent = state.targetUrl || 'Initializing target...';
  if (scanIdEl) scanIdEl.textContent = `Scan ID: ${state.scanId || '—'}`;
  if (previewUrlEl) previewUrlEl.textContent = state.targetUrl || 'about:blank';
  if (modeBadgeEl) {
    modeBadgeEl.textContent = 'Analyze Mode';
  }

  const isTerminal = TERMINAL_STATES.has(state.status);
  setScanningState(!isTerminal);

  const stageObj = SCAN_STAGES.find((s) => s.key === state.currentStageKey);
  const activeLabel = stageObj ? stageObj.label : state.currentStageKey || 'Processing...';
  if (stageLabelEl) stageLabelEl.textContent = activeLabel;
  if (previewStageEl) {
    previewStageEl.textContent = isTerminal
      ? `Session status: ${state.status}`
      : `Active stage: ${activeLabel}`;
  }
  if (previewDetailEl) {
    if (!isTerminal) {
      previewDetailEl.textContent = `Executing "${activeLabel}" in isolated Playwright Chromium context.`;
    } else if (state.status === 'COMPLETED' || state.status === 'PARTIAL') {
      previewDetailEl.textContent = 'Diagnostic run finalized. Opening interactive analytics dashboard...';
    } else if (state.status === 'CANCELLED') {
      previewDetailEl.textContent = 'Playwright diagnostic session was cancelled.';
    } else if (state.status === 'FAILED' || state.status === 'EXPIRED') {
      previewDetailEl.textContent = 'Playwright diagnostic session ended before report completion.';
    }
  }

  const pct = Math.max(0, Math.min(100, Math.round(Number(state.progressPercent) || 0)));
  if (progressPercentEl) progressPercentEl.textContent = `${pct}%`;
  if (progressFillEl) progressFillEl.style.width = `${pct}%`;
  if (progressTrackEl) progressTrackEl.setAttribute('aria-valuenow', String(pct));
  if (progressRingEl) {
    const radius = Number(progressRingEl.getAttribute('r')) || 24;
    const circumference = 2 * Math.PI * radius;
    progressRingEl.style.strokeDasharray = circumference.toFixed(2);
    progressRingEl.style.strokeDashoffset = (circumference * (1 - pct / 100)).toFixed(2);
  }

  if (metricElapsedEl) metricElapsedEl.textContent = formatDuration(state.elapsedMs);
  if (metricIssuesEl) metricIssuesEl.textContent = String(state.issuesCount);
  if (metricCompletedEl) metricCompletedEl.textContent = String(state.completedChecks);
  if (metricRemainingEl) metricRemainingEl.textContent = String(state.remainingChecks);

  updateStatusBadge(state.status);
  renderStageChecklist();

  if (cancelBtn) {
    cancelBtn.hidden = isTerminal;
  }
  if (viewReportBtn) {
    const canViewReport = state.status === 'COMPLETED' || state.status === 'PARTIAL';
    viewReportBtn.hidden = !canViewReport;
    if (canViewReport) {
      viewReportBtn.href = `/dashboard.html?scanId=${encodeURIComponent(state.scanId)}`;
    }
  }
}

function stopLiveTimers() {
  if (state.elapsedTimer) {
    clearInterval(state.elapsedTimer);
    state.elapsedTimer = null;
  }
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
}

function showRecoveryPanel({ title, message, type = 'warning', showDashboardLink = false, showRetry = false }) {
  const panel = document.getElementById('scan-recovery-panel');
  if (!panel) return;
  panel.hidden = false;
  const bannerClass = type === 'danger' ? 'banner--danger' : 'banner--warning';
  panel.innerHTML = `
    <div class="card">
      <div class="banner ${bannerClass}" style="margin-bottom: 16px;">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
        <div>
          <strong>${escapeHtml(title)}</strong>
          <div class="text-xs" style="margin-top: 4px;">${escapeHtml(message)}</div>
        </div>
      </div>
      <div style="display: flex; flex-wrap: wrap; gap: 12px;">
        ${showRetry ? '<button type="button" id="scan-retry-conn-btn" class="btn btn--primary">Retry Connection</button>' : ''}
        <a href="/index.html" class="btn ${showRetry ? 'btn--secondary' : 'btn--primary'}">Start a New Scan</a>
        <a href="/history.html" class="btn btn--secondary">View Scan History</a>
        ${showDashboardLink ? `<a href="/dashboard.html?scanId=${encodeURIComponent(state.scanId)}" class="btn btn--ghost">View Partial Report</a>` : ''}
      </div>
    </div>
  `;
  if (showRetry) {
    document.getElementById('scan-retry-conn-btn')?.addEventListener('click', () => {
      window.location.reload();
    });
  }
}

function syncFromPayload(payload, { updateScanStatus = true } = {}) {
  if (!payload || typeof payload !== 'object') return;
  if (payload.targetUrl) state.targetUrl = payload.targetUrl;
  if (updateScanStatus && payload.status) state.status = String(payload.status).toUpperCase();
  if (payload.mode) state.mode = payload.mode;
  if (typeof payload.isDemoTarget === 'boolean') state.isDemoTarget = payload.isDemoTarget;
  if (payload.createdAt) {
    const parsed = new Date(payload.createdAt).getTime();
    if (Number.isFinite(parsed)) state.createdAtMs = parsed;
  }
  if (typeof payload.elapsedMs === 'number') state.elapsedMs = payload.elapsedMs;
  if (typeof payload.progressPercent === 'number') state.progressPercent = payload.progressPercent;

  const activeStage = payload.currentStage || payload.stage || payload.activeStage || payload.stageKey;
  if (typeof activeStage === 'string' && activeStage) {
    if (updateScanStatus || String(payload.status || '').toLowerCase() === 'started' || String(payload.status || '').toLowerCase() === 'running') {
      state.currentStageKey = activeStage;
    }
  } else if (activeStage && typeof activeStage === 'object' && activeStage.key) {
    state.currentStageKey = activeStage.key;
  }

  if (Array.isArray(payload.stages)) {
    payload.stages.forEach((s) => {
      if (!s || !s.key) return;
      if (s.status === 'completed' || s.status === 'skipped') {
        state.completedStages.add(s.key);
      } else if (s.status === 'failed') {
        state.failedStages.add(s.key);
      } else if (s.status === 'running') {
        state.currentStageKey = s.key;
      }
    });
  }
  if (Array.isArray(payload.completedStages)) {
    payload.completedStages.forEach((s) => state.completedStages.add(typeof s === 'string' ? s : s.key));
  }
  if (typeof payload.isPassiveExternal === 'boolean') {
    const policyBadge = document.getElementById('target-policy-badge');
    if (policyBadge) {
      policyBadge.textContent = payload.isPassiveExternal
        ? 'Policy: Safe Passive External'
        : 'Policy: Authorized Interactive';
    }
  }
  if (typeof payload.issueCount === 'number') state.issuesCount = payload.issueCount;
  if (typeof payload.issuesCount === 'number') state.issuesCount = payload.issuesCount;
  if (typeof payload.completedChecks === 'number') state.completedChecks = payload.completedChecks;
  if (typeof payload.remainingChecks === 'number') state.remainingChecks = payload.remainingChecks;

  if (Array.isArray(payload.recentIssues)) {
    state.liveIssues = payload.recentIssues;
    renderLiveIssues();
  }
}

function handleTerminalState(payload = {}) {
  stopLiveTimers();
  const status = String(payload.status || state.status || '').toUpperCase();
  state.status = status;
  setScanningState(false);

  if (status === 'COMPLETED' || status === 'PARTIAL') {
    state.progressPercent = 100;
    SCAN_STAGES.forEach((s) => state.completedStages.add(s.key));
    state.completedChecks = Math.max(state.completedChecks, SCAN_STAGES.length);
    state.remainingChecks = 0;
    renderUi();

    if (!state.completionNotified) {
      state.completionNotified = true;
      notifyScanComplete({
        scanId: state.scanId,
        targetUrl: state.targetUrl,
        overallScore: payload.overallScore ?? null,
        totalIssues: payload.totalIssues ?? state.issuesCount,
        status,
      });
      try {
        sessionStorage.setItem(`fixpilot_just_completed_${state.scanId}`, '1');
      } catch {
        // Ignore storage errors
      }
    }

    if (!state.redirected) {
      state.redirected = true;
      const dest = `/dashboard.html?scanId=${encodeURIComponent(state.scanId)}`;
      setTimeout(() => {
        window.location.href = dest;
      }, 1400);
    }
    return;
  }

  renderUi();
  if (!state.completionNotified) {
    state.completionNotified = true;
    const reason =
      status === 'CANCELLED'
        ? 'You cancelled this diagnostic run.'
        : status === 'EXPIRED'
          ? 'This scan session is no longer available in active memory.'
          : payload.error?.message || payload.message || 'The target website could not be analyzed cleanly.';
    notifyScanFailed({
      scanId: state.scanId,
      targetUrl: state.targetUrl,
      status,
      reason,
    });
  }
  if (status === 'CANCELLED') {
    showRecoveryPanel({
      title: 'Scan Cancelled',
      message: 'You cancelled this diagnostic run. No partial report was finalized.',
      type: 'warning',
    });
  } else if (status === 'EXPIRED') {
    showRecoveryPanel({
      title: 'Scan Session Expired',
      message: 'This scan session is no longer available in active memory.',
      type: 'warning',
    });
  } else if (status === 'FAILED') {
    showRecoveryPanel({
      title: 'Diagnostic Scan Failed',
      message: payload.error?.message || payload.message || 'The target website could not be analyzed cleanly.',
      type: 'danger',
    });
  }
}

function connectSse() {
  const sseBadge = document.getElementById('sse-connection-badge');
  const source = openScanEvents(state.scanId);
  state.eventSource = source;

  source.onopen = () => {
    if (sseBadge) {
      sseBadge.className = 'badge badge--success';
      sseBadge.textContent = 'SSE: Connected';
    }
  };

  const safeParse = (event) => {
    try {
      return JSON.parse(event.data);
    } catch {
      return null;
    }
  };

  source.addEventListener('scan:snapshot', (event) => {
    const data = safeParse(event);
    if (!data) return;
    syncFromPayload(data);
    renderUi();
    if (TERMINAL_STATES.has(state.status)) {
      handleTerminalState(data);
    }
  });

  source.addEventListener('scan:stage', (event) => {
    const data = safeParse(event);
    if (!data) return;
    if (data.previousStage) state.completedStages.add(data.previousStage);
    const stageKey = data.stageKey || data.stage || data.key || data.currentStage;
    const stageStatus = String(data.status || '').toLowerCase();
    if (stageKey) {
      const idx = SCAN_STAGES.findIndex((s) => s.key === stageKey);
      if (idx > 0) {
        for (let i = 0; i < idx; i += 1) {
          if (!state.failedStages.has(SCAN_STAGES[i].key)) {
            state.completedStages.add(SCAN_STAGES[i].key);
          }
        }
      }
      if (stageStatus === 'completed' || stageStatus === 'skipped') {
        state.completedStages.add(stageKey);
      } else if (stageStatus === 'failed') {
        state.failedStages.add(stageKey);
      } else {
        state.currentStageKey = stageKey;
      }
    }
    syncFromPayload(data, { updateScanStatus: false });
    state.completedChecks = Math.max(state.completedChecks, state.completedStages.size);
    state.remainingChecks = Math.max(0, SCAN_STAGES.length - state.completedStages.size - state.failedStages.size);
    renderUi();
  });

  source.addEventListener('scan:module_complete', (event) => {
    const data = safeParse(event);
    if (!data) return;
    const stageKey = data.stageKey || data.stage;
    if (stageKey) {
      if (data.status === 'unavailable' && data.measurable === false && String(data.summary || '').startsWith('Module unavailable:')) {
        state.failedStages.add(stageKey);
      } else {
        state.completedStages.add(stageKey);
      }
    }
    syncFromPayload(data, { updateScanStatus: false });
    renderUi();
  });

  source.addEventListener('scan:issue', (event) => {
    const data = safeParse(event);
    if (!data) return;
    const issue = data.issue || data;
    const key = getIssueKey(issue, state.liveIssues.length);
    const alreadyExists = state.liveIssues.some((existing, idx) => getIssueKey(existing, idx) === key);
    if (!alreadyExists) {
      state.liveIssues.unshift(issue);
    }
    state.issuesCount = typeof data.issueCount === 'number' ? data.issueCount : state.liveIssues.length;
    renderLiveIssues();
    renderUi();
  });

  source.addEventListener('scan:complete', (event) => {
    const data = safeParse(event) || {};
    syncFromPayload(data);
    handleTerminalState({ ...data, status: data.status || 'COMPLETED' });
  });

  source.addEventListener('scan:cancelled', (event) => {
    const data = safeParse(event) || {};
    handleTerminalState({ ...data, status: 'CANCELLED' });
  });

  source.addEventListener('scan:error', (event) => {
    const data = safeParse(event) || {};
    if (data.fatal !== false) {
      handleTerminalState({ ...data, status: data.status || 'FAILED' });
    } else {
      showToast({
        type: 'warning',
        title: 'Module Warning',
        message: data.message || 'A non-fatal testing module error occurred.',
      });
    }
  });

  source.onerror = () => {
    if (sseBadge && !TERMINAL_STATES.has(state.status)) {
      sseBadge.className = 'badge badge--warning';
      sseBadge.textContent = 'SSE: Reconnecting';
    }
  };
}

async function initScannerPage() {
  initHeaderNavigation();
  initLucideIcons();

  const scanId = getQueryParam('scanId');
  if (!scanId) {
    setScanningState(false);
    document.getElementById('scanner-workspace')?.setAttribute('hidden', 'true');
    document.getElementById('cancel-scan-btn')?.setAttribute('hidden', 'true');
    showRecoveryPanel({
      title: 'Missing Scan ID',
      message: 'No scan session ID was provided in the URL.',
      type: 'warning',
    });
    return;
  }

  state.scanId = scanId;
  renderUi();
  showNotificationPermissionPrompt({ scanId, everyNScans: 2 });

  const cancelBtn = document.getElementById('cancel-scan-btn');
  cancelBtn?.addEventListener('click', async () => {
    try {
      cancelBtn.disabled = true;
      await cancelScan(state.scanId);
      showToast({ type: 'info', title: 'Cancellation requested', message: 'Stopping Playwright browser session...' });
    } catch (error) {
      cancelBtn.disabled = false;
      showToast({ type: 'error', title: 'Cancel failed', message: error.message });
    }
  });

  try {
    const initial = await getScanStatus(scanId);
    syncFromPayload(initial);
    renderUi();
    if (TERMINAL_STATES.has(state.status)) {
      handleTerminalState(initial);
      return;
    }
  } catch (error) {
    if (error.status === 404 || error.status === 401 || error.status === 403 || error.status === 410) {
      setScanningState(false);
      document.getElementById('scanner-workspace')?.setAttribute('hidden', 'true');
      document.getElementById('cancel-scan-btn')?.setAttribute('hidden', 'true');
      showRecoveryPanel({
        title: error.status === 404 ? 'Scan Not Found' : error.status === 410 ? 'Scan Expired' : 'Unauthorized Scan Session',
        message: error.message || 'Unable to access this scan session.',
        type: 'danger',
      });
      return;
    }
    if (isTransientBackendError(error) || error?.code === 'BACKEND_WAKE_TIMEOUT') {
      setScanningState(false);
      showRecoveryPanel({
        title: 'Starting analysis engine...',
        message: error.message || 'The analysis engine is taking longer than expected to respond.',
        type: 'warning',
        showRetry: true,
      });
      return;
    }
  }

  connectSse();

  state.elapsedTimer = setInterval(() => {
    if (!TERMINAL_STATES.has(state.status)) {
      state.elapsedMs = Math.max(state.elapsedMs + 1000, Date.now() - state.createdAtMs);
      const el = document.getElementById('metric-elapsed');
      if (el) el.textContent = formatDuration(state.elapsedMs);
    }
  }, 1000);

  // Lightweight fallback sync in case SSE misses a frame
  state.pollTimer = setInterval(async () => {
    if (TERMINAL_STATES.has(state.status)) {
      stopLiveTimers();
      return;
    }
    try {
      const snapshot = await getScanStatus(state.scanId);
      syncFromPayload(snapshot);
      renderUi();
      if (TERMINAL_STATES.has(state.status)) {
        handleTerminalState(snapshot);
      }
    } catch {
      // Ignore transient poll error
    }
  }, 3500);
}

document.addEventListener('DOMContentLoaded', () => {
  initAuthUi();
  initScannerPage();
});
