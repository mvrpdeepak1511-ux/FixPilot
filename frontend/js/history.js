import { createScan, listScans } from './api.js';
import { initAuthUi, openAuthModal } from './auth.js';
import { animateStaggerCards } from './animations.js';
import { initHeaderNavigation } from './navigation.js';
import { requestNotificationPermission, showToast } from './notifications.js';
import {
  clearScanHistory,
  escapeHtml,
  formatDateTime,
  formatDuration,
  getScanHistory,
  getScoreClassification,
  initLucideIcons,
} from './utilities.js';

const HISTORY_CLEARED_AT_KEY = 'fixpilot_history_cleared_at';

const filterState = {
  search: '',
  status: 'all',
  scoreBand: 'all',
};

let mergedHistoryItems = [];

function matchesScoreBand(item, band) {
  if (band === 'all') return true;
  if (item.insufficientData || item.overallScore === null || item.overallScore === undefined) {
    return band === 'insufficient';
  }
  const s = Number(item.overallScore);
  if (band === 'excellent') return s >= 90;
  if (band === 'good') return s >= 75 && s < 90;
  if (band === 'needs_improvement') return s >= 50 && s < 75;
  if (band === 'poor') return s < 50;
  return true;
}

let rescanInFlight = false;

async function handleRescan(item, button) {
  if (rescanInFlight) return;
  rescanInFlight = true;
  requestNotificationPermission();
  const labelEl = button.querySelector('span');
  try {
    button.disabled = true;
    if (labelEl) {
      labelEl.textContent = 'Starting...';
    } else {
      button.textContent = 'Starting...';
    }
    const result = await createScan({
      url: item.targetUrl,
      authorized: true,
      mode: 'analyze',
      useDemo: Boolean(item.isDemoTarget),
      onWakeStatus: (status) => {
        if (status.state === 'waking' && labelEl) {
          labelEl.textContent = 'Starting engine...';
        }
      },
    });
    window.location.href = `/scan.html?scanId=${encodeURIComponent(result.scanId)}`;
  } catch (error) {
    rescanInFlight = false;
    button.disabled = false;
    if (labelEl) {
      labelEl.textContent = 'Rescan';
    } else {
      button.textContent = 'Rescan';
    }
    showToast({ type: 'error', title: 'Rescan failed', message: error.message });
  }
}

function getClearedAtMs() {
  try {
    const raw = localStorage.getItem(HISTORY_CLEARED_AT_KEY);
    const val = raw ? Number(raw) : 0;
    return Number.isFinite(val) ? val : 0;
  } catch {
    return 0;
  }
}

function setClearedAtMs(ms) {
  try {
    localStorage.setItem(HISTORY_CLEARED_AT_KEY, String(ms));
  } catch {
    // Ignore storage failures
  }
}

async function loadHistoryItems() {
  const localItems = getScanHistory();
  let serverItems = [];

  try {
    const data = await listScans();
    if (Array.isArray(data?.scans)) {
      serverItems = data.scans;
    }
  } catch (error) {
    if (error?.isNetworkError) {
      showToast({
        type: 'warning',
        title: 'Using cached local history',
        message: error.message,
      });
    }
  }

  const clearedAtMs = getClearedAtMs();
  const byId = new Map();

  for (const item of localItems) {
    if (item && item.scanId) {
      byId.set(item.scanId, item);
    }
  }

  for (const item of serverItems) {
    if (!item || !item.scanId) continue;
    const itemMs = Date.parse(item.createdAt || '') || 0;
    if (clearedAtMs && itemMs <= clearedAtMs && !byId.has(item.scanId)) {
      continue;
    }
    byId.set(item.scanId, item);
  }

  mergedHistoryItems = Array.from(byId.values()).sort((a, b) => {
    const tA = Date.parse(a.createdAt || '') || 0;
    const tB = Date.parse(b.createdAt || '') || 0;
    return tB - tA;
  });

  renderHistory();
}

function renderHistory() {
  const listEl = document.getElementById('history-list');
  const emptyEl = document.getElementById('history-empty');
  const clearBtn = document.getElementById('clear-history-btn');
  const countPill = document.getElementById('history-count-pill');
  if (!listEl || !emptyEl) return;

  const allItems = mergedHistoryItems;
  if (clearBtn) clearBtn.disabled = allItems.length === 0;
  if (countPill) {
    countPill.textContent = `${allItems.length} ${allItems.length === 1 ? 'Scan' : 'Scans'}`;
  }

  const filtered = allItems.filter((item) => {
    const query = filterState.search.trim().toLowerCase();
    const matchesSearch =
      !query ||
      String(item.targetUrl || '').toLowerCase().includes(query) ||
      String(item.scanId || '').toLowerCase().includes(query);
    const matchesStatus =
      filterState.status === 'all' || String(item.status).toUpperCase() === filterState.status;
    return matchesSearch && matchesStatus && matchesScoreBand(item, filterState.scoreBand);
  });

  if (filtered.length === 0) {
    listEl.innerHTML = '';
    emptyEl.hidden = false;
    return;
  }

  emptyEl.hidden = true;
  const ringCircumference = 2 * Math.PI * 20;

  listEl.innerHTML = filtered
    .map((item) => {
      const hasNumericScore =
        !item.insufficientData &&
        item.overallScore !== null &&
        item.overallScore !== undefined &&
        Number.isFinite(Number(item.overallScore));

      const numericScore = hasNumericScore ? Math.max(0, Math.min(100, Math.round(Number(item.overallScore)))) : 0;
      const scoreInfo = hasNumericScore
        ? getScoreClassification(item.overallScore)
        : getScoreClassification(null);
      const scoreText = hasNumericScore ? String(numericScore) : 'N/A';
      const dashOffset = hasNumericScore
        ? (ringCircumference * (1 - numericScore / 100)).toFixed(2)
        : ringCircumference.toFixed(2);
      const statusStr = String(item.status || 'COMPLETED').toUpperCase();
      const statusBadgeClass = statusStr === 'COMPLETED' ? 'badge--success' : 'badge--warning';

      return `
        <article class="card card--interactive history-card">
          <div class="history-card__top">
            <div class="history-card__identity">
              <div class="history-card__url-row">
                <svg class="history-card__globe" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                  <circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>
                </svg>
                <div class="history-card__url">${escapeHtml(item.targetUrl || 'Unknown URL')}</div>
              </div>
              <div class="history-card__meta">
                <span>${escapeHtml(formatDateTime(item.createdAt))}</span>
                <span class="mono history-card__id">${escapeHtml(item.scanId)}</span>
              </div>
            </div>

            <div class="history-card__score">
              <div class="history-score-ring">
                <svg viewBox="0 0 48 48" aria-hidden="true">
                  <circle class="history-score-ring__track" cx="24" cy="24" r="20"/>
                  <circle class="history-score-ring__fill" cx="24" cy="24" r="20" stroke="${scoreInfo.color}" stroke-dasharray="${ringCircumference.toFixed(2)}" stroke-dashoffset="${dashOffset}"/>
                </svg>
                <span class="history-card__score-num tabular-nums" style="color:${scoreInfo.color};">${escapeHtml(scoreText)}</span>
              </div>
              <span class="badge ${scoreInfo.badgeClass}">${escapeHtml(item.classification || scoreInfo.label)}</span>
            </div>
          </div>

          <div class="history-card__stats tabular-nums">
            <div>
              <div class="history-card__stat-label">Total Issues</div>
              <div class="history-card__stat-val">${escapeHtml(String(item.totalIssues ?? 0))}</div>
            </div>
            <div>
              <div class="history-card__stat-label">Critical</div>
              <div class="history-card__stat-val text-danger">${escapeHtml(String(item.criticalIssues ?? 0))}</div>
            </div>
            <div>
              <div class="history-card__stat-label">Failed APIs</div>
              <div class="history-card__stat-val">${escapeHtml(String(item.failedRequests ?? 0))}</div>
            </div>
            <div>
              <div class="history-card__stat-label">Lab Load</div>
              <div class="history-card__stat-val">${escapeHtml(formatDuration(item.pageLoadTimeMs))}</div>
            </div>
          </div>

          <div class="history-card__actions">
            <span class="badge ${statusBadgeClass}">
              <span class="status-dot"></span>
              ${escapeHtml(statusStr)}
            </span>
            <div class="history-card__btn-group">
              <button type="button" class="btn btn--secondary btn--sm js-history-rescan" data-scan-id="${escapeHtml(item.scanId)}">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
                <span>Rescan</span>
              </button>
              <a href="/dashboard.html?scanId=${encodeURIComponent(item.scanId)}" class="btn btn--primary btn--sm">
                <span>Open Report</span>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>
              </a>
            </div>
          </div>
        </article>
      `;
    })
    .join('');

  animateStaggerCards(listEl.querySelectorAll('.history-card'), { y: 12, duration: 0.38, stagger: 0.04 });

  listEl.querySelectorAll('.js-history-rescan').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-scan-id');
      const item = allItems.find((entry) => entry.scanId === id);
      if (item) handleRescan(item, btn);
    });
  });
}

document.addEventListener('DOMContentLoaded', () => {
  initHeaderNavigation();
  initLucideIcons();
  initAuthUi({
    onAuthResolved: (authState) => {
      const listEl = document.getElementById('history-list');
      if (!listEl || !listEl.parentElement) return;
      let noticeEl = document.getElementById('fp-history-guest-notice');
      if (!authState?.emailVerified) {
        if (!noticeEl) {
          noticeEl = document.createElement('div');
          noticeEl.id = 'fp-history-guest-notice';
          noticeEl.className = 'fp-guest-notice';
          listEl.parentElement.insertBefore(noticeEl, listEl);
        }
        noticeEl.hidden = false;
        noticeEl.innerHTML = `
          <span><strong>Guest Mode:</strong> Scan history is stored locally in this browser&apos;s <code>localStorage</code> (up to 10 recent scans). Signing in preserves your guest session without importing local guest history into your account.</span>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn btn--secondary btn--sm" id="fp-history-signin-btn">Sign in</button>
            <button type="button" class="btn btn--primary btn--sm" id="fp-history-signup-btn">Sign up</button>
          </div>
        `;
        noticeEl.querySelector('#fp-history-signin-btn')?.addEventListener('click', () => openAuthModal('signin'));
        noticeEl.querySelector('#fp-history-signup-btn')?.addEventListener('click', () => openAuthModal('signup'));
      } else if (noticeEl) {
        noticeEl.hidden = true;
      }
    },
  });

  document.getElementById('history-search')?.addEventListener('input', (e) => {
    filterState.search = e.target.value;
    renderHistory();
  });

  document.getElementById('history-status-filter')?.addEventListener('change', (e) => {
    filterState.status = e.target.value;
    renderHistory();
  });

  document.getElementById('history-score-filter')?.addEventListener('change', (e) => {
    filterState.scoreBand = e.target.value;
    renderHistory();
  });

  document.getElementById('clear-history-btn')?.addEventListener('click', () => {
    clearScanHistory();
    setClearedAtMs(Date.now());
    mergedHistoryItems = [];
    renderHistory();
    showToast({ type: 'info', title: 'History cleared', message: 'Local scan history has been removed.' });
  });

  loadHistoryItems();
});
